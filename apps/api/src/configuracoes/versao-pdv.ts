import {
  chaveDaForma,
  chaveLigada,
  CODIGO_TERMINAIS_DESATUALIZADOS,
  CONFIGURACOES_POR_CHAVE,
  temVersaoPdv,
  VERSAO_PDV_DA_CHAVE,
  VERSAO_PDV_DA_FORMA,
  valorGravadoValido,
  NOME_RECURSO_COM_TRAVA,
  type ChaveComTerminaisDesatualizados,
  type RecursoAcimaDaVersao,
  type TipoFormaPagamento,
  type VersaoPdvDaChave,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import {
  caixas,
  configuracoes,
  formasPagamento,
  formasPagamentoLojas,
  lojas,
  terminais,
} from '../database/empresa/schema/index.js';
import { compararVersoes } from '../sync/versoes-app.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { valorJson } from './valores.js';

/** Terminal que ainda vende (o `desativando` continua sendo o do caixa durante a substituição, SYNC 3.4). */
export interface TerminalAtivo {
  id: string;
  lojaId: string;
  lojaNome: string | null;
  numeroCaixa: number;
  descricao: string | null;
  versaoApp: string | null;
}

/**
 * Os terminais ativos (`ativo` e `desativando`; o revogado e o que ainda provisiona não vendem), de todas as lojas ou
 * só das pedidas, por loja e caixa. A versão é a do último heartbeat (`terminais.versao_app`).
 */
export async function terminaisAtivos(db: DbEmpresa, lojaIds?: readonly string[]): Promise<TerminalAtivo[]> {
  if (lojaIds && !lojaIds.length) return [];
  return db
    .select({
      id: terminais.id,
      lojaId: terminais.lojaId,
      lojaNome: lojas.nome,
      numeroCaixa: caixas.numero,
      descricao: terminais.descricao,
      versaoApp: terminais.versaoApp,
    })
    .from(terminais)
    .innerJoin(caixas, eq(caixas.id, terminais.caixaId))
    .leftJoin(lojas, eq(lojas.id, terminais.lojaId))
    .where(
      and(
        inArray(terminais.status, ['ativo', 'desativando']),
        isNull(terminais.excluidoEm),
        lojaIds ? inArray(terminais.lojaId, [...lojaIds]) : undefined,
      ),
    )
    .orderBy(asc(lojas.nome), asc(caixas.numero));
}

/** Abaixo da versão, ou sem versão conhecida (nunca mandou o handshake com ela). */
export const abaixoDaVersao = (t: { versaoApp: string | null }, versao: string) =>
  !t.versaoApp || compararVersoes(t.versaoApp, versao) < 0;

/**
 * Quem vê os detalhes dos terminais (id, caixa, descrição, versão): quem tem "PDVs/Terminais: Ver", a permissão da
 * listagem de terminais, ou "Configurações: Editar", a de quem grava a chave e já recebe a lista na trava e na guarda
 * das variações. Só com `configuracoes.ver` vai a contagem (`semDetalhes`), como a prontidão faz sem `terminais.ver`.
 */
export const veDetalhesTerminais = (sessao: SessaoErp) =>
  sessao.permissoes.has('terminais.ver') || sessao.permissoes.has('configuracoes.editar');

/**
 * Os terminais da lista abaixo da versão da chave, com os detalhes só das lojas permitidas ao usuário (ERP 2.1); os das
 * outras lojas entram só na contagem, sem nome de loja, caixa, descrição nem versão (a regra da decisão 181). Sem
 * `veDetalhesTerminais`, os das lojas permitidas também vão só na contagem (`semDetalhes`).
 */
export function chaveComDesatualizados(
  sessao: SessaoErp,
  chave: string,
  ativos: readonly TerminalAtivo[],
  // A da forma de pagamento (F3-B51, `VERSAO_PDV_DA_FORMA`) vem de fora; a da chave, do catálogo.
  versaoDaChave: VersaoPdvDaChave = VERSAO_PDV_DA_CHAVE[chave]!,
): ChaveComTerminaisDesatualizados {
  const { versao, trava } = versaoDaChave;
  const antigos = ativos.filter((t) => abaixoDaVersao(t, versao));
  const permitidos = antigos.filter((t) => lojaPermitida(sessao, t.lojaId));
  const detalhes = veDetalhesTerminais(sessao);
  return {
    chave,
    versaoMinima: versao,
    trava,
    terminais: detalhes ? permitidos.map(({ lojaId: _lojaId, ...t }) => t) : [],
    outrasLojas: antigos.length - permitidos.length,
    ...(detalhes ? {} : { semDetalhes: permitidos.length }),
  };
}

/**
 * Trava dura por versão (F3-B12; plano da Fase 3 › Padrões): ligar uma chave com `trava` é recusado (422
 * `REGRA_NEGOCIO`, `detalhes.codigo = 'TERMINAIS_DESATUALIZADOS'` com a lista) enquanto houver terminal ativo abaixo da
 * versão numa loja em que o valor efetivo **passa** de desligado a ligado com esta gravação. Na empresa, são as lojas
 * sem valor próprio válido; na loja, só ela (inclusive o "Herdar" que traz a empresa ligada). Desligar, e regravar o
 * que já estava ligado, sempre pode. Roda dentro da transação da gravação, que já tem a 7300001 (`travaVersao`): duas
 * gravações de configuração não se cruzam. O terminal ativado **depois** com um PDV antigo não é barrado aqui (a
 * versão mínima do canal é quem segura a ativação), e é por isso que o ERP mostra o aviso de versão mesmo com a chave
 * ligada.
 */
export async function conferirTravaVersao(
  tx: DbEmpresa,
  sessao: SessaoErp,
  lojaId: string | null,
  valores: Record<string, unknown>,
): Promise<void> {
  const chaves = Object.keys(valores).filter((c) => temVersaoPdv(c) && VERSAO_PDV_DA_CHAVE[c]!.trava);
  if (!chaves.length) return;
  const linhas = (
    await tx
      .select({
        chave: configuracoes.chave,
        escopo: configuracoes.escopo,
        lojaId: configuracoes.lojaId,
        valor: valorJson,
      })
      .from(configuracoes)
      .leftJoin(lojas, eq(lojas.id, configuracoes.lojaId))
      .where(
        and(inArray(configuracoes.chave, chaves), isNull(configuracoes.excluidoEm), isNull(lojas.excluidoEm)),
      )
  ).filter((l) => valorGravadoValido(l.chave, l.valor));
  const todasLojas = lojaId
    ? [lojaId]
    : (await tx.select({ id: lojas.id }).from(lojas).where(isNull(lojas.excluidoEm))).map((l) => l.id);
  const bloqueadas: ChaveComTerminaisDesatualizados[] = [];
  for (const chave of chaves) {
    const padrao = CONFIGURACOES_POR_CHAVE.get(chave)!.padrao;
    const empresa = linhas.find((l) => l.chave === chave && l.escopo === 'empresa');
    const daLoja = (id: string) =>
      linhas.find((l) => l.chave === chave && l.escopo === 'loja' && l.lojaId === id);
    const novo = valores[chave];
    const lojasLigando = todasLojas.filter((id) => {
      const propria = daLoja(id);
      const antes = propria ? propria.valor : empresa ? empresa.valor : padrao;
      // A empresa não muda a loja com valor próprio; a loja com `null` volta a herdar a empresa.
      const depois = lojaId
        ? novo !== null
          ? novo
          : empresa
            ? empresa.valor
            : padrao
        : propria
          ? propria.valor
          : (novo ?? padrao);
      return !chaveLigada(antes) && chaveLigada(depois);
    });
    if (!lojasLigando.length) continue;
    const r = chaveComDesatualizados(sessao, chave, await terminaisAtivos(tx, lojasLigando));
    if (r.terminais.length || r.outrasLojas || r.semDetalhes) bloqueadas.push(r);
  }
  if (!bloqueadas.length) return;
  const campos = Object.fromEntries(
    bloqueadas.map((b) => {
      const n = b.terminais.length + b.outrasLojas + (b.semDetalhes ?? 0);
      return [
        b.chave,
        [
          `Só liga com todos os caixas no PDV ${b.versaoMinima} ou mais novo: ${n} caixa(s) desatualizado(s). ` +
            'Atualize ou desative esses caixas antes.',
        ],
      ];
    }),
  );
  throw new ErroApi(
    'REGRA_NEGOCIO',
    'Há caixas com o PDV antigo: a configuração mudaria o preço ou o pagamento só nos caixas novos.',
    { campos, detalhes: { codigo: CODIGO_TERMINAIS_DESATUALIZADOS, chaves: bloqueadas } },
  );
}

/** O estado da forma de pagamento que a trava por versão olha (F3-B51): o tipo, se vale no PDV e as lojas. */
export interface FormaParaTrava {
  tipoForma: TipoFormaPagamento;
  ativa: boolean;
  usaPdv: boolean;
  /** Lojas dos vínculos vivos; vazio = todas. */
  lojaIds: readonly string[];
}

/**
 * Trava por versão na forma de pagamento (F3-B51; D237): a baixa interna é uma forma, não uma chave, e a
 * `VERSAO_PDV_DA_CHAVE` não a cobre. A gravação que **passa** a oferecer no PDV (ativa e com "Usa no PDV") uma forma de
 * tipo com trava (`VERSAO_PDV_DA_FORMA`: o `consumo_interno`, na R4) numa loja é recusada (422 `REGRA_NEGOCIO`,
 * `detalhes.codigo = 'TERMINAIS_DESATUALIZADOS'` com a lista, pela mesma regra de detalhes da trava das chaves)
 * enquanto houver terminal ativo abaixo da versão nessa loja; a forma sem loja vale em todas, inclusive as novas.
 * Desativar, tirar loja e regravar o que já valia sempre pode (só as lojas que **entram** contam). `antes` nulo = forma
 * nova. O erro vai no campo que fez a forma passar a valer (Ativa, "Usa no PDV", o tipo ou as lojas). Roda na
 * transação da gravação, que já tem a 7300001 (`travaVersao`).
 */
export async function conferirTravaVersaoForma(
  tx: DbEmpresa,
  sessao: SessaoErp,
  antes: FormaParaTrava | null,
  depois: FormaParaTrava,
): Promise<void> {
  const versaoDaForma = VERSAO_PDV_DA_FORMA[depois.tipoForma];
  if (!versaoDaForma?.trava || !depois.ativa || !depois.usaPdv) return;
  const todas = async () =>
    (await tx.select({ id: lojas.id }).from(lojas).where(isNull(lojas.excluidoEm))).map((l) => l.id);
  const oferecidaEm = async (f: FormaParaTrava): Promise<string[]> =>
    f.tipoForma === depois.tipoForma && f.ativa && f.usaPdv
      ? f.lojaIds.length
        ? [...f.lojaIds]
        : await todas()
      : [];
  const jaValia = new Set(antes ? await oferecidaEm(antes) : []);
  const entrando = (await oferecidaEm(depois)).filter((l) => !jaValia.has(l));
  if (!entrando.length) return;
  const r = chaveComDesatualizados(
    sessao,
    chaveDaForma(depois.tipoForma),
    await terminaisAtivos(tx, entrando),
    versaoDaForma,
  );
  const n = r.terminais.length + r.outrasLojas + (r.semDetalhes ?? 0);
  if (!n) return;
  const campo =
    antes === null || antes.tipoForma !== depois.tipoForma
      ? 'tipoForma'
      : !antes.ativa
        ? 'ativa'
        : !antes.usaPdv
          ? 'usaPdv'
          : 'lojaIds';
  throw new ErroApi(
    'REGRA_NEGOCIO',
    `Há caixas com o PDV antigo: a forma só passa a valer no caixa com todos os caixas das lojas dela no PDV ` +
      `${r.versaoMinima} ou mais novo (${n} caixa(s) desatualizado(s)).`,
    {
      campos: {
        [campo]: [
          `Só vale no PDV com todos os caixas das lojas dela no PDV ${r.versaoMinima} ou mais novo: ${n} caixa(s) ` +
            'desatualizado(s). Atualize ou desative esses caixas antes.',
        ],
      },
      detalhes: { codigo: CODIGO_TERMINAIS_DESATUALIZADOS, chaves: [r] },
    },
  );
}

/**
 * Os recursos com trava **já ligados** em cada loja viva (F3-B52c; D239; README da API › decisão 279): as chaves com
 * `trava` da `VERSAO_PDV_DA_CHAVE` com o valor efetivo ligado na loja (o da loja, senão o da empresa, senão o padrão,
 * a mesma conta da `conferirTravaVersao`) e as formas de tipo com trava da `VERSAO_PDV_DA_FORMA` oferecidas no PDV
 * (ativa, "Usa no PDV", não excluída) na loja (o vínculo de loja nula vale em todas). Calculado a cada leitura: não há
 * linha de alerta para abrir nem fechar.
 */
export async function recursosComTravaPorLoja(db: DbEmpresa): Promise<Map<string, RecursoAcimaDaVersao[]>> {
  const todasLojas = (await db.select({ id: lojas.id }).from(lojas).where(isNull(lojas.excluidoEm))).map(
    (l) => l.id,
  );
  const porLoja = new Map<string, RecursoAcimaDaVersao[]>(todasLojas.map((id) => [id, []]));
  const chaves = Object.keys(VERSAO_PDV_DA_CHAVE).filter((c) => VERSAO_PDV_DA_CHAVE[c]!.trava);
  if (chaves.length) {
    const linhas = (
      await db
        .select({
          chave: configuracoes.chave,
          escopo: configuracoes.escopo,
          lojaId: configuracoes.lojaId,
          valor: valorJson,
        })
        .from(configuracoes)
        .leftJoin(lojas, eq(lojas.id, configuracoes.lojaId))
        .where(
          and(
            inArray(configuracoes.chave, chaves),
            isNull(configuracoes.excluidoEm),
            isNull(lojas.excluidoEm),
          ),
        )
    ).filter((l) => valorGravadoValido(l.chave, l.valor));
    for (const chave of chaves) {
      const padrao = CONFIGURACOES_POR_CHAVE.get(chave)!.padrao;
      const empresa = linhas.find((l) => l.chave === chave && l.escopo === 'empresa');
      for (const lojaId of todasLojas) {
        const propria = linhas.find((l) => l.chave === chave && l.escopo === 'loja' && l.lojaId === lojaId);
        const efetivo = propria ? propria.valor : empresa ? empresa.valor : padrao;
        if (chaveLigada(efetivo))
          porLoja.get(lojaId)!.push({
            recurso: chave,
            nome: NOME_RECURSO_COM_TRAVA[chave] ?? chave,
            versao: VERSAO_PDV_DA_CHAVE[chave]!.versao,
          });
      }
    }
  }
  const tipos = (Object.keys(VERSAO_PDV_DA_FORMA) as TipoFormaPagamento[]).filter(
    (t) => VERSAO_PDV_DA_FORMA[t]!.trava,
  );
  if (tipos.length) {
    const formas = await db
      .select({
        id: formasPagamento.id,
        descricao: formasPagamento.descricao,
        tipoForma: formasPagamento.tipoForma,
        lojaId: formasPagamentoLojas.lojaId,
      })
      .from(formasPagamento)
      .innerJoin(
        formasPagamentoLojas,
        and(
          eq(formasPagamentoLojas.formaPagamentoId, formasPagamento.id),
          isNull(formasPagamentoLojas.excluidoEm),
        ),
      )
      .where(
        and(
          inArray(formasPagamento.tipoForma, tipos),
          eq(formasPagamento.ativa, true),
          eq(formasPagamento.usaPdv, true),
          isNull(formasPagamento.excluidoEm),
        ),
      )
      .orderBy(asc(formasPagamento.descricao));
    const vistas = new Set<string>();
    for (const f of formas) {
      const recurso = `forma:${f.id}`;
      for (const lojaId of f.lojaId === null ? todasLojas : [f.lojaId]) {
        const lista = porLoja.get(lojaId);
        if (!lista || vistas.has(`${recurso}|${lojaId}`)) continue;
        vistas.add(`${recurso}|${lojaId}`);
        lista.push({
          recurso,
          nome: `Forma de pagamento ${f.descricao}`,
          versao: VERSAO_PDV_DA_FORMA[f.tipoForma as TipoFormaPagamento]!.versao,
        });
      }
    }
  }
  return porLoja;
}

/** Os recursos ligados na loja que o terminal, pela versão do último heartbeat, não entende. */
export const recursosAcimaDoTerminal = (
  porLoja: ReadonlyMap<string, readonly RecursoAcimaDaVersao[]>,
  t: { lojaId: string; versaoApp: string | null },
): RecursoAcimaDaVersao[] => (porLoja.get(t.lojaId) ?? []).filter((r) => abaixoDaVersao(t, r.versao));

/**
 * Os terminais ativos (de todas as lojas ou só das pedidas) abaixo da versão de algum recurso com trava já ligado na
 * loja deles (F3-B52c; D239): o caixa cobra diferente dos atualizados, porque foi ativado antes da trava, ou depois
 * com um instalador antigo e sem a versão mínima marcada. É o aviso do Dashboard.
 */
export async function terminaisAbaixoDeRecursoLigado(
  db: DbEmpresa,
  lojaIds?: readonly string[],
): Promise<Array<TerminalAtivo & { recursos: RecursoAcimaDaVersao[] }>> {
  const ativos = await terminaisAtivos(db, lojaIds);
  if (!ativos.length) return [];
  const porLoja = await recursosComTravaPorLoja(db);
  return ativos
    .map((t) => ({ ...t, recursos: recursosAcimaDoTerminal(porLoja, t) }))
    .filter((t) => t.recursos.length > 0);
}
