import { mapearColunas } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import {
  analisarClientes,
  documentoPlanilha,
  type EstadoCliente,
  type ReferenciasClientes,
} from './clientes.js';
import type { LinhaPlanilha } from './planilha.js';

const MARIA = '0190a000-0000-7000-8000-0000000000b1';
const SAO_PAULO = 3550308;

/** A MARIA como o "Exportar Clientes" a leva. */
const ATUAL: EstadoCliente = {
  tipo: 'PF',
  nome: 'MARIA TESTE DA SILVA',
  apelido: null,
  cpfCnpj: '52998224725',
  rgIe: 'MG123',
  nascimento: '1990-05-01',
  limiteCompras: '500.00',
  categorias: ['fornecedor', 'cliente'],
  telefone: '43999990000',
  email: 'maria@exemplo.com',
  endereco: {
    cep: '01001000',
    logradouro: 'Rua Exemplo',
    numero: '100',
    complemento: null,
    bairro: 'Centro',
    uf: 'SP',
    municipioIbge: SAO_PAULO,
    cidade: 'São Paulo',
  },
};

const REF: ReferenciasClientes = {
  municipios: new Map([['SP|sao paulo', SAO_PAULO]]),
  porId: new Map([[MARIA, { id: MARIA, nome: ATUAL.nome }]]),
  porDocumento: new Map(),
  porCodigo: new Map(),
  atuais: new Map([[MARIA, ATUAL]]),
};

/** A linha exportada da MARIA, com as células trocadas por `mudar`. */
function analisar(mudar: Record<string, string | number> = {}, editarCredito = true, verPessoas = true) {
  const linha: Record<string, string | number> = {
    'Id (UUID)': MARIA,
    'Tipo (PF/PJ)': 'PF',
    Nome: 'MARIA TESTE DA SILVA',
    'CPF/CNPJ': '529.982.247-25',
    'RG/IE': 'mg123',
    Nascimento: '01/05/1990',
    Telefone: '(43) 99999-0000',
    'E-mail': 'MARIA@exemplo.com',
    CEP: '01001-000',
    Logradouro: 'Rua Exemplo',
    Número: '100',
    Bairro: 'Centro',
    Cidade: 'São Paulo',
    UF: 'SP',
    'Limite de compras': 500,
    Categorias: 'Cliente, Fornecedor',
    ...mudar,
  };
  const cabecalho = Object.keys(linha);
  const mapa = mapearColunas(cabecalho, 'clientes');
  const linhas: LinhaPlanilha[] = [{ numero: 2, valores: cabecalho.map((c) => linha[c]!) }];
  return analisarClientes(linhas, mapa.indices, REF, { editarCredito, verPessoas })[0]!;
}

describe('analisarClientes: "Sem alteração" e "O que muda" (decisão 103, F2-B40)', () => {
  it('a linha exportada sem edição fica "Sem alteração" (decimal, maiúsculas e ordem das categorias)', () => {
    const l = analisar();
    expect(l.erros).toEqual([]);
    expect(l.alteracoes).toEqual([]);
    expect(l.acao).toBe('sem_alteracao');
  });

  it('só a célula mudada entra em `dados` e em "O que muda"', () => {
    const l = analisar({ 'Limite de compras': 750, Número: '200' });
    expect(l.acao).toBe('atualizar');
    expect(l.alteracoes!.map((a) => [a.campo, a.de, a.para])).toEqual([
      ['limite_compras', '500,00', '750,00'],
      [
        'endereco',
        'Rua Exemplo, 100 - Centro - São Paulo/SP - 01001-000',
        'Rua Exemplo, 200 - Centro - São Paulo/SP - 01001-000',
      ],
    ]);
    expect(Object.keys(l.dados).sort()).toEqual(['enderecos', 'limiteCompras']);
  });

  it('sem "Pessoas: Alterar limite de compras" o limite não é comparado nem gravado', () => {
    const l = analisar({ 'Limite de compras': 750 }, false);
    expect(l.acao).toBe('sem_alteracao');
    expect(l.dados.limiteCompras).toBeUndefined();
  });

  it('sem "Pessoas: Ver" a linha não é comparada: nenhum valor do cadastro sai na prévia (D63)', () => {
    const igual = analisar({}, true, false);
    expect(igual.acao).toBe('atualizar');
    expect(igual.alteracoes).toBeUndefined();
    const mudada = analisar({ Número: '200' }, true, false);
    expect(mudada.alteracoes).toBeUndefined();
    expect(JSON.stringify(mudada)).not.toContain('Rua Exemplo, 100');
    expect(mudada.dados.cpfCnpj).toBe('52998224725');
  });

  it('sem "Pessoas: Ver" a descrição é só o que veio na planilha, nunca o nome do cadastro achado (decisão 198)', () => {
    const ref: ReferenciasClientes = {
      ...REF,
      porDocumento: new Map([['52998224725', { id: MARIA, nome: ATUAL.nome }]]),
      porCodigo: new Map([[7, { id: MARIA, nome: ATUAL.nome }]]),
    };
    const so = (cabecalho: string, valor: string | number, verPessoas: boolean) => {
      const mapa = mapearColunas([cabecalho], 'clientes');
      return analisarClientes([{ numero: 2, valores: [valor] }], mapa.indices, ref, {
        editarCredito: true,
        verPessoas,
      })[0]!;
    };
    const porDoc = so('CPF/CNPJ', '529.982.247-25', false);
    expect(porDoc.acao).toBe('atualizar');
    expect(porDoc.descricao).toBe('529.982.247-25');
    const porCodigo = so('Código', 7, false);
    expect(porCodigo.descricao).toBe('7');
    const porId = so('Id (UUID)', MARIA, false);
    expect(porId.descricao).toBe(MARIA);
    for (const l of [porDoc, porCodigo, porId]) expect(JSON.stringify(l)).not.toContain(ATUAL.nome);
    // A gravação ainda acha o cadastro (o id não sai da prévia: `paraPrevia`); com "Pessoas: Ver", o nome aparece.
    expect(porDoc.registroId).toBe(MARIA);
    expect(so('CPF/CNPJ', '529.982.247-25', true).descricao).toBe(ATUAL.nome);
  });
});

describe('analisarClientes: quem é a pessoa da linha (decisão 256)', () => {
  const COM_CODIGO: ReferenciasClientes = {
    ...REF,
    porCodigo: new Map([[7, { id: MARIA, nome: ATUAL.nome }]]),
    porDocumento: new Map([['52998224725', { id: MARIA, nome: ATUAL.nome }]]),
  };
  const linhas = (cabecalho: string[], valores: Array<Array<string | number>>, verPessoas = true) =>
    analisarClientes(
      valores.map((v, i) => ({ numero: i + 2, valores: v })),
      mapearColunas(cabecalho, 'clientes').indices,
      COM_CODIGO,
      { editarCredito: true, verPessoas },
    );

  it('o código de outra pessoa não troca o cadastro dela: outro nome é erro; outro nome e outro CPF, pessoa nova', () => {
    const [outroNome] = linhas(['Código', 'Nome'], [[7, 'JOÃO PEREIRA']]);
    expect(outroNome!.acao).toBe('ignorar');
    expect(outroNome!.erros[0]).toContain('com outro nome');
    // O primeiro nome igual não basta.
    expect(linhas(['Código', 'Nome'], [[7, 'MARIA SOUZA']])[0]!.acao).toBe('ignorar');
    const [nova] = linhas(['Código', 'Nome', 'CPF'], [[7, 'JOÃO PEREIRA', '111.444.777-35']]);
    expect(nova).toMatchObject({ acao: 'criar', registroId: null, erros: [] });
    expect(nova!.avisos.map((a) => a.codigo)).toEqual(['codigo_conflito']);
    // O mesmo nome com outro CPF pode ser a correção do CPF ou um homônimo: quem importa decide (pelo Id).
    const [mesmoNome] = linhas(['Código', 'Nome', 'CPF'], [[7, 'Maria da Silva', '111.444.777-35']]);
    expect(mesmoNome!.acao).toBe('ignorar');
    expect(mesmoNome!.erros[0]).toContain('com outro CPF/CNPJ');
  });

  it('o código com o mesmo nome continua achando a pessoa', () => {
    const [l] = linhas(['Código', 'Nome', 'E-mail'], [[7, 'Maria Silva', 'novo@exemplo.com']]);
    expect(l).toMatchObject({ acao: 'atualizar', registroId: MARIA, erros: [] });
  });

  it('sem "Pessoas: Ver" a resposta é a mesma com qualquer nome (não serve para adivinhar o cadastro)', () => {
    const erros = [ATUAL.nome, 'JOÃO PEREIRA'].map(
      (nome) => linhas(['Código', 'Nome'], [[7, nome]], false)[0]!,
    );
    expect(erros[0]!.acao).toBe('ignorar');
    expect(erros[0]!.erros).toEqual(erros[1]!.erros);
    expect(JSON.stringify(erros[1])).not.toContain('MARIA');
  });

  it('o número do cliente do Nuvem3 (IdPessoa, Cod cliente) não é lido como o código daqui', () => {
    for (const c of ['IdPessoa', 'Id Pessoa', 'Cod cliente', 'Id cliente']) {
      const m = mapearColunas([c, 'Nome'], 'clientes');
      expect(m.indices).toEqual({ nome: 1 });
      expect(m.ignoradas[0]).toContain('outro sistema');
    }
  });

  it('duas linhas no mesmo cadastro: a segunda é erro', () => {
    const [a, b] = linhas(
      ['Código', 'Nome', 'CPF', 'E-mail'],
      [
        ['', 'Maria Silva', '529.982.247-25', 'a@exemplo.com'],
        [7, 'Maria Silva', '', 'b@exemplo.com'],
      ],
    );
    expect(a!.acao).toBe('atualizar');
    expect(b!.erros).toEqual([
      'Pessoa já identificada pela linha 2: duas linhas não podem alterar o mesmo cadastro',
    ]);
  });

  it('CPF/CNPJ numérico do Excel volta a ter os zeros da esquerda, só com o dígito verificador certo (decisão 257)', () => {
    expect(documentoPlanilha('1234567890', null)).toBe('01234567890');
    expect(documentoPlanilha('1234567890', 'PF')).toBe('01234567890');
    // Dígito que não confere, curto demais e pontuado: ficam como vieram.
    expect(documentoPlanilha('1234567891', null)).toBe('1234567891');
    expect(documentoPlanilha('191', 'PJ')).toBe('191');
    expect(documentoPlanilha('529.982.247-25', null)).toBe('52998224725');
    // CNPJ de teste 01.234.567/0001-95.
    expect(documentoPlanilha('1234567000195', null)).toBe('01234567000195');
    expect(documentoPlanilha('1234567000195', 'PF')).toBe('1234567000195');
    // 11 dígitos com o final errado: é um CPF inválido, não o CNPJ 00.052.998/2240-17; só o Tipo PJ o completa.
    expect(documentoPlanilha('52998224017', null)).toBe('52998224017');
    expect(documentoPlanilha('52998224017', 'PF')).toBe('52998224017');
    expect(documentoPlanilha('52998224017', 'PJ')).toBe('00052998224017');

    const ref: ReferenciasClientes = {
      ...REF,
      porDocumento: new Map([['01234567890', { id: MARIA, nome: ATUAL.nome }]]),
    };
    const mapa = mapearColunas(['Nome', 'CPF'], 'clientes');
    const [l] = analisarClientes([{ numero: 2, valores: ['MARIA', 1234567890] }], mapa.indices, ref);
    expect(l).toMatchObject({ acao: 'atualizar', registroId: MARIA, avisos: [] });
  });
});
