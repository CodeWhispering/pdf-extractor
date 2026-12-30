![Garimpo: extrator de PDF](.github/banner.png)

# Garimpo: extrator de PDF

[![Testes](https://github.com/CodeWhispering/pdf-extractor/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/pdf-extractor/actions/workflows/testes.yml)

O Garimpo tira os dados de dentro de PDFs: boletos, notas fiscais (DANFE), extratos, contas e recibos. Ele entrega três coisas:

- **o texto com as colunas no lugar**;
- **as tabelas prontas para planilha** (CSV no jeito do Excel brasileiro);
- **os campos brasileiros conferidos**: CNPJ (inclusive o novo alfanumérico), CPF, datas, valores em reais, linha digitável de boleto e chave de acesso de NF-e.

Todo campo é validado antes de entrar no resultado, pelo dígito verificador ou pela data existir no calendário. Por isso uma linha digitável com um número errado vira **aviso**, e não um boleto "válido".

Funciona de dois jeitos:

- **no navegador**: o arquivo é lido ali mesmo e **não é enviado para lugar nenhum**;
- **pela linha de comando**: lê uma pasta inteira e grava um resumo em CSV.

![Garimpo — boleto com a linha digitável decodificada e os rótulos encontrados](screenshots/desktop.png)

## O que ele reconhece

| Campo | Como confere | O que decodifica |
|---|---|---|
| **Linha digitável de boleto bancário** (47 números) | Módulo 10 de cada campo e módulo 11 do código de barras | Banco, valor, **vencimento** e o código de barras de 44 números. O fator de vencimento "virou" em 22/02/2025; o Garimpo escolhe a data certa entre as duas possíveis |
| **Boleto de arrecadação** (contas de consumo e tributos, 48 números) | Módulo 10 ou 11, conforme o 3º dígito | Segmento (energia, saneamento, prefeitura…) e valor |
| **Chave de acesso** (NF-e, NFC-e, CT-e, MDF-e) | Módulo 11 | UF, mês de emissão, CNPJ do emitente, modelo, série e número |
| **CNPJ** | Dígitos verificadores; aceita o **alfanumérico** (IN RFB 2.229/2024, ex.: `12.ABC.345/01DE-35`) | — |
| **CPF** | Dígitos verificadores | — |
| **Datas** | `20/12/2026`, `20.12.26`, `20-dez-2026` e **por extenso** (`30 de novembro de 2026`). Rejeita data que não existe (31/02) | Data em ISO |
| **Valores** | `R$ 1.234,56`, `-12,90`, `12,90-`, `(12,90)`, `12,90 D` | Número com sinal |
| CEP, e-mail, telefone | Formato | — |

Além dos campos soltos, ele acha **rótulo → valor** de três jeitos comuns em documentos:

1. na mesma linha: `Vencimento: 20/12/2026`, ou `Agência: 0001  Conta: 12345-6`, que vira dois pares;
2. em células vizinhas;
3. em **caixas de formulário**, com o rótulo pequeno em cima e o valor embaixo, como no boleto e na DANFE.

Com isso ele monta o **resumo** do documento: tipo, CNPJ do emitente, emissão, vencimento, valor, linha digitável ou chave. **Cada item diz de onde veio**, por exemplo: rótulo "Valor total da nota" (pág. 1), linha digitável ou chave de acesso.

## Tabelas

O PDF não sabe o que é tabela: ele guarda pedaços de texto com posição. O Garimpo reconstrói a tabela assim:

- **Linhas e colunas**: junta os pedaços por linha de base e separa as colunas pelos vãos largos.
- **Colunas**: saem das linhas completas. Por isso valores **alinhados à direita** caem na coluna certa.
- **Descrição quebrada em duas linhas** é juntada à linha de cima.
- **Tabela que continua na página seguinte** com o mesmo cabeçalho (extrato) vira uma só.
- **O que não vira tabela**: formulários (rótulo em cima, valor embaixo) e pares `Cliente: … Agência: …`.
- **Soma**: o painel soma as colunas de dinheiro e separa **entradas e saídas**. A coluna de saldo não é somada, porque a soma não teria sentido.

## O que ele **não** faz (e diz)

- **PDF digitalizado** (foto ou scan): não tem texto. O Garimpo avisa que precisa de OCR, em vez de devolver um resultado vazio como se estivesse tudo certo.
- **PDF com senha**: pede a senha. A senha errada é avisada no campo.
- **Arquivo que não é PDF, PDF corrompido e arquivo vazio**: cada um tem a sua mensagem.

## Painel

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto.

```bash
npm install
npm run dev        # http://localhost:5173
npm run build      # versão estática em dist/ (dá para hospedar em qualquer lugar)
```

- Solte vários PDFs (ou **uma pasta inteira**) em qualquer lugar da janela.
- **Resumo**: os campos principais com a origem de cada um, a linha digitável ou chave decodificada, e todos os rótulos encontrados.
- **Campos**: tudo o que foi achado, com filtro por tipo e página/linha. Clicar leva ao ponto exato no texto, destacado.
- **Tabelas**: cada uma com soma, **Copiar** (cola direto no Excel) e **Baixar CSV**.
- **Texto**: o texto com layout e os campos coloridos por tipo, para copiar ou baixar em `.txt`.
- Exportar de todos os arquivos: **resumo.csv** (uma linha por PDF, inclusive os que não abriram, com o motivo), **campos.csv** e **JSON**.

"Abra os exemplos" carrega sete documentos **fictícios** gerados pelo próprio projeto. Um deles tem a senha `garimpo`.

## Linha de comando

Para uma pasta de notas ou boletos, ou para rodar agendado:

```bash
npm run garimpo -- "C:\Users\voce\Documents\Boletos" --saida "C:\Users\voce\Documents\Boletos\extraido"
npm run garimpo -- nota.pdf                    # resumo no terminal
npm run garimpo -- nota.pdf --texto            # texto com layout
npm run garimpo -- pasta --recursivo --json    # JSON de todos, incluindo subpastas
npm run garimpo -- protegido.pdf --senha garimpo
```

Com `--saida`, ele grava:

| Arquivo | Conteúdo |
|---|---|
| `resumo.csv` | Uma linha por PDF: tipo, CNPJ, emissão, vencimento, valor, linha digitável, chave, avisos |
| `campos.csv` | Todos os campos, com página, linha, como estão no PDF e se conferem |
| `<nome>.json` | Tudo do documento: resumo com origem, campos, pares, tabelas e texto |
| `<nome>-tabela-N.csv` | Cada tabela |

O CSV sai com `;`, vírgula decimal, datas dd/mm/aaaa e BOM, para o Excel abrir com acentos. Texto que começa com `=`, `+` ou `@` ganha um `'` na frente, para não virar fórmula.

Códigos de saída: 0 (todos lidos), 3 (algum PDF não abriu ou não tem texto), 2 (uso errado), 1 (erro). `NO_COLOR=1` desliga as cores.

## Tecnologias

- **[pdf.js](https://github.com/mozilla/pdf.js)** (`pdfjs-dist`, Apache-2.0) para ler o PDF: com *worker* no navegador e o build *legacy* no Node.
- Regras próprias, sem dependências e testadas à parte:
  - `shared/layout.js`: linhas, colunas e tabelas;
  - `shared/fields.js`: campos e dígitos verificadores;
  - `shared/document.js`: rótulos, tipo e resumo;
  - `shared/export.js`: CSV e JSON.
- Painel em JavaScript sem framework, com **Vite**. Fontes Gabarito e Victor Mono (Fontsource).
- **Vitest** + **jsdom** nos testes. Os PDFs de teste são gerados com **pdf-lib** (MIT); o PDF com senha é gerado com o `qpdf`.
- **Node.js 22.13+**, exigido pelo pdf.js 6.

## Estrutura

```
pdf-extractor/
├── bin/garimpo.js          # Linha de comando (arquivos e pastas)
├── shared/                 # layout.js · fields.js · document.js · export.js (navegador e Node)
├── src/                    # Painel: main.js, pdf.js (worker), style.css, dom.js
├── scripts/
│   ├── exemplos.mjs        # Monta os PDFs fictícios (boleto com código de barras real, DANFE, extrato…)
│   └── gerar-exemplos.mjs  # npm run exemplos → public/exemplos
├── public/exemplos/        # Os PDFs de exemplo
└── tests/
```

## Testes

```bash
npm test
```

42 testes:

- **Dígitos verificadores**:
  - CNPJ, incluindo o **exemplo oficial do CNPJ alfanumérico**, e CPF;
  - boleto: campo errado e dígito geral errado;
  - **fator de vencimento antes e depois da virada de 2025**;
  - arrecadação em módulo 10 e 11;
  - chave de NF-e.
- **Datas e valores**: data inexistente rejeitada; cinco jeitos de escrever valor negativo.
- **Busca no texto**:
  - a linha digitável não é quebrada em datas e valores;
  - CNPJ/CPF formatados com dígito errado ficam marcados.
- **Layout**:
  - letras soltas viram palavra;
  - texto girado (carimbo);
  - **tabela com valores à direita e descrição em duas linhas**;
  - parágrafo e formulário não viram tabela.
- **PDFs de verdade** (os exemplos):
  - boleto decodificado;
  - **DANFE com os itens idênticos aos gerados**;
  - **extrato de duas páginas virando uma tabela só, com as 17 linhas exatas**;
  - conta de energia;
  - recibo com data por extenso;
  - **digitalizado avisando sobre OCR**.
- **Problemas**:
  - **senha** (sem, errada, certa);
  - não é PDF, PDF quebrado, vazio;
  - **boleto com um número errado vira aviso**;
  - limite de páginas sem alterar o original.
- **CSV e linha de comando**:
  - aspas, BOM e **proteção contra fórmula**;
  - soma com entradas e saídas;
  - pasta com e sem `--recursivo`;
  - senha;
  - todos os arquivos de `--saida` conferidos;
  - o comando rodando em outro processo.
- **Painel (jsdom)** com o pdf.js de verdade:
  - não-PDF e PDF quebrado;
  - os 7 exemplos;
  - tabela do extrato com soma e download;
  - filtro de campos **levando ao ponto do texto**;
  - senha errada e certa;
  - digitalizado;
  - exportação.

## Capturas de tela

As capturas usam os PDFs de exemplo, que são **fictícios**: empresas, pessoas e números são inventados, e os CNPJs, CPFs e códigos são calculados só para terem dígitos válidos. Cada página leva a marca "EXEMPLO FICTÍCIO".

| Extrato: tabela de 2 páginas | DANFE: campo no texto | Senha | Celular |
|---|---|---|---|
| ![Tabela do extrato](screenshots/tables.png) | ![Chave destacada no texto](screenshots/text.png) | ![Senha incorreta](screenshots/password.png) | ![DANFE no celular](screenshots/mobile.png) |

## Licença

MIT. O pdf.js é distribuído sob Apache-2.0.
