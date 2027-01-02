/**
 * O reprocessamento **retroativo** do financeiro, modo gerar (Fase 4, F4-B19; ERP 14.10; plano da Fase 4 › F4-B19;
 * README da API › decisão 327): o passado da loja (desde a Fase 1) ganha o financeiro que a integração online teria
 * gravado, pelos **mesmos geradores** do caixa e do ERP (F4-B15..B18), e só o que falta. A tarefa
 * `reprocessar_financeiro` ("Gerar o financeiro do passado", aba Financeiro de Configurações) e o
 * `db:reprocessar-financeiro` chamam `reprocessarFinanceiro` com o seu jeito de abrir a transação do lote.
 *
 * - **As fases, em ordem** (`FASES_RETROATIVO_FINANCEIRO`): as vendas finalizadas (caixa e ERP; a cancelada gera o
 *   original e, logo depois, na mesma transação, o estorno), a consolidação das sessões fechadas, as aberturas, os
 *   reforços e as sangrias, os cancelamentos de novo (o da venda quitada **por sessão** só estorna depois de a sessão
 *   consolidar), as devoluções pelo ERP (o dinheiro devolvido e o a prazo abatido), as trocas em dinheiro no caixa, os
 *   resgates de vale em dinheiro e as conferências (a revisão atual da quebra/sobra). Os recebimentos de crediário no
 *   caixa (F4-B25) vêm logo depois das vendas, que geram as parcelas que eles baixam, pelo mesmo
 *   `aplicarFinanceiroDoRecebimento` do push, marcado na auditoria do recebimento (`editar`); o cancelado (F4-B25b) pelo
 *   `cancelarFinanceiroDoRecebimento`, que desfaz o que ele gerou antes (decisão 338). As notas de entrada e os
 *   recebimentos de mercadoria de antes **não** entram (F4-Q7).
 * - **Idempotente**: cada gerador reconhece o que já existe pela chave de origem do núcleo (a conta, o movimento, a
 *   baixa), lê o estado de agora e grava só o que falta: rodar duas vezes não grava nada na segunda. A exceção é o a
 *   prazo abatido pela devolução do ERP (o abatimento não tem chave de origem): o retroativo abate só o que falta (o
 *   abatido da devolução menos a soma das parcelas que os registros dela já abateram) e grava o que abateu na auditoria
 *   da devolução (`editar`, `financeiro.abatimentos`), que o cancelamento da devolução também lê para desfazer.
 * - **Datas**: as de cada documento (o dia operacional da sessão, o da venda, o do cancelamento e o da devolução na
 *   loja), nunca o "hoje" de quem reprocessa; a forma e o plano, os do cadastro de agora (o que a loja corrigiu vale).
 * - **A recusa** (o cadastro que falta, o núcleo que recusa o dado) vira o `FINANCEIRO_PENDENTE` do documento, como no
 *   caixa, e não para o lote; a pendência que esta execução resolve fecha sozinha. O erro que não é de dado desfaz só
 *   o documento (savepoint) e entra em `erros`; o deadlock e o conflito de serialização repetem o lote inteiro.
 * - **Lotes** de `tamanhoLote` documentos (100), cada um numa transação curta com a 7300001 (a mesma ordem de travas
 *   do online: a 7300001, depois a sessão, o fechamento ou o movimento que o gerador trava), então um evento do caixa
 *   que chega no meio espera o lote e nunca duplica. O crédito das pessoas é refeito uma vez no fim de cada lote
 *   (`creditoAdiado`, como a importação das contas em aberto). O tempo de cada lote com a trava fica no resultado
 *   (`MedidorTravaVersao`).
 * - **A reserva de crédito** do caixa online (F4-B23b; README da API › decisão 334): a venda com o financeiro gerado
 *   consome a reserva `ativa` ou `expirada` dos pagamentos dela (a que o push manteve com o financeiro pendente), com a
 *   pessoa travada antes da reserva; a venda sem reserva não grava nada.
 * - **A chave** `financeiro.integracao_ligada` tem de estar ligada (e não desliga mais, F4-B15b): desligada, nada.
 *
 * O modo **conferir** (F4-B19b, `conferirFinanceiro`; README da API › decisão 328) reusa as mesmas listas de documentos
 * (`consultaDaFase`) e os mesmos geradores puros (os `planejar*` das aplicações, a leitura e o gerador sem a gravação),
 * numa transação só leitura, e compara o esperado com o gravado pelo conjunto normalizado (`comparacao.ts`).
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CHAVE_INTEGRACAO_LIGADA,
  contagemVaziaRetroativo,
  dec,
  decTexto,
  Dec,
  FASES_RETROATIVO_FINANCEIRO,
  LIMITE_DIFERENCAS_CONFERENCIA,
  type DiferencaFinanceiro,
  type FaseRetroativoFinanceiro,
  type ResultadoConferenciaFinanceiro,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { ErroApi } from '../../comum/erros.js';
import { diaNaLoja } from '../../comum/fuso.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { erroDoDriver } from '../../database/erro-postgres.js';
import { MedidorTravaVersao } from '../../sync/aplicacao.js';
import { consumirReservasCreditoDaVenda } from '../../sync/online/credito-online.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { cortar } from '../comum.js';
import { recalcularCreditoPessoas } from '../credito-pessoas.js';
import {
  aplicarFinanceiroDaSessao,
  aplicarFinanceiroDoMovimento,
  consolidacaoDaLoja,
  fecharPendente,
  lerSessaoDoFinanceiro,
  planejarFinanceiroDaSessao,
  planejarFinanceiroDoMovimento,
} from './aplicar-caixa.js';
import {
  abaterAPrazoDaVenda,
  aplicarDevolucaoDaGaveta,
  aplicarEstornoDaVenda,
  aplicarSaidaDeDevolucao,
  chaveFinanceiroPendenteDevolucao,
  planejarEstornoDaVenda,
  planejarSaidaDeDevolucao,
  type OrigemDoDinheiroDevolvido,
  type ResultadoEstornoVenda,
  type ResultadoSaidaDeDevolucao,
} from './aplicar-estornos.js';
import {
  CHAVE_LANCA_QUEBRA_AUTOMATICA,
  aplicarQuebraSobra,
  planejarQuebraSobra,
} from './aplicar-quebra-sobra.js';
import {
  aplicarFinanceiroDaVenda,
  chaveFinanceiroPendente,
  planejarFinanceiroDaVenda,
  type ResultadoFinanceiroVenda,
} from './aplicar.js';
import {
  chavesDasContas,
  compararConjuntos,
  contaBrutaEsperada,
  contasBrutasDaSessao,
  lerLinhasGravadas,
  movimentosDaTransferencia,
  normalizar,
  resumirDiferencas,
  type ContaBruta,
  type DiferencaBruta,
  type MovimentoBruto,
} from './comparacao.js';
import { TIPOS_MOVIMENTO_CAIXA_FINANCEIRO } from './movimentos-caixa.js';
import {
  aplicarFinanceiroDoRecebimento,
  cancelarFinanceiroDoRecebimento,
  type ResultadoCancelamentoRecebimento,
} from './recebimento-crediario.js';
import type { ContaCorrenteDoFinanceiro } from './venda.js';

/** Documentos por lote (cada lote numa transação com a 7300001). */
export const DOCUMENTOS_POR_LOTE_RETROATIVO = 100;
/** Os erros guardados no resultado (os outros só contam). */
const ERROS_NO_RESULTADO = 50;
const LOCALIZACAO_DEVOLUCAO = 'Vendas › Devolução pelo ERP';

const minusculo = (v: string) => v.toLowerCase();
const dois = (n: number) => String(n).padStart(2, '0');

/** Abre a transação do lote com a 7300001 presa e devolve o que `fn` devolveu (repete no deadlock). */
export type ExecutorLoteRetroativo = <T>(fn: (tx: DbEmpresa) => Promise<T>) => Promise<T>;

export interface OpcoesRetroativo {
  /** A origem das linhas gravadas: o usuário que pediu a tarefa, ou `sistema` no comando. */
  origem: OrigemAcao;
  executarLote: ExecutorLoteRetroativo;
  /** Uma leitura fora do lote (a contagem do começo, a chave). */
  ler: <T>(fn: (db: DbEmpresa) => Promise<T>) => Promise<T>;
  tamanhoLote?: number;
  /** O progresso de 0 a 100 (a tarefa renova o sinal dela por aqui). */
  progresso?: (pct: number, mensagem: string) => Promise<void>;
}

/** O que aconteceu com um documento. */
type Situacao = 'gerado' | 'em_dia' | 'sem_financeiro' | 'pendente';
interface Aplicado {
  situacao: Situacao;
  /** Fechou um `FINANCEIRO_PENDENTE` aberto. */
  fechou: boolean;
}

interface Contexto {
  origem: OrigemAcao;
  creditoAdiado: Set<string>;
}

type Linha = Record<string, unknown> & { id: string };

// ---------------------------------------------------------------------------------------------------------------
// As listas de documentos (o "conferir" do F4-B19b reusa)

/**
 * A consulta dos documentos de uma fase, em ordem de id (o uuidv7 segue a ordem de criação), depois de `depoisDe`;
 * sem `limite`, todos (a contagem). Só lê.
 */
export function consultaDaFase(
  fase: FaseRetroativoFinanceiro,
  depoisDe: string | null,
  limite: number | null,
  opcoes: { quebraAutomatica: boolean },
): SQL {
  const pagina = (coluna: SQL) => sql`${depoisDe ? sql`and ${coluna} > ${depoisDe}` : sql``}
     order by ${coluna} ${limite ? sql`limit ${limite}` : sql``}`;
  switch (fase) {
    case 'vendas':
      // As finalizadas, canceladas ou não (o rascunho e a forma B em andamento não têm `finalizada_em`).
      return sql`
        select v.id, v.status from vendas v
         where v.finalizada_em is not null and v.dia_operacional is not null and v.excluido_em is null
           and v.status in ('finalizada', 'cancelada') ${pagina(sql`v.id`)}`;
    case 'recebimentos':
      // F4-B25: os recebimentos de crediário do caixa; F4-B25b: também os cancelados, para desfazer o financeiro que
      // saiu antes do cancelamento (ou fechar a pendência do que não chegou a gerar).
      return sql`
        select r.id, r.cancelado from recebimentos_crediario r
         where r.excluido_em is null ${pagina(sql`r.id`)}`;
    case 'sessoes':
      return sql`
        select s.id from sessoes_caixa s
         where s.status = 'fechada' and s.excluido_em is null ${pagina(sql`s.id`)}`;
    case 'movimentos':
      return sql`
        select m.id from movimentos_caixa m
         where m.tipo = any(${`{${TIPOS_MOVIMENTO_CAIXA_FINANCEIRO.join(',')}}`}::text[]) and m.excluido_em is null
           ${pagina(sql`m.id`)}`;
    case 'cancelamentos':
      // As do caixa (a do ERP é por venda: o estorno saiu junto com o original, na fase das vendas).
      return sql`
        select v.id from vendas v
         where v.status = 'cancelada' and v.finalizada_em is not null and v.dia_operacional is not null
           and v.sessao_caixa_id is not null and v.excluido_em is null ${pagina(sql`v.id`)}`;
    case 'devolucoes':
      return sql`
        select t.id, t.codigo, t.loja_id, t.venda_origem_id, t.resolucao,
               ${diaNaLoja(sql`t.ocorrida_em`, sql`t.loja_id`)}::text as dia,
               v.numero_exibicao,
               (select a.depois from auditoria a
                 where a.entidade = 'trocas' and a.registro_id = t.id and a.acao = 'criar'
                 order by a.ocorrido_em desc, a.id desc limit 1) as registro,
               -- O a prazo já abatido: a soma das parcelas de todos os registros (o criar do online e cada marcador
               -- editar do retroativo); a lista vazia (a venda ainda sem parcelas) não conta como abatida.
               (select coalesce(sum((e.item ->> 'valor')::numeric), 0)::text
                  from auditoria a
                 cross join lateral jsonb_array_elements(
                         case when jsonb_typeof(a.depois -> 'financeiro' -> 'abatimentos') = 'array'
                              then a.depois -> 'financeiro' -> 'abatimentos' else '[]'::jsonb end) as e(item)
                 where a.entidade = 'trocas' and a.registro_id = t.id and a.acao in ('criar', 'editar')) as ja_abatido,
               -- A saída do dinheiro já lançada (online ou numa execução anterior), em qualquer conta.
               exists (select 1 from movimentos_conta_corrente m
                        where m.origem = 'devolucao' and m.origem_id = t.id and m.natureza = 'saida') as saida_lancada
          from trocas t left join vendas v on v.id = t.venda_origem_id
         where t.origem = 'erp' and t.status = 'registrada' and t.excluido_em is null ${pagina(sql`t.id`)}`;
    case 'trocas':
      return sql`
        select t.id, t.codigo, t.numero_caixa, t.movimento_caixa_id from trocas t
         where t.origem = 'pdv' and t.resolucao = 'dinheiro' and t.movimento_caixa_id is not null
           and t.excluido_em is null ${pagina(sql`t.id`)}`;
    case 'resgates':
      // O `vale.utilizado` aplicado: só o payload liga o `movimento_vale` (o documento) à linha da gaveta.
      return sql`
        select e.id, e.payload -> 'movimentos_vale' -> 0 ->> 'id' as movimento_vale_id,
               e.payload -> 'movimentos_caixa' -> 0 ->> 'id' as movimento_caixa_id,
               e.payload -> 'movimentos_caixa' -> 0 ->> 'numero_caixa' as numero_caixa
          from eventos_recebidos e
         where e.tipo = 'vale.utilizado' and e.status = 'aplicado' ${pagina(sql`e.id`)}`;
    case 'conferencias':
      // Com a quebra automática, todo fechamento; sem ela, só o conferido (o resto não tem o que lançar).
      return sql`
        select f.id from fechamentos_caixa f
         where f.excluido_em is null
           ${
             opcoes.quebraAutomatica
               ? sql``
               : sql`and exists (select 1 from conferencias_caixa c
                                  where c.fechamento_id = f.id and c.excluido_em is null)`
           }
           ${pagina(sql`f.id`)}`;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// O que cada resultado de gerador quer dizer

function daVenda(r: ResultadoFinanceiroVenda): Aplicado {
  if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  const novo = r.contas.some((c) => c.criada) || r.religadas > 0 || r.baixas > 0;
  // Sem conta própria (a quitada consolidada na sessão): o financeiro dela sai na fase das sessões.
  return {
    situacao: novo ? 'gerado' : r.contas.length ? 'em_dia' : 'sem_financeiro',
    fechou: r.pendenteFechado,
  };
}

function doEstorno(r: ResultadoEstornoVenda): Aplicado {
  if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  const novo = r.baixasEstornadas > 0 || r.contasCanceladas > 0 || r.contas.some((c) => c.criada);
  // Sem documento nenhum (a venda de antes sem original ainda, o `transferido`): nada a estornar agora.
  return {
    situacao: novo ? 'gerado' : r.contas.length ? 'em_dia' : 'sem_financeiro',
    fechou: r.pendenteFechado,
  };
}

function daSaida(r: ResultadoSaidaDeDevolucao): Aplicado {
  if (r.situacao === 'desligada' || r.situacao === 'nada')
    return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  return { situacao: r.criado ? 'gerado' : 'em_dia', fechou: r.pendenteFechado };
}

/** O cancelamento do recebimento (F4-B25b): o desfeito agora conta como gerado; o já desfeito, em dia. */
function doCancelamento(r: ResultadoCancelamentoRecebimento): Aplicado {
  if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
  if (r.situacao === 'nada') return { situacao: 'sem_financeiro', fechou: r.pendenteFechado };
  if (r.situacao === 'em_dia') return { situacao: 'em_dia', fechou: false };
  if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
  return { situacao: 'gerado', fechou: r.pendenteFechado };
}

const PESO: Record<Situacao, number> = { sem_financeiro: 0, em_dia: 1, gerado: 2, pendente: 3 };

/** Dois passos do mesmo documento (a venda e o estorno dela): o mais forte vale (a pendência, depois o gerado). */
function juntar(a: Aplicado, b: Aplicado): Aplicado {
  return {
    situacao: PESO[b.situacao] > PESO[a.situacao] ? b.situacao : a.situacao,
    fechou: a.fechou || b.fechou,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Cada documento

async function aplicarDocumento(
  tx: DbEmpresa,
  fase: FaseRetroativoFinanceiro,
  d: Linha,
  ctx: Contexto,
): Promise<Aplicado> {
  const { origem, creditoAdiado } = ctx;
  switch (fase) {
    case 'vendas': {
      const gerado = await aplicarFinanceiroDaVenda(tx, d.id, {
        canal: 'retroativo',
        origem,
        alertar: true,
        creditoAdiado,
      });
      // F4-B23b (decisão 334): a venda do caixa que chegou com o financeiro pendente manteve a reserva de crédito dos
      // pagamentos (sem conta, o saldo aberto não a tinha); com a conta gerada, a reserva é consumida, como no push.
      if (gerado.situacao === 'gerado') await consumirReservasCreditoDaVenda(tx, d.id);
      const venda = daVenda(gerado);
      // A venda de antes da integração cancelada depois: o original e o estorno juntos, nesta ordem.
      if (d.status !== 'cancelada') return venda;
      return juntar(
        venda,
        doEstorno(await aplicarEstornoDaVenda(tx, d.id, { canal: 'retroativo', origem, creditoAdiado })),
      );
    }
    case 'recebimentos': {
      const opcoes = { canal: 'retroativo' as const, origem, alertar: true, creditoAdiado };
      // F4-B25b (decisão 338): o cancelado desfaz o que o recebimento gerou antes (as baixas estornadas, as contas
      // canceladas; o que não dá fica no alerta para conferir); o que nunca gerou só fecha a pendência.
      if (d.cancelado) return doCancelamento(await cancelarFinanceiroDoRecebimento(tx, d.id, opcoes));
      const r = await aplicarFinanceiroDoRecebimento(tx, d.id, opcoes);
      if (r.situacao === 'desligada' || r.situacao === 'nada')
        return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'em_dia') return { situacao: 'em_dia', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      return { situacao: 'gerado', fechou: r.pendenteFechado };
    }
    case 'sessoes': {
      const r = await aplicarFinanceiroDaSessao(tx, d.id, { origem });
      if (r.situacao === 'desligada' || r.situacao === 'nada')
        return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      return { situacao: r.contas.length ? 'gerado' : 'em_dia', fechou: r.pendenteFechado };
    }
    case 'movimentos': {
      const r = await aplicarFinanceiroDoMovimento(tx, d.id, { origem });
      if (r.situacao === 'desligada') return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      if (r.situacao === 'nada') return { situacao: 'sem_financeiro', fechou: r.pendenteFechado };
      if (r.situacao === 'transferido')
        return { situacao: r.criada ? 'gerado' : 'em_dia', fechou: r.pendenteFechado };
      return {
        situacao: r.estornada ? 'gerado' : r.movimentoIds.length ? 'em_dia' : 'sem_financeiro',
        fechou: r.pendenteFechado,
      };
    }
    case 'cancelamentos':
      return doEstorno(await aplicarEstornoDaVenda(tx, d.id, { canal: 'retroativo', origem, creditoAdiado }));
    case 'devolucoes':
      return aplicarDevolucaoErp(tx, d, ctx);
    case 'trocas':
      return daSaida(
        await aplicarDevolucaoDaGaveta(
          tx,
          String(d.movimento_caixa_id),
          d.id,
          `Troca ${d.codigo ?? ''} devolvida em dinheiro no caixa ${dois(Number(d.numero_caixa))}`.slice(
            0,
            150,
          ),
          { origem },
        ),
      );
    case 'resgates': {
      const movimentoVale = typeof d.movimento_vale_id === 'string' ? d.movimento_vale_id : null;
      const movimentoCaixa = typeof d.movimento_caixa_id === 'string' ? d.movimento_caixa_id : null;
      if (!movimentoVale || !movimentoCaixa) return { situacao: 'sem_financeiro', fechou: false };
      return daSaida(
        await aplicarDevolucaoDaGaveta(
          tx,
          minusculo(movimentoCaixa),
          minusculo(movimentoVale),
          `Resgate de vale em dinheiro no caixa ${dois(Number(d.numero_caixa ?? 0))}`,
          { origem },
        ),
      );
    }
    case 'conferencias': {
      // A origem leva quem pediu (o `atualizado_por_id` da conferência, decisão 326); no comando, nulo.
      const r = await aplicarQuebraSobra(tx, d.id, { canal: 'retroativo', origem });
      if (r.situacao === 'desligada' || r.situacao === 'nada')
        return { situacao: 'sem_financeiro', fechou: false };
      if (r.situacao === 'pendente') return { situacao: 'pendente', fechou: false };
      const novo = r.contas.some((c) => c.criada) || r.estornadas.length > 0;
      return {
        situacao: novo ? 'gerado' : r.contas.length ? 'em_dia' : 'sem_financeiro',
        fechou: r.pendenteFechado,
      };
    }
  }
}

type RegistroDevolucao = {
  valor_a_devolver?: string;
  valor_a_prazo_abatido?: string;
  financeiro?: { conta_corrente_devolucao_id?: string };
  pendente_fase_4?: {
    forma?: string | null;
    valor?: string | null;
    conta_corrente_devolucao_id?: string;
    a_prazo_abatido?: string;
  };
} | null;

/**
 * A devolução pelo ERP de antes da integração (F4-B17, o que o `devolverVendaPeloErp` gravaria): o dinheiro devolvido
 * sai da conta escolhida na hora (a do registro da devolução; sem ela, a padrão) no dia da devolução, e o a prazo
 * abatido reduz as parcelas em aberto da venda. O que a devolução fez está no registro dela (`pendente_fase_4`, com a
 * integração desligada; `financeiro`, com ela ligada).
 *
 * - **A saída já lançada** (online ou numa execução anterior) fica como está, na conta em que saiu: a conta padrão é
 *   a de agora (o destino da sangria pode ter mudado), e relançar por ela daria o `FINANCEIRO_DIVERGENTE` de um
 *   dinheiro que já saiu.
 * - **O a prazo abatido** só conta o que os registros abateram de fato (a soma das parcelas do `criar` e dos marcadores
 *   `editar`, `ja_abatido`): a devolução online de uma venda ainda sem as parcelas (a de antes da integração, antes de
 *   o retroativo gerá-las) grava a lista vazia, e o retroativo abate depois o que falta. O marcador só é gravado quando
 *   alguma parcela foi abatida.
 */
async function aplicarDevolucaoErp(tx: DbEmpresa, d: Linha, ctx: Contexto): Promise<Aplicado> {
  const registro = d.registro as RegistroDevolucao;
  if (!registro)
    throw new Error(`A devolução ${String(d.codigo ?? d.id)} não tem o registro da auditoria (criar).`);
  const vendaId = typeof d.venda_origem_id === 'string' ? minusculo(d.venda_origem_id) : null;
  const numero = typeof d.numero_exibicao === 'string' ? d.numero_exibicao : '';
  const lojaId = String(d.loja_id);
  let resultado: Aplicado = { situacao: 'sem_financeiro', fechou: false };

  const valor = registro.valor_a_devolver ?? registro.pendente_fase_4?.valor ?? null;
  if (d.resolucao === 'dinheiro' && valor && dec(valor).gt(0)) {
    resultado =
      d.saida_lancada === true
        ? {
            situacao: 'em_dia',
            fechou: await fecharPendente(
              tx,
              chaveFinanceiroPendenteDevolucao(d.id),
              'A devolução em dinheiro foi lançada na conta corrente.',
            ),
          }
        : daSaida(
            await aplicarSaidaDeDevolucao(
              tx,
              {
                origemId: d.id,
                lojaId,
                valor,
                dia: String(d.dia),
                descricao: cortar(`Devolução ${d.codigo ?? ''} da venda ${numero} (ERP)`, 150),
                de: 'cofre',
                contaCorrenteId:
                  registro.financeiro?.conta_corrente_devolucao_id ??
                  registro.pendente_fase_4?.conta_corrente_devolucao_id ??
                  null,
                ...(vendaId ? { alertarNaVenda: { vendaId, numeroExibicao: numero } } : {}),
              },
              { origem: ctx.origem },
            ),
          );
  }

  const abatido = registro.valor_a_prazo_abatido ?? registro.pendente_fase_4?.a_prazo_abatido ?? null;
  const falta = abatido ? dec(abatido).minus(dec(String(d.ja_abatido ?? '0'))) : dec(0);
  if (!vendaId || !falta.gt(0)) return resultado;
  // A venda com o financeiro pendente ainda não tem as parcelas: abate na execução depois de corrigido o cadastro.
  const { rows } = await tx.execute<{ pendente: boolean }>(sql`
    select exists (select 1 from alertas a
                    where a.tipo = ${ALERTA_FINANCEIRO_PENDENTE} and a.resolvido_em is null and a.excluido_em is null
                      and a.chave_deduplicacao = ${chaveFinanceiroPendente(vendaId)}) as pendente`);
  if (rows[0]?.pendente) return juntar(resultado, { situacao: 'pendente', fechou: false });
  const abatimento = await abaterAPrazoDaVenda(
    tx,
    vendaId,
    decTexto(falta, 2),
    cortar(`Abatida pela devolução ${d.codigo ?? ''} da venda ${numero}`, 255),
  );
  if (!abatimento) return resultado;
  if (!abatimento.abatimentos.length) {
    // Nada em aberto: sem a conta a prazo da venda (o financeiro dela deu erro nesta execução, ou ainda não saiu), a
    // devolução espera a próxima execução, sem marcador; com ela, as parcelas já foram pagas (o que sobra é da
    // conferência, como no online).
    const { rows: contas } = await tx.execute<{ tem: boolean }>(sql`
      select exists (select 1 from contas_financeiras c join formas_pagamento f on f.id = c.forma_pagamento_id
                      where c.origem = 'venda' and c.venda_id = ${vendaId} and c.tipo = 'receber'
                        and c.excluido_em is null and (f.a_prazo or f.credito_funcionario or f.e_boleto)) as tem`);
    return juntar(resultado, { situacao: contas[0]?.tem ? 'em_dia' : 'pendente', fechou: false });
  }
  // O registro do abatimento (não tem chave de origem): a próxima execução abate só o que ainda faltar, e o
  // cancelamento da devolução desfaz por ele (junto com o do online).
  await new AuditoriaService().registrar(tx, ctx.origem, {
    acao: 'editar',
    entidade: 'trocas',
    registroId: d.id,
    localizacao: LOCALIZACAO_DEVOLUCAO,
    lojaId,
    descricao: cortar(
      `Devolução ${d.codigo ?? ''} da venda ${numero}: o a prazo abatido lançado no financeiro pelo reprocessamento`,
      255,
    ),
    depois: {
      retroativo: true,
      financeiro: {
        abatimentos: abatimento.abatimentos,
        ...(dec(abatimento.restante).gt(0) ? { a_prazo_nao_abatido: abatimento.restante } : {}),
      },
    },
  });
  return juntar(resultado, { situacao: 'gerado', fechou: false });
}

// ---------------------------------------------------------------------------------------------------------------
// O percurso

/** O deadlock e o conflito de serialização repetem o lote inteiro (não cabem no savepoint de um documento). */
const repetivel = (e: unknown) => {
  const codigo = erroDoDriver(e).code;
  return codigo === '40P01' || codigo === '40001';
};

const mensagemErro = (e: unknown) => cortar(e instanceof Error ? e.message : String(e), 500);

/** Gera o financeiro do passado (ver o cabeçalho). */
export async function reprocessarFinanceiro(
  opcoes: OpcoesRetroativo,
): Promise<ResultadoRetroativoFinanceiro> {
  const inicio = Date.now();
  const tamanho = Math.max(1, opcoes.tamanhoLote ?? DOCUMENTOS_POR_LOTE_RETROATIVO);
  const { ligada, quebraAutomatica } = await opcoes.ler(async (db) => ({
    ligada: (await lerConfiguracao<boolean>(db, CHAVE_INTEGRACAO_LIGADA)) === true,
    quebraAutomatica: (await lerConfiguracao<boolean>(db, CHAVE_LANCA_QUEBRA_AUTOMATICA)) === true,
  }));
  if (!ligada)
    throw new ErroApi(
      'REGRA_NEGOCIO',
      'A integração automática do financeiro está desligada: ligue-a em Configurações › Financeiro antes de gerar o ' +
        'financeiro do passado.',
      { detalhes: { codigo: 'integracao_desligada' } },
    );
  const totais = await opcoes.ler(async (db) => {
    const t = {} as Record<FaseRetroativoFinanceiro, number>;
    for (const fase of FASES_RETROATIVO_FINANCEIRO) {
      const { rows } = await db.execute<{ n: string }>(
        sql`select count(*)::bigint as n from (${consultaDaFase(fase, null, null, { quebraAutomatica })}) as x`,
      );
      t[fase] = Number(rows[0]?.n ?? 0);
    }
    return t;
  });
  const total = Object.values(totais).reduce((s, n) => s + n, 0);

  const resultado: ResultadoRetroativoFinanceiro = {
    modo: 'gerar',
    fases: contagemVaziaRetroativo(),
    pendentesFechados: 0,
    lotes: 0,
    pessoasRecalculadas: 0,
    trava: { p50: null, p95: null, maximo: null },
    duracaoMs: 0,
    erros: [],
  };
  const medidor = new MedidorTravaVersao(10_000);
  let feitos = 0;
  for (const fase of FASES_RETROATIVO_FINANCEIRO) {
    let depoisDe: string | null = null;
    for (;;) {
      // Tudo o que o lote decide fica dentro da tentativa: a transação repetida (deadlock) começa do zero.
      const lote = await opcoes.executarLote(async (tx) => {
        const comeco = performance.now();
        const ctx: Contexto = { origem: opcoes.origem, creditoAdiado: new Set() };
        const { rows } = await tx.execute<Linha>(
          consultaDaFase(fase, depoisDe, tamanho, { quebraAutomatica }),
        );
        const aplicados: Array<Aplicado | { erro: string; id: string }> = [];
        for (const d of rows) {
          await tx.execute(sql.raw('savepoint retroativo_documento'));
          try {
            aplicados.push(await aplicarDocumento(tx, fase, d, ctx));
            await tx.execute(sql.raw('release savepoint retroativo_documento'));
          } catch (e) {
            if (repetivel(e)) throw e;
            await tx.execute(sql.raw('rollback to savepoint retroativo_documento'));
            aplicados.push({ erro: mensagemErro(e), id: d.id });
          }
        }
        await recalcularCreditoPessoas(tx, [...ctx.creditoAdiado]);
        return {
          aplicados,
          ultimo: rows.length ? rows[rows.length - 1]!.id : null,
          pessoas: ctx.creditoAdiado.size,
          ms: performance.now() - comeco,
        };
      });
      resultado.lotes++;
      medidor.registrar(lote.ms);
      resultado.pessoasRecalculadas += lote.pessoas;
      const c = resultado.fases[fase];
      for (const a of lote.aplicados) {
        c.documentos++;
        if ('erro' in a) {
          c.erros++;
          if (resultado.erros.length < ERROS_NO_RESULTADO)
            resultado.erros.push({ fase, documentoId: a.id, mensagem: a.erro });
          continue;
        }
        if (a.fechou) resultado.pendentesFechados++;
        if (a.situacao === 'gerado') c.gerados++;
        else if (a.situacao === 'em_dia') c.emDia++;
        else if (a.situacao === 'pendente') c.pendentes++;
        else c.semFinanceiro++;
      }
      feitos += lote.aplicados.length;
      if (opcoes.progresso && total)
        await opcoes.progresso(
          Math.min(99, (feitos / total) * 100),
          `${feitos.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} documentos`,
        );
      if (!lote.ultimo || lote.aplicados.length < tamanho) break;
      depoisDe = lote.ultimo;
    }
  }
  const r = medidor.resumo();
  const arred = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);
  resultado.trava = { p50: arred(r.p50), p95: arred(r.p95), maximo: arred(r.maximo) };
  resultado.duracaoMs = Date.now() - inicio;
  return resultado;
}

/** A conexão própria do comando (o `pg.Client` da role dona), pelo que o executor usa dela. */
interface ClienteDoComando {
  query(texto: string): Promise<unknown>;
}

/**
 * O lote do comando (`db:reprocessar-financeiro`): a conexão da role dona, `begin`, a 7300001, o lote e o `commit`
 * (repete o deadlock e o conflito de serialização até 3 vezes, como a transação da API).
 */
export function executorLoteDoCliente(cliente: ClienteDoComando): ExecutorLoteRetroativo {
  return async <T>(fn: (tx: DbEmpresa) => Promise<T>): Promise<T> => {
    for (let tentativa = 1; ; tentativa++) {
      await cliente.query('begin');
      try {
        await cliente.query('select fn_trava_versao()');
        const r = await fn(drizzle(cliente as unknown as NodePgClient) as unknown as DbEmpresa);
        await cliente.query('commit');
        return r;
      } catch (e) {
        await cliente.query('rollback').catch(() => undefined);
        if (!repetivel(e) || tentativa > 3) throw e;
      }
    }
  };
}

// ---------------------------------------------------------------------------------------------------------------
// O conferir (F4-B19b)

/**
 * A leitura do conferir: uma transação só, **só leitura**, com o retrato do começo (`repeatable read, read only`; a
 * primeira instrução é o `set transaction`, então quem abre a transação não pode ter lido nada antes, nem a 7300001).
 * O banco recusa qualquer gravação dentro dela.
 */
export type LeitorConferencia = <T>(fn: (db: DbEmpresa) => Promise<T>) => Promise<T>;

export interface OpcoesConferir {
  ler: LeitorConferencia;
  progresso?: (pct: number, mensagem: string) => Promise<void>;
}

/** Documentos lidos por vez (a mesma transação só leitura; só limita a memória da lista). */
const DOCUMENTOS_POR_PAGINA_CONFERIR = 1000;
/** De quanto em quanto tempo o conferir olha se segura alguém que espera uma trava (ver `cederSeBloqueia`). */
export const INTERVALO_CEDER_CONFERIR_MS = 1000;

/** A conferência que parou para não segurar a trava que outra sessão espera (a migração da implantação). */
export const MENSAGEM_CONFERIR_CEDEU =
  'A conferência parou para não atrasar uma atualização do sistema (outra operação esperava as tabelas que ela lia). ' +
  'Nada foi gravado: peça de novo daqui a alguns minutos.';

/**
 * A transação do conferir é uma só, do começo ao fim (o retrato único, decisão 328), e segura a `AccessShareLock` de
 * cada tabela lida até terminar: a migração da implantação (o `ALTER TABLE`, com o `lock_timeout` de 10 s, roda com a
 * API anterior no ar) esperaria por ela e falharia, e a fila da trava seguraria também o sync do PDV. Por isso o
 * conferir olha, a cada `INTERVALO_CEDER_CONFERIR_MS` e a cada página, se há outra sessão esperando uma trava que ele
 * segura (`pg_blocking_pids`) e, havendo, para (a tarefa falha com `MENSAGEM_CONFERIR_CEDEU`) e solta as travas.
 */
async function cederSeBloqueia(db: DbEmpresa): Promise<void> {
  const { rows } = await db.execute<{ bloqueia: boolean }>(sql`
    select exists (select 1 from pg_stat_activity a
                    where a.pid <> pg_backend_pid() and pg_backend_pid() = any(pg_blocking_pids(a.pid))) as bloqueia`);
  if (rows[0]?.bloqueia)
    throw new ErroApi('CONFLITO', MENSAGEM_CONFERIR_CEDEU, { detalhes: { codigo: 'conferir_cedeu' } });
}

/** O que o conferir achou num documento além do conjunto (a pendência e a operação que falta). */
type Aviso = Omit<DiferencaBruta, 'grupo' | 'chave' | 'esperado' | 'gravado'> & {
  grupo: DiferencaBruta['grupo'];
  /** Única por documento (com o id dele): o rótulo se repete (dois turnos do caixa no dia, duas sangrias na sessão). */
  chave: string;
  esperado?: string | null;
};

/**
 * O modo **conferir** (F4-B19b; README da API › decisão 328): para cada documento das mesmas fases do gerar, o esperado
 * pelos mesmos geradores puros (os `planejar*` das aplicações, sem gravar nem travar), como o retroativo o geraria num
 * financeiro vazio, e a comparação com o gravado pelo conjunto normalizado (`comparacao.ts`). Nada é gravado: a
 * transação é só leitura. A chave da integração tem de estar ligada (como no gerar). O resultado: a lista das
 * diferenças (até `LIMITE_DIFERENCAS_CONFERENCIA`, exportável) e o resumo por loja × dia × forma.
 */
export async function conferirFinanceiro(opcoes: OpcoesConferir): Promise<ResultadoConferenciaFinanceiro> {
  const inicio = Date.now();
  return opcoes.ler(async (db) => {
    await db.execute(sql.raw('set transaction isolation level repeatable read, read only'));
    const ligada = (await lerConfiguracao<boolean>(db, CHAVE_INTEGRACAO_LIGADA)) === true;
    if (!ligada)
      throw new ErroApi(
        'REGRA_NEGOCIO',
        'A integração automática do financeiro está desligada: ligue-a em Configurações › Financeiro antes de conferir.',
        { detalhes: { codigo: 'integracao_desligada' } },
      );
    const quebraAutomatica = (await lerConfiguracao<boolean>(db, CHAVE_LANCA_QUEBRA_AUTOMATICA)) === true;
    const origem: OrigemAcao = { origem: 'sistema', usuarioId: null, usuarioNome: null };

    const contas: ContaBruta[] = [];
    const movimentos: MovimentoBruto[] = [];
    const avisos: Aviso[] = [];
    const erros: ResultadoConferenciaFinanceiro['erros'] = [];
    const documentos = Object.fromEntries(FASES_RETROATIVO_FINANCEIRO.map((f) => [f, 0])) as Record<
      FaseRetroativoFinanceiro,
      number
    >;
    const lojaDia = async (vendaId: string) => {
      const { rows } = await db.execute<{ loja_id: string; dia: string | null; numero: string }>(sql`
        select loja_id, dia_operacional::text as dia, numero_exibicao as numero from vendas where id = ${vendaId}`);
      return rows[0] ?? null;
    };
    const pendencias = (p: readonly { mensagem: string }[]) =>
      [...new Set(p.map((x) => x.mensagem))].join(' ');

    /**
     * A devolução em dinheiro esperada: a saída da conta, no dia, pela `devolucao` do documento. A conta e as pendências
     * pelo mesmo `planejarSaidaDeDevolucao` da aplicação (o online e o gerar); com a saída já lançada (`lancadaEm`), a
     * conta em que ela saiu, sem pendência (o gerar a deixa como está).
     */
    const saida = async (s: {
      origemId: string;
      lojaId: string;
      valor: string;
      dia: string;
      rotulo: string;
      de: OrigemDoDinheiroDevolvido;
      contaCorrenteId?: string | null;
      lancadaEm?: ContaCorrenteDoFinanceiro;
    }) => {
      let conta = s.lancadaEm ?? null;
      if (!conta) {
        const p = await planejarSaidaDeDevolucao(db, s);
        if (p.pendencias.length) {
          avisos.push({
            tipo: 'pendente',
            grupo: 'movimento',
            chave: `movimento|devolucao|${minusculo(s.origemId)}`,
            documento: s.rotulo,
            lojaId: s.lojaId,
            dia: s.dia,
            formaPagamentoId: null,
            esperado: decTexto(dec(s.valor), 2),
            detalhe: pendencias(p.pendencias),
          });
          return;
        }
        conta = p.conta!;
      }
      movimentos.push({
        origem: 'devolucao',
        origemId: minusculo(s.origemId),
        contaCorrenteId: minusculo(conta.id),
        lojaId: minusculo(s.lojaId),
        data: s.dia,
        valor: decTexto(dec(s.valor).neg(), 2),
        rotulo: s.rotulo,
        estorno: false,
      });
    };
    /** A troca e o resgate em dinheiro: a saída da "Caixa – loja" pelo movimento da gaveta. */
    const daGaveta = async (movimentoCaixaId: string, origemId: string, rotulo: string) => {
      const { rows } = await db.execute<{
        valor: string;
        cancelado: boolean;
        loja_id: string;
        dia: string;
      }>(sql`
        select m.valor::text as valor, m.cancelado, m.loja_id, s.dia_operacional::text as dia
          from movimentos_caixa m join sessoes_caixa s on s.id = m.sessao_caixa_id
         where m.id = ${minusculo(movimentoCaixaId)}`);
      const m = rows[0];
      if (!m || m.cancelado || !dec(m.valor).gt(0)) return;
      await saida({ origemId, lojaId: m.loja_id, valor: m.valor, dia: m.dia, rotulo, de: 'gaveta' });
    };

    const planejar = async (fase: FaseRetroativoFinanceiro, d: Linha): Promise<void> => {
      switch (fase) {
        // F4-B25: as baixas do recebimento dependem do saldo da parcela na hora em que chegou (o excedente), que o
        // conferir não refaz; e a comparação (`comparacao.ts`) já ignora as contas `recebimento_crediario` e
        // `credito_cliente` e as baixas `crediario_caixa` (fora das origens dos documentos).
        case 'recebimentos':
          return;
        case 'vendas': {
          const { lido, resultado } = await planejarFinanceiroDaVenda(db, d.id, {
            canal: 'retroativo',
            origem,
            alertar: false,
            semOriginais: true,
          });
          if (resultado.situacao === 'pendente')
            avisos.push({
              tipo: 'pendente',
              grupo: 'conta',
              chave: `conta|venda|${minusculo(d.id)}`,
              documento: `Venda ${lido.venda.numeroExibicao}`,
              lojaId: lido.venda.lojaId,
              dia: lido.venda.diaOperacional,
              formaPagamentoId: null,
              detalhe: pendencias(resultado.pendencias),
            });
          else
            for (const l of resultado.lancamentos)
              if (l.tipo === 'conta') contas.push(contaBrutaEsperada(l.conta, l.baixas));
          if (d.status !== 'cancelada') return;
          // O estorno (o do caixa e o do ERP), pelo estado gravado: as operações que ainda faltam e os documentos novos.
          const { v, resultado: estorno } = await planejarEstornoDaVenda(db, d.id, { canal: 'retroativo' });
          const rotulo = `Venda ${v.numero_exibicao} (cancelamento)`;
          if (estorno.situacao === 'pendente') {
            const ld = await lojaDia(v.id);
            avisos.push({
              tipo: 'pendente',
              grupo: 'conta',
              chave: `conta|cancelamento|${minusculo(v.id)}`,
              documento: rotulo,
              lojaId: v.loja_id,
              dia: ld?.dia ?? null,
              formaPagamentoId: null,
              detalhe: pendencias(estorno.pendencias),
            });
            return;
          }
          const faltam = estorno.operacoes.filter((o) => o.tipo !== 'conta');
          if (faltam.length) {
            const ld = await lojaDia(v.id);
            avisos.push({
              tipo: 'a_fazer',
              grupo: 'conta',
              chave: `conta|cancelamento|${minusculo(v.id)}`,
              documento: rotulo,
              lojaId: v.loja_id,
              dia: ld?.dia ?? null,
              formaPagamentoId: null,
              detalhe:
                `O estorno está incompleto: ${faltam.filter((o) => o.tipo === 'estornar_baixa').length} baixa(s) a ` +
                `estornar e ${faltam.filter((o) => o.tipo === 'cancelar').length} conta(s) a cancelar.`,
            });
          }
          for (const o of estorno.operacoes)
            if (o.tipo === 'conta')
              contas.push(contaBrutaEsperada(o.conta, o.baixa ? [{ parcela: 0, baixa: o.baixa }] : []));
          return;
        }
        case 'sessoes': {
          const sessao = await lerSessaoDoFinanceiro(db, d.id, false);
          if (!sessao || sessao.status !== 'fechada') return;
          if ((await consolidacaoDaLoja(db, sessao.lojaId)) === 'por_venda') return;
          const r = await planejarFinanceiroDaSessao(db, sessao, { contasGravadas: false });
          if (r.situacao === 'pendente')
            avisos.push({
              tipo: 'pendente',
              grupo: 'sessao',
              chave: `sessao|${minusculo(sessao.id)}`,
              documento: `Caixa ${dois(sessao.numeroCaixa)} de ${sessao.diaOperacional}`,
              lojaId: sessao.lojaId,
              dia: sessao.diaOperacional,
              formaPagamentoId: null,
              detalhe: pendencias(r.pendencias),
            });
          else contas.push(...contasBrutasDaSessao(r.contas));
          return;
        }
        case 'movimentos': {
          const p = await planejarFinanceiroDoMovimento(db, d.id, { travar: false });
          if (!p) return;
          if (p.resultado.situacao === 'transferir')
            movimentos.push(...movimentosDaTransferencia(p.resultado.transferencia));
          else if (p.resultado.situacao === 'pendente')
            avisos.push({
              tipo: 'pendente',
              grupo: 'movimento',
              chave: `movimento|${minusculo(d.id)}`,
              documento: `Caixa ${dois(p.sessao.numeroCaixa)} de ${p.sessao.diaOperacional}: ${p.m.tipo}`,
              lojaId: p.sessao.lojaId,
              dia: p.sessao.diaOperacional,
              formaPagamentoId: null,
              esperado: decTexto(dec(p.m.valor), 2),
              detalhe: pendencias(p.resultado.pendencias),
            });
          return;
        }
        case 'cancelamentos':
          // Já conferidos com a venda (a fase das vendas confere o estorno de toda venda cancelada).
          return;
        case 'devolucoes':
          return planejarDevolucaoErp(d);
        case 'trocas':
          return daGaveta(
            String(d.movimento_caixa_id),
            d.id,
            cortar(
              `Troca ${d.codigo ?? ''} devolvida em dinheiro no caixa ${dois(Number(d.numero_caixa))}`,
              150,
            ),
          );
        case 'resgates': {
          const movimentoVale = typeof d.movimento_vale_id === 'string' ? d.movimento_vale_id : null;
          const movimentoCaixa = typeof d.movimento_caixa_id === 'string' ? d.movimento_caixa_id : null;
          if (!movimentoVale || !movimentoCaixa) return;
          return daGaveta(
            movimentoCaixa,
            minusculo(movimentoVale),
            `Resgate de vale em dinheiro no caixa ${dois(Number(d.numero_caixa ?? 0))}`,
          );
        }
        case 'conferencias': {
          const q = await planejarQuebraSobra(db, d.id, { travar: false, contasGravadas: false });
          if (!q) return;
          if (q.resultado.situacao === 'pendente') {
            avisos.push({
              tipo: 'pendente',
              grupo: 'quebra',
              chave: `quebra|${minusculo(d.id)}`,
              documento: `Caixa ${dois(Number(q.f.numero_caixa))} de ${q.f.dia_operacional}: quebra/sobra`,
              lojaId: q.f.loja_id,
              dia: q.f.dia_operacional,
              formaPagamentoId: null,
              detalhe: pendencias(q.resultado.pendencias),
            });
            return;
          }
          for (const o of q.resultado.operacoes)
            if (o.tipo === 'criar')
              contas.push({
                ...contaBrutaEsperada(o.conta, [{ parcela: 0, baixa: o.baixa }]),
                sessaoId: minusculo(q.f.sessao_caixa_id),
              });
          return;
        }
      }
    };

    /** A devolução pelo ERP: a saída do dinheiro e o a prazo que falta abater (ver `aplicarDevolucaoErp`). */
    const planejarDevolucaoErp = async (d: Linha): Promise<void> => {
      const registro = d.registro as RegistroDevolucao;
      if (!registro)
        throw new Error(`A devolução ${String(d.codigo ?? d.id)} não tem o registro da auditoria (criar).`);
      const numero = typeof d.numero_exibicao === 'string' ? d.numero_exibicao : '';
      const rotulo = cortar(`Devolução ${d.codigo ?? ''} da venda ${numero} (ERP)`, 150);
      const lojaId = String(d.loja_id);
      const valor = registro.valor_a_devolver ?? registro.pendente_fase_4?.valor ?? null;
      if (d.resolucao === 'dinheiro' && valor && dec(valor).gt(0)) {
        let lancadaEm: ContaCorrenteDoFinanceiro | undefined;
        if (d.saida_lancada === true) {
          // A saída já lançada fica na conta em que saiu (a padrão pode ter mudado desde então).
          const { rows } = await db.execute<{ id: string; ativa: boolean }>(sql`
            select c.id, c.ativa from movimentos_conta_corrente m join contas_correntes c on c.id = m.conta_corrente_id
             where m.origem = 'devolucao' and m.origem_id = ${d.id} and m.natureza = 'saida'
             order by m.id limit 1`);
          if (rows[0]) lancadaEm = { id: rows[0].id, ativa: rows[0].ativa };
        }
        await saida({
          origemId: d.id,
          lojaId,
          valor,
          dia: String(d.dia),
          rotulo,
          de: 'cofre',
          contaCorrenteId:
            registro.financeiro?.conta_corrente_devolucao_id ??
            registro.pendente_fase_4?.conta_corrente_devolucao_id ??
            null,
          ...(lancadaEm ? { lancadaEm } : {}),
        });
      }
      const abatido = registro.valor_a_prazo_abatido ?? registro.pendente_fase_4?.a_prazo_abatido ?? null;
      const falta = abatido ? dec(abatido).minus(dec(String(d.ja_abatido ?? '0'))) : dec(0);
      const vendaId = typeof d.venda_origem_id === 'string' ? minusculo(d.venda_origem_id) : null;
      if (!vendaId || !falta.gt(0)) return;
      // Só falta o que ainda cabe nas parcelas a prazo em aberto (sem baixa válida) da venda: o resto fica para a
      // conferência, como no gerar.
      const { rows } = await db.execute<{ aberto: string }>(sql`
        select coalesce(sum(p.valor + p.acrescimo - p.desconto), 0)::text as aberto
          from parcelas_financeiras p
          join contas_financeiras c on c.id = p.conta_id and c.excluido_em is null
          join formas_pagamento f on f.id = c.forma_pagamento_id
         where c.origem = 'venda' and c.venda_id = ${vendaId} and c.tipo = 'receber'
           and (f.a_prazo or f.credito_funcionario or f.e_boleto)
           and p.excluido_em is null and p.situacao <> 'cancelada'
           and not exists (select 1 from baixas_financeiras b
                            where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada)`);
      const cabe = Dec.min(falta, dec(rows[0]?.aberto ?? '0'));
      if (cabe.gt(0))
        avisos.push({
          tipo: 'a_fazer',
          grupo: 'conta',
          chave: `conta|devolucao|${minusculo(d.id)}`,
          documento: cortar(`Devolução ${d.codigo ?? ''} da venda ${numero}`, 150),
          lojaId,
          dia: String(d.dia),
          formaPagamentoId: null,
          esperado: decTexto(cabe, 2),
          detalhe: `Faltam ${decTexto(cabe, 2)} do a prazo abatido pela devolução nas parcelas em aberto da venda.`,
        });
    };

    const total = await (async () => {
      let n = 0;
      for (const fase of FASES_RETROATIVO_FINANCEIRO) {
        const { rows } = await db.execute<{ n: string }>(
          sql`select count(*)::bigint as n from (${consultaDaFase(fase, null, null, { quebraAutomatica })}) as x`,
        );
        n += Number(rows[0]?.n ?? 0);
      }
      return n;
    })();
    let feitos = 0;
    let cedeuEm = Date.now();
    const ceder = async (sempre: boolean) => {
      if (!sempre && Date.now() - cedeuEm < INTERVALO_CEDER_CONFERIR_MS) return;
      await cederSeBloqueia(db);
      cedeuEm = Date.now();
    };
    for (const fase of FASES_RETROATIVO_FINANCEIRO) {
      let depoisDe: string | null = null;
      for (;;) {
        const { rows }: { rows: Linha[] } = await db.execute<Linha>(
          consultaDaFase(fase, depoisDe, DOCUMENTOS_POR_PAGINA_CONFERIR, { quebraAutomatica }),
        );
        for (const d of rows) {
          await ceder(false);
          documentos[fase]++;
          // O savepoint só isola o erro de um documento (a transação só leitura não grava nada).
          await db.execute(sql.raw('savepoint conferir_documento'));
          try {
            await planejar(fase, d);
            await db.execute(sql.raw('release savepoint conferir_documento'));
          } catch (e) {
            await db.execute(sql.raw('rollback to savepoint conferir_documento'));
            if (erros.length < ERROS_NO_RESULTADO)
              erros.push({ fase, documentoId: d.id, mensagem: mensagemErro(e) });
          }
        }
        feitos += rows.length;
        if (opcoes.progresso && total)
          await opcoes.progresso(
            Math.min(95, (feitos / total) * 95),
            `${feitos.toLocaleString('pt-BR')} de ${total.toLocaleString('pt-BR')} documentos conferidos`,
          );
        await ceder(true);
        if (rows.length < DOCUMENTOS_POR_PAGINA_CONFERIR) break;
        depoisDe = rows[rows.length - 1]!.id;
      }
    }

    await ceder(true);
    const gravadas = await lerLinhasGravadas(db);
    const gravado = normalizar(gravadas.contas, gravadas.movimentos, {
      vendaDoPagamento: gravadas.vendaDoPagamento,
    });
    const esperado = normalizar(contas, movimentos, {
      chavesDasContas: chavesDasContas(gravadas.contas, gravadas.vendaDoPagamento),
    });
    const brutas: DiferencaBruta[] = [
      ...compararConjuntos(esperado, gravado),
      ...avisos.map((a) => ({
        ...a,
        esperado: a.esperado ?? null,
        gravado: null,
      })),
    ];

    // Os nomes da loja e da forma (a lista e o resumo são para a pessoa).
    const { rows: lojas } = await db.execute<{ id: string; rotulo: string }>(sql`
      select id, codigo::text || ' – ' || nome as rotulo from lojas`);
    const { rows: formas } = await db.execute<{ id: string; descricao: string }>(sql`
      select id, descricao from formas_pagamento`);
    const nomeLoja = new Map(lojas.map((l) => [minusculo(l.id), l.rotulo]));
    const nomeForma = new Map(formas.map((f) => [minusculo(f.id), f.descricao]));
    const diferencas: DiferencaFinanceiro[] = brutas.map((b) => ({
      ...b,
      loja: b.lojaId ? (nomeLoja.get(minusculo(b.lojaId)) ?? null) : null,
      forma: b.formaPagamentoId ? (nomeForma.get(minusculo(b.formaPagamentoId)) ?? null) : null,
    }));
    return {
      modo: 'conferir',
      documentos,
      itens: { esperados: esperado.size, gravados: gravado.size },
      totalDiferencas: diferencas.length,
      diferencas: diferencas.slice(0, LIMITE_DIFERENCAS_CONFERENCIA),
      resumo: resumirDiferencas(diferencas),
      duracaoMs: Date.now() - inicio,
      erros,
    };
  });
}

/**
 * A leitura do comando (`db:reprocessar-financeiro --conferir`): a conexão da role dona numa transação só leitura (a
 * primeira instrução é a do `conferirFinanceiro`), desfeita no fim (nada a confirmar).
 */
export function leitorConferenciaDoCliente(cliente: ClienteDoComando): LeitorConferencia {
  return async <T>(fn: (db: DbEmpresa) => Promise<T>): Promise<T> => {
    await cliente.query('begin');
    try {
      return await fn(drizzle(cliente as unknown as NodePgClient) as unknown as DbEmpresa);
    } finally {
      await cliente.query('rollback').catch(() => undefined);
    }
  };
}
