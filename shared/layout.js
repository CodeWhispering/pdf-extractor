/**
 * Reconstrói linhas, colunas e tabelas a partir dos pedaços de texto soltos que o PDF
 * guarda (cada pedaço tem posição e tamanho, mas o PDF não sabe o que é "linha" ou
 * "tabela"). Funções puras: recebem os itens já normalizados e não dependem do pdf.js.
 *
 * Item normalizado: { str, x, y, w, size }, com y medido de cima para baixo (linha de base).
 */

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/** Converte os itens do getTextContent do pdf.js (y de baixo para cima) no formato acima. */
export function normalizeItems(items, pageHeight) {
  const out = [];
  for (const it of items) {
    if (!it.str || !it.str.trim()) continue;
    const [a, b, c, d, e, f] = it.transform;
    if (Math.abs(b) > 0.01 || Math.abs(c) > 0.01) {
      // Texto girado (carimbo, lateral do boleto): entra no fim, sem posição de coluna.
      out.push({ str: it.str, x: 0, y: Infinity, w: 0, size: Math.hypot(a, b) || 1, rotated: true });
      continue;
    }
    const size = Math.abs(d) || Math.abs(a) || it.height || 1;
    out.push({ str: it.str, x: e, y: pageHeight - f, w: it.width, size });
  }
  return out;
}

/**
 * Agrupa os itens em linhas (mesma linha de base, com tolerância) e cada linha em células:
 * pedaços colados viram uma palavra, espaços normais juntam palavras, e um vão largo
 * (mais que ~1,2 vez o tamanho da letra) separa células — é o que distingue colunas.
 */
export function buildLines(items) {
  const flat = items.filter((i) => !i.rotated).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows = [];
  for (const it of flat) {
    const row = rows.at(-1);
    if (row && Math.abs(it.y - row.y) <= Math.min(row.size, it.size) * 0.45) row.items.push(it);
    else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  const lines = rows.map((row) => {
    row.items.sort((a, b) => a.x - b.x);
    const size = median(row.items.map((i) => i.size));
    const cells = [];
    let cur = null;
    for (const it of row.items) {
      const gap = cur ? it.x - cur.x2 : Infinity;
      if (cur && gap < size * 1.2) {
        const glue = gap < size * 0.12 || /\s$/.test(cur.text) || /^\s/.test(it.str) ? '' : ' ';
        cur.text += glue + it.str;
        cur.x2 = Math.max(cur.x2, it.x + it.w);
        cur.size = Math.max(cur.size, it.size);
      } else {
        cur = { text: it.str, x: it.x, x2: it.x + it.w, size: it.size };
        cells.push(cur);
      }
    }
    for (const c of cells) c.text = c.text.replace(/\s+/g, ' ').trim();
    return { y: row.y, size, cells: cells.filter((c) => c.text), text: cells.map((c) => c.text).join(' ').replace(/\s+/g, ' ').trim() };
  });
  const rotated = items.filter((i) => i.rotated).map((i) => i.str.trim());
  if (rotated.length) lines.push({ y: Infinity, size: 0, rotated: true, cells: rotated.map((t) => ({ text: t, x: 0, x2: 0 })), text: rotated.join(' ') });
  return lines;
}

/**
 * Texto "com layout": cada célula na coluna de caracteres proporcional à posição dela, como
 * o pdftotext -layout. Bom para ler e copiar; os campos são buscados nele.
 */
export function layoutText(lines) {
  const sizes = lines.filter((l) => !l.rotated).map((l) => l.size);
  const charW = (median(sizes) || 10) * 0.5;
  const out = [];
  const tail = [];
  let prevY = null;
  let prevSize = 0;
  for (const line of lines) {
    if (line.rotated) {
      tail.push('', line.text); // texto girado (carimbo) vai para o fim, sem recuo
      continue;
    }
    if (prevY !== null && line.y - prevY > Math.max(prevSize, line.size) * 2.2) out.push('');
    let s = '';
    for (const c of line.cells) {
      const col = Math.round(c.x / charW);
      const pad = s ? Math.max(s.length + (c === line.cells[0] ? 0 : 2), col) : col;
      s = s.padEnd(pad, ' ') + c.text;
    }
    // Sem a margem esquerda comum, o texto começa na coluna 0.
    out.push(s);
    prevY = line.y;
    prevSize = line.size;
  }
  const indent = Math.min(...out.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return [...out.map((l) => l.slice(Number.isFinite(indent) ? indent : 0).trimEnd()), ...tail].join('\n');
}

const overlap = (a1, a2, b1, b2) => Math.max(0, Math.min(a2, b2) - Math.max(a1, b1));

/**
 * Acha tabelas: trechos de linhas seguidas com 2 ou mais células alinhadas nas mesmas
 * colunas. As colunas saem das linhas "completas" (o número de células mais comum); linhas
 * com menos células são encaixadas pela sobreposição horizontal, e uma linha que só tem
 * texto numa coluna do meio é continuação da anterior (descrição quebrada em duas linhas).
 */
export function findTables(lines, { minRows = 3 } = {}) {
  const flat = lines.filter((l) => !l.rotated);
  const tables = [];
  let i = 0;
  while (i < flat.length) {
    if (flat[i].cells.length < 2) {
      i++;
      continue;
    }
    // Junta o trecho: linhas próximas umas das outras, com 2+ células ou continuação.
    const run = [flat[i]];
    let j = i + 1;
    while (j < flat.length) {
      const prev = run.at(-1);
      const l = flat[j];
      if (l.y - prev.y > Math.max(prev.size, l.size) * 2.6) break;
      if (l.cells.length >= 2) run.push(l);
      else if (j + 1 < flat.length && flat[j + 1].cells.length >= 2 && flat[j + 1].y - l.y <= l.size * 2.6) run.push(l);
      else if (l.cells.length === 1 && run.length >= 2 && isContinuation(l, run)) run.push(l);
      else break;
      j++;
    }
    const table = shapeTable(run);
    if (table?.form) i = j; // região de formulário inteira fica de fora
    else if (table && table.rows.length >= minRows) {
      tables.push(table);
      i = j;
    } else i++;
  }
  return tables;
}

/** Linha de uma célula só cuja posição cai dentro de uma coluna que não é a primeira. */
function isContinuation(line, run) {
  const full = run.filter((l) => l.cells.length >= 2);
  if (!full.length) return false;
  const firstX2 = Math.max(...full.map((l) => l.cells[0].x2));
  const c = line.cells[0];
  const lastX2 = Math.max(...full.map((l) => l.cells.at(-1).x2));
  return c.x > firstX2 && c.x2 <= lastX2 + line.size;
}

function shapeTable(run) {
  const counts = new Map();
  for (const l of run) if (l.cells.length >= 2) counts.set(l.cells.length, (counts.get(l.cells.length) ?? 0) + 1);
  if (!counts.size) return null;
  // Número de colunas: o mais comum; no empate, o maior.
  const k = [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0][0];
  const ref = run.filter((l) => l.cells.length === k);
  if (ref.length < 3) return null;
  // Linhas com mais células que as colunas não cabem: se forem muitas, é um formulário, não tabela.
  const misfit = run.filter((l) => l.cells.length > k).length;
  if (misfit / run.length > 0.2) return null;
  const cols = Array.from({ length: k }, (_, c) => ({
    x: Math.min(...ref.map((l) => l.cells[c].x)),
    x2: Math.max(...ref.map((l) => l.cells[c].x2)),
  }));
  for (let c = 1; c < k; c++) if (cols[c].x < cols[c - 1].x2 - 1) return null; // colunas se cruzam: não é tabela

  const rows = [];
  for (const l of run) {
    const row = Array(k).fill('');
    for (const cell of l.cells) {
      let best = -1;
      let bestOv = 0;
      cols.forEach((col, c) => {
        const ov = overlap(cell.x, cell.x2, col.x, col.x2);
        if (ov > bestOv) [best, bestOv] = [c, ov];
      });
      if (best === -1) {
        // Sem sobreposição: a coluna mais próxima.
        const mid = (cell.x + cell.x2) / 2;
        best = cols.reduce((b, col, c) => (Math.abs((col.x + col.x2) / 2 - mid) < Math.abs((cols[b].x + cols[b].x2) / 2 - mid) ? c : b), 0);
      }
      row[best] = row[best] ? `${row[best]} ${cell.text}` : cell.text;
    }
    const prev = rows.at(-1);
    if (prev && !row[0] && row.filter(Boolean).length === 1 && l.cells.length === 1) {
      // Continuação: soma o texto na mesma coluna da linha anterior.
      row.forEach((v, c) => {
        if (v) prev.cells[c] = prev.cells[c] ? `${prev.cells[c]} ${v}` : v;
      });
      continue;
    }
    rows.push({ y: l.y, cells: row });
  }
  // Formulário (caixas com rótulo em cima e valor embaixo) não é tabela: linhas só de texto
  // seguidas de linhas com números, várias vezes.
  const hasDigit = (r) => r.cells.some((c) => /\d/.test(c));
  let alternations = 0;
  for (let r = 0; r + 1 < rows.length; r++) if (!hasDigit(rows[r]) && hasDigit(rows[r + 1])) alternations++;
  if (alternations >= 2 && (alternations * 2) / rows.length >= 0.4) return { form: true };
  // "Cliente: Fulano    Agência: 0001" em várias linhas também é formulário.
  const filled = rows.flatMap((r) => r.cells).filter(Boolean);
  if (filled.filter((c) => /^[^:\d]{2,30}:\s/.test(c)).length / filled.length >= 0.5) return { form: true };
  // Cabeçalho: a primeira linha completa e sem números entre as duas primeiras; uma linha
  // incompleta antes dele é título ("Histórico de consumo") e sai da tabela.
  const isHeader = (r) => r && r.cells.every((c) => c && !/\d/.test(c));
  const h = isHeader(rows[0]) ? 0 : isHeader(rows[1]) && rows[0].cells.filter(Boolean).length < k ? 1 : -1;
  const header = h >= 0 ? rows[h].cells : null;
  const body = rows.slice(h + 1);
  return {
    columns: header ?? rows[0].cells.map((_, c) => `Coluna ${c + 1}`),
    hasHeader: Boolean(header),
    rows: body.map((r) => r.cells),
    top: run[0].y,
    lineYs: run.map((l) => l.y),
  };
}
