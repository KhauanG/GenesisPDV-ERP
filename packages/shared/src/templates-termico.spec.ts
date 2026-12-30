import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  blocosTermicos,
  CATALOGO_VARIAVEIS_TEMPLATE,
  codigoBarrasOrcamento,
  CONTEUDO_PADRAO_FABRICA_ORCAMENTO,
  DADOS_EXEMPLO_TEMPLATE,
  linhasItemTermico,
  NAO_FISCAL_ORCAMENTO_TERMICO,
  previaTermicaOrcamento,
  quantidadeTemplate,
  quebrarTermico,
  reaisTemplate,
  renderizarBlocosTermicos,
  textoTermico,
  valoresDoOrcamento,
  type BlocoTermico,
  type BlocoTermicoRenderizado,
  type OrcamentoParaTemplate,
  type ValoresTemplate,
} from './index.js';

/**
 * Os vetores do template de orçamento na térmica (F3-B76): os mesmos que o PDV confere
 * (`GenesisPDV.Core.Tests/TemplateTermicoVetoresTests`). Mudou a conversão aqui, regere o arquivo e acerte o C#.
 */
interface Vetor {
  conteudo_padrao_fabrica: string;
  nao_fiscal: string;
  catalogo: { nome: string; sinonimos: string[]; itens: boolean }[];
  blocos: { descricao: string; html: string; blocos: BlocoTermico[] }[];
  renderizar: {
    descricao: string;
    html: string;
    dados: ValoresTemplate;
    blocos: BlocoTermicoRenderizado[];
  }[];
  valores_orcamento: {
    descricao: string;
    orcamento: OrcamentoParaTemplate;
    valores: ValoresTemplate['valores'];
    itens: ValoresTemplate['itens'];
  }[];
  formatos: { reais: [string, string][]; quantidades: [string, string][] };
}

const vetor = JSON.parse(
  readFileSync(new URL('../testes/sync/orcamento.termico.vetores.json', import.meta.url), 'utf8'),
) as Vetor;

describe('orcamento.termico.vetores.json (F3-B76)', () => {
  it('o catálogo do orçamento é o do shared (o PDV confere o dele contra o mesmo)', () => {
    expect(vetor.catalogo).toEqual(
      CATALOGO_VARIAVEIS_TEMPLATE.orcamento_logado.map((v) => ({
        nome: v.nome,
        sinonimos: [...(v.sinonimos ?? [])],
        itens: !!v.itens,
      })),
    );
    expect(vetor.conteudo_padrao_fabrica).toBe(CONTEUDO_PADRAO_FABRICA_ORCAMENTO);
    expect(vetor.nao_fiscal).toBe(NAO_FISCAL_ORCAMENTO_TERMICO);
  });

  it.each(vetor.blocos.map((c) => [c.descricao, c] as const))('HTML em blocos: %s', (_d, c) => {
    expect(blocosTermicos('orcamento_logado', c.html)).toEqual(c.blocos);
  });

  it.each(vetor.renderizar.map((c) => [c.descricao, c] as const))('blocos com os valores: %s', (_d, c) => {
    expect(
      renderizarBlocosTermicos('orcamento_logado', blocosTermicos('orcamento_logado', c.html), c.dados),
    ).toEqual(c.blocos);
  });

  it.each(vetor.valores_orcamento.map((c) => [c.descricao, c] as const))(
    'valores do orçamento: %s',
    (_d, c) => {
      const r = valoresDoOrcamento(c.orcamento, {});
      expect(r.valores).toEqual(c.valores);
      expect(r.itens).toEqual(c.itens);
    },
  );

  it('a formatação dos valores', () => {
    for (const [v, esperado] of vetor.formatos.reais) expect(reaisTemplate(v)).toBe(esperado);
    for (const [v, esperado] of vetor.formatos.quantidades) expect(quantidadeTemplate(v)).toBe(esperado);
  });

  it('os vetores cobrem todo tipo de bloco', () => {
    const tipos = new Set(vetor.blocos.flatMap((c) => c.blocos.map((b) => b.tipo)));
    expect([...tipos].sort()).toEqual(['colunas', 'itens', 'separador', 'texto', 'titulo']);
  });
});

describe('o papel da térmica (a pré-visualização do ERP)', () => {
  it('quebra na palavra como o caixa, e a palavra maior que a bobina no meio', () => {
    expect(quebrarTermico('', 10)).toEqual(['']);
    expect(quebrarTermico('um dois tres quatro', 10)).toEqual(['um dois', 'tres', 'quatro']);
    expect(quebrarTermico('abcdefghijklmno', 10)).toEqual(['abcdefghij', 'klmno']);
  });

  it('o item: a descrição, a quantidade com o total à direita e o desconto', () => {
    const [cerveja, carvao] = DADOS_EXEMPLO_TEMPLATE.itens!;
    expect(linhasItemTermico(cerveja!, 32)).toEqual([
      '101 CERVEJA EXEMPLO LATA 350ML',
      '  12 UN x R$ 5,00       R$ 60,00',
    ]);
    expect(linhasItemTermico(carvao!, 32)).toEqual([
      '205 CARVÃO EXEMPLO 3KG',
      '  2 PCT x R$ 30,00      R$ 50,00',
      '  Desconto             -R$ 10,00',
    ]);
  });

  it('o título centralizado, as colunas e o separador na largura do papel', () => {
    const texto = textoTermico(
      [
        { tipo: 'titulo', texto: 'Loja' },
        { tipo: 'colunas', esquerda: 'Total', direita: 'R$ 10,00' },
        { tipo: 'separador' },
        { tipo: 'texto', texto: '' },
      ],
      20,
    );
    expect(texto.split('\n')).toEqual(['        Loja', 'Total       R$ 10,00', '-'.repeat(20), '']);
  });

  it('a prévia do orçamento: os blocos e o fim fixo do caixa (o código de barras e o não fiscal)', () => {
    const previa = previaTermicaOrcamento(
      '<h1>{{loja.nome_fantasia}}</h1><p>Validade: {{orcamento.validade}}</p>{{orcamento.itens}}',
      DADOS_EXEMPLO_TEMPLATE,
      1024,
    );
    const linhas = previa.split('\n');
    expect(linhas[0]!.trim()).toBe('Genesis Centro');
    expect(linhas).toContain('Validade: 07/01/2027');
    expect(previa).toContain(codigoBarrasOrcamento(1024));
    expect(linhas[linhas.length - 1]!.trim()).toBe(NAO_FISCAL_ORCAMENTO_TERMICO);
    expect(linhas.every((l) => l.length <= 48)).toBe(true);
  });

  it('o código de barras do orçamento tem 5 dígitos no mínimo', () => {
    expect(codigoBarrasOrcamento(7)).toBe('ORC00007');
    expect(codigoBarrasOrcamento('321')).toBe('ORC00321');
    expect(codigoBarrasOrcamento(1234567)).toBe('ORC1234567');
  });
});
