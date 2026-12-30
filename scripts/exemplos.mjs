/**
 * Monta os PDFs de exemplo com o pdf-lib: boleto, DANFE, extrato, conta de energia, recibo e
 * uma página "digitalizada". Empresas, pessoas e números são FICTÍCIOS (os documentos são
 * gerados aqui, com CNPJ/CPF e linhas digitáveis calculados para terem dígitos válidos) e
 * cada página leva a marca "EXEMPLO FICTÍCIO".
 *
 * Usado pelo script gerar-exemplos.mjs e pelos testes.
 */
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import { deflateSync, crc32 } from 'node:zlib';
import { buildBankSlip, buildCollectionSlip, buildAccessKey, parseBankSlip, formatMoney } from '../shared/fields.js';

const INK = rgb(0.13, 0.12, 0.11);
const GREY = rgb(0.45, 0.43, 0.4);
const LINE = rgb(0.55, 0.53, 0.5);
const A4 = [595.28, 841.89];

export const FICTICIO = {
  condominio: { nome: 'Condomínio Residencial Jardim das Acácias', cnpj: '11.222.333/0001-81' },
  papelaria: { nome: 'Papelaria Exemplo Ltda', cnpj: '12.345.678/0001-95' },
  cliente: { nome: 'Escritório Modelo de Contabilidade Ltda', cnpj: '11.444.777/0001-61' },
  pessoa: { nome: 'Maria Exemplo da Silva', cpf: '529.982.247-25' },
};

async function setup() {
  const doc = await PDFDocument.create();
  doc.setProducer('Garimpo — gerador de exemplos');
  doc.setCreationDate(new Date('2026-12-01T12:00:00Z'));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  return { doc, font, bold };
}

/** Escreve texto com y medido do topo (mais natural para desenhar documentos). */
function writer(page, font, bold) {
  const H = page.getHeight();
  const t = (text, x, top, { size = 9, b = false, color = INK, right = false } = {}) => {
    const f = b ? bold : font;
    const w = f.widthOfTextAtSize(text, size);
    page.drawText(text, { x: right ? x - w : x, y: H - top, size, font: f, color });
  };
  const box = (x, top, w, h) => page.drawRectangle({ x, y: H - top - h, width: w, height: h, borderColor: LINE, borderWidth: 0.6 });
  const hline = (x1, x2, top, thickness = 0.6) => page.drawLine({ start: { x: x1, y: H - top }, end: { x: x2, y: H - top }, thickness, color: LINE });
  const stamp = () =>
    page.drawText('EXEMPLO FICTÍCIO', { x: 150, y: 260, size: 54, font: bold, color: rgb(0.85, 0.82, 0.76), rotate: degrees(35), opacity: 0.5 });
  return { t, box, hline, stamp, H };
}

/** Código de barras Intercalado 2 de 5 (o do boleto), desenhado com retângulos. */
function drawItf(page, digits, x, y, height) {
  const P = ['nnwwn', 'wnnnw', 'nwnnw', 'wwnnn', 'nnwnw', 'wnwnn', 'nwwnn', 'nnnww', 'wnnwn', 'nwnwn'];
  const n = 0.85;
  const w = n * 3;
  let cx = x;
  const bar = (wide, draw) => {
    const width = wide ? w : n;
    if (draw) page.drawRectangle({ x: cx, y, width, height, color: INK });
    cx += width;
  };
  // Começo: barra, espaço, barra, espaço (todos finos).
  [true, false, true, false].forEach((d) => bar(false, d));
  for (let i = 0; i < digits.length; i += 2) {
    const a = P[Number(digits[i])];
    const b = P[Number(digits[i + 1])];
    for (let k = 0; k < 5; k++) {
      bar(a[k] === 'w', true);
      bar(b[k] === 'w', false);
    }
  }
  bar(true, true);
  bar(false, false);
  bar(false, true);
}

// ───────────────────────── boleto ─────────────────────────

export async function boletoPdf({ vencimento = '2026-12-20', valor = 1187.4, linha } = {}) {
  const { doc, font, bold } = await setup();
  doc.setTitle('Boleto — taxa condominial dezembro/2026');
  const page = doc.addPage(A4);
  const { t, box, hline, stamp } = writer(page, font, bold);
  const L = 40;
  const R = 555;
  const line = linha ?? buildBankSlip({ banco: '001', vencimento, valor, campoLivre: '0000003456789000001201712' });
  const info = parseBankSlip(line);
  const venc = vencimento.split('-').reverse().join('/');
  const money = formatMoney(valor).replace(/\s/g, ' ');

  t('Recibo do Pagador', L, 50, { size: 13, b: true });
  t(FICTICIO.condominio.nome, L, 72, { size: 10, b: true });
  t(`CNPJ: ${FICTICIO.condominio.cnpj}`, L, 86);
  t('Rua das Acácias, 120 — Jardim Primavera — Piracicaba/SP — CEP 13400-000', L, 99);
  box(L, 112, R - L, 70);
  t('Pagador', L + 6, 124, { size: 7, color: GREY });
  t(`${FICTICIO.pessoa.nome} — Apto 42, Bloco B`, L + 6, 137);
  t(`CPF: ${FICTICIO.pessoa.cpf}`, L + 6, 150);
  t('Referência: taxa condominial de dezembro/2026', L + 6, 163);
  t('Vencimento', 400, 124, { size: 7, color: GREY });
  t(venc, 400, 137, { b: true });
  t('Valor do documento', 400, 150, { size: 7, color: GREY });
  t(money, 400, 163, { b: true });
  t('Composição da cobrança', L, 205, { size: 10, b: true });
  const comp = [
    ['Descrição', 'Valor'],
    ['Taxa condominial', '890,00'],
    ['Fundo de reserva (10%)', '89,00'],
    ['Rateio de água — leitura 11/2026', '158,40'],
    ['Taxa de manutenção do elevador', '50,00'],
  ];
  comp.forEach(([d, v], i) => {
    t(d, L, 225 + i * 15, { b: i === 0 });
    t(v, 300, 225 + i * 15, { b: i === 0, right: true });
  });
  hline(L, 300, 300);
  t('Total', L, 313, { b: true });
  t('1.187,40', 300, 313, { b: true, right: true });

  hline(L, R, 360, 0.4);
  t('- - - - - - - - - - - - - - - - - - - - - - corte aqui - - - - - - - - - - - - - - - - - - - - - -', L, 357, { size: 7, color: GREY });

  // Ficha de compensação
  t('Banco do Brasil', L, 392, { size: 12, b: true });
  t('001-9', 160, 392, { size: 12, b: true });
  t(info.linha, R, 392, { size: 11, b: true, right: true });
  const rows = [
    [['Local de pagamento', 'Pagável em qualquer banco até o vencimento', 360], ['Vencimento', venc, 155]],
    [['Beneficiário', `${FICTICIO.condominio.nome} — CNPJ ${FICTICIO.condominio.cnpj}`, 360], ['Agência / Código do beneficiário', '3456-7 / 89000-1', 155]],
    [['Data do documento', '01/12/2026', 90], ['Nº do documento', '2026/12-042', 90], ['Espécie doc.', 'DM', 60], ['Aceite', 'N', 40], ['Data processamento', '01/12/2026', 80], ['Nosso número', '00034567890001201712', 155]],
    [['Uso do banco', '', 90], ['Carteira', '17', 60], ['Espécie', 'R$', 90], ['Quantidade', '', 60], ['Valor', '', 60], ['(=) Valor do documento', money, 155]],
  ];
  let top = 402;
  for (const row of rows) {
    let x = L;
    for (const [label, value, w] of row) {
      box(x, top, w, 26);
      t(label, x + 4, top + 9, { size: 6.5, color: GREY });
      if (value) t(value, x + 4, top + 21, { size: 8.5 });
      x += w;
    }
    top += 26;
  }
  box(L, top, 360, 70);
  t('Instruções (texto de responsabilidade do beneficiário)', L + 4, top + 9, { size: 6.5, color: GREY });
  t('Após o vencimento, multa de 2% e juros de 1% ao mês.', L + 4, top + 24);
  t('Não receber após 60 dias do vencimento.', L + 4, top + 37);
  box(L + 360, top, 155, 70);
  t('(-) Desconto / Abatimento', L + 364, top + 9, { size: 6.5, color: GREY });
  t('(=) Valor cobrado', L + 364, top + 45, { size: 6.5, color: GREY });
  top += 70;
  box(L, top, R - L, 44);
  t('Pagador', L + 4, top + 9, { size: 6.5, color: GREY });
  t(`${FICTICIO.pessoa.nome} — CPF ${FICTICIO.pessoa.cpf}`, L + 4, top + 22);
  t('Rua das Acácias, 120, Apto 42 B — Piracicaba/SP — CEP 13400-000', L + 4, top + 35);
  top += 54;
  drawItf(page, info.codigoBarras, L, page.getHeight() - top - 50, 50);
  t('Autenticação mecânica — Ficha de Compensação', R, top + 64, { size: 7, color: GREY, right: true });
  stamp();
  return doc.save();
}

// ───────────────────────── DANFE ─────────────────────────

export const DANFE_ITENS = [
  ['1001', 'Caderno universitário 10 matérias 200 folhas capa dura', '4820.20.00', 'UN', '24', '27,90', '669,60'],
  ['1002', 'Caneta esferográfica azul 1.0mm — caixa com 50', '9608.10.00', 'CX', '6', '42,50', '255,00'],
  ['1003', 'Papel sulfite A4 75g — resma 500 folhas', '4802.56.10', 'RS', '40', '26,99', '1.079,60'],
  ['1004', 'Grampeador de mesa 26/6 para 25 folhas', '8472.90.30', 'UN', '3', '64,90', '194,70'],
  ['1005', 'Pasta suspensa marmorizada com visor e etiqueta', '4820.30.00', 'UN', '100', '2,35', '235,00'],
];

export async function danfePdf() {
  const { doc, font, bold } = await setup();
  doc.setTitle('DANFE — NF-e 4.821');
  const page = doc.addPage(A4);
  const { t, box, hline, stamp } = writer(page, font, bold);
  const L = 40;
  const R = 555;
  const chave = buildAccessKey({ uf: '35', aamm: '2611', cnpj: FICTICIO.papelaria.cnpj, numero: 4821, serie: 1, codigo: '73019468' });
  box(L, 40, 250, 80);
  t(FICTICIO.papelaria.nome, L + 8, 60, { size: 11, b: true });
  t('Av. Independência, 1500 — Centro', L + 8, 76);
  t('Piracicaba/SP — CEP 13416-000', L + 8, 89);
  t('Fone: (19) 3422-1188', L + 8, 102);
  box(290, 40, 90, 80);
  t('DANFE', 335, 58, { size: 13, b: true, right: false });
  t('Documento Auxiliar da', 296, 72, { size: 6.5 });
  t('Nota Fiscal Eletrônica', 296, 81, { size: 6.5 });
  t('1 - Saída', 296, 95, { size: 7 });
  t('Nº 000.004.821  Série 1', 296, 108, { size: 7, b: true });
  box(380, 40, 175, 80);
  t('Controle do fisco', 386, 52, { size: 6.5, color: GREY });
  t('Consulta de autenticidade no portal nacional', 386, 96, { size: 6.5 });
  t('da NF-e: www.nfe.fazenda.gov.br/portal', 386, 105, { size: 6.5 });
  const field = (label, value, x, top, w) => {
    box(x, top, w, 24);
    t(label, x + 4, top + 8, { size: 6.5, color: GREY });
    t(value, x + 4, top + 19, { size: 8.5 });
  };
  field('Chave de acesso', chave.replace(/(\d{4})(?=\d)/g, '$1 '), L, 124, R - L);
  field('Natureza da operação', 'Venda de mercadoria adquirida de terceiros', L, 148, 330);
  field('Protocolo de autorização de uso', '135260004821993 — 28/11/2026 10:42', 370, 148, 185);
  field('Inscrição estadual', '535.108.442.116', L, 172, 165);
  field('CNPJ', FICTICIO.papelaria.cnpj, 205, 172, 165);
  field('Data de emissão', '28/11/2026', 370, 172, 185);

  t('DESTINATÁRIO / REMETENTE', L, 210, { size: 7, b: true });
  field('Nome / Razão social', FICTICIO.cliente.nome, L, 214, 330);
  field('CNPJ / CPF', FICTICIO.cliente.cnpj, 370, 214, 185);
  field('Endereço', 'Rua Governador Pedro de Toledo, 845, sala 3', L, 238, 330);
  field('CEP', '13400-060', 370, 238, 185);

  t('DADOS DOS PRODUTOS / SERVIÇOS', L, 280, { size: 7, b: true });
  const cols = [
    ['Código', L, 'l'],
    ['Descrição do produto', L + 42, 'l'],
    ['NCM', 330, 'l'],
    ['Un', 382, 'l'],
    ['Qtd', 425, 'r'],
    ['Valor unit.', 480, 'r'],
    ['Valor total', R, 'r'],
  ];
  hline(L, R, 286);
  cols.forEach(([h, x, a]) => t(h, x, 297, { size: 7.5, b: true, right: a === 'r' }));
  hline(L, R, 302);
  let top = 315;
  const wrap = (s, max) => {
    const words = s.split(' ');
    const out = [''];
    for (const w of words) {
      if (font.widthOfTextAtSize(`${out.at(-1)} ${w}`.trim(), 8) > max) out.push(w);
      else out[out.length - 1] = `${out.at(-1)} ${w}`.trim();
    }
    return out;
  };
  for (const item of DANFE_ITENS) {
    const desc = wrap(item[1], 175);
    [item[0], desc[0], item[2], item[3], item[4], item[5], item[6]].forEach((v, i) => t(v, cols[i][1], top, { size: 8, right: cols[i][2] === 'r' }));
    for (const extra of desc.slice(1)) {
      top += 11;
      t(extra, cols[1][1], top, { size: 8 });
    }
    top += 15;
  }
  hline(L, R, top - 6);

  t('CÁLCULO DO IMPOSTO', L, top + 14, { size: 7, b: true });
  const totals = [
    ['Base de cálculo do ICMS', '2.433,90'],
    ['Valor do ICMS', '438,10'],
    ['Valor do frete', '0,00'],
    ['Valor total dos produtos', '2.433,90'],
    ['Valor total da nota', '2.433,90'],
  ];
  let x = L;
  totals.forEach(([label, value]) => {
    box(x, top + 18, 103, 26);
    t(label, x + 4, top + 27, { size: 6, color: GREY });
    t(value, x + 99, top + 39, { size: 8.5, b: label === 'Valor total da nota', right: true });
    x += 103;
  });
  t('INFORMAÇÕES COMPLEMENTARES', L, top + 66, { size: 7, b: true });
  t('Pedido de compra 7781. Documento emitido por ME ou EPP optante pelo Simples Nacional.', L, top + 80, { size: 8 });
  t('Vencimento da duplicata: 28/12/2026 — R$ 2.433,90', L, top + 92, { size: 8 });
  stamp();
  return doc.save();
}

// ───────────────────────── extrato ─────────────────────────

export const EXTRATO = [
  ['01/11/2026', 'Saldo anterior', '', '', '4.218,77'],
  ['03/11/2026', 'PIX recebido|Escritório Modelo de Contabilidade', '831244', '3.200,00', '7.418,77'],
  ['04/11/2026', 'Pagamento de boleto|Condomínio Residencial Jardim das Acácias', '000912', '-1.187,40', '6.231,37'],
  ['05/11/2026', 'Tarifa pacote de serviços', '', '-39,90', '6.191,47'],
  ['08/11/2026', 'Compra no débito|Supermercado Bom Preço', '552190', '-412,36', '5.779,11'],
  ['10/11/2026', 'TED enviada|Papelaria Exemplo Ltda', '000774', '-2.433,90', '3.345,21'],
  ['12/11/2026', 'Rendimento poupança automática', '', '18,44', '3.363,65'],
  ['15/11/2026', 'PIX enviado|Maria Exemplo da Silva', '903311', '-250,00', '3.113,65'],
  ['18/11/2026', 'Conta de energia — débito automático', '118340', '-286,51', '2.827,14'],
  ['20/11/2026', 'PIX recebido|Cliente avulso', '771029', '1.450,00', '4.277,14'],
  ['22/11/2026', 'Compra no débito|Farmácia Saúde Já', '660231', '-87,90', '4.189,24'],
  ['25/11/2026', 'Salário|Empresa fictícia de exemplo', '000001', '5.600,00', '9.789,24'],
  ['26/11/2026', 'Fatura do cartão de crédito', '448120', '-3.904,18', '5.885,06'],
  ['27/11/2026', 'PIX enviado|Aluguel novembro', '903980', '-1.900,00', '3.985,06'],
  ['28/11/2026', 'Seguro residencial', '201188', '-64,30', '3.920,76'],
  ['29/11/2026', 'IOF', '', '-1,12', '3.919,64'],
  ['30/11/2026', 'Saldo do dia', '', '', '3.919,64'],
];

export async function extratoPdf() {
  const { doc, font, bold } = await setup();
  doc.setTitle('Extrato de conta corrente — novembro/2026');
  const L = 40;
  const R = 555;
  const cols = [['Data', L, 'l'], ['Histórico', 112, 'l'], ['Documento', 345, 'l'], ['Valor (R$)', 475, 'r'], ['Saldo (R$)', R, 'r']];
  const perPage = [10, 7];
  let k = 0;
  perPage.forEach((count, pi) => {
    const page = doc.addPage(A4);
    const { t, hline, stamp } = writer(page, font, bold);
    t('Banco Exemplo S.A.', L, 50, { size: 13, b: true });
    t('Extrato de conta corrente', L, 68, { size: 10 });
    t(`Página ${pi + 1} de ${perPage.length}`, R, 50, { size: 8, right: true, color: GREY });
    t(`Cliente: ${FICTICIO.pessoa.nome}`, L, 92);
    t(`CPF: ${FICTICIO.pessoa.cpf}`, L, 105);
    t('Agência: 0001   Conta: 12345-6', 330, 92);
    t('Período: 01/11/2026 a 30/11/2026', 330, 105);
    hline(L, R, 122);
    cols.forEach(([h, x, a]) => t(h, x, 134, { size: 8, b: true, right: a === 'r' }));
    hline(L, R, 140);
    let top = 154;
    for (let i = 0; i < count; i++, k++) {
      const [date, hist, docn, val, bal] = EXTRATO[k];
      const [h1, h2] = hist.split('|');
      [date, h1, docn, val, bal].forEach((v, c) => v && t(v, cols[c][1], top, { size: 8.5, right: cols[c][2] === 'r' }));
      if (h2) {
        top += 11;
        t(h2, cols[1][1], top, { size: 8.5, color: GREY });
      }
      top += 17;
    }
    if (pi === perPage.length - 1) {
      hline(L, R, top - 6);
      t('Total de créditos', 300, top + 10, { size: 8.5 });
      t('R$ 10.268,44', R, top + 10, { size: 8.5, b: true, right: true });
      t('Total de débitos', 300, top + 24, { size: 8.5 });
      t('R$ 10.567,57', R, top + 24, { size: 8.5, b: true, right: true });
      t('Saldo final', 300, top + 38, { size: 8.5 });
      t('R$ 3.919,64', R, top + 38, { size: 8.5, b: true, right: true });
    }
    t('SAC 0800 000 0000 — Ouvidoria 0800 000 0001 (números fictícios)', L, 800, { size: 7, color: GREY });
    stamp();
  });
  return doc.save();
}

// ───────────────────────── conta de energia ─────────────────────────

export async function contaEnergiaPdf() {
  const { doc, font, bold } = await setup();
  doc.setTitle('Conta de energia — novembro/2026');
  const page = doc.addPage(A4);
  const { t, box, stamp } = writer(page, font, bold);
  const L = 40;
  const R = 555;
  const linha = buildCollectionSlip({ segmento: '3', ref: '6', valor: 286.51, empresa: '0048', livre: '2026111800001183400000000' });
  t('Distribuidora de Energia Exemplo S.A.', L, 52, { size: 13, b: true });
  t('CNPJ 11.444.777/0001-61 — Fatura de energia elétrica', L, 68);
  box(L, 84, R - L, 60);
  t('Titular', L + 6, 96, { size: 7, color: GREY });
  t(FICTICIO.pessoa.nome, L + 6, 109);
  t('Rua das Acácias, 120, Apto 42 B — CEP 13400-000', L + 6, 122);
  t('Instalação: 3012345678', L + 6, 135);
  t('Mês de referência', 380, 96, { size: 7, color: GREY });
  t('NOV/2026', 380, 109, { b: true });
  t('Vencimento', 470, 96, { size: 7, color: GREY });
  t('18/12/2026', 470, 109, { b: true });
  t('Total a pagar', 380, 124, { size: 7, color: GREY });
  t('R$ 286,51', 380, 137, { b: true, size: 11 });

  t('Histórico de consumo', L, 172, { size: 10, b: true });
  const hist = [['Mês', 'Consumo (kWh)', 'Dias'], ['JUN/2026', '231', '30'], ['JUL/2026', '248', '31'], ['AGO/2026', '226', '31'], ['SET/2026', '239', '30'], ['OUT/2026', '262', '31'], ['NOV/2026', '284', '30']];
  hist.forEach((r, i) => {
    t(r[0], L, 190 + i * 14, { b: i === 0, size: 8.5 });
    t(r[1], 190, 190 + i * 14, { b: i === 0, size: 8.5, right: true });
    t(r[2], 250, 190 + i * 14, { b: i === 0, size: 8.5, right: true });
  });
  t('Itens da fatura', 300, 172, { size: 10, b: true });
  const items = [['Descrição', 'Valor (R$)'], ['Consumo 284 kWh', '231,46'], ['Bandeira tarifária amarela', '5,31'], ['Contribuição de iluminação pública', '18,90'], ['ICMS', '30,84']];
  items.forEach((r, i) => {
    t(r[0], 300, 190 + i * 14, { b: i === 0, size: 8.5 });
    t(r[1], R, 190 + i * 14, { b: i === 0, size: 8.5, right: true });
  });
  t('Pague com o código abaixo em bancos, lotéricas ou aplicativos:', L, 320, { size: 8.5 });
  t(linha, L, 338, { size: 11, b: true });
  stamp();
  return doc.save();
}

// ───────────────────────── recibo ─────────────────────────

export async function reciboPdf() {
  const { doc, font, bold } = await setup();
  doc.setTitle('Recibo de prestação de serviço');
  const page = doc.addPage(A4);
  const { t, hline, stamp } = writer(page, font, bold);
  const L = 60;
  t('RECIBO', L, 80, { size: 18, b: true });
  t('Nº 0187', 535, 80, { size: 11, right: true });
  t('Valor: R$ 1.850,00', 535, 100, { size: 11, b: true, right: true });
  const para = [
    `Recebi de ${FICTICIO.cliente.nome}, inscrita no CNPJ ${FICTICIO.cliente.cnpj},`,
    'a importância de R$ 1.850,00 (mil oitocentos e cinquenta reais), referente à',
    'manutenção preventiva de 12 computadores e reconfiguração da rede interna do escritório,',
    'realizada entre 23/11/2026 e 27/11/2026, dando plena e geral quitação pelo serviço prestado.',
  ];
  para.forEach((l, i) => t(l, L, 150 + i * 18, { size: 10.5 }));
  t('Piracicaba, 30 de novembro de 2026.', L, 260, { size: 10.5 });
  hline(L, 330, 330);
  t(FICTICIO.pessoa.nome, L, 345, { size: 10 });
  t(`CPF ${FICTICIO.pessoa.cpf}`, L, 359, { size: 10 });
  t('Contato: maria.exemplo@example.com — (19) 99876-5432', L, 373, { size: 9, color: GREY });
  stamp();
  return doc.save();
}

// ───────────────────────── digitalizado ─────────────────────────

/** PNG em tons de cinza feito à mão: papel com ruído e faixas escuras imitando linhas de texto. */
export function scanPng(w = 420, h = 594) {
  let seed = 7;
  const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const raw = Buffer.alloc((w + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w + 1)] = 0;
    const textRow = y > 60 && y < 520 && y % 22 < 6;
    const len = 60 + ((y * 37) % 260);
    for (let x = 0; x < w; x++) {
      let v = 236 + rand() * 14;
      if (textRow && x > 40 && x < 40 + len && rand() > 0.35) v = 40 + rand() * 60;
      if (y > 30 && y < 46 && x > 40 && x < 220) v = 30 + rand() * 30;
      raw[y * (w + 1) + 1 + x] = v;
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bits
  ihdr[9] = 0; // tons de cinza
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export async function digitalizadoPdf() {
  const doc = await PDFDocument.create();
  doc.setProducer('Garimpo — gerador de exemplos');
  doc.setTitle('Documento digitalizado');
  const png = await doc.embedPng(scanPng());
  const page = doc.addPage(A4);
  page.drawImage(png, { x: 0, y: 0, width: A4[0], height: A4[1] });
  return doc.save();
}

export const EXEMPLOS = {
  'boleto-condominio.pdf': boletoPdf,
  'danfe-papelaria.pdf': danfePdf,
  'extrato-novembro.pdf': extratoPdf,
  'conta-energia.pdf': contaEnergiaPdf,
  'recibo-servico.pdf': reciboPdf,
  'digitalizado.pdf': digitalizadoPdf,
};
