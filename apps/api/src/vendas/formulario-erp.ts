import {
  INTEGRACOES_FORA_DA_VENDA_ERP,
  loteVencido,
  TIPOS_FORMA_FORA_DA_VENDA_ERP,
  type CriarRascunhoVenda,
  type OpcoesVendaErp,
  type PreviaVendaErp,
  type ProdutoPreviaVenda,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { garantirLoja } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import { lerConfiguracoes } from '../configuracoes/valores.js';
import { estoquePermitido } from '../estoques/permitidos.js';
import { creditoVisivel } from '../financeiro/integracao/limite-credito.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  avisoLimiteCredito,
  creditoDaVendaErp,
  podeLiberarLimite,
  veReceberDoCliente,
} from './finalizar-erp.js';
import { lerOrcamentoDaVenda, type OrcamentoDaVenda } from './orcamento-da-venda.js';
import {
  alternativaOferecida,
  calcular,
  lerComplementos,
  lerPosicoesCombo,
  lerProdutos,
} from './rascunho-erp.js';

/**
 * O que as telas da venda do ERP leem (ERP 15.4.2; Fase 3, F3-B58; D244, D246; README da API › decisão 285), sem gravar
 * nada:
 * - **opções** (`GET /vendas/opcoes-erp`): as formas que a venda do ERP aceita na loja (D246), os vendedores e as chaves
 *   em vigor na loja que o Finalizar confere. O perfil Vendedor não tem `formas_pagamento.ver` nem `usuarios.ver`, e
 *   precisa terminar a própria venda (D244);
 * - **prévia** (`POST /vendas/previa`): o mesmo cálculo da gravação (`calcular` do `rascunho-erp.ts`, F3-B54) sobre o
 *   corpo do rascunho, com o cadastro de cada produto (variações, posições do combo com as alternativas, complementos,
 *   lotes do estoque da loja e o saldo). A tela mostra o preço e o bruto de cada linha por ela e calcula os totais ao
 *   vivo pelo `calcularVenda` do shared; a gravação e o Finalizar recalculam tudo de novo, sem confiar na tela.
 *
 * As duas exigem `vendas.ver` (na rota) e `vendas.criar` ou `vendas.editar` ({@link garantirPodeLancar}), e a loja
 * entre as permitidas. Só leitura (a transação de consulta).
 */

/** Quem lança a venda do ERP (D244): `vendas.criar` (o próprio rascunho) ou `vendas.editar`. */
export function garantirPodeLancar(sessao: SessaoErp): void {
  if (!sessao.permissoes.has('vendas.criar') && !sessao.permissoes.has('vendas.editar'))
    throw ErroApi.semPermissao('Lançar a venda do ERP exige a permissão Vendas: Criar ou Vendas: Editar.');
}

const lista = (ids: readonly string[]) =>
  sql`${`{${[...new Set(ids)].join(',') || '00000000-0000-0000-0000-000000000000'}}`}::uuid[]`;

export async function opcoesVendaErp(
  db: DbEmpresa,
  sessao: SessaoErp,
  lojaId: string,
): Promise<OpcoesVendaErp> {
  garantirPodeLancar(sessao);
  garantirLoja(sessao, lojaId);
  const { rows: loja } = await db.execute(
    sql`select 1 from lojas where id = ${lojaId} and excluido_em is null`,
  );
  if (!loja[0]) throw ErroApi.naoEncontrado('Loja não encontrada.');
  const [{ rows: formas }, { rows: vendedores }, chaves] = await Promise.all([
    // As da `conferirPagamentos` da gravação: ativas, na loja (ou em todas) e fora das do caixa (D246).
    db.execute<Record<string, unknown>>(sql`
      select f.id, f.descricao, f.tipo_forma, f.a_prazo, f.exige_pessoa, f.permite_parcelar, f.parcelas_maximo
        from formas_pagamento f
       where f.excluido_em is null and f.ativa
         and f.tipo_forma not in (${sql.join(
           TIPOS_FORMA_FORA_DA_VENDA_ERP.map((t) => sql`${t}`),
           sql`, `,
         )})
         and coalesce(f.integracao, '') not in (${sql.join(
           INTEGRACOES_FORA_DA_VENDA_ERP.map((t) => sql`${t}`),
           sql`, `,
         )})
         and exists (select 1 from formas_pagamento_lojas fl where fl.forma_pagamento_id = f.id and fl.excluido_em is null
                      and (fl.loja_id is null or fl.loja_id = ${lojaId}))
       order by f.descricao, f.id`),
    db.execute<Record<string, unknown>>(sql`
      select u.id, u.codigo, u.nome from usuarios u
       where u.vendedor and u.ativo and u.excluido_em is null order by u.nome, u.id`),
    lerConfiguracoes(
      db,
      [
        'vendas.gera_datas_parcelamento',
        'vendas.exige_tipo_frete',
        'pdv.forca_escolha_vendedor',
        'vendas.valida_estoque',
        'vendas.permite_produtos_iguais',
      ],
      lojaId,
    ),
  ]);
  return {
    lojaId,
    formas: formas.map((f) => ({
      id: f.id as string,
      descricao: f.descricao as string,
      tipoForma: f.tipo_forma as string,
      aPrazo: f.a_prazo === true,
      exigePessoa: f.exige_pessoa === true,
      permiteParcelar: f.permite_parcelar === true,
      parcelasMaximo: Number(f.parcelas_maximo),
    })),
    vendedores: vendedores.map((u) => ({
      id: u.id as string,
      codigo: Number(u.codigo),
      nome: u.nome as string,
    })),
    configuracoes: {
      geraDatasParcelamento: chaves.get('vendas.gera_datas_parcelamento') === true,
      exigeTipoFrete: chaves.get('vendas.exige_tipo_frete') === true,
      forcaEscolhaVendedor: chaves.get('pdv.forca_escolha_vendedor') === true,
      validaEstoque: chaves.get('vendas.valida_estoque') === true,
      permiteProdutosIguais: chaves.get('vendas.permite_produtos_iguais') !== false,
    },
    limiteDescontoPct: sessao.limiteDescontoPct,
  };
}

/** Tipos sem saldo próprio na loja: o combo, o serviço e o produzido (a baixa é dos componentes e insumos). */
const TIPOS_SEM_SALDO = ['kit', 'servico', 'produzido'];

/**
 * O cadastro dos produtos das linhas, para as escolhas da tela e a coluna Saldo. O saldo (do produto e de cada lote) só
 * vem do estoque da loja que está entre os estoques permitidos do usuário (`estoquePermitido`, a regra única das telas
 * de saldo, ERP 8.2.11): fora deles, a loja fica como a sem estoque no saldo, e os lotes continuam para a escolha, sem
 * o saldo.
 */
async function produtosDaPrevia(
  db: DbEmpresa,
  sessao: SessaoErp,
  lojaId: string,
  ids: readonly string[],
): Promise<ProdutoPreviaVenda[]> {
  if (ids.length === 0) return [];
  const [produtos, posicoes, complementos, { rows: variacoes }, { rows: extras }, { rows: loja }] =
    await Promise.all([
      lerProdutos(db, ids, lojaId),
      lerPosicoesCombo(db, ids),
      lerComplementos(db, ids),
      db.execute<Record<string, unknown>>(sql`
        select v.id, v.produto_id, v.nome from produtos_variacoes v
         where v.produto_id = any(${lista(ids)}) and v.ativo and v.excluido_em is null order by v.nome, v.id`),
      db.execute<Record<string, unknown>>(sql`
        select p.id, p.codigo, p.controla_estoque from produtos p where p.id = any(${lista(ids)})`),
      db.execute<{ estoque_id: string | null; hoje: string }>(
        sql`select estoque_id, (now() at time zone fuso_horario)::date::text as hoje from lojas where id = ${lojaId}`,
      ),
    ]);
  const estoqueId = loja[0]?.estoque_id ?? null;
  // O "hoje" do vencimento: a data de calendário no fuso da loja (a regra do caixa, `RegrasLote.Hoje`; decisão 288).
  const hoje = loja[0]?.hoje ?? new Date().toISOString().slice(0, 10);
  const saldoVisivel = estoqueId !== null && estoquePermitido(sessao, estoqueId, 'ver');
  // Os nomes das opções do combo (o padrão e as alternativas), que não estão entre os produtos das linhas.
  const idsOpcoes = [...posicoes.values()]
    .flat()
    .flatMap((p) => [p.componenteId, ...p.alternativas.map((a) => a.produtoId)]);
  const [opcoes, { rows: lotes }, { rows: saldos }] = await Promise.all([
    lerProdutos(db, idsOpcoes, lojaId),
    estoqueId
      ? db.execute<Record<string, unknown>>(sql`
          select pl.id, pl.produto_id, pl.variacao_id, pl.lote, to_char(pl.validade, 'YYYY-MM-DD') as validade,
                 coalesce(sl.quantidade, 0)::text as q
            from produtos_lotes pl
            left join saldos_lote sl on sl.lote_id = pl.id and sl.estoque_id = ${estoqueId}
                 and sl.tipo_estoque_id = (select id from tipos_estoque where padrao and excluido_em is null limit 1)
           where pl.excluido_em is null and pl.ativo and (pl.estoque_id is null or pl.estoque_id = ${estoqueId})
             and pl.produto_id = any(${lista(ids)})
           order by pl.produto_id, pl.validade nulls last, pl.id`)
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
    saldoVisivel
      ? db.execute<Record<string, unknown>>(sql`
          select s.produto_id, s.variacao_id, s.quantidade::text as q
            from saldos_estoque s
           where s.estoque_id = ${estoqueId} and s.produto_id = any(${lista(ids)})
             and s.tipo_estoque_id = (select id from tipos_estoque where padrao and excluido_em is null limit 1)`)
      : Promise.resolve({ rows: [] as Record<string, unknown>[] }),
  ]);
  const controla = new Map(extras.map((e) => [e.id as string, e.controla_estoque === true]));
  const codigos = new Map(extras.map((e) => [e.id as string, Number(e.codigo)]));
  return [...new Set(ids)].flatMap((id): ProdutoPreviaVenda[] => {
    const p = produtos.get(id);
    if (!p) return [];
    const comSaldo = saldoVisivel && controla.get(id) === true && !TIPOS_SEM_SALDO.includes(p.tipo);
    return [
      {
        id,
        codigo: codigos.get(id) ?? 0,
        nome: p.nome,
        tipo: p.tipo,
        unidade: p.unidade,
        fracionavel: p.fracionavel,
        pedePreco: p.solicitaPreco || p.generico,
        variacoes: variacoes
          .filter((v) => v.produto_id === id)
          .map((v) => ({ id: v.id as string, nome: v.nome as string })),
        combo: (posicoes.get(id) ?? []).map((posicao) => {
          const padrao = opcoes.get(posicao.componenteId);
          return {
            componenteId: posicao.id,
            rotulo: posicao.rotulo ?? padrao?.nome ?? 'Componente',
            quantidade: posicao.quantidade,
            opcoes: [
              {
                alternativaId: null,
                produtoId: posicao.componenteId,
                nome: padrao?.nome ?? 'Componente',
                acrescimo: '0',
              },
              // As alternativas que o cálculo aceita (10.9.1), pela mesma regra dele (`alternativaOferecida`).
              ...(posicao.permiteSubstituicao ? posicao.alternativas : [])
                .filter((a) => alternativaOferecida(opcoes.get(a.produtoId)))
                .map((a) => ({
                  alternativaId: a.id,
                  produtoId: a.produtoId,
                  nome: opcoes.get(a.produtoId)!.nome,
                  acrescimo: a.acrescimo,
                })),
            ],
          };
        }),
        complementos:
          p.tipo === 'com_complementos'
            ? (complementos.get(id) ?? []).map((g) => ({
                nome: g.nome,
                minimo: g.minimoEfetivo,
                maximo: g.maximo,
                opcoes: g.opcoes,
              }))
            : [],
        lotes: lotes
          .filter((l) => l.produto_id === id)
          .map((l) => ({
            id: l.id as string,
            variacaoId: (l.variacao_id as string | null) ?? null,
            lote: l.lote as string,
            validade: (l.validade as string | null) ?? null,
            saldo: saldoVisivel ? (l.q as string) : null,
            vencido: loteVencido((l.validade as string | null) ?? null, hoje),
          })),
        saldos: comSaldo
          ? saldos
              .filter((s) => s.produto_id === id)
              .map((s) => ({
                variacaoId: (s.variacao_id as string | null) ?? null,
                quantidade: s.q as string,
              }))
          : [],
      },
    ];
  });
}

/**
 * A prévia do formulário: o cálculo da gravação sobre o corpo, sem gravar. A recusa do cálculo (a regra do item, do
 * pagamento ou do total; o 422 da gravação) volta em `erro`, com o cadastro dos produtos, para a tela mostrar o que
 * falta escolher. Cliente, vendedor, endereços e transportadora não são conferidos aqui (a gravação confere): a prévia
 * só lê o desconto padrão do cliente. Com o `vendaId` do rascunho convertido de um orçamento (F3-B62), o cálculo segue
 * a conversão (o preço mantido e os descontos do orçamento) e a prévia devolve as parcelas dele.
 */
export async function previaVendaErp(
  db: DbEmpresa,
  sessao: SessaoErp,
  dados: CriarRascunhoVenda & { vendaId: string | null },
): Promise<PreviaVendaErp> {
  garantirPodeLancar(sessao);
  garantirLoja(sessao, dados.lojaId);
  const { rows: loja } = await db.execute(
    sql`select 1 from lojas where id = ${dados.lojaId} and excluido_em is null`,
  );
  if (!loja[0]) throw ErroApi.naoEncontrado('Loja não encontrada.');
  let orcamento: OrcamentoDaVenda | null = null;
  if (dados.vendaId) {
    // Só o rascunho do ERP da mesma loja (a que a tela edita); outra venda é como nenhuma.
    const { rows } = await db.execute(sql`
      select 1 from vendas where id = ${dados.vendaId} and loja_id = ${dados.lojaId} and canal = 'erp'
         and status = 'rascunho' and excluido_em is null`);
    if (!rows[0]) throw ErroApi.naoEncontrado('Venda não encontrada.');
    orcamento = await lerOrcamentoDaVenda(db, dados.vendaId);
  }
  let descontoClientePct: string | null = null;
  if (dados.clienteId) {
    const { rows } = await db.execute<{ desconto_pct: string | null }>(sql`
      select p.desconto_pct::text as desconto_pct from pessoas p where p.id = ${dados.clienteId} and p.excluido_em is null`);
    const pct = rows[0]?.desconto_pct ?? null;
    descontoClientePct = pct !== null && Number(pct) > 0 ? pct : null;
  }
  const produtos = await produtosDaPrevia(
    db,
    sessao,
    dados.lojaId,
    dados.itens.map((i) => i.produtoId),
  );
  const { lojaId: _loja, vendaId: _venda, ...conteudo } = dados;
  const resumoOrcamento = orcamento
    ? { id: orcamento.id, codigo: orcamento.codigo, precos: orcamento.precos }
    : null;
  try {
    const r = await calcular(db, dados.lojaId, conteudo, descontoClientePct, { orcamento });
    // F4-B24: o crédito do cliente com o que a venda lança nele (o mesmo do Finalizar, sem trava), como a sessão pode
    // vê-lo (sem `contas_receber.ver`, sem o saldo em aberto, o reservado e o atraso, D306).
    const calculado = await creditoDaVendaErp(db, dados.clienteId, r, false);
    const credito = calculado && creditoVisivel(calculado, veReceberDoCliente(sessao));
    const aviso = avisoLimiteCredito(credito, 'previa', podeLiberarLimite(sessao));
    return {
      itens: r.linhasPorItem.map((linhas) => ({
        linhas: linhas.map((l) => ({
          produtoId: l.produtoId,
          variacaoId: l.variacaoId,
          descricao: l.descricao,
          unidade: l.unidade,
          quantidade: l.quantidade,
          precoTabela: l.precoTabela,
          precoUnitario: l.precoUnitario,
          origemPreco: l.origemPreco,
          valorBruto: l.valorBruto,
          kitGrupoId: l.kit?.grupoId ?? null,
          kitComponenteId: l.kit?.componenteId ?? null,
          kitAlternativaId: l.kit?.alternativaId ?? null,
        })),
      })),
      erro: null,
      descontoClientePct,
      produtos,
      orcamento:
        resumoOrcamento && r.orcamento
          ? {
              ...resumoOrcamento,
              descontoOrcamento: r.orcamento.parcela,
              descontoItensOrcamento: r.orcamento.descontosItens,
            }
          : null,
      avisos: aviso ? [aviso] : [],
      credito,
    };
  } catch (e) {
    if (!(e instanceof ErroApi) || e.codigo !== 'REGRA_NEGOCIO') throw e;
    const item = e.extras.detalhes?.item;
    return {
      itens: null,
      erro: { mensagem: e.message, item: typeof item === 'number' ? item : null },
      descontoClientePct,
      produtos,
      orcamento: resumoOrcamento
        ? { ...resumoOrcamento, descontoOrcamento: '0.00', descontoItensOrcamento: [] }
        : null,
      avisos: [],
      credito: null,
    };
  }
}
