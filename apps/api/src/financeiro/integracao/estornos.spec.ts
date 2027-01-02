import { describe, expect, it } from 'vitest';
import {
  estornoDaVenda,
  type ContaDoEstorno,
  type ContextoEstornoVenda,
  type EstornoDaVenda,
  type OperacaoEstorno,
  type PagamentoDoEstorno,
} from './estornos.js';
import type { FormaDoFinanceiro } from './venda.js';

// Os vetores do gerador puro do estorno da venda cancelada (F4-B17; plano da Fase 4 › F4-B17). Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VENDA = { id: id(1), numeroExibicao: '01-000123', lojaId: id(2) };
const CAIXA_LOJA = id(10);
const CONTA_BANCO = id(11);
const CONTA_ADQUIRENTE = id(12);
const COFRE = id(13);
const PLANO_DEVOLUCOES = id(21);
const PLANO_GORJETAS = id(22);
const FORMAS = {
  dinheiro: id(100),
  pix: id(101),
  debito: id(102),
  credito: id(103),
  vale: id(108),
  caderneta: id(105),
  cheque: id(110),
  va: id(104),
};

const conta = (cid: string, ativa = true) => ({ id: cid, ativa });
const plano = (pid: string, ativo = true) => ({ id: pid, ativo, analitica: true });
const forma = (
  fid: string,
  tipoForma: string,
  extra: Partial<FormaDoFinanceiro> = {},
): FormaDoFinanceiro => ({
  id: fid,
  tipoForma,
  aPrazo: false,
  creditoFuncionario: false,
  eBoleto: false,
  diasRecebimento: 0,
  contaCorrente: conta(CONTA_BANCO),
  plano: plano(id(20)),
  ...extra,
});
const TODAS = new Map(
  [
    forma(FORMAS.dinheiro, 'dinheiro', { contaCorrente: null }),
    forma(FORMAS.pix, 'pix'),
    forma(FORMAS.debito, 'cartao_debito', { contaCorrente: conta(CONTA_ADQUIRENTE), diasRecebimento: 1 }),
    forma(FORMAS.credito, 'cartao_credito', { contaCorrente: conta(CONTA_ADQUIRENTE), diasRecebimento: 30 }),
    forma(FORMAS.vale, 'vale', { contaCorrente: null }),
    forma(FORMAS.caderneta, 'a_prazo', { aPrazo: true, contaCorrente: null }),
    forma(FORMAS.cheque, 'cheque'),
    forma(FORMAS.va, 'vale_alimentacao', { contaCorrente: conta(CONTA_ADQUIRENTE) }),
  ].map((f) => [f.id, f]),
);

let seq = 500;
const pagamento = (
  formaId: string,
  tipoForma: string,
  valor: string,
  extra: Partial<PagamentoDoEstorno> = {},
): PagamentoDoEstorno => ({
  id: id(seq++),
  formaPagamentoId: formaId,
  descricaoForma: tipoForma,
  tipoForma,
  valor,
  troco: '0.00',
  valorTaxaServico: '0.00',
  lancaQuitada: ['dinheiro', 'pix', 'cheque'].includes(tipoForma),
  estorno: null,
  valeCancelado: false,
  ...extra,
});

/** A conta da venda do pagamento: uma parcela por valor, a primeira `pagas` com uma baixa válida. */
const contaDe = (
  pg: PagamentoDoEstorno,
  valores: string[],
  pagas = 0,
  extra: Partial<ContaDoEstorno> = {},
): ContaDoEstorno => {
  const cid = id(seq++);
  return {
    id: cid,
    codigo: seq,
    origem: 'venda',
    origemItem: pg.id,
    tipo: 'receber',
    pagamentoVendaId: pg.id,
    contaCorrentePrevistaId: CONTA_ADQUIRENTE,
    parcelas: valores.map((v, i) => ({
      id: id(seq++),
      situacao: i < pagas ? 'quitada' : 'em_aberto',
      valor: v,
      baixasValidas: i < pagas ? [id(seq++)] : [],
    })),
    ...extra,
  };
};

const ctx = (extra: Partial<ContextoEstornoVenda> = {}): ContextoEstornoVenda => ({
  consolidacao: 'por_venda',
  sessaoComFinanceiro: true,
  vendaComFinanceiroPendente: false,
  caixaLoja: conta(CAIXA_LOJA),
  planoDevolucoes: plano(PLANO_DEVOLUCOES),
  planoGorjetas: plano(PLANO_GORJETAS),
  pagamentosTransferidos: new Set(),
  erp: false,
  devolucao: null,
  dia: '2027-01-31',
  ...extra,
});

const gerado = (r: EstornoDaVenda): OperacaoEstorno[] => {
  if (r.situacao !== 'gerado') throw new Error(`pendente: ${JSON.stringify(r.pendencias)}`);
  return r.operacoes;
};
const pendencias = (r: EstornoDaVenda) => {
  if (r.situacao !== 'pendente') throw new Error(`gerado: ${JSON.stringify(r.operacoes)}`);
  return r.pendencias.map((p) => p.motivo);
};
const mensagem = (r: EstornoDaVenda) => {
  if (r.situacao !== 'pendente') throw new Error(`gerado: ${JSON.stringify(r.operacoes)}`);
  return r.pendencias.map((p) => p.mensagem).join(' ');
};
/** O contexto do cancelamento pelo ERP com a forma de devolução dada (`null` = sem valor a devolver). */
const doErp = (devolucao: ContextoEstornoVenda['devolucao'], extra: Partial<ContextoEstornoVenda> = {}) =>
  ctx({ erp: true, devolucao, ...extra });
const tipos = (ops: OperacaoEstorno[]) => ops.map((o) => o.tipo);
const contas = (ops: OperacaoEstorno[]) => ops.flatMap((o) => (o.tipo === 'conta' ? [o] : []));

describe('estornoDaVenda (F4-B17)', () => {
  it('por venda: a baixa quitada estornada e a conta cancelada; a caderneta em aberto só cancelada', () => {
    const din = pagamento(FORMAS.dinheiro, 'dinheiro', '30.00', { estorno: 'dinheiro_devolvido' });
    const cad = pagamento(FORMAS.caderneta, 'a_prazo', '70.00', { estorno: 'credito_cancelado' });
    const kDin = contaDe(din, ['30.00'], 1);
    const kCad = contaDe(cad, ['35.00', '35.00']);
    const ops = gerado(estornoDaVenda(VENDA, [din, cad], [kDin, kCad], TODAS, ctx()));
    expect(tipos(ops)).toEqual(['estornar_baixa', 'cancelar', 'cancelar']);
    expect(ops[0]).toMatchObject({ contaId: kDin.id, baixaId: kDin.parcelas[0]!.baixasValidas[0] });
    expect(ops.slice(1)).toEqual([
      { tipo: 'cancelar', contaId: kDin.id, parcelaIds: null },
      { tipo: 'cancelar', contaId: kCad.id, parcelaIds: null },
    ]);
  });

  it('por sessão: o quitado vira o estorno_venda da forma, pelo recebido, sem tocar na sessão', () => {
    const din = pagamento(FORMAS.dinheiro, 'dinheiro', '50.00', { estorno: 'dinheiro_devolvido' });
    const pix1 = pagamento(FORMAS.pix, 'pix', '20.00', { estorno: 'pix_devolucao_manual' });
    const pix2 = pagamento(FORMAS.pix, 'pix', '10.00', { estorno: 'pix_devolvido_api' });
    const ops = gerado(
      estornoDaVenda(VENDA, [din, pix1, pix2], [], TODAS, ctx({ consolidacao: 'por_sessao' })),
    );
    const docs = contas(ops);
    expect(
      docs.map((d) => [
        d.conta.origem,
        d.conta.origemItem,
        d.conta.tipo,
        d.baixa?.contaCorrenteId,
        d.baixa?.valorPago,
      ]),
    ).toEqual([
      ['estorno_venda', FORMAS.dinheiro, 'pagar', CAIXA_LOJA, '50.00'],
      // Os dois PIX da mesma forma são um documento só (venda × forma).
      ['estorno_venda', FORMAS.pix, 'pagar', CONTA_BANCO, '30.00'],
    ]);
    expect(
      docs.every((d) => d.conta.planoContasId === PLANO_DEVOLUCOES && d.conta.origemId === VENDA.id),
    ).toBe(true);
  });

  it('por sessão: a gorjeta volta do passivo; o troco da forma quitada não volta à Caixa – loja', () => {
    // O cheque quitado com "Dá troco", devolvido ao cliente (o caixa desconhecido desfaz, como o estorno no meio).
    const cheque = pagamento(FORMAS.cheque, 'cheque', '70.00', { troco: '30.00', valorTaxaServico: '7.00' });
    const r = estornoDaVenda(VENDA, [cheque], [], TODAS, ctx({ consolidacao: 'por_sessao' }));
    const docs = contas(gerado(r));
    expect(
      docs.map((d) => [
        d.conta.origemItem,
        d.conta.tipo,
        d.conta.planoContasId,
        d.baixa?.contaCorrenteId,
        d.baixa?.valorPago,
      ]),
    ).toEqual([
      // O recebido: 70 − 7 de gorjeta + 30 de troco (o que entrou na conta da forma, D312).
      [FORMAS.cheque, 'pagar', PLANO_DEVOLUCOES, CONTA_BANCO, '93.00'],
      [`${FORMAS.cheque}:gorjeta`, 'pagar', PLANO_GORJETAS, CONTA_BANCO, '7.00'],
    ]);
    // O troco saiu da gaveta e não voltou (como o caixa conta, PDV 21.2): nenhuma conta a receber na Caixa – loja.
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['troco_fica']);
  });

  it('por sessão: o troco da forma em aberto (VA de papel) não volta, e a conta da venda se desfaz', () => {
    const va = pagamento(FORMAS.va, 'vale_alimentacao', '40.00', {
      troco: '10.00',
      estorno: 'pos_cancelado_na_maquininha',
    });
    const kVa = contaDe(va, ['40.00']);
    const r = estornoDaVenda(VENDA, [va], [kVa], TODAS, ctx({ consolidacao: 'por_sessao' }));
    expect(gerado(r)).toEqual([{ tipo: 'cancelar', contaId: kVa.id, parcelaIds: null }]);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['troco_fica']);
  });

  it('por venda: a conta a pagar do troco (<pagamento>:troco) fica; só a do VA se desfaz', () => {
    const va = pagamento(FORMAS.va, 'vale_alimentacao', '45.00', {
      troco: '5.00',
      estorno: 'pos_cancelado_na_maquininha',
    });
    const kVa = contaDe(va, ['45.00']);
    const kTroco = contaDe(va, ['5.00'], 1, { origemItem: `${va.id}:troco`, tipo: 'pagar' });
    const ops = gerado(estornoDaVenda(VENDA, [va], [kVa, kTroco], TODAS, ctx()));
    expect(ops).toEqual([{ tipo: 'cancelar', contaId: kVa.id, parcelaIds: null }]);
  });

  it('o credito_cancelado da forma quitada (o cheque que ficou na gaveta) é mantido', () => {
    const cheque = pagamento(FORMAS.cheque, 'cheque', '50.00', { estorno: 'credito_cancelado' });
    const r = estornoDaVenda(VENDA, [cheque], [contaDe(cheque, ['50.00'], 1)], TODAS, ctx());
    expect(gerado(r)).toEqual([]);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['mantido']);
  });

  it('a conta com parcela renegociada: a renegociação fica, anotada', () => {
    const cad = pagamento(FORMAS.caderneta, 'a_prazo', '40.00', { estorno: 'credito_cancelado' });
    const k = contaDe(cad, ['20.00', '20.00']);
    const renegociada: ContaDoEstorno = {
      ...k,
      parcelas: [{ ...k.parcelas[0]!, situacao: 'renegociada' }, k.parcelas[1]!],
    };
    const r = estornoDaVenda(VENDA, [cad], [renegociada], TODAS, ctx());
    expect(gerado(r)).toEqual([{ tipo: 'cancelar', contaId: k.id, parcelaIds: null }]);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['renegociada']);
  });

  it('a caderneta com parcela já recebida: pendente (credito_recebido), sem estornar o recebimento', () => {
    const cad = pagamento(FORMAS.caderneta, 'a_prazo', '30.00', { estorno: 'credito_cancelado' });
    const k = contaDe(cad, ['10.00', '10.00', '10.00'], 1);
    expect(pendencias(estornoDaVenda(VENDA, [cad], [k], TODAS, ctx()))).toEqual(['credito_recebido']);
    expect(pendencias(estornoDaVenda(VENDA, [cad], [k], TODAS, doErp(null)))).toEqual(['credito_recebido']);
    expect(mensagem(estornoDaVenda(VENDA, [cad], [k], TODAS, ctx()))).toContain(
      'Estorne o recebimento no financeiro',
    );
  });

  it('a parcela paga no recebimento de crediário do caixa: a pendência manda cancelar o recebimento no caixa', () => {
    // O financeiro não estorna a baixa `crediario_caixa` (ORIGEM_AUTOMATICA): a mensagem não pode pedir isso.
    const cad = pagamento(FORMAS.caderneta, 'a_prazo', '30.00', { estorno: 'credito_cancelado' });
    const k = contaDe(cad, ['10.00', '10.00', '10.00'], 1);
    const doCaixa: ContaDoEstorno = {
      ...k,
      parcelas: [{ ...k.parcelas[0]!, baixasDoCaixa: k.parcelas[0]!.baixasValidas }, ...k.parcelas.slice(1)],
    };
    const r = estornoDaVenda(VENDA, [cad], [doCaixa], TODAS, doErp(null));
    expect(pendencias(r)).toEqual(['credito_recebido']);
    expect(mensagem(r)).toContain('cancele o recebimento no próprio caixa');
    expect(mensagem(r)).not.toContain('Estorne o recebimento no financeiro');
  });

  describe('o portão do F4-B29 (D315): a parcela paga no caixa com a sessão do recebimento fechada', () => {
    const PLANO_CREDITOS = id(23);
    const PESSOA = id(24);
    const RECEBIMENTO = id(25);
    /** A caderneta com a primeira parcela paga no caixa: a baixa `crediario_caixa` da sessão fechada. */
    const doCaixaFechado = (pg: PagamentoDoEstorno) => {
      const k = contaDe(pg, ['10.00', '10.00', '10.00'], 1, { pessoaId: PESSOA });
      const baixa = k.parcelas[0]!.baixasValidas[0]!;
      const fechada = {
        id: baixa,
        recebimentoId: RECEBIMENTO,
        valorPago: '10.00',
        contaCorrenteId: CAIXA_LOJA,
        formaPagamentoId: FORMAS.dinheiro,
      };
      const conta: ContaDoEstorno = {
        ...k,
        parcelas: [
          { ...k.parcelas[0]!, baixasDoCaixa: [baixa], baixasDoCaixaFechadas: [fechada] },
          ...k.parcelas.slice(1),
        ],
      };
      return { conta, baixa };
    };

    it('o valor pago vira crédito do cliente: a baixa estornada, a conta cancelada e as duas contas do recebimento', () => {
      const cad = pagamento(FORMAS.caderneta, 'a_prazo', '30.00', { estorno: 'credito_cancelado' });
      const { conta: k, baixa } = doCaixaFechado(cad);
      for (const contexto of [ctx(), doErp(null)]) {
        const r = estornoDaVenda(VENDA, [cad], [k], TODAS, {
          ...contexto,
          planoCreditos: plano(PLANO_CREDITOS),
        });
        const ops = gerado(r);
        expect(ops.filter((o) => o.tipo !== 'conta')).toEqual([
          { tipo: 'estornar_baixa', contaId: k.id, baixaId: baixa },
          { tipo: 'cancelar', contaId: k.id, parcelaIds: null },
        ]);
        const [devolve, credito] = contas(ops);
        // O dinheiro volta à Caixa – loja (o estorno da baixa o tirou), numa conta quitada do recebimento.
        expect(devolve!.conta).toMatchObject({
          tipo: 'receber',
          origem: 'recebimento_crediario',
          origemId: RECEBIMENTO,
          origemItem: `${baixa}:credito`,
          pessoaId: null,
          planoContasId: PLANO_CREDITOS,
        });
        expect(devolve!.baixa).toMatchObject({
          valorPago: '10.00',
          contaCorrenteId: CAIXA_LOJA,
          origem: 'crediario_caixa',
        });
        // E o crédito do cliente (a conta a pagar da pessoa), em aberto.
        expect(credito!.conta).toMatchObject({
          tipo: 'pagar',
          origem: 'credito_cliente',
          origemId: RECEBIMENTO,
          origemItem: `venda:${baixa}`,
          pessoaId: PESSOA,
          planoContasId: PLANO_CREDITOS,
          parcelas: [{ valor: '10.00' }],
        });
        expect(credito!.baixa).toBeNull();
        expect(r.anotacoes.map((a) => a.tipo)).toContain('credito_do_cliente');
      }
    });

    it('sem o plano de créditos de clientes: pendente (plano_creditos_ausente), nada lançado', () => {
      const cad = pagamento(FORMAS.caderneta, 'a_prazo', '30.00', { estorno: 'credito_cancelado' });
      const { conta: k } = doCaixaFechado(cad);
      expect(
        pendencias(estornoDaVenda(VENDA, [cad], [k], TODAS, doErp(null, { planoCreditos: null }))),
      ).toEqual(['plano_creditos_ausente']);
    });

    it('com uma baixa de fora do caixa fechado (a sessão aberta ou o financeiro): continua credito_recebido', () => {
      const cad = pagamento(FORMAS.caderneta, 'a_prazo', '30.00', { estorno: 'credito_cancelado' });
      const { conta: k } = doCaixaFechado(cad);
      const outra = id(seq++);
      const mista: ContaDoEstorno = {
        ...k,
        parcelas: [
          k.parcelas[0]!,
          { ...k.parcelas[1]!, situacao: 'quitada', baixasValidas: [outra] },
          k.parcelas[2]!,
        ],
      };
      const r = estornoDaVenda(
        VENDA,
        [cad],
        [mista],
        TODAS,
        doErp(null, { planoCreditos: plano(PLANO_CREDITOS) }),
      );
      expect(pendencias(r)).toEqual(['credito_recebido']);
      // Com a sessão do recebimento aberta, a mensagem continua mandando ao caixa.
      const aberta: ContaDoEstorno = {
        ...k,
        parcelas: [{ ...k.parcelas[0]!, baixasDoCaixaFechadas: [] }, ...k.parcelas.slice(1)],
      };
      const r2 = estornoDaVenda(
        VENDA,
        [cad],
        [aberta],
        TODAS,
        doErp(null, { planoCreditos: plano(PLANO_CREDITOS) }),
      );
      expect(pendencias(r2)).toEqual(['credito_recebido']);
      expect(mensagem(r2)).toContain('cancele o recebimento no próprio caixa');
    });
  });

  it('por sessão: sem o plano Gorjetas a repassar, a gorjeta devolvida fica pendente', () => {
    const cheque = pagamento(FORMAS.cheque, 'cheque', '50.00', { valorTaxaServico: '5.00' });
    const r = estornoDaVenda(
      VENDA,
      [cheque],
      [],
      TODAS,
      ctx({ consolidacao: 'por_sessao', planoGorjetas: null }),
    );
    expect(pendencias(r)).toEqual(['plano_gorjeta_ausente']);
  });

  it('O22: o cartão devolvido em dinheiro fica, e a gaveta sai num estorno_venda :gaveta', () => {
    const deb = pagamento(FORMAS.debito, 'cartao_debito', '45.00', { estorno: 'devolvido_em_dinheiro' });
    const k = contaDe(deb, ['45.00']);
    const r = estornoDaVenda(VENDA, [deb], [k], TODAS, ctx());
    const ops = gerado(r);
    expect(tipos(ops)).toEqual(['conta']);
    expect(contas(ops)[0]).toMatchObject({
      conta: { origem: 'estorno_venda', origemItem: `${FORMAS.debito}:gaveta`, tipo: 'pagar' },
      baixa: { contaCorrenteId: CAIXA_LOJA, valorPago: '45.00' },
    });
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['devolvido_em_dinheiro']);
  });

  it('O22 sem o plano ou sem a Caixa – loja: pendente, com o motivo', () => {
    const deb = pagamento(FORMAS.debito, 'cartao_debito', '45.00', { estorno: 'devolvido_em_dinheiro' });
    const k = contaDe(deb, ['45.00']);
    expect(pendencias(estornoDaVenda(VENDA, [deb], [k], TODAS, ctx({ planoDevolucoes: null })))).toEqual([
      'plano_devolucoes_ausente',
    ]);
    expect(pendencias(estornoDaVenda(VENDA, [deb], [k], TODAS, ctx({ caixaLoja: null })))).toEqual([
      'conta_corrente_ausente',
    ]);
    expect(
      pendencias(estornoDaVenda(VENDA, [deb], [k], TODAS, ctx({ caixaLoja: conta(CAIXA_LOJA, false) }))),
    ).toEqual(['conta_corrente_inativa']);
  });

  it('o não devolvido, o vale e o transferido (pelo payload ou por outra venda) não estornam nada', () => {
    const din = pagamento(FORMAS.dinheiro, 'dinheiro', '10.00', { estorno: 'dinheiro_nao_devolvido' });
    const vale = pagamento(FORMAS.vale, 'vale', '5.00', { estorno: 'vale_restituido' });
    const pix = pagamento(FORMAS.pix, 'pix', '8.00', { estorno: 'transferido' });
    const deb = pagamento(FORMAS.debito, 'cartao_debito', '9.00', { estorno: 'tef_cancelado' });
    const r = estornoDaVenda(
      VENDA,
      [din, vale, pix, deb],
      [contaDe(din, ['10.00'], 1), contaDe(pix, ['8.00'], 1), contaDe(deb, ['9.00'])],
      TODAS,
      ctx({ pagamentosTransferidos: new Set([deb.id]) }),
    );
    expect(gerado(r)).toEqual([]);
    expect(r.anotacoes.map((a) => a.tipo).sort()).toEqual(['mantido', 'transferido', 'transferido', 'vale']);
  });

  it('a venda com o financeiro pendente (sem conta): o estorno da conta fica pendente; o O22 sai da gaveta', () => {
    const din = pagamento(FORMAS.dinheiro, 'dinheiro', '10.00', { estorno: 'dinheiro_devolvido' });
    expect(
      pendencias(estornoDaVenda(VENDA, [din], [], TODAS, ctx({ vendaComFinanceiroPendente: true }))),
    ).toEqual(['original_pendente']);
    const deb = pagamento(FORMAS.debito, 'cartao_debito', '20.00', { estorno: 'devolvido_em_dinheiro' });
    const ops = gerado(estornoDaVenda(VENDA, [deb], [], TODAS, ctx({ vendaComFinanceiroPendente: true })));
    expect(contas(ops).map((o) => o.conta.origemItem)).toEqual([`${FORMAS.debito}:gaveta`]);
  });

  it('a baixa interna no caixa (credito_cancelado): nada pelo pagamento, só a despesa', () => {
    const consumo = pagamento(id(120), 'consumo_interno', '0.01', {
      lancaQuitada: true,
      estorno: 'credito_cancelado',
    });
    const r = estornoDaVenda(VENDA, [consumo], [], TODAS, ctx({ consolidacao: 'por_sessao' }));
    expect(gerado(r)).toEqual([]);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['baixa_interna']);
  });

  it('a venda de antes da integração (sem conta) não estorna nada, sem erro', () => {
    const din = pagamento(FORMAS.dinheiro, 'dinheiro', '10.00', { estorno: 'dinheiro_devolvido' });
    const r = estornoDaVenda(VENDA, [din], [], TODAS, ctx());
    expect(gerado(r)).toEqual([]);
    expect(r.anotacoes[0]?.tipo).toBe('sem_original');
    // Por sessão, a sessão fechada sem conta da sessão também.
    expect(
      gerado(
        estornoDaVenda(
          VENDA,
          [din],
          [],
          TODAS,
          ctx({ consolidacao: 'por_sessao', sessaoComFinanceiro: false }),
        ),
      ),
    ).toEqual([]);
  });

  it('a baixa interna: a baixa da despesa estornada e a conta cancelada', () => {
    const k: ContaDoEstorno = {
      ...contaDe(pagamento(FORMAS.dinheiro, 'consumo_interno', '0.01'), ['12.00'], 1),
      origem: 'baixa_interna',
      origemItem: '',
      tipo: 'pagar',
      pagamentoVendaId: null,
    };
    expect(tipos(gerado(estornoDaVenda(VENDA, [], [k], TODAS, ctx())))).toEqual([
      'estornar_baixa',
      'cancelar',
    ]);
  });

  it('sem o plano Devoluções de vendas: pendente, nada lançado', () => {
    const din = pagamento(FORMAS.dinheiro, 'dinheiro', '10.00', { estorno: 'dinheiro_devolvido' });
    const r = estornoDaVenda(
      VENDA,
      [din],
      [],
      TODAS,
      ctx({ consolidacao: 'por_sessao', planoDevolucoes: null }),
    );
    expect(r.situacao).toBe('pendente');
    if (r.situacao === 'pendente') expect(r.pendencias[0]?.motivo).toBe('plano_devolucoes_ausente');
  });

  describe('cancelamento pelo ERP', () => {
    it('dinheiro do cofre: a conta quitada fica, e o recebido sai do cofre; a caderneta se desfaz', () => {
      const din = pagamento(FORMAS.dinheiro, 'dinheiro', '30.00');
      const cad = pagamento(FORMAS.caderneta, 'a_prazo', '20.00');
      const kCad = contaDe(cad, ['20.00']);
      const ops = gerado(
        estornoDaVenda(
          VENDA,
          [din, cad],
          [contaDe(din, ['30.00'], 1), kCad],
          TODAS,
          doErp({ forma: 'dinheiro_cofre', conta: conta(COFRE) }),
        ),
      );
      expect(tipos(ops)).toEqual(['cancelar', 'conta']);
      expect(ops[0]).toMatchObject({ contaId: kCad.id });
      expect(contas(ops)[0]).toMatchObject({
        conta: { origemItem: FORMAS.dinheiro },
        baixa: { contaCorrenteId: COFRE, valorPago: '30.00' },
      });
    });

    it('estorno no cartão: as parcelas em aberto canceladas e as já pagas numa conta a pagar à adquirente', () => {
      const cred = pagamento(FORMAS.credito, 'cartao_credito', '90.00');
      const k = contaDe(cred, ['30.00', '30.00', '30.00'], 1);
      const ops = gerado(
        estornoDaVenda(VENDA, [cred], [k], TODAS, doErp({ forma: 'estorno_cartao', conta: null })),
      );
      expect(ops[0]).toEqual({
        tipo: 'cancelar',
        contaId: k.id,
        parcelaIds: [k.parcelas[1]!.id, k.parcelas[2]!.id],
      });
      expect(contas(ops)[0]).toMatchObject({
        conta: {
          origem: 'devolucao',
          origemItem: `cancelamento:${k.id}`,
          tipo: 'pagar',
          pessoaId: null,
          contaCorrentePrevistaId: CONTA_ADQUIRENTE,
          parcelas: [{ valor: '30.00' }],
        },
        baixa: null,
      });
    });

    it('estorno no PIX: sai da conta do PIX; vale: nada sai', () => {
      const pix = pagamento(FORMAS.pix, 'pix', '25.00');
      const k = contaDe(pix, ['25.00'], 1);
      const doPix = contas(
        gerado(
          estornoDaVenda(
            VENDA,
            [pix],
            [k],
            TODAS,
            doErp({ forma: 'estorno_pix', conta: conta(CONTA_BANCO) }),
          ),
        ),
      );
      expect(doPix[0]?.baixa).toMatchObject({ contaCorrenteId: CONTA_BANCO, valorPago: '25.00' });
      const r = estornoDaVenda(VENDA, [pix], [k], TODAS, doErp({ forma: 'vale', conta: null }));
      expect(gerado(r)).toEqual([]);
      expect(r.anotacoes[0]?.tipo).toBe('devolucao_em_vale');
    });

    it('o cofre ausente: pendente', () => {
      const din = pagamento(FORMAS.dinheiro, 'dinheiro', '30.00');
      const r = estornoDaVenda(
        VENDA,
        [din],
        [contaDe(din, ['30.00'], 1)],
        TODAS,
        doErp({ forma: 'dinheiro_cofre', conta: null }),
      );
      expect(pendencias(r)).toEqual(['conta_corrente_ausente']);
      const inativo = estornoDaVenda(
        VENDA,
        [din],
        [contaDe(din, ['30.00'], 1)],
        TODAS,
        doErp({ forma: 'dinheiro_cofre', conta: conta(COFRE, false) }),
      );
      expect(pendencias(inativo)).toEqual(['conta_corrente_inativa']);
    });

    it('estorno no cartão: a gorjeta já paga volta em "Gorjetas a repassar"; a conta do troco fica', () => {
      const cred = pagamento(FORMAS.credito, 'cartao_credito', '110.00', { valorTaxaServico: '10.00' });
      const k = contaDe(cred, ['100.00'], 1);
      const kGorjeta = contaDe(cred, ['10.00'], 1, { origemItem: `${cred.id}:gorjeta` });
      const kTroco = contaDe(cred, ['5.00'], 1, { origemItem: `${cred.id}:troco`, tipo: 'pagar' });
      const docs = contas(
        gerado(
          estornoDaVenda(
            VENDA,
            [cred],
            [k, kGorjeta, kTroco],
            TODAS,
            doErp({ forma: 'estorno_cartao', conta: null }),
          ),
        ),
      );
      expect(
        docs.map((d) => [d.conta.origemItem, d.conta.planoContasId, d.conta.parcelas[0]!.valor]),
      ).toEqual([
        [`cancelamento:${k.id}`, PLANO_DEVOLUCOES, '100.00'],
        [`cancelamento:${kGorjeta.id}`, PLANO_GORJETAS, '10.00'],
      ]);
      expect(
        pendencias(
          estornoDaVenda(
            VENDA,
            [cred],
            [k, kGorjeta],
            TODAS,
            doErp({ forma: 'estorno_cartao', conta: null }, { planoGorjetas: null }),
          ),
        ),
      ).toEqual(['plano_gorjeta_ausente']);
    });

    it('o pagamento com vale já cancelado entra na devolução, como o dinheiro', () => {
      const vale = pagamento(FORMAS.vale, 'vale', '15.00', { valeCancelado: true });
      const docs = contas(
        gerado(
          estornoDaVenda(VENDA, [vale], [], TODAS, doErp({ forma: 'dinheiro_cofre', conta: conta(COFRE) })),
        ),
      );
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({
        conta: { origemItem: FORMAS.vale },
        baixa: { contaCorrenteId: COFRE, valorPago: '15.00' },
      });
    });

    it('a baixa interna de caixa fechado (por sessão, sem forma de devolução): só a despesa se desfaz', () => {
      const consumo = pagamento(id(120), 'consumo_interno', '0.01', { lancaQuitada: true });
      const despesa: ContaDoEstorno = {
        ...contaDe(consumo, ['12.00'], 1),
        origem: 'baixa_interna',
        origemItem: '',
        tipo: 'pagar',
        pagamentoVendaId: null,
      };
      const r = estornoDaVenda(
        VENDA,
        [consumo],
        [despesa],
        TODAS,
        doErp(null, { consolidacao: 'por_sessao' }),
      );
      expect(tipos(gerado(r))).toEqual(['estornar_baixa', 'cancelar']);
      expect(r.anotacoes.map((a) => a.tipo)).toEqual(['baixa_interna']);
    });

    it('a venda só a prazo (sem forma de devolução): a caderneta em aberto se desfaz, nada sai', () => {
      const cad = pagamento(FORMAS.caderneta, 'a_prazo', '40.00');
      const k = contaDe(cad, ['20.00', '20.00']);
      expect(gerado(estornoDaVenda(VENDA, [cad], [k], TODAS, doErp(null)))).toEqual([
        { tipo: 'cancelar', contaId: k.id, parcelaIds: null },
      ]);
    });
  });
});
