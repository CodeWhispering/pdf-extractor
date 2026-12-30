/**
 * Reconhecimento de campos brasileiros num texto: CNPJ (inclusive o alfanumérico), CPF,
 * datas, valores em reais, linha digitável de boleto (bancário e de arrecadação), chave de
 * acesso de NF-e, CEP, e-mail e telefone. Tudo é conferido (dígito verificador, data que
 * existe) antes de virar campo, para não confundir um número qualquer com um documento.
 *
 * Funções puras: rodam igual no navegador e no Node.
 */

// ───────────────────────── dígitos verificadores ─────────────────────────

const onlyDigits = (s) => String(s).replace(/\D/g, '');

/** Pesos 2..9 da direita para a esquerda (módulo 11 "clássico"). */
function mod11Sum(values) {
  let sum = 0;
  for (let i = values.length - 1, w = 2; i >= 0; i--, w = w === 9 ? 2 : w + 1) sum += values[i] * w;
  return sum;
}

/** CNPJ numérico ou alfanumérico (IN RFB 2.229/2024): letra vale o código ASCII menos 48. */
export function isValidCnpj(value) {
  const c = String(value).toUpperCase().replace(/[.\/\-\s]/g, '');
  if (!/^[0-9A-Z]{12}\d{2}$/.test(c)) return false;
  if (/^(\d)\1{13}$/.test(c)) return false;
  const vals = [...c].map((ch) => ch.charCodeAt(0) - 48);
  const dv = (n) => {
    const r = mod11Sum(vals.slice(0, n)) % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return dv(12) === vals[12] && dv(13) === vals[13];
}

export function isValidCpf(value) {
  const c = onlyDigits(value);
  if (c.length !== 11 || /^(\d)\1{10}$/.test(c)) return false;
  for (const n of [9, 10]) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += Number(c[i]) * (n + 1 - i);
    const d = ((sum * 10) % 11) % 10;
    if (d !== Number(c[n])) return false;
  }
  return true;
}

export function formatCnpj(c) {
  const s = String(c).toUpperCase().replace(/[.\/\-\s]/g, '');
  return `${s.slice(0, 2)}.${s.slice(2, 5)}.${s.slice(5, 8)}/${s.slice(8, 12)}-${s.slice(12)}`;
}

export const formatCpf = (c) => {
  const s = onlyDigits(c);
  return `${s.slice(0, 3)}.${s.slice(3, 6)}.${s.slice(6, 9)}-${s.slice(9)}`;
};

/** Módulo 10 do boleto: pesos 2,1 da direita; soma os algarismos de cada produto. */
export function mod10(digits) {
  let sum = 0;
  for (let i = digits.length - 1, w = 2; i >= 0; i--, w = w === 2 ? 1 : 2) {
    const p = Number(digits[i]) * w;
    sum += p > 9 ? p - 9 : p;
  }
  return (10 - (sum % 10)) % 10;
}

/** DV geral do código de barras do boleto bancário (0, 10 e 11 viram 1). */
export function mod11Boleto(digits) {
  const d = 11 - (mod11Sum([...digits].map(Number)) % 11);
  return d === 0 || d === 10 || d === 11 ? 1 : d;
}

/** Módulo 11 da arrecadação e da chave de NF-e (resto 0 ou 1 vira 0). */
export function mod11Zero(digits) {
  const r = mod11Sum([...digits].map(Number)) % 11;
  return r < 2 ? 0 : 11 - r;
}

// ───────────────────────── boletos ─────────────────────────

export const BANKS = {
  '001': 'Banco do Brasil', '033': 'Santander', '041': 'Banrisul', '070': 'BRB', '077': 'Inter',
  '104': 'Caixa Econômica Federal', '208': 'BTG Pactual', '212': 'Banco Original', '237': 'Bradesco',
  '260': 'Nu Pagamentos', '290': 'PagSeguro', '323': 'Mercado Pago', '336': 'C6 Bank', '341': 'Itaú',
  '422': 'Safra', '748': 'Sicredi', '756': 'Sicoob',
};

const DAY = 86_400_000;
const OLD_BASE = Date.UTC(1997, 9, 7);
const NEW_BASE = Date.UTC(2025, 1, 22); // fator 1000 depois que o 9999 venceu em 21/02/2025

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * Converte o fator de vencimento em data. O fator "virou" em 22/02/2025 (voltou para 1000),
 * então o mesmo fator tem duas datas possíveis com 9000 dias de distância: vale a mais
 * próxima da data de referência (hoje, ou a data do documento).
 */
export function dueDateFromFactor(factor, reference = new Date()) {
  const f = Number(factor);
  if (!f) return null; // 0000: boleto sem vencimento
  const ref = reference instanceof Date ? reference.getTime() : Date.parse(reference);
  const candidates = [OLD_BASE + f * DAY];
  if (f >= 1000) candidates.push(NEW_BASE + (f - 1000) * DAY);
  candidates.sort((a, b) => Math.abs(a - ref) - Math.abs(b - ref));
  return isoDay(candidates[0]);
}

/** Inverso de dueDateFromFactor (para gerar exemplos e testes). */
export function factorFromDate(iso) {
  const ms = Date.parse(`${iso}T00:00:00Z`);
  const f = ms >= NEW_BASE ? 1000 + Math.round((ms - NEW_BASE) / DAY) : Math.round((ms - OLD_BASE) / DAY);
  return String(f).padStart(4, '0');
}

/**
 * Confere e decodifica uma linha digitável de boleto bancário (47 dígitos). Devolve
 * { ok, erros[], banco, valor, vencimento, codigoBarras, … }.
 */
export function parseBankSlip(line, reference) {
  const l = onlyDigits(line);
  if (l.length !== 47) return { ok: false, erros: ['A linha digitável do boleto bancário tem 47 números.'] };
  const erros = [];
  const blocks = [l.slice(0, 10), l.slice(10, 21), l.slice(21, 32)];
  blocks.forEach((b, i) => {
    if (mod10(b.slice(0, -1)) !== Number(b.at(-1))) erros.push(`O dígito do ${i + 1}º campo não confere.`);
  });
  const barcode = l.slice(0, 4) + l[32] + l.slice(33) + l.slice(4, 9) + l.slice(10, 20) + l.slice(21, 31);
  if (mod11Boleto(barcode.slice(0, 4) + barcode.slice(5)) !== Number(barcode[4])) erros.push('O dígito geral não confere.');
  const banco = l.slice(0, 3);
  const cents = Number(l.slice(37));
  return {
    ok: erros.length === 0,
    erros,
    tipo: 'bancario',
    linha: `${l.slice(0, 5)}.${l.slice(5, 10)} ${l.slice(10, 15)}.${l.slice(15, 21)} ${l.slice(21, 26)}.${l.slice(26, 32)} ${l[32]} ${l.slice(33)}`,
    codigoBarras: barcode,
    banco,
    bancoNome: BANKS[banco] ?? null,
    moeda: l[3] === '9' ? 'BRL' : l[3],
    vencimento: dueDateFromFactor(l.slice(33, 37), reference),
    valor: cents ? cents / 100 : null,
  };
}

/** Boleto de arrecadação (contas de consumo, tributos): 48 dígitos, começa com 8. */
export function parseCollectionSlip(line) {
  const l = onlyDigits(line);
  if (l.length !== 48 || l[0] !== '8') return { ok: false, erros: ['A linha de arrecadação tem 48 números e começa com 8.'] };
  const ref = l[2];
  const calc = ref === '6' || ref === '7' ? mod10 : ref === '8' || ref === '9' ? mod11Zero : null;
  if (!calc) return { ok: false, erros: ['O 3º número (identificador de valor) precisa ser 6, 7, 8 ou 9.'] };
  const erros = [];
  const blocks = [0, 1, 2, 3].map((i) => l.slice(i * 12, i * 12 + 12));
  blocks.forEach((b, i) => {
    if (calc(b.slice(0, 11)) !== Number(b[11])) erros.push(`O dígito do ${i + 1}º bloco não confere.`);
  });
  const barcode = blocks.map((b) => b.slice(0, 11)).join('');
  if (calc(barcode.slice(0, 3) + barcode.slice(4)) !== Number(barcode[3])) erros.push('O dígito geral não confere.');
  const SEGMENTS = { 1: 'Prefeituras', 2: 'Saneamento', 3: 'Energia elétrica e gás', 4: 'Telecomunicações', 5: 'Órgãos governamentais', 6: 'Carnês e assemelhados', 7: 'Multas de trânsito', 9: 'Uso exclusivo do banco' };
  const cents = Number(barcode.slice(4, 15));
  return {
    ok: erros.length === 0,
    erros,
    tipo: 'arrecadacao',
    linha: blocks.map((b) => `${b.slice(0, 11)}-${b[11]}`).join(' '),
    codigoBarras: barcode,
    segmento: SEGMENTS[barcode[1]] ?? null,
    valor: (ref === '6' || ref === '8') && cents ? cents / 100 : null,
    vencimento: null,
  };
}

/** Monta uma linha digitável a partir dos dados (exemplos e testes). */
export function buildBankSlip({ banco = '001', vencimento, valor, campoLivre }) {
  const fator = vencimento ? factorFromDate(vencimento) : '0000';
  const v = String(Math.round(valor * 100)).padStart(10, '0');
  const free = String(campoLivre).padStart(25, '0');
  const semDv = `${banco}9${fator}${v}${free}`;
  const dv = mod11Boleto(semDv);
  const bc = semDv.slice(0, 4) + dv + semDv.slice(4);
  const f1 = bc.slice(0, 4) + bc.slice(19, 24);
  const f2 = bc.slice(24, 34);
  const f3 = bc.slice(34, 44);
  const withDv = (f) => f + mod10(f);
  const l = withDv(f1) + withDv(f2) + withDv(f3) + bc[4] + bc.slice(5, 19);
  return parseBankSlip(l).linha;
}

/** Monta uma linha de arrecadação (exemplos e testes). */
export function buildCollectionSlip({ segmento = '3', ref = '6', valor, empresa = '0001', livre }) {
  const semDv = `8${segmento}${ref}${String(Math.round(valor * 100)).padStart(11, '0')}${empresa}${String(livre).padStart(25, '0')}`;
  const calc = ref === '6' || ref === '7' ? mod10 : mod11Zero;
  const bc = semDv.slice(0, 3) + calc(semDv) + semDv.slice(3);
  const l = [0, 1, 2, 3].map((i) => bc.slice(i * 11, i * 11 + 11)).map((b) => b + calc(b)).join('');
  return parseCollectionSlip(l).linha;
}

// ───────────────────────── NF-e ─────────────────────────

const UF = { 11: 'RO', 12: 'AC', 13: 'AM', 14: 'RR', 15: 'PA', 16: 'AP', 17: 'TO', 21: 'MA', 22: 'PI', 23: 'CE', 24: 'RN', 25: 'PB', 26: 'PE', 27: 'AL', 28: 'SE', 29: 'BA', 31: 'MG', 32: 'ES', 33: 'RJ', 35: 'SP', 41: 'PR', 42: 'SC', 43: 'RS', 50: 'MS', 51: 'MT', 52: 'GO', 53: 'DF' };
const MODELS = { 55: 'NF-e', 65: 'NFC-e', 57: 'CT-e', 67: 'CT-e OS', 58: 'MDF-e' };

/** Chave de acesso (44 dígitos) de NF-e, NFC-e, CT-e ou MDF-e. */
export function parseAccessKey(value) {
  const k = onlyDigits(value);
  if (k.length !== 44) return { ok: false, erros: ['A chave de acesso tem 44 números.'] };
  const erros = [];
  if (mod11Zero(k.slice(0, 43)) !== Number(k[43])) erros.push('O dígito verificador da chave não confere.');
  const uf = UF[k.slice(0, 2)];
  const mes = Number(k.slice(4, 6));
  if (!uf) erros.push('Código de UF inexistente.');
  if (mes < 1 || mes > 12) erros.push('Mês de emissão inválido.');
  const modelo = MODELS[k.slice(20, 22)];
  if (!modelo) erros.push('Modelo de documento desconhecido.');
  return {
    ok: erros.length === 0,
    erros,
    chave: k.replace(/(\d{4})(?=\d)/g, '$1 '),
    uf,
    emissao: `20${k.slice(2, 4)}-${k.slice(4, 6)}`,
    cnpjEmitente: isValidCnpj(k.slice(6, 20)) ? formatCnpj(k.slice(6, 20)) : isValidCpf(k.slice(9, 20)) ? formatCpf(k.slice(9, 20)) : k.slice(6, 20),
    modelo,
    serie: Number(k.slice(22, 25)),
    numero: Number(k.slice(25, 34)),
  };
}

/** Gera uma chave válida (exemplos e testes). */
export function buildAccessKey({ uf = '35', aamm, cnpj, modelo = '55', serie = 1, numero, tpEmis = '1', codigo = '12345678' }) {
  const base = `${uf}${aamm}${onlyDigits(cnpj).padStart(14, '0')}${modelo}${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}${tpEmis}${String(codigo).padStart(8, '0')}`;
  return base + mod11Zero(base);
}

// ───────────────────────── datas e valores ─────────────────────────

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const MONTHS_SHORT = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];

/** Data que existe no calendário, em ISO, ou null. Ano de 2 dígitos vira 19xx/20xx. */
export function toIsoDate(d, m, y) {
  let year = Number(y);
  if (String(y).length === 2) year += year >= 70 ? 1900 : 2000;
  const month = Number(m);
  const day = Number(d);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCMonth() !== month - 1) return null; // 31/02 não existe
  return dt.toISOString().slice(0, 10);
}

/** "1.234,56", "-12,90", "12,90-", "(12,90)", "12,90 D" → número com sinal. */
export function parseMoney(text) {
  const t = String(text).trim();
  const m = t.match(/^(\()?\s*(-)?\s*(?:R\$\s*)?(-)?\s*(\d{1,3}(?:\.\d{3})*|\d+),(\d{2})\s*(-)?\s*(\))?\s*([DC])?$/i);
  if (!m) return null;
  const n = Number(`${m[4].replace(/\./g, '')}.${m[5]}`);
  const negative = Boolean(m[2] || m[3] || m[6] || (m[1] && m[7]) || /d/i.test(m[8] ?? ''));
  return negative ? -n : n;
}

export const formatMoney = (n) => (n === null || n === undefined ? '' : n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));

// ───────────────────────── busca no texto ─────────────────────────

/**
 * Cada padrão: tipo, regex global e uma função que confere o trecho e devolve o campo
 * normalizado (ou null para descartar). A ordem importa: quem vem antes "ocupa" o trecho,
 * então a linha digitável não vira três CNPJs nem dez datas.
 */
const PATTERNS = [
  {
    type: 'boleto',
    re: /(?<![\d.])\d{5}[.\s]?\d{5}\s+\d{5}[.\s]?\d{6}\s+\d{5}[.\s]?\d{6}\s+\d\s+\d{14}(?![\d])/g,
    check: (s, ctx) => {
      const p = parseBankSlip(s, ctx.reference);
      return p.ok ? { value: p.linha, info: p } : { value: onlyDigits(s), info: p, invalid: true };
    },
  },
  {
    type: 'boleto',
    re: /(?<![\d])8\d{10}[-\s]?\d\s+\d{11}[-\s]?\d\s+\d{11}[-\s]?\d\s+\d{11}[-\s]?\d(?![\d])/g,
    check: (s) => {
      const p = parseCollectionSlip(s);
      return p.ok ? { value: p.linha, info: p } : { value: onlyDigits(s), info: p, invalid: true };
    },
  },
  {
    type: 'chave',
    re: /(?<![\d])(?:\d{4}[\s.]?){10}\d{4}(?![\d])/g,
    check: (s) => {
      const p = parseAccessKey(s);
      return p.ok ? { value: p.chave, info: p } : null;
    },
  },
  {
    type: 'cnpj',
    re: /(?<![\w.\/])[0-9A-Z]{2}\.[0-9A-Z]{3}\.[0-9A-Z]{3}\/[0-9A-Z]{4}-\d{2}(?![\w])|(?<![\d])\d{14}(?![\d])/g,
    check: (s) => (isValidCnpj(s) ? { value: formatCnpj(s) } : /[.\/]/.test(s) ? { value: s, invalid: true, info: { erros: ['Dígito verificador não confere.'] } } : null),
  },
  {
    type: 'cpf',
    re: /(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?![\d])/g,
    check: (s) => (isValidCpf(s) ? { value: formatCpf(s) } : { value: s, invalid: true, info: { erros: ['Dígito verificador não confere.'] } }),
  },
  {
    type: 'email',
    re: /[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi,
    check: (s) => ({ value: s.toLowerCase() }),
  },
  {
    type: 'data',
    re: new RegExp(`(?<![\\d/])(\\d{1,2})\\s+de\\s+(${MONTHS.join('|')})\\s+de\\s+(\\d{4})|(?<![\\d/.])(\\d{1,2})[/.](\\d{1,2})[/.](\\d{4}|\\d{2})(?![\\d/.])|(?<![\\d])(\\d{1,2})[/-](${MONTHS_SHORT.join('|')})[/-](\\d{4}|\\d{2})(?![\\d])`, 'gi'),
    check: (s, ctx, m) => {
      let iso;
      if (m[1]) iso = toIsoDate(m[1], MONTHS.indexOf(m[2].toLowerCase()) + 1, m[3]);
      else if (m[4]) iso = toIsoDate(m[4], m[5], m[6]);
      else iso = toIsoDate(m[7], MONTHS_SHORT.indexOf(m[8].toLowerCase()) + 1, m[9]);
      return iso ? { value: iso } : null;
    },
  },
  {
    type: 'cep',
    re: /(?<![\d.\-])\d{5}-\d{3}(?![\d])/g,
    check: (s) => ({ value: s }),
  },
  {
    type: 'telefone',
    re: /(?<![\d])(?:\+55\s?)?\(\d{2}\)\s?9?\d{4}-?\d{4}(?![\d])/g,
    check: (s) => ({ value: s.replace(/\s+/g, ' ') }),
  },
  {
    type: 'valor',
    re: /(?:\(\s*)?(?:-\s*)?(?:R\$\s*)?-?(?<![\d.,])(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?![\d,])(?:\s?-(?!\d))?(?:\s*\))?(?:\s[DC]\b)?/g,
    check: (s) => {
      const n = parseMoney(s);
      return n === null ? null : { value: n, currency: /R\$/.test(s) };
    },
  },
];

/**
 * Acha os campos de um texto (uma linha por linha do PDF). Devolve
 * [{ type, value, raw, start, end, line, invalid?, info? }] em ordem de posição.
 */
export function findFields(text, { reference } = {}) {
  const taken = [];
  const out = [];
  const overlaps = (a, b) => taken.some(([s, e]) => a < e && b > s);
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    for (const m of text.matchAll(p.re)) {
      const raw = m[0].trim();
      const start = m.index + m[0].indexOf(raw);
      const end = start + raw.length;
      if (overlaps(start, end)) continue;
      const r = p.check(raw, { reference }, m);
      if (!r) continue;
      taken.push([start, end]);
      out.push({ type: p.type, raw, start, end, ...r });
    }
  }
  out.sort((a, b) => a.start - b.start);
  // Linha (1-based) de cada campo, para mostrar onde ele está.
  const breaks = [];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) breaks.push(i);
  for (const f of out) {
    let lo = 0;
    while (lo < breaks.length && breaks[lo] < f.start) lo++;
    f.line = lo + 1;
  }
  return out;
}

export const FIELD_LABELS = {
  boleto: 'Linha digitável', chave: 'Chave de acesso', cnpj: 'CNPJ', cpf: 'CPF', email: 'E-mail',
  data: 'Data', cep: 'CEP', telefone: 'Telefone', valor: 'Valor',
};
