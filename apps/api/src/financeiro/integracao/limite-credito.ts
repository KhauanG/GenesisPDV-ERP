/**
 * O limite de crédito do cliente depois da venda a prazo (Fase 4, F4-B24; SYNC 14.3; ERP 7.2; F4-Q2 = D9, F4-Q11 = D304;
 * README da API › decisão 335):
 *
 * - **A reconciliação do caixa** (`alertarLimiteCreditoExcedido`, SYNC 14.3): o `venda.finalizada` **sempre** é
 *   aplicado (P6). Depois de o financeiro gerar as contas a receber das formas de crédito (a prazo, crédito de
 *   funcionário, boleto) e o recálculo refazer a projeção (`saldos_credito_pessoas`), a pessoa cujo saldo em aberto
 *   passou do limite efetivo (`pessoas.limite_compras ?? financeiro.limite_credito_padrao`, lido na hora) ganha o
 *   alerta `LIMITE_CREDITO_EXCEDIDO`: **um aberto por pessoa** (`limite_credito_excedido:<pessoa>`, `entidade =
 *   'pessoas'`), com as vendas envolvidas em `dados.vendas` (o terminal, a liberação `limite_credito` da venda e a
 *   reserva online consumida). A venda seguinte acima do limite, com o alerta ainda aberto, entra na lista do mesmo
 *   alerta e atualiza o limite, o saldo e o excedido. Severidade: `info` enquanto todas as vendas que entraram no
 *   alerta vieram com a liberação (ou com a confirmação do ERP), `aviso` a partir da primeira que não veio (a corrida
 *   dos caixas offline, D9), guardado em `dados.alguma_sem_liberacao` e não recalculado pela lista (que guarda só as
 *   últimas `VENDAS_NO_ALERTA_LIMITE`): o `aviso` só sai quando o alerta fecha. O ERP decide (cobrar, ajustar o limite,
 *   bloquear o crédito); a nuvem não bloqueia sozinha.
 * - **O fechamento automático** (`fecharAlertaLimiteCredito`): o recálculo do crédito (`recalcularCreditoPessoa`, a
 *   baixa, o estorno, o cancelamento da venda, a renegociação) e a alteração do limite no cadastro da pessoa conferem o
 *   saldo contra o limite de agora e fecham o alerta aberto quando ele cabe; quando ainda não cabe, refazem no alerta
 *   aberto o limite, o saldo, o excedido e a mensagem (a baixa parcial, o limite aumentado que não cobre o saldo), para
 *   a tela não mostrar números que já não valem. Pela chave de deduplicação (o índice único parcial dos abertos): o
 *   recálculo, que roda em toda baixa, não percorre a tabela de alertas.
 * - **O limite na venda do ERP** (`creditoParaVenda`, F4-Q11 = D304): o mesmo crédito da consulta do caixa
 *   (`creditoDa`, SYNC 14.1: o limite efetivo, o saldo em aberto, as reservas vivas dos caixas online) com o que a
 *   venda lança nele, e o motivo da recusa do Finalizar (o bloqueio no cadastro, o atraso, o valor acima do disponível).
 *
 * Travas: o alerta é lido e gravado com a linha da pessoa já presa nesta transação (o recálculo do financeiro a toma,
 * 7300001 → pessoa), então duas vendas da mesma pessoa não disputam o mesmo alerta. A venda do ERP trava a pessoa antes
 * de ler o crédito (a 7300001 já está presa pelo Finalizar), a mesma ordem do push e da reserva online.
 */
import {
  ALERTA_LIMITE_CREDITO_EXCEDIDO,
  chaveLimiteCreditoExcedido,
  dec,
  decTexto,
  type CreditoVendaErp,
  type MotivoLimiteVendaErp,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { creditoDa, lerPessoa, motivoBloqueio, semSinal } from '../../sync/online/credito-online.js';
import { gravarAlerta } from '../../sync/handlers/comum.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';

/**
 * As formas de crédito (a mesma condição de `FORMA_DE_CREDITO`, `credito-pessoas.ts`; repetida aqui porque o
 * `credito-pessoas.ts` importa este arquivo para o fechamento automático, e o ciclo de importação fica de fora). A
 * terceira cópia, em JS, é o `valorDeCredito` do `vendas/finalizar-erp.ts`: uma forma de crédito nova entra nas três.
 */
const FORMA_DE_CREDITO = sql`(f.a_prazo or f.credito_funcionario or f.e_boleto)`;

const reais = (v: string) => `R$ ${decTexto(v, 2).replace('.', ',')}`;

/** Quantas vendas o alerta guarda em `dados.vendas` (as mais recentes): o resto fica nas contas da pessoa. */
export const VENDAS_NO_ALERTA_LIMITE = 20;

/** O texto da resolução automática do `LIMITE_CREDITO_EXCEDIDO`. */
const RESOLUCAO_DENTRO_DO_LIMITE = 'O saldo em aberto do cliente voltou para dentro do limite de crédito.';

/** A venda que acabou de entrar no crédito da pessoa, como o alerta a guarda (`dados.vendas[]`). */
export interface VendaNoAlertaLimite {
  venda_id: string;
  numero_exibicao: string;
  loja_id: string;
  /** O número do caixa (0 = a venda do ERP). */
  numero_caixa: number;
  terminal_id: string | null;
  /** A venda trouxe a liberação `limite_credito` (o caixa) ou a confirmação de quem pode (o ERP). */
  liberada: boolean;
  /** A venda consumiu uma reserva de crédito do caixa online (F4-B23b): sem ela, o caixa vendeu offline. */
  com_reserva: boolean;
  /** O que esta venda pôs no crédito desta pessoa (as parcelas das formas de crédito das contas dela). */
  valor: string;
  registrada_em: string;
}

/** Os `dados` do `LIMITE_CREDITO_EXCEDIDO` (SYNC 14.3). */
interface DadosAlertaLimite {
  pessoa_id: string;
  pessoa_nome: string;
  limite: string;
  saldo_aberto: string;
  excedido: string;
  /**
   * Alguma venda que entrou neste alerta veio sem a liberação (a corrida dos caixas offline, D9): o `aviso`. Cumulativo
   * (a lista guarda só as últimas vendas); ausente nos alertas gravados antes dele, que caem na lista.
   */
  alguma_sem_liberacao?: boolean;
  vendas: VendaNoAlertaLimite[];
}

/** O que o `alertarLimiteCreditoExcedido` recebe da venda aplicada. */
export interface VendaDoLimite {
  vendaId: string;
  numeroExibicao: string;
  lojaId: string;
  numeroCaixa: number;
  terminalId: string | null;
  liberada: boolean;
}

/** O limite efetivo da pessoa agora: o dela, senão o padrão da empresa (`financeiro.limite_credito_padrao`). */
async function limiteEfetivo(tx: DbEmpresa, limiteCompras: string | null): Promise<string> {
  return decTexto(
    limiteCompras ?? (await lerConfiguracao<string>(tx, 'financeiro.limite_credito_padrao')) ?? '0',
    2,
  );
}

/**
 * SYNC 14.3: depois do financeiro **gerado** da venda (as contas a receber e o recálculo do crédito, na mesma
 * transação), abre ou atualiza o `LIMITE_CREDITO_EXCEDIDO` de cada pessoa das contas a receber das formas de crédito da
 * venda cujo saldo em aberto passou do limite. Devolve se algum alerta é **novo** (para a lista do resultado do evento).
 * Nunca recusa: só lê a projeção e grava o alerta.
 */
export async function alertarLimiteCreditoExcedido(tx: DbEmpresa, venda: VendaDoLimite): Promise<boolean> {
  // As pessoas do crédito desta venda (a conta já está na pessoa canônica) e o que a venda pôs no crédito de cada uma.
  const { rows: pessoas } = await tx.execute<{ pessoa_id: string; valor: string }>(sql`
    select c.pessoa_id, sum(p.valor_liquido)::numeric(15,2)::text as valor
      from contas_financeiras c
      join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
     where c.venda_id = ${venda.vendaId} and c.tipo = 'receber' and c.pessoa_id is not null
       and c.excluido_em is null and ${FORMA_DE_CREDITO}
     group by c.pessoa_id
     order by c.pessoa_id`);
  let novo = false;
  for (const { pessoa_id: pessoaId, valor } of pessoas) {
    const { rows } = await tx.execute<{
      nome: string;
      limite_compras: string | null;
      saldo_aberto: string | null;
      com_reserva: boolean;
    }>(sql`
      select p.nome, p.limite_compras::text as limite_compras, s.saldo_aberto::text as saldo_aberto,
             exists (select 1 from reservas_credito r
                      where r.venda_id = ${venda.vendaId} and r.status = 'consumida'
                        and r.excluido_em is null) as com_reserva
        from pessoas p
        left join saldos_credito_pessoas s on s.pessoa_id = p.id and s.excluido_em is null
       where p.id = ${pessoaId}`);
    const p = rows[0];
    if (!p) continue;
    const limite = await limiteEfetivo(tx, p.limite_compras);
    const saldo = decTexto(p.saldo_aberto ?? '0', 2);
    if (dec(saldo).lte(dec(limite))) continue;
    const entrada: VendaNoAlertaLimite = {
      venda_id: venda.vendaId.toLowerCase(),
      numero_exibicao: venda.numeroExibicao,
      loja_id: venda.lojaId,
      numero_caixa: venda.numeroCaixa,
      terminal_id: venda.terminalId,
      liberada: venda.liberada,
      com_reserva: p.com_reserva,
      valor: decTexto(valor, 2),
      registrada_em: new Date().toISOString(),
    };
    if (await gravarOuAtualizar(tx, pessoaId, p.nome, limite, saldo, entrada, venda.lojaId)) novo = true;
  }
  return novo;
}

/**
 * O texto do alerta com o que ele tem agora (o saldo, o limite, a última venda). A frase do saldo é do presente ("está
 * acima"): o fechamento automático a refaz depois de uma baixa parcial ou de um limite novo que ainda não cobre o saldo.
 */
function textos(nome: string, limite: string, saldo: string, vendas: readonly VendaNoAlertaLimite[]) {
  const excedido = decTexto(dec(saldo).minus(dec(limite)), 2);
  const ultima = vendas[vendas.length - 1]!;
  const origem =
    ultima.numero_caixa === 0
      ? `na venda ${ultima.numero_exibicao} do ERP`
      : `na venda ${ultima.numero_exibicao} do caixa ${ultima.numero_caixa}`;
  const como = ultima.liberada
    ? ultima.numero_caixa === 0
      ? ', com a confirmação de quem pode alterar o crédito'
      : ', com a liberação do supervisor'
    : ultima.com_reserva
      ? ''
      : ', sem a confirmação online (o caixa estava sem internet)';
  return {
    excedido,
    titulo: `Cliente ${nome} acima do limite de crédito`.slice(0, 150),
    mensagem:
      `O saldo em aberto (${reais(saldo)}) está acima do limite de crédito (${reais(limite)}) em ` +
      `${reais(excedido)}. Passou do limite ${origem}${como}.` +
      (vendas.length > 1
        ? ` São ${vendas.length} vendas acima do limite enquanto o alerta está aberto.`
        : '') +
      ' A venda foi aceita: decida no cadastro do cliente (cobrar, ajustar o limite ou bloquear o crédito). O alerta ' +
      'fecha sozinho quando o saldo voltar para dentro do limite.',
  };
}

/** O `LIMITE_CREDITO_EXCEDIDO` aberto da pessoa, preso (pela chave: o índice único parcial dos abertos). */
async function alertaAberto(
  tx: DbEmpresa,
  pessoaId: string,
): Promise<{ id: string; dados: DadosAlertaLimite | null } | undefined> {
  const { rows } = await tx.execute<{ id: string; dados: DadosAlertaLimite | null }>(sql`
    select id, dados from alertas
     where chave_deduplicacao = ${chaveLimiteCreditoExcedido(pessoaId)} and tipo = ${ALERTA_LIMITE_CREDITO_EXCEDIDO}
       and resolvido_em is null and excluido_em is null
     for update`);
  return rows[0];
}

/** Grava o alerta da pessoa, ou acrescenta a venda ao aberto (a linha da pessoa está presa). Devolve se é novo. */
async function gravarOuAtualizar(
  tx: DbEmpresa,
  pessoaId: string,
  nome: string,
  limite: string,
  saldo: string,
  entrada: VendaNoAlertaLimite,
  lojaId: string,
): Promise<boolean> {
  const chave = chaveLimiteCreditoExcedido(pessoaId);
  const aberto = await alertaAberto(tx, pessoaId);
  const anteriores = (aberto?.dados?.vendas ?? []).filter((v) => v.venda_id !== entrada.venda_id);
  const vendas = [...anteriores, entrada].slice(-VENDAS_NO_ALERTA_LIMITE);
  const t = textos(nome, limite, saldo, vendas);
  // `info` só enquanto todas as vendas que entraram no alerta vieram com a liberação; uma sem ela (a corrida offline)
  // faz `aviso` até o alerta fechar, mesmo quando sai da lista (que guarda só as últimas). O alerta gravado antes do
  // indicador cumulativo cai na lista que tem.
  const algumaSemLiberacao =
    (aberto?.dados?.alguma_sem_liberacao ?? (aberto?.dados?.vendas ?? []).some((v) => !v.liberada)) ||
    !entrada.liberada;
  const severidade = algumaSemLiberacao ? 'aviso' : 'info';
  const dados: DadosAlertaLimite = {
    pessoa_id: pessoaId,
    pessoa_nome: nome,
    limite,
    saldo_aberto: saldo,
    excedido: t.excedido,
    alguma_sem_liberacao: algumaSemLiberacao,
    vendas,
  };
  if (aberto) {
    await tx.execute(sql`
      update alertas
         set severidade = ${severidade}, titulo = ${t.titulo}, mensagem = ${t.mensagem},
             dados = ${JSON.stringify(dados)}::jsonb, atualizado_em = now()
       where id = ${aberto.id}`);
    return false;
  }
  return gravarAlerta(tx, {
    tipo: ALERTA_LIMITE_CREDITO_EXCEDIDO,
    severidade,
    titulo: t.titulo,
    mensagem: t.mensagem,
    lojaId,
    entidade: 'pessoas',
    registroId: pessoaId,
    dados,
    chaveDeduplicacao: chave,
  });
}

/**
 * Fecha o `LIMITE_CREDITO_EXCEDIDO` aberto da pessoa quando o saldo em aberto cabe no limite de agora; quando ainda não
 * cabe, refaz no aberto o limite, o saldo, o excedido e a mensagem (só se mudaram). Com o `credito` (o recálculo, que
 * acabou de calcular os dois), sem leitura da projeção; sem ele (o cadastro que mudou o limite), lê a projeção e o
 * limite efetivo. Devolve se fechou.
 */
export async function fecharAlertaLimiteCredito(
  tx: DbEmpresa,
  pessoaId: string,
  credito?: { saldoAberto: string; limite: string },
): Promise<boolean> {
  let c = credito;
  if (!c) {
    const { rows } = await tx.execute<{ limite_compras: string | null; saldo_aberto: string | null }>(sql`
      select p.limite_compras::text as limite_compras, s.saldo_aberto::text as saldo_aberto
        from pessoas p
        left join saldos_credito_pessoas s on s.pessoa_id = p.id and s.excluido_em is null
       where p.id = ${pessoaId}`);
    const p = rows[0];
    if (!p) return false;
    c = { saldoAberto: p.saldo_aberto ?? '0', limite: await limiteEfetivo(tx, p.limite_compras) };
  }
  if (dec(c.saldoAberto).gt(dec(c.limite))) {
    await atualizarAlertaAberto(tx, pessoaId, decTexto(c.limite, 2), decTexto(c.saldoAberto, 2));
    return false;
  }
  const { rows } = await tx.execute<{ id: string }>(sql`
    update alertas
       set resolvido_em = now(), resolucao = ${RESOLUCAO_DENTRO_DO_LIMITE}, atualizado_em = now()
     where chave_deduplicacao = ${chaveLimiteCreditoExcedido(pessoaId)}
       and tipo = ${ALERTA_LIMITE_CREDITO_EXCEDIDO} and resolvido_em is null and excluido_em is null
    returning id`);
  return rows.length > 0;
}

/**
 * O saldo ainda acima do limite (a baixa parcial, o estorno, o limite novo que não cobre): o alerta aberto fica, com o
 * limite, o saldo e o excedido de agora nos `dados` e na mensagem (SYNC 14.3). A severidade e as vendas não mudam.
 */
async function atualizarAlertaAberto(tx: DbEmpresa, pessoaId: string, limite: string, saldo: string) {
  const aberto = await alertaAberto(tx, pessoaId);
  const d = aberto?.dados;
  if (!aberto || !d?.vendas?.length) return;
  if (d.limite === limite && d.saldo_aberto === saldo) return;
  const t = textos(d.pessoa_nome, limite, saldo, d.vendas);
  const dados: DadosAlertaLimite = { ...d, limite, saldo_aberto: saldo, excedido: t.excedido };
  await tx.execute(sql`
    update alertas
       set titulo = ${t.titulo}, mensagem = ${t.mensagem}, dados = ${JSON.stringify(dados)}::jsonb,
           atualizado_em = now()
     where id = ${aberto.id}`);
}

/**
 * O crédito do cliente para a venda do ERP (F4-Q11 = D304): o crédito da consulta do caixa com o valor que a venda lança
 * nas formas de crédito, e o motivo da recusa (o primeiro que vale: o bloqueio no cadastro, o atraso acima de
 * `financeiro.dias_bloqueio_atraso`, o valor acima do disponível). `null` quando a pessoa não existe. Com `travar`, a
 * linha da pessoa com `for no key update` antes de ler (o Finalizar, com a 7300001 já presa: a mesma ordem do push e
 * da reserva online, e duas vendas do mesmo cliente não passam as duas pelo mesmo disponível); a prévia lê sem trava.
 */
export async function creditoParaVenda(
  tx: DbEmpresa,
  clienteId: string,
  aPrazo: string,
  opcoes: { travar: boolean },
): Promise<CreditoVendaErp | null> {
  const pessoa = await lerPessoa(tx, clienteId);
  if (!pessoa) return null;
  if (opcoes.travar) await tx.execute(sql`select 1 from pessoas where id = ${pessoa.id} for no key update`);
  const c = await creditoDa(tx, pessoa, null);
  // Os bloqueios do caixa (`motivoBloqueio`, SYNC 14.1): a regra nova de bloqueio entra lá e vale aqui também. A
  // pessoa inativa o rascunho já recusa antes; se chegar, fica como o bloqueio do cadastro.
  const bloqueio = motivoBloqueio(pessoa, c);
  const motivo: MotivoLimiteVendaErp | null =
    bloqueio === 'atraso' ? 'atraso' : bloqueio ? 'manual' : dec(aPrazo).gt(dec(c.livre)) ? 'limite' : null;
  return {
    pessoaId: pessoa.id,
    limite: c.limite,
    limiteProprio: c.limiteProprio,
    saldoAberto: c.saldoAberto,
    reservado: c.reservado,
    disponivel: semSinal(c.livre),
    aPrazo: decTexto(aPrazo, 2),
    atraso: c.atraso,
    diasBloqueioAtraso: c.diasBloqueioAtraso,
    motivo,
  };
}

/**
 * O crédito como a sessão pode vê-lo (D306: o a receber do cliente é de quem tem `contas_receber.ver`, como o bloco
 * Crédito do resumo financeiro da pessoa): sem a permissão, a prévia e o 422 do Finalizar levam só o que a tela precisa
 * para decidir (o limite, o disponível, o que a venda põe no crédito e o motivo), sem o saldo em aberto, o reservado
 * nos caixas e os dias de atraso. A auditoria da passagem guarda o crédito inteiro.
 */
export function creditoVisivel(c: CreditoVendaErp, verReceber: boolean): CreditoVendaErp {
  return verReceber ? c : { ...c, saldoAberto: null, reservado: null, atraso: null };
}

/**
 * A frase do motivo (o aviso da prévia, a recusa do Finalizar e a auditoria da passagem), com o que o crédito traz: o
 * reduzido (`creditoVisivel`) não cita o saldo em aberto, o reservado nem os dias de atraso.
 */
export function textoLimiteCredito(c: CreditoVendaErp): string {
  if (c.motivo === 'manual') return 'O cliente está bloqueado para o crédito no cadastro';
  if (c.motivo === 'atraso')
    return c.atraso === null
      ? `O cliente tem parcela vencida há mais que os ${c.diasBloqueioAtraso} dia(s) que bloqueiam o crédito`
      : `O cliente tem parcela vencida há ${c.atraso} dia(s), mais que os ${c.diasBloqueioAtraso} que bloqueiam o crédito`;
  const aberto = c.saldoAberto === null ? '' : `, em aberto ${reais(c.saldoAberto)}`;
  const reservado =
    c.reservado !== null && dec(c.reservado).gt(0) ? `, reservado nos caixas ${reais(c.reservado)}` : '';
  return (
    `O valor a prazo (${reais(c.aPrazo)}) passa do disponível do cliente (${reais(c.disponivel)}: limite ` +
    `${reais(c.limite)}${aberto}${reservado})`
  );
}
