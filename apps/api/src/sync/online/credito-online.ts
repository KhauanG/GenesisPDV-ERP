/**
 * Consulta e reserva online do crédito do cliente (Fase 4, F4-B23; SYNC 14.1, 20.3, 20.4; MD 3.9.9; F4-Q12 = D305;
 * README da API › decisão 333). O caixa com internet confirma na nuvem o crédito do cliente, que já conta as vendas a
 * prazo enviadas por outros caixas, e reserva o valor antes de lançar o pagamento a prazo, para outro caixa online não
 * usar o mesmo limite. O desenho é o do vale (`vales-online.ts`, decisão 271):
 *
 * - `GET /sync/consultas/pessoas/:id/credito`: o limite efetivo, o saldo em aberto e o vencido da projeção
 *   (`saldos_credito_pessoas`, F4-B3), o reservado (as reservas `ativa` e não vencidas dos **outros** pagamentos), o
 *   disponível, o atraso estimado hoje e o bloqueio derivado (manual, por atraso ou a pessoa inativa). O id que virou
 *   alias responde pela pessoa canônica; o desconhecido é `404` **sem `detalhes`**, como o da API antiga sem a rota: o
 *   cliente que o caixa cadastrou e ainda não subiu, e o caixa segue pela regra local (os outros 404 trazem `detalhes`);
 * - `POST …/credito/reservar`: as conferências que não travam primeiro (a pessoa ativa, a forma de crédito, o bloqueio
 *   manual); depois a linha da pessoa com `for no key update`, a **mesma trava** que o recálculo do crédito e o push
 *   tomam depois da 7300001 (plano da Fase 4 › Padrões, "Ordem das travas"); a linha de `saldos_credito_pessoas` só é
 *   **lida** (sem linha = zeros; nada é criado nem travado nela); a reserva do mesmo pagamento (`for update`); o
 *   bloqueio por atraso e o disponível; a gravação `ativa` por 10 min (`RESERVA_CREDITO_TTL_MINUTOS`, D305). Acima do
 *   disponível, `409 LIMITE_CREDITO_INSUFICIENTE`; bloqueado, `409 CREDITO_BLOQUEADO`. O mesmo pagamento do mesmo
 *   terminal refaz a reserva com o valor novo;
 * - `PUT …/credito/reservas/:pagamento_venda_id/em-uso`: o pagamento foi gravado no caixa; a reserva vale até
 *   `pdv.dias_max_offline` dias (7 com a chave nula), e a vencida volta se o crédito ainda a cobre;
 * - `DELETE …/credito/reservas/:pagamento_venda_id`: o pagamento removido no caixa; a reserva ativa passa a `liberada`.
 *
 * As três que gravam passam pela idempotência do F3-B6 (`atenderOnline`) e **não** declaram `travaVersao`: só gravam
 * `reservas_credito`, que não desce (`fn_versao_local`). A ordem das travas é sempre a pessoa antes da reserva: o push
 * que grava a venda a prazo da mesma pessoa (a 7300001, depois a pessoa) espera a reserva ou é esperado por ela, sem
 * ciclo, e o disponível que cada lado lê depois da trava já conta o outro.
 *
 * O ciclo da reserva fora das rotas (F4-B23b; README da API › decisão 334), sempre com a pessoa travada antes da
 * reserva, como as rotas (a expiração não espera ninguém):
 *
 * - `consumirReservasCredito`: o `venda.finalizada` (qualquer versão) passa a `consumida` a reserva `ativa` ou
 *   `expirada` de cada pagamento da venda, na transação do evento, depois da 7300001 (7300001 → pessoa → reserva),
 *   salvo com o financeiro da venda `pendente` (sem conta, a reserva segue segurando o limite);
 *   `consumirReservasCreditoDaVenda`, a mesma coisa no retroativo que gera a conta da venda que ficou pendente;
 * - `liberarReservasCreditoDaVenda`: o `venda.cancelada` forma B (a venda que não existiu) libera as `ativa` da venda
 *   e dos pagamentos dela;
 * - `expirarReservasCreditoVencidas`: a tarefa por minuto (`manutencao-online.ts`) passa a `expirada` as `ativa`
 *   vencidas, com `for update skip locked`, como a do vale; a soma do reservado já ignora a vencida, então o atraso da
 *   tarefa não muda nenhum disponível;
 * - `estenderReservasCreditoEmUso`: o `reservas_credito_em_uso` do heartbeat estende as vivas deste terminal, como o
 *   `em-uso` que falhou, numa transação à parte.
 */
import {
  atrasoCredito,
  bloqueadoPorAtraso,
  dec,
  decTexto,
  DIAS_RESERVA_EM_USO_PADRAO,
  RESERVA_CREDITO_TTL_MINUTOS,
  type MotivoCreditoBloqueado,
  type ReservarCredito,
  type RespostaConsultaCredito,
  type RespostaReservaCredito,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { fusoDaEmpresa, hojeNaEmpresa } from '../../comum/fuso.js';
import { lerConfiguracao, lerConfiguracoes } from '../../configuracoes/valores.js';
import type { DbEmpresa, Tenancy } from '../../tenancy/tenancy.js';
import type { ContextoOnline } from '../atendimento.js';
import { ErroSync } from '../erros.js';
import type { TerminalAutenticado } from '../terminal.js';
import { CHAVE_DIAS_MAX_OFFLINE } from './vales-online.js';

/** O limite padrão (nulo na pessoa) e os dias de atraso que bloqueiam (MD 3.5.3; catálogo `configuracoes.ts`). */
export const CHAVE_LIMITE_CREDITO_PADRAO = 'financeiro.limite_credito_padrao';
export const CHAVE_DIAS_BLOQUEIO_ATRASO = 'financeiro.dias_bloqueio_atraso';
/** O padrão do `financeiro.dias_bloqueio_atraso` no catálogo (o mesmo do resumo da pessoa). */
const DIAS_BLOQUEIO_ATRASO_PADRAO = 30;

/** As operações das rotas que gravam (vão para `requisicoes_terminal.endpoint`). */
export const OPERACOES_RESERVA_CREDITO = {
  reservar: 'POST /sync/consultas/pessoas/:id/credito/reservar',
  emUso: 'PUT /sync/consultas/pessoas/:id/credito/reservas/:pagamento_venda_id/em-uso',
  liberar: 'DELETE /sync/consultas/pessoas/:id/credito/reservas/:pagamento_venda_id',
} as const;

interface LinhaReserva extends Record<string, unknown> {
  id: string;
  pessoa_id: string;
  terminal_id: string;
  venda_id: string;
  pagamento_venda_id: string;
  valor: string;
  status: 'ativa' | 'consumida' | 'liberada' | 'expirada';
  expira_em: Date;
  em_uso_desde: Date | null;
  viva: boolean;
}

const COLUNAS_RESERVA = sql`id, pessoa_id, terminal_id, venda_id, pagamento_venda_id, valor::text as valor, status,
  expira_em, em_uso_desde, (status = 'ativa' and expira_em > now()) as viva`;

/** A pessoa do id recebido, já a canônica (o id que virou alias responde por ela, MD 3.5.2). */
interface PessoaCredito extends Record<string, unknown> {
  id: string;
  ativa: boolean;
  bloqueada_credito: boolean;
  limite_compras: string | null;
  funcionario: boolean;
}

/** O crédito da pessoa num instante, com o que o bloqueio e o disponível usam. */
interface Credito {
  limite: string;
  limiteProprio: boolean;
  saldoAberto: string;
  saldoVencido: string;
  maiorAtrasoDias: number;
  atraso: number;
  diasBloqueioAtraso: number;
  reservado: string;
  /** `limite − saldo_aberto − reservado`, com sinal (o `disponivel` das respostas é este sem o sinal). */
  livre: string;
  calculadoEm: Date | null;
  versao: number | null;
}

/**
 * A pessoa do id (ou do alias) sem trava. `null` quando o id não é de pessoa nenhuma da empresa. A excluída e a inativa
 * voltam com `ativa = false` (o crédito delas fica bloqueado, motivo `inativa`).
 */
export async function lerPessoa(db: DbEmpresa, id: string): Promise<PessoaCredito | null> {
  const { rows } = await db.execute<PessoaCredito>(sql`
    select p.id, (p.ativa and p.excluido_em is null) as ativa, p.bloqueada_credito,
           p.limite_compras::text as limite_compras,
           exists (select 1 from pessoas_categorias c
                    where c.pessoa_id = p.id and c.categoria = 'funcionario' and c.excluido_em is null) as funcionario
      from pessoas p
     where p.id = coalesce((select a.pessoa_id from pessoas_aliases a
                             where a.alias_id = ${id} and a.excluido_em is null limit 1), ${id})`);
  return rows[0] ?? null;
}

/**
 * O 404 da pessoa que a nuvem não tem, **sem `detalhes`** (plano da Fase 4 › Padrões, "Pessoa que o caixa criou"): o
 * cliente cadastrado no caixa cujo `pessoa.criada` ainda não subiu; o caixa o trata como "sem resposta", igual ao 404
 * da API antiga, e segue pela regra local.
 */
const pessoaNaoEncontrada = () => new ErroSync('NAO_ENCONTRADO', 'Cliente não encontrado na nuvem.');

const divergente = (mensagem: string, detalhes: Record<string, unknown>) =>
  new ErroSync('RESERVA_DIVERGENTE', mensagem, detalhes);

/** O disponível sem sinal (acima do limite, ou já todo reservado, não tem disponível). */
export const semSinal = (v: string) => (dec(v).isNegative() ? '0.00' : decTexto(v, 2));

/**
 * O crédito da pessoa: o limite efetivo (o dela, senão o padrão da empresa), a linha da projeção (lida, sem trava e sem
 * criar; sem linha = zeros), o atraso estimado hoje no fuso da empresa (o mesmo da projeção, `credito-pessoas.ts`) e o
 * reservado das reservas vivas, sem a do `excluirPagamento` quando dado. Na reserva, chamar com a pessoa travada.
 * Também o do limite na venda do ERP (F4-B24, `financeiro/integracao/limite-credito.ts`): o mesmo crédito nos dois.
 */
export async function creditoDa(
  db: DbEmpresa,
  pessoa: PessoaCredito,
  excluirPagamento: string | null,
): Promise<Credito> {
  const cfg = await lerConfiguracoes(db, [CHAVE_LIMITE_CREDITO_PADRAO, CHAVE_DIAS_BLOQUEIO_ATRASO]);
  const padrao = cfg.get(CHAVE_LIMITE_CREDITO_PADRAO) as string | null | undefined;
  const dias = cfg.get(CHAVE_DIAS_BLOQUEIO_ATRASO) as number | null | undefined;
  const diasBloqueioAtraso = typeof dias === 'number' && dias >= 0 ? dias : DIAS_BLOQUEIO_ATRASO_PADRAO;
  const outros = excluirPagamento ? sql`and r.pagamento_venda_id <> ${excluirPagamento}` : sql``;
  const { rows } = await db.execute<{
    saldo_aberto: string | null;
    saldo_vencido: string | null;
    maior_atraso_dias: number | null;
    calculado_em: Date | null;
    calculado_dia: string | null;
    versao: string | null;
    hoje: string;
    reservado: string;
  }>(sql`
    select s.saldo_aberto::text as saldo_aberto, s.saldo_vencido::text as saldo_vencido, s.maior_atraso_dias,
           s.calculado_em, (s.calculado_em at time zone ${fusoDaEmpresa})::date::text as calculado_dia,
           s.versao::text as versao, ${hojeNaEmpresa}::text as hoje,
           (select coalesce(sum(r.valor), 0) from reservas_credito r
             where r.pessoa_id = ${pessoa.id} and r.status = 'ativa' and r.expira_em > now() ${outros}
           )::numeric(15,2)::text as reservado
      from (select 1) u
      left join saldos_credito_pessoas s on s.pessoa_id = ${pessoa.id} and s.excluido_em is null`);
  const r = rows[0]!;
  const limite = dec(pessoa.limite_compras ?? padrao ?? '0');
  const saldoAberto = dec(r.saldo_aberto ?? '0');
  const saldoVencido = r.saldo_vencido ?? '0.00';
  const atraso = r.calculado_dia
    ? atrasoCredito(r.maior_atraso_dias, saldoVencido, r.calculado_dia, r.hoje)
    : 0;
  return {
    limite: decTexto(limite, 2),
    limiteProprio: pessoa.limite_compras !== null,
    saldoAberto: decTexto(saldoAberto, 2),
    saldoVencido: decTexto(saldoVencido, 2),
    maiorAtrasoDias: r.maior_atraso_dias ?? 0,
    atraso,
    diasBloqueioAtraso,
    reservado: decTexto(r.reservado, 2),
    livre: decTexto(limite.minus(saldoAberto).minus(dec(r.reservado)), 2),
    calculadoEm: r.calculado_em ? new Date(r.calculado_em) : null,
    versao: r.versao === null ? null : Number(r.versao),
  };
}

/** O motivo do bloqueio que vale antes de travar (a pessoa inativa, o bloqueio manual), ou `null`. */
const bloqueioSemTrava = (p: PessoaCredito): MotivoCreditoBloqueado | null =>
  !p.ativa ? 'inativa' : p.bloqueada_credito ? 'manual' : null;

/**
 * O motivo do bloqueio da pessoa (o primeiro de `MOTIVOS_CREDITO_BLOQUEADO`, sem o da forma), ou `null`. Também o da
 * venda do ERP (`creditoParaVenda`, F4-B24): a regra nova de bloqueio entra aqui e vale nos dois.
 */
export const motivoBloqueio = (p: PessoaCredito, c: Credito): MotivoCreditoBloqueado | null =>
  bloqueioSemTrava(p) ?? (bloqueadoPorAtraso(c.atraso, c.diasBloqueioAtraso) ? 'atraso' : null);

function creditoBloqueado(pessoaId: string, motivo: MotivoCreditoBloqueado, c?: Credito): ErroSync {
  const mensagem = {
    inativa: 'Cliente inativo na nuvem: o crédito não pode ser usado.',
    manual: 'Cliente bloqueado para o crédito.',
    atraso: 'Cliente com parcela vencida além do prazo: o crédito está bloqueado.',
    nao_funcionario: 'O crédito de funcionário é só para pessoa com a categoria Funcionário.',
  }[motivo];
  return new ErroSync('CREDITO_BLOQUEADO', mensagem, {
    pessoa_id: pessoaId,
    motivo,
    ...(motivo === 'atraso' && c ? { atraso: c.atraso, dias_bloqueio_atraso: c.diasBloqueioAtraso } : {}),
  });
}

function limiteInsuficiente(pessoaId: string, c: Credito, mensagem: string): ErroSync {
  return new ErroSync('LIMITE_CREDITO_INSUFICIENTE', mensagem, {
    pessoa_id: pessoaId,
    limite: c.limite,
    saldo_aberto: c.saldoAberto,
    reservado: c.reservado,
    disponivel: semSinal(c.livre),
  });
}

/** O valor cabe no crédito livre (o limite menos o saldo e as reservas dos outros pagamentos). */
const cabe = (c: Credito, valor: string) => dec(valor).lte(dec(c.livre));

/** Trava a linha da pessoa (`for no key update`, a mesma trava do recálculo e do push). */
async function travarPessoa(tx: DbEmpresa, pessoaId: string): Promise<void> {
  await tx.execute(sql`select 1 from pessoas where id = ${pessoaId} for no key update`);
}

/**
 * Trava as linhas das pessoas das reservas que casam com `filtro` (em ordem de id, a mesma do recálculo de várias
 * pessoas) e devolve quantas pessoas há. A leitura é sem trava, e a `pessoa_id` de uma reserva nunca muda (a rota
 * recusa o refazer para outra pessoa): a reserva que saiu do filtro nesse meio fica de fora do `update` (o filtro se
 * repete nele), e a que a rota acabou de gravar para uma pessoa não lida entra nele sem a trava dela, sem ciclo, porque
 * quem chama não pede a `for no key update` de pessoa nenhuma depois.
 */
async function travarPessoasDasReservas(tx: DbEmpresa, filtro: SQL): Promise<number> {
  const { rows } = await tx.execute<{ pessoa_id: string }>(
    sql`select distinct pessoa_id from reservas_credito where ${filtro} order by pessoa_id`,
  );
  if (!rows.length) return 0;
  const lista = `{${rows.map((r) => r.pessoa_id).join(',')}}`;
  await tx.execute(sql`
    select 1 from pessoas where id = any(${lista}::uuid[]) order by id for no key update`);
  return rows.length;
}

const listaUuid = (ids: readonly string[]) => `{${[...new Set(ids.map((i) => i.toLowerCase()))].join(',')}}`;

/** Os dias da reserva em uso na loja do terminal (D35; a mesma chave do vale). */
async function diasEmUso(tx: DbEmpresa, lojaId: string): Promise<number> {
  const dias = await lerConfiguracao<number | null>(tx, CHAVE_DIAS_MAX_OFFLINE, lojaId);
  return typeof dias === 'number' && dias > 0 ? dias : DIAS_RESERVA_EM_USO_PADRAO;
}

/** A resposta das rotas que gravam: a reserva como ficou e o crédito da pessoa depois dela (todas as vivas). */
async function resposta(
  tx: DbEmpresa,
  pessoa: PessoaCredito,
  r: LinhaReserva,
): Promise<RespostaReservaCredito> {
  const c = await creditoDa(tx, pessoa, null);
  return {
    reserva_id: r.id,
    pessoa_id: r.pessoa_id,
    venda_id: r.venda_id,
    pagamento_venda_id: r.pagamento_venda_id,
    valor: r.valor,
    status: r.status,
    expira_em: new Date(r.expira_em).toISOString(),
    em_uso_desde: r.em_uso_desde ? new Date(r.em_uso_desde).toISOString() : null,
    limite: c.limite,
    saldo_aberto: c.saldoAberto,
    reservado: c.reservado,
    disponivel: semSinal(c.livre),
  };
}

export class CreditoOnline {
  constructor(private readonly tenancy: Tenancy) {}

  /** `GET /sync/consultas/pessoas/:id/credito` (só leitura, fora da idempotência). */
  async consultar(pessoaId: string, pagamentoId: string | null = null): Promise<RespostaConsultaCredito> {
    return this.tenancy.cx().consulta(async (db) => {
      const pessoa = await lerPessoa(db, pessoaId);
      if (!pessoa) throw pessoaNaoEncontrada();
      const c = await creditoDa(db, pessoa, pagamentoId);
      const motivo = motivoBloqueio(pessoa, c);
      return {
        agora_servidor: new Date().toISOString(),
        pessoa_id: pessoa.id,
        limite: c.limite,
        limite_proprio: c.limiteProprio,
        saldo_aberto: c.saldoAberto,
        reservado: c.reservado,
        disponivel: semSinal(c.livre),
        saldo_vencido: c.saldoVencido,
        maior_atraso_dias: c.maiorAtrasoDias,
        atraso: c.atraso,
        dias_bloqueio_atraso: c.diasBloqueioAtraso,
        bloqueada: motivo !== null,
        motivo_bloqueio: motivo,
        calculado_em: c.calculadoEm ? c.calculadoEm.toISOString() : null,
        versao: c.versao,
      };
    });
  }

  /**
   * `POST …/credito/reservar`, dentro da transação da idempotência. Ordem: a pessoa e a forma lidas sem trava (o
   * bloqueio manual e a pessoa inativa recusam aqui); a pessoa travada; a reserva do mesmo pagamento (travada); o
   * pagamento que já chegou na venda; o bloqueio por atraso e o disponível; a gravação.
   */
  async reservar(
    { terminal, corpo, tx }: ContextoOnline<ReservarCredito>,
    pessoaId: string,
  ): Promise<RespostaReservaCredito> {
    const pessoa = await lerPessoa(tx, pessoaId);
    if (!pessoa) throw pessoaNaoEncontrada();
    const semTrava = bloqueioSemTrava(pessoa);
    if (semTrava) throw creditoBloqueado(pessoa.id, semTrava);
    if (corpo.forma_pagamento_id) await this.conferirForma(tx, corpo.forma_pagamento_id, pessoa);

    await travarPessoa(tx, pessoa.id);

    const { rows: existentes } = await tx.execute<LinhaReserva>(sql`
      select ${COLUNAS_RESERVA} from reservas_credito
       where pagamento_venda_id = ${corpo.pagamento_venda_id} for update`);
    const existente = existentes[0];
    if (
      existente &&
      (existente.terminal_id !== terminal.terminalId ||
        existente.pessoa_id !== pessoa.id ||
        existente.venda_id !== corpo.venda_id)
    ) {
      throw divergente('O pagamento já tem a reserva de outro caixa, cliente ou venda.', {
        pagamento_venda_id: corpo.pagamento_venda_id,
        motivo: 'outra_reserva',
      });
    }
    const { rows: gravados } = await tx.execute(sql`
      select 1 from pagamentos_venda where id = ${corpo.pagamento_venda_id} limit 1`);
    if (existente?.status === 'consumida' || gravados.length) {
      throw divergente('A venda deste pagamento já chegou à nuvem.', {
        pagamento_venda_id: corpo.pagamento_venda_id,
        motivo: 'consumida',
      });
    }

    const c = await creditoDa(tx, pessoa, corpo.pagamento_venda_id);
    if (bloqueadoPorAtraso(c.atraso, c.diasBloqueioAtraso)) throw creditoBloqueado(pessoa.id, 'atraso', c);
    if (!cabe(c, corpo.valor)) {
      throw limiteInsuficiente(pessoa.id, c, 'Limite de crédito do cliente insuficiente para este valor.');
    }

    const ttl = sql`now() + make_interval(mins => ${RESERVA_CREDITO_TTL_MINUTOS})`;
    const { rows } = existente
      ? await tx.execute<LinhaReserva>(sql`
          update reservas_credito
             set valor = ${corpo.valor}, status = 'ativa', expira_em = ${ttl}, em_uso_desde = null,
                 liberada_em = null, requisicao_id = ${terminal.cabecalhos.requisicaoId}, atualizado_em = now()
           where id = ${existente.id}
          returning ${COLUNAS_RESERVA}`)
      : await tx.execute<LinhaReserva>(sql`
          insert into reservas_credito (id, pessoa_id, terminal_id, loja_id, venda_id, pagamento_venda_id, valor,
                                        status, expira_em, requisicao_id)
          values (${uuidv7()}, ${pessoa.id}, ${terminal.terminalId}, ${terminal.lojaId}, ${corpo.venda_id},
                  ${corpo.pagamento_venda_id}, ${corpo.valor}, 'ativa', ${ttl}, ${terminal.cabecalhos.requisicaoId})
          returning ${COLUNAS_RESERVA}`);
    return resposta(tx, pessoa, rows[0]!);
  }

  /**
   * `PUT …/credito/reservas/:pagamento_venda_id/em-uso`: a reserva viva passa a valer `pdv.dias_max_offline` dias; a
   * vencida (ou já expirada) volta se o crédito ainda a cobre, com as mesmas recusas da reserva nova (o bloqueio e o
   * disponível); a consumida fica como está (a venda já chegou).
   */
  async emUso(
    { terminal, tx }: ContextoOnline<unknown>,
    pessoaId: string,
    pagamentoId: string,
  ): Promise<RespostaReservaCredito> {
    const { pessoa, reserva: r } = await this.reservaTravada(tx, terminal, pessoaId, pagamentoId);
    if (r.status === 'consumida') return resposta(tx, pessoa, r);
    if (r.status === 'liberada') {
      throw divergente('A reserva deste pagamento foi liberada.', {
        pagamento_venda_id: pagamentoId,
        motivo: 'liberada',
      });
    }
    if (!r.viva) {
      const c = await creditoDa(tx, pessoa, pagamentoId);
      const motivo = motivoBloqueio(pessoa, c);
      if (motivo) throw creditoBloqueado(pessoa.id, motivo, c);
      if (!cabe(c, r.valor)) {
        throw limiteInsuficiente(
          pessoa.id,
          c,
          'A reserva venceu e o limite de crédito do cliente já não cobre o valor.',
        );
      }
    }
    const dias = await diasEmUso(tx, terminal.lojaId);
    const { rows } = await tx.execute<LinhaReserva>(sql`
      update reservas_credito
         set status = 'ativa', em_uso_desde = coalesce(em_uso_desde, now()),
             expira_em = greatest(case when status = 'ativa' then expira_em end, now() + make_interval(days => ${dias})),
             atualizado_em = now()
       where id = ${r.id}
      returning ${COLUNAS_RESERVA}`);
    return resposta(tx, pessoa, rows[0]!);
  }

  /** `DELETE …/credito/reservas/:pagamento_venda_id`: a ativa passa a `liberada`; as outras ficam como estão. */
  async liberar(
    { terminal, tx }: ContextoOnline<unknown>,
    pessoaId: string,
    pagamentoId: string,
  ): Promise<RespostaReservaCredito> {
    const { pessoa, reserva: r } = await this.reservaTravada(tx, terminal, pessoaId, pagamentoId);
    if (r.status !== 'ativa') return resposta(tx, pessoa, r);
    const { rows } = await tx.execute<LinhaReserva>(sql`
      update reservas_credito set status = 'liberada', liberada_em = now(), atualizado_em = now()
       where id = ${r.id}
      returning ${COLUNAS_RESERVA}`);
    return resposta(tx, pessoa, rows[0]!);
  }

  /**
   * A forma informada na reserva (SYNC 14.1 item 1): ativa e de crédito (a prazo, crédito de funcionário ou boleto),
   * senão `400 REQUISICAO_INVALIDA` (defeito do caixa); a de crédito de funcionário só para quem tem a categoria.
   */
  private async conferirForma(tx: DbEmpresa, formaId: string, pessoa: PessoaCredito): Promise<void> {
    const { rows } = await tx.execute<{ credito: boolean; credito_funcionario: boolean }>(sql`
      select (f.a_prazo or f.credito_funcionario or f.e_boleto) as credito, f.credito_funcionario
        from formas_pagamento f
       where f.id = ${formaId} and f.ativa and f.excluido_em is null`);
    const forma = rows[0];
    if (!forma?.credito) {
      throw new ErroSync(
        'REQUISICAO_INVALIDA',
        'A forma de pagamento da reserva não é uma forma de crédito ativa.',
        {
          forma_pagamento_id: formaId,
        },
      );
    }
    if (forma.credito_funcionario && !pessoa.funcionario)
      throw creditoBloqueado(pessoa.id, 'nao_funcionario');
  }

  /**
   * A pessoa travada e a reserva do pagamento **deste terminal** para ela, travada (a pessoa antes da reserva). A de
   * outro terminal é a mesma 404 da que não existe: um caixa não mexe na reserva do outro.
   */
  private async reservaTravada(
    tx: DbEmpresa,
    terminal: TerminalAutenticado,
    pessoaId: string,
    pagamentoId: string,
  ): Promise<{ pessoa: PessoaCredito; reserva: LinhaReserva }> {
    const pessoa = await lerPessoa(tx, pessoaId);
    if (!pessoa) throw pessoaNaoEncontrada();
    await travarPessoa(tx, pessoa.id);
    const { rows } = await tx.execute<LinhaReserva>(sql`
      select ${COLUNAS_RESERVA} from reservas_credito
       where pagamento_venda_id = ${pagamentoId} and pessoa_id = ${pessoa.id} and terminal_id = ${terminal.terminalId}
       for update`);
    if (!rows[0]) {
      throw new ErroSync('NAO_ENCONTRADO', 'Reserva não encontrada para este pagamento.', {
        pagamento_venda_id: pagamentoId,
      });
    }
    return { pessoa, reserva: rows[0] };
  }
}

/** Linhas passadas a `expirada` por transação na tarefa por minuto (as vencidas mais antigas primeiro). */
export const LOTE_EXPIRACAO_RESERVAS_CREDITO = 5_000;

/**
 * O consumo no `venda.finalizada` (SYNC 10.1, 14.1): a reserva de cada pagamento da venda (também a vencida e a já
 * `expirada`, que deixaram de segurar o limite) passa a `consumida`, porque a venda a prazo já entrou no saldo aberto
 * da pessoa pela conta (o financeiro gerado, antes desta chamada), ou não é acompanhada por conta nenhuma (a integração
 * do financeiro desligada). **Quem chama não consome com o financeiro `pendente`**: sem conta, o `saldo_aberto` não tem
 * a venda, e a reserva `ativa` segue segurando o limite até vencer; o retroativo que gera a conta a consome depois
 * (`consumirReservasCreditoDaVenda`). Na transação do evento, com a 7300001 já presa; a pessoa antes da reserva (a
 * ordem das rotas). A `liberada` fica: o caixa removeu o pagamento, e o pagamento com o mesmo id que chegou na venda foi
 * gravado sem a reserva. Devolve quantas consumiu.
 */
export async function consumirReservasCredito(
  tx: DbEmpresa,
  pagamentoIds: readonly string[],
): Promise<number> {
  if (!pagamentoIds.length) return 0;
  return consumir(tx, sql`pagamento_venda_id = any(${listaUuid(pagamentoIds)}::uuid[])`);
}

/**
 * O consumo pelo retroativo (F4-B19; README da API › decisão 334): a venda do push que ficou com o financeiro
 * `pendente` manteve a reserva dos pagamentos; quando o reprocessamento gera a conta dela, as reservas dos pagamentos
 * gravados da venda (`pagamentos_venda`) passam a `consumida`, como no push. Na transação do lote, com a 7300001 presa;
 * a pessoa antes da reserva. Devolve quantas consumiu (zero na venda sem reserva, a do ERP e a já consumida).
 */
export async function consumirReservasCreditoDaVenda(tx: DbEmpresa, vendaId: string): Promise<number> {
  return consumir(
    tx,
    sql`pagamento_venda_id in (select id from pagamentos_venda where venda_id = ${vendaId.toLowerCase()})`,
  );
}

/** A `ativa` ou `expirada` do filtro passa a `consumida`, com as pessoas travadas antes (em ordem de id). */
async function consumir(tx: DbEmpresa, pagamentos: SQL): Promise<number> {
  const filtro = sql`${pagamentos} and status in ('ativa', 'expirada')`;
  if (!(await travarPessoasDasReservas(tx, filtro))) return 0;
  const r = await tx.execute(sql`
    update reservas_credito set status = 'consumida', consumida_em = now(), atualizado_em = now()
     where ${filtro}`);
  return r.rowCount ?? 0;
}

/**
 * O `venda.cancelada` forma B (SYNC 10.1, 14.1): a venda em andamento cancelada não existiu, então as reservas
 * `ativa` dela (pelo `venda_id`, também a do pagamento removido antes do cancelamento, e pelos pagamentos do payload)
 * passam a `liberada`, com as pessoas travadas antes. Devolve quantas liberou.
 */
export async function liberarReservasCreditoDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  pagamentoIds: readonly string[],
): Promise<number> {
  const filtro = sql`status = 'ativa' and (venda_id = ${vendaId.toLowerCase()}
    or pagamento_venda_id = any(${listaUuid(pagamentoIds)}::uuid[]))`;
  if (!(await travarPessoasDasReservas(tx, filtro))) return 0;
  const r = await tx.execute(sql`
    update reservas_credito set status = 'liberada', liberada_em = now(), atualizado_em = now()
     where ${filtro}`);
  return r.rowCount ?? 0;
}

/**
 * A tarefa por minuto (SYNC 14.1, 20.4): as reservas `ativa` vencidas passam a `expirada`, em lotes. Pega só as linhas
 * livres (`skip locked`), como a `expirarReservasVencidas` do vale: não espera a reserva que uma rota, um push ou o
 * heartbeat travou (a pessoa antes da reserva) e nunca entra num ciclo de travas com eles, nem com outra instância da
 * tarefa; a pulada vence no minuto seguinte. Não trava a pessoa: a vencida já não conta no reservado
 * (`expira_em > now()`), e marcá-la não muda disponível nenhum. `agora` só nos testes (o relógio injetado).
 */
export async function expirarReservasCreditoVencidas(
  db: DbEmpresa,
  agora?: Date,
  lote = LOTE_EXPIRACAO_RESERVAS_CREDITO,
): Promise<number> {
  const limite = agora ? sql`${agora.toISOString()}::timestamptz` : sql`now()`;
  const r = await db.execute(sql`
    update reservas_credito r set status = 'expirada', atualizado_em = now()
      from (select id from reservas_credito
             where status = 'ativa' and expira_em <= ${limite}
             order by expira_em
             limit ${lote}
             for update skip locked) v
     where r.id = v.id`);
  return r.rowCount ?? 0;
}

/**
 * `reservas_credito_em_uso` do heartbeat (SYNC 21.1): as reservas **vivas** deste terminal com esses pagamentos passam a
 * valer `pdv.dias_max_offline` dias, como o `em-uso` que falhou. A vencida não volta por aqui (sem o disponível e o
 * bloqueio conferidos na hora, quem decide é o `PUT …/em-uso`). Numa transação à parte, depois da do heartbeat (que
 * trava a linha do terminal); as pessoas travadas antes das reservas, em ordem de id.
 */
export async function estenderReservasCreditoEmUso(
  tenancy: Tenancy,
  terminal: TerminalAutenticado,
  pagamentoIds: readonly string[],
): Promise<number> {
  if (!pagamentoIds.length) return 0;
  return tenancy.cx().transacao(async (tx) => {
    const filtro = sql`terminal_id = ${terminal.terminalId}
      and pagamento_venda_id = any(${listaUuid(pagamentoIds)}::uuid[])
      and status = 'ativa' and expira_em > now()`;
    if (!(await travarPessoasDasReservas(tx, filtro))) return 0;
    const dias = await diasEmUso(tx, terminal.lojaId);
    const r = await tx.execute(sql`
      update reservas_credito
         set em_uso_desde = coalesce(em_uso_desde, now()),
             expira_em = greatest(expira_em, now() + make_interval(days => ${dias})), atualizado_em = now()
       where ${filtro}`);
    return r.rowCount ?? 0;
  });
}
