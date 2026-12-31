import { mapearColunas } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import {
  analisarContas,
  chaveDuplicidade,
  origemDoArquivo,
  totaisDasContas,
  type PermissoesAnaliseContas,
  type ReferenciasContas,
} from './contas.js';
import type { Celula, LinhaPlanilha } from './planilha.js';

// Pessoas, lojas, planos e formas inventados (CPF/CNPJ de teste).
const MARIA = '0190a000-0000-7000-8000-0000000000c1';
const FORNECEDOR = '0190a000-0000-7000-8000-0000000000c2';
const JOSE = '0190a000-0000-7000-8000-0000000000c3';
const LOJA1 = '0190a000-0000-7000-8000-0000000000d1';
const LOJA2 = '0190a000-0000-7000-8000-0000000000d2';
const VENDAS = '0190a000-0000-7000-8000-0000000000e1';
const COMPRAS = '0190a000-0000-7000-8000-0000000000e2';
const SINTETICA = '0190a000-0000-7000-8000-0000000000e3';
const SO_LOJA2 = '0190a000-0000-7000-8000-0000000000e4';
const CADERNETA = '0190a000-0000-7000-8000-0000000000f1';
const PIX = '0190a000-0000-7000-8000-0000000000f2';
const AVARIA = '0190a000-0000-7000-8000-0000000000f3';
const HOJE = '2026-12-31';

const ref = (extra: Partial<ReferenciasContas> = {}): ReferenciasContas => {
  const formas = [
    { id: CADERNETA, descricao: 'Caderneta', tipoForma: 'crediario', ativa: true, credito: true },
    { id: PIX, descricao: 'PIX', tipoForma: 'pix', ativa: true, credito: false },
    { id: AVARIA, descricao: 'Avarias', tipoForma: 'consumo_interno', ativa: true, credito: false },
  ];
  return {
    pessoas: new Map([
      ['52998224725', { id: MARIA, nome: 'MARIA TESTE DA SILVA' }],
      ['11222333000181', { id: FORNECEDOR, nome: 'DISTRIBUIDORA TESTE LTDA' }],
      // O CPF de teste que começa com zero (o Excel tira o zero da célula numérica).
      ['01234567890', { id: JOSE, nome: 'JOSE TESTE ZERO' }],
    ]),
    lojas: [
      { id: LOJA1, codigo: 1, nome: 'Loja Centro', hoje: HOJE },
      { id: LOJA2, codigo: 2, nome: 'Loja Bairro', hoje: HOJE },
    ],
    planos: [
      {
        id: VENDAS,
        codigo: '1.01.001',
        nome: 'Vendas PDV',
        tipo: 'receita',
        natureza: 'analitica',
        ativo: true,
        chaveSistema: 'vendas_pdv',
        lojas: null,
      },
      {
        id: COMPRAS,
        codigo: '2.01',
        nome: 'Compra de mercadorias',
        tipo: 'despesa',
        natureza: 'analitica',
        ativo: true,
        chaveSistema: 'compra_mercadorias',
        lojas: null,
      },
      {
        id: SINTETICA,
        codigo: '1',
        nome: 'Receitas',
        tipo: 'receita',
        natureza: 'sintetica',
        ativo: true,
        chaveSistema: 'receitas',
        lojas: null,
      },
      {
        id: SO_LOJA2,
        codigo: '1.09',
        nome: 'Receita da loja 2',
        tipo: 'receita',
        natureza: 'analitica',
        ativo: true,
        chaveSistema: null,
        lojas: new Set([LOJA2]),
      },
    ],
    formas,
    formaPadraoReceber: formas[0]!,
    jaImportadas: new Map(),
    outrasImportadas: new Map(),
    ...extra,
  };
};

const TODAS: PermissoesAnaliseContas = {
  criar: { receber: true, pagar: true },
  ver: { receber: true, pagar: true },
  verPessoas: true,
  lojaPermitida: () => true,
};

const BASE: Record<string, Celula> = {
  Tipo: 'receber',
  'CPF/CNPJ': '529.982.247-25',
  Documento: 'CAD-1',
  Vencimento: '10/11/2026',
  Valor: '150,50',
};

function analisar(
  linhas: Array<Record<string, Celula>>,
  opcoes: { ref?: ReferenciasContas; pode?: PermissoesAnaliseContas; lojaPadrao?: string | null } = {},
) {
  const cabecalho = [...new Set(linhas.flatMap((l) => Object.keys(l)))];
  const mapa = mapearColunas(cabecalho, 'contas');
  const planilha: LinhaPlanilha[] = linhas.map((l, i) => ({
    numero: i + 2,
    valores: cabecalho.map((c) => l[c] ?? null),
  }));
  return analisarContas(
    planilha,
    mapa.indices,
    opcoes.ref ?? ref(),
    opcoes.pode ?? TODAS,
    opcoes.lojaPadrao === undefined ? LOJA1 : opcoes.lojaPadrao,
  );
}

describe('analisarContas (F4-B11)', () => {
  it('linha válida do receber: padrões de plano, forma, loja e datas', () => {
    const [l] = analisar([BASE]);
    expect(l!.erros).toEqual([]);
    expect(l!.acao).toBe('criar');
    expect(l!.conta).toEqual({
      tipo: 'receber',
      pessoaId: MARIA,
      lojaId: LOJA1,
      planoContasId: VENDAS,
      formaPagamentoId: CADERNETA,
      descricao: 'Importação do sistema anterior - CAD-1',
      documento: 'CAD-1',
      // Sem data de lançamento: o vencimento que já passou.
      dataLancamento: '2026-11-10',
      competencia: '2026-11-01',
      vencimento: '2026-11-10',
      valor: '150.50',
      valorPago: '0.00',
      dataPagamento: null,
      origemItem: 'linha:2',
    });
    expect(l!.descricao).toBe('Receber · MARIA TESTE DA SILVA · CAD-1 · venc. 10/11/2026 · R$ 150,50');
  });

  it('o pagar sem forma, com plano pelo código, loja pela coluna e o já pago com a data', () => {
    const [l] = analisar([
      {
        Tipo: 'P',
        'CPF/CNPJ': '11222333000181',
        Documento: 'NF 99',
        Parcela: '2/3',
        Loja: 2,
        'Plano de contas': '2.01',
        'Data de lançamento': '01/10/2026',
        Vencimento: '2027-01-15',
        Valor: 900,
        'Valor já pago': '100',
        'Data do pagamento': '20/12/2026',
      },
    ]);
    expect(l!.erros).toEqual([]);
    expect(l!.conta).toMatchObject({
      tipo: 'pagar',
      pessoaId: FORNECEDOR,
      lojaId: LOJA2,
      planoContasId: COMPRAS,
      formaPagamentoId: null,
      documento: 'NF 99 2/3',
      descricao: 'Importação do sistema anterior - NF 99 parcela 2/3',
      dataLancamento: '2026-10-01',
      competencia: '2026-10-01',
      vencimento: '2027-01-15',
      valor: '900.00',
      valorPago: '100.00',
      dataPagamento: '2026-12-20',
    });
  });

  it('o já pago sem data: o vencimento que passou, ou hoje', () => {
    const [vencida, aVencer] = analisar([
      { ...BASE, 'Valor pago': 50 },
      { ...BASE, Documento: 'CAD-2', Vencimento: '10/02/2027', 'Valor pago': 50 },
    ]);
    expect(vencida!.conta!.dataPagamento).toBe('2026-11-10');
    expect(aVencer!.conta!.dataLancamento).toBe(HOJE);
    expect(aVencer!.conta!.dataPagamento).toBe(HOJE);
  });

  it('o pagamento parcial antes do lançamento padrão, sem a coluna do lançamento: o lançamento é o pagamento', () => {
    const [aVencer, vencida, emBranco] = analisar([
      // Vencimento futuro (o padrão seria hoje) e o pagamento parcial de antes.
      {
        ...BASE,
        Vencimento: '05/01/2027',
        Valor: 100,
        'Valor já pago': 30,
        'Data do pagamento': '20/12/2026',
      },
      // Vencimento passado (o padrão seria ele) e o pagamento de antes dele.
      {
        ...BASE,
        Documento: 'CAD-2',
        Vencimento: '05/10/2026',
        Valor: 100,
        'Valor já pago': 30,
        'Data do pagamento': '20/09/2026',
      },
      // A coluna existe, mas a célula está em branco: o mesmo padrão.
      {
        ...BASE,
        Documento: 'CAD-3',
        'Data de lançamento': '',
        Vencimento: '05/01/2027',
        Valor: 100,
        'Valor já pago': 30,
        'Data do pagamento': '20/12/2026',
      },
    ]);
    expect(aVencer!.erros).toEqual([]);
    expect(aVencer!.conta).toMatchObject({
      dataLancamento: '2026-12-20',
      competencia: '2026-12-01',
      dataPagamento: '2026-12-20',
    });
    expect(vencida!.erros).toEqual([]);
    expect(vencida!.conta).toMatchObject({
      dataLancamento: '2026-09-20',
      competencia: '2026-09-01',
      dataPagamento: '2026-09-20',
    });
    expect(emBranco!.erros).toEqual([]);
    expect(emBranco!.conta).toMatchObject({ dataLancamento: '2026-12-20', dataPagamento: '2026-12-20' });
    // O pagamento depois do padrão não mexe no lançamento.
    const [depois] = analisar([{ ...BASE, 'Valor já pago': 30, 'Data do pagamento': '20/12/2026' }]);
    expect(depois!.conta).toMatchObject({ dataLancamento: '2026-11-10', dataPagamento: '2026-12-20' });
    // A data do pagamento sem valor pago não conta.
    const [semPago] = analisar([{ ...BASE, 'Data do pagamento': '20/09/2026' }]);
    expect(semPago!.conta).toMatchObject({ dataLancamento: '2026-11-10', dataPagamento: null });
  });

  it('o pagamento antes do lançamento só é erro quando as duas datas vêm da planilha', () => {
    const [l] = analisar([
      {
        ...BASE,
        'Data de lançamento': '01/11/2026',
        'Valor já pago': 30,
        'Data do pagamento': '20/10/2026',
      },
    ]);
    expect(l!.erros).toEqual(['A data do pagamento é anterior à data de lançamento']);
    expect(l!.conta).toBeNull();
  });

  it('o CPF lido como número, sem o zero da frente, acha a pessoa', () => {
    const [l] = analisar([{ ...BASE, 'CPF/CNPJ': 1234567890 }]);
    expect(l!.erros).toEqual([]);
    expect(l!.conta!.pessoaId).toBe(JOSE);
  });

  it('erros por linha: pessoa desconhecida, CPF inválido, pago maior que o valor, data inválida', () => {
    const linhas = analisar([
      { ...BASE, 'CPF/CNPJ': '111.444.777-35' },
      { ...BASE, 'CPF/CNPJ': '123.456.789-00' },
      { ...BASE, 'Valor pago': '200' },
      { ...BASE, Vencimento: '31/02/2026' },
      { ...BASE, Valor: '0' },
      { ...BASE, Tipo: 'talvez' },
      { ...BASE, 'Data de lançamento': '05/01/2027' },
    ]);
    expect(linhas.map((l) => l.acao)).toEqual(Array(7).fill('ignorar'));
    expect(linhas.every((l) => l.conta === null)).toBe(true);
    expect(linhas[0]!.erros).toEqual([
      'Pessoa com o CPF/CNPJ 111.444.777-35 não encontrada: cadastre-a antes (Pessoas › Importação de clientes)',
    ]);
    expect(linhas[1]!.erros).toEqual(['CPF 123.456.789-00 inválido']);
    expect(linhas[2]!.erros).toEqual(['O valor já pago (R$ 200,00) é maior que o valor (R$ 150,50)']);
    expect(linhas[3]!.erros).toEqual(['Vencimento "31/02/2026" inválido (use dd/mm/aaaa)']);
    expect(linhas[4]!.erros).toEqual(['O valor precisa ser maior que zero']);
    expect(linhas[5]!.erros).toEqual(['Tipo "talvez" desconhecido (use pagar ou receber)']);
    expect(linhas[6]!.erros).toEqual(['A data de lançamento não pode ser futura']);
  });

  it('plano e forma que não servem viram erro; a forma consumo_interno não entra (ERP 14.3)', () => {
    const linhas = analisar([
      { ...BASE, 'Plano de contas': 'receitas' },
      { ...BASE, 'Plano de contas': 'compra_mercadorias' },
      { ...BASE, 'Plano de contas': 'Receita da loja 2' },
      { ...BASE, 'Forma de pagamento': 'Avarias' },
      { ...BASE, 'Forma de pagamento': 'Cheque' },
      { ...BASE, Loja: 9 },
    ]);
    expect(linhas.map((l) => l.erros)).toEqual([
      ['Plano de contas 1 Receitas é sintético: escolha um analítico'],
      ['Plano de contas 2.01 Compra de mercadorias não é de receita'],
      ['Plano de contas 1.09 Receita da loja 2 não vale na loja 1'],
      ['A forma "Avarias" é de consumo interno e não gera conta (ERP 14.3)'],
      ['Forma de pagamento "Cheque" não encontrada'],
      ['Loja "9" não encontrada (use o código ou o nome da loja)'],
    ]);
  });

  it('sem a coluna Loja e sem a loja da tela, a linha pede a loja', () => {
    const [l] = analisar([BASE], { lojaPadrao: null });
    expect(l!.erros).toEqual(['Informe a loja (na coluna Loja ou na tela, antes de enviar a planilha)']);
  });

  it('a permissão é por tipo de linha e a loja fora das permitidas é erro', () => {
    const pode = { ...TODAS, criar: { receber: false, pagar: true } };
    const [receber, pagar] = analisar([BASE, { ...BASE, Tipo: 'pagar', 'CPF/CNPJ': '11.222.333/0001-81' }], {
      pode,
    });
    expect(receber!.erros).toEqual(['Sem permissão para criar contas a receber ("Contas a receber: Criar")']);
    expect(pagar!.erros).toEqual([]);
    const [fora] = analisar([BASE], { pode: { ...TODAS, lojaPermitida: (id) => id !== LOJA1 } });
    expect(fora!.erros).toEqual(['A loja 1 está fora das suas lojas permitidas']);
  });

  it('sem pessoas.ver, a descrição não diz o nome do cadastro e o nome diferente não é avisado', () => {
    const sem = { ...TODAS, verPessoas: false };
    const [l] = analisar([{ ...BASE, Nome: 'OUTRA PESSOA' }], { pode: sem });
    expect(l!.descricao).not.toContain('MARIA');
    expect(l!.avisos).toEqual([]);
    const [com] = analisar([{ ...BASE, Nome: 'OUTRA PESSOA' }]);
    expect(com!.avisos.map((a) => a.codigo)).toEqual(['nome_diferente']);
  });

  it('avisos: quitada, linha igual na planilha e forma fora do crédito', () => {
    const linhas = analisar([
      { ...BASE, 'Valor pago': '150,50' },
      BASE,
      { ...BASE, 'Forma de pagamento': 'pix', Documento: 'X' },
    ]);
    expect(linhas.map((l) => l.avisos.map((a) => a.codigo))).toEqual([
      ['conta_quitada'],
      ['possivel_duplicata'],
      ['fora_do_credito'],
    ]);
    expect(linhas.every((l) => l.acao === 'criar')).toBe(true);
  });

  it('reimportação do mesmo arquivo: a linha já importada fica "Sem alteração"', () => {
    const r = ref({ jaImportadas: new Map([['linha:2', { id: 'conta-1', codigo: 7, tipo: 'receber' }]]) });
    const [ja, nova] = analisar([BASE, { ...BASE, Documento: 'CAD-2' }], { ref: r });
    expect(ja!.acao).toBe('sem_alteracao');
    expect(ja!.conta).toBeNull();
    expect(ja!.registroId).toBe('conta-1');
    expect(ja!.descricao).toContain('(já importada: conta 7)');
    expect(nova!.acao).toBe('criar');
    const semVer = analisar([BASE], { ref: r, pode: { ...TODAS, ver: { receber: false, pagar: true } } });
    expect(semVer[0]!.registroId).toBeNull();
  });

  it('a mesma conta já importada de outro arquivo: uma linha por conta que já existe vira erro', () => {
    const chave = chaveDuplicidade({
      tipo: 'receber',
      pessoaId: MARIA,
      documento: 'CAD-1',
      vencimento: '2026-11-10',
      valor: '150.50',
    });
    const r = ref({ outrasImportadas: new Map([[chave, [41]]]) });
    const [primeira, segunda] = analisar([BASE, BASE], { ref: r });
    expect(primeira!.erros[0]).toMatch(/^A conta 41 já foi importada de outra planilha/);
    expect(segunda!.erros).toEqual([]);
    expect(segunda!.avisos).toEqual([]);
  });

  it('a chave de origem é do conteúdo do arquivo e os totais somam por tipo', () => {
    expect(origemDoArquivo(Buffer.from('a'))).toBe(origemDoArquivo(Buffer.from('a')));
    expect(origemDoArquivo(Buffer.from('a'))).not.toBe(origemDoArquivo(Buffer.from('b')));
    expect(origemDoArquivo(Buffer.from('a'))).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    const contas = analisar([
      { ...BASE, 'Valor pago': 50 },
      { ...BASE, Documento: 'CAD-2', Valor: 10 },
      { ...BASE, Tipo: 'pagar', 'CPF/CNPJ': '11222333000181', Valor: 300 },
    ]).map((l) => l.conta!);
    expect(totaisDasContas(contas)).toEqual({
      receber: { contas: 2, valor: '160.50', pago: '50.00', aberto: '110.50' },
      pagar: { contas: 1, valor: '300.00', pago: '0.00', aberto: '300.00' },
      pessoas: 2,
    });
  });
});
