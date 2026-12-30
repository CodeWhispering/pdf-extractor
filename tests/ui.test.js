// @vitest-environment jsdom
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';

vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

// No jsdom o pdf.js do navegador não tem worker: usa o build do Node, o mesmo da linha de comando.
vi.mock('../src/pdf.js', async () => ({ pdfjs: await import('pdfjs-dist/legacy/build/pdf.mjs') }));

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const dir = path.resolve(__dirname, '../public/exemplos');
const downloads = [];

async function waitFor(check, { timeout = 8000, message = 'condição' } = {}) {
  const start = Date.now();
  for (;;) {
    try {
      const v = check();
      if (v) return v;
    } catch {
      // ainda não
    }
    if (Date.now() - start > timeout) throw new Error(`tempo esgotado esperando ${message}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}
/** Texto visível com espaço entre os pedaços (células e etiquetas não grudam). */
function text(el, root) {
  const node = typeof el === 'string' ? $(el, root) : el;
  if (!node) return undefined;
  const parts = [];
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) parts.push(walker.currentNode.nodeValue);
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}
const docButton = (name) => $$('.doc').find((b) => b.textContent.includes(name));
const allRead = () => $$('.doc').length && !$$('.doc').some((d) => /Lendo|Na fila/.test(d.textContent)) && document.body.dataset.state === 'ready';
async function select(name) {
  docButton(name).click();
  await waitFor(() => $('.doc.is-current')?.textContent.includes(name) && text('.detail__title') === name, { message: name });
}
function pick(files) {
  const input = $('#files');
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
const pdfFile = (name) => new File([readFileSync(path.join(dir, name))], name, { type: 'application/pdf' });
// Lê os bytes como estão (com o BOM, que o Excel precisa para os acentos).
const blobText = (blob) => new Promise((resolve) => {
  const r = new FileReader();
  r.onload = () => resolve(new TextDecoder('utf-8', { ignoreBOM: true }).decode(r.result));
  r.readAsArrayBuffer(blob);
});

beforeAll(async () => {
  globalThis.fetch = vi.fn(async (url) => {
    const name = String(url).split('/').pop();
    return readdirSync(dir).includes(name) ? new Response(readFileSync(path.join(dir, name))) : new Response('', { status: 404 });
  });
  URL.createObjectURL = vi.fn((blob) => (downloads.push(blob), 'blob:garimpo'));
  URL.revokeObjectURL = vi.fn();
  HTMLAnchorElement.prototype.click = function click() {
    downloads.at(-1).fileName = this.download;
  };
  Element.prototype.scrollIntoView = vi.fn();
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  await import('../src/main.js');
  await waitFor(() => document.body.dataset.state === 'ready');
});

describe('painel', () => {
  it('ignora o que não é PDF e explica o PDF quebrado', async () => {
    expect($('#work').hidden).toBe(true);
    pick([new File(['a;b'], 'planilha.csv', { type: 'text/csv' }), new File(['%PDF-1.7\nquebrado'], 'quebrado.pdf', { type: 'application/pdf' })]);
    await waitFor(allRead, { message: 'leitura' });
    expect(text('#toast')).toBe('1 arquivo ignorado: não é PDF.');
    expect(text('.doc')).toMatch(/quebrado\.pdf Não abriu/);
    expect(text('.callout--bad')).toMatch(/Este arquivo não abriu\. Não foi possível abrir o PDF/);
    $('#clear').click();
    expect($('#work').hidden).toBe(true);
  });

  it('os exemplos: lista com o tipo de cada um e o resumo do boleto com a linha digitável decodificada', async () => {
    $('#sample').click();
    await waitFor(() => $$('.doc').length === 7 && allRead(), { message: 'exemplos' });
    expect($$('.doc').map((d) => text(d))).toEqual([
      'boleto-condominio.pdf Boleto 1 pág.',
      'danfe-papelaria.pdf NF-e (DANFE) 1 pág.',
      'extrato-novembro.pdf Extrato 2 págs.',
      'conta-energia.pdf Fatura / conta 1 pág.',
      'recibo-servico.pdf Recibo 1 pág.',
      expect.stringMatching(/^protegido\.pdf Pede senha \d KB$/),
      'digitalizado.pdf Sem texto 1 pág.',
    ]);
    expect(text('.kind__value')).toBe('Boleto');
    expect($$('.fact').map((f) => text('dt', f) + ': ' + text('.fact__value', f))).toEqual([
      'CNPJ do emitente: 11.222.333/0001-81',
      'Vencimento: 20/12/2026',
      'Emissão: 01/12/2026',
      'Valor: R$ 1.187,40',
      'CPF: 529.982.247-25',
    ]);
    expect(text('.code')).toMatch(/Linha digitável dígitos conferem 00190\.00009 .* Banco 001 · Banco do Brasil Vencimento 20\/12\/2026 Valor R\$ 1\.187,40/);
    expect($('#exports').hidden).toBe(false);
  });

  it('extrato: tabela das duas páginas com a soma de entradas e saídas, e baixa em CSV', async () => {
    await select('extrato-novembro.pdf');
    $('#tab-tabelas').click();
    const block = $('.table-block[data-table="1"]');
    expect(text('.section-title', block)).toBe('Tabela 1 · páginas 1 a 2 · 17 linhas · 5 colunas');
    expect($$('tbody tr', block)).toHaveLength(17);
    expect(text('tfoot', block)).toBe('Soma -R$ 299,13 entradas R$ 10.268,44 · saídas -R$ 10.567,57');
    $$('button', block).find((b) => b.textContent === 'Baixar CSV').click();
    expect(downloads.at(-1).fileName).toBe('extrato-novembro-tabela-1.csv');
    expect(await blobText(downloads.at(-1))).toMatch(/^﻿Data;Histórico;Documento;Valor \(R\$\);Saldo \(R\$\)\r\n01\/11\/2026;Saldo anterior;;;4\.218,77\r\n/);
  });

  it('campos da DANFE: filtra por tipo e leva ao ponto do texto', async () => {
    await select('danfe-papelaria.pdf');
    $('#tab-campos').click();
    $('button.chip[data-type="chave"]').click();
    const rows = $$('#fields tbody tr');
    expect(rows).toHaveLength(1);
    expect(text(rows[0])).toMatch(/Chave de acesso 3526 1112 .* pág\. 1, linha \d+ NF-e nº 4821, série 1, SP, 11\/2026, emitente 12\.345\.678\/0001-95/);
    $('.linkish', rows[0]).click();
    await waitFor(() => $('mark.is-focus'), { message: 'destaque' });
    expect($('#tab-texto').getAttribute('aria-selected')).toBe('true');
    expect(text('mark.is-focus')).toBe('3526 1112 3456 7800 0195 5500 1000 0048 2117 3019 4680');
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

  it('PDF com senha: senha errada avisa no campo; a certa abre o recibo', async () => {
    $('#tab-resumo').click(); // a aba escolhida continua ao trocar de arquivo
    await select('protegido.pdf');
    $('#password').value = 'outra';
    $('.password').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => text('#password-error'), { message: 'erro de senha' });
    expect(text('#password-error')).toBe('Senha incorreta. Confira maiúsculas e minúsculas.');
    expect($('#password').getAttribute('aria-invalid')).toBe('true');
    $('#password').value = 'garimpo';
    $('.password').dispatchEvent(new Event('submit', { cancelable: true }));
    await waitFor(() => text('.kind__value') === 'Recibo', { message: 'recibo aberto' });
    expect(text('.doc.is-current')).toMatch(/Recibo 1 pág\./);
  });

  it('digitalizado: explica o OCR em vez de mostrar campos vazios', async () => {
    await select('digitalizado.pdf');
    $('#tab-resumo').click();
    expect(text('.callout--warn')).toMatch(/precisa de OCR/);
    expect(text('.panel .empty')).toMatch(/Não há texto para extrair/);
  });

  it('exportar o resumo de todos, inclusive os que não abriram', async () => {
    $('#export-summary').click();
    const csv = await blobText(downloads.at(-1));
    expect(downloads.at(-1).fileName).toBe('garimpo-resumo.csv');
    const lines = csv.trim().split('\r\n');
    expect(lines).toHaveLength(8);
    expect(lines).toContain('boleto-condominio.pdf;1;Boleto;11.222.333/0001-81;01/12/2026;20/12/2026;1187,40;00190.00009 03456.789001 00012.017125 9 16660000118740;;529.982.247-25;;;2;');
    expect(lines.find((l) => l.startsWith('protegido.pdf'))).toMatch(/;Recibo;11\.444\.777\/0001-61;30\/11\/2026;;1850,00;/);
    $('#export-json').click();
    const json = JSON.parse(await blobText(downloads.at(-1)));
    expect(json.map((d) => d.tipo)).toEqual(['boleto', 'nfe', 'extrato', 'fatura', 'recibo', 'recibo', 'documento']);
  });
});
