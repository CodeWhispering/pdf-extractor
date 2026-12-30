/**
 * Do PDF ao resultado: lê as páginas com o pdf.js (recebido por parâmetro, porque o navegador
 * e o Node usam builds diferentes), reconstrói linhas e tabelas, acha os campos, junta
 * "rótulo → valor" e monta o resumo do documento (tipo, CNPJ, vencimento, valor…).
 */
import { normalizeItems, buildLines, layoutText, findTables } from './layout.js';
import { findFields } from './fields.js';

export class PdfError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PdfError';
    this.code = code;
  }
}

export const MAX_PAGES = 500;

/**
 * Lê o PDF e devolve as páginas com os itens de texto já normalizados.
 * Erros viram PdfError com code: 'senha' (pede senha), 'senha-errada', 'invalido', 'vazio'.
 */
export async function readPdf(pdfjs, bytes, { password, onProgress, maxPages = MAX_PAGES } = {}) {
  if (!bytes || !bytes.length) throw new PdfError('vazio', 'O arquivo está vazio.');
  // O pdf.js transfere o buffer para o worker; a cópia preserva o original (útil para pedir a senha de novo).
  const data = new Uint8Array(bytes);
  if (new TextDecoder('latin1').decode(data.subarray(0, 1024)).indexOf('%PDF-') === -1) {
    throw new PdfError('invalido', 'Não é um PDF (o arquivo não começa com %PDF).');
  }
  const task = pdfjs.getDocument({ data, password, verbosity: 0, isEvalSupported: false, useSystemFonts: false, stopAtErrors: false });
  let doc;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy();
    if (err?.name === 'PasswordException') {
      throw err.code === 2
        ? new PdfError('senha-errada', 'Senha incorreta.')
        : new PdfError('senha', 'Este PDF é protegido por senha.');
    }
    throw new PdfError('invalido', `Não foi possível abrir o PDF (${err?.message ?? err}). O arquivo pode estar corrompido.`);
  }
  try {
    const total = doc.numPages;
    const count = Math.min(total, maxPages);
    const pages = [];
    for (let n = 1; n <= count; n++) {
      const page = await doc.getPage(n);
      const [x0, y0, x1, y1] = page.view;
      const height = y1 - y0;
      const content = await page.getTextContent({ disableNormalization: false });
      const items = normalizeItems(
        content.items.map((it) => ({ ...it, transform: [...it.transform.slice(0, 4), it.transform[4] - x0, it.transform[5] - y0] })),
        height,
      );
      let hasImages = false;
      if (!items.length) {
        const ops = await page.getOperatorList();
        const IMG = new Set([pdfjs.OPS.paintImageXObject, pdfjs.OPS.paintInlineImageXObject, pdfjs.OPS.paintImageMaskXObject, pdfjs.OPS.paintImageXObjectRepeat].filter(Boolean));
        hasImages = ops.fnArray.some((fn) => IMG.has(fn));
      }
      pages.push({ number: n, width: x1 - x0, height, items, hasImages });
      page.cleanup();
      onProgress?.(n, count);
    }
    let info = {};
    try {
      info = (await doc.getMetadata()).info ?? {};
    } catch {
      /* metadados quebrados não impedem a leitura */
    }
    return {
      numPages: total,
      truncated: total > count,
      pages,
      info: { titulo: info.Title || null, autor: info.Author || null, programa: info.Producer || info.Creator || null, criadoEm: pdfDate(info.CreationDate) },
    };
  } finally {
    await task.destroy();
  }
}

/** "D:20261209153000-03'00'" → "2026-12-09T15:30:00-03:00" */
export function pdfDate(s) {
  const m = /^D:(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?([Zz]|[+-]\d{2}'?\d{2}'?)?/.exec(s ?? '');
  if (!m) return null;
  const [, y, mo = '01', d = '01', h = '00', mi = '00', se = '00', tz] = m;
  const zone = !tz || /z/i.test(tz) ? 'Z' : `${tz.slice(0, 3)}:${tz.replace(/'/g, '').slice(3, 5)}`;
  return `${y}-${mo}-${d}T${h}:${mi}:${se}${zone}`;
}

// ───────────────────────── rótulo → valor ─────────────────────────

const LABEL_RE = /^[A-ZÀ-Ý(][A-Za-zÀ-ÿ0-9 .\/()ºª°%=+-]{1,45}$/;
const isLabel = (t) => LABEL_RE.test(t.replace(/:$/, '').trim()) && !/\d{3}/.test(t);

/**
 * Pares rótulo/valor de três jeitos comuns em documentos:
 *   "Vencimento: 20/12/2026" (na mesma célula),
 *   "Vencimento        20/12/2026" (células vizinhas na mesma linha),
 *   e o rótulo numa caixa com o valor logo abaixo (boleto, DANFE).
 * Só vira par quando o valor contém um campo reconhecido ou o rótulo termina com ":".
 */
export function findPairs(lines, page, ctx, skipYs = new Set()) {
  const pairs = [];
  const flat = lines.filter((l) => !l.rotated);
  const valueFields = (t) => findFields(t, ctx);
  const add = (label, value, how) => {
    const rotulo = label.replace(/[:\s]+$/, '').replace(/\s+/g, ' ').trim();
    const valor = value.trim();
    if (!rotulo || !valor || rotulo.length > 45) return;
    if (pairs.some((p) => p.rotulo === rotulo && p.valor === valor)) return;
    pairs.push({ rotulo, valor, pagina: page, como: how, campos: valueFields(valor) });
  };
  flat.forEach((line, li) => {
    // Linhas de tabela (3+ colunas) não são "rótulo: valor": o cabeçalho "Data" não é a data do documento.
    if (skipYs.has(line.y)) return;
    line.cells.forEach((cell, ci) => {
      const t = cell.text;
      // "Agência: 0001   Conta: 12345-6" → dois pares.
      const marks = [...t.matchAll(/(?:^|(?<=\s))([A-ZÀ-Ý][A-Za-zÀ-ÿ0-9 .\/()ºª°%-]{0,40}?):\s+/g)].filter((m) => isLabel(m[1]));
      if (marks.length && marks[0].index === 0) {
        marks.forEach((m, k) => add(m[1], t.slice(m.index + m[0].length, marks[k + 1]?.index ?? t.length), 'mesma célula'));
        return;
      }
      // Rótulo de verdade é curto: "Vencimento", "Valor do documento", "CNPJ / CPF".
      if (!isLabel(t) || t.split(/\s+/).length > 5 || t.length > 36) return;
      const next = line.cells[ci + 1];
      if (next && (t.endsWith(':') || (valueFields(next.text).length && !isLabel(next.text)))) {
        add(t, next.text, 'ao lado');
        return;
      }
      // Valor na linha de baixo, na mesma "caixa".
      const below = flat[li + 1];
      if (!below || below.y - line.y > Math.max(line.size, below.size) * 2.4) return;
      const target = below.cells.find((c) => Math.min(c.x2, cell.x2 + 40) - Math.max(c.x, cell.x - 4) > 0 && c.x >= cell.x - 4);
      // Rótulo de caixa é menor que o valor (ou termina com ":"), senão seriam só duas linhas de texto.
      if (!target || !((cell.size ?? line.size) < (target.size ?? below.size) * 0.95 || t.endsWith(':'))) return;
      if (!isLabel(target.text) && !/^[^:]{2,45}:\s/.test(target.text) && valueFields(target.text).length) add(t, target.text, 'abaixo');
    });
  });
  return pairs;
}

// ───────────────────────── resumo ─────────────────────────

export const KINDS = {
  boleto: 'Boleto', nfe: 'NF-e (DANFE)', nfce: 'NFC-e', nfse: 'NFS-e', extrato: 'Extrato', fatura: 'Fatura / conta', guia: 'Guia de imposto', recibo: 'Recibo', documento: 'Documento',
};

export function classify(text, fields, tables) {
  const has = (re) => re.test(text);
  const valid = (type) => fields.filter((f) => f.type === type && !f.invalid);
  const key = valid('chave')[0]?.info;
  if (has(/\bDANFE\b/i) || key?.modelo === 'NF-e') return 'nfe';
  if (has(/\bNFC-?e\b/i) || key?.modelo === 'NFC-e') return 'nfce';
  if (has(/\bNFS-?e\b|nota fiscal (?:eletr[ôo]nica )?de servi[çc]os?/i)) return 'nfse';
  const slip = valid('boleto')[0]?.info;
  if (slip?.tipo === 'bancario') return 'boleto';
  if (slip?.tipo === 'arrecadacao') return /\b(?:DAS|DARF|GPS|GRU|DAE)\b/.test(text) || has(/\bguia\b/i) ? 'guia' : 'fatura';
  if (has(/\bextrato\b/i) && tables.some((t) => t.rows.length >= 2)) return 'extrato';
  if (has(/\bfatura\b/i)) return 'fatura';
  if (has(/\brecibo\b/i)) return 'recibo';
  return 'documento';
}

const pick = (pairs, res, type) => {
  for (const re of res) {
    const p = pairs.find((x) => re.test(x.rotulo) && x.campos.some((f) => f.type === type && !f.invalid));
    if (p) return { value: p.campos.find((f) => f.type === type && !f.invalid).value, source: `rótulo "${p.rotulo}" (pág. ${p.pagina})` };
  }
  return null;
};

/** Os campos que costumam interessar, cada um com a origem (para conferir de onde veio). */
export function summarize({ kind, fields, pairs }) {
  const valid = (type) => fields.filter((f) => f.type === type && !f.invalid);
  const slip = valid('boleto')[0];
  const key = valid('chave')[0];
  const s = [];
  const put = (id, label, value, source) => value !== null && value !== undefined && value !== '' && s.push({ id, label, value, source });

  put('tipo', 'Tipo', KINDS[kind], 'conteúdo do documento');

  const cnpj = key && /\//.test(key.info.cnpjEmitente) ? { value: key.info.cnpjEmitente, source: 'chave de acesso' } : pick(pairs, [/cnpj.*(emit|benef|cedente|prestador)|benefici|cedente|emitente|prestador/i, /cnpj/i], 'cnpj') ?? (valid('cnpj')[0] ? { value: valid('cnpj')[0].value, source: `primeiro CNPJ válido (pág. ${valid('cnpj')[0].page})` } : null);
  put('cnpj', 'CNPJ do emitente', cnpj?.value, cnpj?.source);

  const due = slip?.info.vencimento ? { value: slip.info.vencimento, source: 'linha digitável' } : pick(pairs, [/venc/i], 'data');
  put('vencimento', 'Vencimento', due?.value, due?.source);

  let issued = pick(pairs, [/emiss|data do documento|data de emiss/i, /^data$/i], 'data') ?? (key ? { value: key.info.emissao, source: 'chave de acesso (mês)' } : null);
  if (!issued) {
    // "Piracicaba, 30 de novembro de 2026." — o local e a data no fim de recibos e declarações.
    const written = valid('data').filter((f) => / de /.test(f.raw)).at(-1);
    if (written) issued = { value: written.value, source: `data por extenso (pág. ${written.page})` };
  }
  put('emissao', 'Emissão', issued?.value, issued?.source);

  if (kind === 'extrato') {
    const period = pairs.find((p) => /per[íi]odo/i.test(p.rotulo));
    if (period) put('periodo', 'Período', period.valor, `rótulo "${period.rotulo}" (pág. ${period.pagina})`);
    const bal = pick(pairs, [/saldo final|saldo atual/i, /saldo do dia|saldo dispon[íi]vel/i], 'valor');
    put('saldo', 'Saldo final', bal?.value, bal?.source);
    const cpfE = valid('cpf')[0];
    if (cpfE) put('cpf', 'CPF', cpfE.value, `primeiro CPF válido (pág. ${cpfE.page})`);
    return s;
  }

  let total = slip?.info.valor ? { value: slip.info.valor, source: 'linha digitável' } : null;
  total ??= pick(pairs, [/valor total da nota|total da nota/i, /total a pagar|valor a pagar/i, /valor do documento|valor cobrado/i, /valor l[íi]quido/i, /valor total/i, /^total\b/i, /\btotal\b/i, /^valor\b/i], 'valor');
  if (!total) {
    const reais = fields.filter((f) => f.type === 'valor' && f.currency);
    if (reais.length) {
      const max = reais.reduce((a, b) => (b.value > a.value ? b : a));
      total = { value: max.value, source: `maior valor em R$ (pág. ${max.page})` };
    }
  }
  put('valor', 'Valor', total?.value, total?.source);

  if (slip) {
    put('linha', 'Linha digitável', slip.value, slip.info.tipo === 'bancario' ? `${slip.info.bancoNome ?? `banco ${slip.info.banco}`}` : slip.info.segmento ?? 'arrecadação');
  }
  if (key) {
    put('chave', 'Chave de acesso', key.value, `${key.info.modelo} nº ${key.info.numero}, série ${key.info.serie}, ${key.info.uf}`);
  }
  const cpf = valid('cpf')[0];
  if (cpf) put('cpf', 'CPF', cpf.value, `primeiro CPF válido (pág. ${cpf.page})`);
  return s;
}

/**
 * Tabela que continua na página seguinte (mesmo cabeçalho, como num extrato) vira uma só.
 * Também numera as tabelas do documento (1, 2, 3…).
 */
export function mergeAcrossPages(tables) {
  const out = [];
  for (const t of tables) {
    const prev = out.at(-1);
    if (prev && t.hasHeader && prev.hasHeader && t.page === prev.pages.at(-1) + 1 && t.columns.join('\u0000') === prev.columns.join('\u0000')) {
      prev.rows.push(...t.rows);
      prev.pages.push(t.page);
      continue;
    }
    out.push({ ...t, rows: [...t.rows], pages: [...t.pages] });
  }
  return out.map((t, i) => ({ ...t, index: i + 1 }));
}

/** Analisa um PDF já lido por readPdf. */
export function analyze(raw, { reference } = {}) {
  const ctx = { reference };
  const pages = raw.pages.map((p) => {
    const lines = buildLines(p.items);
    const text = layoutText(lines);
    const found = findTables(lines);
    const skipYs = new Set(found.filter((t) => t.columns.length >= 3).flatMap((t) => t.lineYs));
    const tables = found.map(({ lineYs, ...t }) => ({ ...t, page: p.number, pages: [p.number] }));
    const fields = findFields(text, ctx).map((f) => ({ ...f, page: p.number }));
    const pairs = findPairs(lines, p.number, ctx, skipYs);
    return { number: p.number, width: p.width, height: p.height, text, tables, fields, pairs, empty: !p.items.length, hasImages: p.hasImages };
  });
  const fields = pages.flatMap((p) => p.fields);
  // O mesmo par repetido no cabeçalho de cada página conta uma vez.
  const seen = new Set();
  const pairs = pages.flatMap((p) => p.pairs).filter((p) => {
    const k = `${p.rotulo}\u0000${p.valor}`;
    return !seen.has(k) && seen.add(k);
  });
  const tables = mergeAcrossPages(pages.flatMap((p) => p.tables));
  const allText = pages.map((p) => p.text).join('\n');
  const kind = classify(allText, fields, tables);

  const warnings = [];
  const empty = pages.filter((p) => p.empty);
  if (empty.length === pages.length && pages.length) {
    warnings.push({ code: 'sem-texto', message: 'Nenhuma página tem texto. Parece um documento digitalizado (foto ou scan): para ler, ele precisa de OCR, que o Garimpo não faz.' });
  } else if (empty.length) {
    warnings.push({ code: 'paginas-sem-texto', message: `Página${empty.length > 1 ? 's' : ''} ${empty.map((p) => p.number).join(', ')} sem texto (imagem ou em branco).` });
  }
  if (raw.truncated) warnings.push({ code: 'truncado', message: `Só as primeiras ${raw.pages.length} de ${raw.numPages} páginas foram lidas.` });
  for (const f of fields.filter((x) => x.invalid)) {
    const what = { boleto: 'Linha digitável', cnpj: 'CNPJ', cpf: 'CPF' }[f.type];
    warnings.push({ code: `${f.type}-invalido`, message: `${what} ${f.raw} (pág. ${f.page}) com dígito verificador errado: ${(f.info?.erros ?? []).join(' ')}`.trim() });
  }

  return {
    kind,
    numPages: raw.numPages,
    info: raw.info,
    pages,
    fields,
    pairs,
    tables,
    summary: summarize({ kind, fields, pairs }),
    warnings,
  };
}

