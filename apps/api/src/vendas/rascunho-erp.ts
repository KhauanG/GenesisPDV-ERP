import {
  calcularVenda,
  dec,
  descontoInformadoSchema,
  decTexto,
  ErroCalculoVenda,
  expandirCombo,
  INTEGRACOES_FORA_DA_VENDA_ERP,
  loteVencido,
  motivoQuantidadeInvalida,
  precoKitMantido,
  precoSemQuantidade,
  resolverPrecoDec,
  TIPOS_FORMA_FORA_DA_VENDA_ERP,
  valorDaLinha,
  valorDaLinhaMantida,
  vendaCabeNoLimite,
  type ComboCalculo,
  type ComplementosVenda,
  type CriarRascunhoVenda,
  type EnderecoEntregaVenda,
  type FaixaPrecoDec,
  type FormularioRascunhoVenda,
  type ItemCalculoVenda,
  type ItemRascunhoVenda,
  type PagamentoRascunhoVenda,
  type ProdutoPrecoDec,
  type VendaCalculada,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import type { SessaoErp } from '../auth/auth.service.js';
import { garantirLoja } from '../autorizacao/lojas.js';
import { conflitoVersao } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import {
  itensVenda,
  itensVendaComplementos,
  numeracoes,
  pagamentosVenda,
  parcelasVenda,
  vendas,
} from '../database/empresa/schema/index.js';
import { lerNumeracaoVendaErp } from '../lojas/numeracao-venda-erp.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { LOCALIZACAO_VENDAS } from './cancelamento-erp.js';
import {
  descontoItemDoOrcamento,
  devolverOrcamentoDoRascunho,
  LOCALIZACAO_ORCAMENTOS,
  lerOrcamentoDaVenda,
  parcelaDoOrcamento,
  type ItemOrcamentoDaVenda,
  type OrcamentoDaVenda,
} from './orcamento-da-venda.js';

/**
 * O rascunho da venda do ERP (ERP 15.4.2; Fase 3, F3-B56; D244, D246, D247, D249; README da API › decisão 283):
 * - **criar** (`POST /vendas`): a venda nasce `rascunho` no caixa 0 da loja (`canal = 'erp'`, `tipo = 'venda'`, o
 *   operador é o usuário), com o número reservado pelo `lerNumeracaoVendaErp` com a trava do contador (F3-B12): o número
 *   gravado no contador, e o maior número já gravado no caixa 0 conta (o rascunho excluído não devolve o seu);
 * - **gravar** (`PUT /vendas/:id`): o cabeçalho e as linhas inteiras (itens, complementos, pagamentos e parcelas: as
 *   antigas saem por exclusão lógica e a mesma posição é reaproveitada), com a `versao` lida pela tela
 *   ({@link versaoRascunhoSql}, 409 se mudou). O servidor recalcula tudo pelo cadastro com o cálculo do F3-B54 (preço,
 *   combo, complementos, rateio e totais) e não aceita conta pronta da tela; o lote escolhido é conferido e gravado no
 *   item; a ficha técnica não é gravada no item (o Finalizar do F3-B57 a calcula de novo);
 * - **excluir** (`DELETE /vendas/:id`): exclusão lógica do rascunho (`excluido_em`); o número fica usado;
 * - **complementos** (`PUT /vendas/:id/complementos`): a aba Complementos, também na venda do ERP finalizada (D247; o
 *   `fn_vendas_complementos_erp` da 0035 recusa na do caixa e na cancelada).
 *
 * Permissões (D244, sem permissão nova): criar com `vendas.criar`; mexer no rascunho com `vendas.editar` ou com
 * `vendas.criar` quando o rascunho é do próprio usuário ({@link garantirDonoOuEditar}); o preço alterado exige
 * `vendas.alterar_preco` e o desconto fora do limite do usuário, `vendas.desconto_acima_limite`. A loja é a do rascunho,
 * dentro das lojas permitidas. Os pagamentos ficam `pendente` (o Finalizar aprova); nada de estoque, financeiro nem
 * fiscal aqui (F3-B57 e a fase fiscal).
 */

export interface ContextoRascunho {
  auditoria: AuditoriaService;
  origem: OrigemAcao;
}

/** O conteúdo gravável do rascunho: o corpo do `POST` e do `PUT` sem a loja e sem a versão. */
export type ConteudoRascunho = Omit<CriarRascunhoVenda, 'lojaId'>;

/**
 * A versão do rascunho que a tela lê e o `PUT` confere: a maior entre a da venda e as das linhas (itens, complementos,
 * pagamentos, parcelas), excluídas logicamente inclusive. O `fn_versao_local` não sobe a da venda quando só as linhas
 * mudam; a linha regravada ou excluída leva uma versão nova da sequência, então tirar uma linha também muda a versão
 * (alias `v` = `vendas`).
 */
export const versaoRascunhoSql = sql`greatest(v.versao,
  (select max(i.versao) from itens_venda i where i.venda_id = v.id),
  (select max(c.versao) from itens_venda_complementos c join itens_venda i on i.id = c.item_venda_id where i.venda_id = v.id),
  (select max(pg.versao) from pagamentos_venda pg where pg.venda_id = v.id),
  (select max(pa.versao) from parcelas_venda pa join pagamentos_venda pg on pg.id = pa.pagamento_venda_id
    where pg.venda_id = v.id))`;

/** A venda que a gravação trava (`for update`), com o que as regras do rascunho e dos complementos conferem. */
export interface VendaTravada {
  id: string;
  lojaId: string;
  numeroExibicao: string;
  canal: string;
  status: string;
  operadorId: string;
  versao: number;
  atualizadoPorId: string | null;
  atualizadoEm: Date;
  complementos: Record<string, unknown>;
}

export async function travarVenda(tx: DbEmpresa, vendaId: string): Promise<VendaTravada | null> {
  // Só a linha da venda é travada: as linhas filhas saem por exclusão lógica e são regravadas dentro da mesma trava.
  // A trava e a leitura são dois comandos. Em READ COMMITTED, o comando que espera a trava de outra gravação relê depois
  // só a linha travada (EvalPlanQual); as subconsultas da versão composta ficariam com a foto tirada antes da espera e
  // não veriam as linhas que a outra gravou, e um `PUT` que só mudou as linhas (o cabeçalho igual não sobe
  // `vendas.versao`) passaria sem o 409. O segundo comando tira foto nova, já com o commit da outra transação.
  const { rows: travada } = await tx.execute(sql`
    select v.id from vendas v where v.id = ${vendaId} and v.excluido_em is null for update of v`);
  if (!travada[0]) return null;
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select v.id, v.loja_id, v.numero_exibicao, v.canal, v.status, v.operador_id, v.atualizado_por_id, v.atualizado_em,
           ${versaoRascunhoSql} as versao_composta, v.data_entrega::text as data_entrega, v.observacao, v.observacao_nfe,
           v.frete_modalidade, v.frete_tipo, v.transportadora_id, v.volumes
      from vendas v
     where v.id = ${vendaId}`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id as string,
    lojaId: r.loja_id as string,
    numeroExibicao: r.numero_exibicao as string,
    canal: r.canal as string,
    status: r.status as string,
    operadorId: r.operador_id as string,
    versao: Number(r.versao_composta),
    atualizadoPorId: (r.atualizado_por_id as string | null) ?? null,
    atualizadoEm: new Date(r.atualizado_em as string),
    complementos: {
      data_entrega: r.data_entrega ?? null,
      observacao: r.observacao ?? null,
      observacao_nfe: r.observacao_nfe ?? null,
      frete_modalidade: r.frete_modalidade ?? null,
      frete_tipo: r.frete_tipo ?? null,
      transportadora_id: r.transportadora_id ?? null,
      volumes: r.volumes ?? [],
    },
  };
}

/**
 * D244: o rascunho (e os seus complementos) muda com `vendas.editar` ou, com `vendas.criar`, quando é do próprio
 * usuário (o perfil Vendedor termina a venda que abriu). O `@Permissao` da rota não expressa o "ou": a conta é aqui.
 */
export function garantirDonoOuEditar(sessao: SessaoErp, operadorId: string): void {
  if (sessao.permissoes.has('vendas.editar')) return;
  if (sessao.permissoes.has('vendas.criar') && operadorId === sessao.usuarioId) return;
  throw ErroApi.semPermissao(
    sessao.permissoes.has('vendas.criar')
      ? 'Este rascunho é de outro usuário: alterá-lo exige a permissão Vendas: Editar.'
      : 'Você não tem permissão para esta ação.',
  );
}

export const regra = (mensagem: string, detalhes?: Record<string, unknown>) =>
  new ErroApi('REGRA_NEGOCIO', mensagem, detalhes ? { detalhes } : {});

/** O erro do cálculo (F3-B54) vira 422 com o código da regra; o do item leva o número da linha da tela. */
function traduzirCalculo<T>(fn: () => T, item?: number): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ErroCalculoVenda)
      throw regra(item === undefined ? e.message : `Item ${item}: ${e.message}`, {
        codigo: e.codigo,
        ...(item === undefined ? {} : { item }),
      });
    throw e;
  }
}

const erroItem = (item: number, mensagem: string) => regra(`Item ${item}: ${mensagem}`, { item });

// ---------------------------------------------------------------- o cadastro que o cálculo lê

export interface ProdutoCadastro {
  id: string;
  nome: string;
  tipo: string;
  ativo: boolean;
  vendavel: boolean;
  unidade: string;
  fracionavel: boolean;
  solicitaPreco: boolean;
  generico: boolean;
  vasilhameProdutoId: string | null;
  grupoId: string | null;
  grupoModo: 'produto' | 'grupo' | null;
  preco: ProdutoPrecoDec;
  precoBase: string;
}

/**
 * Os produtos com as fontes de preço da loja (o `CatalogoLocal.MontarAsync` do caixa): o preço da loja e o "ativo na
 * loja", a promoção vigente agora (o preço promocional do produto; o motor de promoções fica fora da venda do ERP,
 * D110), as faixas por quantidade sem variação (a da loja e a geral) e o grupo ativo com as suas faixas.
 */
export async function lerProdutos(
  tx: DbEmpresa,
  ids: readonly string[],
  lojaId: string,
): Promise<Map<string, ProdutoCadastro>> {
  const mapa = new Map<string, ProdutoCadastro>();
  if (ids.length === 0) return mapa;
  const lista = sql`${`{${[...new Set(ids)].join(',')}}`}::uuid[]`;
  const [{ rows }, { rows: faixas }, { rows: faixasGrupo }] = await Promise.all([
    tx.execute<Record<string, unknown>>(sql`
      select p.id, p.nome, p.tipo, p.ativo and coalesce(pl.ativo_na_loja, true) as ativo,
             p.tipo <> 'materia_prima' and not p.insumo as vendavel, coalesce(u.sigla, 'UN') as unidade,
             p.permite_fracao, p.solicita_preco_pdv, p.generico, p.vasilhame_produto_id,
             p.preco_venda::text as preco_venda, pl.preco_venda::text as preco_loja,
             p.preco_promocional::text as preco_promocional,
             (coalesce(p.preco_promocional, 0) > 0 and (p.promocao_inicio is null or p.promocao_inicio <= now())
               and (p.promocao_fim is null or p.promocao_fim >= now())) as promocao_vigente,
             p.preco_atacado::text as preco_atacado, p.qtd_minima_atacado::text as qtd_minima_atacado,
             p.preco_parcelado::text as preco_parcelado, g.id as grupo_id, g.modo_preco as grupo_modo
        from produtos p
        left join produtos_lojas pl on pl.produto_id = p.id and pl.loja_id = ${lojaId} and pl.excluido_em is null
        left join unidades_medida u on u.id = p.unidade_id
        left join grupos_preco_quantidade g on g.id = p.grupo_preco_quantidade_id and g.ativo and g.excluido_em is null
       where p.id = any(${lista}) and p.excluido_em is null`),
    tx.execute<Record<string, unknown>>(sql`
      select f.produto_id, f.loja_id, f.quantidade_inicial::text as qi, f.quantidade_final::text as qf,
             f.preco::text as preco
        from produtos_precos_quantidade f
       where f.produto_id = any(${lista}) and f.variacao_id is null and f.excluido_em is null
         and (f.loja_id is null or f.loja_id = ${lojaId})`),
    tx.execute<Record<string, unknown>>(sql`
      select f.grupo_id, f.loja_id, f.quantidade_inicial::text as qi, f.quantidade_final::text as qf,
             f.preco::text as preco
        from grupos_preco_quantidade_faixas f
        join produtos p on p.grupo_preco_quantidade_id = f.grupo_id
       where p.id = any(${lista}) and f.excluido_em is null and (f.loja_id is null or f.loja_id = ${lojaId})`),
  ]);
  const faixa = (f: Record<string, unknown>): FaixaPrecoDec => ({
    lojaId: (f.loja_id as string | null) ?? null,
    quantidadeInicial: f.qi as string,
    quantidadeFinal: (f.qf as string | null) ?? null,
    preco: f.preco as string,
  });
  for (const r of rows) {
    const grupoId = (r.grupo_id as string | null) ?? null;
    const precoLoja = (r.preco_loja as string | null) ?? null;
    mapa.set(r.id as string, {
      id: r.id as string,
      nome: r.nome as string,
      tipo: r.tipo as string,
      ativo: r.ativo === true,
      vendavel: r.vendavel === true,
      unidade: String(r.unidade).slice(0, 6),
      fracionavel: r.permite_fracao === true,
      solicitaPreco: r.solicita_preco_pdv === true,
      generico: r.generico === true,
      vasilhameProdutoId: (r.vasilhame_produto_id as string | null) ?? null,
      grupoId,
      grupoModo: grupoId ? (r.grupo_modo === 'grupo' ? 'grupo' : 'produto') : null,
      precoBase: precoLoja ?? (r.preco_venda as string),
      preco: {
        precoVenda: r.preco_venda as string,
        precoLoja,
        precoPromocional: (r.preco_promocional as string | null) ?? null,
        promocaoVigente: r.promocao_vigente === true,
        precoAtacado: (r.preco_atacado as string | null) ?? null,
        qtdMinimaAtacado: (r.qtd_minima_atacado as string | null) ?? null,
        faixas: faixas.filter((f) => f.produto_id === r.id).map(faixa),
        grupo: grupoId
          ? {
              modo: r.grupo_modo === 'grupo' ? 'grupo' : 'produto',
              faixas: faixasGrupo.filter((f) => f.grupo_id === grupoId).map(faixa),
            }
          : null,
        precoParcelado: (r.preco_parcelado as string | null) ?? null,
      },
    });
  }
  return mapa;
}

/** `ValidarComponente` do caixa: ativo, vendável e preço ≥ 0 (o componente de combo e a alternativa). */
export function motivoComponente(p: ProdutoCadastro): string | null {
  if (!p.ativo) return `Produto inativo — não pode ser vendido (${p.nome}).`;
  if (!p.vendavel) return `Produto não é vendável (${p.nome}).`;
  if (dec(p.precoBase).isNeg()) return `Produto com preço negativo — procure o gerente (${p.nome}).`;
  return null;
}

/** `Venda.MotivoComponenteProibido` do caixa (decisão 23 do PDV): o retornável e o produzido não entram em combo. */
export function motivoProibidoNoCombo(p: ProdutoCadastro): string | null {
  if (p.vasilhameProdutoId) return 'produto retornável não pode ser componente de combo';
  return p.tipo === 'produzido' ? 'produto produzido (ficha técnica) não pode ser componente de combo' : null;
}

export interface PosicaoCadastro {
  id: string;
  rotulo: string | null;
  quantidade: string;
  componenteId: string;
  componenteVariacaoId: string | null;
  permiteSubstituicao: boolean;
  alternativas: { id: string; produtoId: string; variacaoId: string | null; acrescimo: string }[];
}

/** As posições dos kits (`produtos_componentes` tipo `kit`) e as alternativas ativas, na ordem do cadastro. */
/**
 * A alternativa do combo que a venda oferece (10.9.1): ativa na loja, vendável e que não é combo. A única regra para o
 * cálculo (abaixo) e para as opções da prévia do formulário (`formulario-erp.ts`, F3-B58).
 */
export function alternativaOferecida(
  p: { ativo: boolean; vendavel: boolean; tipo: string } | undefined,
): boolean {
  return !!p && p.ativo && p.vendavel && p.tipo !== 'kit';
}

export async function lerPosicoesCombo(
  tx: DbEmpresa,
  kits: readonly string[],
): Promise<Map<string, PosicaoCadastro[]>> {
  const mapa = new Map<string, PosicaoCadastro[]>();
  if (kits.length === 0) return mapa;
  const lista = sql`${`{${[...new Set(kits)].join(',')}}`}::uuid[]`;
  const [{ rows: posicoes }, { rows: alternativas }] = await Promise.all([
    tx.execute<Record<string, unknown>>(sql`
      select c.id, c.produto_id, c.rotulo_posicao, c.quantidade::text as quantidade, c.componente_id,
             c.componente_variacao_id, c.permite_substituicao
        from produtos_componentes c
       where c.produto_id = any(${lista}) and c.tipo = 'kit' and c.excluido_em is null
       order by c.ordem, c.id`),
    tx.execute<Record<string, unknown>>(sql`
      select a.id, a.componente_id, a.produto_id, a.variacao_id, a.acrescimo::text as acrescimo
        from produtos_componentes_alternativas a
        join produtos_componentes c on c.id = a.componente_id
       where c.produto_id = any(${lista}) and a.ativo and a.excluido_em is null
       order by a.ordem, a.id`),
  ]);
  for (const p of posicoes) {
    const l = mapa.get(p.produto_id as string) ?? [];
    l.push({
      id: p.id as string,
      rotulo: (p.rotulo_posicao as string | null) ?? null,
      quantidade: p.quantidade as string,
      componenteId: p.componente_id as string,
      componenteVariacaoId: (p.componente_variacao_id as string | null) ?? null,
      permiteSubstituicao: p.permite_substituicao === true,
      alternativas: alternativas
        .filter((a) => a.componente_id === p.id)
        .map((a) => ({
          id: a.id as string,
          produtoId: a.produto_id as string,
          variacaoId: (a.variacao_id as string | null) ?? null,
          acrescimo: a.acrescimo as string,
        })),
    });
    mapa.set(p.produto_id as string, l);
  }
  return mapa;
}

export interface GrupoComplementos {
  nome: string;
  minimoEfetivo: number;
  maximo: number;
  opcoes: { id: string; descricao: string; precoAdicional: string }[];
}

/**
 * Os grupos de complementos dos produtos `com_complementos` e as opções ativas (o `ComplementosAsync` do caixa): a
 * descrição é a da opção ou, sem ela, o nome do produto vinculado; a opção sem nenhuma das duas não é oferecida.
 */
export async function lerComplementos(
  tx: DbEmpresa,
  ids: readonly string[],
): Promise<Map<string, GrupoComplementos[]>> {
  const mapa = new Map<string, GrupoComplementos[]>();
  if (ids.length === 0) return mapa;
  const lista = sql`${`{${[...new Set(ids)].join(',')}}`}::uuid[]`;
  const [{ rows: grupos }, { rows: opcoes }] = await Promise.all([
    tx.execute<Record<string, unknown>>(sql`
      select g.id, g.produto_id, g.nome, g.minimo, g.maximo, g.obrigatorio
        from produtos_grupos_complementos g
       where g.produto_id = any(${lista}) and g.excluido_em is null
       order by g.ordem, g.nome`),
    tx.execute<Record<string, unknown>>(sql`
      select o.id, o.grupo_id, coalesce(nullif(btrim(o.descricao), ''), btrim(pv.nome)) as descricao,
             o.preco_adicional::text as preco_adicional
        from produtos_complementos o
        join produtos_grupos_complementos g on g.id = o.grupo_id
        left join produtos pv on pv.id = o.produto_id and pv.excluido_em is null
       where g.produto_id = any(${lista}) and o.ativo and o.excluido_em is null
       order by o.ordem, 3`),
  ]);
  for (const g of grupos) {
    const l = mapa.get(g.produto_id as string) ?? [];
    const minimo = Number(g.minimo);
    l.push({
      nome: g.nome as string,
      minimoEfetivo: g.obrigatorio === true ? Math.max(1, minimo) : Math.max(0, minimo),
      maximo: Number(g.maximo),
      opcoes: opcoes
        .filter((o) => o.grupo_id === g.id && o.descricao)
        .map((o) => ({
          id: o.id as string,
          descricao: String(o.descricao).slice(0, 60),
          precoAdicional: o.preco_adicional as string,
        })),
    });
    mapa.set(g.produto_id as string, l);
  }
  return mapa;
}

/** `RegrasComplementos.Conferir` do caixa (D75), com as mesmas mensagens: as escolhidas na ordem do cadastro. */
function conferirComplementos(
  produto: ProdutoCadastro,
  grupos: GrupoComplementos[] | undefined,
  escolhas: readonly string[],
  pendentes = false,
): { grupoNome: string; complementoId: string; descricao: string; precoAdicional: string }[] {
  const temComplementos =
    produto.tipo === 'com_complementos' && (grupos ?? []).some((g) => g.opcoes.length > 0);
  // A conversão do orçamento (F3-B62): o orçamento não guarda complementos; o rascunho nasce sem eles e o usuário os
  // escolhe no formulário (a gravação seguinte e o Finalizar conferem o mínimo de cada grupo).
  if (pendentes && escolhas.length === 0) return [];
  if (!temComplementos) {
    if (escolhas.length > 0)
      throw new ErroApi('REGRA_NEGOCIO', `${produto.nome} não tem complementos a escolher.`);
    return [];
  }
  if (new Set(escolhas).size !== escolhas.length)
    throw new ErroApi('REGRA_NEGOCIO', 'Cada complemento entra uma vez só por unidade do item.');
  const conhecidas = new Set(grupos!.flatMap((g) => g.opcoes.map((o) => o.id)));
  if (escolhas.some((o) => !conhecidas.has(o)))
    throw new ErroApi('REGRA_NEGOCIO', 'Complemento fora do cadastro deste produto — escolha de novo.');
  const escolhidas: ReturnType<typeof conferirComplementos> = [];
  for (const g of grupos!) {
    const doGrupo = g.opcoes.filter((o) => escolhas.includes(o.id));
    if (g.minimoEfetivo > g.opcoes.length)
      throw new ErroApi(
        'REGRA_NEGOCIO',
        `"${g.nome}" pede ${g.minimoEfetivo} opção(ões) e só tem ${g.opcoes.length} ativa(s) — procure o gerente.`,
      );
    if (doGrupo.length < g.minimoEfetivo)
      throw new ErroApi(
        'REGRA_NEGOCIO',
        g.minimoEfetivo === 1
          ? `Escolha ao menos 1 opção em "${g.nome}".`
          : `Escolha ao menos ${g.minimoEfetivo} opções em "${g.nome}".`,
      );
    if (doGrupo.length > g.maximo)
      throw new ErroApi(
        'REGRA_NEGOCIO',
        `"${g.nome}": no máximo ${g.maximo} ${g.maximo === 1 ? 'opção' : 'opções'}.`,
      );
    for (const o of doGrupo) {
      const adicional = dec(o.precoAdicional);
      if (adicional.isNeg() || !adicional.toDecimalPlaces(4).eq(adicional))
        throw new ErroApi(
          'REGRA_NEGOCIO',
          `Adicional do complemento ${o.descricao} inválido — procure o gerente.`,
        );
      escolhidas.push({
        grupoNome: g.nome.slice(0, 40),
        complementoId: o.id,
        descricao: o.descricao,
        precoAdicional: o.precoAdicional,
      });
    }
  }
  return escolhidas;
}

// ---------------------------------------------------------------- o cálculo do rascunho

export interface LinhaGravar {
  sequencia: number;
  produtoId: string;
  variacaoId: string | null;
  codigoBarrasId: string | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  precoTabela: string;
  precoUnitario: string;
  origemPreco: string;
  valorBruto: string;
  quantidadeReferencia: string | null;
  grupoPrecoQuantidadeId: string | null;
  descontoItem: ItemRascunhoVenda['descontoItem'];
  /** O lote escolhido, conferido (produto, variação e estoque da loja), com o texto e a validade do cadastro. */
  lote: { id: string; texto: string; validade: string | null } | null;
  /** O item do orçamento de onde a linha veio (F3-B62; o combo leva o mesmo em todas as posições). */
  itemOrcamentoId: string | null;
  /** O desconto do item do orçamento que a linha leva (R$, na proporção; fora do limite, D258); nulo sem ele. */
  descontoItemOrcamento: string | null;
  kit: {
    grupoId: string;
    produtoId: string;
    descricao: string;
    quantidade: string;
    precoUnitario: string;
    componenteId: string;
    alternativaId: string | null;
    acrescimo: string;
  } | null;
  complementos: ReturnType<typeof conferirComplementos>;
}

export interface PagamentoGravar {
  sequencia: number;
  forma: Record<string, unknown>;
  valor: string;
  parcelas: number;
  vencimentos: { numero: number; vencimento: string; valor: string }[];
}

export interface Calculado {
  linhas: LinhaGravar[];
  /** As mesmas linhas por item da tela (o combo ocupa uma por posição): a prévia do formulário (F3-B58). */
  linhasPorItem: LinhaGravar[][];
  calc: VendaCalculada;
  pagamentos: PagamentoGravar[];
  parcelado: boolean;
  /** Algum item com o "Alterar preço" (o preço manual de um produto que não pede o preço). */
  precoAlterado: boolean;
  /** A venda convertida de um orçamento (F3-B62): a parcela do total e o desconto do item dele, por item da tela. */
  orcamento: {
    orcamento: OrcamentoDaVenda;
    parcela: string;
    descontosItens: string[];
  } | null;
}

/** As opções do recálculo: o orçamento da venda (F3-B62) e os complementos ainda por escolher (só na conversão). */
export interface OpcoesCalculo {
  orcamento?: OrcamentoDaVenda | null;
  complementosPendentes?: boolean;
}

const valorPositivo2 = (v: string) => {
  const d = dec(v);
  return d.gt(0) && d.toDecimalPlaces(2).eq(d);
};

/** As formas dos pagamentos (D246: nem vale, nem baixa interna, nem as integradas ao caixa), válidas na loja. */
async function conferirPagamentos(
  tx: DbEmpresa,
  lojaId: string,
  entrada: readonly PagamentoRascunhoVenda[],
): Promise<{ pagamentos: PagamentoGravar[]; parcelado: boolean }> {
  if (entrada.length === 0) return { pagamentos: [], parcelado: false };
  const ids = [...new Set(entrada.map((p) => p.formaPagamentoId))];
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select f.id, f.descricao, f.tipo_forma, f.meio_pagamento_fiscal, f.integracao, f.lanca_quitada, f.exige_pessoa,
           f.a_prazo, f.credito_funcionario, f.e_boleto, f.ativa, f.permite_parcelar, f.parcelas_maximo,
           f.parcela_valor_minimo::text as parcela_valor_minimo, f.taxa_pct::text as taxa_pct,
           exists (select 1 from formas_pagamento_lojas fl where fl.forma_pagamento_id = f.id and fl.excluido_em is null
                    and (fl.loja_id is null or fl.loja_id = ${lojaId})) as na_loja
      from formas_pagamento f
     where f.id = any(${`{${ids.join(',')}}`}::uuid[]) and f.excluido_em is null`);
  const formas = new Map(rows.map((r) => [r.id as string, r]));
  let parcelado = false;
  const pagamentos = entrada.map((p, i): PagamentoGravar => {
    const n = i + 1;
    const f = formas.get(p.formaPagamentoId);
    if (!f) throw regra(`Pagamento ${n}: forma de pagamento não encontrada.`, { pagamento: n });
    const nome = f.descricao as string;
    if (f.ativa !== true || f.na_loja !== true)
      throw regra(`Pagamento ${n}: a forma ${nome} não está ativa nesta loja.`, { pagamento: n });
    if (
      (TIPOS_FORMA_FORA_DA_VENDA_ERP as readonly string[]).includes(f.tipo_forma as string) ||
      (INTEGRACOES_FORA_DA_VENDA_ERP as readonly string[]).includes(f.integracao as string)
    )
      throw regra(`Pagamento ${n}: a forma ${nome} é só do caixa e não entra na venda do ERP.`, {
        pagamento: n,
      });
    if (!valorPositivo2(p.valor))
      throw regra(`Pagamento ${n}: o valor deve ser maior que zero, com até 2 casas decimais.`, {
        pagamento: n,
      });
    if (p.parcelas > 1) {
      if (f.permite_parcelar !== true)
        throw regra(`Pagamento ${n}: a forma ${nome} não permite parcelar.`, { pagamento: n });
      if (p.parcelas > Number(f.parcelas_maximo))
        throw regra(`Pagamento ${n}: no máximo ${Number(f.parcelas_maximo)} parcelas na forma ${nome}.`, {
          pagamento: n,
        });
      const minimo = f.parcela_valor_minimo as string | null;
      if (minimo !== null && dec(p.valor).div(p.parcelas).lt(dec(minimo)))
        throw regra(
          `Pagamento ${n}: a parcela fica abaixo do mínimo da forma ${nome} (R$ ${decTexto(minimo, 2).replace('.', ',')}).`,
          { pagamento: n },
        );
      parcelado = true;
    }
    let vencimentos: PagamentoGravar['vencimentos'] = [];
    if (p.vencimentos !== null && p.vencimentos.length > 0) {
      if (p.vencimentos.length !== p.parcelas)
        throw regra(`Pagamento ${n}: informe um vencimento por parcela (${p.parcelas}).`, { pagamento: n });
      if (p.vencimentos.some((v) => !valorPositivo2(v.valor)))
        throw regra(`Pagamento ${n}: o valor de cada parcela deve ser maior que zero, com até 2 casas.`, {
          pagamento: n,
        });
      const soma = p.vencimentos.reduce((s, v) => s.plus(dec(v.valor)), dec(0));
      if (!soma.eq(dec(p.valor)))
        throw regra(
          `Pagamento ${n}: as parcelas somam R$ ${decTexto(soma, 2).replace('.', ',')}, não o valor do pagamento.`,
          {
            pagamento: n,
          },
        );
      vencimentos = p.vencimentos.map((v, j) => ({
        numero: j + 1,
        vencimento: v.vencimento,
        valor: decTexto(v.valor, 2),
      }));
    }
    return { sequencia: n, forma: f, valor: decTexto(p.valor, 2), parcelas: p.parcelas, vencimentos };
  });
  return { pagamentos, parcelado };
}

/**
 * O recálculo do rascunho pelo cadastro (F3-B54): o preço de cada linha pela regra do caixa (a soma do produto e a do
 * grupo na venda, o tipo de preço, o parcelado, a embalagem e o preço manual), os complementos (o adicional por unidade),
 * o combo expandido e rateado, e os totais com o desconto do cliente, o do operador, o acréscimo e o frete. Na venda
 * convertida de um orçamento (F3-B62), o preço mantido e os descontos dele ({@link lerOrcamentoDaVenda}).
 */
export async function calcular(
  tx: DbEmpresa,
  lojaId: string,
  dados: ConteudoRascunho,
  descontoClientePct: string | null,
  opcoes: OpcoesCalculo = {},
): Promise<Calculado> {
  const orcamento = opcoes.orcamento ?? null;
  const [usaPrecoVolume, permiteIguais] = await Promise.all([
    lerConfiguracao<boolean>(tx, 'pdv.usa_preco_volume', lojaId),
    lerConfiguracao<boolean>(tx, 'vendas.permite_produtos_iguais', lojaId),
  ]);
  const { pagamentos, parcelado } = await conferirPagamentos(tx, lojaId, dados.pagamentos);

  const itens = dados.itens;
  const kits = await lerPosicoesCombo(
    tx,
    itens.map((i) => i.produtoId),
  );
  const idsProdutos = [
    ...itens.map((i) => i.produtoId),
    ...[...kits.values()].flat().flatMap((p) => [p.componenteId, ...p.alternativas.map((a) => a.produtoId)]),
    // Os produtos do orçamento (F3-B62), para o grupo do mix das quantidades dele no "Manter preços".
    ...(orcamento ? [...orcamento.itens.values()].map((i) => i.produtoId) : []),
  ];
  const idsLotes = itens.flatMap((i) => (i.loteId ? [i.loteId.toLowerCase()] : []));
  const [produtos, complementos, { rows: variacoes }, { rows: embalagens }, { rows: lotes }, { rows: loja }] =
    await Promise.all([
      lerProdutos(tx, idsProdutos, lojaId),
      lerComplementos(
        tx,
        itens.map((i) => i.produtoId),
      ),
      tx.execute<Record<string, unknown>>(sql`
      select v.id, v.produto_id, v.nome, v.ativo
        from produtos_variacoes v
       where v.produto_id = any(${`{${[...new Set(idsProdutos)].join(',') || '00000000-0000-0000-0000-000000000000'}}`}::uuid[])
         and v.excluido_em is null`),
      tx.execute<Record<string, unknown>>(sql`
      select b.id, b.produto_id, b.variacao_id, b.fator::text as fator, b.preco::text as preco
        from produtos_codigos_barras b
       where b.id = any(${`{${itens.flatMap((i) => (i.codigoBarrasId ? [i.codigoBarrasId] : [])).join(',')}}`}::uuid[])
         and b.usa_venda and b.excluido_em is null`),
      tx.execute<Record<string, unknown>>(sql`
      select l.id, l.produto_id, l.variacao_id, l.estoque_id, l.lote, l.validade::text as validade, l.ativo
        from produtos_lotes l
       where l.id = any(${`{${idsLotes.join(',')}}`}::uuid[]) and l.excluido_em is null`),
      tx.execute<{ estoque_id: string | null; hoje: string }>(
        sql`select estoque_id, (now() at time zone fuso_horario)::date::text as hoje from lojas where id = ${lojaId}`,
      ),
    ]);
  const estoqueLoja = loja[0]?.estoque_id ?? null;
  // O "hoje" do vencimento do lote: a data de calendário no fuso da loja (`RegrasLote.Hoje` do caixa; decisão 288).
  const hoje = loja[0]?.hoje ?? new Date().toISOString().slice(0, 10);

  // As linhas simples primeiro (cadastro, quantidade e embalagem), para somar o produto e o grupo antes do preço.
  type Simples = {
    n: number;
    item: ItemRascunhoVenda;
    produto: ProdutoCadastro;
    variacaoId: string | null;
    descricao: string;
    embalagem: { id: string; fator: string; preco: string | null } | null;
    lote: LinhaGravar['lote'];
    complementos: ReturnType<typeof conferirComplementos>;
    orc: ItemOrcamentoDaVenda | null;
  };
  const simples: Simples[] = [];
  const combos: {
    n: number;
    item: ItemRascunhoVenda;
    kit: ProdutoCadastro;
    orc: ItemOrcamentoDaVenda | null;
  }[] = [];
  const vistos = new Set<string>();
  // O vínculo com o item do orçamento (F3-B62): do orçamento da venda, do mesmo produto e variação, uma vez só.
  const usadosOrcamento = new Set<string>();
  const itemDoOrcamento = (
    n: number,
    item: ItemRascunhoVenda,
    produto: ProdutoCadastro,
    variacaoId: string | null,
  ): ItemOrcamentoDaVenda | null => {
    if (!item.itemOrcamentoId) return null;
    const id = item.itemOrcamentoId.toLowerCase();
    const io = orcamento?.itens.get(id);
    if (!io) throw erroItem(n, 'o item do orçamento não é desta venda.');
    if (io.produtoId !== produto.id || io.variacaoId !== variacaoId)
      throw erroItem(
        n,
        'o item do orçamento é de outro produto (ou de outra variação): inclua-o como item novo.',
      );
    if (usadosOrcamento.has(id)) throw erroItem(n, 'cada item do orçamento entra uma vez só na venda.');
    usadosOrcamento.add(id);
    return io;
  };
  // `vendas.permite_produtos_iguais` = Não: a chave é o produto e a variação já resolvida (a que veio ou a da embalagem),
  // para a mesma variação não passar como outra quando uma linha a traz e a outra chega a ela pelo código de barras.
  const conferirIgual = (n: number, produto: ProdutoCadastro, variacaoId: string | null) => {
    if (permiteIguais) return;
    const chave = `${produto.id}|${variacaoId ?? ''}`;
    if (vistos.has(chave))
      throw erroItem(
        n,
        `${produto.nome} já está na venda (Configurações › Vendas não permite produtos iguais).`,
      );
    vistos.add(chave);
  };
  let precoAlterado = false;
  itens.forEach((item, i) => {
    const n = i + 1;
    const produto = produtos.get(item.produtoId);
    if (!produto) throw erroItem(n, 'produto não encontrado.');
    const motivo = motivoComponente(produto);
    if (motivo) throw erroItem(n, motivo);
    if (produto.tipo === 'kit') {
      if (item.precoManual !== null) throw erroItem(n, 'o preço do combo não se altera.');
      if (item.descontoItem !== null) throw erroItem(n, 'é um combo: dê o desconto no total da venda.');
      if (item.complementos.length > 0) throw erroItem(n, `${produto.nome} não tem complementos a escolher.`);
      if (item.variacaoId !== null || item.codigoBarrasId !== null || item.loteId !== null)
        throw erroItem(n, 'o combo não tem variação, embalagem nem lote.');
      conferirIgual(n, produto, null);
      combos.push({ n, item, kit: produto, orc: itemDoOrcamento(n, item, produto, null) });
      return;
    }
    if (item.combo !== null) throw erroItem(n, `${produto.nome} não é um combo.`);
    let variacaoId = item.variacaoId;
    let embalagem: Simples['embalagem'] = null;
    if (item.codigoBarrasId) {
      const b = embalagens.find((e) => e.id === item.codigoBarrasId && e.produto_id === produto.id);
      if (!b) throw erroItem(n, 'embalagem (código de barras) fora do cadastro deste produto.');
      const daVariacao = (b.variacao_id as string | null) ?? null;
      if (daVariacao !== null && variacaoId !== null && daVariacao !== variacaoId)
        throw erroItem(n, 'a embalagem é de outra variação do produto.');
      variacaoId = variacaoId ?? daVariacao;
      const fator = dec(b.fator as string);
      if (!fator.eq(1) || b.preco !== null)
        embalagem = {
          id: b.id as string,
          fator: b.fator as string,
          preco: (b.preco as string | null) ?? null,
        };
      // `Venda.AlterarQuantidade` do caixa: a quantidade da embalagem de fator maior que 1 anda de fator em fator.
      if (fator.gt(1) && !dec(item.quantidade).div(fator).isInteger())
        throw erroItem(
          n,
          `a quantidade tem de ser múltipla de ${fator.toString().replace('.', ',')} (a embalagem).`,
        );
    }
    conferirIgual(n, produto, variacaoId);
    const ativasDoProduto = variacoes.filter((v) => v.produto_id === produto.id && v.ativo === true);
    let descricao = produto.nome;
    if (variacaoId !== null) {
      const v = variacoes.find((x) => x.id === variacaoId && x.produto_id === produto.id);
      if (!v) throw erroItem(n, 'variação fora do cadastro deste produto.');
      if (v.ativo !== true) throw erroItem(n, `a variação ${v.nome as string} está inativa.`);
      descricao = `${produto.nome} ${v.nome as string}`.slice(0, 120);
    } else if (produto.tipo === 'com_variacoes' && ativasDoProduto.length > 0) {
      throw erroItem(n, `escolha a variação de ${produto.nome}.`);
    }
    // O lote escolhido (MD 3.6.9; a regra do `conferirLotesItens` do acerto e do motor): do produto, da variação da
    // linha e do estoque da loja, ou sem estoque; ativo e não vencido (decisão 288, D287 (A): o ERP não tem a
    // liberação `pdv.venda.vender_vencido` do caixa). O Finalizar (F3-B57) grava de novo por aqui, então o lote que
    // venceu ou foi inativado depois do rascunho também é recusado nele. Sem lote, pelo FEFO só dos lotes vendáveis
    // (o vencido e o inativo ficam fora da divisão do motor: decisão 298, D290 (A)).
    let lote: Simples['lote'] = null;
    if (item.loteId) {
      const l = lotes.find((x) => x.id === item.loteId!.toLowerCase());
      if (!l) throw erroItem(n, 'lote não encontrado.');
      if (l.produto_id !== produto.id || ((l.variacao_id as string | null) ?? null) !== variacaoId)
        throw erroItem(n, `o lote ${l.lote as string} não é deste produto (ou desta variação).`);
      if (l.estoque_id !== null && l.estoque_id !== estoqueLoja)
        throw erroItem(n, `o lote ${l.lote as string} é de outro estoque, não do estoque da loja.`);
      if (l.ativo !== true) throw erroItem(n, `o lote ${l.lote as string} está inativo: escolha outro lote.`);
      const validade = (l.validade as string | null) ?? null;
      if (loteVencido(validade, hoje))
        throw erroItem(
          n,
          `o lote ${l.lote as string} venceu em ${validade!.slice(0, 10).split('-').reverse().join('/')}: escolha ` +
            'outro lote.',
        );
      lote = {
        id: l.id as string,
        texto: l.lote as string,
        validade: (l.validade as string | null) ?? null,
      };
    }
    const pedePreco = produto.solicitaPreco || produto.generico;
    if (pedePreco && item.precoManual === null) throw erroItem(n, `informe o preço de ${produto.nome}.`);
    if (!pedePreco && item.precoManual !== null) precoAlterado = true;
    if (!pedePreco && item.precoManual === null && !dec(produto.precoBase).gt(0))
      throw erroItem(n, `Produto sem preço — procure o supervisor (${produto.nome}).`);
    const qtdMotivo = motivoQuantidadeInvalida(item.quantidade, produto.fracionavel);
    if (qtdMotivo) throw erroItem(n, qtdMotivo);
    let escolhidas: ReturnType<typeof conferirComplementos>;
    try {
      escolhidas = conferirComplementos(
        produto,
        complementos.get(produto.id),
        item.complementos,
        opcoes.complementosPendentes === true,
      );
    } catch (e) {
      if (e instanceof ErroApi) throw erroItem(n, e.message);
      throw e;
    }
    const orc = itemDoOrcamento(n, item, produto, variacaoId);
    simples.push({ n, item, produto, variacaoId, descricao, embalagem, lote, complementos: escolhidas, orc });
  });

  // PDV 11.3: a quantidade do produto e a do grupo ativo somam as linhas simples da venda (o combo não conta).
  const porProduto = new Map<string, ReturnType<typeof dec>>();
  const porGrupo = new Map<string, ReturnType<typeof dec>>();
  for (const s of simples) {
    const q = dec(s.item.quantidade);
    porProduto.set(s.produto.id, (porProduto.get(s.produto.id) ?? dec(0)).plus(q));
    if (s.produto.grupoId)
      porGrupo.set(s.produto.grupoId, (porGrupo.get(s.produto.grupoId) ?? dec(0)).plus(q));
  }

  const parametros = {
    usaPrecoVolume: usaPrecoVolume === true,
    lojaId,
    tipoPreco: dados.tipoPreco,
    parcelado,
  };
  const porItem = new Map<number, LinhaGravar[]>();
  // "Manter preços" (F3-B62): a linha do item do orçamento (sem preço digitado e sem embalagem, na linha simples).
  const mantem = orcamento?.precos === 'manter';
  // As quantidades do orçamento (a do produto e a do grupo, como o `precificarOrcamento` as somou): o preço da regra com
  // elas é o que o orçamento tinha de volume, e o que a venda perdeu dele conta no limite (`valorDaLinhaMantida`).
  const porProdutoOrcamento = new Map<string, ReturnType<typeof dec>>();
  const porGrupoOrcamento = new Map<string, ReturnType<typeof dec>>();
  if (mantem)
    for (const io of orcamento.itens.values()) {
      const p = produtos.get(io.produtoId);
      if (!p || p.tipo === 'kit') continue;
      const q = dec(io.quantidade);
      porProdutoOrcamento.set(p.id, (porProdutoOrcamento.get(p.id) ?? dec(0)).plus(q));
      if (p.grupoId) porGrupoOrcamento.set(p.grupoId, (porGrupoOrcamento.get(p.grupoId) ?? dec(0)).plus(q));
    }
  for (const s of simples) {
    const pedePreco = s.produto.solicitaPreco || s.produto.generico;
    const linha = traduzirCalculo(() => {
      const regraPreco = resolverPrecoDec(
        s.produto.preco,
        porProduto.get(s.produto.id)!,
        s.produto.grupoId ? porGrupo.get(s.produto.grupoId)! : null,
        parametros,
        {
          embalagem: s.embalagem,
          manual: s.item.precoManual === null ? null : { preco: s.item.precoManual, digitado: pedePreco },
        },
      );
      const acrescimo = s.complementos.reduce((t, c) => t.plus(dec(c.precoAdicional)), dec(0));
      if (mantem && s.orc && !pedePreco && s.item.precoManual === null && s.embalagem === null) {
        // As unidades do orçamento com o preço dele (o de tabela, como o mantido na revisão do F3-B61: o cadastro que
        // subiu não conta no limite), mais o preço de volume que a venda perdeu; as que passarem dele, pelo cadastro
        // (D258: a quantidade aumentada entra a preço normal). Os complementos somam por cima, como no preço da regra.
        const doOrcamento = resolverPrecoDec(
          s.produto.preco,
          porProdutoOrcamento.get(s.produto.id) ?? dec(s.orc.quantidade),
          s.produto.grupoId ? (porGrupoOrcamento.get(s.produto.grupoId) ?? dec(s.orc.quantidade)) : null,
          parametros,
        );
        return {
          resolvido: { porGrupo: false },
          linha: valorDaLinhaMantida(
            s.orc,
            s.item.quantidade,
            regraPreco.preco,
            doOrcamento.preco,
            acrescimo,
          ),
        };
      }
      return {
        resolvido: regraPreco,
        linha: valorDaLinha(regraPreco, s.item.quantidade, {
          embalagem: s.embalagem,
          acrescimoUnitario: acrescimo,
        }),
      };
    }, s.n);
    porItem.set(s.n, [
      {
        sequencia: 0,
        produtoId: s.produto.id,
        variacaoId: s.variacaoId,
        codigoBarrasId: s.item.codigoBarrasId,
        descricao: s.descricao,
        unidade: s.produto.unidade,
        quantidade: decTexto(s.item.quantidade, 3),
        precoTabela: linha.linha.precoTabela,
        precoUnitario: linha.linha.precoUnitario,
        origemPreco: linha.linha.origemPreco,
        valorBruto: linha.linha.valorBruto,
        quantidadeReferencia: linha.linha.quantidadeReferencia,
        grupoPrecoQuantidadeId: linha.resolvido.porGrupo ? s.produto.grupoId : null,
        descontoItem: s.item.descontoItem,
        lote: s.lote,
        itemOrcamentoId: s.orc?.id ?? null,
        descontoItemOrcamento:
          s.orc && dec(s.orc.descontoItem).gt(0) ? descontoItemDoOrcamento(s.orc, s.item.quantidade) : null,
        kit: null,
        complementos: s.complementos,
      },
    ]);
  }

  for (const c of combos) {
    const posicoes = kits.get(c.kit.id) ?? [];
    const escolhas = c.item.combo ?? [];
    const conhecidas = new Set(posicoes.map((p) => p.id));
    if (escolhas.some((e) => !conhecidas.has(e.componenteId)))
      throw erroItem(c.n, 'escolha fora da composição deste combo — escolha de novo.');
    if (new Set(escolhas.map((e) => e.componenteId)).size !== escolhas.length)
      throw erroItem(c.n, 'uma escolha por posição do combo.');
    const indices: number[] = [];
    const combo: ComboCalculo = {
      kitProdutoId: c.kit.id,
      kitDescricao: c.kit.nome,
      // "Manter preços": o combo com o preço do kit do orçamento (a linha única dele) até a quantidade do orçamento; os
      // combos a mais, pelo preço do kit no cadastro.
      precoKit:
        mantem && c.orc
          ? precoKitMantido(c.orc, c.item.quantidade, precoSemQuantidade(c.kit.preco).preco)
          : precoSemQuantidade(c.kit.preco).preco,
      posicoes: posicoes.map((posicao) => {
        const padrao = produtos.get(posicao.componenteId);
        const rotulo = posicao.rotulo ?? padrao?.nome ?? 'Componente';
        const opcoes = [
          { alternativaId: null, produto: padrao, variacaoId: posicao.componenteVariacaoId, acrescimo: '0' },
          ...(posicao.permiteSubstituicao
            ? posicao.alternativas
                .map((a) => ({
                  alternativaId: a.id as string | null,
                  produto: produtos.get(a.produtoId),
                  variacaoId: a.variacaoId,
                  acrescimo: a.acrescimo,
                }))
                // 10.9.1: a alternativa inativa na loja, não vendável ou kit não é oferecida.
                .filter((o) => alternativaOferecida(o.produto))
            : []),
        ];
        const escolha = escolhas.find((e) => e.componenteId === posicao.id);
        const indice = opcoes.findIndex((o) => o.alternativaId === (escolha?.alternativaId ?? null));
        if (indice < 0) throw erroItem(c.n, `Escolha uma opção para "${rotulo}".`);
        const escolhida = opcoes[indice]!;
        if (!escolhida.produto)
          throw erroItem(c.n, `componente de "${rotulo}" fora do cadastro — procure o gerente.`);
        const motivo = motivoComponente(escolhida.produto);
        if (motivo) throw erroItem(c.n, motivo);
        if (escolhida.produto.tipo === 'kit')
          throw erroItem(c.n, 'Combo dentro de combo não é permitido — procure o gerente.');
        const proibido = motivoProibidoNoCombo(escolhida.produto);
        if (proibido) throw erroItem(c.n, `${escolhida.produto.nome}: ${proibido} — procure o gerente.`);
        indices.push(indice);
        return {
          componenteId: posicao.id,
          rotulo,
          quantidade: posicao.quantidade,
          opcoes: opcoes.map((o) => ({
            alternativaId: o.alternativaId,
            produtoId: o.produto?.id ?? posicao.componenteId,
            variacaoId: o.variacaoId,
            precoVarejo: o.produto?.precoBase ?? '0',
            acrescimo: o.acrescimo,
            fracionavel: o.produto?.fracionavel ?? false,
          })),
        };
      }),
    };
    const expandido = traduzirCalculo(() => expandirCombo(combo, indices, c.item.quantidade), c.n);
    const grupoId = uuidv7();
    porItem.set(
      c.n,
      expandido.linhas.map((l) => {
        const p = produtos.get(l.produtoId)!;
        return {
          sequencia: 0,
          produtoId: l.produtoId,
          variacaoId: l.variacaoId,
          codigoBarrasId: null,
          descricao: p.nome,
          unidade: p.unidade,
          quantidade: l.quantidade,
          precoTabela: l.precoTabela,
          precoUnitario: l.precoUnitario,
          origemPreco: l.origemPreco,
          valorBruto: l.valorBruto,
          quantidadeReferencia: null,
          grupoPrecoQuantidadeId: null,
          descontoItem: null,
          lote: null,
          itemOrcamentoId: c.orc?.id ?? null,
          descontoItemOrcamento: null,
          kit: {
            grupoId,
            produtoId: l.kitProdutoId,
            descricao: l.kitDescricao.slice(0, 120),
            quantidade: l.kitQuantidade,
            precoUnitario: l.kitPrecoUnitario,
            componenteId: l.kitComponenteId,
            alternativaId: l.kitAlternativaId,
            acrescimo: l.kitAcrescimo,
          },
          complementos: [],
        };
      }),
    );
  }

  // Na ordem da tela; a sequência conta as linhas gravadas (o combo ocupa uma por posição).
  const linhasPorItem = itens.map((_, i) => porItem.get(i + 1) ?? []);
  const linhas = linhasPorItem.flat();
  linhas.forEach((l, i) => (l.sequencia = i + 1));
  const entradaCalculo: ItemCalculoVenda[] = linhas.map((l) => ({
    sequencia: l.sequencia,
    quantidade: l.quantidade,
    precoTabela: l.precoTabela,
    valorBruto: l.valorBruto,
    origemPreco: l.origemPreco as ItemCalculoVenda['origemPreco'],
    descontoItem: l.descontoItem,
    descontoItemOrcamento: l.descontoItemOrcamento ?? undefined,
    kitGrupoId: l.kit?.grupoId ?? null,
  }));
  // A parcela do desconto no total do orçamento, na proporção do que ficou dele (D258).
  const usados = [
    ...simples.flatMap((s) => (s.orc ? [{ item: s.orc, quantidade: s.item.quantidade }] : [])),
    ...combos.flatMap((c) => (c.orc ? [{ item: c.orc, quantidade: c.item.quantidade }] : [])),
  ];
  const parcela = orcamento ? parcelaDoOrcamento(orcamento, usados) : '0.00';
  const calc = traduzirCalculo(() =>
    calcularVenda({
      itens: entradaCalculo,
      descontoTotal: dados.descontoTotal,
      // ERP 7.2: o desconto padrão do cliente entra sozinho (fora do limite do operador) enquanto a tela não o tirar.
      descontoCliente:
        dados.descontoCliente &&
        descontoClientePct !== null &&
        dec(descontoClientePct).gt(0) &&
        linhas.length > 0
          ? { percentual: descontoClientePct }
          : null,
      descontoOrcamento: dec(parcela).gt(0) ? parcela : null,
      acrescimoTotal: dados.acrescimoTotal,
      valorFrete: dados.valorFrete,
    }),
  );
  return {
    linhas,
    linhasPorItem,
    calc,
    pagamentos,
    parcelado,
    precoAlterado,
    orcamento: orcamento
      ? {
          orcamento,
          parcela,
          descontosItens: linhasPorItem.map((ls) =>
            ls.length === 1 && ls[0]!.descontoItemOrcamento ? ls[0]!.descontoItemOrcamento : '0.00',
          ),
        }
      : null,
  };
}

// ---------------------------------------------------------------- cliente, vendedor, endereços e transportadora

interface Pessoas {
  descontoClientePct: string | null;
  enderecoEntrega: EnderecoEntregaVenda | null;
}

async function conferirPessoas(tx: DbEmpresa, dados: ConteudoRascunho): Promise<Pessoas> {
  let descontoClientePct: string | null = null;
  if (dados.clienteId) {
    const { rows } = await tx.execute<Record<string, unknown>>(sql`
      select p.ativa, p.desconto_pct::text as desconto_pct from pessoas p
       where p.id = ${dados.clienteId} and p.excluido_em is null`);
    if (!rows[0]) throw regra('Cliente não encontrado.');
    if (rows[0].ativa !== true) throw regra('Cliente inativo: ative o cadastro antes de vender para ele.');
    descontoClientePct = (rows[0].desconto_pct as string | null) ?? null;
  }
  if (dados.vendedorId) {
    // O vendedor válido do caixa (F3-B28): existe, não foi excluído e é vendedor.
    const { rows } = await tx.execute(sql`
      select 1 from usuarios u where u.id = ${dados.vendedorId} and u.excluido_em is null and u.vendedor`);
    if (!rows[0]) throw regra('Vendedor não encontrado (o usuário não existe ou não é vendedor).');
  }
  const endereco = async (id: string | null, nome: string) => {
    if (!id) return null;
    if (!dados.clienteId) throw regra(`Escolha o cliente antes do endereço de ${nome}.`);
    const { rows } = await tx.execute<Record<string, unknown>>(sql`
      select e.cep, e.logradouro, e.numero, e.complemento, e.bairro, e.municipio_ibge, m.nome as municipio_nome, e.uf
        from pessoas_enderecos e left join municipios m on m.codigo_ibge = e.municipio_ibge
       where e.id = ${id} and e.pessoa_id = ${dados.clienteId} and e.excluido_em is null`);
    if (!rows[0]) throw regra(`O endereço de ${nome} não é do cliente da venda.`);
    return rows[0];
  };
  const entrega = await endereco(dados.enderecoEntregaId, 'entrega');
  await endereco(dados.enderecoFaturamentoId, 'faturamento');
  if (dados.complementos.transportadoraId)
    await conferirTransportadora(tx, dados.complementos.transportadoraId);
  return {
    descontoClientePct,
    enderecoEntrega: entrega
      ? {
          cep: (entrega.cep as string | null) ?? null,
          logradouro: (entrega.logradouro as string | null) ?? null,
          numero: (entrega.numero as string | null) ?? null,
          complemento: (entrega.complemento as string | null) ?? null,
          bairro: (entrega.bairro as string | null) ?? null,
          municipioIbge: (entrega.municipio_ibge as number | null) ?? null,
          municipioNome: (entrega.municipio_nome as string | null) ?? null,
          uf: (entrega.uf as string | null) ?? null,
        }
      : null,
  };
}

async function conferirTransportadora(tx: DbEmpresa, id: string): Promise<void> {
  const { rows } = await tx.execute(sql`
    select 1 from pessoas p
     where p.id = ${id} and p.excluido_em is null
       and exists (select 1 from pessoas_categorias c where c.pessoa_id = p.id and c.categoria = 'transportadora'
                    and c.excluido_em is null)`);
  if (!rows[0]) throw regra('Transportadora não encontrada (a pessoa não tem a categoria Transportadora).');
}

/** `vendas.volumes` no banco (snake_case, o `vol` da NF-e) ↔ o contrato (camelCase). */
const volumesParaBanco = (c: ComplementosVenda) =>
  c.volumes.map((v) => ({
    quantidade: v.quantidade,
    especie: v.especie,
    marca: v.marca,
    numeracao: v.numeracao,
    peso_liquido: v.pesoLiquido === null ? null : decTexto(v.pesoLiquido, 3),
    peso_bruto: v.pesoBruto === null ? null : decTexto(v.pesoBruto, 3),
  }));

const colunasComplementos = (c: ComplementosVenda) => ({
  dataEntrega: c.dataEntrega,
  observacao: c.observacao,
  observacaoNfe: c.observacaoNfe,
  freteModalidade: c.freteModalidade,
  freteTipo: c.freteTipo,
  transportadoraId: c.transportadoraId,
  volumes: volumesParaBanco(c),
});

// ---------------------------------------------------------------- gravação

/**
 * Grava o cabeçalho calculado e as linhas do rascunho: as linhas vivas saem por exclusão lógica e cada posição é
 * regravada na mesma linha (`on conflict do update`); quem lê as linhas da venda filtra `excluido_em is null`.
 */
export async function gravarConteudo(
  tx: DbEmpresa,
  vendaId: string,
  sessao: SessaoErp,
  dados: ConteudoRascunho,
  opcoes: OpcoesCalculo = {},
): Promise<Calculado> {
  const pessoas = await conferirPessoas(tx, dados);
  const { rows } = await tx.execute<{ loja_id: string }>(
    sql`select loja_id from vendas where id = ${vendaId}`,
  );
  // O orçamento da venda convertida (F3-B62): a conversão o passa pronto; as gravações seguintes o leem da venda.
  const orcamento =
    opcoes.orcamento !== undefined ? opcoes.orcamento : await lerOrcamentoDaVenda(tx, vendaId);
  const resultado = await calcular(tx, rows[0]!.loja_id, dados, pessoas.descontoClientePct, {
    ...opcoes,
    orcamento,
  });
  const { calc, linhas, pagamentos } = resultado;
  if (resultado.precoAlterado && !sessao.permissoes.has('vendas.alterar_preco'))
    throw ErroApi.semPermissao('Alterar o preço de um item exige a permissão Vendas: Alterar preço.');
  if (
    !sessao.permissoes.has('vendas.desconto_acima_limite') &&
    !vendaCabeNoLimite(calc, sessao.limiteDescontoPct)
  )
    throw ErroApi.semPermissao(
      `O desconto passa do seu limite (${dec(sessao.limiteDescontoPct).toString().replace('.', ',')}%): precisa da permissão Vendas: Desconto acima do limite.`,
    );

  // As linhas antigas saem por exclusão lógica: a role do runtime não apaga as tabelas com `versao` (MD 1.4) e os
  // `uq_*_sequencia`/`uq_parcelas_venda` não são parciais, então a mesma posição é reaproveitada (revive com os valores
  // novos, `on conflict do update`) e a que sobra fica excluída. A exclusão também sobe a versão da linha, e a versão
  // composta ({@link versaoRascunhoSql}) pega a remoção. Quem lê as linhas da venda filtra `excluido_em is null`.
  await tx.execute(sql`update itens_venda_complementos c set excluido_em = now() from itens_venda i
                        where i.id = c.item_venda_id and i.venda_id = ${vendaId} and c.excluido_em is null`);
  await tx.execute(sql`update parcelas_venda pa set excluido_em = now() from pagamentos_venda pg
                        where pg.id = pa.pagamento_venda_id and pg.venda_id = ${vendaId} and pa.excluido_em is null`);
  await tx.execute(
    sql`update itens_venda set excluido_em = now() where venda_id = ${vendaId} and excluido_em is null`,
  );
  await tx.execute(
    sql`update pagamentos_venda set excluido_em = now() where venda_id = ${vendaId} and excluido_em is null`,
  );

  const qtdParcelas = pagamentos.reduce((m, p) => Math.max(m, p.parcelas), 0);
  await tx
    .update(vendas)
    .set({
      clienteId: dados.clienteId,
      cpfCnpjNota: dados.cpfCnpjNota,
      nomeNota: dados.nomeNota,
      vendedorId: dados.vendedorId,
      // PDV 11.2 (F3-B18): o pagamento em parcelas põe o preço parcelado e grava `parcelado`.
      tipoPreco: resultado.parcelado ? 'parcelado' : dados.tipoPreco,
      qtdItens: calc.qtdItens,
      subtotalBruto: calc.subtotalBruto,
      descontoItens: calc.descontoItens,
      descontoTotal: calc.descontoTotal,
      descontoTotalPct: calc.descontoTotalPct,
      descontoTotalOrigem: calc.descontoTotalOrigem,
      acrescimoTotal: calc.acrescimoTotal,
      valorFrete: calc.valorFrete,
      total: calc.total,
      enderecoEntregaId: dados.enderecoEntregaId,
      enderecoEntrega: pessoas.enderecoEntrega,
      enderecoFaturamentoId: dados.enderecoFaturamentoId,
      ...colunasComplementos(dados.complementos),
      qtdParcelas: qtdParcelas > 0 ? qtdParcelas : null,
      atualizadoPorId: sessao.usuarioId,
    })
    .where(sql`id = ${vendaId}`);

  const porSequencia = new Map(calc.itens.map((i) => [i.sequencia, i]));
  const agora = new Date();
  for (const l of linhas) {
    const c = porSequencia.get(l.sequencia)!;
    const valores = {
      produtoId: l.produtoId,
      variacaoId: l.variacaoId,
      codigoBarrasId: l.codigoBarrasId,
      descricao: l.descricao,
      unidade: l.unidade,
      quantidade: l.quantidade,
      precoTabela: l.precoTabela,
      precoUnitario: l.precoUnitario,
      origemPreco: l.origemPreco,
      grupoPrecoQuantidadeId: l.grupoPrecoQuantidadeId,
      quantidadeReferenciaPreco: l.quantidadeReferencia,
      loteId: l.lote?.id ?? null,
      lote: l.lote?.texto ?? null,
      validadeLote: l.lote?.validade ?? null,
      valorBruto: c.valorBruto,
      descontoItem: c.descontoItem,
      descontoPromocao: c.descontoPromocao,
      descontoRateado: c.descontoRateado,
      acrescimoRateado: c.acrescimoRateado,
      freteRateado: c.freteRateado,
      valorLiquido: c.valorLiquido,
      kitGrupoId: l.kit?.grupoId ?? null,
      kitProdutoId: l.kit?.produtoId ?? null,
      kitDescricao: l.kit?.descricao ?? null,
      kitQuantidade: l.kit?.quantidade ?? null,
      kitPrecoUnitario: l.kit?.precoUnitario ?? null,
      kitComponenteId: l.kit?.componenteId ?? null,
      kitAlternativaId: l.kit?.alternativaId ?? null,
      kitAcrescimo: l.kit?.acrescimo ?? '0',
      itemOrcamentoId: l.itemOrcamentoId,
      vendedorId: dados.vendedorId,
      incluidoEm: agora,
      excluidoEm: null,
    };
    const [item] = await tx
      .insert(itensVenda)
      .values({ id: uuidv7(), vendaId, sequencia: l.sequencia, ...valores })
      .onConflictDoUpdate({ target: [itensVenda.vendaId, itensVenda.sequencia], set: valores })
      .returning({ id: itensVenda.id });
    if (l.complementos.length > 0)
      await tx.insert(itensVendaComplementos).values(
        // O id gerado aqui (uuidv7 monotônico) guarda a ordem do cadastro: o detalhe ordena por ele.
        l.complementos.map((o) => ({
          id: uuidv7(),
          itemVendaId: item!.id,
          complementoId: o.complementoId,
          grupoNome: o.grupoNome,
          descricao: o.descricao,
          quantidade: '1',
          precoAdicional: o.precoAdicional,
        })),
      );
  }
  for (const p of pagamentos) {
    const f = p.forma;
    const valores = {
      formaPagamentoId: f.id as string,
      descricaoForma: f.descricao as string,
      meioPagamentoFiscal: f.meio_pagamento_fiscal as string,
      tipoForma: f.tipo_forma as string,
      valor: p.valor,
      parcelas: p.parcelas,
      // O Finalizar (F3-B57) aprova; o rascunho só guarda a intenção.
      status: 'pendente',
      lancaQuitada: f.lanca_quitada === true,
      taxaPct: f.taxa_pct as string,
      // A forma que pede a pessoa (crediário, a prazo) leva o cliente da venda; a falta dele é conferida no Finalizar.
      pessoaId: f.exige_pessoa === true || f.a_prazo === true ? dados.clienteId : null,
      excluidoEm: null,
    };
    const [pagamento] = await tx
      .insert(pagamentosVenda)
      .values({ id: uuidv7(), vendaId, sequencia: p.sequencia, ...valores })
      .onConflictDoUpdate({ target: [pagamentosVenda.vendaId, pagamentosVenda.sequencia], set: valores })
      .returning({ id: pagamentosVenda.id });
    for (const v of p.vencimentos) {
      const parcela = { vencimento: v.vencimento, valor: v.valor, excluidoEm: null };
      await tx
        .insert(parcelasVenda)
        .values({ pagamentoVendaId: pagamento!.id, numero: v.numero, ...parcela })
        .onConflictDoUpdate({ target: [parcelasVenda.pagamentoVendaId, parcelasVenda.numero], set: parcela });
    }
  }
  return resultado;
}

/**
 * O resumo da auditoria do `POST` e do `PUT`, com o que o formulário informou (`formulario`): o desconto do cliente
 * ligado ou retirado, o desconto do operador e o acréscimo como digitados (R$ ou %). A venda grava só os totais (com
 * os dois descontos juntos, a soma; o acréscimo, em R$), e a tela precisa disso para reabrir o rascunho: o detalhe o lê
 * da última gravação ({@link formularioRascunhoGravado}), como a forma de devolução do cancelamento (F3-B11).
 */
export const resumoAuditoria = (r: Calculado, dados: ConteudoRascunho) => ({
  total: r.calc.total,
  qtd_itens: r.calc.qtdItens,
  desconto_total: r.calc.descontoTotal,
  linhas: r.linhas.length,
  pagamentos: r.pagamentos.length,
  formulario: {
    desconto_cliente: dados.descontoCliente,
    desconto_total: dados.descontoTotal,
    acrescimo_total: dados.acrescimoTotal,
  },
});

const informadoGravado = descontoInformadoSchema.nullable().catch(null);

/** O estado do formulário da última gravação do rascunho (a auditoria `criar`/`editar` com `formulario`); só lê. */
export async function formularioRascunhoGravado(
  db: DbEmpresa,
  vendaId: string,
): Promise<FormularioRascunhoVenda | null> {
  const { rows } = await db.execute<{ f: Record<string, unknown> | null }>(sql`
    select a.depois -> 'formulario' as f from auditoria a
     where a.entidade = 'vendas' and a.registro_id = ${vendaId} and a.acao in ('criar', 'editar')
       and a.depois ? 'formulario'
     order by a.ocorrido_em desc, a.id desc
     limit 1`);
  const f = rows[0]?.f;
  if (!f || typeof f !== 'object') return null;
  return {
    descontoCliente: f.desconto_cliente !== false,
    descontoTotal: informadoGravado.parse(f.desconto_total ?? null),
    acrescimoTotal: informadoGravado.parse(f.acrescimo_total ?? null),
  };
}

/**
 * `POST /vendas`: reserva o número (a trava do contador do caixa 0, F3-B12) e grava o rascunho. O contador fica com o
 * número usado (o "Nº da próxima venda" passa a ser o seguinte), e o `uq_vendas_numero` segura o resto. Na conversão do
 * orçamento (F3-B62, `conversao`), a venda nasce com o `orcamento_id`, o cálculo segue o orçamento, os complementos
 * ficam por escolher, e a auditoria `criar` guarda a escolha de preços (`depois.orcamento`, que o recálculo lê).
 */
export async function criarRascunhoErp(
  tx: DbEmpresa,
  ctx: ContextoRascunho,
  sessao: SessaoErp,
  dados: ConteudoRascunho & { lojaId: string },
  conversao: { orcamento: OrcamentoDaVenda } | null = null,
): Promise<{ vendaId: string; numeroExibicao: string }> {
  garantirLoja(sessao, dados.lojaId);
  const numeracao = await lerNumeracaoVendaErp(tx, dados.lojaId, true);
  const numero = numeracao.proximoNumero;
  const { rows } = await tx.execute<{ codigo: number }>(
    sql`select codigo from lojas where id = ${dados.lojaId}`,
  );
  const numeroExibicao = `L${String(rows[0]!.codigo).padStart(2, '0')}-C${String(numeracao.caixa.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`;
  await tx
    .update(numeracoes)
    .set({ ultimoNumero: numero })
    .where(sql`id = ${numeracao.numeracaoId}`);
  const vendaId = uuidv7();
  await tx.insert(vendas).values({
    id: vendaId,
    numero,
    numeroExibicao,
    lojaId: dados.lojaId,
    caixaId: numeracao.caixa.id,
    numeroCaixa: numeracao.caixa.numero,
    tipo: 'venda',
    canal: 'erp',
    status: 'rascunho',
    operadorId: sessao.usuarioId,
    orcamentoId: conversao?.orcamento.id ?? null,
    iniciadaEm: new Date(),
    criadoPorId: sessao.usuarioId,
    atualizadoPorId: sessao.usuarioId,
  });
  const r = await gravarConteudo(
    tx,
    vendaId,
    sessao,
    dados,
    conversao ? { orcamento: conversao.orcamento, complementosPendentes: true } : { orcamento: null },
  );
  const o = conversao?.orcamento;
  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'criar',
    entidade: 'vendas',
    registroId: vendaId,
    lojaId: dados.lojaId,
    localizacao: o ? `${LOCALIZACAO_ORCAMENTOS} › Converter` : LOCALIZACAO_VENDAS,
    descricao: o
      ? `Rascunho da venda ${numeroExibicao} criado do orçamento ${o.codigo}`
      : `Rascunho da venda ${numeroExibicao} criado`,
    depois: {
      numero_exibicao: numeroExibicao,
      numeracao_propria: numeracao.numeracaoPropria,
      ...resumoAuditoria(r, dados),
      ...(o ? { orcamento: { id: o.id, codigo: o.codigo, precos: o.precos } } : {}),
    },
  });
  return { vendaId, numeroExibicao };
}

/** A venda que o `PUT` e o `DELETE` do rascunho mexem: existe, está visível, é rascunho e o usuário pode. */
async function rascunhoParaAlterar(tx: DbEmpresa, sessao: SessaoErp, vendaId: string): Promise<VendaTravada> {
  const v = await travarVenda(tx, vendaId);
  if (!v || !(sessao.lojas === null || sessao.lojas.includes(v.lojaId)))
    throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (v.status !== 'rascunho' || v.canal !== 'erp')
    throw regra('Só o rascunho da venda do ERP se altera ou se exclui.');
  garantirDonoOuEditar(sessao, v.operadorId);
  return v;
}

/** `PUT /vendas/:id`: o rascunho inteiro, com a `versao` lida pela tela. */
export async function alterarRascunhoErp(
  tx: DbEmpresa,
  ctx: ContextoRascunho,
  sessao: SessaoErp,
  vendaId: string,
  dados: ConteudoRascunho & { versao: number },
): Promise<void> {
  const v = await rascunhoParaAlterar(tx, sessao, vendaId);
  if (v.versao !== dados.versao) await conflitoVersao(tx, v);
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select total::text as total, qtd_itens from vendas where id = ${vendaId}`);
  const r = await gravarConteudo(tx, vendaId, sessao, dados);
  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'editar',
    entidade: 'vendas',
    registroId: vendaId,
    lojaId: v.lojaId,
    localizacao: LOCALIZACAO_VENDAS,
    descricao: `Rascunho da venda ${v.numeroExibicao} alterado`,
    antes: { total: rows[0]!.total, qtd_itens: rows[0]!.qtd_itens },
    depois: resumoAuditoria(r, dados),
  });
}

/**
 * `DELETE /vendas/:id`: exclusão lógica do rascunho; o número não volta ao contador. O rascunho convertido de um
 * orçamento (F3-B62; D257) devolve o orçamento na mesma transação ({@link devolverOrcamentoDoRascunho}): volta a
 * `aberto`, ou continua Convertido na venda do caixa que também o converteu.
 */
export async function excluirRascunhoErp(
  tx: DbEmpresa,
  ctx: ContextoRascunho,
  sessao: SessaoErp,
  vendaId: string,
): Promise<void> {
  const v = await rascunhoParaAlterar(tx, sessao, vendaId);
  await tx
    .update(vendas)
    .set({ excluidoEm: new Date(), atualizadoPorId: sessao.usuarioId })
    .where(sql`id = ${vendaId}`);
  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'excluir',
    entidade: 'vendas',
    registroId: vendaId,
    lojaId: v.lojaId,
    localizacao: LOCALIZACAO_VENDAS,
    descricao: `Rascunho da venda ${v.numeroExibicao} excluído`,
  });
  await devolverOrcamentoDoRascunho(tx, ctx, sessao, v);
}

/**
 * `PUT /vendas/:id/complementos` (D247): a aba Complementos no rascunho e na venda do ERP finalizada; a do caixa e a
 * cancelada não mudam (o `fn_vendas_complementos_erp` da 0035 é a defesa do banco). O valor do frete não está aqui.
 */
export async function alterarComplementosVendaErp(
  tx: DbEmpresa,
  ctx: ContextoRascunho,
  sessao: SessaoErp,
  vendaId: string,
  dados: ComplementosVenda & { versao: number },
): Promise<void> {
  const v = await travarVenda(tx, vendaId);
  if (!v || !(sessao.lojas === null || sessao.lojas.includes(v.lojaId)))
    throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (v.canal !== 'erp' || !['rascunho', 'finalizada'].includes(v.status))
    throw regra(
      'Os complementos só mudam na venda do ERP em rascunho ou finalizada (não na do caixa nem na cancelada).',
    );
  garantirDonoOuEditar(sessao, v.operadorId);
  if (v.versao !== dados.versao) await conflitoVersao(tx, v);
  if (dados.transportadoraId) await conferirTransportadora(tx, dados.transportadoraId);
  const depois = colunasComplementos(dados);
  await tx
    .update(vendas)
    .set({ ...depois, atualizadoPorId: sessao.usuarioId })
    .where(sql`id = ${vendaId}`);
  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'editar',
    entidade: 'vendas',
    registroId: vendaId,
    lojaId: v.lojaId,
    localizacao: LOCALIZACAO_VENDAS,
    descricao: `Complementos da venda ${v.numeroExibicao} alterados`,
    antes: v.complementos,
    depois: {
      data_entrega: depois.dataEntrega,
      observacao: depois.observacao,
      observacao_nfe: depois.observacaoNfe,
      frete_modalidade: depois.freteModalidade,
      frete_tipo: depois.freteTipo,
      transportadora_id: depois.transportadoraId,
      volumes: depois.volumes,
    },
  });
}

/** Lê os volumes gravados (`vendas.volumes`, snake_case) no formato do contrato. */
export function volumesDoBanco(v: unknown): ComplementosVenda['volumes'] {
  if (!Array.isArray(v)) return [];
  return v.map((x: Record<string, unknown>) => ({
    quantidade: (x.quantidade as number | null) ?? null,
    especie: (x.especie as string | null) ?? null,
    marca: (x.marca as string | null) ?? null,
    numeracao: (x.numeracao as string | null) ?? null,
    pesoLiquido: (x.peso_liquido as string | null) ?? null,
    pesoBruto: (x.peso_bruto as string | null) ?? null,
  }));
}
