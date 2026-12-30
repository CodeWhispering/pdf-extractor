import '@fontsource/gabarito/400.css';
import '@fontsource/gabarito/600.css';
import '@fontsource/gabarito/800.css';
import '@fontsource/victor-mono/400.css';
import '@fontsource/victor-mono/600.css';
import './style.css';
import { $, h, fill, toast } from './dom.js';
import { pdfjs } from './pdf.js';
import { readPdf, analyze, PdfError } from '../shared/document.js';
import { FIELD_LABELS, formatMoney } from '../shared/fields.js';
import { summaryCsv, fieldsCsv, tableCsv, toJson, brDate, fieldDetail, columnTotals } from '../shared/export.js';

const MAX_BYTES = 150 * 1024 * 1024;
const SAMPLES = ['boleto-condominio.pdf', 'danfe-papelaria.pdf', 'extrato-novembro.pdf', 'conta-energia.pdf', 'recibo-servico.pdf', 'protegido.pdf', 'digitalizado.pdf'];
const FIELD_GROUP = { cnpj: 'doc', cpf: 'doc', valor: 'money', data: 'date', boleto: 'code', chave: 'code', email: 'other', cep: 'other', telefone: 'other' };

const state = { docs: [], selected: null, tab: 'resumo', filter: 'todos', focus: null };
let seq = 0;
let busy = false;

const selected = () => state.docs.find((d) => d.id === state.selected);
const sizeText = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`);
const showValue = (item) => (typeof item.value === 'number' ? formatMoney(item.value) : ['vencimento', 'emissao'].includes(item.id) ? brDate(item.value) : item.value);
const fieldValue = (f) => (f.type === 'valor' ? formatMoney(f.value) : f.type === 'data' ? brDate(f.value) : f.value);
const plural = (n, one, many) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;

// ───────────────────────── arquivos ─────────────────────────

/** Recebe File[] (ou objetos { name, size, arrayBuffer() }) e põe na fila. */
export async function addFiles(list) {
  const files = [...list];
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const skipped = files.length - pdfs.length;
  let added = 0;
  for (const file of pdfs) {
    const name = file.webkitRelativePath || file.name;
    if (state.docs.some((d) => d.name === name && d.size === file.size)) continue;
    const doc = { id: ++seq, name, size: file.size, status: 'fila' };
    if (file.size > MAX_BYTES) Object.assign(doc, { status: 'erro', error: `Arquivo grande demais (${sizeText(file.size)}). O limite no navegador é ${sizeText(MAX_BYTES)}; use a linha de comando.` });
    else doc.file = file;
    state.docs.push(doc);
    added++;
    if (!state.selected) state.selected = doc.id;
  }
  if (skipped) toast(`${plural(skipped, 'arquivo ignorado', 'arquivos ignorados')}: não ${skipped === 1 ? 'é' : 'são'} PDF.`);
  else if (!added && pdfs.length) toast('Esses arquivos já estão abertos.');
  render();
  await runQueue();
}

async function runQueue() {
  if (busy) return;
  busy = true;
  try {
    for (let doc = state.docs.find((d) => d.status === 'fila'); doc; doc = state.docs.find((d) => d.status === 'fila')) {
      await processDoc(doc);
    }
  } finally {
    busy = false;
    render(); // a página fica "pronta" só quando a fila acaba
  }
}

async function processDoc(doc, password) {
  doc.status = 'lendo';
  doc.progress = null;
  renderList();
  if (doc.id === state.selected) renderDetail();
  try {
    doc.bytes ??= new Uint8Array(await doc.file.arrayBuffer());
    const raw = await readPdf(pdfjs, doc.bytes, {
      password,
      onProgress: (n, total) => {
        doc.progress = [n, total];
        if (total > 3) renderList();
      },
    });
    doc.result = analyze(raw);
    doc.status = 'ok';
    doc.bytes = null; // não precisa mais do arquivo na memória
    doc.file = null;
  } catch (error) {
    if (error instanceof PdfError && (error.code === 'senha' || error.code === 'senha-errada')) {
      doc.status = 'senha';
      doc.passwordError = error.code === 'senha-errada' ? 'Senha incorreta. Confira maiúsculas e minúsculas.' : null;
    } else {
      doc.status = 'erro';
      doc.error = error instanceof PdfError ? error.message : `Não foi possível ler o arquivo (${error.message}).`;
      doc.bytes = null;
    }
  }
  render();
}

async function loadSamples() {
  const btn = $('#sample');
  btn.disabled = true;
  try {
    const files = await Promise.all(
      SAMPLES.map(async (name) => {
        const res = await fetch(`./exemplos/${name}`);
        if (!res.ok) throw new Error(`exemplo ${name} não encontrado (${res.status})`);
        const buf = await res.arrayBuffer();
        return { name, size: buf.byteLength, type: 'application/pdf', arrayBuffer: async () => buf };
      }),
    );
    await addFiles(files);
  } catch (error) {
    toast(`Não foi possível abrir os exemplos: ${error.message}`);
  } finally {
    btn.disabled = false;
  }
}

// ───────────────────────── exportar ─────────────────────────

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const baseName = (name) => name.split('/').pop().replace(/\.pdf$/i, '');
const exportable = () => state.docs.filter((d) => d.status === 'ok' || d.status === 'erro' || d.status === 'senha').map((d) => ({ name: d.name, result: d.result, error: d.status === 'ok' ? null : new Error(d.status === 'senha' ? 'Protegido por senha (não aberto).' : d.error) }));

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copiado.`);
  } catch {
    toast('O navegador não deixou copiar. Use o botão de baixar.');
  }
}

// ───────────────────────── lista ─────────────────────────

function render() {
  const has = state.docs.length > 0;
  $('#drop').classList.toggle('drop--compact', has);
  $('#work').hidden = !has;
  $('#exports').hidden = !state.docs.some((d) => d.status === 'ok');
  renderList();
  renderDetail();
  document.body.dataset.state = busy || state.docs.some((d) => d.status === 'fila' || d.status === 'lendo') ? 'busy' : 'ready';
}

function statusOf(doc) {
  if (doc.status === 'fila') return ['Na fila', 'wait'];
  if (doc.status === 'lendo') return [doc.progress ? `Lendo ${doc.progress[0]}/${doc.progress[1]}` : 'Lendo…', 'wait'];
  if (doc.status === 'senha') return ['Pede senha', 'warn'];
  if (doc.status === 'erro') return ['Não abriu', 'bad'];
  const r = doc.result;
  if (r.warnings.some((w) => w.code === 'sem-texto')) return ['Sem texto', 'warn'];
  return [r.summary[0].value, r.warnings.length ? 'warn' : 'ok'];
}

function renderList() {
  $('#docs-count').textContent = state.docs.length ? `(${state.docs.length})` : '';
  fill(
    $('#docs'),
    state.docs.map((doc) => {
      const [label, tone] = statusOf(doc);
      return h(
        'li',
        {},
        h(
          'button',
          {
            type: 'button',
            class: `doc${doc.id === state.selected ? ' is-current' : ''}`,
            'aria-current': doc.id === state.selected ? 'true' : null,
            dataset: { id: doc.id },
            onclick: () => {
              state.selected = doc.id;
              state.focus = null;
              render();
            },
          },
          h('span', { class: 'doc__name', title: doc.name }, doc.name.split('/').pop()),
          h('span', { class: 'doc__meta' }, h('span', { class: `tag tag--${tone}` }, label), doc.result ? ` ${plural(doc.result.numPages, 'pág.', 'págs.')}` : ` ${sizeText(doc.size)}`),
        ),
      );
    }),
  );
}

// ───────────────────────── detalhe ─────────────────────────

function renderDetail() {
  const doc = selected();
  const box = $('#detail');
  if (!doc) return fill(box);
  const head = h('div', { class: 'detail__head' }, h('h2', { class: 'detail__title' }, doc.name.split('/').pop()), doc.name.includes('/') && h('p', { class: 'detail__path' }, doc.name));

  if (doc.status === 'fila' || doc.status === 'lendo') {
    return fill(box, head, h('p', { class: 'state' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), doc.progress ? `Lendo a página ${doc.progress[0]} de ${doc.progress[1]}…` : 'Lendo o PDF…'));
  }
  if (doc.status === 'erro') return fill(box, head, h('div', { class: 'callout callout--bad', role: 'alert' }, h('strong', {}, 'Este arquivo não abriu. '), doc.error));
  if (doc.status === 'senha') return fill(box, head, passwordForm(doc));

  const r = doc.result;
  const tabs = [
    ['resumo', 'Resumo'],
    ['campos', `Campos (${r.fields.length})`],
    ['tabelas', `Tabelas (${r.tables.length})`],
    ['texto', 'Texto'],
  ];
  const panel = { resumo: summaryPanel, campos: fieldsPanel, tabelas: tablesPanel, texto: textPanel }[state.tab](doc);
  fill(
    box,
    head,
    h('p', { class: 'detail__meta' }, [plural(r.numPages, 'página', 'páginas'), sizeText(doc.size), r.info.programa && `feito com ${r.info.programa}`].filter(Boolean).join(' · ')),
    r.warnings.map((w) => h('div', { class: `callout ${w.code === 'sem-texto' || w.code.endsWith('invalido') ? 'callout--warn' : 'callout--note'}` }, w.message)),
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      tabs.map(([id, label]) =>
        h('button', { type: 'button', role: 'tab', id: `tab-${id}`, class: 'tab', 'aria-selected': String(state.tab === id), onclick: () => ((state.tab = id), (state.focus = null), renderDetail()) }, label),
      ),
    ),
    h('div', { class: 'panel', role: 'tabpanel', 'aria-labelledby': `tab-${state.tab}` }, panel),
  );
  if (state.tab === 'texto' && state.focus !== null) {
    const mark = box.querySelector(`mark[data-field="${state.focus}"]`);
    if (mark) {
      mark.classList.add('is-focus');
      mark.scrollIntoView?.({ block: 'center' });
    }
  }
}

function passwordForm(doc) {
  const input = h('input', { type: 'password', id: 'password', name: 'password', autocomplete: 'off', required: true, 'aria-invalid': doc.passwordError ? 'true' : null, 'aria-describedby': doc.passwordError ? 'password-error' : null });
  return h(
    'form',
    {
      class: 'password',
      novalidate: true,
      onsubmit: async (e) => {
        e.preventDefault();
        if (!input.value) {
          doc.passwordError = 'Digite a senha.';
          return renderDetail();
        }
        await processDoc(doc, input.value);
        if (doc.status === 'senha') $('#password')?.focus();
      },
    },
    h('p', { class: 'password__lead' }, h('strong', {}, 'Este PDF tem senha. '), 'Ela é usada só aqui no navegador para abrir o arquivo.'),
    h('label', { for: 'password' }, 'Senha do PDF'),
    h('div', { class: 'password__row' }, input, h('button', { type: 'submit', class: 'btn btn--primary' }, 'Abrir')),
    doc.passwordError && h('p', { class: 'field-error', id: 'password-error' }, doc.passwordError),
  );
}

function summaryPanel(doc) {
  const r = doc.result;
  if (r.warnings.some((w) => w.code === 'sem-texto')) {
    return h('p', { class: 'empty' }, 'Não há texto para extrair neste PDF. Se ele foi escaneado, passe antes por um programa de OCR (o próprio Google Drive e alguns leitores de PDF fazem isso) e abra a versão com texto aqui.');
  }
  const [tipo, ...rest] = r.summary;
  const slip = r.fields.find((f) => f.type === 'boleto' && !f.invalid);
  const key = r.fields.find((f) => f.type === 'chave' && !f.invalid);
  return [
    h('p', { class: 'kind' }, h('span', { class: 'kind__label' }, 'Tipo de documento'), h('span', { class: 'kind__value' }, tipo.value)),
    h(
      'dl',
      { class: 'facts' },
      rest
        .filter((s) => !['linha', 'chave'].includes(s.id))
        .map((s) => h('div', { class: `fact fact--${s.id}` }, h('dt', {}, s.label), h('dd', {}, h('span', { class: 'fact__value' }, showValue(s)), h('span', { class: 'fact__source' }, s.source)))),
    ),
    slip && codeCard('Linha digitável', slip, slipFacts(slip.info)),
    key && codeCard('Chave de acesso', key, keyFacts(key.info)),
    r.pairs.length > 0 &&
      h(
        'section',
        { class: 'pairs' },
        h('h3', { class: 'section-title' }, 'Rótulos e valores encontrados'),
        h('dl', { class: 'pairs__list' }, r.pairs.map((p) => h('div', { class: 'pair' }, h('dt', {}, p.rotulo), h('dd', {}, p.valor, h('span', { class: 'pair__where' }, ` pág. ${p.pagina}`))))),
      ),
    !rest.length && !r.pairs.length && h('p', { class: 'empty' }, 'Nenhum campo conhecido foi encontrado. O texto e as tabelas estão nas outras abas.'),
  ];
}

const slipFacts = (i) =>
  i.tipo === 'bancario'
    ? [['Banco', `${i.banco}${i.bancoNome ? ` · ${i.bancoNome}` : ''}`], ['Vencimento', i.vencimento ? brDate(i.vencimento) : 'sem vencimento'], ['Valor', i.valor ? formatMoney(i.valor) : 'em aberto'], ['Código de barras', i.codigoBarras]]
    : [['Segmento', i.segmento ?? '—'], ['Valor', i.valor ? formatMoney(i.valor) : 'não informado no código'], ['Código de barras', i.codigoBarras]];

const keyFacts = (i) => [['Documento', `${i.modelo} nº ${i.numero.toLocaleString('pt-BR')} · série ${i.serie}`], ['Emitente', i.cnpjEmitente], ['UF e mês', `${i.uf} · ${brDate(i.emissao)}`]];

function codeCard(title, field, facts) {
  return h(
    'section',
    { class: 'code' },
    h('div', { class: 'code__head' }, h('h3', { class: 'section-title' }, title), h('span', { class: 'check' }, 'dígitos conferem')),
    h('p', { class: 'code__value' }, field.value, h('button', { type: 'button', class: 'btn btn--small', onclick: () => copy(field.value.replace(/\D/g, ''), title) }, 'Copiar números')),
    h('dl', { class: 'code__facts' }, facts.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
  );
}

function fieldsPanel(doc) {
  const r = doc.result;
  if (!r.fields.length) return h('p', { class: 'empty' }, 'Nenhum CNPJ, CPF, data, valor ou código foi encontrado no texto.');
  const counts = {};
  for (const f of r.fields) counts[f.type] = (counts[f.type] ?? 0) + 1;
  const types = Object.keys(FIELD_LABELS).filter((t) => counts[t]);
  if (state.filter !== 'todos' && !counts[state.filter]) state.filter = 'todos';
  const shown = r.fields.map((f, i) => [f, i]).filter(([f]) => state.filter === 'todos' || f.type === state.filter);
  return [
    h(
      'div',
      { class: 'chips', role: 'group', 'aria-label': 'Filtrar por tipo' },
      [['todos', `Todos ${r.fields.length}`], ...types.map((t) => [t, `${FIELD_LABELS[t]} ${counts[t]}`])].map(([t, label]) =>
        h('button', { type: 'button', class: `chip chip--${FIELD_GROUP[t] ?? 'all'}`, 'aria-pressed': String(state.filter === t), dataset: { type: t }, onclick: () => ((state.filter = t), renderDetail()) }, label),
      ),
    ),
    h(
      'div',
      { class: 'scroller' },
      h(
        'table',
        { class: 'grid', id: 'fields' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Tipo'), h('th', {}, 'Valor'), h('th', {}, 'Como está no PDF'), h('th', {}, 'Onde'), h('th', {}, 'Detalhe'))),
        h(
          'tbody',
          {},
          shown.map(([f, i]) =>
            h(
              'tr',
              { class: f.invalid ? 'is-invalid' : null },
              h('td', {}, h('span', { class: `dot dot--${FIELD_GROUP[f.type]}`, 'aria-hidden': 'true' }), FIELD_LABELS[f.type]),
              h('td', { class: 'mono' }, fieldValue(f)),
              h('td', { class: 'mono muted' }, f.raw),
              h('td', {}, h('button', { type: 'button', class: 'linkish', title: 'Mostrar no texto', onclick: () => ((state.tab = 'texto'), (state.focus = i), renderDetail()) }, `pág. ${f.page}, linha ${f.line}`)),
              h('td', { class: 'small' }, f.invalid ? h('span', { class: 'bad' }, `Não confere: ${fieldDetail(f)}`) : fieldDetail(f)),
            ),
          ),
        ),
      ),
    ),
  ];
}

function tablesPanel(doc) {
  const r = doc.result;
  if (!r.tables.length) return h('p', { class: 'empty' }, 'Nenhuma tabela encontrada. Tabela, aqui, é um bloco de 3 ou mais linhas com as mesmas colunas alinhadas.');
  return r.tables.map((t) => {
    const totals = columnTotals(t);
    const hasTotals = totals.some(Boolean);
    // Coluna de dinheiro (somada ou não, como o saldo) fica alinhada à direita.
    const money = t.columns.map((_, ci) => {
      const vals = t.rows.map((r) => r[ci]).filter(Boolean);
      return vals.length > 0 && vals.every((v) => /^\(?-?(?:R\$\s*)?-?[\d.]+,\d{2}-?\)?(?:\s?[DC])?$/.test(v));
    });
    const pages = t.pages.length > 1 ? `páginas ${t.pages[0]} a ${t.pages.at(-1)}` : `página ${t.pages[0]}`;
    return h(
      'section',
      { class: 'table-block', dataset: { table: t.index } },
      h(
        'div',
        { class: 'table-block__head' },
        h('h3', { class: 'section-title' }, `Tabela ${t.index}`, h('span', { class: 'muted' }, ` · ${pages} · ${plural(t.rows.length, 'linha', 'linhas')} · ${t.columns.length} colunas`)),
        h(
          'div',
          { class: 'table-block__actions' },
          h('button', { type: 'button', class: 'btn btn--small', onclick: () => copy([t.columns, ...t.rows].map((row) => row.join('\t')).join('\n'), 'Tabela') }, 'Copiar'),
          h('button', { type: 'button', class: 'btn btn--small btn--primary', onclick: () => download(`${baseName(doc.name)}-tabela-${t.index}.csv`, tableCsv(t), 'text/csv;charset=utf-8') }, 'Baixar CSV'),
        ),
      ),
      h(
        'div',
        { class: 'scroller' },
        h(
          'table',
          { class: 'grid grid--data' },
          h('thead', {}, h('tr', {}, t.columns.map((c, ci) => h('th', { class: money[ci] ? 'num' : null }, c)))),
          h('tbody', {}, t.rows.map((row) => h('tr', {}, row.map((cell, ci) => h('td', { class: money[ci] ? 'num mono' : null }, cell))))),
          hasTotals &&
            h(
              'tfoot',
              {},
              h(
                'tr',
                {},
                totals.map((tot, ci) =>
                  h(
                    'td',
                    { class: tot ? 'num mono' : null },
                    ci === 0 && !tot ? 'Soma' : tot ? [h('strong', {}, formatMoney(tot.sum)), tot.debits && tot.credits ? h('span', { class: 'tot-split' }, `entradas ${formatMoney(tot.credits)} · saídas ${formatMoney(tot.debits)}`) : null] : '',
                  ),
                ),
              ),
            ),
        ),
      ),
    );
  });
}

function textPanel(doc) {
  const r = doc.result;
  const fieldIndex = new Map(r.fields.map((f, i) => [f, i]));
  return [
    h(
      'div',
      { class: 'text-tools' },
      h('p', { class: 'legend' }, [['doc', 'CNPJ/CPF'], ['money', 'valores'], ['date', 'datas'], ['code', 'boleto e chave'], ['other', 'CEP, e-mail, telefone']].map(([g, l]) => h('span', { class: `legend__item` }, h('span', { class: `dot dot--${g}`, 'aria-hidden': 'true' }), l))),
      h(
        'div',
        { class: 'text-tools__actions' },
        h('button', { type: 'button', class: 'btn btn--small', onclick: () => copy(r.pages.map((p) => p.text).join('\n\n'), 'Texto') }, 'Copiar texto'),
        h('button', { type: 'button', class: 'btn btn--small', onclick: () => download(`${baseName(doc.name)}.txt`, r.pages.map((p) => `--- página ${p.number} ---\n${p.text}`).join('\n\n'), 'text/plain;charset=utf-8') }, 'Baixar .txt'),
      ),
    ),
    r.pages.map((p) => {
      const parts = [];
      let pos = 0;
      for (const f of p.fields) {
        if (f.start < pos) continue;
        parts.push(p.text.slice(pos, f.start));
        parts.push(h('mark', { class: `hl hl--${FIELD_GROUP[f.type]}${f.invalid ? ' hl--invalid' : ''}`, title: `${FIELD_LABELS[f.type]}${f.invalid ? ' (não confere)' : ''}`, dataset: { field: fieldIndex.get(f) } }, p.text.slice(f.start, f.end)));
        pos = f.end;
      }
      parts.push(p.text.slice(pos));
      return h('section', { class: 'page' }, h('h3', { class: 'page__label' }, `Página ${p.number}`), p.empty ? h('p', { class: 'empty' }, 'Página sem texto.') : h('pre', { class: 'page__text', tabindex: '0' }, parts));
    }),
  ];
}

// ───────────────────────── eventos ─────────────────────────

export function start() {
  $('#files').addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = '';
  });
  $('#folder').addEventListener('change', (e) => {
    addFiles(e.target.files);
    e.target.value = '';
  });
  $('#sample').addEventListener('click', loadSamples);
  $('#clear').addEventListener('click', () => {
    if (state.docs.some((d) => d.status === 'lendo')) return toast('Espere terminar a leitura.');
    state.docs = state.docs.filter((d) => d.status === 'fila');
    state.selected = state.docs[0]?.id ?? null;
    render();
  });
  $('#export-summary').addEventListener('click', () => download('garimpo-resumo.csv', summaryCsv(exportable()), 'text/csv;charset=utf-8'));
  $('#export-fields').addEventListener('click', () => download('garimpo-campos.csv', fieldsCsv(exportable()), 'text/csv;charset=utf-8'));
  $('#export-json').addEventListener('click', () => {
    const data = exportable().map((d) => (d.result ? toJson(d.name, d.result) : { arquivo: d.name, erro: d.error.message }));
    download('garimpo.json', JSON.stringify(data, null, 2), 'application/json');
  });

  // Soltar arquivos em qualquer lugar da janela.
  let depth = 0;
  const overlay = $('#overlay');
  window.addEventListener('dragenter', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    depth++;
    overlay.hidden = false;
  });
  window.addEventListener('dragleave', () => {
    if (--depth <= 0) {
      depth = 0;
      overlay.hidden = true;
    }
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    overlay.hidden = true;
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });
  render();
}

export const _state = state;

start();
