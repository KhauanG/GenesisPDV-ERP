/**
 * Conferência do `compatibilidade.sh` (Fase 3, F3-B7; padrões da Fase 3 › matriz de compatibilidade; README da API ›
 * decisão 226): depois que o PDV de uma tag antiga rodou o roteiro do e2e contra a API desta árvore, confere no banco da
 * empresa do e2e que algum terminal daquela versão informou no heartbeat (`terminais.cursor_pull`) os cursores do
 * `catalogo`, do `pessoas` e do `operacao` além das linhas da Fase 3 que o `servidor.ts` semeou (promoção, vale e
 * orçamento): o PDV instalado puxou da API nova, descartou as tabelas que não conhece e o cursor avançou. Desde a release
 * R5 (F3-B65), o orçamento desce nos quatro estados (aberto, reservado, convertido e excluído; `servidor.ts ›
 * vigiarOrcamentosR5`): confere que os quatro existem antes dos cursores. Os mínimos contam só as linhas criadas até a
 * semeadura da R5 (a última do `servidor.ts`): desde a tag 0.15.0, o roteiro da própria tag cria promoção e vales
 * (`ReleaseR4E2ETests`) depois do último heartbeat do terminal que os criou, e essas linhas não são da semeadura. Desde
 * o F4-B15b (plano da Fase 4 › F4-B15b: "as tags vendem com a chave ligada e o financeiro nasce"), com a integração do
 * financeiro ligada pelo `servidor.ts` (`ligarFinanceiro`, o cadastro completo e as quitadas de `E2E_CONSOLIDACAO`),
 * confere também as vendas dos terminais da versão: alguma com conta no financeiro (a gerada pela venda, a religada a
 * um pagamento dela ou, desde o F4-B16, a da sessão de caixa fechada em que ela entrou) e nenhum `FINANCEIRO_PENDENTE`
 * aberto das vendas (também o do estorno da venda cancelada, F4-B17), das sessões, dos movimentos de caixa ou da
 * quebra/sobra dos fechamentos (F4-B18; a quebra automática fica desligada no `servidor.ts`, e o `caixa.fechado` com
 * diferença não lança) dos terminais da versão (com o cadastro completo, a pendência é defeito: o motivo sai na
 * mensagem). Com `por_sessao`
 * (o padrão do `servidor.ts`), alguma sessão fechada da versão tem de ter a conta da sessão (a consolidação rodou no
 * fechamento). Só imprime versões, cursores, contagens e motivos (dados inventados do e2e).
 *
 * Uso (pelo `compatibilidade.sh`, com a API ainda no ar): `tsx test/e2e-pdv/conferir-compatibilidade.ts <estado.json>
 * <versão do app>`; sai com 1 quando nenhum terminal da versão passou das linhas ou quando o financeiro das vendas
 * dela não confere.
 */
import { readFileSync } from 'node:fs';
import { ALERTA_FINANCEIRO_PENDENTE } from '@genesis/shared';
import { consultar } from '../integracao/ambiente.js';

const [arquivo, versao] = process.argv.slice(2);
if (!arquivo || !versao) {
  console.error('uso: conferir-compatibilidade.ts <estado.json> <versão do app>');
  process.exit(2);
}
const { nomeBanco } = JSON.parse(readFileSync(arquivo, 'utf8')) as { nomeBanco: string };

/** Fluxo → tabelas da Fase 3 semeadas nele (`servidor.ts › semearFase3`). */
const FLUXOS = {
  catalogo: ['promocoes', 'promocoes_itens'],
  pessoas: ['vales'],
  operacao: ['orcamentos', 'itens_orcamento'],
} as const;

/** Os estados do orçamento que descem ao caixa (F3-B65): sem um deles, a matriz não conferiu o que diz. */
const [estados] = await consultar<{
  aberto: number;
  reservado: number;
  convertido: number;
  excluido: number;
}>(
  nomeBanco,
  `select count(*) filter (where status = 'aberto' and reservado_terminal_id is null and excluido_em is null)::int as aberto,
          count(*) filter (where reservado_terminal_id is not null and excluido_em is null)::int as reservado,
          count(*) filter (where status = 'convertido' and excluido_em is null)::int as convertido,
          count(*) filter (where excluido_em is not null)::int as excluido
     from orcamentos`,
);
const faltam = Object.entries(estados ?? {}).filter(([, n]) => Number(n) === 0);
if (!estados || faltam.length > 0) {
  console.error(
    `compatibilidade: orçamento sem o estado ${faltam.map(([e]) => e).join(', ')} (servidor.ts › vigiarOrcamentosR5)`,
  );
  process.exit(1);
}

/** Fim da semeadura: o último dos três orçamentos da R5 (`servidor.ts › semearOrcamentosR5`). */
const [{ corte } = { corte: null }] = await consultar<{ corte: string | null }>(
  nomeBanco,
  `select max(criado_em)::text as corte from orcamentos
    where nome in ('BAR E2E RESERVADO', 'BAR E2E CONVERTIDO', 'BAR E2E EXCLUIDO')`,
);
if (!corte) {
  console.error('compatibilidade: sem os orçamentos da R5 (servidor.ts › vigiarOrcamentosR5)');
  process.exit(1);
}

const minimos: Record<string, number> = {};
for (const [fluxo, tabelas] of Object.entries(FLUXOS)) {
  let maior = 0;
  for (const tabela of tabelas) {
    const [linha] = await consultar<{ v: string | null }>(
      nomeBanco,
      `select max(versao)::text as v from ${tabela} where criado_em <= $1::timestamptz`,
      [corte],
    );
    if (!linha?.v) {
      console.error(`compatibilidade: ${tabela} sem linha semeada (servidor.ts › semearFase3)`);
      process.exit(1);
    }
    maior = Math.max(maior, Number(linha.v));
  }
  minimos[fluxo] = maior;
}

const terminais = await consultar<{ versao_app: string | null; cursor_pull: Record<string, number> | null }>(
  nomeBanco,
  'select versao_app, cursor_pull from terminais where cursor_pull is not null order by ativado_em',
);
const daVersao = terminais.filter((t) => t.versao_app?.split('+')[0] === versao);
const passaram = daVersao.filter((t) =>
  Object.entries(minimos).every(([fluxo, minimo]) => Number(t.cursor_pull?.[fluxo] ?? 0) >= minimo),
);
console.log(
  `compatibilidade: PDV ${versao}: ${daVersao.length} terminal(is) com heartbeat, ${passaram.length} além das linhas da Fase 3 ` +
    `(mínimos ${JSON.stringify(minimos)}; cursores ${JSON.stringify(daVersao.map((t) => t.cursor_pull))})`,
);

/** O financeiro das vendas, das sessões e dos movimentos de caixa que os terminais da versão mandaram. */
const [fin] = await consultar<{
  vendas: number;
  com_conta: number;
  sessoes_fechadas: number;
  com_conta_sessao: number;
  pendentes: number;
  motivos: string[] | null;
}>(
  nomeBanco,
  `with da_versao as (
     select v.id, v.sessao_caixa_id from vendas v join terminais t on t.id = v.terminal_id
      where split_part(t.versao_app, '+', 1) = $1 and v.status in ('finalizada', 'cancelada') and v.excluido_em is null
   ), sessoes as (
     select s.id, s.status from sessoes_caixa s join terminais t on t.id = s.terminal_id
      where split_part(t.versao_app, '+', 1) = $1
   ), movimentos as (
     select m.id from movimentos_caixa m join sessoes s on s.id = m.sessao_caixa_id
   ), fechamentos as (
     select f.id from fechamentos_caixa f join sessoes s on s.id = f.sessao_caixa_id
   ), chaves as (
     select 'financeiro_pendente:' || id::text as chave from da_versao
     union all select 'financeiro_pendente_estorno:' || id::text from da_versao
     union all select 'financeiro_pendente_sessao:' || id::text from sessoes
     union all select 'financeiro_pendente_movimento:' || id::text from movimentos
     union all select 'financeiro_pendente_quebra:' || id::text from fechamentos
   ), pendentes as (
     select a.dados from alertas a join chaves c on a.chave_deduplicacao = c.chave
      where a.tipo = $2 and a.resolvido_em is null and a.excluido_em is null
   ), conta_sessao as (
     select s.id from sessoes s
      where s.status = 'fechada'
        and exists (select 1 from contas_financeiras c
                     where c.origem = 'sessao_caixa' and c.origem_id = s.id and c.excluido_em is null)
   )
   select (select count(*) from da_versao)::int as vendas,
          (select count(*) from da_versao d
            where exists (select 1 from contas_financeiras c
                           where c.origem in ('venda', 'baixa_interna') and c.origem_id = d.id and c.excluido_em is null)
               or exists (select 1 from pagamentos_venda pg
                           where pg.venda_id = d.id and pg.conta_financeira_id is not null)
               or d.sessao_caixa_id in (select id from conta_sessao))::int as com_conta,
          (select count(*) from sessoes where status = 'fechada')::int as sessoes_fechadas,
          (select count(*) from conta_sessao)::int as com_conta_sessao,
          (select count(*) from pendentes)::int as pendentes,
          (select array_agg(distinct p->>'motivo') from pendentes, jsonb_array_elements(dados->'pendencias') p) as motivos`,
  [versao, ALERTA_FINANCEIRO_PENDENTE],
);
const [{ consolidacao } = { consolidacao: 'por_sessao' }] = await consultar<{ consolidacao: string }>(
  nomeBanco,
  `select coalesce((select valor #>> '{}' from configuracoes
                     where escopo = 'empresa' and chave = 'financeiro.consolidar_vendas_quitadas'), 'por_sessao')
            as consolidacao`,
);
console.log(
  `compatibilidade: PDV ${versao}: financeiro (${consolidacao}) de ${fin?.vendas ?? 0} venda(s): ` +
    `${fin?.com_conta ?? 0} com conta; ${fin?.com_conta_sessao ?? 0} de ${fin?.sessoes_fechadas ?? 0} sessão(ões) ` +
    `fechada(s) com a conta da sessão; ${fin?.pendentes ?? 0} FINANCEIRO_PENDENTE aberto(s)` +
    `${fin?.motivos?.length ? ` (${fin.motivos.join(', ')})` : ''}`,
);
const financeiroOk =
  !!fin &&
  fin.com_conta > 0 &&
  fin.pendentes === 0 &&
  (consolidacao !== 'por_sessao' || fin.com_conta_sessao > 0);
if (!financeiroOk)
  console.error(
    'compatibilidade: com a integração do financeiro ligada (servidor.ts › ligarFinanceiro), as vendas da versão têm ' +
      'de gerar conta (na venda ou na sessão fechada), com por_sessao alguma sessão fechada tem a conta da sessão, e ' +
      'nenhuma venda, sessão ou movimento de caixa pode ficar com o FINANCEIRO_PENDENTE',
  );
process.exit(passaram.length > 0 && financeiroOk ? 0 : 1);
