# Relatórios do dia a dia — plano (REL-B1 a REL-B11)

> **Versão 1.** Montada a partir de quatro levantamentos feitos só com leitura (especificação dos relatórios de vendas,
> caixa e auditoria; o que o ERP e a API já têm; o mapa dos dados com uma medição de desempenho numa massa sintética; e
> o molde dos planos e do `.claude/workflows/genesis-bloco.js`). Base: `origin/main` em `0380acb` (o merge do PR-21) mais os
> dois commits só de documentação `ca861b0` (D137..D144) e `641f778` (andamento), que estão no branch
> `claude/blissful-cray-cvroui` e ainda não entraram na `main`. Compare sempre com a `origin/main`, nunca com a `main`
> local (que pode estar velha).
>
> **Origem do pedido:** D131 (um PR "Relatórios do dia a dia" logo depois do PR-21, só com dados que já existem), D10
> respondida em 01/12/2026 (D10-1 = A: a lista e a ordem; D10-2 = B: a Curva ABC como 9º relatório), D145 (a DRE vai
> para depois da Fase 4), D133 (Recibos x Cupons na 3F), D135 (o PR enxuto seguinte; só a tela de Auditoria vem para cá,
> pela D10) e D28 (a loja não usa vendedor). Data prevista pelo dono: por volta de 10/12/2026.
>
> **Numeração provisória, conferir no merge:**
> - migrações: **nenhuma** (empresa a última é a `0031_fase3_permissoes`; controle a `0006`). A permissão nova da Curva
>   ABC entra pelo seed idempotente, como as de antes;
> - decisões técnicas: API a partir da **243** (a última é a 242), ERP a partir da **98** (a última é a 97); PDV sem
>   decisão nova (a última é a 117);
> - decisões do dono: **D146 a D150 reservadas** para as respostas das REL-Q1..Q5, na ordem; as "Escolhas do REL-Bn"
>   (os padrões aplicados sem pergunta, no molde das D137–D144) a partir da **D151**, na ordem dos blocos (a última hoje
>   é a D145; já houve renumeração por colisão, decisoes-do-dono.md › D145);
> - **nome do PR:** "**PR-REL — Relatórios do dia a dia**". Fica fora da numeração PR-22..PR-30 do `fase3-plano.md`
>   (o PR-22 continua reservado para o Velopack, F3-B31..B33), para não renumerar nove PRs nem o `docs/andamento.md`;
>   o número do GitHub é o que sair (provavelmente o #23).

**Restrição do dono:** nada fiscal. Nada de NFC-e, NF-e, SEFAZ, DF-e nem certificado. Recibos x Cupons fica na 3F (D133);
o "documento fiscal" do modal de detalhe da venda (ERP 16.15) não entra; o Vendas geral não tem o Tipo "Trocas" (D131).

**Verificação (D70):** sem cota do Actions, nenhum workflow roda nem é disparado. Cada bloco passa pelos checks do
`CLAUDE.md` (o `genesis-bloco` roda todos na verificação final). Os portões do PR inteiro (a revisão de segurança D63, o
`scripts/verificar-local.sh` completo e a medição de 3 lojas) ficam **fora dos blocos**, no passo "Fechamento do PR" da
seção PRs, feito pela sessão principal depois do commit do REL-B11. O `verificar-local.sh` completo verde vale antes de
abrir o PR **e de novo antes do merge** se algum commit entrar depois de o PR abrir (por exemplo, uma resposta do dono
que muda um padrão). Merge só com a liberação do dono; depois dele, o vigia implanta sozinho (D119), **fora das 17h à
meia-noite** (horário de Brasília; um merge nesse horário entra depois da meia-noite): a sessão avisa o dono de quando
vai implantar e acompanha com `scripts/acompanhar-implantacao.sh <commit do merge>` em segundo plano.

**PDV:** nada muda no caixa. Nenhum evento novo, nenhuma tabela espelhada nova, nenhum `Esquema.g.cs` novo; o
`verificar:esquema-pdv` continua igual. **Nada novo desce ao caixa** [corrigido no REL-B10: o texto antigo dizia que a
linha da permissão `relatorios.curva_abc` descia]: a permissão é do módulo `erp`, e o fluxo `acesso` do pull só leva as
permissões `pdv.%` (as de promoções do F3-B3 também ficaram na nuvem); o REL-B10 confere que o pull `acesso` do caixa
continua 200, só com chaves `pdv.` e sem a nova.

---

## Estado atual

### ERP (`apps/erp-web`)
- **Pronto:** a casca `<Relatorio>` da Fase 2 (`src/componentes/relatorio/Relatorio.tsx`, README do ERP › decisão 65,
  F2-B30): filtros no topo com Filtrar e Limpar, gravados na URL; cards (`resumo`); linha de totais do relatório inteiro;
  paginação no servidor por página ou cursor; seleção; Exportar Excel/CSV pela API (`exportarPelaApi`: até 50 mil linhas
  baixa na hora, acima vira a tarefa `exportar_relatorio` com o ícone Tarefas); PDF e Imprimir pelo `window.print()` com o
  cabeçalho (empresa, filtros, data/hora, usuário); `nota`; e o espaço `grafico?(resultado)`, que nenhum relatório usa.
  **Limites da casca que este PR precisa mudar (REL-B1):** a `nota` é um `ReactNode` fixo, desenhado sem o resultado
  (`Relatorio.tsx:116-117, 506-509`); a `paginacao` é fixa por relatório; os tamanhos de página são só os de
  `TAMANHOS_PAGINA` (20/25/35/50, sem "Todos": `Relatorio.tsx:206, 609`); o `nome` é só a chave do cache (a rota é a do
  `rotas.tsx`); e o `FiltroListagem` (`componentes/listagem/Listagem.tsx:66-92`) não tem como desabilitar um campo pelo
  valor de outro (o `renderizar` recebe só o próprio valor).
- **Pronto:** os seis relatórios da Fase 2 em `src/paginas/relatorios/` (`ProdutosGeral.tsx` é o modelo mais simples;
  `MovimentacaoEstoque.tsx` tem cursor, visão sintética, multisseleção e `nota`; `HistoricoProdutos.tsx` tem o
  `ModalDiferenca`), cada um com o seu `.test.tsx`; filtros `FiltroListagem` (`componentes/listagem/Listagem.tsx`) com
  os tipos texto, número, seleção, loja, data, multisseleção e componente; seletores (`SeletorLoja`, `SeletorPessoa`,
  `SeletorProduto`, `SeletorUsuario`); `paginas/vendas/comum.tsx` com `reais`, `<Diferenca>`, `diaOperacionalHoje`,
  `RotuloLoja`, `useFiltroTreino`, `useOpcoesLojas`, `useOpcoesOperadores` e `useOpcoesFormas`. O `<Diferenca>` mostra
  o valor **com sinal** (vermelho negativo, azul positivo).
- **Pronto:** as telas operacionais que servem de referência: `paginas/vendas/` (Vendas com o detalhe `/vendas/:id`,
  `FechamentosCaixa.tsx` com a conferência do F3-B9, `MovimentosCaixa.tsx` com o comprovante).
- **Falta:** biblioteca de gráfico (o `package.json` só tem os `@mantine/*`, o tabler, o react-query e o react-table; o
  Dashboard mostra a série por dia em tabela); agrupamento com expansão; várias tabelas num relatório; a tela
  `/auditoria` (hoje o item cai no `EmConstrucao`); o item e a rota da Curva ABC.
- **Menu (`src/menu.ts`):** `rel('Financeiro'|'Vendas', …, 'Fase 5')` sem `pronto` para Financeiro geral, Fechamento de
  caixa, Sangria/Reforço, Comissão, Evolução, Produtos x Clientes, Produtos x Vendedor, Produtos vendidos, Recibos x Cupons,
  Vendas geral e Por forma de pagamento; Auditoria (`/auditoria`, `auditoria.ver`, 'Fase 1', no grupo Relatórios, seção
  "Administração", `menu.ts:351-357`) sem `pronto`. Sem DRE e sem Curva ABC. As rotas dos itens sem `pronto` entram
  sozinhas na lista `emConstrucao` de `src/rotas.tsx:133` (derivada do `ITENS_MENU`; não há lista para editar à mão), e a
  tela `EmConstrucao.tsx` diz "chega na **{fase}** do roadmap".
- **Texto desatualizado que este PR corrige:** o `Historico` de `componentes/FormularioEntidade.tsx` (linha ~451) diz que a
  comparação antes × depois "chega com a tela de Auditoria, na Fase 1".

### API (`apps/api`)
- **Pronto:** `src/relatorios/relatorios.controller.ts` (`@Controller('relatorios')`, `@Permissao` por rota e a rota comum
  `GET /relatorios/:relatorio/exportar` com `relatorios.exportar`) e um arquivo por relatório no padrão do
  `produtos-geral.ts` (README da API › decisão 187: `prepararX`, `sqlBase`, `sqlX`, contas em `numeric` com
  `round(…, 2)::text`, totais numa segunda ida, `paginaX`, `provedorX`).
- **Pronto:** as cargas fora do CI em `apps/api/test/carga/*.ts` (scripts `carga:*` do `package.json`; o molde é o
  `estoque-atual.ts`: ambiente descartável `criarAmbiente`, a rota de verdade com a API no mesmo processo, o pior de N
  repetições, os bancos apagados no fim).
- **Pronto:** a exportação (`src/tarefas/exportar-relatorio.ts`: `ProvedorRelatorio`, `ExportacaoRelatorios.registrar`,
  cursor do servidor, `.xlsx` em streaming, 202 com a tarefa; `src/comum/exportacao.ts`: `ColunaExportacao`,
  `colunasVisiveis` (corta as colunas `custo: true` sem `produtos.ver_custo`), `comVagaExportacao`). Registros em
  `src/servicos.ts` (linhas 199–204).
- **Pronto:** as consultas de vendas e caixa (só leitura): `src/vendas/consultas.ts` (`condicoesLoja` para **uma** loja,
  só monta SQL, sem ler o banco; a de treino fora por padrão e 403 fora das permitidas; `lojaVisivel`; `intervaloDia`;
  `diaOperacionalAtual`, com a hora de corte da loja ou da empresa), `vendas.controller.ts` (`GET /vendas` com `lojaId`
  (uma loja) e `dataInicial`/`dataFinal`; `totais.quantidade` = `count(*)` de toda venda que não é `rascunho`,
  **canceladas incluídas**, com `canceladas` à parte; as somas usam `status <> 'cancelada'`, que **inclui o
  `pedido_pendente`**: `vendas.controller.ts:60, 111-114, 145-151`; lucro do detalhe = `total − custo_total` com
  `vendas.ver_lucro`), `sessoes-caixa.controller.ts` (`DE`/`COLUNAS` com fechamento e conferência, `COM_DIFERENCA`,
  `situacaoSessao`; o comentário das linhas 121-124: é ali que quem tem `fechamentos_caixa.ver` vê o esperado do
  fechamento cego, O3), `movimentos-caixa.controller.ts` (reforços e sangrias separados, totais só dos não cancelados) e
  `src/dashboard/dashboard.controller.ts` (a série por dia do mês e do mês anterior).
- **Pronto:** `GET /auditoria` (`src/auditoria/auditoria.controller.ts`, `auditoria.ver`, README da API › decisão 15):
  período (padrão hoje no fuso `America/Sao_Paulo`), `usuario_id`, `entidade`, `registro_id`, `acao`, `origem`,
  `loja_id`, `texto`; lojas permitidas mais as linhas sem loja; visibilidade das linhas de usuário (decisões 92 e 207);
  redação por `redigirParaVisao` (RH, custo, lojas); página por offset com o total. **Falta:** contrato zod no shared, o
  nome de quem liberou (só `autorizado_por_id`), a busca do registro pelo código, o limite de período e o provedor de
  exportação.
- **Falta:** as consultas dos 9 relatórios, a variante de `condicoesLoja` com várias lojas e o corte da exportação pela
  permissão de lucro (`vendas.ver_lucro`), que hoje só corta por `produtos.ver_custo`.

### shared (`packages/shared`)
- **Pronto:** as permissões `relatorios.vendas_geral`, `produtos_vendidos`, `fechamento_caixa`, `sangria_reforco`,
  `vendas_forma_pagamento`, `evolucao_vendas`, `produtos_clientes`, `exportar` (`src/permissoes.ts:184-201`),
  `vendas.ver_lucro` (176), `produtos.ver_custo` (64) e `auditoria.ver` (207). Perfis padrão (`src/perfis-padrao.ts`): o
  Gerente tem o prefixo `relatorios.` inteiro e `vendas.` (com `ver_lucro`), mas não `auditoria.ver`; o Financeiro tem
  `fechamento_caixa`, `sangria_reforco`, `vendas_forma_pagamento` e `exportar`; o Administrador tem tudo.
- **Pronto:** `src/relatorios.ts` e `src/relatorios-produtos.ts` (o molde: `RELATORIO_X`, `camposX`, `filtrosXSchema`,
  `consultaXSchema`, `RespostaX`; `camposPagina` com `TAMANHOS_PAGINA` = 20/25/35/50), `src/paginacao.ts`
  (`LIMITE_EXPORTACAO` 50.000, `LIMITE_EXPORTACAO_TAREFA` 5.000.000, `LIMITE_TODOS` 5000), `src/vendas.ts`
  (`FILTROS_TREINO`, `TIPOS_MOVIMENTO_REFORCO`/`SANGRIA`), `src/enums.ts` (`ACOES_AUDITORIA`, `ORIGENS_AUDITORIA`).
- **Pronto, com nomes a reaproveitar:** o período das consultas existentes é `dataInicial`/`dataFinal` (vendas, sessões,
  movimentos, Movimentação), com `MAXIMO_DIAS_MOVIMENTACAO = 366` (`relatorios.ts:146`) e a validação dele; a ordenação
  é `ordenar=campo:asc|desc` (`relatorios-produtos.ts:79-88`); a `listaDaQuery` é privada (`relatorios.ts:205`) e o
  `camposPagina` também (`relatorios-produtos.ts:29`).
- **Falta:** os contratos dos 9 relatórios; a permissão da Curva ABC; a regra pura da classificação ABC.

### Dados (sem coluna nova)
- `vendas`: `status` (na nuvem só `pedido_pendente`, `finalizada`, `cancelada`), `dia_operacional` (date, anulável no
  schema; o PDV sempre preenche), `finalizada_em`, `subtotal_bruto`, `desconto_itens`, `desconto_total`,
  `acrescimo_total`, `taxa_servico`, `taxa_entrega`, `valor_frete`, `total`, `troco`, `custo_total` (anulável),
  `qtd_itens` (os itens vivos, como na listagem),
  `operador_id`, `vendedor_id`, `cliente_id`, `numero_caixa`, `caixa_id`, `loja_id`, `devolucao` (hoje sempre `nenhuma`).
  Índices `ix_vendas_dia_operacional (loja_id, dia_operacional)`, `ix_vendas_loja_finalizada`, `ix_vendas_cliente_id`,
  `ix_vendas_operador_id`.
- `itens_venda`: `produto_id`, `quantidade`, `preco_tabela` (o preço que a **regra de preço** calculou antes de alteração
  manual: o atacado, a faixa, o mix ou o promocional, quando valeram, e não o varejo; `Venda.cs:1790`, MD 3.11.3, PDV-spec
  › `preco_tabela`), `preco_unitario`, `valor_bruto`, `desconto_item`, `desconto_promocao`, `desconto_rateado`,
  `acrescimo_rateado` (com a taxa de serviço só com `pdv.taxa_servico_no_documento_fiscal = true` e a de entrega com
  `fiscal.taxa_entrega_como = 'outro'`), `frete_rateado`, `valor_liquido`, `custo_unitario` (numeric 15,4, anulável),
  `cancelado`, `quantidade_devolvida` (hoje 0), `unidade`, `vendedor_id`, `kit_grupo_id`, `kit_produto_id`,
  `kit_descricao`, `vasilhame_item_origem_id`. **O combo nunca é linha própria** (MD 3.11.3 › `kit_grupo_id`): só os
  componentes viram linhas, com o combo em `kit_produto_id`. Índices `uq_itens_venda_sequencia (venda_id, sequencia)`,
  `ix_itens_venda_produto_id`.
- **Custo gravado pelo push** (`sync/handlers/vendas.ts:31-35`, `custoDosItens` 1454-1495): a nuvem **sempre** grava o
  `custo_unitario` dos itens não cancelados (sem movimento de baixa, o `preco_custo` do cadastro, que pode ser **zero**)
  e sempre grava o `vendas.custo_total` (Σ do custo dos itens antes da divisão, 2 casas no fim; o `custo_unitario` é
  esse custo ÷ quantidade, 4 casas, então Σ `custo_unitario × quantidade` pode diferir do `custo_total` em centavos). Só o
  item cancelado fica com custo nulo. Depois de `finalizada`, os `itens_venda` não aceitam UPDATE (só a
  `quantidade_devolvida`, `0029_fase3_vales_trocas.sql:342-344`); o `vendas.custo_total` aceita
  (`tg_vendas_imutavel`, `0012_vendas_caixa.sql:693-695`).
- `pagamentos_venda`: `forma_pagamento_id`, `descricao_forma`, `tipo_forma`, `valor` (já sem o troco; **inclui** a
  parte `valor_taxa_servico`, MD › `pagamentos_venda`), `valor_recebido`, `troco`, `valor_taxa_servico`,
  `taxa_pct` (snapshot), `status` (`pendente|aprovado|cancelado|estornado`). O push confere "pagamentos aprovados ×
  total" (`sync/handlers/vendas.ts:38`): Σ `pv.valor` aprovado = Σ `vendas.total`.
- Caixa: `sessoes_caixa` (`dia_operacional` NOT NULL, `operador_id`, `numero_caixa`, `caixa_id`), `movimentos_caixa`
  (sem `dia_operacional`: vem da sessão), `fechamentos_caixa` (`tipo`, `zera_caixa`, `total_calculado`, `total_digitado`,
  `diferenca` gerada, `ocorrido_em`, `usuario_anterior_id`), `fechamentos_caixa_formas`, `conferencias_caixa(_formas)`.
- `auditoria`: particionada por mês em `ocorrido_em`, append-only, `usuario_nome` gravado, `autorizado_por_id`, `antes`
  e `depois` com os segredos mascarados; índices `(entidade, registro_id, ocorrido_em desc)`, `(usuario_id, ocorrido_em)`
  e BRIN em `ocorrido_em`.

### Desempenho medido (levantamento de dados, PostgreSQL 16 local, 4 vCPU)
Massa sintética com as colunas e os índices reais: 182.500 vendas, 912.500 itens e 182.500 pagamentos (1 ano de uma
loja a 500 vendas por dia de 5 itens). Cards do Vendas geral em 1 ano ~22 ms; página de 50 vendas de 1 mês ~8 ms;
Produtos vendidos em 1 ano 650–740 ms (o `count(distinct venda_id)` é o mais caro); Curva ABC em 1 ano ~105 ms; formas em
1 ano ~80 ms; Evolução por hora em 2 anos ~142 ms; Produtos x Clientes, 100 linhas de 1 ano, ~18 ms. **Conclusão: nenhum
índice novo, nenhuma tabela de agregados e nenhuma visão materializada neste PR** (o agregado diário do roadmap, Fase 5,
fica para quando houver muitas lojas).

### Documentação
- ERP 3.5/3.6 (o padrão do relatório e as tarefas), 16 (nota de abertura com as regras comuns), 16.7, 16.8, 16.10, 16.11,
  16.13, 16.15, 16.16 e 17.3. **A Curva ABC não tem seção** (só a questão 12 da tabela 23.1 e a D10-2); o REL-B10 escreve a
  16.17. Roadmap › Fase 5 (entregas e Definição de pronto) e §16 (D10, D131–D135, D145).

---

## Fora do escopo

| Item | Motivo |
|---|---|
| DRE (resultado do mês) | D145: depois da Fase 4, junto do Financeiro geral (as despesas só existem com o Contas a Pagar e o plano de contas). **Não entra no menu neste PR** (um item novo sem `pronto` seria mais uma tela "Em construção", contra a ideia da D131); fica só no roadmap |
| Financeiro geral (16.6) | D131/D145: depende do financeiro da Fase 4. Continua no menu com o aviso da fase certa (REL-B11) |
| Comissão (16.9) e Produtos x Vendedor (16.12) | D10-1 (A) e D28: a loja não usa vendedor. Ficam no menu com o aviso |
| Recibos x Cupons (16.14) | D133: sem a NFC-e não há cupom fiscal para comparar; vai para a 3F |
| Tipo "Trocas" do Vendas geral e **toda** a regra da devolução (`quantidade_devolvida`) | D131: as trocas e a `quantidade_devolvida` só são gravadas pela Fase 3 (F3-B43), e hoje a coluna é sempre 0. Este PR **não lê** a `quantidade_devolvida` (um abatimento pela metade, só da quantidade, seria pior que nenhum, e um teste com o valor 0 não provaria nada); o **F3-B50A** (D221; antes previsto para o F3-B43) acrescenta o abatimento coerente (quantidade, valor e custo), no dia operacional da troca, e o Tipo "Trocas", com teste de um item devolvido |
| Venda feita no ERP (canal `erp`) | Fase 3 (PR-28). As consultas filtram `status = 'finalizada'` com `dia_operacional` não nulo, então uma venda do ERP entra sozinha quando existir |
| Aba Acessos dos Usuários, Integrações fora do menu (D134) e os textos desatualizados | PR enxuto da D135, depois deste. Exceção: o texto do `Historico` sobre a Auditoria, que este PR torna verdadeiro (REL-B9) |
| `<Relatorio>` completo da Fase 5 (agrupamento em árvore, várias tabelas, PDF gerado em arquivo, réplica de leitura, agregados diários) | Roadmap › Fase 5. Este PR usa a casca que existe, com o mínimo descrito no REL-B1 (nota pelo resultado, paginação pelos filtros, campo desabilitado por outro filtro) |
| Dashboard completo e o alerta de vencimento por e-mail | Fase 5, fora da D10 |
| Filtro da auditoria por sessão de caixa | A tabela `auditoria` não tem `sessao_caixa_id`; exigiria migração de uma tabela particionada |
| Qualquer coisa fiscal | Restrição do dono |

---

## Perguntas ao dono

São só as escolhas que mudam o que o dono vê na loja; as técnicas e as de permissão que hoje não mudam nada (só o dono usa
o ERP e não há gerente, decisoes-do-dono.md › piloto; o Encarregado é só PDV) ficaram nos Padrões, com nota no README. O
dono responde "1A, 2A…". Cada resposta vira uma decisão (**D146 a D150**, na ordem das perguntas) em
`docs/planos/decisoes-do-dono.md` e na tabela do `docs/roadmap.md` §16. **Sem resposta, o bloco implementa a recomendada
(★)** e registra no README como "padrão até a confirmação do dono".

**Respondidas pelo dono em 02/12/2026: "1A 2A 3A 4A 5A"** (todas na ★; D146 a D150).

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **REL-Q1** | Nos relatórios por produto (Produtos vendidos e Curva ABC), como aparece o combo? | **★(A)** Pelos produtos de dentro do combo (o que sai do estoque e tem custo): o "Combo churrasco" vendido aparece como as latas e o carvão dele. (B) Como o combo, numa linha só. (C) Os dois, com uma escolha "Ver por produto / por combo". | Com (A) a quantidade bate com a saída do estoque; com (B) o dono vê quantos combos vendeu, mas não quantas latas saíram por eles. | REL-B3, B10 |
| **REL-Q2** | Produtos vendidos: o Nuvem3 mostra três tabelas na mesma tela (30 mais vendidos, 10 menos vendidos e os não vendidos). Aqui, prefere uma tabela com uma escolha de visão ou as três de uma vez? | **★(A)** Uma tabela com a escolha "Visão" (Mais vendidos, Menos vendidos, Não vendidos, Todos os vendidos); o Excel sai sempre com a lista completa. (B) As três tabelas na mesma tela, como o Nuvem3 (a tela de relatório de hoje só tem uma tabela, então esta opção leva mais tempo). | Com (A) é um clique para trocar a visão; com (B) tudo aparece de uma vez, como o dono está acostumado. | REL-B3 |
| **REL-Q3** | Vendas geral com "Agrupado por" (cliente, data, hora, loja, caixa, forma): como o dono vê as vendas de um grupo? | **★(A)** Uma linha por grupo com as somas e o botão "Ver vendas", que mostra as vendas daquele grupo na mesma tela (o endereço da página guarda o filtro, então o "Voltar" do navegador volta ao agrupado). (B) Uma linha por grupo que se abre ali mesmo, mostrando as vendas embaixo (como a especificação pede; leva mais tempo para fazer). | Com (A) são dois cliques para ver as vendas de um dia; com (B) um, mas o PR demora mais. | REL-B2 |
| **REL-Q4** | Sangria/Reforço: o fundo de troco da abertura conta como Reforço, e a sangria feita no fechamento conta como Sangria? | **★(A)** Sim, os dois contam, com a coluna "Tipo" dizendo qual é (como as telas Reforços e Sangrias de hoje) e um filtro para separar. (B) Não: só a sangria e o reforço avulsos, feitos no meio do turno. | Com (A) o total bate com o dinheiro que entrou e saiu do caixa; com (B) o total mostra só as retiradas e entregas "extras". | REL-B5 |
| **REL-Q5** | Produtos x Clientes: quais vendas entram? | **★(A)** Só as vendas com cliente cadastrado. (B) Também as vendas só com o CPF ou o nome digitado na nota (sem cadastro), agrupadas pelo CPF. | Com (A) a lista é de clientes conhecidos; com (B) aparecem também os CPFs avulsos da nota (dado pessoal sem cadastro). | REL-B8 |

---

## Padrões aplicados sem pergunta (registrar nos READMEs como "padrão até a confirmação do dono")

**Escolhas técnicas e de permissão (sem efeito na loja hoje; o dono pode mudar depois)**
- **Gráfico:** um componente próprio em SVG no ERP (barras; colunas lado a lado ou linhas), sem biblioteca nova: sai igual
  na impressão e não pesa para abrir; a tabela com os números fica sempre embaixo. Se um dia precisar de mais recursos
  (zoom, legenda interativa), o `@mantine/charts` (com o `recharts`) entra por cima do mesmo contrato.
- **Permissão da Curva ABC:** uma permissão própria, "Relatório: Curva ABC" (`relatorios.curva_abc`), no grupo Relatórios:
  o Administrador (tudo) e o Gerente (o prefixo `relatorios.`) ganham sozinhos pelo seed idempotente, sem migração; nos
  cargos personalizados, o dono liga quando quiser (como fez com o Estoque Atual).
- **Auditoria para o Gerente:** não muda. Só o Administrador tem `auditoria.ver` por padrão; o dono libera "Auditoria: Ver"
  no cargo de quem quiser (com o salário e o custo escondidos de quem não pode vê-los, como a API já faz).
- **Fechamento cego (O3):** o valor calculado (o esperado) e as diferenças do Fechamento de caixa exigem, além de
  `relatorios.fechamento_caixa`, a `fechamentos_caixa.ver` (a mesma de quem vê o esperado hoje,
  `sessoes-caixa.controller.ts:121-124`). Sem ela, esses campos vêm nulos (na tela, no Excel e nos totais) e a ordenação
  por eles dá 403. O Gerente e o Financeiro padrão têm as duas; só um cargo personalizado com o relatório e sem
  `fechamentos_caixa.ver` vê o relatório sem o esperado.

**Regras de valor (todos os relatórios de venda)**
- **Venda que conta:** `v.status = 'finalizada' and v.dia_operacional is not null`. `pedido_pendente` e `rascunho` ficam
  fora. `cancelada` fica fora dos totais, salvo o Tipo "Canceladas" do Vendas geral (que lista só as canceladas, com os
  totais delas à parte). O cancelamento pelo ERP (`cancelamento_origem = 'erp'`) é cancelada como qualquer outra.
  **Diferença registrada com a `GET /vendas`:** a listagem de Vendas conta na quantidade também as canceladas e soma o
  `pedido_pendente` (que hoje nenhum caminho grava na nuvem); a comparação dos testes usa a `GET /vendas` com
  `situacao=finalizada`, e a `nota`/README do Vendas geral diz isso.
- **Item que conta:** `not i.cancelado`, com a `quantidade` inteira. A `quantidade_devolvida` **não é lida** neste PR
  (hoje é sempre 0; a regra inteira da devolução é do F3-B50A, "Fora do escopo").
- **Pagamento que conta:** `pv.status = 'aprovado'` (o estorno do cancelamento deixa `estornado`, que fica fora). Como o
  push confere "pagamentos aprovados × total", uma venda finalizada com pagamento não aprovado só existe se o push a
  aceitar: o teste usa uma, se a fixture permitir; senão, a regra fica registrada como defensiva.
- **Data:** o filtro de período é sempre sobre o **dia operacional** (`vendas.dia_operacional`, ou o da sessão de caixa
  para fechamento e movimentos; D7, corte padrão 05:00): a venda das 02:30 de 11/11 conta em 10/11. Como cada loja já
  grava o dia operacional no próprio fuso e com o próprio corte, "Todas as lojas" não precisa converter nada. A hora
  mostrada é `finalizada_em` no fuso da loja (`lojas.fuso_horario`), formatada como a listagem de Vendas faz hoje.
- **Ordem das horas** (agrupado por Hora do Vendas geral e Evolução por hora): a partir da hora de corte em vigor
  (`geral.dia_operacional_hora_corte`, ajustável por loja, D7): com **uma** loja escolhida, o corte dessa loja; com
  nenhuma ou várias, o corte da **empresa** (registrado no README e na `nota`). Teste com um corte diferente de 05:00.
- **Período:** `dataInicial`/`dataFinal` (os nomes das consultas que já existem), obrigatório, máximo **366 dias**
  contando as pontas (reaproveita o `MAXIMO_DIAS_MOVIMENTACAO` e a validação dele, extraída para uma função comum em
  `relatorios.ts`; 422 "O período vai até 366 dias"), padrão no ERP o mês corrente até hoje (`diaOperacionalHoje`).
  Evolução: dois anos inteiros. Auditoria: máximo **92 dias**.
- **Lojas:** multisseleção (`lojaIds`, pela `listaDaQuery` exportada; vazio = todas as permitidas); loja fora das
  permitidas = 403 (como `condicoesLoja`, que só monta SQL); loja inexistente = 422, conferida no `preparar` assíncrono de
  cada relatório (`ProvedorRelatorio.preparar`, que roda no pedido e na tarefa) pelo auxiliar comum
  `garantirLojasExistem(db, lojaIds)`, chamado também pela rota da tela. **Loja de treino fora por padrão** (D39/O10), com o
  filtro "Loja de treino" (`FILTROS_TREINO`: excluir/incluir/somente), mesmo quando a 16.x não diz.
- **Caixa:** o filtro é o número do caixa (`numeroCaixa`) e só vale com **uma** loja escolhida (o número se repete entre
  lojas); com nenhuma ou várias lojas, o ERP desabilita o campo (o `desabilitado` novo do `FiltroListagem`, REL-B1) e a API
  responde 422.
- **Dinheiro:** contas em `numeric` no PostgreSQL, `round(…, 2)::text` na saída (meio para longe do zero, ADR-05), nunca
  `float` nem `number` do JavaScript para somar; o ERP só formata (`reais`). Percentuais com 2 casas, calculados em
  `numeric` antes do arredondamento; divisão por zero = nulo, mostrado "—". Quantidades com até 3 casas.
- **Desconto (Vendas geral):** `desconto_itens + desconto_total` (como a listagem de Vendas). **Acréscimo:**
  `acrescimo_total`. **Total:** `vendas.total`. **Ticket médio:** Σ total ÷ quantidade de vendas. **Itens:** `qtd_itens`
  (os itens vivos da venda, como a listagem), sem somar quantidades de unidades diferentes.
- **Lucro e custo, uma regra só:** pelo custo **gravado**, nunca o atual.
  - Por venda: `total − custo_total` (a mesma conta do detalhe da venda).
  - Por produto: custo = Σ `custo_unitario × quantidade` dos itens, arredondado **só na soma** (2 casas no fim); lucro = Σ
    valor dos itens **com custo** − Σ custo deles; margem/lucro % sobre essa mesma base de valor. Como o `custo_unitario`
    é o custo do item dividido pela quantidade e arredondado a 4 casas, o custo por produto pode diferir do
    `vendas.custo_total` em centavos: a diferença fica registrada no README e na `nota` dos Produtos vendidos, e os testes
    que cruzam o custo dos dois relatórios aceitam até 1 centavo por item (o valor confere exato).
  - **Lucro %** = lucro ÷ venda × 100 (o "Margem %" da 16.13 é o mesmo); **Markup %** = lucro ÷ custo × 100 (ERP 16.1).
  - **Sem custo (nulo):** pelo push, só o item cancelado (que não conta) fica com custo nulo, e o `vendas.custo_total`
    sempre vem; o caminho é **defensivo**, para vendas antigas ou um custo apagado. A venda ou o item sem custo fica fora
    da soma do lucro e do custo, o lucro dele é "—", e a `nota` diz "N vendas sem custo gravado". O teste de integração
    monta o caso com um `update vendas set custo_total = null` explícito na massa (o `tg_vendas_imutavel` permite essa
    coluna), registrado no arquivo como a única exceção ao "só pelo push"; o item sem custo fica nos vetores do shared.
  - **Custo zero** (o caso real: produto sem `preco_custo` e sem baixa): conta como custo 0 (o lucro sai cheio), e a
    `nota` avisa "N vendas/produtos com custo zero: o lucro deles está inflado". Teste com um produto da massa de custo 0.
- **Permissão do lucro:** custo, lucro, lucro % e markup de venda exigem **`vendas.ver_lucro`** (a 16.15 e o detalhe da
  venda). Sem ela, a API devolve esses campos nulos e recusa (403) a ordenação ou o critério por eles. Na exportação, o
  provedor já recebe a sessão no `colunas(sessao, filtros)` (`exportar-relatorio.ts:86`): as colunas de lucro saem pelo
  auxiliar comum `semColunasLucro(colunas, sessao)` de `comum-vendas.ts`, **sem** mudar a infraestrutura de exportação e
  **sem** marcar essas colunas com `custo: true` (senão sairiam também sem `produtos.ver_custo`).
  `produtos.ver_custo` continua valendo para o custo de cadastro (os relatórios da Fase 2), que estes relatórios não
  mostram.
- **"Considerar descontos" (Produtos vendidos, Curva ABC):**
  - Sim = `valor_liquido` do item (com o desconto do item, o da promoção e o rateio do desconto e do acréscimo da venda).
    O `valor_liquido` pode levar também a taxa de serviço (com `pdv.taxa_servico_no_documento_fiscal = true`) e a de
    entrega (no `acrescimo_rateado` ou no `frete_rateado`, pela `fiscal.taxa_entrega_como`); por isso Σ `valor_liquido`
    só coincide com Σ `vendas.total` quando não há taxa fora do documento. Na Ice Beer, sem taxas, coincidem; a `nota`
    diz isso de forma geral.
  - Não = `round(quantidade × preco_tabela, 2)` por item, com o aviso "Valores sem descontos (preço de tabela da regra no
    momento da venda)". O `preco_tabela` é o preço que a **regra** escolheu antes de qualquer alteração manual (o atacado,
    a faixa, o mix e o promocional do cadastro incluídos, `Venda.cs:1790`), e **não** o varejo: o varejo da época não
    fica gravado em lugar nenhum. O README e a 16.13 registram isso.
  - Combo: o componente vem com `origem_preco = 'kit_rateio'`, e o `preco_tabela` dele pode não somar o preço de tabela
    do combo; o REL-B3 confere no `venda.finalizada.payload.json` (ou no `MotorPreco`) qual `preco_tabela` o componente
    recebe e explica na `nota`.
- **Combo:** o combo nunca é linha própria (MD 3.11.3): os relatórios mostram os componentes (REL-Q1 ★). O filtro
  Produto com um combo escolhido casa `i.produto_id = X or i.kit_produto_id = X` (no Vendas geral e nos Produtos x
  Clientes); nos relatórios por produto, o seletor de produto aceita o combo e traz os componentes vendidos por ele.
  **Casco cobrado** (`vasilhame_item_origem_id`): linha de produto normal. **Crédito de cascos:** é desconto de origem
  cliente e já está no rateio. **Complementos:** dentro do item (não viram linha). **Variações:** somadas no produto
  (D43/D44 tiraram as variações da Fase 3).
- **Forma `consumo_interno`:** hoje nenhuma venda a usa (a baixa interna é o PR-27, que "não conta como venda", F3-Q32);
  os relatórios a tratam como qualquer forma, e o PR-27 ajusta se a baixa virar venda (ajustado no F3-B52b, D235).
- **Vendedor:** o filtro Vendedor é sempre o **da venda** (`v.vendedor_id`, não o `itens_venda.vendedor_id`) e aparece no
  ERP com a regra da listagem de Vendas (README do ERP › decisão 96): com `usuarios.ver`, com a mesma lista do filtro
  Operador PDV (sem ela, nenhum dos dois aparece). O agrupamento por Vendedor fica sempre disponível (com a loja sem
  vendedor, tudo cai em "Sem vendedor"). A API aceita sempre.
- **Paginação:** os tamanhos do ERP (20/25/35/50, `TAMANHOS_PAGINA`), sem "Todos": a lista inteira sai no Excel. Os
  100/200/500 da 16.8 viram diferença registrada com o Nuvem3.
- **Exportação:** cada relatório registra um provedor (`exportacoes.registrar`), com a exportação exigindo
  `relatorios.exportar` + a permissão do relatório (o `garantirAcesso` padrão); até 50 mil linhas na hora, acima pela
  tarefa; nome do arquivo `Relatorio_<Nome>`. A auditoria `exportar` com a `localizacao` "Relatórios › <Nome>".
- **Links:** "Detalhes da venda" / "Visualizar venda" é um link para `/vendas/:id` (o detalhe que já existe, 15.4.1), só
  com `vendas.ver`; o fechamento abre `/financeiro/fechamentos-caixa/:sessaoId`, só com `fechamentos_caixa.ver`. Sem a
  permissão, a linha fica sem link. Nenhum modal novo.
- **Query:** os nomes dos filtros em camelCase e os que já existem reaproveitados (`dataInicial`/`dataFinal`, `lojaIds`,
  `ordenar=campo:asc|desc`, como `relatorios-produtos.ts`); só a `GET /auditoria`, que já existe e é usada pelo
  `Historico`, continua em snake_case.

**Testes (valem para todo bloco)**
- **Massa comum inventada** (REL-B1, `apps/api/test/integracao/massa-relatorios-vendas.ts`): semeada pelo push real
  com a chave do terminal (as fixtures de sync de `packages/shared/testes/sync/`, como `consultas-vendas-caixa.test.ts`),
  nunca por insert direto nas tabelas de venda (a única exceção é o `update vendas set custo_total = null` do caso sem
  custo, escrito à parte). Lojas "Loja Centro" e "Loja Bairro" (inventadas) e a loja de treino; produtos, todos com
  unidade **UN**: código **1** "Lata 350 ml" (R$ 5,00, custo 3,00), código **2** "Fardo 12 latas" (tabela R$ 60,00,
  atacado R$ 55,00, custo 40,00) e código **3** "Gelo 5 kg" (R$ 10,00, custo 4,00); o cliente cadastrado inventado
  "Cliente Teste"; CNPJ/CPF de teste; os números esperados ficam escritos no arquivo, conferidos à mão. Na Loja Centro,
  dia operacional 10/11/2026:
  - **V1:** 2 Latas a 5,00 = 10,00; sem cliente; dinheiro, recebido 20,00, troco 10,00 (pagamento 10,00); custo 6,00;
  - **V2:** 1 Fardo no atacado (`preco_tabela` 55,00), 55,00, desconto no total 5,00 = 50,00; **Cliente Teste**; PIX
    50,00; custo 40,00;
  - **V3:** 3 Latas = 15,00 + acréscimo 1,00 = 16,00; **Cliente Teste**; débito 16,00 com taxa 1,99%; custo 9,00;
  - **V4:** 1 Fardo a 60,00, **cancelada**;
  - **V5:** 1 Gelo 10,00 às **02:30 de 11/11** (hora local), dia operacional 10/11; dinheiro 10,00; custo 4,00;
  - mais uma venda na Loja Bairro e uma na loja de treino, que não podem aparecer nos casos com a Loja Centro.
  - **Regra dos dados extras:** o que cada bloco acrescenta (a venda sem custo, o produto de custo zero, o combo vendido,
    o produto inativo, a subcategoria, o produto de lucro negativo, as sessões de caixa e os movimentos) fica em **outro
    dia** (ex.: 12/11/2026) ou na Loja Bairro, e **não muda** os números de 10/11 da Loja Centro (86,00; 90,00; 59,00…).
- Todo endpoint novo testa: 401 sem sessão, **403 sem a permissão do relatório**, **403 com loja fora das permitidas**,
  422 com loja inexistente, as linhas só das lojas permitidas quando nenhuma loja é escolhida, a loja de treino fora por
  padrão, o período maior que o máximo (422), o decimal **exato** em texto (`'86.00'`, nunca `86`), a venda cancelada
  fora e a das 02:30 no dia anterior.
- Toda exportação testa o Excel com os mesmos números da tela, 403 sem `relatorios.exportar`, as linhas de uma loja não
  permitida fora e as colunas de lucro fora sem `vendas.ver_lucro`.
- Os números conferem com as telas que já existem na mesma massa: os totais do Vendas geral com os da `GET /vendas` com
  `situacao=finalizada` (mapeando `lojaIds` de uma loja → `lojaId`; `dataInicial`/`dataFinal` iguais); os do Fechamento
  de caixa com a `GET /sessoes-caixa`; os da Sangria/Reforço com as `GET /movimentos-caixa/sangrias|reforcos`.
- ERP (vitest + Testing Library, `simularApi` + `renderizarComSessao`): a tela com e sem `vendas.ver_lucro`, os filtros
  na URL, os cards, os totais, o vazio, o erro da API, o link condicionado à permissão e o Exportar chamando a rota certa.
- Testes sensíveis a tempo rodam sozinhos antes de concluir que há defeito; nada de relógio real no teste (data fixa).
- Nenhum dado real; nenhum teste temporário commitado.

**Documentação (vale para todo bloco; o `genesis-bloco` pede isso em cada um)**
- Cada bloco atualiza, no próprio commit: a sua seção da especificação (a 16.x, ou a 17.3, com a marca "[adiantado no PR
  Relatórios do dia a dia, D131/D10]" e as diferenças registradas com o Nuvem3); a sua decisão no README da API e no do
  ERP; a sua linha no `docs/andamento.md`; a anotação "[**Feito (REL-Bn)** …]" no bloco deste plano; e, se aplicou padrão
  sem pergunta, a sua entrada "Escolhas do REL-Bn" (D151 em diante, na ordem dos blocos) no roadmap §16 e no
  `decisoes-do-dono.md`, como "padrão até a confirmação do dono".
- O REL-B11 fica só com o que é de todos: a nota de abertura do 16, a 3.5, a 16.6/16.9/16.12/16.14, o roadmap › Fase 5 e
  o menu.

---

## O que a sessão não testa (D70) e como cobrir

Este PR não toca no PDV nem no Windows: tudo é API, banco e ERP, e a sessão cobre com os testes e com o
`verificar-local.sh` completo (integração no PostgreSQL 16 e 18, imagens e e2e). Ficam de fora:
- **A comparação com o Nuvem3 com os dados reais da Ice Beer** (roadmap › Fase 5, "números conferem com o Nuvem3"): o
  dono abre, depois da implantação, o Vendas geral, o Por forma de pagamento e o Fechamento de caixa de um mesmo dia nos
  dois sistemas e anota as diferenças; as conhecidas ficam escritas na `nota` de cada relatório e no README (preço de
  tabela × com desconto; abertura e sangria do fechamento; paginação 100/200/500).
- **O volume real de produção:** a sessão mede numa massa sintética (REL-B1); o dono avisa se algum relatório demorar mais
  de 5 s.
- **A impressão e o PDF de verdade** (`window.print()` num navegador real) e a aparência do gráfico: o vitest confere o
  conteúdo e as classes de impressão, não o papel. O dono imprime um relatório de cada tipo na primeira semana.
- **A Auditoria com as linhas reais do caixa** (as que o PDV manda em `auditoria.registros`): a massa de teste tem linhas
  de PDV inventadas.

---

## PRs

| PR | Blocos | Conteúdo | Release do PDV |
|---|---|---|---|
| **PR-REL "Relatórios do dia a dia"** | REL-B1..B11 (+ REL-SEG, se a revisão de segurança achar algo) | Base comum (consulta de vendas com várias lojas, corte do lucro na exportação, o mínimo da casca `<Relatorio>`, massa de teste e carga), os 9 relatórios na ordem da D10 e o menu, as especificações | — (nada muda no caixa) |

**Por que esta ordem:** a base vem primeiro porque os nove relatórios usam as mesmas regras (venda que conta, dia
operacional, lojas, lucro) e a mesma massa de teste; depois, a ordem da D10-1 (A), com a Curva ABC por último (D10-2) e
depois dos Produtos vendidos, de que ela reaproveita a agregação por produto. Cada relatório é um bloco (e um commit) para
que um defeito num deles possa ser desfeito sem levar os outros; os relatórios que somam dinheiro ou mexem em permissão,
escopo de loja ou dado pessoal são "completo" pela regra do `CLAUDE.md`. Cada bloco já liga o item do seu relatório no
menu (`pronto: true`), para a tela poder ser demonstrada no próprio bloco; o REL-B11 arruma o resto do menu. Os gráficos
entram com o primeiro relatório que os usa (barras no REL-B6, séries no REL-B7), para os revisores conferirem o componente
com um uso real.

**Antes do primeiro bloco** (sessão principal):
1. Mandar ao dono as REL-Q1..Q5 (nenhuma bloqueia o REL-B1; sem resposta, cada bloco segue a ★).
2. Abrir o branch do PR (ex.: `funcionalidade/relatorios-dia-a-dia`) a partir do `claude/blissful-cray-cvroui` (ou da
   `origin/main` `0380acb` com os commits `ca861b0` e `641f778`), nunca da `main` local. O `genesis-bloco` lê o plano do
   working tree do branch e não troca de branch, então o plano tem de estar nele.
3. Um commit só de documentação, "Plano dos Relatórios do dia a dia", com este plano e a seção "### PR-REL — blocos
   (Relatórios do dia a dia)" no `docs/andamento.md` (o branch, a base e uma linha por bloco, que cada bloco preenche).

**Fechamento do PR** (sessão principal, depois do commit do REL-B11; não é bloco do `genesis-bloco`, que não roda a
`security-review` nem espera os ~40 min do script):
1. A revisão de segurança do PR inteiro (D63, skill `security-review`): escopo de loja em cada consulta e em cada
   provedor, permissão por rota e na exportação, lucro sem `vendas.ver_lucro`, o esperado do fechamento cego sem
   `fechamentos_caixa.ver`, redação da auditoria na tela e no Excel, injeção pelos filtros e pela ordenação, período
   máximo.
2. Os achados confirmados corrigidos num commit próprio, verificado com rigor completo: o `genesis-bloco` com
   `bloco: "REL-SEG"` e, no `extra`, a lista dos achados (o bloco REL-SEG é só isso: corrigir os achados, com um teste
   para cada um, e registrar na decisão de README do relatório afetado).
3. O `scripts/verificar-local.sh` completo, em segundo plano, com a tabela do `.verificacao-local/resumo.md`.
4. O `pnpm --filter api carga:relatorios-vendas` com 12 meses de 3 lojas, com os tempos.
5. Abrir o PR com as duas tabelas no corpo. Se entrar commit depois (uma resposta do dono que muda um padrão, por
   exemplo), o `verificar-local.sh` completo roda de novo antes do merge.

---

## Blocos

### PR-REL – Relatórios do dia a dia

#### REL-B1 – Base dos relatórios de venda: consulta comum, lucro na exportação, o mínimo da casca e a massa de teste (ERP 3.5, 16; MD 3.11)
- **Tamanho:** G · **Rigor:** completo (regras de dinheiro e de lucro comuns a todos, permissão na exportação, escopo de
  loja)
- **Objetivo:** deixar prontas as peças que os nove relatórios usam, para que cada um seja só a sua consulta e a sua
  tela, com as mesmas regras de venda, dia, loja e lucro em todos.
- **Entregas:**
  - shared, arquivo novo `packages/shared/src/relatorios-vendas.ts` (reexportado no `index.ts`):
    - `camposPeriodoVendas` (`dataInicial`, `dataFinal` obrigatórios no formato `AAAA-MM-DD`, final ≥ inicial, no máximo
      366 dias pela validação do `MAXIMO_DIAS_MOVIMENTACAO`, extraída em `relatorios.ts` para uma função comum que a
      Movimentação continua usando igual), `camposLojasRelatorio` (`lojaIds` pela `listaDaQuery`, agora exportada de
      `relatorios.ts`, de uuid; `treino` de `FILTROS_TREINO` com padrão `excluir`; `numeroCaixa` opcional, que exige
      exatamente uma loja);
    - `camposPaginaRelatorio` (o `camposPagina` de `relatorios-produtos.ts` passa a ser exportado e reaproveitado);
    - regras puras em decimal (sobre `dec`/`decTexto`), com vetores: `percentual(parte, todo)`, `lucroPct(lucro, venda)`,
      `markupPct(lucro, custo)`, `ticketMedio(total, quantidade)`, `variacaoPct(anterior, atual)`, todas nulas na divisão
      por zero e com 2 casas. A API calcula em SQL; as funções servem aos testes como a conta de referência e ao ERP onde
      ele precisar mostrar uma conta derivada.
  - API:
    - `apps/api/src/relatorios/comum-vendas.ts`: `condicoesLojas(sessao, {lojaIds, treino})` (a variante de
      `condicoesLoja` com lista, só SQL: 403 se alguma loja estiver fora das permitidas; alias `l`),
      `garantirLojasExistem(db, lojaIds)` (422 com a loja inexistente; chamado no `preparar` de cada provedor e na rota da
      tela), `garantirCaixaComUmaLoja(f)` (422), `VENDA_CONTA` (`v.status = 'finalizada' and v.dia_operacional is not
      null`), `ITEM_CONTA` (`not i.cancelado`), `PAGAMENTO_CONTA` (`pv.status = 'aprovado'`), `periodoVendas(f)` (sobre
      `intervaloDia(sql\`v.dia_operacional\`, …)`), `semLucro(sessao)` (`!sessao.permissoes.has('vendas.ver_lucro')`),
      `semColunasLucro(colunas, sessao)` (tira as colunas de lucro do `colunas(sessao, …)` do provedor; a infraestrutura de
      exportação não muda) e `horaDeCorte(lojaIds)` (o corte da loja com uma loja, o da empresa com várias; a ordem das
      horas).
  - ERP, o mínimo da casca (com teste):
    - `componentes/relatorio/Relatorio.tsx`: `nota` aceita também `(resultado) => ReactNode` (as notas que dependem dos
      números: "N vendas sem custo gravado", "N sessões sem o fechamento"); o `ResultadoRelatorio` ganha `extra?:
      Record<string, unknown>` para a página montar a nota com os campos da resposta (ex.: `semCusto`); a `paginacao`
      aceita também `(params) => PaginacaoRelatorio | undefined` (os Produtos vendidos sem paginação nas visões de 30 e
      10 e paginados nas outras);
    - `componentes/listagem/Listagem.tsx`: o `FiltroListagem` ganha `desabilitado?: (valores) => boolean`, ligado no
      `Listagem.tsx` e no `Relatorio.tsx` (o Caixa desabilitado sem exatamente uma loja; o valor some ao desabilitar);
    - `paginas/relatorios/filtrosVendas.tsx`: os filtros comuns como `FiltroListagem` (`filtroPeriodo` com o padrão do
      mês corrente, `filtroLojas` em multisseleção pelas lojas permitidas, `filtroTreino` (o `useFiltroTreino`),
      `filtroCaixa` com o `desabilitado`, `filtroOperador` e `filtroVendedor` (`useOpcoesOperadores`, só com
      `usuarios.ver`, decisão 96)), `colunasLucro(pode)` (as colunas de lucro só com `vendas.ver_lucro`) e `LinkVenda`.
  - Teste e carga:
    - `apps/api/test/integracao/massa-relatorios-vendas.ts`: a massa comum (seção Padrões › Testes), com as fixtures de
      sync, os códigos e a unidade dos produtos, o Cliente Teste e os números esperados escritos;
    - `apps/api/test/carga/relatorios-vendas.ts` e o script `pnpm --filter api carga:relatorios-vendas`, no molde do
      `carga/estoque-atual.ts` (fora do `pnpm test` e do `verificar-local.sh`): num ambiente descartável
      (`criarAmbiente`), gera 1 ano de uma loja (182.500 vendas, 912.500 itens, 182.500 pagamentos, dados inventados com
      `generate_series`) e, com `--lojas=3`, os 12 meses de 3 lojas; com a API no mesmo processo e uma sessão de
      Administrador, chama a rota de verdade de cada relatório pronto (`GET /relatorios/*`) e imprime o pior de 3
      repetições; apaga os bancos no fim. No REL-B1 mede a consulta base (os cards do período de 1 ano pelo
      `VENDA_CONTA`); cada bloco de relatório acrescenta o seu caso e a sua meta.
- **Arquivos:** `packages/shared/src/{relatorios-vendas.ts, relatorios-vendas.spec.ts, relatorios.ts,
  relatorios-produtos.ts, index.ts}`, `apps/api/src/relatorios/comum-vendas.ts`, `apps/api/test/integracao/{massa-relatorios-vendas.ts,
  relatorios-vendas-comum.test.ts}`, `apps/api/test/carga/relatorios-vendas.ts`, `apps/api/package.json` (script),
  `apps/erp-web/src/componentes/relatorio/{Relatorio.tsx, Relatorio.test.tsx}`,
  `apps/erp-web/src/componentes/listagem/{Listagem.tsx, Listagem.test.tsx}`,
  `apps/erp-web/src/paginas/relatorios/{filtrosVendas.tsx, filtrosVendas.test.tsx}`. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - shared: os vetores das regras puras (inclusive 0 ÷ 0, negativo, 31,395 → 31,40, 0,5 centavo) e os schemas (período
    invertido, 367 dias, `numeroCaixa` com duas lojas, `lojaIds` repetido); a Movimentação continua recusando 367 dias
    com a mesma mensagem;
  - integração (`relatorios-vendas-comum.test.ts`): `condicoesLojas` com uma, várias, nenhuma, fora das permitidas (403)
    e a de treino; `garantirLojasExistem` com a inexistente (422); `horaDeCorte` com uma loja de corte 06:00 e com
    várias; a massa comum carrega e a `GET /vendas?situacao=finalizada&lojaId=<Loja Centro>&dataInicial=2026-11-10&dataFinal=2026-11-10`
    confere os números dela (quantidade 4, total 86,00, a V5 em 10/11); um provedor de teste com `semColunasLucro` tira
    as colunas de lucro sem `vendas.ver_lucro` e as mantém sem `produtos.ver_custo`; os provedores da Fase 2 continuam
    cortando por `produtos.ver_custo`;
  - ERP: a `nota` em função do resultado (com o `extra`), a `paginacao` em função dos parâmetros, os relatórios da Fase 2
    iguais a antes (a `nota` fixa e a `paginacao` fixa continuam valendo); o `desabilitado` no `Listagem` e no
    `Relatorio` (Caixa desabilitado com duas lojas e habilitado com uma; o valor some ao desabilitar); o padrão do período.
- **Pronto:** `pnpm test` verde com a massa comum carregada e conferida pela `GET /vendas?situacao=finalizada`;
  `pnpm --filter api carga:relatorios-vendas` roda localmente e imprime o tempo da consulta base de 1 ano; a exportação de
  um provedor de venda sai sem as colunas de lucro para um usuário sem `vendas.ver_lucro`; os relatórios da Fase 2
  exportam e abrem igual a antes.
- **Depende de:** o commit do plano (seção PRs › Antes do primeiro bloco).
- [**Feito (REL-B1)** (README da API › decisão 243; README do ERP › decisão 98; ERP 3.5; D151, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos. (1) O markup puro ficou `markupLucroPct(lucro,
  custo)`: `precos.ts` já exporta `markupPct(custo, venda)` e os nomes colidiam no `index.ts` do shared. (2) A regra do
  período extraída chama-se `conferirPeriodo` (em `relatorios.ts`, com o máximo como parâmetro) e o shared ganhou o
  `regrasFiltrosVendas` e o `filtrosVendasComunsSchema` (os campos comuns juntos), mais o teto de 200 lojas no
  `lojaIds`. (3) `horaDeCorte(db, lojaIds)` lê o banco (devolve `HH:MM`), e `ordemDaHora(hora, corte)` dá a posição da
  hora no dia operacional, para o agrupado por Hora e a Evolução. (4) As colunas de lucro de um provedor são marcadas
  com `lucro: true` (o tipo `ColunaVenda`) e o `semColunasLucro` as tira e devolve colunas comuns. (5) O
  `garantirLojasExistem` roda depois do escopo (`condicoesLojas`, 403), para não dizer a quem não pode ver se a loja de
  outro existe; a loja **excluída** (exclusão lógica) existe e vale no filtro, como vale em "Todas as lojas" (relatório
  de histórico), e os `lojaIds` chegam em minúsculas (o id colado em maiúsculas é a mesma loja). (6) No ERP, o `filtroLojas` tem a loja de contexto do cabeçalho como padrão (ERP 3.1), o `useFiltrosVendas`
  junta os filtros comuns na ordem da tela e o `semDesabilitados` também tira o valor desabilitado que chega por um link
  antigo. (7) A carga mede, no REL-B1, a consulta base numa conexão direta (não há rota de relatório ainda); os blocos
  acrescentam os casos pela rota. Medido: 33 ms para 1 ano de uma loja (182.500 vendas).]

#### REL-B2 – Vendas geral (ERP 16.15)
- **Tamanho:** G · **Rigor:** completo (dinheiro, lucro, agrupamentos)
- **Objetivo:** o dono vê todas as vendas do período com subtotal, desconto, acréscimo, total, custo e lucro, os cards do
  período e as somas por cliente, dia, hora, loja, caixa ou forma de pagamento, e exporta para o Excel.
- **Entregas:**
  - shared (`relatorios-vendas.ts`): `RELATORIO_VENDAS_GERAL = 'vendas-geral'`, `filtrosVendasGeralSchema`
    (período, lojas, treino, `numeroCaixa`, `operadorId`, `vendedorId`, `semVendedor`, `clienteId`, `semCliente`,
    `produtoId`, `formaPagamentoId`, `somenteForma` (booleano, exige a forma), `hora` (0–23, a hora local da loja; o
    filtro do "Ver vendas" do grupo Hora), `tipo` (`vendas` | `canceladas`, padrão `vendas`; sem `trocas`, D131),
    `agruparPor` (`nenhum` | `cliente` | `data` | `hora` | `loja` | `caixa` | `vendedor` | `forma_pagamento`), `ordenar`
    (`campo:asc|desc`)), `consultaVendasGeralSchema` (com a página), `LinhaVendaGeral`, `LinhaGrupoVendaGeral`,
    `RespostaVendasGeral` (`itens`, `total`, `pagina`, `tamanho`, `resumo`: `quantidade`, `subtotal`, `acrescimos`,
    `descontos`, `total`, `custo`, `lucro`, `lucroPct`, `markupPct`, `ticketMedio`, `semCusto`, `custoZero`);
  - API: `GET /relatorios/vendas-geral` (`@Permissao('relatorios.vendas_geral')`) em
    `apps/api/src/relatorios/vendas-geral.ts`:
    - analítico: uma linha por venda — Loja, Caixa, número (`numero_exibicao`), Cliente (`pessoas.nome`, ou o
      `nome_nota`, ou "Consumidor"), Data/Hora (`finalizada_em`), Usuário (operador, `usuarios.nome`), Itens
      (`qtd_itens`), SubTotal (`subtotal_bruto`), Desconto (`desconto_itens + desconto_total`), Acréscimo
      (`acrescimo_total`), Custo (`custo_total`), Total (`total`), Lucro R$, Lucro %, Formas
      (`string_agg(descricao_forma, ' + ' order by sequencia)` dos pagamentos que contam) e o `id` para o link;
    - filtros: Cliente = `v.cliente_id` (`semCliente` = `v.cliente_id is null`); Produto = `exists` em `itens_venda`
      (item que conta) com `i.produto_id = X or i.kit_produto_id = X` (o combo casa pelos componentes vendidos por ele),
      com os totais da venda inteira; Forma = `exists` do pagamento com a forma; "Somente a forma selecionada" = além
      disso `not exists` de pagamento com outra forma; Usuário PDV = `v.operador_id`; Vendedor = `v.vendedor_id`
      (`semVendedor` = nulo); Hora = a hora local de `finalizada_em` no fuso da loja;
    - agrupado (REL-Q3 ★): uma linha por grupo com Qtd vendas, SubTotal, Desconto, Acréscimo, Total, Custo, Lucro,
      Lucro % e os filtros que o "Ver vendas" aplica. Data = dia operacional (`dataInicial` = `dataFinal` = o dia); Hora =
      hora local de `finalizada_em` no fuso de cada loja, ordenada a partir da hora de corte em vigor (`horaDeCorte`:
      a da loja com uma loja, a da empresa com várias; `hora`); Loja (`lojaIds`); Caixa = loja + número (`lojaIds` da
      loja + `numeroCaixa`); Cliente (`clienteId`; os sem cadastro num grupo "Sem cliente", `semCliente`); Vendedor
      (`vendedorId`; os sem vendedor em "Sem vendedor", `semVendedor`); Forma de pagamento (`formaPagamentoId`): a venda
      entra em cada forma que usou, com **Qtd vendas e o Total pago naquela forma** (Σ `pv.valor`), e as demais métricas
      ficam "—" (para não contar a venda duas vezes; a `nota` explica);
    - cards (`resumo`) do período inteiro numa segunda ida; os campos de custo e lucro nulos e a ordenação por eles 403
      sem `vendas.ver_lucro`; `semCusto` = vendas com `custo_total` nulo, `custoZero` = vendas com `custo_total` = 0
      (as duas na `nota`, pelo `extra`);
    - Tipo "Canceladas": só `status = 'cancelada'`, com a data e o motivo do cancelamento; cards da mesma forma (é o
      total do que foi cancelado);
    - `provedorVendasGeral()` com `semColunasLucro` no `colunas(sessao, …)` e `garantirLojasExistem` no `preparar`,
      analítico e agrupado conforme o filtro, registrado em `servicos.ts`.
  - ERP: `apps/erp-web/src/paginas/relatorios/VendasGeral.tsx` (`ROTA_VENDAS_GERAL`) sobre o `<Relatorio>`: os filtros na
    ordem da 16.15 (Data, Lojas, Caixa, Cliente com `SeletorPessoa`, Agrupado por, Tipo, Vendedor (só com
    `usuarios.ver`, decisão 96), Usuário PDV, Produto com `SeletorProduto`, Forma de pagamento, Somente a forma), os 8
    cards, as colunas, a linha de totais, o link "Detalhes" (`LinkVenda`), a `nota` em função do resultado (sem custo,
    custo zero, a diferença com a listagem de Vendas e, no agrupado por forma, a explicação) e, no agrupado, o botão
    "Ver vendas" (troca `agruparPor` para `nenhum` e acrescenta na URL os filtros do grupo, inclusive `hora`,
    `semCliente` e `semVendedor`); rota com `ExigePermissao permissao="relatorios.vendas_geral"` em `rotas.tsx`; o item
    do menu com `pronto: true` e o comentário do bloco.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts` (+ spec), `apps/api/src/relatorios/{vendas-geral.ts,
  relatorios.controller.ts}`, `apps/api/src/servicos.ts`, `apps/api/test/integracao/relatorio-vendas-geral.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/paginas/relatorios/{VendasGeral.tsx,
  VendasGeral.test.tsx}`, `apps/erp-web/src/{rotas.tsx, menu.ts}`; a 16.15, os READMEs e o andamento (Padrões ›
  Documentação). Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - integração, na massa comum, Loja Centro, 10/11/2026 a 10/11/2026: Qtd vendas **4**, SubTotal **90,00**, Descontos
    **5,00**, Acréscimos **1,00**, Total **86,00**, Custo **59,00**, Lucro **27,00**, Lucro % **31,40**, Markup %
    **45,76**, Ticket médio **21,50**; a V5 (02:30 de 11/11) está em 10/11 e a V4 (cancelada) fora; Tipo "Canceladas"
    devolve só a V4 (60,00); agrupado por Forma: Dinheiro 2 vendas / 20,00, PIX 1 / 50,00, Débito 1 / 16,00; agrupado por
    Hora põe a V5 na linha das 02h, depois das 23h, e, com a Loja Centro de corte 06:00, a ordem começa nas 06h; agrupado
    por Cliente: "Cliente Teste" 2 vendas / 66,00 e "Sem cliente" 2 / 20,00; os filtros do "Ver vendas" de cada grupo
    (`hora=2` devolve só a V5; `semCliente=true` devolve V1 e V5) somam o mesmo que a linha do grupo; Produto = Fardo
    devolve V2 com o total 50,00 da venda inteira; Produto = o combo da massa (em 12/11) devolve a venda do combo;
    "Somente a forma" Dinheiro devolve V1 e V5; sem `vendas.ver_lucro` os campos de custo e lucro vêm nulos e
    `ordenar=lucro:desc` dá 403; em 12/11, a venda com `custo_total` nulo (o `update` da massa) aparece com o lucro "—"
    e `semCusto = 1`, e a do produto de custo zero conta em `custoZero`; os totais batem com a
    `GET /vendas?situacao=finalizada` dos mesmos filtros; o Excel sai com as mesmas linhas e, sem `vendas.ver_lucro`, sem
    as colunas de lucro;
  - ERP: cards e totais formatados, colunas de lucro só com a permissão, a `nota` com o `semCusto`, "Ver vendas" grava os
    filtros do grupo na URL (inclusive o de Hora e o de "Sem cliente"), o link "Detalhes" some sem `vendas.ver`, o filtro
    Vendedor aparece só com `usuarios.ver`.
- **Pronto:** com a API local e a massa comum,
  `GET /api/relatorios/vendas-geral?dataInicial=2026-11-10&dataFinal=2026-11-10&lojaIds=<Loja Centro>` devolve os cards
  acima; a tela abre pelo menu Relatórios › Vendas › Vendas geral; o Excel tem os mesmos números; nada é gravado no banco
  além da auditoria `exportar`; `carga:relatorios-vendas` mostra 1 ano de uma loja abaixo de **1 s**.
- **Depende de:** REL-B1; REL-Q3 (ou a ★).
- [**Feito (REL-B2)** (README da API › decisão 244; README do ERP › decisão 99; ERP 16.15; D152, confirmada pelo dono em 04/12/2026 (A); REL-Q3 na opção (A), respondida pelo dono (02/12/2026), D148): como descrito, com estes complementos. (1) A ordenação
  (`ordenar`) é validada pela visão: `ORDENACOES_VENDAS_GERAL` por venda (padrão a data) e `…_AGRUPADO` com
  agrupamento (padrão `grupo`, a ordem natural do grupo); o desempate é sempre crescente pela data. (2) A resposta traz
  `referencias` (o nome do cliente e do produto filtrados, para o seletor reaberto pelo link, como a Movimentação) e o
  agrupado traz a `chave` e o `rotulo` de cada grupo além dos `filtros`. (3) No Tipo "Canceladas", o pagamento que
  conta inclui o estornado pelo cancelamento (senão a venda cancelada não teria forma). (4) Os pares que se excluem
  (cliente e "Sem cliente", vendedor e "Sem vendedor") e "Somente a forma" sem a forma são 422 no shared, e o ERP
  desabilita um campo pelo outro. (5) O `<Relatorio>` ganhou o filtro **oculto** da `<Listagem>` (o cliente, o vendedor,
  o produto e a forma que chegam pelo "Ver vendas" a quem não tem a permissão da lista de onde o filtro é escolhido). (6)
  A massa ganhou os **dados extras de 12/11** (`carregarExtrasVendas`, `ESPERADO_CENTRO_12_11`): o "Combo churrasco", o
  "Brinde chaveiro" de custo zero, uma venda paga em dinheiro + PIX (para o "Somente a forma" e o agrupado por forma) e
  a venda sem custo gravado, às 05:30, 06:30, 12:00 e 13:00 (a ordem das horas com o corte de 05:00 e de 06:00). (7)
  Carga, 1 ano de uma loja: por venda 213 ms (1ª página) e 740 ms (última); agrupado por forma 737 ms, por hora 485 ms,
  por cliente 215 ms (abaixo de 1 s); a carga confere a meta de cada caso (`limiteMs`: 1 s com uma loja, 5 s com
  todas) e a última página é a do escopo do caso. (8) A Data/Hora e o "Cancelada em" (tela e arquivo) saem no fuso da
  loja, como a Hora do filtro e do agrupado (`lojaFuso` na linha; `naHoraDoFuso` no arquivo). (9) No agrupado por
  forma com a Forma filtrada, só ela vira grupo (o "Ver vendas" de outra forma perderia o filtro da tela). (10) No Tipo
  "Canceladas", a nota tem o texto das canceladas.]

#### REL-B3 – Produtos vendidos, considerando os descontos (ERP 16.13)
- **Tamanho:** G · **Rigor:** completo (dinheiro com rateio, lucro pelo custo gravado)
- **Objetivo:** o dono vê os produtos mais e menos vendidos do período, com quantidade, valor com ou sem os descontos,
  custo e lucro, e a lista dos produtos ativos que não venderam.
- **Entregas:**
  - shared: `RELATORIO_PRODUTOS_VENDIDOS = 'produtos-vendidos'`, `filtrosProdutosVendidosSchema` (período, lojas, treino,
    `numeroCaixa`, `operadorId`, `vendedorId` (o da venda, `v.vendedor_id`), `produtoId` (um produto ou um combo),
    `marcaId`, `categoriaId`, `considerarDescontos` (booleano, padrão `true`), `visao` (`mais_vendidos` padrão |
    `menos_vendidos` | `nao_vendidos` | `todos`), `ordenar` (`campo:asc|desc`, com o campo entre `quantidade` (padrão),
    `valor_total`, `nome`, `lucro`, `margem`, `custo_total` e `num_vendas`)), `LinhaProdutoVendido`,
    `LinhaProdutoNaoVendido`, `RespostaProdutosVendidos` (com `semCusto` e `custoZero`, os produtos com algum item sem
    custo ou de custo zero);
  - API: `GET /relatorios/produtos-vendidos` (`relatorios.produtos_vendidos`) em
    `apps/api/src/relatorios/produtos-vendidos.ts`:
    - `sqlItensVendidos(f)` exportado (o REL-B10 reaproveita): `itens_venda i join vendas v` com `VENDA_CONTA` e
      `ITEM_CONTA`, agrupado por `i.produto_id` (REL-Q1 ★: o componente do combo é o produto da linha) com Σ `quantidade`,
      `count(distinct v.id)` (Nº de vendas), valor (Sim: Σ `valor_liquido`; Não: Σ `round(quantidade × preco_tabela,
      2)`), custo e lucro pela regra única dos Padrões (custo = Σ `custo_unitario × quantidade` arredondado só na soma;
      lucro = Σ valor dos itens com custo − Σ custo deles), margem (lucro ÷ a mesma base de valor), valor unitário médio
      (valor ÷ quantidade, 2 casas, calculado antes do arredondamento);
    - Produto = `i.produto_id = X or i.kit_produto_id = X` (o combo escolhido traz os componentes vendidos por ele);
      Marca = `produtos.marca_id`; Categoria = `produtos_categorias` com a árvore inteira (como o 16.1, o mesmo trecho de
      `produtos-geral.ts`); Caixa, Usuário PDV e Vendedor pela venda;
    - visões: `mais_vendidos` = os 30 primeiros pelo `ordenar` decrescente e `menos_vendidos` = os 10 últimos entre os
      vendidos, pelo mesmo critério crescente (as duas sem paginação: a `paginacao` em função dos parâmetros, REL-B1);
      `todos` = todos os vendidos e `nao_vendidos` = produtos ativos, não excluídos, que não são combo nem insumo, com
      `not exists` de item que conta no período e nas lojas, as duas paginadas nos tamanhos do ERP (o Excel leva todos);
    - Unidade = a do cadastro do produto (sigla), não o snapshot do item;
    - totais do relatório inteiro: Σ valor, Σ custo, Σ lucro e a margem; **sem total de quantidade** (unidades
      misturadas, UN × KG);
    - sem `vendas.ver_lucro`: custo, lucro e margem nulos; `ordenar` por `lucro`, `margem` e `custo_total` dá 403;
    - o `preco_tabela` do componente do combo (`origem_preco = 'kit_rateio'`): conferir no `venda.finalizada.payload.json`
      (ou no `MotorPreco`) o que o caixa grava e explicar na `nota` do "Não";
    - `provedorProdutosVendidos()` (`semColunasLucro`, `garantirLojasExistem`): o Excel leva sempre a lista completa dos
      vendidos (ou dos não vendidos, se for essa a visão), como a 16.13 pede.
  - ERP: `paginas/relatorios/ProdutosVendidos.tsx` com a escolha "Visão" (REL-Q2 ★), os filtros da 16.13 (Vendedor só com
    `usuarios.ver`), "Considerar descontos" (Sim/Não) com a `nota` "Valores sem descontos (preço de tabela da regra no
    momento da venda)" quando Não, e a de custo (sem custo, custo zero, a diferença de centavos com o Vendas geral), as
    colunas Código, Produto, Unidade, Quantidade, Nº vendas, Valor unitário médio, Total, Custo*, Lucro*, Margem %* e a
    linha de totais; o menu e a rota.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts` (+ spec), `apps/api/src/relatorios/{produtos-vendidos.ts,
  relatorios.controller.ts}`, `apps/api/src/servicos.ts`, `apps/api/test/integracao/relatorio-produtos-vendidos.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/paginas/relatorios/{ProdutosVendidos.tsx,
  ProdutosVendidos.test.tsx}`, `rotas.tsx`, `menu.ts`; a 16.13, os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - integração, massa comum, Loja Centro, 10/11/2026, "Considerar descontos" Sim: Lata **5** un, **2** vendas, total
    **26,00** (10,00 + 15,00 + 1,00 de acréscimo rateado), custo **15,00**, lucro **11,00**, margem **42,31**; Fardo **1**,
    total **50,00** (o desconto de 5,00 rateado), custo **40,00**, lucro **10,00**; Gelo **1**, **10,00**, custo **4,00**;
    Σ total **86,00** (= o total do Vendas geral, sem taxa nesta massa) e Σ custo **59,00** (= o do Vendas geral; um vetor
    à parte, com um custo que não divide exato, mostra a diferença de até 1 centavo por item registrada); "Não": Lata
    **25,00**, Fardo **55,00** (o `preco_tabela` da regra, o atacado; não o varejo de 60,00), Gelo **10,00**, Σ **90,00**
    (= o SubTotal do Vendas geral); o Fardo cancelado (V4) não conta; visão `menos_vendidos` ordenada ao contrário;
    nos dados extras de 12/11: `nao_vendidos` traz um produto ativo da massa sem venda e não traz o inativo nem o combo;
    o combo vendido aparece pelos componentes e `produtoId=<combo>` traz só eles; Categoria pega o produto de uma
    subcategoria; o produto de custo zero conta em `custoZero`; sem `vendas.ver_lucro`, 403 no `ordenar=lucro:desc`; o
    Excel tem a lista completa;
  - ERP: a troca de visão grava na URL e liga/desliga a paginação; a nota do "Não" aparece só com "Não"; colunas de lucro
    só com a permissão.
- **Pronto:** `GET /api/relatorios/produtos-vendidos` na massa comum devolve os números acima; a tela abre pelo menu; o
  Excel confere; `carga:relatorios-vendas`: 1 ano de uma loja abaixo de **2 s** (medido ~0,7 s).
- **Depende de:** REL-B1; REL-Q1 e REL-Q2 (ou as ★).
- [**Feito (REL-B3)** (README da API › decisão 245; README do ERP › decisão 100; ERP 16.13; D153, confirmada pelo dono em 04/12/2026 (A); REL-Q1 e REL-Q2 na opção (A), respondida pelo dono (02/12/2026), D146 e D147): como descrito, com estes desvios e
  complementos. (1) **O `preco_tabela` do componente do combo:** o caixa grava a parte do preço do combo rateada para
  ele (`Venda.cs`: `precoTabela = precoUnitario`; o `ComboTests` confere), não o preço avulso; a fixture
  `venda.finalizada.payload.json`, escrita à mão na versão inicial, traz o avulso e não mudou (o push não confere o
  `preco_tabela`). A nota do "Não" diz isso. (2) **A ordenação pela visão:** nos mais e nos menos vendidos o campo do
  `ordenar` é o critério e a direção vem da visão; o nome lá é 422; nos não vendidos só o nome (outro campo, 422). No
  ERP, o "Ordenado por" mostra o Nome só na visão Todos e fica desabilitado nos não vendidos, como o "Considerar
  descontos". (3) **Os não vendidos** levam a marca e o preço de venda do cadastro (sem custo) e a resposta deles vem
  com `resumo` nulo (sem os totais dos vendidos); o filtro Produto, ali, é o próprio produto. (4) **Numa ida só ao
  banco:** a agregação por produto é lida uma vez (`with g as materialized`, os totais e a página por `left join
  lateral`); com os totais numa segunda ida, os mais vendidos levavam 1,3 s e os não vendidos 1,8 s; numa ida, 0,9 s e
  0,8 s (pior caso, todos sem os descontos pelo lucro: 1.038 ms). (5) Os **dados extras dos relatórios por produto**
  (`carregarExtrasProdutos`, em 13/11/2026, fora de 10/11 e 12/11): a marca, o departamento com a subcategoria, a
  "Cerveja long neck" nela, o produto inativo e a matéria-prima (o REL-B10 reaproveita). (6) O item sem custo gravado
  não pode ser montado pelo push (o push sempre grava o do item vivo, e o item finalizado não aceita UPDATE): o caso
  fica no vetor do `custoProdutoRelatorio` do shared, com o da diferença de 1 centavo (custo 1,00 em 300 unidades); a
  venda sem custo gravado da massa de 12/11 tem o custo nos itens e conta aqui. (7) Os totais `semCusto`/`custoZero` contam
  **produtos** (com algum item sem custo ou de custo zero), e cada linha traz `itensSemCusto`/`itensCustoZero`.]

#### REL-B4 – Fechamento de caixa (ERP 16.7; MD 3.12.4)
- **Tamanho:** M · **Rigor:** completo (dinheiro: calculado × digitado × conferido; o esperado do fechamento cego)
- **Objetivo:** o dono vê os fechamentos e as trocas de turno de várias lojas no período, com a falta em vermelho e a sobra
  em azul, a soma das diferenças e o saldo líquido, e abre a sessão com um clique.
- **Entregas:**
  - shared: `RELATORIO_FECHAMENTO_CAIXA = 'fechamento-caixa'`, `filtrosFechamentoCaixaSchema` (período, lojas, treino,
    `numeroCaixa`, `operadorId`, `situacao` opcional: `fechada` | `conferida` | `divergente`), `LinhaFechamentoCaixa`,
    `RespostaFechamentoCaixa` (com `sessoesSemFechamento`);
  - API: `GET /relatorios/fechamento-caixa` (`relatorios.fechamento_caixa`) em `apps/api/src/relatorios/fechamento-caixa.ts`,
    reaproveitando o `DE`/`COLUNAS`/`situacaoSessao` de `vendas/sessoes-caixa.controller.ts` (extraídos para um módulo
    comum, sem mudar a resposta da `GET /sessoes-caixa`):
    - só as sessões **com** `fechamentos_caixa`; o período pelo `sessoes_caixa.dia_operacional` (a mesma data da tela
      14.9); `sessoesSemFechamento` conta as sessões do período sem fechamento, para a `nota` ("N sessões abertas ou
      fechadas pela nuvem sem o fechamento do caixa");
    - colunas: Loja, Caixa, Operador (quem abriu, `sessoes_caixa.operador_id`), Fechado por (`usuario_anterior_id`),
      Data (dia operacional) e Fechado em (`fechamentos_caixa.ocorrido_em`), Zera caixa (Sim = `fechamento`, Não =
      `troca_turno`), Valor calculado (`total_calculado`), Valor digitado (`total_digitado`), Diferença (`diferenca`,
      digitado − calculado; a tela mostra o valor absoluto com a cor), Diferença entre formas (Σ
      |`fechamentos_caixa_formas.diferenca`|, só quando maior que a do total), Conferido (a situação e o Σ conferido de
      `conferencias_caixa_formas`, quando houver);
    - **fechamento cego (Padrões):** sem `fechamentos_caixa.ver`, o Valor calculado, a Diferença, a Diferença entre formas
      e os totais deles vêm nulos (na tela e no Excel), e a ordenação por eles dá 403;
    - totais: Σ calculado, Σ digitado e, **sob a coluna Diferença, Σ |diferença| das sessões** (a mesma coluna, para a
      linha de totais fechar com ela); num card à parte, **Σ |diferença| por forma** (as formas não se compensam, F3-B9) e
      o **saldo líquido** Σ `diferenca`. A 16.7 registra a diferença entre os dois números;
    - `provedorFechamentoCaixa()` (com o mesmo corte do fechamento cego no `colunas(sessao, …)`).
  - ERP: `paginas/relatorios/FechamentoCaixa.tsx`, a cor pela variante nova `<Diferenca absoluto>` de
    `paginas/vendas/comum.tsx` (o valor sem sinal, vermelho falta, azul sobra; o uso de hoje não muda), a `nota` em função
    do resultado (`sessoesSemFechamento`), o link para `/financeiro/fechamentos-caixa/:sessaoId` só com
    `fechamentos_caixa.ver`; menu e rota.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts`, `apps/api/src/relatorios/fechamento-caixa.ts`,
  `apps/api/src/vendas/sessoes-caixa.controller.ts` (extração sem mudança de comportamento), `relatorios.controller.ts`,
  `servicos.ts`, `apps/api/test/integracao/relatorio-fechamento-caixa.test.ts`, `apps/api/test/carga/relatorios-vendas.ts`,
  `apps/erp-web/src/paginas/vendas/comum.tsx` (a variante `absoluto`),
  `apps/erp-web/src/paginas/relatorios/{FechamentoCaixa.tsx, FechamentoCaixa.test.tsx}`, `rotas.tsx`, `menu.ts`; a 16.7,
  os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - integração (as sessões semeadas pelos eventos `caixa.*` das fixtures, num dia fora de 10/11 ou na Loja Bairro): sessão
    1 calculado **500,00**, digitado **495,00** (falta 5,00); sessão 2 calculado **300,00**, digitado **302,00** (sobra
    2,00); sessão 3 dinheiro −5,00 e PIX +5,00 (total 0,00, diferença entre formas 10,00); uma troca de turno com Zera
    caixa "Não"; uma sessão aberta só na `nota` (`sessoesSemFechamento = 1`). Totais: calculado **800,00 + o da sessão
    3**, Σ |diferença| das sessões **7,00** (5 + 2 + 0), Σ |diferença| por forma **17,00**, saldo **−3,00**; a sessão
    conferida aparece "Conferida" com o valor conferido; um cargo com `relatorios.fechamento_caixa` e sem
    `fechamentos_caixa.ver` recebe o calculado e as diferenças nulos (tela e Excel) e 403 na ordenação por diferença; os
    totais batem com a `GET /sessoes-caixa` das mesmas lojas e período; a `GET /sessoes-caixa` responde igual a antes da
    extração (o teste dela continua verde);
  - ERP: cor e valor absoluto (o `<Diferenca>` sem `absoluto` continua com sinal), o link só com `fechamentos_caixa.ver`,
    a nota das sessões sem fechamento.
- **Pronto:** `GET /api/relatorios/fechamento-caixa` devolve os totais acima; a tela abre pelo menu Relatórios › Financeiro;
  o Excel confere; a tela operacional de Fechamentos continua igual.
- **Depende de:** REL-B1.
- [**Feito (REL-B4)** (README da API › decisão 246; README do ERP › decisão 101; ERP 16.7; D154, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos. (1) **A extração** foi para
  `apps/api/src/vendas/sessoes-caixa-comum.ts` (`DE_SESSOES_CAIXA`, `COLUNAS_SESSOES_CAIXA`,
  `COM_DIFERENCA_SESSOES_CAIXA`, `situacaoSessao`); o controller importa as mesmas peças. (2) **O fechamento cego
  esconde também o valor conferido** (com a situação "Conferida", o conferido diria o calculado); a situação e o
  digitado continuam. No Excel, as colunas do esperado **saem** (o mesmo corte do `semColunasLucro`), em vez de irem
  vazias. (3) **A ordenação** (`ordenar`, que o plano cita só pelo 403): data, loja e caixa, operador, calculado,
  digitado e diferença, esta pelo valor absoluto; na tela, o "Ordenado por". (4) **A resposta traz `verEsperado`** e
  o `lojaFuso` da linha (o "Fechado em" no fuso da loja). (5) **Os totais da massa** ficam em 14/11/2026
  (`carregarExtrasCaixa`, num caixa novo de cada loja, pela `novoPonto` exposta na massa, porque o terminal da massa
  comum continua com a sessão de 10/11 aberta): calculado 950,00 (500 + 300 + 150), digitado 947,00, Σ |diferença| 7,00,
  Σ por forma 17,00, saldo −3,00 e uma sessão sem fechamento; a sessão 1 tem 2 formas (dinheiro com a falta e o PIX
  certo), e a diferença entre formas dela (5,00) não aparece na linha porque é a mesma do total. (6) **Carga:** a massa
  de carga ganhou 2 sessões por dia por loja (com o fechamento, 3 formas e a conferência em metade); 1 ano de uma loja,
  26 ms (meta de 1 s).]

#### REL-B5 – Sangria/Reforço (ERP 16.8; MD 3.12.3)
- **Tamanho:** M · **Rigor:** completo (soma dinheiro; os cancelados à parte)
- **Objetivo:** o dono vê todas as sangrias e todos os reforços do período numa lista só, com quem retirou, o malote, os
  cancelados e as somas de cada tipo.
- **Entregas:**
  - shared: `RELATORIO_SANGRIA_REFORCO = 'sangria-reforco'`, `filtrosSangriaReforcoSchema` (período, lojas, treino,
    `numeroCaixa`, `operadorId`, `tipo` (`todos` padrão | `sangria` | `reforco`), `subtipo` opcional (os 4 de
    `TIPOS_MOVIMENTO_REFORCO` e `TIPOS_MOVIMENTO_SANGRIA`), `situacao` (`todos` padrão | `ativos` | `cancelados`; o
    "Somente cancelados" do Nuvem3 é `cancelados`)), `LinhaSangriaReforco`, `RespostaSangriaReforco`;
  - API: `GET /relatorios/sangria-reforco` (`relatorios.sangria_reforco`) em `apps/api/src/relatorios/sangria-reforco.ts`,
    com o `DE` de `movimentos-caixa.controller.ts` (join na sessão para o `dia_operacional`):
    - tipos (REL-Q4 ★): Sangria = `sangria` + `sangria_fechamento`; Reforço = `reforco` + `abertura`; `estorno_venda` e
      `devolucao_troca` ficam fora;
    - colunas: Tipo (rótulo de `ROTULOS_TIPO_MOVIMENTO_CAIXA`), Operador, Quem retira/entregou (`coalesce` do usuário e de
      `quem_retira_nome`), Loja, Observação, Inf. adicionais, Caixa, Data/Hora (`ocorrido_em`), Cancelado, Data do
      cancelamento, Valor;
    - resumo (cards): Sangrias (quantidade e Σ dos não cancelados), Reforços (idem) e Cancelados (quantidade e Σ), sempre,
      qualquer que seja o filtro `situacao`;
    - `provedorSangriaReforco()`.
  - ERP: `paginas/relatorios/SangriaReforco.tsx`, link para o comprovante de `/vendas/sangrias|reforcos/:id` só com
    `movimentos_caixa.ver`; menu e rota.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts`, `apps/api/src/relatorios/sangria-reforco.ts`,
  `relatorios.controller.ts`, `servicos.ts`, `apps/api/test/integracao/relatorio-sangria-reforco.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/paginas/relatorios/{SangriaReforco.tsx,
  SangriaReforco.test.tsx}`, `rotas.tsx`, `menu.ts`; a 16.8, os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - integração: abertura **150,00**, reforço **20,00**, sangrias **100,00** e **50,00**, uma sangria de **30,00**
    cancelada, a sangria do fechamento **200,00** e um estorno de venda (fora). Resumo: Sangrias **3 / 350,00**, Reforços
    **2 / 170,00**, Cancelados **1 / 30,00**; `situacao=cancelados` lista só a de 30,00 e o resumo continua igual; os
    totais batem com as `GET /movimentos-caixa/sangrias|reforcos`;
  - ERP: resumo, filtro de tipo e de situação na URL, link condicionado.
- **Pronto:** `GET /api/relatorios/sangria-reforco` devolve o resumo acima; a tela abre pelo menu; o Excel confere.
- **Depende de:** REL-B1; REL-Q4 (ou a ★).
- [**Feito (REL-B5)** (README da API › decisão 247; README do ERP › decisão 102; ERP 16.8; a REL-Q4 na ★(A) até a
  resposta, D149; D155, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos.
  (1) **O contrato** ganhou `GRUPO_SUBTIPO_SANGRIA_REFORCO` (o grupo de cada subtipo) e a regra do subtipo dentro do
  tipo escolhido (a abertura com Tipo Sangria é 422; na tela, o Subtipo mostra só os do Tipo); a situação usa os
  valores de `SITUACOES_MOVIMENTO_CAIXA`, na ordem da 16.8 (Todos primeiro). (2) **A linha** traz também o grupo, o dia operacional, o fuso da loja (a Data/Hora e a do
  cancelamento na hora da loja) e o motivo do cancelamento (na tela, na dica do "Sim"; no Excel, numa coluna). (3) **Sem
  linha de totais e sem ordenação**: os quadros fazem o papel dos totais, e a lista sai pela data e hora. (4) **O Excel**
  tem a coluna Sangria/Reforço antes do Tipo (para a planilha somar cada grupo) e o dia operacional. (5) **O link** vai ao
  movimento em `/vendas/sangrias/:id` ou `/vendas/reforcos/:id` (a tela de lá tem o comprovante, com
  `movimentos_caixa.imprimir`). (6) **Os dados extras** ficam em 15/11/2026 (`carregarExtrasMovimentos`, num caixa novo
  de cada loja, com a venda cancelada para o estorno e a sangria do fechamento às 02:30 de 16/11), mais a sangria de
  40,00 na Loja Bairro e o reforço de 15,00 na loja de treino; a abertura de 150,00 da fixture da massa comum aparece em
  10/11. (7) **Carga:** a massa de carga ganhou os movimentos de cada sessão (3.285 em 1 ano de uma loja); primeira
  página 17 ms, última 18 ms (meta de 1 s).]

#### REL-B6 – Vendas por forma de pagamento, com o gráfico de barras (ERP 16.16)
- **Tamanho:** M · **Rigor:** completo (dinheiro, taxa estimada, percentuais; o primeiro gráfico)
- **Objetivo:** o dono vê quanto entrou em cada forma no período, a parte de cada uma no total, o ticket por forma e a taxa
  estimada das maquininhas, com um gráfico de barras.
- **Entregas:**
  - ERP, o gráfico (Padrões › Escolhas técnicas): `apps/erp-web/src/componentes/relatorio/Graficos.tsx` com o
    `GraficoBarras` (horizontal, uma série, rótulo e valor formatado em cada barra), em SVG com `viewBox` responsivo,
    cores do tema do Mantine, `<title>` em cada barra (o valor ao passar o mouse), eixo com valores "R$" e um texto
    alternativo (`role="img"` + `aria-label` com o resumo); sem dependência nova. Recebe os valores em texto decimal e
    só converte para desenhar (nunca para somar);
  - shared: `RELATORIO_VENDAS_FORMA_PAGAMENTO = 'vendas-forma-pagamento'`, `filtrosVendasFormaPagamentoSchema` (período,
    lojas, treino, `numeroCaixa`), `LinhaVendaFormaPagamento`, `RespostaVendasFormaPagamento`;
  - API: `GET /relatorios/vendas-forma-pagamento` (`relatorios.vendas_forma_pagamento`) em
    `apps/api/src/relatorios/vendas-forma-pagamento.ts`:
    - `pagamentos_venda pv join vendas v` com `VENDA_CONTA` e `PAGAMENTO_CONTA`, agrupado por `pv.forma_pagamento_id`
      (rótulo = a descrição atual da forma; `descricao_forma` do snapshot se a forma não existir mais);
    - Total = Σ `pv.valor` (já sem o troco: o "troco abatido do dinheiro" da 16.16 está atendido); Quantidade = nº de
      vendas distintas com a forma; Ticket médio = Total ÷ Quantidade; % do total geral; Taxa estimada = Σ
      `round(pv.valor × pv.taxa_pct / 100, 2)` (o snapshot de cada pagamento); Líquido estimado = Total − Taxa;
    - linha de Total geral (Σ das formas, 100,00%); a `nota` explica que o Total geral é o Σ `vendas.total` das vendas
      que contam, **com** a taxa de serviço e a de entrega quando houver (o `valor` do pagamento inclui a parte
      `valor_taxa_servico`, e o push confere pagamentos aprovados = total), e que a taxa estimada da maquininha é pelo
      percentual gravado em cada pagamento;
    - sem paginação (as formas são poucas: a resposta vem inteira); `provedorVendasFormaPagamento()`.
  - ERP: `paginas/relatorios/VendasFormaPagamento.tsx` com o `GraficoBarras` (Total por forma, ordenado do maior para o
    menor) no `grafico` do `<Relatorio>`; menu e rota.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts`, `apps/api/src/relatorios/vendas-forma-pagamento.ts`,
  `relatorios.controller.ts`, `servicos.ts`, `apps/api/test/integracao/relatorio-vendas-forma-pagamento.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/componentes/relatorio/{Graficos.tsx, Graficos.test.tsx}`,
  `apps/erp-web/src/paginas/relatorios/{VendasFormaPagamento.tsx, VendasFormaPagamento.test.tsx}`, `rotas.tsx`,
  `menu.ts`; a 16.16, os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - integração, massa comum, Loja Centro, 10/11/2026: Dinheiro **20,00** (2 vendas, ticket **10,00**, **23,26%**), PIX
    **50,00** (1, **58,14%**), Débito **16,00** (1, **18,60%**, taxa **0,32**, líquido **15,68**); Total geral **86,00** =
    o Total do Vendas geral; a % soma **100,00**; o troco da V1 não conta; o pagamento estornado da V4 fica fora (pela
    venda cancelada); o `PAGAMENTO_CONTA` sozinho com uma venda finalizada com uma linha de pagamento não aprovada, se o
    push a aceitar (senão, a regra fica registrada como defensiva no README); uma forma renomeada depois da venda aparece
    com o nome atual; o Excel confere;
  - ERP: o `GraficoBarras` com zero, uma e várias barras, valor negativo (a barra começa no zero) e o `aria-label`; a
    tela com as 3 barras e a tabela com o Total geral.
- **Pronto:** `GET /api/relatorios/vendas-forma-pagamento` devolve os números acima; a tela abre pelo menu com o gráfico; o
  Excel confere.
- **Depende de:** REL-B1.
- [**Feito (REL-B6)** (README da API › decisão 248; README do ERP › decisão 103; ERP 16.16; D156, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos. (1) **O contrato** reaproveita o
  `filtrosVendasComunsSchema` (sem página) e a resposta é `{ itens, totalGeral }`; a linha traz também o `tipoForma`.
  (2) **A quantidade** é de vendas distintas por forma e, no Total geral, das vendas distintas do período (a paga em duas
  formas conta uma vez); o ticket do Total geral é sobre ela. (3) **A taxa estimada** é arredondada pagamento a
  pagamento (o teste prova com 2 × 1,00 a 2,5% = 0,06). (4) **O `PAGAMENTO_CONTA` sozinho** é testado: o push aceita a
  venda finalizada com uma linha de pagamento `cancelado` (confere só aprovados = total), e os dados extras de
  16/11/2026 (`carregarExtrasFormas`, na Loja Centro) gravam uma pelo push real (o PIX recusado e o dinheiro aprovado);
  o `PagamentoMassa` ganhou o `status`. (5) **O rótulo** é o nome atual por `left join` (a FK impede a forma inexistente;
  o `descricao_forma` gravado é a defensiva); o teste renomeia a forma pelo `PUT /formas-pagamento/:id`. (6) **O Excel**
  sai sem a linha de Total geral, como os outros relatórios. (7) **Na tela**, os cards Total geral, Vendas, Ticket médio
  e Taxa estimada, e a linha de Total geral no rodapé da tabela. (8) **O `GraficoBarras`** encurta o rótulo longo (o
  inteiro no `<title>`), escala na largura (`viewBox`) e calcula o eixo com marcos "redondos" (`marcosEixo`). (9)
  **Carga:** a massa de carga grava a taxa de 1,99% nos pagamentos do débito; 1 ano de uma loja em 380 ms (meta de 1 s).]

#### REL-B7 – Evolução de vendas, Ano 1 × Ano 2, com o gráfico (ERP 16.10)
- **Tamanho:** M · **Rigor:** completo (dinheiro, variação %, dia operacional × hora local)
- **Objetivo:** o dono compara as vendas de dois anos por dia, semana, mês ou hora, num gráfico e numa tabela com a
  variação.
- **Entregas:**
  - ERP, o gráfico: `GraficoSeries` em `componentes/relatorio/Graficos.tsx` (duas séries, em colunas lado a lado ou em
    linhas, com legenda, no mesmo padrão do `GraficoBarras` do REL-B6);
  - shared: `RELATORIO_EVOLUCAO_VENDAS = 'evolucao-vendas'`, `filtrosEvolucaoVendasSchema` (`ano1`, `ano2` obrigatórios
    entre 2000 e 2100, `mes` 1–12 opcional (vazio = "Ano inteiro"), `tipo` (`dia` padrão | `semana` | `mes` | `hora`),
    lojas, treino, `numeroCaixa`), `LinhaEvolucaoVendas`, `RespostaEvolucaoVendas`;
  - API: `GET /relatorios/evolucao-vendas` (`relatorios.evolucao_vendas`) em `apps/api/src/relatorios/evolucao-vendas.ts`:
    - métrica: Σ `vendas.total` das vendas que contam, somando as lojas escolhidas;
    - alinhamento: **dia** = dia do mês (com mês) ou `dd/mm` (ano inteiro; 29/02 é uma linha própria, vazia no ano não
      bissexto); **semana** = semana ISO do dia operacional (1–53; com mês, as semanas que tocam o mês); **mês** = 1–12;
      **hora** = hora local de `finalizada_em` no fuso de cada loja, ordenada a partir da hora de corte em vigor
      (`horaDeCorte`: a da loja com uma loja, a da empresa com várias), no período do mês ou do ano;
    - colunas: Período (rótulo), Dia da semana (por dia: do Ano 1 e do Ano 2, "seg / ter"), Total Ano 1, Total Ano 2,
      Variação % (`(ano2 − ano1) ÷ ano1 × 100`, nula com o Ano 1 zero);
    - totais: o total de cada ano e a variação; sem paginação (até 366 linhas); `provedorEvolucaoVendas()`.
  - ERP: `paginas/relatorios/EvolucaoVendas.tsx` com o `GraficoSeries` (linhas por dia e por semana; colunas lado a lado
    por mês e por hora), Ano 1 e Ano 2 na legenda; menu e rota.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts`, `apps/api/src/relatorios/evolucao-vendas.ts`,
  `relatorios.controller.ts`, `servicos.ts`, `apps/api/test/integracao/relatorio-evolucao-vendas.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/componentes/relatorio/{Graficos.tsx, Graficos.test.tsx}`,
  `apps/erp-web/src/paginas/relatorios/{EvolucaoVendas.tsx, EvolucaoVendas.test.tsx}`, `rotas.tsx`, `menu.ts`; a 16.10,
  os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - integração: uma venda de **70,00** em 10/11/2025 e a massa comum (86,00 em 10/11/2026), por dia, novembro, 2025 × 2026,
    Loja Centro: a linha 10 tem **70,00 × 86,00** e variação **22,86**; uma linha com o Ano 1 zero tem variação nula; por
    hora, a V5 (02:30) cai na hora 02, depois da 23, e com a Loja Centro de corte 06:00 a ordem começa nas 06h; por mês,
    novembro soma tudo; 29/02 no ano inteiro de 2024 × 2025; uma loja com fuso diferente (inventado, `America/Manaus`) põe
    a hora no fuso dela;
  - ERP: o `GraficoSeries` com as duas séries, a legenda e o `aria-label`; o tipo e os anos na URL.
- **Pronto:** `GET /api/relatorios/evolucao-vendas?ano1=2025&ano2=2026&mes=11&tipo=dia` devolve a linha 10 acima; a tela
  abre pelo menu com o gráfico; `carga:relatorios-vendas`: 2 anos por hora abaixo de **1 s**.
- **Depende de:** REL-B1; REL-B6 (o `Graficos.tsx`).
- [**Feito (REL-B7)** (README da API › decisão 249; README do ERP › decisão 104; ERP 16.10; D157, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos. (1) **As linhas** saem da regra pura
  `periodosEvolucao` do shared (testada sozinha) e entram na consulta como um parâmetro JSON (`jsonb_to_recordset`);
  cada linha tem o intervalo de dias de cada ano, e o ano em que ela não existe fica **nulo** ("—"): o 29/02, o dia 31
  de um mês de 30, a semana 53 do ano de 52 e a semana que não toca o mês. A tabela e o gráfico mostram o período todo,
  com R$ 0,00 sem venda. (2) **A semana** é a ISO inteira (segunda a domingo); no ano inteiro, a do ano ISO (o total
  pode diferir do ano civil; a nota avisa); com um mês, todas as semanas que tocam o mês, inteiras, sem deixar nenhum
  dia do mês fora: a semana do ano ISO vizinho entra na ponta (a linha `00` em janeiro, a `53` em dezembro, com o
  número ISO de cada ano no rótulo, como "01/53"); o total pode passar do do mês, nunca ficar abaixo (a nota avisa).
  (3) **O `regraCaixaComUmaLoja`** saiu do `regrasFiltrosVendas` (a Evolução não tem o período comum). (4) **A
  resposta** traz a `horaCorte` em todos os tipos (a nota por hora a mostra) e os `totais` (Σ das linhas e a variação).
  (5) **O ERP** grava o "Ano inteiro" como `mes=ano` na URL (o campo de seleção com padrão não fica vazio) e tira o
  mês antes da consulta e da exportação (`paraApi`); a tela abre no mês atual do ano passado × o atual; a Variação em
  vermelho/verde. (6) **O Excel** tem o cabeçalho do período pelo tipo, o Dia da semana só por dia e o ano no
  cabeçalho dos totais, sem a linha de totais. (7) **A massa:** os dados extras da Evolução (`carregarExtrasEvolucao`)
  gravam pelo push real 70,00 em 10/11/2025 e 5,00 em 29/02/2024 (e 40,00 em 31/12/2025 na Loja Bairro, a ponta de
  dezembro por semana); o push grava a auditoria da venda no mês dela, então o teste cria antes as três partições
  antigas da `auditoria` (como a tarefa `db:particoes`). (8) **Carga:** com `--dias=730` (2 anos de uma loja), por hora 407 ms e por dia 208 ms (meta 1 s); os
  outros casos medem os últimos 366 dias (`PERIODO`), pelo limite da API.]

#### REL-B8 – Produtos x Clientes (ERP 16.11)
- **Tamanho:** P · **Rigor:** completo (endpoint e exportação novos com escopo de loja e dado pessoal: o que cada cliente
  comprou; `CLAUDE.md` › permissões e segurança)
- **Objetivo:** o dono vê o que cada cliente comprou, com a data, a quantidade e o valor, e abre a venda.
- **Entregas:**
  - shared: `RELATORIO_PRODUTOS_CLIENTES = 'produtos-clientes'`, `filtrosProdutosClientesSchema` (período, lojas, treino,
    `clienteId`, `produtoId`), `LinhaProdutoCliente`, `RespostaProdutosClientes`;
  - API: `GET /relatorios/produtos-clientes` (`relatorios.produtos_clientes`) em
    `apps/api/src/relatorios/produtos-clientes.ts`: uma linha por item que conta das vendas que contam **com
    `cliente_id`** (REL-Q5 ★; o cliente mesclado aparece pelo `cliente_id` gravado), com Cliente (código e nome), Loja,
    Data/Hora, Produto (código e nome; o item de combo com o nome do combo ao lado, pelo `kit_descricao`, REL-Q1 ★),
    Quantidade, Valor (`valor_liquido`) e o `venda_id`; Produto = `i.produto_id = X or i.kit_produto_id = X`; ordem
    cliente, data desc, sequência; paginação por página; total = quantidade de linhas; **sem CPF/CNPJ** na tela e no Excel;
    `provedorProdutosClientes()` (`garantirLojasExistem`, escopo de loja na `consulta`).
  - ERP: `paginas/relatorios/ProdutosClientes.tsx` com `SeletorPessoa` e `SeletorProduto`, o link "Visualizar venda"
    (`LinkVenda`); menu e rota.
- **Arquivos:** `packages/shared/src/relatorios-vendas.ts`, `apps/api/src/relatorios/produtos-clientes.ts`,
  `relatorios.controller.ts`, `servicos.ts`, `apps/api/test/integracao/relatorio-produtos-clientes.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/paginas/relatorios/{ProdutosClientes.tsx,
  ProdutosClientes.test.tsx}`, `rotas.tsx`, `menu.ts`; a 16.11, os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:** integração (a massa comum, com a V2 e a V3 do "Cliente Teste"): 2 linhas de Lata (V3, 3 un, 16,00) e Fardo
  (V2, 1, 50,00); a V1 e a V5, sem cliente, fora; filtro de produto (e o do combo, nos dados de 12/11); nenhum campo de
  documento na resposta nem no Excel; a linha de uma loja não permitida fora da tela e do Excel; o padrão comum (403,
  loja, treino, período); ERP: lista, link condicionado.
- **Pronto:** `GET /api/relatorios/produtos-clientes` devolve as 2 linhas acima; a tela abre pelo menu; o Excel confere;
  `carga:relatorios-vendas`: 100 linhas de 1 ano abaixo de **1 s** (medido ~18 ms).
- **Depende de:** REL-B1; REL-Q5 (ou a ★).
- [**Feito (REL-B8)** (README da API › decisão 250; README do ERP › decisão 105; ERP 16.11; D158, confirmada pelo dono em 04/12/2026 (A); a REL-Q5 e a REL-Q1 na opção (A), respondida pelo dono (02/12/2026), D150 e D146): como descrito, com estes desvios e
  complementos. (1) **A resposta** traz também o `resumo` do relatório inteiro (clientes e vendas distintos e Σ valor:
  os cards e a linha de totais, sem quantidade) e as `referencias` do cliente e do produto filtrados (só o código e o
  nome), como o Vendas geral; a linha traz a unidade gravada no item e o dia operacional. (2) **O caixa** (`numeroCaixa`,
  só com uma loja) dos filtros comuns também vale aqui (na tela e na API). (3) **A ordem** é a do plano (o nome do
  cliente, depois o código; a venda mais recente pelo dia operacional, a hora e o id; a sequência), mas pela **posição
  do cliente** numa CTE `materialized`: a primeira versão, com o `fn_unaccent` por linha, levou 1,4 s na última página
  de 1 ano de uma loja; agora a 1ª página 283 ms, a última 310 ms e um cliente 12 ms (meta de 1 s). A página e os totais
  saem numa ida só. (4) **O mesclado:** o push já grava o definitivo (`pessoas_aliases`), e o teste prova com um alias
  gravado à parte; filtrar pelo id do alias não acha nada. (5) **A massa:** os dados extras de 17/11/2026
  (`carregarExtrasClientes`, pelo push real: a segunda cliente, o combo do REL-B2 vendido para o Cliente Teste, a venda
  só com o CPF de teste na nota, o mesclado, a cancelada, a da madrugada, a da Loja Bairro e a da loja de treino), porque
  o combo de 12/11 não tem cliente; a carga ganhou 500 clientes inventados em 1 de cada 5 vendas. (6) **Na tela**, o
  número da venda é o link "Visualizar venda" (`LinkVenda`); sem `pessoas.ver`/`produtos.ver`, o filtro que chegou pelo
  link fica oculto, com "Remover".]

#### REL-B9 – Tela de Auditoria (ERP 17.3; MD 3.1.7)
- **Tamanho:** G · **Rigor:** completo (dados sensíveis: redação de RH e custo, visibilidade de usuários, exportação nova)
- **Objetivo:** o dono abre Administração › Auditoria, filtra quem fez o quê, quando e onde, vê o antes e o depois de cada
  alteração com os campos mudados destacados e exporta para o Excel.
- **Entregas:**
  - shared, arquivo novo `packages/shared/src/auditoria.ts`: `filtroAuditoriaSchema` (o que a API já aceita, agora no
    shared, com os nomes snake_case de hoje, mais `registro_codigo`; período máximo `PERIODO_MAXIMO_DIAS_AUDITORIA = 92`),
    `LinhaAuditoria` (com `autorizadoPorNome`), `RespostaAuditoria`, `RELATORIO_AUDITORIA = 'auditoria'` e a regra pura
    `diferencaCampos(antes, depois)` (lista de `{caminho, antes, depois, situacao: incluido|alterado|removido}`,
    objetos achatados por caminho, listas comparadas inteiras, `"***"` mantido como está), com vetores;
  - API (`apps/api/src/auditoria/auditoria.controller.ts`), sem quebrar o `Historico` dos formulários:
    - `autorizadoPorNome` por `left join usuarios` (o nome de quem liberou; "—" sem o usuário);
    - `registro_codigo` + `entidade`: o código vira `registro_id` por um mapa fechado `CODIGO_POR_ENTIDADE`
      (`produtos.codigo`, `pessoas.codigo`, `usuarios.codigo` se existir, `vendas.numero_exibicao` com a loja), 422 para
      entidade fora do mapa;
    - período: máximo de 92 dias (422), mantendo o padrão "hoje" e a regra de que o filtro por registro dispensa o
      período; o fuso dos filtros continua `America/Sao_Paulo` (uma empresa num fuso; registrado);
    - `provedorAuditoria()` (`apps/api/src/auditoria/exportacao.ts`): a mesma consulta da tela, com o escopo de loja
      (as lojas permitidas mais as linhas sem loja) e a visibilidade das linhas de usuário (`usuarioDaLinhaVisivel`,
      `auditoria.controller.ts:51`) **na SQL da `consulta`**, como a tela faz (não num `converterLote`); colunas Data/hora,
      Usuário, Liberado por, Origem, Localização, Loja, Entidade, Registro, Ação, Descrição, IP; **sem `antes`/`depois`**
      no Excel (é neles que o `redigirParaVisao` age; a `descricao` sai como na tela); `garantirLojasExistem` no
      `preparar`; acesso pelo `garantirAcesso` padrão (`relatorios.exportar` + `auditoria.ver`).
  - ERP:
    - `apps/erp-web/src/paginas/auditoria/Auditoria.tsx` em `/auditoria` sobre o `<Relatorio>` (nome `auditoria`, que é
      só a chave do cache; a rota é a do `rotas.tsx`), paginação por página, filtros da 17.3 (Período, Usuário com
      `SeletorUsuario`, Entidade, Ação de `ACOES_AUDITORIA`, Origem de `ORIGENS_AUDITORIA`, Loja, Registro (UUID ou
      código), Texto), colunas da 17.3 (Data/hora como link para o detalhe; Registro como link para o formulário);
    - `paginas/auditoria/entidades.ts`: o mapa entidade → rótulo e rota do formulário (as entidades com formulário no ERP;
      as outras sem link);
    - `paginas/auditoria/GavetaAuditoria.tsx`: o `Drawer` com o antes × depois lado a lado pela `diferencaCampos`, os
      campos alterados destacados, o IP, o `user_agent`, o `evento_id` e a `requisicao_id` (só no detalhe);
    - `componentes/FormularioEntidade.tsx` (`Historico`): o texto desatualizado sai e entra o link "Abrir na Auditoria"
      (`/auditoria?entidade=…&registro_id=…`), só com `auditoria.ver`;
    - o item Auditoria do menu com `pronto: true` e a rota com `ExigePermissao permissao="auditoria.ver"`.
  - perfis: nenhum muda (Padrões › Auditoria para o Gerente).
- **Arquivos:** `packages/shared/src/{auditoria.ts, auditoria.spec.ts, index.ts}`,
  `apps/api/src/auditoria/{auditoria.controller.ts, exportacao.ts}`, `apps/api/src/servicos.ts`,
  `apps/api/test/integracao/auditoria-tela.test.ts`, `apps/erp-web/src/paginas/auditoria/{Auditoria.tsx, entidades.ts,
  GavetaAuditoria.tsx, Auditoria.test.tsx}`, `apps/erp-web/src/componentes/FormularioEntidade.tsx`, `rotas.tsx`,
  `menu.ts`; a 17.3, os READMEs e o andamento. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:**
  - shared: `diferencaCampos` com campo alterado, incluído, removido, aninhado, lista e mascarado;
  - integração: "Liberado por" com o nome; código de produto inventado resolvido para o `registro_id`; entidade sem mapa
    422; 93 dias 422; um usuário com lojas restritas não vê a linha de outra loja e vê a sem loja, na tela **e no
    Excel**; sem `produtos.ver_custo` o custo vem redigido no `antes`/`depois` da tela e o Excel não tem as colunas
    `antes`/`depois`; sem `relatorios.exportar` a exportação dá 403; a linha de um usuário que ele não vê não sai na tela
    nem no Excel; o `Historico` continua funcionando (a mesma chamada de hoje);
  - ERP: filtros na URL, a gaveta com os destaques, o link do registro, o link "Abrir na Auditoria" do `Historico` só com
    a permissão.
- **Pronto:** Administração › Auditoria abre (sem "Em construção"), filtra o dia de hoje, abre a gaveta de uma alteração
  de produto com os campos mudados destacados, e o Excel sai com as mesmas linhas e textos da tela (sem o
  antes/depois); o usuário sem `auditoria.ver` não vê o item.
- **Depende de:** REL-B1 (o padrão de testes e o `garantirLojasExistem`).
- [**Feito (REL-B9)** (README da API › decisão 251; README do ERP › decisão 106; ERP 17.3; D159, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos. (1) **A venda pelo número** não pede a loja: o
  `numero_exibicao` (`L01-C02-000123`) já traz o código da loja e o do caixa, então é único na empresa (sem distinguir
  maiúsculas); o código que não existe dá a lista vazia, não erro. (2) **A loja inexistente** confere no próprio
  `prepararAuditoria` (o campo é `loja_id`; o `garantirLojasExistem` responde pelo `lojaIds`). (3) **O período só com o
  início** vai até hoje e também é limitado a 92 dias; o fim antes do início é 422. A data final sem hora dava 500
  (`$1::date + 1::timestamp`, um erro da rota antiga que só o `ate` sem hora mostrava): corrigida, com teste. (4) **A
  linha** traz também a loja (código e nome), e a Loja é coluna da tela, como no Excel; os rótulos da ação, da origem e
  da entidade ficaram no shared (os mesmos na tela e no Excel), e o `Historico` passou a usá-los. (5) **A
  `diferencaCampos`** ganhou a opção `iguais` (a situação `igual`), para a gaveta mostrar os campos que não mudaram sob
  "Mostrar os campos iguais"; por padrão, só os que mudaram. (6) **Na tela**, com o Registro **e** a Entidade, as datas
  ficam desabilitadas (o histórico inteiro do registro); só com o id, o período continua. O Registro mostra os 8
  primeiros caracteres do id, com o id inteiro na dica. (7) A tela **abre gerada** no dia de hoje (`gerarAoAbrir`).]

#### REL-B10 – Curva ABC por faturamento, quantidade e lucro bruto (ERP 16.17, nova; D10-2)
- **Tamanho:** M · **Rigor:** completo (permissão nova no catálogo, lucro pelo custo gravado, regra de classificação)
- **Objetivo:** o dono vê quais produtos fazem 80% do faturamento (A), os 15% seguintes (B) e o resto (C), e a mesma
  divisão por quantidade e por lucro bruto, para decidir compra e exposição.
- **Entregas:**
  - especificação: a seção **ERP 16.17 Curva ABC** nova em `docs/erp/especificacao-erp.md` (rota, permissão, filtros,
    colunas, cards, gráfico, regras abaixo), e a questão 12 da 23.1 apontando para ela;
  - shared:
    - permissão (Padrões › Escolhas técnicas e de permissão) `relatorios.curva_abc` ("Relatório: Curva ABC", no padrão
      do catálogo) no grupo Relatórios de `PERMISSOES` (`permissoes.ts`); o Gerente a recebe pelo prefixo `relatorios.` e
      o Administrador por tudo (o seed idempotente grava nas empresas no `db:migrate:empresas`, README da API › decisão
      10); sem migração;
    - `RELATORIO_CURVA_ABC = 'curva-abc'`, `CRITERIOS_CURVA_ABC` (`faturamento` padrão | `quantidade` | `lucro`),
      `filtrosCurvaAbcSchema` (período, lojas, treino, `numeroCaixa`, `produtoId` (produto ou combo), `marcaId`,
      `categoriaId`, `criterio`, `corteA` (padrão 80) e `corteB` (padrão 95), inteiros com 1 ≤ A < B ≤ 99),
      `LinhaCurvaAbc`, `RespostaCurvaAbc`;
    - a regra pura `classificarCurvaAbc(itens, {corteA, corteB})` em decimal: ordena pelo valor decrescente (empate pelo
      código), calcula o % e o % acumulado, e a classe é A enquanto o **acumulado anterior** ao item for menor que o
      corte A (o item que cruza o corte fica na classe de cima, e o primeiro produto é sempre A), B enquanto for menor que
      o corte B, e C depois; valores ≤ 0 (lucro zero ou negativo) ficam em C e fora da base do acumulado; sem valor
      (produto sem nenhum item com custo, no critério lucro; caminho defensivo, Padrões › Lucro e custo) fica sem classe
      ("—"). Vetores com empate, um produto só, tudo zero, negativo, sem valor e os da massa abaixo;
  - API: `GET /relatorios/curva-abc` (`relatorios.curva_abc`) em `apps/api/src/relatorios/curva-abc.ts`:
    - a agregação por produto do `sqlItensVendidos` do REL-B3 com "considerando descontos" (faturamento = Σ
      `valor_liquido`; quantidade = Σ `quantidade`; lucro bruto pela regra única dos Padrões: Σ valor dos itens com custo
      − Σ custo deles, com o custo arredondado só na soma);
    - a classificação na API pela função do shared (os produtos vendidos de um ano cabem na memória; acima de 20.000
      produtos, 422 "refine os filtros"), as três classes de cada produto lado a lado e a página em memória;
    - quantidade: a curva é feita **dentro de cada unidade** (UN com UN, KG com KG; o % e o % acumulado também), e a
      `nota` diz isso;
    - `criterio=lucro` e as colunas de lucro exigem `vendas.ver_lucro` (403 / nulas); a `nota` conta os produtos de custo
      zero (o lucro deles sai cheio e os empurra para A);
    - cards: por classe, quantos produtos e, nos critérios faturamento e lucro, o % do critério (no de quantidade, só a
      contagem, porque as unidades não se somam); `provedorCurvaAbc()` (`semColunasLucro`, `garantirLojasExistem`).
  - ERP: `paginas/relatorios/CurvaAbc.tsx` com a escolha Critério, os cortes, as colunas Posição, Código, Produto,
    Unidade, Quantidade, Faturamento, Lucro bruto*, % do critério, % acumulado, Classe (pelo critério) e as classes por
    Faturamento / Quantidade / Lucro* lado a lado; o `GraficoBarras` (REL-B6) com o % do critério em A, B e C (no critério
    quantidade, a contagem de produtos por classe); o item novo
    `{ ...rel('Vendas', 'Curva ABC', 'curva-abc', 'PR Relatórios do dia a dia'), pronto: true }` no menu e a rota.
- **Arquivos:** `docs/erp/especificacao-erp.md`, `packages/shared/src/{permissoes.ts, relatorios-vendas.ts,
  curva-abc.ts, curva-abc.spec.ts, index.ts}`, `apps/api/src/relatorios/{curva-abc.ts, relatorios.controller.ts}`,
  `apps/api/src/servicos.ts`, `apps/api/test/integracao/relatorio-curva-abc.test.ts`,
  `apps/api/test/carga/relatorios-vendas.ts`, `apps/erp-web/src/paginas/relatorios/{CurvaAbc.tsx, CurvaAbc.test.tsx}`,
  `rotas.tsx`, `menu.ts` (o `menu.test.ts` confere a chave no catálogo); os READMEs e o andamento. Sem mudança no PDV,
  e nada novo desce a ele [corrigido no REL-B10: a permissão é do ERP e o pull `acesso` só leva as `pdv.%`].
- **Migrações:** nenhuma.
- **Testes:**
  - shared: os vetores da classificação, inclusive os da massa (faturamento 50/26/10, quantidade 5/1/1 com o empate
    decidido pelo código, lucro 11/10/6) com os cortes 80/95 e 50/85;
  - integração, massa comum, Loja Centro, 10/11/2026, cortes 80/95: faturamento Fardo **50,00** (58,14%, A), Lata
    **26,00** (acumulado anterior 58,14%, A), Gelo **10,00** (anterior 88,37%, B); quantidade (todos UN) Lata **5** (A),
    Fardo **1** (código 2, anterior 71,43%, A), Gelo **1** (código 3, anterior 85,71%, B); lucro Lata **11,00**, Fardo
    **10,00**, Gelo **6,00** (anteriores 0 / 40,74 / 77,78: todos A); com cortes **50/85**, faturamento Fardo A, Lata B
    (anterior 58,14 ≥ 50) e Gelo C (anterior 88,37 ≥ 85); nos dados extras de 12/11, um produto com lucro negativo fica
    em C e fora da base, e o de custo zero entra na `nota`; sem `vendas.ver_lucro`, `criterio=lucro` 403; a permissão
    nova aparece no catálogo e no perfil Gerente depois do seed, e o usuário de um cargo personalizado sem ela recebe
    403; o pull do PDV com a chave nova no catálogo não falha (o teste de compatibilidade do sync que já existe para o
    catálogo de permissões, ou um novo no `apps/api/test/integracao`);
  - ERP: critério e cortes na URL; o gráfico; as colunas de lucro só com a permissão; o item no menu só com a permissão.
- **Pronto:** `GET /api/relatorios/curva-abc?…&criterio=faturamento` devolve as classes acima; Relatórios › Vendas › Curva
  ABC abre para o Gerente; `carga:relatorios-vendas`: 1 ano de uma loja abaixo de **1 s** (medido ~0,1 s).
- **Depende de:** REL-B3 (a agregação por produto); REL-B6 (o `GraficoBarras`); REL-Q1 (ou a ★).
- [**Feito (REL-B10)** (README da API › decisão 252; README do ERP › decisão 107; ERP 16.17; D160, confirmada pelo dono em 04/12/2026 (A)): como descrito, com estes desvios e complementos. (1) **A permissão não desce ao caixa:** o fluxo
  `acesso` do pull só leva as permissões `pdv.%` (`permissoes` com `modulo = 'pdv'`, e os vínculos dos perfis e dos
  usuários com `pdv.%`), então a linha `relatorios.curva_abc` (módulo `erp`) nem chega ao PDV 0.13.0/0.14.0; o teste
  confere o pull `acesso` 200, só com chaves `pdv.` e sem a nova (no F3-B3, a que desceu foi a `pdv.vasilhame.comodato`;
  as de promoções, do ERP, também ficaram na nuvem). O seed é testado numa empresa "de antes" (sem a chave no catálogo
  nem nos perfis), que o `posMigracaoEmpresa` acerta: só o Administrador e o Gerente a ganham. (2) **Os dados extras**
  do lucro negativo ficaram num dia próprio, **19/11/2026** (`carregarExtrasCurvaAbc`: o Fardo, 3 Latas, 2 kg do "Carvão
  kg", o único produto em KG, vendido abaixo do custo, e o Brinde de custo zero), e não em 12/11, para não mudar os
  números de 12/11 dos outros blocos; a curva por quantidade com duas unidades (KG e UN) sai do mesmo dia. (3) **A
  exportação** classifica no `preparar` (no pedido e de novo na tarefa) e a consulta do cursor só devolve as linhas
  classificadas num parâmetro JSON, na ordem da tela, para o Excel sair pela mesma função da tela. (4) **Cards e nota:**
  os cards também mostram o Faturamento e o Lucro bruto do período; a nota conta o lucro zero ou negativo, o custo zero,
  o item sem custo e os sem classe. (5) **Tempo medido** (`carga:relatorios-vendas`, 1 ano de uma loja): faturamento 399
  ms, quantidade 363 ms, lucro 354 ms, abaixo de 1 s, mas acima dos ~0,1 s previstos: a agregação reaproveitada do
  REL-B3 calcula também o `count(distinct venda)`, a parte cara; ficou assim para a regra do valor e do lucro ser uma
  só. (6) O menu leva a fase "PR Relatórios do dia a dia", como o plano pede.]

#### REL-B11 – Menu e documentação comum (ERP 3.5, 16; roadmap Fase 5)
- **Tamanho:** P · **Rigor:** enxuto (menu de textos, o texto da tela "Em construção" e documentação; nenhuma regra nova)
- **Objetivo:** o menu de Relatórios mostra os 9 prontos e os outros com o aviso da fase certa, e a documentação comum
  fica igual ao que foi feito. Os portões do PR (D63, `verificar-local.sh`, carga de 3 lojas) **não** são deste bloco:
  ficam no "Fechamento do PR" (seção PRs).
- **Entregas:**
  - menu (`apps/erp-web/src/menu.ts`), conferindo os `pronto: true` que cada bloco já ligou:
    - Financeiro geral: `fase` "Depois da Fase 4" (D145). **Sem item novo da DRE** (Fora do escopo);
    - Comissão e Produtos x Vendedor: `fase` "Quando a loja usar vendedor" (D10-1, D28);
    - Recibos x Cupons: `fase` "Fase 3F" (D133);
    - o `menu.test.ts` confere os 9 prontos, os **4** com aviso e as permissões no catálogo;
  - `apps/erp-web/src/paginas/EmConstrucao.tsx`: o texto "chega na **{fase}** do roadmap" vira "Previsão: **{fase}**."
    (cabe em "Fase 5", "Fase 3F", "Depois da Fase 4" e "Quando a loja usar vendedor"), com o teste;
  - especificação (`docs/erp/especificacao-erp.md`): a nota de abertura do 16 com as regras comuns deste plano (venda que
    conta, treino, lojas, caixa com uma loja, lucro com `vendas.ver_lucro`, o esperado com `fechamentos_caixa.ver`,
    período máximo, "Considerar descontos" pelo preço de tabela da regra); 16.6, 16.9, 16.12 e 16.14 com a fase certa;
    3.5 (o gráfico em SVG próprio e o mínimo da casca feito: nota pelo resultado, paginação pelos filtros, campo
    desabilitado por outro filtro). As 16.x de cada relatório e a 17.3 já foram atualizadas pelo próprio bloco (Padrões ›
    Documentação);
  - `docs/roadmap.md`: Fase 5 › Entregas (a lista da D10 marcada como adiantada no PR-REL; o `<Relatorio>` completo
    continua aberto, com o que foi feito) e a Definição de pronto apontando a carga;
  - `docs/andamento.md`: o "Próximo passo" com o que o dono faz depois da implantação (liberar `relatorios.*`,
    `relatorios.curva_abc` e, se quiser, `auditoria.ver` nos cargos personalizados; conferir com o Nuvem3).
- **Arquivos:** `apps/erp-web/src/{menu.ts, menu.test.ts}`, `apps/erp-web/src/paginas/{EmConstrucao.tsx,
  EmConstrucao.test.tsx}`, `docs/erp/especificacao-erp.md`, `docs/roadmap.md`, `docs/planos/relatorios-dia-a-dia-plano.md`,
  `docs/andamento.md`. Sem PDV.
- **Migrações:** nenhuma.
- **Testes:** `menu.test.ts` (9 prontos, 4 com aviso, permissões no catálogo); o teste do `EmConstrucao` com uma fase
  "Depois da Fase 4".
- **Pronto:** o menu Relatórios abre os 9 relatórios (8 em Relatórios e a Auditoria em Administração) sem "Em
  construção", e os 4 de fora mostram o aviso com a fase certa numa frase que faz sentido; nenhum item de DRE no menu.
- **Depende de:** REL-B1..B10.
- [**Feito (REL-B11)** (README do ERP › decisão 108; ERP 3.5, 16, 16.6, 16.9, 16.12, 16.14; roadmap › Fase 5; sem
  decisão do dono nova, sem decisão da API, sem migração, sem nada no caixa): (1) o menu com os 9 da D10 prontos e os 4 de
  fora com a previsão do plano ("Depois da Fase 4", "Quando a loja usar vendedor" duas vezes, "Fase 3F"), sem item de DRE;
  (2) **desvio pequeno:** o `fase` dos 9 prontos passou a ser o mesmo, `PR_RELATORIOS` ("PR Relatórios do dia a dia",
  como a Curva ABC já tinha): antes uns diziam "Fase 5" e a Auditoria "Fase 1"; não aparece na tela, mas o `menu.test.ts`
  usa a constante para conferir que são exatamente os 9; (3) o `EmConstrucao` com "Previsão: **{fase}**." (o selo "Em
  construção · {fase}" igual), testado pela rota real; (4) a nota de abertura do ERP 16 ganhou a tabela das regras comuns
  (venda que conta, item e pagamento, período, lojas, treino, caixa, custo e lucro, esperado do caixa, "Considerar
  descontos", combo, dinheiro, paginação e Excel); a 3.5 ganhou as linhas "Gráfico" e "Tela ainda não entregue"; (5) o
  roadmap › Fase 5 marca o que o PR-REL adiantou e o que continua aberto, e a Definição de pronto aponta a carga
  `carga:relatorios-vendas` (o pior caso de 1 loja foi o Produtos vendidos sem os descontos pelo lucro, ~1,04 s, REL-B3);
  (6) o `docs/andamento.md` com o "Próximo passo" do dono depois da implantação.]

---

## Definição de pronto × blocos

| Item | Onde é demonstrado |
|---|---|
| Os 9 relatórios da D10, na ordem, abrem pelo menu e respondem com os filtros, cards, totais e Excel | REL-B2..B10 (cada "Pronto"), REL-B11 (menu) |
| Venda cancelada fora, desconto rateado, dia operacional com o corte (inclusive um corte diferente de 05:00) e centavos exatos | Massa comum (REL-B1) e os testes de integração de REL-B2, B3, B6, B7, B10 |
| Usuário só vê as lojas permitidas, na tela e no Excel; loja inexistente 422; a loja de treino fora por padrão | Testes comuns de todo endpoint e de toda exportação (Padrões › Testes) |
| Custo e lucro só com `vendas.ver_lucro`, na tela e no Excel; o esperado do fechamento só com `fechamentos_caixa.ver` | REL-B1 (`semColunasLucro`), REL-B2, B3, B4, B10 |
| Auditoria com o mesmo escopo e a mesma visibilidade na tela e no Excel, sem o antes/depois no Excel | REL-B9 |
| Menos de 5 s para 12 meses de 3 lojas (roadmap › Fase 5) | `carga:relatorios-vendas` (REL-B1, cada bloco; os tempos de 3 lojas no Fechamento do PR) |
| Os números batem com as telas que já existem | Vendas geral × `GET /vendas?situacao=finalizada` (REL-B2), Fechamento × `GET /sessoes-caixa` (REL-B4), Sangria/Reforço × movimentos (REL-B5), Forma × Vendas geral (REL-B6), Produtos vendidos × Vendas geral (REL-B3) |
| Revisão de segurança do PR inteiro sem achado confirmado aberto; `verificar-local.sh` completo verde | Fechamento do PR (seção PRs; REL-SEG se houver achado) |
| Nada fiscal; nada muda no PDV; `verificar:esquema-pdv` igual | Todos os blocos ("Sem PDV"); REL-B10 (a linha do catálogo) |
| Números conferem com o Nuvem3 | Dono, com dados reais, depois da implantação ("O que a sessão não testa") |

---

## Riscos

| Risco | Mitigação |
|---|---|
| Consulta pesada em produção (período longo, várias lojas) | Medido numa massa de 1 ano (o pior caso ~0,7 s por loja); período máximo de 366 dias (92 na auditoria); exportação grande pela tarefa que já existe; o `carga:relatorios-vendas` com 3 lojas no corpo do PR |
| Venda na virada do dia (23:00–05:00) contada no dia errado | Filtro sempre pelo `dia_operacional` gravado; a V5 (02:30) na massa de todos os relatórios; a hora local por loja só na Evolução e no agrupado por Hora, ordenada pelo corte em vigor |
| Lucro vazando para quem não pode ver | `vendas.ver_lucro` conferida na API (campos nulos, 403 na ordenação e no critério) e na exportação (`semColunasLucro` no `colunas(sessao, …)` de cada provedor); a revisão D63 confere cada provedor |
| O esperado do fechamento cego vazando para um cargo com só o relatório | Calculado e diferenças nulos sem `fechamentos_caixa.ver`, com teste (REL-B4) |
| Um provedor esquecer o escopo de loja na exportação | `condicoesLojas` dentro da SQL comum da tela e da exportação; teste de exportação com loja não permitida em cada bloco |
| Número diferente do Nuvem3 e o dono desconfiar do Genesis | As diferenças conhecidas na `nota` de cada relatório e no README (preço de tabela da regra × varejo, abertura/sangria do fechamento, combo pelos componentes, a listagem de Vendas contando canceladas); a conferência com dados reais é passo do dono |
| Produto com custo zero inflando o lucro e a curva por lucro | A `nota` conta as vendas e os produtos de custo zero (Vendas geral, Produtos vendidos, Curva ABC) |
| Custo nulo em vendas antigas somado como zero | Venda/item sem custo fica fora da soma do lucro e é contado na `nota` (caminho defensivo, testado com o `update` explícito) |
| Custo por produto diferente do `custo_total` em centavos | Regra única com o custo arredondado só na soma; a diferença registrada no README e na `nota`, e o teste com tolerância documentada |
| Quantidade somando UN com KG | Sem total de quantidade nos Produtos vendidos; Itens do Vendas geral pelo `qtd_itens`; a curva por quantidade dentro de cada unidade |
| A permissão nova da Curva ABC desce ao caixa e um PDV antigo estranha | Não acontece [corrigido no REL-B10]: a permissão é do ERP e o pull `acesso` só leva as `pdv.%`; o REL-B10 testa o pull 200 sem a chave nova |
| A Auditoria cara (5 anos de partições, `ilike` sem índice) | Período obrigatório, máximo 92 dias; o filtro por registro usa o índice `(entidade, registro_id, ocorrido_em)` |
| Gráfico próprio com defeito de desenho que o vitest não vê | Componente pequeno, entregue com o primeiro uso real (REL-B6/B7), com testes do conteúdo e do `aria-label`; a tabela com os números sempre embaixo; o dono confere na primeira semana |
| Agrupamento por forma contando a venda duas vezes | Nesse agrupamento só a quantidade e o total pago na forma; as outras métricas "—", com a `nota` |
| Correção da revisão de segurança entrando sem rigor | Commit próprio REL-SEG pelo `genesis-bloco` completo, antes do `verificar-local.sh` |

---

## Decisões e documentos que este plano atualiza

- **`docs/planos/decisoes-do-dono.md`** e **`docs/roadmap.md` §16:** as respostas REL-Q1..Q5 nas **D146 a D150**
  (reservadas, na ordem) e, no padrão das D137–D144, uma decisão "Escolhas do REL-Bn que o plano deixou em aberto" para
  cada bloco que aplicar um padrão sem pergunta, **a partir da D151**, na ordem dos blocos, escrita pelo próprio bloco
  (inclusive as escolhas técnicas e de permissão que eram perguntas: o gráfico próprio no REL-B6, a permissão da Curva
  ABC no REL-B10, a Auditoria sem mudar o Gerente no REL-B9 e o fechamento cego no REL-B4).
- **`docs/roadmap.md` › Fase 5:** a entrega "Na ordem: …" marcada como adiantada no PR-REL (com a Curva ABC); o
  `<Relatorio>` completo continua aberto (o que foi feito: gráfico em SVG, multiloja, corte do lucro na exportação, nota
  pelo resultado); o agregado diário continua aberto (medido, não foi preciso); a Definição de pronto aponta a carga
  (REL-B11).
- **READMEs (conferir a numeração no merge):** API a partir da **243** (REL-B1 a base, a regra única do lucro e o corte
  do lucro na exportação; REL-B2 a B10 uma decisão cada: as regras de cada consulta e os padrões); ERP a partir da **98**
  (REL-B1 o mínimo da casca e os filtros comuns; REL-B2 a B10 uma cada, com os gráficos no REL-B6/B7; REL-B11 o menu e o
  `EmConstrucao`). Sem decisão nova no PDV.
- **Especificação do ERP:** cada bloco a sua seção (16.7, 16.8, 16.10, 16.11, 16.13, 16.15, 16.16 adiantados, com as
  diferenças; **16.17 Curva ABC (nova)** e a 23.1 questão 12 no REL-B10; 17.3 no REL-B9); o REL-B11 a 3.5, a nota de
  abertura do 16 e a 16.6/16.9/16.12/16.14 (fase certa).
- **`docs/andamento.md`:** a seção do PR-REL nasce no commit do plano; cada bloco preenche a sua linha; o REL-B11 escreve
  o "Próximo passo".
- **`apps/erp-web/src/menu.ts`:** os 9 prontos (cada bloco o seu), o item da Curva ABC (REL-B10) e as fases certas dos de
  fora (REL-B11). Sem item de DRE.
- **Este plano:** a anotação "[**Feito (REL-Bn)** (README da API › decisão N; README do ERP › decisão M; ERP 16.x): …]" em
  cada bloco, feita pelo próprio bloco, com os desvios e o porquê.
