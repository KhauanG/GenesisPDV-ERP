/**
 * A quebra e a sobra de caixa **gravadas** (Fase 4, F4-B18; ERP 14.9; SYNC 10.3 item 6; F4-Q4 = D297; README da API ›
 * decisão 326): lê do banco o que o gerador puro (`quebraSobraDoFechamento`) pede, chama o gerador e aplica pelo
 * núcleo (`estornarBaixa` e `cancelarConta` nas contas que não valem mais; `criarConta` e `baixarParcela` na da revisão
 * atual, com a marca da integração). Um caminho só para os três que chamam: a conferência do gerente
 * (`POST /sessoes-caixa/:id/conferir`, canal `erp`), o `caixa.fechado` com `financeiro.lanca_quebra_automatica`
 * (canal `pdv`) e o retroativo do F4-B19 (canal `retroativo`). O mesmo padrão do financeiro da venda e do caixa
 * (`aplicar.ts`, `aplicar-caixa.ts`, `aplicar-estornos.ts`):
 *
 * - **A chave** `financeiro.integracao_ligada` desligada: nada, nem leitura do resto. Sem a conferência e com a
 *   `lanca_quebra_automatica` desligada também nada (as duas chaves ficam fixas depois de ligada a integração, então
 *   não há conta automática a estornar).
 * - **O savepoint** próprio (`financeiro_quebra`): a recusa de dado do núcleo desfaz só a quebra/sobra, e a conferência
 *   ou o fechamento ficam; o resultado vira a pendência `nucleo_recusou`. O erro que não é de dado propaga.
 * - **Pendente**: nada lançado (nem o estorno da conta anterior). No **ERP**, onde o gerente está na tela, 422
 *   `financeiro_pendente` com as pendências, e a transação inteira volta (a conferência não é gravada), como a venda e o
 *   cancelamento do ERP; no caixa e no retroativo, o `FINANCEIRO_PENDENTE` (crítico) na **sessão**
 *   (`financeiro_pendente_quebra:<fechamento>`, o link do Dashboard vai à conferência), que fecha sozinho quando uma
 *   aplicação seguinte (a conferência, o retroativo) lança.
 * - **Idempotente**: a conta pela chave de origem (`fechamento_caixa`, o fechamento, `conferencia:<conferido_em>` ou
 *   `automatica:<forma>`), o estorno pela baixa (`estorno_de_id` único), e o gerador lê o estado de agora (a conta já
 *   estornada não se estorna de novo). O fechamento reenviado (`ja_existia`) nem chama.
 * - **`conferencias_caixa.conta_financeira_id`**: a conta da revisão atual da conferência (nula com a diferença zero ou
 *   sem conferência), gravada só quando muda; fora do canal `erp`, com o `atualizado_por_id` de quem rodou (a versão
 *   da conferência sobe com ela, e o 409 de quem está com a tela aberta diz quem mudou).
 * - **Travas**: o fechamento (`for update`, a mesma da conferência: duas conferências e o retroativo se enfileiram
 *   nele); a "Caixa – loja" o núcleo atualiza na mesma transação. Nenhuma conta tem pessoa: a 7300001 não é pedida.
 */
import { CHAVE_INTEGRACAO_LIGADA } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { ErroApi } from '../../comum/erros.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { baixarParcela, estornarBaixa } from '../baixas.js';
import { INTEGRACAO_FINANCEIRA, type DepsFinanceiro } from '../comum.js';
import { cancelarConta, criarConta } from '../lancamentos.js';
import { alertarSessao, fecharPendente, type PendenciaFinanceiroCaixa } from './aplicar-caixa.js';
import { lerCaixaLoja, recusaDeDado } from './aplicar.js';
import {
  itemConferencia,
  quebraSobraDoFechamento,
  type ConferenciaDoFinanceiro,
  type ContaGravadaDoFechamento,
  type FechamentoDoFinanceiro,
  type NaturezaQuebraSobra,
} from './quebra-sobra.js';
import type { PlanoDoFinanceiro } from './venda.js';

const minusculo = (v: string) => v.toLowerCase();
const dois = (n: number) => String(n).padStart(2, '0');

/** A chave da quebra automática (empresa; fixa depois de ligada a integração, `CHAVES_CONGELADAS_INTEGRACAO`). */
export const CHAVE_LANCA_QUEBRA_AUTOMATICA = 'financeiro.lanca_quebra_automatica';

/** Quem chama: o `caixa.fechado` do caixa, a conferência do ERP ou o reprocessamento retroativo (F4-B19). */
export type CanalQuebraSobra = 'pdv' | 'erp' | 'retroativo';

export interface OpcoesQuebraSobra {
  canal: CanalQuebraSobra;
  /** A origem das linhas gravadas (o operador do fechamento no push, o gerente no ERP, `sistema` no retroativo). */
  origem: OrigemAcao;
}

/** A chave de deduplicação do `FINANCEIRO_PENDENTE` da quebra/sobra de um fechamento. */
export const chaveFinanceiroPendenteQuebra = (fechamentoId: string) =>
  `financeiro_pendente_quebra:${minusculo(fechamentoId)}`;

export interface ContaDaQuebraSobra {
  id: string;
  codigo: number;
  origemItem: string;
  natureza: NaturezaQuebraSobra;
  valor: string;
  /** Falso quando a chave de origem já existia com o mesmo conteúdo (nada foi gravado). */
  criada: boolean;
}

export type ResultadoQuebraSobra =
  | { situacao: 'desligada' }
  /** Sem conferência e sem a quebra automática: não há o que lançar. */
  | { situacao: 'nada' }
  | {
      situacao: 'gerado';
      contas: ContaDaQuebraSobra[];
      /** As contas estornadas agora (a automática substituída, a conferência refeita). */
      estornadas: { id: string; codigo: number; origemItem: string }[];
      /** A conta da revisão atual da conferência (`conferencias_caixa.conta_financeira_id`). */
      contaDaConferenciaId: string | null;
      pendenteFechado: boolean;
    }
  | { situacao: 'pendente'; pendencias: PendenciaFinanceiroCaixa[]; alertaNovo: boolean };

/** O resumo para o resultado do evento e a auditoria da conferência (vazio sem nada a dizer). */
export function resumoQuebraSobra(r: ResultadoQuebraSobra): Record<string, unknown> | undefined {
  if (r.situacao === 'desligada' || r.situacao === 'nada') return undefined;
  if (r.situacao === 'pendente')
    return { pendente: true, motivos: [...new Set(r.pendencias.map((p) => p.motivo))] };
  const novas = r.contas.filter((c) => c.criada);
  if (!novas.length && !r.estornadas.length && !r.pendenteFechado) return undefined;
  return {
    ...(novas.length
      ? { contas: novas.map((c) => ({ id: c.id, codigo: c.codigo, natureza: c.natureza, valor: c.valor })) }
      : {}),
    ...(r.estornadas.length ? { estornadas: r.estornadas.map((c) => c.id) } : {}),
    ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
  };
}

async function lerPlano(tx: DbEmpresa, chave: string): Promise<PlanoDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativo: boolean; natureza: string }>(sql`
    select id, ativo, natureza from planos_contas where chave_sistema = ${chave} and excluido_em is null`);
  const plano = rows[0];
  return plano ? { id: plano.id, ativo: plano.ativo, analitica: plano.natureza === 'analitica' } : null;
}

const ORIENTACAO =
  'Corrija o cadastro indicado: refazer a conferência ou o reprocessamento do financeiro lança a diferença depois.';

/** O fechamento lido e a quebra/sobra esperada dele (`planejarQuebraSobra`). */
export interface QuebraSobraPlanejada {
  f: {
    id: string;
    sessao_caixa_id: string;
    loja_id: string;
    loja_codigo: number;
    numero_caixa: number;
    dia_operacional: string;
  };
  c: { id: string; conferido_em: string } | null;
  conferencia: ConferenciaDoFinanceiro | null;
  contasGravadas: ContaGravadaDoFechamento[];
  resultado: ReturnType<typeof quebraSobraDoFechamento>;
}

/**
 * Lê o que o `quebraSobraDoFechamento` pede e chama o gerador, sem gravar; `null` = nada a lançar (sem conferência e
 * sem a quebra automática). `travar` = `for update` do fechamento (a aplicação); `contasGravadas` = as contas já
 * gravadas no gerador (a aplicação estorna a revisão antiga); sem elas, a quebra/sobra inteira da revisão atual (o
 * conferir do F4-B19b, que compara o líquido por sessão).
 */
export async function planejarQuebraSobra(
  tx: DbEmpresa,
  fechamentoId: string,
  opcoes: { travar: boolean; contasGravadas: boolean },
): Promise<QuebraSobraPlanejada | null> {
  const { rows: fechamentos } = await tx.execute<{
    id: string;
    sessao_caixa_id: string;
    loja_id: string;
    loja_codigo: number;
    numero_caixa: number;
    dia_operacional: string;
  }>(sql`
    select f.id, f.sessao_caixa_id, f.loja_id, l.codigo as loja_codigo, f.numero_caixa,
           f.dia_operacional::text as dia_operacional
      from fechamentos_caixa f join lojas l on l.id = f.loja_id
     where f.id = ${minusculo(fechamentoId)} and f.excluido_em is null
       ${opcoes.travar ? sql`for update of f` : sql``}`);
  const f = fechamentos[0];
  if (!f) throw new Error(`Quebra/sobra: fechamento ${fechamentoId} não existe`);

  // A conferência atual, com a revisão em texto (o `conferido_em` com os microssegundos, em UTC: o mesmo valor em
  // qualquer sessão do banco, para o retroativo gerar a mesma chave).
  const { rows: conferencias } = await tx.execute<{ id: string; conferido_em: string }>(sql`
    select id, to_char(conferido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as conferido_em
      from conferencias_caixa where fechamento_id = ${f.id} and excluido_em is null`);
  const c = conferencias[0] ?? null;
  const automatica = (await lerConfiguracao<boolean>(tx, CHAVE_LANCA_QUEBRA_AUTOMATICA)) === true;
  if (!c && !automatica) return null;

  const { rows: formas } = await tx.execute<{
    forma_pagamento_id: string;
    descricao_forma: string;
    tipo_forma: string;
    diferenca: string;
  }>(sql`
    select forma_pagamento_id, descricao_forma, tipo_forma, diferenca::text as diferenca
      from fechamentos_caixa_formas where fechamento_id = ${f.id} and excluido_em is null
     order by forma_pagamento_id`);
  let conferencia: ConferenciaDoFinanceiro | null = null;
  if (c) {
    const { rows: conferidas } = await tx.execute<{ forma_pagamento_id: string; diferenca: string }>(sql`
      select forma_pagamento_id, diferenca::text as diferenca from conferencias_caixa_formas
       where conferencia_id = ${c.id} and excluido_em is null`);
    conferencia = {
      conferidoEm: c.conferido_em,
      formas: conferidas.map((x) => ({ formaPagamentoId: x.forma_pagamento_id, diferenca: x.diferenca })),
    };
  }
  const { rows: gravadas } = !opcoes.contasGravadas
    ? { rows: [] }
    : await tx.execute<{
        id: string;
        codigo: number;
        origem_item: string;
        viva: boolean;
        baixas: string[] | null;
      }>(sql`
    select c.id, c.codigo, c.origem_item,
           exists (select 1 from parcelas_financeiras p
                    where p.conta_id = c.id and p.excluido_em is null and p.situacao <> 'cancelada') as viva,
           array(select b.id::text from baixas_financeiras b
                   join parcelas_financeiras p on p.id = b.parcela_id and p.excluido_em is null
                  where p.conta_id = c.id and b.estorno_de_id is null and not b.estornada
                  order by b.id) as baixas
      from contas_financeiras c
     where c.origem = 'fechamento_caixa' and c.origem_id = ${f.id} and c.excluido_em is null
     order by c.codigo`);
  const contasGravadas: ContaGravadaDoFechamento[] = gravadas.map((g) => ({
    id: g.id,
    codigo: Number(g.codigo),
    origemItem: g.origem_item,
    viva: g.viva === true,
    baixasValidas: g.baixas ?? [],
  }));
  const fechamento: FechamentoDoFinanceiro = {
    id: f.id,
    sessaoCaixaId: f.sessao_caixa_id,
    lojaId: f.loja_id,
    lojaCodigo: Number(f.loja_codigo),
    numeroCaixa: Number(f.numero_caixa),
    diaOperacional: f.dia_operacional,
    formas: formas.map((x) => ({
      formaPagamentoId: x.forma_pagamento_id,
      descricaoForma: x.descricao_forma,
      tipoForma: x.tipo_forma,
      diferenca: x.diferenca,
    })),
  };
  const resultado = quebraSobraDoFechamento(fechamento, conferencia, {
    automatica,
    caixaLoja: await lerCaixaLoja(tx, f.loja_id),
    planoQuebra: await lerPlano(tx, 'quebra_caixa'),
    planoSobra: await lerPlano(tx, 'sobra_caixa'),
    contasGravadas,
  });
  return { f, c, conferencia, contasGravadas, resultado };
}

/**
 * Gera e grava a quebra/sobra do fechamento (ver o cabeçalho). No ERP, a pendência recusa com 422 (a transação da
 * conferência volta inteira); no caixa e no retroativo, abre o `FINANCEIRO_PENDENTE` da sessão.
 */
export async function aplicarQuebraSobra(
  tx: DbEmpresa,
  fechamentoId: string,
  opcoes: OpcoesQuebraSobra,
): Promise<ResultadoQuebraSobra> {
  if ((await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) !== true)
    return { situacao: 'desligada' };
  const planejado = await planejarQuebraSobra(tx, fechamentoId, { travar: true, contasGravadas: true });
  if (!planejado) return { situacao: 'nada' };
  const { f, c, conferencia, contasGravadas, resultado } = planejado;

  const chave = chaveFinanceiroPendenteQuebra(f.id);
  const pendente = async (pendencias: PendenciaFinanceiroCaixa[]): Promise<ResultadoQuebraSobra> => {
    const motivos = [...new Set(pendencias.map((p) => p.mensagem))];
    if (opcoes.canal === 'erp')
      throw new ErroApi(
        'REGRA_NEGOCIO',
        `A quebra/sobra do dinheiro não pode ser lançada no financeiro: ${motivos.join(' ')} Corrija o cadastro e confira de novo.`.slice(
          0,
          1000,
        ),
        { detalhes: { codigo: 'financeiro_pendente', pendencias } },
      );
    const alertaNovo = await alertarSessao(
      tx,
      {
        id: f.sessao_caixa_id,
        lojaId: f.loja_id,
        numeroCaixa: Number(f.numero_caixa),
        diaOperacional: f.dia_operacional,
      },
      chave,
      `Caixa ${dois(Number(f.numero_caixa))} de ${f.dia_operacional}: a quebra/sobra do dinheiro não foi lançada. ` +
        'Corrija o cadastro indicado.',
      ORIENTACAO,
      pendencias,
      { fechamento_caixa_id: f.id },
    );
    return { situacao: 'pendente', pendencias, alertaNovo };
  };
  if (resultado.situacao === 'pendente') return pendente(resultado.pendencias);

  const d: DepsFinanceiro = {
    auditoria: new AuditoriaService(),
    origem: opcoes.origem,
    integracao: INTEGRACAO_FINANCEIRA,
  };
  const rotulo = `caixa ${dois(Number(f.numero_caixa))} de ${f.dia_operacional.split('-').reverse().join('/')}`;
  const contas: ContaDaQuebraSobra[] = [];
  const estornadas: { id: string; codigo: number; origemItem: string }[] = [];
  await tx.execute(sql.raw('savepoint financeiro_quebra'));
  try {
    for (const op of resultado.operacoes) {
      if (op.tipo === 'estornar') {
        const motivo = conferencia
          ? `Quebra/sobra substituída pela conferência do ${rotulo}`
          : `Quebra/sobra do ${rotulo} desfeita`;
        for (const b of op.baixaIds) await estornarBaixa(tx, d, b, motivo);
        await cancelarConta(tx, d, op.contaId, motivo);
        estornadas.push({ id: op.contaId, codigo: op.codigo, origemItem: op.origemItem });
        continue;
      }
      const criada = await criarConta(tx, d, op.conta);
      if (criada.criada) await baixarParcela(tx, d, criada.parcelaIds[0]!, op.baixa);
      contas.push({
        id: criada.id,
        codigo: criada.codigo,
        origemItem: op.origemItem,
        natureza: op.natureza,
        valor: op.valor,
        criada: criada.criada,
      });
    }
    await tx.execute(sql.raw('release savepoint financeiro_quebra'));
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_quebra'));
    return pendente([
      {
        motivo: 'nucleo_recusou',
        mensagem: `O financeiro recusou a quebra/sobra do ${rotulo}: ${recusa.mensagem}`,
        codigo: recusa.codigo,
      },
    ]);
  }

  // A conta da revisão atual da conferência: a criada agora ou a que já existia com a mesma chave.
  let contaDaConferenciaId: string | null = null;
  if (conferencia && resultado.vigentes.length) {
    const item = itemConferencia(conferencia.conferidoEm);
    contaDaConferenciaId =
      contas.find((k) => k.origemItem === item)?.id ??
      contasGravadas.find((k) => k.origemItem === item)?.id ??
      null;
  }
  // O gatilho `fn_versao_local` sobe a versão da conferência com qualquer coluna, então fora da conferência do gerente
  // (o retroativo do F4-B19) a linha passa a dizer quem a mudou: o 409 de quem estava com a tela aberta nomeia quem
  // rodou o reprocessamento (nulo com a origem `sistema`, "Outro usuário" no ERP), não o gerente. No canal `erp` o
  // `atualizado_por_id` já é o do gerente, gravado na mesma transação.
  if (c && opcoes.canal === 'erp')
    await tx.execute(sql`
      update conferencias_caixa set conta_financeira_id = ${contaDaConferenciaId}
       where id = ${c.id} and conta_financeira_id is distinct from ${contaDaConferenciaId}::uuid`);
  else if (c)
    await tx.execute(sql`
      update conferencias_caixa set conta_financeira_id = ${contaDaConferenciaId},
             atualizado_por_id = ${opcoes.origem.usuarioId ?? null}::uuid
       where id = ${c.id} and conta_financeira_id is distinct from ${contaDaConferenciaId}::uuid`);
  return {
    situacao: 'gerado',
    contas,
    estornadas,
    contaDaConferenciaId,
    pendenteFechado: await fecharPendente(tx, chave, 'A quebra/sobra do dinheiro foi lançada no financeiro.'),
  };
}
