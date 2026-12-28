import { describe, expect, it } from 'vitest';
import {
  CATALOGO_VARIAVEIS_TEMPLATE,
  criarTemplateSchema,
  DADOS_EXEMPLO_TEMPLATE,
  escaparHtml,
  formatoDoTipo,
  limparTextoTermico,
  nomeCanonicoVariavel,
  reaisTemplate,
  renderizarTemplate,
  TIPOS_TEMPLATE,
  TIPOS_TEMPLATE_EDITAVEIS,
  valoresDaVenda,
  VARIAVEIS_BASE_TEMPLATE,
  variaveisDesconhecidas,
  variaveisDoConteudo,
  variaveisSemValor,
  type VendaParaTemplate,
} from './index.js';

describe('formato pelo tipo (D251)', () => {
  it('recibo, vale e cupom são texto; os demais, html', () => {
    expect(formatoDoTipo('recibo_venda')).toBe('texto');
    expect(formatoDoTipo('vale_compra')).toBe('texto');
    expect(formatoDoTipo('cupom_cabecalho')).toBe('texto');
    expect(formatoDoTipo('cupom_rodape')).toBe('texto');
    for (const t of ['impressao_venda', 'orcamento_logado', 'orcamento_nao_logado', 'email_cliente'] as const)
      expect(formatoDoTipo(t)).toBe('html');
  });

  it('todo tipo editável é um tipo do esquema e tem catálogo', () => {
    for (const t of TIPOS_TEMPLATE_EDITAVEIS) {
      expect(TIPOS_TEMPLATE).toContain(t);
      expect(CATALOGO_VARIAVEIS_TEMPLATE[t].length).toBeGreaterThan(0);
    }
  });

  it('o tipo sem uso nesta fase é recusado no corpo', () => {
    const r = criarTemplateSchema.safeParse({
      tipo: 'whatsapp_cobranca',
      nome: 'X',
      formato: 'html',
      conteudo: 'oi',
    });
    expect(r.success).toBe(false);
  });
});

describe('catálogo único e sinônimos', () => {
  it('aceita os nomes já gravados pelo seed e os da ERP 9.6', () => {
    expect(nomeCanonicoVariavel('orcamento_logado', 'orcamento.codigo')).toBe('orcamento.codigo');
    expect(nomeCanonicoVariavel('orcamento_logado', 'orcamento.numero')).toBe('orcamento.codigo');
    expect(nomeCanonicoVariavel('orcamento_logado', 'itens')).toBe('orcamento.itens');
    expect(nomeCanonicoVariavel('orcamento_logado', 'totais.total')).toBe('orcamento.total');
    expect(nomeCanonicoVariavel('impressao_venda', 'itens')).toBe('venda.itens');
    expect(nomeCanonicoVariavel('impressao_venda', 'totais.total')).toBe('venda.total');
    expect(nomeCanonicoVariavel('recibo_venda', 'configuracao.vendas.titulo_recibo')).toBe(
      'configuracao.vendas.titulo_recibo',
    );
  });

  it('a variável de outro tipo é desconhecida', () => {
    expect(variaveisDesconhecidas('cupom_rodape', '{{venda.total}} {{loja.nome}}')).toEqual(['venda.total']);
    expect(variaveisDesconhecidas('recibo_venda', '{{orcamento.codigo}}')).toEqual(['orcamento.codigo']);
  });

  it('a marcação malformada também conta (nada some no papel sem aviso)', () => {
    expect(variaveisDoConteudo('{{ cliente.nome }} {{cliente nome}} {{}}')).toEqual([
      'cliente.nome',
      'cliente nome',
      '',
    ]);
    expect(variaveisDesconhecidas('orcamento_logado', '{{ cliente.nome }} {{cliente nome}}')).toEqual([
      'cliente nome',
    ]);
  });

  it('sinônimos dão o mesmo resultado', () => {
    const a = renderizarTemplate(
      'orcamento_logado',
      '<p>{{orcamento.codigo}} {{orcamento.itens}} {{orcamento.total}}</p>',
      DADOS_EXEMPLO_TEMPLATE,
    );
    const b = renderizarTemplate(
      'orcamento_logado',
      '<p>{{orcamento.numero}} {{itens}} {{totais.total}}</p>',
      DADOS_EXEMPLO_TEMPLATE,
    );
    expect(b).toBe(a);
    expect(a).toContain('<table class="itens">');
  });

  it('os dados de exemplo trazem todas as variáveis de todos os catálogos, nenhuma vazia', () => {
    for (const t of TIPOS_TEMPLATE_EDITAVEIS) {
      const todas = CATALOGO_VARIAVEIS_TEMPLATE[t].map((x) => `{{${x.nome}}}`).join(' ');
      expect(variaveisSemValor(t, todas, DADOS_EXEMPLO_TEMPLATE), t).toEqual([]);
    }
  });

  it('nenhum sinônimo repete um canônico de outra variável do mesmo tipo', () => {
    for (const t of TIPOS_TEMPLATE_EDITAVEIS) {
      const nomes = CATALOGO_VARIAVEIS_TEMPLATE[t].flatMap((x) => [x.nome, ...(x.sinonimos ?? [])]);
      expect(new Set(nomes).size, t).toBe(nomes.length);
    }
  });
});

describe('renderização com escape (XSS)', () => {
  const dados = {
    valores: {
      'cliente.nome': '<script>alert(1)</script>',
      'orcamento.codigo': '"><img src=x onerror=alert(1)>',
    },
    itens: [
      {
        codigo: '1',
        descricao: '<b onmouseover="x()">LATA</b>',
        quantidade: '1',
        unidade: 'UN',
        precoUnitario: 'R$ 1,00',
        desconto: 'R$ 0,00',
        total: 'R$ 1,00',
      },
    ],
  };

  it('o valor nunca vira marcação no html', () => {
    const r = renderizarTemplate(
      'orcamento_logado',
      '<p title="{{orcamento.codigo}}">{{cliente.nome}}</p>{{itens}}',
      dados,
    );
    expect(r).not.toContain('<script>');
    expect(r).not.toContain('<img');
    expect(r).not.toContain('<b ');
    expect(r).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(r).toContain('title="&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"');
  });

  it('escaparHtml escapa as aspas simples e duplas', () => {
    expect(escaparHtml(`a'b"c&<>`)).toBe('a&#39;b&quot;c&amp;&lt;&gt;');
  });

  it('variável desconhecida ou sem valor sai vazia, nunca a marcação crua', () => {
    expect(renderizarTemplate('cupom_rodape', 'A{{venda.total}}B{{loja.nome}}C', { valores: {} })).toBe(
      'ABC',
    );
  });

  it('no texto, os caracteres de controle saem (ESC/POS) e os valores não são escapados', () => {
    const r = renderizarTemplate('recibo_venda', 'Cliente: {{cliente.nome}}\r\n{{itens}}', {
      valores: { 'cliente.nome': 'Zé <b>\u001b@' },
      itens: dados.itens,
    });
    expect(r).toBe('Cliente: Zé <b>@\n1 <b onmouseover="x()">LATA</b>\n  1 UN x R$ 1,00 = R$ 1,00');
    expect(limparTextoTermico('a\u0007b\tc')).toBe('ab\tc');
  });
});

describe('valores da venda', () => {
  const venda: VendaParaTemplate = {
    numeroExibicao: '00-000042',
    finalizadaEm: '2026-12-28T13:30:00.000Z',
    iniciadaEm: '2026-12-28T13:25:00.000Z',
    vendedorNome: 'João',
    operadorNome: 'Ana',
    clienteNome: null,
    nomeNota: 'Maria',
    cpfCnpjNota: '12345678909',
    observacao: null,
    subtotalBruto: '1234.50',
    descontoItens: '1.00',
    descontoTotal: '0.50',
    acrescimoTotal: '0.00',
    total: '1233.00',
    itens: [
      {
        produtoCodigo: 7,
        descricao: 'LATA',
        quantidade: '1.500',
        unidade: 'KG',
        precoUnitario: '823.00',
        descontoItem: '1.00',
        descontoRateado: '0.50',
        valorLiquido: '1233.00',
        cancelado: false,
      },
      {
        produtoCodigo: 8,
        descricao: 'CANCELADO',
        quantidade: '1',
        unidade: 'UN',
        precoUnitario: '1.00',
        descontoItem: '0',
        descontoRateado: '0',
        valorLiquido: '1.00',
        cancelado: true,
      },
    ],
    pagamentos: [{ descricaoForma: 'Dinheiro', valor: '1233.00', status: 'aprovado' }],
  };

  it('formata e deixa o item cancelado fora', () => {
    const d = valoresDaVenda(venda, { 'loja.nome': 'Centro' });
    expect(d.valores['venda.total']).toBe('R$ 1.233,00');
    expect(d.valores['totais.desconto']).toBe('R$ 1,50');
    expect(d.valores['totais.frete']).toBe('R$ 0,00');
    expect(d.valores['venda.finalizada_em']).toBe('28/12/2026 10:30');
    expect(d.valores['cliente.nome']).toBe('Maria');
    expect(d.valores['loja.nome']).toBe('Centro');
    expect(d.valores['venda.pagamentos']).toBe('Dinheiro R$ 1.233,00');
    expect(d.itens).toHaveLength(1);
    expect(d.itens![0]).toMatchObject({ codigo: '7', quantidade: '1,5', desconto: 'R$ 1,50' });
  });

  it('o CPF/CNPJ da nota sai formatado (o banco guarda só os dígitos); sem ele, vazio', () => {
    expect(valoresDaVenda(venda).valores['cliente.documento']).toBe('123.456.789-09');
    expect(valoresDaVenda({ ...venda, cpfCnpjNota: '11222333000181' }).valores['cliente.documento']).toBe(
      '11.222.333/0001-81',
    );
    expect(valoresDaVenda({ ...venda, cpfCnpjNota: null }).valores['cliente.documento']).toBeNull();
  });

  it('toda variável do catálogo da venda tem valor: valoresBase da API + valoresDaVenda', () => {
    // A base com todas as chaves que a API devolve; o que faltar aqui é variável que o editor oferece e o papel deixa
    // em branco.
    const base = Object.fromEntries(VARIAVEIS_BASE_TEMPLATE.map((k) => [k, 'x']));
    const d = valoresDaVenda(venda, base);
    for (const tipo of ['impressao_venda', 'recibo_venda'] as const) {
      const faltando = CATALOGO_VARIAVEIS_TEMPLATE[tipo]
        .filter((variavel) => !variavel.itens)
        .map((variavel) => variavel.nome)
        .filter((nome) => !(nome in d.valores));
      expect(faltando, tipo).toEqual([]);
    }
  });

  it('reais com milhar, centavos e sinal', () => {
    expect(reaisTemplate('1234567.891')).toBe('R$ 1.234.567,89');
    expect(reaisTemplate('-0.5')).toBe('-R$ 0,50');
    expect(reaisTemplate(null)).toBe('R$ 0,00');
  });
});
