/**
 * Consultas online de venda do caixa (Fase 3, F3-B45; SYNC 1.4, 16.3, 20.7; PDV 13.3, 23.1; D143 item 6, D222, D223,
 * F3-Q23; README da API › decisão 271). Só leitura, fora da idempotência e do T13:
 *
 * - `GET /sync/consultas/vendas/:id/estado`: antes de cancelar ou trocar, o caixa pergunta se a venda **dele** (do
 *   mesmo caixa) já foi cancelada ou devolvida na nuvem. A venda de outro caixa, ou que ainda não chegou, é a mesma
 *   404 com `detalhes.venda_id` (o 404 sem ele é a rota que a API antiga não tem). Nenhum dado de cliente;
 * - `GET /sync/consultas/vendas/busca`: a venda para a troca **na empresa toda** (F3-Q23: a troca de uma venda de
 *   outra loja), pelo cupom de troca, pela loja + caixa + número (o número só é único por loja e caixa, D223) ou pelo
 *   CPF/CNPJ do cliente. Só os campos da troca, sem custo. Pelo cupom ou pelo número, a venda de **outra loja** sai sem
 *   o cliente (`cliente_id` e `cpf_cnpj_nota` nulos): sem isso, o número sequencial deixaria varrer o histórico de
 *   compras dos clientes das outras lojas sem os limites da busca por cliente (revisão de segurança do PR-25).
 *
 * **Limites de privacidade** da busca por cliente (LGPD): só as vendas dentro de `pdv.dias_validade_cupom_troca` da loja
 * do terminal (o dia da venda conta inteiro: um dia a mais na janela), no máximo `MAXIMO_VENDAS_BUSCA_CLIENTE`, o
 * documento mascarado na resposta, o limite por terminal (`admitirConsultaCliente`) e a auditoria `consulta_cliente`
 * com o documento mascarado e o operador que o caixa informou (só como registro). O documento acha a venda pelo
 * `cpf_cnpj_nota` e pelo cliente cadastrado com ele (sem o cliente excluído: o documento de quem foi excluído não religa
 * o histórico, F3-B37). Custo: a busca parte da janela pelo `ix_vendas_loja_finalizada`, loja a loja.
 */
import {
  mascararDocumento,
  MAXIMO_VENDAS_BUSCA_CLIENTE,
  type BuscaVendasQuery,
  type RespostaBuscaVendas,
  type RespostaEstadoVenda,
  type VendaTroca,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { AuditoriaService } from '../../auditoria/auditoria.service.js';
import { TIPO_FORMA_BAIXA_INTERNA } from '../../vendas/baixa-interna.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import type { DbEmpresa, Tenancy } from '../../tenancy/tenancy.js';
import { ErroSync } from '../erros.js';
import type { TerminalAutenticado } from '../terminal.js';
import { admitirConsultaCliente } from './limites-online.js';

/** A janela da busca por cliente (a mesma do prazo da troca, impresso no cupom de troca). */
export const CHAVE_DIAS_VALIDADE_CUPOM_TROCA = 'pdv.dias_validade_cupom_troca';

/** Os status de venda que chegam à nuvem (o rascunho do ERP fica fora). */
const STATUS_NA_NUVEM = sql`('pedido_pendente', 'finalizada', 'cancelada')`;

type LinhaVenda = Omit<VendaTroca, 'itens' | 'baixa_interna'>;
type LinhaItem = VendaTroca['itens'][number] & { venda_id: string };

const COLUNAS_VENDA = sql`v.id, v.loja_id, l.codigo::int as loja_codigo, v.numero_caixa::int as numero_caixa,
  v.numero::bigint as numero, v.numero_exibicao, v.status, v.devolucao, v.finalizada_em,
  v.dia_operacional::text as dia_operacional, v.total::text as total, v.cliente_id, v.cpf_cnpj_nota`;

/**
 * As vendas do documento na janela, loja a loja (o `ix_vendas_loja_finalizada` de cada loja, depois o filtro do
 * documento), as mais novas primeiro; uma a mais que o máximo diz se a lista foi cortada.
 */
export function sqlVendasDoCliente(documento: string, desde: Date, limite: number): SQL {
  return sql`
    with clientes as (
      select id from pessoas where cpf_cnpj = ${documento} and excluido_em is null
    )
    select ${COLUNAS_VENDA}
      from lojas l
      cross join lateral (
        select x.* from vendas x
         where x.loja_id = l.id and x.finalizada_em >= ${desde.toISOString()}::timestamptz
           and x.status in ${STATUS_NA_NUVEM} and x.excluido_em is null
           and (x.cpf_cnpj_nota = ${documento} or x.cliente_id in (select id from clientes))
         order by x.finalizada_em desc
         limit ${limite}
      ) v
     where l.excluido_em is null
     order by v.finalizada_em desc, v.id desc
     limit ${limite}`;
}

/** As vendas da busca com os itens (uma ida ao banco para os itens de todas). */
async function comItens(db: DbEmpresa, vendas: LinhaVenda[]): Promise<VendaTroca[]> {
  if (!vendas.length) return [];
  const ids = `{${vendas.map((v) => v.id).join(',')}}`;
  const { rows } = await db.execute<LinhaItem>(sql`
    select venda_id, id, sequencia, produto_id, variacao_id, descricao, unidade, quantidade::text as quantidade,
           quantidade_devolvida::text as quantidade_devolvida, valor_liquido::text as valor_liquido, lote_id, lote,
           kit_grupo_id, kit_produto_id, vasilhame_item_origem_id, cancelado
      from itens_venda
     where venda_id = any(${ids}::uuid[]) and excluido_em is null
     order by venda_id, sequencia`);
  const porVenda = new Map<string, VendaTroca['itens']>();
  for (const { venda_id, ...item } of rows) {
    const lista = porVenda.get(venda_id) ?? [];
    lista.push(item);
    porVenda.set(venda_id, lista);
  }
  // A baixa interna (F3-B52; a regra do F3-B51, `classificarBaixaInterna`): todos os pagamentos aprovados (ou estornados,
  // na cancelada) são `consumo_interno` no pagamento e no cadastro da forma. O caixa recusa a troca dela.
  const { rows: baixas } = await db.execute<{ venda_id: string }>(sql`
    select p.venda_id
      from pagamentos_venda p join formas_pagamento f on f.id = p.forma_pagamento_id
     where p.venda_id = any(${ids}::uuid[]) and p.status in ('aprovado', 'estornado') and p.excluido_em is null
     group by p.venda_id
    having bool_and(p.tipo_forma = ${TIPO_FORMA_BAIXA_INTERNA} and f.tipo_forma = ${TIPO_FORMA_BAIXA_INTERNA})`);
  const deBaixa = new Set(baixas.map((b) => b.venda_id));
  return vendas.map((v) => ({
    ...v,
    numero: Number(v.numero),
    finalizada_em: v.finalizada_em ? new Date(v.finalizada_em).toISOString() : null,
    cpf_cnpj_nota: mascararDocumento(v.cpf_cnpj_nota),
    itens: porVenda.get(v.id) ?? [],
    baixa_interna: deBaixa.has(v.id),
  }));
}

export class VendasOnline {
  constructor(
    private readonly tenancy: Tenancy,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** `GET /sync/consultas/vendas/:id/estado`: só a venda do caixa do terminal. */
  async estado(terminal: TerminalAutenticado, vendaId: string): Promise<RespostaEstadoVenda> {
    return this.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<{
        id: string;
        status: RespostaEstadoVenda['status'];
        devolucao: RespostaEstadoVenda['devolucao'];
        cancelada_em: Date | null;
      }>(sql`
        select id, status, devolucao, cancelada_em from vendas
         where id = ${vendaId} and caixa_id = ${terminal.caixaId} and excluido_em is null
           and status in ${STATUS_NA_NUVEM}`);
      const v = rows[0];
      if (!v) {
        throw new ErroSync('NAO_ENCONTRADO', 'Venda deste caixa não encontrada na nuvem.', {
          venda_id: vendaId,
        });
      }
      const { rows: itens } = await db.execute<RespostaEstadoVenda['itens'][number]>(sql`
        select id as item_venda_id, sequencia, quantidade::text as quantidade,
               quantidade_devolvida::text as quantidade_devolvida, cancelado
          from itens_venda where venda_id = ${vendaId} and excluido_em is null order by sequencia`);
      return {
        agora_servidor: new Date().toISOString(),
        venda_id: v.id,
        status: v.status,
        devolucao: v.devolucao,
        cancelada_em: v.cancelada_em ? new Date(v.cancelada_em).toISOString() : null,
        itens,
      };
    });
  }

  /** `GET /sync/consultas/vendas/busca`: um dos três modos (a query já validada). */
  async buscar(terminal: TerminalAutenticado, q: BuscaVendasQuery): Promise<RespostaBuscaVendas> {
    if (q.cpf !== undefined) return this.buscarPorCliente(terminal, q.cpf, q.operador_id ?? null);
    const [loja, caixa, numero] = q.codigo_ct
      ? [q.codigo_ct.lojaCodigo, q.codigo_ct.numeroCaixa, q.codigo_ct.numeroVenda]
      : [q.loja!, q.caixa!, q.numero!];
    return this.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<LinhaVenda>(sql`
        select ${COLUNAS_VENDA}
          from vendas v join lojas l on l.id = v.loja_id
         where l.codigo = ${loja} and v.numero_caixa = ${caixa} and v.numero = ${numero}
           and v.status in ${STATUS_NA_NUVEM} and v.excluido_em is null
         limit 1`);
      // A venda de outra loja sai sem o cliente (`cliente_id` e `cpf_cnpj_nota` nulos): o número é sequencial por loja e
      // caixa e esta busca não tem a janela, o limite nem a auditoria da busca por cliente, então devolver o cliente
      // aqui deixaria um caixa varrer o histórico de compras dos clientes de todas as lojas. A troca só precisa dos
      // itens, e o cliente de outra loja se informa de novo no caixa. A da própria loja segue com o cliente (o espelho
      // do caixa já tem os clientes da loja). Revisão de segurança do PR-25 (D63); README da API › decisão 271.
      const semClienteDeOutraLoja = rows.map((v) =>
        v.loja_id === terminal.lojaId ? v : { ...v, cliente_id: null, cpf_cnpj_nota: null },
      );
      return {
        agora_servidor: new Date().toISOString(),
        vendas: await comItens(db, semClienteDeOutraLoja),
        truncado: false,
      };
    });
  }

  private async buscarPorCliente(
    terminal: TerminalAutenticado,
    documento: string,
    operadorId: string | null,
  ): Promise<RespostaBuscaVendas> {
    admitirConsultaCliente(terminal);
    const r = await this.tenancy.cx().consulta(async (db) => {
      const dias = await lerConfiguracao<number>(db, CHAVE_DIAS_VALIDADE_CUPOM_TROCA, terminal.lojaId);
      const janela = typeof dias === 'number' && dias >= 0 ? dias : 30;
      // O dia da venda conta inteiro (o prazo do cupom é "data da venda + dias"): um dia a mais na janela.
      const desde = new Date(Date.now() - (janela + 1) * 86_400_000);
      const { rows } = await db.execute<LinhaVenda>(
        sqlVendasDoCliente(documento, desde, MAXIMO_VENDAS_BUSCA_CLIENTE + 1),
      );
      const truncado = rows.length > MAXIMO_VENDAS_BUSCA_CLIENTE;
      const vendas = await comItens(db, rows.slice(0, MAXIMO_VENDAS_BUSCA_CLIENTE));
      return { janela, vendas, truncado };
    });
    const mascarado = mascararDocumento(documento);
    await this.tenancy.cx().transacao(async (tx) => {
      await this.auditoria.registrar(
        tx,
        {
          origem: 'pdv',
          terminalId: terminal.terminalId,
          lojaId: terminal.lojaId,
          ip: terminal.ip,
          requisicaoId: terminal.cabecalhos.requisicaoId,
        },
        {
          acao: 'consulta_cliente',
          entidade: 'vendas',
          localizacao: 'PDV › Troca (busca da venda)',
          descricao: `Busca de vendas pelo documento ${mascarado} (${r.vendas.length} achada(s))`,
          depois: {
            documento: mascarado,
            encontradas: r.vendas.length,
            truncado: r.truncado,
            janela_dias: r.janela,
            // O operador que o caixa informou: só registro, sem autoridade (a chamada é do terminal).
            operador_informado_id: operadorId,
          },
        },
      );
    });
    return { agora_servidor: new Date().toISOString(), vendas: r.vendas, truncado: r.truncado };
  }
}
