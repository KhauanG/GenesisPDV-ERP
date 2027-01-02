# Plano da Fase 4 – Financeiro (sem a parte fiscal)

> **Versão 2 (revisada).** Montada a partir de seis levantamentos feitos só com leitura (especificação do ERP, modelo de dados e
> sincronização, especificação do PDV, vendas e caixa na API, infraestrutura da API e o ERP atual), conferidos no código nos
> pontos que decidem o desenho. Base: `main` em `d587490` (merge do PR #41, fechamento da Fase 3; D70). **Revisada** por uma
> crítica de **completude** (29 achados) e outra de **viabilidade e risco** (28 achados), cada achado conferido no código e nos
> documentos antes de entrar: os que procediam estão corrigidos no corpo (a fórmula do "Caixa – loja" com as aberturas, o
> pagamento `transferido`, as colunas da nota, o recebimento aplicado na ordem do evento, a chave de idempotência sem NULL, a
> reserva de crédito sem inverter as travas, o gerador financeiro que nunca recusa a venda, entre outros); os poucos recusados
> ficaram como estavam, com o motivo no registro da revisão.
>
> **Versão do PDV nas lojas:** nenhuma loja usa o Genesis ainda (D286). A última versão no código é a **0.17.0** (R6,
> `apps/pdv/Directory.Build.props`), com o release aguardando o workflow "PDV release" (D282). A matriz de compatibilidade
> (`apps/api/test/e2e-pdv/tags-compatibilidade.txt`) vai hoje do `pdv-v0.13.0` ao `pdv-v0.16.1`; a linha `pdv-v0.17.0` entra
> **no primeiro PR depois que a tag existir** (o PR-31, se ela já existir quando ele abrir), nunca antes: listada sem a tag no
> clone, o job `compatibilidade` reprova (D211). O PR-37 não abre sem ela na lista. Daqui em diante,
> "o PDV instalado" é toda tag dessa lista, e cada PR que muda `apps/api` ou `packages/shared` roda a matriz inteira.
>
> **Numeração:** migrações (empresa, controle e EF) e decisões técnicas (READMEs da API, do ERP e do PDV) usam **a próxima livre
> na hora do bloco, conferida** no journal e no README, porque outros branches podem correr em paralelo. Em 30/12/2026, na `main`
> `d587490`: última migração de empresa `0035_vendas_erp` (a próxima é a **0036**) e do controle `0006` (a Fase 4 não deve
> precisar de nenhuma); última decisão da API **303**, do ERP **137** e do PDV **151**. Os números de migração citados nos blocos
> são **provisórios**.
> - decisões do dono: a última do roadmap §16 é a **D295** (conferida); este plano reserva a **D296 a D308** para as perguntas
>   novas, e a D8 e a D9 (abertas desde o roadmap, "Início da Fase 4") são respondidas aqui (as 15, F4-Q1 a F4-Q15, **respondidas
>   pelo dono em 31/12/2026: (A)**, veja as Perguntas ao dono);
> - perguntas: **F4-Q1 a F4-Q15** (nenhum F4-Q nem F4-B existe nos documentos);
> - PRs: a Fase 4 começa no **PR-31** (o último do plano da Fase 3 é o PR-30; o último PR do GitHub é o #41).

**Restrição do dono:** tudo funcional, **sem a parte fiscal**. Nada de NFC-e, NF-e, SEFAZ, DF-e, certificado, Download de XML
(ERP 14.6) nem emissão de boleto no banco nesta fase. O `tPag` 05 (crediário) e 15 (boleto) e o crédito do funcionário **só são
gravados** no pagamento, como hoje. A NF-e de **fornecedor** por XML já existe (Fase 2): a Fase 4 só gera as contas a pagar dela.

**Verificação (D70):** o GitHub Actions está sem cota. O portão antes de cada commit de bloco, de cada PR e de cada merge é a
verificação local completa, `scripts/verificar-local.sh` (rodado **inteiro, em segundo plano**, ~50 min), com a tabela do
`.verificacao-local/resumo.md` no corpo do PR. Todo PR desta fase muda `apps/api` ou `packages/shared`, então a **matriz de
compatibilidade** (job `compatibilidade`, D211) é obrigatória em todos. O que só o Windows cobre fica registrado como **não
coberto** e vai para o roteiro manual da release R7 (seção "O que a sessão não testa"). Nenhum bloco depende de
`workflow_dispatch`.

---

## Estado atual

O que as fases anteriores já entregaram e que a Fase 4 usa, e o que falta, por área. Os caminhos citados são da `main` `d587490`.

### Protocolo e sincronização
- **Pronto:**
  - o `venda.finalizada` v1, v2 e v3 já aceitam, no pagamento, `pessoa_id`, `parcelas`, `indicador_pagamento` e `data_pagamento`
    e, na venda, `parcelas_venda` (`{id, pagamento_venda_id, numero, vencimento, valor}`, padrão `[]`), com a coerência conferida
    no zod (`packages/shared/src/sync/eventos.ts`, `parcelaVenda` e o refine do pagamento); o handler já grava `parcelas_venda`
    e o `pessoa_id` do pagamento (`apps/api/src/sync/handlers/vendas.ts`, `gravarLinhasVenda`);
  - `pagamentos_venda.conta_financeira_id` já fica fora da conferência do reenvio (`IGNORAR_PAGAMENTO_FINALIZADA = ['status',
    'contaFinanceiraId']`, `vendas.ts:1188`; `COLUNAS_FORA_DO_PAYLOAD` no shared): a nuvem pode gravá-la depois sem quebrar a
    idempotência da camada 2;
  - o anúncio por versão (F3-B4): o handler com `anunciada: false` aceita o tipo sem pô-lo em `versoes_schema`
    (`apps/api/src/sync/handlers/comum.ts:73-91`); o PDV só grava o que a nuvem anuncia e abre as telas pelo
    `RecursoNuvem` (`apps/pdv/src/GenesisPDV.Sync/Push/OutboxSync.cs`: `OndaR3`, `OndaR4`, `ComodatoR4`, `TrocaR4`, `ValesR4`,
    `OrcamentoR5`…), com as ações de auditoria da fase presas ao recurso (`CatalogosNuvem.AcoesAuditoriaFase3`);
  - as consultas online do caixa em `/sync/consultas/*`, fora do T13, com a idempotência por `requisicoes_terminal`
    (`apps/api/src/sync/online/idempotencia.ts`) e o limite de chamadas; a **reserva de vale** é o molde da de crédito:
    `POST /sync/consultas/vales/:id/reservar`, `PUT …/reservas/:pagamento/em-uso`, `DELETE …/reservas/:pagamento`
    (`apps/api/src/sync/online/vales-online.ts`), o TTL de 10 min estendido pelo em-uso até `pdv.dias_max_offline`, a
    expiração por minuto (`manutencao-online.ts`) e o em-uso que falhou levado no heartbeat (`reservas_vale_em_uso`,
    `apps/api/src/sync/heartbeat.ts`);
  - as projeções de crédito **descem e estão vazias**: `saldos_credito_pessoas` e `parcelas_credito_pessoas` no fluxo `pessoas`
    (`apps/api/src/sync/fluxos.ts:427-428`), no toque (`apps/api/src/sync/toque.ts`) e no espelho do PDV
    (`Esquema.g.cs`, `TabelasPessoas.cs`, `AplicadorPull.cs`); o `pessoas.senha_hash` desce só com
    `pdv.crediario_exige_senha_cliente` ligada, limite > 0 e a pessoa sem bloqueio (`fluxos.ts:188-210`);
  - as chaves `financeiro.*` que o caixa precisa já descem (`SO_PDV` em `packages/shared/src/configuracoes.ts:272-279`:
    `juros_mes_pct`, `multa_pct`, `limite_credito_padrao`, `dias_bloqueio_atraso`, `gera_boleto_automaticamente`), mais
    `pdv.crediario_exige_online`, `pdv.crediario_exige_senha_cliente`, `pdv.primeiro_vencimento_dias` e
    `pdv.limite_padrao_cliente_pdv`;
  - a trava por versão nas chaves (`VERSAO_PDV_DA_CHAVE`) e nas formas de pagamento (`VERSAO_PDV_DA_FORMA`, F3-B51), em
    `packages/shared/src/configuracoes.ts:415-520` e `apps/api/src/configuracoes/versao-pdv.ts`;
  - a matriz de compatibilidade com o PDV instalado (tags) e o ensaio do PDV real contra a API (`apps/api/test/e2e-pdv/`,
    `apps/pdv/tests/GenesisPDV.E2E.Tests/`, inclusive o `DoisCaixasE2ETests` do F3-B70).
- **Falta:**
  - os eventos `crediario.recebido` e `crediario.recebimento_cancelado` (SYNC 9.25, 10.1): nem contrato no shared, nem handler,
    nem tipo no PDV;
  - a consulta e a reserva de crédito online (SYNC 14.1): o roadmap, a SYNC e o MD escrevem `/pessoas/{id}/credito…`, fora do
    padrão `/sync/consultas/*` que o caixa usa;
  - a ação de liberação do limite de crédito (`ACOES_LIBERACAO_VENDA`, `eventos.ts:225-238`, não tem nenhuma);
  - no heartbeat, nada para a reserva de crédito em uso.

### API: financeiro, vendas, caixa e entradas
- **Pronto:**
  - `planos_contas`, `planos_contas_lojas`, `contas_correntes` e `formas_pagamento` (`apps/api/src/database/empresa/schema/financeiro.ts`),
    com o seed do plano de contas e as `chave_sistema` (`apps/api/src/database/seed/dados/tabelas-md.ts:318+`: `receitas`,
    `vendas_pdv`, `vendas_erp`, `vendas_integracao`, `sobra_caixa`, `juros_recebidos`, `despesas`, `compra_mercadorias`,
    `taxas_cartao`, `quebra_caixa`, `avarias_perdas`, `uso_consumo`, `juros_pagos`, `tarifas_bancarias`, `valores_a_repassar`,
    `gorjetas_a_repassar`), a conta "Caixa interno" (`seed/dados/cadastros.ts:15`) e a "Caixa – loja" de cada loja criada pelo
    assistente (`chave_sistema = caixa_loja:<loja_id>`, `apps/api/src/lojas/lojas.controller.ts:306-316`);
  - as formas do seed (`seed/dados/cadastros.ts`): Dinheiro e PIX `lanca_quitada`; cartões com `dias_recebimento` 1 e 30; Caderneta
    (`crediario`, `a_prazo`, parcela, **ativa e com `usa_pdv`**), Crédito Funcionário (ativa e com `usa_pdv`), Boleto (ativa, sem
    `usa_pdv`); todas ligadas à "Caixa interno" (`seed-empresa.ts`); os CHECKs `ck_formas_pagamento_a_prazo` e
    `_credito_funcionario` exigem pessoa e não quitada; o `consumo_interno` exige `lanca_quitada` e `plano_contas_id`;
  - a tabela `bancos` existe (`schema/referencias.ts:56`), carregada só com os bancos em destaque
    (`apps/api/src/database/referencias/dados.ts`, `BANCOS_DESTAQUE`);
  - os "ganchos" deixados pela Fase 3, **sem FK** e sempre nulos: `pagamentos_venda.conta_financeira_id`,
    `movimentos_caixa.movimento_conta_corrente_id`, `conferencias_caixa.conta_financeira_id` (`schema/caixa.ts`),
    `recebimentos.{gerar_financeiro, financeiro_plano_contas_id, financeiro_forma_pagamento_id, financeiro_parcelas,
    conta_financeira_id}`, `notas_entrada.{gerar_financeiro, financeiro_plano_contas_id, conta_financeira_id}`
    (`schema/entradas.ts`) e `parcelas_credito_pessoas.parcela_financeira_id` (`schema/pessoas.ts:313-316`);
  - as duplicatas da NF-e lidas e guardadas (`notas_entrada_duplicatas`, com `numero` e `vencimento` opcionais, até 120;
    `apps/api/src/entradas/xml/parser.ts`, `notas-entrada.ts`);
  - a venda do caixa e a do ERP gravam tudo que o financeiro precisa: pagamentos com o snapshot de `tipo_forma`, `lanca_quitada`,
    `taxa_pct` e `parcelas`, as `parcelas_venda` (a venda do ERP completa os vencimentos com `parcelasMensaisVenda`,
    `packages/shared/src/vendas.ts:945`, e `apps/api/src/vendas/finalizar-erp.ts`), o `custo_total`, a condição única da baixa
    interna (`apps/api/src/vendas/baixa-interna.ts`, `classificarBaixaInterna`; `relatorios/comum-vendas.ts`, `VENDAS_BAIXA_INTERNA`);
  - o cancelamento pelo ERP e a devolução já separam a parte a prazo e guardam a forma de devolução **só na auditoria**
    (`pendente_fase_4` em `apps/api/src/vendas/cancelamento-erp.ts:690` e `devolucao-erp.ts`); o `tipo_forma` de forma usada não
    muda (D238);
  - a conferência do fechamento (`POST /sessoes-caixa/:id/conferir`, `apps/api/src/vendas/sessoes-caixa.controller.ts`), com a
    diferença por forma em `conferencias_caixa_formas`;
  - o agendador (pg-boss, `apps/api/src/infra/fila.ts`, `FILAS`/`OPCOES_FILAS`, ligado em `apps/api/src/servicos.ts`) com o molde da
    tarefa diária por empresas (`apps/api/src/pessoas/expiracao-relevancia.ts`) e as tarefas do usuário
    (`tarefas.registrarTipo`, `apps/api/src/tarefas/tarefas.ts:132`);
  - o executor de migrações com preparação fora da transação, passo na transação e índices concorrentes
    (`apps/api/src/database/migracoes/{executor,preparacoes-empresa,indices-concorrentes}.ts`);
  - o contrato dos cards financeiros do Dashboard (`packages/shared/src/dashboard.ts`, `financeiro: {receber, pagar} | null`), hoje
    com **zeros fixos** (`apps/api/src/dashboard/dashboard.controller.ts`).
- **Falta:**
  - as tabelas `movimentos_conta_corrente`, `contas_financeiras`, `parcelas_financeiras`, `baixas_financeiras`,
    `cobrancas_recorrentes`, `reservas_credito`, `recebimentos_crediario`, `pagamentos_recebimento_crediario` e a sequência
    `seq_codigo_contas_financeiras` (MD 3.9.3 a 3.9.9, 3.12.5; nenhuma migração as cria);
  - **toda** a integração automática: os handlers dizem que o financeiro é da Fase 4 (`sync/handlers/vendas.ts:1-11`,
    `caixa.ts:1-5`, `cancelamento.ts:36-37`), e ninguém grava `saldos_credito_pessoas` nem o `contas_correntes.saldo_atual`;
  - o "Gerar financeiro" do recebimento e da NF-e não aparece em nenhum contrato, serviço nem tela; os triggers
    `tg_recebimentos_imutavel` (`0023_recebimentos.sql`), `tg_notas_entrada_imutavel` (`0024_notas_entrada.sql`) e
    `tg_movimentos_caixa_imutavel` (`0012_vendas_caixa.sql`) **recusam** o `UPDATE` das colunas-gancho depois do documento
    movimentado;
  - a "Caixa – loja" só existe nas lojas criadas pelo assistente; o seed liga cartão e PIX à "Caixa interno";
  - o limite de crédito da venda do ERP **só avisa** (`finalizar-erp.ts`, D246), porque não há contas a receber para somar;
  - o `financeiro.multa_pct` aceita até 2,9999 % pelo regex, e o MD e a CDC limitam a 2 % para pessoa física.

### PDV
- **Pronto:**
  - os espelhos `saldos_credito_pessoas` e `parcelas_credito_pessoas`, `pessoas.senha_hash`, `limite_compras`,
    `bloqueada_credito` e `pessoas_categorias` (`Esquema.g.cs`, `GenesisPDV.Data/Entidades/TabelasPessoas.cs`): descem, mas
    **nenhum código os lê**;
  - as flags da forma no espelho (`APrazo`, `CreditoFuncionario`, `EBoleto`, `PermiteParcelar`, `ParcelasMaximo`,
    `ParcelaValorMinimo`, `ExigePessoa`; `TabelasCatalogo.cs`), a tabela local `parcelas_venda` e o `PessoaId` do pagamento local
    (`TabelasVenda.cs`);
  - o molde da reserva online e do caminho offline: `ServicoVenda.Vales.cs` (`PrepararValeAsync`, a liberação na remoção do
    pagamento e na falha do lançamento), `ConsultasOnline.cs` (as falhas que viram "sem resposta", inclusive o 404 sem `detalhes`
    de uma API antiga) e `ChamadaOnline.cs` (o mesmo `X-Requisicao-Id` nas repetições);
  - o molde da estimativa local "refletido/não refletido" (`ConsultasVendaLocal.ComodatoEstimadoAsync`, MD 4.5);
  - o `bloqueios_senha_local` com o tipo cliente (`TabelasLocais.cs`), hoje usado só para usuário, e o `VerificadorArgon2`;
  - o cancelamento da forma não quitada já cai em "Cancelar o lançamento" (`GenesisPDV.Core/Vendas/CancelamentoVenda.cs`) e sai do
    calculado (`RepositorioCaixa`);
  - os layouts de 2 vias com assinatura (`LayoutsCaixa.cs`, o termo de comodato) e o comprovante de movimento.
- **Falta:**
  - crediário, crédito de funcionário e boleto saem como `FluxoPagamento.Indisponivel` (`RegrasFormaPagamento.TiposDaFase`,
    `GenesisPDV.Core/Vendas/PagamentoVenda.cs`); o `DetalhePagamento` não leva pessoa nem parcelas; o `FabricaEventos` manda
    `pessoa_id = null` e `parcelas_venda` sempre vazio;
  - as verificações locais da SYNC 14.1, a senha do cliente, o comprovante de crediário;
  - o recebimento de crediário (F11 › R cai em "Opção indisponível nesta versão", `DialogosCaixa.cs`), as tabelas locais dele e o
    termo `recebimento_crediario_dinheiro` na gaveta (`ApuracaoCaixa.cs`);
  - a consulta e a reserva de crédito no `ConsultasOnline` e a política de 2 s (hoje a consulta tem 3 s e o balcão 5 s × 3 tentativas,
    `ClienteSync.cs`).

### ERP
- **Pronto:**
  - o menu FINANCEIRO com Contas a Pagar, Contas a Receber, Contas correntes e Plano de contas **sem `pronto`** (placa "Em
    construção", `apps/erp-web/src/menu.ts:268-311`, `rotas.tsx`), e o Fechamento de caixa pronto (`paginas/vendas/FechamentosCaixa.tsx`,
    com o `BlocoConferencia`);
  - a aba "financeiro" das Formas de pagamento (taxa, prazo, conta corrente, plano; `paginas/formas-pagamento/FormasPagamento.tsx`),
    com o aviso "Alterar a taxa ou o prazo não muda as contas já geradas.";
  - Pessoas com o limite, o bloqueio a prazo e a senha do cliente na aba Dados; as abas "Vendas e Financeiro" e "Total" com
    placeholders (`paginas/pessoas/Pessoas.tsx`, `emBreve`);
  - os templates `recibo_receber`, `recibo_pagar` e `email_cliente` editáveis (`packages/shared/src/templates.ts`), o componente
    `TemplatesDocumentos` e as abas de Configurações (`paginas/configuracoes/Configuracoes.tsx`);
  - os componentes `Listagem` (filtros na URL, rodapé de totais, exportação), `Relatorio` (com seleção e ações em lote),
    `FormularioEntidade`, `useCadastro` (versão e 409), `GradeItens`, os seletores (`SeletorPessoa` com categoria) e `CampoMes`.
- **Falta:**
  - as telas do financeiro; a aba Configurações › Financeiro (a nota de `Configuracoes.tsx` diz que ela "entra com a fase");
  - um seletor de conta corrente nos campos de configuração (a `financeiro.conta_destino_sangria` é `uuid` no shared e `texto`
    desabilitado com `fase: 'Fase 4'` em `paginas/configuracoes/rotulos.ts`);
  - seleção de linhas na `Listagem` (a baixa em lote precisa) e um componente de árvore reutilizável (a de Categorias é própria,
    `paginas/categorias/Categorias.tsx` e `soltura.ts`);
  - o "Gerar financeiro" no recebimento (`paginas/estoques/Recebimentos.tsx`, escondido) e na NF-e (aba Duplicatas só leitura,
    `NotasEntrada.tsx`);
  - os textos "até a Fase 4" que passam a mentir quando a fase entrar (Vendas, CancelarVenda, DevolverVenda, FormularioVenda,
    Recebimentos, NotasEntrada, Pessoas, Configurações, Dashboard, FechamentosCaixa).

### Documentação
- **Pronto:** ERP 14 (financeiro), 9.7, 7.2, 13.3, 13.4; MD 3.5.3, 3.5.5, 3.9, 3.12.4, 3.12.5, 4.5; SYNC 9.25, 10.1-10.4, 14;
  PDV 16.8-16.10, 16.13.
- **Falta (corrigido nos blocos):** o caminho das rotas de crédito (`/sync/consultas/pessoas/...`); os índices únicos de
  idempotência do financeiro (o MD só tem índices de origem não únicos); a lista completa de `origem` (ERP 14.1 não tem baixa
  interna, quebra/sobra, renegociação, devolução, importação); o estado Quitada → Em aberto (estorno da única baixa); a regra do
  `valor_abatido` numa baixa parcial; a base e a contagem dos juros pró-rata; o reforço × a fórmula do "Caixa – loja" da
  Definição de pronto (F4-Q3).

---

## Fora da Fase 4

| Item | Motivo |
|---|---|
| Emissão de boleto no banco, remessa e retorno, `cobrancas_parcelas`, a situação "Boleto enviado", `financeiro.gera_boleto_automaticamente`, `convenio_boleto` | Integração bancária: Fase 7 (roadmap). O boleto do caixa só **registra** a venda e as parcelas (PDV 16.10). A chave continua no catálogo, sem efeito, e a tela mostra "Fase 7". |
| NF-e, NFC-e, SEFAZ, Download de XML (ERP 14.6) | Restrição do dono: fase fiscal (3F) e Fase 6. |
| DRE e Financeiro geral (ERP 16.6), regimes caixa/competência/previsto | D145: depois da Fase 4, com os relatórios (Fase 5). O plano de contas e a `competencia` das contas já nascem prontos para eles. Os testes do menu (`menu.test.ts`, `EmConstrucao.test.tsx`) continuam exigindo "Depois da Fase 4". |
| Conciliação bancária por OFX, conciliação automática com a adquirente | Fase 8 e Fase 6/7 (roadmap › Riscos). A coluna `conciliado` do movimento nasce com falso. |
| TEF e PIX dinâmico (`cobrancas_pix`) | Fase 6; a D5 continua aberta e não bloqueia esta fase (ver as perguntas). |
| WhatsApp (cobrança, envio automático N dias antes) | Fase 7 (D14). O "Enviar cobrança" por e-mail fica pela F4-Q15. |
| Conversão de CFOP de entrada (`conversoes_cfop`, Configurações › CFOP's; roadmap "aqui ou na Fase 4 junto da escrituração") | É fiscal (escrituração): Fase 3F/6. O `itens_nota_entrada.cfop_entrada` continua nulo e reservado. |
| Gráfico "Contas a pagar e receber" do Dashboard (ERP 6, Gráficos) | Fase 5, com os outros gráficos do Dashboard; a Fase 4 entrega os cards e o painel "Contas vencendo hoje" (F4-B12). |
| Contratação e homologação do TEF e do PSP do PIX (roadmap: "ainda durante a Fase 4", D5) | Ação do dono com os fornecedores, fora do código; a sessão entrega no F4-B30 o levantamento de 3 opções que a recomendação da D5 promete. |

---

## Perguntas ao dono

**Respondidas pelo dono em 31/12/2026 (00h00 UTC, 30/12 às 21h00 de Brasília): (A) nas 15 (F4-Q1 a F4-Q15 = D8, D9 e
D296 a D308).** Palavras do dono: "A nas 15 e libero" (`docs/planos/decisoes-do-dono.md` › Perguntas da Fase 4 e os merges
das Fases 4 e 5; roadmap §16). A recomendação (★) de cada uma vale agora como decidida. Ficam de fora a **F4-Q16 = D309**,
que nasceu na revisão do F4-B2, depois de as 15 irem ao dono, e continua **aberta (31/12/2026), com o padrão (A) até a confirmação do
dono**, e a D5, só lembrada (Fase 6). Para a pergunta nova que aparecer nos blocos, vale a **recomendação (★)**, implementada
de forma **configurável** quando há chave (padrão pela recomendação até o dono responder). O dono responde "1A, 2B…" pelo número da
pergunta (F4-Q1 = 1, F4-Q2 = 2…). Cada resposta vai para `docs/planos/decisoes-do-dono.md` e para a tabela do roadmap §16: a D8
e a D9 com o número que já têm, as demais na **D296 a D309** (a D5, aberta, é só lembrada; a F4-Q16 = D309 nasceu na revisão
do F4-B2).

**Contexto da Ice Beer que vale para todas:** nenhuma loja usa o Genesis ainda (D286); hoje o financeiro roda no Nuvem3 e as
contas em aberto vêm de lá depois desta fase (roadmap 15.1 e 15.2); não há gerentes, e quem libera no balcão é o dono ou o
Encarregado com o PIN. A loja vende fiado na **caderneta** (o crediário do caixa).

Em cada pergunta, "na loja" diz o que muda para quem está no balcão ou no escritório.

### Decisões abertas do roadmap

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F4-Q1 (D8)** | Venda à vista (dinheiro, PIX): uma conta a receber **por venda** ou uma **por sessão de caixa**? | **★(A)** Por sessão: uma conta por sessão de caixa × forma, criada no fechamento do caixa, já quitada; cartão, crediário, crédito do funcionário e boleto continuam com uma conta **por venda**, com as parcelas e a taxa da adquirente (a chave `financeiro.consolidar_vendas_quitadas` = `por_sessao`, que já é o padrão; a escolha **fica fixa** quando a integração é ligada, F4-Q6, para o retroativo e a conferência darem o mesmo). (B) Tudo por venda (`por_venda`): uma conta quitada para cada venda à vista. (C) Também o cartão por sessão (uma conta por sessão × forma × vencimento). | Com (A), Contas a receber mostra uma linha "Dinheiro – caixa 2 – 15/01" por turno, em vez de 300 linhas de venda; o cartão aparece por venda, como a maquininha mostra no extrato. Com (B), uma linha por venda à vista. A venda feita no ERP é sempre por venda (não tem sessão). | F4-B16 |
| **F4-Q2 (D9)** | Crediário (caderneta) com o caixa **sem internet**: aceitar com o limite do último sync ou exigir internet? | **★(A)** Aceitar offline com o limite e o saldo que o caixa recebeu por último, e a chave `pdv.crediario_exige_online` (por loja) continua com padrão Não para a loja que quiser exigir internet. (B) Exigir internet sempre (a chave passa a Sim por padrão). | Com (A), a caderneta funciona mesmo com a internet fora; o risco é o mesmo cliente comprar fiado em dois caixas sem internet ao mesmo tempo e passar do limite: o ERP mostra o alerta "Limite de crédito excedido" depois. Com (B), sem internet o operador diz "fiado só com a internet de volta". | F4-B27 |
| D5 (aberta, só lembrada) | Provedor de TEF e PSP do PIX dinâmico | **★(A)** Decidir no começo da Fase 6, com um levantamento de 3 opções feito pela sessão no fim desta fase; nada da Fase 4 depende disso. (B) Decidir agora. | Nada muda na Fase 4: o cartão continua na maquininha e o PIX confirmado à mão. | — |

### Dinheiro da loja, quebra e regras das formas

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F4-Q3 (D296)** | Em que conta entra o dinheiro do caixa, e o **reforço** lança alguma coisa? A Definição de pronto do roadmap pede "saldo do Caixa – loja = abertura + vendas em dinheiro + reforços − sangrias", mas a ERP 14.10 diz que o reforço não lança nada. | **★(A)** O dinheiro de toda venda (menos o troco) e de todo recebimento de crediário entra sempre na conta **"Caixa – loja"** da loja da venda; a sangria vira transferência da "Caixa – loja" para a `financeiro.conta_destino_sangria` da loja (o cofre ou o banco) e o **reforço**, a transferência de volta, quando a loja tem a conta de destino; sem ela, nenhum dos dois lança. A **abertura** do caixa (o fundo de troco) também é transferência da conta de destino para a "Caixa – loja", pelo valor que **não** veio do turno anterior do mesmo caixa (com "Zera caixa = sim" a `sangria_fechamento` levou tudo ao cofre, então a abertura seguinte traz o fundo de volta; na troca de turno o fundo ficou na gaveta e não lança de novo); sem conta de destino, nada lança (o dinheiro nunca saiu da "Caixa – loja"). O saldo inicial cadastrado na conta é só o ponto de partida. (B) Como a especificação: o reforço não lança (a conta da loja não fecha com a fórmula do roadmap). (C) Usar também para o dinheiro a conta corrente da forma (hoje a "Caixa interno" da empresa, para todas as lojas juntas). | Com (A), o extrato da "Caixa – loja" mostra o dinheiro que está na loja (gaveta e cofre); quem cuida do cofre cadastra a conta "Cofre – loja" e a marca como destino da sangria. | F4-B5, F4-B16 |
| **F4-Q4 (D297)** | **Quebra e sobra** de caixa: como lançar a diferença? A conferência mostra a diferença por forma (dinheiro, cartão, PIX), e as formas não se compensam. | **★(A)** Só a diferença do **dinheiro** vira lançamento (falta = "Quebra de caixa", despesa; sobra = "Sobra de caixa", receita; os dois quitados na "Caixa – loja"); a do cartão e a do PIX ficam só na conferência, porque a adquirente e o banco pagam o que foi aprovado. Lança na **conferência** do gerente; com `financeiro.lanca_quebra_automatica` ligada, lança já no fechamento do caixa pelo que o operador contou, e a conferência depois **substitui** esse lançamento; refazer a conferência estorna e lança de novo. A chave `lanca_quebra_automatica`, como a da F4-Q1, fica fixa depois de ligada a integração. (B) Lançar a diferença de todas as formas, cada uma no seu plano. (C) Lançar só o total líquido da sessão. | Com (A), o gerente confere o caixa e o financeiro já mostra a quebra do dia na conta da loja, sem lançamento duplicado. | F4-B18 |
| **F4-Q5 (D298)** | Se o dono mudar a forma de pagamento (taxa, prazo, conta, plano, "a prazo") depois de usada, o que acontece com o que já foi lançado? | **★(A)** Cada conta guarda a conta corrente, o plano, o prazo e a taxa de quando nasceu: mudar o cadastro vale só para as próximas (a tela já avisa isso). As marcas que decidem se a venda é a prazo (`a_prazo`, `credito_funcionario`, `e_boleto`, `lanca_quitada`) **não mudam** depois que a forma foi usada numa venda, como já acontece com o tipo da forma (D238). (B) Recalcular o que estiver em aberto com o cadastro novo. | Com (A), a taxa nova do cartão vale da próxima venda em diante; para "virar" uma forma em outra, cria-se uma nova e desativa-se a antiga. | F4-B1b, F4-B15b |
| **F4-Q6 (D299)** | Quando a integração automática começa, e o que fazer com as vendas de antes? | **★(A)** Começa quando o dono **liga** em Configurações › Financeiro (chave nova `financeiro.integracao_ligada`, padrão Não, que não se desliga depois), **depois** de cadastrar as contas e conferir as formas (checklist da fase). Ao ligar, o ERP oferece gerar o passado: a tarefa produz exatamente o que a integração online teria produzido; as parcelas de cartão e de prazo já vencidas aparecem como **Atrasadas**, e o dono as quita de uma vez pela baixa em lote. (B) Uma data de corte: o que venceu antes dela nasce quitado. (C) Ligar sozinha no merge, com as contas como estiverem. | Com (A), nada aparece no financeiro antes de o dono estar pronto; enquanto nenhuma loja usa o Genesis (D286), o passado é pequeno. | F4-B15b, F4-B19 |
| **F4-Q7 (D300)** | Notas de fornecedor e recebimentos de mercadoria **movimentados antes** da Fase 4 entram no financeiro? | **★(A)** Não entram no reprocessamento (foram pagos pelo Nuvem3; virariam contas a pagar falsas em aberto); quem quiser gera à mão, nota por nota, pelo "Gerar financeiro" da nota já movimentada. (B) Entram todos, em aberto. | Com (A), contas a pagar começa só com as compras novas e as que o dono importar do Nuvem3 (F4-Q14). | F4-B13, F4-B14, F4-B19 |
| **F4-Q8 (D301)** | Duplicata da NF-e **sem vencimento** e soma das duplicatas **diferente** do total da nota | **★(A)** A tela pede o vencimento que falta (sugere a data da nota + 30 dias) e não movimenta sem ele; a soma tem de bater com o líquido da fatura do XML (`cobr/fat/vLiq`) ou, sem fatura, com o total da nota; diferente, a tela mostra a diferença e pede confirmação, e a conta fica com a soma das parcelas. (B) Recusar a nota até as duplicatas baterem. (C) Usar a data de emissão como vencimento sem perguntar. | Com (A), o estoquista confere o boleto do fornecedor e completa a data na tela. | F4-B14 |

### Vale, crediário e limites

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F4-Q9 (D302)** | Vale-troca e devoluções em dinheiro no financeiro | **★(A)** A venda paga com vale **não** gera conta a receber pela parte do vale (o dinheiro entrou na venda original); a emissão do vale não lança nada; o **resgate em dinheiro**, a devolução em dinheiro do caixa e a do cofre no cancelamento pelo ERP saem da "Caixa – loja" (ou da conta escolhida) na conta nova "Devoluções de vendas" (receita, dedução); o saldo dos vales em aberto continua na tela Vales. (B) Tratar o vale como dívida da loja ("Vales a resgatar", no grupo Valores a repassar), com a receita só quando o vale é usado. | Com (A), o total de vendas não conta duas vezes a mercadoria trocada, e o dinheiro que sai da gaveta numa devolução aparece no extrato. | F4-B15, F4-B17 |
| **F4-Q10 (D303)** | O caixa sem internet recebe da caderneta **mais** do que o cliente devia (parcela já paga no escritório, ou dois caixas) | **★(A)** O excedente vira **crédito do cliente**: uma conta a pagar ao cliente na subconta nova "Créditos de clientes" (grupo Valores a repassar), com o alerta "Recebimento de crediário a maior"; o escritório abate na próxima compra a prazo (baixa por compensação) ou devolve o dinheiro. (B) Só o alerta, sem lançamento, até o escritório decidir. | Com (A), o cliente nunca perde o dinheiro e o escritório vê quanto deve a ele. | F4-B25 |
| **F4-Q11 (D304)** | O limite de crédito na **venda do ERP** (hoje só avisa, D246) | **★(A)** Passa a bloquear quando a venda a prazo passa do disponível; quem tem "Pessoas: editar crédito" (`pessoas.editar_credito`) passa assim mesmo, com confirmação e auditoria. (B) Continua só avisando. | Com (A), o escritório não vende fiado além do limite sem quem pode mudar o limite. | F4-B24 |
| **F4-Q12 (D305)** | Quanto tempo a **reserva de crédito** do caixa online segura o limite do cliente | **★(A)** Como a do vale: 10 minutos depois de reservar, e, assim que o pagamento é gravado no caixa, até os dias máximos offline (7 com a chave vazia); a reserva da venda abandonada solta sozinha em 10 minutos. (B) Como está na SYNC: 7 dias desde a reserva. | Com (A), se o caixa travar no meio da venda, o limite do cliente volta em 10 minutos; com (B), fica preso por uma semana. | F4-B23 |
| **F4-Q13 (D306)** | Quem mexe no financeiro: os perfis de sistema | **★(A)** Nada muda: o perfil "Financeiro" e o Master têm tudo (contas a pagar, a receber, contas correntes, plano de contas); o Gerente e o Encarregado não veem contas; o dono dá a permissão a quem quiser. Nenhuma permissão nova no catálogo: cancelar parcela usa `contas_*.excluir`, renegociar usa `contas_*.criar` e `contas_*.editar`, a importação das contas usa `contas_*.criar` do tipo de cada linha, e ligar a integração e o reprocessamento usam `configuracoes.editar` e `contas_receber.criar`. (B) Gerente e Encarregado veem e baixam contas a receber (a caderneta no escritório da loja). | Com (A), só o escritório vê o financeiro; o caixa continua recebendo a caderneta pelo F11 › R. | F4-B7 |
| **F4-Q14 (D307)** | As contas em aberto do Nuvem3 (principalmente a **caderneta** dos clientes) | **★(A)** Importação por planilha no ERP, num modelo do Genesis (cliente pelo CPF/CNPJ, documento, vencimento, valor, já pago), com ensaio numa cópia antes; os saldos descem aos caixas. (B) Lançamento à mão, conta por conta. | Com (A), o caixa já conhece o fiado de cada cliente no primeiro dia do crediário no Genesis. | F4-B11 |
| **F4-Q15 (D308)** | "Enviar cobrança" por e-mail na conta a receber | **★(A)** Fora da Fase 4: vai junto com o WhatsApp e o boleto (Fase 7); nesta fase sai o recibo impresso. (B) Já o e-mail (pelo template `email_cliente` e o envio de e-mail que já existe). | Com (A), a cobrança continua por telefone ou pessoalmente. | — |
| **F4-Q16 (D309)** | A baixa **menor que os juros** (o cliente paga só um pouco de uma parcela atrasada): os juros que ficaram sem pagar continuam devidos? A regra dos Padrões conta os juros "desde a última baixa válida", e uma baixa de R$ 0,01 apagaria os juros de meses (a revisão do F4-B2 achou). | **★(A)** Sim: o período dos juros só fecha com a baixa que **chega ao principal** (abate alguma coisa do saldo); a que fica toda nos juros e na multa não muda a data, e os juros que ela pagou saem do total do período (`resumoBaixas`: `inicioJuros` e `jurosPagosPeriodo`). Dispensar juros continua explícito: editar os juros no modal do ERP ou o desconto; no caixa, com `pdv.crediario.desconto_juros`. Sem chave (é a regra do cálculo). (B) Toda baixa fecha o período, como estava: os juros não pagos somem. | Com (A), receber R$ 0,01 hoje e o resto amanhã não tira os juros do cliente; com (B), tira, sem permissão nem desconto registrado. | F4-B2 (feito com (A)), F4-B8, F4-B25, F4-B26 |

### Padrões aplicados sem pergunta (registrar nos READMEs como "padrão até a confirmação do dono")

**Modelo e regras de dinheiro**
- **Um documento, três níveis** (ERP 14.1): a conta é o documento, a parcela é cada vencimento, a baixa é cada pagamento. As
  listagens mostram **uma linha por parcela**. `valor_liquido = valor + acréscimo − desconto` (coluna gerada) e
  `saldo = valor_liquido − Σ valor_abatido das baixas válidas`.
- **Atrasada é derivada**, nunca gravada: saldo > 0 e vencimento antes de hoje no fuso da loja da conta. Hoje
  `apps/api/src/comum/fuso.ts` só tem o fuso da empresa (`fusoDaEmpresa`, `hojeNaEmpresa`) e o `lojas.fuso_horario` é lido avulso
  (`finalizar-erp.ts`): o F4-B3 cria o `hojeNaLoja`/`diaNaLoja` (SQL e TS) e a conta sem loja usa o da empresa. As situações gravadas são as do MD: `em_aberto`, `parcial`, `quitada`, `renegociada`,
  `cancelada` (a `boleto_enviado` fica no CHECK para a Fase 7, sem uso). Estados que faltavam: Quitada → Em aberto (estorno da
  única baixa) e Parcial → Em aberto (estorno de todas).
- **Baixa:** `valor_abatido = valor_pago − juros − multa + desconto` (coluna gerada, MD 3.9.6); numa baixa parcial, juros e multa
  são pagos antes do principal (a mesma ordem do recebimento no caixa, PDV 16.13): os juros e a multa **gravados** são
  `min(sugerido, valor_pago + desconto)` (os juros primeiro e a multa com o resto; o F4-B2 trocou o `− desconto` que estava aqui
  pelo `+`, o limite do CHECK e do zod: com o `−`, a quitação com desconto maior que metade do saldo cortava os juros e abatia
  mais que o saldo), então o abatido nunca é negativo (`ck_baixas_financeiras_abatido`: `valor_abatido >= 0`
  na baixa normal, `<= 0` só no estorno) e o desconto fica limitado a `saldo + juros + multa`. A baixa de estorno tem os valores
  negativos e aponta `estorno_de_id`; nada é apagado.
- **Juros e multa** (`financeiro.juros_mes_pct`, `financeiro.multa_pct`): juros simples pró-rata dia sobre o **saldo do principal**
  da parcela, `saldo × juros_mes_pct / 100 / 30 × dias`, com os dias corridos **desde a maior data entre o vencimento e a última
  baixa válida da parcela que abateu principal** no fuso da loja (o pagamento parcial não volta a cobrar o período já pago), menos
  os juros já pagos no período pelas baixas que ficaram só nos juros e na multa (a baixa menor que os juros não encerra o período;
  F4-Q16 = D309, (A) decidida pelo dono em 31/12/2026); multa **uma vez por parcela**:
  `saldo × multa_pct / 100` quando há atraso, menos a multa já paga nas baixas válidas (zero quando já paga; volta com o estorno);
  arredondamento a centavo pela regra única (`dec` no shared, `Arredondamento` no PDV). A função é **uma só**, no shared, com vetores
  JSON que o PDV confere (paridade C#, como os preços), inclusive dois pagamentos parciais seguidos, o pagamento no dia do vencimento e
  o pagamento depois de um estorno. O regex de `financeiro.multa_pct` passa a aceitar no máximo 2,0000 (CDC;
  `^(0|1)(\.\d{1,4})?$|^2(\.0{1,4})?$`, F4-B6), e o valor gravado acima de 2 é corrigido por um passo de dados da 0036 (F4-B1b).
- **Classificação para a DRE da Fase 5** (D145): o movimento leva o plano da conta (o principal), e a baixa guarda juros, multa e
  desconto em colunas próprias. A regra fixa (função `classificacaoBaixa` no F4-B3, com teste) diz onde cada parte cai: juros e multa
  recebidos em `juros_recebidos`, pagos em `juros_pagos`; o desconto concedido no receber em `descontos_concedidos` (Despesas) e o
  obtido no pagar em `descontos_obtidos` (Receitas), subcontas novas do seed (F4-B4). A **taxa do cartão** fica na parcela: a parcela
  a receber da adquirente nasce com `valor` = o bruto e `desconto` = a taxa da parcela, então o `valor_liquido` é o líquido previsto e
  a DRE classifica esse desconto (origem `venda`, forma de cartão) como `taxas_cartao`; a diferença entre o líquido previsto e o que a
  adquirente pagou entra na baixa como desconto ou acréscimo.
- **Parcelas:** valores iguais em centavos, a sobra na **primeira** (como `parcelasMensaisVenda`); "mensal no mesmo dia" mantém o dia
  original e cai no último dia do mês que não o tem (31/01 → 28/02 → 31/03, o `somarMesesVenda` de hoje); a cobrança mensal com dia
  31 faz o mesmo. No caixa, a caderneta segue a PDV 16.8: o primeiro vencimento em `pdv.primeiro_vencimento_dias` e os seguintes a
  cada 30 dias (função própria no shared, com vetores). Limites: 1 a 120 parcelas no lançamento manual (ERP 14.2 fala em 2 a 120 para
  "múltiplas"; 1 é a parcela única), 1 a 60 no recebimento e na NF-e (ERP 13.3), até 120 duplicatas na NF-e (o parser já limita).
  A **taxa da adquirente** (`round(valor × taxa_pct / 100, 2)`, SYNC 10.2) e a **gorjeta** se repartem pelas parcelas do cartão pela
  mesma regra (centavos iguais, a sobra na primeira; `dividirEmParcelas` no F4-B2, com vetores), e a soma das partes bate sempre com o
  total.
- **Dinheiro** em `numeric(15,2)`, trafegando como string; nenhuma soma de dinheiro em `number` no ERP (a grade de parcelas usa o
  `dec`, como o `FormularioVenda`; o `RodapeGrade.total` e o `reais` local da NF-e só exibem).
- **Competência** = 1º dia do mês, padrão o mês do lançamento; nas contas automáticas, o mês do dia operacional (venda, sessão).
- **Origem** (lista completa, corrige a ERP 14.1): `manual`, `recebimento`, `nota_entrada`, `venda`, `sessao_caixa`,
  `fechamento_caixa` (quebra/sobra), `baixa_interna`, `estorno_venda` (o cancelamento de venda já consolidada na sessão, F4-B17),
  `devolucao`, `recebimento_crediario` (a conta a receber da adquirente no recebimento de crediário com cartão, F4-B25),
  `recorrencia`, `renegociacao`, `importacao`, `credito_cliente` (F4-Q10), `integracao`. Os filtros "Venda PDV" e "Venda ERP" saem
  do caixa da venda (caixa 0 = ERP). **Pessoa dispensada** (`ck_contas_financeiras_pessoa`) em `venda` (o cartão não tem pessoa),
  `sessao_caixa`, `fechamento_caixa`, `baixa_interna`, `estorno_venda`, `devolucao` (a devolução em dinheiro ao consumidor final e a
  conta a pagar à adquirente no estorno de cartão já pago; a adquirente é uma conta corrente, não uma pessoa: a conta leva a
  `conta_corrente_prevista_id` dela) e `recebimento_crediario`; nas outras, a pessoa é obrigatória.
- **Gorjeta:** o `valor_taxa_servico` do pagamento (dentro do `valor`) vai para o passivo `gorjetas_a_repassar`, fora da receita.
  Na Ice Beer é sempre zero (D4), então só o teste cobre.
- **Loja de treino** (`lojas.treino`, O10/D39): gera o financeiro como as outras (o roteiro da R7 roda o crediário nela, e o
  recebimento de crediário precisa das parcelas), na "Caixa – loja" dela e com o `loja_id` dela; as listagens de contas, os extratos
  que somam lojas, o Dashboard (F4-B12) e o resumo financeiro da pessoa **excluem a loja de treino por padrão** (`treino=excluir`,
  o mesmo filtro "Incluir loja de treino" das vendas, ERP 6), e o teste do mês (F4-B20) confere que ela não entra nos totais.
- **Venda com problema no financeiro nunca é recusada** (como a soma que não fecha hoje, `VENDA_INCONSISTENTE`): no push, o gerador
  roda num **savepoint** dentro da transação do evento; falta da conta corrente da forma, plano de contas inativo, valor ≤ 0 ou outra
  regra quebrada desfaz só o financeiro e abre o alerta `FINANCEIRO_PENDENTE` (venda ou documento e o motivo), e o retroativo (F4-B19)
  completa depois de corrigido o cadastro; só o erro de infraestrutura propaga. A baixa interna sem `custo_total` (nulo ou zero) não
  gera a despesa e abre o mesmo alerta. Na venda do ERP, onde há alguém na tela, o mesmo problema volta como 422 com o motivo antes de
  finalizar.
- **Estorno sem original:** a venda de antes de ligar a integração, cancelada depois, não tem conta para estornar: o gerador de estorno
  não faz nada (sem erro), e o retroativo gera a original e o estorno juntos.
- **O que a mão não desfaz:** o que a integração gerou (origens `venda`, `sessao_caixa`, `estorno_venda`, `fechamento_caixa`,
  `baixa_interna`, `devolucao`, `recebimento_crediario`, `importacao`) não se exclui, não se cancela e não tem a baixa automática
  estornada pelo ERP: desfaz-se pelo documento de origem (cancelar a venda, refazer a conferência, cancelar o recebimento no caixa). A
  parcela a prazo gerada pela venda (caderneta, funcionário, boleto) recebe e estorna **baixas manuais** normalmente, e a renegociação
  vale para ela; só a baixa que a própria integração gravou é travada (422 `ORIGEM_AUTOMATICA`).
- **Baixa interna misturada** (D233): a parte `consumo_interno` não entra na consolidação nem como receita; a venda entra como
  comum pelas outras formas e o alerta `BAIXA_INTERNA_MISTURADA` continua sendo o caminho do acerto.
- **Linha quente:** a "Caixa – loja" é atualizada na mesma transação do movimento (`saldo_atual = saldo_atual + x`). O push já
  serializa a empresa pela trava 7300001; a consolidação por sessão (F4-Q1 (A)) mantém poucas linhas por dia.

**Idempotência e reprocessamento**
- **Um gerador puro por documento** (venda, sessão, movimento de caixa, conferência, entrada): recebe o documento gravado e devolve
  o conjunto de lançamentos esperado; o handler online e o reprocessamento retroativo chamam o mesmo gerador, e a gravação é
  idempotente por **índices únicos** (MD não os tinha; F4-B1): conta por (`origem`, `origem_id`, `origem_item`), com
  `origem_item varchar(60) not null default ''` (num índice único o PostgreSQL trata cada NULL como diferente: com NULL a mesma origem
  sem item entraria duas vezes). Os valores: o pagamento da venda (`origem_item` = `pagamento_venda_id`); a sessão × forma × sequência
  da complementar; a venda da baixa interna (`''`); o cancelamento consolidado (`estorno_venda`, a venda × forma); a nota e o
  recebimento (`''`: **uma conta por documento**, uma parcela por duplicata); a quebra/sobra automática (`fechamento_caixa`, o
  `fechamento_id`, `automatica:<forma>`) e a da conferência (o `fechamento_id`, `conferencia:<conferido_em>`, porque refazer a
  conferência atualiza a mesma linha de `conferencias_caixa` e a conta anterior, estornada, continua viva). Movimento por
  (`origem`, `origem_id`, `natureza`), com o `origem_id` sempre o **documento que move o dinheiro** (a baixa, o `movimento_caixa`, a
  devolução, a troca, o `movimento_vale` do resgate), nunca a venda (duas devoluções da mesma venda não colidem); uma baixa de estorno
  por baixa (`estorno_de_id` único).
- **Chaves congeladas:** `financeiro.consolidar_vendas_quitadas` e `financeiro.lanca_quebra_automatica` ficam **imutáveis depois de
  ligada a integração** (422, como a própria `integracao_ligada`), para o retroativo e o "conferir" refazerem o mesmo.
- **Ordem das travas** igual à da Fase 3: terminal (`push:<id>`) → 7300001 (`fn_trava_versao`) → linhas (`for update`). Toda
  rotina do ERP que mexe em `saldos_credito_pessoas` ou `parcelas_credito_pessoas` (que descem) pega a 7300001 antes da trava da
  parcela. O crédito por pessoa (o recálculo, o consumo da reserva, a reserva online) se serializa pela linha da pessoa
  (`select … from pessoas where id = $1 for no key update`, que não dispara trigger nem gera versão): o push e o ERP fazem
  7300001 → pessoa; a rota da reserva só pega a pessoa e só grava `reservas_credito` (que não desce), então não há ciclo (F4-B23).
- **FK só onde o vínculo é da nuvem** (decisão 220): as colunas-gancho que a nuvem preenche (`pagamentos_venda.conta_financeira_id`,
  `movimentos_caixa.movimento_conta_corrente_id`, `conferencias_caixa.conta_financeira_id`, `recebimentos`/`notas_entrada`
  `.conta_financeira_id`, `parcelas_credito_pessoas.parcela_financeira_id`) ganham FK `not valid` na 0036 e o `validate constraint`
  na **preparação da migração seguinte** (a 0037 do F4-B21; a preparação roda antes da migração da tag e fora da transação dela,
  `executor.ts`, então a da própria 0036 ainda não veria a FK); os ids que vêm do PDV
  (`recebimentos_crediario.parcelas[].parcela_financeira_id`) ficam sem FK (P6).
- **Projeções de crédito:** `saldos_credito_pessoas` e `parcelas_credito_pessoas` são recalculadas **por pessoa** a partir das
  parcelas (nunca somadas às cegas), gravando só o que mudou (`is distinct from`; o `calculado_em` só muda junto com outra coluna),
  com o `recalcularRelevancia` e o toque da pessoa (`relevancia.ts` avisa que mudar a regra pede migração equivalente). O
  `saldos_credito_pessoas.limite` guarda o limite efetivo do último recálculo e é informativo: o caixa e a reserva calculam o limite
  na hora (`limite_compras ?? limite_credito_padrao`); mudar a chave padrão **não reescreve a base nem a relevância**.
- **Atraso e bloqueio derivados, sem coluna nova** (a tabela desce: coluna nova mudaria o `Esquema.g.cs` e o PDV instalado):
  `maior_atraso_dias` (o nome da coluna) e `parcelas_credito_pessoas.dias_atraso` valem **no `calculado_em`** e não são regravados
  todo dia (senão todo devedor ganharia versão nova todo dia e o pull cresceria sem motivo). O atraso de hoje é o da SYNC 14.1 item 5:
  `maior_atraso_dias + dias desde calculado_em` quando `saldo_vencido > 0` (o PDV calcula o da parcela pelo `vencimento`); o
  **bloqueio por atraso** é derivado na leitura, pela API e pelo PDV, como **atraso > `financeiro.dias_bloqueio_atraso`** ("há mais de
  N dias", PDV 16.8 item 4), e o `pessoas.bloqueada_credito` manual continua à parte. Mudar a `dias_bloqueio_atraso` não pede
  recálculo (a chave desce).
- **Relevância `crediario`** continua pelo limite **próprio** ou pelo saldo em aberto (`relevancia.ts`; minimização, MD 3.5.4): o
  `limite_credito_padrao` vale no caixa para o cliente que já desce por outro motivo (compra na loja, comodato, "Manter no PDV"); o
  cliente sem limite próprio e sem nada na loja não está no espelho e só compra fiado depois de marcado "Manter no PDV" ou de ganhar
  limite próprio. A senha dele segue a regra de hoje (`senhaClienteDesce` só atua em quem desce). O teste de pull do F4-B22 cobre os
  dois casos.
- **Pessoa que o caixa criou** e a nuvem ainda não conhece: o `venda.finalizada` com pagamento a prazo depende do `pessoa.criada` do
  mesmo terminal (SYNC 8.5, a ordem da outbox), e o gerador resolve o id pelo `pessoas_aliases` antes de criar a conta (a conta e a
  projeção ficam sempre na pessoa canônica). Na consulta e na reserva de crédito, o id que virou alias responde pela canônica, e o id
  desconhecido devolve 404 sem `detalhes`, que o caixa trata como "sem resposta" (a regra local, com o
  `pdv.limite_padrao_cliente_pdv`, D206).

**Crédito no caixa**
- **Rotas** dentro de `/sync/consultas/*` (corrige SYNC 14.1, MD 3.9.9 e o roadmap): `GET /sync/consultas/pessoas/:id/credito`,
  `POST …/credito/reservar` (`{venda_id, pagamento_venda_id, valor}`, como o MD 3.9.9, a SYNC 14.1 e a reserva de vale),
  `PUT …/credito/reservas/:pagamento_venda_id/em-uso` e `DELETE …/credito/reservas/:pagamento_venda_id`.
- **2 segundos e uma tentativa** na consulta e na reserva de crédito (SYNC 14.1), com a reserva idempotente pelo `X-Requisicao-Id`;
  a liberação e o em-uso usam a política do balcão (5 s × 3). Sem resposta, vale a regra local (risco aceito, SYNC 14.2).
- **Senha do cliente:** o caixa confere localmente (argon2, `VerificadorArgon2`); 5 erros seguidos dentro de 30 min bloqueiam a senha
  daquele cliente por 30 min naquele caixa (`bloqueios_senha_local`, tipo cliente); com a exigência ligada e o hash ainda não descido, o caixa **não
  manda a senha pela rede**: pede a liberação de quem tem `pdv.pagamento.exceder_limite_credito`.
- **Liberação e auditoria são duas listas** (como na Fase 3):
  - a **liberação** nova `limite_credito` (limite, atraso e senha sem hash) entra em `ACOES_LIBERACAO_VENDA` (F4-B21); o campo é
    texto livre no contrato e **nunca recusa** a venda (`eventos.ts`), então ela não precisa de portão: a lista só dá o rótulo e o
    caixa a grava junto com a venda a prazo, que já depende do recurso da R7;
  - as **ações de auditoria** novas do caixa (crédito liberado acima do limite, senha do cliente bloqueada, recebimento de crediário
    cancelado) entram no catálogo da API (F4-B21) e no `CatalogosNuvem.AcoesAuditoriaFase4` do PDV, presas ao recurso `CrediarioR7`
    (F4-B29), como o `AcoesAuditoriaFase3`: sem isso a API antiga as marcaria `AUDITORIA_ACAO_DESCONHECIDA`.
- **Crédito do funcionário para si mesmo:** "si mesmo" é o `usuarios.pessoa_id` do operador igual à pessoa da forma (o CPF do
  usuário não desce ao caixa); pede a liberação do supervisor (PDV 16.9).
- **Cliente criado no caixa** e ainda não confirmado pela nuvem: limite = `pdv.limite_padrao_cliente_pdv` (padrão 0 = sem fiado), D206.
- **Boleto no caixa:** exige CPF/CNPJ e o endereço completo da pessoa (`pessoas_enderecos` desce); o comprovante diz "Boletos serão
  emitidos pelo escritório" (o e-mail da pessoa não desce ao caixa; a emissão é da Fase 7).
- **Comprovantes** de crediário e de recebimento com **layout fixo** no caixa, em 2 vias, não fiscais (o caixa não monta o HTML dos
  templates, como na D294).
- **Fechamento cego** (D12): a forma a prazo sai do calculado e da contagem, como o `credito_cancelado`; o recebimento de crediário
  em dinheiro entra no dinheiro da gaveta (`recebimento_crediario_dinheiro`, PDV 20.4).

**Operação**
- **Tarefas diárias** no pg-boss, por empresa, com trava consultiva e lotes curtos (molde `ExpiracaoRelevancia`): o atraso do crédito
  às **04:43** de Brasília e as cobranças mensais indeterminadas às **04:51** (fora do horário das lojas e longe da expiração da
  relevância, 04:17); o cron do pg-boss é em **UTC** (`fila.ts`, `tz: 'UTC'`), então os agendamentos são `43 7 * * *` e `51 7 * * *`
  (Brasília não tem horário de verão). As duas filas entram em `FILAS`/`OPCOES_FILAS` e na Prontidão (`FILAS_DA_PLATAFORMA`,
  `apps/api/src/implantacao/prontidao.ts`); só a tarefa pedida pelo usuário (o reprocessamento, F4-B19) passa pelo
  `tarefas.registrarTipo`.
- **Merges:** liberados pelo dono para as Fases 4 e 5 (**D310**, 31/12/2026), nas condições da Fase 3 (D280, D286): cada PR vai
  para a `main` só depois da verificação local completa verde e da revisão de segurança do PR inteiro (D63), com `merge_method:
  "merge"`. Pela D286 (nenhuma loja usa o Genesis), os merges não esperam as 17h; o vigia implanta fora das 17h à meia-noite
  (D119); quando a primeira loja entrar, os PRs com migração voltam a ir depois das 17h.
- **Release do PDV:** uma só nesta fase, a **R7 = 0.18.0** (F4-B29). Pela D295, sem pre-release enquanto nenhuma loja usa o Genesis.

---

## O que a sessão não testa (D70) e como cobrir

**Só no Windows** (nem a sessão nem o Wine cobrem):
- impressora térmica real com os comprovantes de 2 vias (crediário e recebimento) e o corte entre as vias;
- o caixa instalado aberto com a fila cheia e a atualização 0.17.0 → 0.18.0 pelo instalador (AppMutex, permissões da pasta);
- a maquininha no recebimento de crediário com cartão;
- o desempenho no hardware do caixa com o espelho de crédito cheio.

**Como cobrir:**
- tudo o que é regra fica no Core e no shared, com vetores compartilhados (juros, multa, FIFO, parcelas) e testes na sessão;
- o ensaio do PDV desta árvore contra a API desta árvore (`ReleaseR7E2ETests`) e a matriz com as tags instaladas;
- a R7 traz o **roteiro manual numerado** (`docs/implantacao/roteiro-release-r7.md`), que o dono roda no caixa da loja Treino, com a
  tabela "coberto na sessão / no roteiro / não coberto" no corpo do PR;
- o `dotnet test` do PDV no Windows do dono antes do merge do PR da R7 (a CI Windows está parada pela D70);
- o **fechamento de um mês real** da Definição de pronto só se completa com a loja piloto usando o Genesis: a sessão entrega o teste
  automático com um mês simulado (F4-B20) e o roteiro do mês real (F4-B30), que o dono executa e registra.

---

## PRs

Cada PR termina com a revisão de segurança do PR inteiro (D63) e o `scripts/verificar-local.sh` completo verde (D70), com a tabela no
corpo. Merge só com a liberação do dono, dada para os PRs das Fases 4 e 5 pela **D310** (31/12/2026: sem perguntar a cada PR,
depois dessas duas condições, com `merge_method: "merge"`, nunca squash), e o merge entra em produção sozinho pelo vigia (D119),
fora das 17h à meia-noite de Brasília. O PR-37 sobe a `<Version>` do PDV (0.18.0): o merge dele publica o caixa novo pelo
workflow "PDV release" (D282), e o aviso ao dono diz isso antes. A API vai à produção **antes** da
release do PDV que a usa: os eventos novos ficam com `anunciada: false` até o bloco da release (F4-B29).

**Blocos divididos (revisão):** os blocos que não cabiam num commit verificado foram partidos em duas metades, cada uma com o seu
commit e a sua verificação (o padrão `F3-B52b` da Fase 3): **F4-B1/B1b** (tabelas e índices | triggers, liberação dos ganchos, FKs,
passo de dados e diagnóstico), **F4-B15/B15b** (gerador puro e vetores | handler, venda do ERP, trava das marcas e a chave),
**F4-B19/B19b** (gerar | conferir e comparação), **F4-B23/B23b** (consulta, reservar, em-uso e liberar | consumo, heartbeat e
expiração), **F4-B25/B25b** (recebimento | cancelamento e o calculado do fechamento), **F4-B27/B27b** (Core, Data e Sync | App:
diálogo e comprovante) e **F4-B28/B28b** (fluxo, tabelas locais e apuração | cancelamento e recibo). O F4-B3, o F4-B7, o F4-B16 e o
F4-B17 ficam inteiros, mas se partem do mesmo jeito se a primeira rodada de revisão passar de um commit.

| PR | Blocos | Conteúdo | Release do PDV |
|---|---|---|---|
| **PR-31 "Base do financeiro"** | F4-B1..B3 | Esquema (migração 0036), regras puras com vetores, núcleo de lançamentos e baixas na API | — |
| **PR-32 "Plano de contas, contas correntes e Configurações › Financeiro"** | F4-B4..B6 | Árvore do plano de contas, contas correntes com extrato, lançamento e transferência, bancos, "Caixa – loja" em todas as lojas, aba Financeiro e templates de recibo | — |
| **PR-33 "Contas a pagar e a receber"** | F4-B7..B11 | API e telas das contas, baixa parcial, em lote, juros, multa, desconto e estorno, recibo, cobranças mensais com a tarefa diária, importação das contas em aberto | — |
| **PR-34 "Pessoas, Dashboard e entradas com financeiro"** | F4-B12..B14 | Abas Vendas e Financeiro e Total, cards do Dashboard, "Gerar financeiro" no recebimento e na NF-e (duplicatas) | — |
| **PR-35 "Integração automática das vendas e do caixa"** | F4-B15..B20 | Gerador da venda (D8, taxa, D236), consolidação por sessão, sangria e reforço, cancelamentos e devoluções com estorno, quebra/sobra, reprocessamento retroativo com comparação automática, teste do mês | — (só a nuvem; o PDV instalado não muda) |
| **PR-36 "Crédito na nuvem"** | F4-B21..B25 | Esquema e contratos do crédito no caixa, projeção e tarefa de atraso, consulta e reserva online, reconciliação `LIMITE_CREDITO_EXCEDIDO`, limite que bloqueia no ERP, handlers do recebimento de crediário (não anunciados) | — (API primeiro) |
| **PR-37 "Crediário no caixa" + release R7** | F4-B26..B29 | Base local do crédito, pagamento a prazo (caderneta, funcionário, boleto) com a reserva e a D9, recebimento de crediário e cancelamento, anúncio e ensaio; **PDV 0.18.0** | **R7 = 0.18.0** |
| **PR-38 "Fechamento da Fase 4"** | F4-B30 | Roteiro do mês real, textos do ERP, checklist do que ligar, documentos | — |

**Por que esta ordem:**
- O PR-31 tira do caminho o esquema e as regras de dinheiro: todos os PRs seguintes gravam pelo mesmo núcleo, e o esquema entra antes
  dos blocos que o usam (como o F3-B1 na Fase 3).
- O PR-32 entrega o que o dono precisa cadastrar **antes** de ligar qualquer integração: plano de contas, contas correntes, conta de
  destino da sangria e as contas das formas.
- O PR-33 e o PR-34 deixam o financeiro **manual** completo e útil sozinho (o escritório já lança e baixa contas), sem depender do
  caixa nem da integração.
- O PR-35 liga a integração automática só na nuvem: o PDV instalado não muda, e a chave `financeiro.integracao_ligada` (F4-Q6) deixa o
  dono escolher a hora. O reprocessamento retroativo e a comparação automática fecham o PR, porque usam os geradores dos blocos
  anteriores.
- O PR-36 põe o crédito na nuvem antes do caixa (a reserva e os handlers do recebimento existem antes de qualquer caixa usá-los), e o
  PR-37 é o único que muda o PDV, com uma release só.

---

## Blocos

### PR-31 – Base do financeiro

**Numeração e branch:** migração de empresa a partir da **0036** (conferir o journal); decisões técnicas a partir da 304 (API), 138
(ERP) e 152 (PDV). **Primeiro passo:** `pdv-v0.17.0` em `apps/api/test/e2e-pdv/tags-compatibilidade.txt`, se a tag já existir
(senão, no primeiro PR depois dela; nunca listada antes).
**No dia do merge** (o vigia implanta sozinho, D119): só tabelas e colunas novas, FKs `not valid` e o passo da multa; o PDV instalado
não vê nada (nenhuma tabela nova desce) e nenhuma tela muda. Ordem: F4-B1 → F4-B1b → F4-B2 → F4-B3.

#### F4-B1 – Esquema do financeiro: tabelas e índices (MD 3.9.3 a 3.9.7; ERP 14.1, 14.4, 14.7)
- **Tamanho:** M/G · **Rigor:** completo (migração de banco, dinheiro)
- **Objetivo:** as tabelas do financeiro da nuvem, com as chaves de idempotência que o MD não tinha.
- **Entregas:**
  - **Drizzle** em `apps/api/src/database/empresa/schema/financeiro.ts` (ou um `financeiro-lancamentos.ts` novo, exportado no índice do
    schema): `movimentos_conta_corrente`, `contas_financeiras`, `parcelas_financeiras`, `baixas_financeiras`, `cobrancas_recorrentes`,
    com as colunas do MD e mais:
    - **larguras:** `contas_financeiras.origem`, `baixas_financeiras.origem` e `movimentos_conta_corrente.origem` em `varchar(20)` (o MD
      tem `varchar(15)` e `varchar(12)`, onde não cabem `fechamento_caixa` nem `crediario_caixa`, nem `recebimento_crediario`);
    - `contas_financeiras.origem_item varchar(60) not null default ''` (Padrões: sem NULL na chave) e
      `uq_contas_financeiras_origem (origem, origem_id, origem_item) where excluido_em is null`; o CHECK de `origem` com a lista
      completa (Padrões); `ck_contas_financeiras_competencia`; `ck_contas_financeiras_pessoa` com as exceções dos Padrões (`venda`,
      `sessao_caixa`, `fechamento_caixa`, `baixa_interna`, `estorno_venda`, `devolucao`, `recebimento_crediario`);
    - o **snapshot** da forma na conta (F4-Q5): `conta_corrente_prevista_id`, `plano_contas_id`, `taxa_pct` e `dias_recebimento`
      gravados quando a conta nasce (o pagamento da venda só guarda `taxa_pct` e `parcelas`; o resto é lido da forma na hora e fica na
      conta);
    - `parcelas_financeiras.valor_liquido` e `baixas_financeiras.valor_abatido` como **colunas geradas** (fora dos `INSERT` e isentas
      no `fn_versao_local`, como a `diferenca` dos fechamentos); `ck_parcelas_financeiras_valores` (desconto ≤ valor + acréscimo),
      `ck_parcelas_financeiras_situacao`, `ck_parcelas_financeiras_numero`; `uq_parcelas_financeiras_conta_numero`;
      `ix_parcelas_financeiras_vencimento_situacao`, `_forma_pagamento_id`, `_data_pagamento`, `_pagamento_venda_id`;
    - `baixas_financeiras.origem` com `manual`, `lote`, `venda`, `fechamento`, `crediario_caixa`, `compensacao`, `importacao`;
      `ck_baixas_financeiras_abatido` (`valor_abatido >= 0` fora do estorno, `<= 0` no estorno; Padrões);
      `uq_baixas_financeiras_estorno (estorno_de_id) where estorno_de_id is not null`;
    - `movimentos_conta_corrente.origem` com `baixa`, `manual`, `transferencia`, `sangria`, `reforco`, `abertura`, `estorno`,
      `devolucao`; `uq_movimentos_conta_corrente_origem (origem, origem_id, natureza)` para os automáticos, com o `origem_id` do
      documento que move o dinheiro (Padrões); `transferencia_par_id`, `estorno_de_id`, `conciliado` (falso);
    - `cobrancas_recorrentes` com `tipo` (pagar/receber, para o "Repetir mensalmente" do pagar), os CHECKs de `valor > 0`,
      `dia_vencimento between 1 and 31` e `ck_cobrancas_recorrentes_termino`, e `ix_cobrancas_recorrentes_status`;
    - `seq_codigo_contas_financeiras`;
  - **colunas novas da nota** (achado da revisão: a grade de parcelas da nota não tinha onde ficar antes do Movimentar):
    `notas_entrada.financeiro_forma_pagamento_id uuid` e `notas_entrada.financeiro_parcelas jsonb`, iguais às do recebimento
    (`schema/entradas.ts`); as `notas_entrada_duplicatas` continuam a cópia imutável do `cobr/dup` (o trigger delas já diz "a Fase 4
    edita as parcelas na conta a pagar, não aqui"), e a grade editável (vencimento que falta, código de barras) vive no
    `financeiro_parcelas` da nota;
  - `Esquema.g.cs` regerado (as tabelas novas não descem e as colunas da nota não descem; `pnpm --filter api verificar:esquema-pdv`
    confirma que nada mudou para o PDV).
- **Arquivos:** `apps/api/src/database/empresa/schema/{financeiro.ts,entradas.ts,index.ts}`, `apps/api/drizzle/empresa/0036_*.sql`
  (gerada com drizzle-kit), `apps/api/src/database/empresa/versionamento.ts`.
- **Migrações:** empresa `0036` (provisória), com o F4-B1b.
- **Testes:** integração nos PostgreSQL 16 e 18: cada CHECK e cada índice único, inclusive **a mesma origem sem item gravada duas
  vezes** (23505), o do estorno e a gravação de **cada valor** do CHECK de `origem` nas três tabelas (a largura); colunas geradas fora do
  `INSERT`; o abatido negativo recusado; a pessoa dispensada só nas origens da lista.
- **Pronto:** as tabelas e os índices aplicados nos dois Postgres.
- **Depende de:** nada da fase.
- **Feito (30/12/2026, PR-31, com o F4-B1b na migração `0036_fase4_financeiro`; README da API › decisão 304; MD 3.8.2 e
  3.9.3 a 3.9.7; o snapshot no padrão (A) da F4-Q5, D298, respondida pelo dono em 31/12/2026).** O arquivo é o `schema/financeiro-lancamentos.ts`. Desvios: a
  `contas_financeiras.origem` ficou em `varchar(30)` (o `recebimento_crediario` tem 21 caracteres e não cabia nos 20); o
  `ck_cobrancas_recorrentes_termino` ganhou o `termino_meses is not null` (o do MD aceitava o N nulo, porque um CHECK
  nulo passa); o MD perdeu o `taxa_valor` e o `valor_liquido_previsto` da parcela (a taxa fica no `desconto`, o líquido
  previsto é o `valor_liquido`) e ganhou a `observacao`; a `conta_corrente_id` da baixa é nula na baixa sem dinheiro
  (`ck_baixas_financeiras_conta`); os únicos do par da transferência, do movimento da baixa e do estorno do movimento.
  O `Esquema.g.cs` não mudou.

#### F4-B1b – Esquema do financeiro: triggers, ganchos, FKs, passo de dados e diagnóstico
- **Tamanho:** M · **Rigor:** completo (migração de banco)
- **Entregas** (na mesma 0036 e na preparação):
  - **triggers:** versão (`fn_versao_local`: nada disso desce), auditoria, imutabilidade de `movimentos_conta_corrente` (só
    `conciliado`) e de `baixas_financeiras` (só as três colunas de estorno), e a edição da parcela só `em_aberto` e sem baixa (o valor só
    nas origens lançadas pela mão, `manual`, `recorrencia` e `renegociacao`, para o "Alterar valor" do F4-B10 não precisar de migração;
    README da API › decisão 306);
  - **liberação dos ganchos:** os triggers `tg_movimentos_caixa_imutavel`, `tg_recebimentos_imutavel` e `tg_notas_entrada_imutavel`
    passam a liberar `movimento_conta_corrente_id`, `conta_financeira_id` e (recebimento e nota) `gerar_financeiro` e os
    `financeiro_*` (inclusive as duas colunas novas da nota), como a 0035 fez com o `tg_vendas_imutavel`;
  - **FKs `not valid`** nas colunas-gancho da nuvem (Padrões), criadas na 0036; o `validate constraint` vai na **preparação da 0037**
    (F4-B21; a preparação roda antes da migração da tag e fora da transação dela, então a da 0036 ainda não veria a FK), idempotente
    (validar uma FK já válida não faz nada), para não travar `pagamentos_venda` e `movimentos_caixa`;
  - **passo de dados** na 0036: o `financeiro.multa_pct` gravado acima de 2 vira 2 (empresa e lojas), relatado na
    `auditoria_plataforma` (F4-B6 troca o regex);
  - **diagnóstico só de leitura** na preparação da 0036 (molde da `0029_fase3_vales_trocas`, decisão 220; só lê tabelas que já
    existem), relatado na `auditoria_plataforma`: formas com `a_prazo`, `credito_funcionario` ou `e_boleto` em tipo que não é o deles
    (o caixa instalado trata `outros`, `dinheiro` e os cartões como forma direta, `RegrasFormaPagamento.Fluxo`: venda a prazo sem
    pessoa nem parcela), lojas sem "Caixa – loja", formas de dinheiro com outra conta.
- **Arquivos:** `apps/api/drizzle/empresa/0036_*.sql` (o SQL dos triggers e do passo de dados), `apps/api/src/database/empresa/schema/{caixa.ts,entradas.ts,pessoas.ts,vendas.ts}`
  (as FKs), `apps/api/src/database/migracoes/preparacoes-empresa.ts`.
- **Migrações:** empresa `0036` (provisória), junto com o F4-B1.
- **Testes:** integração nos PostgreSQL 16 e 18: imutabilidade (o `UPDATE` recusado com `DOCUMENTO_IMUTAVEL` e o liberado aceito) nas
  tabelas novas e nos três triggers alterados; FK `not valid` numa base com dados das Fases 1 a 3 e o `validate` pela preparação da tag
  seguinte (no teste, a função de preparação chamada depois da 0036); a preparação idempotente (rodar duas vezes); o passo da multa
  com 2,5 gravado; o diagnóstico com uma forma `outros` forjada com `a_prazo`; a migração aplicada numa base restaurada da Fase 3 (o
  ensaio do `verificar-local.sh`); a matriz de compatibilidade inteira.
- **Pronto:** a 0036 aplicada nos dois Postgres e no ensaio de migração, sem mudar nada do que o PDV recebe.
- **Depende de:** F4-B1.
- **Feito (30/12/2026, PR-31; README da API › decisões 305 a 307; a D296 no padrão (A), respondida pelo dono em 31/12/2026).**
  Desvios: o `tg_notas_entrada_xml_imutavel` (0024) também libera os ganchos (sem ele as duas colunas novas da nota
  seriam recusadas na nota importada); "auditoria" ficou nas FKs de autoria (não há trigger de auditoria no banco: ela é
  da aplicação); o `validarFksGanchosFinanceiro` está pronto e testado em `preparacoes-empresa.ts`, mas só é registrado na
  chave da 0037 pelo F4-B21; sem índice nas colunas-gancho. A matriz de compatibilidade e o ensaio da base restaurada são
  da verificação local completa antes do PR (a tag `pdv-v0.17.0` ainda não existia; entrou em
  `tags-compatibilidade.txt` no PR-31 em 31/12/2026, depois do release publicado às 20h34 BRT de 30/12).

#### F4-B2 – Regras puras do financeiro no shared, com vetores (ERP 14.2, 14.4, 14.5; PDV 16.8, 16.13)
- **Tamanho:** M · **Rigor:** completo (dinheiro e arredondamento)
- **Entregas:** em `packages/shared/src/financeiro/` (novo), todas com `dec` e sem `number` para valor:
  - `dividirParcelas(total, n, primeiroVencimento, intervalo)` (mensal no mesmo dia, a cada N dias, quinzenal), com a sobra na primeira e
    o fim de mês de `somarMesesVenda` (reaproveitado de `vendas.ts`, não duplicado); `parcelasCrediarioCaixa(dia, valor, n,
    primeiroVencimentoDias)` da PDV 16.8 (30 em 30 dias);
  - `dividirEmParcelas(total, n)` (centavos iguais, a sobra na primeira), usado pelas parcelas, pela **taxa da adquirente** e pela
    **gorjeta** de cada parcela do cartão (Padrões), com a propriedade "a soma das partes é o total";
  - `situacaoParcela(parcela, hojeNaLoja)` com a Atrasada derivada; `saldoParcela`;
  - `jurosMulta(saldoPrincipal, vencimento, ultimaBaixa, multaJaPaga, dataPagamento, jurosMesPct, multaPct)` (Padrões: os juros desde a
    maior data entre o vencimento e a última baixa válida; a multa uma vez por parcela) e `limitarJurosMulta(sugerido, valorPago,
    desconto)` (o abatido nunca negativo); feito com um objeto de entrada e o período dos juros da F4-Q16 (veja o "Feito");
  - `atrasoCredito(maiorAtrasoDias, saldoVencido, calculadoEm, hoje)` e `bloqueadoPorAtraso(atraso, diasBloqueio)` (atraso > N; SYNC
    14.1 item 5; Padrões);
  - `alocarRecebimento(parcelas, valor | selecionadas, hoje, chaves)`: em FIFO pelo valor **ou** pelas parcelas que o operador
    selecionou (PDV 16.13 item 3, na ordem escolhida), juros e multa antes do principal, com a recusa do valor acima do devido e o
    resultado no formato do `parcelas jsonb` do recebimento (`{parcela_financeira_id, valor_principal, juros, multa}`);
  - `lerCodigoPagamento(texto)`: linha digitável de 47 dígitos (DV por campo e geral; banco, valor e vencimento pelo fator, **com o
    reinício do fator em 22/02/2025**), código de barras de 44 dígitos (conversão para a linha), arrecadação de 48 dígitos (começa com
    8; módulo 10 ou 11 pelo identificador; valor) e PIX copia e cola (EMV: CRC16, chave ou URL, beneficiário, cidade, valor, txid);
  - zod dos contratos que os blocos seguintes usam (conta, parcela, baixa, lote, estorno), com dinheiro em string;
  - **vetores JSON** em `packages/shared/testes/financeiro/` (juros e multa, inclusive dois pagamentos parciais seguidos, o pagamento no
    dia do vencimento e o pagamento depois de estorno; o abatido limitado; FIFO e seleção; parcelas da caderneta; a divisão da taxa e da
    gorjeta; o atraso estimado e o bloqueio no limite exato), lidos pelo vitest e pelos testes do PDV no F4-B26 (o padrão dos vetores de
    preço do F3-B17).
- **Arquivos:** `packages/shared/src/financeiro/*.ts`, `packages/shared/src/index.ts`, `packages/shared/testes/financeiro/*.json`.
- **Migrações:** nenhuma.
- **Testes:** vitest com os vetores; propriedades (a soma das parcelas, das taxas e das gorjetas é sempre o total; o FIFO nunca deixa
  saldo negativo; juros zero no dia do vencimento; a multa nunca cobrada duas vezes na mesma parcela; o abatido nunca negativo); códigos de barras e PIX válidos e com um dígito trocado (boletos e PIX inventados, nunca reais); o reinício do fator
  (um vencimento antes e um depois de 22/02/2025).
- **Pronto:** as regras usadas pela API, pelo ERP e (pelos vetores) pelo PDV, sem nenhuma conta de dinheiro fora delas.
- **Depende de:** nada.
- **Feito (31/12/2026, PR-31; README da API › decisões 308 e 309).** Desvios e acréscimos: as listas dos CHECKs do
  financeiro mudaram para `financeiro/contratos.ts` e o esquema Drizzle as importa (o `drizzle-kit generate` sem diferença),
  para o CHECK e o zod não divergirem (por isso o bloco toca `financeiro-lancamentos.ts` e o import do
  `migracao-financeiro.test.ts`); o `lerCodigoPagamento(texto, hoje?)` ganhou o dia de referência, que escolhe o ciclo do
  fator mais perto dele; a mais: `taxaAdquirente`, `resumoBaixas` (o saldo, a contagem, o início dos juros, os juros pagos no
  período e a multa paga, só das baixas válidas), `situacaoPelasBaixas` (a situação gravada depois da baixa e do estorno; a
  baixa só de juros e multa deixa Parcial), `maximoValorPago`, `atrasoParcela`, `valorAbatido` e os rótulos das situações. O
  quinzenal é de 15 em 15 dias; no `limitarJurosMulta`, os juros vêm antes da multa, até `valor_pago + desconto` (Padrões ›
  Baixa, corrigido). Da revisão: o `jurosMulta` recebe um objeto (`inicioJuros`, `jurosPagosPeriodo`, `multaJaPaga`), e a baixa
  menor que os juros **não** encerra o período (os juros não pagos continuam devidos, como a multa; F4-Q16 = D309, (A) decidida pelo dono);
  o `alocarRecebimento` exige os três por parcela, que o espelho do caixa ainda não tem (pendência do F4-B21/B22). O
  `parcelasMensaisVenda` das vendas continua com a sua conta de centavos (um ciclo de módulos), conferida igual ao
  `dividirEmParcelas` por teste. Os vetores ficam prontos para o F4-B26 (o `.csproj` do PDV ainda não os liga).

#### F4-B3 – Núcleo de lançamentos e baixas na API (ERP 14.4, 14.7; MD 3.9.3 a 3.9.6, 3.5.3, 3.5.5)
- **Tamanho:** G · **Rigor:** completo (dinheiro, grava e estorna documento)
- **Objetivo:** um lugar só que grava conta, parcelas, baixas, estornos e movimentos e mantém as projeções, usado pelas telas e pela
  integração.
- **Entregas:** módulo novo `apps/api/src/financeiro/` com funções que recebem a transação (`DbEmpresa`):
  - `criarConta(tx, dados)` (conta + parcelas, código da sequência, idempotente pela chave de origem: a mesma chave devolve a conta que já
    existe se o conteúdo bate, senão recusa com `FINANCEIRO_DIVERGENTE`);
  - `baixarParcela(tx, parcela, baixa)` com `for update` na parcela (duas baixas ao mesmo tempo não deixam o saldo negativo), a
    situação recalculada, o movimento na conta corrente (saída no pagar, entrada no receber) e o `saldo_atual` da conta;
  - `estornarBaixa(tx, baixa, motivo)` (baixa de estorno negativa com `estorno_de_id`, movimento inverso, situação de volta);
  - `cancelarParcela`, `cancelarConta` (só sem baixa válida), `lancarMovimento` e `transferir` (dois movimentos ligados por
    `transferencia_par_id`);
  - `recalcularCreditoPessoa(tx, pessoaId)`: refaz `saldos_credito_pessoas` (limite efetivo, saldo aberto, vencido, `maior_atraso_dias`
    no momento, parcelas abertas e o `calculado_em`, este só quando outra coluna muda) e `parcelas_credito_pessoas` (exclusão lógica da
    quitada e da cancelada) a partir das parcelas a receber das formas a prazo, crédito de funcionário e boleto; grava só o que mudou;
    chama o `recalcularRelevancia` e o toque (`apps/api/src/sync/toque.ts`, `pessoas/relevancia.ts`); exige a 7300001 já tomada
    (assertiva no código) e trava a linha da pessoa (`for no key update`, Padrões) antes de ler as parcelas;
  - `saldoContaCorrente` com a regra `saldo_inicial + Σ movimentos com data ≥ data_saldo`, e o recálculo quando a `data_saldo` muda;
  - `classificacaoBaixa(baixa, conta)` (Padrões: principal no plano da conta; juros e multa em `juros_recebidos`/`juros_pagos`; desconto
    em `descontos_concedidos`/`descontos_obtidos`; o desconto da parcela do cartão em `taxas_cartao`), a regra que a DRE da Fase 5 lê;
  - o fuso da loja: `hojeNaLoja`/`diaNaLoja` em `apps/api/src/comum/fuso.ts` (SQL e TS, ao lado do `hojeNaEmpresa`), usado pela
    Atrasada, pelo vencimento, pela data da baixa e pelo atraso; a conta sem loja usa o fuso da empresa;
  - as travas do que a integração gerou (Padrões, "O que a mão não desfaz"): o núcleo recusa com 422 `ORIGEM_AUTOMATICA` a exclusão, o
    cancelamento e o estorno manual da baixa automática, e só o gerador da origem (com a marca interna) passa;
  - auditoria (`criar`, `editar`, `cancelar`, `estornar`) e as ações novas no catálogo (`baixar`, `transferir`) em
    `packages/shared/src/enums.ts` (`ACOES_AUDITORIA_SO_SERVIDOR`, porque o caixa não as grava).
- **Arquivos:** `apps/api/src/financeiro/{lancamentos,baixas,contas-correntes,credito-pessoas,classificacao}.ts`,
  `apps/api/src/comum/fuso.ts`, `packages/shared/src/enums.ts`, `packages/shared/src/auditoria.ts` (rótulos).
- **Migrações:** nenhuma.
- **Testes:** integração: baixa parcial, total, com juros, multa e desconto (o `valor_abatido`), estorno e a situação de volta (Quitada →
  Parcial → Em aberto); duas baixas simultâneas da mesma parcela (uma espera, a segunda vê o saldo novo); idempotência da chave de origem
  (mesma conta duas vezes; conteúdo diferente recusado); transferência e o saldo das duas contas; `data_saldo` alterada; o
  `recalcularCreditoPessoa` gravando só o que mudou (a versão não sobe sem mudança, nem no dia seguinte só pelo atraso) e tocando a
  pessoa que passa a ter saldo; a relevância `crediario` ligada pelo saldo; a baixa parcial com o valor pago menor que juros + multa
  (abatido zero, não negativo); o `classificacaoBaixa` de cada caso; o `hojeNaLoja` virando o dia numa loja de outro fuso; a exclusão, o
  cancelamento e o estorno manual de origem automática recusados.
- **Pronto:** o núcleo usado por um teste ponta a ponta "lança, baixa, estorna" sem nenhuma tela.
- **Depende de:** F4-B1b, F4-B2.
- **Feito (31/12/2026, PR-31; README da API › decisão 310).** Desvios e acréscimos: a marca interna é o símbolo
  `INTEGRACAO_FINANCEIRA` nas dependências do gerador; as listas `ORIGENS_CONTA_INTEGRACAO`, `ORIGENS_CONTA_EXCLUIVEL` e
  `ORIGENS_BAIXA_INTEGRACAO` entraram no shared (`contratos.ts`); a exclusão pelo ERP é só da conta manual e da recorrência (a
  das origens do ERP com documento recusa com `ORIGEM_COM_DOCUMENTO`, além do `ORIGEM_AUTOMATICA` da integração); a ação
  `excluir` (que já existia) entra na auditoria, e o que o gerador grava com a marca não é auditado pelo núcleo (o documento de
  origem é); `sugestaoBaixa` (a sugestão do modal do F4-B8) e `classificacaoDescontoParcela` (a taxa do cartão, pelo
  `tipo_forma` da forma da parcela) a mais; as entidades `contas_financeiras` e `movimentos_conta_corrente` no filtro da
  Auditoria; o catálogo do PDV (`CatalogosNuvem.AcoesAuditoria`) ganhou `baixar` e `transferir`, sem versão nova. Da
  revisão: no pagar, juros e multa ausentes valem zero na baixa e na `sugestaoBaixa` (as chaves são do receber, ERP 14.4); o
  inverso do estorno de uma baixa anterior à data do saldo da conta corrente leva a data do original (fica fora do saldo como
  ele); a sangria, o reforço, a abertura e a devolução do gerador não são auditados pelo núcleo; o cancelamento confere a versão
  lida pela tela sob a trava (`cancelarParcela` e `cancelarConta` com `versao`); a data não futura do lançamento e da
  transferência conta no fuso da loja da conta corrente (a de origem na transferência); e o `maior_atraso_dias` do crédito conta
  os dias das parcelas vencidas no fuso da empresa, o mesmo da estimativa pelo `calculado_em` (com o atraso no fuso de cada loja,
  a hora entre as duas meias-noites regravaria a linha só pelo atraso). Sem rota e sem migração (as rotas são do F4-B7 e do
  F4-B8). Testes: `financeiro-nucleo.test.ts` e `classificacao.spec.ts`.

### PR-32 – Plano de contas, contas correntes e Configurações › Financeiro

**No dia do merge:** o menu mostra Plano de contas e Contas correntes prontos; o PDV instalado não muda. O seed acrescenta as subcontas
novas (Padrões) só onde a `chave_sistema` não existe. Ordem: F4-B4 → F4-B5 → F4-B6.

#### F4-B4 – Plano de contas em árvore (ERP 14.8; MD 3.9.1)
- **Tamanho:** M · **Rigor:** enxuto (tela com regras já no banco), com os testes de integração das regras de exclusão
- **Entregas:**
  - **API** `GET/POST/PUT/DELETE /planos-contas` (`plano_contas.ver` e `plano_contas.editar`): raízes fixas (Receitas, Despesas, Valores
    a repassar), `tipo` herdado da raiz, `natureza` sintética/analítica, o código gerado pela posição e editável dentro do prefixo do pai,
    o nome único entre irmãos (o `uq_planos_contas_nome_irmaos` já existe), as lojas (`planos_contas_lojas`), inativar; **mover** só
    dentro da mesma raiz e **sem mudar o código** de conta com lançamento (o código só se recalcula nas contas sem lançamento; a tela
    avisa); a conta com lançamento (ou usada numa forma de pagamento) não se exclui, só se inativa; a analítica com lançamento não vira
    sintética nem recebe filhas; a `chave_sistema` não se exclui nem muda de raiz;
  - **seed** (pós-migração idempotente, `aplicarSeedEmpresa`): as subcontas novas `devolucoes_vendas` (Receitas, F4-Q9),
    `creditos_clientes` (Valores a repassar, F4-Q10), `descontos_concedidos` (Despesas) e `descontos_obtidos` (Receitas) (a
    classificação da baixa, Padrões), só se a chave não existe;
  - **ERP:** componente de árvore extraído da de Categorias (`paginas/categorias/Categorias.tsx` e `soltura.ts`) para
    `componentes/arvore/`, com arrastar e soltar, recuo, expandir, menu de contexto (Adicionar subconta, Editar, Inativar, Excluir) e o
    painel lateral; as Categorias passam a usá-lo (sem mudar o comportamento); seletor de lojas que filtra a árvore; `pronto: true` no
    menu; entrada em `FORMULARIOS_AUDITORIA` (`paginas/auditoria/entidades.ts`).
- **Arquivos:** `apps/api/src/financeiro/planos-contas.controller.ts`, `apps/api/src/database/seed/dados/tabelas-md.ts`,
  `packages/shared/src/financeiro/planos-contas.ts`, `apps/erp-web/src/componentes/arvore/`, `apps/erp-web/src/paginas/financeiro/PlanoContas.tsx`,
  `apps/erp-web/src/paginas/categorias/Categorias.tsx`, `apps/erp-web/src/menu.ts`, `rotas.tsx`.
- **Migrações:** nenhuma (o seed entra pela pós-migração).
- **Testes:** integração das regras (excluir conta usada numa forma, mover entre raízes, código recalculado só sem lançamento, nome igual
  entre irmãos com 409); vitest da árvore (as Categorias continuam passando) e da tela.
- **Pronto:** o dono cria "Despesas › Fixas › Contador" e restringe a uma loja; a conta usada pela forma "Avarias" não se exclui.
- **Depende de:** F4-B1, F4-B3.
- **Feito (31/12/2026, PR-32; README da API › decisão 311, do ERP › decisão 138).** Desvios e acréscimos: as rotas
  `POST /planos-contas/:id/mover` e `POST /planos-contas/reordenar` (o arrastar e soltar, como nas Categorias); a conta de sistema
  também **não se inativa** nem muda de natureza (inativá-la pararia a integração que depende dela); a profundidade máxima de 5
  níveis; o código do seed ocupado vira o próximo livre, o nome ocupado ganha "(padrão)" e a irmã de mesmo nome sem chave é adotada;
  "usada numa forma" vale também para recebimento, nota de entrada e cobrança recorrente; o mover leva o prefixo novo às subcontas
  sem lançamento. Sem migração; o plano não desce ao PDV.

#### F4-B5 – Contas correntes, extrato, lançamento manual e transferência (ERP 14.7; MD 3.9.2, 3.9.3)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:**
  - **API** `/contas-correntes` (CRUD com `contas_correntes.*`), `GET /contas-correntes/:id/extrato?inicio&fim` (com o saldo anterior e os
    movimentos antes da `data_saldo` marcados), `POST /contas-correntes/:id/lancamentos` (`contas_correntes.lancar`, crédito ou débito com
    plano analítico, descrição, data não futura e valor), `POST /contas-correntes/transferencias`; descrição única (já há o índice);
    excluir só sem movimento; inativar com saldo diferente de zero pede confirmação; a conta de `chave_sistema` não se exclui;
  - **"Caixa – loja" em todas as lojas** (F4-Q3): a pós-migração cria a conta `caixa_loja:<loja_id>` da loja que não a tem (a loja criada
    sem o assistente); a forma de tipo `dinheiro` deixa de escolher conta corrente na tela (o dinheiro vai sempre à da loja) e a API
    ignora a coluna para esse tipo;
  - **bancos:** a tabela completa FEBRABAN/COMPE no carregador de referências (`apps/api/src/database/referencias/dados.ts` e
    `carregar.ts`), com os mais usados em destaque (os de hoje continuam);
  - **ERP:** listagem (Descrição, Banco, Saldo atual, Tipo, Loja), formulário com as abas Dados e Extrato, o modal de lançamento e o de
    transferência; `pronto: true` no menu; `FORMULARIOS_AUDITORIA`.
- **Arquivos:** `apps/api/src/financeiro/contas-correntes.controller.ts`, `apps/api/src/lojas/lojas.controller.ts` (o helper da conta da loja),
  `apps/api/src/plataforma/provisionamento.ts` (pós-migração), `apps/api/src/database/referencias/{dados,carregar}.ts`,
  `apps/erp-web/src/paginas/financeiro/ContasCorrentes.tsx`, `apps/erp-web/src/paginas/formas-pagamento/FormasPagamento.tsx`.
- **Migrações:** nenhuma.
  - **visibilidade por loja** (ERP 14.7, MD 3.9.2): a listagem, o extrato, o lançamento e a transferência só mostram e aceitam as contas
    das lojas permitidas do usuário (`permissoes-efetivas.ts`, `null` = todas); a conta sem loja só aparece para quem tem todas as
    lojas; a loja de treino segue os Padrões.
- **Testes:** integração (extrato e saldo com movimentos antes e depois da `data_saldo`; transferência; lançamento com data futura recusado;
  exclusão com movimento recusada; a pós-migração criando a "Caixa – loja" que falta, idempotente; o usuário de uma loja só: a conta de
  outra loja some da listagem e o extrato, o lançamento e a transferência dela dão 403; a conta sem loja escondida dele); vitest das
  telas.
- **Pronto:** o dono cadastra "Banco X – conta movimento", "Cofre – Loja 1" e "Adquirente Y", lança a tarifa do mês e transfere do cofre
  para o banco; o extrato fecha com o saldo.
- **Depende de:** F4-B3, F4-B4.
- **Feito (31/12/2026, PR-32; README da API › decisão 312, do ERP › decisão 139).** Desvios e acréscimos: a garantia da
  "Caixa – loja" fica em `apps/api/src/database/seed/caixa-loja.ts` (a descrição em `financeiro/caixa-loja.ts`, comum
  com o `lojas.controller`) e roda no `aplicarSeedEmpresa` (que a pós-migração do
  `provisionamento.ts` já chama), com a descrição livre (" (2)") e a conta excluída por fora das telas devolvida, porque
  a chave única conta as excluídas; a rota `GET /contas-correntes/opcoes` (os bancos, as contas que o usuário vê e os
  planos analíticos do lançamento, sem exigir `plano_contas.ver`); a exclusão também recusada na conta destino de uma
  forma de pagamento, na prevista de uma conta a pagar ou a receber e na destino da sangria das Configurações; a conta
  de sistema também não se inativa nem muda de tipo ou de loja; a confirmação da inativação é o 422 `CONFIRMAR_INATIVACAO`
  reenviado com `confirmarInativacao`; o extrato até 366 dias; a tabela de bancos em `database/referencias/bancos.csv`
  (463 bancos da lista pública do Banco Central) com sete destaques novos (Banrisul, BTG Pactual, Safra, PagBank,
  Mercado Pago, Stone e PicPay); da revisão: o plano do lançamento manual permitido na loja da conta (`planos_contas_lojas`,
  a mesma regra do F4-B7; a conta sem loja só com o plano sem restrição; as opções trazem os `lojaIds` e o modal filtra), a
  outra conta da transferência que o usuário não vê sem o id e o nome no extrato, a conta corrente referenciada lida com
  `for key share` (a forma de pagamento e a conta prevista do `criarConta`) contra a corrida com a exclusão, e o extrato com
  as colunas Entrada e Saída da ERP 14.7 (o link da baixa e do estorno fica para as telas do F4-B9/B10). Sem migração; nada
  desce ao PDV.

#### F4-B6 – Configurações › Financeiro e templates de recibo (ERP 9.7, 10.3.9)
- **Tamanho:** P/M · **Rigor:** enxuto (tela de configuração)
- **Entregas:**
  - aba **Financeiro** em `paginas/configuracoes/Configuracoes.tsx` com as chaves de 9.7 (`consolidar_vendas_quitadas`,
    `lanca_quebra_automatica`, `juros_mes_pct`, `multa_pct`, `limite_credito_padrao`, `dias_bloqueio_atraso`; a
    `gera_boleto_automaticamente` desabilitada com "Fase 7") e os templates `recibo_receber`, `recibo_pagar` e `email_cliente` pelo
    `TemplatesDocumentos`;
  - **tipo de campo novo "conta corrente"** em `CamposConfiguracoes.tsx`/`rotulos.ts` (seletor das contas ativas da loja), usado pela
    `financeiro.conta_destino_sangria` em Lojas › Parâmetros (sai o `fase: 'Fase 4'`); a API recusa uma conta de outra loja ou inativa;
  - `financeiro.multa_pct` com o máximo de 2,0000 no regex do shared (`^(0|1)(\.\d{1,4})?$|^2(\.0{1,4})?$`; o de hoje aceita 2,9999); o
    valor gravado acima já foi corrigido pelo passo de dados da 0036 (F4-B1b);
  - `consolidar_vendas_quitadas` e `lanca_quebra_automatica` desabilitadas, com a explicação, depois de ligada a integração (a API
    recusa com 422; Padrões, "Chaves congeladas");
  - as variáveis novas do catálogo `FINANCEIRO` de `packages/shared/src/templates.ts` (parcela, juros, multa, desconto, saldo restante,
    forma, conta corrente), com o recibo do seed atualizado; variável fora do catálogo continua recusada (D251).
- **Arquivos:** `apps/erp-web/src/paginas/configuracoes/{Configuracoes.tsx,rotulos.ts,CamposConfiguracoes.tsx}`,
  `apps/erp-web/src/paginas/lojas/Lojas.tsx`, `packages/shared/src/{configuracoes,templates}.ts`,
  `apps/api/src/configuracoes/*.ts`, `apps/api/src/database/seed/dados/cadastros.ts`.
- **Migrações:** nenhuma.
- **Testes:** integração (conta de destino de outra loja recusada; multa de 2,0001 e de 2,9999 recusadas, 2 aceita; as chaves congeladas
  recusadas com a integração ligada); vitest da aba e do seletor.
- **Pronto:** o dono configura juros de 2 % ao mês, multa de 2 % e o "Cofre – Loja 1" como destino da sangria.
- **Depende de:** F4-B5.
- **Feito (31/12/2026, PR-32; README da API › decisão 313, do ERP › decisão 140).** Desvios e acréscimos: a
  `financeiro.integracao_ligada` (booleana, só empresa, não desce) entra no catálogo já neste bloco, para a API e a tela
  saberem do congelamento; a rota genérica `PUT /configuracoes` recusa qualquer valor para ela (o botão é do F4-B19), e
  os testes a ligam direto no banco. A recusa das congeladas é 422 `REGRA_NEGOCIO` com
  `detalhes.codigo = 'CHAVE_CONGELADA_INTEGRACAO'` e só quando o valor muda (regravar o mesmo passa). O seletor lê uma
  rota própria, `GET /configuracoes/contas-correntes` (`configuracoes.ver`, sem o saldo), em vez das opções das contas
  correntes (`contas_correntes.ver`), para quem configura sem ver o financeiro. Além da conta de outra loja e da inativa,
  a API recusa a "Caixa – loja" (a sangria sai dela), na empresa uma conta de loja, e a sem loja para quem não vê todas
  as lojas; o id grava em minúsculas (a exclusão da conta o procura por texto). O recibo novo do seed troca o anterior
  só onde ninguém o editou (`conteudosAnteriores`). Os campos que nada lê ainda (a consolidação, a quebra, a sangria, os
  juros, a multa e os dias de bloqueio) levam o selo "sem efeito ainda".

### PR-33 – Contas a pagar e a receber

**No dia do merge:** Contas a Pagar e Contas a Receber prontas no menu, só com lançamentos manuais (a integração é do PR-35). Ordem:
F4-B7 → F4-B8 → F4-B9 → F4-B10 → F4-B11.

#### F4-B7 – API das contas a pagar e a receber (ERP 14.1 a 14.3, 14.5; MD 3.9.4, 3.9.5)
- **Tamanho:** G · **Rigor:** completo (grava e cancela documento, permissões)
- **Entregas:**
  - `GET /contas-pagar` e `GET /contas-receber`: **uma linha por parcela**, com os filtros da ERP 14.2/14.3 (favorecido ou cliente e
    descrição, plano com os filhos, situação em multisseleção com a Atrasada derivada no SQL, vencimento inicial e final com o mês atual por
    padrão, loja (só as permitidas; a conta sem loja só para quem tem todas; a loja de treino fora por padrão, Padrões), data de
    pagamento, origem, conta corrente das baixas e, no receber, a forma de pagamento), a ordenação, o rodapé com total,
    pago e saldo das linhas filtradas, e a exportação (`contas_*.exportar`, pela tarefa como as outras exportações);
  - `GET/POST/PUT/DELETE /contas-pagar/:id` e `/contas-receber/:id` (o id é da conta): cabeçalho (ERP 14.2), parcela única ou múltiplas
    (até 120, intervalo mensal, a cada N dias ou quinzenal; total a dividir ou por parcela; a soma tem de bater), o código de barras/PIX da
    parcela lido pelo `lerCodigoPagamento` (preenche o vazio, avisa o divergente), o snapshot da forma prevista, `versao` e 409; anexos pdf
    ou imagem até 10 MB no armazenamento que já existe;
  - **regras:** a de origem automática não muda valor, pessoa nem loja (vencimento, código de barras, plano e observações sim); exclusão só
    sem baixa válida e nunca da origem automática; cancelamento por parcela com motivo, também nunca da origem automática (Padrões, "O que
    a mão não desfaz"); **renegociação** (parcelas em aberto **ou parciais** da mesma pessoa viram uma conta nova com juros ou desconto:
    da parcial entra só o **saldo**, e ela fica "Renegociada" com as baixas que já tinha, como o diagrama da ERP 14.1, "Parcial →
    Renegociada: renegociar saldo"; as em aberto ficam "Renegociada" com o vínculo; desfazer a renegociação sem baixa na nova volta cada
    uma à situação de antes, a parcial a "Parcial"); **duplicidade** (mesma pessoa + mesmo documento + mesmo valor pede confirmação, 409
    com `DUPLICIDADE_PROVAVEL`); o **plano de contas** da conta tem de ser analítico, do tipo da conta (receita no receber, despesa no
    pagar, ou Valores a repassar) e permitido na loja (`planos_contas_lojas`, ERP 14.2), senão 422;
  - a parcela a receber das formas a prazo, crédito de funcionário e boleto chama o `recalcularCreditoPessoa` (com a 7300001 antes);
  - permissões `contas_pagar.*` e `contas_receber.*` (já no catálogo, nenhuma nova; F4-Q13): o cancelamento da parcela pede
    `contas_*.excluir`, a renegociação `contas_*.criar` e `contas_*.editar`; perfis de sistema sem mudança.
- **Arquivos:** `apps/api/src/financeiro/{contas.controller,contas-listagem,contas-servico,renegociacao}.ts`,
  `packages/shared/src/financeiro/contas.ts`, `apps/api/src/servicos.ts` (registro).
- **Migrações:** nenhuma.
- **Testes:** integração: filtros (a Atrasada no fuso da loja virando o dia), totais, exportação; múltiplas parcelas com a sobra na primeira e o
  31/01; edição da origem automática recusada nos campos travados; exclusão e cancelamento com baixa recusados; renegociação e o desfazer;
  duplicidade; versão e 409; loja não permitida e 403 (o usuário de uma loja só não lista, não abre e não baixa a conta de outra loja nem
  a sem loja); o plano sintético, de outro tipo ou não permitido na loja recusado com 422; a renegociação de uma parcela parcial (só o
  saldo, as baixas antigas mantidas) e o desfazer dela; o cancelamento sem `contas_*.excluir` com 403; a projeção de crédito atualizada
  ao lançar uma conta a receber a prazo; a loja de treino fora da listagem por padrão.
- **Pronto:** o escritório lança o aluguel de 12 meses e a conta da caderneta de um cliente, com os filtros e os totais certos.
- **Depende de:** F4-B3, F4-B4, F4-B5.
- **Feito (31/12/2026, PR-33; README da API › decisão 314).** As rotas como acima, mais `POST /contas-*/:id/parcelas/:parcelaId/cancelar` e
  `POST /contas-*/:id/desfazer-renegociacao`. Diferenças do texto acima: não existe conta sem loja
  (`contas_financeiras.loja_id not null`), então a regra "a conta sem loja só para quem tem todas" não se aplica às contas
  (vale para a conta corrente do filtro das baixas); o código de barras/PIX é guardado e **avisado** pela API (`avisos`), e o
  preenchimento da parcela vazia pelo código fica na tela (F4-B9, com o mesmo `lerCodigoPagamento`); as parcelas da
  alteração vão pela posição (o número é a posição; a linha excluída do mesmo número é reaproveitada, por causa do índice
  único que vale também para ela); a conta com parcela renegociada não se exclui (desfaz-se antes), e a conta da
  renegociação com parcela renegociada de novo não se desfaz (desfaz-se antes a mais nova); no receber, a renegociação
  sem a forma herda a forma de crédito das parcelas renegociadas (a dívida da caderneta continua no crédito do
  cliente); na auditoria, a renegociação é `criar` na conta nova (do núcleo) e `editar` nas antigas e na nova (o saldo,
  os juros e o desconto), e o desfazer `excluir` na nova e `editar` nas antigas (a tabela não tem ação própria). A
  baixa pela rota (e o 403 dela) é do F4-B8.

#### F4-B8 – Baixa, baixa em lote, estorno e recibo (ERP 14.4; MD 3.9.6)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro, estorno)
- **Entregas:**
  - `POST /contas-receber/parcelas/:id/baixar` e o do pagar (`*.baixar`): data não futura no fuso da loja, juros e multa sugeridos pelo
    `jurosMulta` no receber (zero no pagar), desconto, valor pago ≤ saldo + juros + multa − desconto (menor = baixa parcial), conta corrente
    ativa obrigatória (padrão: a prevista na conta, senão a "Caixa – loja" da loja), forma e observação;
  - `POST …/baixar-lote` (**Quitar selecionadas**): mesma data e mesma conta, uma baixa por parcela, tudo numa transação, com as travas em
    ordem de id;
  - `POST …/baixas/:id/estornar` (`*.estornar`, motivo obrigatório): baixa de estorno e movimento inverso; a baixa que a integração
    gravou (`venda`, `fechamento`, `crediario_caixa`, `importacao`) é recusada com 422 `ORIGEM_AUTOMATICA` (desfaz-se pelo documento de
    origem); a baixa manual numa parcela a prazo gerada pela venda se estorna normalmente;
  - as baixas seguem a visibilidade por loja da conta e da conta corrente (F4-B5);
  - **baixa por compensação** (`origem = compensacao`): o crédito do cliente (F4-Q10) abate uma parcela a receber da mesma pessoa, sem
    movimento de dinheiro;
  - **recibo:** "Imprimir recibo" na baixa e na parcela, pelo template `recibo_receber`/`recibo_pagar` da loja (`renderizarTemplate`) e a
    impressão do navegador (o padrão desde a Fase 2);
  - **ERP:** o modal Baixar (uma ou várias), o Estornar com motivo, e a **seleção de linhas na `Listagem`** (`componentes/listagem/Listagem.tsx`:
    caixa de seleção por linha, ação em lote no topo, sem mudar as listagens que não a pedem).
- **Arquivos:** `apps/api/src/financeiro/baixas.controller.ts`, `apps/erp-web/src/paginas/financeiro/{ModalBaixa,ModalEstorno}.tsx`,
  `apps/erp-web/src/componentes/listagem/Listagem.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração: os critérios da ERP 14.4 (parcial, total, juros pró-rata no atraso, multa, desconto, estorno, situação), lote com uma
  parcela já quitada no meio (recusa o lote inteiro com a parcela apontada), duas baixas concorrentes, compensação; o estorno manual da baixa
  automática recusado e o da baixa manual na parcela da caderneta aceito; dois pagamentos parciais seguidos sem cobrar a multa duas vezes;
  o pago menor que os juros (abatido zero); a conta corrente de outra loja recusada; vitest do modal (o valor
  máximo calculado em decimal) e da seleção na `Listagem` (as listagens existentes continuam iguais).
- **Pronto:** o escritório recebe R$ 150,00 de uma parcela de R$ 100,00 com 20 dias de atraso, com juros e multa sugeridos, imprime o recibo e
  estorna.
- **Depende de:** F4-B7, F4-B6 (templates).
- **Feito (31/12/2026, PR-33; README da API › decisão 315, do ERP › decisão 141).** As rotas como acima, mais `GET
  …/opcoes-baixa`, `GET …/parcelas/:id/sugestao-baixa?data=`, `GET …/baixas/:id/recibo` e `POST
  /contas-receber/parcelas/:id/compensar`; o detalhe da conta ganhou as baixas de cada parcela. Desvios e acréscimos:
  **uma migração** (a 0037 `compensacao_baixas`, no lugar de "nenhuma": a coluna `baixas_financeiras.compensacao_de_id`,
  com a FK, o índice único e o CHECK, para ligar as duas baixas da compensação e estorná-las juntas; a tabela não desce
  ao PDV), então a migração do F4-B21 passa a ser a 0038 ou seguinte; a compensação pede `contas_receber.baixar` e
  `contas_pagar.baixar` (e o estorno dela, as duas de estornar), porque mexe no crédito, que é uma conta a pagar; a
  conta corrente da baixa tem de ser da loja da conta ou da empresa (a de outra loja é 422 `CONTA_CORRENTE_OUTRA_LOJA`;
  D311, (A) decidida pelo dono em 31/12/2026); juros e multa ausentes no corpo usam a sugestão (o modal manda o que mostrou); o
  `GET /templates-documentos/padrao` do `recibo_receber`/`recibo_pagar` passou a pedir `contas_*.ver`; os controllers
  das baixas vêm antes dos das contas no `app.module.ts` (o `GET opcoes-baixa` cairia no `GET :id`). **O pronto foi
  lido assim:** os R$ 150,00 numa parcela de R$ 100,00 com 20 dias de atraso são **recusados** (o máximo é R$ 104,00:
  juros de 3 % ao mês × 20 dias = R$ 2,00 e multa de 2 % = R$ 2,00; valor pago acima do saldo + juros + multa não é
  aceito, pela regra da ERP 14.4), e o escritório recebe os R$ 104,00 sugeridos, imprime o recibo e estorna; o crédito
  do excedente (F4-Q10) nasce só do recebimento a maior no caixa (F4-B25), não da tela. Os modais (`ModalBaixa.tsx`,
  `ModalEstorno.tsx`) e a seleção na `Listagem` ficaram prontos com os vitest; **ligá-los** às telas das contas (a
  Quitar selecionadas na listagem, o Baixar, o Estornar e o Imprimir recibo na parcela) é do F4-B9.

#### F4-B9 – Telas de contas a pagar e a receber (ERP 14.2, 14.3, 14.5)
- **Tamanho:** M/G · **Rigor:** enxuto (tela sobre a API completa), com vitest das contas de dinheiro
- **Entregas:** `paginas/financeiro/ContasPagar.tsx` e `ContasReceber.tsx` (listagem com os filtros na URL, as colunas da ERP 14.2/14.3,
  "2/5" na parcela, totais no rodapé, Nova conta, Exportar, Quitar selecionadas), o formulário (`FormularioEntidade`) com o cabeçalho, a
  grade de parcelas (`GradeItens`, soma em `dec` com a falta destacada), o campo de código de barras/PIX com Copiar e o QR do PIX, os
  botões da ERP 14.2 (Baixar, Estornar baixa, Cancelar parcela, Renegociar, Imprimir recibo, Histórico), os anexos, a venda com link no
  receber; `pronto: true` no menu e `FORMULARIOS_AUDITORIA` (contas, parcelas, baixas).
- **Arquivos:** `apps/erp-web/src/paginas/financeiro/*.tsx`, `apps/erp-web/src/menu.ts`, `rotas.tsx`, `paginas/auditoria/entidades.ts`.
- **Migrações:** nenhuma.
- **Testes:** vitest (filtros na URL, grade que não fecha a soma, leitura do código de barras com o valor divergente, situação Atrasada
  exibida, permissões escondendo os botões); o Playwright de `e2e/` com o fluxo lançar → baixar → estornar (fora do CI, no
  `verificar-local.sh`).
- **Pronto:** a demonstração ao dono: lançar, parcelar, baixar em lote, estornar e imprimir o recibo pelas telas.
- **Depende de:** F4-B7, F4-B8.
- **Feito** (README do ERP › decisão 142, da API › decisão 316): as telas ficaram num formulário e numa listagem para os
  dois tipos (`ListaContas.tsx`, `FormularioConta.tsx`, com `GradeParcelas.tsx`, `ParcelasConta.tsx`, `AnexosConta.tsx`,
  `ModalRenegociacao.tsx` e `AbrirConta.tsx`), no lugar de `ContasPagar.tsx` e `ContasReceber.tsx`. Entrou **uma rota
  só de leitura** na API, `GET /contas-*/opcoes` (os planos, as formas e as contas correntes de uma vez), e as regras
  de escolha no shared (`planoAceitoNaConta`, `formaAceitaNaConta`, `preenchimentoPeloCodigo`). O QR do PIX usa o `uqr`
  (0.1.3, MIT, sem dependências). A trilha da conta, das parcelas e das baixas é toda da entidade `contas_financeiras`
  (o registro é a conta): a Auditoria abre `/financeiro/contas/:id`, que acha o tipo pela API. O receber não tem o
  código de barras/PIX de pagamento (P6). O Playwright `e2e/fluxo-contas.spec.ts` (a loja pela API, lançar → baixar →
  recibo → estornar) passou na verificação final com o Chrome do sistema no lugar do Chromium do Playwright (que a
  sessão não baixa), e a Quitar selecionadas das 3 parcelas foi demonstrada pela tela no mesmo roteiro. Sem migração;
  nada desce ao PDV.

#### F4-B10 – Cobranças mensais e "Repetir mensalmente" (ERP 14.3.1, 14.2; MD 3.9.7)
- **Tamanho:** M · **Rigor:** completo (gera documento por tarefa agendada)
- **Entregas:**
  - `POST/PUT /cobrancas-recorrentes` (receber: "Criar cobranças mensais"; pagar: "Repetir mensalmente"), com o modal da ERP 14.3.1
    (descrição com `{{mes}}`/`{{ano}}`, valor, dia 1–31, primeiro mês, término após N meses, em data ou indeterminado, plano, loja, forma);
  - com término, as contas de todos os meses de uma vez (origem `recorrencia`, uma conta por mês, chave de origem pela competência);
    indeterminado mantém **3 meses à frente** pela tarefa diária nova (fila `genesis-cobrancas-recorrentes`, Padrões), idempotente pela
    `ultima_competencia_gerada` e pela chave de origem;
  - "Alterar valor a partir de <mês>" mexe só nas futuras em aberto (um `UPDATE` do `valor` das parcelas, que o
    `tg_parcelas_financeiras_edicao` libera na origem `recorrencia` desde a 0036); "Encerrar recorrência" cancela as futuras em aberto;
  - o "Enviar automaticamente" fica desabilitado com "Fase 7" (F4-Q15).
- **Arquivos:** `apps/api/src/financeiro/cobrancas-recorrentes.{controller,tarefa}.ts`, `apps/api/src/infra/fila.ts`, `apps/api/src/servicos.ts`,
  `apps/api/src/implantacao/prontidao.ts`, `apps/erp-web/src/paginas/financeiro/ModalCobrancaMensal.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração: término por N meses e por data, indeterminado avançando o mês (relógio falso), dia 31 em fevereiro, a tarefa rodando
  duas vezes no mesmo dia (nada duplicado), duas instâncias (um job só), alterar valor e encerrar; vitest do modal.
- **Pronto:** a mensalidade de um cliente gerada para 12 meses e a indeterminada sempre com 3 meses à frente.
- **Depende de:** F4-B7.
- **Feito** (README da API › decisão 317, do ERP › decisão 143): as rotas ficaram **por tipo**
  (`/contas-receber/cobrancas-recorrentes` e `/contas-pagar/cobrancas-recorrentes`, no lugar de `/cobrancas-recorrentes`),
  porque as permissões são do tipo da conta e o receber leva a trava do crédito; o `PUT …/:id` é o "Alterar valor a partir
  de <mês>" e o encerrar é `POST …/:id/encerrar` (`*.editar` e `*.excluir`). O serviço ficou em
  `apps/api/src/financeiro/cobrancas-recorrentes.ts` e as regras puras e o zod em `packages/shared/src/financeiro/cobrancas.ts`
  (as listas de status e término saíram do schema para o shared). Cada mês é uma conta com a competência na chave de origem;
  no máximo 120 contas de uma vez (422 `COBRANCA_MESES_DEMAIS` na indeterminada que começa longe demais). A tarefa (cron
  04:51 de Brasília) faz uma transação por recorrência, e a recorrência recusada pela regra (a forma inativada) vai em
  `recusadas` sem reprovar o trabalho. Alterar e encerrar não mexem nas contas pagas, parciais, canceladas, renegociadas ou
  de várias parcelas (voltam como `ignoradas`). No ERP, os botões ficam no formulário da conta (a nova cria; a gerada por
  uma recorrência altera e encerra). Sem migração; nada desce ao PDV. Da revisão do bloco: o mês do alterar e do
  encerrar não fica antes do mês atual (422 `COBRANCA_MES_PASSADO`, as "futuras" da ERP 14.3.1); na indeterminada, os
  meses entre a última gerada e o mês escolhido nascem antes com o valor de antes (`geradas`); a conta que mudou para
  uma loja sem acesso fica fora do detalhe e do alterar e encerrar; a tarefa recusa a recorrência da pessoa excluída; e
  o formulário volta à lista depois de criar a recorrência sem o "Descartar alterações?".

#### F4-B11 – Importação das contas em aberto por planilha (roadmap 15.2; F4-Q14)
- **Tamanho:** M · **Rigor:** completo (importação de arquivo)
- **Entregas:** um tipo novo na importação que já existe (`apps/api/src/importacao/importacao.ts`, `tarefas.registrarTipo`): o modelo do
  Genesis (tipo pagar/receber, CPF/CNPJ da pessoa, documento, descrição, loja, plano pela descrição ou pela `chave_sistema`, forma, número da
  parcela, vencimento, valor, valor já pago), com o mapeamento de colunas, a prévia com os erros por linha, a pessoa achada pelo documento
  (sem criar), as contas com origem `importacao` e a chave de origem pelo arquivo + linha (reimportar o mesmo arquivo não duplica), o valor já
  pago como baixa `importacao` sem movimento de dinheiro, e o recálculo do crédito das pessoas afetadas em lotes (a 7300001 curta por lote).
  As formas `consumo_interno` não entram (não geram conta a receber, ERP 14.3). Permissão: `contas_pagar.criar` ou `contas_receber.criar`
  do tipo de cada linha (a linha de um tipo sem permissão vira erro na prévia), além da permissão da tela de importação que já existe.
- **Arquivos:** `apps/api/src/importacao/*`, `packages/shared/src/importacao.ts` (o tipo e as colunas), `apps/erp-web/src/paginas/importacao/*`.
- **Migrações:** nenhuma.
- **Testes:** integração com uma planilha **inventada** (pessoas de teste, CPF de teste): linhas válidas, pessoa desconhecida, valor pago maior que
  o valor, data inválida, reimportação; o saldo de crédito descendo ao caixa (pull) depois da importação; nenhum arquivo real no repositório.
- **Pronto:** o ensaio com uma cópia da planilha do dono (na máquina de quem testa, fora do Git) mostra o fiado de cada cliente igual ao Nuvem3.
- **Depende de:** F4-B7, F4-B8.
- **Feito** (README da API › decisão 318, do ERP › decisão 144; ERP 8.6.1): o tipo `contas` da importação, com a rota
  `/financeiro/importacao-contas` no ERP; a chave de origem é o SHA-256 do arquivo + `linha:<n>`, e o arquivo editado
  que repete uma conta já importada é erro da linha; o crédito recalculado uma vez por lote pelo `creditoAdiado` do
  núcleo (`IMPORTACAO_CONTAS_POR_LOTE`, 50); os padrões da loja, do plano (`vendas_pdv`/`compra_mercadorias`), da forma
  (o crediário a prazo no receber) e das datas na decisão 318 (sem a coluna do lançamento, ele nunca fica depois da
  data do pagamento informada). **Desvio:** a tela das contas pede só o `contas_*.criar` (de algum tipo; cada linha, o
  do seu), sem a "permissão da tela de importação que já existe" (`produtos.importar`/`pessoas.importar`): o perfil
  Financeiro da D306 não tem as permissões de importar cadastro, e exigir uma delas tiraria a importação de quem lança
  as contas à mão (decisão 318; exigir também uma delas fica para o dono, se quiser). **Fica para o ensaio** (fora da
  sessão): o "Pronto" com a cópia da planilha do dono, na máquina de quem testa.

### PR-34 – Pessoas, Dashboard e entradas com financeiro

**No dia do merge:** o recebimento e a NF-e ganham o bloco "Gerar financeiro"; as notas já movimentadas não ganham nada sozinhas (F4-Q7).
Ordem: F4-B12 → F4-B13 → F4-B14.

#### F4-B12 – Pessoas › Vendas e Financeiro e Total; cards do Dashboard (ERP 7.2, 6)
- **Tamanho:** M · **Rigor:** enxuto (consultas só de leitura)
- **Entregas:**
  - `GET /pessoas/:id/resumo-financeiro` (crédito: limite efetivo, total em aberto, disponível, atrasado e maior atraso; contas a receber em
    aberto e atrasadas com link; contas a pagar e recebimentos/NF-e se for fornecedor; últimas 20 vendas) e `GET /pessoas/:id/totais`
    (total comprado na vida e em 12 meses, quantidade, ticket médio, primeira e última compra, produto mais comprado, total devolvido, total em
    aberto, maior atraso), as vendas pela condição `VENDA_CONTA` dos relatórios (sem a baixa interna, D235); o bloco **Orçamentos** da aba
    Vendas e Financeiro (ERP 7.2: os orçamentos da pessoa, que existem desde o F3-B61, com link; `orcamentos.ver`); permissões: o resumo
    de contas com `contas_receber.ver`/`contas_pagar.ver`, o resto com `pessoas.ver`; as contas seguem a visibilidade por loja e a loja de
    treino fica fora por padrão (Padrões);
  - **ERP:** as abas de `paginas/pessoas/Pessoas.tsx` no lugar dos `emBreve`; a exclusão da pessoa continua bloqueada com parcela em aberto
    (já lê `parcelas_credito_pessoas`, `pessoas.controller.ts`), agora também pelas contas a receber e a pagar em aberto;
  - **Dashboard:** os números de verdade em `dashboard.controller.ts` (receber e pagar do mês: total, recebido ou pago, em aberto e
    **atrasado**), o painel "Contas vencendo hoje" e o link dos cards para a listagem filtrada pelo mês, com a loja de treino fora por
    padrão e o mesmo filtro "Incluir loja de treino" das vendas (ERP 6); o cache de 60 s continua (o teste limpa o cache). O gráfico
    "Contas a pagar e receber" fica para a Fase 5 (Fora da Fase 4).
- **Arquivos:** `apps/api/src/pessoas/{pessoas.controller,resumo-financeiro}.ts`, `apps/api/src/dashboard/dashboard.controller.ts`,
  `packages/shared/src/{pessoas,dashboard}.ts`, `apps/erp-web/src/paginas/{pessoas/Pessoas.tsx,Dashboard.tsx}`.
- **Migrações:** nenhuma.
- **Testes:** integração (os totais com venda cancelada, devolução e baixa interna; o maior atraso no fuso da loja; os cards com parcelas
  vencidas e quitadas; a conta da loja de treino fora dos cards e dentro com o filtro; os orçamentos da pessoa); vitest das abas e dos
  cards.
- **Pronto:** a ficha do cliente mostra o fiado, o disponível e o maior atraso; o Dashboard mostra o mês com o atrasado.
- **Depende de:** F4-B7, F4-B8.
- **Feito** (README da API › decisão 319, do ERP › decisão 145): as duas rotas em `pessoas/resumo-financeiro.ts` e as
  abas em `paginas/pessoas/ResumoFinanceiroPessoa.tsx`; o crédito é o das formas de crédito (como no caixa) em todas as
  lojas, com o atraso no fuso da loja da conta, e as listas seguem as lojas permitidas; o SQL da situação do orçamento
  passou a `orcamentos/calculo.ts`; o Dashboard ganhou também a chave do cache pelas permissões das contas. **Desvio**:
  os recebimentos e as NF-e do fornecedor pedem `recebimentos.ver` / `notas_entrada.ver` (o plano não fala de
  permissão para eles; com só `pessoas.ver`, as compras da loja ficariam abertas).

#### F4-B13 – Recebimento manual com "Gerar financeiro" (ERP 13.3)
- **Tamanho:** M · **Rigor:** completo (grava e estorna documento)
- **Entregas:**
  - contrato do recebimento com o bloco "Gerar financeiro?" (plano de despesa analítico, padrão `compra_mercadorias`; forma opcional; 1 a 60
    parcelas; primeiro vencimento hoje + 30; intervalo mensal ou a cada N dias; grade com soma = total geral; código de barras/PIX por
    parcela), gravado em `recebimentos.gerar_financeiro` e `financeiro_*` (rascunho incluso);
  - o **Movimentar** cria a conta a pagar na mesma transação (origem `recebimento`, chave pelo recebimento) e grava o
    `conta_financeira_id`; o **Estornar** é recusado com parcela paga ("estorne a baixa antes") e cancela as em aberto;
  - **"Gerar financeiro" depois de movimentado** (F4-Q7): o botão no recebimento já movimentado sem conta, com `contas_pagar.criar`;
  - **ERP:** o bloco em `paginas/estoques/Recebimentos.tsx` (sai o comentário "escondido até a Fase 4"), com a grade em decimal.
- **Arquivos:** `packages/shared/src/recebimentos.ts`, `apps/api/src/entradas/{recebimentos,recebimentos.controller,entrada}.ts`, `apps/erp-web/src/paginas/estoques/Recebimentos.tsx`.
- **Migrações:** nenhuma (as colunas existem; o trigger foi liberado no F4-B1b).
- **Testes:** integração (movimentar com e sem financeiro; soma divergente recusada; estorno com parcela paga recusado e sem baixa cancelando;
  gerar depois de movimentado; a reaplicação idempotente); `recalcular-saldos` idêntico (o estoque não muda); vitest do bloco.
- **Pronto:** o recebimento de R$ 1.200,00 em 3 vezes vira três parcelas em Contas a pagar, e o estorno do recebimento as cancela.
- **Depende de:** F4-B7.
- **Feito** (README da API › decisão 320, do ERP › decisão 146): a lógica em `apps/api/src/entradas/financeiro-entrada.ts`
  (conferir o bloco do rascunho, gerar a conta, estornar e o detalhe), pronta para a NF-e do F4-B14; o
  `entrada.ts` não mudou (o Movimentar e o Estornar do recebimento chamam o financeiro em `recebimentos.ts`). O bloco
  do ERP ficou em `paginas/estoques/FinanceiroEntrada.tsx` (o `Recebimentos.tsx` o usa), com a grade simples do
  `GradeParcelas` (vencimento, valor e código) e o gerador de 1 a 60. **Além do texto do plano**: mudar o bloco do
  rascunho pede `contas_pagar.criar` (como o "Gerar financeiro" depois), para quem só tem a permissão do recebimento
  não lançar uma conta a pagar; quem só movimenta gera a conta que o rascunho já trazia. O estorno também recusa a
  parcela **renegociada** ("desfaça a renegociação antes"), que o plano não cita. A conta **toda cancelada** à mão em
  Contas a pagar (a origem `recebimento` aceita o cancelamento por parcela) conta como "sem conta": o "Gerar
  financeiro" a exclui pelo documento e gera a nova, para não obrigar a estornar o documento inteiro só para corrigir
  a grade. O `recalcular-saldos` idêntico do
  item Testes é o `conferirRazaoDoBanco` (o núcleo do `db:recalcular-saldos`) no fim do teste novo
  (`test/integracao/recebimento-financeiro.test.ts`).

#### F4-B14 – NF-e de fornecedor: duplicatas viram contas a pagar (ERP 13.4)
- **Tamanho:** M · **Rigor:** completo (importação de XML, grava e estorna documento)
- **Entregas:**
  - aba **Financeiro** na nota (`paginas/estoques/NotasEntrada.tsx`, no lugar da aba Duplicatas só leitura): a grade nasce das
    duplicatas `cobr/dup` (que continuam a cópia imutável do XML) e é gravada, editável, nas colunas novas da nota
    `financeiro_parcelas`/`financeiro_forma_pagamento_id` (F4-B1), com `gerar_financeiro` e `financeiro_plano_contas_id` (número,
    vencimento, valor, código de barras por parcela; rascunho incluso, como o recebimento); "Gerar financeiro" marcado quando há
    duplicata, plano `compra_mercadorias`; sem duplicata, a condição manual do F4-B13 no mesmo campo;
  - duplicata sem vencimento e soma divergente (F4-Q8): a tela pede o vencimento e o Movimentar recusa sem ele; a soma confere com o `vLiq`
    da fatura ou, sem fatura, com o total; divergência com confirmação. Hoje o parser lê só `cobr/dup` (`parser.ts:381-389`): passa a ler
    também `cobr/fat` (`nFat`, `vOrig`, `vDesc`, `vLiq`), e a nota já importada relê o valor do XML guardado (a aba XML já o mostra), sem
    coluna nova;
  - o Movimentar (`POST /notas-entrada/:id/movimentar`, `NotasEntradaMovimentar.tsx`) cria **uma conta por nota** (origem `nota_entrada`,
    `origem_item = ''`) com **uma parcela por linha da grade** (uma por `dup`; sem `cobr`, uma parcela à vista ou a condição manual); o
    estorno como no F4-B13; o "Gerar financeiro" na nota já movimentada (F4-Q7), com a grade no corpo do pedido.
- **Arquivos:** `apps/api/src/entradas/{notas-entrada,movimentar-nfe,notas-entrada.controller}.ts`, `apps/api/src/entradas/xml/parser.ts`,
  `packages/shared/src/notas-entrada.ts`, `apps/erp-web/src/paginas/estoques/{NotasEntrada,NotasEntradaMovimentar}.tsx`.
- **Migrações:** nenhuma (as colunas da nota entram na 0036, F4-B1, e o trigger da nota é liberado no F4-B1b).
- **Testes:** integração com XMLs **inventados** em `apps/api/test/fixtures/nfe/` (3 duplicatas; sem `dVenc`; sem `cobr`; soma ≠ `vNF` com e
  sem `fat`; a grade editada gravada antes do Movimentar e as duplicatas intactas; uma conta só com três parcelas); o teste com os XMLs reais só na máquina de quem testa (`fixtures/nfe/reais/`, fora do Git); vitest da aba.
- **Pronto:** "NF-e de fornecedor com duplicatas gera contas a pagar com os vencimentos do XML" (Definição de pronto).
- **Depende de:** F4-B13.
- **Feito** (README da API › decisão 321, do ERP › decisão 147): o `financeiro-entrada.ts` do F4-B13 foi
  generalizado (o vencimento que pode faltar, o número da duplicata, o teto de 120 e a referência com confirmação), e o
  que é só da nota ficou em `apps/api/src/entradas/financeiro-nfe.ts` (a grade sugerida, a leitura da fatura do XML
  guardado e o documento da conta); a rota nova `PUT /notas-entrada/:id/financeiro` grava a grade e
  `POST /notas-entrada/:id/gerar-financeiro` é o gerar depois. A grade **nasce preguiçosa**: `financeiro_parcelas` NULL
  na nota aberta é a sugerida pelas duplicatas (calculada no detalhe e no Movimentar), `[]` é o desmarcado de propósito,
  e o Movimentar grava o bloco que usou; a nota movimentada antes do merge não ganha nada (F4-Q7). Sem `cobr`, a caixa
  nasce desmarcada (ERP 13.4: "padrão Sim se houver duplicatas") e, marcada, começa pela parcela única do F4-B13 (hoje
  + 30) com o total da nota. O ERP ganhou `paginas/estoques/NotasEntradaFinanceiro.tsx` (a aba e o modal do gerar
  depois); o endereço antigo `/duplicatas` abre a aba nova. **Além do texto do plano**: mexer na grade pede
  `contas_pagar.criar` (como no recebimento), menos completar o vencimento que falta (o impacto da D301 (A): o
  estoquista, que tem `notas_entrada.importar` e não `contas_pagar.criar`, informa a data do boleto), e o Movimentar de
  quem só movimenta aplica a grade em vigor; a divergência confirmada fica na auditoria do movimentar (e do gerar
  depois); a duplicata vira a observação "Duplicata N" da parcela, e a duplicata de valor zero fica fora da grade
  sugerida. A fatura do XML guardado é lida **antes** da transação do Movimentar e do gerar depois (fora da trava
  7300001 da empresa); sem ela e com a conta a nascer, 503 `XML_INDISPONIVEL` sem lançar nada. O teste com os XMLs reais não foi rodado nesta sessão (não há `fixtures/nfe/reais/` aqui); os inventados
  ficam em `test/integracao/notas-entrada-financeiro.test.ts`, pelo `variarFixtureNfe` (que ganhou `dup` e `fat`), com o
  `conferirRazaoDoBanco` no fim.

### PR-35 – Integração automática das vendas e do caixa

**Decisões que este PR aplica:** F4-Q1 (D8), F4-Q3 a F4-Q6, F4-Q9, a D236 (despesa das baixas internas, inclusive as antigas).
**No dia do merge:** nada muda nas lojas: a chave `financeiro.integracao_ligada` nasce desligada (F4-Q6), e os handlers só geram o
financeiro com ela ligada. O PDV instalado não muda (nenhum contrato novo, nenhum anúncio). **Para ligar depois** (checklist da fase,
F4-B30): contas correntes da loja, cofre e adquirentes cadastradas; formas com a conta e o plano certos; a conta de destino da sangria; a
chave ligada pelo dono; o retroativo rodado e conferido. Ordem: F4-B14b → F4-B15 → F4-B15b → F4-B16 → F4-B17 → F4-B18 → F4-B19 → F4-B19b → F4-B20.

#### F4-B14b – A ação logo depois de gravar o documento novo (recebimento e transferência; ERP 13.3, 13.7)
- **Tamanho:** P · **Rigor:** completo (grava e movimenta documento)
- **Origem:** achado pelo Playwright `apps/erp-web/e2e/fluxo-recebimento.spec.ts` no fim do PR-34 (falha igual na `main` do
  `89b158b`; o defeito vem da primeira versão da tela). No recebimento **novo**, o "Salvar e movimentar" grava o rascunho e troca a
  rota de `/estoque/recebimentos/novo` para `/estoque/recebimentos/:id` **antes** de chamar o Movimentar. As duas rotas são elementos
  diferentes do `cadastro()` (`rotas.tsx`), então o formulário é desmontado e montado de novo: o 422 do Movimentar com a pergunta
  "Atualizar o preço de custo?" (D49), a confirmação do saldo, a recusa por lote e qualquer outro erro chegam à instância desmontada e
  se perdem. O rascunho fica gravado, sem aviso, e só o segundo clique (já na rota `/:id`) movimenta. O "Salvar e enviar" da
  **transferência nova** (`Transferencias.tsx`) tem o mesmo padrão: a recusa do Enviar (saldo insuficiente por item) se perde.
- **O que fazer:** a ação (Movimentar, Enviar) e a pergunta ou a recusa dela ficam na tela que o usuário vê. A troca de rota do
  documento novo continua (a tentativa seguinte não pode gravar um segundo rascunho), mas o que depende da resposta da ação não pode
  ficar na instância que sai. Caminho sugerido (o implementador escolhe o que ficar mais simples e firme): trocar a rota com o pedido
  da ação no `state` da navegação (como o `FormularioVenda`, que leva a `recusa` no `state`), e a instância nova, com o detalhe
  carregado, faz a ação uma única vez (limpa o `state` antes, à prova do StrictMode e do voltar do navegador); ou fazer a ação antes
  de trocar a rota e levar a pergunta ou a recusa, em objeto simples, no `state`. Conferir no ERP inteiro outros formulários com o
  mesmo padrão (gravar o novo, trocar a rota e seguir com uma ação que pode perguntar ou recusar) e corrigir os que tiverem.
- **Testes:** vitest do recebimento novo com o 422 do preço de custo (a pergunta aparece, "Sim, atualizar" movimenta uma vez só) e com
  uma recusa qualquer (a mensagem aparece); o mesmo para o Enviar da transferência nova com a recusa do saldo; cada teste conferido
  falhando sem a correção. O Playwright `fluxo-recebimento.spec.ts` (e o `fluxo-transferencia.spec.ts`) verde à mão com o Chromium da
  sessão (`launchOptions.executablePath: '/opt/pw-browsers/chromium'` num config local fora do repositório).
- **Fora:** API, PDV, migração. README do ERP › decisão nova.
- **Feito (01/01/2027, PR-35; README do ERP › decisão 148; sem mudança na API, no PDV e no banco).** O segundo caminho:
  a ação é feita na tela do `/novo` logo depois de gravar, e só então a rota troca (com `replace`) para a do rascunho,
  levando a pergunta ou a recusa em objeto simples no `state` (`estadoComRecusa`, `componentes/recusaNaNavegacao.ts`); a
  tela nova a trata pelo `useRecusaDaNavegacao` com o mesmo tratamento do erro da ação feita nela, uma vez, com o
  registro já no formulário, e a tira do histórico. Assim a ação nunca é refeita pela navegação (nem pelo StrictMode,
  nem pelo voltar do navegador). **Além do texto do plano:** a recusa (não a pergunta) avisa "Rascunho Nº N gravado; o
  recebimento não foi movimentado" (ou "a transferência não foi enviada"), como a venda nova; e as rotas dos testes de
  tela do recebimento e da transferência passaram a pôr o `/:id` sob o `ExigeIdValido`, como o `cadastro()` (com as duas
  rotas no mesmo elemento, o vitest não desmontava o formulário e passava com o defeito). No resto do ERP, só a venda
  nova tinha o padrão, e já levava a recusa do Finalizar no `state` (F3-B58).

#### F4-B15 – O financeiro da venda: o gerador puro (ERP 14.10; SYNC 10.1, 10.2; PDV 16.14; D236)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro, grava documento)
- **Entregas:**
  - **gerador puro** `financeiroDaVenda(venda, pagamentos, parcelasVenda, formas, chaves)` em `apps/api/src/financeiro/integracao/venda.ts`
    (não lê o banco: recebe o que já foi lido), que devolve as contas, parcelas e baixas esperadas com as chaves de origem:
    - forma `lanca_quitada` com `por_venda`: conta a receber quitada, baixa na data da venda na conta da forma (dinheiro: a "Caixa – loja",
      F4-Q3) e o movimento; com `por_sessao`: **nada** aqui (vai para a sessão, F4-B16);
    - forma não quitada (cartão, vale-alimentação e refeição, caderneta, crédito de funcionário, boleto): **uma conta por pagamento**, com as
      parcelas de `parcelas_venda` ou, sem elas, `dia_operacional + dias_recebimento × n`; a `taxa_valor` pela `taxa_pct` do snapshot do
      pagamento, repartida pelas parcelas com o `dividirEmParcelas` (a sobra na primeira) e gravada como o `desconto` de cada parcela do
      cartão (Padrões: o `valor_liquido` é o líquido previsto); a pessoa do pagamento (caderneta, funcionário, boleto), resolvida pelo
      `pessoas_aliases`, ou nenhuma (cartão); o snapshot da forma (conta corrente prevista, plano, dias) na conta;
    - **pagamento `transferido`** ("Cancelar e refazer", PDV 18.3; SYNC 10.4, "sem estorno financeiro"): o pagamento da venda nova com
      `transferido_de_id` **não cria conta**; religa a conta e as parcelas do pagamento original (o `pagamentos_venda.conta_financeira_id`
      do novo aponta a mesma conta; a parcela leva o `pagamento_venda_id` novo); se a original ainda não tem conta (a venda cancelada
      chegou depois, ou antes de ligar a integração), o pagamento novo gera a conta como um comum e o estorno do original não faz nada
      (F4-B17); as duas ordens de chegada dão o mesmo;
    - **vale** (F4-Q9): a parte paga com vale não gera conta;
    - **baixa interna** (D236; mesma condição `classificarBaixaInterna` dos relatórios): nenhuma conta a receber; uma **despesa quitada** de
      `vendas.custo_total` no `plano_contas_id` da forma, sem movimento de dinheiro, origem `baixa_interna`, chave pela venda; sem
      `custo_total` (nulo ou zero) não gera e o resultado traz o motivo do `FINANCEIRO_PENDENTE` (Padrões); a misturada segue os Padrões;
    - a gorjeta no passivo, repartida pelas parcelas do cartão como a taxa (Padrões);
    - o **troco**: a base é `valor − troco` (mínimo 0) do pagamento; o `conferirSomasVenda` **não garante** a soma (só produz as diferenças
      e o alerta `VENDA_INCONSISTENTE`), então a venda com esse alerta gera pelo valor do pagamento assim mesmo e o resultado anota o caso;
    - o resultado é uma lista de lançamentos ou um **motivo de pendência** (conta corrente ausente, plano inativo, valor ≤ 0): o gerador
      nunca lança `ErroRegraEvento`.
- **Arquivos:** `apps/api/src/financeiro/integracao/venda.ts`.
- **Migrações:** nenhuma.
- **Testes:** unitários do gerador (cada tipo de forma, parcelado, a taxa e a gorjeta com centavos repartidas pelas parcelas e somando o
  total, vale, baixa interna com e sem custo, misturada, gorjeta, troco, a venda com `VENDA_INCONSISTENTE`, o `transferido` com e sem a
  conta original, cada motivo de pendência).
- **Pronto:** os vetores do gerador cobrindo todas as formas, sem banco.
- **Depende de:** F4-B2, F4-B3.
- **Feito (01/01/2027, PR-35; README da API › decisão 322; sem migração, sem rota, sem mudança no PDV).** O 5º
  argumento virou o `ContextoFinanceiroVenda` (a consolidação, a "Caixa – loja", o plano das gorjetas, os aliases e as
  contas dos originais), e o resultado é `{situacao: 'lancar', lancamentos, anotacoes}` (contas com as baixas, ou a
  religação do transferido) ou `{situacao: 'pendente', pendencias, anotacoes}` com todas as pendências da venda. **Diferente
  do texto do plano:** a base é o `valor` do pagamento, não `valor − troco`: o `valor` já vem sem o troco (MD 3.11.4,
  PDV 16.4), e tirar de novo deixaria cada venda em dinheiro com troco menor no financeiro; o troco de outra forma só é
  anotado (`troco_outra_forma`, para o F4-B16). **Além do texto:** a gorjeta é uma segunda conta do pagamento
  (`origem_item = <pagamento>:gorjeta`) e a taxa do cartão fica toda na principal; a taxa no cartão e no VA e VR (como
  o texto acima; a `classificacaoDescontoParcela` passou a pôr o desconto do VA e do VR em `taxas_cartao`), nenhuma
  nas outras não quitadas; a forma de crédito exige a pessoa e dispensa a conta corrente; o cartão não leva pessoa; o
  transferido cuja conta original tem outro total é pendência. **As duas ordens de chegada do transferido:** o
  `ContextoFinanceiroVenda.pagamentosTransferidos` (os pagamentos da venda citados por um `transferido_de_id` de outra;
  quem chama lê) faz o pagamento original refeito não gerar conta (anotação `transferido_para_outra_venda`): sem ele, a
  venda original que passasse depois pelo retroativo (F4-B19), já cancelada, geraria a conta do original além da do
  novo (a conta do cartão em dobro do quadro de riscos). **Para o F4-B15b e o F4-B19:** ler esse conjunto antes de
  chamar o gerador. **Para o F4-B15b:** a despesa da baixa interna sai com a baixa sem conta
  corrente (`contaCorrenteId: null`), que o `baixarParcela` hoje só aceita na compensação e na importação: o handler
  libera a da origem `baixa_interna`. O shared passou a exportar o `financeiro/datas.ts`.

#### F4-B15b – O financeiro da venda: handler, venda do ERP, trava das marcas e a chave (SYNC 10.1, 10.2)
- **Tamanho:** M/G · **Rigor:** completo (protocolo com o PDV, grava documento)
- **Entregas:**
  - **`venda.finalizada`** (`aplicarVenda`, `apps/api/src/sync/handlers/vendas.ts`): depois de `gravarLinhasVenda`, com a chave ligada, aplica
    o gerador pelo núcleo (F4-B3) **num savepoint** (Padrões: a falha desfaz só o financeiro e abre `FINANCEIRO_PENDENTE`; a venda e o
    estoque ficam) e grava `pagamentos_venda.conta_financeira_id`; o pagamento a prazo trava a pessoa e chama o
    `recalcularCreditoPessoa` (a 7300001 já está tomada pelo push); o `ja_existia` continua **antes** de qualquer efeito (o financeiro de
    uma venda já gravada sai só pelo retroativo, F4-B19); a pessoa ainda não conhecida segue a dependência da SYNC 8.5 (Padrões);
  - **venda do ERP** (`finalizar-erp.ts`): o mesmo gerador, sempre `por_venda` para as quitadas (não há sessão), com a "Caixa – loja" da loja
    no dinheiro; o motivo de pendência volta como 422 antes de finalizar (há alguém na tela); sai o texto "sem contas a receber até a
    Fase 4";
  - **trava das marcas da forma** (F4-Q5): `PUT /formas-pagamento/:id` recusa com 422 a mudança de `a_prazo`, `credito_funcionario`,
    `e_boleto` e `lanca_quitada` de forma já usada (o mesmo teste de "usada" do D238, `ix_pagamentos_venda_forma_pagamento_id`), com o campo
    desabilitado na tela; e recusa o tipo incoerente com a marca daqui em diante: **a prazo só em `crediario`, `credito_funcionario` e
    `boleto`** (o `outros` fica fora: o caixa instalado o trata como forma direta, `RegrasFormaPagamento.TiposDaFase`, e uma forma
    `outros` a prazo viraria venda fiado sem pessoa nem parcela; o diagnóstico do F4-B1b lista as que já existem); `credito_funcionario`
    só no tipo dele; `e_boleto` só em `boleto`;
  - **a chave `financeiro.integracao_ligada`** (empresa, booleana, padrão Não, **desce** ao caixa para ele esconder as formas a prazo enquanto
    desligada, F4-B27): ligar pede `configuracoes.editar` e `contas_receber.criar`; desligar depois de ligada é recusado (422), e ligada ela
    congela `consolidar_vendas_quitadas` e `lanca_quebra_automatica` (Padrões). O `VERSAO_PDV_DA_CHAVE` dela entra só no F4-B29 (até lá
    nenhuma versão do caixa a lê, e as tags mostram as formas a prazo como "Indisponível" com ela ligada ou não);
  - o alerta `FINANCEIRO_PENDENTE` nos tipos de alerta do shared (ao lado do `BAIXA_INTERNA_MISTURADA`), na tela de Alertas com o link do
    documento e no Dashboard; ele se fecha quando o retroativo gera o que faltava;
  - os textos do ERP sobre a venda (`FormularioVenda.tsx`, aba Financeiro de `Vendas.tsx`) passam a mostrar as contas geradas com link.
- **Arquivos:** `apps/api/src/financeiro/integracao/aplicar.ts`, `apps/api/src/sync/handlers/vendas.ts`, `apps/api/src/vendas/finalizar-erp.ts`,
  `apps/api/src/formas-pagamento/formas-pagamento.controller.ts`, `packages/shared/src/{configuracoes,formas-pagamento,vendas}.ts`,
  `apps/erp-web/src/paginas/{vendas,formas-pagamento}/*.tsx`, a tela de Alertas.
- **Migrações:** nenhuma.
- **Testes:** integração com o `venda.finalizada` v1, v2 e v3 (o PDV instalado manda v1 a v3) e com a venda do ERP: chave desligada não gera
  nada; ligada gera; o reenvio (`ja_existia`) não duplica; `conta_financeira_id` gravado sem quebrar a conferência do reenvio; o crédito da
  pessoa atualizado e descendo no pull; a forma sem conta corrente: a venda aceita, o estoque baixado, o `FINANCEIRO_PENDENTE` aberto e o
  retroativo completando; o `transferido` nas duas ordens de chegada (a venda nova antes e depois do `venda.cancelada` da original) sem
  conta em dobro; a pessoa criada no caixa e a pessoa que virou alias; o `Reprocessar` de um evento em erro gerando o mesmo financeiro; a
  trava das marcas e a forma `outros` a prazo recusada; desligar recusado; a matriz de compatibilidade inteira (as tags vendem com a chave
  ligada e o financeiro nasce).
- **Pronto:** uma venda de cartão em 3× vira três parcelas a receber da adquirente com a taxa; uma "Avarias" vira despesa pelo custo.
- **Depende de:** F4-B15, F4-B5, F4-B7.
- **Feito (01/01/2027, PR-35; README da API › decisão 323, do ERP › decisão 149; sem migração, sem mudança no PDV nem no
  `Esquema.g.cs`).** Um caminho só para os três que chamam (`aplicarFinanceiroDaVenda` em
  `apps/api/src/financeiro/integracao/aplicar.ts`: o push, o ERP e, no F4-B19, o retroativo), que lê o contexto do
  gerador (inclusive o `pagamentosTransferidos` e o `contasDosOriginais`) e aplica pelo núcleo no savepoint
  `financeiro_venda`; a recusa de dado no meio vira a pendência `nucleo_recusou`. **Além do texto:** o
  `FINANCEIRO_PENDENTE` não tem "Ciente" (fecha sozinho quando o financeiro é gerado; `ALERTAS_DA_VENDA` no detalhe,
  `ALERTAS_PAINEL_VENDAS` no Dashboard com o link à venda); o detalhe da venda traz `contas` (as geradas e as religadas)
  e a aba Financeiro as mostra com o link; a coerência das marcas vale na criação (zod) e, na alteração, só no campo que
  mudou ou quando o tipo muda (a forma antiga incoerente continua editável nos outros campos); o `baixarParcela` aceita a
  baixa sem conta corrente da conta de origem `baixa_interna`, só pela integração. A base de cada conta é o valor do
  pagamento (já sem troco, decisão 322); o troco de outra forma fica como anotação para o F4-B16. **Não entrou (de outros
  blocos):** o bloqueio do limite de crédito (F4-B24; os textos da venda do ERP dizem que ele só avisa), o estorno do
  cancelamento e da devolução (F4-B17; os textos de `CancelarVenda`, `DevolverVenda` e do caixa sobre a devolução
  continuam), o botão "Ligar" e o retroativo na tela (F4-B19) e o `VERSAO_PDV_DA_CHAVE` (F4-B29). A matriz de
  compatibilidade roda com a chave ligada: o `servidor.ts` do e2e a liga antes de qualquer terminal, com o cadastro
  conferido (a "Caixa – loja" das lojas, o plano e a conta corrente das formas) e as quitadas `por_venda`
  (`ligarFinanceiro`), e o `conferir-compatibilidade.ts` recusa a tag cujas vendas não geraram conta ou ficaram com o
  `FINANCEIRO_PENDENTE`; a rodada completa dela é a do `scripts/verificar-local.sh` antes do PR.

#### F4-B16 – Consolidação por sessão, conta complementar, abertura, sangria e reforço (ERP 14.10; SYNC 10.3; D8)
- **Tamanho:** G · **Rigor:** completo (dinheiro, sincronização)
- **Entregas:**
  - gerador puro `financeiroDaSessao(sessao, vendasAplicadas, movimentos, formas)`: com `por_sessao`, **uma conta por sessão × forma
    `lanca_quitada`** (menos o `consumo_interno`), quitada no dia operacional da sessão na conta da forma (dinheiro: a "Caixa – loja"), com
    Σ dos pagamentos aprovados (menos o troco) de **todas as vendas finalizadas da sessão, canceladas ou não** (regra determinística: o
    cancelamento é sempre um documento à parte, `estorno_venda`, F4-B17, então a conta da sessão não depende de o cancelamento ter chegado
    antes ou depois do fechamento);
  - **no `caixa.fechado`** (`aplicarFechamento`, `sync/handlers/caixa.ts`): a consolidação, idempotente pela chave (sessão, forma,
    sequência), no savepoint (Padrões);
  - **venda que chega depois do fechamento** (evento atrasado, reprocessado do erro): a **conta complementar** da sessão (sequência 2, 3…)
    pelo que falta (Σ das vendas da sessão − Σ das contas da sessão já gravadas), criada na aplicação da própria venda; o
    `FECHAMENTO_EVENTOS_PENDENTES` continua como está. O retroativo, que vê todas as vendas de uma vez, gera uma conta só: por isso a
    comparação do F4-B19 é pelos **totais por sessão × forma × conta corrente**, não linha a linha;
  - **sessão fechada pela nuvem** sem `caixa.fechado` (`fechamento_forcado`): consolida no fechamento forçado; a venda dela que chegar depois
    gera a complementar;
  - **abertura, sangria e reforço** (F4-Q3), com a `financeiro.conta_destino_sangria` da loja:
    - a **abertura** (`caixa.aberto`, o movimento `abertura`): transferência conta de destino → "Caixa – loja" pelo valor da abertura
      **menos o dinheiro que o turno anterior do mesmo caixa deixou na gaveta** (zero quando ele fechou com "Zera caixa = sim" e a
      `sangria_fechamento` levou tudo; o fundo inteiro quando foi troca de turno); só a diferença positiva lança (a negativa, dinheiro que
      sumiu entre os turnos, é assunto da conferência e não lança), com `origem_id` = o `movimento_caixa` da abertura;
    - a **sangria** e o **reforço** (`caixa.sangria`/`caixa.reforco`, `aplicarMovimento`): a transferência "Caixa – loja" ↔ conta de
      destino e o `movimentos_caixa.movimento_conta_corrente_id`; a **sangria de fechamento** (`sangria_fechamento`) entra igual;
    - sem a conta de destino, nenhum dos três lança (o dinheiro nunca sai da "Caixa – loja"); o `caixa.movimento_cancelado`
      (`aplicarCancelamentoMovimento`) estorna a transferência;
  - o **dinheiro da gaveta usado para pagar despesa** (ERP 15.3) não existe hoje como movimento no caixa: fica fora (nada a ligar).
- **Arquivos:** `apps/api/src/financeiro/integracao/{sessao,movimentos-caixa}.ts`, `apps/api/src/sync/handlers/caixa.ts`,
  `apps/api/src/vendas/sessoes-caixa-comum.ts` e `apps/api/src/terminais/revogacao.ts` (onde a sessão é fechada pela nuvem).
- **Migrações:** nenhuma.
- **Testes:** integração: sessão com dinheiro, PIX e cartão (dinheiro e PIX consolidados, cartão por venda); uma venda cancelada antes e
  outra depois do fechamento (a conta da sessão igual nos dois casos, os dois `estorno_venda` à parte); a venda depois do fechamento (a
  complementar); o fechamento reenviado (nada novo); o fechamento forçado; abertura com zera caixa (transfere o fundo do cofre) e com troca
  de turno (não transfere), e a abertura maior que o fundo deixado (transfere só a diferença); sangria e reforço com e sem destino; o
  cancelamento do movimento; `por_venda` × `por_sessao` dando o mesmo total por forma e por dia; dois caixas da mesma loja fechando ao
  mesmo tempo.
- **Pronto:** o extrato da "Caixa – loja" mostra, por turno, a abertura que veio do cofre, o dinheiro do caixa, as sangrias e os reforços.
- **Depende de:** F4-B15b.
- **Feito (01/01/2027, PR-35; README da API › decisão 324, do ERP › decisão 150; sem migração, sem mudança no PDV nem no
  `Esquema.g.cs`).** Os geradores puros `financeiroDaSessao` (`sessao.ts`) e `financeiroDoMovimentoCaixa`
  (`movimentos-caixa.ts`), e a aplicação em `apps/api/src/financeiro/integracao/aplicar-caixa.ts`
  (`aplicarFinanceiroDaSessao`, `aplicarFinanceiroDoMovimento`), no padrão do `aplicarFinanceiroDaVenda` (a chave, o
  savepoint próprio, a pendência `nucleo_recusou` e o `FINANCEIRO_PENDENTE` que fecha sozinho), chamados pelos handlers
  do caixa (abertura, sangria, reforço, cancelamento do movimento e fechamento), pelo `fecharSessoesDoTerminal`
  (`sync/sessoes-caixa.ts`, onde a revogação, a substituição e o heartbeat fecham a sessão; a abertura forçada também) e
  pela venda atrasada (a complementar). O estorno da transferência é o `estornarTransferencia` do núcleo
  (`contas-correntes.ts`). **Além do texto:** o troco dado em dinheiro por outra forma (a anotação do F4-B15) sai da
  "Caixa – loja" como conta a pagar quitada no plano da forma (com `por_venda` na venda, com `por_sessao` na sessão;
  **decidida pelo dono em 01/01/2027: (A)**, D312); a forma quitada que dá troco (o cheque) lança a conta dela pelo
  recebido (o cheque de 100 numa venda de 70 é uma conta de 100 no banco, e os 30 saem da "Caixa – loja"), para o
  troco não ser descontado duas vezes, e o "Cancelar e refazer" religa também a conta do troco da original (o troco
  sai uma vez só); a gorjeta da sessão numa segunda conta da forma; o alerta da sessão e dos movimentos fica na sessão
  (`entidade = 'sessoes_caixa'`), só nos críticos de Vendas do Dashboard (não nos alertas dos terminais), com o link à
  conferência só para quem tem `fechamentos_caixa.ver`; o "deixado" da
  abertura é o `valor_caixa` do fechamento da sessão anterior do mesmo caixa (ou o `valor_recebido_anterior`, ou o fundo,
  na troca de turno). **Não entrou (de outros blocos):** o estorno da venda cancelada (F4-B17), a quebra e a sobra do
  fechamento (F4-B18) e o retroativo, com a comparação pelos totais (F4-B19). Os limites conhecidos (a abertura de um
  terminal novo antes do fechamento atrasado do anterior; o "Cancelar e refazer" entre duas sessões já consolidadas)
  estão na decisão 324. A matriz de compatibilidade roda com as duas consolidações (`E2E_CONSOLIDACAO`, alternada pelas
  tags no `compatibilidade.sh`, e um "Cofre" como destino da sangria de cada loja), e o `conferir-compatibilidade.ts`
  aceita a venda com a conta na sessão fechada, recusa o `FINANCEIRO_PENDENTE` aberto das vendas, sessões e movimentos
  e, com `por_sessao`, pede a conta de alguma sessão fechada.

#### F4-B17 – Cancelamentos, devoluções e trocas com estorno (ERP 14.10; SYNC 10.4; D113, D115, D248)
- **Tamanho:** G · **Rigor:** completo (estorno de documento, dinheiro)
- **Entregas:**
  - gerador puro do estorno, pela venda e pelo que ela gerou: as parcelas em aberto **canceladas**; as quitadas com **baixa de estorno**
    (um estorno integral por baixa, `estorno_de_id` único); a venda **consolidada na sessão** (`por_sessao`): um documento próprio
    `estorno_venda` por venda × forma (`origem_id` = a venda, `origem_item` = a forma), quitado como saída da "Caixa – loja" (ou da conta
    da forma) em "Devoluções de vendas", sem tocar na conta da sessão (duas vendas canceladas da mesma sessão são dois documentos, sem
    colidir no `estorno_de_id`); a despesa da baixa interna estornada; o `recalcularCreditoPessoa`; o pagamento `transferido` **não
    estorna nada** (a conta passou para a venda nova, F4-B15); a origem que não existe (venda de antes da integração) não estorna nada,
    sem erro (Padrões);
  - **`venda.cancelada`** forma A (`aplicarFinalizada`, `sync/handlers/cancelamento.ts`): o estorno acima, no savepoint; a exceção **O22**
    (`devolvido_em_dinheiro` numa venda de cartão): a conta da adquirente fica, e o dinheiro que sai da gaveta é uma saída da "Caixa – loja"
    em "Devoluções de vendas" (F4-Q9); forma B: nada de financeiro (a venda não chegou a existir); **cancelamento duplo**
    (`aplicarCancelamentoDuplo`): o estorno lógico não se repete (a chave do estorno já existe);
  - **cancelamento pelo ERP** (`cancelamento-erp.ts`): o mesmo estorno e o lançamento real da forma de devolução no lugar do
    `pendente_fase_4`: `dinheiro_cofre` → saída da conta escolhida (padrão: a conta de destino da sangria da loja, senão a "Caixa – loja")
    em "Devoluções de vendas"; `estorno_cartao` → a conta da adquirente cancelada ou, já paga, uma conta a pagar (origem `devolucao`, sem
    pessoa, com a conta corrente da adquirente prevista; Padrões); `estorno_pix` → saída da conta do PIX; `vale` → nada (F4-Q9); a forma
    de devolução gravada na auditoria antes da fase (`pendente_fase_4`) é lida pelo retroativo (F4-B19);
  - **devolução pelo ERP** (`devolucao-erp.ts`): o dinheiro devolvido como saída (`origem_id` = a devolução); o `a_prazo_abatido` abate as
    parcelas em aberto da venda (a última primeiro), com o recálculo do crédito; o cancelamento da devolução estorna;
  - **troca no caixa** (`troca.registrada`, `sync/handlers/trocas.ts`): a `devolucao_troca` em dinheiro sai da "Caixa – loja" (`origem_id` =
    a troca); a troca por vale não lança (F4-Q9); o **resgate do vale em dinheiro** (`vale.utilizado`) também sai (`origem_id` = o
    `movimento_vale`);
  - os textos de `CancelarVenda.tsx`, `DevolverVenda.tsx` e `Vendas.tsx` ("só registrada até a Fase 4") passam a dizer o que foi lançado.
- **Arquivos:** `apps/api/src/financeiro/integracao/estornos.ts`, `apps/api/src/sync/handlers/{cancelamento,trocas,vales}.ts`,
  `apps/api/src/vendas/{cancelamento-erp,devolucao-erp}.ts`, `apps/erp-web/src/paginas/vendas/*.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração, cada um nas duas ordens de chegada quando há corrida: cancelar venda por venda e consolidada (duas da mesma
  sessão); caderneta cancelada (parcelas canceladas, crédito devolvido, pull); cartão com O22; cancelamento duplo (ERP depois caixa e caixa
  depois ERP) sem estorno dobrado; o `transferido` sem estorno, nas duas ordens e no retroativo; a venda de antes da integração cancelada
  depois (nada, sem erro); cancelamento pelo ERP com cada forma de devolução; duas devoluções parciais da mesma venda (dois movimentos, sem
  colidir); devolução parcial a prazo; troca em dinheiro e em vale; resgate de vale; "Venda cancelada estorna baixas e cancela parcelas em
  aberto" (Definição de pronto).
- **Pronto:** o critério da Definição de pronto demonstrado nos testes, com o extrato da conta batendo depois de cada estorno.
- **Depende de:** F4-B15b, F4-B16.
- **Feito (01/01/2027, PR-35; README da API › decisão 325, do ERP › decisão 151; sem migração, sem mudança no PDV nem no
  `Esquema.g.cs`).** O gerador puro `estornoDaVenda` (`apps/api/src/financeiro/integracao/estornos.ts`) e a aplicação em
  `aplicar-estornos.ts` (`aplicarEstornoDaVenda`, `aplicarSaidaDeDevolucao`, `aplicarDevolucaoDaGaveta`,
  `estornarSaidaDeDevolucao`, `abaterAPrazoDaVenda`, `desfazerAbatimentoAPrazo`), no padrão do `aplicar.ts` e do
  `aplicar-caixa.ts` (a chave, os savepoints `financeiro_estorno` e `financeiro_devolucao`, a pendência `nucleo_recusou`,
  o `FINANCEIRO_PENDENTE` que fecha sozinho: o do estorno na venda, `financeiro_pendente_estorno:<venda>`, e o da troca e
  do resgate na sessão da gaveta), chamados pelo `venda.cancelada`, pelo cancelamento e pela devolução do ERP, pela troca
  e pelo resgate do vale. **Além do texto:** o `estorno` de cada pagamento decide (desfeito, inclusive os pendentes no
  provedor; mantido; nada; a baixa interna só desfaz a despesa, sem forma de devolução); o `estorno_venda` da
  consolidada vai pelo recebido (o `valor` menos a gorjeta mais o troco da forma quitada, como a D312), com a gorjeta
  (`<forma>:gorjeta`) voltando; **o troco não volta** (o cliente o levou: a saída do troco fica, nas duas
  consolidações, anotação `troco_fica`); a forma de crédito com parcela já recebida é a pendência `credito_recebido`, e
  a venda com o `FINANCEIRO_PENDENTE` dela sem a conta, `original_pendente` (a sessão pendente vai ter a conta, então o
  estorno sai); no ERP, a conta quitada da venda fica e só a forma de devolução sai (a forma de crédito, em qualquer
  canal, é sempre desfeita e fica fora do valor a devolver), o dinheiro do cofre e o da devolução saem da conta
  escolhida no modal (por padrão o cofre), o PIX da forma que vale na loja, a conta a pagar do cartão já pago é
  `cancelamento:<conta da venda>` (a da gorjeta em "Gorjetas a repassar"); no cancelamento duplo (ERP depois caixa) a
  gaveta que também devolveu em dinheiro sai da "Caixa – loja"; o cancelamento da devolução com a parcela abatida já
  alterada é 409 `a_prazo_alterado`; a data dos documentos é a da sessão do
  cancelamento (lida da auditoria no retroativo) ou do `cancelada_em` na loja, para o retroativo do F4-B19 achar o mesmo
  documento; no ERP (só no canal `erp`; o retroativo abre o alerta) a pendência é 422 e a transação volta inteira; o `financeiro-venda.test.ts` cancela a original do
  "Cancelar e refazer" com `transferido` (o que o PDV manda, SYNC 9.9); o detalhe da venda lista os documentos do
  estorno; o extrato mostra a outra conta na sangria, no reforço e na abertura e leva a baixa da conta da sessão ao
  fechamento; o `conferir-compatibilidade.ts` recusa também o `FINANCEIRO_PENDENTE` do estorno. **Não entrou (de outros
  blocos):** a quebra e a sobra (F4-B18) e o retroativo que gera o original e o estorno juntos da venda de antes da
  integração (F4-B19). Testes: `estornos.spec.ts` e `test/integracao/financeiro-estornos.test.ts` (os cenários da
  lista acima, com o extrato batendo depois de cada estorno).

#### F4-B18 – Quebra e sobra de caixa (ERP 14.9; SYNC 10.3 item 6; F4-Q4)
- **Tamanho:** M · **Rigor:** completo (dinheiro, grava e estorna documento)
- **Entregas:**
  - na **conferência** (`POST /sessoes-caixa/:id/conferir`, `sessoes-caixa.controller.ts`): a diferença do **dinheiro** (conferido −
    calculado) vira "Quebra de caixa" (despesa, `quebra_caixa`) ou "Sobra de caixa" (receita, `sobra_caixa`), quitada na "Caixa – loja",
    origem `fechamento_caixa`, chave (`fechamento_id`, `conferencia:<conferido_em>`) (Padrões: refazer a conferência **atualiza a mesma
    linha** de `conferencias_caixa`, então a revisão entra no `origem_item`); grava `conferencias_caixa.conta_financeira_id` (a da revisão
    atual); o **refazer** estorna a anterior (a conta continua viva, estornada) e lança a nova; a diferença zero não lança;
  - com `financeiro.lanca_quebra_automatica`: no `caixa.fechado`, a diferença que o operador contou (`fechamentos_caixa_formas`) já lança,
    chave (`fechamento_id`, `automatica:<forma>`); a primeira conferência depois **substitui** (estorna a automática e lança a sua);
  - **ERP:** o `BlocoConferencia` de `FechamentosCaixa.tsx` mostra o lançamento com link e o texto "a quebra/sobra no financeiro chega com
    a Fase 4" sai.
- **Arquivos:** `apps/api/src/financeiro/integracao/quebra-sobra.ts`, `apps/api/src/vendas/sessoes-caixa.controller.ts`,
  `apps/api/src/sync/handlers/caixa.ts`, `apps/erp-web/src/paginas/vendas/FechamentosCaixa.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração (quebra, sobra, zero; **conferir, refazer e refazer de novo**: três contas e dois estornos, sem 23505; automática
  substituída; o fechamento reenviado sem nova automática; cartão com diferença sem lançamento); vitest do bloco.
- **Pronto:** o gerente confere um caixa com R$ 5,00 faltando, e a "Caixa – loja" mostra a quebra; refazendo com o valor certo, a quebra some.
- **Depende de:** F4-B16.
- **Feito (01/01/2027, PR-35; README da API › decisão 326, do ERP › decisão 152; sem migração, sem mudança no PDV nem no
  `Esquema.g.cs`).** O gerador puro `quebraSobraDoFechamento` (`quebra-sobra.ts`, sem banco) e a aplicação
  `aplicarQuebraSobra` (`aplicar-quebra-sobra.ts`, canais `pdv`, `erp` e `retroativo`, pronta para o F4-B19): a chave
  ligada, o fechamento travado, o savepoint `financeiro_quebra` (a recusa do núcleo vira `nucleo_recusou`), a pendência
  do cadastro como 422 `financeiro_pendente` na conferência do ERP e como o `FINANCEIRO_PENDENTE` da sessão
  (`financeiro_pendente_quebra:<fechamento>`) no caixa e no retroativo, que fecha sozinho quando uma aplicação seguinte
  lança. Desvios e acréscimos: o valor é o que a conferência gravou (`conferencias_caixa_formas.diferenca`), somado
  entre as formas de dinheiro numa conta só por conferência (o `origem_item` não cabe a forma no `varchar(60)`; a
  forma vai na conta quando há uma só); o `conferido_em` vai no `origem_item` em UTC com os microssegundos; a
  automática é uma conta por forma; a data dos documentos é o dia operacional do fechamento, e o estorno é datado pelo
  núcleo (hoje na loja), como no F4-B17; o detalhe da sessão ganhou `quebraSobra` (as contas que valem agora) e o
  extrato leva a baixa e o estorno da quebra/sobra à sessão do fechamento (`sessaoCaixaId`); o `servidor.ts` do e2e
  deixa a automática desligada (o `caixa.fechado` das tags não lança nem abre pendência) e o
  `conferir-compatibilidade.ts` recusa também o `FINANCEIRO_PENDENTE` da quebra. A chave `lanca_quebra_automatica` já
  estava fixa depois de ligada a integração (`CHAVES_CONGELADAS_INTEGRACAO`, F4-B15b). A regra ficou na SYNC 10.3
  **item 6** (o título acima dizia item 4, de antes de o F4-B16 renumerar a seção). A `conta_financeira_id` gravada
  fora do canal `erp` leva o `atualizado_por_id` de quem rodou (o gatilho da versão conta a coluna; ver o F4-B19).
  Testes: `quebra-sobra.spec.ts` e `test/integracao/financeiro-quebra.test.ts` (os da lista acima, mais a loja sem a
  "Caixa – loja", a chave fixa, o extrato com o link, o alerta do caixa fechado pela conferência e a recusa do núcleo
  por um gatilho de teste no ERP, no retroativo e no caixa), e `ConferenciaCaixa.test.tsx` no ERP.

#### F4-B19 – Reprocessamento retroativo: gerar (roadmap › API; D236; F4-Q6, F4-Q7)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro, grava documento em massa)
- **Entregas:**
  - tarefa do ERP `reprocessar_financeiro` (`tarefas.registrarTipo`, com progresso e sinal; permissão `configuracoes.editar` e
    `contas_receber.criar`, F4-Q13) e o mesmo código pela CLI `db:reprocessar-financeiro` (como o `db:recalcular-saldos`,
    `apps/api/src/cli/recalcular-saldos.ts`), no modo **gerar**: percorre, em ordem, as vendas (caixa e ERP), as sessões (aberturas,
    fechamentos e as forçadas), os movimentos de caixa, os cancelamentos, as devoluções, as trocas, os resgates de vale e as conferências
    (a revisão atual de cada uma) desde a Fase 1, chama **os mesmos geradores** dos F4-B15 a F4-B18 e grava só o que falta (chaves de
    origem); **não** entram as notas e os recebimentos de antes (F4-Q7); lotes de 500 documentos com a 7300001 curta por lote
    (`MedidorTravaVersao`, F3-B66) e o recálculo de crédito por pessoa no fim de cada lote; fecha os `FINANCEIRO_PENDENTE` que completar;
  - os geradores usam a forma **como está cadastrada na hora** para o que o pagamento não retrata (dias de recebimento, conta corrente,
    plano; o pagamento só guarda `taxa_pct` e `parcelas`): para as vendas de antes da integração isso é o certo (o checklist manda
    conferir as formas antes de ligar), e para as que já têm conta vale o snapshot gravado nela;
  - **ligar a integração** (F4-Q6): em Configurações › Financeiro, o botão "Ligar a integração automática" mostra o checklist (contas das
    formas, conta de destino, "Caixa – loja" de cada loja, as chaves que vão congelar), liga a chave e oferece "Gerar o financeiro do
    passado" (a tarefa); a tela mostra a última execução;
  - a ordem com a integração online: a tarefa pega a mesma trava da aplicação por lote, então um evento que chega no meio não duplica (a
    chave de origem vale para os dois);
  - a quebra/sobra (`aplicarQuebraSobra`, canal `retroativo`, do F4-B18) passa a `origem` com o `usuarioId` de quem pediu a tarefa:
    quando ela grava a `conferencias_caixa.conta_financeira_id`, o gatilho da versão sobe a versão da conferência, e a linha leva esse
    `atualizado_por_id` (nulo pela CLI com a origem `sistema`), para o 409 do gerente com a tela aberta dizer quem mudou (README da API ›
    decisão 326; tirar a coluna da versão pediria migração).
- **Arquivos:** `apps/api/src/financeiro/integracao/retroativo.ts`, `apps/api/src/cli/reprocessar-financeiro.ts`, `apps/api/package.json`
  (script `db:reprocessar-financeiro`), `infra/producao/implantar.sh` (subcomando, se o dono preferir pela VPS), `packages/shared/src/tarefas.ts`,
  `apps/erp-web/src/paginas/configuracoes/AbaFinanceiro.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração: rodar o retroativo duas vezes (nada novo); rodar com eventos chegando no meio; a baixa interna antiga (v3 de
  antes da fase) virando despesa; as parcelas vencidas Atrasadas; o `FINANCEIRO_PENDENTE` fechado depois de corrigida a forma; a venda de
  antes da integração cancelada depois (original e estorno juntos); a carga com a massa do F3-B66 no limite de produção (tempo e a trava
  medidos e registrados).
- **Pronto:** o passado gerado por uma tarefa idempotente.
- **Depende de:** F4-B15b..B18.
- **Feito (01/01/2027, PR-35; README da API › decisão 327, do ERP › decisão 153; sem migração, sem mudança
  no PDV).** Desvios e acréscimos: sem subcomando no `implantar.sh` (o `implantar.sh tarefa reprocessar-financeiro`
  genérico já roda o comando compilado); a tarefa fica em `retroativo-tarefa.ts` e as rotas em
  `financeiro/integracao.controller.ts` (`GET /financeiro/integracao`, o estado com o checklist e a última execução, e
  `POST /financeiro/integracao/reprocessar`, 202, uma por empresa de cada vez, 409); a aba Financeiro sai do
  `Configuracoes.tsx` para o `AbaFinanceiro.tsx`. As listas de cada fase (`consultaDaFase`) ficam separadas da
  gravação para o F4-B19b. O a prazo abatido pela devolução do ERP não tem chave de origem: o retroativo abate só a
  devolução sem registro de abatimento e grava o seu na auditoria da devolução (`editar`), que o cancelamento dela
  passa a ler; a devolução do ERP passa a datar pelo dia dela na loja (`lerDiaNaLoja`), não pelo "hoje". A saída da
  devolução do ERP sem conta, que no online é 422, no retroativo abre o `FINANCEIRO_PENDENTE` da devolução na venda. A
  venda cancelada consolidada na sessão ainda sem conta estorna de novo na fase dos cancelamentos, depois das sessões.
  Os lotes ficaram em **100** documentos, não 500: na carga (a massa do F3-B66, 8.000 vendas) o tempo total é o mesmo,
  mas com 500 a 7300001 fica presa uns 2,3 s por lote (p95) e a venda online espera junto; com 100, uns 0,5 s (README da
  API › decisão 327). Fica de fora: a devolução da gaveta num cancelamento duplo (o `estorno_venda` do caixa não guarda a
  venda).

#### F4-B19b – Reprocessamento retroativo: conferir e a comparação automática
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:**
  - o modo **conferir** da mesma tarefa e da CLI: recalcula o esperado de cada documento e compara com o gravado sem gravar nada, **pelos
    totais normalizados** (por documento nas contas por venda: valores, parcelas, vencimentos e baixas; por **sessão × forma × conta
    corrente** na consolidação, porque o online pode ter a conta da sessão e as complementares e o retroativo gera uma só; pelo **líquido
    da quebra/sobra** por sessão, porque o online guarda a sequência de conferências estornadas e o retroativo só vê a última); o
    resultado é a lista de diferenças (exportável) e um resumo por loja × dia × forma; o botão "Conferir" na aba Financeiro.
- **Arquivos:** `apps/api/src/financeiro/integracao/{retroativo,comparacao}.ts`, `apps/erp-web/src/paginas/configuracoes/AbaFinanceiro.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração, a **comparação automática** da Definição de pronto: (1) com a chave ligada, aplicar uma massa de eventos (vendas v1
  a v3 de dois caixas, ERP, cancelamentos antes e depois do fechamento e nas duas ordens, `transferido`, devolução, troca, abertura com
  zera caixa e troca de turno, sangria, reforço, fechamento, venda depois do fechamento, conferência refeita, baixa interna) e guardar o
  financeiro gerado online; (2) apagar o financeiro e as projeções; (3) rodar o retroativo; (4) o conjunto **normalizado** é igual ao de
  (1), e o modo conferir não acha diferença; mais: uma diferença forjada achada pelo conferir; a chave congelada impedindo a troca de
  `por_sessao` para `por_venda` no meio.
- **Pronto:** "O reprocessamento retroativo gera exatamente o mesmo financeiro que a integração online geraria (comparação automática)",
  com a normalização escrita no README da API.
- **Depende de:** F4-B19.
- **Feito (01/01/2027, PR-35; README da API › decisão 328, do ERP › decisão 154; sem migração, sem mudança no PDV).**
  O conferir é o `conferirFinanceiro` do `retroativo.ts` (`parametros.modo = 'conferir'`, `POST
  /financeiro/integracao/conferir` e `db:reprocessar-financeiro --conferir`), numa transação só leitura (repeatable
  read, sem a 7300001): as partes de leitura dos geradores viraram `planejar*`, que o online continua chamando antes de
  gravar, e o esperado é o que o retroativo geraria num financeiro vazio; a normalização está no `comparacao.ts`. O
  Exportar é uma rota da API (`GET /financeiro/integracao/conferencias/:tarefaId/exportar`, CSV ou XLSX, pelo padrão de
  exportação do ERP), e o estado traz a `ultimaConferencia` ao lado da `ultimaExecucao`. O teste
  (`financeiro-comparacao.test.ts`) apaga o financeiro por uma conexão com `session_replication_role = replica` (os
  triggers de imutável da 0036), no mesmo banco. A comparação não achou diferença real entre o online e o retroativo;
  as exceções normalizadas (a conferência refeita, a complementar, o `transferido`, o movimento cancelado, o a prazo
  abatido, a devolução do cartão) estão na decisão 328, e a **lacuna conhecida** do cancelamento duplo (a saída da
  gaveta pela linha `estorno_venda` do caixa, que não guarda a venda) ficou fora dos dois lados, documentada, sem
  vínculo inventado.

#### F4-B20 – Teste do fechamento mensal (Definição de pronto nº 1)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:** um teste de integração com **um mês simulado** de uma loja (dois caixas, 30 dias, todas as formas, cancelamentos, trocas,
  sangrias, reforços, quebras; **vários dias com "Zera caixa = sim" e outros com troca de turno**; uma loja de treino ao lado) que confere:
  (a) total de vendas por forma de pagamento (pela condição dos relatórios, `VENDA_CONTA`, fora a baixa interna) = total das contas a
  receber geradas por forma, menos os `estorno_venda`; (b) saldo da "Caixa – loja" = saldo inicial + **Σ das aberturas transferidas do
  cofre** + vendas em dinheiro (menos troco) + recebimentos de crediário em dinheiro + reforços − sangrias (inclusive as de fechamento)
  − devoluções em dinheiro ± quebra/sobra (F4-Q3, F4-Q4, F4-Q9), e o do cofre fechando com o inverso das transferências; (c) o relatório
  "Vendas por forma de pagamento" e o "Fechamento de caixa" do PR-REL batem com o financeiro; (d) nada da loja de treino nos totais. O
  roteiro do mês **real** comparado ao Nuvem3 é do F4-B30.
- **Arquivos:** `apps/api/test/integracao/financeiro-mes.test.ts` (e a massa em `apps/api/test/massa/`).
- **Migrações:** nenhuma.
- **Testes:** o próprio; roda nos dois Postgres.
- **Pronto:** a primeira metade do critério nº 1 da Definição de pronto demonstrada na sessão.
- **Depende de:** F4-B19b.
- **Feito (01/01/2027, PR-35; README da API › decisão 329; sem migração, sem mudança no PDV nem no ERP).** O mês
  (`financeiro-mes.test.ts`) vai pelo push real e pelas rotas do ERP com os construtores de eventos extraídos do teste
  da comparação para `test/massa/caixa-pdv.ts` (`massaCaixa`, com o dia operacional e o relógio do turno), e guarda o
  **livro da loja** em `dec`, sem ler o financeiro. "Todas as formas" = as do seed (dinheiro, PIX, débito, crédito à
  vista e parcelado, VA e VR, caderneta, crédito do funcionário, Vale Compra, Avarias; o boleto numa venda do ERP; a
  "Baixas de utilização em loja" tem a regra da Avarias) e um "Cheque" com "Dá troco" criado pelo teste, para o troco
  em dinheiro dado por outra forma. (a) fecha nas duas lojas pela `VENDA_CONTA`/`PAGAMENTO_CONTA` importadas do
  `comum-vendas.ts`, com a exceção explícita do **vale** (o pagamento em vale fica fora das contas a receber: a
  contrapartida é o saldo do vale, D302; relatório − vale = financeiro, e o vale contra a utilização gravada); (b)
  fecha termo a termo pelo extrato da "Caixa – loja" (o troco de outra forma num termo próprio) e do cofre; (c) pelas rotas
  dos dois relatórios e pela listagem de Contas a receber; (d) a loja de treino só aparece com o filtro; e o "Conferir"
  do mês dá zero diferença. O mês **achou um defeito no conferir** do F4-B19b: o total esperado da conta era Σ (valor +
  acréscimo − desconto), e o núcleo grava Σ valor, então toda venda no cartão com taxa saía como `divergente`;
  corrigido em `comparacao.ts` (`totalParcelas`) e fixado em `comparacao.spec.ts`. Cerca de 45 s no PostgreSQL 16 e
  47 s no 18 (sem limite no plano; o `testTimeout` do teste é 240 s). O teste do retroativo ficou com os construtores
  dele.

### PR-36 – Crédito na nuvem

**Decisões que este PR aplica:** F4-Q2 (D9) do lado da nuvem, F4-Q10 a F4-Q12. **No dia do merge:** o PDV instalado não vê nada novo:
os eventos `crediario.*` ficam com `anunciada: false`, as rotas de crédito respondem só a quem chamá-las (nenhuma versão instalada chama) e
a tabela `reservas_credito` não desce. A tarefa diária de atraso passa a rodar (sem efeito enquanto não houver parcela a prazo). Ordem:
F4-B21 → F4-B22 → F4-B23 → F4-B23b → F4-B24 → F4-B25 → F4-B25b.

#### F4-B21 – Esquema e contratos do crédito no caixa (MD 3.9.9, 3.12.4, 3.12.5; SYNC 9.25)
- **Tamanho:** M · **Rigor:** completo (migração, protocolo com o PDV)
- **Entregas:**
  - **migração** (a próxima livre: a 0037 ficou com o F4-B8, então a `0038` ou seguinte): `reservas_credito` (MD 3.9.9, **com `venda_id`**, como a SYNC 14.1 e a
    `reservas_vale`; `pagamento_venda_id` único; `status` `ativa`/`consumida`/`liberada`/`expirada` e `em_uso_desde`, **o mesmo desenho
    do vale**, sem um estado `em_uso`; `expira_em`, `terminal_id`, `loja_id`, `pessoa_id`, `valor`, `requisicao_id`),
    `recebimentos_crediario` e `pagamentos_recebimento_crediario` (MD 3.12.4/3.12.5, **com os nomes da SYNC 9.25**: `cancelado` boolean,
    `cancelado_em`, `cancelado_por_id`, `motivo_cancelamento`, `sessao_caixa_cancelamento_id` gravado do payload, `parcelas jsonb`,
    `valor_total`, `valor_juros`, `valor_multa`, `valor_desconto`, `saldo_local_antes`, mais o `excedente` calculado pela nuvem
    (F4-Q10); os pagamentos com a estrutura de `pagamentos_venda`, inclusive `status` e `estorno`), com as tabelas de movimento no
    `Esquema.g.cs` (papel Movimento; o PDV mapeia as dele no F4-B28), triggers de versão, imutabilidade e auditoria (molde do
    `tg_movimentos_caixa_imutavel` de `0012_vendas_caixa.sql`);
  - a **preparação da migração dele** (a 0038 ou seguinte) faz o `validate constraint` das FKs `not valid` da 0036 (F4-B1b);
  - **contratos** em `packages/shared/src/sync/eventos.ts`, **iguais à SYNC 9.25**: `crediario.recebido` v1 (`recebimentos_crediario` com
    `parcelas[]` na ordem do caixa, os `pagamentos_recebimento_crediario` `dinheiro`/`pix`/`cartao_*` com o troco, a pessoa, o terminal,
    a sessão e o `saldo_local_antes`, só payload, o saldo que o caixa via) e `crediario.recebimento_cancelado` v1 (o recebimento só com as
    colunas de cancelamento, o `sessao_caixa_cancelamento_id` e os pagamentos com `status = "estornado"` e `estorno`, a lista da 9.9);
    `pdv.crediario.receber` e `pdv.crediario.desconto_juros` já existem no catálogo de permissões (`packages/shared/src/permissoes.ts:273-274`);
  - **liberação nova** `limite_credito` em `ACOES_LIBERACAO_VENDA` (`eventos.ts:225-238`; texto livre, nunca recusa a venda) e as
    **ações de auditoria** novas do caixa (crédito liberado, senha do cliente bloqueada, recebimento cancelado) no catálogo da API, cada
    lista no seu lugar (Padrões); os `tipo` da `movimentos_caixa`/`TIPOS_MOVIMENTO_CAIXA` não mudam (o recebimento é tabela própria);
  - `pnpm --filter api gerar:esquema-pdv` e `verificar:esquema-pdv`.
- **Arquivos:** `apps/api/src/database/empresa/schema/{financeiro,caixa}.ts`, `apps/api/drizzle/empresa/0038_*.sql` (ou a próxima livre),
  `apps/api/src/database/migracoes/preparacoes-empresa.ts`, `packages/shared/src/{sync/eventos,enums}.ts`,
  `apps/pdv/src/GenesisPDV.Data/Esquema.g.cs` (gerado).
- **Migrações:** empresa `0038` ou a próxima livre (a 0037 é a compensação do F4-B8).
- **Testes:** integração (CHECKs, únicos, imutabilidade, o trigger da sessão, o `validate` da preparação idempotente); unitários do zod
  com os casos da PDV 16.13 (valor acima, parcela repetida, dinheiro com troco) e o exemplo da SYNC 9.25 aceito como está; a matriz
  inteira: **cada tag (o próprio código dela) contra a API desta árvore com a integração ligada**, vendendo e sincronizando sem tocar nas
  tabelas novas.
- **Pronto:** contratos e tabelas prontos para os handlers, sem nada anunciado.
- **Pendência do F4-B2 (revisão):** o `alocarRecebimento` exige, por parcela, o `inicioJuros`, os `jurosPagosPeriodo` e a
  `multaPaga` (`resumoBaixas`; README da API › decisão 308), e o espelho `parcelas_credito_pessoas` (MD 3.5.5) não os tem: sem
  eles o caixa cobraria de novo os juros desde o vencimento e a multa da parcela que já teve baixa parcial, e o F4-B25 grava o
  que o caixa calculou. Recomendação: três colunas novas no espelho (`inicio_juros date`, `juros_pagos_periodo` e `multa_paga
  numeric(15,2)`), calculadas pela nuvem com o `resumoBaixas` na mesma transação da baixa (F4-B22) e no `Esquema.g.cs`; o PDV
  instalado ignora as colunas que não conhece (conferir na matriz). Muda o protocolo do espelho: registrar como pergunta ao dono
  (ou padrão até a confirmação) se o desenho for outro.
- **Depende de:** F4-B1b, F4-B2.
- **Feito (02/01/2027, PR-36; README da API › decisão 331, do PDV › decisão 152; migração empresa `0038_credito_caixa`,
  migração EF `CreditoParcelas`; D313 = a recomendação da pendência, padrão até a confirmação do dono).** As três tabelas
  em `src/database/empresa/schema/credito-caixa.ts`, com a versão local, a imutabilidade (o recebimento livre só no
  cancelamento e no `excedente`; o pagamento no `status` e na `conta_financeira_id`), a exclusão proibida e dois triggers
  próprios: o recebimento **nasce sem cancelamento** e o cancelamento é de mão única, só com a sessão do cancelamento do
  **mesmo terminal** (o turno seguinte pode cancelar). O `saldo_local_antes`, o `sessao_caixa_cancelamento_id` e o
  `excedente` são colunas da nuvem fora do payload. A "auditoria" do molde é o catálogo: não há trigger de auditoria no
  banco (a auditoria é da aplicação); as três ações novas ficam em `ACOES_AUDITORIA_FASE4`. O `tipo_forma` do pagamento
  fica em dinheiro, PIX e cartão (`TIPOS_FORMA_RECEBIMENTO_CREDIARIO`), o troco só no dinheiro. A pendência do F4-B2
  resolvida como recomendado: as três colunas no espelho, com nulo e zeros até o F4-B22, e o PDV com as colunas na
  entidade e o cursor do `pessoas` de volta na migração EF (os testes de atualização das releases publicadas passam a
  esperar a `CreditoParcelas`). Fora daqui: os handlers (F4-B25), as rotas de reserva (F4-B23), o cálculo das colunas
  (F4-B22) e o fluxo no caixa (F4-B26 a F4-B28).

#### F4-B22 – Projeção do crédito e tarefa diária de atraso (MD 3.5.3, 3.5.5; roadmap › API)
- **Tamanho:** M · **Rigor:** completo (sincronização, tarefa agendada)
- **Entregas:**
  - a tarefa diária `genesis-credito-atraso` às 04:43 de Brasília (cron `43 7 * * *` em UTC, Padrões), por empresa: só para as pessoas
    com parcela a receber a prazo que **venceu desde o último `calculado_em`** (o `saldo_vencido` muda uma vez por parcela), chama o
    `recalcularCreditoPessoa`, que grava o `saldo_vencido`, o `maior_atraso_dias` de agora e o `calculado_em`, em lotes com a 7300001
    curta e o toque da pessoa; quem não teve parcela vencendo **não ganha versão** (o atraso de hoje é derivado, Padrões: `maior_atraso_dias
    + dias desde calculado_em`; o bloqueio, atraso > `dias_bloqueio_atraso`, também derivado, sem coluna nova);
  - mudar a `financeiro.dias_bloqueio_atraso` ou o `limite_credito_padrao` **não** dispara recálculo (as duas descem e são lidas na hora;
    Padrões); o `pessoas.bloqueada_credito` manual não é tocado;
  - a CLI `db:recalcular-credito` para reconstruir as projeções de uma empresa (molde do `recalcular-saldos`), usada também pelo
    reprocessamento retroativo (F4-B19);
  - a fila nova em `FILAS`/`OPCOES_FILAS` e na Prontidão (`FILAS_DA_PLATAFORMA`).
- **Arquivos:** `apps/api/src/financeiro/credito-atraso.ts`, `apps/api/src/cli/recalcular-credito.ts`, `apps/api/src/infra/fila.ts`,
  `apps/api/src/servicos.ts`, `apps/api/src/implantacao/prontidao.ts`.
- **Migrações:** nenhuma.
- **Testes:** integração com o relógio falso (a parcela vence, a tarefa grava o vencido; nos dias seguintes **nenhuma versão nova**, e o
  atraso derivado cresce; passa dos dias de bloqueio, bloqueia na leitura (no dia N não, no N+1 sim); paga, desbloqueia na hora pela
  baixa, sem esperar a tarefa); duas execuções no mesmo dia sem versão nova; duas instâncias; o pull do caixa recebendo a mudança; o
  cliente só com o limite padrão: desce quando tem compra na loja ou "Manter no PDV", não desce sem motivo (Padrões, relevância); a carga
  com a massa de pessoas do F3-B66 (tempo e trava medidos).
- **Pronto:** o cliente com parcela de 31 dias de atraso aparece bloqueado no caixa (pelo espelho e pela regra derivada).
- **Pendência do F4-B2 (revisão):** a projeção `parcelas_credito_pessoas` leva o início dos juros, os juros pagos no período e a
  multa paga de cada parcela (pelo `resumoBaixas`, na baixa e no estorno), como o F4-B21 decidir; o teste: a baixa parcial no
  escritório e o espelho do caixa com os três atualizados.
- **Depende de:** F4-B3, F4-B21.
- **Feito (02/01/2027, PR-36; README da API › decisão 332; sem migração).** A tarefa `genesis-credito-atraso` (`CreditoAtraso`,
  às 04:43 de Brasília, com a trava consultiva no controle e a fila na Prontidão) escolhe as candidatas pela parcela de crédito aberta
  com `vencimento < hoje` e `vencimento >=` o dia do `calculado_em`, no fuso da loja da conta, ou sem a linha viva do saldo, e as
  refaz em lotes de **25** (não 50: a carga mostrou a 7300001 dobrando sem ganho no total) lidos sob a trava, em ordem de id e pela
  chave. O mesmo percurso serve ao `db:recalcular-credito` (todas as pessoas do crédito; sem `--corrigir` só confere, com `rollback`),
  que roda **uma vez depois da implantação** (`--todas --corrigir`) para preencher a base dos juros das linhas que já têm baixa
  parcial. A pendência do F4-B2 entrou no `recalcularCreditoPessoa` (as baixas das parcelas abertas numa consulta, o `resumoBaixas`
  por parcela, os três no "mudou"), então a baixa e o estorno já atualizam o espelho na transação deles. Acréscimo: a carga
  `carga:credito-atraso` (20.000 pessoas: reconstrução 187 s com a trava p95 310 ms; o dia seguinte refez só as 2.000 que venceram
  em 20,7 s; a segunda execução 0,1 s). Desvio: o "Manter no PDV" do teste do pull é a relevância `manual` (não há coluna na pessoa),
  como no cadastro; e a `dias_atraso` do espelho não é regravada todo dia (só junto com outra coluna, como o `maior_atraso_dias`).
  Da revisão: o `calculado_em` é gravado com o `now()` do Postgres (o instante do "hoje" que decidiu o vencido), para a transação que
  atravessa a meia-noite da loja não tirar a parcela daquele dia das candidatas; a regra da parcela aberta é uma só
  (`PARCELA_DE_CREDITO_ABERTA` de `credito-pessoas.ts`) no recálculo e nas duas consultas; os testes cobrem a trava consultiva presa
  por outra conexão e o comando de verdade com os códigos de saída; e o `recalcular-credito` entrou na operação da VPS
  (`infra/producao/README.md`) e no "Próximo passo" do andamento.

#### F4-B23 – Consulta e reserva de crédito online (SYNC 14.1; MD 3.9.9; roadmap › API; F4-Q12)
- **Tamanho:** M/G · **Rigor:** completo (sincronização, concorrência, dinheiro)
- **Entregas:** rotas em `apps/api/src/sync/online/credito-online.ts`, **cópia do desenho de `vales-online.ts`** nos pontos abaixo,
  autenticadas pelo terminal, com a idempotência por `requisicoes_terminal` (`atenderOnline`) e o limite de chamadas:
  - `GET /sync/consultas/pessoas/:id/credito` → `{limite, saldo_aberto, reservado, disponivel, saldo_vencido, maior_atraso_dias, atraso,
    bloqueada, calculado_em}` (o `atraso` e o `bloqueada` derivados, Padrões; o `reservado` = Σ das reservas **`ativa` com
    `expira_em > now()`** de **outros** pagamentos, o filtro do vale); o id que virou alias responde pela pessoa canônica e o
    desconhecido devolve 404 sem `detalhes` (Padrões);
  - `POST …/credito/reservar` `{venda_id, pagamento_venda_id, valor}`, na ordem do vale: as conferências que não travam (pessoa ativa,
    forma, bloqueio) primeiro; depois a trava **da linha da pessoa** (`select … from pessoas where id = $1 for no key update`), **sem**
    `for update` nem criação em `saldos_credito_pessoas` (a tabela desce e o `fn_versao` dela pega a 7300001: criar ou alterar a linha
    na rota faria linha → 7300001 enquanto o push faz 7300001 → linha, o deadlock; Padrões); o saldo é lido sem criá-lo (sem linha = 0);
    depois o `for update` da reserva do mesmo pagamento, com `RESERVA_DIVERGENTE` se ela é de outro terminal, outra venda ou outra
    pessoa; recusa com `consumida` quando já existe `pagamento_venda`/`parcela_venda` gravado na nuvem para o `pagamento_venda_id` (o vale
    recusa pela utilização em `movimentos_vale`); grava só `reservas_credito` (`ativa`, `expira_em = now() + 10 min`), por isso a rota
    **não** declara `travaVersao` (decisão 225); acima do disponível, 409 `LIMITE_CREDITO_INSUFICIENTE {disponivel}`; bloqueada, 409
    `CREDITO_BLOQUEADO`; a mesma `X-Requisicao-Id` devolve a mesma resposta; o mesmo pagamento do mesmo terminal refaz a reserva com o
    valor novo;
  - `PUT …/credito/reservas/:pagamento_venda_id/em-uso` (o pagamento foi gravado no caixa): `em_uso_desde` e `expira_em` até
    `pdv.dias_max_offline` (7 dias com a chave vazia), e **revive** a reserva já expirada se o disponível ainda a cobre, como o `emUso`
    do vale; a consumida fica como está;
  - `DELETE …/credito/reservas/:pagamento_venda_id` (o operador removeu o pagamento): a `ativa` passa a `liberada`;
  - os erros novos no catálogo de erros do shared (`packages/shared/src/erros.ts`).
- **Arquivos:** `apps/api/src/sync/online/credito-online.ts`, `packages/shared/src/{sync/contratos,erros}.ts`.
- **Migrações:** nenhuma.
- **Testes:** integração, espelhados dos do vale: **duas reservas ao mesmo tempo** para o mesmo cliente com limite para só uma (uma
  aceita, a outra 409 com o disponível); **a reserva concorrente com um push** que grava a venda a prazo da mesma pessoa (sem deadlock, o
  disponível certo nas duas ordens); a reserva expirada fora do reservado; o em-uso reviveu a expirada; o `RESERVA_DIVERGENTE`; a
  recusa da já consumida; o `DELETE` liberando; a mesma requisição repetida; o limite de chamadas; terminal de outra empresa recusado;
  pessoa sem linha de saldo (nada criado); alias e id desconhecido.
- **Pronto:** a consulta e a reserva respondem como as do vale.
- **Depende de:** F4-B21, F4-B22.
- **Feito (02/01/2027, PR-36; README da API › decisão 333; sem migração, sem mudança no PDV nem no ERP).** As quatro rotas em
  `credito-online.ts`, no desenho do vale (a admissão, o limite por minuto, o `atenderOnline` sem `travaVersao`), registradas no
  `sync.controller.ts` e no `servicos.ts`; os zod em `packages/shared/src/sync/consultas-online.ts`. A consulta devolve, além do
  pedido, o `pessoa_id` canônico, o `limite_proprio`, o `dias_bloqueio_atraso`, o `motivo_bloqueio` e a `versao`; a resposta da
  reserva traz a reserva e o crédito depois dela. O bloqueio é a pessoa inativa ou excluída (`inativa`), o `bloqueada_credito`
  (`manual`), o atraso (`atraso`) e o crédito de funcionário sem a categoria (`nao_funcionario`), pela `forma_pagamento_id`
  **opcional** no corpo (a forma que não é de crédito é 400). A trava é a linha da pessoa `for no key update` e depois a da reserva;
  a linha do saldo só é lida. O em-uso também revive a já `expirada` e, ao reviver, repete as recusas da reserva nova (o bloqueio e
  o disponível); a `liberada` é `RESERVA_DIVERGENTE`. Desvios: os dois erros novos (`LIMITE_CREDITO_INSUFICIENTE` e
  `CREDITO_BLOQUEADO`, 409) ficam no `CODIGOS_SYNC` da API e na SYNC 2.5, como os do vale, e não no `CODIGOS_ERRO` do shared (o
  contrato do ERP); os contratos ficam com os do vale em `consultas-online.ts`, não em `sync/contratos`; as fixtures
  compartilhadas chegam com o cliente do PDV (F4-B26), porque o `ContratosTests` do PDV exige um record para cada fixture. O teste
  do push nas duas ordens fixa a vez por uma trava **depois** da linha da pessoa (a do saldo ou a da reserva): o push já tem a
  pessoa em `for key share` (as FKs da venda e da conta) quando pede a `for no key update`, e o Postgres não guarda a fila para quem
  já tem trava na linha, então prender a própria linha no teste não decide quem vai primeiro (as duas ordens estão certas).
  O consumo, a expiração por minuto e o heartbeat ficam no F4-B23b (até lá a vencida sai do reservado pela soma; feitos
  no F4-B23b, decisão 334).

#### F4-B23b – Reserva de crédito: consumo, heartbeat e expiração
- **Tamanho:** M · **Rigor:** completo (sincronização, concorrência)
- **Entregas:**
  - **consumo** no `venda.finalizada` (F4-B15b): a reserva do `pagamento_venda_id` vira `consumida` na mesma transação, depois da trava da
    pessoa (7300001 → pessoa, Padrões); o `venda.cancelada` forma B libera a reserva da venda (`venda_id`) que não existiu;
  - **expiração** na `manutencao-online.ts` (a tarefa por minuto), com `for update skip locked`, igual à `expirarReservasVencidas` do vale:
    as `ativa` com `expira_em` vencido passam a `expirada`;
  - **heartbeat:** `reservas_credito_em_uso` (`packages/shared/src/sync/contratos.ts`, ao lado de `reservas_vale_em_uso`, com o mesmo
    máximo, opcional com padrão `[]`: o PDV instalado não manda), que estende **só as reservas vivas** deste terminal com esses pagamentos
    (como o `estenderReservasEmUso`), numa transação à parte.
- **Arquivos:** `apps/api/src/sync/online/{credito-online,manutencao-online}.ts`, `apps/api/src/sync/heartbeat.ts`,
  `apps/api/src/sync/handlers/{vendas,cancelamento}.ts`, `packages/shared/src/sync/contratos.ts`.
- **Migrações:** nenhuma.
- **Testes:** integração: a reserva consumida pela venda; a abandonada expirando em 10 min (relógio falso); duas instâncias da expiração
  (o `skip locked`); o em-uso e o heartbeat estendendo, e o heartbeat sem estender a expirada; a forma B liberando pelo `venda_id`; a
  matriz (o heartbeat das tags sem o campo novo).
- **Pronto:** a metade "nuvem" do critério dos dois caixas da Definição de pronto demonstrada na integração.
- **Depende de:** F4-B23, F4-B15b.
- **Feito (02/01/2027, PR-36; README da API › decisão 334; sem migração, sem mudança no PDV nem no ERP).** O consumo
  (`consumirReservasCredito`) vai **no fim** do `venda.finalizada` (qualquer versão), depois do financeiro e da
  relevância `compra`, as escritas que tomam a linha da pessoa: as pessoas das reservas travadas em ordem de id, depois
  as reservas; consome a `ativa` e também a vencida ou `expirada` (como o vale), a `liberada` fica, e vale com a
  integração do financeiro desligada. A forma B libera pela venda e pelos pagamentos (`liberarReservasCreditoDaVenda`),
  depois das do vale. A expiração entra no mesmo `ManutencaoOnline` (lotes de 5.000, `skip locked`, sem travar a
  pessoa). O `reservas_credito_em_uso` do heartbeat estende só as vivas do terminal, numa transação à parte depois da do
  vale; a fixture `heartbeat.requisicao.json` não muda (o campo entra no record do PDV com o cliente, F4-B26). Acréscimo:
  o teste do consumo ao mesmo tempo que a reserva refeita do mesmo pagamento (sem deadlock, a refeita consumida).
  Fica registrada a janela da reserva gravada pela rota enquanto o push do mesmo pagamento não fez commit: ela fica
  `ativa` até vencer (o disponível menor que o real por até 10 min, nunca maior). Da revisão: com o financeiro da venda
  `pendente` (o `FINANCEIRO_PENDENTE`, sem conta) o push **não consome** (a reserva segue segurando o limite até vencer)
  e o retroativo que gera a conta consome (`consumirReservasCreditoDaVenda`); a pendência que dura mais que a reserva
  deixa o disponível maior que o real até o reprocessamento (a venda pendente já ficava fora do saldo aberto). Testes
  acrescentados: a venda com o financeiro pendente e o retroativo, a chave desligada com a v1 e a v2, e a forma B pelo
  pagamento do payload com outro `venda_id` e a auditoria da cancelada.

#### F4-B24 – Reconciliação `LIMITE_CREDITO_EXCEDIDO` e o limite na venda do ERP (SYNC 14.3; ERP 7.2; F4-Q11)
- **Tamanho:** M · **Rigor:** completo (sincronização, permissões)
- **Entregas:**
  - no `venda.finalizada` com pagamento a prazo (crediário, crédito de funcionário, boleto): depois de gravar, se o saldo aberto da pessoa
    passou do limite, o alerta `LIMITE_CREDITO_EXCEDIDO` (`info` quando a venda trouxe a liberação `limite_credito`, `aviso` sem ela; sem
    reserva quando o caixa estava offline), com a venda, a pessoa, o limite e o excedido; a nuvem **nunca recusa** a venda (SYNC 14.3); o
    alerta se fecha sozinho quando o saldo volta para dentro do limite (o recálculo do crédito confere);
  - a venda do ERP (`finalizar-erp.ts`, F4-Q11): o aviso da D246 vira **bloqueio** acima do disponível (422 `LIMITE_CREDITO_EXCEDIDO` com o
    disponível), e quem tem `pessoas.editar_credito` passa com `confirmar_limite: true` e auditoria; o `FormularioVenda.tsx` mostra o
    disponível e o botão "Vender assim mesmo" só para quem pode;
  - o alerta na tela de Alertas com o link para a venda e a pessoa (os tipos de alerta do shared ganham o novo).
- **Arquivos:** `apps/api/src/financeiro/integracao/limite-credito.ts`, `apps/api/src/sync/handlers/vendas.ts`, `apps/api/src/vendas/finalizar-erp.ts`,
  `packages/shared/src/vendas.ts` (os tipos de alerta, ao lado do `BAIXA_INTERNA_MISTURADA`), `apps/erp-web/src/paginas/vendas/FormularioVenda.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração (venda offline acima do limite → alerta `aviso`; com a liberação → `info`; dentro do limite → nada; o fechamento
  automático do alerta; a venda do ERP bloqueada, liberada com a permissão e com a confirmação); vitest do formulário.
- **Pronto:** "LIMITE_CREDITO_EXCEDIDO" gerado e fechado nos testes; o escritório não vende fiado além do limite sem permissão.
- **Depende de:** F4-B15b, F4-B23b.
- **Feito (02/01/2027, PR-36; README da API › decisão 335, do ERP › decisão 155; sem migração, sem mudança no PDV).**
  O alerta é **um aberto por pessoa** (`entidade = 'pessoas'`, chave `limite_credito_excedido:<pessoa>`), com as vendas
  envolvidas em `dados.vendas` (as 20 mais recentes, com o caixa, o terminal, a liberação e a reserva consumida): a venda
  seguinte acima do limite entra nele e refaz o saldo e o excedido; `info` enquanto todas vieram com a liberação (ou a
  confirmação do ERP), `aviso` a partir da primeira sem ela (cumulativo, `dados.alguma_sem_liberacao`: não volta a
  `info` quando a lista gira). Sai só com o financeiro da venda `gerado`. Fecha sozinho pelo `recalcularCreditoPessoa`
  (a baixa, o estorno, o cancelamento, a tarefa do atraso, o retroativo) e pelo `PUT /pessoas` que muda o limite; quando
  o saldo ainda não cabe, os dois refazem no aberto o limite, o saldo, o excedido e a mensagem. Na venda do ERP a recusa vale também para o crédito bloqueado no cadastro e o atraso além
  do `financeiro.dias_bloqueio_atraso` (ERP 7.2, como o caixa), com o disponível das reservas vivas; o código ficou
  `limite_credito_excedido` (minúsculas, como as outras recusas do Finalizar) e o campo `confirmarLimite` (o padrão do
  corpo do ERP); a passagem tem a auditoria `liberacao` própria. Sem `contas_receber.ver` (D306), a prévia e o 422 não
  trazem o saldo em aberto, o reservado nem os dias de atraso. Não há tela geral de Alertas no ERP (a entrega "na tela
  de Alertas" acima): o ponto de descoberta é o painel **"Clientes acima do limite de crédito"** do Dashboard (com
  `contas_receber.ver`, o `aviso` primeiro), e o alerta aparece também no detalhe de cada venda da lista (só com
  `contas_receber.ver`, e as vendas só das lojas da sessão) e no bloco Crédito do Resumo financeiro da pessoa, com os
  links. **Fica de fora**:
  mudar o `financeiro.limite_credito_padrao` não fecha o alerta de quem usa o padrão até o próximo recálculo (o padrão
  não recalcula ninguém, decisão 332); baixar o limite não abre alerta (ele nasce da venda); o retroativo do F4-B19 não
  gera o alerta das vendas do passado.

#### F4-B25 – Handler do recebimento de crediário (SYNC 9.25, 10.1; PDV 16.13; F4-Q10)
- **Tamanho:** M/G · **Rigor:** completo (sincronização, dinheiro)
- **Entregas:**
  - handler `crediario.recebido` v1 em `apps/api/src/sync/handlers/crediario.ts`, registrado com **`anunciada: false`** (o PDV instalado não o
    grava; o anúncio é do F4-B29): grava o recebimento e os pagamentos e aplica as baixas **na ordem do evento, sem recalcular** (SYNC
    9.25, MD 3.12.5, PDV 16.13: as parcelas e os juros que o caixa calculou e imprimiu no recibo são os que valem). Para cada item de
    `parcelas`, na ordem: baixa com origem `crediario_caixa` até o **saldo atual** da parcela (juros e multa como o caixa calculou,
    limitados ao valor do item); o que **passa do saldo** (a parcela já paga no escritório ou por outro caixa, ou a parcela desconhecida
    ou cancelada) vai para o **excedente**, que vira o crédito do cliente (F4-Q10, origem `credito_cliente`) com o alerta
    `RECEBIMENTO_CREDIARIO_A_MAIOR`; quando os juros e a multa do caixa diferem dos que a nuvem sugeriria (o `jurosMulta` com as baixas de
    agora) ou o `saldo_local_antes` difere do saldo da nuvem, o alerta `RECEBIMENTO_CREDIARIO_DIVERGENTE` (informativo, não muda nada);
  - o dinheiro entra na "Caixa – loja" (F4-Q3) e o PIX na conta da forma; o **cartão** gera uma conta a receber da adquirente (origem
    `recebimento_crediario`, sem pessoa, com a taxa como na venda, Padrões) e a baixa da parcela do cliente é feita por ela; o recálculo do
    crédito (7300001 → pessoa); idempotente pela camada 2 (o `id` do recebimento) e pelas chaves de origem; a pessoa criada no caixa segue
    a dependência da SYNC 8.5;
  - os alertas `RECEBIMENTO_CREDIARIO_A_MAIOR` e `RECEBIMENTO_CREDIARIO_DIVERGENTE` nos tipos de alerta do shared
    (`packages/shared/src/vendas.ts`, ao lado do `LIMITE_CREDITO_EXCEDIDO`), na tela de Alertas (com o link do recebimento e da pessoa) e
    no Dashboard;
  - o reprocessamento retroativo (F4-B19) passa a incluir os recebimentos.
- **Arquivos:** `apps/api/src/sync/handlers/crediario.ts`, `apps/api/src/sync/eventos.ts` (o registro dos handlers),
  `apps/api/src/financeiro/integracao/recebimento-crediario.ts`, `packages/shared/src/vendas.ts`, a tela de Alertas
  (`apps/erp-web/src/paginas/vendas/AlertasVendas.tsx`) e o `Dashboard.tsx` do ERP.
- **Migrações:** nenhuma.
- **Testes:** integração: o critério da PDV 16.13 (R$ 150,00 contra 3 parcelas de R$ 100,00: a primeira quitada, a segunda com R$ 50,00 de
  baixa parcial; com juros e multa primeiro); o excedente (dois caixas offline recebendo a mesma parcela; a parcela quitada no escritório
  antes de o evento chegar) indo ao crédito do cliente; a parcela desconhecida inteira no excedente; dinheiro, PIX e cartão; o reenvio
  idempotente; a nuvem calculando juros diferentes (o alerta, com as baixas do caixa mantidas); a versão do tipo **não aparece** em
  `versoes_schema` (o teste do anúncio).
- **Pronto:** a nuvem recebe recebimentos de crediário de um caixa de teste, sem o PDV instalado ver o tipo.
- **Pendência do F4-B2 (revisão):** "sem recalcular" quer dizer que os juros e a multa do caixa valem; a nuvem só compara com o
  `jurosMulta` das baixas de agora para o alerta. Então o caixa precisa ter calculado com o período e a multa paga certos
  (F4-B21/B22/B26); com o espelho velho (offline) a diferença fica gravada e só avisa. Se o dono preferir, o handler limita os
  juros e a multa do caixa aos da nuvem e manda a diferença ao principal ou ao crédito do cliente: decidir aqui, com a pergunta.
- **Depende de:** F4-B8, F4-B21, F4-B22.
- **Feito (02/01/2027, PR-36; README da API › decisões 336 e 337, do ERP › decisão 156; sem migração, sem mudança no PDV).**
  A pendência do F4-B2 virou a **D314**, no padrão (A) até a confirmação do dono (os juros e a multa do caixa valem, com o
  `RECEBIMENTO_CREDIARIO_DIVERGENTE` só avisando; sem chave, é o protocolo do recebimento; roadmap §16). Desvios e
  acréscimos: os alertas ficaram em `packages/shared/src/vales-erp.ts`, onde já estão o `LIMITE_CREDITO_EXCEDIDO` e os
  outros alertas de vendas (o `vendas.ts` citado acima não os tem), com **"Ciente"** na rota dos alertas de vendas; o
  pagamento em cartão grava a baixa da parcela do cliente **sem conta corrente** (a origem `crediario_caixa` só pelo
  gerador, `ORIGENS_BAIXA_INTEGRACAO_SEM_CONTA`) e o dinheiro fica só na conta a receber da adquirente, para não entrar
  duas vezes na conta corrente; o excedente em dinheiro ou PIX ganha, além da conta a pagar "Crédito do cliente", uma
  conta a receber já quitada no plano `creditos_clientes` (o dinheiro aparece na conta corrente sem virar receita); a
  parcela de outra pessoa, cancelada, renegociada ou já quitada vai inteira ao excedente com o motivo; o
  `RECEBIMENTO_CREDIARIO_DIVERGENTE` só sai no push (no retroativo a sugestão já mudou); o cadastro incompleto deixa o
  recebimento gravado com o `FINANCEIRO_PENDENTE` (como a venda), que o retroativo fecha na fase nova `recebimentos`
  (depois das `vendas`); o conferir (F4-B19b) não replaneja os recebimentos. Não há tela geral de Alertas no ERP (como
  no F4-B24): os alertas aparecem no bloco Crédito do Resumo financeiro da pessoa (com o crédito gerado, o link da
  sessão de caixa e o "Ciente") e no painel novo **"Recebimentos de crediário com aviso"** do Dashboard; não há tela de
  detalhe do recebimento (o link é o da sessão). Testes: `recebimento-crediario.spec.ts` (o plano puro) e
  `test/integracao/recebimento-crediario-eventos.test.ts` (o critério da PDV 16.13 com juros e multa, o reenvio e o
  `AGREGADO_DIVERGENTE`, os dois caixas offline, a parcela quitada no escritório e a desconhecida, dinheiro, PIX e
  cartão, os juros do caixa mantidos com o divergente, o pagamento menor que os encargos sem o divergente, o desconto
  de juros, o excedente no cartão só na conta da adquirente, a venda a prazo com parcela paga no caixa no cancelamento
  pelo ERP, o pendente no Dashboard e no resumo da pessoa, o retroativo com o próprio pendente e o tipo fora do
  `versoes_schema`), além do `estornos.spec.ts` (a mensagem do `credito_recebido` com a baixa do caixa).
  O divergente compara os juros e a multa do item com a sugestão da nuvem **limitada ao dinheiro do item** (a ordem do
  `alocarRecebimento`: o pagamento menor que os encargos da parcela atrasada, D309, não diverge). A baixa
  `crediario_caixa` não se estorna pelo ERP (`ORIGEM_AUTOMATICA`, com a mensagem de cancelar o recebimento no caixa), e
  o cancelamento da venda a prazo com parcela paga no caixa fica `credito_recebido` com a mensagem certa (cancelar o
  recebimento no caixa, não estornar no financeiro); o caminho com a sessão do recebimento fechada é o portão abaixo.
  **Fica para o F4-B25b**: o cancelamento do recebimento e o termo `recebimento_crediario_dinheiro` no calculado do
  fechamento (até lá a conferência da sessão vê o dinheiro do recebimento como sobra). **Fica para a Fase 5**: o DRE
  tem de tirar a origem `recebimento_crediario`. O anúncio do tipo continua no F4-B29 (a R7).

#### F4-B25b – Cancelamento do recebimento e o calculado do fechamento
- **Tamanho:** M · **Rigor:** completo (sincronização, dinheiro, estorno)
- **Entregas:**
  - handler `crediario.recebimento_cancelado` v1 (`anunciada: false`): estorna as baixas e os movimentos, cancela a conta do cartão ainda
    em aberto, cancela o crédito do excedente (se ainda não foi usado; usado, o alerta para o escritório) e recalcula o crédito. A nuvem
    **aceita o cancelamento mesmo com a sessão já fechada** (inclusive à força) e registra com alerta, como o movimento de caixa tardio
    (`aplicarMovimento` devolve `sessao_fechada`; `aplicarFechamento` aceita com `FECHAMENTO_EVENTOS_PENDENTES`): o cancelamento feito
    offline antes de um fechamento à força não pode ficar em erro para sempre; a recusa com a sessão fechada fica só no caixa, na hora da
    operação (PDV 16.13);
  - o termo `recebimento_crediario_dinheiro` no **calculado** do fechamento na nuvem (o cálculo de `apps/api/src/vendas/sessoes-caixa-comum.ts`,
    o mesmo do caixa, PDV 20.4) e na conferência, sem o cancelado; o relatório "Fechamento de caixa" mostra a linha.
- **Arquivos:** `apps/api/src/sync/handlers/{crediario,caixa}.ts`, `apps/api/src/financeiro/integracao/recebimento-crediario.ts`,
  `apps/api/src/vendas/{sessoes-caixa-comum,sessoes-caixa.controller}.ts`, `apps/api/src/relatorios/*`.
- **Migrações:** nenhuma.
- **Testes:** integração: o cancelamento com e sem o crédito usado; o cancelamento chegando depois do fechamento normal e do forçado
  (aceito, com o alerta); o reenvio idempotente; o calculado do fechamento com o recebimento em dinheiro e sem o cancelado; o relatório.
- **Portão do F4-B29 (achado da revisão do F4-B25):** a venda a prazo com uma parcela paga no caixa não se cancela no
  ERP depois de fechada a sessão do recebimento: a baixa `crediario_caixa` só se desfaz pelo cancelamento do
  recebimento no caixa (com a sessão aberta), o ERP a recusa (`ORIGEM_AUTOMATICA`) e o estorno da venda fica
  `credito_recebido`; o `venda.cancelada` do caixa fica com o `FINANCEIRO_PENDENTE` que o retroativo não fecha. Antes
  do anúncio (F4-B29), este bloco define o caminho (recomendação: no cancelamento da venda, o valor já recebido no
  caixa segue como crédito do cliente, a conta `credito_cliente` da pessoa, em vez de pendente; ou o ERP desfaz o
  recebimento pelo documento de origem) e o cobre com um teste de integração (venda a prazo, recebimento no caixa,
  sessão fechada, cancelamento pelo ERP e pelo caixa). Hoje a mensagem do `credito_recebido` já manda ao caixa
  (`recebimento-crediario-eventos.test.ts`).
- **Pronto:** a nuvem cancela recebimentos de crediário de um caixa de teste e o fechamento confere com eles.
- **Depende de:** F4-B25.
- **Feito (02/01/2027, PR-36; README da API › decisões 338 e 339, do ERP › decisão 157; sem migração, sem mudança no PDV).**
  O portão virou a **D315**, no padrão (A) até a confirmação do dono (o valor pago no caixa de sessão fechada vira
  crédito do cliente; sem chave, é o caminho do estorno da venda; roadmap §16). Desvios e acréscimos: o handler confere
  o estorno pela forma do pagamento (`ESTORNOS_RECEBIMENTO_CREDIARIO` no shared; o TEF só no pagamento com a transação
  TEF) e exige todos os pagamentos no payload; o alerta novo `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR` (em
  `packages/shared/src/vales-erp.ts`, com os outros do recebimento) junta os três motivos de conferir: a sessão já
  fechada (com "fechada à força" na mensagem), o crédito do cliente já usado e o cartão que a adquirente já pagou; o
  financeiro do cancelamento é uma função só (`cancelarFinanceiroDoRecebimento`) para o handler e o retroativo (a fase
  `recebimentos` trata o cancelado), com o marcador `financeiro_cancelamento` na auditoria; o `caixa.ts` não mudou (o
  calculado do caixa vem no payload do fechamento e a consolidação do F4-B16 não toca as contas do recebimento); o termo
  ficou em `recebimentosCrediarioDinheiro` de `sessoes-caixa-comum.ts`, com o SQL dos termos do dinheiro e a conta do
  esperado tirados do controller (`sqlTermosDinheiroSessao`, `esperadoDinheiroSessao`), e o cancelado sai da sessão em
  que foi cancelado (a seguinte fica negativa); a conferência segue com o calculado do caixa e o termo entra no aviso
  `calculo_divergente` do detalhe; o relatório ganhou a coluna "Crediário recebido em dinheiro" (do esperado, nula no
  cego), na tela como "Crediário em dinheiro". O portão (D315, `creditoDoRecebido` em `estornos.ts`): todas as baixas
  válidas do pagamento `crediario_caixa` com a sessão do recebimento fechada viram crédito (a conta a receber quitada
  `<baixa>:credito` que devolve o dinheiro à conta corrente e a conta a pagar `credito_cliente` `venda:<baixa>` da
  pessoa, as duas do recebimento); a baixa do escritório misturada ou a sessão aberta mantêm o `credito_recebido`; o
  cancelamento do recebimento depois cancela as duas. Testes: `test/integracao/recebimento-crediario-cancelamento.test.ts`
  (os do bloco e o portão pelo ERP e pelo caixa), `estornos.spec.ts` (o portão puro), `contratos-eventos.spec.ts` e os
  ajustes do `consultas-vendas-caixa.test.ts`, do `relatorio-fechamento-caixa.test.ts` e das telas do ERP.
  **Fica para o PDV** (F4-B26+ e o anúncio no F4-B29): gravar o evento no caixa e recusar ali o cancelamento com a
  sessão do recebimento fechada (PDV 16.13). **De fora**: o `dinheiro_nao_devolvido` e o `devolvido_em_dinheiro` (O22)
  no cancelamento do recebimento. **Fica para a Fase 5**: o DRE tem de tirar a origem `recebimento_crediario`.

### PR-37 – Crediário no caixa e release R7 (PDV 0.18.0)

**Decisões que este PR aplica:** F4-Q2 (D9), F4-Q12, os Padrões do crédito no caixa. **Único PR que muda o PDV nesta fase.** O PDV novo
continua funcionando com a API de antes do PR-36 (as telas novas só abrem com o recurso anunciado; sem o recurso, as formas a prazo
continuam "Indisponível"), e a API nova continua aceitando as tags da matriz. **No dia do merge:** o merge sobe a `<Version>` para
**0.18.0** e o workflow "PDV release" publica o release sozinho (D282), sem pre-release (D295); o vigia põe a versão na página de download
(D119). O pedido de liberação ao dono diz isso. Ordem: F4-B26 → F4-B27 → F4-B27b → F4-B28 → F4-B28b → F4-B29.

#### F4-B26 – Base local do crédito no caixa (SYNC 14.1, 14.2; MD 4.5; PDV 16.8, 16.9)
- **Tamanho:** M · **Rigor:** completo (dinheiro, offline)
- **Entregas:**
  - `GenesisPDV.Core/Credito/`: as regras puras em C#, **com os vetores JSON do F4-B2** lidos pelos testes (juros e multa, FIFO e
    seleção, parcelas da caderneta, a divisão da taxa, o atraso estimado e o bloqueio), usando o `Arredondamento`;
  - `ConsultasCreditoLocal.EstimativaAsync(pessoaId)` (molde do `ComodatoEstimadoAsync`, MD 4.5): a estimativa local = `limite` (de
    `pessoas.limite_compras` ou `financeiro.limite_credito_padrao`; a pessoa criada no caixa e não confirmada, `pdv.limite_padrao_cliente_pdv`)
    − `saldo_aberto` do espelho − as vendas a prazo e os recebimentos locais **ainda não refletidos na linha do saldo**, pela mesma regra
    do comodato e do vale (`ConsultasVendaLocal.RefletidoNaLinha`: a versão da linha de `saldos_credito_pessoas` × o cursor do evento
    confirmado), **não** pelo `calculado_em` (que é do relógio da nuvem; comparar com o do caixa erra com o relógio adiantado ou
    atrasado); vale porque a nuvem atualiza a projeção na mesma transação do push da venda e do recebimento (F4-B15b, F4-B25); o
    recebimento soma ao disponível;
  - as **verificações locais** da SYNC 14.1 e da PDV 16.8/16.9 numa função só (`VerificadorCredito`), cada falha com a mensagem do balcão e
    a liberação que a supera (`limite_credito`, `pdv.pagamento.exceder_limite_credito`):
    1. a forma ativa, `usa_pdv` e a prazo;
    2. a pessoa obrigatória, **`ativa`**, não excluída e **com CPF/CNPJ** (PDV 16.8 item 1);
    3. no crédito do funcionário, a pessoa **com a categoria `funcionario`** (`pessoas_categorias`; PDV 16.9) e, se for o próprio
       operador (`usuarios.pessoa_id`), a liberação do supervisor;
    4. não bloqueada (`pessoas.bloqueada_credito`);
    5. o atraso estimado **`maior_atraso_dias` + dias desde `calculado_em`** (quando `saldo_vencido > 0`; SYNC 14.1 item 5: aqui o
       relógio do caixa é o que a especificação manda, em dias) **maior que** `financeiro.dias_bloqueio_atraso` ("há mais de N dias");
    6. o disponível estimado;
    7. as parcelas da forma (`parcelas_maximo`, `parcela_valor_minimo`);
    8. o `pdv.crediario_exige_online` (offline);
    9. a senha do cliente;
  - **senha do cliente** (Padrões): o `VerificadorArgon2` com o `pessoas.senha_hash`, o `bloqueios_senha_local` com o tipo cliente (5 erros →
    30 min), sem hash → liberação; nada da senha no log nem na outbox.
- **Arquivos:** `apps/pdv/src/GenesisPDV.Core/Credito/*.cs`, `apps/pdv/src/GenesisPDV.Data/Repositorios/ConsultasCreditoLocal.cs`,
  `apps/pdv/tests/GenesisPDV.Core.Tests/Credito/*.cs` (com os vetores do shared copiados no build, como os de preço).
- **Migrações:** nenhuma (os espelhos e o `bloqueios_senha_local` existem).
- **Testes:** unitários C# com os vetores (paridade com o shared); a estimativa com venda local não refletida, refletida (pela versão da
  linha) e com o espelho velho, e com o relógio do caixa adiantado (sem efeito na estimativa); cada uma das verificações, inclusive a
  pessoa inativa, sem CPF/CNPJ, o funcionário sem a categoria, e o atraso no limite exato (N dias passa, N+1 bloqueia) com o espelho
  calculado há alguns dias; a senha com 5 erros e o desbloqueio em 30 min (relógio falso); a pessoa local com o limite padrão.
- **Pronto:** o caixa calcula o disponível e as recusas igual à nuvem nos vetores.
- **Pendência do F4-B2 (revisão):** os vetores `juros-multa` e `recebimento` têm o `inicioJuros`, os `jurosPagosPeriodo` e a
  `multaPaga` em cada parcela (obrigatórios); o Core do caixa os lê do espelho (F4-B21/B22), nunca nulo e zero no lugar.
- **Depende de:** F4-B2, F4-B22.
- **Feito (02/01/2027, PR-37; README do PDV › decisão 153; sem migração).** Desvios e acréscimos: as regras ficam em
  `Core/Credito/{DatasCredito,JurosMulta,ParcelasCredito,RecebimentoCrediario,AtrasoCredito,EstimativaCredito,
  ConfiguracaoCredito,VerificadorCredito}.cs`, conferidas pelos quatro vetores do shared (`VetoresFinanceiroTests`); a
  senha do cliente é o `GenesisPDV.Sync/Acesso/SenhaClienteLocal.cs` (o `VerificadorArgon2` está no Sync), com o mesmo
  mecanismo do PIN, com janela e bloqueio de 30 min (5 erros em 30 min → 30 min; o PIN usa 5 min e 5 min); a estimativa
  lê os pagamentos a prazo das tabelas locais
  (`pagamentos_venda.pessoa_id`), não do payload, que só leva a pessoa a partir do F4-B27, e a venda ainda aberta já ocupa
  o limite, como o vale; o atraso conta os dias do calendário no fuso da **empresa** (`empresa.fuso_horario`, o mesmo da
  nuvem no `maior_atraso_dias` e no `credito-online.ts`), não no da loja; a permissão
  `PermissoesPdv.ExcederLimiteCredito` é a liberação do limite, do limite zero, do atraso, do crédito de funcionário para o
  próprio operador e da senha sem hash; o crédito próprio pede a liberação de **outra pessoa** mesmo com o operador tendo a
  permissão (`FalhaCredito.ExigeOutraPessoa`, `ResultadoVerificacaoCredito.PrecisaSupervisor`: o F4-B27b pede o PIN de um
  supervisor que não é o operador nem a pessoa da venda); o `parcela_valor_minimo` só vale com mais de 1 parcela, como o
  ERP; as outras recusas param sem liberação. O endereço do boleto fica no F4-B27b.

#### F4-B27 – Pagamento a prazo no caixa: Core, Data e Sync (PDV 16.8 a 16.10; SYNC 14.1, 14.2; D9)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro, sincronização e protocolo com o PDV, offline)
- **Entregas:**
  - `FluxoPagamento.APrazo` em `GenesisPDV.Core/Vendas/PagamentoVenda.cs` para `crediario`, `credito_funcionario` e `boleto` (nunca para
    `outros`, F4-B15b), liberado só com o recurso `CrediarioR7` (F4-B29), com a forma ativa, `usa_pdv` e a `financeiro.integracao_ligada`
    ligada (Padrões); sem isso, `Indisponivel` como hoje;
  - **reserva online** (`ConsultasOnline`, Padrões: 2 s, uma tentativa), no `ServicoVenda.Credito.cs` (molde do `ServicoVenda.Vales.cs`): ao
    confirmar a forma, `reservar` com `venda_id` e `pagamento_venda_id`; aceita → pagamento gravado e `em-uso`; 409 → a recusa com o
    disponível da nuvem e a liberação; 404 sem `detalhes` ou sem resposta → a regra local (D9, F4-Q2 (A)), ou a recusa com
    `pdv.crediario_exige_online`; a remoção do pagamento e a venda abandonada chamam o `DELETE` (pela fila do balcão, como o vale);
    `reservas_credito_em_uso` no heartbeat para o em-uso que falhou, com a lista **derivada dos pagamentos locais** a prazo da venda
    ainda não confirmada, como o `RepositorioVales.ReservasEmUsoAsync` (sem coluna nova nem migração EF);
  - `DetalhePagamento` e o `FabricaEventos.VendaFinalizada` passam a levar o `pessoa_id` do pagamento, `parcelas` e as `parcelas_venda`
    (hoje `null` e `[]`, `FabricaEventos.cs:492, 571`), com o `indicador_pagamento` 1 (a prazo); a liberação `limite_credito` no evento; a
    venda a prazo só sai em v3 (a v<3 recusa, como os outros pagamentos da Fase 3); as ações de auditoria novas pelo
    `AcoesAuditoriaFase4` (F4-B29);
  - o **cancelamento** da venda a prazo no caixa: a forma cai em "Cancelar o lançamento" (já é assim em `CancelamentoVenda.cs`), e o disponível
    local volta na estimativa;
  - o fechamento cego sem a forma a prazo na contagem (Padrões).
- **Arquivos:** `apps/pdv/src/GenesisPDV.Core/Vendas/{PagamentoVenda,CancelamentoVenda}.cs`,
  `apps/pdv/src/GenesisPDV.App/Servicos/ServicoVenda.Credito.cs` (novo), `apps/pdv/src/GenesisPDV.Sync/{Cliente/ConsultasOnline.cs,
  Eventos/FabricaEventos.cs,Protocolo/Contratos.cs,Cliente/ServicoSincronizacaoHttp.cs}` (o heartbeat),
  `apps/pdv/src/GenesisPDV.Data/Repositorios/*` (a lista do em-uso).
- **Migrações:** nenhuma (a reserva em uso sai dos pagamentos locais, como no vale).
- **Testes:** unitários (o fluxo por tipo e por recurso; `outros` a prazo continua direto; o evento com pessoa e parcelas validado pelo
  esquema do shared, como os outros `FabricaEventosTests`); integração do Sync com o servidor falso (reserva aceita, 409, 404 sem
  `detalhes`, sem resposta em 2 s, `DELETE` na remoção, em-uso no heartbeat pela lista derivada); a venda offline com a regra local; o
  cancelamento devolvendo o disponível.
- **Pronto:** o caixa grava e sincroniza a venda a prazo com e sem internet.
- **Depende de:** F4-B23b, F4-B24, F4-B26.

#### F4-B27b – Pagamento a prazo no caixa: diálogo e comprovante (PDV 16.8 a 16.10)
- **Tamanho:** M · **Rigor:** completo (dinheiro, tela do balcão)
- **Entregas:**
  - o diálogo do pagamento a prazo: a pessoa (busca local; crediário e boleto pelo cliente da venda; funcionário pela pessoa do usuário
    escolhido), as parcelas (quantidade com os limites da forma, a grade de vencimentos pelo `parcelasCrediarioCaixa`, editável com
    `vendas.gera_datas_parcelamento`), o disponível, a senha do cliente quando exigida, as recusas do `VerificadorCredito` com a
    liberação; o funcionário para si mesmo pede a liberação; o boleto exige CPF/CNPJ e o endereço completo;
  - **comprovante** de crediário e de crédito de funcionário em 2 vias com a assinatura (layout fixo em `LayoutsCaixa.cs`: loja, cliente, CPF
    mascarado, valor, parcelas com os vencimentos, saldo devedor estimado, "Reconheço a dívida…"), e o do boleto ("Boletos serão emitidos pelo
    escritório"; sem o e-mail da pessoa, que não desce ao caixa); a reimpressão pelo F11.
- **Arquivos:** os diálogos em `apps/pdv/src/GenesisPDV.App/ViewModels/`, `apps/pdv/src/GenesisPDV.App/Servicos/LayoutsCaixa.cs`.
- **Migrações:** nenhuma.
- **Testes:** unitários dos view models (cada recusa com a sua liberação; a grade editável); o comprovante no layout de texto (as 2 vias, o
  CPF mascarado).
- **Pronto:** o operador vende na caderneta com e sem internet, com o comprovante assinado, e a nuvem gera as parcelas.
- **Depende de:** F4-B27.

#### F4-B28 – Recebimento de crediário no caixa (PDV 16.13; SYNC 9.25)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro, gaveta, protocolo com o PDV)
- **Entregas:**
  - **F11 › R** (`DialogosCaixa.cs`, no lugar de "Opção indisponível nesta versão"), com `pdv.crediario.receber` e o recurso `CrediarioR7`:
    a busca do cliente, as parcelas em aberto do espelho (`parcelas_credito_pessoas`) com juros e multa calculados pelo Core (o atraso de
    cada parcela pelo `vencimento`), e **as duas formas de escolher** (PDV 16.13 item 3): **selecionar parcelas** (barra de espaço; o
    `parcelas jsonb` sai na ordem escolhida) **ou informar um valor** alocado em FIFO (juros e multa antes do principal); o valor acima do
    devido **recusado localmente**; a dispensa de juros e multa com `pdv.crediario.desconto_juros`; as formas dinheiro (com troco), PIX
    (manual) e cartão (POS);
  - tabelas locais `recebimentos_crediario_local` e `pagamentos_recebimento_crediario_local` (migração EF, a próxima livre), o evento
    `crediario.recebido` v1 pela outbox **no formato da SYNC 9.25** (com o `saldo_local_antes`), só com o tipo anunciado (T13);
  - o termo `recebimento_crediario_dinheiro` em `ApuracaoCaixa.cs` (o dinheiro entra na gaveta) e o PIX e o cartão no calculado das formas,
    no fechamento e no relatório X;
  - offline: aceito com a regra local; o excedente que a nuvem achar vira crédito (F4-Q10) e o caixa não faz nada.
- **Arquivos:** `apps/pdv/src/GenesisPDV.App/ViewModels/DialogosCaixa.cs`, `apps/pdv/src/GenesisPDV.App/Servicos/ServicoCrediario.cs`
  (novo), `apps/pdv/src/GenesisPDV.Core/Caixa/{ApuracaoCaixa,FechamentoCego}.cs`, `apps/pdv/src/GenesisPDV.Core/Credito/RecebimentoCrediario.cs`,
  `apps/pdv/src/GenesisPDV.Data/{Entidades/TabelasCrediario.cs,Migracoes/*,Repositorios/RepositorioCaixa.Crediario.cs}`,
  `apps/pdv/src/GenesisPDV.Sync/Eventos/FabricaEventos.cs`.
- **Migrações:** EF do PDV (a próxima livre).
- **Testes:** unitários (a alocação com os vetores, por valor e por seleção; o valor acima recusado; o troco; a apuração com o recebimento em
  dinheiro; o fechamento cego); o evento validado pelo esquema do shared; integração do Sync (o tipo não anunciado fica na outbox
  esperando, anunciado sai; o recebimento feito offline sobe ao reconectar).
- **Pronto:** o critério da PDV 16.13 no caixa: R$ 150,00 contra 3 × R$ 100,00 e a gaveta com os R$ 150,00.
- **Pendência do F4-B2 (revisão):** os juros e a multa de cada parcela no F11 › R saem do `inicioJuros`, dos `jurosPagosPeriodo` e
  da `multaPaga` do espelho (F4-B21/B22); um teste com a parcela que já teve baixa parcial no escritório (a multa não volta, os
  juros contam do período).
- **Depende de:** F4-B25, F4-B26.

#### F4-B28b – Recibo e cancelamento do recebimento no caixa (PDV 16.13)
- **Tamanho:** M · **Rigor:** completo (dinheiro, gaveta, protocolo com o PDV)
- **Entregas:**
  - o recibo em 2 vias (layout fixo: parcelas pagas, juros, multa, saldo restante estimado);
  - o **cancelamento** pelo F11 (lista dos recebimentos da **sessão aberta**; a recusa com a sessão fechada é daqui, na hora, Padrões), com
    `pdv.caixa.cancelar_movimento` (liberação), o motivo e o evento `crediario.recebimento_cancelado` v1 (SYNC 9.25: o
    `sessao_caixa_cancelamento_id` e os pagamentos estornados); o espelho só muda pelo pull (a estimativa local já tira o cancelado); a
    apuração sem o cancelado.
- **Arquivos:** `apps/pdv/src/GenesisPDV.App/ViewModels/DialogosCaixa.cs`, `apps/pdv/src/GenesisPDV.App/Servicos/{ServicoCrediario,LayoutsCaixa}.cs`,
  `apps/pdv/src/GenesisPDV.Core/Caixa/ApuracaoCaixa.cs`, `apps/pdv/src/GenesisPDV.Sync/Eventos/FabricaEventos.cs`.
- **Migrações:** nenhuma.
- **Testes:** unitários (o recibo no layout de texto; a apuração com o cancelado; a recusa com a sessão fechada); o evento de cancelamento
  validado pelo esquema do shared.
- **Pronto:** o recibo e o cancelamento do critério da PDV 16.13.
- **Depende de:** F4-B28, F4-B25b.

#### F4-B29 – Release R7 (PDV 0.18.0): anúncio, ensaio e publicação
- **Tamanho:** M · **Rigor:** completo (protocolo com o PDV, release)
- **Entregas:**
  - **pré-requisitos:** o PR-36 em produção (o vigia implantou, conferido pelo `scripts/acompanhar-implantacao.sh`); a `pdv-v0.17.0` na
    matriz (só depois que a tag existe: listada sem ela, o job reprova);
  - **anúncio:** os handlers `crediario.recebido` e `crediario.recebimento_cancelado` v1 passam a `anunciada: true`; o `RecursoNuvem` ganha
    `CrediarioR7` (os dois tipos na versão 1) e o `CatalogosNuvem.AcoesAuditoriaFase4` prende ao recurso as **ações de auditoria** novas do
    caixa (crédito liberado, senha do cliente bloqueada, recebimento cancelado), como o `AcoesAuditoriaFase3`; a liberação `limite_credito`
    não precisa de portão (texto livre, Padrões);
  - **trava por versão:** `VERSAO_PDV_R7 = '0.18.0'` em `packages/shared/src/configuracoes.ts` (ao lado da R3 a R5; a R6 não precisou de
    constante): é a **versão mínima do recurso** (o aviso de que um caixa abaixo dela não honra a forma ou a chave), não a mínima do
    sistema; `VERSAO_PDV_DA_FORMA` com `crediario`, `credito_funcionario` e `boleto` (`aviso(VERSAO_PDV_R7)`: a forma a prazo com `usa_pdv`
    avisa quando há caixa abaixo da 0.18.0; o caixa velho continua vendo a forma como "Indisponível"); `VERSAO_PDV_DA_CHAVE` com
    `pdv.crediario_exige_online`, `pdv.crediario_exige_senha_cliente`, `pdv.primeiro_vencimento_dias`, `pdv.limite_padrao_cliente_pdv`,
    `financeiro.juros_mes_pct`, `financeiro.multa_pct`, `financeiro.limite_credito_padrao`, `financeiro.dias_bloqueio_atraso` e
    `financeiro.integracao_ligada`;
  - **selos "sem efeito ainda"** de `pdv.crediario_exige_online` e `pdv.primeiro_vencimento_dias` (`paginas/configuracoes/rotulos.ts`,
    "O crediário no caixa vem com o financeiro (Fase 4)") saem **neste bloco**, porque passam a valer no merge da R7 (no F4-B30 ficariam
    mentindo entre os dois merges);
  - **`<Version>0.18.0</Version>`** em `apps/pdv/Directory.Build.props`, as notas da versão (`docs/implantacao/notas-versao-pdv-0.18.0.md`,
    molde da 0.17.0) e a versão mínima do sistema: a 0.18.0 **não** vira mínima (as lojas que não vendem fiado podem ficar na 0.17.x);
  - **ensaio** `ReleaseR7E2ETests` (molde do `ReleaseR6E2ETests`): o PDV desta árvore contra a API desta árvore, com a venda na caderneta
    online e offline **e o ERP mostrando as parcelas depois do push** (PDV 16.12), a reserva recusada, o recebimento online e o
    **recebimento feito offline que sobe ao reconectar, com o ERP mostrando as baixas** (PDV 16.13), o cancelamento e o fechamento; e o
    **teste dos dois caixas** (`DoisCaixasE2ETests`, novo caso): dois PDVs reais reservando o mesmo cliente com limite para uma venda (só
    uma aceita; a outra recebe a recusa e a liberação), a reserva consumida pela venda finalizada, a abandonada expirando (relógio da API
    adiantado), e os dois offline vendendo acima do limite (as duas vendas aceitas, o `LIMITE_CREDITO_EXCEDIDO`), que é a D9 documentada;
  - **matriz** com as tags até a `pdv-v0.17.0`, cada uma (o próprio código dela) vendendo contra a API com a integração ligada e com uma
    forma a prazo ativa (a tag velha não oferece a forma e vende normalmente);
  - **docs:** `docs/implantacao/roteiro-release-r7.md` (o roteiro manual no Windows da loja Treino: impressora, as 2 vias, a maquininha no
    recebimento, a atualização 0.17 → 0.18), `docs/implantacao/checklist-ligar-fase4.md` (o que o dono liga e em que ordem), a decisão no
    README do PDV.
- **Arquivos:** `apps/api/src/sync/handlers/crediario.ts`, `apps/pdv/src/GenesisPDV.Sync/Push/OutboxSync.cs`, `packages/shared/src/configuracoes.ts`,
  `apps/erp-web/src/paginas/configuracoes/rotulos.ts`, `apps/pdv/Directory.Build.props`,
  `apps/pdv/tests/GenesisPDV.E2E.Tests/{ReleaseR7E2ETests,DoisCaixasE2ETests}.cs`, `docs/implantacao/*`.
- **Migrações:** nenhuma.
- **Testes:** os acima; a verificação local completa com o job `pdv-instalador` (Wine) e a matriz; o `dotnet test` no Windows do dono antes
  do merge (D70).
- **Pronto:** a segunda metade do critério dos dois caixas da Definição de pronto demonstrada com dois PDVs reais; o merge publica a 0.18.0.
- **Portão:** o caminho de cancelamento da venda a prazo com parcela paga no caixa (o portão do F4-B25b) resolvido antes
  do anúncio dos handlers. Resolvido no F4-B25b (D315, padrão (A): o valor pago vira crédito do cliente; README da API
  › decisão 339).
- **Depende de:** F4-B27b, F4-B28b.

### PR-38 – Fechamento da Fase 4

**No dia do merge:** só documentos e textos do ERP. Ordem: F4-B30.

#### F4-B30 – Roteiro do mês real, textos e documentos (Definição de pronto; roadmap 15.2)
- **Tamanho:** P/M · **Rigor:** enxuto (documentação e textos)
- **Entregas:**
  - `docs/implantacao/roteiro-fechamento-mes-fase4.md`: o dono, com a loja piloto usando o Genesis por um mês, compara o total de vendas por
    forma com as contas a receber, o saldo da "Caixa – loja" com a fórmula (F4-Q3) e os dois com o Nuvem3 do mesmo mês; registra o resultado
    em `docs/andamento.md`;
  - os textos "até a Fase 4" que ficaram (a lista do Estado atual, conferida com `grep -rn "Fase 4" apps/erp-web/src apps/pdv/src`) e as
    placas do menu (a DRE e o Financeiro geral continuam "Depois da Fase 4", D145);
  - as especificações corrigidas, pela lista de "Decisões e documentos que este plano atualiza" (abaixo);
  - o **levantamento de 3 opções de TEF e de PSP do PIX** que a recomendação da D5 promete (`docs/planos/levantamento-tef-pix.md`:
    custo, integração com o caixa Windows, homologação, suporte), para o dono decidir no começo da Fase 6; a contratação e a homologação
    são do dono (Fora da Fase 4);
  - o roadmap (Fase 4 concluída, os itens de §15.2), as decisões D8, D9 e D296–D309 respondidas, `docs/andamento.md`.
- **Arquivos:** `docs/**`, `apps/erp-web/src/**` (textos).
- **Migrações:** nenhuma.
- **Testes:** os do ERP com os textos novos; a verificação local.
- **Pronto:** nenhuma tela diz "até a Fase 4" para algo que já existe; a Fase 4 marcada como concluída quando o roteiro do mês real passar.
- **Depende de:** todos.

---

## Definição de pronto da Fase 4 × blocos

| Critério do roadmap | Como se demonstra | Blocos |
|---|---|---|
| Fechamento de um mês: vendas por forma = contas a receber geradas | Teste do mês simulado na sessão; o mês real pelo roteiro do dono | F4-B15, F4-B16, F4-B20, F4-B30 |
| Fechamento de um mês: saldo da "Caixa – loja" = abertura + vendas em dinheiro + reforços − sangrias | O mesmo teste, com a "abertura" sendo **Σ das aberturas de cada sessão** que vieram do cofre (F4-Q3) e a fórmula completada pela F4-Q4 e F4-Q9 (devoluções em dinheiro e quebra/sobra) e pelos recebimentos de crediário em dinheiro; vários dias com zera caixa e com troca de turno | F4-B5, F4-B16, F4-B17, F4-B18, F4-B20 |
| O reprocessamento retroativo gera exatamente o mesmo financeiro que a integração online (comparação automática) | Teste "online → apagar → retroativo → igual" pelos totais normalizados (documento, sessão × forma × conta corrente, líquido da quebra) e o modo conferir | F4-B19, F4-B19b |
| Venda cancelada estorna baixas e cancela parcelas em aberto | Testes do cancelamento (caixa e ERP, nas duas ordens) | F4-B17 |
| Dois caixas online, mesmo cliente, limite para uma venda: só uma reserva aceita, a outra recebe a recusa e a liberação; a reserva é consumida pela venda; a abandonada expira | Integração (F4-B23, F4-B23b) e dois PDVs reais (`DoisCaixasE2ETests`) | F4-B23, F4-B23b, F4-B27, F4-B29 |
| A regra dos 2 s sem resposta (verificação local) | `ConsultasOnline` com o servidor falso lento; ensaio offline | F4-B26, F4-B27 |
| Offline aceito com o limite do último sync (D9) documentado | F4-Q2; o caso dos dois caixas offline e o `LIMITE_CREDITO_EXCEDIDO` | F4-B24, F4-B27, F4-B29, F4-B30 |
| PDV 16.12: o ERP mostra as parcelas da venda a prazo depois do push | O `ReleaseR7E2ETests` (a venda na caderneta e a consulta das parcelas no ERP) | F4-B15b, F4-B27, F4-B29 |
| PDV 16.13: o recebimento feito offline sobe ao reconectar e o ERP mostra as baixas | O `ReleaseR7E2ETests` (o recebimento offline, a reconexão e as baixas na conta a receber) | F4-B25, F4-B28, F4-B29 |
| NF-e de fornecedor com duplicatas gera contas a pagar com os vencimentos do XML | Integração com XMLs inventados | F4-B14 |

---

## Entrega do roadmap → bloco

| Entrega do roadmap (Fase 4) | Bloco(s) |
|---|---|
| **ERP** — Plano de contas em árvore | F4-B4 |
| Contas correntes, movimentos e transferências | F4-B3, F4-B5 |
| Contas a pagar e a receber com parcelas; situação Atrasada derivada; código de barras/PIX | F4-B2, F4-B7, F4-B9 |
| Baixas parcial, total e em lote; juros, multa e desconto; estorno | F4-B2, F4-B3, F4-B8 |
| Cobranças mensais (recorrentes) | F4-B10 |
| Configurações › Financeiro e templates de recibo | F4-B6, F4-B8 (impressão) |
| Pessoas: abas Vendas e Financeiro e Total | F4-B12 |
| Recebimento com "Gerar financeiro" | F4-B13 |
| NF-e de fornecedor: duplicatas → contas a pagar | F4-B14 |
| Quebra e sobra de caixa da conferência | F4-B18 |
| **API** — Integração automática vendas → financeiro: à vista por sessão ou por venda (D8) | F4-B15, F4-B15b, F4-B16 |
| Não quitadas por venda com a taxa da adquirente | F4-B15, F4-B15b |
| Cancelamentos com estorno (caixa e ERP), devoluções e trocas | F4-B17 |
| Sangria e reforço como transferência (e a abertura que volta do cofre) | F4-B16 |
| Despesa das baixas internas (D236), inclusive as antigas pelo `custo_total` e o `plano_contas_id` da forma, sem as canceladas | F4-B15, F4-B17, F4-B19 |
| Reprocessamento retroativo idempotente, com a comparação automática | F4-B19, F4-B19b |
| `saldos_credito_pessoas` e a tarefa diária de atraso | F4-B3, F4-B22 |
| Consulta e reserva atômica de crédito (`reservas_credito`, como o vale) | F4-B21, F4-B23, F4-B23b |
| Reconciliação `LIMITE_CREDITO_EXCEDIDO` | F4-B24 |
| **PDV** — Crediário/caderneta (limite, bloqueio por atraso, senha do cliente, comprovante) | F4-B26, F4-B27, F4-B27b |
| Crédito de funcionário | F4-B26, F4-B27, F4-B27b |
| Boleto (só o registro; a emissão é da Fase 7) | F4-B27, F4-B27b |
| Verificação local + reserva online (2 s) | F4-B26, F4-B27 |
| Crediário offline com o limite do último sync (D9) | F4-B27 (F4-Q2) |
| Recebimento de crediário no caixa e o cancelamento (`crediario.recebido`, `crediario.recebimento_cancelado`) | F4-B21, F4-B25, F4-B25b, F4-B28, F4-B28b, F4-B29 |
| Release do PDV que usa tudo isso | F4-B29 (R7 = 0.18.0) |
| **Migração (roadmap 15.2)** — contas em aberto do Nuvem3 por planilha; plano de contas e contas correntes recriados à mão | F4-B11 (F4-Q14); F4-B4 e F4-B5 (telas para o dono recriar) |
| **Definição de pronto** | ver a tabela acima; F4-B20, F4-B29, F4-B30 |

---

## Riscos

| Risco | Efeito na loja | Mitigação | Blocos |
|---|---|---|---|
| A integração online e o retroativo gerarem financeiros diferentes | Contas a receber erradas depois de ligar a integração | Um gerador puro por documento, usado pelos dois; o teste de comparação automática; o modo conferir para rodar em produção | F4-B15..B19 |
| Lançamento duplicado por reenvio, corrida ou retroativo rodando com eventos chegando | Valores em dobro no extrato | Índices únicos de idempotência por origem, com o `origem_item` sem NULL; o `ja_existia` antes de qualquer efeito; a mesma trava por lote | F4-B1, F4-B19 |
| Um cadastro financeiro errado (forma sem conta, plano inativo) recusar a venda do caixa | Venda e estoque perdidos no push | O gerador nunca lança erro de regra: savepoint, alerta `FINANCEIRO_PENDENTE` e o retroativo completa | F4-B15b, F4-B19 |
| Deadlock entre a reserva de crédito e o push | Caixa travado e push em erro | A rota trava só a linha da pessoa e grava só `reservas_credito` (não desce); o push faz 7300001 → pessoa; teste da reserva concorrente com o push | F4-B23, F4-B23b |
| O cancelamento do pagamento "Cancelar e refazer" estornar uma conta que passou para a venda nova | Conta do cartão em dobro ou cancelada | O `transferido` religa a conta e não estorna; teste nas duas ordens e no retroativo | F4-B15, F4-B17 |
| Linha quente na "Caixa – loja" (muitas vendas em dinheiro) | Push mais lento em hora de pico | Consolidação por sessão (D8 (A)); o push já serializa a empresa pela 7300001; carga medida no F4-B19 | F4-B16, F4-B19 |
| A FK nova travar tabelas grandes na migração | Implantação lenta ou presa | FK `not valid` na 0036 + `validate` na preparação da 0037, fora da transação; ensaio de migração no `verificar-local.sh` | F4-B1b, F4-B21 |
| Dois caixas offline vendendo fiado ao mesmo cliente | Cliente passa do limite | Risco aceito (D9); a reserva online quando há internet; o alerta `LIMITE_CREDITO_EXCEDIDO`; a chave `pdv.crediario_exige_online` por loja | F4-B23, F4-B24, F4-B27 |
| A reserva de crédito presa por um caixa que travou | Cliente sem limite por um tempo | TTL de 10 min até o em-uso (F4-Q12); o `DELETE` na remoção; a expiração por minuto | F4-B23 |
| A forma de pagamento com a marca a prazo no tipo errado (o caixa a trataria como comum; inclusive `outros`) | Venda fiado sem parcela nem crédito | Diagnóstico na migração; a API recusa a combinação daqui em diante (a prazo só em `crediario`, `credito_funcionario` e `boleto`); a trava das marcas depois de usada | F4-B1b, F4-B15b |
| Juros ou multa calculados diferentes no caixa e na nuvem | Cliente cobrado de um jeito no caixa e de outro no escritório | Uma regra no shared, vetores JSON lidos pelo C# (com os pagamentos parciais e a multa uma vez por parcela); a nuvem aplica o recebimento na ordem do caixa, registra o que ele calculou e alerta a divergência | F4-B2, F4-B25, F4-B26 |
| O caixa instalado (até a 0.17.x) com a forma a prazo ativa | O operador não consegue vender na caderneta | O caixa velho mostra "Indisponível"; o aviso por versão na tela da forma (`VERSAO_PDV_DA_FORMA`); a matriz cobre | F4-B29 |
| O release da 0.17.0 ainda não publicado quando a fase começar | A matriz sem a última versão instalada | A linha entra no primeiro PR depois que a tag existir (listada antes, o job reprova); o PR-37 não abre sem ela | PR-31, F4-B29 |
| Importação da planilha do Nuvem3 com dados divergentes | Fiado errado no primeiro dia | Prévia por linha; ensaio numa cópia; a planilha real nunca no repositório | F4-B11 |
| Texto de tela dizendo "até a Fase 4" depois da fase | O usuário acha que algo não funciona | A lista do Estado atual conferida por `grep` no F4-B30 | F4-B30 |

---

## Decisões e documentos que este plano atualiza

- **Roadmap §16:** a D8 e a D9 respondidas; a **D296 a D309** novas (F4-Q3 a F4-Q16; a D296 a D308 respondidas (A) pelo dono em
  31/12/2026, a D309 e a D311 respondidas (A) depois, no mesmo dia); a **D310** (os merges das Fases 4 e 5); a D5 continua aberta para a Fase 6.
- **`docs/planos/decisoes-do-dono.md`:** cada resposta, com a data.
- **READMEs:** as decisões técnicas da API (a partir da 304: o núcleo do financeiro, as chaves de idempotência, a integração e o retroativo, o
  crédito online, os handlers do crediário), do ERP (a partir da 138: a árvore reutilizável, a seleção na `Listagem`, o seletor de conta
  corrente) e do PDV (a partir da 152: o fluxo a prazo, a reserva de crédito, o recebimento de crediário, a R7).
- **Especificações** (no F4-B30, cada uma com o bloco que a mudou):
  - **ERP:** 14.1 (origens, estados e a renegociação da parcial), 14.4 (a conta padrão da baixa passa de "Caixa interno" a "Caixa –
    loja" no dinheiro), 14.10 (o reforço, a abertura e o dinheiro na "Caixa – loja"), 23 item 3 (respondido pela D8);
  - **MD:** 3.9 (índices únicos, `origem_item` sem NULL, o snapshot da forma, as larguras de `origem`), 3.9.4 (o CHECK da pessoa e as
    origens novas), 3.9.6 (as origens da baixa e o abatido não negativo), 3.9.9 (rotas, TTL e os estados do vale), 3.12.5 (o
    recebimento aplicado na ordem do caixa, o excedente), 3.5.3 (o atraso e o bloqueio derivados, sem coluna nova), 3.8.2 (as colunas
    `financeiro_*` da nota);
  - **SYNC:** 9.25 (o que a nuvem faz com o excedente e o cancelamento com a sessão fechada), 10.2 (o vale "conforme as flags" passa a "a
    parte do vale não gera conta", F4-Q9; a taxa como desconto da parcela; o `transferido`), 10.3 itens 6 (a quebra só do dinheiro,
    F4-Q4) e 4 (a abertura), 14.1 (rotas, TTL, o `venda_id`, o atraso > N e a trava pela pessoa), 21.1 (`reservas_credito_em_uso`);
  - **PDV:** 16.8 e 16.13 (o que ficou como padrão; a seleção de parcelas), 16.9 (o "si mesmo" passa a `usuarios.pessoa_id`, não o
    CPF), 16.10 (o comprovante do boleto sem e-mail), 35 item 10 (respondido pela D9).
- **Implantação:** `docs/implantacao/roteiro-release-r7.md`, `checklist-ligar-fase4.md`, `roteiro-fechamento-mes-fase4.md`.
- **Matriz:** `apps/api/test/e2e-pdv/tags-compatibilidade.txt` com a `pdv-v0.17.0` (PR-31) e, depois do release, a `pdv-v0.18.0` (na fase
  seguinte).
- **`docs/andamento.md`:** o estado de cada PR.

---

## Registro da revisão (versão 2)

A versão 1 passou por duas críticas, cada achado conferido no código e nos documentos antes de entrar. Os que procediam estão no corpo
do plano (nos Padrões e nos blocos citados). Ficaram de fora, com o motivo:

- **Viabilidade 20(a)** (o `VERSAO_PDV_DA_CHAVE` da `financeiro.integracao_ligada` já no F4-B15): recusado. A trava por versão avisa que um
  caixa abaixo da versão não honra a chave; até a R7 nenhuma versão a lê, e todas as tags mostram as formas a prazo como "Indisponível"
  com ela ligada ou não. A trava entra junto com o primeiro caixa que a lê (F4-B29).
- **Viabilidade 16** (a nuvem realocar o principal pelas parcelas atuais): resolvido pelo outro caminho, o da completude 4 e da SYNC 9.25:
  a nuvem aplica na ordem do caixa, sem recalcular, e o que passa do saldo vai para o crédito do cliente. Assim o recibo impresso no caixa
  e as baixas da nuvem nunca divergem.
- **Completude 14** (descer ao caixa todo cliente quando o limite padrão é maior que zero): recusado como mudança da relevância. Com o
  limite padrão acima de zero, toda pessoa desceria a toda loja, contra a minimização da MD 3.5.4; o plano documenta o caminho ("Manter no
  PDV" ou o limite próprio) e testa os dois casos no pull (Padrões, F4-B22). A contradição da completude 15 foi resolvida a favor de "mudar
  a chave padrão não reescreve a base".
- **Completude 26 e viabilidade 18** (permissões novas para cancelar e renegociar): aplicados sem permissão nova, pelas que já existem
  (F4-Q13), para não pedir a migração de dados dos perfis de sistema; se o dono quiser separar, vira pergunta.
- **Viabilidade 26** (o `hojeNaLoja` no F4-B2): aplicado no F4-B3, porque o auxiliar é da API (`apps/api/src/comum/fuso.ts`), não do shared.
- **Viabilidade 28** (a tag `pdv-v0.17.0` ainda não existe): já estava no plano; só ficou mais claro que a linha entra no primeiro PR
  depois da tag, nunca antes.

