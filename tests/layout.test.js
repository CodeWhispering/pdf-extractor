import { describe, it, expect } from 'vitest';
import { buildLines, findTables, layoutText, normalizeItems } from '../shared/layout.js';

/** Item com largura aproximada (0,5 do tamanho por letra), y medido do topo. */
const it_ = (str, x, y, size = 10) => ({ str, x, y, w: str.length * size * 0.5, size });

describe('linhas e células', () => {
  it('letras soltas viram palavra; vão largo separa célula', () => {
    const items = [...'Total'].map((c, i) => it_(c, 50 + i * 5, 100)).concat(it_('1.234,56', 300, 100.4));
    const [line] = buildLines(items);
    expect(line.cells.map((c) => c.text)).toEqual(['Total', '1.234,56']);
  });

  it('converte o y do pdf.js e deixa texto girado para o fim', () => {
    const items = normalizeItems(
      [
        { str: 'Topo', transform: [10, 0, 0, 10, 50, 800], width: 20 },
        { str: '   ', transform: [10, 0, 0, 10, 80, 800], width: 5 },
        { str: 'CARIMBO', transform: [7, 7, -7, 7, 200, 400], width: 50 },
      ],
      842,
    );
    expect(items[0]).toMatchObject({ str: 'Topo', y: 42 });
    expect(items).toHaveLength(2);
    const lines = buildLines(items);
    expect(lines.at(-1)).toMatchObject({ rotated: true, text: 'CARIMBO' });
    expect(layoutText(lines)).toBe('Topo\n\nCARIMBO');
  });
});

describe('tabelas', () => {
  const rows = [
    ['Data', 'Histórico', 'Valor'],
    ['01/03', 'PIX recebido', '1.250,00'],
    ['02/03', 'Tarifa', '-12,90'],
    ['05/03', 'Compra no débito', '-87,35'],
  ];
  const right = (s, x2, y) => it_(s, x2 - s.length * 5, y);

  it('colunas com valores alinhados à direita e descrição quebrada em duas linhas', () => {
    const items = [it_('Extrato de março', 50, 40, 14)];
    rows.forEach((r, i) => items.push(it_(r[0], 50, 100 + i * 20), it_(r[1], 120, 100 + i * 20), right(r[2], 400, 100 + i * 20)));
    items.push(it_('Supermercado Bom Preço', 120, 171)); // continuação da 4ª linha
    const tables = findTables(buildLines(items));
    expect(tables).toHaveLength(1);
    expect(tables[0].columns).toEqual(['Data', 'Histórico', 'Valor']);
    expect(tables[0].rows).toEqual([
      ['01/03', 'PIX recebido', '1.250,00'],
      ['02/03', 'Tarifa', '-12,90'],
      ['05/03', 'Compra no débito Supermercado Bom Preço', '-87,35'],
    ]);
  });

  it('parágrafo não é tabela, nem um formulário de rótulo em cima e valor embaixo', () => {
    const para = ['Recebi de Fulano a importância de R$ 10,00', 'referente ao serviço prestado em março,', 'dando plena quitação.'].map((t, i) => it_(t, 50, 100 + i * 14));
    expect(findTables(buildLines(para))).toEqual([]);
    const form = [];
    [['Nome', 'CNPJ'], ['Fulano Ltda', '11.222.333/0001-81'], ['Endereço', 'CEP'], ['Rua A, 10', '13400-000'], ['Cidade', 'UF'], ['Piracicaba', '35']].forEach(([a, b], i) =>
      form.push(it_(a, 50, 100 + i * 14), it_(b, 300, 100 + i * 14)),
    );
    expect(findTables(buildLines(form))).toEqual([]);
  });
});
