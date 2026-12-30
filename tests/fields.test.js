import { describe, it, expect } from 'vitest';
import {
  isValidCnpj, isValidCpf, mod10, parseBankSlip, parseCollectionSlip, parseAccessKey, buildBankSlip, buildCollectionSlip,
  buildAccessKey, dueDateFromFactor, factorFromDate, toIsoDate, parseMoney, findFields,
} from '../shared/fields.js';

describe('documentos', () => {
  it('CNPJ numérico e alfanumérico (exemplo oficial da Receita: 12.ABC.345/01DE-35)', () => {
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11222333000181')).toBe(true);
    expect(isValidCnpj('11.222.333/0001-82')).toBe(false);
    expect(isValidCnpj('00.000.000/0000-00')).toBe(false);
    expect(isValidCnpj('12.ABC.345/01DE-35')).toBe(true);
    expect(isValidCnpj('12.ABC.345/01DE-36')).toBe(false);
  });

  it('CPF', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
  });
});

describe('boleto bancário', () => {
  it('módulo 10 do campo (o "00190.00009" do Banco do Brasil)', () => {
    expect(mod10('001900000')).toBe(9);
  });

  it('monta, confere e decodifica: banco, vencimento e valor', () => {
    const linha = buildBankSlip({ banco: '341', vencimento: '2026-12-20', valor: 1234.56, campoLivre: '1' });
    const p = parseBankSlip(linha, new Date('2026-12-01'));
    expect(p).toMatchObject({ ok: true, banco: '341', bancoNome: 'Itaú', vencimento: '2026-12-20', valor: 1234.56, moeda: 'BRL' });
    expect(p.codigoBarras).toHaveLength(44);
    expect(p.codigoBarras.slice(0, 4)).toBe('3419');
  });

  it('acusa o campo com dígito errado e o dígito geral', () => {
    const digits = buildBankSlip({ vencimento: '2026-12-20', valor: 10, campoLivre: '5' }).replace(/\D/g, '');
    const wrongField = digits.slice(0, 9) + ((Number(digits[9]) + 1) % 10) + digits.slice(10);
    expect(parseBankSlip(wrongField).erros).toEqual(['O dígito do 1º campo não confere.']);
    const wrongValue = digits.slice(0, 46) + ((Number(digits[46]) + 1) % 10);
    expect(parseBankSlip(wrongValue).erros).toEqual(['O dígito geral não confere.']);
  });

  it('fator de vencimento antes e depois da virada de 22/02/2025', () => {
    expect(dueDateFromFactor('1000', new Date('2000-06-01'))).toBe('2000-07-03');
    expect(dueDateFromFactor('9999', new Date('2025-01-10'))).toBe('2025-02-21');
    expect(dueDateFromFactor('1000', new Date('2025-02-10'))).toBe('2025-02-22');
    expect(factorFromDate('2025-02-22')).toBe('1000');
    expect(dueDateFromFactor('0000')).toBe(null);
  });
});

describe('arrecadação e NF-e', () => {
  it('conta de consumo (módulo 10) e tributo (módulo 11)', () => {
    const conta = parseCollectionSlip(buildCollectionSlip({ segmento: '3', ref: '6', valor: 286.51, livre: '77' }));
    expect(conta).toMatchObject({ ok: true, segmento: 'Energia elétrica e gás', valor: 286.51 });
    const tributo = parseCollectionSlip(buildCollectionSlip({ segmento: '5', ref: '8', valor: 99.9, livre: '123' }));
    expect(tributo).toMatchObject({ ok: true, segmento: 'Órgãos governamentais', valor: 99.9 });
    const bad = buildCollectionSlip({ segmento: '3', ref: '6', valor: 1, livre: '1' }).replace(/\D/g, '');
    expect(parseCollectionSlip(`${bad.slice(0, 5)}${(Number(bad[5]) + 1) % 10}${bad.slice(6)}`).ok).toBe(false);
  });

  it('chave de acesso: UF, mês, emitente, modelo, série e número', () => {
    const k = buildAccessKey({ uf: '35', aamm: '2611', cnpj: '12.345.678/0001-95', numero: 4821, serie: 2 });
    expect(parseAccessKey(k)).toMatchObject({ ok: true, uf: 'SP', emissao: '2026-11', cnpjEmitente: '12.345.678/0001-95', modelo: 'NF-e', serie: 2, numero: 4821 });
    expect(parseAccessKey(`${k.slice(0, 43)}${(Number(k[43]) + 1) % 10}`).ok).toBe(false);
  });
});

describe('datas e valores', () => {
  it('só datas que existem', () => {
    expect(toIsoDate(29, 2, 2028)).toBe('2028-02-29');
    expect(toIsoDate(29, 2, 2026)).toBe(null);
    expect(toIsoDate(5, 3, 26)).toBe('2026-03-05');
  });

  it('valores com os jeitos de escrever negativo', () => {
    expect(parseMoney('R$ 1.234,56')).toBe(1234.56);
    expect(parseMoney('-12,90')).toBe(-12.9);
    expect(parseMoney('12,90-')).toBe(-12.9);
    expect(parseMoney('(12,90)')).toBe(-12.9);
    expect(parseMoney('12,90 D')).toBe(-12.9);
    expect(parseMoney('12,90 C')).toBe(12.9);
    expect(parseMoney('12.90')).toBe(null);
  });
});

describe('findFields', () => {
  it('acha cada campo uma vez, com a linha, e a linha digitável não vira datas nem valores', () => {
    const linha = buildBankSlip({ vencimento: '2026-12-20', valor: 50, campoLivre: '9' });
    const text = [
      'Fornecedor X  CNPJ 11.222.333/0001-81  CPF 529.982.247-25',
      'Vencimento: 20/12/2026   Valor R$ 1.234,56   Data 31/02/2026',
      linha,
      'Emitido em 9 de dezembro de 2026, CEP 13400-000, (19) 99876-5432, Fulano@Example.COM',
    ].join('\n');
    const f = findFields(text, { reference: new Date('2026-12-01') });
    expect(f.map((x) => x.type)).toEqual(['cnpj', 'cpf', 'data', 'valor', 'boleto', 'data', 'cep', 'telefone', 'email']);
    expect(f.find((x) => x.type === 'boleto')).toMatchObject({ line: 3, info: { valor: 50 } });
    expect(f.find((x) => x.type === 'email').value).toBe('fulano@example.com');
    expect(f.filter((x) => x.type === 'data').map((x) => x.value)).toEqual(['2026-12-20', '2026-12-09']); // 31/02 fica de fora
  });

  it('CNPJ e CPF formatados com dígito errado aparecem marcados; número solto inválido, não', () => {
    const f = findFields('CNPJ 11.222.333/0001-82  CPF 111.222.333-44  pedido 12345678901234');
    expect(f.map((x) => [x.type, x.invalid ?? false])).toEqual([['cnpj', true], ['cpf', true]]);
  });
});
