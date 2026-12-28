import {
  CANAIS_POR_TIPO_VENDA,
  EXPORTACAO_VENDAS,
  filtroVendasSchema,
  ROTULOS_DEVOLUCAO_VENDA,
  ROTULOS_STATUS_FISCAL_VENDA,
  ROTULOS_STATUS_VENDA,
  ROTULOS_TIPO_VENDA,
  STATUS_FISCAL_COM_DOCUMENTO,
  tipoExibidoVenda,
  type FiltroVendas,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { contem, ordemDaQuery } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { garantirPodeExportar, naHoraDoFuso, type ColunaExportacao } from '../comum/exportacao.js';
import { baixaInterna } from '../relatorios/comum-vendas.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import { condicoesLoja, diaOperacionalDe, intervaloDia } from './consultas.js';

/**
 * A listagem de Vendas (ERP 15.4.1): os filtros, a ordenação e o `from` comuns à tela (`GET /vendas`) e à exportação
 * (`GET /vendas/exportacao`, F3-B58; README da API › decisão 285). O arquivo traz exatamente as vendas da tela, na
 * mesma ordem.
 */

export const colunasOrdenacaoVendas: Record<string, SQL> = {
  cliente: sql`lower(fn_unaccent(coalesce(p.nome, v.nome_nota, v.cpf_cnpj_nota, '')))`,
  codigo: sql`v.numero_exibicao`,
  data: sql`coalesce(v.finalizada_em, v.iniciada_em)`,
  tipo: sql`v.canal`,
  situacao: sql`v.status`,
  total_bruto: sql`v.subtotal_bruto`,
  total: sql`v.total`,
  loja: sql`l.codigo * 1000 + v.numero_caixa`,
};

/** O `from` da listagem (alias `v`, `l`, `p` e o `b.baixa` da baixa interna, F3-B52b). */
export const DE_LISTAGEM_VENDAS = sql`from vendas v join lojas l on l.id = v.loja_id left join pessoas p on p.id = v.cliente_id
      cross join lateral (select ${baixaInterna()} as baixa) b`;

const lista = (valores: readonly string[]) =>
  sql.join(
    valores.map((v) => sql`${v}`),
    sql`, `,
  );

/**
 * As condições da listagem (o `where`), com a loja fora das permitidas recusada (403, `condicoesLoja`). A ordem dos
 * filtros é a da tela; a de cada um, a da ERP 15.4.1.
 */
export function condicoesListagemVendas(sessao: SessaoErp, q: FiltroVendas): SQL {
  // F3-B56 (D249): "Todas" continua sem o rascunho; com o filtro Rascunho, o período vale sobre o dia da criação
  // (`iniciada_em`, o rascunho não tem dia operacional), e o rascunho excluído (exclusão lógica) não aparece nunca.
  const rascunho = q.situacao === 'rascunho';
  const c: SQL[] = [
    rascunho ? sql`v.excluido_em is null` : sql`v.status <> 'rascunho'`,
    ...condicoesLoja(sessao, q),
  ];
  c.push(
    ...intervaloDia(
      rascunho ? diaOperacionalDe(sql`v.iniciada_em`) : sql`v.dia_operacional`,
      q.dataInicial,
      q.dataFinal,
    ),
  );
  const codigo = q.codigo?.trim();
  if (codigo) {
    c.push(
      /^\d{1,12}$/.test(codigo)
        ? sql`v.numero = ${Number(codigo)}`
        : sql`upper(v.numero_exibicao) = ${codigo.toUpperCase()}`,
    );
  }
  if (q.clienteId) c.push(sql`v.cliente_id = ${q.clienteId}`);
  const termo = contem(q.cliente);
  if (termo) {
    const digitos = q.cliente!.replace(/\D/g, '');
    c.push(sql`(p.busca like lower(fn_unaccent(${termo})) or lower(fn_unaccent(coalesce(v.nome_nota, ''))) like lower(fn_unaccent(${termo}))
        ${digitos.length >= 11 ? sql`or v.cpf_cnpj_nota = ${digitos}` : sql``})`);
  }
  if (q.numeroCaixa !== undefined) c.push(sql`v.numero_caixa = ${q.numeroCaixa}`);
  if (q.tipo) c.push(sql`v.canal in (${lista(CANAIS_POR_TIPO_VENDA[q.tipo])})`);
  if (q.situacao !== 'todas') c.push(sql`v.status = ${q.situacao}`);
  if (q.devolucao !== 'todas') c.push(sql`v.devolucao = ${q.devolucao}`);
  if (q.operadorId) c.push(sql`v.operador_id = ${q.operadorId}`);
  if (q.vendedorId) c.push(sql`v.vendedor_id = ${q.vendedorId}`);
  if (q.sessaoCaixaId) c.push(sql`v.sessao_caixa_id = ${q.sessaoCaixaId}`);
  // F3-B21 (PDV 10.7): "Peso digitado", as vendas com algum item vivo de peso digitado no caixa.
  if (q.pesoDigitado)
    c.push(
      sql`exists (select 1 from itens_venda iv where iv.venda_id = v.id and iv.peso_digitado and not iv.cancelado
                   and iv.excluido_em is null)`,
    );
  // Só o pagamento que vale: o removido na tela de pagamento do caixa sobe `cancelado` e não pagou a venda. O
  // `estornado` fica, para a venda cancelada continuar na forma em que foi paga (os totais já a deixam de fora).
  if (q.formaPagamentoId)
    c.push(
      sql`exists (select 1 from pagamentos_venda pg where pg.venda_id = v.id
          and pg.forma_pagamento_id = ${q.formaPagamentoId} and pg.status in ('aprovado', 'estornado')
          and pg.excluido_em is null)`,
    );
  // F3-B52b (PDV 16.14; README › decisão 278): o filtro "Baixa interna" pela condição única dos relatórios (o `b` do
  // `de`, a mesma conta da marca e dos totais).
  if (q.baixaInterna === 'somente') c.push(sql`b.baixa`);
  if (q.baixaInterna === 'sem') c.push(sql`not b.baixa`);
  // F3-B58 (ERP 15.4.1; D108): "Sem documento", a venda sem documento fiscal em transmissão, autorizado, em
  // contingência ou cancelado (a venda do ERP sai assim até a fase fiscal: a nota é emitida no Nuvem3).
  if (q.documentoFiscal === 'sem_documento')
    c.push(sql`v.status_fiscal not in (${lista(STATUS_FISCAL_COM_DOCUMENTO)})`);
  return sql.join(c, sql` and `);
}

/** A ordem da listagem: a da query (padrão: a data, da mais nova), com o desempate pelo id. */
export function ordemListagemVendas(q: FiltroVendas): SQL[] {
  return ordemDaQuery(q, colunasOrdenacaoVendas, 'data:desc', sql`v.id`);
}

// ------------------------------------------------------------------------------------------------ exportação

/** Localização da auditoria `exportar` (o botão Exportar da listagem). */
export const LOCALIZACAO_EXPORTACAO_VENDAS = 'Vendas › Exportar';

/** Uma linha da consulta da exportação (numeric e date chegam como texto). */
export interface LinhaExportacaoVendas {
  numero_exibicao: string;
  dia: string | null;
  iniciada_em: string;
  finalizada_em: string | null;
  fuso: string;
  cliente_nome: string | null;
  canal: string;
  status: string;
  devolucao: string;
  status_fiscal: string;
  loja_codigo: number;
  loja_nome: string;
  numero_caixa: number;
  operador_nome: string | null;
  vendedor_nome: string | null;
  bruto: string;
  descontos: string;
  acrescimo: string;
  frete: string;
  total: string;
  custo: string | null;
  baixa: boolean;
}

const numero = (v: unknown) => (v === null || v === undefined ? null : Number(v));
/** O caixa 0 (a venda do ERP) sai "ERP"; o do PDV, número (a planilha ordena e filtra como antes; F3-B57). */
const caixaDoArquivo = (v: unknown): number | string => (Number(v) === 0 ? 'ERP' : Number(v));
/** O instante na hora de parede do fuso da loja (a exportação mostra a hora de Brasília; `naHoraDoFuso`). */
const instante = (v: unknown, fuso: string) => (v ? naHoraDoFuso(new Date(v as string), fuso) : null);
const verLucro = (s: SessaoErp) => s.permissoes.has('vendas.ver_lucro');

/**
 * O provedor da exportação da listagem de Vendas (`GET /vendas/exportacao`, ERP 15.4.1; F3-B58; README da API ›
 * decisão 285), no mecanismo comum (`ExportacaoRelatorios`: na hora ou em tarefa, com a auditoria `exportar`). O
 * acesso é o da tela, como o do catálogo: `vendas.exportar` (ou `relatorios.exportar`) e `vendas.ver`, conferido no
 * pedido e de novo na execução da tarefa; a loja fora das permitidas é recusada (403, a mesma regra da tela), e sem
 * loja o arquivo fica nas permitidas. O custo e o lucro saem só com `vendas.ver_lucro` (lida na execução: a tarefa de
 * quem perdeu a permissão sai sem as colunas).
 */
export function provedorListagemVendas(): ProvedorRelatorio<FiltroVendas, LinhaExportacaoVendas> {
  return {
    chave: EXPORTACAO_VENDAS,
    nomeArquivo: 'Vendas',
    permissao: 'vendas.ver',
    entidade: 'vendas',
    localizacao: LOCALIZACAO_EXPORTACAO_VENDAS,
    filtros: filtroVendasSchema,
    garantirAcesso(sessao) {
      garantirPodeExportar(sessao, 'vendas');
      if (!sessao.permissoes.has('vendas.ver'))
        throw new ErroApi('SEM_PERMISSAO', 'Você não tem permissão para exportar.', {
          detalhes: { permissoes: ['vendas.ver'] },
        });
    },
    // A loja recusada (403) e a ordenação inválida (422) no pedido, antes da tarefa, e de novo na execução.
    async preparar(_db, sessao, f) {
      condicoesListagemVendas(sessao, f);
      ordemListagemVendas(f);
      return f;
    },
    colunas(sessao) {
      const lucro = verLucro(sessao);
      const colunas: ColunaExportacao<LinhaExportacaoVendas>[] = [
        { rotulo: 'Código', valor: (r) => r.numero_exibicao, largura: 18 },
        { rotulo: 'Data/hora', valor: (r) => instante(r.finalizada_em ?? r.iniciada_em, r.fuso) },
        { rotulo: 'Dia operacional', valor: (r) => r.dia },
        { rotulo: 'Cliente', valor: (r) => r.cliente_nome, largura: 30 },
        { rotulo: 'Tipo', valor: (r) => ROTULOS_TIPO_VENDA[tipoExibidoVenda(r.canal)] },
        { rotulo: 'Situação', valor: (r) => ROTULOS_STATUS_VENDA[r.status] ?? r.status },
        { rotulo: 'Devolução', valor: (r) => ROTULOS_DEVOLUCAO_VENDA[r.devolucao] ?? r.devolucao },
        { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
        { rotulo: 'Caixa', valor: (r) => caixaDoArquivo(r.numero_caixa) },
        { rotulo: 'Operador', valor: (r) => r.operador_nome },
        { rotulo: 'Vendedor', valor: (r) => r.vendedor_nome },
        { rotulo: 'Total bruto', valor: (r) => numero(r.bruto) },
        { rotulo: 'Descontos', valor: (r) => numero(r.descontos) },
        { rotulo: 'Acréscimo', valor: (r) => numero(r.acrescimo) },
        { rotulo: 'Frete', valor: (r) => numero(r.frete) },
        { rotulo: 'Total líquido', valor: (r) => numero(r.total) },
      ];
      if (lucro)
        colunas.push(
          { rotulo: 'Custo', valor: (r) => numero(r.custo) },
          {
            rotulo: 'Lucro R$',
            valor: (r) => (r.custo === null ? null : Number((Number(r.total) - Number(r.custo)).toFixed(2))),
          },
        );
      colunas.push(
        { rotulo: 'Baixa interna', valor: (r) => r.baixa },
        {
          rotulo: 'Documento fiscal',
          valor: (r) => ROTULOS_STATUS_FISCAL_VENDA[r.status_fiscal] ?? r.status_fiscal,
        },
      );
      return colunas;
    },
    consulta(sessao, f) {
      const onde = condicoesListagemVendas(sessao, f);
      const ordem = ordemListagemVendas(f);
      // O custo gravado (`custo_total`) só entra na consulta com `vendas.ver_lucro`: sem ela nem sai do banco.
      const custo = verLucro(sessao) ? sql`v.custo_total::text` : sql`null::text`;
      return sql`
        select v.numero_exibicao, v.dia_operacional::text as dia, v.iniciada_em, v.finalizada_em, l.fuso_horario as fuso,
               coalesce(p.nome, v.nome_nota, v.cpf_cnpj_nota) as cliente_nome, v.canal, v.status, v.devolucao,
               v.status_fiscal, l.codigo as loja_codigo, l.nome as loja_nome, v.numero_caixa,
               u.nome as operador_nome, uv.nome as vendedor_nome, v.subtotal_bruto::text as bruto,
               (v.desconto_itens + v.desconto_total)::text as descontos, v.acrescimo_total::text as acrescimo,
               v.valor_frete::text as frete, v.total::text as total, ${custo} as custo, b.baixa
          ${DE_LISTAGEM_VENDAS} left join usuarios u on u.id = v.operador_id left join usuarios uv on uv.id = v.vendedor_id
         where ${onde}
         order by ${sql.join(ordem, sql`, `)}`;
    },
  };
}
