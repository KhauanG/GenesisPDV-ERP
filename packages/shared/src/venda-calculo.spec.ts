import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { dec, decTexto } from './decimal.js';
import { gerador } from './gerador.teste.js';
import { simularGrupoPreco } from './precos.js';
import {
  calcularVenda,
  cabeNoLimiteDesconto,
  componentesDaFicha,
  componentesDaFichaComplemento,
  descontoMaximoRateio,
  ErroCalculoVenda,
  expandirCombo,
  motivoQuantidadeInvalida,
  PRECO_MANUAL_MAXIMO,
  precoKitMantido,
  precoSemQuantidade,
  QUANTIDADE_MAXIMA_LINHA_CAIXA,
  ratearCombo,
  ratearVenda,
  resolverPrecoDec,
  VALOR_BRUTO_MAXIMO,
  valorDaLinha,
  valorDaLinhaMantida,
  vendaCabeNoLimite,
  type DescontoInformado,
  type FaixaPrecoDec,
  type ItemCalculoVenda,
  type OrigemPrecoItem,
} from './venda-calculo.js';

/**
 * F3-B54: o cálculo da venda do shared contra os vetores que o caixa também confere (`VendaCalculoVetoresTests` e
 * `PrecosVetoresTests` do PDV). Um caso que dá diferente aqui e lá é o caixa e o ERP calculando diferente.
 */
const ler = <T>(arquivo: string) =>
  JSON.parse(readFileSync(new URL(`../testes/precos/${arquivo}`, import.meta.url), 'utf8')) as T;

const LOJA = '01a18752-0000-7000-8000-000000000001';
const OUTRA = '01a18752-0000-7000-8000-000000000002';

/** O código da regra que recusou (o `ErroCalculoVenda`); outra exceção sobe. */
function erroDe(f: () => unknown): string | null {
  return recusa(f)?.codigo ?? null;
}

/** O código e a mensagem da recusa (a mensagem é a do caixa onde ele tem a mesma regra). */
function recusa(f: () => unknown): { codigo: string; mensagem: string } | null {
  try {
    f();
    return null;
  } catch (e) {
    if (e instanceof ErroCalculoVenda) return { codigo: e.codigo, mensagem: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------- preço

interface FaixaVetor {
  loja: 'loja' | 'outra' | null;
  quantidade_inicial: string;
  quantidade_final: string | null;
  preco: string;
}
interface CasoPreco {
  nome: string;
  produto: {
    preco_venda: string;
    preco_loja?: string;
    preco_promocional?: string;
    preco_atacado?: string;
    qtd_minima_atacado?: string;
    faixas?: FaixaVetor[];
    grupo?: { modo: 'produto' | 'grupo'; faixas: FaixaVetor[] };
    preco_parcelado?: string;
  };
  qtd_total: string;
  qtd_grupo: string | null;
  usa_preco_volume: boolean;
  tipo_preco: 'varejo' | 'atacado';
  parcelado?: boolean;
  promocao_vigente: boolean;
  embalagem?: { preco: string | null; fator: string };
  acrescimo_unitario?: string;
  preco_manual?: { preco: string; digitado?: boolean };
  esperado: {
    preco?: string;
    origem?: OrigemPrecoItem;
    preco_tabela?: string;
    linha?: { quantidade: string; preco_tabela: string; preco_unitario: string; valor_bruto: string };
    erro?: string;
    mensagem?: string;
  };
}
const PRECOS = ler<{ casos: CasoPreco[] }>('regra-preco.vetores.json');
const faixas = (l: FaixaVetor[] | undefined): FaixaPrecoDec[] =>
  (l ?? []).map((f) => ({
    lojaId: f.loja === 'loja' ? LOJA : f.loja === 'outra' ? OUTRA : null,
    quantidadeInicial: f.quantidade_inicial,
    quantidadeFinal: f.quantidade_final,
    preco: f.preco,
  }));

describe('regra-preco.vetores.json: resolverPrecoDec = MotorPreco do caixa, com a embalagem e o manual (F3-B54)', () => {
  it('os vetores cobrem a embalagem, o manual e a linha inteira', () => {
    expect(PRECOS.casos.filter((c) => c.embalagem).length).toBeGreaterThan(5);
    expect(PRECOS.casos.filter((c) => c.preco_manual).length).toBeGreaterThan(5);
    expect(PRECOS.casos.filter((c) => c.preco_manual?.digitado).length).toBeGreaterThan(0);
    // O Ctrl+F6 e o digitado com complemento, e as recusas do preço manual pelas bordas do caixa.
    for (const digitado of [true, false]) {
      expect(
        PRECOS.casos.some(
          (c) => c.acrescimo_unitario && c.esperado.linha && (c.preco_manual?.digitado ?? false) === digitado,
        ),
      ).toBe(true);
    }
    expect(PRECOS.casos.filter((c) => c.esperado.erro === 'PRECO_INVALIDO').length).toBeGreaterThan(4);
    // O complemento só existe na linha (o MotorPreco não o conhece) e a recusa só no manual.
    for (const c of PRECOS.casos.filter((x) => x.acrescimo_unitario)) expect(c.esperado.linha).toBeDefined();
    for (const c of PRECOS.casos.filter((x) => x.esperado.erro)) expect(c.preco_manual).toBeDefined();
    // A linha pela Venda do caixa só existe sem grupo, no varejo e sem o parcelado (a quantidade é a da linha).
    for (const c of PRECOS.casos.filter((x) => x.esperado.linha)) {
      expect([c.qtd_grupo, c.tipo_preco, c.parcelado ?? false]).toEqual([null, 'varejo', false]);
      expect(c.esperado.linha!.quantidade).toBe(decTexto(c.qtd_total, 3));
    }
  });

  it.each(PRECOS.casos)('$nome', (c) => {
    const p = c.produto;
    const resolver = () =>
      resolverPrecoDec(
        {
          precoVenda: p.preco_venda,
          precoLoja: p.preco_loja ?? null,
          precoPromocional: p.preco_promocional ?? null,
          promocaoVigente: c.promocao_vigente,
          precoAtacado: p.preco_atacado ?? null,
          qtdMinimaAtacado: p.qtd_minima_atacado ?? null,
          faixas: faixas(p.faixas),
          grupo: p.grupo ? { modo: p.grupo.modo, faixas: faixas(p.grupo.faixas) } : null,
          precoParcelado: p.preco_parcelado ?? null,
        },
        c.qtd_total,
        c.qtd_grupo,
        {
          usaPrecoVolume: c.usa_preco_volume,
          lojaId: LOJA,
          tipoPreco: c.tipo_preco,
          parcelado: c.parcelado ?? false,
        },
        { embalagem: c.embalagem ?? null, manual: c.preco_manual ?? null },
      );
    if (c.esperado.erro) {
      expect(recusa(resolver)).toEqual({ codigo: c.esperado.erro, mensagem: c.esperado.mensagem });
      return;
    }
    const r = resolver();
    // A embalagem é preço ÷ fator sem arredondar (o desempate já usou o valor exato): o esperado fica em 4 casas.
    const preco = r.origem === 'embalagem' ? r.preco.toDecimalPlaces(4) : r.preco;
    expect({ preco: preco.toString(), origem: r.origem }).toEqual({
      preco: dec(c.esperado.preco!).toString(),
      origem: c.esperado.origem,
    });
    if (c.esperado.preco_tabela) expect(decTexto(r.precoTabela, 4)).toBe(c.esperado.preco_tabela);
    if (c.esperado.linha) {
      const l = valorDaLinha(r, c.qtd_total, {
        embalagem: c.embalagem ?? null,
        acrescimoUnitario: c.acrescimo_unitario ?? '0',
      });
      expect({
        quantidade: decTexto(c.qtd_total, 3),
        preco_tabela: l.precoTabela,
        preco_unitario: l.precoUnitario,
        valor_bruto: l.valorBruto,
      }).toEqual(c.esperado.linha);
    }
  });

  it('o atacado do F8 e o manual ficam sem a quantidade de referência; a faixa e o mix a gravam', () => {
    const produto = { precoVenda: '3.49', precoAtacado: '3.19', qtdMinimaAtacado: '12' };
    const base = { usaPrecoVolume: false, lojaId: LOJA };
    expect(resolverPrecoDec(produto, '12', null, base).quantidadeReferencia?.toString()).toBe('12');
    expect(
      resolverPrecoDec(produto, '1', null, { ...base, tipoPreco: 'atacado' }).quantidadeReferencia,
    ).toBeNull();
    const manual = resolverPrecoDec(produto, '12', null, base, { manual: { preco: '3.00' } });
    expect([manual.origem, manual.origemRegra, manual.quantidadeReferencia]).toEqual([
      'manual',
      'atacado',
      null,
    ]);
    const mix = resolverPrecoDec(
      {
        precoVenda: '3.49',
        grupo: {
          modo: 'grupo',
          faixas: [{ lojaId: null, quantidadeInicial: 12, quantidadeFinal: null, preco: '2.99' }],
        },
      },
      '2',
      '12',
      { usaPrecoVolume: true, lojaId: LOJA },
    );
    expect([mix.origem, mix.porGrupo, mix.quantidadeReferencia?.toString()]).toEqual([
      'grupo_mix',
      true,
      '12',
    ]);
  });

  it('o adicional dos complementos entra no unitário e na tabela, e a linha de R$ 0,00 é recusada', () => {
    const r = resolverPrecoDec({ precoVenda: '25.00' }, '2', null, { usaPrecoVolume: false, lojaId: LOJA });
    expect(valorDaLinha(r, '2', { acrescimoUnitario: '4.50' })).toMatchObject({
      precoTabela: '29.5000',
      precoUnitario: '29.5000',
      valorBruto: '59.00',
    });
    const centavo = resolverPrecoDec({ precoVenda: '0.01' }, '0.4', null, {
      usaPrecoVolume: false,
      lojaId: LOJA,
    });
    expect(erroDe(() => valorDaLinha(centavo, '0.4'))).toBe('VALOR_BRUTO_INVALIDO');
  });

  it('o valor_bruto acima do máximo do contrato é recusado; no máximo, aceito', () => {
    const parametros = { usaPrecoVolume: false, lojaId: LOJA };
    const teto = resolverPrecoDec({ precoVenda: '999999.99' }, '1', null, parametros, {
      manual: { preco: '999999.99' },
    });
    expect(valorDaLinha(teto, '1').valorBruto).toBe('999999.99');
    const acima = resolverPrecoDec({ precoVenda: VALOR_BRUTO_MAXIMO }, '1', null, parametros);
    expect(valorDaLinha(acima, '1').valorBruto).toBe(VALOR_BRUTO_MAXIMO);
    expect(erroDe(() => valorDaLinha(acima, '1', { acrescimoUnitario: '0.01' }))).toBe(
      'VALOR_BRUTO_INVALIDO',
    );
    expect(erroDe(() => valorDaLinha(acima, '2'))).toBe('VALOR_BRUTO_INVALIDO');
  });

  it('o preço manual no Ctrl+F6 ignora o adicional no unitário; no digitado ele entra por cima', () => {
    const parametros = { usaPrecoVolume: false, lojaId: LOJA };
    const alterado = resolverPrecoDec({ precoVenda: '10.00' }, '1', null, parametros, {
      manual: { preco: '11.00' },
    });
    const digitado = resolverPrecoDec({ precoVenda: '0' }, '1', null, parametros, {
      manual: { preco: '11.00', digitado: true },
    });
    expect([alterado.manual, digitado.manual]).toEqual(['alterado', 'digitado']);
    expect(valorDaLinha(alterado, '1', { acrescimoUnitario: '2' })).toMatchObject({
      precoTabela: '12.0000',
      precoUnitario: '11.0000',
      valorBruto: '11.00',
    });
    expect(valorDaLinha(digitado, '1', { acrescimoUnitario: '2' })).toMatchObject({
      precoTabela: '13.0000',
      precoUnitario: '13.0000',
      valorBruto: '13.00',
    });
    expect(PRECO_MANUAL_MAXIMO).toBe('999999.99');
  });

  it('o Simular do mix continua com os mesmos resultados (o resolverPreco por baixo é o resolverPrecoDec)', () => {
    const grupo = {
      ativo: true,
      modo: 'grupo' as const,
      faixas: [{ lojaId: null, quantidadeInicial: 12, quantidadeFinal: null, preco: 2.99 }],
    };
    const linhas = [
      {
        produtoId: 'a',
        nome: 'BRAHMA',
        quantidade: 6,
        produto: { precoVenda: 3.49, precoAtacado: 3.19, qtdMinimaAtacado: 12 },
      },
      {
        produtoId: 'b',
        nome: 'SKOL',
        quantidade: 6,
        produto: { precoVenda: 2.99, precoAtacado: 2.79, qtdMinimaAtacado: 12 },
      },
    ];
    const params = { usaPrecoVolume: true, lojaId: LOJA };
    expect(simularGrupoPreco(grupo, linhas, params).map((l) => [l.preco, l.origem, l.total])).toEqual([
      [2.99, 'grupo_mix', 17.94],
      [2.99, 'grupo_mix', 17.94],
    ]);
    expect(
      simularGrupoPreco({ ...grupo, ativo: false }, linhas, params).map((l) => [l.preco, l.origem]),
    ).toEqual([
      [3.49, 'varejo'],
      [2.99, 'varejo'],
    ]);
    const doze = linhas.map((l) => ({ ...l, quantidade: 12 }));
    expect(
      simularGrupoPreco({ ...grupo, ativo: false }, doze, params).map((l) => [l.preco, l.origem, l.total]),
    ).toEqual([
      [3.19, 'atacado', 38.28],
      [2.79, 'atacado', 33.48],
    ]);
  });
});

// ---------------------------------------------------------------- quantidade (Venda.MotivoQuantidadeInvalida)

describe('motivoQuantidadeInvalida = Venda.MotivoQuantidadeInvalida do caixa', () => {
  it.each([
    ['0', true, 'Quantidade deve ser maior que zero e no máximo 9.999,999.'],
    ['-1', true, 'Quantidade deve ser maior que zero e no máximo 9.999,999.'],
    ['10000', true, 'Quantidade deve ser maior que zero e no máximo 9.999,999.'],
    ['9999.9991', true, 'Quantidade deve ser maior que zero e no máximo 9.999,999.'],
    ['1.2345', true, 'Quantidade com no máximo 3 casas decimais.'],
    ['1.5', false, 'Produto vendido por unidade, informe quantidade inteira.'],
    ['9999.999', true, null],
    ['9999', false, null],
    ['0.001', true, null],
    ['1.5', true, null],
  ])('%s (fracionável: %s)', (quantidade, fracionavel, motivo) => {
    expect(motivoQuantidadeInvalida(quantidade, fracionavel)).toBe(motivo);
  });

  it('o máximo da linha é o do caixa, não o teto do contrato (QUANTIDADE_MAXIMA_LINHA_PDV)', () => {
    expect(QUANTIDADE_MAXIMA_LINHA_CAIXA).toBe('9999.999');
  });
});

// ---------------------------------------------------------------- rateio do total

interface CasoRateio {
  nome: string;
  tipo: 'desconto' | 'acrescimo';
  valor: string;
  bases: { sequencia: number; base: string }[];
  esperado?: Record<string, string>;
  erro?: string;
}
const RATEIO = ler<{ casos: CasoRateio[] }>('rateio.vetores.json');

describe('rateio.vetores.json: ratearVenda = Rateio.Distribuir do caixa (PDV 12.4)', () => {
  it.each(RATEIO.casos)('$nome', (c) => {
    if (c.erro) {
      expect(erroDe(() => ratearVenda(c.bases, c.valor, c.tipo))).toBe(c.erro);
      return;
    }
    expect(Object.fromEntries(ratearVenda(c.bases, c.valor, c.tipo))).toEqual(
      Object.fromEntries(Object.entries(c.esperado!).map(([s, v]) => [Number(s), v])),
    );
  });

  it('propriedade: Σ partes = valor, nenhuma parte negativa e, no desconto, nenhum líquido abaixo de R$ 0,01', () => {
    const g = gerador(54);
    for (let caso = 0; caso < 2000; caso++) {
      const bases = Array.from({ length: g.inteiro(1, 8) }, (_, i) => ({
        sequencia: i + 1,
        base: g.decimal(g.escolher([0.5, 5, 50, 500]), 2),
      }));
      const tipo = g.escolher(['desconto', 'acrescimo'] as const);
      const maximo = dec(descontoMaximoRateio(bases));
      const teto = tipo === 'desconto' ? maximo : dec(1000);
      if (teto.lt(0)) continue;
      const valor = decTexto(dec(g.inteiro(0, teto.times(100).toNumber())).div(100), 2);
      const partes = ratearVenda(bases, valor, tipo);
      const soma = [...partes.values()].reduce((s, p) => s.plus(dec(p)), dec(0));
      expect(soma.toFixed(2)).toBe(valor);
      for (const b of bases) {
        const parte = dec(partes.get(b.sequencia));
        expect(parte.gte(0)).toBe(true);
        if (tipo === 'desconto') expect(dec(b.base).minus(parte).gte('0.01')).toBe(true);
      }
      // Determinístico: a mesma venda em outra ordem dá as mesmas partes.
      expect(ratearVenda([...bases].reverse(), valor, tipo)).toEqual(partes);
    }
  });
});

// ---------------------------------------------------------------- combo

interface CasoRateioCombo {
  nome: string;
  valor: string;
  linhas: { peso: string; quantidade: string }[];
  esperado?: string[];
  erro?: string;
}
interface CasoCombo {
  nome: string;
  kit: { preco_venda: string; preco_loja?: string; preco_promocional?: string; promocao_vigente?: boolean };
  posicoes: { quantidade: string; opcoes: { preco: string; acrescimo?: string; fracionavel?: boolean }[] }[];
  escolhas: number[];
  quantidade_combos: string;
  esperado?: {
    preco_kit: string;
    valor: string;
    preco_unitario_combo: string;
    linhas: { quantidade: string; valor_bruto: string; preco_unitario: string; kit_acrescimo: string }[];
  };
  erro?: string;
}
const COMBO = ler<{ rateio: CasoRateioCombo[]; combos: CasoCombo[] }>('combo.vetores.json');

const comboDoVetor = (c: CasoCombo) => ({
  kitProdutoId: 'kit',
  kitDescricao: 'COMBO DO VETOR',
  precoKit: precoSemQuantidade({
    precoVenda: c.kit.preco_venda,
    precoLoja: c.kit.preco_loja ?? null,
    precoPromocional: c.kit.preco_promocional ?? null,
    promocaoVigente: c.kit.promocao_vigente ?? true,
  }).preco,
  posicoes: c.posicoes.map((p, i) => ({
    componenteId: `posicao-${i}`,
    rotulo: `Posição ${i + 1}`,
    quantidade: p.quantidade,
    opcoes: p.opcoes.map((o, j) => ({
      alternativaId: j === 0 ? null : `alternativa-${i}-${j}`,
      produtoId: `produto-${i}-${j}`,
      precoVarejo: o.preco,
      acrescimo: o.acrescimo ?? '0',
      fracionavel: o.fracionavel ?? false,
    })),
  })),
});

describe('combo.vetores.json: ratearCombo = RateioCombo e expandirCombo = Venda.AdicionarCombo (PDV 10.9.1)', () => {
  it.each(COMBO.rateio)('rateio: $nome', (c) => {
    if (c.erro) expect(erroDe(() => ratearCombo(c.valor, c.linhas))).toBe(c.erro);
    else expect(ratearCombo(c.valor, c.linhas)).toEqual(c.esperado);
  });

  it.each(COMBO.combos)('combo: $nome', (c) => {
    const combo = comboDoVetor(c);
    if (c.erro) {
      expect(erroDe(() => expandirCombo(combo, c.escolhas, c.quantidade_combos))).toBe(c.erro);
      return;
    }
    const r = expandirCombo(combo, c.escolhas, c.quantidade_combos);
    expect({
      preco_kit: combo.precoKit,
      valor: r.valor,
      preco_unitario_combo: r.precoUnitarioCombo,
      linhas: r.linhas.map((l) => ({
        quantidade: l.quantidade,
        valor_bruto: l.valorBruto,
        preco_unitario: l.precoUnitario,
        kit_acrescimo: l.kitAcrescimo,
      })),
    }).toEqual(c.esperado);
    // As colunas do combo andam juntas (o ck_itens_venda_kit) e a alternativa é a escolhida.
    r.linhas.forEach((l, i) => {
      expect(l).toMatchObject({
        origemPreco: 'kit_rateio',
        kitProdutoId: 'kit',
        kitComponenteId: `posicao-${i}`,
        kitAlternativaId: c.escolhas[i] === 0 ? null : `alternativa-${i}-${c.escolhas[i]}`,
        kitQuantidade: decTexto(c.quantidade_combos, 3),
        kitPrecoUnitario: r.precoUnitarioCombo,
      });
    });
  });

  it('o combo com alternativa de acréscimo, com peso zero e com R$ 0,01 por componente está nos vetores', () => {
    expect(COMBO.combos.some((c) => c.escolhas.some((e, i) => c.posicoes[i]!.opcoes[e]!.acrescimo))).toBe(
      true,
    );
    expect(
      COMBO.combos.some((c) => c.posicoes.some((p) => p.opcoes.some((o) => dec(o.preco).isZero()))),
    ).toBe(true);
    expect(COMBO.combos.some((c) => c.erro === 'COMBO_ABAIXO_DO_MINIMO')).toBe(true);
  });

  it('recusa a escolha fora das opções, a quantidade fracionada de combos e o acréscimo negativo', () => {
    const c = comboDoVetor(COMBO.combos[0]!);
    // A mensagem do caixa, com o rótulo da posição (`Escolha uma opção para "{Rotulo}".`).
    expect(recusa(() => expandirCombo(c, [0, 9, 0], '1'))).toEqual({
      codigo: 'COMBO_INVALIDO',
      mensagem: 'Escolha uma opção para "Posição 2".',
    });
    expect(erroDe(() => expandirCombo(c, [0, 0], '1'))).toBe('COMBO_INVALIDO');
    expect(erroDe(() => expandirCombo(c, [0, 0, 0], '1.5'))).toBe('QUANTIDADE_INVALIDA');
    const negativo = {
      ...c,
      posicoes: c.posicoes.map((p) => ({ ...p, opcoes: p.opcoes.map((o) => ({ ...o, acrescimo: '-1' })) })),
    };
    expect(erroDe(() => expandirCombo(negativo, [0, 0, 0], '1'))).toBe('COMBO_INVALIDO');
  });

  it('propriedade: Σ partes = valor e toda linha com pelo menos R$ 0,01', () => {
    const g = gerador(1054);
    for (let caso = 0; caso < 2000; caso++) {
      const linhas = Array.from({ length: g.inteiro(1, 6) }, () => ({
        peso: g.inteiro(0, 3) === 0 ? '0' : g.decimal(100, 4),
        quantidade: g.decimal(5, 3),
      }));
      const valor = decTexto(dec(g.inteiro(linhas.length, 50_000)).div(100), 2);
      const partes = ratearCombo(valor, linhas);
      expect(partes.reduce((s, p) => s.plus(dec(p)), dec(0)).toFixed(2)).toBe(valor);
      expect(partes.every((p) => dec(p).gte('0.01'))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- ficha técnica

interface InsumoVetor {
  quantidade: string;
  perda_pct: string;
}
interface Baixa {
  indice: number;
  quantidade: string;
}
const FICHA = ler<{
  itens: { nome: string; tipo: string; quantidade: string; ficha: InsumoVetor[]; esperado: Baixa[] }[];
  complementos: {
    nome: string;
    quantidade_item: string;
    quantidade_complemento: string;
    baixa_estoque: boolean;
    quantidade_baixa: string;
    ficha: InsumoVetor[];
    esperado: Baixa[];
  }[];
}>('ficha.vetores.json');
const insumos = (ficha: InsumoVetor[]) =>
  ficha.map((f, i) => ({
    produtoId: `insumo-${i}`,
    variacaoId: null,
    quantidade: f.quantidade,
    perdaPct: f.perda_pct,
  }));
const baixas = (l: { produtoId: string; quantidade: string }[]): Baixa[] =>
  l.map((c) => ({ indice: Number(c.produtoId.replace('insumo-', '')), quantidade: c.quantidade }));

describe('ficha.vetores.json: componentesDaFicha = Venda.ComponentesEstoque do caixa (PDV 10.9.2; D17)', () => {
  it.each(FICHA.itens)('item: $nome', (c) => {
    expect(
      baixas(componentesDaFicha({ tipoProduto: c.tipo, quantidade: c.quantidade, ficha: insumos(c.ficha) })),
    ).toEqual(c.esperado);
  });

  it.each(FICHA.complementos)('complemento: $nome', (c) => {
    expect(
      baixas(
        componentesDaFichaComplemento({
          quantidadeItem: c.quantidade_item,
          quantidadeComplemento: c.quantidade_complemento,
          baixaEstoque: c.baixa_estoque,
          quantidadeBaixa: c.quantidade_baixa,
          fichaVinculado: insumos(c.ficha),
        }),
      ),
    ).toEqual(c.esperado);
  });

  it('a linha do combo não baixa a ficha (cada componente já é item)', () => {
    const ficha = insumos([{ quantidade: '0.35', perda_pct: '10' }]);
    expect(componentesDaFicha({ tipoProduto: 'produzido', quantidade: '1', ficha, doCombo: true })).toEqual(
      [],
    );
  });
});

// ---------------------------------------------------------------- totais

interface ItemTotais {
  preco: string;
  quantidade: string;
  origem?: OrigemPrecoItem;
  preco_tabela?: string;
  valor_bruto?: string;
  desconto_item?: DescontoInformado;
  /** A parte do desconto do item que veio do orçamento importado (F3-B63; D258), já na proporção da quantidade. */
  desconto_item_orcamento?: string;
  cancelado?: boolean;
}
interface CasoTotais {
  nome: string;
  so_erp?: boolean;
  itens: ItemTotais[];
  desconto_total?: DescontoInformado;
  desconto_cliente?: DescontoInformado;
  /** A parcela do orçamento importado no total (F3-B63; D258), em R$, já na proporção do que ficou dele. */
  desconto_orcamento?: string;
  acrescimo_total?: DescontoInformado;
  valor_frete?: string;
  /** O limite de desconto do operador: o caso confere se a venda cabe nele sem liberação (`cabe_no_limite`). */
  limite_operador_pct?: string;
  esperado?: {
    itens: Record<string, string | null>[];
    qtd_itens: number;
    subtotal_bruto: string;
    desconto_itens: string;
    desconto_total: string;
    desconto_total_pct: string | null;
    desconto_total_origem: string | null;
    acrescimo_total: string;
    valor_frete: string;
    total: string;
    limite_desconto: string;
    limite_base: string;
    limite_arredondamentos: number;
    cabe_no_limite?: boolean;
  };
  erro?: string;
  /** Um trecho da mensagem da recusa que o caixa também dá (o shared põe o número do item onde a regra é de um item). */
  mensagem?: string;
}
const TOTAIS = ler<{ casos: CasoTotais[] }>('totais.vetores.json');
const itensDoVetor = (c: CasoTotais): ItemCalculoVenda[] =>
  c.itens.map((i, k) => ({
    sequencia: k + 1,
    quantidade: i.quantidade,
    precoTabela: i.preco_tabela ?? i.preco,
    origemPreco: i.origem ?? 'varejo',
    valorBruto: i.valor_bruto ?? decTexto(dec(i.quantidade).times(dec(i.preco)), 2),
    descontoItem: i.desconto_item ?? null,
    descontoItemOrcamento: i.desconto_item_orcamento ?? 0,
    cancelado: i.cancelado ?? false,
  }));
const entradaDoVetor = (c: CasoTotais) => ({
  itens: itensDoVetor(c),
  descontoTotal: c.desconto_total ?? null,
  descontoCliente: c.desconto_cliente ?? null,
  descontoOrcamento: c.desconto_orcamento ?? null,
  acrescimoTotal: c.acrescimo_total ?? null,
  valorFrete: c.valor_frete ?? '0',
});

describe('totais.vetores.json: calcularVenda = Venda.Recalcular do caixa (PDV 12.2–12.4; MD 3.11)', () => {
  it.each(TOTAIS.casos)('$nome', (c) => {
    if (c.erro) {
      const r = recusa(() => calcularVenda(entradaDoVetor(c)));
      expect(r?.codigo).toBe(c.erro);
      expect(r?.mensagem).toContain(c.mensagem);
      return;
    }
    const r = calcularVenda(entradaDoVetor(c));
    const { cabe_no_limite: cabe, ...esperado } = c.esperado!;
    expect({
      itens: r.itens.map((i) => ({
        valor_bruto: i.valorBruto,
        desconto_item: i.descontoItem,
        desconto_item_pct: i.descontoItemPct,
        desconto_rateado: i.descontoRateado,
        acrescimo_rateado: i.acrescimoRateado,
        frete_rateado: i.freteRateado,
        valor_liquido: i.valorLiquido,
        reducao_preco_manual: i.reducaoPrecoManual,
      })),
      qtd_itens: r.qtdItens,
      subtotal_bruto: r.subtotalBruto,
      desconto_itens: r.descontoItens,
      desconto_total: r.descontoTotal,
      desconto_total_pct: r.descontoTotalPct,
      desconto_total_origem: r.descontoTotalOrigem,
      acrescimo_total: r.acrescimoTotal,
      valor_frete: r.valorFrete,
      total: r.total,
      limite_desconto: r.limite.desconto,
      limite_base: r.limite.base,
      limite_arredondamentos: r.limite.arredondamentos,
    }).toEqual(esperado);
    // O caso de limite: a venda cabe no do operador sem liberação (o caixa confere pelo AvaliarLimite de cada operação).
    expect(c.limite_operador_pct === undefined).toBe(cabe === undefined);
    if (c.limite_operador_pct !== undefined) expect(vendaCabeNoLimite(r, c.limite_operador_pct)).toBe(cabe);
  });

  it('os vetores cobrem o desconto_total_pct (operador, cliente, os dois) e as bordas da folga do limite', () => {
    const pcts = TOTAIS.casos.filter((c) => c.esperado).map((c) => c.esperado!.desconto_total_pct);
    expect(pcts.filter((p) => p !== null).length).toBeGreaterThanOrEqual(2);
    expect(
      TOTAIS.casos.some(
        (c) => c.desconto_cliente && c.desconto_total && c.esperado?.desconto_total_pct === null,
      ),
    ).toBe(true);
    expect(TOTAIS.casos.some((c) => c.itens.some((i) => i.cancelado) && c.esperado)).toBe(true);
    const limites = TOTAIS.casos.filter((c) => c.limite_operador_pct !== undefined);
    expect(limites.filter((c) => c.esperado!.cabe_no_limite).length).toBeGreaterThanOrEqual(2);
    expect(limites.filter((c) => !c.esperado!.cabe_no_limite).length).toBeGreaterThanOrEqual(2);
    expect(limites.some((c) => c.itens.some((i) => i.origem === 'manual'))).toBe(true);
    // Todo caso recusado diz por qual mensagem (o trecho que o caixa também dá).
    for (const c of TOTAIS.casos.filter((x) => x.erro)) expect(c.mensagem).toBeTruthy();
  });

  it('nenhum vetor exige valor_bruto = preço × quantidade na balança (a etiqueta por valor)', () => {
    const balanca = TOTAIS.casos.flatMap((c) => c.itens).filter((i) => i.origem === 'balanca');
    expect(balanca.length).toBeGreaterThan(0);
    expect(balanca.some((i) => i.valor_bruto !== decTexto(dec(i.quantidade).times(dec(i.preco)), 2))).toBe(
      true,
    );
  });

  it('o desconto do cliente fica fora do limite; o do operador e a redução do manual contam', () => {
    const cliente = calcularVenda({
      itens: [
        { sequencia: 1, quantidade: '1', precoTabela: '100.00', valorBruto: '100.00', origemPreco: 'varejo' },
      ],
      descontoCliente: { percentual: '20' },
    });
    expect(cliente.limite.desconto).toBe('0.00');
    expect(cabeNoLimiteDesconto(cliente.limite, '0')).toBe(true);
    const operador = calcularVenda({
      itens: [
        { sequencia: 1, quantidade: '1', precoTabela: '100.00', valorBruto: '100.00', origemPreco: 'varejo' },
      ],
      descontoCliente: { percentual: '20' },
      descontoTotal: { valor: '10.01' },
    });
    expect([operador.descontoTotalOrigem, operador.limite.desconto]).toEqual(['operador', '10.01']);
    expect(cabeNoLimiteDesconto(operador.limite, '10')).toBe(false);
    expect(cabeNoLimiteDesconto(operador.limite, '10.01')).toBe(true);
  });

  it('F3-B62 (D258): a parcela do orçamento e a parte do item que veio dele ficam fora do limite; o F6 por cima conta', () => {
    const itens = [
      { sequencia: 1, quantidade: '2', precoTabela: '50.00', valorBruto: '100.00', origemPreco: 'orcamento' },
      { sequencia: 2, quantidade: '1', precoTabela: '20.00', valorBruto: '20.00', origemPreco: 'varejo' },
    ] as const;
    const so = calcularVenda({
      itens: [{ ...itens[0], descontoItemOrcamento: '10.00' }, itens[1]],
      descontoOrcamento: '5.00',
    });
    expect([so.descontoTotal, so.descontoTotalOrigem, so.descontoTotalPct, so.total]).toEqual([
      '5.00',
      'orcamento',
      null,
      '105.00',
    ]);
    expect([so.itens[0]!.descontoItem, so.limite.desconto, so.itens[0]!.limite!.desconto]).toEqual([
      '10.00',
      '0.00',
      '0.00',
    ]);
    expect(vendaCabeNoLimite(so, '0')).toBe(true);
    // O desconto do operador por cima: a origem passa a `operador`, e só a parte dele conta (e o que o item passou
    // da parte do orçamento).
    const f6 = calcularVenda({
      itens: [{ ...itens[0], descontoItem: { valor: '2.00' }, descontoItemOrcamento: '10.00' }, itens[1]],
      descontoOrcamento: '5.00',
      descontoTotal: { percentual: '5' },
    });
    expect([f6.descontoTotal, f6.descontoTotalOrigem, f6.descontoTotalPct]).toEqual([
      '10.40',
      'operador',
      null,
    ]);
    expect([f6.itens[0]!.descontoItem, f6.limite.desconto, f6.itens[0]!.limite!.desconto]).toEqual([
      '12.00',
      '7.40',
      '2.00',
    ]);
    // O informado cabe no que o do orçamento deixou no item.
    expect(
      recusa(() =>
        calcularVenda({
          itens: [{ ...itens[0], descontoItem: { valor: '90.00' }, descontoItemOrcamento: '10.00' }],
        }),
      ),
    ).toMatchObject({
      codigo: 'DESCONTO_ITEM_INVALIDO',
      mensagem: 'O desconto do item 1 deve ser maior que zero e menor que R$ 90,00.',
    });
    // Com o do cliente: as três parcelas somadas, e a do orçamento continua fora; sem o operador, origem `orcamento`.
    const cliente = calcularVenda({
      itens,
      descontoCliente: { percentual: '10' },
      descontoOrcamento: '5.00',
    });
    expect([cliente.descontoTotal, cliente.descontoTotalOrigem, cliente.limite.desconto]).toEqual([
      '17.00',
      'orcamento',
      '0.00',
    ]);
    // A parcela nunca recusa: o que passa do líquido mínimo fica de fora (o operador não tem mais o que dar).
    const caiu = calcularVenda({
      itens: [
        { sequencia: 1, quantidade: '1', precoTabela: '4.00', valorBruto: '4.00', origemPreco: 'varejo' },
      ],
      descontoOrcamento: '9.00',
    });
    expect([caiu.descontoTotal, caiu.total]).toEqual(['3.99', '0.01']);
    const itemCaiu = calcularVenda({
      itens: [
        {
          sequencia: 1,
          quantidade: '1',
          precoTabela: '4.00',
          valorBruto: '4.00',
          origemPreco: 'varejo',
          descontoItemOrcamento: '6.00',
        },
      ],
    });
    expect([itemCaiu.itens[0]!.descontoItem, itemCaiu.total, itemCaiu.limite.desconto]).toEqual([
      '3.99',
      '0.01',
      '0.00',
    ]);
    expect(
      recusa(() =>
        calcularVenda({
          itens: [
            { sequencia: 1, quantidade: '1', precoTabela: '4.00', valorBruto: '4.00', origemPreco: 'varejo' },
          ],
          descontoOrcamento: '3.00',
          descontoTotal: { valor: '1.00' },
        }),
      ),
    ).toMatchObject({ codigo: 'DESCONTO_ACIMA_DO_MAXIMO' });
  });

  it('F3-B62 "Manter preços": as unidades a mais pelo cadastro, e o preço de volume perdido conta no limite', () => {
    const orc = { quantidade: '10', precoUnitario: '4.00' };
    const linha = (l: ReturnType<typeof valorDaLinhaMantida>) => [
      l.valorBruto,
      l.precoUnitario,
      l.precoTabela,
    ];
    // Até a quantidade do orçamento: o preço dele, igual de tabela (o cadastro que subiu para 5,00 não conta).
    expect(linha(valorDaLinhaMantida(orc, '10', '5.00', '5.00'))).toEqual(['40.00', '4.0000', '4.0000']);
    expect(linha(valorDaLinhaMantida(orc, '9', '5.00', '5.00'))).toEqual(['36.00', '4.0000', '4.0000']);
    // Acima: só a 11ª pelo cadastro (10 × 4,00 + 5,00), a média em 4 casas e a tabela truncada (nunca acima do valor).
    expect(linha(valorDaLinhaMantida(orc, '11', '5.00', '5.00'))).toEqual(['45.00', '4.0909', '4.0909']);
    expect(linha(valorDaLinhaMantida(orc, '12', '5.00', '5.00'))).toEqual(['50.00', '4.1667', '4.1666']);
    // Os complementos somam por unidade, nas duas partes.
    expect(linha(valorDaLinhaMantida(orc, '11', '5.00', '5.00', '1.00'))).toEqual([
      '56.00',
      '5.0909',
      '5.0909',
    ]);
    // O atacado de 12 (4,50 contra 5,00) que a venda perdeu ao ficar com 1: a diferença vai na tabela.
    const atacado = { quantidade: '12', precoUnitario: '4.50' };
    expect(linha(valorDaLinhaMantida(atacado, '1', '5.00', '4.50'))).toEqual(['4.50', '4.5000', '5.0000']);
    // Mais quantidade baixa o cadastro: não há perda, e o preço do orçamento fica (a regra não sobe nem desce o dele).
    expect(linha(valorDaLinhaMantida(atacado, '12', '4.50', '5.00'))).toEqual(['54.00', '4.5000', '4.5000']);
    const comLinha = (l: ReturnType<typeof valorDaLinhaMantida>, quantidade: string) =>
      calcularVenda({ itens: [{ sequencia: 1, quantidade, ...l }] });
    // A redução do volume perdido conta no limite (10%), como a do preço manual; o arredondamento da média, nunca.
    const uma = comLinha(valorDaLinhaMantida(atacado, '1', '5.00', '4.50'), '1');
    expect([uma.itens[0]!.reducaoPrecoManual, uma.limite.desconto]).toEqual(['0.50', '0.50']);
    expect(vendaCabeNoLimite(uma, '9')).toBe(false);
    expect(vendaCabeNoLimite(uma, '10')).toBe(true);
    for (const q of ['11', '12', '13', '17', '23.5', '9999']) {
      const l = valorDaLinhaMantida({ quantidade: '3', precoUnitario: '3.3333' }, q, '7.77', '7.77');
      expect(vendaCabeNoLimite(comLinha(l, q), '0'), q).toBe(true);
    }
    // O combo: até a quantidade do orçamento o preço do kit dele, os a mais pelo do cadastro (a média, sem arredondar).
    expect(precoKitMantido({ quantidade: '2', precoUnitario: '20.00' }, '1', '25.00').toString()).toBe('20');
    expect(
      decTexto(precoKitMantido({ quantidade: '2', precoUnitario: '20.00' }, '3', '25.00').times(3), 2),
    ).toBe('65.00');
  });

  it.each(
    ler<{
      casos: {
        nome: string;
        orcamento: { quantidade: string; precoUnitario: string };
        quantidade: string;
        precoCadastro: string;
        precoCadastroOrcamento: string;
        acrescimo?: string;
        esperado: { valorBruto: string; precoUnitario: string; precoTabela: string };
      }[];
    }>('linha-mantida.vetores.json').casos,
  )('linha-mantida.vetores.json (= Venda.ValorDaLinhaMantida do caixa): $nome', (c) => {
    const l = valorDaLinhaMantida(
      c.orcamento,
      c.quantidade,
      c.precoCadastro,
      c.precoCadastroOrcamento,
      c.acrescimo,
    );
    expect({
      valorBruto: l.valorBruto,
      precoUnitario: l.precoUnitario,
      precoTabela: l.precoTabela,
    }).toEqual(c.esperado);
  });

  it('recusa o valor informado fora das bordas da leitura do caixa (Desconto.Ler), com códigos próprios', () => {
    const item = {
      sequencia: 1,
      quantidade: '1',
      precoTabela: '10.00',
      valorBruto: '10.00',
      origemPreco: 'varejo' as const,
    };
    const casos: [Parameters<typeof calcularVenda>[0], string, string][] = [
      [
        { itens: [{ ...item, descontoItem: { valor: '1.005' } }] },
        'DESCONTO_ITEM_INVALIDO',
        'Valor de desconto do item 1 deve ter no máximo 2 casas decimais.',
      ],
      [
        { itens: [{ ...item, descontoItem: { percentual: '10.12345' } }] },
        'DESCONTO_ITEM_INVALIDO',
        'Percentual de desconto do item 1 deve ser menor que 100% e ter até 4 casas.',
      ],
      [
        { itens: [{ ...item, descontoItem: { valor: '0' } }] },
        'DESCONTO_ITEM_INVALIDO',
        'O desconto do item 1 deve ser maior que zero e menor que R$ 10,00.',
      ],
      [
        { itens: [item], descontoTotal: { valor: '-1.00' } },
        'DESCONTO_INVALIDO',
        'O desconto no total deve ser maior que zero e no máximo R$ 9,99.',
      ],
      [
        { itens: [item], descontoTotal: { valor: '1.001' } },
        'DESCONTO_INVALIDO',
        'Valor de desconto deve ter no máximo 2 casas decimais.',
      ],
      [
        { itens: [item], descontoTotal: { percentual: '100' } },
        'DESCONTO_INVALIDO',
        'Percentual de desconto deve ser menor que 100% e ter até 4 casas.',
      ],
      [
        { itens: [item], descontoTotal: { valor: '10.00' } },
        'DESCONTO_ACIMA_DO_MAXIMO',
        'O desconto no total deve ser maior que zero e no máximo R$ 9,99.',
      ],
      [
        { itens: [item], descontoCliente: { percentual: '20' }, descontoTotal: { valor: '8.00' } },
        'DESCONTO_ACIMA_DO_MAXIMO',
        'O desconto no total deve ser maior que zero e no máximo R$ 7,99.',
      ],
      [
        { itens: [item], descontoCliente: { percentual: '0' } },
        'DESCONTO_INVALIDO',
        'O desconto do cliente deve ser maior que zero.',
      ],
      [
        { itens: [item], acrescimoTotal: { valor: '0.005' } },
        'ACRESCIMO_INVALIDO',
        'Valor de acréscimo deve ter no máximo 2 casas decimais.',
      ],
    ];
    for (const [entrada, codigo, mensagem] of casos) {
      expect(recusa(() => calcularVenda(entrada))).toEqual({ codigo, mensagem });
    }
  });

  it('a folga do limite é a do caixa ao conceder: só o % e a redução do manual sem desconto do item', () => {
    const linha = (extra: Partial<ItemCalculoVenda>): ItemCalculoVenda => ({
      sequencia: 1,
      quantidade: '1',
      precoTabela: '10.05',
      valorBruto: '10.05',
      origemPreco: 'varejo',
      ...extra,
    });
    const folga = (entrada: Parameters<typeof calcularVenda>[0]) => {
      const r = calcularVenda(entrada);
      return [r.itens[0]!.limite!.arredondamentos, r.limite.arredondamentos];
    };
    expect(folga({ itens: [linha({ descontoItem: { valor: '1.01' } })] })).toEqual([0, 0]);
    expect(folga({ itens: [linha({ descontoItem: { percentual: '10' } })] })).toEqual([1, 1]);
    expect(folga({ itens: [linha({})], descontoTotal: { valor: '1.01' } })).toEqual([0, 0]);
    expect(folga({ itens: [linha({})], descontoTotal: { percentual: '10' } })).toEqual([0, 1]);
    const manual = linha({ origemPreco: 'manual', valorBruto: '9.04' });
    expect(folga({ itens: [manual] })).toEqual([1, 1]);
    // O desconto do item vem depois do Ctrl+F6: vale a folga dele (o R$ não tem), não a da redução.
    expect(folga({ itens: [{ ...manual, descontoItem: { valor: '0.50' } }] })).toEqual([0, 0]);
    expect(folga({ itens: [{ ...manual, descontoItem: { percentual: '5' } }] })).toEqual([1, 1]);
    // O cliente fica fora do limite e não conta folga; o operador em % por cima dele conta.
    expect(
      folga({ itens: [linha({})], descontoCliente: { percentual: '5' }, descontoTotal: { percentual: '2' } }),
    ).toEqual([0, 1]);
  });

  it('o "limite 10% aplica 10% sem senha" de valores pequenos (meio centavo de folga por arredondamento, 12.5)', () => {
    // 10% de 0,99 = 0,099 → 0,10 (10,10%): cabe em 10% pela folga do arredondamento.
    const r = calcularVenda({
      itens: [
        {
          sequencia: 1,
          quantidade: '1',
          precoTabela: '0.99',
          valorBruto: '0.99',
          origemPreco: 'varejo',
          descontoItem: { percentual: '10' },
        },
      ],
    });
    expect(r.itens[0]!.descontoItem).toBe('0.10');
    expect(cabeNoLimiteDesconto(r.itens[0]!.limite!, '10')).toBe(true);
    expect(cabeNoLimiteDesconto(r.limite, '10')).toBe(true);
  });

  it('recusa o desconto do item numa linha de combo (o caixa o reparte pelo combo; no ERP, no total)', () => {
    const linha = {
      sequencia: 1,
      quantidade: '1',
      precoTabela: '98.46',
      valorBruto: '98.46',
      origemPreco: 'kit_rateio' as const,
    };
    expect(
      erroDe(() =>
        calcularVenda({ itens: [{ ...linha, kitGrupoId: 'g', descontoItem: { valor: '1.00' } }] }),
      ),
    ).toBe('DESCONTO_ITEM_INVALIDO');
    const r = calcularVenda({ itens: [{ ...linha, kitGrupoId: 'g' }], descontoTotal: { valor: '1.00' } });
    expect([r.itens[0]!.descontoRateado, r.itens[0]!.reducaoPrecoManual, r.limite.desconto]).toEqual([
      '1.00',
      '0.00',
      '1.00',
    ]);
  });

  it('recusa o acréscimo de 100% ou mais, o frete com mais de 2 casas e o desconto sem itens', () => {
    const item = {
      sequencia: 1,
      quantidade: '1',
      precoTabela: '10.00',
      valorBruto: '10.00',
      origemPreco: 'varejo' as const,
    };
    expect(erroDe(() => calcularVenda({ itens: [item], acrescimoTotal: { valor: '10.00' } }))).toBe(
      'ACRESCIMO_INVALIDO',
    );
    expect(erroDe(() => calcularVenda({ itens: [item], valorFrete: '1.001' }))).toBe('FRETE_INVALIDO');
    expect(erroDe(() => calcularVenda({ itens: [item], valorFrete: '-5.00' }))).toBe('FRETE_INVALIDO');
    expect(
      erroDe(() =>
        calcularVenda({ itens: [{ ...item, cancelado: true }], descontoTotal: { valor: '1.00' } }),
      ),
    ).toBe('SEM_ITENS');
  });

  it('propriedade: Σ líquidos = total, líquido mínimo de R$ 0,01 e as somas do venda.finalizada fecham', () => {
    const g = gerador(2054);
    for (let caso = 0; caso < 1000; caso++) {
      const itens: ItemCalculoVenda[] = Array.from({ length: g.inteiro(1, 6) }, (_, i) => {
        const quantidade = g.decimal(20, g.escolher([0, 3]));
        const precoTabela = g.decimal(80, 2);
        const valorBruto = decTexto(dec(quantidade).times(dec(precoTabela)), 2);
        const comDesconto = dec(valorBruto).gt('0.02') && g.inteiro(0, 3) === 0;
        return {
          sequencia: i + 1,
          quantidade,
          precoTabela,
          valorBruto,
          origemPreco: 'varejo' as const,
          cancelado: g.inteiro(0, 9) === 0,
          descontoItem: comDesconto
            ? { valor: decTexto(dec(g.inteiro(1, dec(valorBruto).times(100).toNumber() - 1)).div(100), 2) }
            : null,
        };
      }).filter((i) => dec(i.valorBruto).gte('0.01'));
      const vivos = itens.filter((i) => !i.cancelado);
      if (vivos.length === 0) continue;
      const bases = calcularVenda({ itens }).itens.filter((i) => !i.cancelado);
      const maximo = dec(
        descontoMaximoRateio(bases.map((b) => ({ sequencia: b.sequencia, base: dec(b.valorLiquido) }))),
      );
      const desconto =
        maximo.gt(0) && g.inteiro(0, 1) === 0
          ? decTexto(dec(g.inteiro(0, maximo.times(100).toNumber())).div(100), 2)
          : '0';
      const r = calcularVenda({
        itens,
        descontoTotal: dec(desconto).gt(0) ? { valor: desconto } : null,
        valorFrete: g.inteiro(0, 2) === 0 ? g.decimal(30, 2) : '0',
      });
      const ativos = r.itens.filter((i) => !i.cancelado);
      expect(ativos.reduce((s, i) => s.plus(dec(i.valorLiquido)), dec(0)).toFixed(2)).toBe(r.total);
      expect(ativos.every((i) => dec(i.valorLiquido).gte('0.01'))).toBe(true);
      for (const i of ativos) {
        expect(
          dec(i.valorBruto)
            .minus(dec(i.descontoItem))
            .minus(dec(i.descontoPromocao))
            .minus(dec(i.descontoRateado))
            .plus(dec(i.acrescimoRateado))
            .plus(dec(i.freteRateado))
            .toFixed(2),
        ).toBe(i.valorLiquido);
      }
      expect(r.itens.filter((i) => i.cancelado).every((i) => i.descontoRateado === '0.00')).toBe(true);
    }
  });
});
