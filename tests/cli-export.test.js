import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm, readFile, readdir, copyFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { main, parseArgs, outName } from '../bin/garimpo.js';
import { csvCell, toCsv, columnTotals, parseBrNumber, summaryCsv } from '../shared/export.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const samples = path.join(root, 'public', 'exemplos');
const run = async (argv) => {
  const out = [];
  const code = await main(argv, { log: (s) => out.push(s), err: () => {} });
  return { code, out: out.join('\n') };
};

describe('CSV', () => {
  it('";" com aspas, BOM e sem abrir fórmula no Excel', () => {
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell('diz "oi"')).toBe('"diz ""oi"""');
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('-12,90')).toBe('-12,90');
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(toCsv([['a', 1]])).toBe('﻿a;1\r\n');
  });

  it('soma só as colunas de dinheiro, separando entradas e saídas; saldo não soma', () => {
    const t = { columns: ['Data', 'Doc', 'Valor', 'Saldo'], rows: [['01/03', '123', '1.250,00', '1.250,00'], ['02/03', '124', '-12,90', '1.237,10'], ['03/03', '', '(7,10)', '1.230,00']] };
    expect(columnTotals(t)).toEqual([null, null, { sum: 1230, credits: 1250, debits: -20, count: 3 }, null]);
    expect(parseBrNumber('R$ 2.433,90')).toBe(2433.9);
    expect(parseBrNumber('12,90 D')).toBe(-12.9);
  });

  it('arquivo que não abriu também aparece no resumo, com o motivo', () => {
    const csv = summaryCsv([{ name: 'x.pdf', error: new Error('Protegido por senha.') }]);
    expect(csv.split('\r\n')[1]).toMatch(/^x\.pdf;.*Protegido por senha\.$/);
  });
});

describe('linha de comando', () => {
  let dir;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'garimpo-'));
    await mkdir(path.join(dir, 'entrada', 'notas'), { recursive: true });
    await copyFile(path.join(samples, 'boleto-condominio.pdf'), path.join(dir, 'entrada', 'boleto.pdf'));
    await copyFile(path.join(samples, 'protegido.pdf'), path.join(dir, 'entrada', 'protegido.pdf'));
    await copyFile(path.join(samples, 'danfe-papelaria.pdf'), path.join(dir, 'entrada', 'notas', 'danfe.pdf'));
    await writeFile(path.join(dir, 'entrada', 'leia-me.txt'), 'não é pdf');
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('opções e nomes de saída seguros no Windows', () => {
    expect(() => parseArgs(['a.pdf', '--json', '--texto'])).toThrow(/não os dois/);
    expect(() => parseArgs(['a.pdf', '--referencia', '09/12/2026'])).toThrow(/AAAA-MM-DD/);
    expect(outName('notas/2026:11/nota.PDF')).toBe('notas__2026_11__nota');
  });

  it('pasta: só PDFs, protegido sem senha conta como problema (código 3)', async () => {
    const { code, out } = await run([path.join(dir, 'entrada'), '--referencia', '2026-12-09']);
    expect(code).toBe(3);
    expect(out).toMatch(/boleto\.pdf[\s\S]*Vencimento\s+20\/12\/2026/);
    expect(out).toMatch(/protegido\.pdf\s+Protegido por senha \(use --senha\)\./);
    expect(out).not.toMatch(/danfe|leia-me/);
    expect(out).toMatch(/1 de 2 PDFs lidos/);
  });

  it('--recursivo --senha --saida grava resumo, campos, JSON e uma CSV por tabela', async () => {
    const saida = path.join(dir, 'saida');
    const { code } = await run([path.join(dir, 'entrada'), '--recursivo', '--senha', 'garimpo', '--saida', saida, '--referencia', '2026-12-09']);
    expect(code).toBe(0);
    expect((await readdir(saida)).sort()).toEqual(['boleto-tabela-1.csv', 'boleto-tabela-2.csv', 'boleto.json', 'campos.csv', 'notas__danfe-tabela-1.csv', 'notas__danfe.json', 'protegido.json', 'resumo.csv'].sort());
    const resumo = (await readFile(path.join(saida, 'resumo.csv'), 'utf8')).split('\r\n');
    expect(resumo[0]).toBe('﻿Arquivo;Páginas;Tipo;CNPJ do emitente;Emissão;Vencimento;Valor;Linha digitável;Chave de acesso;CPF;Período;Saldo final;Tabelas;Avisos');
    expect(resumo).toContain('notas/danfe.pdf;1;NF-e (DANFE);12.345.678/0001-95;28/11/2026;28/12/2026;2433,90;;3526 1112 3456 7800 0195 5500 1000 0048 2117 3019 4680;;;;1;');
    const json = JSON.parse(await readFile(path.join(saida, 'boleto.json'), 'utf8'));
    expect(json.resumo.valor).toEqual({ valor: 1187.4, origem: 'linha digitável' });
    expect(json.campos.find((c) => c.tipo === 'boleto').detalhe).toMatchObject({ bancoNome: 'Banco do Brasil', vencimento: '2026-12-20' });
    const campos = await readFile(path.join(saida, 'campos.csv'), 'utf8');
    expect(campos).toMatch(/boleto\.pdf;1;\d+;Linha digitável;00190\.00009 [^;]+;[^;]+;sim;Banco do Brasil, vence 20\/12\/2026, R\$ 1\.187,40/);
  });

  it('o comando de verdade, em outro processo (texto com layout)', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, [path.join(root, 'bin', 'garimpo.js'), path.join(samples, 'recibo-servico.pdf'), '--texto'], { env: { ...process.env, NO_COLOR: '1' } });
    expect(stdout).toMatch(/===== recibo-servico\.pdf\n--- página 1\nRECIBO\s+Nº 0187/);
  });

  it('sem argumentos mostra o uso (código 2)', async () => {
    const { code, out } = await run([]);
    expect(code).toBe(2);
    expect(out).toMatch(/^Uso:/);
  });
});
