/**
 * Handlers dos `orcamento.*` (SYNC 9.19; PDV 24; F3-B60; README da API › decisão 289):
 *
 * - `orcamento.criado_no_caixa` v1: o orçamento que o caixa online salvou ("Salvar como orçamento" no F9), com os itens.
 *   Grava `origem = 'pdv'` e o terminal do evento; devolve `{codigo}` (o caixa imprime o "ORC" com ele). A pessoa e o
 *   vendedor têm FK, então são conferidos **antes** do insert (padrões da Fase 3: nunca recusar o fato do caixa por um
 *   cadastro): a pessoa mesclada vira a do alias, a que não existe vira nula com `ORCAMENTO_PESSOA_INEXISTENTE` (o `nome`
 *   fica), e o vendedor que não vale vira nulo com `VENDA_VENDEDOR_INVALIDO`. O produto que a nuvem não tem bate na FK
 *   (`REFERENCIA_INEXISTENTE`): o caixa só orça o que veio do espelho. Depende da pessoa local (o `pessoa.criada_no_caixa`
 *   do mesmo caixa em `erro` ou `retido` retém o orçamento, SYNC 8.5);
 * - `orcamento.convertido` v1: a venda que importou o orçamento (no mesmo lote local do `venda.finalizada`). Grava
 *   `venda_id` e `convertido_em`, muda o status para `convertido` e limpa a reserva. A mesma venda de novo não tem
 *   efeito; outra venda (a conversão offline em dois caixas, PDV 24.3) aplica mantendo a primeira e abre o
 *   `ORCAMENTO_CONVERTIDO_DUAS_VEZES` (crítico, no painel do Dashboard); o orçamento cancelado ou excluído no ERP
 *   aplica com `ORCAMENTO_CANCELADO_CONVERTIDO` (a venda é um fato consumado; `dados.cancelado`/`dados.excluido`). A
 *   venda tem de ser da loja e ter importado este orçamento (`vendas.orcamento_id`; outro é `PAYLOAD_INVALIDO`).
 *
 * Os dois são anunciados em `versoes_schema` na v1 desde o F3-B65 (release R5, PDV 0.16.0; antes, `anunciada: false`): o
 * caixa instalado antes dela (0.13.0 a 0.15.0) nunca os grava, e só o 0.16.0 abre o F9 com o `orcamento.criado_no_caixa`
 * anunciado (`RecursoNuvem.OrcamentoR5`).
 */
import {
  ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO,
  ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES,
  ALERTA_ORCAMENTO_PESSOA_INEXISTENTE,
  payloadOrcamentoConvertidoSchema,
  payloadOrcamentoCriadoNoCaixaSchema,
  type PayloadOrcamentoConvertido,
  type PayloadOrcamentoCriadoNoCaixa,
} from '@genesis/shared';
import { eq, sql } from 'drizzle-orm';
import { itensOrcamento, orcamentos } from '../../database/empresa/schema/index.js';
import { ErroRegraEvento } from '../erros.js';
import {
  agregadoDivergente,
  colunasDivergentes,
  conferirEscopoLinha,
  gravarAlerta,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
  type DependenciaEvento,
} from './comum.js';
import {
  ALERTA_VENDA_VENDEDOR_INVALIDO,
  resolverAliases,
  resolverPessoa,
  vendedoresValidos,
} from './vendas.js';

const minusculo = (v: string) => v.toLowerCase();
const caixa2 = (n: number) => String(n).padStart(2, '0');
const codigoOrc = (codigo: number) => `ORC${String(codigo).padStart(5, '0')}`;

/** A localização das auditorias de origem PDV do orçamento (REL-B9). */
const LOCALIZACAO_ORCAMENTO_CAIXA = 'PDV › Orçamento';

/** Agregado `orcamento` (SYNC 8.5): o `orcamento.convertido` e o `venda.finalizada` que importou o orçamento dependem dele. */
export const dependenciaOrcamento = (id: string): DependenciaEvento => ({
  agregado_tipo: 'orcamento',
  agregado_id: id,
});

// ---------------------------------------------------------------------------------------------------------------
// orcamento.criado_no_caixa

/** O que o `preparar` leu sem trava: a pessoa e o vendedor que a linha grava, o autor e o que foi anulado. */
interface OrcamentoConferido {
  pessoaId: string | null;
  /** A pessoa citada que a nuvem não tem (nem por alias): anulada, com o alerta. */
  pessoaInexistente: string | null;
  vendedorId: string | null;
  /** O vendedor citado que não vale (inexistente, excluído ou não vendedor): anulado, com o alerta. */
  vendedorInvalido: string | null;
  /** Quem salvou, se existe em `usuarios` (as colunas de autoria têm FK): o operador do envelope. */
  autorId: string | null;
}

async function prepararCriado(
  ctx: ContextoHandler,
  p: PayloadOrcamentoCriadoNoCaixa,
): Promise<OrcamentoConferido> {
  const { tx, terminal, evento } = ctx;
  const o = p.orcamentos;
  conferirEscopoLinha(
    { loja_id: minusculo(o.loja_id), terminal_id: minusculo(o.origem_terminal_id) },
    terminal,
    'orcamentos',
  );
  // A pessoa: o alias (mesclada no ERP) vira a definitiva; a que a nuvem nunca recebeu vira nula (a FK recusaria).
  const pessoas = await resolverAliases(tx, o.pessoa_id ? [o.pessoa_id] : []);
  let pessoaId = resolverPessoa({ pessoas }, o.pessoa_id);
  let pessoaInexistente: string | null = null;
  if (pessoaId) {
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id::text from pessoas where id = ${pessoaId}`,
    );
    if (!rows.length) {
      pessoaInexistente = pessoaId;
      pessoaId = null;
    }
  }
  const vendedor = o.vendedor_id ? minusculo(o.vendedor_id) : null;
  const vendedores = await vendedoresValidos(tx, vendedor ? [vendedor] : []);
  const vendedorValido = vendedor && vendedores.has(vendedor) ? vendedor : null;
  let autorId: string | null = null;
  if (evento.usuario_id) {
    const { rows } = await tx.execute<{ id: string }>(
      sql`select id::text from usuarios where id = ${minusculo(evento.usuario_id)}`,
    );
    autorId = rows[0]?.id ?? null;
  }
  return {
    pessoaId,
    pessoaInexistente,
    vendedorId: vendedorValido,
    vendedorInvalido: vendedor && !vendedorValido ? vendedor : null,
    autorId,
  };
}

/** As colunas que o handler grava no cabeçalho (as mesmas na conferência do agregado que já existe, 8.4). */
function linhaOrcamento(ctx: ContextoHandler, p: PayloadOrcamentoCriadoNoCaixa, prep: OrcamentoConferido) {
  const o = p.orcamentos;
  return {
    id: minusculo(o.id),
    lojaId: ctx.terminal.lojaId,
    pessoaId: prep.pessoaId,
    nome: o.nome,
    email: o.email,
    telefone: o.telefone,
    data: o.data,
    diasValidade: o.dias_validade,
    ativo: o.ativo,
    status: 'aberto' as const,
    vendedorId: prep.vendedorId,
    descontoTipo: o.desconto_tipo,
    descontoValor: o.desconto_valor,
    descontoPct: o.desconto_pct,
    subtotalBruto: o.subtotal_bruto,
    total: o.total,
    condicoesPagamento: o.condicoes_pagamento,
    observacoes: o.observacoes,
    origem: 'pdv' as const,
    origemTerminalId: ctx.terminal.terminalId,
  };
}

const linhaItem = (i: PayloadOrcamentoCriadoNoCaixa['itens_orcamento'][number]) => ({
  id: minusculo(i.id),
  orcamentoId: minusculo(i.orcamento_id),
  sequencia: i.sequencia,
  produtoId: minusculo(i.produto_id),
  variacaoId: i.variacao_id ? minusculo(i.variacao_id) : null,
  descricao: i.descricao,
  unidade: i.unidade,
  quantidade: i.quantidade,
  precoUnitario: i.preco_unitario,
  descontoItem: i.desconto_item,
  valorTotal: i.valor_total,
  observacao: i.observacao,
});

/**
 * O orçamento que já existe com o mesmo id (SYNC 8.4): o conteúdo que o caixa mandou é o mesmo → `ja_existia`; senão
 * `AGREGADO_DIVERGENTE`. Fora da comparação ficam o que a nuvem e o ERP mudam depois (o status, a conversão, a reserva,
 * a resposta do cliente e `ativo`) e o que o handler decide (a pessoa e o vendedor, que o cadastro pode ter mudado
 * entre o push e o Reprocessar).
 */
async function conferirOrcamentoGravado(
  ctx: ContextoHandler,
  p: PayloadOrcamentoCriadoNoCaixa,
  prep: OrcamentoConferido,
  gravado: typeof orcamentos.$inferSelect,
): Promise<void> {
  const { tx } = ctx;
  const id = minusculo(p.orcamentos.id);
  const cabecalho = colunasDivergentes(gravado, linhaOrcamento(ctx, p, prep), [
    'status',
    'ativo',
    'pessoaId',
    'vendedorId',
  ]);
  if (cabecalho.length) throw agregadoDivergente('orcamentos', id, cabecalho);
  const itens = await tx.select().from(itensOrcamento).where(eq(itensOrcamento.orcamentoId, id));
  const porId = new Map(itens.map((i) => [i.id, i]));
  const divergentes =
    itens.length !== p.itens_orcamento.length
      ? ['quantidade_de_itens']
      : p.itens_orcamento.flatMap((i) => {
          const g = porId.get(minusculo(i.id));
          if (!g) return ['id'];
          return colunasDivergentes(g, linhaItem(i));
        });
  if (divergentes.length) throw agregadoDivergente('itens_orcamento', id, [...new Set(divergentes)]);
}

async function aplicarCriado(
  ctx: ContextoHandler,
  p: PayloadOrcamentoCriadoNoCaixa,
  prep: OrcamentoConferido,
) {
  const { tx, terminal } = ctx;
  const o = p.orcamentos;
  const id = minusculo(o.id);
  const [gravado] = await tx.select().from(orcamentos).where(eq(orcamentos.id, id));
  if (gravado) {
    await conferirOrcamentoGravado(ctx, p, prep, gravado);
    return { orcamento_id: id, codigo: gravado.codigo, ja_existia: true };
  }
  const autoria = { criadoPorId: prep.autorId, atualizadoPorId: prep.autorId };
  const [novo] = await tx
    .insert(orcamentos)
    .values({ ...linhaOrcamento(ctx, p, prep), ...autoria })
    .returning({ codigo: orcamentos.codigo });
  const codigo = novo!.codigo;
  await tx.insert(itensOrcamento).values(p.itens_orcamento.map(linhaItem));

  const caixa = caixa2(terminal.numeroCaixa);
  const alertasGerados: string[] = [];
  if (prep.pessoaInexistente) {
    const alerta = await gravarAlerta(tx, {
      tipo: ALERTA_ORCAMENTO_PESSOA_INEXISTENTE,
      severidade: 'aviso',
      titulo: `Orçamento ${codigoOrc(codigo)} do caixa ${caixa} com um cliente que a nuvem não conhece`,
      mensagem:
        `O caixa ${caixa} salvou o orçamento para um cliente que não existe no ERP. O orçamento foi gravado sem o ` +
        `vínculo com o cadastro, só com o nome "${o.nome}". Confira o cadastro e a sincronização do terminal.`,
      lojaId: terminal.lojaId,
      entidade: 'orcamentos',
      registroId: id,
      dados: { orcamento_id: id, codigo, pessoa_id: prep.pessoaInexistente },
      chaveDeduplicacao: `${ALERTA_ORCAMENTO_PESSOA_INEXISTENTE.toLowerCase()}:${id}`,
    });
    if (alerta) alertasGerados.push(ALERTA_ORCAMENTO_PESSOA_INEXISTENTE);
  }
  if (prep.vendedorInvalido) {
    // O mesmo tipo da venda (F3-B28), deduplicado pelo vendedor: um aviso por vendedor que não vale.
    const alerta = await gravarAlerta(tx, {
      tipo: ALERTA_VENDA_VENDEDOR_INVALIDO,
      severidade: 'aviso',
      titulo: `Orçamento ${codigoOrc(codigo)} com um vendedor que não vale`,
      mensagem:
        `O caixa ${caixa} salvou um orçamento com um vendedor que não existe no ERP, foi excluído ou não é mais ` +
        'vendedor. O orçamento foi gravado sem o vendedor. Confira o cadastro do usuário ("É vendedor") e a ' +
        'sincronização do terminal.',
      lojaId: terminal.lojaId,
      entidade: 'orcamentos',
      registroId: id,
      dados: { vendedor_id: prep.vendedorInvalido, orcamento_id: id, codigo },
      chaveDeduplicacao: `${ALERTA_VENDA_VENDEDOR_INVALIDO.toLowerCase()}:${prep.vendedorInvalido}`,
    });
    if (alerta) alertasGerados.push(ALERTA_VENDA_VENDEDOR_INVALIDO);
  }

  await registrarAuditoriaPdv(ctx, {
    entidade: 'orcamentos',
    registroId: id,
    acao: 'criar',
    localizacao: LOCALIZACAO_ORCAMENTO_CAIXA,
    descricao: `Orçamento ${codigoOrc(codigo)} salvo no caixa ${caixa} para ${o.nome}: R$ ${o.total}`,
    depois: {
      codigo,
      nome: o.nome,
      pessoa_id: prep.pessoaId,
      vendedor_id: prep.vendedorId,
      total: o.total,
      itens: p.itens_orcamento.length,
      dias_validade: o.dias_validade,
    },
  });
  return {
    orcamento_id: id,
    codigo,
    ...(alertasGerados.length ? { alertas: alertasGerados } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// orcamento.convertido

interface OrcamentoTravado extends Record<string, unknown> {
  id: string;
  codigo: number;
  loja_id: string;
  status: string;
  venda_id: string | null;
  convertido_em: Date | null;
  reservado_terminal_id: string | null;
  excluido: boolean;
}

interface VendaDaConversao extends Record<string, unknown> {
  id: string;
  numero_exibicao: string;
  loja_id: string;
  orcamento_id: string | null;
}

/**
 * Só lê: a venda da conversão tem de existir na nuvem (a FK `fk_orcamentos_venda_id` recusaria), ser da loja do
 * terminal e ter importado **este** orçamento (`vendas.orcamento_id`). O caixa grava a conversão na mesma transação
 * local da venda (SYNC 9.19), então a venda legítima sempre traz o mesmo `orcamento_id`; outro (ou nenhum) é defeito do
 * caixa, e aplicar ligaria o orçamento a uma venda qualquer da loja (soltando a reserva de outro caixa e, na conversão
 * verdadeira, abrindo um `ORCAMENTO_CONVERTIDO_DUAS_VEZES` falso).
 */
async function prepararConvertido(
  ctx: ContextoHandler,
  p: PayloadOrcamentoConvertido,
): Promise<VendaDaConversao> {
  const vendaId = minusculo(p.venda_id);
  const { rows } = await ctx.tx.execute<VendaDaConversao>(sql`
    select id::text, numero_exibicao, loja_id::text, orcamento_id::text from vendas where id = ${vendaId}`);
  const venda = rows[0];
  if (!venda) {
    throw new ErroRegraEvento(
      'REFERENCIA_INEXISTENTE',
      'Venda da conversão do orçamento nunca recebida pela nuvem.',
      {
        tabela: 'vendas',
        venda_id: vendaId,
      },
    );
  }
  if (venda.loja_id !== ctx.terminal.lojaId) {
    throw new ErroRegraEvento('ESCOPO_INVALIDO', 'Venda da conversão do orçamento de outra loja.', {
      tabela: 'vendas',
      colunas: ['loja_id'],
    });
  }
  if (venda.orcamento_id !== minusculo(p.orcamento_id)) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Venda da conversão não importou este orçamento.', {
      tabela: 'vendas',
      colunas: ['orcamento_id'],
      venda_id: vendaId,
    });
  }
  return venda;
}

async function aplicarConvertido(
  ctx: ContextoHandler,
  p: PayloadOrcamentoConvertido,
  venda: VendaDaConversao,
) {
  const { c, tx, terminal } = ctx;
  const id = minusculo(p.orcamento_id);
  // A linha do orçamento presa até o fim (a reserva online e o ERP esperam a conversão).
  const { rows } = await c.query<OrcamentoTravado>(
    `select id::text, codigo, loja_id::text, status, venda_id::text, convertido_em, reservado_terminal_id::text,
            excluido_em is not null as excluido
       from orcamentos where id = $1 for update`,
    [id],
  );
  const o = rows[0];
  if (!o) {
    throw new ErroRegraEvento('REFERENCIA_INEXISTENTE', 'Orçamento convertido nunca recebido pela nuvem.', {
      tabela: 'orcamentos',
      orcamento_id: id,
    });
  }
  if (o.loja_id !== terminal.lojaId) {
    throw new ErroRegraEvento('ESCOPO_INVALIDO', 'Orçamento convertido de outra loja.', {
      tabela: 'orcamentos',
      colunas: ['loja_id'],
    });
  }
  const caixa = caixa2(terminal.numeroCaixa);
  const orc = codigoOrc(o.codigo);
  // Idempotência pela venda: a mesma conversão de novo (outro evento, o Reprocessar) não tem efeito.
  if (o.venda_id === venda.id) {
    return { orcamento_id: id, venda_id: venda.id, ja_existia: true };
  }

  if (o.venda_id) {
    // PDV 24.3: a conversão offline em dois caixas (ou o caixa sem a reserva). A primeira fica; a segunda venda entra na
    // auditoria do orçamento e no alerta, e o ERP decide (cancelar uma das vendas, se for o caso).
    await tx.execute(sql`
      update orcamentos set reservado_terminal_id = null, reservado_ate = null
       where id = ${id} and reservado_terminal_id is not null`);
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES,
      severidade: 'critico',
      titulo:
        `Orçamento ${orc} convertido em duas vendas (a segunda, ${venda.numero_exibicao}, no caixa ${caixa})`.slice(
          0,
          150,
        ),
      mensagem:
        `O orçamento ${orc} já tinha sido convertido em outra venda e o caixa ${caixa} o converteu de novo na venda ` +
        `${venda.numero_exibicao} (os dois caixas estavam sem internet, ou um deles importou o orçamento sem a ` +
        'reserva). As duas vendas foram aceitas e o orçamento continua ligado à primeira. Confira se o cliente levou a ' +
        'mercadoria duas vezes e, se não levou, cancele a venda que sobrou.',
      lojaId: terminal.lojaId,
      entidade: 'vendas',
      registroId: venda.id,
      dados: {
        orcamento_id: id,
        codigo: o.codigo,
        venda_id: venda.id,
        venda_original_id: o.venda_id,
        numero_exibicao: venda.numero_exibicao,
      },
      chaveDeduplicacao: `${ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES.toLowerCase()}:${id}:${venda.id}`,
    });
    await registrarAuditoriaPdv(ctx, {
      entidade: 'orcamentos',
      registroId: id,
      acao: 'converter',
      localizacao: LOCALIZACAO_ORCAMENTO_CAIXA,
      descricao:
        `Orçamento ${orc} convertido de novo no caixa ${caixa} (venda ${venda.numero_exibicao}); continua ligado à ` +
        'primeira venda',
      antes: { venda_id: o.venda_id },
      depois: { venda_id: o.venda_id, segunda_venda_id: venda.id, convertido_em: p.convertido_em },
    });
    return {
      orcamento_id: id,
      venda_id: o.venda_id,
      convertido_duas_vezes: true,
      ...(novo ? { alertas: [ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES] } : {}),
    };
  }

  const cancelado = o.status === 'cancelado';
  // Excluído no ERP (F3-B61, exclusão lógica: o status continua o de antes) depois de o caixa importar: o mesmo aviso do
  // cancelado, com `dados.excluido`. A linha fica excluída (some das listagens) e convertida; o aviso no detalhe da
  // venda é o rastro.
  const excluido = o.excluido;
  const situacao = [cancelado ? 'cancelado' : null, excluido ? 'excluído' : null].filter(Boolean).join(' e ');
  await tx
    .update(orcamentos)
    .set({
      status: 'convertido',
      vendaId: venda.id,
      convertidoEm: new Date(p.convertido_em),
      reservadoTerminalId: null,
      reservadoAte: null,
    })
    .where(eq(orcamentos.id, id));
  const alertasGerados: string[] = [];
  if (situacao) {
    // Cancelado ou excluído no ERP depois de o caixa importar (offline, ou antes da reserva): a venda é um fato consumado.
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO,
      severidade: 'aviso',
      titulo:
        `Orçamento ${orc} ${situacao} foi convertido na venda ${venda.numero_exibicao} do caixa ${caixa}`.slice(
          0,
          150,
        ),
      mensagem:
        `O orçamento ${orc} estava ${situacao} no ERP, mas o caixa ${caixa} já o tinha importado e fez a venda ` +
        `${venda.numero_exibicao}. A venda foi aceita e o orçamento passou a convertido` +
        (excluido ? ' (continua excluído, fora das listagens)' : '') +
        '. Confira a venda.',
      lojaId: terminal.lojaId,
      entidade: 'vendas',
      registroId: venda.id,
      dados: {
        orcamento_id: id,
        codigo: o.codigo,
        venda_id: venda.id,
        numero_exibicao: venda.numero_exibicao,
        cancelado,
        excluido,
      },
      chaveDeduplicacao: `${ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO.toLowerCase()}:${id}`,
    });
    if (novo) alertasGerados.push(ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO);
  }
  await registrarAuditoriaPdv(ctx, {
    entidade: 'orcamentos',
    registroId: id,
    acao: 'converter',
    localizacao: LOCALIZACAO_ORCAMENTO_CAIXA,
    descricao:
      `Orçamento ${orc} convertido na venda ${venda.numero_exibicao} do caixa ${caixa}` +
      (situacao ? ` (estava ${situacao} no ERP)` : ''),
    antes: {
      status: o.status,
      reservado_terminal_id: o.reservado_terminal_id,
      ...(excluido ? { excluido } : {}),
    },
    depois: { status: 'convertido', venda_id: venda.id, convertido_em: p.convertido_em },
    ocorridoEm: new Date(p.convertido_em),
  });
  return {
    orcamento_id: id,
    venda_id: venda.id,
    ...(alertasGerados.length ? { alertas: alertasGerados } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Catálogo

export const HANDLERS_ORCAMENTO: CatalogoHandlers = {
  'orcamento.criado_no_caixa': {
    /** v1 (F3-B60): anunciada desde o F3-B65 (release R5, PDV 0.16.0). */
    1: {
      schema: payloadOrcamentoCriadoNoCaixaSchema,
      entidades: (p) => [
        { tipo: 'orcamento', id: minusculo((p as PayloadOrcamentoCriadoNoCaixa).orcamentos.id) },
      ],
      async dependencias(_ctx, p: PayloadOrcamentoCriadoNoCaixa): Promise<DependenciaEvento[]> {
        const pessoa = p.orcamentos.pessoa_id;
        return pessoa ? [{ agregado_tipo: 'pessoa', agregado_id: pessoa }] : [];
      },
      preparar: prepararCriado,
      aplicar: aplicarCriado,
    },
  },
  'orcamento.convertido': {
    /** v1 (F3-B60): anunciada desde o F3-B65 (release R5, PDV 0.16.0), junto com o `orcamento.criado_no_caixa`. */
    1: {
      schema: payloadOrcamentoConvertidoSchema,
      async dependencias(_ctx, p: PayloadOrcamentoConvertido): Promise<DependenciaEvento[]> {
        return [dependenciaOrcamento(p.orcamento_id), { agregado_tipo: 'venda', agregado_id: p.venda_id }];
      },
      preparar: prepararConvertido,
      aplicar: aplicarConvertido,
    },
  },
};
