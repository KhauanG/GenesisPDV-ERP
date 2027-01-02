import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dec, decTexto } from './decimal.js';
import {
  cancelarVendaSchema,
  CANAIS_POR_TIPO_VENDA,
  conferirSessaoSchema,
  alterarComplementosVendaSchema,
  alterarRascunhoVendaSchema,
  criarRascunhoVendaSchema,
  FORMAS_DEVOLUCAO_CANCELAMENTO,
  FORMAS_DEVOLUCAO_DISPONIVEIS,
  diaOperacionalEm,
  diferencaConferencia,
  filtroReforcosSchema,
  filtroSessoesCaixaSchema,
  filtroSangriasSchema,
  filtroVendasSchema,
  mesOperacionalEm,
  OBSERVACAO_CONFERENCIA_MAX,
  situacaoConferencia,
  SITUACOES_SESSAO_CAIXA,
  tipoExibidoVenda,
} from './vendas.js';
import { CANAIS_VENDA } from './sync/eventos.js';

describe('consultas de vendas e caixa (C12)', () => {
  it('filtro de vendas: padrões (todas exceto rascunho, sem a loja de treino) e campos vazios da URL', () => {
    expect(filtroVendasSchema.parse({ lojaId: '', codigo: '', numeroCaixa: '' })).toMatchObject({
      situacao: 'todas',
      devolucao: 'todas',
      treino: 'excluir',
      pagina: 1,
    });
    expect(filtroVendasSchema.parse({ numeroCaixa: '2', tipo: 'pdv' })).toMatchObject({
      numeroCaixa: 2,
      tipo: 'pdv',
    });
    // F3-B56 (D249): o Rascunho é uma situação do filtro (fora de "Todas"); valor fora da lista continua recusado.
    expect(filtroVendasSchema.parse({ situacao: 'rascunho' }).situacao).toBe('rascunho');
    expect(filtroVendasSchema.safeParse({ situacao: 'em_andamento' }).success).toBe(false);
    expect(filtroVendasSchema.safeParse({ dataInicial: '29/10/2026' }).success).toBe(false);
  });

  it('filtro "Baixa interna" (F3-B52b): todas por padrão (também vazio na URL), só elas ou sem elas', () => {
    expect(filtroVendasSchema.parse({}).baixaInterna).toBe('todas');
    expect(filtroVendasSchema.parse({ baixaInterna: '' }).baixaInterna).toBe('todas');
    expect(filtroVendasSchema.parse({ baixaInterna: 'somente' }).baixaInterna).toBe('somente');
    expect(filtroVendasSchema.parse({ baixaInterna: 'sem' }).baixaInterna).toBe('sem');
    expect(filtroVendasSchema.safeParse({ baixaInterna: 'true' }).success).toBe(false);
  });

  it('data impossível é recusada no zod (422), não no `::date` do PostgreSQL (500)', () => {
    for (const dataInicial of ['2026-02-31', '2026-13-01', '2026-04-31', '2025-02-29']) {
      expect(filtroVendasSchema.safeParse({ dataInicial }).success, dataInicial).toBe(false);
      expect(filtroReforcosSchema.safeParse({ dataFinal: dataInicial }).success, dataInicial).toBe(false);
      expect(filtroSessoesCaixaSchema.safeParse({ dataInicial }).success, dataInicial).toBe(false);
    }
    expect(filtroVendasSchema.parse({ dataInicial: '2024-02-29', dataFinal: '2026-12-31' })).toMatchObject({
      dataInicial: '2024-02-29',
      dataFinal: '2026-12-31',
    });
  });

  it('dia e mês operacionais (D7): antes do corte ainda é o dia (e o mês) anterior', () => {
    // 01/11/2026 às 02:00 de Brasília (05:00 UTC).
    const madrugada = new Date('2026-11-01T05:00:00Z');
    expect(diaOperacionalEm(madrugada, '05:00')).toBe('2026-10-31');
    expect(mesOperacionalEm(madrugada, '05:00')).toBe('2026-10');
    expect(diaOperacionalEm(madrugada, '00:00')).toBe('2026-11-01');
    expect(diaOperacionalEm(madrugada, '02:00')).toBe('2026-11-01');
    expect(diaOperacionalEm(madrugada, '02:01')).toBe('2026-10-31');
    expect(diaOperacionalEm(new Date('2026-11-01T08:00:00Z'), '05:00')).toBe('2026-11-01');
    // A virada do ano e outro fuso.
    expect(mesOperacionalEm(new Date('2027-01-01T07:59:59Z'), '05:00')).toBe('2026-12');
    expect(diaOperacionalEm(new Date('2026-11-01T05:00:00Z'), '05:00', 'America/Manaus')).toBe('2026-10-31');
  });

  it('o tipo exibido cobre todos os canais (ERP 15.4.1)', () => {
    expect(tipoExibidoVenda('erp')).toBe('venda');
    expect(tipoExibidoVenda('totem')).toBe('pdv');
    expect(tipoExibidoVenda('ifood')).toBe('integracao');
    expect(Object.values(CANAIS_POR_TIPO_VENDA).flat().sort()).toEqual([...CANAIS_VENDA].sort());
  });

  it('sangria aceita a sangria do fechamento; sessões: "somente com diferença" da URL', () => {
    expect(filtroSangriasSchema.parse({ tipo: 'sangria_fechamento' }).tipo).toBe('sangria_fechamento');
    expect(filtroSangriasSchema.safeParse({ tipo: 'reforco' }).success).toBe(false);
    expect(filtroSessoesCaixaSchema.parse({ somenteComDiferenca: 'true' }).somenteComDiferenca).toBe(true);
    expect(filtroSessoesCaixaSchema.parse({}).somenteComDiferenca).toBe(false);
  });
});

/** Vetor da apuração do caixa (PDV 20.4; ERP 14.9) que o PDV e a API conferem; aqui, só a coerência interna. */
interface VetorApuracao {
  casos: Array<{
    nome: string;
    fundo_troco: string;
    sangria_fechamento: string;
    esperado: Record<string, string> & { formas: Record<string, { calculado: string }> };
  }>;
}

describe('caixa.apuracao.vetores.json', () => {
  const vetor = JSON.parse(
    readFileSync(new URL('../testes/sync/caixa.apuracao.vetores.json', import.meta.url), 'utf8'),
  ) as VetorApuracao;

  it.each(vetor.casos.map((c) => [c.nome, c] as const))(
    '%s: as parcelas fecham o dinheiro esperado',
    (_, c) => {
      const e = c.esperado;
      const dinheiro = dec(c.fundo_troco)
        .plus(dec(e.vendas_dinheiro))
        .minus(dec(e.troco_outras_formas))
        .plus(dec(e.reforcos))
        .minus(dec(e.sangrias))
        .minus(dec(e.estornos_dinheiro))
        .minus(dec(e.devolucoes));
      expect(decTexto(dinheiro, 2)).toBe(e.dinheiro);
      expect(e.formas.dinheiro!.calculado).toBe(e.dinheiro);
      expect(decTexto(dinheiro.minus(dec(c.sangria_fechamento)), 2)).toBe(e.gaveta_apos_sangria_fechamento);
    },
  );
});

describe('conferência do fechamento (F3-B9; D114)', () => {
  const formas = (...pares: Array<[string, string]>) =>
    pares.map(([valorCalculado, valorConferido]) => ({ valorCalculado, valorConferido }));

  it('com a tolerância padrão (R$ 0,00), qualquer centavo de diferença numa forma é "Divergente"', () => {
    expect(situacaoConferencia(formas(['225.00', '225.00'], ['35.00', '35.00']), '0.00')).toBe('conferida');
    expect(situacaoConferencia(formas(['225.00', '224.99'], ['35.00', '35.00']), '0.00')).toBe('divergente');
    expect(situacaoConferencia(formas(['225.00', '225.00'], ['35.00', '35.01']), '0')).toBe('divergente');
  });

  it('dentro da tolerância, para mais ou para menos, em cada forma; fora dela em qualquer forma, diverge', () => {
    expect(situacaoConferencia(formas(['225.00', '224.95'], ['35.00', '35.05']), '0.05')).toBe('conferida');
    expect(situacaoConferencia(formas(['225.00', '224.94'], ['35.00', '35.00']), '0.05')).toBe('divergente');
    // As diferenças não se compensam entre as formas: −5 no dinheiro e +5 no PIX continuam divergentes.
    expect(situacaoConferencia(formas(['225.00', '220.00'], ['35.00', '40.00']), '0.05')).toBe('divergente');
    expect(situacaoConferencia(formas(['10.00', '15.00']), '5.00')).toBe('conferida');
  });

  it('forma sem venda: calculado 0 conferido 0 não diverge; conferido acima de 0 diverge; sem formas, conferida', () => {
    expect(situacaoConferencia(formas(['0.00', '0.00'], ['35.00', '35.00']), '0.00')).toBe('conferida');
    expect(situacaoConferencia(formas(['0.00', '2.00']), '0.00')).toBe('divergente');
    expect(situacaoConferencia([], '0.00')).toBe('conferida');
  });

  it('a diferença é conferido − calculado em decimal, sem ponto flutuante', () => {
    expect(diferencaConferencia('223.50', '225.00')).toBe('-1.50');
    expect(diferencaConferencia('0.30', '0.10')).toBe('0.20');
    expect(diferencaConferencia('9999999999999.99', '0.01')).toBe('9999999999999.98');
  });

  it('o corpo: valor em texto com vírgula ou ponto, normalizado; recusa número, sinal, 3 casas e forma repetida', () => {
    const forma = '01a18752-3782-7bda-ad3e-2d6d1a3d1fa7';
    const outra = '01a18752-c8a9-7970-9641-9f828b9d2434';
    expect(
      conferirSessaoSchema.parse({
        formas: [
          { formaPagamentoId: forma, valorConferido: '223,5' },
          { formaPagamentoId: outra, valorConferido: ' 35 ' },
        ],
        observacao: '  ',
      }),
    ).toEqual({
      versao: null,
      formas: [
        { formaPagamentoId: forma, valorConferido: '223.50' },
        { formaPagamentoId: outra, valorConferido: '35.00' },
      ],
      observacao: null,
    });
    for (const valorConferido of [223.5, '-1.00', '1.005', '', '1.234,56', 'abc'])
      expect(
        conferirSessaoSchema.safeParse({ formas: [{ formaPagamentoId: forma, valorConferido }] }).success,
        String(valorConferido),
      ).toBe(false);
    expect(
      conferirSessaoSchema.safeParse({
        formas: [
          { formaPagamentoId: forma, valorConferido: '1' },
          { formaPagamentoId: forma.toUpperCase(), valorConferido: '2' },
        ],
      }).success,
    ).toBe(false);
    const longa = 'x'.repeat(OBSERVACAO_CONFERENCIA_MAX + 1);
    expect(conferirSessaoSchema.safeParse({ formas: [], observacao: longa }).success).toBe(false);
    expect(conferirSessaoSchema.parse({ formas: [], versao: 3 }).versao).toBe(3);
  });

  it('as quatro situações do filtro da listagem', () => {
    expect(SITUACOES_SESSAO_CAIXA).toEqual(['aberta', 'fechada', 'conferida', 'divergente']);
    expect(filtroSessoesCaixaSchema.parse({ situacao: 'divergente' }).situacao).toBe('divergente');
    expect(filtroSessoesCaixaSchema.safeParse({ situacao: 'fechada_forcado' }).success).toBe(false);
  });
});

describe('cancelar venda pelo ERP (F3-B11; D112, D113)', () => {
  it('motivo de 15 a 255 sem os espaços das pontas, como no caixa (O6); forma e confirmação com padrão', () => {
    expect(cancelarVendaSchema.parse({ motivo: '  Venda registrada com erro  ' })).toEqual({
      motivo: 'Venda registrada com erro',
      formaDevolucao: null,
      confirmarAvisos: false,
      clienteValeId: null,
      contaCorrenteDevolucaoId: null,
    });
    // A conta de onde sai o dinheiro do cofre (F4-B17): o vazio do Select é nulo; o resto, um uuid.
    expect(
      cancelarVendaSchema.parse({ motivo: 'Venda registrada com erro', contaCorrenteDevolucaoId: '' })
        .contaCorrenteDevolucaoId,
    ).toBeNull();
    expect(
      cancelarVendaSchema.safeParse({
        motivo: 'Venda registrada com erro',
        contaCorrenteDevolucaoId: 'cofre',
      }).success,
    ).toBe(false);
    for (const motivo of ['curto demais', `   ${'x'.repeat(14)}   `, 'x'.repeat(256), undefined])
      expect(cancelarVendaSchema.safeParse({ motivo }).success, String(motivo)).toBe(false);
    expect(cancelarVendaSchema.safeParse({ motivo: 'x'.repeat(255) }).success).toBe(true);
    expect(
      cancelarVendaSchema.parse({
        motivo: 'Cliente devolveu tudo no dia seguinte',
        formaDevolucao: 'estorno_pix',
        confirmarAvisos: true,
      }),
    ).toMatchObject({ formaDevolucao: 'estorno_pix', confirmarAvisos: true });
    expect(
      cancelarVendaSchema.safeParse({
        motivo: 'Cliente devolveu tudo no dia seguinte',
        formaDevolucao: 'cheque',
      }).success,
    ).toBe(false);
  });

  it('o vale existe no contrato, mas fica fora das formas fixas: entra na prévia só com a v3 do venda.finalizada anunciada (F3-B50, D230)', () => {
    expect(FORMAS_DEVOLUCAO_CANCELAMENTO).toContain('vale');
    expect(FORMAS_DEVOLUCAO_DISPONIVEIS).not.toContain('vale');
    expect(FORMAS_DEVOLUCAO_DISPONIVEIS.every((f) => FORMAS_DEVOLUCAO_CANCELAMENTO.includes(f))).toBe(true);
  });
});

describe('rascunho da venda do ERP (F3-B56)', () => {
  const LOJA = '0190a000-0000-7000-8000-000000000001';
  const PRODUTO = '0190a000-0000-7000-8000-000000000002';
  const FORMA = '0190a000-0000-7000-8000-000000000003';

  it('padrões do POST: rascunho vazio, varejo, desconto do cliente ligado, frete zero e complementos vazios', () => {
    expect(criarRascunhoVendaSchema.parse({ lojaId: LOJA })).toEqual({
      lojaId: LOJA,
      clienteId: null,
      cpfCnpjNota: null,
      nomeNota: null,
      vendedorId: null,
      tipoPreco: 'varejo',
      enderecoEntregaId: null,
      enderecoFaturamentoId: null,
      descontoTotal: null,
      acrescimoTotal: null,
      descontoCliente: true,
      valorFrete: '0',
      itens: [],
      pagamentos: [],
      complementos: {
        dataEntrega: null,
        observacao: null,
        observacaoNfe: null,
        freteModalidade: null,
        freteTipo: null,
        transportadoraId: null,
        volumes: [],
      },
    });
  });

  it('só o que a tela escolhe: a conta pronta some, a vírgula vira ponto e o desconto é em R$ ou em %', () => {
    const r = alterarRascunhoVendaSchema.parse({
      versao: '7',
      itens: [{ produtoId: PRODUTO, quantidade: '1,5', precoUnitario: '0.01', total: '0.01' }],
      pagamentos: [{ formaPagamentoId: FORMA, valor: 10 }],
      descontoTotal: { percentual: '5' },
    });
    expect(r.versao).toBe(7);
    expect(r.itens[0]).toEqual({
      produtoId: PRODUTO,
      variacaoId: null,
      codigoBarrasId: null,
      loteId: null,
      quantidade: '1.5',
      precoManual: null,
      descontoItem: null,
      complementos: [],
      combo: null,
      // O vínculo com o item do orçamento (F3-B62): nulo na venda que não veio de um.
      itemOrcamentoId: null,
    });
    // O lote escolhido (F3-B56) passa pelo contrato; o vazio vira nulo e o que não é uuid é recusado.
    const comLote = alterarRascunhoVendaSchema.parse({
      versao: 1,
      itens: [
        { produtoId: PRODUTO, quantidade: '1', loteId: FORMA },
        { produtoId: PRODUTO, quantidade: '1', loteId: '' },
      ],
    });
    expect(comLote.itens.map((i) => i.loteId)).toEqual([FORMA, null]);
    expect(
      alterarRascunhoVendaSchema.safeParse({
        versao: 1,
        itens: [{ produtoId: PRODUTO, quantidade: '1', loteId: 'L-123' }],
      }).success,
    ).toBe(false);
    expect(r.pagamentos[0]).toMatchObject({ valor: '10', parcelas: 1, vencimentos: null });
    expect(r.descontoTotal).toEqual({ percentual: '5' });
    for (const ruim of [{ valor: '1', percentual: '1' }, { valor: '-1' }, { valor: '1e3' }])
      expect(alterarRascunhoVendaSchema.safeParse({ versao: 1, descontoTotal: ruim }).success).toBe(false);
    expect(alterarRascunhoVendaSchema.safeParse({ versao: 1, tipoPreco: 'parcelado' }).success).toBe(false);
  });

  it('CPF/CNPJ da nota só válido (com ou sem máscara); frete e volumes da aba Complementos', () => {
    expect(criarRascunhoVendaSchema.parse({ lojaId: LOJA, cpfCnpjNota: '529.982.247-25' }).cpfCnpjNota).toBe(
      '52998224725',
    );
    expect(criarRascunhoVendaSchema.parse({ lojaId: LOJA, cpfCnpjNota: '' }).cpfCnpjNota).toBeNull();
    expect(criarRascunhoVendaSchema.safeParse({ lojaId: LOJA, cpfCnpjNota: '111.111.111-11' }).success).toBe(
      false,
    );
    const c = alterarComplementosVendaSchema.parse({
      versao: 3,
      freteModalidade: '9',
      freteTipo: 'retirada',
      volumes: [{ quantidade: '2', pesoBruto: '10,5' }],
    });
    expect(c.volumes).toEqual([
      { quantidade: 2, especie: null, marca: null, numeracao: null, pesoLiquido: null, pesoBruto: '10.5' },
    ]);
    expect(alterarComplementosVendaSchema.safeParse({ versao: 3, freteModalidade: '5' }).success).toBe(false);
  });
});
