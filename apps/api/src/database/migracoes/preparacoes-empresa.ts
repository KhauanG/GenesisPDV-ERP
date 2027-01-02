/**
 * Passos de dados dos bancos de empresa que rodam fora da transação, antes da migração da tag (`PreparacaoMigracao`
 * em `executor.ts`). O `MigradorEmpresas` sempre os passa; quem aplica o journal à mão num banco com dados também
 * precisa passar (ou rodar o comando correspondente antes).
 */
import { ALERTA_RAZAO_CADEIA_QUEBRADA } from '@genesis/shared';
import type pg from 'pg';
import { garantirIndicesRazao, type IndiceGarantido } from '../../estoques/indices-razao.js';
import { preencherSeqLancamento, type RelatorioSeqLancamento } from '../../estoques/seq-lancamento.js';
import type { PreparacaoMigracao, RelatoPreparacao } from './executor.js';

/** Quebras que vão inteiras para a auditoria (o resto fica no total; a lista completa sai do comando com `--saida`). */
const QUEBRAS_NO_REGISTRO = 200;

/**
 * O relatório do preenchimento para quem migra (decisão 146): um aviso quando há linha com a cadeia quebrada, porque
 * a segunda passada não acha mais nada a preencher e o relatório não se repete; os dados vão para a auditoria. Sem
 * movimento a preencher (banco novo do provisionamento, ou a repetição depois de uma falha da 0017) não há relato.
 */
export function relatoSeqLancamento(r: RelatorioSeqLancamento): RelatoPreparacao | undefined {
  if (r.linhas === 0) return undefined;
  return {
    avisos: r.quebras.length
      ? [
          `${r.quebras.length} linha(s) de saldo com a cadeia do razão quebrada (alerta ${ALERTA_RAZAO_CADEIA_QUEBRADA} ` +
            'aberto em cada uma; lista: db:preencher-seq-lancamento --saida=quebras.csv)',
        ]
      : [],
    dados: {
      linhas: r.linhas,
      preenchidos: r.preenchidos,
      indice: r.indice,
      total_quebras: r.quebras.length,
      quebras: r.quebras.slice(0, QUEBRAS_NO_REGISTRO).map((q) => ({
        estoque_id: q.estoqueId,
        produto_id: q.produtoId,
        variacao_id: q.variacaoId,
        tipo_estoque_id: q.tipoEstoqueId,
        movimentos: q.movimentos,
        posicao: q.posicao,
        movimento_id: q.movimentoId,
        saldo_esperado: q.saldoEsperado,
        saldo_anterior: q.saldoAnterior,
        origem: q.origem,
      })),
    },
  };
}

/**
 * O relato dos índices do razão (decisão 176): só quando um foi criado ou refeito numa empresa que já tem movimentos
 * (no banco novo do provisionamento a tabela está vazia e não há o que contar), com quanto tempo levou.
 */
export function relatoIndicesRazao(
  indices: IndiceGarantido[],
  comMovimentos: boolean,
): RelatoPreparacao | undefined {
  const feitos = indices.filter((i) => i.situacao !== 'existente');
  if (!feitos.length || !comMovimentos) return undefined;
  return {
    avisos: [],
    dados: {
      indices: feitos.map((i) => ({ nome: i.nome, situacao: i.situacao, duracao_ms: i.duracaoMs })),
    },
  };
}

/** Colunas que o PDV já envia e que a Fase 3 passa a usar; antes dela, nenhum caixa as preenche (F3-B1). */
export interface DiagnosticoFase3 {
  /** `pagamentos_venda.vale_id` preenchido (o vale como pagamento é da R4). */
  pagamentosComVale: number;
  /** `vendas.orcamento_id` preenchido (os orçamentos são da R5). */
  vendasComOrcamento: number;
  /** `itens_venda.promocao_id` preenchido (as promoções são da R4). */
  itensComPromocao: number;
}

/** O diagnóstico, só de leitura: três contagens, fora da transação da migração (decisão 220). */
export async function diagnosticoFase3(cliente: pg.ClientBase): Promise<DiagnosticoFase3> {
  const { rows } = await cliente.query<{ pagamentos: number; vendas: number; itens: number }>(
    `select (select count(*) from pagamentos_venda where vale_id is not null)::int as pagamentos,
            (select count(*) from vendas where orcamento_id is not null)::int as vendas,
            (select count(*) from itens_venda where promocao_id is not null)::int as itens`,
  );
  const r = rows[0]!;
  return { pagamentosComVale: r.pagamentos, vendasComOrcamento: r.vendas, itensComPromocao: r.itens };
}

/**
 * O relato do diagnóstico da 0029 (F3-B1, decisão 220): deveria dar zero em todas as empresas, porque nenhum PDV
 * publicado (0.10.0 a 0.13.0) preenche essas colunas. Um valor diferente de zero não impede a migração (ela não toca
 * nessas colunas nem cria FK nelas): vira aviso no terminal do `db:migrate:empresas` (só na VPS) para o dono saber,
 * antes da R4, que há venda gravada com vale, orçamento ou promoção desconhecidos, e as contagens vão para a
 * auditoria da plataforma. Sem venda nenhuma (banco novo do provisionamento) não há o que relatar.
 */
export function relatoDiagnosticoFase3(
  d: DiagnosticoFase3,
  comVendas: boolean,
): RelatoPreparacao | undefined {
  if (!comVendas) return undefined;
  const partes = [
    d.pagamentosComVale ? `${d.pagamentosComVale} pagamento(s) de venda com vale_id` : null,
    d.vendasComOrcamento ? `${d.vendasComOrcamento} venda(s) com orcamento_id` : null,
    d.itensComPromocao ? `${d.itensComPromocao} item(ns) de venda com promocao_id` : null,
  ].filter((p): p is string => p !== null);
  return {
    avisos: partes.length
      ? [
          `diagnóstico da Fase 3: ${partes.join(', ')} (deveria ser zero: nenhum PDV publicado preenche; ` +
            'confira antes da R4)',
        ]
      : [],
    dados: {
      pagamentos_com_vale: d.pagamentosComVale,
      vendas_com_orcamento: d.vendasComOrcamento,
      itens_com_promocao: d.itensComPromocao,
    },
  };
}

/** Formas sem caixa reconhecido e dados que a Fase 4 passa a ler (F4-B1b; README da API › decisão 307). */
export interface DiagnosticoFase4 {
  /**
   * Formas ativas com `a_prazo`, `credito_funcionario` ou `e_boleto` em tipo que não é o delas (`crediario`,
   * `credito_funcionario`, `boleto`): o caixa instalado trata `outros`, `dinheiro` e os cartões como forma direta
   * (`RegrasFormaPagamento.Fluxo`), e a venda sai a prazo sem pessoa nem parcela.
   */
  formasMarcaForaDoTipo: { id: string; descricao: string; tipoForma: string }[];
  /** Lojas (não excluídas) sem a conta "Caixa – loja" (`chave_sistema = caixa_loja:<loja_id>`; D296). */
  lojasSemCaixaLoja: { id: string; nome: string }[];
  /** Formas de dinheiro com a conta corrente que não é um caixa do sistema (D296: o dinheiro vai à "Caixa – loja"). */
  formasDinheiroOutraConta: { id: string; descricao: string }[];
  /** `financeiro.multa_pct` acima de 2 %, que a 0036 corrige para 2 (o teto do F4-B6). */
  multasAcimaDoTeto: { escopo: string; lojaId: string | null; valor: string }[];
}

/**
 * O diagnóstico da 0036, só de leitura e fora da transação: só lê tabelas que já existem antes da migração (formas,
 * lojas, contas correntes e configurações). As listas são curtas (cadastros), por isso vão inteiras.
 */
export async function diagnosticoFase4(cliente: pg.ClientBase): Promise<DiagnosticoFase4> {
  const formas = await cliente.query<{ id: string; descricao: string; tipo_forma: string }>(
    `select id, descricao, tipo_forma from formas_pagamento
      where excluido_em is null
        and ((a_prazo and tipo_forma <> 'crediario')
          or (credito_funcionario and tipo_forma <> 'credito_funcionario')
          or (e_boleto and tipo_forma <> 'boleto'))
      order by descricao, id`,
  );
  const lojas = await cliente.query<{ id: string; nome: string }>(
    `select l.id, l.nome from lojas l
      where l.excluido_em is null
        and not exists (select 1 from contas_correntes c
                         where c.chave_sistema = 'caixa_loja:' || l.id::text and c.excluido_em is null)
      order by l.nome, l.id`,
  );
  const dinheiro = await cliente.query<{ id: string; descricao: string }>(
    `select f.id, f.descricao from formas_pagamento f
       left join contas_correntes c on c.id = f.conta_corrente_id
      where f.excluido_em is null and f.tipo_forma = 'dinheiro'
        and (c.id is null or c.chave_sistema is null
             or (c.chave_sistema <> 'caixa_interno' and c.chave_sistema not like 'caixa\\_loja:%'))
      order by f.descricao, f.id`,
  );
  const multas = await cliente.query<{ escopo: string; loja_id: string | null; valor: string }>(
    `select escopo, loja_id, valor #>> '{}' as valor from configuracoes
      where chave = 'financeiro.multa_pct'
        and jsonb_typeof(valor) in ('string', 'number')
        and (valor #>> '{}') ~ '^[0-9]+(\\.[0-9]+)?$'
        and (valor #>> '{}')::numeric > 2
      order by escopo, loja_id`,
  );
  return {
    formasMarcaForaDoTipo: formas.rows.map((f) => ({
      id: f.id,
      descricao: f.descricao,
      tipoForma: f.tipo_forma,
    })),
    lojasSemCaixaLoja: lojas.rows,
    formasDinheiroOutraConta: dinheiro.rows,
    multasAcimaDoTeto: multas.rows.map((m) => ({ escopo: m.escopo, lojaId: m.loja_id, valor: m.valor })),
  };
}

/**
 * O relato do diagnóstico da 0036 (F4-B1b, decisão 307): nada disso impede a migração. Cada lista não vazia vira um
 * aviso no terminal do `db:migrate:empresas` (só na VPS), para o dono corrigir o cadastro antes de ligar a integração
 * (F4-B19), e as listas vão para a auditoria da plataforma. Sem loja nenhuma (banco novo do provisionamento, antes do
 * seed da loja) não há o que relatar.
 */
export function relatoDiagnosticoFase4(d: DiagnosticoFase4, comLojas: boolean): RelatoPreparacao | undefined {
  if (!comLojas) return undefined;
  const avisos = [
    d.formasMarcaForaDoTipo.length
      ? `${d.formasMarcaForaDoTipo.length} forma(s) de pagamento com "a prazo", "crédito de funcionário" ou "boleto" ` +
        'em outro tipo (o caixa as trata como pagamento direto; troque o tipo ou crie uma forma nova)'
      : null,
    d.lojasSemCaixaLoja.length
      ? `${d.lojasSemCaixaLoja.length} loja(s) sem a conta "Caixa – loja" (o dinheiro do caixa não tem onde entrar)`
      : null,
    d.formasDinheiroOutraConta.length
      ? `${d.formasDinheiroOutraConta.length} forma(s) de dinheiro com outra conta corrente (o dinheiro vai à ` +
        '"Caixa – loja" da loja da venda, D296)'
      : null,
    d.multasAcimaDoTeto.length
      ? `${d.multasAcimaDoTeto.length} configuração(ões) de multa acima de 2 % (a migração grava 2)`
      : null,
  ].filter((a): a is string => a !== null);
  return {
    avisos: avisos.length ? [`diagnóstico da Fase 4: ${avisos.join('; ')}`] : [],
    dados: {
      formas_marca_fora_do_tipo: d.formasMarcaForaDoTipo.map((f) => ({
        id: f.id,
        descricao: f.descricao,
        tipo_forma: f.tipoForma,
      })),
      lojas_sem_caixa_loja: d.lojasSemCaixaLoja,
      formas_dinheiro_outra_conta: d.formasDinheiroOutraConta,
      multas_acima_do_teto: d.multasAcimaDoTeto.map((m) => ({
        escopo: m.escopo,
        loja_id: m.lojaId,
        valor: m.valor,
      })),
    },
  };
}

/** As FKs `not valid` das colunas-gancho que a 0036 cria (tabela e restrição). */
export const FKS_GANCHOS_FINANCEIRO = [
  ['pagamentos_venda', 'fk_pagamentos_venda_conta_financeira_id'],
  ['movimentos_caixa', 'fk_movimentos_caixa_movimento_conta_corrente_id'],
  ['conferencias_caixa', 'fk_conferencias_caixa_conta_financeira_id'],
  ['recebimentos', 'fk_recebimentos_conta_financeira_id'],
  ['notas_entrada', 'fk_notas_entrada_conta_financeira_id'],
  ['parcelas_credito_pessoas', 'fk_parcelas_credito_pessoas_parcela_financeira_id'],
] as const;

/**
 * O `validate constraint` das FKs das colunas-gancho (F4-B1b; decisão 305): lê a tabela inteira com uma trava que não
 * bloqueia a escrita (`share update exclusive`), por isso fica fora da transação da migração e numa preparação.
 * Idempotente: só valida a que ainda está `not valid` (`pg_constraint.convalidated`), e a que não existe (banco antes
 * da 0036) é ignorada. Uma linha que aponta para um id inexistente (23503) não derruba a migração: a FK continua
 * `not valid` (valendo para as gravações novas) e o caso vira aviso. A preparação roda antes da migração da sua tag,
 * então a da 0036 não veria a FK: fica na chave da 0038 (F4-B21; a 0037 é a compensação do F4-B8), quando a 0036 já
 * está aplicada. Com as tabelas vazias (a empresa nova, provisionada já com a 0038) valida do mesmo jeito e não relata.
 */
export async function validarFksGanchosFinanceiro(
  cliente: pg.ClientBase,
): Promise<RelatoPreparacao | undefined> {
  const validadas: string[] = [];
  const avisos: string[] = [];
  let comLinhas = false;
  for (const [tabela, fk] of FKS_GANCHOS_FINANCEIRO) {
    const { rows } = await cliente.query<{ valida: boolean }>(
      `select c.convalidated as valida from pg_constraint c
         join pg_class t on t.oid = c.conrelid
         join pg_namespace n on n.oid = t.relnamespace
        where n.nspname = current_schema() and t.relname = $1 and c.conname = $2`,
      [tabela, fk],
    );
    if (!rows[0] || rows[0].valida) continue;
    const ha = await cliente.query<{ ha: boolean }>(`select exists (select 1 from ${tabela}) as ha`);
    comLinhas ||= ha.rows[0]?.ha ?? false;
    try {
      // Nomes fixos da lista acima (não vêm de fora).
      await cliente.query(`alter table ${tabela} validate constraint ${fk}`);
      validadas.push(fk);
    } catch (e) {
      if ((e as { code?: string }).code !== '23503') throw e;
      avisos.push(`${fk}: há linha que aponta para um registro que não existe; a FK continua sem validar`);
    }
  }
  // Banco novo (as tabelas ainda vazias): a validação é instantânea e não tem o que relatar, como o diagnóstico da 0036
  // sem loja; o relato (e o `migracao_preparada` da auditoria da plataforma) fica para a empresa com dados.
  if (!avisos.length && (!validadas.length || !comLinhas)) return undefined;
  return { avisos, dados: { validadas, sem_validar: avisos.length } };
}

export const PREPARACOES_MIGRACAO_EMPRESA: Readonly<Record<string, PreparacaoMigracao>> = {
  // F2-B2 (decisão 146 do README): ordem dos movimentos antigos e o índice da linha, antes do NOT NULL da etapa B.
  '0017_movimentos_seq_b': async (cliente) => relatoSeqLancamento(await preencherSeqLancamento(cliente)),
  // F2-B28 (decisão 176): o índice da Movimentação com `concurrently`, sem travar as vendas da empresa existente.
  '0026_indices_razao': async (cliente) => {
    const indices = await garantirIndicesRazao(cliente);
    const { rows } = await cliente.query<{ ha: boolean }>(
      'select exists (select 1 from movimentos_estoque) as ha',
    );
    return relatoIndicesRazao(indices, rows[0]?.ha ?? false);
  },
  // F3-B1 (decisão 220): o diagnóstico só de leitura das colunas que a Fase 3 passa a usar, antes da migração.
  '0029_fase3_vales_trocas': async (cliente) => {
    const { rows } = await cliente.query<{ ha: boolean }>('select exists (select 1 from vendas) as ha');
    return relatoDiagnosticoFase3(await diagnosticoFase3(cliente), rows[0]?.ha ?? false);
  },
  // F4-B1b (decisão 307): o diagnóstico só de leitura das formas, das lojas e da multa, antes do esquema do financeiro.
  '0036_fase4_financeiro': async (cliente) => {
    const { rows } = await cliente.query<{ ha: boolean }>(
      'select exists (select 1 from lojas where excluido_em is null) as ha',
    );
    return relatoDiagnosticoFase4(await diagnosticoFase4(cliente), rows[0]?.ha ?? false);
  },
  // F4-B21 (decisões 305 e 331): o `validate constraint` das FKs `not valid` da 0036, fora da transação da 0038.
  '0038_credito_caixa': validarFksGanchosFinanceiro,
};
