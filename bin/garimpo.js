#!/usr/bin/env node
/**
 * Garimpo na linha de comando: um PDF ou uma pasta inteira de uma vez.
 *
 *   garimpo <arquivo.pdf|pasta>... [--saida <pasta>] [--json] [--texto] [--senha <senha>] [--recursivo]
 */
import { readFile, readdir, stat, mkdir, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { readPdf, analyze, PdfError } from '../shared/document.js';
import { summaryCsv, fieldsCsv, tableCsv, toJson, brDate, brNumber, fieldDetail } from '../shared/export.js';
import { FIELD_LABELS, formatMoney } from '../shared/fields.js';

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
const bold = paint(1);
const dim = paint(2);
const green = paint(32);
const yellow = paint(33);
const red = paint(31);

export const USAGE = `Uso:
  garimpo <arquivo.pdf | pasta>... [opções]

Opções:
  --saida <pasta>        grava resumo.csv (uma linha por PDF), campos.csv (todos os campos) e,
                         para cada PDF, <nome>.json e <nome>-tabela-N.csv
  --json                 imprime o resultado completo em JSON
  --texto                imprime o texto de cada PDF com o layout das colunas
  --senha <senha>        senha para abrir PDFs protegidos
  --recursivo            procura PDFs também nas subpastas
  --referencia AAAA-MM-DD  data usada para decidir o vencimento do boleto (padrão: hoje)

Códigos de saída: 0 tudo lido · 3 algum PDF não pôde ser lido ou não tem texto · 2 uso errado · 1 erro`;

export function parseArgs(argv) {
  const out = { inputs: [], out: null, json: false, text: false, password: undefined, recursive: false, reference: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} precisa de um valor.`);
      return v;
    };
    if (a === '--saida') out.out = value();
    else if (a === '--json') out.json = true;
    else if (a === '--texto') out.text = true;
    else if (a === '--senha') out.password = value();
    else if (a === '--recursivo' || a === '-r') out.recursive = true;
    else if (a === '--referencia') {
      out.reference = value();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(out.reference) || Number.isNaN(Date.parse(out.reference))) throw new Error('--referencia no formato AAAA-MM-DD.');
    } else if (a === '-h' || a === '--ajuda') out.help = true;
    else if (a.startsWith('-')) throw new Error(`Opção desconhecida: ${a}`);
    else out.inputs.push(a);
  }
  if (out.json && out.text) throw new Error('Use --json ou --texto, não os dois.');
  return out;
}

/** Lista os PDFs das entradas (arquivos ou pastas), com o caminho relativo para nomear a saída. */
export async function collect(inputs, { recursive = false } = {}) {
  const files = [];
  const problems = [];
  for (const input of inputs) {
    let st;
    try {
      st = await stat(input);
    } catch {
      problems.push({ name: input, error: new Error('Arquivo ou pasta não encontrado.') });
      continue;
    }
    if (st.isFile()) {
      files.push({ path: input, name: path.basename(input) });
      continue;
    }
    const walk = async (dir, rel) => {
      const entries = await readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
      for (const e of entries) {
        const full = path.join(dir, e.name);
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory() && recursive) await walk(full, r);
        else if (e.isFile() && /\.pdf$/i.test(e.name)) files.push({ path: full, name: r });
      }
    };
    await walk(input, '');
  }
  return { files, problems };
}

/** Nome de arquivo seguro no Windows a partir do caminho relativo do PDF. */
export const outName = (name) => name.replace(/\.pdf$/i, '').replace(/[\\/]/g, '__').replace(/[<>:"|?*\x00-\x1f]/g, '_');

async function process1(file, args) {
  try {
    const raw = await readPdf(pdfjs, await readFile(file.path), { password: args.password });
    return { name: file.name, result: analyze(raw, { reference: args.reference ? new Date(`${args.reference}T12:00:00Z`) : new Date() }) };
  } catch (error) {
    if (error instanceof PdfError) {
      const msg = error.code === 'senha' ? 'Protegido por senha (use --senha).' : error.code === 'senha-errada' ? 'Senha incorreta.' : error.message;
      return { name: file.name, error: new Error(msg), code: error.code };
    }
    return { name: file.name, error: new Error(`Não foi possível ler: ${error.message}`) };
  }
}

function printResult({ name, result, error }, log) {
  if (error) {
    log(`${bold(name)}  ${red(error.message)}`);
    return;
  }
  log(`${bold(name)}  ${dim(`${result.numPages} página(s)`)}`);
  for (const s of result.summary) {
    const v = typeof s.value === 'number' ? formatMoney(s.value) : ['vencimento', 'emissao'].includes(s.id) ? brDate(s.value) : s.value;
    log(`  ${s.label.padEnd(18)} ${s.id === 'tipo' ? bold(v) : v}  ${dim(s.id === 'tipo' ? '' : s.source)}`);
  }
  const counts = {};
  for (const f of result.fields) if (!f.invalid) counts[f.type] = (counts[f.type] ?? 0) + 1;
  const list = Object.entries(counts).map(([t, n]) => `${n} ${FIELD_LABELS[t].toLowerCase()}`);
  log(dim(`  Campos: ${list.join(', ') || 'nenhum'} · Tabelas: ${result.tables.length}${result.tables.length ? ` (${result.tables.map((t) => `${t.rows.length} linhas`).join(', ')})` : ''}`));
  for (const w of result.warnings) log(`  ${yellow('AVISO')} ${w.message}`);
  for (const f of result.fields.filter((x) => x.invalid && x.type === 'boleto')) log(`  ${red('BOLETO')} ${fieldDetail(f)}`);
}

export async function main(argv = process.argv.slice(2), { log = console.log, err = (s) => process.stderr.write(`${s}\n`) } = {}) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    log(red(error.message));
    return 2;
  }
  if (args.help || !args.inputs.length) {
    log(USAGE);
    return args.help ? 0 : 2;
  }
  const { files, problems } = await collect(args.inputs, { recursive: args.recursive });
  if (!files.length && !problems.length) {
    log(red('Nenhum PDF encontrado.') + (args.recursive ? '' : dim(' (use --recursivo para olhar as subpastas)')));
    return 2;
  }
  const results = [...problems];
  for (const [i, file] of files.entries()) {
    if (files.length > 1 && args.out) err(dim(`[${i + 1}/${files.length}] ${file.name}`));
    results.push(await process1(file, args));
  }

  if (args.json) {
    const data = results.map((r) => (r.result ? toJson(r.name, r.result) : { arquivo: r.name, erro: r.error.message }));
    log(JSON.stringify(data.length === 1 ? data[0] : data, null, 2));
  } else if (args.text) {
    for (const r of results) {
      log(bold(`===== ${r.name}`));
      if (r.error) log(red(r.error.message));
      else for (const p of r.result.pages) log(`${dim(`--- página ${p.number}`)}\n${p.text}`);
    }
  } else {
    results.forEach((r, i) => {
      if (i) log('');
      printResult(r, log);
    });
  }

  if (args.out) {
    await mkdir(args.out, { recursive: true });
    const written = ['resumo.csv', 'campos.csv'];
    await writeFile(path.join(args.out, 'resumo.csv'), summaryCsv(results));
    await writeFile(path.join(args.out, 'campos.csv'), fieldsCsv(results));
    for (const r of results.filter((x) => x.result)) {
      const base = outName(r.name);
      await writeFile(path.join(args.out, `${base}.json`), JSON.stringify(toJson(r.name, r.result), null, 2));
      written.push(`${base}.json`);
      for (const t of r.result.tables) {
        await writeFile(path.join(args.out, `${base}-tabela-${t.index}.csv`), tableCsv(t));
        written.push(`${base}-tabela-${t.index}.csv`);
      }
    }
    if (!args.json) log(dim(`\n${written.length} arquivo(s) gravado(s) em ${args.out}`));
  }

  const ok = results.filter((r) => r.result && !r.result.warnings.some((w) => w.code === 'sem-texto')).length;
  if (!args.json && results.length > 1) log(`\n${ok === results.length ? green(`${ok} de ${results.length} PDFs lidos.`) : yellow(`${ok} de ${results.length} PDFs lidos.`)}`);
  return ok === results.length ? 0 : 3;
}

const isMain = (() => {
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (isMain) {
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(red(error.message));
      process.exitCode = 1;
    },
  );
}
