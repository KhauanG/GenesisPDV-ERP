/**
 * Carga dos relatórios de venda (PR "Relatórios do dia a dia", REL-B1; README da API › decisão 243). Fora do CI e do
 * `verificar-local.sh`: `pnpm --filter api carga:relatorios-vendas`. Num ambiente descartável (`criarAmbiente`), gera
 * 1 ano de vendas por loja — 500 vendas por dia de 5 itens e 1 pagamento: 182.500 vendas, 912.500 itens e 182.500
 * pagamentos por loja, tudo inventado, por `generate_series` direto nas tabelas (a massa de carga não passa pelo push,
 * que levaria horas; a regra "só pelo push" é da massa dos testes) — e, com `--lojas=3`, os 12 meses de 3 lojas.
 *
 * Mede cada caso `REPETICOES` vezes e imprime o pior. No REL-B1 o caso é a **consulta base**: os cards do período de
 * 1 ano pelas peças comuns (`VENDA_CONTA`, `periodoVendas`, `condicoesLojas`), com uma loja e com todas, numa conexão
 * direta. Cada bloco de relatório acrescenta o seu caso pela rota de verdade (`GET /api/relatorios/<chave>`, com a API
 * no mesmo processo e a sessão do Administrador, `rota`) e a sua meta (`limiteMs` do caso; sem ela, `LIMITE_MS`). Critério
 * da Fase 5 (roadmap): **menos de 5 s** para 12 meses de 3 lojas; o REL-B2 acrescenta **menos de 1 s** para 1 ano de
 * uma loja no Vendas geral, e o REL-B3, **menos de 2 s** nos Produtos vendidos. O REL-B4 gera também as sessões de caixa
 * (2 por dia por loja, com o fechamento, 3 formas e a conferência em metade delas) e mede o Fechamento de caixa (**menos
 * de 1 s** com uma loja). O REL-B5 gera também os movimentos de cada sessão (o fundo de troco, um reforço, duas
 * sangrias, a sangria cancelada em 1 de cada 10 e a sangria do fechamento) e mede a Sangria/Reforço (**menos de 1 s**
 * com uma loja). O REL-B6 grava a taxa de 1,99% nos pagamentos do débito e mede as Vendas por forma de pagamento
 * (**menos de 1 s** com uma loja). O REL-B7 mede a Evolução de vendas (os dois anos da massa, `FIM` e o anterior,
 * por hora e por dia; **menos de 1 s** com uma loja): com `--dias=730`, os dois anos inteiros. O REL-B8 cadastra 500
 * clientes, põe um deles em 1 de cada 5 vendas e mede os Produtos x Clientes (a 1ª página, a última e um cliente;
 * **menos de 1 s** com uma loja). O REL-B10 mede a Curva ABC pelos três critérios (**menos de 1 s** com uma loja). O
 * caso que passa da meta falha a carga (exit 1). O F3-B45 põe um CPF na nota de 1 em cada 97 vendas e no cadastro do 1º
 * cliente, e mede a busca de vendas por CPF da troca (a janela de 30 dias, loja a loja; **menos de 1 s**). O F3-B50A
 * gera `TROCAS_DIA` trocas por dia por loja (o 1º item de uma venda do dia, na 1ª sessão do dia; 1 em 10 cancelada),
 * que os relatórios de venda passam a abater, e mede o Tipo "Trocas" do Vendas geral (**menos de 1 s** com uma loja):
 * os casos de antes medem também a devolução. O F3-B52b põe 1 baixa interna em cada `VENDAS_POR_BAIXA` vendas (paga só
 * com a forma `consumo_interno`): os casos de antes medem também a condição da baixa interna, que fica fora das vendas.
 * Apaga os bancos no fim.
 *
 * Opções: `--lojas=1`, `--dias=365`, `--vendas-dia=500`, `--saida=resultado.json`.
 */
import { writeFileSync } from 'node:fs';
import {
  filtrosVendasComunsSchema,
  MAXIMO_DIAS_RELATORIO_VENDAS,
  MAXIMO_VENDAS_BUSCA_CLIENTE,
  type FiltrosVendasComuns,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import type { SessaoErp } from '../../src/auth/auth.service.js';
import { condicoesLojas, periodoVendas, VENDA_CONTA } from '../../src/relatorios/comum-vendas.js';
import { sqlVendasDoCliente } from '../../src/sync/online/vendas-online.js';
import { conectar, consultar, criarAmbiente, criarLoja } from '../integracao/ambiente.js';

const argumentos = new Map(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k!, v.length ? v.join('=') : 'true'] as const;
  }),
);
const numero = (nome: string, padrao: number) => Number(argumentos.get(nome) ?? padrao);
const LOJAS = numero('lojas', 1);
const DIAS = numero('dias', 365);
/**
 * Os dias do período dos relatórios que têm datas (os últimos da massa): no máximo 366 (o limite da API). Com
 * `--dias=730` (a Evolução com os dois anos inteiros), os outros relatórios medem o último ano.
 */
const PERIODO = Math.min(DIAS, MAXIMO_DIAS_RELATORIO_VENDAS);
const VENDAS_DIA = numero('vendas-dia', 500);
const ITENS_VENDA = 5;
const PRODUTOS = 50;
const SAIDA = argumentos.get('saida');
/** A meta padrão de um caso: o critério da Fase 5 (12 meses de 3 lojas, menos de 5 s). */
const LIMITE_MS = 5000;
/** A meta do Vendas geral com uma loja (o "Pronto" do REL-B2: 1 ano de uma loja, menos de 1 s). */
const LIMITE_UMA_LOJA_VENDAS_GERAL_MS = 1000;
/** A meta dos Produtos vendidos com uma loja (o "Pronto" do REL-B3: 1 ano de uma loja, menos de 2 s). */
const LIMITE_UMA_LOJA_PRODUTOS_VENDIDOS_MS = 2000;
/** A meta do Fechamento de caixa com uma loja (REL-B4: 1 ano de uma loja, menos de 1 s). */
const LIMITE_UMA_LOJA_FECHAMENTO_CAIXA_MS = 1000;
/** A meta da Sangria/Reforço com uma loja (REL-B5: 1 ano de uma loja, menos de 1 s). */
const LIMITE_UMA_LOJA_SANGRIA_REFORCO_MS = 1000;
/** A meta das Vendas por forma de pagamento com uma loja (REL-B6: 1 ano de uma loja, menos de 1 s). */
const LIMITE_UMA_LOJA_FORMA_PAGAMENTO_MS = 1000;
/** A meta da Evolução de vendas com uma loja (REL-B7: 2 anos por hora, menos de 1 s). */
const LIMITE_UMA_LOJA_EVOLUCAO_MS = 1000;
/** A meta dos Produtos x Clientes com uma loja (REL-B8: a página de 1 ano de uma loja, menos de 1 s). */
const LIMITE_UMA_LOJA_PRODUTOS_CLIENTES_MS = 1000;
/** A meta da Curva ABC com uma loja (o "Pronto" do REL-B10: 1 ano de uma loja, menos de 1 s). */
const LIMITE_UMA_LOJA_CURVA_ABC_MS = 1000;
/** As trocas por dia por loja (F3-B50A): o abatimento da devolução nos relatórios de venda. */
const TROCAS_DIA = 5;
/** Os clientes cadastrados da massa (REL-B8) e de quantas em quantas vendas uma tem cliente. */
const CLIENTES = 500;
const VENDAS_POR_CLIENTE = 5;
/**
 * F3-B45: o CPF (inventado, com o DV certo) na nota de 1 em cada 97 vendas e no cadastro do 1º cliente da massa: a busca
 * de vendas por CPF para a troca acha as duas (a nota e o cliente), na janela de `pdv.dias_validade_cupom_troca` (30).
 */
const CPF_CARGA = '52998224725';
const VENDAS_POR_CPF_NOTA = 97;
/** A meta da busca por CPF (F3-B45): até 1 s, com folga no prazo de 3 s da consulta do caixa. */
const LIMITE_BUSCA_CPF_MS = 1000;
/** F3-B52b: de quantas em quantas vendas uma é baixa interna (10 por dia com 500 vendas). */
const VENDAS_POR_BAIXA = 50;
/** Sessões de caixa por dia por loja (a troca de turno e o fechamento). */
const SESSOES_DIA = 2;
const REPETICOES = 3;
/** O último dia da massa (fixo: a carga não depende do relógio). */
const FIM = '2026-11-30';

/** `AAAA-MM-DD` de `FIM` menos `dias` (calendário, UTC). */
const diaAntes = (dias: number) =>
  new Date(Date.parse(`${FIM}T00:00:00Z`) - dias * 86_400_000).toISOString().slice(0, 10);

/**
 * Um caso medido: a consulta direta (`consulta`) ou a rota de verdade (`rota` + `query`), com a meta do bloco
 * (`limiteMs`; sem ela, `LIMITE_MS`).
 */
interface Caso {
  nome: string;
  consulta?: SQL;
  rota?: string;
  query?: Record<string, string>;
  limiteMs?: number;
}

/** Os cards do período pela consulta base (o que cada relatório de venda soma em cima do `VENDA_CONTA`). */
function sqlCardsBase(sessao: Pick<SessaoErp, 'lojas'>, f: FiltrosVendasComuns): SQL {
  return sql`
    select count(*)::int as quantidade, sum(v.subtotal_bruto)::text as subtotal,
           sum(v.desconto_itens + v.desconto_total)::text as descontos, sum(v.total)::text as total,
           sum(v.custo_total)::text as custo, round(sum(v.total) / nullif(count(*), 0), 2)::text as ticket
      from vendas v join lojas l on l.id = v.loja_id
     where ${sql.join([VENDA_CONTA, ...periodoVendas(f), ...condicoesLojas(sessao, f)], sql` and `)}`;
}

/** Gera a massa de uma loja: as vendas, os itens e os pagamentos, por `generate_series` (dados inventados). */
async function gerarLoja(
  c: pg.Client,
  loja: { id: string; codigo: number },
  caixa: string,
  operador: string,
): Promise<void> {
  const inicio = diaAntes(DIAS - 1);
  // Item s da venda n: quantidade 1 + (n + s) % 3, preço R$ 10,00 + 0,50 × (s − 1), custo 60% do preço; a venda soma
  // os 5 itens (subtotal = total, sem desconto) e grava o custo. Hora: das 09:00 às 23:00 de Brasília, espalhadas. Uma
  // venda em `VENDAS_POR_CLIENTE` tem cliente cadastrado (REL-B8), em rodízio pelos `CLIENTES` da massa.
  await c.query(
    `insert into vendas (numero, numero_exibicao, loja_id, caixa_id, numero_caixa, tipo, status, operador_id, qtd_itens,
                         subtotal_bruto, total, custo_total, iniciada_em, finalizada_em, dia_operacional, cliente_id,
                         cpf_cnpj_nota)
     select n + 1, 'L' || lpad($7::text, 2, '0') || '-C01-' || lpad((n + 1)::text, 6, '0'), $1, $2, 1, 'pdv',
            'finalizada', $3, ${ITENS_VENDA},
            x.total, x.total, round(x.total * 0.6, 2), h.instante, h.instante, h.dia,
            case when n % ${VENDAS_POR_CLIENTE} = 0
                 then cl.ids[1 + (n / ${VENDAS_POR_CLIENTE}) % cardinality(cl.ids)] end,
            case when n % ${VENDAS_POR_CPF_NOTA} = 0 then '${CPF_CARGA}' end
       from generate_series(0, $4::int - 1) n
       cross join (select array_agg(id order by codigo) as ids from pessoas) cl
       cross join lateral (select ($5::date + (n / $6::int))::date as dia) d
       cross join lateral (select (d.dia + time '09:00' + ((n % $6::int) * (14 * 3600.0 / $6::int))::float8 * interval '1 second')
                                    at time zone 'America/Sao_Paulo' as instante, d.dia) h
       cross join lateral (select sum((1 + (n + s) % 3) * (10.00 + 0.50 * (s - 1)))::numeric(15, 2) as total
                             from generate_series(1, ${ITENS_VENDA}) s) x`,
    [loja.id, caixa, operador, DIAS * VENDAS_DIA, inicio, VENDAS_DIA, loja.codigo],
  );
  await c.query(
    `insert into itens_venda (venda_id, sequencia, produto_id, descricao, unidade, quantidade, preco_tabela, preco_unitario,
                              valor_bruto, valor_liquido, custo_unitario, incluido_em)
     select v.id, s, ps.ids[k.n], ps.nomes[k.n], 'UN', q.qtd, q.preco, q.preco, q.qtd * q.preco, q.qtd * q.preco,
            round(q.preco * 0.6, 4), v.finalizada_em
       from vendas v
       cross join (select array_agg(id order by codigo) as ids, array_agg(nome order by codigo) as nomes from produtos) ps
       cross join generate_series(1, ${ITENS_VENDA}) s
       cross join lateral (select 1 + ((v.numero * 7 + s) % cardinality(ps.ids))::int as n) k
       cross join lateral (select (1 + (v.numero - 1 + s) % 3)::numeric(15, 3) as qtd,
                                  (10.00 + 0.50 * (s - 1))::numeric(15, 4) as preco) q
      where v.loja_id = $1`,
    [loja.id],
  );
  const formas = await c.query<{ id: string; tipo_forma: string; nome: string }>(
    `select id, tipo_forma, descricao as nome from formas_pagamento
      where tipo_forma in ('dinheiro', 'pix', 'cartao_debito') and excluido_em is null order by tipo_forma, ordem`,
  );
  const [f0, f1, f2] = [...new Map(formas.rows.map((f) => [f.tipo_forma, f])).values()];
  const baixa = await c.query<{ id: string; nome: string }>(
    `select id, descricao as nome from formas_pagamento
      where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1`,
  );
  // F3-B52b: 1 venda em `VENDAS_POR_BAIXA` é baixa interna (paga só com a forma `consumo_interno`), que os relatórios,
  // o Dashboard e a listagem deixam fora das vendas (`baixaInterna` do `comum-vendas.ts`).
  await c.query(
    `insert into pagamentos_venda (venda_id, sequencia, forma_pagamento_id, descricao_forma, meio_pagamento_fiscal, tipo_forma,
                                   valor, lanca_quitada, taxa_pct)
     select v.id, 1, f.id, f.nome, f.meio, f.tipo_forma, v.total, f.tipo_forma in ('dinheiro', 'consumo_interno'),
            case when f.tipo_forma = 'cartao_debito' then 1.99 else 0 end
       from vendas v
       join (values (0, $2::uuid, $3, '01', $4), (1, $5::uuid, $6, '17', $7), (2, $8::uuid, $9, '04', $10),
                    (3, $11::uuid, $12, '90', 'consumo_interno'))
            as f(n, id, nome, meio, tipo_forma)
         on f.n = case when v.numero % ${VENDAS_POR_BAIXA} = 0 then 3 else v.numero % 3 end
      where v.loja_id = $1`,
    [
      loja.id,
      f0!.id,
      f0!.nome.slice(0, 40),
      f0!.tipo_forma,
      f1!.id,
      f1!.nome.slice(0, 40),
      f1!.tipo_forma,
      f2!.id,
      f2!.nome.slice(0, 40),
      f2!.tipo_forma,
      baixa.rows[0]!.id,
      baixa.rows[0]!.nome.slice(0, 40),
    ],
  );
}

/**
 * Gera as sessões de caixa de uma loja (REL-B4): um terminal, `SESSOES_DIA` sessões por dia (a primeira com a troca de
 * turno, a última com o fechamento), cada uma com 3 formas no fechamento (dinheiro com diferença em parte delas) e a
 * conferência do gerente em metade (dados inventados, por `generate_series`).
 */
async function gerarCaixa(c: pg.Client, loja: string, caixa: string, operador: string): Promise<void> {
  const inicio = diaAntes(DIAS - 1);
  const terminal = await c.query<{ id: string }>(
    "insert into terminais (loja_id, caixa_id, status, ativado_em) values ($1, $2, 'ativo', now()) returning id",
    [loja, caixa],
  );
  await c.query(
    `insert into sessoes_caixa (loja_id, caixa_id, numero_caixa, terminal_id, operador_id, status, dia_operacional,
                                aberta_em, fechada_em)
     select $1, $2, 1, $3, $4, 'fechada', d.dia, h.abertura, h.abertura + interval '6 hours'
       from generate_series(0, $5::int * ${SESSOES_DIA} - 1) n
       cross join lateral (select ($6::date + (n / ${SESSOES_DIA}))::date as dia) d
       cross join lateral (select (d.dia + time '08:00' + (n % ${SESSOES_DIA}) * interval '7 hours')
                                    at time zone 'America/Sao_Paulo' as abertura) h`,
    [loja, caixa, terminal.rows[0]!.id, operador, DIAS, inicio],
  );
  // O fechamento: a última sessão do dia zera; as outras são a troca de turno. O dinheiro tem diferença em 1 de cada 4.
  await c.query(
    `insert into fechamentos_caixa (sessao_caixa_id, loja_id, caixa_id, terminal_id, numero_caixa, tipo, zera_caixa,
                                    usuario_anterior_id, total_calculado, total_digitado, fechamento_cego, ocorrido_em,
                                    dia_operacional)
     select s.id, s.loja_id, s.caixa_id, s.terminal_id, 1, t.tipo, t.tipo = 'fechamento', s.operador_id,
            1500.00, 1500.00 + case when s.n % 4 = 0 then -5.00 else 0 end, true, s.fechada_em, s.dia_operacional
       from (select s.*, row_number() over (order by s.aberta_em) as n from sessoes_caixa s where s.loja_id = $1) s
       cross join lateral (select case when s.n % ${SESSOES_DIA} = 0 then 'fechamento' else 'troca_turno' end as tipo) t`,
    [loja],
  );
  const formas = await c.query<{ id: string; tipo_forma: string; nome: string }>(
    `select distinct on (tipo_forma) id, tipo_forma, descricao as nome from formas_pagamento
      where tipo_forma in ('dinheiro', 'pix', 'cartao_debito') and excluido_em is null order by tipo_forma, ordem`,
  );
  for (const f of formas.rows)
    await c.query(
      `insert into fechamentos_caixa_formas (fechamento_id, forma_pagamento_id, descricao_forma, tipo_forma,
                                             valor_calculado, valor_digitado, quantidade_pagamentos)
       select f.id, $2, $3, $4, 500.00, 500.00 + case when $5::boolean then f.diferenca else 0 end, 100
         from fechamentos_caixa f where f.loja_id = $1`,
      [loja, f.id, f.nome.slice(0, 40), f.tipo_forma, f.tipo_forma === 'dinheiro'],
    );
  await c.query(
    `insert into conferencias_caixa (fechamento_id, conferido_por_id, conferido_em, situacao)
     select f.id, $2, f.ocorrido_em + interval '1 day', case when f.diferenca = 0 then 'conferida' else 'divergente' end
       from fechamentos_caixa f where f.loja_id = $1 and extract(day from f.dia_operacional)::int % 2 = 0`,
    [loja, operador],
  );
  await c.query(
    `insert into conferencias_caixa_formas (conferencia_id, forma_pagamento_id, valor_conferido, diferenca)
     select cc.id, ff.forma_pagamento_id, ff.valor_digitado, ff.diferenca
       from conferencias_caixa cc join fechamentos_caixa f on f.id = cc.fechamento_id
       join fechamentos_caixa_formas ff on ff.fechamento_id = f.id
      where f.loja_id = $1`,
    [loja],
  );
  // REL-B5: os movimentos de cada sessão — o fundo de troco na abertura, um reforço, duas sangrias (a segunda cancelada
  // em 1 de cada 10 sessões) e, no fechamento, a sangria do fechamento: 4 a 5 movimentos por sessão.
  await c.query(
    `insert into movimentos_caixa (sessao_caixa_id, loja_id, caixa_id, numero_caixa, terminal_id, tipo, valor,
                                   operador_id, quem_retira_nome, inf_adicionais, ocorrido_em, cancelado, cancelado_em,
                                   motivo_cancelamento)
     select s.id, s.loja_id, s.caixa_id, 1, s.terminal_id, m.tipo, m.valor, s.operador_id,
            case when m.tipo = 'sangria' then 'MALOTEIRO' end, case when m.tipo = 'sangria' then 'Malote' end,
            s.aberta_em + m.depois, m.cancelado, case when m.cancelado then s.aberta_em + m.depois end,
            case when m.cancelado then 'Valor digitado errado' end
       from (select s.*, row_number() over (order by s.aberta_em) as n from sessoes_caixa s where s.loja_id = $1) s
       join fechamentos_caixa f on f.sessao_caixa_id = s.id
       cross join lateral (values
         ('abertura', 150.00, interval '0 hours', false),
         ('reforco', 20.00, interval '1 hour', false),
         ('sangria', 100.00, interval '2 hours', false),
         ('sangria', 50.00, interval '3 hours', s.n % 10 = 0),
         ('sangria_fechamento', 200.00, interval '6 hours', false)) m(tipo, valor, depois, cancelado)
      where m.tipo <> 'sangria_fechamento' or f.zera_caixa`,
    [loja],
  );
}

/**
 * Gera as trocas de uma loja (F3-B50A): `TROCAS_DIA` por dia, cada uma do 1º item de uma venda do dia (a quantidade e
 * o valor dele), na 1ª sessão do dia, metade em vale-troca e metade em dinheiro, 1 em 10 cancelada (dados inventados,
 * direto nas tabelas, como o resto da massa de carga; sem o vale, o movimento de caixa e a entrada no estoque, que os
 * relatórios só leem pela troca e pelo `documento_tipo` do movimento).
 */
async function gerarTrocas(c: pg.Client, loja: string, operador: string): Promise<void> {
  await c.query(
    `insert into trocas (loja_id, caixa_id, terminal_id, sessao_caixa_id, numero_caixa, venda_origem_id, cliente_id,
                         operador_id, motivo, resolucao, valor_total, ocorrida_em, status, cancelada_em)
     select v.loja_id, v.caixa_id, s.terminal_id, s.id, 1, v.id, v.cliente_id, $2, 'Carga',
            case when v.numero % 2 = 0 then 'vale_troca' else 'dinheiro' end, i.valor_liquido,
            v.finalizada_em + interval '10 minutes',
            case when v.numero % (10 * $3::int) = 0 then 'cancelada' else 'registrada' end,
            case when v.numero % (10 * $3::int) = 0 then v.finalizada_em + interval '20 minutes' end
       from vendas v
       join lateral (select s.id, s.terminal_id from sessoes_caixa s
                      where s.loja_id = v.loja_id and s.dia_operacional = v.dia_operacional
                      order by s.aberta_em limit 1) s on true
       join itens_venda i on i.venda_id = v.id and i.sequencia = 1
      where v.loja_id = $1 and v.numero % $3::int = 0`,
    [loja, operador, Math.max(1, Math.floor(VENDAS_DIA / TROCAS_DIA))],
  );
  await c.query(
    `insert into itens_troca (troca_id, sequencia, item_venda_origem_id, produto_id, quantidade, valor_unitario,
                              valor_total, destino)
     select t.id, 1, i.id, i.produto_id, i.quantidade, round(i.valor_liquido / i.quantidade, 4), i.valor_liquido,
            'estoque'
       from trocas t join itens_venda i on i.venda_id = t.venda_origem_id and i.sequencia = 1
      where t.loja_id = $1`,
    [loja],
  );
}

async function principal(): Promise<void> {
  const t0 = Date.now();
  const amb = await criarAmbiente();
  const resultado: Record<string, unknown> = { lojas: LOJAS, dias: DIAS, vendas_dia: VENDAS_DIA };
  let c: pg.Client | null = null;
  try {
    const empresa = await amb.criarEmpresa();
    console.log(`Empresa de carga: ${empresa.nomeBanco}`);
    const token = await amb.entrar(empresa.codigo, 'admin', empresa.senha);
    const unidades = (
      await amb
        .http()
        .get('/api/referencias/unidades')
        .set({ Authorization: `Bearer ${token}` })
    ).body as Array<{ id: string; sigla: string }>;
    const un = unidades.find((u) => u.sigla === 'UN')!.id;
    for (let n = 1; n <= PRODUTOS; n++) {
      const r = await amb
        .http()
        .post('/api/produtos')
        .set({ Authorization: `Bearer ${token}` })
        .send({ nome: `Produto de carga ${n}`, unidadeId: un, precoVenda: '10', precoCusto: '6' });
      if (r.status !== 201) throw new Error(`produto ${n}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    const [{ id: operador }] = (await consultar<{ id: string }>(
      empresa.nomeBanco,
      "select id from usuarios where login = 'admin'",
    )) as [{ id: string }];
    c = await conectar(empresa.nomeBanco);
    // REL-B8: os clientes cadastrados (inventados) das vendas com cliente.
    await c.query(
      `insert into pessoas (nome) select 'Cliente de carga ' || lpad(n::text, 4, '0') from generate_series(1, $1::int) n`,
      [CLIENTES],
    );
    await c.query(
      `update pessoas set tipo = 'PF', cpf_cnpj = $1 where id = (select id from pessoas order by codigo limit 1)`,
      [CPF_CARGA],
    );
    const lojas: string[] = [];
    const tMassa = Date.now();
    for (let n = 1; n <= LOJAS; n++) {
      const loja = await criarLoja(empresa.nomeBanco, n, `Loja de carga ${n}`);
      const [{ id: caixa }] = (await consultar<{ id: string }>(
        empresa.nomeBanco,
        "insert into caixas (loja_id, numero, descricao) values ($1, 1, 'Caixa 01') returning id",
        [loja],
      )) as [{ id: string }];
      await gerarLoja(c, { id: loja, codigo: n }, caixa, operador);
      await gerarCaixa(c, loja, caixa, operador);
      await gerarTrocas(c, loja, operador);
      lojas.push(loja);
      console.log(`  loja ${n}: ${(DIAS * VENDAS_DIA).toLocaleString('pt-BR')} vendas`);
    }
    await c.query(
      `analyze vendas; analyze itens_venda; analyze pagamentos_venda; analyze sessoes_caixa; analyze fechamentos_caixa;
       analyze fechamentos_caixa_formas; analyze conferencias_caixa; analyze conferencias_caixa_formas;
       analyze movimentos_caixa; analyze trocas; analyze itens_troca`,
    );
    const contagem = await c.query<{
      vendas: number;
      itens: number;
      pagamentos: number;
      sessoes: number;
      movimentos: number;
    }>(
      `select (select count(*) from vendas)::int as vendas, (select count(*) from itens_venda)::int as itens,
              (select count(*) from pagamentos_venda)::int as pagamentos,
              (select count(*) from sessoes_caixa)::int as sessoes,
              (select count(*) from movimentos_caixa)::int as movimentos`,
    );
    resultado.massa = { ...contagem.rows[0], geracao_s: Math.round((Date.now() - tMassa) / 1000) };
    console.log(`Massa: ${JSON.stringify(resultado.massa)}`);

    const periodo = { dataInicial: diaAntes(PERIODO - 1), dataFinal: FIM };
    const administrador = { lojas: null } as Pick<SessaoErp, 'lojas'>;
    const casos: Caso[] = [
      {
        nome: `Consulta base: cards de ${PERIODO} dias, uma loja`,
        consulta: sqlCardsBase(
          administrador,
          filtrosVendasComunsSchema.parse({ ...periodo, lojaIds: lojas[0] }),
        ),
      },
    ];
    if (LOJAS > 1)
      casos.push({
        nome: `Consulta base: cards de ${PERIODO} dias, todas as ${LOJAS} lojas`,
        consulta: sqlCardsBase(administrador, filtrosVendasComunsSchema.parse(periodo)),
      });
    // Os blocos de relatório acrescentam aqui os casos pela rota de verdade (a página, o total e os cards).
    // REL-B2 (decisão 244): o Vendas geral por venda (a última página: o `offset` mais caro) e os agrupados mais
    // pesados (por forma, que junta os pagamentos, e por hora, que converte o fuso de cada venda). A meta: 1 s com uma
    // loja (o "Pronto" do bloco) e a da Fase 5 (5 s) com todas. A `query` recebe o número de lojas do caso (a última
    // página depende dele).
    const vendasGeral = (rotulo: string, query: (lojas: number) => Record<string, string>) => {
      casos.push({
        nome: `Vendas geral, ${rotulo}: ${PERIODO} dias, uma loja`,
        rota: '/api/relatorios/vendas-geral',
        query: { ...periodo, lojaIds: lojas[0]!, ...query(1) },
        limiteMs: LIMITE_UMA_LOJA_VENDAS_GERAL_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Vendas geral, ${rotulo}: ${PERIODO} dias, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/vendas-geral',
          query: { ...periodo, ...query(LOJAS) },
        });
    };
    vendasGeral('por venda (1ª página)', () => ({ tamanho: '50' }));
    vendasGeral('por venda (última página)', (n) => ({
      tamanho: '50',
      pagina: String(Math.ceil((n * PERIODO * VENDAS_DIA) / 50)),
    }));
    vendasGeral('agrupado por forma', () => ({ agruparPor: 'forma_pagamento' }));
    vendasGeral('agrupado por hora', () => ({ agruparPor: 'hora' }));
    vendasGeral('agrupado por cliente', () => ({ agruparPor: 'cliente' }));
    // REL-B3 (decisão 245): os Produtos vendidos (a agregação por produto com o `count(distinct venda)`, a mais cara, e
    // os totais do relatório inteiro na mesma ida) nas visões dos mais vendidos, de todos (sem os descontos) e dos
    // não vendidos (o `not exists` por produto). A meta: 2 s com uma loja (o "Pronto" do bloco) e 5 s com todas.
    const produtosVendidos = (rotulo: string, query: Record<string, string>) => {
      casos.push({
        nome: `Produtos vendidos, ${rotulo}: ${PERIODO} dias, uma loja`,
        rota: '/api/relatorios/produtos-vendidos',
        query: { ...periodo, lojaIds: lojas[0]!, ...query },
        limiteMs: LIMITE_UMA_LOJA_PRODUTOS_VENDIDOS_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Produtos vendidos, ${rotulo}: ${PERIODO} dias, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/produtos-vendidos',
          query: { ...periodo, ...query },
        });
    };
    produtosVendidos('mais vendidos', { visao: 'mais_vendidos' });
    produtosVendidos('todos sem os descontos, pelo lucro', {
      visao: 'todos',
      considerarDescontos: 'false',
      ordenar: 'lucro:desc',
      tamanho: '50',
    });
    produtosVendidos('não vendidos', { visao: 'nao_vendidos', tamanho: '50' });
    // REL-B4 (decisão 246): o Fechamento de caixa (a junção com a conferência e a soma das formas, os totais e as sessões
    // sem fechamento) na primeira página e ordenado pela diferença. A meta: 1 s com uma loja e 5 s com todas.
    const fechamentoCaixa = (rotulo: string, query: Record<string, string>) => {
      casos.push({
        nome: `Fechamento de caixa, ${rotulo}: ${PERIODO} dias, uma loja`,
        rota: '/api/relatorios/fechamento-caixa',
        query: { ...periodo, lojaIds: lojas[0]!, ...query },
        limiteMs: LIMITE_UMA_LOJA_FECHAMENTO_CAIXA_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Fechamento de caixa, ${rotulo}: ${PERIODO} dias, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/fechamento-caixa',
          query: { ...periodo, ...query },
        });
    };
    fechamentoCaixa('1ª página', { tamanho: '50' });
    fechamentoCaixa('pela diferença', { ordenar: 'diferenca:desc', tamanho: '50' });
    // REL-B5 (decisão 247): a Sangria/Reforço (a junção com a sessão pelo dia operacional e os quadros do relatório
    // inteiro na mesma ida) na primeira e na última página e só os cancelados. A meta: 1 s com uma loja e 5 s com todas.
    const movimentosPorLoja = PERIODO * SESSOES_DIA * 4 + PERIODO;
    const sangriaReforco = (rotulo: string, query: (lojas: number) => Record<string, string>) => {
      casos.push({
        nome: `Sangria/Reforço, ${rotulo}: ${PERIODO} dias, uma loja`,
        rota: '/api/relatorios/sangria-reforco',
        query: { ...periodo, lojaIds: lojas[0]!, ...query(1) },
        limiteMs: LIMITE_UMA_LOJA_SANGRIA_REFORCO_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Sangria/Reforço, ${rotulo}: ${PERIODO} dias, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/sangria-reforco',
          query: { ...periodo, ...query(LOJAS) },
        });
    };
    sangriaReforco('1ª página', () => ({ tamanho: '50' }));
    sangriaReforco('última página', (n) => ({
      tamanho: '50',
      pagina: String(Math.ceil((n * movimentosPorLoja) / 50)),
    }));
    sangriaReforco('só os cancelados', () => ({ situacao: 'cancelados', tamanho: '50' }));
    // REL-B6 (decisão 248): as Vendas por forma de pagamento (os pagamentos aprovados das vendas que contam, agrupados
    // por forma com o `count(distinct venda)` e a taxa de cada pagamento, e o Total geral numa segunda ida), sem
    // paginação. A meta: 1 s com uma loja e 5 s com todas.
    casos.push({
      nome: `Vendas por forma de pagamento: ${PERIODO} dias, uma loja`,
      rota: '/api/relatorios/vendas-forma-pagamento',
      query: { ...periodo, lojaIds: lojas[0]! },
      limiteMs: LIMITE_UMA_LOJA_FORMA_PAGAMENTO_MS,
    });
    if (LOJAS > 1)
      casos.push({
        nome: `Vendas por forma de pagamento: ${PERIODO} dias, todas as ${LOJAS} lojas`,
        rota: '/api/relatorios/vendas-forma-pagamento',
        query: { ...periodo },
      });
    // REL-B7 (decisão 249): a Evolução de vendas, Ano 1 × Ano 2 inteiros (o ano de `FIM` e o anterior), por hora (a
    // hora local de cada venda no fuso da loja, a mais cara) e por dia (366 linhas). A meta: 1 s com uma loja e 5 s com
    // todas. Com `--dias=730` a massa cobre os dois anos inteiros.
    const evolucao = (rotulo: string, tipo: string) => {
      const anos = { ano1: String(Number(FIM.slice(0, 4)) - 1), ano2: FIM.slice(0, 4), tipo };
      casos.push({
        nome: `Evolução de vendas, ${rotulo}: ${anos.ano1} × ${anos.ano2}, uma loja`,
        rota: '/api/relatorios/evolucao-vendas',
        query: { ...anos, lojaIds: lojas[0]! },
        limiteMs: LIMITE_UMA_LOJA_EVOLUCAO_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Evolução de vendas, ${rotulo}: ${anos.ano1} × ${anos.ano2}, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/evolucao-vendas',
          query: anos,
        });
    };
    evolucao('por hora', 'hora');
    evolucao('por dia', 'dia');
    // REL-B8 (decisão 250): os Produtos x Clientes (os itens das vendas com cliente, na ordem do cliente e da venda mais
    // recente; a página, o total e os totais numa ida só; com o cliente, mais a leitura das referências) na 1ª página, na
    // última e com um cliente. A meta: 1 s com uma loja e 5 s com todas.
    const linhasClientesPorLoja = Math.ceil((PERIODO * VENDAS_DIA) / VENDAS_POR_CLIENTE) * ITENS_VENDA;
    const [{ id: umCliente }] = (await consultar<{ id: string }>(
      empresa.nomeBanco,
      'select id from pessoas order by codigo limit 1',
    )) as [{ id: string }];
    const produtosClientes = (rotulo: string, query: (lojas: number) => Record<string, string>) => {
      casos.push({
        nome: `Produtos x Clientes, ${rotulo}: ${PERIODO} dias, uma loja`,
        rota: '/api/relatorios/produtos-clientes',
        query: { ...periodo, lojaIds: lojas[0]!, ...query(1) },
        limiteMs: LIMITE_UMA_LOJA_PRODUTOS_CLIENTES_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Produtos x Clientes, ${rotulo}: ${PERIODO} dias, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/produtos-clientes',
          query: { ...periodo, ...query(LOJAS) },
        });
    };
    produtosClientes('1ª página', () => ({ tamanho: '50' }));
    produtosClientes('última página', (n) => ({
      tamanho: '50',
      pagina: String(Math.ceil((n * linhasClientesPorLoja) / 50)),
    }));
    produtosClientes('um cliente', () => ({ tamanho: '50', clienteId: umCliente }));
    // REL-B10 (decisão 252): a Curva ABC (a agregação por produto dos Produtos vendidos, "considerando descontos", e a
    // classificação nos três critérios na memória da API) por faturamento, por quantidade e por lucro. A meta: 1 s com
    // uma loja (o "Pronto" do bloco) e 5 s com todas.
    const curvaAbc = (rotulo: string, query: Record<string, string>) => {
      casos.push({
        nome: `Curva ABC, ${rotulo}: ${PERIODO} dias, uma loja`,
        rota: '/api/relatorios/curva-abc',
        query: { ...periodo, lojaIds: lojas[0]!, ...query },
        limiteMs: LIMITE_UMA_LOJA_CURVA_ABC_MS,
      });
      if (LOJAS > 1)
        casos.push({
          nome: `Curva ABC, ${rotulo}: ${PERIODO} dias, todas as ${LOJAS} lojas`,
          rota: '/api/relatorios/curva-abc',
          query: { ...periodo, ...query },
        });
    };
    curvaAbc('por faturamento', { tamanho: '50' });
    curvaAbc('por quantidade', { criterio: 'quantidade', tamanho: '50' });
    curvaAbc('por lucro', { criterio: 'lucro', tamanho: '50' });
    // F3-B50A (decisão 275): o Tipo "Trocas" do Vendas geral (a lista das trocas do período pelo dia operacional da
    // troca, com a soma dos itens e o custo da entrada). A meta: 1 s com uma loja e 5 s com todas.
    vendasGeral('Tipo Trocas', () => ({ tipo: 'trocas', tamanho: '50' }));

    // F3-B45 (decisão 271): a busca de vendas por CPF da troca, a consulta da rota (`sqlVendasDoCliente`): a janela de 30
    // dias que termina no fim da massa, loja a loja pelo `ix_vendas_loja_finalizada`, a nota e o cliente cadastrado.
    casos.push({
      nome: `Busca de vendas por CPF (troca): janela de 30 dias, ${LOJAS} loja(s)`,
      consulta: sqlVendasDoCliente(
        CPF_CARGA,
        new Date(Date.parse(`${FIM}T23:59:59-03:00`) - 31 * 86_400_000),
        MAXIMO_VENDAS_BUSCA_CLIENTE + 1,
      ),
      limiteMs: LIMITE_BUSCA_CPF_MS,
    });

    const medidas = [];
    for (const caso of casos) {
      const tempos: number[] = [];
      let linhas = 0;
      for (let i = 0; i < REPETICOES; i++) {
        const inicio = performance.now();
        if (caso.consulta) {
          const q = new PgDialect().sqlToQuery(caso.consulta);
          const r = await c.query(q.sql, q.params as unknown[]);
          linhas = Number((r.rows[0] as { quantidade?: number } | undefined)?.quantidade ?? r.rowCount);
        } else {
          const r = await amb
            .http()
            .get(caso.rota!)
            .query(caso.query ?? {})
            .set({ Authorization: `Bearer ${token}` });
          if (r.status !== 200) throw new Error(`${caso.nome}: ${r.status} ${JSON.stringify(r.body)}`);
          linhas = Number(r.body.total ?? r.body.itens?.length ?? 0);
        }
        tempos.push(performance.now() - inicio);
      }
      const limite = caso.limiteMs ?? LIMITE_MS;
      const medida = {
        caso: caso.nome,
        linhas,
        ms: tempos.map((t) => Math.round(t)),
        pior_ms: Math.round(Math.max(...tempos)),
        meta_ms: limite,
      };
      console.log(JSON.stringify(medida));
      medidas.push(medida);
      if (medida.pior_ms >= limite)
        throw new Error(`${caso.nome}: ${medida.pior_ms} ms passou de ${limite} ms`);
    }
    Object.assign(resultado, { medidas, total_s: Math.round((Date.now() - t0) / 1000) });
    if (SAIDA) writeFileSync(SAIDA, JSON.stringify(resultado, null, 2));
  } finally {
    await c?.end();
    await amb.fechar();
  }
}

try {
  await principal();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
}
process.exit(process.exitCode ?? 0);
