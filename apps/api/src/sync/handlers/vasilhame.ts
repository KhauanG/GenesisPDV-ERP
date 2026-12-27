/**
 * Handler do `vasilhame.movimentado` (SYNC 9.26, 10.1; MD 3.12.6; bloco C7 da 1C): a devolução **avulsa** de cascos
 * vazios, sem compra (PDV 10.12, `F11` › `V`). Na Fase 1 só existe o destino `entrada` (T2; dono, O14): grava
 * `movimentos_vasilhame` e dá entrada dos vazios como `VASILHAME_DEVOLVIDO` no tipo `vasilhame_vazio` do estoque do
 * contexto (ou do da loja, com `ESTOQUE_CONTEXTO_INVALIDO`, como a venda), com `documento_tipo = 'vasilhame'` e o
 * próprio movimento como documento e item (`documento_id = documento_item_id = movimentos_vasilhame.id`: o documento
 * tem uma linha só, e o índice de idempotência fica coberto sem id derivado). A entrada não traz custo novo: entra ao
 * custo médio da linha (ou ao de referência do casco), como os vazios trazidos na venda. Casco que não controla estoque
 * grava o movimento sem estoque. Entrada anterior a um "Definir" ganha a compensação (15.3). Produto que não é casco
 * (`tipo` diferente de `vasilhame`, MD 3.12.6) → `PAYLOAD_INVALIDO`.
 *
 * v2 (F3-B39; SYNC 17.5; anunciada em `versoes_schema` desde o F3-B53, release R4): o contrato com os três destinos. A `baixa_comodato`
 * (cliente identificado, `pessoa_id` obrigatório, o alias resolvido) dá a mesma entrada dos vazios e abate o saldo de
 * comodato do cliente com um lançamento `baixa` (−) em `movimentos_comodato` (`documento_tipo = 'vasilhame'`, o
 * movimento como documento), **comutativo**: aplica inteira mesmo acima do saldo da nuvem (a baixa que chega antes do
 * empréstimo de outro caixa deixa o saldo negativo por um tempo, com o `VASILHAME_COMODATO_NEGATIVO`, que se fecha
 * sozinho; D202), também do casco que não controla estoque. O `vale` (F3-B49; D86; PDV 10.12) dá a mesma entrada dos
 * vazios e grava **dentro** do evento o vale-compra do crédito dos cascos (`valeDoVasilhameSchema`: o vale `manual` sem
 * origem e a emissão do valor original) pela mesma função do `vale.emitido` (`gravarValeEmitido`: o código do terminal,
 * a conferência, o `VALE_CODIGO_DUPLICADO` com "Aplicar com novo código", as utilizações que chegaram antes e a
 * numeração `vale`), com `movimentos_vasilhame.vale_id` apontando para ele; o cliente do vale é o da devolução. A v1
 * continua aceitando só a `entrada`: a `baixa_comodato` e o `vale` nela são `PAYLOAD_INVALIDO` (erro permanente,
 * também no Reprocessar, pela `versaoOrigem`). Reenvio igual → `ja_existia` (o vale também: nunca dois); outro conteúdo
 * para o mesmo id, ou um movimento novo sobre um vale já gravado → `AGREGADO_DIVERGENTE`.
 */
import {
  decTexto,
  payloadVasilhameMovimentadoSchema,
  payloadVasilhameMovimentadoV2Schema,
  valeDoVasilhameSchema,
  type PayloadVasilhameMovimentado,
  type PayloadVasilhameMovimentadoV2,
  type ValeDoVasilhame,
} from '@genesis/shared';
import { eq } from 'drizzle-orm';
import { lancarComodato } from '../../estoques/comodato.js';
import { compensarDefinir } from '../../estoques/compensacao.js';
import { lancarDocumento, lerCadastrosEstoque, type CadastrosEstoque } from '../../estoques/movimentos.js';
import { movimentosVasilhame, vales } from '../../database/empresa/schema/index.js';
import { ErroRegraEvento } from '../erros.js';
import {
  agregadoDivergente,
  colunasDivergentes,
  conferirEscopoLinha,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
  type DependenciaEvento,
} from './comum.js';
import { conferirValeEmitido, gravarValeEmitido, type ValeConferido } from './vales.js';
import {
  ALERTA_ESTOQUE_CONTEXTO_INVALIDO,
  alertarEstoqueContexto,
  conferirCascos,
  conferirSessaoDoDocumento,
  escolherEstoque,
  estoqueDoContexto,
  resolverAliases,
  resolverPessoa,
  type EstoqueEscolhido,
} from './vendas.js';

/**
 * Destinos aplicados por versão de origem: a v1 só a `entrada` (T2); a v2 também a `baixa_comodato` (F3-B39) e o `vale`
 * (F3-B49).
 */
const DESTINOS_ACEITOS: Readonly<Record<number, readonly string[]>> = {
  1: ['entrada'],
  2: ['entrada', 'baixa_comodato', 'vale'],
};

/** Colunas que só o cancelamento da devolução muda (sem evento na 1C): fora do reenvio. */
const COLUNAS_CANCELAMENTO_VASILHAME = ['cancelado', 'canceladoEm', 'canceladoPorId', 'motivoCancelamento'];

const minusculo = (v: string) => v.toLowerCase();
const reais = (v: string) =>
  `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface DevolucaoPreparada {
  cadastros: CadastrosEstoque;
  estoque: EstoqueEscolhido;
  pessoaId: string | null;
  /** O crédito dos cascos em vale (destino `vale`): as linhas conferidas e o que só lê do vale. */
  vale: { linhas: ValeDoVasilhame; conferido: ValeConferido } | null;
}

/**
 * O vale do destino `vale` (F3-B49): o conteúdo das linhas (`valeDoVasilhameSchema`), o cliente igual ao da devolução e
 * o escopo (o terminal dos movimentos; a loja, o terminal e o código do vale em `conferirValeEmitido`). Só lê.
 */
async function conferirValeDaDevolucao(
  ctx: ContextoHandler,
  p: PayloadVasilhameMovimentado,
): Promise<{ linhas: ValeDoVasilhame; conferido: ValeConferido }> {
  const m = p.movimentos_vasilhame;
  const lido = valeDoVasilhameSchema.safeParse({ vales: p.vales, movimentos_vale: p.movimentos_vale });
  if (!lido.success) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Vale do crédito dos cascos fora do contrato.', {
      problemas: lido.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    });
  }
  const v = lido.data.vales[0]!;
  if ((v.pessoa_id ? minusculo(v.pessoa_id) : null) !== (m.pessoa_id ? minusculo(m.pessoa_id) : null)) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'O cliente do vale é o da devolução de cascos.', {
      vale_id: minusculo(v.id),
    });
  }
  for (const mv of lido.data.movimentos_vale) {
    conferirEscopoLinha({ terminal_id: mv.terminal_id ?? undefined }, ctx.terminal, 'movimentos_vale');
  }
  return { linhas: lido.data, conferido: await conferirValeEmitido(ctx, v) };
}

/**
 * Só lendo, antes da trava 7300001 (T21): escopo, destino, sessão, pessoa (aliases), o casco (existe e é do tipo
 * `vasilhame`) e o estoque.
 */
async function prepararDevolucao(
  ctx: ContextoHandler,
  p: PayloadVasilhameMovimentado,
): Promise<DevolucaoPreparada> {
  const { tx, terminal } = ctx;
  const m = p.movimentos_vasilhame;
  conferirEscopoLinha(m, terminal, 'movimentos_vasilhame');
  const aceitos = DESTINOS_ACEITOS[ctx.versaoOrigem] ?? DESTINOS_ACEITOS[2]!;
  // O vale só no destino `vale` (a v2 já recusa no schema; a v1, que deixa as listas livres, aqui).
  const valeFora = m.destino !== 'vale' && (p.vales.length > 0 || p.movimentos_vale.length > 0);
  if (!aceitos.includes(m.destino) || valeFora) {
    throw new ErroRegraEvento(
      'PAYLOAD_INVALIDO',
      m.destino === 'baixa_comodato'
        ? 'Baixa de comodato só é aceita no vasilhame.movimentado v2.'
        : m.destino === 'vale'
          ? 'Crédito dos cascos em vale só é aceito no vasilhame.movimentado v2.'
          : `Devolução de cascos com destino ${m.destino} ainda não é aceita.`,
      { destino: m.destino, versao_origem: ctx.versaoOrigem },
    );
  }
  await conferirSessaoDoDocumento(ctx, m.sessao_caixa_id, 'da devolução de cascos');
  const vale = m.destino === 'vale' ? await conferirValeDaDevolucao(ctx, p) : null;
  const pessoas = await resolverAliases(tx, m.pessoa_id ? [m.pessoa_id] : []);
  const contexto = estoqueDoContexto(ctx);
  const casco = minusculo(m.produto_vasilhame_id);
  const cadastros = await lerCadastrosEstoque(tx, {
    produtoIds: [casco],
    estoqueIds: contexto ? [contexto] : [],
  });
  if (!cadastros.produtos.has(casco)) {
    throw new ErroRegraEvento('REFERENCIA_INEXISTENTE', 'Casco da devolução inexistente na empresa.', {
      produtos: [casco],
    });
  }
  conferirCascos([casco], cadastros, 'da devolução');
  return {
    cadastros,
    estoque: await escolherEstoque(ctx, cadastros),
    pessoaId: resolverPessoa({ pessoas }, m.pessoa_id),
    vale,
  };
}

/**
 * A devolução nova em vale traz um vale também novo. O vale do vasilhame (`vale_compra`, `manual`, sem `origem_id`) não
 * carrega nada que o prenda à devolução, então o `jaExistia` da `gravarValeEmitido` sozinho deixaria um movimento com
 * outro id apontar para o vale de outra devolução ou para um vale avulso do `vale.emitido` do mesmo terminal: a segunda
 * entrada dos vazios sem casco devolvido e o mesmo vale com duas devoluções no ERP. O reenvio da mesma devolução não
 * passa aqui (o movimento já gravado volta `ja_existia` pela comparação das colunas). Sem índice único em
 * `movimentos_vasilhame.vale_id` (a coluna nem tem FK, migração 0029), a conferência fica no handler.
 */
async function conferirValeAindaLivre(ctx: ContextoHandler, movimentoId: string, valeId: string) {
  const [existente] = await ctx.tx.select({ id: vales.id }).from(vales).where(eq(vales.id, valeId));
  if (!existente) return;
  const [outro] = await ctx.tx
    .select({ id: movimentosVasilhame.id })
    .from(movimentosVasilhame)
    .where(eq(movimentosVasilhame.valeId, valeId));
  throw new ErroRegraEvento(
    'AGREGADO_DIVERGENTE',
    `vales ${valeId} já gravado por outro documento: a devolução de cascos ${movimentoId} não pode creditar nele.`,
    {
      tabela: 'vales',
      colunas: ['movimentos_vasilhame'],
      ...(outro ? { movimento_vasilhame_id: outro.id } : {}),
    },
  );
}

async function aplicarDevolucao(
  ctx: ContextoHandler,
  p: PayloadVasilhameMovimentado,
  prep: DevolucaoPreparada,
) {
  const { tx, terminal } = ctx;
  const m = p.movimentos_vasilhame;
  const id = minusculo(m.id);
  const [gravado] = await tx.select().from(movimentosVasilhame).where(eq(movimentosVasilhame.id, id));
  if (!gravado && prep.vale) await conferirValeAindaLivre(ctx, id, minusculo(prep.vale.linhas.vales[0]!.id));
  // O vale primeiro (a ordem das travas, SYNC 14.4, e a linha que `movimentos_vasilhame.vale_id` referencia): no
  // reenvio, o mesmo vale volta `jaExistia` (nunca dois); o código repetido para (`VALE_CODIGO_DUPLICADO`) antes de
  // gravar qualquer coisa, e o "Aplicar com novo código" troca só o código.
  const vale = prep.vale
    ? await gravarValeEmitido(
        ctx,
        prep.vale.linhas.vales[0]!,
        prep.vale.linhas.movimentos_vale,
        prep.vale.conferido,
      )
    : null;
  const valores = {
    id,
    sessaoCaixaId: minusculo(m.sessao_caixa_id),
    lojaId: minusculo(m.loja_id),
    caixaId: minusculo(m.caixa_id),
    terminalId: terminal.terminalId,
    operadorId: minusculo(m.operador_id),
    pessoaId: prep.pessoaId,
    produtoVasilhameId: minusculo(m.produto_vasilhame_id),
    quantidade: decTexto(m.quantidade, 3),
    destino: m.destino,
    valeId: vale?.valeId ?? null,
    ocorridoEm: new Date(m.ocorrido_em),
  };
  const resultadoVale = vale
    ? {
        vale_id: vale.valeId,
        codigo_vale: vale.codigo,
        ...(vale.codigoOriginal ? { codigo_vale_original: vale.codigoOriginal } : {}),
        saldo_vale: vale.saldo,
        ...(vale.pendentes?.lancadas ? { utilizacoes_pendentes: vale.pendentes.lancadas } : {}),
      }
    : {};
  if (gravado) {
    const divergentes = colunasDivergentes(gravado, valores, COLUNAS_CANCELAMENTO_VASILHAME);
    if (divergentes.length) throw agregadoDivergente('movimentos_vasilhame', id, divergentes);
    return { movimento_vasilhame_id: id, ...resultadoVale, ja_existia: true };
  }
  await tx.insert(movimentosVasilhame).values(valores);
  const casco = prep.cadastros.produtos.get(valores.produtoVasilhameId)!;
  const tipoVazio = prep.cadastros.tipoEstoqueVasilhameVazioId;
  let movimentos = 0;
  let compensacoes = 0;
  if (casco.controlaEstoque) {
    if (!tipoVazio) throw new Error('Empresa sem o tipo de estoque vasilhame_vazio');
    const doc = await lancarDocumento(tx, [
      {
        estoqueId: prep.estoque.estoqueId,
        produtoId: valores.produtoVasilhameId,
        variacaoId: null,
        tipoEstoqueId: tipoVazio,
        tipoMovimento: 'VASILHAME_DEVOLVIDO',
        quantidade: valores.quantidade,
        // Entrada dos vazios ao custo médio da linha (ou ao de referência do casco): não traz custo novo.
        custoUnitario: null,
        custoReferencia: casco.precoCusto,
        precoVenda: null,
        dataMovimento: valores.ocorridoEm,
        lojaId: terminal.lojaId,
        usuarioId: valores.operadorId,
        documentoTipo: 'vasilhame',
        documentoId: id,
        documentoItemId: id,
        unidadeDocumento: casco.sigla,
        pessoaId: prep.pessoaId,
        terminalId: terminal.terminalId,
        eventoId: ctx.evento.evento_id,
      },
    ]);
    movimentos = doc.movimentos.length;
    compensacoes = (await compensarDefinir(tx, doc.movimentos, 'devolução de cascos')).length;
  }
  // F3-B39 (D202): a baixa abate o saldo de comodato do cliente, inteira, também do casco sem estoque.
  const comodato =
    m.destino === 'baixa_comodato'
      ? await lancarComodato(tx, [
          {
            // O contrato exige a pessoa na baixa (`ck_movimentos_vasilhame_comodato`): o alias já resolvido.
            pessoaId: prep.pessoaId!,
            produtoVasilhameId: valores.produtoVasilhameId,
            lojaId: terminal.lojaId,
            quantidade: `-${valores.quantidade}`,
            tipo: 'baixa',
            documentoTipo: 'vasilhame',
            documentoId: id,
            terminalId: terminal.terminalId,
            operadorId: valores.operadorId,
            eventoId: ctx.evento.evento_id,
            ocorridoEm: valores.ocorridoEm,
          },
        ])
      : null;
  const alertaEstoque = await alertarEstoqueContexto(ctx, prep.estoque, {
    entidade: 'movimentos_vasilhame',
    registroId: id,
    documento: 'recebeu cascos',
  });
  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  const quantidade = Number(valores.quantidade).toLocaleString('pt-BR');
  const valorVale = prep.vale?.linhas.vales[0]!.valor_original ?? null;
  await registrarAuditoriaPdv(ctx, {
    entidade: 'movimentos_vasilhame',
    registroId: id,
    acao: 'movimentar',
    localizacao: 'PDV › Vasilhames',
    descricao:
      m.destino === 'baixa_comodato'
        ? `Baixa de comodato de ${quantidade} ${casco.sigla} de ${casco.nome} no caixa ${caixa}`
        : vale && valorVale
          ? `Devolução de ${quantidade} ${casco.sigla} de ${casco.nome} em vale ${vale.codigo} de ${reais(valorVale)} ` +
            `no caixa ${caixa}` +
            (vale.codigoOriginal
              ? ` (impresso como ${vale.codigoOriginal}; código trocado pela nuvem: entregue o código novo ao cliente)`
              : '')
          : `Devolução avulsa de ${quantidade} ${casco.sigla} de ${casco.nome} no caixa ${caixa}`,
    usuarioId: valores.operadorId,
    ocorridoEm: valores.ocorridoEm,
    depois: {
      destino: m.destino,
      produto_vasilhame_id: valores.produtoVasilhameId,
      quantidade: valores.quantidade,
      pessoa_id: prep.pessoaId,
      estoque_id: prep.estoque.estoqueId,
      movimentos_estoque: movimentos,
      ...(comodato ? { saldo_comodato: comodato.saldos[0]?.quantidade ?? null } : {}),
      ...(vale
        ? {
            vale_id: vale.valeId,
            codigo_vale: vale.codigo,
            ...(vale.codigoOriginal ? { codigo_vale_original: vale.codigoOriginal } : {}),
            valor_vale: valorVale,
          }
        : {}),
    },
  });
  const alertas = [
    ...(alertaEstoque ? [ALERTA_ESTOQUE_CONTEXTO_INVALIDO] : []),
    ...(comodato?.tiposAlertas ?? []),
    ...(vale?.alertas ?? []),
  ];
  return {
    movimento_vasilhame_id: id,
    ...resultadoVale,
    movimentos,
    ...(compensacoes ? { compensacoes } : {}),
    ...(comodato ? { comodato: comodato.lancados } : {}),
    ...(alertas.length ? { alertas } : {}),
  };
}

/** SYNC 9.26, 8.5: a sessão e a pessoa local, se for o caso (a do vale é a mesma da devolução). */
function dependenciasDevolucao(p: PayloadVasilhameMovimentado): DependenciaEvento[] {
  const m = p.movimentos_vasilhame;
  return [
    { agregado_tipo: 'sessao_caixa', agregado_id: m.sessao_caixa_id },
    ...(m.pessoa_id ? [{ agregado_tipo: 'pessoa', agregado_id: m.pessoa_id }] : []),
  ];
}

export const HANDLERS_VASILHAME: CatalogoHandlers = {
  'vasilhame.movimentado': {
    /**
     * v2 (F3-B39): a `baixa_comodato` e o `vale` (F3-B49), a onda da R4; anunciada desde o F3-B53 (release R4, PDV
     * 0.15.0), com a lista `[1, 2]`. A v1 chega pelo upcast (identidade: o contrato é o mesmo, com a conferência do vale
     * a mais) e continua só com a `entrada`, pela `versaoOrigem`. A v1 nunca sai (o caixa instalado a grava).
     */
    2: {
      schema: payloadVasilhameMovimentadoV2Schema,
      // O vale do crédito dos cascos: o `vale.utilizado` e o `vale.cancelado` do mesmo terminal esperam por este evento.
      entidades: (payload) => {
        const p = payload as PayloadVasilhameMovimentadoV2;
        const valeId = p.movimentos_vasilhame.destino === 'vale' ? p.movimentos_vasilhame.vale_id : null;
        return valeId ? [{ tipo: 'vale', id: minusculo(valeId) }] : [];
      },
      versoes: {
        1: { schema: payloadVasilhameMovimentadoSchema, upcast: (p: PayloadVasilhameMovimentado) => p },
      },
      async dependencias(_ctx, p: PayloadVasilhameMovimentadoV2): Promise<DependenciaEvento[]> {
        return dependenciasDevolucao(p);
      },
      preparar: prepararDevolucao,
      aplicar: aplicarDevolucao,
    },
  },
};
