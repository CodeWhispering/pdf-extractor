import { describe, it, expect, beforeAll } from 'vitest';
import { readFile } from 'node:fs/promises';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { readPdf, analyze, pdfDate, PdfError } from '../shared/document.js';
import { buildBankSlip } from '../shared/fields.js';
import { EXTRATO, DANFE_ITENS } from '../scripts/exemplos.mjs';

const sample = (name) => readFile(new URL(`../public/exemplos/${name}`, import.meta.url));
const REF = { reference: new Date('2026-12-09T12:00:00Z') };
const open = async (bytes, opts) => analyze(await readPdf(pdfjs, bytes, opts), REF);
const summary = (r) => Object.fromEntries(r.summary.map((s) => [s.id, s.value]));

describe('PDFs de exemplo', () => {
  const r = {};
  beforeAll(async () => {
    for (const n of ['boleto-condominio', 'danfe-papelaria', 'extrato-novembro', 'conta-energia', 'recibo-servico', 'digitalizado']) r[n] = await open(await sample(`${n}.pdf`));
  });

  it('boleto: linha digitável decodificada, CNPJ do beneficiário e datas pelos rótulos', () => {
    const b = r['boleto-condominio'];
    expect(b.kind).toBe('boleto');
    expect(summary(b)).toMatchObject({ tipo: 'Boleto', cnpj: '11.222.333/0001-81', vencimento: '2026-12-20', emissao: '2026-12-01', valor: 1187.4, cpf: '529.982.247-25' });
    expect(b.summary.find((s) => s.id === 'cnpj').source).toMatch(/Beneficiário/);
    expect(b.pairs).toContainEqual(expect.objectContaining({ rotulo: '(=) Valor do documento', valor: 'R$ 1.187,40', como: 'abaixo' }));
    expect(b.info.titulo).toBe('Boleto — taxa condominial dezembro/2026');
    // A ficha de compensação (caixas de formulário) não vira tabela; a composição da cobrança vira.
    expect(b.tables.map((t) => t.columns)).toContainEqual(['Descrição', 'Valor']);
    expect(b.tables.some((t) => t.columns.length > 3)).toBe(false);
    // O carimbo girado "EXEMPLO FICTÍCIO" fica no fim do texto.
    expect(b.pages[0].text.trimEnd().endsWith('EXEMPLO FICTÍCIO')).toBe(true);
  });

  it('DANFE: emitente pela chave, itens com descrição em duas linhas e o total da nota', () => {
    const d = r['danfe-papelaria'];
    expect(d.kind).toBe('nfe');
    expect(summary(d)).toMatchObject({ cnpj: '12.345.678/0001-95', emissao: '2026-11-28', vencimento: '2026-12-28', valor: 2433.9 });
    expect(d.summary.find((s) => s.id === 'valor').source).toMatch(/Valor total da nota/);
    expect(d.summary.find((s) => s.id === 'chave').source).toBe('NF-e nº 4821, série 1, SP');
    const items = d.tables.find((t) => t.columns[0] === 'Código');
    expect(items.columns).toEqual(['Código', 'Descrição do produto', 'NCM', 'Un', 'Qtd', 'Valor unit.', 'Valor total']);
    expect(items.rows).toEqual(DANFE_ITENS);
  });

  it('extrato: a tabela continua na página 2 e vira uma só, sem cabeçalho repetido', () => {
    const e = r['extrato-novembro'];
    expect(e.kind).toBe('extrato');
    expect(summary(e)).toMatchObject({ periodo: '01/11/2026 a 30/11/2026', saldo: 3919.64 });
    const t = e.tables[0];
    expect(t.pages).toEqual([1, 2]);
    expect(t.columns).toEqual(['Data', 'Histórico', 'Documento', 'Valor (R$)', 'Saldo (R$)']);
    expect(t.rows).toEqual(EXTRATO.map(([d, h, doc, v, s]) => [d, h.replace('|', ' '), doc, v, s]));
    // O cabeçalho "Data" da tabela não é confundido com a data do documento.
    expect(e.pairs.some((p) => p.rotulo === 'Data')).toBe(false);
    // "Agência: 0001   Conta: 12345-6" vira dois pares, e o cabeçalho repetido conta uma vez.
    expect(e.pairs.filter((p) => p.rotulo === 'Agência')).toEqual([expect.objectContaining({ valor: '0001' })]);
    expect(e.pairs).toContainEqual(expect.objectContaining({ rotulo: 'Conta', valor: '12345-6' }));
  });

  it('conta de energia: linha de arrecadação dá o valor e o segmento', () => {
    const c = r['conta-energia'];
    expect(c.kind).toBe('fatura');
    expect(summary(c)).toMatchObject({ vencimento: '2026-12-18', valor: 286.51 });
    expect(c.summary.find((s) => s.id === 'linha').source).toBe('Energia elétrica e gás');
    expect(c.tables[0].columns).toEqual(['Mês', 'Consumo (kWh)', 'Dias', 'Descrição', 'Valor (R$)']);
  });

  it('recibo: valor pelo rótulo e data por extenso', () => {
    expect(summary(r['recibo-servico'])).toMatchObject({ tipo: 'Recibo', valor: 1850, emissao: '2026-11-30', cnpj: '11.444.777/0001-61' });
    expect(r['recibo-servico'].tables).toEqual([]);
  });

  it('digitalizado: avisa que precisa de OCR em vez de inventar texto', () => {
    const s = r.digitalizado;
    expect(s.warnings.map((w) => w.code)).toEqual(['sem-texto']);
    expect(s.pages[0]).toMatchObject({ empty: true, hasImages: true });
    expect(s.fields).toEqual([]);
  });
});

describe('arquivos com problema', () => {
  it('PDF com senha: pede, recusa a errada e abre com a certa', async () => {
    const bytes = await sample('protegido.pdf');
    await expect(readPdf(pdfjs, bytes)).rejects.toMatchObject({ code: 'senha' });
    await expect(readPdf(pdfjs, bytes, { password: 'errada' })).rejects.toMatchObject({ code: 'senha-errada' });
    expect(summary(await open(bytes, { password: 'garimpo' }))).toMatchObject({ tipo: 'Recibo', valor: 1850 });
  });

  it('não é PDF, PDF quebrado e arquivo vazio', async () => {
    await expect(readPdf(pdfjs, new TextEncoder().encode('Nome;Valor\nA;1'))).rejects.toMatchObject({ code: 'invalido', message: expect.stringMatching(/não começa com %PDF/) });
    await expect(readPdf(pdfjs, new TextEncoder().encode('%PDF-1.7\nlixo lixo lixo'))).rejects.toBeInstanceOf(PdfError);
    await expect(readPdf(pdfjs, new Uint8Array())).rejects.toMatchObject({ code: 'vazio' });
  });

  it('boleto com um número digitado errado vira aviso, não um boleto "válido"', async () => {
    const good = buildBankSlip({ vencimento: '2026-12-20', valor: 99.9, campoLivre: '42' });
    const bad = good.replace(/(\d)(\s\d{14})$/, (_, d, rest) => `${(Number(d) + 1) % 10}${rest}`);
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc.addPage().drawText(`Pague: ${bad}`, { x: 40, y: 700, size: 10, font });
    const r = await open(await doc.save());
    expect(r.kind).toBe('documento');
    expect(r.warnings).toEqual([expect.objectContaining({ code: 'boleto-invalido', message: expect.stringMatching(/dígito geral não confere/) })]);
  });

  it('limite de páginas e o original continua intacto', async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= 4; i++) doc.addPage().drawText(`Página ${i}`, { x: 40, y: 700, size: 12, font });
    const bytes = await doc.save();
    const copy = bytes.slice();
    const progress = [];
    const raw = await readPdf(pdfjs, bytes, { maxPages: 3, onProgress: (n, t) => progress.push(`${n}/${t}`) });
    expect(progress).toEqual(['1/3', '2/3', '3/3']);
    expect(analyze(raw).warnings).toEqual([expect.objectContaining({ code: 'truncado' })]);
    expect(bytes).toEqual(copy);
  });
});

it('data dos metadados do PDF', () => {
  expect(pdfDate("D:20261209153000-03'00'")).toBe('2026-12-09T15:30:00-03:00');
  expect(pdfDate('D:2026')).toBe('2026-01-01T00:00:00Z');
  expect(pdfDate('ontem')).toBe(null);
});
