/**
 * Saídas: CSV no jeito do Excel brasileiro (";" entre colunas, vírgula decimal, data
 * dd/mm/aaaa e BOM para os acentos abrirem certo) e JSON com tudo o que foi achado.
 */
import { FIELD_LABELS, formatMoney } from './fields.js';

const money = (n) => formatMoney(n).replace(/\s/g, ' ');

export const BOM = '﻿';

export function csvCell(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Evita que o Excel rode fórmula vinda do PDF (=, +, -, @ no começo de texto).
  const safe = /^[=+@\t\r]/.test(s) || (/^-/.test(s) && !/^-[\d.,]+$/.test(s)) ? `'${s}` : s;
  return /[;"\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const toCsv = (rows) => BOM + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';

export const brNumber = (n) => (typeof n === 'number' ? n.toFixed(2).replace('.', ',') : n ?? '');
export const brDate = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso ?? '') ? iso.split('-').reverse().join('/') : /^\d{4}-\d{2}$/.test(iso ?? '') ? iso.split('-').reverse().join('/') : iso ?? '');

/** Valor de um campo do resumo como texto para planilha. */
function summaryValue(item) {
  if (!item) return '';
  if (typeof item.value === 'number') return brNumber(item.value);
  if (['vencimento', 'emissao'].includes(item.id)) return brDate(item.value);
  return item.value;
}

const SUMMARY_COLS = [
  ['tipo', 'Tipo'],
  ['cnpj', 'CNPJ do emitente'],
  ['emissao', 'Emissão'],
  ['vencimento', 'Vencimento'],
  ['valor', 'Valor'],
  ['linha', 'Linha digitável'],
  ['chave', 'Chave de acesso'],
  ['cpf', 'CPF'],
  ['periodo', 'Período'],
  ['saldo', 'Saldo final'],
];

/**
 * Uma linha por arquivo. `results`: [{ name, result?, error? }] — arquivos com erro (senha,
 * não é PDF) também entram, com o motivo, para ninguém achar que o arquivo foi esquecido.
 */
export function summaryCsv(results) {
  const rows = [['Arquivo', 'Páginas', ...SUMMARY_COLS.map(([, l]) => l), 'Tabelas', 'Avisos']];
  for (const { name, result, error } of results) {
    if (!result) {
      rows.push([name, '', ...SUMMARY_COLS.map(() => ''), '', error?.message ?? String(error)]);
      continue;
    }
    const by = Object.fromEntries(result.summary.map((s) => [s.id, s]));
    rows.push([name, result.numPages, ...SUMMARY_COLS.map(([id]) => summaryValue(by[id])), result.tables.length, result.warnings.map((w) => w.message).join(' | ')]);
  }
  return toCsv(rows);
}

/** Uma linha por campo achado (todas as ocorrências, com página e linha). */
export function fieldsCsv(results) {
  const rows = [['Arquivo', 'Página', 'Linha', 'Tipo', 'Valor', 'Como está no PDF', 'Confere', 'Detalhe']];
  for (const { name, result } of results) {
    if (!result) continue;
    for (const f of result.fields) {
      const value = f.type === 'valor' ? brNumber(f.value) : f.type === 'data' ? brDate(f.value) : f.value;
      rows.push([name, f.page, f.line, FIELD_LABELS[f.type], value, f.raw, f.invalid ? 'não' : 'sim', fieldDetail(f)]);
    }
  }
  return toCsv(rows);
}

/** Texto curto que explica o campo decodificado (banco e vencimento do boleto, número da nota). */
export function fieldDetail(f) {
  const i = f.info;
  if (!i) return '';
  if (f.invalid) return (i.erros ?? []).join(' ');
  if (f.type === 'boleto' && i.tipo === 'bancario') {
    return [i.bancoNome ?? `Banco ${i.banco}`, i.vencimento && `vence ${brDate(i.vencimento)}`, i.valor && money(i.valor)].filter(Boolean).join(', ');
  }
  if (f.type === 'boleto') return [i.segmento, i.valor && money(i.valor)].filter(Boolean).join(', ');
  if (f.type === 'chave') return `${i.modelo} nº ${i.numero}, série ${i.serie}, ${i.uf}, ${brDate(i.emissao)}, emitente ${i.cnpjEmitente}`;
  return '';
}

export function tableCsv(table) {
  return toCsv([table.columns, ...table.rows]);
}

/** Tudo do documento, sem as posições internas usadas para destacar o texto. */
export function toJson(name, result) {
  return {
    arquivo: name,
    tipo: result.kind,
    paginas: result.numPages,
    metadados: result.info,
    resumo: Object.fromEntries(result.summary.map((s) => [s.id, { valor: s.value, origem: s.source }])),
    campos: result.fields.map(({ type, value, raw, page, line, invalid, info }) => ({ tipo: type, valor: value, original: raw, pagina: page, linha: line, confere: !invalid, ...(info ? { detalhe: info } : {}) })),
    pares: result.pairs.map(({ rotulo, valor, pagina, como }) => ({ rotulo, valor, pagina, como })),
    tabelas: result.tables.map((t) => ({ numero: t.index, paginas: t.pages, colunas: t.columns, linhas: t.rows })),
    avisos: result.warnings,
    texto: result.pages.map((p) => ({ pagina: p.number, texto: p.text })),
  };
}

/** Soma das colunas numéricas de uma tabela (para conferir extrato e nota). */
export function columnTotals(table) {
  return table.columns.map((name, c) => {
    if (/saldo/i.test(name)) return null; // somar saldo não quer dizer nada
    const values = table.rows.map((r) => r[c]).filter((v) => v !== '' && v !== undefined);
    if (!values.length) return null;
    const nums = values.map((v) => parseBrNumber(v));
    if (nums.some((n) => n === null)) return null;
    // Só faz sentido somar coluna de dinheiro (com centavos); código e quantidade, não.
    if (!values.every((v) => /,\d{2}\b/.test(v))) return null;
    let sum = 0;
    let comp = 0;
    for (const n of nums) {
      const y = n - comp;
      const t = sum + y;
      comp = t - sum - y;
      sum = t;
    }
    return { sum: Math.round(sum * 100) / 100, credits: round2(nums.filter((n) => n > 0).reduce((a, b) => a + b, 0)), debits: round2(nums.filter((n) => n < 0).reduce((a, b) => a + b, 0)), count: nums.length };
  });
}

const round2 = (n) => Math.round(n * 100) / 100;

export function parseBrNumber(v) {
  const t = String(v).trim().replace(/^R\$\s*/, '');
  const m = /^(\()?(-)?\s*(\d{1,3}(?:\.\d{3})*|\d+)(?:,(\d+))?\s*(-)?(\))?\s*([DC])?$/.exec(t);
  if (!m) return null;
  const n = Number(`${m[3].replace(/\./g, '')}.${m[4] ?? '0'}`);
  return m[2] || m[5] || (m[1] && m[6]) || m[7] === 'D' ? -n : n;
}
