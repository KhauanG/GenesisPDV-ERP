import { Controller, Get, Inject, Query } from '@nestjs/common';
import {
  ALERTA_EVENTO_COM_ERRO,
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTA_LIMITE_CREDITO_EXCEDIDO,
  ALERTAS_PAINEL_VENDAS,
  ALERTAS_RECEBIMENTO_CREDIARIO,
  ALERTA_EVENTO_DESCARTADO,
  ALERTA_EVENTO_DIVERGENTE,
  ALERTA_LACUNA_DECLARADA,
  ALERTA_RELOGIO_DESVIO,
  ALERTA_TOKEN_ANTERIOR_REUTILIZADO,
  CONFIGURACOES_POR_CHAVE,
  dashboardQuerySchema,
  dec,
  decTexto,
  MAXIMO_ITENS_PAINEL_DASHBOARD,
  mesOperacionalEm,
  rotuloMes,
  statusConexao,
  type ContasVencendoHojeTipo,
  type Dashboard,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { inArray, sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { ErroApi } from '../comum/erros.js';
import { terminaisPdv } from '../database/controle/schema.js';
import { Sessao } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { terminaisAbaixoDeRecursoLigado } from '../configuracoes/versao-pdv.js';
import { estoqueVisivel } from '../estoques/permitidos.js';
import {
  ABERTAS,
  HOJE_NA_LOJA_DA_CONTA,
  SALDO_LINHA,
  SITUACAO_EXIBIDA,
} from '../financeiro/contas-listagem.js';
import { ncmVigente } from '../produtos/ncm.js';
import type { Servicos } from '../servicos.js';
import { terminalDoAlerta } from '../terminais/fila-decisao.js';
import { ALERTA_EVENTOS_NAO_RESOLVIDOS, ALERTA_FORCA_BRUTA } from '../terminais/revogacao.js';
import { condicoesLoja, diaOperacionalAtual, lojaVisivel } from '../vendas/consultas.js';
import { lojaEmissaoDoAlertaSql } from '../vendas/vales-erp.js';
import { DIA_TROCA, NAO_BAIXA_INTERNA, TROCA_CONTA } from '../relatorios/comum-vendas.js';

const FUSO = 'America/Sao_Paulo';
const HORAS_ALERTA_SESSAO = 'pdv.horas_alerta_sessao';

/**
 * Tipos do painel mínimo de alertas críticos (C14; O11): só os que têm onde decidir, para onde cada linha leva (o
 * detalhe do terminal, ERP 12.4–12.5, ou a listagem, para a força bruta). Um tipo crítico novo entra aqui quando
 * ganhar a sua tela (o `RELOGIO_SUSPEITO` é só aviso, nunca crítico); o painel completo, com todos os tipos e o
 * "Ciente" no próprio painel, é da Fase 5.
 */
const TIPOS_ALERTA_PAINEL = [
  ALERTA_EVENTO_DESCARTADO,
  ALERTA_EVENTO_COM_ERRO,
  ALERTA_EVENTO_DIVERGENTE,
  ALERTA_LACUNA_DECLARADA,
  ALERTA_EVENTOS_NAO_RESOLVIDOS,
  ALERTA_TOKEN_ANTERIOR_REUTILIZADO,
  ALERTA_FORCA_BRUTA,
  // C16 (SYNC 12.4): o desvio do relógio acima de 5 min, no detalhe do terminal; fecha sozinho com o desvio normal.
  ALERTA_RELOGIO_DESVIO,
] as const;

/**
 * Os críticos de Vendas no painel (F3-B50; D231): o vale com saldo negativo, o vale cancelado ou vencido usado, a
 * venda já trocada cancelada inteira no caixa, desde o F3-B51 (D233) a baixa interna misturada com outra forma e, desde
 * o F3-B60, o orçamento convertido em duas vendas (o link à segunda venda) e, desde o F4-B15b, o financeiro pendente
 * (o da venda; desde o F4-B16 também o da sessão de caixa e o dos movimentos da gaveta), para quem tem `vendas.ver`,
 * com o link ao vale, à venda ou, com `fechamentos_caixa.ver`, à conferência da sessão (o "Ciente" fica lá). Só
 * aqui: quem vê só os terminais não recebe o financeiro pendente (D231). A chave do cache separa quem vê estes dos que
 * veem os dos terminais.
 */
const TIPOS_ALERTA_PAINEL_VENDAS: readonly string[] = ALERTAS_PAINEL_VENDAS;
const TIPOS_ALERTA_PAINEL_TERMINAIS: readonly string[] = TIPOS_ALERTA_PAINEL;

/** As parcelas de um tipo no painel "Contas vencendo hoje" (o total e o saldo vêm na própria linha, da janela). */
function painelVencendoHoje(
  linhas: ReadonlyArray<{
    tipo: TipoContaFinanceira;
    parcela_id: string;
    conta_id: string;
    conta_codigo: number;
    pessoa_nome: string | null;
    descricao: string;
    numero: number;
    quantidade_parcelas: number;
    saldo: string;
    loja_nome: string;
    total: number;
    saldo_tipo: string;
  }>,
  tipo: TipoContaFinanceira,
): ContasVencendoHojeTipo {
  const doTipo = linhas.filter((l) => l.tipo === tipo);
  return {
    total: doTipo[0]?.total ?? 0,
    saldo: doTipo[0]?.saldo_tipo ?? '0.00',
    recentes: doTipo.map((l) => ({
      parcelaId: l.parcela_id,
      contaId: l.conta_id,
      contaCodigo: l.conta_codigo,
      pessoaNome: l.pessoa_nome,
      descricao: l.descricao,
      numero: l.numero,
      quantidadeParcelas: l.quantidade_parcelas,
      saldo: decTexto(l.saldo, 2),
      lojaNome: l.loja_nome,
    })),
  };
}

const diasNoMes = (mes: string) => {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a!, m!, 0)).getUTCDate();
};

/**
 * Início – Dashboard (ERP 6): pessoas e produtos (com sem preço e NCM inválido), vendas do PDV (Fase 1C, C12) no mês,
 * por loja (dia e mês) e por dia, PDVs e estoque abaixo do mínimo; as contas do mês (F4-B12, abaixo). As vendas contam
 * pelo **dia operacional** (D7) que o caixa gravou: só as finalizadas, e a cancelada abate (sai do total). A loja de
 * treino (O10) fica de fora por padrão, salvo escolhida no filtro. Cache de 60 s por empresa × loja × mês × treino ×
 * o que o usuário enxerga (ERP 6 "Regras").
 *
 * O mês padrão é o do **dia operacional da empresa** (fuso de Brasília e o corte da empresa, D7), não o do
 * calendário: em 01/11 às 02:00, com o corte das 05:00, o "hoje" das lojas ainda é 31/10 e o mês mostrado continua
 * outubro, com o turno da noite em andamento (antes o card do mês zerava enquanto a coluna do dia mostrava 31/10). A
 * loja com corte próprio pode ficar uma ou duas horas fora desse mês na virada; quem quiser outro mês o escolhe.
 *
 * As vendas contam também as lojas **inativas** (a loja desativada no dia 20 vendeu do dia 1 ao 19): a listagem de
 * Vendas, para onde o card leva, não olha `lojas.ativa`, e o total precisa bater com ela (ERP 15.4: "mesma regra do
 * Dashboard"). A loja inativa só aparece na tabela por loja quando tem venda no mês ou no dia; o estoque abaixo do
 * mínimo e os PDVs continuam só com as lojas ativas.
 *
 * Fase 1C (C14; O11): o painel mínimo de **alertas críticos** abertos (com `terminais.ver`) dos tipos de
 * `TIPOS_ALERTA_PAINEL`, todos do PDV e dos terminais e com o terminal para o link (`terminalDoAlerta`), das lojas
 * filtradas e os sem loja (força bruta na ativação), e as **sessões de caixa abertas há mais de
 * `pdv.horas_alerta_sessao`** (com `fechamentos_caixa.ver`; ERP 14.9). Os dois seguem a loja do filtro com a de treino
 * junto, como os PDVs, e trazem o total mais os 10 primeiros. Desde o F3-B50 (D231), o painel traz também os críticos
 * de Vendas (`TIPOS_ALERTA_PAINEL_VENDAS`, com `vendas.ver`), com o link ao vale ou à venda.
 *
 * Desde o F3-B50A (D221; README da API › decisão 275), as **devoluções**: a venda continua com o total cobrado, e o mês
 * e cada loja (dia e mês) ganham o devolvido das trocas registradas pelo **dia operacional da troca** (a regra comum do
 * `comum-vendas.ts`), na loja da troca, e o líquido = total − devolvido. O ticket médio continua sobre o total cobrado
 * e o gráfico por dia, com o total das vendas. A loja inativa só com troca no mês entra no devolvido do mês, sem linha
 * na tabela por loja (a linha vem das vendas).
 *
 * Desde o F3-B52b (README da API › decisão 278), a **baixa interna** (a avaria e o consumo lançados no caixa pela forma
 * `consumo_interno`, `baixaInterna` do `comum-vendas.ts`) fica fora das duas consultas de venda (por loja e por dia),
 * como nos relatórios e na listagem de Vendas: uma avaria não muda o total, a quantidade nem o ticket médio. A loja
 * inativa só com baixa interna fica fora da tabela por loja.
 *
 * Desde o F3-B52c (D239; README da API › decisão 279), os **caixas abaixo da versão de um recurso com trava já ligado**
 * (`terminaisAbaixoDeRecursoLigado`: as promoções ou o comodato ligados na loja, ou a forma de baixa interna oferecida
 * no PDV), com `terminais.ver`: o caixa ativado antes da trava, ou depois com um instalador antigo, cobra diferente dos
 * atualizados. É calculado a cada leitura (o cache de 60 s vale), então some quando o caixa atualiza ou o recurso é
 * desligado.
 *
 * Desde o F4-B12 (README da API › decisão 319), as **contas do mês** (com `dashboard.ver_financeiro`): as parcelas com
 * vencimento no mês, sem as canceladas e as renegociadas, das lojas filtradas (a de treino fora por padrão, a inativa
 * junto, as mesmas condições da listagem de contas para onde o card leva). O total é o valor líquido; o recebido/pago,
 * o já baixado; o em aberto, o saldo; e o **atrasado**, o saldo das vencidas antes de hoje no fuso da loja da conta
 * (a mesma Atrasada derivada da listagem). E o painel **"Contas vencendo hoje"** (com `contas_receber.ver` /
 * `contas_pagar.ver`, cada tipo pela sua): as parcelas com saldo que vencem hoje no fuso da loja da conta, de qualquer
 * mês, com o total, o saldo e as 10 de maior saldo. A chave do cache leva as duas permissões.
 *
 * Desde o F4-B24 (SYNC 14.3; README da API › decisão 335), o painel **"Clientes acima do limite de crédito"** (com
 * `contas_receber.ver`): os `LIMITE_CREDITO_EXCEDIDO` abertos (o `aviso` e o `info`, que o painel de críticos não
 * mostra), o `aviso` primeiro, com o link ao cadastro da pessoa, onde se decide. É o ponto de descoberta do alerta da
 * corrida dos caixas offline (D9): sem ele, só quem abrisse a venda ou o cadastro certo o veria.
 *
 * Desde o F4-B25 (SYNC 9.25; README da API › decisão 336), o painel **"Recebimentos de crediário com aviso"** (com
 * `contas_receber.ver`): os `RECEBIMENTO_CREDIARIO_A_MAIOR` (o excedente que virou crédito do cliente) e os
 * `RECEBIMENTO_CREDIARIO_DIVERGENTE` abertos das lojas filtradas, com o link à pessoa e à sessão de caixa; e o
 * `FINANCEIRO_PENDENTE` do recebimento, no painel de críticos, leva à sessão do recebimento.
 */
@Controller('dashboard')
export class DashboardController {
  private readonly cache = new Map<string, { valor: Dashboard; expira: number }>();

  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('dashboard.ver')
  @Get()
  async obter(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<Dashboard> {
    const q = validar(dashboardQuerySchema, query);
    if (q.lojaId && sessao.lojas !== null && !sessao.lojas.includes(q.lojaId))
      throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
    const mes = q.mes ?? (await this.mesOperacional());
    const verFinanceiro = sessao.permissoes.has('dashboard.ver_financeiro');
    const verPdvs = sessao.permissoes.has('terminais.ver');
    const verVendas = sessao.permissoes.has('vendas.ver');
    const verEstoque = sessao.permissoes.has('estoque_saldos.ver');
    const verSessoes = sessao.permissoes.has('fechamentos_caixa.ver');
    const verReceber = sessao.permissoes.has('contas_receber.ver');
    const verPagar = sessao.permissoes.has('contas_pagar.ver');
    const chave = [
      sessao.empresa.empresaId,
      q.lojaId ?? '*',
      mes,
      q.treino,
      sessao.lojas === null ? '*' : [...sessao.lojas].sort().join(','),
      sessao.estoques === null ? '*' : [...sessao.estoques].sort().join(','),
      verFinanceiro,
      verPdvs,
      verVendas,
      verEstoque,
      verSessoes,
      verReceber,
      verPagar,
    ].join('|');
    const agora = Date.now();
    const emCache = this.cache.get(chave);
    const validade = this.s.config.dashboardCacheMs;
    if (validade > 0 && emCache && emCache.expira > agora) return emCache.valor;

    const lojasFiltro: SQL[] = [sql`l.excluido_em is null`, sql`l.ativa`];
    // Os PDVs seguem a loja do filtro com a de treino junto (o terminal dela também precisa de acompanhamento); as
    // vendas e o estoque abaixo do mínimo deixam a loja de treino de fora, salvo escolhida (O10). As vendas contam a
    // loja inativa (`ondeLojasVendas`, como a listagem de Vendas); o estoque e os PDVs, só as ativas.
    if (q.lojaId) lojasFiltro.push(sql`l.id = ${q.lojaId}`);
    if (sessao.lojas !== null) lojasFiltro.push(sql`l.id = any(${`{${sessao.lojas.join(',')}}`}::uuid[])`);
    const ondeLojas = sql.join(lojasFiltro, sql` and `);
    const ondeLojasVendas = sql.join([sql`l.excluido_em is null`, ...condicoesLoja(sessao, q)], sql` and `);
    const ondeLojasReais = sql`${ondeLojasVendas} and l.ativa`;
    // Estoque abaixo do mínimo: além da loja, o estoque dela tem de estar entre os permitidos (decisão 149).
    const estoqueBaixoVisivel = estoqueVisivel(sessao, sql`l.estoque_id`) ?? sql`true`;
    const diaMes = sql`(${`${mes}-01`}::date)`;
    const anterior = sql`(${diaMes} - interval '1 month')::date`;
    const inicio = sql`(${`${mes}-01`}::date)::timestamp at time zone ${FUSO}`;
    const fim = sql`((${`${mes}-01`}::date + interval '1 month')::timestamp) at time zone ${FUSO}`;
    // Alertas: os da loja do filtro (ou das permitidas) e os da empresa, sem loja. O alerta de vale vale também pela
    // loja de emissão do vale (README da API › decisão 274): o `VALE_INVALIDO_UTILIZADO` fica na loja do caixa que usou
    // o vale, e quem tem a loja de emissão também precisa vê-lo (o detalhe do vale abre para as duas).
    const alertasFiltro: SQL[] = [];
    if (q.lojaId)
      alertasFiltro.push(
        sql`(a.loja_id is null or a.loja_id = ${q.lojaId} or ${lojaEmissaoDoAlertaSql} = ${q.lojaId})`,
      );
    const alertaVisivel = lojaVisivel(sessao, sql`a.loja_id`);
    if (alertaVisivel)
      alertasFiltro.push(
        sql`(a.loja_id is null or ${alertaVisivel} or ${lojaVisivel(sessao, lojaEmissaoDoAlertaSql)})`,
      );
    // Os tipos do painel pelo que o usuário enxerga (D231): os dos terminais com `terminais.ver`, os de Vendas com
    // `vendas.ver`; sem nenhum dos dois, o painel é `null`.
    const tiposPainel = [
      ...(verPdvs ? TIPOS_ALERTA_PAINEL_TERMINAIS : []),
      ...(verVendas ? TIPOS_ALERTA_PAINEL_VENDAS : []),
    ];
    const verAlertas = tiposPainel.length > 0;
    // O link à conferência da sessão (o financeiro pendente do caixa, F4-B16) só para quem a abre: a rota pede
    // `fechamentos_caixa.ver`; sem ela, o alerta aparece sem o link.
    // F4-B25: o do recebimento de crediário no caixa leva à sessão em que ele foi feito (`dados.sessao_caixa_id`).
    const sessaoDoAlerta = verSessoes
      ? sql`case when a.entidade = 'sessoes_caixa' and a.tipo = ${ALERTA_FINANCEIRO_PENDENTE} then a.registro_id
                 when a.entidade = 'recebimentos_crediario' and a.tipo = ${ALERTA_FINANCEIRO_PENDENTE}
                   then (a.dados ->> 'sessao_caixa_id')::uuid end`
      : sql`null`;
    // Os recebimentos de crediário no caixa com aviso (F4-B25): as lojas dos alertas, sem a severidade do painel.
    const ondeRecebimentos = sql.join(
      [
        sql`a.entidade = 'recebimentos_crediario'`,
        sql`a.tipo = any(${`{${ALERTAS_RECEBIMENTO_CREDIARIO.join(',')}}`}::text[])`,
        sql`a.resolvido_em is null`,
        sql`a.excluido_em is null`,
        ...alertasFiltro,
      ],
      sql` and `,
    );
    const ondeAlertas = sql.join(
      [
        sql`a.severidade = 'critico'`,
        sql`a.tipo = any(${`{${(tiposPainel.length ? tiposPainel : ['-']).join(',')}}`}::text[])`,
        sql`a.resolvido_em is null`,
        sql`a.excluido_em is null`,
        ...alertasFiltro,
      ],
      sql` and `,
    );

    // As contas (F4-B12): as condições da listagem de contas (a loja do filtro, as permitidas e a de treino; a inativa
    // junto), com a conta e a parcela não excluídas.
    const ondeContas = sql.join(
      [sql`p.excluido_em is null`, sql`c.excluido_em is null`, ...condicoesLoja(sessao, q)],
      sql` and `,
    );
    const tiposHoje: TipoContaFinanceira[] = [
      ...(verReceber ? (['receber'] as const) : []),
      ...(verPagar ? (['pagar'] as const) : []),
    ];

    const valor = await this.s.tenancy.cx().consulta(async (db) => {
      const [
        pessoas,
        produtos,
        lojas,
        devolvidos,
        porDia,
        pdvs,
        estoque,
        alertasRecentes,
        alertasPorTipo,
        sessoesAntigas,
        contasMes,
        vencendoHoje,
        acimaDoLimite,
        recebimentosCrediario,
      ] = await Promise.all([
        db.execute<{ ativas: number; novas: number }>(sql`
          select count(*) filter (where ativa)::int as ativas,
                 count(*) filter (where criado_em >= ${inicio} and criado_em < ${fim})::int as novas
            from pessoas where excluido_em is null`),
        db.execute<{ ativos: number; sem_preco: number; ncm_invalido: number }>(sql`
          select count(*)::int as ativos,
                 count(*) filter (where tipo <> 'materia_prima' and preco_venda <= 0)::int as sem_preco,
                 count(*) filter (where tipo not in ('kit', 'servico')
                                    and (ncm is null or not ${ncmVigente(sql`p.ncm`)}))::int as ncm_invalido
            from produtos p where excluido_em is null and ativo`),
        // Vendas por loja: as finalizadas do mês e do dia operacional corrente de cada loja (fuso e corte dela).
        db.execute<{
          id: string;
          codigo: number;
          nome: string;
          treino: boolean;
          total_mes: string;
          qtd_mes: number;
          total_dia: string;
          qtd_dia: number;
        }>(sql`
          select l.id, l.codigo, l.nome, l.treino,
                 coalesce(sum(v.total) filter (where v.dia_operacional >= ${diaMes}
                                                 and v.dia_operacional < (${diaMes} + interval '1 month')::date), 0)::numeric(15, 2)::text as total_mes,
                 count(v.id) filter (where v.dia_operacional >= ${diaMes}
                                       and v.dia_operacional < (${diaMes} + interval '1 month')::date)::int as qtd_mes,
                 coalesce(sum(v.total) filter (where v.dia_operacional = h.hoje), 0)::numeric(15, 2)::text as total_dia,
                 count(v.id) filter (where v.dia_operacional = h.hoje)::int as qtd_dia
            from lojas l
            cross join lateral (select ${diaOperacionalAtual} as hoje) h
            left join vendas v on v.loja_id = l.id and v.status = 'finalizada' and ${NAO_BAIXA_INTERNA}
                              and ((v.dia_operacional >= ${diaMes} and v.dia_operacional < (${diaMes} + interval '1 month')::date)
                                   or v.dia_operacional = h.hoje)
           where ${ondeLojasVendas}
           group by l.id, l.codigo, l.nome, l.treino, l.ativa
          having l.ativa or count(v.id) > 0
           order by l.codigo`),
        // O devolvido por loja (F3-B50A): as trocas registradas do mês e do dia operacional corrente da loja, pelo dia
        // operacional da troca (o da sessão do caixa; na do ERP, o de `ocorrida_em` pelo corte da loja).
        db.execute<{ id: string; devolvido_mes: string; devolvido_dia: string }>(sql`
          select l.id,
                 coalesce(sum(x.valor) filter (where d.dia >= ${diaMes}
                                                 and d.dia < (${diaMes} + interval '1 month')::date), 0)::numeric(15, 2)::text as devolvido_mes,
                 coalesce(sum(x.valor) filter (where d.dia = h.hoje), 0)::numeric(15, 2)::text as devolvido_dia
            from trocas tr
            join lojas l on l.id = tr.loja_id
            cross join lateral (select ${diaOperacionalAtual} as hoje) h
            cross join lateral (select ${DIA_TROCA} as dia) d
            cross join lateral (select sum(it.valor_total) as valor from itens_troca it where it.troca_id = tr.id) x
           where ${TROCA_CONTA} and ${ondeLojasVendas}
             and ((d.dia >= ${diaMes} and d.dia < (${diaMes} + interval '1 month')::date) or d.dia = h.hoje)
           group by l.id`),
        db.execute<{ dia: number; total: string; anterior: string }>(sql`
          select extract(day from v.dia_operacional)::int as dia,
                 coalesce(sum(v.total) filter (where v.dia_operacional >= ${diaMes}), 0)::numeric(15, 2)::text as total,
                 coalesce(sum(v.total) filter (where v.dia_operacional < ${diaMes}), 0)::numeric(15, 2)::text as anterior
            from vendas v join lojas l on l.id = v.loja_id
           where v.status = 'finalizada' and ${NAO_BAIXA_INTERNA} and ${ondeLojasVendas}
             and v.dia_operacional >= ${anterior} and v.dia_operacional < (${diaMes} + interval '1 month')::date
           group by 1`),
        verPdvs
          ? db.execute<{ id: string; ultimo_contato_em: Date | null; pendencias: boolean }>(sql`
              select t.id, t.ultimo_contato_em,
                     (t.eventos_pendentes > 0 or t.nfce_contingencia_pendentes > 0) as pendencias
                from terminais t join lojas l on l.id = t.loja_id
               where t.status = 'ativo' and t.excluido_em is null and ${ondeLojas}`)
          : null,
        verEstoque
          ? db.execute<{
              produto_id: string;
              produto_nome: string;
              loja_nome: string;
              q: string;
              minimo: string;
            }>(sql`
              select p.id as produto_id, p.nome as produto_nome, l.nome as loja_nome,
                     coalesce(sum(s.quantidade), 0)::text as q, pl.estoque_minimo::text as minimo
                from produtos_lojas pl
                join produtos p on p.id = pl.produto_id and p.excluido_em is null and p.ativo and p.controla_estoque
                join lojas l on l.id = pl.loja_id
                left join saldos_estoque s on s.produto_id = p.id and s.estoque_id = l.estoque_id
                left join tipos_estoque t on t.id = s.tipo_estoque_id
               where pl.excluido_em is null and pl.estoque_minimo > 0 and ${ondeLojasReais}
                 and (t.id is null or t.vendavel) and ${estoqueBaixoVisivel}
               group by p.id, p.nome, l.nome, l.codigo, pl.estoque_minimo
              having coalesce(sum(s.quantidade), 0) < pl.estoque_minimo
               order by coalesce(sum(s.quantidade), 0) - pl.estoque_minimo, p.nome
               limit 10`)
          : null,
        verAlertas
          ? db.execute<{
              id: string;
              tipo: string;
              titulo: string;
              mensagem: string | null;
              loja_nome: string | null;
              terminal_id: string | null;
              vale_id: string | null;
              venda_id: string | null;
              sessao_id: string | null;
              criado_em: Date | string;
            }>(sql`
              select a.id, a.tipo, a.titulo, a.mensagem, l.nome as loja_nome, a.criado_em,
                     case when a.entidade = 'vales' then a.registro_id end as vale_id,
                     case when a.entidade = 'vendas' and a.tipo = any(${`{${TIPOS_ALERTA_PAINEL_VENDAS.join(',')}}`}::text[])
                          then a.registro_id end as venda_id,
                     ${sessaoDoAlerta} as sessao_id,
                     case when a.tipo = any(${`{${TIPOS_ALERTA_PAINEL_TERMINAIS.join(',')}}`}::text[])
                          then ${terminalDoAlerta({ entidade: sql`a.entidade`, registroId: sql`a.registro_id`, dados: sql`a.dados` })}
                     end as terminal_id
                from alertas a left join lojas l on l.id = a.loja_id
               where ${ondeAlertas}
               order by a.criado_em desc, a.id desc
               limit ${MAXIMO_ITENS_PAINEL_DASHBOARD}`)
          : null,
        verAlertas
          ? db.execute<{ tipo: string; quantidade: number }>(sql`
              select a.tipo, count(*)::int as quantidade from alertas a
               where ${ondeAlertas}
               group by a.tipo order by count(*) desc, a.tipo`)
          : null,
        verSessoes
          ? db.execute<{
              id: string;
              loja_nome: string;
              numero_caixa: number;
              operador_nome: string | null;
              aberta_em: Date | string;
              horas: number;
              total: number;
            }>(sql`
              select s.id, l.nome as loja_nome, s.numero_caixa, u.nome as operador_nome, s.aberta_em,
                     floor(extract(epoch from now() - s.aberta_em) / 3600)::int as horas,
                     count(*) over ()::int as total
                from sessoes_caixa s
                join lojas l on l.id = s.loja_id
                left join usuarios u on u.id = s.operador_id
               where s.status <> 'fechada' and s.excluido_em is null and ${ondeLojas}
                 and s.aberta_em < now() - make_interval(hours => coalesce(
                   (select (c.valor #>> '{}')::int from configuracoes c
                     where c.chave = ${HORAS_ALERTA_SESSAO} and c.excluido_em is null
                       and c.escopo = 'loja' and c.loja_id = l.id),
                   (select (c.valor #>> '{}')::int from configuracoes c
                     where c.chave = ${HORAS_ALERTA_SESSAO} and c.excluido_em is null and c.escopo = 'empresa'),
                   ${Number(CONFIGURACOES_POR_CHAVE.get(HORAS_ALERTA_SESSAO)?.padrao ?? 24)}))
               order by s.aberta_em, s.id
               limit ${MAXIMO_ITENS_PAINEL_DASHBOARD}`)
          : null,
        // F4-B12: as parcelas com vencimento no mês, por tipo (a Atrasada no fuso da loja da conta).
        verFinanceiro
          ? db.execute<{
              tipo: TipoContaFinanceira;
              total: string;
              pago: string;
              aberto: string;
              atrasado: string;
            }>(sql`
              select c.tipo,
                     coalesce(sum(p.valor_liquido), 0)::numeric(15, 2)::text as total,
                     coalesce(sum(p.valor_pago), 0)::numeric(15, 2)::text as pago,
                     coalesce(sum(${SALDO_LINHA}), 0)::numeric(15, 2)::text as aberto,
                     coalesce(sum(${SALDO_LINHA}) filter (where ${SITUACAO_EXIBIDA} = 'atrasada'), 0)::numeric(15, 2)::text as atrasado
                from parcelas_financeiras p
                join contas_financeiras c on c.id = p.conta_id
                join lojas l on l.id = c.loja_id
                ${HOJE_NA_LOJA_DA_CONTA}
               where ${ondeContas} and p.situacao not in ('cancelada', 'renegociada')
                 and p.vencimento >= ${diaMes} and p.vencimento < (${diaMes} + interval '1 month')::date
               group by c.tipo`)
          : null,
        // F4-B12: o painel "Contas vencendo hoje" (o hoje da loja da conta), as 10 de maior saldo de cada tipo.
        tiposHoje.length
          ? db.execute<{
              tipo: TipoContaFinanceira;
              parcela_id: string;
              conta_id: string;
              conta_codigo: number;
              pessoa_nome: string | null;
              descricao: string;
              numero: number;
              quantidade_parcelas: number;
              saldo: string;
              loja_nome: string;
              total: number;
              saldo_tipo: string;
            }>(sql`
              select * from (
                select c.tipo, p.id as parcela_id, c.id as conta_id, c.codigo as conta_codigo, pe.nome as pessoa_nome,
                       c.descricao, p.numero, p.quantidade_parcelas, (p.valor_liquido - p.valor_pago)::text as saldo,
                       l.nome as loja_nome,
                       count(*) over (partition by c.tipo)::int as total,
                       (sum(p.valor_liquido - p.valor_pago) over (partition by c.tipo))::numeric(15, 2)::text as saldo_tipo,
                       row_number() over (partition by c.tipo
                                          order by p.valor_liquido - p.valor_pago desc, c.codigo, p.numero) as ordem
                  from parcelas_financeiras p
                  join contas_financeiras c on c.id = p.conta_id
                  join lojas l on l.id = c.loja_id
                  left join pessoas pe on pe.id = c.pessoa_id
                  ${HOJE_NA_LOJA_DA_CONTA}
                 where ${ondeContas} and c.tipo = any(${`{${tiposHoje.join(',')}}`}::text[])
                   and p.situacao in ${ABERTAS} and p.valor_liquido > p.valor_pago and p.vencimento = h.hoje
              ) x
               where x.ordem <= ${MAXIMO_ITENS_PAINEL_DASHBOARD}
               order by x.tipo, x.ordem`)
          : null,
        // F4-B24 (SYNC 14.3): os clientes com o `LIMITE_CREDITO_EXCEDIDO` aberto, com `contas_receber.ver` (o portão do
        // bloco Crédito do cadastro, D306). O alerta é da pessoa em todas as lojas (o crédito é um só): sem o filtro de
        // loja. O `aviso` (a venda sem liberação, D9) primeiro, depois o maior excedido.
        verReceber
          ? db.execute<{
              id: string;
              pessoa_id: string;
              pessoa_nome: string | null;
              severidade: string;
              limite: string | null;
              saldo_aberto: string | null;
              excedido: string | null;
              atualizado_em: Date | string;
              total: number;
            }>(sql`
              select a.id, a.registro_id as pessoa_id, coalesce(pe.nome, a.dados ->> 'pessoa_nome') as pessoa_nome,
                     a.severidade, a.dados ->> 'limite' as limite, a.dados ->> 'saldo_aberto' as saldo_aberto,
                     a.dados ->> 'excedido' as excedido, a.atualizado_em, count(*) over ()::int as total
                from alertas a
                left join pessoas pe on pe.id = a.registro_id
               where a.tipo = ${ALERTA_LIMITE_CREDITO_EXCEDIDO} and a.entidade = 'pessoas'
                 and a.resolvido_em is null and a.excluido_em is null
               order by (a.severidade = 'aviso') desc, (a.dados ->> 'excedido')::numeric desc nulls last,
                        a.atualizado_em desc, a.id
               limit ${MAXIMO_ITENS_PAINEL_DASHBOARD}`)
          : null,
        // F4-B25 (SYNC 9.25; D303, D314): os recebimentos de crediário no caixa com o `RECEBIMENTO_CREDIARIO_A_MAIOR`
        // (o excedente virou crédito do cliente) ou o `RECEBIMENTO_CREDIARIO_DIVERGENTE` abertos, com
        // `contas_receber.ver`, das lojas do filtro. O `aviso` (o a maior) primeiro, depois o mais novo.
        verReceber
          ? db.execute<{
              id: string;
              tipo: string;
              severidade: string;
              pessoa_id: string | null;
              pessoa_nome: string | null;
              sessao_caixa_id: string | null;
              loja_nome: string | null;
              excedente: string | null;
              criado_em: Date | string;
              total: number;
            }>(sql`
              select a.id, a.tipo, a.severidade, a.dados ->> 'pessoa_id' as pessoa_id,
                     coalesce(pe.nome, a.dados ->> 'pessoa_nome') as pessoa_nome,
                     ${verSessoes ? sql`a.dados ->> 'sessao_caixa_id'` : sql`null`} as sessao_caixa_id,
                     la.nome as loja_nome, a.dados ->> 'excedente' as excedente, a.criado_em,
                     count(*) over ()::int as total
                from alertas a
                left join lojas la on la.id = a.loja_id
                left join pessoas pe on pe.id::text = a.dados ->> 'pessoa_id'
               where ${ondeRecebimentos}
               order by (a.severidade = 'aviso') desc, a.criado_em desc, a.id
               limit ${MAXIMO_ITENS_PAINEL_DASHBOARD}`)
          : null,
      ]);
      // F3-B52c (D239): os caixas ativos abaixo da versão de um recurso com trava já ligado, das lojas do filtro (ou das
      // permitidas), com a de treino junto como os PDVs. Calculado na hora: some quando o caixa atualiza.
      const abaixoDeRecurso = verPdvs
        ? await terminaisAbaixoDeRecursoLigado(db, q.lojaId ? [q.lojaId] : (sessao.lojas ?? undefined))
        : null;
      const zero = '0.00';
      const totalMes = lojas.rows.reduce((t, l) => t.plus(dec(l.total_mes)), dec(0));
      const quantidadeMes = lojas.rows.reduce((t, l) => t + l.qtd_mes, 0);
      const devolvidoPorLoja = new Map(devolvidos.rows.map((d) => [d.id, d]));
      const devolvidoMes = devolvidos.rows.reduce((t, d) => t.plus(dec(d.devolvido_mes)), dec(0));
      // O mês anterior soma no mesmo dia do mês (o dia 31 de um mês de 30 fica sem a comparação).
      const dias = new Map(porDia.rows.map((d) => [d.dia, d]));
      const resultado: Dashboard = {
        mes,
        rotuloMes: rotuloMes(mes),
        lojaId: q.lojaId ?? null,
        geradoEm: new Date().toISOString(),
        pessoas: { ativas: pessoas.rows[0]!.ativas, novasNoMes: pessoas.rows[0]!.novas },
        produtos: {
          ativos: produtos.rows[0]!.ativos,
          semPreco: produtos.rows[0]!.sem_preco,
          ncmInvalido: produtos.rows[0]!.ncm_invalido,
        },
        vendas: {
          total: decTexto(totalMes, 2),
          quantidade: quantidadeMes,
          ticketMedio: quantidadeMes > 0 ? decTexto(totalMes.div(quantidadeMes), 2) : zero,
          devolvido: decTexto(devolvidoMes, 2),
          liquido: decTexto(totalMes.minus(devolvidoMes), 2),
          porLoja: lojas.rows.map((l) => ({
            lojaId: l.id,
            lojaCodigo: l.codigo,
            lojaNome: l.nome,
            lojaTreino: l.treino,
            totalDia: l.total_dia,
            quantidadeDia: l.qtd_dia,
            totalMes: l.total_mes,
            quantidadeMes: l.qtd_mes,
            devolvidoDia: devolvidoPorLoja.get(l.id)?.devolvido_dia ?? zero,
            devolvidoMes: devolvidoPorLoja.get(l.id)?.devolvido_mes ?? zero,
          })),
        },
        vendasPorDia: Array.from({ length: diasNoMes(mes) }, (_, i) => ({
          dia: i + 1,
          total: dias.get(i + 1)?.total ?? zero,
          mesAnterior: dias.get(i + 1)?.anterior ?? zero,
        })),
        financeiro: contasMes
          ? (() => {
              const porTipo = new Map(contasMes.rows.map((r) => [r.tipo, r]));
              const receber = porTipo.get('receber');
              const pagar = porTipo.get('pagar');
              return {
                receber: {
                  total: receber?.total ?? zero,
                  recebido: receber?.pago ?? zero,
                  emAberto: receber?.aberto ?? zero,
                  atrasado: receber?.atrasado ?? zero,
                },
                pagar: {
                  total: pagar?.total ?? zero,
                  pago: pagar?.pago ?? zero,
                  emAberto: pagar?.aberto ?? zero,
                  atrasado: pagar?.atrasado ?? zero,
                },
              };
            })()
          : null,
        contasVencendoHoje: vencendoHoje
          ? {
              receber: verReceber ? painelVencendoHoje(vencendoHoje.rows, 'receber') : null,
              pagar: verPagar ? painelVencendoHoje(vencendoHoje.rows, 'pagar') : null,
            }
          : null,
        pdvs: pdvs ? await this.contarPdvs(pdvs.rows) : null,
        alertasCriticos:
          alertasRecentes && alertasPorTipo
            ? {
                total: alertasPorTipo.rows.reduce((t, r) => t + r.quantidade, 0),
                porTipo: alertasPorTipo.rows.map((r) => ({ tipo: r.tipo, quantidade: r.quantidade })),
                recentes: alertasRecentes.rows.map((a) => ({
                  id: a.id,
                  tipo: a.tipo,
                  titulo: a.titulo,
                  mensagem: a.mensagem,
                  lojaNome: a.loja_nome,
                  terminalId: a.terminal_id,
                  valeId: a.vale_id,
                  vendaId: a.venda_id,
                  sessaoId: a.sessao_id,
                  criadoEm: new Date(a.criado_em).toISOString(),
                })),
              }
            : null,
        clientesAcimaDoLimite: acimaDoLimite
          ? {
              total: acimaDoLimite.rows[0]?.total ?? 0,
              recentes: acimaDoLimite.rows.map((r) => ({
                alertaId: r.id,
                pessoaId: r.pessoa_id,
                pessoaNome: r.pessoa_nome,
                severidade: r.severidade === 'aviso' ? 'aviso' : 'info',
                limite: r.limite,
                saldoAberto: r.saldo_aberto,
                excedido: r.excedido,
                atualizadoEm: new Date(r.atualizado_em).toISOString(),
              })),
            }
          : null,
        recebimentosCrediario: recebimentosCrediario
          ? {
              total: recebimentosCrediario.rows[0]?.total ?? 0,
              recentes: recebimentosCrediario.rows.map((r) => ({
                alertaId: r.id,
                tipo: r.tipo,
                severidade: r.severidade === 'aviso' ? 'aviso' : 'info',
                pessoaId: r.pessoa_id,
                pessoaNome: r.pessoa_nome,
                sessaoCaixaId: r.sessao_caixa_id,
                lojaNome: r.loja_nome,
                excedente: r.excedente,
                criadoEm: new Date(r.criado_em).toISOString(),
              })),
            }
          : null,
        sessoesAntigas: sessoesAntigas
          ? {
              total: sessoesAntigas.rows[0]?.total ?? 0,
              recentes: sessoesAntigas.rows.map((r) => ({
                sessaoId: r.id,
                lojaNome: r.loja_nome,
                numeroCaixa: r.numero_caixa,
                operadorNome: r.operador_nome,
                abertaEm: new Date(r.aberta_em).toISOString(),
                horas: r.horas,
              })),
            }
          : null,
        caixasAbaixoDeRecurso: abaixoDeRecurso
          ? {
              total: abaixoDeRecurso.length,
              recentes: abaixoDeRecurso.slice(0, MAXIMO_ITENS_PAINEL_DASHBOARD).map((t) => ({
                terminalId: t.id,
                lojaNome: t.lojaNome,
                numeroCaixa: t.numeroCaixa,
                descricao: t.descricao,
                versaoApp: t.versaoApp,
                recursos: t.recursos,
              })),
            }
          : null,
        estoqueBaixo: estoque
          ? estoque.rows.map((r) => ({
              produtoId: r.produto_id,
              produtoNome: r.produto_nome,
              lojaNome: r.loja_nome,
              quantidade: r.q,
              estoqueMinimo: r.minimo,
            }))
          : null,
      };
      return resultado;
    });
    if (validade > 0) {
      while (this.cache.size >= 1000) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(chave, { valor, expira: agora + validade });
    }
    return valor;
  }

  /**
   * Mês padrão (`AAAA-MM`): o do dia operacional de agora com o corte da empresa (`geral.dia_operacional_hora_corte`
   * no escopo empresa, ou o padrão 05:00, D7) no fuso de Brasília, a mesma conta de `diaOperacionalAtual`.
   */
  private async mesOperacional(): Promise<string> {
    const chave = 'geral.dia_operacional_hora_corte';
    const { rows } = await this.s.tenancy.cx().consulta((db) =>
      db.execute<{ corte: string | null }>(sql`
        select c.valor #>> '{}' as corte from configuracoes c
         where c.chave = ${chave} and c.escopo = 'empresa' and c.excluido_em is null limit 1`),
    );
    const corte = rows[0]?.corte ?? String(CONFIGURACOES_POR_CHAVE.get(chave)?.padrao ?? '00:00');
    return mesOperacionalEm(new Date(), corte, FUSO);
  }

  /**
   * Card PDVs (ERP 6): online pelo mesmo `statusConexao` e o mesmo "último contato" da tela de Terminais (o mais
   * recente entre `terminais_pdv`, qualquer chamada `/sync/*`, e `terminais`, o heartbeat). "Com pendências" segue o
   * ERP 6 (eventos pendentes ou NFC-e em contingência no último heartbeat), não o badge da listagem, que só aparece
   * depois de 1 h sem contato (ERP 12.1).
   */
  private async contarPdvs(
    linhas: Array<{ id: string; ultimo_contato_em: Date | string | null; pendencias: boolean }>,
  ): Promise<NonNullable<Dashboard['pdvs']>> {
    const doControle = linhas.length
      ? await this.s.controle.db
          .select({ id: terminaisPdv.id, ultimoContatoEm: terminaisPdv.ultimoContatoEm })
          .from(terminaisPdv)
          .where(
            inArray(
              terminaisPdv.id,
              linhas.map((l) => l.id),
            ),
          )
      : [];
    const contatoControle = new Map(doControle.map((t) => [t.id, t.ultimoContatoEm]));
    const agora = Date.now();
    const instante = (v: Date | string | null | undefined) => (v ? new Date(v).getTime() : 0);
    let online = 0;
    for (const l of linhas) {
      const ultimo = Math.max(instante(l.ultimo_contato_em), instante(contatoControle.get(l.id)));
      if (statusConexao(ultimo ? new Date(ultimo) : null, agora) === 'online') online++;
    }
    return {
      total: linhas.length,
      online,
      offline: linhas.length - online,
      comPendencias: linhas.filter((l) => l.pendencias).length,
    };
  }
}
