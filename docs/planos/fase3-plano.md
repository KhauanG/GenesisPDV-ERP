# Plano da Fase 3 – PDV com a operação completa e vendas no ERP (sem a parte fiscal)

> **Versão 2 (revisada).** Montada a partir de cinco levantamentos feitos só com leitura (preços e itens no caixa, cliente e
> vales, operação do caixa, ERP, e API e sincronização) e revisada por duas críticas, uma de completude e outra de viabilidade
> e risco, conferidas no código. Base: `main` em `d97eb34` (D70).
>
> **Revisão de 24/12/2026 (PR-24 a PR-30):** as seções desses PRs foram auditadas contra a `main` em `bb7d007` (com o PR-REL e o banco na
> VPS) e reescritas. As escolhas novas seguem a recomendação, com o aval do dono de 24/12/2026, e são a **D200 a D272** (roadmap §16 e
> `docs/planos/decisoes-do-dono.md`). Blocos novos: F3-B37A, B50A, B52b, B52c e B71; o F3-B64 não entra (D116). Os textos de antes que
> falam em implantação à mão, Cloud SQL ou Velopack antes da R4 valem como histórico.
>
> **Versão do PDV nas lojas:** o **0.13.0** está na página de download desde 17/11/2026, mas o `docs/andamento.md` registra
> "falta atualizar os caixas" desde o PR-8. Os caixas podem estar no 0.10, 0.11, 0.12 ou 0.13. O **primeiro passo do PR-17** é o
> dono conferir no ERP › Terminais a versão de cada caixa ativo. Daqui em diante, "o PDV mais antigo em uso" é a versão mais
> baixa dessa lista, e toda matriz de compatibilidade usa ela, com as tags `pdv-v0.10.0` a `pdv-v0.13.0` que já existem. Se algum
> caixa estiver abaixo do 0.10 (sem tag para compilar), ele é atualizado antes da R3, pelo roteiro atual.
>
> **Numeração:** migrações (empresa, controle e EF) e decisões técnicas (READMEs da API, do ERP e do PDV) usam **a próxima livre na hora do
> bloco, conferida** no journal e no README, porque vários branches correm em paralelo. Em 24/12/2026, na `main` `bb7d007`: última migração
> de empresa `0031` e do controle `0006`; última decisão da API 253, do ERP 108 e do PDV 117. Os números nos blocos já feitos (PR-17 a
> PR-21) são os que eles usaram.
> - decisões do dono: conferir no roadmap §16 (a D166 a D199 estão reservadas a outros branches; esta revisão usou a D200 a D272);
> - PRs: a Fase 3 começa no **PR-17**, porque o PR-16 está reservado para a operação sem o Actions (OP-B1..B3).

**Restrição do dono:** tudo funcional, **sem a parte fiscal**. Nada de NFC-e, NF-e, SEFAZ, certificado A1/A3 nem DF-e até a 3F.
Os dados que a nota vai precisar (lote do `rastro`, desconto da promoção, acréscimo, complemento dentro do item, vale como forma de
pagamento) **só são gravados** nesta fase.

**Verificação (D70):** o GitHub Actions está sem cota. O portão antes de cada commit de bloco, de cada PR e de cada merge é a
verificação local completa, `scripts/verificar-local.sh` (OP-B1), e a tabela de resultado vai no corpo do PR. **Os PR-17 a PR-30
dependem do PR-16 (OP-B1) juntado na `main`.** Enquanto ele não estiver juntado, o portão é a lista de checks do `CLAUDE.md`
(rodada à mão, com o mesmo resultado no corpo do PR). O que só o Windows cobre fica registrado como **não coberto** e vai para o
roteiro manual da release (seção "O que a sessão não testa"). Nenhum bloco depende de `workflow_dispatch`.

---

## Estado atual

O que as Fases 1 e 2 já entregaram e que a Fase 3 usa, e o que falta, por área. Os caminhos citados são da `main`.

### Protocolo e sincronização
- **Pronto:**
  - os handlers de `auditoria.registros`, `terminal.configuracao_alterada`, `caixa.*`, `venda.finalizada` v1,
    `venda.cancelada` v1 (formas A e B), `vasilhame.movimentado` v1 e `alerta.cadastro` (`apps/api/src/sync/eventos.ts`);
  - o T13: o PDV só grava o tipo e a versão que a nuvem anuncia em `versoes_schema` (`GravadorOutbox.cs:75`). É isso que deixa
    ligar tipos novos sem quebrar o PDV instalado. **Duas exceções que pesam na Fase 3:**
    - `auditoria.registros` e `terminal.configuracao_alterada` estão em `TiposSempreAceitos` e não passam pelo portão. Só que a
      API recusa com `PAYLOAD_INVALIDO` (erro definitivo) o lote de auditoria que traz uma ação fora do catálogo
      (`sync/eventos.ts:60`). Um PDV novo que grave uma ação nova diante de uma API antiga trava esse evento para sempre;
    - com `estado_conexao.versoes_schema_nuvem` nulo (nenhum handshake desde a atualização), `TipoAnunciado` responde "aceito"
      para qualquer tipo e versão (`GravadorOutbox.cs:239-243`);
  - o aplicador do pull ignora tabela ou coluna desconhecida e o cursor avança (README do PDV › decisões 51 e 85); uma tabela nova
    num fluxo exige uma migração EF que volte o cursor (padrão do F2-B45, release R2);
  - a retenção por dependência em `erro`/`retido` (SYNC 8.5), só entre eventos do **mesmo** terminal;
  - os comandos `ressincronizar` e `ressincronizar_fluxo` (no PDV, o cursor volta a 0, sem a sombra da SYNC 6.11);
  - a numeração do vale do lado do contador (`numeracoes` tipo `vale`, herança na ativação com salto, contador do heartbeat,
    `VALE_NUMERO_MAXIMO`; README da API › decisão 212);
  - o heartbeat devolve `versao_minima` e `versao_disponivel` **já filtradas pelo canal da empresa** (`empresas.canal_pdv` e
    `versoes_app_pdv.canal` existem na migração 0001 do controle; `sync/heartbeat.ts:466-478` e `terminais.service.ts:973-984`);
    `atualizar_ate` sai sempre nulo (`heartbeat.ts:491`);
  - as consultas online do caixa ficam dentro de `/sync/consultas/*`, fora do T13 (precedente da decisão 182, F4 "Outras lojas");
  - o ensaio do PDV real contra a API (`apps/api/test/e2e-pdv/`) e as tags `pdv-v0.10.0` a `pdv-v0.13.0`: dá para compilar as
    versões instaladas **de verdade** contra a API nova.
- **Falta:**
  - upcasters (`grep upcast` não acha nada) e mais de uma versão por tipo;
  - o fluxo `operacao` (hoje `operacao: []` em `sync/fluxos.ts:379`);
  - os eventos `troca.registrada`, `vale.*`, `pessoa.criada_no_caixa` e `orcamento.*`;
  - a idempotência das requisições online que alteram estado (`X-Requisicao-Id` é lido e validado em `sync/terminal.ts:129`, mas
    a resposta não é guardada, SYNC 20.4);
  - o código `VC…` com o DV Luhn (não existe em lugar nenhum);
  - os índices compostos de pull da SYNC 6.13 (não existem nas migrações 0001 a 0028) e as medições de catálogo grande e de longo
    período offline (SYNC 19.3).

### Vendas, caixa e estoque na nuvem
- **Pronto:**
  - o schema completo da venda do PDV (`schema/vendas.ts`), com as colunas que a Fase 3 vai preencher: `vendas.tipo_preco`,
    `vendedor_id`, `orcamento_id`, `devolucao`; `itens_venda.origem_entrada`, `peso_digitado`, `preco_tabela`, `origem_preco`,
    `desconto_promocao`, `promocao_id`, `lote_id`, `lote`, `validade_lote`, `acrescimo_rateado`, `vendedor_id`, `comissao_pct`,
    `valor_comissao`, `item_orcamento_id` e `quantidade_devolvida` (com `ck_itens_venda_devolvida`); `itens_venda_complementos`;
    `pagamentos_venda.vale_id` (sem FK); `movimentos_caixa.troca_id` e o tipo `devolucao_troca`;
  - o `venda.finalizada` v1 já aceita quase tudo isso, então a maior parte da Fase 3 do lado do item **não muda o contrato**;
  - os CHECKs de `itens_venda` que limitam o que o handler pode anular (`0012_vendas_caixa.sql:254-260`): em especial
    `ck_itens_venda_promocao (desconto_promocao = 0 or promocao_id is not null)` e `ck_itens_venda_valores` (líquido ≥ 0). O
    `lote_id` e o `vendedor_id` têm FK; o `promocao_id`, não;
  - as travas `tg_vendas_imutavel` (que libera `status`, `status_fiscal`, `devolucao`, `custo_total`, as colunas de cancelamento,
    `versao` e `atualizado_em`, e **não** libera `vendedor_id` nem `observacao`) e `tg_vendas_transicao`;
  - o caixa 0 (`caixas.sistema`) e a numeração `venda` de dono `nuvem` (`lojas/numeracoes.ts:66-76`);
  - o motor de estoque (`estoques/movimentos.ts`): FEFO quando a saída vem sem lote (D48), estorno ao custo original (T20),
    compensação do Definir (T23), `itemDerivadoDocumento`;
  - os tipos de movimento do seed `TROCA_PDV`, `ESTORNO_TROCA_PDV`, `VASILHAME_EMPRESTADO`, `BAIXA_INTERNA`, `VENDA_ERP`,
    `CANC_VENDA_ERP`, `DEVOLUCAO_ERP` e `ESTORNO_DEVOLUCAO_ERP`, **sem gerador** (README da API › decisão 196);
  - a corrida "o ERP cancelou e depois o caixa cancelou" (`aplicarCancelamentoDuplo`, alerta `CANCELAMENTO_DUPLO`);
  - `saldos_vasilhame_pessoas` (com `ck_saldos_vasilhame_pessoas_quantidade CHECK (quantidade >= 0)`, `0004:157`) e
    `pessoas_aliases` (descem no fluxo `pessoas`, vazias); `resolverAliases` na venda;
  - `uq_pessoas_cpf_cnpj` (só pessoas não excluídas) e a trava `genesis:pessoa_documento:<doc>` do cadastro do ERP
    (`pessoas/fornecedores.ts:99`);
  - as formas "Vale Compra" (`tipo_forma = 'vale'`), "Avarias" e "Baixas de utilização em loja" (`consumo_interno`, inativas)
    no seed, com a conta de despesa validada.
- **Falta:**
  - **não existem** as tabelas `promocoes`, `promocoes_itens`, `trocas`, `itens_troca`, `vales`, `movimentos_vale`,
    `reservas_vale`, `orcamentos`, `itens_orcamento`, `vendas_status_pdv`, `conferencias_caixa` e `conferencias_caixa_formas`;
  - **não existe** o tipo de estorno do comodato (`ESTORNO_VASILHAME_EMPRESTADO`) nem o da baixa interna (lacuna do MD 7.3);
  - o handler da venda **não baixa** o produto vinculado ao complemento (`montarMovimentos`, `handlers/vendas.ts:712-790`), grava
    o `lote_id` desconhecido cru no item (só o motor o descarta; com a FK, isso viraria 23503) e recusa a venda com
    `emprestados > 0` (`:530-535`);
  - um `vendedor_id` inexistente viraria 23503 e a venda seria recusada (hoje o PDV manda sempre nulo);
  - não existe nenhum `update(itensVenda)` em `apps/api/src` (o custo é gravado no `INSERT`).

### PDV
- **Pronto:**
  - o espelho local (`Esquema.g.cs`) já tem as colunas de balança, `preco_parcelado`, `solicita_*`, `acrescimo_gelada`, os lotes,
    `saldos_lote`, os complementos, `atalhos_pdv`, `saldos_vasilhame_pessoas` e `pessoas_aliases`;
  - o `MotorPreco` trata o tipo `atacado`; `AplicarAcrescimoTotal` e o rateio do acréscimo existem, sem tela; o limite de desconto
    já conta a redução de preço manual (`ItemVenda.cs:190`);
  - a coluna de estoque estimado na pesquisa F2 (FTS5, F2-B36), o F4 "Outras lojas" (F2-B35), o cache de imagens com sha256
    (`CacheImagens.cs`, F2-B45);
  - o login e a liberação já aceitam o código numérico do usuário (base do crachá);
  - o esperado da gaveta já desconta `devolucao_troca` (`ApuracaoCaixa.cs:97`);
  - `SequenciaLocal.Vale`, o salto da numeração e o mecanismo `criado_localmente` (MD 4.2);
  - a forma `vale` e a `consumo_interno` aparecem como **indisponíveis** (`PagamentoVenda.TiposDaFase`, `:71`). Isso protege o
    caixa instalado: se o ERP ativar essas formas, o caixa antigo não as usa;
  - `Core/Numeros/Arredondamento.cs` (o arredondamento comercial do caixa).
- **Falta:**
  - **os atalhos configuráveis (PDV 28.1, critérios 28.4, PDV-1):** o espelho `atalhos_pdv` desce, mas o caixa não aplica a
    tabela. A barra é fixa em `VendaViewModel.cs:31-49` e a entidade `AtalhoPdvRegistro` só aparece no mapeamento
    (`PdvDbContext.cs:579`). Todas as teclas novas da fase dependem desse mecanismo;
  - as teclas que aparecem como "Futuro" (`VendaViewModel.cs:39-46`): F7 Vendedor, F8 Tipo de preço, F9 Pedidos/Orç., Ctrl+N
    Nova venda, Ctrl+T Troca;
  - "Solicita preço PDV" e "Produto genérico" (PDV 10.4, lacuna da Fase 1 que não está nas "Lacunas conhecidas" do README do PDV:
    o produto com preço zero é recusado em `Venda.cs:1357`); o serviço avulso `Ctrl+S` (PDV 10.4, `geral.utiliza_servico_avulso`);
  - o peso digitado (PDV 10.7): `ItemVenda.PesoDigitado` existe, mas nenhum caminho o liga e nada confere `pdv.venda.peso_manual`;
  - os complementos (o "Com complementos" vende sem complementos), o lote (a `FabricaEventos` manda `lote_id` sempre nulo), a
    etiqueta e a balança serial (só a `BalancaSimulada`), a gelada, o parcelado, as promoções;
  - suspender venda (o status `suspensa` existe e ninguém usa), os limites, a consulta de preço `Ctrl+L`, a tabela de preços,
    a foto no painel, o crachá, o logotipo da loja no cupom (SYNC 6.12, deixado "para depois" no F2-B45);
  - o atualizador: o comando `atualizar_app` responde "não suportado" e o login só **avisa** quando a versão está abaixo da
    mínima (`LoginViewModel.cs:61-73`). A distribuição é o instalador Inno por cima (README do PDV › decisão 62), sem assinatura
    (o dono nunca teve certificado). **Nenhuma linha de Velopack** no repositório;
  - o Code128 na impressão (o `EscPos.cs` só tem QR).

### ERP
- **Pronto:**
  - Vendas, Reforços, Sangrias e Fechamentos de caixa só de leitura (`paginas/vendas/`), com o calculado × enviado × diferença;
  - as abas Geral, Parâmetros (9.3.1) e PDV (9.9) das Configurações, com a tabela de atalhos (que o caixa ainda não aplica);
    Lojas › Parâmetros com "Herdar"/"Personalizar";
  - `GET /configuracoes/terminais-sem-guarda-variacoes`, o modelo do aviso "caixas abaixo da versão" (README do ERP › decisão 69);
  - as permissões `vendas.*`, `orcamentos.*` (inclusive `excluir` e `converter`), `fechamentos_caixa.conferir` e as `pdv.*` da
    Fase 3 no catálogo (`pdv.venda.peso_manual`, `pdv.venda.vender_vencido`, `pdv.troca.*`, `pdv.vale.emitir`,
    `pdv.orcamento.importar`, `pdv.orcamento.criar`; `permissoes.ts:247-290`);
  - todas as chaves `pdv.*` e `vendas.*` da especificação no catálogo (`packages/shared/src/configuracoes.ts`), inclusive
    `pdv.limite_padrao_cliente_pdv` (`:199`), `pdv.orcamento_pdv` (`:148`), `pdv.vasilhame_comodato` (`:161`),
    `pdv.tolerancia_diferenca_caixa` (`:169`) e `geral.utiliza_servico_avulso` (`:69`).
- **Falta:**
  - as telas de Promoções (o menu aponta `/produtos/promocoes` com a permissão `produtos.ver`, porque `promocoes.*` não existe),
    Orçamentos, Vales, a venda no ERP, o cancelamento e a devolução pelo ERP, a conferência do fechamento e a aba Vendas (9.10);
  - o "Imprimir comprovante" de reforço e sangria (ERP 15.2/15.3 "espera os templates de impressão"; não há tipo de template para
    eles em `TIPOS_TEMPLATE`);
  - a API e a tela de `templates_documentos` (a tabela existe e desce ao PDV);
  - o índice `uq_templates_documentos_padrao` do MD 3.1.3 e a numeração `vale` do caixa 0 (correção no F3-B2: o índice já
    existe desde a migração 0002, SQL customizado fora do snapshot; README da API › decisão 221);
  - as faixas de 6 chaves do catálogo estão mais largas que a ERP 9.3.1 (ver o F3-B12).

### Documentação
- O roadmap (Fase 3 › Definição de pronto) cita os "critérios 10.10" da especificação do PDV, mas **a seção 10.10 não existe**
  (vai da 10.9 à 10.11). Os critérios de balança, de peso digitado e de lote são escritos **no começo** do PR-20 (F3-B19).
- O roadmap ainda lista as **variações** na Fase 3, embora a D43 (confirmada em 05/11/2026 com a D44) as tenha mandado para o
  backlog, e a **pré-venda**, que depende da resposta F3-Q47. A entrega "instalador assinado" depende da F3-Q35(b).
- A SYNC não define: o estorno do comodato no cancelamento (10.4) e o evento de cancelamento de troca pelo caixa. A MD 4.5 não tem
  a fórmula do saldo estimado do comodato. Cada bloco corrige o que usa. (A troca imediata **já está definida** na SYNC 9.16: o vale
  de todo o crédito sobe dentro do `troca.registrada`, a venda nova usa parte dele e o restante é o saldo do mesmo vale.)
- As rotas de vale e de orçamento estão escritas como `GET /vales/{codigo}`, `POST /vales/{id}/reservar` e
  `POST /orcamentos/{id}/reservar` (SYNC 14.4, PDV 16.11, PDV 24.1, ERP 15.4.4). Pelo precedente da decisão 182, elas passam a
  `/sync/consultas/*`, e esses quatro textos são corrigidos.
- O `andamento.md` mostra "API 208, ERP 83, PDV 88" como próximos números: está desatualizado.

---

## Fora da Fase 3

| Item | Motivo |
|---|---|
| Emissão de NFC-e/NF-e, SEFAZ, DF-e, certificado A1/A3, `tPag` do vale, NF-e de devolução (`pdv.devolucao_emite_nfe_entrada`), aba Documento fiscal da venda, "Emitir NF-e", grupo `rastro`, `vDesc`/`vOutro` | Restrição do dono: Fase 3F (NFC-e) e Fase 6 (NF-e). Os dados ficam gravados. `trocas.documento_fiscal_id` fica nulo e sem uso. |
| Upcaster do `fiscal_snapshot` (SYNC 17.5, `schema_fiscal` 1→2) | Fase 3F: só a nota usa o snapshot fiscal. O mecanismo de upcast do F3-B4 serve a ele sem mudança. |
| Preparação administrativa da 3F (credenciamento da NFC-e, CSC, certificados A1, biblioteca fiscal) | O roadmap pede que ela comece "durante esta fase", mas a ordem do dono (2 → 3 → 4 → 5 → 3F) põe a 3F depois das Fases 4 e 5. Ver a F3-Q37: por padrão, começa no início da Fase 5 (o A1 vale 1 ano; comprar agora desperdiça a validade). |
| Comandas, taxa de serviço, faixas de numeração de comanda (SYNC 13.5), pedidos e delivery (`comanda.*`, `pedido.*`), cardápio interno, impressoras de produção, taxas de entrega | D4: fluxo de balcão; módulos FUT na Fase 8. |
| Crediário, crédito de funcionário, boleto, cartão integrado (TEF) e PIX dinâmico (`cobrancas_pix`) | Fora da PDV-2 (roadmap); TEF e PIX dinâmico na Fase 6. |
| Lançamentos financeiros: contas a receber da venda ERP e do parcelado, despesa da baixa interna pelo custo, quebra e sobra da conferência, saída de conta na devolução em dinheiro e no resgate de vale | Fase 4. Nesta fase os valores ficam gravados, com `conta_financeira_id` nulo. |
| Relatórios de comissão, Produtos × Vendedor, promoções e peso digitado | Fase 5 (o menu já os marca). A Fase 3 grava os dados e mostra no detalhe da venda e na Movimentação de estoque. As **trocas** nos relatórios de venda e o Tipo "Trocas" do Vendas geral (critério 23.3 nº 4) entraram na fase, no F3-B50A, porque os relatórios de venda foram adiantados pelo PR-REL (D131). |
| **Variações na venda** (PDV 10.2) e a grade F2-B48..B50 | D43 e D44 (complementos sim, variações não; confirmadas em 05/11/2026): o roadmap é corrigido (não é pergunta). |
| **Pré-venda de balcão** (PDV 24.2, modo utilitário) | Pela recomendação da F3-Q47: depende de um terminal "utilitário" na loja e de internet entre os terminais. O roadmap e o critério PDV-2 do Objetivo são corrigidos; volta ao plano se o dono responder (B). |
| Serviço avulso `Ctrl+S` (PDV 10.4) | Pela recomendação da F3-Q6: as lojas são obrigadas à NFC-e (D1), onde o serviço avulso fica bloqueado por padrão (PDV 10.4). Fica no backlog; `geral.utiliza_servico_avulso` continua desligada. |
| Trocar o vendedor de uma venda finalizada pelo ERP (PDV 15) | Pela F3-Q10 (D28: a loja não usa vendedor). Exige liberar `vendedor_id` no `tg_vendas_imutavel` e recalcular a comissão; entra com o relatório de comissão (Fase 5) se o dono ligar o vendedor. |
| Banners da loja (`banner_1366`, SYNC 6.12) | Não há segunda tela nos caixas. O logotipo do cupom entra (F3-B25). |
| Vale-presente vendido, cardápio digital | FUT. |
| Mescla manual de pessoas no ERP | Só se o dono pedir (F3-Q12). |
| SSE e snapshot (`GET /sync/eventos`, `GET /sync/snapshot`) | Não estão na lista da Fase 3; ficam como referência na SYNC. |
| Auditoria completa de segurança nova | Já feita no fim da Fase 2 (D64/D69). Aqui vale a revisão de segurança do PR inteiro (D63), com atenção ao PR do atualizador, às consultas online e às rotas públicas. |

---

## Perguntas ao dono

**Respondidas pelo dono em 25/11/2026: todas pela recomendação (★)** — D72 a D118 e a D15 (F3-Q27); a F3-Q35(b) depende de o dono
conferir o Smart App Control nos caixas. Registro em `docs/planos/decisoes-do-dono.md` › Fase 3.

**Regra:** enquanto a pergunta não for respondida, vale a **recomendação (★)**, implementada de forma **configurável** quando há
chave. O dono responde "1A, 2B…". Cada resposta é registrada em `docs/planos/decisoes-do-dono.md` e na tabela do roadmap §16, a
partir da **D72**. As perguntas já abertas que esta fase fecha são citadas pelo código antigo (D15, D66).

**Contexto da Ice Beer que vale para todas** (decisões já tomadas): hoje **não há gerentes**; toda liberação de supervisor é feita
com o **PIN do dono** (Master), e o dono vai criar um login com o perfil de sistema **"Encarregado"** (PC-8) para liberar na loja.
"O supervisor libera", abaixo, quer dizer: o dono ou o Encarregado digita o PIN.

**Não são perguntas** (já decididas ou definidas na especificação; entram em "Padrões"):
- variações fora da Fase 3 (D43, D44);
- lote vencido bloqueado, com liberação do supervisor e motivo por `pdv.venda.vender_vencido` (PDV 10.8);
- crachá = código de barras do usuário + PIN (PDV 31.3).

Em cada pergunta, "na loja" diz o que muda para quem está no balcão.

### Escopo e itens no caixa

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q1** | A loja usa balança? Qual modelo? | (A) Não usa: balança fora. **★(B)** Fazer já a etiqueta de balança (código que começa com 2, impresso pela balança do açougue/petiscaria) e o peso digitado com permissão, e deixar a balança ligada no caixa para quando o dono disser o modelo. (C) Balança no caixa já (informar o modelo; Toledo Prix é o mais comum). O pedido dos arquivos reais do Nuvem3 é o da **D66** (aberta, vale a recomendação dela); falta só o que significa o tipo "Unidade" no cadastro. | Com (B), o operador passa a etiqueta e o caixa lança o peso e o valor certos. | F3-B22 (a balança serial entrou pela **D129**, 30/11/2026: Toledo P03 como padrão e as variantes, desligada por padrão) |
| **F3-Q2** | No Nuvem3, o preço de atacado vale por quantidade, por escolha do operador ("Tipo de preço", F8) ou pelos dois? (PDV 35, item 3) | **★(A)** Os dois, como na especificação: o atacado por quantidade (já existe) continua, e o F8 troca a venda inteira para atacado com `pdv.venda.tipo_preco_atacado` ou liberação. (B) Só por quantidade: o F8 fica fora. | Com (A), o operador vende a um bar pelo preço de atacado mesmo com poucas unidades, com a permissão. | F3-B17 |
| **F3-Q3** | O preço parcelado (preço maior quando o cliente parcela no cartão) é usado? | **★(A)** Fazer como na especificação; produto sem "Preço parcelado" cadastrado não muda nada. (B) Tirar da Fase 3. | Com o preço preenchido: ao escolher 2× ou mais, o caixa mostra "total passa de R$ X para R$ Y" e pede confirmação. | parte do F3-B18 |
| **F3-Q4** | Complemento repetido (2× o mesmo molho): | **★(A)** Cada opção 0 ou 1 vez por unidade do item; o "máximo" do grupo conta opções. (B) Permite quantidade por opção. | Com (A), "2 molhos" são dois molhos diferentes. | F3-B15 |
| **F3-Q5** | Lote digitado que não está na lista do caixa: | **★(A)** A nuvem procura o lote pelo código no produto, só entre os lotes com `estoque_id` nulo ou igual ao estoque da venda (regra da MD 3.6.9); achou, baixa esse lote; não achou, baixa pelo FEFO e guarda o texto do lote no item. (B) Sempre FEFO. (C) O caixa não deixa digitar lote fora da lista. | Com (A), o lote certo é baixado mesmo quando o caixa ainda não recebeu o cadastro novo. | F3-B20 |
| **F3-Q6** | A loja usa "Serviço avulso" (`Ctrl+S`: um item de serviço com descrição e preço digitados)? | (A) Sim, fazer agora (só funciona em loja "Não fiscal"; em loja NFC-e fica bloqueado, PDV 10.4). **★(B)** Não agora: as lojas são obrigadas à NFC-e (D1); fica no backlog. | Com (B), nada muda. | — |

### Promoções

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q7** | Quais tipos de promoção primeiro? | **★(A)** "Leve 3 pague 2", % no item (com faixas por quantidade), preço fixo em horário (happy hour) e % por forma de pagamento (ex.: PIX à vista). O combo promocional depois. (B) Os 5 tipos. (C) Só "leve-pague" e % no item. | O caixa aplica sozinho e o cupom mostra a linha da promoção; o operador não precisa de senha. | F3-B35, B36 |
| **F3-Q8** | Duas promoções no mesmo item ("acumulativa")? O item da venda só guarda uma. | **★(A)** Uma promoção por item: vale a de maior desconto (a regra da PDV 11.4 sem `acumulativa`); a marca "acumulativa" fica guardada para depois. (B) Tabela nova para várias promoções por item (mais migração e protocolo). | Com (A), o cliente sempre leva a melhor promoção. | F3-B35 |
| **F3-Q9** | Desconto por forma de pagamento com pagamento misto (parte PIX, parte dinheiro): | **★(A)** Só quando a venda inteira é paga nas formas da promoção; ao lançar a forma, o caixa oferece "pagar tudo no PIX com 5%". (B) Proporcional ao valor pago na forma. | Com (A), a regra é simples de explicar ao cliente. | F3-B36 |

### Vendedor, cliente e comodato

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q10** | **Confirmação da D28** ("não há vendedor nem comissão no balcão"). | **★(A)** Mantém a D28: o recurso do vendedor fica pronto e **desligado** (`pdv.forca_escolha_vendedor` = Não; o F7 existe; a comissão só é calculada para quem tiver %); trocar o vendedor de venda já finalizada pelo ERP fica para a Fase 5, com o relatório de comissão. (B) Ligar já, com "Força escolha do vendedor" e a troca do vendedor pelo ERP nesta fase. | Com (A), nada muda no balcão. | F3-B28 (só as chaves) |
| **F3-Q11** | Cadastro rápido de cliente no caixa: CPF obrigatório? | **★(A)** Obrigatório para pessoa física: evita cliente duplicado e permite juntar automaticamente com o cadastro da nuvem (sem CPF, o operador usa só "nome na nota"). (B) Opcional, como na especificação (risco de duplicados). | O operador cadastra o cliente no balcão, mesmo sem internet. | F3-B38 |
| **F3-Q12** | O cliente criado no caixa tem o CPF de um cliente que já existe: | **★(A)** A nuvem junta automaticamente (mantém o cadastro da nuvem, preenche só o que estava vazio e guarda o apelido); sem tela de mescla manual no ERP por ora. (B) Junta, mas abre um alerta para alguém conferir o nome. (C) Não junta; o ERP mostra o duplicado e ganha a tela "Mesclar pessoas". | Com (A), o cliente nunca aparece duas vezes. | F3-B37 |
| **F3-Q13** | A Ice Beer **empresta cascos em comodato** a clientes identificados (PDV 35, item 4)? Se sim, quem pode emprestar e com que limite? | (A) Não empresta: o comodato sai da fase e o item da Definição de pronto vira "não se aplica". **★(B)** Empresta (ou pode vir a emprestar): o recurso fica pronto, desligado em `pdv.vasilhame_comodato` até o dono ligar; com permissão nova `pdv.vasilhame.comodato` e limite por cliente (`pdv.vasilhame_comodato_max_por_cliente`, ex.: 6 cascos); acima, o supervisor libera. (C) Empresta, qualquer operador, sem limite. (D) Empresta, só o supervisor. **Com o contador:** o tratamento fiscal da remessa em comodato (PDV 35, item 4). | O cliente leva o casco emprestado com o termo assinado em 2 vias. | F3-B39, B40 |
| **F3-Q14** | Venda com cascos emprestados é cancelada: os cascos voltam? | **★(A)** Sim: o cancelamento devolve o empréstimo (os vazios voltam ao estoque e saem do saldo do cliente), como a D29 faz com os cascos trazidos; o caixa orienta recolher os cascos. (B) Não: o empréstimo continua com o cliente. **Precisado pela D200:** o casco emprestado volta ao tipo de estoque de onde saiu (o padrão), não aos vazios. | Com (A), o saldo de cascos do cliente fica certo. | F3-B39 |
| **F3-Q15** | O cliente devolve cascos que comprou e leva crédito em vale? | **★(A)** Sim, pelo preço atual do casco, com o mesmo teto e liberação da D38 (R$ 50,00 por operação sem supervisor). (B) Só o desconto na venda do momento (como hoje), sem vale. | Com (A), o cliente leva um vale impresso com o código. | F3-B49 |

### Trocas e vales

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q16** | Prazo da troca e validade do vale: | **★(A)** 30 dias para trocar (`pdv.dias_validade_cupom_troca`) e vale válido por 90 dias (`pdv.vale_compra_validade_dias`), os padrões atuais. (B) Outros números (informar). | O cupom de troca e o vale mostram as datas. | — |
| **F3-Q17** | Vale vencido com saldo: | **★(A)** O saldo continua registrado e aparece no extrato; o caixa recusa o vale vencido, e o supervisor pode liberar (`pdv.troca.fora_prazo`); a nuvem não zera nada sozinha. (B) Uma tarefa diária zera o saldo dos vencidos (sem volta). (C) O vale não vence. **Precisado pela D224:** quem libera é o Encarregado, o Gerente ou o Administrador; o perfil Supervisor de caixa não tem `pdv.troca.fora_prazo`. | Com (A), o dono ou o Encarregado decide caso a caso. | F3-B41, B50 |
| **F3-Q18** | O caixa pode aceitar vale sem internet? | **★(A)** Sim (`pdv.vale_exige_online` = Não): aceita o vale que o caixa conhece; se o mesmo vale for usado em dois caixas sem internet, o saldo fica negativo e o alerta aparece no Dashboard. (B) Só com internet acima de um valor (chave nova `pdv.vale_offline_ate`). (C) Sempre com internet. | Com (A), a queda da internet não para o balcão. O vale emitido agora num caixa sem internet só vale nos outros caixas depois que ele subir para a nuvem. | F3-B46 |
| **F3-Q19** | Quais vales ficam guardados em cada caixa? | **★(A)** Os ativos e os que mudaram nos últimos 90 dias; o caixa apaga sozinho os que saíram da janela (vencidos ou zerados há mais de 90 dias); online, o caixa consulta qualquer vale. (B) Todos, sempre (o texto atual da MD 6.2). (C) Só os da própria loja. | Com (A), o caixa não acumula vales antigos para sempre. | F3-B7 |
| **F3-Q20** | Devolução em dinheiro na troca (e o resgate do vale em dinheiro): | **★(A)** Só com `pdv.troca.devolver_dinheiro`, que nos perfis de sistema fica com o Administrador (o dono) e o Encarregado (PC-8); o operador pede a liberação, e hoje quem libera é o dono com o PIN. (B) Qualquer operador com `pdv.troca.realizar`. (C) Nunca dinheiro, só vale ou troca imediata. | Com (A), todo dinheiro que sai da gaveta por troca passa pelo PIN do dono ou do Encarregado e entra na conferência do fechamento. | F3-B47, B48 |
| **F3-Q21** | Troca sem a venda de origem (cliente sem cupom, ou o caixa offline e a venda de outro caixa): | **★(A)** Só com o supervisor (`pdv.troca.fora_prazo`), pelo preço de venda atual como teto, e só como vale (sem dinheiro); a mercadoria volta ao estoque pelo custo médio atual. (B) Permitida em qualquer resolução com supervisor. (C) Proibida. **Precisado pela D224:** quem libera é o Encarregado, o Gerente ou o Administrador; o perfil Supervisor de caixa não tem `pdv.troca.fora_prazo`. | Com (A), a troca sem cupom é possível sem virar saída de dinheiro. | F3-B44, B47 |
| **F3-Q22** | Para onde vai o produto devolvido? | **★(A)** O operador escolhe "volta ao estoque" ou "avaria" (padrão "volta ao estoque"); drink ou porção feitos na loja (ficha técnica) nunca voltam ao estoque. (B) Tudo para avaria, e o dono reclassifica no ERP. | Com (A), a lata fechada volta para a venda e a amassada vai para avaria. | F3-B43 |
| **F3-Q23** | Troca de uma venda feita em outra loja? | **★(A)** Sim, com internet (busca da venda na empresa toda, com os limites de privacidade do F3-B45); a mercadoria entra no estoque da loja que recebeu a troca. (B) Só na loja da venda. | — | F3-B45 |
| **F3-Q24** | Cupom de troca (comprovante sem preços para o cliente trocar depois): | **★(A)** Só a pedido (Ctrl+Shift+T logo após a venda ou pela Gestão de vendas), com `pdv.imprime_cupom_troca` = Não. (B) Automático em toda venda. | Com (A), não gasta papel em toda venda. | F3-B49 |
| **F3-Q25** | O código do vale (`VC` + loja + caixa + sequência + 1 dígito) é **previsível**: quem tem o vale ...80 pode tentar o ...81 de outro cliente, e sem internet o caixa aceita qualquer vale que conheça. Proteger? | **★(A)** Um código de conferência de 4 dígitos aleatórios impresso no vale (guardado só como resumo criptográfico); no uso, o leitor lê o código e o operador digita os 4 dígitos (chave `pdv.vale_exige_conferencia`, padrão Sim). (B) Aceitar o risco: sem conferência, só a auditoria e o alerta. (C) Vale sempre nominal (cliente obrigatório e conferido). | Com (A), um passo a mais no uso do vale; um vale adivinhado não passa. | F3-B1, B41, B46, B49 |
| **F3-Q26** | Operações de vale **fora** da troca, no caixa (SYNC 9.17): emitir um vale avulso (ex.: crédito por reclamação), devolver o saldo do vale em dinheiro e cancelar um vale emitido errado na mesma sessão. A loja usa? | **★(A)** Sim, as três: o contrato na nuvem já sai no F3-B41; as permissões já existem (`pdv.vale.emitir`, `pdv.troca.devolver_dinheiro`, `pdv.troca.realizar`). (B) Só o cancelamento (o resto só pelo ERP). (C) Nenhuma no caixa. | Com (A), o vale emitido errado se cancela no próprio caixa, e o cliente pode resgatar o saldo em dinheiro com o PIN do dono ou do Encarregado. | F3-B48 |

### Balcão do caixa

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q27 (= D15)** | O que fazem "Limite de Valor de Vendas PDV" e "Limite Venda em Aberto" (PDV 35, item 1)? | **★(A)** Como na especificação: venda acima do valor pede o supervisor ao concluir; o "em aberto" é o máximo de vendas suspensas por caixa. Vazio = sem limite; 0 no "em aberto" = não deixa suspender. Sugestão para a Ice Beer: valor vazio e 3 suspensas. (B) Têm outro sentido no Nuvem3 (o dono descreve). (C) Não usar os dois. | O operador "estaciona" a venda do cliente que foi buscar algo e atende o próximo. | F3-B23, B24 |
| **F3-Q28** | Fechar o caixa com venda suspensa: | **★(A)** Bloqueia e lista as suspensas para retomar ou cancelar (PDV 21.2). (B) Cancela sozinho, com o motivo "suspensa no fechamento". (C) Passa para o caixa seguinte. | — | F3-B23 |
| **F3-Q29** | Preço da venda suspensa ao recuperar: | **★(A)** Fica como estava (o que o cliente viu), como na venda recuperada depois de uma queda. (B) Recalcula pelo catálogo atual. (C) Recalcula só se ficou suspensa mais de 24 h. | — | F3-B23 |
| **F3-Q30** | Tabela de preços no caixa: | **★(A)** Na tela e impressa na impressora do caixa, só a lista filtrada, com confirmação acima de 200 linhas. (B) Só na tela. | O operador imprime os preços de uma categoria para a gôndola. | F3-B26 |
| **F3-Q31** | Foto do produto no caixa: | **★(A)** Ligar `pdv.exibe_foto_produto` na Ice Beer, no painel do item e na consulta, só para produto com foto. (B) Deixar desligada. | Ajuda o operador a conferir o produto passado. | F3-B24 (só a chave) |
| **F3-Q32** | Avaria e consumo interno são registrados no caixa hoje (no Nuvem3)? (ERP 23.2, questão 20) | **★(A, se usam)** Sim: as formas "Avarias" e "Baixas de utilização em loja" são ativadas, com liberação do supervisor e motivo; a baixa sai do estoque e não conta como venda. (B) Não: fica só o Acerto de saída no ERP, e os blocos de baixa interna saem do plano. | Com (A), a lata quebrada sai no caixa com motivo, sem dinheiro. | F3-B51, B52 |

### Atualização do caixa, homologação e a fase fiscal

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q33** | Como atualizar os caixas? | **★(A)** Velopack por usuário do Windows. A R3 (0.14.0, com as funções novas) sai ainda pelo instalador atual; depois, uma versão **sem nenhuma mudança de venda** (0.14.1) faz a passagem, com **uma** instalação manual em cada caixa, caixa por caixa; daí em diante as versões chegam sozinhas, sem senha de administrador, só com o caixa livre (no login ou depois do fechamento). (B) Manter o instalador atual e atualizar por um serviço do Windows (pede administrador na instalação e roda com privilégio). (C) Continuar manual, só com o aviso de versão. **Revisto em 24/12/2026 (D268):** a passagem é a versão seguinte à que estiver nas lojas, não a 0.14.1; sem o roteiro do Velopack rodado até a R5, a pergunta volta ao dono. **Voltou ao dono no F3-B65 (R5):** o roteiro não foi rodado; a pergunta, com as opções e a recomendada (as mesmas letras desta linha), está em `docs/implantacao/roteiro-release-r5.md` › Perguntas ao dono, nº 1. **Respondida pelo dono em 29/12/2026: (A)** (D293): o dono roda o roteiro na Treino antes da R6. **Com (B) ou (C),** o item da Definição de pronto sobre a atualização muda no roadmap (o PR-22 não é feito). | Com (A), ninguém precisa ir a cada loja a cada versão; um problema da passagem não se mistura com um defeito de venda. | F3-B31..B33 |
| **F3-Q34** | Canal "beta" (versão de teste antes de todos): | **★(A)** O canal da empresa (já existe) mais uma exceção por terminal no ERP: a Ice Beer é uma empresa só, então sem a exceção o "beta" atualizaria todos os caixas; o beta vai primeiro ao caixa da loja Treino. (B) Só por empresa (ERP 19.3). | Com (A), só o caixa de teste recebe a versão nova primeiro. | F3-B31 |
| **F3-Q35** | Assinatura das atualizações e do instalador: | **(a) Atualizações: ★(A)** uma chave de assinatura própria, gerada e guardada **no PC do dono** (nunca na VPS nem na sessão); a parte pública vai dentro do PDV e o caixa recusa pacote sem a assinatura certa. Sem custo. (B) Confiar só no HTTPS e no sha256 (não recomendado). **(b) Certificado Authenticode (o "selo" do Windows):** ★ conferir antes se algum PC de caixa tem o "Controle Inteligente de Aplicativos" (Smart App Control) ligado; se tiver, (A) comprar um certificado OV (hoje só vem em token USB ou em nuvem; não existe mais arquivo `.pfx`) e assinar no PC do dono; se não tiver, (C) não comprar por ora, e o roadmap troca "instalador assinado" por "atualização com assinatura própria; Authenticode quando houver Smart App Control". | Sem a assinatura (a), quem invadir o servidor de download poderia mandar um programa falso a todos os caixas. | F3-B32, B33 |
| **F3-Q36** | O servidor da Oracle (ARM Ampere, 2 CPU, 12 GB) que o dono ofereceu de novo ("quer testar por lá?"). A D70 já o deixou "como opção de homologação na Fase 3"; a pergunta agora é **como**. | **★(A)** Usar como **homologação**, operado por **roteiros que o dono cola no terminal do servidor** (como o OP-B2): um roteiro monta o ambiente (API, ERP e PostgreSQL 18 com dados inventados, TLS e um nome separado, ex.: `homolog.<domínio>`), outro busca o branch e roda os checks, a carga do F3-B66 e o teste de dois caixas do F3-B70 e imprime **só a tabela de resultado**, que o dono cola no chat. A sessão **nunca** recebe chave nem senha. (B) Como (A), mas a sessão opera o servidor pelo **Remote Control** (o dono compartilha uma pasta de trabalho e aprova a conexão): mais rápido, porém pode não estar disponível num servidor Linux sem o aplicativo do Claude; conferir antes. (C) Não usar; tudo na sessão. **Em qualquer caso:** nada de runner do GitHub Actions nele (repositório público); nenhum segredo da produção; Postgres sem porta pública; abrir a porta 443 na "security list" da Oracle **e** no `iptables` da imagem Ubuntu; tudo recriável por roteiro, porque a Oracle pode recuperar uma instância gratuita ociosa por 7 dias. O que ele **não** prova: nada do Windows (instalador, Velopack, impressora, balança, desempenho do caixa). | Com (A), o dono vê o sistema novo funcionando com dados de teste antes de ir à produção. | F3-B66, B70 (opcional) |
| **F3-Q37** | A preparação administrativa da fase fiscal (credenciamento da NFC-e na SEFAZ-PR, CSC, certificado A1 de cada loja, conversa com o contador). O roadmap manda começar "durante a Fase 3", mas a ordem do dono põe a 3F depois das Fases 4 e 5. | (A) Começar agora. **★(B)** Começar no início da Fase 5: o certificado A1 vale 1 ano e comprar agora desperdiça a validade; o credenciamento e o CSC levam poucas semanas. Agora, só a conversa com o contador sobre as dúvidas da PDV 35, itens 4 e 6, sem compromisso. (C) Só quando a Fase 5 acabar. | Nada muda agora. | — |

### ERP: venda, cancelamento, conferência e orçamentos

| Código | Pergunta | Opções (★ = recomendada) | Na loja | Bloqueia |
|---|---|---|---|---|
| **F3-Q38** | Para que a venda feita no ERP vai servir antes da fase fiscal? | **★(A)** Venda a bares e clientes a prazo e lançar venda esquecida, **sem documento fiscal**, com o aviso fixo "Sem documento fiscal: emita a nota no Nuvem3 até a fase fiscal" e o filtro "Documento fiscal: Sem documento" da listagem (ERP 15.4.1). (B) Só correções internas. (C) Não usar até a 3F (os blocos da venda ERP vão para o fim). **Aviso:** em loja obrigada a emitir NFC-e, venda sem nota é omissão de receita (D67). | O escritório registra a venda grande sem passar no caixa. | F3-B56..B58 |
| **F3-Q39** | A venda do ERP pode deixar o estoque negativo? | **★(A)** Segue `vendas.valida_estoque` (padrão Não), como a D27 decidiu para o caixa ("a loja nunca trava a venda por falta de estoque"), com o alerta `ESTOQUE_NEGATIVO`. (B) Segue `estoque.permite_negativo_erp` (bloqueia, salvo Master, como o acerto). | — | F3-B57 |
| **F3-Q40** | A venda do ERP aplica as promoções automáticas do caixa? | **★(A)** Não: preço da loja, quantidade, mix e atacado; promoção vira desconto manual. (B) Sim (motor de promoções também no ERP). | — | F3-B54 |
| **F3-Q41** | Antes do financeiro (Fase 4), o que a venda do ERP grava do pagamento? | **★(A)** Pagamentos e parcelas gravados, sem contas a receber; a Fase 4 gera as contas das vendas antigas. (B) Só formas "Lança quitada". | — | F3-B57 |
| **F3-Q42** | Cancelar pelo ERP uma venda do caixa cuja sessão **ainda está aberta**: | **★(A)** Bloquear com "cancele no caixa": o dinheiro está na gaveta e o fechamento ficaria errado. (B) Permitir; o fechamento mostra a diferença. | — | F3-B11 |
| **F3-Q43** | Venda de **caixa já fechado** cancelada no ERP: como registrar a devolução ao cliente? | **★(A)** Escolher a forma (dinheiro do cofre, estorno no cartão ou PIX, ou vale), só registrada até a Fase 4; o vale vira vale de verdade quando os vales entrarem. (B) Só por vale. | Resolve as vendas "registradas com erro" desde a 1C (PC-1/D23), que hoje não se cancelam em lugar nenhum. | F3-B11 |
| **F3-Q44** | Conferência do fechamento: tolerância e correção (PDV 35, item 7). | **★(A)** "Conferida" quando a diferença de cada forma está dentro de `pdv.tolerancia_diferenca_caixa`, senão "Divergente"; quem tem `fechamentos_caixa.conferir` pode refazer, com auditoria. **Atenção:** o padrão é R$ 0,00, e aí qualquer centavo deixa a sessão "Divergente"; se o dono preferir, informar outro valor (ex.: R$ 0,05). (B) A conferência é definitiva. | O dono confere o envelope de cada caixa pelo ERP. | F3-B9 |
| **F3-Q45** | Devolução no ERP com "dinheiro" antes da Fase 4: | **★(A)** Registrada como "devolvido em dinheiro" (informativo, sem saída de conta). (B) No ERP, só vale-troca até a Fase 4. | — | F3-B59 |
| **F3-Q46** | Orçamentos: até onde ir? | **★(A)** Orçamento no ERP com impressão/PDF pelo navegador, importado no caixa (F9 ou "ORC" + código) e criado no caixa; sem e-mail e sem link público por ora (o texto se copia para o WhatsApp à mão). (B) Também e-mail e link público para o cliente aprovar. (C) A Ice Beer não usa orçamento: só no backlog. | O atendente monta o orçamento, o cliente volta e o caixa puxa pelo código. | F3-B60..B63 (o F3-B64 só com a (B)) |
| **F3-Q47** | Pré-venda (o atendente monta a venda num computador e o caixa recebe pelo código): | **★(A)** Não agora (depende de um terminal "utilitário" na loja e de internet entre os terminais); sai do roadmap da Fase 3 e vai para o backlog. (B) Sim. | — | — |
| **F3-Q48** | Orçamento criado **no caixa sem internet**: o número do orçamento (`ORC00321`) é dado pela nuvem só quando o caixa sobe o orçamento (SYNC 9.19), então a impressão feita offline sairia sem número. | **★(A)** "Salvar como orçamento" só com internet: o caixa sobe na hora e imprime com o número; offline, a tecla avisa "requer conexão". (B) Imprimir um número provisório do caixa (loja + caixa + sequência + dígito, como o vale) e a importação aceitar os dois números. | Com (A), o cliente sempre leva um número que o outro caixa e o ERP acham. | F3-B63 |
| **F3-Q49** | **Aberta no F3-B65 (29/12/2026, D291):** publicar a R5 (PDV 0.16.0) sem o resto do F3-B63? O F3-B65 depende do F3-B60..B63, mas o F3-B63 ficou feito em parte: faltam o "Salvar como orçamento" (o critério nº 3 da PDV 24.3), os diálogos de complemento, lote, balança, variação, combo e preço na importação, soltar a reserva ao esvaziar a venda e renová-la ao recuperar a suspensa. O merge do PR-29 publica a 0.16.0 sozinho (D282). | **★(A)** Seguir: a 0.16.0 sai como está, e o resto do F3-B63 vem numa **0.16.1** (PR próprio logo depois, com o roteiro na Treino), com mais uma instalação por caixa (barata: nenhuma loja usa o Genesis, D286). (B) Segurar a R5: o merge do PR-29 espera o resto do F3-B63 entrar no próprio PR. **Respondida pelo dono em 29/12/2026: (A)** (D291). Pergunta em `docs/implantacao/roteiro-release-r5.md` › Perguntas ao dono, nº 2. | Com (A), o caixa já importa o orçamento do ERP; criar orçamento no caixa chega na 0.16.1. | F3-B65 (a publicação), o resto do F3-B63 |
| **F3-Q50** | **Ensaio entregue (29/12/2026, README da API › decisão 297; respondida pelo dono em 29/12/2026: (A)).** **Aberta no F3-B71 (29/12/2026, D292):** o ensaio do F3-B71 › Testes com o PDV compilado das tags 0.13.0 e 0.14.0 (restaurar, rodar o `db:pos-restauracao`, mudar um preço no ERP e conferir o preço no SQLite do caixa da tag) não coube no PR do bloco: o `compatibilidade.sh` roda os testes da própria tag, que não têm o cenário. A cobertura é a integração da API (o pull do cursor antigo traz o preço restaurado e depois o novo, com `versao` acima do cursor) e o caixa desta árvore. | **★(A)** O PR do F3-B71 segue, e o ensaio entra num PR próprio logo depois (antes da 0.16.1 e da primeira loja, D286); até lá, o roteiro de uma vez só confere o preço num caixa da Treino. (B) Segurar o merge até o ensaio entrar no próprio PR. (C) Ficar sem o ensaio. **Respondida pelo dono em 29/12/2026: (A)** (D292). | Com (A), o "Pronto" do F3-B71 (o preço chega ao caixa instalado) fica conferido à mão na Treino até o ensaio. | F3-B71 |
| **F3-Q51** | **Aberta no F3-B73 (29/12/2026, D294):** o orçamento salvo no caixa sai pelo template `orcamento` da nuvem? O plano do F3-B73 manda imprimir pelo template (F3-B55) e o layout simples do caixa só sem template; o template é HTML para o A4 do ERP, e o caixa não monta HTML na térmica, então o F3-B73 imprime sempre o layout simples (`LayoutOrcamento`), sem o texto e as condições que a loja configurou no ERP. | **★(A)** O layout simples no 0.16.1 e um bloco próprio depois (**F3-B76**: uma versão em texto do template na térmica). (B) Fazer a versão em texto já no PR-29b (atrasa o 0.16.1). (C) Ficar com o layout simples de vez (o template vale só no ERP). **Padrão até a confirmação do dono: (A).** | Com (A), o cliente leva o número, os itens e o total; o texto da loja chega no F3-B76. | F3-B73 (a impressão), F3-B76 |

### Padrões aplicados sem pergunta (registrar nos READMEs como "padrão até a confirmação do dono")

**Protocolo e compatibilidade**
- **Versões por onda (SYNC 17.5).** Toda ampliação de semântica de um tipo de evento existente vira uma **versão nova**, com upcaster
  da anterior e o payload original sempre gravado. Planejado:
  - `venda.finalizada` **v2** (onda da R3): baixa do complemento, regra do lote (F3-Q5), vendedor e comissão;
  - `venda.finalizada` **v3** e `vasilhame.movimentado` **v2** (onda da R4): vale como pagamento, comodato, baixa do comodato,
    crédito em vale e baixa interna. A lista anunciada passa a `[1, 2, 3]`: a v2 continua, porque o 0.14.0 só abre as telas da R3 com
    ela na lista (D242);
  - os tipos novos (`troca.registrada`, `vale.*`, `pessoa.criada_no_caixa`, `orcamento.*`) entram em v1 e são protegidos pelo T13.
- **Regras do upcaster:**
  - é **puro** (não lê o banco), para o Reprocessar dar sempre o mesmo resultado;
  - leva a `versao_origem` até o handler, e **as regras de recusa da versão de origem continuam valendo** para quem veio dela (um
    `venda.finalizada` v1 com `emprestados > 0`, que hoje vai para `erro`, não passa a ser aceito como comodato no Reprocessar);
  - a v1 de `venda.finalizada` e de `vasilhame.movimentado` **nunca sai** de `versoes_schema` dentro da janela de 12 meses (o PDV
    instalado grava sempre a v1).
- **Anúncio no fim da onda.** A versão nova só entra em `versoes_schema` no último bloco da onda (F3-B30 e F3-B53); até lá, o handler
  já a aceita, mas ela fica fora da lista. Um PDV novo diante de uma API antiga continua no v1.
- **O PDV escolhe a versão assim:** a maior versão comum **anunciada**; com `versoes_schema_nuvem` nulo (nenhum handshake depois da
  atualização), **sempre a v1**, e os recursos novos ficam indisponíveis até o primeiro handshake. `RecursoDisponivel(tipo, versao)`
  é o portão de toda tela nova da onda, **inclusive das que não mudam evento nenhum** (suspender, crachá, F6 › acréscimo), porque elas
  gravam ações novas de auditoria.
- **Auditoria com ação desconhecida.** Duas proteções juntas: (1) o PDV só grava as ações novas de auditoria quando o recurso da onda
  está disponível (item acima); (2) a API passa a gravar uma ação desconhecida **vinda do PDV** como `acao_desconhecida`, com o texto
  original (limitado) e um alerta, em vez de recusar o lote inteiro. As ações **reservadas ao servidor** (SEG-B10) continuam
  recusadas. Isso protege também as versões futuras.
- **Ordem de publicação:** a API sempre antes do PDV (SYNC 17.2). **O merge é a implantação** (D119): o vigia da VPS põe cada commit novo
  da `main` no ar sozinho, menos das 17h à meia-noite. Por isso:
  - PR com migração, índice ou ressincronização pede ao dono, no corpo, para liberar o merge **depois das 17h**: a implantação sai depois da
    meia-noite, com as lojas fechadas. **D286 (28/12/2026):** enquanto nenhuma loja usa o Genesis, o dono liberou o merge assim que
    a verificação completa e a revisão de segurança passarem, sem esperar as 17h (o vigia continua sem implantar das 17h à
    meia-noite); a regra das 17h volta quando a primeira loja usar o Genesis;
  - todo PR com mudança na nuvem traz a linha **"o que muda no ERP e no caixa instalado no dia do merge"**, com o teste de que nenhum menu,
    chave ou tipo novo fica utilizável antes da hora;
  - o release do PDV só é criado depois do "ok" da API da onda.
- **Chaves que mudam o preço ou o pagamento** (promoções, comodato, preço parcelado) têm **trava
  dura** no ERP: só ligam com **0 terminais ativos** abaixo da versão que as entende (lista do F3-B12). A **baixa interna** é uma forma de
  pagamento, e a trava é na própria forma (F3-B51, D237). O **vale como pagamento** não tem chave nem trava: aparece com a v3 anunciada e o
  "usa no PDV" da forma, e o caixa antigo já o esconde (D225). Depois de ligar, a versão mínima marcada pelo `implantar.sh pdv minima` impede
  a ativação de um caixa antigo (F3-B52c, D239). O PDV instalado só avisa
  quando está abaixo da mínima (`LoginViewModel.cs:61-73`) e não atualiza sozinho, então a "mínima" não basta: com as promoções
  ligadas e um caixa antigo, cada caixa cobraria um preço. As demais chaves só mostram o aviso "N caixas desatualizados".
- **Uma volta de cursor por release do PDV.** O custo para o caixa é a volta de cursor (migração EF), não o número de arquivos SQL na
  nuvem. Por isso o esquema da nuvem pode vir em várias migrações (0029 a 0031), mas todas as tabelas novas que descem na Fase 3
  entram numa só migração EF `FaseTres`, que volta os cursores de `catalogo`, `pessoas` e `operacao` a 0 na R3. Tabelas só locais do
  caixa (ex.: `vendas_suspensas_locais`, `pessoas_locais`) podem ter migração EF própria, sem volta de cursor.
- **Sem FK nova nas colunas que o PDV envia** (`orcamento_id`, `promocao_id`, `vale_id`, `item_orcamento_id`,
  `trocas.venda_origem_id`, `itens_troca.item_venda_origem_id`): a ordem entre terminais não é garantida e um 23503 recusaria um fato
  consumado. O handler confere e abre alerta. **Antes de anular qualquer coluna, conferir os CHECKs** de `itens_venda`, `vendas` e
  `pagamentos_venda`: o `promocao_id` desconhecido **fica com o id cru** (anular quebraria o `ck_itens_venda_promocao`) e abre
  `PROMOCAO_DESCONHECIDA`; só as colunas com FK (`lote_id`, `vendedor_id`) são anuladas, com o alerta.
- **Nenhuma coluna nova nas tabelas de movimento do PDV** (`vendas`, `itens_venda`, `pagamentos_venda`, `parcelas_venda`,
  `sessoes_caixa`…), sem exceção: elas estão em `TABELAS_MOVIMENTO_PDV` (`esquema-pdv.ts:21-35`) e qualquer mudança regenera o
  `Esquema.g.cs`. Por isso: o gelado fica **dentro** do `preco_unitario` e do `preco_tabela` (PDV 11.4) e a marca "gelado" é só local
  no caixa; a baixa interna é reconhecida pela forma (`pagamentos_venda` → `formas_pagamento.tipo_forma`), sem `vendas.baixa_interna`;
  a situação "Conferida/Divergente" do fechamento é derivada de `conferencias_caixa`, sem mexer no `ck_sessoes_caixa_status` (que
  desce ao caixa).
- **Corrida offline aplica e alerta, nunca recusa** (P6, SYNC 11.6/15.1): vale negativo, devolução acima do vendido, comodato
  negativo, orçamento convertido duas vezes, vendedor inválido, baixa interna misturada. Nunca `erro`, para não travar a fila do
  terminal nem reter o `caixa.fechado` da sessão.
- **Ações novas de auditoria** (`peso_digitado`, `preco_alterado`, `tipo_preco_alterado`, `lote_vencido_liberado`,
  `venda_suspensa`, `venda_recuperada`, `limite_valor_liberado`, `comodato_emprestado`, …) entram todas em `ACOES_AUDITORIA` no
  F3-B3, antes de qualquer PDV que as grave. Da revisão de 24/12/2026: `vale_conferencia_bloqueada` (caixa, F3-B46), e
  `vale_conferencia_recusada` e `consulta_cliente` (só do servidor, F3-B45).
- **Ações novas de liberação** (`limite_valor`, `consumo_interno`, `alterar_preco`, `tipo_preco`, `lote_vencido`, `peso_manual`,
  `comodato`, `troca_fora_prazo`, `troca_dinheiro`, `vale_avulso`) só entram como constantes: o campo `liberacoes.acao` é texto livre.
- **Consultas e reservas online** ficam dentro de `/sync/consultas/*` (precedente da decisão 182), com o token do terminal e a
  idempotência por `X-Requisicao-Id` (F3-B6); SYNC 14.4, PDV 16.11, PDV 24.1 e ERP 15.4.4 são corrigidas para essas rotas. O PDV novo
  diante de uma API antiga recebe 404 e cai no caminho offline.
- **Ordem das travas na transação:** a trava global de ordenação de versões (7300001, `fn_versao`) é pega **o mais tarde possível**
  (padrão de `fila-decisao.ts:5`), porque `vales`, `vendas_status_pdv` e `saldos_vasilhame_pessoas` descem e cada push com vale,
  troca ou comodato passa a pegá-la. Exceção: nas chamadas online (F3-B6, SYNC 20.4) a 7300001 é a **primeira** instrução
  (`travaVersao` da rota), antes da linha de `requisicoes_terminal`, cuja FK trava a linha do terminal que o push trava
  depois da 7300001.

**Preços, itens e dinheiro**
- Quantidade do complemento por unidade do item; o adicional entra no `preco_unitario` e no `preco_tabela`.
- Ordem de aplicação do preço: regra 11.3 → adicionais do complemento → gelada → promoções. Promoção não se aplica a componente de
  combo, casco, item de orçamento nem preço manual. Categoria da promoção inclui as subcategorias.
- **Gelada:** o acréscimo está **dentro** do `preco_unitario`, do `preco_tabela` e do `valor_bruto` (o `conferirSomasVenda`,
  `handlers/vendas.ts:175-181`, não teria onde somá-lo à parte); `origem_preco` mantém a origem. A nuvem não guarda a marca.
- O F8 recalcula também a embalagem (vale o menor preço, PDV 11.3.1), resolvendo a divergência com a 11.2.
- O código interno gerado pelo ERP nunca tem o formato da etiqueta de balança (a parte do PLU sempre zero), para o código exato não
  "roubar" uma etiqueta.
- Baixa do complemento pela lista **calculada no caixa** (como a ficha técnica, D17), não pelo cadastro atual da nuvem.
- **Líquido mínimo:** nenhuma regra nova da Fase 3 (promoção, acréscimo ou desconto rateado, restante da devolução, rateio da venda ERP)
  deixa abaixo de R$ 0,01 um item não cancelado que tinha líquido ≥ R$ 0,01 antes dela (a NFC-e recusa desconto ≥ valor do item). O
  "leve 3 pague 2" distribui o desconto entre as linhas sem zerar nenhuma. Uma regra só, no shared e no C#.
- **Arredondamento:** todo arredondamento novo passa por `Core/Numeros/Arredondamento.cs` (C#) e por `dec`/`decTexto` (shared); um
  teste varre o código do PDV e recusa `Math.Round`/`decimal.Round` com decimal fora desse arquivo (o padrão do .NET é o bancário).
  Vale para a etiqueta por valor, a comissão, o rateio e as promoções. Na etiqueta por valor, `valor_bruto` ≠ `preço × quantidade`, e
  nada novo (venda ERP, paridade) exige essa igualdade para `origem_preco = 'balanca'`.
- **Lote vencido** (PDV 10.8): bloqueado; liberação com `pdv.venda.vender_vencido` (supervisor) e motivo.
- **Peso digitado** (PDV 10.7): sem balança configurada (ou com falha), o peso só se digita com `pdv.venda.peso_manual` ou liberação,
  com `peso_digitado = true`, `origem_entrada = 'teclado'` e auditoria `peso_digitado`; `<qtd>*<código>` com produto pesável segue a
  mesma regra. Vale com ou sem a balança serial.
- **Comissão:** `valor_comissao` é a comissão **prevista** no momento da venda e nunca é reescrita (o item finalizado é imutável).
  "Cancelamentos e devoluções estornam" (ERP 15.4.3) fica no cálculo do relatório (Fase 5): exclui venda e item cancelados e desconta a
  parte devolvida (`valor_comissao × quantidade_devolvida ÷ quantidade`).

**Cliente, vale e troca**
- Custo da entrada `TROCA_PDV`: o `custo_unitario` de cada movimento `VENDA_PDV` do item de origem, no lote dele (como o estorno, T20),
  e não o `itens_venda.custo_unitario`, que soma os complementos e a ficha técnica (README da API › decisão 269; SYNC 15.4); sem venda de
  origem, o custo médio atual. A devolução pelo ERP (F3-B50) decide se segue a mesma regra.
- Lote da troca: o dos movimentos da venda de origem; sem origem, sem lote.
- Troca acima do vendido: `quantidade_devolvida` limitada ao vendido, alerta `TROCA_ACIMA_DO_VENDIDO`; a mercadoria que passou entra
  no estoque, sem lote, ao custo da saída (D283, padrão até a confirmação do dono).
- Devolução parcial repetida: a devolução que zera o item leva o restante (`valor_liquido − Σ devolvido`); nenhuma passa do líquido.
- **Troca × cancelamento da mesma venda:** troca sobre venda já cancelada aplica a parte financeira (vale ou dinheiro, fato consumado),
  **não** dá a entrada da quantidade que o estorno já devolveu e abre `TROCA_DE_VENDA_CANCELADA`. No sentido inverso, cancelar uma venda
  com `quantidade_devolvida > 0` estorna só o vendido menos o devolvido; o ERP bloqueia com "cancele a troca primeiro", e o caixa novo
  também não a cancela (D228). O caixa desatualizado ou sem internet que cancelar inteira aplica e abre o
  `CANCELAMENTO_DE_VENDA_COM_TROCA`, crítico (D216).
- **Saldo do comodato:** projeção comutativa (Σ dos movimentos, na ordem que chegarem), que pode ficar negativa por um tempo, com o
  alerta `VASILHAME_COMODATO_NEGATIVO`, que se fecha sozinho (D202), como o vale. O caixa mostra no mínimo 0. (Limitar a 0 na chegada daria um saldo final errado
  quando a baixa de um caixa chega antes do empréstimo de outro.)
- Vendedor inexistente, excluído ou não vendedor: gravado nulo, alerta `VENDA_VENDEDOR_INVALIDO`.
- Código do cupom de troca: `CT` + loja(2) + caixa(2) + número da venda (12 dígitos, o limite do SEG-B15) + DV Luhn, para um erro de
  digitação não achar outra venda.
- **Troca imediata** (SYNC 9.16, PDV 23.2): o vale de **todo** o crédito sobe dentro do `troca.registrada`; a venda nova paga com ele
  (`tipo_forma = vale`); o restante é o **saldo do mesmo vale**, impresso como vale-troca. **Nunca** sai `vale.emitido` na troca (a
  nuvem contaria a emissão duas vezes). `trocas.venda_nova_id` é preenchida pela nuvem ao aplicar a venda que usa o vale.
- **`vale.utilizado` só para o resgate em dinheiro** (SYNC 9.17), nunca para pagamento de venda; o pagamento baixa pelo
  `venda.finalizada` com o `pagamento_venda_id`, e o `uq_movimentos_vale_pagamento` barra a repetição.
- Cancelamento de troca: só pelo ERP (a SYNC não tem o evento do caixa), com `ESTORNO_TROCA_PDV`, bloqueado se o vale já foi usado.
- Produzido (ficha técnica) e complemento devolvidos: só o valor, sem volta dos insumos (D93, D218). O casco cobrado não entra na troca
  (D219).
- **Dia da devolução nos relatórios:** o dia operacional da troca, em linha própria; o dia da venda original não muda (D221, F3-B50A).
- Comodato e saldo de cascos no ERP: só leitura nesta fase.

**Caixa e ERP**
- As vendas suspensas contam no saldo estimado do caixa ("reservado em venda suspensa").
- **Baixa interna:** valor integral, sem desconto nem acréscimo manual (a promoção automática é aceita, D234), sem troco nem gaveta; fora dos totais de venda e dentro da Movimentação
  de estoque. A nuvem decide pela forma **do pagamento recebido** e, se vier misturada com forma comum ou com forma divergente do
  cadastro, **aplica como venda comum** com o alerta `BAIXA_INTERNA_MISTURADA` (nunca recusa). Para o Reprocessar dar sempre o mesmo
  resultado, o ERP **não deixa mudar o `tipo_forma`** de uma forma que já foi usada em alguma venda.
- Venda ERP: `data_movimento` = momento do Finalizar, `dia_operacional` pelo corte da loja (D7); número reservado no rascunho
  (rascunho excluído deixa o número sem uso, ERP 15.4.2); não cobra nem empresta casco automaticamente.
- `vendas_status_pdv` é gravada na mesma transação de qualquer mudança feita fora do terminal de origem (`registrarStatusPdv`) e desce
  pelo **caixa** da venda (`caixa_id`, imutável), não pelo terminal: assim o terminal que substituiu outro no mesmo caixa recebe o status
  das vendas antigas.
- Impressão de orçamento, venda, recibo, crachá A4 e comprovante de reforço e sangria: pela impressão do navegador, como na Fase 2 (sem
  motor de PDF na API).
- Editor de template: `@mantine/tiptap` (versão fixada no lock), HTML sanitizado no servidor por lista de tags, variáveis com escape.
- A conferência do fechamento só existe para sessão com `fechamentos_caixa`; a sessão "fechada pela nuvem" sem o fechamento mostra o
  motivo.
- **Crachá** (PDV 31.3): código de barras com o código do usuário; o PIN continua obrigatório (perder o crachá não basta).
- Fixtures sempre inventadas (repositório público, D60): CPF de teste, nomes e códigos fictícios.

**Testes (valem para todo bloco)**
- Todo bloco com migração roda a integração nos PostgreSQL **16 e 18** (OP-B1).
- Todo endpoint novo do ERP testa a permissão (403) e a **loja não permitida**.
- Todo bloco que move estoque (inclusive o cancelamento e a devolução pelo ERP e a venda ERP) termina com `recalcular-saldos`
  **idêntico** ao saldo incremental.
- Todo PR que muda `apps/api`, uma migração ou o `packages/shared`, mesmo só de nuvem, e todo bloco do PDV que muda a sincronização roda a
  matriz de compatibilidade com **o PDV mais antigo em uso** (tag compilada contra a API nova, `test/e2e-pdv`): é o job `compatibilidade`
  do `scripts/verificar-local.sh`, criado no F3-B37A (D211), e o resultado vai na tabela do corpo do PR. O PR que faz descer uma linha nova
  a acrescenta ao `servidor.ts`.

---
## O que a sessão não testa (D70) e como cobrir

**Só no Windows** (nem a sessão nem o servidor ARM da Oracle cobrem):
- instalador Inno e Velopack: instalação por usuário, aplicar a atualização, voltar à versão anterior, mutex, atalho, permissões da
  pasta `%ProgramData%`;
- Smart App Control e Authenticode;
- spooler e impressora térmica reais, gaveta;
- balança serial (porta COM);
- leitor de código de barras real com o crachá Code128 (velocidade do "teclado");
- desempenho no hardware do caixa (as metas da PDV 32.4).

**Como cobrir:**
- tudo o que é lógica fica atrás de interfaces (`IUpdateManager`, `IPortaSerial`, `IImpressora`) testadas com dublês na sessão;
- cada release (R3, R4, R5, R6 e a passagem para o Velopack, se sair) traz um **roteiro manual numerado**, que o dono roda no caixa da loja Treino ou no PC
  Windows dele, com a tabela "coberto na sessão / coberto no roteiro / não coberto" no corpo do PR;
- antes da R3, da R4 e da R5, o dono roda também o `dotnet test` do PDV no Windows dele (a CI Windows está parada pela D70), pelo
  roteiro do OP-B3;
- os números de desempenho medidos na sessão são **referência**; a medida que vale é a repetida no caixa da Treino;
- nenhum item da Definição de pronto que dependa do Windows é marcado como feito sem o roteiro **executado e registrado**.

**Servidor da Oracle** (pela F3-Q36): ver a pergunta. Resumo das ressalvas que entram nos blocos que o usam (F3-B66, F3-B70):
- a produção usa um PostgreSQL 18 num container de 512 MB na própria VPS (D161, D165): a carga roda com o mesmo limite e a mesma
  configuração, sem latência injetada; o servidor da Oracle é **opcional** (D267);
- o ARM de 2 núcleos não equivale à CPU da VPS: os números das duas máquinas são registrados e não se comparam em valor absoluto;
- as imagens Docker são montadas para arm64 no próprio servidor (o `sharp` e o `argon2` têm binários arm64); a produção é x86.

---

## PRs

Cada PR termina com a revisão de segurança do PR inteiro (D63) e o `scripts/verificar-local.sh` completo verde (D70), com a tabela no
corpo. Merge só com a liberação do dono, e o merge entra em produção sozinho (D119; Padrões › Ordem de publicação). A API do PR vai à
produção **antes** da release do PDV que a usa.

| PR | Blocos | Conteúdo | Release do PDV |
|---|---|---|---|
| **PR-17 "Base do protocolo e do esquema da Fase 3"** | F3-B1..B8 | Esquema da nuvem em 3 migrações, upcasters e versões, código do vale e do cupom de troca, idempotência online, fluxos e espelho do PDV numa só volta de cursor, spike do Velopack | código da `FaseTres` entra no PDV (sai na R3) |
| **PR-18 "ERP: conferência, cancelamento e parâmetros"** | F3-B9..B12 | Conferência do fechamento e comprovantes de reforço e sangria, núcleo de estorno, cancelar venda pelo ERP (inclusive de caixa fechado), Parâmetros-PDV, aba Vendas e trava por versão | — (o F12 lendo o status sai na R3, F3-B29) |
| **PR-19 "Caixa: atalhos, complementos e preços"** | F3-B13..B18 | Atalhos configuráveis e Nova venda, complementos (nuvem e caixa), preço digitado, alteração de preço, acréscimo, F8, gelada, parcelado | R3 |
| **PR-20 "Caixa: lote, etiqueta e peso"** | F3-B19..B22 | Critérios escritos, lote e vencidos, etiqueta de balança e peso digitado, balança serial (pela D129: Toledo P03 e as variantes, desligada por padrão) | R3 |
| **PR-21 "Caixa: balcão" + release R3** | F3-B23..B30 | Suspender, limites, painel com estoque e foto, logotipo no cupom, consulta e tabela de preços, crachá, vendedor, F12 com o status da nuvem; anúncio da v2; **PDV 0.14.0 pelo instalador atual** | **R3 = 0.14.0** |
| **PR-22 "Atualização automática" + passagem** | F3-B31..B33 | Canal por terminal e carência, atualizador com manifesto assinado, empacotamento e a passagem do Inno para o Velopack (condicional à F3-Q33 = A); **sai do caminho das releases**: entra quando o roteiro do Windows for rodado | a versão seguinte à que estiver nas lojas (só a passagem) |
| **PR-23 "Promoções"** | F3-B34..B36 | Cadastro no ERP, motor puro no PDV, promoções na venda, no pagamento, no cupom e na consulta de preço | R4 |
| **PR-24 "Cliente no caixa e comodato"** | F3-B37A, F3-B37..B40 | Matriz de compatibilidade no portão local, `pessoa.criada_no_caixa` com mescla, cadastro rápido, comodato na nuvem e no caixa | R4 (tem migração: merge depois das 17h) |
| **PR-25 "Vales e trocas: nuvem"** | F3-B41..B45 | `vale.*` e saldo, vale como pagamento e estorno, `troca.registrada` (origem conhecida; origem desconhecida e venda cancelada), consultas e reservas online | — (API primeiro; tem migração: merge depois das 17h) |
| **PR-26 "Vales e trocas: caixa e ERP"** | F3-B46..B50, F3-B50A | Vale como pagamento, Ctrl+T, operações avulsas de vale, impressões e crédito do casco, tela de Vales e alertas, trocas nos relatórios de venda | R4 |
| **"Banco restaurado"** (PR próprio e pequeno, antes da R4) | F3-B71 | `db:pos-restauracao` e o caixa que se recupera (seção do PR-30) | R4 (a parte do caixa) |
| **PR-27 "Baixa interna" + release R4** | F3-B51, B52, B52b, B52c, B53 | Baixa interna na nuvem e no caixa e fora das vendas no ERP, versão mínima e volta de uma migração que falha, anúncio da v3; **PDV 0.15.0** | **R4 = 0.15.0** |
| **PR-28 "Venda no ERP e devolução"** | F3-B54..B59 | Cálculo decimal no shared, templates, rascunho, finalizar, telas, devolução no ERP | — (tem migração: merge depois das 17h) |
| **PR-29 "Orçamentos" + release R5** | F3-B60..B63, F3-B65 | Orçamentos na nuvem, no ERP, conversão, F9 no caixa (envio por e-mail e link público fora, D116: o F3-B64 não entra); **PDV 0.16.0** | **R5 = 0.16.0** |
| **PR-30 "Escala, ressincronização e fechamento"** | F3-B66..B70 | Catálogos grandes e longo offline (com a meta de 150 ms), ressincronização pela migração e em sombra (**PDV 0.17.0**), treinamento e lista do que ligar, teste com dois caixas e fechamento da fase | R6 = 0.17.0 (merge depois das 17h) |

**Por que esta ordem:**
- O PR-17 tira do caminho tudo o que mexe em protocolo e em esquema, para que os PRs seguintes sejam funcionais e o caixa instalado
  continue sincronizando o tempo todo. O esquema vem **antes** dos blocos que o usam (a idempotência do F3-B6 precisa da tabela
  `requisicoes_terminal` do F3-B1).
- O PR-18 entrega cedo o que o dono espera desde a 1C (cancelar venda de caixa fechado, PC-1/D23) e não depende do caixa novo.
- O PR-19 começa pelos atalhos configuráveis: todas as teclas novas da fase passam por eles.
- A R3 saiu pelo **instalador atual** (o Inno, montado pelo OP-B3), e a R4, a R5 e a R6 seguem por ele. A passagem para o Velopack
  (PR-22) é uma versão **sem nenhuma mudança de venda**, feita caixa por caixa, para um problema de instalação não se confundir com um
  defeito de venda. Ela entra quando o dono rodar o roteiro do Windows, com o número seguinte ao que estiver nas lojas (D268): nenhuma
  release a espera. O que não podia esperar (versão mínima e volta de uma migração que falha) saiu do PR-22 para o F3-B52c.
- O F3-B71 (banco restaurado) sai num PR próprio antes da R4: daí em diante a nuvem guarda vales, vendas e devoluções que o caixa não
  reenvia, e a cópia do banco fora da VPS (BV-B5) também é pré-requisito dela.
- Vales e trocas na nuvem (PR-25) entram antes do caixa (PR-26), e a v3 só é anunciada no fim da onda (F3-B53).
- A venda no ERP (PR-28) vem depois dos vales, porque a devolução no ERP emite vale; os orçamentos (PR-29) dependem do rascunho da
  venda ERP para a conversão.

---

## Blocos

### PR-17 – Base do protocolo e do esquema da Fase 3

**Antes do primeiro bloco:** o dono confere no ERP › Terminais a versão de cada caixa ativo (ver o cabeçalho) e a lista vai para o
corpo do PR-17.

#### F3-B1 – Esquema da nuvem 1: vales, trocas, reservas e requisições (MD 3.13, 3.11.3; SYNC 20.4)
- **Tamanho:** M · **Rigor:** completo (migração, dinheiro)
- **Objetivo:** as tabelas do dinheiro que muda de mão (vale e troca) e o registro das requisições online, com os checks da MD.
- **Entregas:**
  - **tabelas:** `trocas` (`seq_codigo_trocas`), `itens_troca`, `vales` (`ck_vales_codigo ~ '^VC[0-9]{12}$'`, `uq_vales_codigo`,
    saldo sem `CHECK >= 0`; `conferencia_hash` anulável pela F3-Q25), `movimentos_vale` (`uq_movimentos_vale_pagamento`,
    `ck_movimentos_vale_valor <> 0`), `reservas_vale` (`uq_reservas_vale_pagamento`), `requisicoes_terminal (terminal_id,
    requisicao_id, endpoint, status_http, resposta jsonb, criada_em, concluida_em)` com pk `(terminal_id, requisicao_id)`;
  - **triggers:** `fn_versao` em `vales` (desce) e `fn_versao_local` nas que só sobem; imutabilidade de `trocas`, `itens_troca` e
    `movimentos_vale` que **deixa livres** `versao`, `atualizado_em` e, em `trocas`, `venda_nova_id` (preenchida depois pelo handler
    da venda, SYNC 9.16), `status` e as colunas de cancelamento;
  - **trigger novo em `itens_venda`:** com a venda finalizada ou cancelada (consulta ao pai), só mudam `quantidade_devolvida`,
    `versao` e `atualizado_em` (e as colunas de custo, **se** algum código as atualizar: hoje nenhum `update(itensVenda)` em `src`;
    o bloco confere com grep e com o `recalcular-saldos` e a compensação do Definir); com a venda em estado aberto (rascunho do ERP,
    F3-B56), inclusão, alteração e exclusão continuam livres;
  - **seed por SQL** para as empresas existentes (padrão das decisões 78/196): `ESTORNO_VASILHAME_EMPRESTADO` e `ESTORNO_BAIXA_INTERNA`;
    a numeração `vale` do caixa 0 (dono `nuvem`) em `garantirNumeracoesLoja` e a carga nas lojas existentes;
  - **diagnóstico antes da implantação** (não dentro da migração): um comando só de leitura no `preparar` do OP-B2 conta
    `pagamentos_venda.vale_id`, `vendas.orcamento_id` e `itens_venda.promocao_id` preenchidos em cada banco de empresa (deve dar zero;
    o resultado sai só na tela da VPS). Uma `raise` dentro da migração deixaria um banco de empresa migrado e outro não.
- **Arquivos:** `apps/api/src/database/empresa/schema/{vendas,caixa}.ts`, `schema/trocas-vales.ts` (novo),
  `apps/api/drizzle/empresa/0029_fase3_vales_trocas.sql` com snapshot e journal (drizzle-kit), `apps/api/src/database/seed/dados/tabelas-md.ts`,
  `apps/api/src/lojas/numeracoes.ts`, `infra/producao/` (diagnóstico do `preparar`).
- **Migrações:** empresa `0029` (provisória).
- **Testes:** `test:sync-triggers` (`fn_versao` + `ix_vales_versao`); integração do esquema (checks, imutabilidade com as colunas
  livres, `ck_vales_codigo`, o trigger de `itens_venda` com venda finalizada e com rascunho); a migração aplicada numa base com vendas
  das Fases 1 e 2 sem tocar nos dados; PostgreSQL 16 e 18.
- **Pronto:** migração aplicada numa empresa de teste com dados das Fases 1 e 2; nenhum dado existente muda.
- **Depende de:** PR-16 (OP-B1) juntado.

#### F3-B2 – Esquema da nuvem 2: promoções, orçamentos, status, conferência e templates (MD 3.6.11, 3.11.1, 3.11.9, 3.12.4, 3.1.3)
- **Tamanho:** M · **Rigor:** completo (migração)
- **Entregas:**
  - **tabelas:** `promocoes`, `promocoes_itens`, `orcamentos` (`seq_codigo_orcamentos`, `valido_ate` gerada,
    `reservado_terminal_id`/`reservado_ate`), `itens_orcamento`, `vendas_status_pdv` (`caixa_id` e `terminal_id` imutáveis,
    `ix_vendas_status_pdv_caixa_id_versao`), `conferencias_caixa` (`uq_conferencias_caixa_fechamento`), `conferencias_caixa_formas`;
  - **triggers:** `fn_versao` nas que descem (`promocoes`, `promocoes_itens`, `orcamentos`, `itens_orcamento`, `vendas_status_pdv`);
    exclusão física proibida em `promocoes` (padrão da 0028); filtro imutável de `orcamentos.loja_id` e `vendas_status_pdv.caixa_id`
    (MD 6.4 regra 2);
  - **comodato comutativo:** tira o `ck_saldos_vasilhame_pessoas_quantidade` (o saldo pode ficar negativo por um tempo, Padrões). Se o
    gerador do `Esquema.g.cs` levar o CHECK ao espelho, a mudança entra na `FaseTres` (F3-B7);
  - **índice** `uq_templates_documentos_padrao` (`nulls not distinct (tipo, loja_id) where padrao and excluido_em is null`)
    [**feito no F3-B2:** o índice já existia desde a 0002, então não houve o que desmarcar; o teste confere a definição e o
    efeito, decisão 221], **depois**
    de desmarcar os "padrão" duplicados do mesmo tipo e loja (fica o mais antigo), com uma linha de auditoria por desmarcação.
- **Arquivos:** `schema/produtos.ts`, `schema/orcamentos.ts` (novo), `schema/vendas.ts`, `schema/caixa.ts`, `schema/pessoas.ts`,
  `apps/api/drizzle/empresa/0030_fase3_promocoes_orcamentos.sql` (drizzle-kit).
- **Migrações:** empresa `0030` (provisória).
- **Testes:** `test:sync-triggers`; integração do esquema (checks, filtro imutável, comodato negativo aceito); **a migração sobre uma base
  com dois templates "padrão" do mesmo tipo e loja** (sobra um, com a auditoria); PostgreSQL 16 e 18.
- **Pronto:** migração aplicada numa empresa de teste com dados das Fases 1 e 2.
- **Depende de:** F3-B1.

#### F3-B3 – Permissões, perfis, chaves e ações de auditoria da fase (shared)
- **Tamanho:** P/M · **Rigor:** completo (permissões)
- **Entregas:**
  - `promocoes.ver/criar/editar/excluir` e `pdv.vasilhame.comodato` no catálogo e nos perfis padrão (sem ampliar o acesso de ninguém);
    o menu de Promoções passa de `produtos.ver` para `promocoes.ver`;
  - **migração de dados:** quem hoje tem `produtos.editar` num **perfil personalizado** ganha `promocoes.ver/criar/editar` (senão perde
    o menu que já via), com auditoria;
  - a chave nova `pdv.vasilhame_comodato_max_por_cliente` e, pela F3-Q25, `pdv.vale_exige_conferencia` (a
    `pdv.limite_padrao_cliente_pdv` **já existe**, `configuracoes.ts:199`); todas as `ACOES_AUDITORIA` e as constantes de liberação da
    fase; `COLUNAS_FORA_DO_PAYLOAD` das tabelas novas;
  - **matriz perfis × permissões novas:** confere que os perfis de sistema que liberam (Supervisor de caixa, Encarregado,
    Administrador) recebem as `pdv.*` novas que a especificação dá ao supervisor, e que `pdv.troca.devolver_dinheiro` fica com o
    Administrador e o Encarregado (F3-Q20).
- **Arquivos:** `packages/shared/src/{permissoes,perfis-padrao,configuracoes,enums}.ts`, `apps/erp-web/src/menu.ts`,
  `apps/api/drizzle/empresa/0031_fase3_permissoes.sql`.
- **Migrações:** empresa `0031` (só dados; provisória).
- **Testes:** perfis padrão; a migração de dados num perfil personalizado com e sem `produtos.editar`; vitest do menu.
- **Pronto:** nenhuma permissão ampliada além da regra acima; o menu de Promoções aparece para quem já editava produtos.
- **Depende de:** F3-B2.
- [**Feito no F3-B3** (README da API › decisão 222): a regra da migração vale para **todo** perfil com `produtos.editar`
  (o de sistema também, com a auditoria) e para os ajustes por usuário (concedida e negada, senão o usuário com
  `produtos.editar` negada passaria a criar promoções); o perfil de sistema que a empresa tirou de produtos fica com a
  linha de promoções já excluída, que o seed respeita. O Estoquista ganha ver/criar/editar pela mesma regra; como ele
  não tem `produtos.alterar_preco`, o F3-B34 tem de aplicar às promoções a trava de preço do cadastro do produto
  (`geral.altera_preco_produto_erp` = Não, `trava-preco.ts`; ver as entregas do F3-B34). Comodato
  no Operador (a D84 é "até o limite, sem o supervisor"; "só o supervisor" seria a opção D) e, por ele, no Supervisor e
  no Encarregado. `pdv.pagamento.consumo_interno` no Supervisor (✔ na PDV 31.2 e D102). As ações de auditoria entram
  em `ACOES_AUDITORIA_FASE3`, espalhada em `ACOES_AUDITORIA`; o `CatalogosNuvem` do PDV continua sem elas até o
  F3-B4. Constantes de liberação em `ACOES_LIBERACAO_FASE3`. A `acao_desconhecida` fica para o F3-B4.]

#### F3-B4 – Upcasters, versões por tipo e a auditoria desconhecida (SYNC 17.5)
- **Tamanho:** M · **Rigor:** completo (protocolo)
- **Objetivo:** a API aceita várias versões de payload por tipo, com o upcast em toda aplicação e no Reprocessar, sem mudar nenhum tipo
  ainda; o PDV escolhe a versão com segurança.
- **Entregas:**
  - `HandlerEvento` ganha `versoes` com `upcast` encadeado (vN → vN+1 → atual), **puro**, levando a `versao_origem` ao handler (as
    regras de recusa da versão de origem continuam valendo);
  - `eventos_recebidos.payload` continua o original; versão acima da maior conhecida continua `SCHEMA_DESCONHECIDO` (transitório);
  - o reaplicar da fila de decisão usa o mesmo caminho;
  - `versoesSchemaAceitas()` passa a listar **só as versões anunciadas** (formato `Record<string, number[]>` mantido,
    `eventos.ts:156`); a versão aceita pelo handler e ainda não anunciada fica fora da lista; a v1 nunca sai;
  - **auditoria:** ação desconhecida vinda do PDV gravada como `acao_desconhecida` com o texto original (até 64 caracteres) e um
    alerta; as reservadas ao servidor continuam recusadas;
  - no PDV, o `GravadorOutbox` grava a maior versão comum anunciada; com `VersoesSchemaNuvem` nulo, a v1;
    `RecursoDisponivel(tipo, versao)` passa a ser o portão das telas novas e das ações novas de auditoria.
- **Arquivos:** `apps/api/src/sync/aplicacao.ts`, `sync/handlers/comum.ts`, `sync/eventos.ts`, `terminais/fila-decisao.ts`,
  `packages/shared/src/sync/eventos.ts` (`CONTRATOS_EVENTOS[...].versoes`), `apps/pdv/src/GenesisPDV.Data/Outbox/GravadorOutbox.cs`.
- **Migrações:** nenhuma; `versoes_schema` não muda neste bloco.
- **Testes:**
  - unitário com um tipo de teste v1/v2 injetado: v1 aplica pelo upcast, v3 é transitório, a v2 não anunciada fica fora da lista;
  - integração: evento v1 em `erro` por bug do upcaster, upcaster corrigido e Reprocessar resolvem; um v1 recusado pela regra da v1
    continua recusado depois do upcast;
  - `versoesSchemaAceitas()` contém sempre a v1 de `venda.finalizada` e de `vasilhame.movimentado`;
  - lote de auditoria com uma ação desconhecida: aplicado, com a linha `acao_desconhecida` e o alerta; com uma ação reservada ao
    servidor: recusado como hoje;
  - `contratos-eventos.spec.ts`: toda fixture vN passa no upcast até a atual;
  - Sync.Tests do PDV: grava a maior versão comum; com o `VersoesSchemaNuvem` nulo, grava a v1 e o recurso fica indisponível.
- **Pronto:** um tipo com duas versões aplica as duas, o payload gravado é o original e o PDV escolhe a versão certa. Decisão 215 no
  README da API e 93 no do PDV.
- **Depende de:** F3-B3 (as ações de auditoria no catálogo).
- [**Feito no F3-B4** (README da API › decisão 223, do PDV › 96 e do ERP › 87): o `CatalogoHandlers` continua tipo → versão →
  handler; o handler ganha `versoes` (schema do contrato + `upcast` para a seguinte) e `anunciada`. A falha da conversão
  (schema da versão, payload convertido inválido ou exceção do upcaster) é `PAYLOAD_INVALIDO`, nunca `ERRO_INTERNO`; o
  Reprocessar recebe o catálogo pela `FilaDecisao`. A `acao_desconhecida` leva o texto original na frente da descrição, é
  reservada ao servidor e abre o `AUDITORIA_ACAO_DESCONHECIDA` (aviso, um por terminal e ação, com o "Ciente" no detalhe do
  terminal); o lote aceita a `acao` até 64 caracteres. No PDV, `VersaoParaGravar`, `RecursoDisponivel` e as ações da fase pelo
  recurso da onda (`CatalogosNuvem.AcoesAuditoriaFase3`: a R3 pelo `venda.finalizada` v2, o comodato pelo
  `vasilhame.movimentado` v2); nenhuma fábrica de evento muda ainda (todas na v1). Versão do PDV mais antiga em uso tratada
  como 0.10.0 até a lista do dono, que vai no corpo do PR-17.]

#### F3-B5 – Código do vale e do cupom de troca, e a janela do protocolo (SYNC 13.4, 17.2)
- **Tamanho:** P/M · **Rigor:** completo (dinheiro e protocolo)
- **Objetivo:** a regra dos códigos `VC…` e `CT…` num ponto só, com vetores para o C#.
- **Entregas:**
  - `packages/shared/src/vales.ts`: `montarCodigoVale(lojaCodigo, numeroCaixa, sequencial)`, `conferirCodigoVale`, Luhn sobre os 11
    dígitos, caixa `00` para o ERP, limites de loja (1–99), caixa (0–99) e `VALE_NUMERO_MAXIMO`; `montarCupomTroca`/`conferirCupomTroca`
    (`CT` + loja + caixa + número com 12 dígitos + DV Luhn); o código de conferência do vale (F3-Q25: 4 dígitos aleatórios e o
    resumo com sal);
  - vetores `packages/shared/testes/sync/vale.codigo.vetores.json`, lidos também por um teste xUnit do PDV;
  - política da janela de protocolo (atual e anterior por 12 meses; push até 18) documentada e testada com `X-Genesis-Protocolo: 0`.
- **Arquivos:** `packages/shared/src/vales.ts` (novo), `apps/api/src/sync/terminal.ts`, `apps/pdv/tests/GenesisPDV.Core.Tests` (vetores).
- **Migrações:** nenhuma.
- **Testes:** os vetores (exemplo da SYNC: loja 1, caixa 2, sequencial 8 → `VC010200000080`; DV errado recusado; caixa 100 recusado;
  `CT` com um dígito trocado recusado).
- **Pronto:** vetores verdes na API e no PDV. (O `atualizar_ate` do heartbeat fica todo no F3-B31.)
- **Depende de:** —.
- [**Feito no F3-B5** (README da API › decisão 224, do PDV › 97): o resumo da conferência é
  `pbkdf2-sha256$<iterações>$<sal>$<resumo>` (PBKDF2-HMAC-SHA-256 sobre `<código do vale>:<4 dígitos>`, sal de 16 bytes,
  100.000 iterações; a conferência aceita de 10.000 a 1.000.000), pela Web Crypto no shared e pela BCL no Core
  (`GenesisPDV.Core/Vales/CodigoVale.cs`); o F3-B41 usa o formato (a MD 3.13.2 já aponta para ele). A leitura do código
  tira os espaços e aceita o prefixo minúsculo, e confere o DV antes dos limites (motivos `FORMATO`, `DIGITO_VERIFICADOR`,
  `LOJA`, `NUMERO`). A janela do protocolo é `JANELA_PROTOCOLO` (o atual e a data em que cada anterior deixou de sê-lo) com
  `protocoloAceito`/`protocoloMinimo`; o `X-Genesis-Protocolo: 0` passa de 400 a 426, o ausente continua 400. Versão do
  PDV mais antiga em uso tratada como 0.10.0 até a lista do dono, que vai no corpo do PR-17 (todas mandam o protocolo 1).]

#### F3-B6 – Idempotência das requisições online (SYNC 20.4)
- **Tamanho:** M · **Rigor:** completo (protocolo, concorrência)
- **Objetivo:** um canal online que altera estado e pode ser repetido sem efeito duplo, base das reservas de vale e de orçamento.
- **Entregas:**
  - helper da API para os endpoints que alteram estado: insere em `requisicoes_terminal` **no começo da mesma transação do efeito**
    (`on conflict` esperando a linha da outra transação), executa o efeito e grava a resposta **no mesmo commit**; a repetição devolve
    a resposta gravada; de outro terminal, isolada; retenção de 24 h limpa pela tarefa por minuto;
  - PDV (`GenesisPDV.Sync/Cliente`): repetir com o mesmo id depois de um timeout.
- **Arquivos:** `apps/api/src/sync/consultas.ts` (ou `sync/online/`), `sync/sync.controller.ts`, `sync/terminal.ts`,
  `packages/shared/src/sync/contratos.ts`, `apps/pdv/src/GenesisPDV.Sync/Cliente/`.
- **Migrações:** nenhuma (a tabela é do F3-B1).
- **Testes:** integração com um endpoint de teste chamado duas vezes com o mesmo `X-Requisicao-Id` **em sequência e ao mesmo tempo**
  (um efeito, a mesma resposta), de outro terminal e depois da expiração; Sync.Tests da repetição depois de um timeout.
- **Pronto:** o mecanismo pronto e documentado na SYNC 20.4 e no README da API.
- **Depende de:** F3-B1.
- [**Feito no F3-B6** (README da API › decisão 225, do PDV › 98): `sync/online/idempotencia.ts` (`IdempotenciaOnline`),
  `sync/atendimento.ts` (`atenderOnline`, endpoint `online` com o hardware) e a tarefa por minuto
  `sync/online/manutencao-online.ts` (fila `genesis-manutencao-online`, onde a expiração das reservas do F3-B45 entra).
  Códigos novos `409 REQUISICAO_EM_ANDAMENTO` (a espera de 10 s pela original vencida, `Retry-After: 1`) e
  `422 REQUISICAO_DIVERGENTE` (o mesmo id com outra rota ou outro pedido). Só o sucesso fica gravado; a primeira resposta
  e as repetições saem do mesmo `jsonb`. No PDV, `ChamadaOnline.AlterarComRepeticaoAsync` (3 tentativas com o mesmo id).
  O limite de 120/min por terminal (SYNC 20.3) entra com as rotas do F3-B45. Versão do PDV mais antiga em uso tratada
  como 0.10.0 até a lista do dono, que vai no corpo do PR-17 (nada muda para o instalado).]

#### F3-B7 – Fluxos de pull da Fase 3 e o espelho do PDV numa só volta de cursor (SYNC 6.1, 16.3, 17.4)
- **Tamanho:** M/G · **Rigor:** completo (sincronização)
- **Objetivo:** o caixa novo recebe promoções, vales, orçamentos e o estado das suas vendas alteradas fora dele; o PDV instalado
  continua sincronizando sem perceber.
- **Entregas:**
  - `REGISTRO_FLUXOS`: `catalogo` + `promocoes`/`promocoes_itens` (todas as linhas); `pessoas` + `vales` (filtro da F3-Q19);
    `operacao` + `orcamentos` (`loja_id = X`), `itens_orcamento` (pelo pai) e `vendas_status_pdv` (`caixa_id = C and atualizado_em >
    now() − 90 dias`, pelo **caixa** do terminal, para o terminal substituto receber o status das vendas antigas);
  - **purga local no PDV** pelo mesmo critério dos filtros por tempo (vale vencido ou zerado há mais de 90 dias; status com mais de 90
    dias), no padrão da purga do SEG-B13: uma linha que sai da janela pelo relógio não ganha versão nova e nunca "desceria" a saída;
  - corrigir `TEMPLATES_PDV` (`recibo_venda`, `orcamento_*` descem; `recibo_receber` conforme a MD 3.1.3);
  - `Esquema.g.cs` regenerado; entidades do PDV; migração EF **`FaseTres`** que volta os cursores de `catalogo`, `pessoas` e
    `operacao` a 0 (o restante do estado preservado). Na R3, a volta de cursor é só essa; a publicação de `ressincronizar_fluxo` por
    migração da nuvem começa no F3-B67.
- **Arquivos:** `apps/api/src/sync/fluxos.ts`, `apps/api/src/database/esquema-pdv.ts`, `apps/pdv/src/GenesisPDV.Data/{Esquema.g.cs,
  PdvDbContext.cs,Entidades/*,Migrations/*,Manutencao/*}`, `apps/api/test/e2e-pdv/`.
- **Migrações:** EF `FaseTres` no PDV; nenhuma na nuvem.
- **Testes:**
  - integração: o orçamento da loja 2 não desce ao terminal da loja 1; a linha de status de 91 dias não desce; o teto avança com o
    fluxo vazio; o **terminal substituto** do mesmo caixa recebe o status das vendas do terminal antigo;
  - `pnpm --filter api verificar:esquema-pdv`; `EsquemaNuvemTests`; `AplicadorPullTests` com as tabelas novas;
  - `MigracaoFaseTresTests`: só os três cursores voltam, sobre um banco do PDV mais antigo em uso, com dados;
  - Data.Tests da purga local (vale zerado há 91 dias some; o de 89 fica; o vale criado localmente e ainda não confirmado nunca some);
  - **compatibilidade:** o PDV compilado da tag do mais antigo em uso (e do `pdv-v0.13.0`) puxa da API nova, ignora as tabelas e o
    cursor avança (`test/e2e-pdv`).
- **Pronto:** o PDV novo recebe as linhas no SQLite; o PDV instalado continua sincronizando e vendendo.
- **Depende de:** F3-B2.
- [**Feito no F3-B7** (README da API › decisão 226, do PDV › 99): a `FaseTres` volta **quatro** cursores — o
  `configuracao` também, porque a correção do `TEMPLATES_PDV` passa a descer `recibo_venda` e `orcamento_*`, cujas linhas
  do seed são antigas — e apaga as cópias locais do `recibo_receber`, que saiu do filtro (MD 3.1.3). A janela dos vales
  (D90) é "mudou nos últimos 90 dias **ou** ainda utilizável (ativo, com saldo, vencido há no máximo 90 dias)", e a purga
  local é o complemento exato, que também segura o vale de venda ou evento local em curso. A `valido_ate` do orçamento
  desce como gerada e o SQLite a calcula. O e2e do PDV não tem o status de venda (precisa de uma venda de terminal): fica
  na integração. A matriz com o PDV das tags é o `apps/api/test/e2e-pdv/compatibilidade.sh` (local); a lista de versões
  do dono vai no corpo do PR-17.]

#### F3-B8 – Spike do Velopack sem o Actions
- **Tamanho:** M · **Rigor:** enxuto (documentação e protótipo descartável), com critérios de "segue / não segue"
- **Objetivo:** responder com teste o que o PR-22 precisa. O Velopack confere o sha do feed, mas **não** tem assinatura própria nem volta
  automática depois de uma migração que falhou, e as duas coisas são da Definição de pronto.
- **Critérios (todos precisam passar para o PR-22 começar):**
  - (a) `vpk` empacotando para Windows a partir do Linux, com a versão fixada;
  - (b) manifesto assinado (Ed25519) com o sha256 dos pacotes completo e delta, conferido pelo app **antes** de aplicar;
  - (c) volta local ao pacote anterior guardado em cache, disparada **só** pelo próprio app depois de uma falha de migração, nunca
    por ordem remota, com uma "versão mínima permitida" dentro do manifesto assinado (contra o ataque de voltar a uma versão velha);
  - (d) convivência com o Inno (mutex `Global\GenesisPDV.Instancia`, atalho de inicialização) e os dados no `%ProgramData%\GenesisPDV`.
  - (b) e (c) **comprovados num Windows** pelo roteiro do dono; sem isso, o PR-22 não começa e a F3-Q33 volta ao dono.
- **Arquivos:** README do PDV (decisão nova) e `docs/planos/operacao-sem-actions-plano.md` (OP-B3 ampliado). Nenhum código de produção.
- **Migrações:** nenhuma.
- **Testes:** um pacote de teste gerado na sessão; o roteiro do Windows com o resultado de (b) e (c) registrado.
- **Pronto:** decisão registrada, com o desenho do F3-B32/B33 confirmado ou ajustado.
- **Depende de:** —.
- [**Feito no F3-B8** (README do PDV › decisão 100; `operacao-sem-actions-plano.md` › OP-B3 ampliado): protótipo
  descartável em `apps/pdv/instalador/velopack-spike/` (fora do `GenesisPDV.slnx`; sai no F3-B33). (a) **comprovado na
  sessão** com o vpk 1.2.161 fixo, sem Wine (só o `zstd`). (b) o manifesto é assinado no formato SSHSIG do
  `ssh-keygen -Y sign` (Ed25519, o OpenSSH que já vem no Windows: o dono não instala nada), conferido por um
  `IUpdateSource` na frente do `UpdateManager` antes de qualquer download, com o piso da mínima permitida que só sobe.
  (c) a volta pelo pacote guardado na pasta própria, com o banco restaurado e a versão que falhou recusada localmente;
  a volta fica "em andamento" (a pendente e o backup mantidos) até a versão anterior abrir, e se repete sem migrar se a
  que falhou abrir de novo; a mínima permitida do manifesto nunca é a versão publicada (regra do F3-B31).
  (d) instalação por usuário, sem administrador, o mutex do app visto entre as duas instalações e os dados em
  `%ProgramData%` intocados. **Ensaio no Wine verde** (`ensaiar-no-wine.sh --com-inno`, com o 0.13.0 do Inno instalado).
  Achados que ajustam o F3-B32: o completo remontado pelos deltas tem outro sha256 (os mesmos arquivos em outro zip),
  então o manifesto leva o sha256 de cada arquivo de dentro do completo; o Velopack apaga o pacote instalado quando um
  download é recusado e aplica sozinho na abertura o mais novo da pasta, e o `UpdateExe.Apply` aplica o mais novo quando
  o pacote pedido não está na pasta. **Pendente:** o `ROTEIRO-WINDOWS.txt` no Windows do dono (o pacote
  `velopack-spike-roteiro.zip` gerado pelo `gerar-pacotes-teste.sh`), que decide se o PR-22 começa; a lista de versões
  dos caixas do dono vai no corpo do PR-17 (até lá, o mais antigo em uso é tratado como 0.10.0; nada muda para ele
  neste bloco).]

### PR-18 – ERP: conferência, cancelamento e parâmetros

#### F3-B9 – Conferência gerencial do fechamento e comprovantes de reforço e sangria (ERP 14.9, 15.2, 15.3; MD 3.12.4)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Objetivo:** o dono confere cada fechamento por forma de pagamento e a sessão aparece como Conferida ou Divergente; reforço e sangria
  ganham o comprovante impresso.
- **Entregas:**
  - shared: `conferirSessaoSchema` (valor por forma em texto decimal, observação até 2.000), `situacaoConferencia()` com a tolerância
    (F3-Q44) e `SITUACOES_SESSAO_CAIXA` com `conferida` e `divergente` **derivadas** de `conferencias_caixa` (sem mudar o
    `ck_sessoes_caixa_status`, que desce ao caixa);
  - `POST /sessoes-caixa/:id/conferir` (`fechamentos_caixa.conferir`): só sessão com fechamento; trava com `for update`;
    `diferenca = conferido − calculado` em decimal; aviso quando há eventos pendentes ou retidos da sessão, ou quando o calculado
    da nuvem difere do enviado; refazer com auditoria legível;
  - listagem com as 4 situações e o filtro "Somente com diferença" sobre o conferido;
  - ERP: bloco "Conferência" em `FechamentosCaixa.tsx`, com o informado pré-preenchido, a diferença ao vivo e o selo;
  - "Imprimir comprovante" de reforço e sangria (2 vias, com a assinatura de quem retira), layout fixo pela impressão do navegador (não
    há tipo de template para eles em `TIPOS_TEMPLATE`).
- **Arquivos:** `apps/api/src/vendas/sessoes-caixa.controller.ts`, `packages/shared/src/vendas.ts`,
  `apps/erp-web/src/paginas/vendas/{FechamentosCaixa,Reforcos,Sangrias}.tsx`. Sem PDV.
- **Migrações:** nenhuma (as tabelas são do F3-B2).
- **Testes:** vitest da situação (dentro e fora da tolerância, forma sem venda); integração (conferir, refazer, 403, sessão aberta 422,
  duas conferências ao mesmo tempo, loja não permitida); vitest das telas e do comprovante.
- **Pronto:** sessão fechada aparece Conferida ou Divergente; nada do que veio do caixa muda; `conta_financeira_id` nulo até a Fase 4.
- **Depende de:** F3-B2.
- **[Feito (F3-B9):** como descrito, com dois ajustes registrados no README da API › decisão 227: as telas de reforço e de
  sangria são uma só, `paginas/vendas/MovimentosCaixa.tsx` (não há `Reforcos.tsx` nem `Sangrias.tsx`), e o comprovante
  ganhou `GET /movimentos-caixa/:id/comprovante` (`movimentos_caixa.imprimir`, com a empresa e a loja, sem exigir
  `empresa.ver`), para a permissão de imprimir ser conferida na API; "Somente com diferença" olha cada forma, além do
  total. README do ERP › decisões 88 e 89.]

#### F3-B10 – Núcleo de estorno e `registrarStatusPdv`, sem mudar comportamento (SYNC 10.4, 16.3)
- **Tamanho:** M · **Rigor:** completo (estorna documento, estoque)
- **Objetivo:** separar o que o cancelamento pelo ERP vai reusar, provando que o caixa continua igual.
- **Entregas:**
  - extrair de `handlers/cancelamento.ts` o núcleo comum de estorno (`ESTORNO_DO_MOVIMENTO`, `tiposEstornados`, vazios pela
    `pdv.cancelamento_devolve_vazios`, `compensarDefinir`) para `apps/api/src/vendas/estorno-venda.ts`, usado pelo handler;
  - o núcleo já recebe a quantidade a estornar por item (vendido − devolvido), mesmo que hoje o devolvido seja sempre 0;
  - `registrarStatusPdv(tx, vendaId, origem)` em `apps/api/src/sync/status-pdv.ts`: grava só quando a origem não é o terminal da venda.
- **Arquivos:** `sync/handlers/cancelamento.ts`, `apps/api/src/vendas/estorno-venda.ts` (novo), `sync/status-pdv.ts` (novo).
- **Migrações:** nenhuma.
- **Testes:** `movimentos.spec` e a integração do cancelamento **sem mudança**; `recalcular-saldos` idêntico; unitário do
  `registrarStatusPdv`.
- **Pronto:** extração sem diferença de comportamento.
- **Depende de:** F3-B7.
- [**Feito (F3-B10)** (README da API › decisão 228; SYNC 16.3): o núcleo em `vendas/estorno-venda.ts`
  (`movimentosParaEstornar`, `quantidadesDevolvidas` lido com a venda travada,
  `partesDevolvidas`/`quantidadesAEstornar`/`linhasDeEstorno` na proporção do vendido menos o devolvido, por grupo de
  movimentos do item (a saída dividida em FEFO soma exatamente o que sobrou; o devolvido ocupa os lotes na ordem do id,
  o critério do lote da troca no F3-B43) — o `VENDA_PDV` exato, o `BAIXA_INSUMO` na mesma proporção, o item devolvido
  por inteiro de fora, os vazios inteiros — e `estornarEstoqueDaVenda`, o motor com o `compensarDefinir`), usado pelo
  handler, que continua exportando os nomes antigos. `registrarStatusPdv(tx, vendaId, 'nuvem' | { terminalId })`, com um
  ajuste: a mudança do próprio terminal não cria a linha, mas atualiza a que já existe (senão a linha antiga, que
  prevalece no caixa, contradiria o cancelamento dele); a forma A o chama no fim (hoje sem efeito: nada cria a linha
  antes do F3-B11). Além dos testes previstos, a integração simula a troca pondo o `quantidade_devolvida` à mão.]

#### F3-B11 – Cancelar venda pelo ERP (ERP 15.4.3; SYNC 10.4)
- **Tamanho:** M · **Rigor:** completo (estorna documento, estoque)
- **Objetivo:** cancelar a venda do caixa, inclusive a de sessão fechada (PC-1/D23), e o caixa de origem ficar sabendo.
- **Entregas:**
  - `POST /vendas/:id/cancelar` (`vendas.cancelar`, motivo de 15 a 255): trava a venda; bloqueia com `vendas_cancelamento_pendente` do
    terminal (`CANCELAMENTO_PENDENTE_NO_CAIXA`); avisa, com confirmação, quando o terminal está offline ou com eventos pendentes; sessão
    aberta pela F3-Q42; sessão fechada pede a forma de devolução (F3-Q43, vale desabilitado até o F3-B50); venda com troca
    (`quantidade_devolvida > 0`) bloqueada com "cancele a troca primeiro" (Padrões); `cancelamento_origem = 'erp'`, `cancelada_por_id`,
    `registrarStatusPdv`, auditoria do que fica para a Fase 4;
  - ERP: botão e modal com o aviso de terminal offline ou abaixo da versão que lê a projeção.
- **Arquivos:** `apps/api/src/vendas/vendas.controller.ts`, `apps/api/src/vendas/cancelamento-erp.ts` (novo), `packages/shared/src/vendas.ts`,
  `apps/erp-web/src/paginas/vendas/Vendas.tsx`.
- **Migrações:** nenhuma.
- **Testes:** integração (venda de sessão fechada: estoque volta ao custo original; bloqueio por pendente; aviso de offline; depois o
  `venda.cancelada` do caixa vira `CANCELAMENTO_DUPLO` com o físico aplicado; Definir posterior gera a compensação; já cancelada 409;
  venda com troca bloqueada; a linha da projeção desce ao caixa de origem; loja não permitida); `movimentos.spec` verde;
  `recalcular-saldos` idêntico; vitest do modal.
- **Pronto:** as vendas de caixa fechado "registradas com erro" desde a 1C podem ser canceladas.
- **Depende de:** F3-B10.
- [**Feito (F3-B11)** (README da API › decisão 229, README do ERP › decisão 90; ERP 15.4.3; SYNC 10.4): como descrito,
  com a prévia `GET /vendas/:id/cancelamento` para o modal (o bloqueio, os avisos e se pede a forma, pelas mesmas funções
  da gravação, sem travar). Escolhas técnicas: a 7300001 primeiro (`travaVersao`) e só então a venda com `for update`, a
  ordem do push; uma forma de devolução para a venda inteira, pedida só na sessão fechada com total acima de zero e
  guardada na auditoria (`pendente_fase_4`); a venda com documento fiscal (`status_fiscal` ≠ `nao_aplicavel`) bloqueada
  até a fase fiscal; os pagamentos aprovados passam a `estornado`; o aviso da versão que não lê a projeção (abaixo do
  0.14.0) só informa, e o de offline ou eventos pendentes, só do terminal de origem, pede o "Estou ciente"
  (`confirmarAvisos`, 409 `CONFIRMAR_AVISOS` sem ele). O "Definir posterior" testado é o efetivado com a contagem logo
  depois do cancelamento (a folga de 5 min do relógio). Da revisão: o `CANCELAMENTO_PENDENTE_NO_CAIXA` vale também para o
  `venda.cancelada` do caixa que chegou à nuvem e parou em `erro`/`retido` (ou ainda `recebido`), lido de
  `eventos_recebidos`, porque o **PDV ainda não envia** `vendas_cancelamento_pendente` no heartbeat (o campo fica `[]`;
  a API já o lê, e fazê-lo enviar é trabalho do PDV, sem bloco no plano ainda); o `POST` exige também `vendas.ver`,
  porque devolve o detalhe.]

#### F3-B12 – Parâmetros-PDV completo, aba Vendas (9.10), Lojas › Parâmetros (10.3.9) e trava por versão
- **Tamanho:** M · **Rigor:** enxuto (tela de configuração), com a numeração do caixa 0 e a trava revisadas com atenção
- **Objetivo:** toda chave aparece onde a especificação manda, e nenhuma chave sem efeito no caixa instalado parece funcionar.
- **Entregas:**
  - `ABA_VENDAS` com as chaves 9.10 (as de NF-e desabilitadas "Fase 6"); `PARAMETROS_LOJA` com as chaves 9.10 de Loja = S;
  - "Nº da próxima venda" do caixa 0: `PUT /lojas/:id/numeracao-venda-erp` (só com "Numeração própria"; recusa ≤ último usado; trava
    com `for update`; auditoria);
  - `VERSAO_PDV_DA_CHAVE` no shared e `GET /configuracoes/terminais-desatualizados?chave=`, generalizando o
    `VERSAO_PDV_GUARDA_VARIACOES`; o ERP mostra "Tem efeito a partir do PDV x.y; N caixas desatualizados" (com o nome de cada caixa);
  - **trava dura** (Padrões) nas chaves que mudam preço ou pagamento: a gravação é recusada (422, com a lista) enquanto houver terminal
    **ativo** abaixo da versão; o caixa parado há muito tempo precisa ser atualizado ou desativado;
  - faixas do catálogo alinhadas com a 9.3.1 (`pdv.dias_validade_cupom_troca` 0–365, `pdv.fonte_lista` 10–32, `pdv.fonte_total`
    20–72, `pdv.fonte_codigo` 10–40, `pdv.vale_compra_validade_dias` 1–730, `pdv.aviso_vencimento_dias` 1–365), sem rejeitar valor
    já gravado (fora da faixa cai no padrão com aviso);
  - ajuda da D15 conforme a F3-Q27.
- **Arquivos:** `apps/erp-web/src/paginas/configuracoes/{rotulos.ts,Configuracoes.tsx}`, `paginas/lojas/Lojas.tsx`,
  `packages/shared/src/configuracoes.ts`, `apps/api/src/configuracoes/configuracoes.controller.ts`, `apps/api/src/lojas/`.
- **Migrações:** nenhuma.
- **Testes:** vitest do catálogo; integração da numeração (corrida e ≤ último) e da trava (um terminal ativo abaixo recusa; desativado não
  conta; loja não permitida); vitest das abas.
- **Pronto:** toda chave Loja = S aparece em Lojas › Parâmetros; a aba Vendas grava; o aviso e a trava aparecem.
- **Depende de:** F3-B3.
- [**Feito (F3-B12)** (README da API › decisão 230, README do ERP › decisão 91; ERP 9.3.1, 9.10, 10.3.9; MD 3.1.2):
  como descrito. Escolhas técnicas: `VERSAO_PDV_DA_CHAVE` conferido nas tags `pdv-v0.10.0`..`pdv-v0.13.0` (o 0.13.0 lê as
  mesmas chaves que a `main`) e nos blocos que passam a ler cada chave (R3 0.14.0, R4 0.15.0, R5 0.16.0), com a trava só
  em `pdv.vasilhame_comodato` por ora (as promoções entram no F3-B34; o vale como pagamento e a baixa interna são formas
  de pagamento, e os blocos delas decidem); a consulta aceita várias chaves (`?chave=a,b`, uma ida por bloco da tela) e
  `lojaId`; a trava recusa só quando o valor efetivo **passa** de desligado a ligado numa loja com terminal ativo abaixo
  (na empresa, as lojas sem valor próprio; na loja, inclusive o "Herdar"), e o terminal ativado depois com PDV antigo
  fica com o aviso; a rota das variações e o modal "Gravar mesmo assim" ficam, pela mesma consulta; o valor fora da faixa
  cai no nível seguinte (a loja na empresa), e o pull o manda como está (nenhum PDV lê as seis chaves ainda); o "último
  usado" do caixa 0 conta também a maior venda gravada; `configuracoes.ver/editar` nas rotas da numeração (o campo é da
  aba Vendas). Além do pedido, para "nenhuma chave sem efeito parecer funcionar": o selo "sem efeito ainda" nas chaves
  que nenhuma versão do PDV nem a nuvem lê, e as chaves de loja da 9.4/9.7 e da 9.3.7 em Lojas › Parâmetros,
  desabilitadas com a fase.]

### PR-19 – Caixa: atalhos, complementos e preços

#### F3-B13 – Atalhos configuráveis no caixa e Nova venda (PDV 28.1–28.4, PDV-1)
- **Tamanho:** M · **Rigor:** completo (todas as teclas da fase passam por aqui)
- **Objetivo:** o caixa passa a aplicar a tabela `atalhos_pdv` que já desce, e as teclas novas da fase entram por ela.
- **Entregas:**
  - `MapaAtalhos` no Core: lê `atalhos_pdv` (empresa, sobrescrita por loja), com os padrões das tabelas 28.1 e 28.2 quando a linha
    falta; as teclas fixas da 28.3 nunca são reatribuídas; tecla repetida ou proibida que chegar da nuvem cai no padrão com um
    `alerta.cadastro`;
  - a barra de `VendaViewModel.cs:31-49` passa a ser montada pelo mapa, por `ordem`, até caber; o F1 lista todos com a tecla
    configurada; ação desabilitada ou sem permissão: bipe e "Ação indisponível";
  - os códigos de ação novos da fase registrados (`tipo_preco`, `pedidos_orcamentos`, `troca_produtos`, `tabela_precos`,
    `produtos_vencidos`, `alterar_preco`, `vendedor`, `consulta_preco`, `gelada`, `suspender`, `recuperar_suspensa`,
    `cupom_troca`), cada um ligado à tela quando o bloco dela entrar (até lá, "Ação indisponível");
  - **Nova venda (`Ctrl+N`, 28.3):** sem itens, limpa cliente, vendedor e tipo de preço; com itens, "Cancelar (C) / Voltar (Esc)", e
    "Suspender (S)" quando o F3-B23 entrar;
  - ERP: a validação da tabela ao salvar (28.3: tecla única por ação habilitada, teclas fixas e `Alt+F4`/`Ctrl+Alt+Del` proibidas),
    se ainda não existir.
- **Arquivos:** `apps/pdv/src/GenesisPDV.Core/Atalhos/MapaAtalhos.cs` (novo), `GenesisPDV.App/ViewModels/VendaViewModel.cs`,
  `GenesisPDV.Data/Repositorios/`, `apps/api/src/configuracoes/` e `apps/erp-web/src/paginas/configuracoes/` (validação).
- **Migrações:** nenhuma (a tabela já desce).
- **Testes:** os critérios 28.4 (trocar Remover Item para `Ctrl+R` vale depois do pull e o `F4` deixa de fazer a ação; ação desabilitada
  não aparece e só bipa; o ERP recusa duas ações com a mesma tecla; o roteiro sem mouse); Core do mapa (padrão, sobrescrita por loja,
  tecla proibida); TelasTests.
- **Pronto:** os critérios 28.4 num caixa de teste.
- **Depende de:** F3-B7.
- [**Feito (F3-B13)** (README do PDV › decisão 101, README do ERP › decisão 92, README da API › decisão 231; PDV 28.3,
  28.4): como descrito, sem migração, evento nem versão nova do PDV. Escolhas técnicas: os códigos de ação que já descem
  (`suspender_venda`, `recuperar_venda`, `cupom_troca_ultima`) no lugar dos nomes desta seção; a tecla é a do shared,
  conferida pelos vetores `atalhos.teclas.vetores.json`, com o `Ctrl+Alt+T` (tema, PDV 6.8) também recusado no ERP e na
  API; a tecla repetida volta à padrão de quem saiu dela, até não sobrar repetição; o alerta da tecla que não valeu é a
  ocorrência local `ATALHO_INVALIDO` (Central › Logs), não o `alerta.cadastro`, que é do produto e pediria uma versão
  nova do evento; as ações que esta versão ainda não tem ficam fora da barra (antes apagadas) e só bipam; a barra segue a
  `ordem` do padrão da nuvem (a do caixa muda: F2, F4, F10, F12, Ctrl+N, F1…; o ERP rearranja); com um diálogo aberto,
  só o bloquear e o sincronizar passam por cima dele; o `Ctrl+Alt+C` do login continua fixo; a validação do ERP já
  existia, e o ERP ganhou só o aviso da versão (0.14.0) sob a tabela.]

#### F3-B14 – Complementos na nuvem: baixa e custo (MD 3.6.8, 3.11.3; D43)
- **Tamanho:** M · **Rigor:** completo (estoque e custo)
- **Entregas:**
  - `venda.finalizada` **v2** (aceita e ainda não anunciada): `componentes_estoque` opcional na linha do complemento (a lista
    calculada no caixa);
  - `montarMovimentos`: baixa do produto vinculado com `baixa_estoque` (quantidade = qtd do item × qtd do complemento ×
    `quantidade_baixa`) como `VENDA_PDV`, ou `BAIXA_INSUMO` da ficha quando o vinculado é Produzido; `documento_item_id` = id da linha
    do complemento (idempotência, T4); o custo do complemento somado ao `custo_unitario` do item;
  - `lote_id` desconhecido vira nulo no `INSERT` do item (tem FK; hoje só o motor o descarta), com o texto do lote mantido;
    `promocao_id` desconhecido **fica com o id cru** (o `ck_itens_venda_promocao` exige o id quando há desconto) e abre
    `PROMOCAO_DESCONHECIDA`.
- **Arquivos:** `apps/api/src/sync/handlers/vendas.ts`, `packages/shared/src/sync/eventos.ts`,
  `apps/api/test/integracao/venda-eventos.test.ts`.
- **Migrações:** nenhuma.
- **Testes:** porção com 2 molhos baixa os vinculados; o cancelamento estorna; o reenvio é idempotente; complemento livre e vinculado
  sem controle de estoque não baixam; `promocao_id` desconhecido com desconto grava e alerta (sem 23514); `recalcular-saldos`
  idêntico; o v1 do PDV mais antigo igual a antes.
- **Pronto:** saldo e custo certos na nuvem para uma venda com complementos.
- **Depende de:** F3-B4.
- [**Feito (F3-B14)** (README da API › decisão 232; SYNC 9.7, 10.2, 17.5; MD 3.6.8, 3.11.3): como descrito, sem
  migração. Escolhas técnicas: o handler passa a ser o da v2, com a v1 pelo upcast identidade, e a baixa e o custo do
  complemento valem só para o evento que nasceu na v2 (`versaoOrigem`): a v1 do PDV instalado, também no Reprocessar,
  grava como antes; a baixa segue o cadastro **atual** da nuvem (`baixa_estoque`, o vinculado e a `quantidade_baixa`),
  como o `controla_estoque` do item; o vinculado sem saldo próprio (sem controle de estoque, ou Produzido sem a ficha)
  entra só no custo, pelo de referência (T22), e o livre e o sem baixa não têm custo; o movimento do complemento leva
  `preco_venda` nulo; na v2, o complemento com o id de um item da venda é `PAYLOAD_INVALIDO`; o `lote_id` desconhecido
  abre também o alerta `LOTE_DESCONHECIDO` (padrões da Fase 3: "anuladas, com o alerta"), e as regras do lote e da
  promoção valem em toda versão e também na forma B do `venda.cancelada` (o lote anulado e a promoção crua abrem os
  mesmos alertas na gravação nova, sem repetir no reenvio). Fica para o F3-B43 a troca parcial do
  item com complementos (o estorno de hoje é inteiro).]

#### F3-B15 – Complementos no caixa (PDV 10.2)
- **Tamanho:** G · **Rigor:** completo (dinheiro)
- **Entregas:**
  - `ProdutoVenda` com os grupos e as opções ativas; diálogo por grupo, só pelo teclado, com o mínimo, o máximo, o obrigatório e a
    F3-Q4;
  - `preco_unitario` e `preco_tabela` = preço da 11.3 + Σ adicionais; o recálculo de atacado/mix/F8 preserva os adicionais ("camada de
    acréscimos do item", reutilizada pela gelada);
  - linhas com complementos diferentes não se agrupam; cancelar o item cancela os complementos;
  - cupom com os complementos; persistência local; `itens_venda_complementos` e `componentes_estoque` no evento (v2, só com o recurso
    disponível; sem ele, o produto "com complementos" vende como hoje).
- **Arquivos:** `apps/pdv/src/GenesisPDV.Core/{Produtos/ProdutoVenda.cs,Vendas/Venda.cs,Vendas/ItemVenda.cs}`,
  `GenesisPDV.Data/Repositorios/CatalogoLocal.cs`, `MapeadorVenda.cs`, `GenesisPDV.Sync/Eventos/FabricaEventos.cs`,
  `GenesisPDV.App/ViewModels/` (diálogo), `Fiscal/LayoutComprovanteVenda.cs`.
- **Migrações:** nenhuma.
- **Testes:** Core (mínimo/máximo/obrigatório, preço, agrupamento, atacado com adicional); headless do diálogo; o evento contra o zod
  (fixture compartilhada); impressão simulada.
- **Pronto:** "Porção + 2 molhos" vende, imprime e sobe; a nuvem baixa os molhos.
- **Depende de:** F3-B13, F3-B14.
- [**Feito (F3-B15)** (README do PDV › decisão 102; PDV 10.2; SYNC 9.7; MD 3.6.8, 3.11.3): como descrito. Escolhas
  técnicas: o portão é o recurso da onda (o diálogo só abre com o `venda.finalizada` v2 anunciado; até a R3 o produto
  vende como antes), e a venda com complementos que fecha sem a v2 anunciada vai na v1 com as linhas, sem a
  `componentes_estoque`; a camada de acréscimos é o `ItemVenda.AcrescimoUnitario`, derivado das linhas, sem coluna;
  os grupos e as opções (com a baixa e a ficha do vinculado) entram no snapshot da venda; a baixa calculada no caixa
  é só a do vinculado Produzido (o vinculado com saldo a nuvem baixa pelo cadastro dela, como no F3-B14); o saldo
  estimado conta os vinculados, na venda em andamento e nas finalizadas ainda não refletidas (só na v2, a regra da
  nuvem), e o aviso e o bloqueio da 29.1 continuam no item; o adicional e a baixa da opção que o snapshot já tem
  seguem os da primeira inclusão (uma fonte por linha), e os ids das linhas seguem a ordem do cadastro. **Migração:** o plano dizia
  "nenhuma", mas o caixa não tinha a tabela local `itens_venda_complementos`: entrou a migração EF só local
  `ComplementosVenda`, que só cria a tabela (sem volta de cursor, sem coluna nova nas tabelas de movimento da nuvem).
  O agrupamento continua desligado no caixa (`pdv.agrupa_produtos` é lacuna): o Core já recusa juntar linhas com
  complementos diferentes. Prova da nuvem: a fixture que o PDV gera (`venda.finalizada.v2.complementos.payload.json`)
  aplicada na integração da API baixa os molhos.]

#### F3-B16 – Preço digitado, alteração de preço e acréscimo no total (PDV 10.4, 10.5, 12.2)
- **Tamanho:** M · **Rigor:** completo (dinheiro, permissões)
- **Entregas:**
  - "Solicita preço PDV" e "Produto genérico" (lacuna da Fase 1; registrar no README do PDV), com o diálogo de preço e
    `pdv.limite_preco_digitado`;
  - `Ctrl+F6` com o item selecionado: só com `pdv.altera_preco_pdv` (loja) e `pdv.venda.alterar_preco`; `origem_preco = 'manual'`,
    `preco_tabela` mantido; a redução conta no limite de desconto (12.3) e acima dele pede o supervisor; auditoria `preco_alterado`;
  - F6 › 3 acréscimo em % ou R$ com `pdv.venda.acrescimo`, linha no cupom e o "Falta" recalculado (o rateio já existe);
  - as ações novas de auditoria só com o recurso da onda disponível (Padrões).
- **Arquivos:** `Core/Vendas/Venda.cs`, `Core/Vendas/LimiteDesconto.cs`, `App/ViewModels/VendaViewModel.cs`, diálogos,
  `PermissoesPdv.cs`.
- **Migrações:** nenhuma.
- **Testes:** os critérios da 12.5 ("10,00 → 8,00 com limite de 10% pede senha"); rateio do acréscimo em % (propriedade: Σ exata, a regra
  do líquido mínimo); genérico com preço zero recusado; o teste que recusa `Math.Round` fora do `Arredondamento`; TelasTests.
- **Pronto:** os critérios 10.4 (sem o serviço avulso, F3-Q6), 10.5 e 12.5 no caixa de teste.
- **Depende de:** F3-B13.
- [**Feito (F3-B16)** (README do PDV › decisão 103, README da API › decisão 233; PDV 10.4, 10.5, 12.2): como descrito,
  sem migração, sem coluna nova, sem evento novo e sem versão nova do PDV. Escolhas técnicas: as três telas abrem pelo
  recurso da onda R3 (sem ele o caixa vende como antes, e o produto de preço zero continua recusado); o preço digitado
  vai também no `preco_tabela` (não conta no limite) e o preço é digitado em R$ com até 2 casas, com a confirmação no
  segundo Enter acima de `pdv.limite_preco_digitado` e o teto de R$ 999.999,99 (o contrato da venda); o ERP continua
  exigindo preço > 0 no genérico, e o caixa pré-preenche o preço do cadastro; o produto de preço zero sem as marcas abre
  o diálogo do preço só para quem tem `pdv.venda.alterar_preco` (tabela da PDV 10.1); o `Ctrl+F6` recusa o combo, o
  item com desconto e a venda com pagamento, o aumento não passa pelo limite, na linha de atacado, faixa, mix ou
  embalagem a redução é medida contra o varejo (o preço manual não segue a quantidade), e sem `pdv.venda.alterar_preco`
  toda alteração é do supervisor (diverge do "só com a permissão" das entregas acima; roadmap §16, D123); a liberação vai em
  `liberacoes` como `alterar_preco` (movida para `ACOES_LIBERACAO_VENDA`); o acréscimo em % vira R$ na hora sobre a base
  do rateio, fica fixo, é menor que essa base, e a liberação do supervisor sem `pdv.venda.acrescimo` fica só na
  auditoria; o F6 › 4 tira o desconto do operador e o acréscimo. O teste que recusa `Math.Round`/`decimal.Round` fora do
  `Arredondamento` levou o `FormatoProtocolo`, o % das liberações, o ticket médio e o peso simulado ao `Arredondamento`
  (o `GenesisPDV.Hardware` passou a referenciar o Core). Sem mudança na sincronização da API: a matriz de
  compatibilidade não roda neste bloco (o handler é o mesmo; a venda com o preço alterado e o acréscimo é coberta pela
  integração).]

#### F3-B17 – Tipo de preço F8 (PDV 11.2)
- **Tamanho:** P/M · **Rigor:** completo (dinheiro); conforme a F3-Q2
- **Entregas:** `Venda.TipoPreco` muda durante a venda, com recálculo de todos os itens recalculáveis (inclusive a embalagem, ver
  Padrões), preservando manuais e adicionais; `pdv.venda.tipo_preco_atacado` ou supervisor; auditoria `tipo_preco_alterado`; a tecla
  passa pelo mapa de atalhos e a tela marca o tipo ativo.
- **Arquivos:** `Core/Vendas/Venda.cs`, `Core/Vendas/Constantes.cs` (`Recalculavel`), `Core/Precos/MotorPreco.cs`,
  `App/ViewModels/VendaViewModel.cs`.
- **Migrações:** nenhuma.
- **Testes:** critério 11.5 "Atacado recalcula e mantém os manuais"; fardo e mix com o F8; espelho em `packages/shared/src/precos.ts`
  conferido pelos vetores de preço.
- **Pronto:** o F8 funciona e grava `vendas.tipo_preco`.
- **Depende de:** F3-B16.
- [**Feito (F3-B17)** (README do PDV › decisão 104, README da API › decisão 234; PDV 11.2; SYNC 9.7): como descrito,
  sem migração, sem coluna nova, sem evento novo e sem versão nova do PDV. Escolhas técnicas (padrão até a confirmação do
  dono, roadmap §16, D124): o `F8` alterna Varejo ↔ Atacado na venda em andamento (com o caixa livre só avisa; com
  pagamento lançado é recusado); no Atacado o candidato atacado entra sem a quantidade mínima e vale o menor (a faixa, o
  mix e o fardo menores ganham dele; a embalagem é recalculada, como manda Padrões); o preço manual, o combo, o casco e
  os adicionais ficam; sem `pdv.venda.tipo_preco_atacado` o supervisor libera e a liberação `tipo_preco` (da venda toda)
  sai de `ACOES_LIBERACAO_FASE3` para `ACOES_LIBERACAO_VENDA`; a volta ao Varejo não pede nada; o `F8` só existe com o
  recurso da onda R3 (a auditoria `tipo_preco_alterado` é nova); a tela marca "PREÇO ATACADO". O `Recalculavel` não
  mudou de regra (a embalagem já era recalculada; só o comentário). Os vetores de preço, que não existiam, entraram em
  `packages/shared/testes/precos/regra-preco.vetores.json` (31 casos, conferidos pelo `resolverPreco` do shared e pelo
  `MotorPreco`), sem a embalagem e o parcelado (o espelho em `Dec` com eles é o F3-B54). Sem mudança no handler da API:
  a matriz de compatibilidade não roda neste bloco (a venda com o `tipo_preco = 'atacado'` e a liberação é coberta pela
  integração).]

#### F3-B18 – Preço gelada e preço parcelado (PDV 11.3 passo 9, 11.4)
- **Tamanho:** M · **Rigor:** completo (dinheiro); o parcelado conforme a F3-Q3
- **Entregas:**
  - `TabelaPreco` com `AcrescimoGelada` e `PrecoParcelado`; passo 9 no `MotorPreco` e no espelho do shared;
  - `Alt+G` (pelo mapa de atalhos) liga e desliga o gelado no item, só com `acrescimo_gelada > 0` na loja; soma por unidade ao
    `preco_unitario` e ao `preco_tabela` (Padrões); item gelado e natural não se agrupam; fora do combo e da etiqueta por valor; a
    marca "gelado" fica **só no caixa** (coluna local fora do `Esquema.g.cs` ou tabela local, migração EF só local), para a venda
    recuperada depois de uma queda manter o agrupamento e o `Alt+G` saber desfazer; **nenhuma coluna nova na nuvem**;
  - parcelado: ao escolher mais de 1 parcela numa forma que permite parcelar, confirmação "total passa de R$ X para R$ Y",
    `origem_preco = 'parcelado'` e `vendas.tipo_preco = 'parcelado'`; remover o pagamento ou voltar a 1 parcela volta os preços e o
    tipo do F8; recusado com pagamento eletrônico aprovado; o operador escolhe as parcelas antes de passar o cartão (sem TEF).
- **Arquivos:** `Core/Precos/{MotorPreco.cs,TabelaPreco.cs}`, `packages/shared/src/precos.ts`,
  `App/ViewModels/DialogoPagamentoViewModel.cs`, `GenesisPDV.Data/Migrations/*` (local).
- **Migrações:** EF só local (a marca do gelado), sem volta de cursor.
- **Testes:** critério 11.5 "crédito 3× aplica o parcelado; remover volta"; gelada com atacado e com F8; a venda gelada passa no
  `conferirSomasVenda` da nuvem (integração com a fixture); venda recuperada mantém o gelado.
- **Pronto:** os dois critérios no caixa de teste.
- **Depende de:** F3-B15, F3-B17.
- [**Feito (F3-B18)** (README do PDV › decisão 105, README da API › decisão 235; PDV 11.2, 11.4, 11.5; MD 4.4.7, 4.4.14):
  como descrito, sem migração Drizzle, sem coluna nova na nuvem, sem evento novo e sem versão nova do PDV; a migração EF
  só local `GeladoParcelado` cria a tabela `itens_venda_gelados` (a marca do gelado) e a coluna
  `estado_operacao.tipo_preco_antes_parcelado` (o tipo do F8 a que o parcelado volta, também na venda recuperada). Escolhas
  técnicas (decidido pelo dono em 30/11/2026, (A), roadmap §16, D125): o `Alt+G` marca a linha inteira do item selecionado e é
  recusado no combo, no casco, na balança por valor e no preço manual; com pagamento lançado, ligar pode e desligar não;
  as parcelas do crédito vêm antes da maquininha e o pagamento parcelado cobra o valor informado mais a diferença; o
  parcelado substitui o preço (mesmo menor que o varejo) só nos produtos que o têm, e os demais ficam no tipo do F8; o
  "pagamento eletrônico" que recusa o parcelado é o cartão ou o PIX, e também o vale ou o "outros" passado na maquininha ou
  no PIX (a correção da revisão: o fluxo, não só o tipo); o parcelado menor que o já pago é recusado; a volta acontece
  também no "Não aprovado", no à vista (com a auditoria da saída), no Esc, na liberação da forma negada, no F10 que reabre o
  pagamento e na venda recuperada; o `OrigemPreco.Recalculavel` passou a aceitar o `parcelado`; os dois só com o recurso da
  onda R3 (o parcelado grava a `tipo_preco_alterado`), e nenhuma chave nova (o cadastro do "Preço parcelado" liga a
  regra). O espelho do shared ganhou o passo 9 e 7 vetores. Sem mudança no handler da API: a matriz de compatibilidade não
  roda neste bloco (a fixture do caixa é aplicada pela integração).]

### PR-20 – Caixa: lote, etiqueta e peso

#### F3-B19 – Critérios de balança, peso digitado e lote escritos na especificação
- **Tamanho:** P · **Rigor:** enxuto (documentação)
- **Objetivo:** tirar a dependência circular: os testes do PR-20 precisam dos critérios que o roadmap chama de "10.10", que não existem.
- **Entregas:** a seção 10.10 "Critérios de aceite – balança, peso e lote" na especificação do PDV, com os casos do quadro da 10.6
  (valor e peso, DV inválido, multiplicador recusado, código exato tem prioridade), da 10.7 (peso estável, mínimo, negativo, peso
  digitado com e sem permissão, `<qtd>*<código>` com pesável) e da 10.8 (FEFO, lote não listado, vencido bloqueado e liberado, saldo
  menor só avisa, a regra do `estoque_id` da MD 3.6.9); a referência do roadmap corrigida.
- **Arquivos:** `docs/pdv/especificacao-pdv.md`, `docs/roadmap.md`.
- **Migrações:** nenhuma.
- **Testes:** nenhum (os blocos seguintes testam cada critério).
- **Pronto:** os critérios escritos e citados pelos F3-B20..B22.
- **Depende de:** —.
  [Feito no F3-B19: a seção 10.10 da PDV com os critérios de aceite da etiqueta (10.6), do peso digitado e da balança
  serial (10.7) e do lote (10.8, 27.3, MD 3.6.9, D76), cada grupo com o bloco que o testa (F3-B20, F3-B21; o F3-B22 fica
  fora pela D72, e entrou depois pela D129), sobre uma massa inventada; a Definição de pronto do roadmap aponta para ela. As regras que a 10.6–10.8
  e este plano deixavam em aberto ficaram na tabela da 10.10 (regras 1 a 15) como **padrão até a confirmação do dono**
  (roadmap §16, D126; README do PDV › decisão 106): o preço da etiqueta tipo Valor (o preço base, o da balança, sem
  promocional nem atacado, também com o F8, e sem recálculo depois), as recusas da etiqueta, a combinação código 6 +
  valor 6 que não cabe em 13 dígitos (o caixa não lê etiqueta e o ERP e a API a recusam no F3-B21, com o PLU), o
  "pesável" (`balanca_tipo = 'peso'` com unidade fracionável) e as entradas que contam como peso digitado (também o
  pendente, a pesquisa F2 e o `F3` que aumenta), a linha da etiqueta sem mudar a quantidade, os lotes da lista e do
  `Alt+V`, o vencido pela data do calendário no fuso da loja, a liberação do vencido pelo próprio operador com a
  permissão (o Gerente e o Administrador; sem ela, o PIN de quem também a tem), o lote digitado igual a um da lista (com
  o desempate dos lotes que só diferem nas maiúsculas), o lote só no item incluído pelo operador, o aviso de saldo pela
  soma das linhas, o aviso sem "Solicita lote" e a comparação do texto na nuvem. O DV do exemplo de etiqueta da PDV
  10.1/10.6 e da SYNC 9.7/9.24 estava errado (`…5905`; o certo é `2001230015909`) e foi corrigido. Sem código, migração,
  evento ou versão nova.]

#### F3-B20 – Lote no caixa e produtos vencidos (PDV 10.8, 27.3)
- **Tamanho:** M/G · **Rigor:** completo (estoque)
- **Entregas:**
  - PDV: produto com "Solicita lote" lista os lotes da loja com `estoque_id` nulo ou igual ao estoque da loja, com o saldo de
    `saldos_lote`, em ordem FEFO (data no fuso da loja); vencido em vermelho, a vencer dentro de `pdv.aviso_vencimento_dias` em âmbar;
    lote fora da lista: aviso e `lote_id` nulo com o texto; vencido bloqueado, com liberação `pdv.venda.vender_vencido`, motivo e
    auditoria `lote_vencido_liberado` (PDV 10.8); saldo do lote menor: só aviso; lote diferente não se agrupa; `Alt+V` "Produtos
    vencidos" com os filtros; aviso de vencimento também sem "Solicita lote" quando `pdv.aviso_vencimento` está ligado; `lote_id`, `lote`
    e `validade_lote` no evento;
  - nuvem: a regra da F3-Q5 (v2): lote sem id procurado pelo código no produto, **só entre os lotes com `estoque_id` nulo ou igual ao
    estoque do movimento** (MD 3.6.9); o `lote_id` de outro estoque vira nulo e cai no FEFO.
- **Arquivos:** `Core/Vendas/`, `Data/Repositorios/CatalogoLocal.cs`, diálogos, `Sync/Eventos/FabricaEventos.cs`,
  `apps/api/src/sync/handlers/vendas.ts`, `estoques/movimentos.ts` (só uso).
- **Migrações:** nenhuma.
- **Testes:** os critérios de lote da 10.10 (F3-B19); Core (FEFO, fuso, vencido, agrupamento); integração (o lote informado baixa esse
  lote, o cancelamento devolve a ele, o lote sem id achado pelo código, o de outro estoque ignorado, o não achado cai no FEFO);
  `recalcular-saldos` idêntico.
- **Pronto:** os critérios de lote da 10.10 passam.
- **Depende de:** F3-B14, F3-B19.
  [Feito no F3-B20: shared — `compararLotesCaixa` e `escolherLotePeloTexto` (`estoque.ts`) com os vetores
  `testes/sync/lote.texto.vetores.json` (os mesmos do PDV), o `lote_vencido` nas `ACOES_LIBERACAO_VENDA` e a fixture
  `venda.finalizada.lote.payload.json`; API — no `venda.finalizada`, o item sem `lote_id` e com o texto baixa do lote que o
  texto escolhe entre os vivos do produto com `estoque_id` nulo ou do estoque do movimento (`lotesPeloTexto`), e não achou
  cai no FEFO; o `lote_id` de outro estoque (ou de outro produto) vira nulo no item e no movimento (`loteDoItem`) e cai
  no FEFO, e o reenvio aceita no item o id do caixa ou nulo (decisão 236); PDV — `Core/Vendas/Lotes.cs` (`LoteCaixa`, `LoteItem`, `AutorizacaoVencido`, `RegrasLote`),
  `ItemVenda.Lote`, `Venda.AdicionarItem` com o lote e o vencido (a linha `lote_vencido`), `CatalogoLocal.LotesAsync`, o
  `MapeadorVenda`, a `FabricaEventos` com o lote, `ServicoVenda` (`PedeLoteAsync`, os avisos, a auditoria
  `lote_vencido_liberado`), os diálogos `DialogoLoteViewModel`, `DialogoMotivoVencidoViewModel` e
  `DialogoProdutosVencidosViewModel` (`Alt+V`), a faixa do aviso do lote, o lote na linha e no cupom; tudo atrás do recurso
  da onda R3. Sem migração (nem Drizzle nem EF) e sem versão nova. Testes: `LoteTests`, `LotesDadosTests`, `LoteTelasTests`,
  `ContratosEventosTests`, `estoque.spec.ts`, `venda-eventos.test.ts` (com o razão e o `recalcular-saldos` no fim da
  suíte) e a matriz `compatibilidade.sh` com o pdv-v0.13.0 e o pdv-v0.10.0. README do PDV › decisão 107; README da API ›
  decisão 236; D127 e D130 (decididas pelo dono em 01/12/2026, (A)).]

#### F3-B21 – Etiqueta de balança EAN-13 prefixo 2 e peso digitado (PDV 10.6, 10.7)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:**
  - leitor puro em `Core/Vendas` (prefixo, tamanho do código e do valor de `geral.balanca_*`, DV); o código exato tem prioridade;
  - por valor: quantidade = arred(valor ÷ preço, 3) pelo `Arredondamento`, `valor_bruto` = valor da etiqueta,
    `origem_preco = 'balanca'`; por peso: `valor_bruto` = arred2(peso × preço); multiplicador recusado; não fracionável aceito com KG
    e `alerta.cadastro` `unidade_nao_fracionavel_balanca`; `origem_entrada = 'etiqueta'`; índice local por `balanca_plu`;
  - **peso digitado (vale sem a balança serial):** produto pesável incluído sem quantidade e sem balança configurada pede o peso só com
    `pdv.venda.peso_manual` ou liberação; `<qtd>*<código>` com pesável segue a mesma regra; `peso_digitado = true`,
    `origem_entrada = 'teclado'` e auditoria `peso_digitado` (com quem liberou);
  - ERP: filtro "Peso digitado" na listagem de vendas e a marca no detalhe (o relatório por operador fica na Fase 5);
  - ERP e API: o PLU cabe em `geral.balanca_tamanho_codigo`; o "Gerar código interno" (`produtos.controller.ts` e o recurso de
    `FormularioProduto.tsx`) fora do formato da etiqueta.
- **Arquivos:** `Core/Vendas/`, `App/ViewModels/`, `apps/api/src/produtos/produtos.controller.ts`,
  `apps/erp-web/src/paginas/produtos/FormularioProduto.tsx`, `apps/erp-web/src/paginas/vendas/Vendas.tsx`.
- **Migrações:** nenhuma.
- **Testes:** os critérios de balança e de peso da 10.10; integração do gerador de código; vitest do PLU e do filtro.
- **Pronto:** etiqueta por peso e por valor vendem certo no caixa de teste; o peso digitado sem permissão pede a liberação.
- **Depende de:** F3-B13, F3-B19.
  [Feito no F3-B21: PDV — o leitor puro `LeitorEtiqueta`/`ConfiguracaoBalanca` (`Core/Vendas/EtiquetaBalanca.cs`: prefixo,
  PLU, enchimento, valor ou peso, DV; o layout 6 + 6 não lê), `Venda.AdicionarEtiqueta` (Valor pelo preço base com
  `Arredondamento.Arred3`, `valor_bruto` impresso e `origem_preco = 'balanca'`; Peso como linha comum; as recusas da regra
  3; o não fracionável com KG; a linha sem mudar de quantidade e sem agrupar), o peso digitado
  (`ProdutoVenda.Pesavel`, `AutorizacaoPeso`, `RegrasPeso`, `peso_digitado`, `origem_entrada = 'teclado'`, a liberação
  `peso_manual`, o `F3` que aumenta), `CatalogoLocal.ResolverPluAsync`, `ConfiguracaoBalancaAsync`, o diálogo "Peso (kg)",
  a auditoria `peso_digitado`, o `alerta.cadastro` `unidade_nao_fracionavel_balanca` (`FabricaEventos.AlertaCadastro`),
  tudo atrás do recurso da onda R3; shared — `balanca.ts` (o layout e o PLU), o `gerarCodigoInterno` com a parte do PLU
  zerada, o `peso_manual` nas `ACOES_LIBERACAO_VENDA`, o filtro `pesoDigitado` e a fixture
  `venda.finalizada.balanca.payload.json`; API — o layout 6 + 6 e o código menor que um PLU recusados nas configurações, o
  PLU no menor código em vigor, o "Gerar código interno" fora da etiqueta, o filtro e o detalhe das vendas; ERP — o PLU
  com a faixa em vigor, o 6 + 6 sem gravar, o filtro "Peso digitado" e as marcas do detalhe. Sem migração (nem Drizzle nem
  EF), sem evento novo e sem versão nova; a matriz `compatibilidade.sh` não roda (o handler do `venda.finalizada` não
  mudou). README do PDV › decisão 108; README da API › decisão 237; README do ERP › decisão 93; D128 (decidida pelo dono em
  01/12/2026, (A)). O "Pronto" no caixa de teste de verdade fica para a R3 (0.14.0).]

#### F3-B22 – Balança serial no caixa (PDV 6.5, 10.7) — pela D129 (decisão do dono de 30/11/2026)
- **Tamanho:** M · **Rigor:** completo
- **Origem:** era condicional à F3-Q1 (C) e ficou fora pela D72 (B); a **D129** (30/11/2026: "a loja não tem balança serial no
  caixa. Adicione ao PDV suporte a um modelo genérico padrão, bem conhecido, e às variantes dele") o trouxe de volta: o protocolo
  padrão é o **Toledo P03** (linha Prix, o mais comum no Brasil e o que muitas marcas emulam) e as variantes são as abaixo, como
  variações de enquadramento e de comando de um leitor comum; a balança fica **desligada por padrão** (nenhum modelo configurado) e
  o caixa segue no peso digitado e na etiqueta.
- **Entregas:** `IBalanca` serial com `System.IO.Ports` (atrás de `IPortaSerial`) e os protocolos Toledo P03, Filizola, Urano, Elgin e
  ENQ genérico; configuração local na Central (modelo, porta, baud, paridade, bits, timeout, peso mínimo) com o botão "Ler peso"; peso
  estável = 2 leituras iguais; peso mínimo e negativo; falha de comunicação cai no peso digitado do F3-B21.
- **Migrações:** nenhuma.
- **Testes:** protocolo com porta simulada; `BalancaSimulada` no headless; teste real na loja no roteiro manual (não coberto na sessão).
- **Pronto (D129):** os protocolos conferidos com a porta simulada e a `BalancaSimulada` no headless, e o roteiro manual numerado
  para quando houver balança (`docs/implantacao/roteiro-balanca-serial.md`; não coberto na sessão).
- **Depende de:** F3-B21.
  [Feito no F3-B22: Hardware — `Balanca/ConfiguracaoBalancaSerial.cs` (modelo, protocolo, porta, velocidade, paridade, bits,
  tempo de espera e peso mínimo, com a validação; `Nenhuma` por padrão), `ChavesBalanca` (as oito chaves `balanca.*` de
  `configuracao_terminal`, o valor fora da faixa volta ao padrão), `ProtocolosBalanca` (o leitor comum: o ENQ, o STX (obrigatório na
  Toledo e na Filizola: o quadro cortado nunca vira peso), o fim de quadro de cada variante, o peso com 3 casas implícitas ou com o separador, `I`/`N`/`S` e o sinal; o resto é falha de
  comunicação), `BalancaSerial` com a `IPortaSerialLeitura` (a `IPortaSerial` com a leitura; a do sistema é a
  `PortaSerialBalancaSistema`), `PesagemBalanca` (2 leituras estáveis iguais, o instável até o tempo de espera, o mínimo, o
  negativo, a sobrecarga e a falha); App — `BalancaDoTerminal` (a `FabricaBalanca` do DI, uma pesagem de cada vez), a
  balança no `ServicoHardware` (gravada e auditada junto com a impressora), o diálogo "Balança" (`DialogoBalancaViewModel`,
  que abre já lendo e cai no "Peso (kg)" com o aviso na falha), `ServicoVenda.IncluirResolvidoAsync(pesoDaBalanca:)` com
  `origem_entrada = 'balanca'`, a parte "Balança do caixa" da aba 3 da Central com o F4 Ler peso e as chaves exibíveis; tudo
  atrás do recurso da onda R3 (o mesmo portão do peso digitado). Sem migração (nem Drizzle nem EF), sem evento novo, sem
  pacote NuGet novo e sem versão nova. Testes: `BalancaSerialTests`, `BalancaSerialTelasTests`, `ChavesTerminalTests`. README do
  PDV › decisão 109; D129; roteiro manual em `docs/implantacao/roteiro-balanca-serial.md`.]

### PR-21 – Caixa: balcão e a release R3 (PDV 0.14.0)

#### F3-B23 – Suspender e recuperar venda, e o limite de vendas em aberto (PDV 22.3, 29.3, 32.3)
- **Tamanho:** M · **Rigor:** completo
- **Entregas:** `Venda.Suspender()`/`Recuperar()` (sem pagamento eletrônico aprovado); tabela local `vendas_suspensas_locais`
  (`venda_id`, `suspensa_em`, `suspensa_por_id`) fora do `Esquema.g.cs`; `Ctrl+Espaço` e `Ctrl+Shift+Espaço` pelo mapa de atalhos, com a
  lista (destaque acima de 24 h) e a ação no F12; o "Suspender (S)" do `Ctrl+N`; recuperar passa a venda para a sessão atual com
  confirmação; preço pela F3-Q29; fechamento pela F3-Q28; a regra da 32.3 com outro operador logado; `pdv.limite_venda_em_aberto`
  (F3-Q27); as suspensas no saldo estimado; auditorias `venda_suspensa`/`venda_recuperada`; aviso na desativação e na restauração do
  backup.
- **Migrações:** EF só local; sem mudança na nuvem.
- **Testes:** Core (transições e recusas); Data (sobrevive ao reinício e à migração `FaseTres`, critério 22.4); limite atingido;
  fechamento bloqueado; e2e-sync da suspensa finalizada **dias depois**, com número menor que outros já enviados (aceita pela margem da
  decisão 212 e pela regra do "número plausível" do SEG-B15); TelasTests.
- **Pronto:** critérios 22.4; duas vendas em paralelo no mesmo caixa; nada muda na nuvem.
- **Depende de:** F3-B13.
- [**Feito (F3-B23)** (README do PDV › decisão 110; PDV 22.3, 21.2, 28.3, 29.3, 32.3; MD 4.4.15, 4.5): como descrito, sem
  migração Drizzle nem evento novo; a migração EF só local é a `VendasSuspensas` (a tabela `vendas_suspensas_locais`, sem
  volta de cursor). O "a ação no F12" virou as suspensas no topo da gestão de vendas (Enter recupera, `Ctrl+Del` cancela),
  e o "aviso na desativação" é aviso, não espera: a desativação continua esperando só a venda da tela. Recuperar não
  depende do recurso da onda (suspender, sim). O e2e da suspensa finalizada dias depois (`SuspensaE2ETests`) roda num
  quinto caixa do `servidor.ts` e suspende pelo repositório até a R3 ser anunciada (F3-B30). Os pontos em aberto estão na
  D137 (decidida pelo dono em 02/12/2026: (A)).]

#### F3-B24 – Limite de valor da venda, painel do item com estoque, lote e foto (PDV 9.1, 29.1, 29.3; SYNC 6.12)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:** no F10, `total > pdv.limite_valor_venda` (decimal, depois de descontos, acréscimos e cascos) pede
  `pdv.venda.exceder_limite_valor` (liberação `limite_valor`); painel do item com estoque estimado, combos montáveis, origem do preço,
  lote e foto (`pdv.exibe_foto_produto`, `CacheImagens.ObterAsync`, placeholder offline); descarte LRU de 500 MB sem apagar a imagem em
  uso.
- **Migrações:** nenhuma.
- **Testes:** borda do limite (igual passa, um centavo acima pede), nulo, liberação negada; LRU; foto ausente, corrompida e offline.
- **Pronto:** critério 29.4; foto e estoque com a chave ligada e nada com ela desligada.
- **Depende de:** F3-B20, F3-B23.
- [**Feito (F3-B24)** (README do PDV › decisão 111; README da API › decisão 238; PDV 9.1, 29.1, 29.3, 29.4; SYNC 6.12,
  9.7): como descrito, sem migração (nem Drizzle nem EF) nem evento novo; a `limite_valor` passou às ações de liberação que
  o caixa gera (shared e conferência). O limite confere também o total do preço parcelado antes da maquininha (o único
  caminho que sobe o total na tela de pagamento) e a tela de pagamento reaberta; a liberação cobre a venda até o total
  liberado. O painel mostra a origem do preço, o lote, o estoque estimado (com `pdv.exibe_estoque_busca`, a chave da
  29.1) ou os combos montáveis, e a foto do produto com foto (placeholder sem ela); tudo isso e o limite só com o recurso
  da onda R3. O LRU renova a data a cada uso e protege a imagem em uso e a recém-baixada; a imagem corrompida é baixada
  de novo. A pré-carga das fotos em segundo plano (2 MB/s) fica fora: só sob demanda. O "ligar na Ice Beer" da D101 é do
  dono, pelo ERP, depois da R3 (a chave continua com o padrão desligado). Os pontos em aberto estão na D138 (decidida pelo dono em 02/12/2026: (A)).]

#### F3-B25 – Logotipo da loja no cupom (SYNC 6.12)
- **Tamanho:** M · **Rigor:** completo (envio de arquivo e endpoint)
- **Objetivo:** o que o F2-B45 deixou "para depois": o cupom com o logotipo da loja, também offline.
- **Entregas:**
  - API: a variante `cupom_mono` (PNG de 1 bit, largura 384 e 576 px) gerada no envio do logotipo da loja; o campo calculado
    `logotipo_url`/`logotipo_sha256` da loja no pull; o `/sync/arquivos/:id` passa a aceitar o logotipo **da loja do terminal**, só na
    variante `cupom_mono` (o resto continua 404, como hoje);
  - PDV: baixa o logotipo **antes de liberar vendas** quando ele muda (sem internet, segue sem logo, nunca bloqueia), guarda no cache
    pelo sha256 e imprime no cabeçalho por imagem raster ESC/POS (`GS v 0`), nas larguras de 48 e 32 colunas.
- **Arquivos:** `apps/api/src/arquivos/` (variantes), `sync/fluxos.ts`, `sync/arquivos.controller.ts`, `apps/pdv/src/GenesisPDV.App/
  Servicos/CacheImagens.cs`, `Impressao/RenderizadorEscPos.cs`, `Impressao/EscPos.cs`.
- **Migrações:** nenhuma (coluna calculada no pull; o `Esquema.g.cs` muda na `FaseTres` do F3-B7 se a coluna for nova no espelho:
  conferir e, se for, levar a coluna para o F3-B7).
- **Testes:** variante gerada (tamanho e 1 bit); escopo do endpoint (logotipo de outra loja 404); impressão simulada com o raster;
  sem a imagem, o cupom sai igual a hoje.
- **Pronto:** o cupom do caixa de teste sai com o logotipo da loja, inclusive offline depois do primeiro download.
- **Depende de:** F3-B7.
- [**Feito no F3-B25** (README da API › decisão 239, do PDV › 112, do ERP › 94): a `cupom_mono` é **uma variante só**, de
  até 576 × 288 px (o papel de 58 mm reduz na hora de imprimir, no adaptador), PNG de paleta de 1 bit com a
  transparência em branco e o limiar 128 sem pontilhado; os campos calculados da loja descem no `configuracao`. A coluna
  nova do espelho não foi para a `FaseTres` (ela e três migrações seguintes já estavam commitadas): entrou na migração EF
  `LogotipoLoja`, da mesma release, que zera a versão da loja e o cursor do `configuracao` (na atualização do 0.13.0 as
  duas rodam juntas, então a volta do cursor continua uma só). "Antes de liberar vendas" é ao abrir a tela da venda,
  esperando no máximo 3 s; o cupom lê só do disco e a fila de impressão guarda só a referência ao logotipo (o sha256),
  trocada pela imagem na hora de imprimir, como o QR. O PDV lê o PNG de 1 bit sem biblioteca nova (`ImagemMonocromatica`). O
  logotipo enviado antes do bloco é enviado de novo pelo ERP (a tela avisa quando o logotipo gravado não tem a
  `cupom_mono`). A matriz `compatibilidade.sh` com o `pdv-v0.13.0` rodou (o pull da loja mudou). Os pontos em aberto estão na D139 (decidida pelo dono em 02/12/2026: (A)).]

#### F3-B26 – Consulta de preço (Ctrl+L) e tabela de preços (Ctrl+P) (PDV 27.1, 27.2)
- **Tamanho:** M · **Rigor:** enxuto (consulta só de leitura)
- **Entregas:** os dois diálogos com as colunas comuns (varejo, loja, o `preco_promocional` do cadastro, atacado, faixas, mix,
  embalagens; a coluna da promoção vigente do motor entra no F3-B36); filtros por categoria, marca e texto sobre o FTS5; impressão
  ESC/POS da lista filtrada (F3-Q30) pela fila; acesso no modo utilitário e sem caixa aberto.
- **Migrações:** nenhuma.
- **Testes:** critérios 27.4; 50.000 produtos em menos de 300 ms **como medida de referência** (repetida no caixa da Treino no roteiro);
  layout em 48 colunas; a consulta não altera a venda em andamento.
- **Pronto:** a lista impressa confere com a tela.
- **Depende de:** F3-B24.

#### F3-B27 – Crachá do supervisor (PDV 31.3)
- **Tamanho:** P · **Rigor:** enxuto, com revisão de segurança no próprio bloco
- **Entregas:** prefixo do crachá (Code128 `U` + código do usuário) aceito no campo Usuário do login e da liberação, levando o foco ao
  PIN, e recusado no campo de código da venda; impressão do crachá no ERP (Usuários › "Imprimir crachá", A4 pelo navegador, biblioteca de
  código de barras com versão fixada) e na térmica pela Central (Code128 no `EscPos.cs`, reusado pelo F3-B49); o PIN continua obrigatório
  com o bloqueio de 5 erros.
- **Migrações:** nenhuma.
- **Testes:** leitura do crachá, prefixo recusado na venda, bloqueio de 5 erros, usuário inativo; a velocidade do leitor real fica no
  roteiro manual.
- **Pronto:** o supervisor libera passando o crachá e digitando o PIN.
- **Depende de:** F3-B13.

#### F3-B28 – Vendedor no caixa e comissão na nuvem (PDV 15; SYNC 10.2; MD 3.11.3)
- **Tamanho:** M · **Rigor:** completo (dinheiro); desligado pela F3-Q10
- **Entregas:**
  - PDV: F7 escolhe ou troca o vendedor (ativos com `vendedor = true` e a loja); `pdv.forca_escolha_vendedor` (o primeiro item
    espera a escolha), `pdv.solicita_vendedor_finalizacao`, rótulo "Atendente" com `pdv.atendente_ao_inves_vendedor`; padrão = o
    operador quando ele é vendedor; "Vendedor: X" no cupom; `vendedor_id` na venda e nos itens;
  - nuvem (v2): `comissao_pct = produtos.comissao_pct ?? usuarios.comissao_pct`, `valor_comissao = arred2(valor_liquido × pct / 100)`
    só nos itens não cancelados e fora de `consumo_interno`; vendedor inválido → nulo e alerta; a comissão é a **prevista** (Padrões);
  - ERP: coluna e filtro "Vendedor" nas vendas.
- **Migrações:** nenhuma.
- **Testes:** Core das três chaves e os critérios da PDV 15; integração (comissão do produto prevalece, arredondamento, item cancelado,
  v1 igual a antes, idempotência, vendedor inválido); vitest da coluna.
- **Pronto:** com "Força escolha" ligada, o primeiro item abre o vendedor; o item tem `valor_comissao` na nuvem.
- **Depende de:** F3-B4, F3-B13.
- [**Feito (F3-B28)** (README do PDV › decisão 115; README da API › decisão 241; README do ERP › decisão 96; PDV 15;
  SYNC 10.2; MD 3.11.3): como descrito, sem migração (nem Drizzle nem EF), sem evento novo nem versão nova e sem ação de
  auditoria nova. A comissão prevista (`comissaoPrevista` do shared) em qualquer versão com vendedor válido (da revisão: a v1 do caixa
  novo que voltou de versão também comissiona; a do instalado tem o vendedor sempre nulo); o vendedor que não vale
  vira nulo com o alerta em toda versão e também na forma B do `venda.cancelada` (a FK recusaria a venda); o reenvio aceita
  o gravado nulo. No caixa, tudo atrás do recurso da onda R3, e o F7 só com ao menos um vendedor na loja (para não tirar
  outra ação da barra na loja que não usa vendedor, D81); o vendedor da venda vai também nos itens; o F7 com o caixa livre
  escolhe o da próxima venda. No ERP, o vendedor também no detalhe. A matriz `compatibilidade.sh pdv-v0.13.0` passou. Os
  pontos em aberto estão na D142 (decidida pelo dono em 02/12/2026: (A)).]

#### F3-B29 – Gestão de vendas (F12) com o status da nuvem (SYNC 16.3)
- **Tamanho:** P/M · **Rigor:** completo (cancelamento)
- **Entregas:** a Gestão de vendas (F12) e o cancelamento no caixa leem `vendas_status_pdv` e não oferecem cancelar (nem, a partir do
  F3-B47, trocar) a venda já cancelada ou devolvida fora dele; a linha mostra "Cancelada no ERP" ou "Devolução no ERP".
- **Arquivos:** `apps/pdv/src/GenesisPDV.App/` (F12), `GenesisPDV.Core/Vendas/CancelamentoVenda.cs`.
- **Migrações:** nenhuma.
- **Testes:** Core.Tests e TelasTests do F12 com a projeção; a venda cancelada no ERP não aparece como cancelável.
- **Pronto:** o caixa novo fica sabendo do cancelamento feito no ERP.
- **Depende de:** F3-B11.
- [**Feito (F3-B29)** (README do PDV › decisão 116; SYNC 16.3; MD 3.11.9): como descrito, sem migração (nem Drizzle nem
  EF), sem evento novo, sem versão nova e sem mudança no protocolo ou nos handlers (a matriz de compatibilidade não roda).
  `StatusNuvemVenda` no `CancelamentoVenda.cs`; a projeção lida junto com a venda local na página do F12 e da aba Vendas da
  Central (o filtro "Pagas"/"Canceladas" e a soma das pagas com ela); o cancelamento recusado no preparo e de novo dentro
  da transação; a cancelada no ERP também não se reimprime. O cancelamento local nunca volta atrás por uma linha mais velha;
  a leitura não fica atrás do recurso da onda R3 (só tira opções). Os pontos em aberto estão na D143 (decidida pelo dono em 02/12/2026: (A)); a consulta à API antes de cancelar ou trocar venda antiga fica para a troca (F3-B43/B47).]

#### F3-B30 – Release R3 (PDV 0.14.0): anúncio da v2, ensaio e notas
- **Tamanho:** P · **Rigor:** enxuto (versão e documentação), mas com o ensaio completo
- **Entregas:** ligar o anúncio de `venda.finalizada` v2; versão 0.14.0 no `Directory.Build.props`; READMEs (API, ERP, PDV) com as
  decisões da onda; ensaio PDV 0.14 × API nova e **o PDV mais antigo em uso** e o 0.13 × API nova (`test/e2e-pdv`) com uma venda que
  junta complemento, lote, etiqueta, peso digitado, gelada, F8 e vendedor; o instalador pelo **caminho atual** (OP-B3 ou o PC Windows
  do dono); o roteiro manual da R3 (instalação, impressão com logotipo, leitor com o crachá, desempenho de referência); **nota de versão
  curta** para o operador e para o dono (o que mudou no balcão), que alimenta o material do F3-B69.
- **Migrações:** nenhuma.
- **Pronto:** a API da onda em produção antes da página de download receber a 0.14.0; `verificar-local.sh` verde; D63 feita; o
  `dotnet test` do PDV rodado no Windows do dono; o roteiro manual registrado.
- **Depende de:** F3-B13..B29 (os que entrarem).
- [**Feito (F3-B30)** (README do PDV › decisão 117; README da API › decisão 242; README do ERP › decisão 97; SYNC 17.5):
  a v2 do `venda.finalizada` anunciada (`[1, 2]`), a `<Version>` 0.14.0, as notas curtas
  (`docs/implantacao/notas-versao-pdv-0.14.0.md`) e o roteiro manual (`docs/implantacao/roteiro-release-r3.md`), sem
  migração nem handler novo. O ensaio é o `ReleaseR3E2ETests` (uma venda do PDV desta árvore contra a API desta árvore
  com vendedor, lata gelada no atacado, porção com molho, lote, peso digitado e etiqueta; o detalhe do ERP, a baixa do
  molho e as auditorias da onda na nuvem) mais a matriz `compatibilidade.sh pdv-v0.13.0` (o mais antigo em uso). O
  instalador sai pelo Wine (job `pdv-instalador`); o release `pdv-v0.14.0` o dono cria pelo site depois do "ok" da API
  (D119, D120). Ficam com o dono: o `dotnet test` no Windows e o roteiro manual. Os pontos em aberto estão na D144
  (decidida pelo dono em 02/12/2026: (A)), entre eles o terminal recém-ativado que só abre a onda depois de reabrir o
  programa.]

### PR-22 – Atualização automática e a passagem para o Velopack (condicional à F3-Q33 = A e aos critérios do F3-B8)

> **Revisto em 24/12/2026 (D268):**
> - **Quando:** depois que o dono rodar o roteiro do F3-B8 no Windows. Nenhuma release o espera: a R4, a R5 e a R6 saem pelo instalador
>   atual. Se o roteiro não for rodado até a R5, a F3-Q33 volta ao dono, e o F3-B70 remove o protótipo e corrige o roadmap.
> - **Número:** a passagem é a **versão seguinte à que estiver nas lojas** (ex.: 0.15.1), com o mesmo código dela. A "0.14.1" do texto
>   antigo seria menor que a instalada, e o caixa recusaria o banco já migrado.
> - **Publicação:** a sessão não cria release (D120) e o vigia já publica para todos o release mais novo (D119). O dono cria o release pelo
>   site, e o **canal** passa a ser decidido no vigia; onde os blocos falam em rascunho criado pela sessão ou em publicar pelo OP-B2, vale
>   isto.
> - **O que já vem do F3-B52c:** a gravação em `versoes_app_pdv` com a mínima (`implantar.sh pdv minima`) e a volta automática do banco
>   quando a migração local falha. Aqui ficam o canal, a carência, a tela 19.5 e a volta automática do **programa**.

#### F3-B31 – Exceção de canal por terminal, carência e a tela de versões (ERP 19.3, 19.5; SYNC 17.3)
- **Tamanho:** M · **Rigor:** completo (migração do controle, protocolo)
- **Objetivo:** só o que falta: o filtro pelo canal da empresa **já existe** no heartbeat e na tela de Terminais
  (`heartbeat.ts:466-478`, `terminais.service.ts:973-984`).
- **Entregas:**
  - migração do controle (a próxima livre): `terminais_pdv.canal_pdv` nulo (exceção por terminal, F3-Q34; nulo = canal da empresa) e
    `terminais_pdv.abaixo_minima_desde`;
  - heartbeat: o canal efetivo (o do terminal, se houver, senão o da empresa) e `atualizar_ate` = publicação da mínima + 3 dias (o push
    nunca é bloqueado); `canal` no `app` (contrato e fixtures);
  - `infra/producao/implantar.sh pdv publicar --canal --minima`: grava em `versoes_app_pdv` e publica o feed em
    `download.<domínio>/pdv/<canal>/` (o comando roda na VPS pelo dono, OP-B2);
    [**ajuste do spike F3-B8** (README do PDV › decisão 100, regra de publicação): o `--minima` (o `versao_minima` do
    heartbeat, que força com a carência) e a `versao_minima_permitida` do manifesto assinado são **dois valores
    separados**; a do manifesto fica igual ou abaixo da versão anterior em uso nos caixas, e o comando **recusa** a
    mínima permitida igual ou acima da versão publicada (senão o caixa perde a volta automática dessa versão);]
  - ERP: a exceção de canal na tela Terminais e a tela 19.5 mínima (lista e marcar a mínima); o canal da empresa no painel da plataforma
    só se ainda não estiver lá.
- **Migrações:** controle, a próxima livre na hora do bloco, conferida.
- **Testes:** integração do heartbeat com a exceção por terminal e sem ela; carência (mínima publicada há 1 e há 4 dias); o PDV mais
  antigo em uso e o 0.13.0 lendo o `app` novo sem erro (JSON do teste de contrato do PDV); shellcheck do `implantar.sh`; PostgreSQL 16 e 18.
- **Pronto:** a versão publicada no beta aparece só para o terminal com a exceção beta.
- **Depende de:** F3-B8.

#### F3-B32 – Atualizador no PDV (PDV 32.6)
- **Tamanho:** G · **Rigor:** completo, com revisão de segurança dedicada (é um caminho para executar código em todos os caixas)
- **Entregas:**
  - serviço de atualização atrás de `IUpdateManager`: endereço do feed **fixo no build** (só `https`, nunca vindo do heartbeat), canal
    vindo do heartbeat (aceitável, porque o pacote é assinado), download em segundo plano;
  - conferência do **manifesto assinado** (Ed25519, chave pública embutida, F3-Q35 a) com o sha256 do pacote **antes** de aplicar;
    recusa de versão abaixo da "versão mínima permitida" do manifesto;
  - aplicar só no login ou depois do fechamento, nunca com venda em andamento, com as suspensas preservadas;
  - backup (PDV 32.5) e outbox persistido antes; migração EF depois; se falhar, restaura o banco e volta ao pacote anterior guardado
    no cache, **por decisão do próprio app** (nunca por comando remoto);
  - depois da carência, atualização obrigatória no login (o push continua); comando `atualizar_app` atendido (só "procure agora"; nunca
    escolhe versão); situação na Central.
  - [**Ajustes do spike F3-B8** (README do PDV › decisão 100): a conferência é um `IUpdateSource` na frente do
    `UpdateManager` (manifesto `manifesto.<canal>.json` + `.sig` SSHSIG, o sha256 do feed, cada pacote igual ao do
    manifesto, o piso da mínima permitida persistido e só subindo); o completo remontado pelos deltas é conferido pelo
    sha256 de cada arquivo de dentro dele (o manifesto leva a lista); `SetAutoApplyOnStartup(false)`; o pacote da versão
    que abriu sem erro guardado numa pasta própria já na abertura e devolvido à pasta do Velopack antes de procurar
    (o Velopack o apaga quando um download é recusado); antes da volta, a pasta do Velopack só com o pacote anterior (o
    `UpdateExe.Apply` aplica o mais novo quando o pedido falta); a versão que falhou recusada neste computador; a
    atualização pendente (com o backup) mantida até a versão de destino da volta abrir, a volta gravada como "em
    andamento" (não "feita") antes do `ApplyUpdatesAndRestart`, o "volta feita" só com a versão instalada igual à de
    destino, e, se a versão que falhou abrir de novo com a volta em andamento, o banco restaurado outra vez sem migrar e
    a volta repetida (até 3 tentativas, depois o suporte); busca de atualização recusada com a volta em andamento. Teste
    com feed falso: a aplicação da volta que lança exceção, e a abertura seguinte que restaura e volta.]
- **Arquivos:** `apps/pdv/src/GenesisPDV.App/Servicos/Atualizacao/` (novo), `GenesisPDV.Sync/Ciclo/ProcessadorComandos.cs`,
  `GenesisPDV.App/ViewModels/LoginViewModel.cs`, Central do PDV.
- **Migrações:** nenhuma.
- **Testes:** Sync e App Tests com feed falso (assinatura errada, sha trocado, versão abaixo da mínima permitida, canal trocado, falha de
  migração voltando com o banco íntegro, venda em andamento adia, comando remoto não força versão); o roteiro manual no caixa da Treino
  (não coberto na sessão, D70).
- **Pronto:** o critério da Definição de pronto de atualização passa no roteiro manual **executado e registrado**.
- **Depende de:** F3-B31.

#### F3-B33 – Empacotamento Velopack, assinatura e a versão da passagem

> A 0.14.1 saiu só com as correções de 24/12/2026 (README do PDV › decisão 125): a passagem descrita aqui usa o número
> seguinte, continuando sem nenhuma mudança de venda.
- **Tamanho:** M · **Rigor:** completo (toca a instalação de todas as lojas)
- **Entregas:**
  - `apps/pdv/instalador/velopack/gerar-pacote.sh` na sessão: gera o pacote e o sha256, com a pasta e o passo a passo para o dono criar o
    release pelo site (D120), como na `preparar-release-manual.sh`;
  - **logística da assinatura (D70):** o dono baixa o pacote no PC Windows, confere o sha256, assina o manifesto (e o Authenticode, se
    a F3-Q35 b pedir) com a chave que só existe no PC dele, e publica o release pelo site; na mesma ida ao PC, roda o `dotnet test` do
    PDV e os itens do roteiro que só o Windows cobre;
  - a **versão da passagem**, a seguinte à que estiver nas lojas (ex.: 0.15.1): o mesmo código dela, só com o atualizador e o empacotamento novos;
  - roteiro de instalação única por caixa, caixa por caixa: desinstalar o Inno sem apagar o `%ProgramData%`, instalar o Velopack com a
    conta do caixa, conferir a venda e a sincronização antes do caixa seguinte;
  - página de download atualizada; a mínima só sobe depois de todos os caixas migrados (senão a ativação recebe 426);
  - README do PDV e `infra/producao/README.md`.
  - [**Ajustes do spike F3-B8** (README do PDV › decisão 100; OP-B3 ampliado): o pacote sai do vpk fixo no Linux, sem
    Wine; o Setup.exe de cada versão se guarda logo depois do `pack` dela; a assinatura é o `ssh-keygen -Y sign -n
    genesispdv-atualizacao` no PC do dono (sem ferramenta nova), e a sessão confere o `.sig` antes da publicação; o
    Velopack instala por usuário, com o atalho da inicialização do usuário no lugar do "Iniciar com o Windows" do HKLM;
    um caixa novo, sem o Inno antes, não tem a ACL do `%ProgramData%\GenesisPDV` (decidir aqui como prepará-lo); a
    `versao_minima_permitida` de cada manifesto fica igual ou abaixo da versão anterior em uso nos caixas, nunca a
    publicada, e é um valor separado do `versao_minima` do heartbeat (o roteiro de publicação diz os dois).]
- **Migrações:** nenhuma.
- **Testes:** shellcheck; conteúdo do pacote (lista de arquivos, versão, sha256); roteiro manual no Windows registrado.
- **Pronto:** todos os caixas na versão da passagem pelo Velopack; as releases seguintes saem por este caminho.
- **Depende de:** F3-B32, F3-B30; OP-B3.

### PR-23 – Promoções

#### F3-B34 – Cadastro de promoções no ERP (ERP 8.8; MD 3.6.11)
- **Tamanho:** M · **Rigor:** enxuto (cadastro; as tabelas e as permissões vieram do F3-B2 e do F3-B3)
- **Entregas:** shared: zod dos `parametros` por tipo (`leve_pague`, `combo`, `desconto_pct_item` com faixas, `preco_fixo`,
  `forma_pagamento`), dinheiro e percentual em texto decimal; API `/promocoes` com versão (409) e auditoria legível; ERP: listagem
  (Nome, Tipo, Situação, Loja) e formulário com vigência, dias da semana, horário, lojas, prioridade e a grade de gatilhos e brindes
  por produto ou categoria; no produto, a promoção vigente que o atinge; a chave das promoções nos caixas com a **trava dura** do F3-B12
  (só liga com 0 terminais ativos abaixo da R4). **Trava de preço (F3-B3, README da API › decisão 222):** com
  `geral.altera_preco_produto_erp` = Não, criar ou editar promoção que mude preço (`preco_fixo`, `desconto_pct_item`,
  `leve_pague`, `combo`, `forma_pagamento`; na prática, todos os tipos de hoje) exige `produtos.alterar_preco`, a mesma
  regra de `apps/api/src/produtos/trava-preco.ts` e do `garantirAlterarPreco`; sem ela, o Estoquista (que ganhou
  `promocoes.criar/editar` no F3-B3) mudaria o preço cobrado nos caixas por uma promoção, contornando a trava do
  cadastro do produto.
- **Arquivos:** `packages/shared/src/promocoes.ts` (novo), `apps/api/src/produtos/promocoes*.ts`,
  `apps/erp-web/src/paginas/produtos/Promocoes*.tsx`.
- **Migrações:** nenhuma.
- **Testes:** zod; integração do CRUD (403, loja não permitida), da trava de preço (com a chave = Não, o Estoquista
  recebe 403 ao criar e ao editar a promoção; com `produtos.alterar_preco`, grava) e do pull; vitest.
- **Pronto:** promoção cadastrada chega ao SQLite do caixa novo; os caixas antigos seguem vendendo.
- [**Feito, verificado, commitado (F3-B34)** (README da API › decisão 262; README do ERP › decisão 116; roadmap §16, D166, padrão até a
  confirmação do dono): o contrato dos cinco tipos, com o combo promocional ainda não gravável (D78) e, por isso, a
  grade só com gatilhos de quantidade 1; a API `/promocoes`, com a trava de preço também no excluir; a tela, o bloco no
  produto e a chave `pdv.promocoes` com a trava dura. O e2e do PDV cria a promoção pela API e a confere no SQLite.]
- **Depende de:** F3-B7, F3-B12.

#### F3-B35 – Motor de promoções puro no PDV (PDV 11.4)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro)
- **Entregas:** `Core/Precos/MotorPromocao.cs` com os tipos da F3-Q7; vigência pela hora corrigida (PDV 30.5), dias e horário no fuso da
  loja, lojas; prioridade e F3-Q8; distribuição determinística do desconto em centavos entre as linhas pela regra do líquido mínimo
  (Padrões); exclusões dos Padrões; arredondamento pelo `Arredondamento`.
- **Migrações:** nenhuma.
- **Testes:** de propriedade (Σ exata, líquido mínimo, determinístico); vigência, horário e dia; prioridade; vetores JSON.
- **Pronto:** o motor isolado passa todos os vetores.
- [**Feito, verificado, commitado (F3-B35)** (README do PDV › decisão 126; PDV 11.4 › "Como o motor calcula"; roadmap §16,
  D167, padrão até a confirmação do dono): `MotorPromocao.cs` e `Promocao.cs`, os vetores em
  `packages/shared/testes/precos/promocoes.vetores.json` e os testes de propriedade. Quem o chama é a venda (F3-B36), que
  carrega o espelho, confere `pdv.promocoes`, informa a forma que paga a venda inteira e grava o desconto nos itens.]
- **Depende de:** F3-B34.

#### F3-B36 – Promoções na venda, no pagamento, no cupom e na consulta
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:** reavaliar a cada inclusão, cancelamento e pagamento; `desconto_promocao` + `promocao_id` por item, fora do limite do
  operador; a promoção por forma de pagamento entra ao lançar o pagamento e sai ao removê-lo (F3-Q9); cupom ("LEVE 3 PAGUE 2 – …
  −3,49", "Desconto PIX à vista"); filtro "Promoção" na pesquisa F2 (lacuna do F2-B36); a coluna "promocional vigente" na consulta e na
  tabela de preços (F3-B26); interação com o parcelado e com o desconto no item (o máximo já é `ValorBruto − DescontoPromocao`).
- **Migrações:** nenhuma.
- **Testes:** critério 11.5 "leve 3 pague 2 em 6 latas não pede senha"; PIX com pagamento misto; o rateio do desconto total depois da
  promoção; **medida da inclusão de item** com o motor (meta da PDV 32.4: < 150 ms p95 com 50 mil produtos e 200 promoções vigentes,
  medida de referência na sessão e repetida no caixa da Treino); TelasTests.
- **Pronto:** os critérios 11.5 de promoção no caixa de teste; a medida registrada no README do PDV.
- [**Feito, verificado, commitado (F3-B36)** (README do PDV › decisão 127; PDV 11.4 › "Como o caixa aplica";
  roadmap §16, D168, padrão até a confirmação do dono): a chave `pdv.promocoes` no caixa, as promoções na venda, a oferta
  "pagar tudo no PIX com 5%", o cupom, o filtro `Tab` da pesquisa F2 e o promocional vigente na consulta e na tabela. Medida
  na sessão: mediana de 57 a 62 ms e p95 de 95 a 110 ms por item. Falta repetir a medida no caixa da loja Treino.]
- **Depende de:** F3-B35, F3-B18.

### PR-24 – Cliente no caixa e comodato

- **Numeração e branch:** o branch sai do PR-23 (ou da `main`, com ele juntado), porque os dois mexem em `packages/shared/src/configuracoes.ts`
  e no `VERSAO_PDV_DA_CHAVE`. As decisões técnicas da API, do ERP e do PDV e as migrações de empresa e EF usam **a próxima livre na hora
  do bloco, conferida** no README e na pasta de migrações (na `main` em `bb7d007`: API 253, ERP 108, PDV 117, empresa `0031`, EF
  `20261201192335_LogotipoLoja`; o PR-23 consome as seguintes).
- **O dia do merge (D119):** o merge na `main` é a implantação. O PR leva migração (F3-B39), então o corpo dele pede ao dono para liberar
  o merge **depois das 17h**, e o vigia implanta após a meia-noite. **O que muda nesse dia:** no ERP, só a recusa de excluir quem está
  com cascos e, na prévia do cancelamento, os cascos a recolher (hoje nenhuma venda tem); no caixa instalado (0.13.0 e 0.14.0), nada: a
  v1 e a v2 da venda continuam anunciadas, os tipos e as versões novas ficam **fora** do anúncio até o F3-B53 e a chave
  `pdv.vasilhame_comodato` continua com a trava dura na 0.15.0 (`VERSAO_PDV_DA_CHAVE`).
- **Para ligar depois (F3-B53, F3-B69):** o corpo do PR traz as linhas do cadastro rápido e do comodato da lista única de "o que ligar"
  (tela, valor sugerido, versão mínima, permissões `pdv.cliente.cadastro_rapido` e `pdv.vasilhame.comodato`, teste no balcão).
- **Ordem:** F3-B37A → F3-B37 → F3-B38 → F3-B39 → F3-B40.
- **Decisões desta revisão:** D200 a D211 (roadmap §16; `docs/planos/decisoes-do-dono.md`).

#### F3-B37A – Matriz de compatibilidade no portão local
- **Tamanho:** P · **Rigor:** enxuto
- **Entregas:** job `compatibilidade` no `scripts/verificar-local.sh` (`JOBS`, `DESCRICAO`, `SAIDA_MUDANCAS` pela saída `e2e` do
  `.github/scripts/mudancas.sh` e o texto de uso), que roda o `apps/api/test/e2e-pdv/compatibilidade.sh`; é obrigatório quando mudam
  `apps/api` (as migrações inclusive) ou `packages/shared`, e a linha dele entra na tabela do corpo do PR. As tags ficam **num só arquivo**,
  `apps/api/test/e2e-pdv/tags-compatibilidade.txt` (hoje `pdv-v0.13.0`, o mais antigo em uso, e `pdv-v0.14.0`), no lugar do padrão fixo
  `pdv-v0.10.0 pdv-v0.13.0` do script; tag ausente no clone **falha** com o comando para buscá-la, nunca "pulado". A partir daqui, cada PR
  que faz descer linha nova a acrescenta ao `servidor.ts`; este PR acrescenta o cliente com saldo de comodato, a relevância de motivo
  `comodato` e um alias (nos blocos que os criam). `CLAUDE.md`, CONTRIBUTING e os Padrões (Testes) citam o job.
- **Migrações:** nenhuma.
- **Testes:** `scripts/testar-verificar-local.sh` (o job aparece, roda com `--so compatibilidade`, é escolhido pelo `--mudancas` e falha
  sem a tag); a matriz verde com as duas tags; o tempo medido vai no CONTRIBUTING.
- **Pronto:** nenhum PR de nuvem fica verde no portão sem o caixa instalado ter vendido contra a API nova.
- [**Feito (F3-B37A)** (README da API › decisão 264; SYNC 17.2; D211): como descrito. O `compatibilidade.sh` confere todas as
  tags antes de subir a API e sai com 2 e o `git fetch origin tag ...` das que faltam; o job vem depois do `e2e-sync`, no
  PostgreSQL 16 local. O `testar-verificar-local.sh` roda o `compatibilidade.sh` e a lista de verdade numa raiz falsa (API e
  `dotnet` dublês). O `pdv-v0.14.1` (as correções de 24/12/2026) entra na lista quando a tag existir; o `pdv-v0.10.0` saiu.
  Medida na sessão: 541 s para as duas tags, no CONTRIBUTING. O cliente com saldo de comodato, a relevância `comodato` e o
  alias entram no `servidor.ts` nos blocos que os criam (F3-B37, F3-B39).]
- **Depende de:** nada.

#### F3-B37 – `pessoa.criada_no_caixa` na nuvem, com mescla por CPF (SYNC 9.18; MD 3.5.2, 4.4.9)
- **Tamanho:** M · **Rigor:** completo (sincronização, LGPD)
- **Entregas:**
  - contrato v1 (fixture com CPF de teste) e entrada em `CONTRATOS_EVENTOS`; handler `sync/handlers/pessoas.ts` com **`anunciada:
    false`** (o padrão do catálogo é anunciar, `handlers/comum.ts`; quem liga é o F3-B53);
  - CPF/CNPJ novo, ou sem documento: cria `pessoas` com `id` = id local, `origem = 'pdv'`, `origem_terminal_id`, `codigo`,
    `limite_compras` = `pdv.limite_padrao_cliente_pdv` da loja (padrão R$ 0,00) e as filhas (endereço só completo, pelo
    `ck_pessoas_enderecos_completo`);
  - documento existente: funde pela F3-Q12 (D83): só os campos vazios, nunca o limite de compras, e o alias `mesclada_cpf`;
  - **CPF de uma pessoa excluída:** cria uma pessoa nova, **sem alias**, e a auditoria só registra que existia uma excluída com o mesmo
    documento, sem copiar dado dela. O alias diz "este id virou aquele" e levaria o histórico da excluída (talvez a pedido, LGPD) para o
    cadastro novo;
  - **concorrência:** a trava `genesis:pessoa_documento:<doc>` (hoje só no cadastro rápido de fornecedor, `pessoas/fornecedores.ts`; o
    documento normalizado do mesmo jeito) e a leitura do documento com `for update` ficam no **`aplicar`**, depois da 7300001 — nunca no
    `preparar`, que roda antes dela e inverteria a ordem do ERP (deadlock) ou leria um cadastro velho. O `POST /pessoas`, a edição e a
    importação não usam essa trava: quem os põe em fila é a 7300001. O `INSERT` vai num **SAVEPOINT**: um 23505 do
    `uq_pessoas_cpf_cnpj` volta a ele, lê de novo e mescla, nunca `erro`;
  - relevância `compra` da loja do terminal (a regra da `relevanciaCompra` de `handlers/vendas.ts`, com o teto do relógio) e
    `recalcularRelevancia` (com o limite padrão acima de zero a pessoa tem crediário e ganha a `crediario`), para a pessoa descer; o alias
    já desce a todos;
  - dado inválido higienizado (nunca recusado: a venda dependente ficaria retida para sempre); `resultado {pessoa_id_final, mesclada,
    codigo, motivo}`; resumo legível em `terminais/fila-decisao.ts`; o ERP já mostra o selo "Cadastrada no caixa" e ganha os aliases.
  - **Fora do bloco:** a consulta online de pessoas. A mescla por CPF já resolve o cliente que não está no espelho e nenhum bloco do
    caixa a usaria; se voltar, é depois do F3-B45, em `/sync/consultas/pessoas`, com as mesmas regras de privacidade.
- **Migrações:** nenhuma.
- **Testes:** CPF novo; CPF existente (mescla e alias; limite do cadastro intocado); dois eventos com o mesmo CPF ao mesmo tempo; **o
  caixa contra o `POST /pessoas` e contra o fornecedor rápido ao mesmo tempo** (sem deadlock, uma pessoa só) e o 23505 forçado; CPF de
  pessoa excluída (**pessoa nova, nenhum alias, o histórico da excluída não muda** no Produtos x Clientes); sem CPF; endereço incompleto;
  limite padrão 0 e acima de 0 (a relevância `crediario`); repetição; venda retida pela pessoa e liberada depois com o cliente
  definitivo; o alias desce no `pessoas`; **o tipo não aparece em `versoes_schema`**.
- **Pronto:** a venda de um cliente criado no caixa aparece no ERP ligada à pessoa definitiva.
- [**Feito (F3-B37)** (README da API › decisão 265; README do ERP › decisão 117; SYNC 9.18; D83, D205, D206): como descrito.
  A higienização (`higienizarPessoaCaixa`) fica num ponto só e lista os campos mexidos no resultado e na auditoria; o
  município de outra UF ou fora dos 7 dígitos do IBGE tira o endereço inteiro; o autor só entra se existir em
  `usuarios`. A `relevanciaCompra` da venda passou a receber a data (o `criado_em` do caixa, com o teto do relógio); o
  `textoBusca` do ERP foi para `pessoas/busca.ts`, para o caixa gravar o mesmo `busca`. "Ganha os aliases" virou o bloco
  "Cadastros do caixa juntados a este cliente" na aba Vendas e Financeiro (a loja, o caixa e a data, sem o id local). O
  `servidor.ts` do e2e semeia um cliente com um alias.]
- **Depende de:** F3-B4, F3-B37A.

#### F3-B38 – Cadastro rápido no caixa (F5 › Ins) e `pessoas_locais` (PDV 14.3)
- **Tamanho:** M · **Rigor:** completo
- **Entregas:**
  - tabela local `pessoas_locais` (MD 4.4.9, **com a coluna `nascimento`**: a tela pede e o evento leva);
  - diálogo "Novo cliente" com `pdv.cliente.cadastro_rapido`, os campos e as validações da 14.3 e a F3-Q11 (D82): **CPF obrigatório para
    pessoa física e CNPJ obrigatório para pessoa jurídica**; só abre com `RecursoDisponivel("pessoa.criada_no_caixa", 1)`, **nunca** com
    `TipoAceito` (sem handshake, a v1 de qualquer tipo conta como aceita, `GravadorOutbox.TipoAnunciado`);
  - documento único local, contra `pessoas` e `pessoas_locais`: se já existe, o caixa oferece usar o cliente achado;
  - busca do F5 sobre `pessoas` ∪ `pessoas_locais`, **um só resultado por cliente**: a local aparece enquanto `pendente` e também depois
    de `incorporada`, até a pessoa de `pessoa_id_final` chegar ao espelho (o intervalo entre o resultado do push e o próximo pull);
  - o resultado do push marca `incorporada` e o `pessoa_id_final`; as vendas continuam com o id local (a nuvem resolve pelo alias);
  - **dependência visível:** `FabricaEventos` (venda e a forma B do cancelamento) e `FabricaEventosCaixa.VasilhameMovimentado` declaram a
    `pessoa` no envelope quando o cliente é de `pessoas_locais` (hoje declaram só a sessão; a nuvem já recalcula, mas a Central mostra a
    local), e a Central ganha os nomes "Cadastro de cliente" e "cliente" em `TiposEvento.Rotulo` e `RotuloAgregado`.
- **Migrações:** EF só local, sem volta de cursor.
- **Testes:** Core e Data (DV, campos, PF sem CPF e PJ sem CNPJ recusadas, documento único); sem handshake e com a API antiga o "Novo
  cliente" não abre; fluxo offline → push → incorporada, com um só resultado na busca antes, entre e depois do pull; a venda retida mostra
  na Central que espera o cadastro; TelasTests.
- **Pronto:** critério 14.5 "cliente criado offline aparece no ERP após o push; se o CPF já existia, não duplica".
- **Depende de:** F3-B37.
- **[Feito (F3-B38)]** README do PDV › decisão 129; migração EF `20261225123942_PessoasLocais` (só local). A dependência
  do `vasilhame.movimentado` fica pronta para o F3-B40 (hoje o casco não leva cliente). Fora: a busca de CEP online
  (rota nova na API) e o limite de crediário do cliente local. Depois da revisão: a coluna local `no_espelho_em` marca de
  vez a linha cuja pessoa definitiva chegou ao espelho (o pull e o resultado do evento) e apaga dela os dados pessoais
  (ficam o nome e o `pessoa_id_final`, que o F3-B39 usa): a pessoa purgada ou excluída depois não traz a local de volta à
  busca nem ao documento (D205); o documento do cliente inativo não oferece o `Enter`; e a reidratação não trava quando
  outra linha local já tem o documento.

#### F3-B39 – Comodato na nuvem: empréstimo, baixa do comodato e estorno (PDV 10.12; MD 3.5.6, 7.3) — conforme a F3-Q13
- **Tamanho:** G · **Rigor:** completo (estoque, migração)
- **Entregas:**
  - **o estoque certo (D200):** o casco emprestado sai da loja junto com o cheio, não da pilha de vazios. O `VASILHAME_EMPRESTADO` (−) sai do
    **tipo de estoque padrão**, o mesmo do casco cobrado (`VASILHAME_VENDIDO`), e **não mexe no `vasilhame_vazio`**; a baixa entra como
    `VASILHAME_DEVOLVIDO` no `vasilhame_vazio`; o estorno volta ao tipo de onde saiu. Fora do `custo_total` da venda, como os vazios;
  - **o documento do comodato:** tabela só da nuvem `movimentos_comodato` (pessoa resolvida pelo alias, casco, loja, `quantidade` com
    sinal, `tipo` `emprestimo` | `baixa` | `estorno_emprestimo`, `documento_tipo` `venda` | `vasilhame`, `documento_id`, terminal,
    operador, evento, `ocorrido_em`, `estorno_de_id`; única por documento, pessoa, casco e tipo; um estorno por lançamento; imutável),
    gravada **mesmo quando o casco não controla estoque** (aí não há movimento de estoque de onde estornar). O `saldos_vasilhame_pessoas` é
    a soma dela; o cancelamento, o `recalcular-saldos` e o extrato do F3-B50 leem dela;
  - `venda.finalizada` **v3** (`anunciada: false`; as `versoes` 1 e 2 continuam anunciadas): `emprestados > 0` exige a pessoa, lança o
    movimento e o comodato. **A v1 e a v2 com `emprestados > 0` continuam recusadas** (`versaoOrigem < 3`, no lugar da recusa de hoje no
    `prepararVenda`, que não olha a versão), para um evento parado em `erro` não virar comodato no Reprocessar;
  - `vasilhame.movimentado` **v2** (`anunciada: false`): `baixa_comodato` com a entrada dos vazios e o abatimento **comutativo**; a v1 com
    `baixa_comodato` continua recusada. O contrato da v2 já nasce com os **três** destinos (`entrada`, `baixa_comodato`, `vale`), para não
    precisar de outra versão; o handler recusa o `vale` até o F3-B49;
  - **alerta** `VASILHAME_COMODATO_NEGATIVO` (o nome que vale, no lugar do `VASILHAME_COMODATO_DIVERGENTE`), um aberto por pessoa e casco;
    abre com o saldo abaixo de 0 e **se fecha sozinho** quando ele volta a ≥ 0;
  - **cancelamento** pela F3-Q14 (D85) **no núcleo** (`vendas/estorno-venda.ts`): `VASILHAME_EMPRESTADO` → `ESTORNO_VASILHAME_EMPRESTADO`
    no `ESTORNO_DO_MOVIMENTO` e o abatimento do saldo da pessoa junto do `estornarEstoqueDaVenda`, para o `venda.cancelada` forma A
    (`sync/handlers/cancelamento.ts`) e o cancelamento pelo ERP (`vendas/cancelamento-erp.ts`) usarem a mesma regra. O empréstimo volta
    **sempre** (D203): a `pdv.cancelamento_devolve_vazios` só vale para os vazios trazidos. A forma B não gera comodato. A prévia do ERP
    (`PreviaCancelamentoVenda`, `CancelarVenda.tsx`) avisa "recolher N cascos do cliente";
  - **o devedor não some do caixa:** motivo novo `comodato` em `MOTIVOS_RELEVANCIA_LOJA`, com `loja_id` nulo (o cliente devolve em
    qualquer loja), mantido pelo `recalcularRelevancia` enquanto houver saldo diferente de zero, com a rede de segurança no
    `expirarRelevancias`; a `compra` pode expirar sem levar a pessoa. O espelho do PDV não tem CHECK do motivo: o caixa antigo aceita a linha;
  - `DELETE /pessoas/:id` recusa quem tem saldo de comodato **maior que zero** ("inative o cadastro"), como já faz com as parcelas;
  - `recalcular-saldos` confere também `saldos_vasilhame_pessoas` contra a soma de `movimentos_comodato` (e a corrige com `--corrigir`);
  - especificações: MD 3.5.4, 3.5.6, 7.3, a tabela de eventos e a tabela nova; SYNC 9.26, 10.1, 10.2, 10.4 e a lista de alertas; PDV
    10.12; ERP 7.2 e a tabela dos tipos de movimento.
- **Migrações:** empresa, **a próxima livre na hora do bloco, conferida** (nome sugerido `comodato`): `movimentos_comodato` com
  `fn_versao_local` e `fn_protege_imutavel` (não desce, fora do `Esquema.g.cs`) e o `ck_pessoas_relevancia_loja_motivo` com `comodato`.
  Leve: tabela vazia e um CHECK.
- **Testes:**
  - **a conta da loja:** 6 cheias, 4 cascos trazidos e 2 emprestados → vazios +4 (**o empréstimo não muda os vazios**), casco no tipo
    padrão −2, saldo do cliente 2 no pull de `pessoas`; a baixa dos 2 → vazios +6 e saldo 0, igual à contagem física;
  - **ordem inversa entre dois caixas** (a baixa chega antes do empréstimo: saldo final 0, o alerta aberto enquanto negativo e fechado
    depois); duas baixas concorrentes; repetição do evento não lança de novo;
  - **cancelamento pelo caixa e pelo ERP, com a chave dos vazios ligada e desligada**: o empréstimo volta nos quatro casos; cancelar depois
    da baixa deixa o saldo negativo com o alerta;
  - casco que **não controla estoque**: o saldo sobe, desce e volta no cancelamento; cliente mesclado; compensação do Definir;
  - v1 e v2 com `emprestados > 0` recusadas no push **e no Reprocessar**; as duas versões novas fora de `versoes_schema`;
  - relevância: a `compra` com mais de 12 meses expira e a pessoa com saldo continua descendo, inclusive na **loja 2**, onde nunca
    comprou; com o saldo 0 a linha `comodato` sai; exclusão recusada com saldo e aceita sem;
  - `recalcular-saldos` idêntico, inclusive o saldo do comodato, e a divergência forçada corrigida; PostgreSQL 16 e 18; a matriz do
    F3-B37A com o cliente de comodato no `servidor.ts`.
- **Pronto:** a Definição de pronto do comodato do lado da nuvem.
- **Depende de:** F3-B4, F3-B2, F3-B11, F3-B37 (o alias).
- **[Feito (F3-B39)]** README da API › decisão 266 e README do ERP › decisão 118; migração `0032_comodato`. A v3 da venda é
  o mesmo schema da v2 (o contrato já pedia a pessoa com `emprestados > 0`): só o handler muda, pela `versaoOrigem`. A v2 do
  vasilhame confere só a forma do vale (o conteúdo das linhas fica para o F3-B49). O `VASILHAME_EMPRESTADO` só sai com o casco
  que controla estoque; o comodato é gravado sempre. A relevância `comodato` fica com o saldo diferente de zero (o negativo
  também); a exclusão só trava com o saldo maior que zero. O empréstimo que chega depois da exclusão (a venda parada num caixa
  sem internet, que a nuvem não enxerga) entra e abre o alerta `VASILHAME_COMODATO_PESSOA_EXCLUIDA`, que se fecha sozinho com o
  saldo ≤ 0. O `recalcular-saldos` não confere o comodato com `--estoque`. A 0032 tem o teste próprio (`migracao-comodato.test.ts`).

#### F3-B40 – Comodato no caixa: emprestar, termo em 2 vias e baixa — conforme a F3-Q13
- **Tamanho:** M · **Rigor:** completo (migração local, sincronização)
- **Entregas:**
  - tabela local `cascos_emprestados_venda` (venda, item cheio, casco, quantidade, valor de referência). Hoje o caixa calcula "trazidos =
    devidos − cobrados" (`Venda.Cascos`): sem gravar o empréstimo, a venda recuperada mandaria os 2 emprestados como **devolvidos**.
    A conta passa a ser devidos = trazidos + cobrados + emprestados, e o `ResumoVasilhame` leva os emprestados e o cliente;
  - "Emprestar cascos" no diálogo de cascos, para os faltantes (todos ou parte), com cliente identificado, `pdv.vasilhame_comodato`,
    `pdv.vasilhame.comodato` e o limite da F3-Q13 (acima, liberação `comodato`), conferido ao emprestar e de novo ao concluir a venda;
    auditoria `comodato_emprestado`;
  - **o empréstimo acompanha a venda:** mudar a quantidade do item cheio pergunta de novo; cancelar o item o desfaz; **trocar ou retirar o
    cliente volta o empréstimo a casco cobrado**, com aviso; no cancelamento o caixa orienta recolher os cascos;
  - "Termo de empréstimo de vasilhame" (PDV 19.3) pela `FilaImpressao`, tipo `vasilhame_termo`, `Vias = 2`: nome, CPF mascarado
    (`***.456.789-**`), código do cliente só quando já veio da nuvem, cascos, valor de referência, assinatura e a linha "Documento não
    fiscal";
  - `F11` › `V` com "baixa do comodato" quando o cliente tem saldo, até o saldo estimado; o que passar entra à parte, no destino `entrada`;
  - **saldo estimado** (fórmula nova na MD 4.5, com a regra "refletido" de lá, mostrado no mínimo 0), **agrupado pelo id definitivo** do
    cliente (`pessoas_locais.pessoa_id_final` ou `pessoas_aliases`): o recém-criado no caixa que a nuvem mesclou não volta a zero;
  - `Sync/Recuperacao/ReidratacaoLocal.cs` repõe a tabela pelo bloco `vasilhames` (uma linha por casco, sem o item cheio, que o payload
    não traz);
  - tudo só com a v3 anunciada: emprestar com `RecursoDisponivel("venda.finalizada", 3)` e a baixa com `RecursoNuvem.ComodatoR4`
    (`vasilhame.movimentado` v2); sem elas, o caixa grava as versões de hoje.
- **Migrações:** **EF só local** (`cascos_emprestados_venda`), sem volta de cursor.
- **Testes:** Core (faltantes → emprestados, em parte e todos; recusa sem cliente; limite e liberação); **queda no meio da venda e suspender
  e recuperar** com 2 emprestados (o evento sobe com `emprestados` 2 e `devolvidos` certos); quantidade do item cheio mudada, item
  cancelado, cliente trocado e retirado; impressão das 2 vias, com cliente local e da nuvem; o estimado com evento aplicado e ainda não
  puxado; **criar o cliente offline, emprestar 6, mesclar e tentar emprestar mais** (pede o supervisor antes e depois do pull); reidratação;
  sem a v3 anunciada a opção não aparece; e2e-sync com empréstimo e baixa.
- **Pronto:** os critérios [PDV-2] da 10.12 num caixa de teste.
- **Antes de ligar na loja:** o tratamento fiscal da remessa em comodato segue **com o contador** (F3-Q13; PDV 35, item 4). Não impede o
  bloco, porque o recurso nasce desligado e nada fiscal é emitido; o roteiro da R4 (F3-B53) diz que o dono só liga
  `pdv.vasilhame_comodato` depois do "ok" dele, com todos os caixas na 0.15.0 e a mínima marcada.
- **Depende de:** F3-B39, F3-B38.
- **[Feito (F3-B40)]** README do PDV › decisão 130; migração EF `20261225171413_CascosEmprestados` (só local, com a coluna
  `saldo_liberado_ate`: o saldo até o qual o supervisor liberou, para a conferência da conclusão não pedir de novo). Na
  demonstração, sem handshake, a venda com empréstimo grava a v3. A venda que nunca teve empréstimo não consulta a tabela. A
  baixa sugere o saldo do casco e manda o excedente como `entrada` sem a pessoa. No shared, a liberação `comodato` passou às
  que o PDV gera (`ACOES_LIBERACAO_VENDA` e a conferência). A baixa do `F11` › `V` também com o caixa livre (a devolução
  avulsa: o diálogo busca o cliente, sem exigir a venda). Testes de tela também da conferência no F10 e na conclusão, do
  termo do cliente local pelo serviço, do cliente criado offline com 6 emprestados, mesclado e pedindo o supervisor antes e
  depois do pull, e da orientação de recolher no cancelamento. Fica para o F3-B53 o e2e-sync com empréstimo e baixa contra
  a API: a API já aplica a v3 e o vasilhame v2 sem o anúncio (`anunciada: false` só os tira do `versoes_schema`), mas com o
  handshake de verdade o caixa só grava a v3 anunciada; o ensaio `ReleaseR4E2ETests` do F3-B53 cobre o contrato ponta a
  ponta, com o anúncio, a 0.15.0, o empréstimo e a baixa no F11 › V (a v2, com o excedente na v1). A trava da chave
  `pdv.vasilhame_comodato` fica com a integração do F3-B12 (`parametros-pdv.test.ts`, "trava dura por versão"): o
  servidor do ensaio liga as chaves antes de existir terminal.

### PR-25 – Vales e trocas: nuvem

**Vale para o PR inteiro** (revisão de 24/12/2026):
- **Ordem:** depois do PR-24, por causa da v3 do `venda.finalizada` (F3-B39). Se o PR-25 passar na frente, o F3-B42 cria a v3 vazia
  (schema, upcast da v2 e `anunciada: false`) e o F3-B39 a completa.
- **Nada fica utilizável no caixa:** os handlers de `vale.*` e `troca.registrada` e a v3 entram com `anunciada: false` até o F3-B53; o
  0.13.0 e o 0.14.0 não lançam a forma `vale` nem gravam os tipos novos.
- **O que muda no dia do merge** (o merge é a implantação, D119; vai no corpo do PR): no ERP, só o texto do cancelamento da venda com
  pagamento em vale, que ainda não existe; nenhum menu nem chave nova; no caixa atual, nada. O PR tem migração (índice em
  `pagamentos_venda`): o merge se libera **depois das 17h**, para o vigia implantar após a meia-noite.
- **Migração e decisões:** uma migração só, com o número livre na hora do bloco, conferido no `apps/api/drizzle/empresa`; as decisões dos
  READMEs, idem.
- **Compatibilidade:** além dos checks, o job `compatibilidade` do `scripts/verificar-local.sh` (F3-B37A; sem ele, o
  `test/e2e-pdv/compatibilidade.sh pdv-v0.13.0 pdv-v0.14.0` à mão). O `test/e2e-pdv/servidor.ts` já semeia um vale ativo; ganha só
  uma venda do caixa com `devolucao = 'parcial'` em `vendas_status_pdv`, para provar que o caixa instalado recebe a linha nova e segue
  vendendo. O vale com saldo negativo e o cancelado **ficam fora** do e2e (o `PontaAPontaTests` da tag pdv-v0.14.0 confere exatamente
  um vale no espelho; nota do F3-B45 e README da API › decisão 271): a cobertura deles é só a do PDV da árvore (`AplicadorPullTests`),
  não a do caixa instalado, e o corpo do PR diz isso. O resultado vai na tabela do corpo do PR.
- **Decisões desta revisão:** D212 a D223 (roadmap §16; `docs/planos/decisoes-do-dono.md`).

#### F3-B41 – Vales: `vale.*`, saldo e alertas (SYNC 9.17; MD 3.13.2)
- **Tamanho:** G · **Rigor:** completo (dinheiro, concorrência, migração)
- **Entregas:**
  - contratos v1 `vale.emitido` (só a **emissão avulsa**, `origem_tipo = 'manual'`), `vale.utilizado` (só o **resgate em dinheiro**, com
    `devolucao_troca` sem `troca_id`; nunca pagamento de venda) e `vale.cancelado` (vale do próprio terminal na sessão aberta), com
    `saldo_local_antes`, em `CONTRATOS_EVENTOS` e nas fixtures; handlers com `anunciada: false`;
  - `vales.saldo` = Σ movimentos e `status` derivado (F3-Q17); o código de conferência (F3-Q25) guardado só como resumo
    (`conferencia_hash`; fora do formato do `resumoConferenciaValeValido`, `PAYLOAD_INVALIDO`);
  - **trava do vale:** `select … for update` na linha do vale antes de inserir o movimento e recalcular o saldo. A gravação dos eventos já
    é em fila (todo evento pega a 7300001 da empresa antes do `aplicar`, `aplicarEvento` em `sync/aplicacao.ts`); quem corre com ela são
    as **rotas online** (F3-B45), que gravam `reservas_vale`, que não desce, e não pegam a 7300001. Regras: o saldo e o status do vale só
    se leem no `aplicar`, com a linha travada, nunca no `preparar` (que roda fora da trava); a ordem é sempre **o vale antes da reserva**,
    e com mais de um vale na venda, pela ordem do id;
  - **vale desconhecido** (de outro terminal, ainda não chegado, ou perdido numa restauração do banco): o fato é gravado (o pagamento da
    venda no F3-B42, o `movimentos_caixa` no resgate) **sem** `movimentos_vale`, cuja FK para `vales` levaria o evento a `erro`, e abre
    `VALE_DESCONHECIDO` (aviso), **um por fato** (`vale_desconhecido:<pagamento_venda_id>`; no resgate,
    `vale_desconhecido:<movimento_vale_id>`), com o vale, o valor, a hora, o usuário e o `evento_id` em `dados`. Quem insere o vale
    (`vale.emitido`, `troca.registrada` e, no F3-B49, o `vasilhame.movimentado` v2) chama
    `lancarUtilizacoesPendentes` na mesma transação: lança as utilizações pendentes, recalcula o saldo e fecha os alertas. Os pagamentos
    saem de `pagamentos_venda.vale_id` (só os de venda não cancelada que nasceu na v3, pela `eventos_recebidos.versao_schema`); os
    resgates, dos `dados` do alerta, mesmo já fechado à mão;
  - **código do vale:** formato ou dígito verificador errado, ou loja e caixa diferentes dos do terminal, é defeito do caixa:
    `PAYLOAD_INVALIDO`. Código já usado por **outro id** (caixa restaurado de um backup, com a sequência atrasada): erro próprio
    `VALE_CODIGO_DUPLICADO` (`uq_vales_codigo` em `UNICIDADES_COM_CODIGO`), nunca `AGREGADO_DIVERGENTE`, com a ação **"Aplicar com novo
    código"** na fila de decisão: grava o vale com o mesmo id e o próximo código do caixa `00` da loja (`numeracoes` tipo `vale`), sem
    `conferencia_hash` (o resumo é do código antigo), com o código original na auditoria e no `resultado`; a tela diz para entregar ao
    cliente o código novo. Vale também para o `troca.registrada` (F3-B43) e para o
    `vasilhame.movimentado` v2 com destino `vale` (F3-B49), que senão parariam inteiros e reteriam o que depende deles;
  - alertas só **gravados** aqui: `VALE_SALDO_NEGATIVO` (com as vendas) e `VALE_INVALIDO_UTILIZADO`, **críticos**, e
    `VALE_DESCONHECIDO`, aviso. A entrada dos críticos no painel do Início (`TIPOS_ALERTA_PAINEL`), o link para
    `/vendas/vales`, a permissão (`vendas.ver`, e não `terminais.ver`) e o fechamento pela tela são do **F3-B50**; até a R4 nenhum caixa gera
    vale, então nada se perde.
- **Arquivos:** `apps/api/src/sync/handlers/vales.ts` (novo) e o catálogo de handlers, `apps/api/src/sync/erros.ts`,
  `apps/api/src/terminais/fila-decisao.ts`, `apps/erp-web/src/paginas/terminais/FilaDecisao.tsx`,
  `packages/shared/src/{terminais.ts,sync/eventos.ts}`, `apps/api/src/database/empresa/schema/vendas.ts`.
- **Migrações:** uma, a próxima livre na hora do bloco, conferida: índice parcial `ix_pagamentos_venda_vale_id` em
  `pagamentos_venda (vale_id) where vale_id is not null` (nenhuma coluna nova: o `Esquema.g.cs` não muda).
- **Testes:** emissão avulsa; resgate em dinheiro; cancelamento; **push × reserva ao mesmo tempo no mesmo vale** (nenhuma das duas lê o
  saldo velho, sem deadlock; a rota usada é a função da reserva do F3-B45 ou, até lá, uma transação de teste com a mesma ordem) e dois
  pushes simultâneos de terminais diferentes; **resgate antes da emissão** (dois resgates do mesmo vale desconhecido: dois alertas; o vale
  chega, os dois são lançados e os alertas fecham, também com um deles fechado à mão); **caixa restaurado de backup com a sequência do
  vale atrasada** (`VALE_CODIGO_DUPLICADO`, "Aplicar com novo código", os eventos dependentes liberados); código de outra loja recusado;
  vale cancelado usado; reaplicar não baixa duas vezes; recálculo do saldo = Σ.
- **Pronto:** o saldo do vale é a soma dos movimentos em qualquer ordem de chegada e em qualquer concorrência.
- **Depende de:** F3-B4, F3-B5, F3-B1.

#### F3-B42 – Vale como pagamento na v3 e o estorno no cancelamento (SYNC 10.1, 10.4, 14.4)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro)
- **Entregas:**
  - v3 do `venda.finalizada` (a versão é criada no F3-B39): pagamento `tipo_forma = vale` gera `utilizacao` (−) pelo
    `uq_movimentos_vale_pagamento` e consome a reserva; com o vale desconhecido, a regra do F3-B41. **A v1 e a v2 com pagamento `vale`
    continuam como hoje** (gravam o pagamento e não baixam vale nenhum: a forma é indisponível no 0.14.0 e nos anteriores); a baixa só com
    `ctx.versaoOrigem >= 3`, inclusive no Reprocessar;
  - `venda.cancelada` **forma A** e o cancelamento pelo ERP (F3-B11): `estorno_utilizacao` por pagamento (na utilização ainda pendente, o
    alerta fecha e nada é lançado); **forma B** (venda em andamento cancelada): só libera as reservas ativas dos pagamentos da venda; o
    `CANCELAMENTO_DUPLO` não devolve o vale duas vezes;
  - **cancelamento no caixa:** o pagamento em vale da venda v3 só aceita `estorno = 'vale_restituido'` (ou `transferido`), e
    `vale_restituido` só vale na forma `vale` (`estornoCombina`): o vale nunca volta também em dinheiro;
  - **cancelamento pelo ERP:** a forma de devolução passa a valer só para **o total menos os pagamentos em vale** (`exigeFormaDevolucao`):
    a venda paga só com vale não pede forma, e a mista pede só para o resto. A prévia ganha o valor que volta ao vale e o valor a devolver,
    e o modal mostra "R$ X voltam ao vale" e "Devolver R$ Y ao cliente"; a auditoria grava os dois. Sem isso o registro diria que o cliente
    recebeu o total e também o vale, e a Fase 4 herdaria a devolução em dobro.
- **Arquivos:** `apps/api/src/sync/handlers/{vendas.ts,cancelamento.ts,vales.ts}`,
  `apps/api/src/vendas/{cancelamento-erp.ts,estorno-venda.ts}`, `packages/shared/src/vendas.ts` (`PreviaCancelamentoVenda`),
  `apps/erp-web/src/paginas/vendas/CancelarVenda.tsx`.
- **Migrações:** nenhuma.
- **Testes:** uso parcial e total; **o mesmo vale em dois caixas offline: saldo negativo e o alerta (Definição de pronto)**; a venda
  chegando **antes** do vale (o movimento é lançado quando ele chega; se a venda foi cancelada antes, nada é lançado); o mesmo pagamento
  chegando pela venda e por um `vale.utilizado` forjado baixa uma vez só; a v1 e a v2 com pagamento em vale, pelo upcast e pelo
  Reprocessar, não baixam; cancelamento devolve (caixa A e ERP) e a forma B libera a reserva; **venda mista e venda paga só com vale
  canceladas pelo ERP** (prévia, forma pedida ou não, auditoria); vale devolvido em dinheiro recusado; reaplicar não baixa duas vezes;
  vitest do modal.
- **Pronto:** o cenário da Definição de pronto "vale em dois caixas offline" passa em integração com dois terminais.
- **Depende de:** F3-B41, F3-B11, F3-B39 (a v3).

#### F3-B43 – `troca.registrada` com a venda de origem conhecida (SYNC 9.16, 10.1; PDV 23; MD 3.13.1)
- **Tamanho:** G · **Rigor:** completo (estoque, dinheiro)
- **Entregas:**
  - contrato v1 e fixtures das 3 resoluções; handler `trocas.ts` (`anunciada: false`): `trocas`/`itens_troca`; o vale da troca **dentro**
    do evento (vale-troca e troca imediata; nunca `vale.emitido`), gravado pela mesma função do F3-B41 (código, conferência, utilizações
    pendentes); `devolucao_troca` em `movimentos_caixa`;
  - `TROCA_PDV` pelo `lancarDocumento` no tipo vendável ou no `avaria` (F3-Q22, sem entrada seguida de saída), ao custo do item de origem e
    no lote da origem (Padrões; com a saída dividida em FEFO, o lote que `partesDevolvidas` do F3-B10 dá a mais com o devolvido acumulado,
    para o cancelamento estornar os lotes que a troca não devolveu);
  - **complemento do item devolvido:** só o valor (está no preço do item); os insumos e o vinculado do complemento **não voltam** ao
    estoque, como a ficha técnica (D93);
  - **casco cobrado não entra na troca** (D219): a devolução de casco segue pelo `F11` › V, em dinheiro ou vale (D86,
    F3-B49). O caixa não oferece a linha (F3-B47); se a nuvem receber uma, aplica, com a entrada no `vasilhame_vazio` (o que voltou é um
    vazio, não mercadoria), e abre `TROCA_COM_CASCO`;
  - `quantidade_devolvida` limitada com `TROCA_ACIMA_DO_VENDIDO`; `vendas.devolucao`; `registrarStatusPdv` quando a venda é de outro
    terminal; `trocas.venda_nova_id` preenchida pelo handler da venda que paga com o vale da troca; dependências (sessão; venda de origem
    do mesmo terminal); regra do restante na devolução parcial;
  - **relatórios:** este bloco só grava os dados. O abatimento das devoluções e o Tipo "Trocas" (Vendas geral, Produtos vendidos, Produtos
    x Clientes, Curva ABC, Evolução, lucro e Início), que a ERP 16 dava a este bloco, saem no **F3-B50A** (PR-26),
    **antes da R4** (D221), com a devolução no **dia operacional da troca** (o da sessão; no ERP, o de `ocorrida_em` pelo corte da loja), em linha
    própria, sem mexer no dia da venda original. Até lá nenhum caixa registra troca, e os relatórios continuam certos.
- **Arquivos:** `apps/api/src/sync/handlers/trocas.ts` (novo), `apps/api/src/sync/handlers/vendas.ts`,
  `packages/shared/src/sync/eventos.ts`, `packages/shared/testes/sync/`.
- **Migrações:** nenhuma.
- **Testes:** troca total e parcial com desconto rateado; avaria; combo; **item com complemento** (o complemento não volta); linha de casco
  forjada (vazio e alerta); duas trocas concorrentes do mesmo item; venda do caixa 1 trocada no caixa 2; dinheiro com a apuração nos
  vetores `caixa.apuracao.vetores.json`; troca imediata com o vale usado na venda seguinte e o **restante como saldo do mesmo vale**
  (nenhuma emissão em dobro); troca com o código do vale repetido (`VALE_CODIGO_DUPLICADO` e a resolução na fila); **troca com vale-troca
  e uso do vale em outra loja (Definição de pronto)**; `recalcular-saldos` idêntico.
- **Pronto:** a Definição de pronto "troca com vale-troca e uso do vale em outra loja; estoque e caixa corretos" passa em integração.
- **Depende de:** F3-B42, F3-B10, F3-B14.
- **[Feito (F3-B43)]** README da API › decisão 269; migração `0034_trocas_venda_nova` (só o corpo do
  `fn_trocas_transicao`: a `venda_nova_id` cancelada dá lugar à venda refeita do "Cancelar e refazer"). A entrada sai dos
  movimentos `VENDA_PDV` do item de origem (no lote e ao custo de cada um, pela conta do `partesDevolvidas`), e não do
  `itens_venda.custo_unitario`, que soma os complementos e a ficha; o lote que não vale no estoque da troca (outra loja)
  fica nulo, e o `lote_id` do item da troca segue a regra da venda (`loteDoItem`). O que passa do vendido entra no
  estoque, sem lote, ao custo da saída (D283, padrão até a confirmação do dono), com o `TROCA_ACIMA_DO_VENDIDO` (também
  acima do líquido do item). A troca sem
  venda de origem (vale) já entra pelo custo médio; a venda de origem desconhecida e a cancelada ficam recusadas até o
  F3-B44. A devolução de troca do vetor `caixa.apuracao.vetores.json` passou a vir do `troca.registrada` em dinheiro.
  Ficam para o fim do PR as linhas novas do `servidor.ts` do e2e (vale com saldo negativo, cancelado e a venda com
  devolução parcial).

#### F3-B44 – Troca: origem desconhecida, venda cancelada e o acerto posterior
- **Tamanho:** M/G · **Rigor:** completo (estoque, dinheiro)
- **Entregas:**
  - **origem de outro terminal ainda desconhecida:** aplica com `TROCA_ORIGEM_DESCONHECIDA` (custo médio atual, sem lote); quando a venda
    chega, a `quantidade_devolvida` e o `vendas.devolucao` são acertados e o `registrarStatusPdv` avisa o caixa dela. **A diferença por
    lote é aceita** (D217): se essa venda for cancelada depois, o total do produto fecha, mas um lote pode ficar baixado
    com a entrada equivalente sem lote; o alerta explica e diz para corrigir o lote por acerto no ERP; sem reclassificação automática;
  - **troca de venda cancelada** (pelo ERP ou pelo caixa): aplica a parte financeira, não dá a entrada já devolvida pelo estorno e abre
    `TROCA_DE_VENDA_CANCELADA`;
  - **cancelamento de venda com troca** (caixa, **forma A**; a B nunca foi finalizada e não tem troca nem estoque): estorna só o vendido
    menos o devolvido (núcleo do F3-B10). O caixa que não lê o `vendas_status_pdv` (0.13.0 e anteriores), ou o 0.14.0 que ainda não o
    recebeu, cancela a venda **inteira** e devolve 100% a quem já ficou com o vale ou o dinheiro da troca: o `venda.cancelada` com
    `quantidade_devolvida > 0` aplica e abre `CANCELAMENTO_DE_VENDA_COM_TROCA` (**crítico**), com o valor que o caixa devolveu, a troca e o
    vale. Prevenção: a consulta do F3-B45 antes de cancelar, no 0.15.0, e **todos os caixas da loja no 0.14.0 ou acima antes da primeira
    troca**, no roteiro da R4 (F3-B53);
  - **complemento no núcleo do estorno:** `quantidadesDevolvidas` passa a trazer também cada `itens_venda_complementos.id` com o vendido e o
    devolvido do **item pai**; hoje ela só conhece o id do item, e o complemento (cujo movimento leva o id da linha dele) voltaria inteiro
    ao estoque no cancelamento do item já trocado;
  - **troca sem venda de origem** (F3-Q21, D92: só vale): o bloqueio do dinheiro é do caixa (F3-B47); a nuvem que receber uma em dinheiro
    aplica (o dinheiro já saiu da gaveta) e abre `TROCA_SEM_ORIGEM_EM_DINHEIRO`, nunca recusa.
- **Arquivos:** `apps/api/src/sync/handlers/{trocas.ts,vendas.ts,cancelamento.ts}`, `apps/api/src/vendas/estorno-venda.ts`.
- **Migrações:** nenhuma.
- **Testes:** troca antes da venda de outro caixa; essa venda chegando e **depois** sendo cancelada, conferindo `saldos_lote` além do total
  do produto (o desvio aceito, com o alerta); troca chegando depois do cancelamento pelo ERP; cancelamento pelo caixa de venda já trocada
  (os dois sentidos), com o **payload do 0.13.0**, e o alerta crítico com os valores; **item com complemento trocado, parcial e total, e
  depois cancelado**; troca sem origem em dinheiro aplicada com o alerta; `recalcular-saldos` idêntico em todos.
- **Pronto:** nenhuma ordem de chegada dá entrada dupla no estoque, e toda devolução em dobro ao cliente abre alerta.
- **Depende de:** F3-B43.
- **[Feito (F3-B44)]** README da API › decisão 270; sem migração. A situação da venda de origem se decide com a linha
  travada (a que chegou ou foi cancelada entre o `preparar` e a trava é lida de novo). A origem desconhecida entra pelo
  custo médio, sem lote, com o `TROCA_ORIGEM_DESCONHECIDA`; o acerto quando a venda chega fica em
  `sync/handlers/trocas-acerto.ts` (o handler da venda soma as trocas registradas, grava o devolvido e a devolução, e a
  projeção desce ao caixa dela; acima do vendido, um `TROCA_ACIMA_DO_VENDIDO` por venda). Na venda cancelada o devolvido
  também é gravado (a troca seguinte o lê) e só o que passa do vendido entra (D283). O `CANCELAMENTO_DE_VENDA_COM_TROCA`
  leva o total, a gaveta, o vale, as trocas e o valor em dobro. As linhas novas do `servidor.ts` do e2e continuam para o
  fim do PR.

#### F3-B45 – Consultas e reservas online de vale, e a busca da venda para a troca (SYNC 14.4, 1.4)
- **Tamanho:** G · **Rigor:** completo (concorrência, dinheiro, LGPD)
- **Entregas:**
  - **vale:** `GET /sync/consultas/vales/:codigo` (id, status, saldo, disponível, validade, `versao` e `exige_conferencia`; **nunca** o
    `conferencia_hash`), `POST /sync/consultas/vales/:id/reservar` (`for update` no vale, 409 `SALDO_INSUFICIENTE`),
    `PUT …/reservas/:pagamento_venda_id/em-uso` (até `pdv.dias_max_offline`, 7 dias se nula — D35) e
    `DELETE …/reservas/:pagamento_venda_id`; os três que gravam com o F3-B6 e o limite de taxa. Eles travam o vale antes da reserva e
    **não** declaram `travaVersao`, porque só gravam `reservas_vale`, que não desce (rota futura que grave tabela que desce declara, e a
    7300001 vem antes da linha de `requisicoes_terminal`, decisão 225 da API); tarefa por minuto que expira as reservas (TTL 10 min);
    `reservas_vale_em_uso` opcional no heartbeat;
  - **conferência no uso online** (D96): o `POST …/reservar` recebe `conferencia` e a API a confere (`conferirCodigoConferenciaVale`, antes
    de travar o vale) quando `pdv.vale_exige_conferencia` vale na loja do terminal e o vale tem `conferencia_hash`; ausente ou errada, 422
    `CONFERENCIA_INVALIDA`, sem reserva. São só 10.000 combinações: **5 erros por vale e 10 por terminal em 15 min** → 429 `LIMITE_TAXA`
    com `Retry-After`, conferido antes do resumo. O erro desfaz a transação da idempotência, então o contador (na memória da instância,
    como os outros limites) e a auditoria `vale_conferencia_recusada` (reservada ao servidor) são gravados **fora** dela;
  - **estado da venda antes de cancelar ou trocar** (D143, item 6): `GET /sync/consultas/vendas/:id/estado`, só de venda **do próprio
    caixa** do terminal (outra ou ainda não recebida: 404 `NAO_ENCONTRADO` com `detalhes.venda_id`, para não se confundir com a rota que a
    API antiga não tem): status, `devolucao` e a `quantidade_devolvida` por item, sem dado de cliente, com o prazo de 3 s do
    `TemposLimiteSync.Consulta`. O F3-B47 a usa antes de trocar **e** de cancelar; sem resposta, segue pelo que o caixa sabe;
  - **busca da venda para a troca:** `GET /sync/consultas/vendas/busca?codigo_ct=` | `loja=&caixa=&numero=` | `cpf=` na empresa (F3-Q23), só
    os campos da troca, sem custo. O número só é único por loja e caixa: `numero` **exige** os dois (o CT já traz os três). O CPF acha tanto
    o `cpf_cnpj_nota` quanto a venda do cliente cadastrado com ele;
  - **limites de privacidade** em toda consulta por cliente: só a janela de `pdv.dias_validade_cupom_troca`, no máximo 20 resultados, CPF
    mascarado na resposta, limite de taxa por terminal, e a auditoria `consulta_cliente` (ação nova, em `ACOES_AUDITORIA_SO_SERVIDOR`,
    com o rótulo em `ROTULOS_ACAO_AUDITORIA`), com o CPF **mascarado** e o operador informado pelo caixa (só como registro, sem
    autoridade); os links de `vales` e `trocas` na tela de Auditoria são do F3-B50;
  - **custo da busca:** a consulta por CPF parte da janela de dias pelo `ix_vendas_loja_finalizada`, loja a loja, e é medida na massa de
    carga dos relatórios (`carga:relatorios-vendas`); a meta é p95 até 1 s, com folga no prazo de 3 s do caixa. Acima dela, índice parcial
    em `vendas (cpf_cnpj_nota, finalizada_em) where cpf_cnpj_nota is not null`;
  - contratos no zod e no `Protocolo/Contratos.cs`, os códigos novos em `CODIGOS_SYNC`; SYNC 1.4, 14.4, 20.4 e 21.1, MD 3.13.2, PDV 16.11 e
    23.1 e ERP 15.4.4 corrigidas para as rotas; **o prazo de cada tentativa das reservas no balcão** (pendência do F3-B6: hoje o
    `ChamadaOnline` usa o `TemposLimiteSync.Outras`, 30 s, e o pior caso das 3 tentativas é ≈ 91 s), com um teste que o fixe.
- **Arquivos:** `apps/api/src/sync/{consultas.ts,sync.controller.ts,erros.ts,heartbeat.ts,online/}`,
  `packages/shared/src/{enums.ts,auditoria.ts,sync/contratos.ts}`, `apps/pdv/src/GenesisPDV.Sync/{Cliente,Protocolo}/`.
- **Migrações:** nenhuma de saída; se a medição pedir o índice do CPF, ele entra **na mesma migração do F3-B41**, refeita pelo drizzle-kit
  (o PR ainda não foi à produção).
- **Testes:** duas reservas de R$ 3 num vale de R$ 4,50 (a segunda 409); reserva ao mesmo tempo que o push de uma venda com o vale; reserva
  sem em-uso vence (relógio injetado); em-uso pelo heartbeat; repetição com o mesmo `X-Requisicao-Id` (em sequência e ao mesmo tempo);
  **conferência** ausente e errada, limite estourado por vale e por terminal (com a auditoria gravada e a reserva não), vale sem hash e
  chave desligada; o hash fora de toda resposta; estado da venda do próprio caixa, de outro caixa e ainda não recebida; outra empresa
  recusada; `numero` sem loja e caixa 400; busca por CPF da nota e do cliente cadastrado, fora da janela vazia, acima do limite de taxa
  429, CPF mascarado na resposta e na auditoria; 404 numa API antiga tratado no Sync.Tests.
- **Pronto:** critério 23.3 "vale-troca do caixa 1 aceito no caixa 2 online, saldo parcial" do lado da API, com os 4 dígitos conferidos.
- **Depende de:** F3-B6, F3-B41, F3-B43 (o devolvido por item).
- **[Feito (F3-B45)]** README da API › decisão 271, do PDV › decisão 131; sem migração (a busca por CPF mediu 3 ms na massa
  de carga, contra a meta de 1 s: o índice parcial não foi preciso). As rotas em `sync/online/{vales-online,vendas-online,
  limites-online}.ts`, os contratos em `packages/shared/src/sync/consultas-online.ts` e o cliente `ConsultasOnline` do PDV
  (sem tela). Códigos novos `409 SALDO_INSUFICIENTE`, `409 RESERVA_DIVERGENTE` (o pagamento de outra reserva ou já baixado)
  e `422 CONFERENCIA_INVALIDA`; o limite da conferência conta só o dígito errado, e a recusa (o contador e a auditoria) é
  gravada fora da transação desfeita pelo gancho `RotaOnline.aoFalhar`. A expiração usa `skip locked` (nunca espera uma
  linha travada); o em-uso traz de volta a reserva vencida se o disponível ainda a cobre. O prazo do balcão ficou em 5 s
  por tentativa (pior caso 16 s). Com o fim do PR, o `test/e2e-pdv/servidor.ts` ganhou o status de uma venda do caixa 01
  com `devolucao = 'parcial'` (de uma venda e um terminal revogado inventados); o vale com saldo negativo e o cancelado
  ficaram fora, porque o e2e da tag 0.14.0 confere um vale só no espelho (o espelho não tem CHECK, e o
  `AplicadorPullTests` já aplica o vale de saldo negativo).

### PR-26 – Vales e trocas: caixa e ERP

> **Antes de começar:** o PR-24 (comodato) e o PR-25 (vales e trocas na nuvem) na base do branch: os blocos abaixo usam o
> `vasilhame.movimentado` v2, os `vale.*`, o `troca.registrada`, a v3 do `venda.finalizada` e as reservas online.
> **No dia do merge** (o vigia implanta sozinho, D119) nada novo aparece no caixa instalado (0.13.0 e 0.14.0): a v3 e os tipos
> novos só são anunciados no F3-B53, e os dois já escondem a forma `vale` (fora do `RegrasFormaPagamento.TiposDaFase`). A v1 da
> devolução de cascos e a v1 e a v2 da venda não mudam no servidor. No ERP entram a tela de Vales, as trocas na venda e nos
> relatórios; a emissão de vale pelo ERP fica desabilitada até o anúncio da v3 (F3-B50). O corpo do PR diz isso, com um teste de que
> nenhuma opção nova fica utilizável antes da hora. A matriz de compatibilidade (`apps/api/test/e2e-pdv/compatibilidade.sh`) ganha
> no `servidor.ts` um vale na janela da D90, para provar que o caixa antigo segue vendendo com ele no espelho.
> **Migrações:** onde o bloco tem migração EF, a data dela é posterior às dos PR-23 e PR-24; se algum bloco precisar de uma migração
> Drizzle, usa a próxima livre na hora do bloco, conferida.
> **Decisões desta revisão:** D224 a D231, com a D214, a D215 e a D221 do PR-25 (roadmap §16;
> `docs/planos/decisoes-do-dono.md`).

#### F3-B46 – Vale como pagamento no caixa (PDV 13.3, 16.11; MD 4.3, 4.4.12, 4.5; SYNC 14.4, 22.2)
- **Tamanho:** G (o maior do PR; se crescer demais, o corte é em dois commits, cada um com a sua verificação: primeiro a base local,
  depois o pagamento e o cancelamento) · **Rigor:** completo (dinheiro, migração, sincronização)
- **Entregas – base local:**
  - **migração EF `TrocasVales`, só local e sem volta de cursor:** as tabelas de movimento `trocas`, `itens_troca` e `movimentos_vale`
    (entram em `TABELAS_MOVIMENTO_PDV`, com o `Esquema.g.cs` regenerado e o `migracao-vales-trocas.test.ts` invertido: hoje ele exige que
    fiquem fora), a `alteracoes_adiadas` (MD 4.4.12, que ainda não existe no caixa) e a `vales_tentativas` (só local, abaixo);
  - `movimentos_vale.evento_id` preenchido no caixa com o id do evento do outbox que leva o movimento (o mesmo id do
    `eventos_recebidos`; fora do payload, como já está nas `COLUNAS_FORA_DO_PAYLOAD`): é a junção única do saldo estimado, da purga
    e da linha adiada, seja o agregado a venda, a troca, o vale ou a devolução de cascos. Pagamento de venda ainda sem evento conta como não
    refletido;
  - **saldo estimado do vale:** a regra de "refletido" da MD 4.5, a mesma do `ConsultasVendaLocal.SaldosEstimadosAsync`: confirmado **e**
    (`vales.versao` > `versao_nuvem` **ou** cursor do fluxo `pessoas` ≥ `versao_nuvem_fim`); o `rejeitado` continua descontando e o
    descartado deixa de descontar. O vale emitido no caixa entra em `vales` com `saldo` 0 local, `versao` 0 e
    `criado_localmente = 1`: a emissão conta só pelo `movimentos_vale`, nunca duas vezes (o payload leva o `saldo` da SYNC 9.16);
  - **purga e recarga** (`PurgaJanelas.PurgarValesAsync` e `DescartarCopiaAsync`): não apagam o vale com `movimentos_vale` de evento ainda
    não refletido (hoje só olham o evento cujo agregado é o próprio vale); **linha adiada:** o `AplicadorPull` guarda em
    `alteracoes_adiadas` a linha de `vales` com evento local pendente e a aplica quando ele é confirmado ou descartado;
  - **recuperação do caixa:** `trocas`, `itens_troca`, `movimentos_vale` e a linha local de `vales` entram no `ReidratacaoLocal.Tabelas`, na
    ordem das chaves, com o `venda.finalizada` v3 recriando a utilização do vale. Cada evento novo entra na reidratação no bloco que o cria
    (F3-B47, F3-B48, F3-B49).
- **Entregas – portão e evento:** `RecursoNuvem.OndaR4` (`venda.finalizada` v3) e recursos próprios para `troca.registrada` v1 e `vale.*`
  v1 (o casco usa o `ComodatoR4`, que já existe); a 3 em `FabricaEventos.VersoesVendaFinalizada`, com o `vale_id` do pagamento preenchido
  (hoje fixo em nulo); a forma `vale` liberada **por parâmetro** no `RegrasFormaPagamento.Fluxo` (um fluxo próprio, conferido antes da
  integração da forma), sem entrar no conjunto fixo `TiposDaFase`. **Sem chave nova** para ligar o vale: ele aparece com a v3 anunciada e a
  forma ativa e com "usa no PDV" (desligar a forma na loja desliga o vale), e o ERP mostra o aviso de caixas desatualizados.
- **Entregas – pagamento:** leitura `VC…` pelo `CodigoVale.ConferirVale` (vetores do F3-B5) e os 4 dígitos (F3-Q25), com
  `pdv.vale_exige_conferencia`: o vale que está no espelho é conferido no caixa contra o `conferencia_hash`; o que não está só se usa
  online, e quem confere é a nuvem, na reserva do F3-B45, que recebe os dígitos e **nunca devolve o resumo** (D214; com ele, os 10.000
  códigos se testariam no próprio caixa). Com internet, a reserva leva sempre os dígitos digitados; reserva online com o fallback offline e a
  F3-Q18 (sem resposta, só o vale do espelho); vale vencido com `pdv.troca.fora_prazo` ou liberação (F3-Q17); pagamento ≤ saldo e ≤ falta, sem troco; "Saldo restante do vale"
  no cupom; `VC…` com DV certo lido no **campo de venda** é interceptado como o crachá (`ServicoVenda.ProcessarEntradaAsync`, antes da
  pesquisa), com "Vale: use no pagamento (F10)", só com o recurso da onda.
- **Entregas – limite de tentativas** (pendência da decisão 224 da API: são só 10.000 combinações): 5 erros seguidos dos 4 dígitos no mesmo
  vale bloqueiam o vale neste caixa por 15 minutos, ou até a liberação de quem tem `pdv.troca.realizar` (nos perfis padrão, o Supervisor e
  acima); o contador fica na `vales_tentativas`, resiste à reabertura do app e zera no acerto; o `CONFERENCIA_INVALIDA` da nuvem conta como erro também aqui; ação de auditoria nova
  `vale_conferencia_bloqueada` (o vale, nunca os dígitos), em `ACOES_AUDITORIA_FASE3` e no `CatalogosNuvem.AcoesAuditoriaFase3` pela
  `OndaR4`.
- **Entregas – cancelamento da venda paga com vale (PDV 13.3):** `EstornoPagamento.ValeRestituido` e, no `RegrasEstorno.Opcoes`, opção
  **única** para `tipo_forma = 'vale'`: "Devolver o saldo ao vale (nada sai da gaveta)". Sem isso o caixa ofereceria primeiro "Devolver em
  dinheiro" (a forma é semeada com `lancaQuitada`), e a nuvem ainda devolveria o saldo. Sem `estorno_venda`; `SaiDoCalculado` verdadeiro; o
  `estorno_utilizacao` local em `movimentos_vale` (só para o estimado: a nuvem cria o dela pelo `vale_restituido`, F3-B42). Vale só com
  `vale_restituido`, e `vale_restituido` só com vale, nos dois lados.
- **Entregas – fechamento:** a linha da forma `vale` sai preenchida sozinha com o calculado (`preenchido_automatico`) e o operador não a
  digita nem vê o valor no fechamento cego: o sistema sabe o valor com certeza, e no uso parcial o papel continua com o cliente.
- **Arquivos:** `apps/pdv/src/GenesisPDV.Core/Vendas/{PagamentoVenda,CancelamentoVenda}.cs`, `GenesisPDV.Data/{PdvDbContext.cs,Migracoes/,
  Manutencao/PurgaJanelas.cs,Repositorios/{ConsultasVendaLocal,RepositorioCaixa}.cs}`, `GenesisPDV.Sync/{Push/OutboxSync.cs,
  Eventos/FabricaEventos.cs,Pull/AplicadorPull.cs,Recuperacao/ReidratacaoLocal.cs}`, `GenesisPDV.App/Servicos/{ServicoVenda,ServicoCaixa}.cs`,
  `apps/api/src/database/esquema-pdv.ts`, `packages/shared/src/enums.ts`.
- **Migrações:** EF local **obrigatória** (`TrocasVales`), sem volta de cursor. Drizzle: nenhuma.
- **Testes:** Core (limites, sem troco, conferência errada recusada, a 5ª tentativa bloqueia e o bloqueio resiste à reabertura; opção única
  de estorno do vale); Sync (reserva com os 4 dígitos, 422 e 429 da conferência, 409, timeout, repetição; vale fora do espelho sem
  internet recusado; sem o anúncio, a forma continua escondida e a venda sai na v2);
  **o estimado nos quatro estados** (pendente, confirmado e ainda não puxado, rejeitado, descartado) não aceita de novo o valor já
  usado; caixa parado além da janela com a venda paga em vale por enviar não perde o vale; reidratação do `venda.finalizada` v3; migração a
  partir de um banco da 0.13 e da 0.14, com venda pendente na fila; venda paga com vale cancelada: nada sai da gaveta, o saldo volta uma
  vez só e o fechamento bate; `verificar:esquema-pdv`; TelasTests.
- **Pronto:** um vale emitido pela API de teste paga parte de uma venda online e offline, o saldo restante sai no cupom, e cancelar essa
  venda devolve o saldo ao vale sem tirar dinheiro da gaveta.
- **Depende de:** F3-B41, F3-B42, F3-B45.
- **[Feito (F3-B46)]** README do PDV › decisão 132; migração EF `20261226054522_TrocasVales` (só local, sem volta de
  cursor); Drizzle: nenhuma; sem chave nova para ligar o vale (as duas chaves `pdv.vale_exige_online` e
  `pdv.vale_exige_conferencia`, que já existiam na nuvem, entram no `ChavesConfiguracao` e no catálogo da Central). Num só
  commit (não precisou do corte em dois). Padrões até a confirmação do dono (decisão 132): o estimado desconta também os
  pagamentos em vale das vendas abertas; a utilização nasce no commit da finalização e o `estorno_utilizacao` local no
  cancelamento; as adiadas liberadas entram no começo de cada página de qualquer fluxo; o vencido liberado vira a linha
  `forma_pagamento` de `liberacoes`; o mesmo vale uma vez por venda; a finalização com vale sem a v3 é recusada; a venda
  aberta com vale não se cancela inteira; no fechamento, o vale nem aparece para digitar e sai do relatório cego impresso;
  no cupom, hífen no lugar do travessão (página 860). Além do plano: o `reservas_vale_em_uso` do heartbeat (SYNC 21.1),
  que a nuvem já aplicava desde o F3-B45. Ficaram para os blocos seguintes: a reserva da venda suspensa ou abandonada sem o
  Esc expira pelo prazo da nuvem (liberação de melhor esforço). Cobertura: o caminho online pelo serviço do caixa está em
  `ValeOnlineTelasTests` (com a nuvem dublê: a reserva com os 4 dígitos, o 422, o 409, o 429, a reserva sem resposta que
  segue pelo espelho com o id tentado, `pdv.vale_exige_online`, o 5º erro com a auditoria e a liberação, o vencido); o
  `ConsultasOnlineTests` (Sync) cobre só o cliente HTTP das rotas; o espelho, o portão da v3 e o fechamento, em
  `ValeCaixaTelasTests`. Correções da revisão: online vale o menor entre a nuvem e o estimado; o pedido acima do saldo
  paga o saldo (`RegrasVale.ValorSugerido`); a reserva sem resposta mantém o id tentado; a linha adiada é a base do
  estimado até a próxima página; a situação lê `utilizado` (o status real); o `vale_id` sai nulo na v1/v2.

#### F3-B47 – Troca e devolução no caixa (Ctrl+T) e o vale impresso (PDV 19.3, 23)
- **Tamanho:** G · **Rigor:** completo (dinheiro, estoque, permissões)
- **Entregas – vale impresso (primeiro, porque os 4 dígitos só existem na emissão):** `LayoutVale.cs` ao lado do `LayoutCracha.cs`
  (`GenesisPDV.Hardware/Impressora`), com o Code128 do `VC…` (`ConstrutorEscPos.Code128`), valor, saldo, validade, os 4 dígitos
  (`ConferenciaVale.Gerar`, guardado só o `Resumir`) e as frases `vendas.vale_frase_bloqueio` e `vendas.vale_rodape`; trabalho `vale` na
  `fila_impressao`. **Falha da impressora:** a reimpressão sai da fila, com os mesmos dígitos e a marca "2ª via" (`pdv.documento.reimprimir`,
  auditoria `reimpressao`). O `conteudo` do trabalho `vale` impresso é apagado quando a sessão de caixa fecha, e em até 7 dias no que não
  saiu; os dígitos nunca vão a log, auditoria, evento nem pacote de suporte (que hoje já leva só os dados da fila, sem o conteúdo). **Vale
  perdido:** não há "gerar novos dígitos": cancela-se o vale (no caixa, F3-B48, ou no ERP, F3-B50) e emite-se um avulso com o saldo, com
  motivo e liberação.
- **Entregas – troca:** `Core/Vendas/Troca.cs`: localizar por CT (com o DV, `CodigoVale.ConferirCupomTroca`), número, chave ou cliente
  (local, depois online; offline e sem a venda, só "sem venda de origem" pela F3-Q21); `CT…` lido no campo de venda recebe "Cupom de troca:
  use Ctrl+T"; prazo `pdv.dias_validade_cupom_troca`; quantidade devolvível (local, projeção e online; venda cancelada fora do caixa não
  aparece, F3-B29); valor líquido com a regra do restante; kit inteiro ou parcial (`pdv.troca_kit_parcial`); destino (F3-Q22); resolução
  troca imediata, vale ou dinheiro (F3-Q20, saída da gaveta); `pdv.vale_exige_cliente_acima`; código do vale com
  `sequencias_locais['vale']`; `troca.registrada` com o vale dentro (o `conferencia_hash` junto); a troca imediata abre a venda nova
  pagando com o mesmo vale (dependência `{troca}`), sem pedir os dígitos (o caixa acabou de gerá-los e os manda ele mesmo, se reservar
  online), e imprime o restante como o saldo desse vale; se a venda nova não
  for concluída, o vale sai impresso com o saldo inteiro (com queda de energia antes da impressão, vale a regra do vale perdido). O `Ctrl+T`
  fica "Ação indisponível" até o anúncio, como hoje.
- **Entregas – o que o caixa barra na troca:** antes de trocar **e** de cancelar uma venda do próprio caixa, com internet, pergunta à nuvem o
  estado dela (`GET /sync/consultas/vendas/:id/estado`, F3-B45, D222; 3 s; sem resposta, segue com o que sabe); a linha de casco cobrado não
  é oferecida ("devolva pelo F11 › V", D219); sem a venda de origem, só vale: a resolução em dinheiro fica desabilitada (D92, D220).
- **Entregas – permissão (D224):** `pdv.troca.fora_prazo` (troca fora do prazo, sem a venda de origem, vale vencido) passa a ser também do
  **Encarregado** (`PDV_ENCARREGADO` do `perfis-padrao.ts` e a matriz do `permissoes.spec.ts`); o Supervisor de caixa continua sem ela, e o
  PIN dele dá "Liberação negada". O seed do pós-migração leva a permissão às empresas que já existem e sobe a `permissoes_versao`, como o
  F3-B3 fez com a devolução em dinheiro (D91); a permissão que a empresa tirou do perfil não volta.
- **Entregas – estoque estimado e cancelamento:** o `ConsultasVendaLocal.SaldosEstimadosAsync`, que hoje só lê `venda.finalizada` e
  `venda.cancelada`, soma os itens de `troca.registrada` com destino "estoque" ainda não refletidos (nunca avaria nem produzido; PDV 29.1,
  MD 4.5). A venda com troca (local, na projeção `vendas_status_pdv` ou online) **não se cancela no caixa**: "Esta venda já teve
  troca", como o bloqueio `com_troca` do ERP; se o cancelamento chegar mesmo assim (outro caixa, offline), o estimado devolve só o
  vendido menos o devolvido, a regra do F3-B44.
- **Entregas – fechamento e recuperação:** `qtd_trocas` e `total_vales_emitidos` (o vale-troca) no `Resumo` do `ServicoCaixa` (hoje fixos em
  zero), no resumo diário e no comprovante de fechamento; na troca imediata, o vale conta uma vez, pelo restante impresso; o
  `troca.registrada` na reidratação.
- **Migrações:** nenhuma (as tabelas são do F3-B46; a permissão entra pelo seed).
- **Testes:** Core (critério 23.3 do valor líquido com desconto, item já devolvido recusado, prazo e liberação, sem origem com o
  Encarregado, o Supervisor negado; sem origem, o dinheiro barrado; a linha de casco ausente); a consulta do estado com resposta, sem
  resposta e numa API antiga (404); a gaveta e o resumo no `caixa.fechado`; ordem do outbox; o estoque estimado depois da troca, com
  avaria e com o cancelamento da venda trocada; vale da troca ainda não confirmado não é purgado; reidratação da troca com o vale e com
  dinheiro; layout do vale em 48 e 32 colunas; a falha de impressão reimprime os mesmos dígitos, e os dígitos não aparecem em log, evento nem
  pacote de suporte; o seed numa empresa existente; TelasTests.
- **Pronto:** os critérios 23.3 nº 1 a 3 num caixa de teste, com o vale impresso usado na venda seguinte (o nº 4, do relatório, é do
  F3-B50A).
- **Depende de:** F3-B43, F3-B44, F3-B45, F3-B46.
- **[Feito (F3-B47)]** README do PDV › decisão 133 e da API › decisão 272; sem migração (local e Drizzle), sem chave nova e
  sem a `<Version>` subir. `Core/Vendas/Troca.cs` (`RegrasTroca`), `Hardware/Impressora/LayoutVale.cs`,
  `Sync/Eventos/FabricaEventosTroca.cs`, `Data/Repositorios/RepositorioCaixa.Trocas.cs`, `App/Servicos/ServicoVenda.Trocas.cs`
  e o `DialogoTrocaViewModel`. O código do vale leva o código da loja da ativação (a sessão), não o espelho `lojas`; o
  `conteudo` do vale é apagado também na abertura do caixa (o de mais de 7 dias) e a 2ª via vai como trabalho `vale_2via`;
  a liberação exige que quem libera tenha todas as permissões que faltam; a devolução em dinheiro confere o dinheiro na
  gaveta; o crédito da troca imediata fica só na memória. Decisões de implementação (sem pergunta nova ao dono): a lista na busca por
  CPF/CNPJ, `Ctrl+1/2/3` para a resolução e a liberação com todas as permissões (a venda suspensa com o crédito, que
  ficava sem tratamento próprio, foi revista na revisão D63 do PR-26, abaixo). Com o `Ctrl+T` na ordem padrão, o `Ctrl+L` sai da barra (fica na tecla e no F1). Testes: `TrocaTests`,
  `LayoutValeTests`, `ContratoTrocaTests`, `TrocaDadosTests`, `RecuperacaoTests`, `TrocaCaixaTelasTests`,
  `TrocaOnlineTelasTests` (a consulta do estado com resposta, sem resposta e na API antiga), `seed-troca-fora-prazo.test.ts`.
  **Revisão de segurança D63 do PR-26** (decisão 133): a busca da venda no Ctrl+T passa a pedir `pdv.troca.realizar`
  ou a liberação antes de buscar (a busca liberada pelo CPF/CNPJ grava a auditoria `liberacao` com o documento
  mascarado; a 2ª via fica fora do portão). Essa liberação vale só para a busca daquele texto e, na gravação, só para a
  `pdv.troca.realizar` da venda achada: fora do prazo, sem a venda de origem ou em dinheiro, a tela pede outra com
  "Troca de R$ …" (o supervisor da busca não viu o valor); outro texto na busca ou o Enter vazio a descartam. O vale do
  crédito da troca imediata nunca sai impresso com mais que o saldo livre (a venda suspensa paga com ele deixa de
  imprimir o valor inteiro); o que ficou na suspensa vira aviso ao operador (no Ctrl+T, no F11 › C, na troca seguinte e
  na saída do app, que diz o valor impresso ou que nada saiu), e o Del do pagamento com o vale de uma troca que nunca
  saiu impresso avisa que o valor voltou a um vale sem papel (cancelar e emitir outro: F11 › C › 3 ou ERP › Vales).

#### F3-B48 – Operações de vale avulsas no caixa (SYNC 9.17) — conforme a F3-Q26
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:** F11 › "Vales" (tecla `C`, livre na PDV 28.2): emitir vale avulso (`pdv.vale.emitir`, motivo,
  `pdv.vale_exige_cliente_acima`, impresso pelo layout do F3-B47); resgatar o saldo em dinheiro (`pdv.troca.devolver_dinheiro` ou
  liberação, os 4 dígitos com o limite de tentativas do F3-B46, saída da gaveta como `devolucao_troca`); cancelar um vale emitido neste
  terminal na sessão aberta (`pdv.troca.realizar`); os eventos `vale.emitido`, `vale.utilizado` e `vale.cancelado` do F3-B41, só com os
  tipos anunciados (cada um pelo próprio recurso); o vale avulso em `total_vales_emitidos` no `Resumo` do `ServicoCaixa` (o cancelado na
  sessão sai da soma); os três eventos na reidratação.
- **Migrações:** nenhuma.
- **Testes:** Core das três operações e das permissões; a gaveta e o resumo no fechamento com o resgate; o vale cancelado recusado no uso
  seguinte; reidratação dos três eventos; TelasTests.
- **Pronto:** as três operações num caixa de teste, com o saldo certo na nuvem; um vale perdido é cancelado e trocado por um avulso com o
  saldo.
- **Depende de:** F3-B41, F3-B46, F3-B47 (o layout do vale).
- **[Feito (F3-B48)]** README do PDV › decisão 134 (D97 = F3-Q26 (A), decidida pelo dono); sem migração (local e
  Drizzle), sem chave nova, a API intocada e sem a `<Version>` subir. `Core/Vales/RegrasValeAvulso.cs`,
  `Sync/Eventos/FabricaEventosVale.cs`, `Data/Repositorios/RepositorioCaixa.Vales.cs`,
  `App/Servicos/ServicoVenda.ValesAvulsos.cs`, `App/ViewModels/DialogosVales.cs`; o `RecursoNuvem` ganhou o
  `ValeUtilizadoR4` e o `ValeCanceladoR4` (a opção "C Vales" só aparece com algum anunciado, e cada operação abre pelo
  próprio). Decisões de implementação (sem pergunta nova ao dono): o motivo da emissão na auditoria `criar` (o vale não
  tem a coluna); o vale impresso como "VALE-COMPRA"; o resgate limitado ao dinheiro da gaveta; online, os 4 dígitos
  conferidos pela reserva da nuvem, liberada só depois de a nuvem confirmar o `vale.utilizado` (ele não consome reserva;
  revisão do bloco: liberá-la logo depois da gravação abria a janela do resgate duplo); o
  cancelamento só do vale deste terminal desde a abertura da sessão, nunca o crédito da troca imediata pendente; depois
  do cancelamento com saldo, a tela já abre a emissão do substituto com o saldo; o comprovante passa a "Vales emitidos:".
  **Revisão de segurança D63 do PR-26** (decisão 134): com a nuvem respondendo e o vale em uso (reserva ativa), o
  cancelamento é recusado na leitura e na gravação, em vez de cancelar pelo saldo e oferecer o substituto.
  Testes: `ValeAvulsoTests`, `ContratoValeTests`, `RecuperacaoTests` (os três eventos), `ValeAvulsoTelasTests`.

#### F3-B49 – Cupom de troca, comprovante da troca e crédito do casco em vale (PDV 19.3, 16.11, 10.12; SYNC 9.26)
- **Tamanho:** M · **Rigor:** completo (dinheiro no crédito do casco)
- **Entregas:** layouts do cupom de troca sem preços (Code128 do `CT…`, "Válido para troca até") e do comprovante da troca; Ctrl+Shift+T
  ("Ação indisponível" até o anúncio) e a F3-Q24; F11 › V destino `vale` (quantidade × preço do casco, teto e liberação da F3-Q15), com o
  vale impresso pelo layout do F3-B47 e somado em `total_vales_emitidos`; no caixa, o `FabricaEventosCaixa.VasilhameMovimentado`
  monta a v2 com `vales` e `movimentos_vale` só com o `ComodatoR4` anunciado; na nuvem, o `vasilhame.movimentado` v2 com o destino `vale`
  (emite o vale dentro do evento, pela função do F3-B41, que também chama a `lancarUtilizacoesPendentes`; código
  repetido dá `VALE_CODIGO_DUPLICADO`, e o "Aplicar com novo código" da fila passa a aceitar este evento, D213). O contrato da v2 é um só, com os três destinos (`entrada`, `baixa_comodato`, `vale`), fechado no F3-B39;
  aqui entra a aplicação do destino `vale`. A v1 continua recusando o que não é `entrada`, igual para os caixas 0.13 e 0.14. O evento v2
  entra na reidratação.
- **Arquivos:** `apps/pdv/src/GenesisPDV.App/Servicos/{LayoutsCaixa.cs,ServicoCaixa.cs}`, `GenesisPDV.App/ViewModels/DialogosCaixa.cs`,
  `GenesisPDV.Hardware/Impressora/EscPos.cs` (só uso do `ConstrutorEscPos.Code128`), `GenesisPDV.Sync/Eventos/FabricaEventosCaixa.cs`,
  `apps/api/src/sync/handlers/vasilhame.ts`, `apps/api/src/terminais/fila-decisao.ts`.
- **Migrações:** nenhuma.
- **Testes:** layouts na impressora simulada (48/32 colunas); o código impresso conferido pelo `CodigoVale.ConferirVale` e
  `ConferirCupomTroca` nos diálogos (o `EntradaCodigo` só reconhece dígitos); liberação acima do teto; integração do crédito do casco em vale
  (o vale aparece e o estoque de vazios entra) e do **mesmo evento reaplicado sem emitir o vale duas vezes**; **código do vale
  repetido na devolução de cascos** (caixa restaurado de backup): `VALE_CODIGO_DUPLICADO` sem gravar nada e, com "Aplicar com novo código",
  um vale só com o código novo e uma entrada só dos vazios; a v1 com destino `vale`
  continua recusada; o resumo do fechamento com o crédito do casco.
- **Pronto:** o cupom de troca impresso é lido no Ctrl+T e acha a venda; o casco devolvido vira vale.
- **Depende de:** F3-B39, F3-B41, F3-B47.
- **[Feito (F3-B49)]** README do PDV › decisão 135 e da API › decisão 273 (D86 = F3-Q15 (A) e D95 = F3-Q24 (A), decididas
  pelo dono); sem migração (local e Drizzle), sem pacote novo e sem a `<Version>` subir. Os arquivos ficaram fora dos
  previstos: `Core/Vales/CreditoCascos.cs`, `Hardware/Impressora/LayoutCupomTroca.cs`,
  `App/Servicos/{ServicoVenda.CascosEmVale.cs,ServicoVenda.CupomTroca.cs}`, `Data/Repositorios/RepositorioCaixa.Vales.cs`
  (`RegistrarCascosEmValeAsync`, um commit), `Sync/Eventos/FabricaEventosCaixa.cs`, `Sync/Recuperacao/ReidratacaoLocal.cs`,
  `ViewModels/{DialogosCaixa.cs,VendaViewModel.cs,DialogosGestaoVendas.cs}`; na API, `vasilhame.ts` e `fila-decisao.ts`,
  com o `valeDoVasilhameSchema` no shared e a fixture `vasilhame.movimentado.vale.payload.json`. Decisões de implementação
  (sem pergunta nova ao dono): o vale do casco é um `vale_compra` `manual` sem origem, ligado pelo
  `movimentos_vasilhame.vale_id` (o `ck_vales_origem` não muda); o destino só com o caixa livre (com a venda, o desconto
  da D38 continua); o portão é o `ComodatoR4` (a v2), não a chave do comodato; a liberação do supervisor acima do teto
  pede `pdv.venda.desconto_total`, como o desconto dos cascos; o cupom de troca a pedido segue a reimpressão
  (`pdv.documento.reimprimir`, auditoria `reimpressao`) e todo o cupom (tecla, botão e chave) só com o `troca.registrada`
  anunciado; o comprovante da troca sai depois de toda troca, uma via. Não coberto: o Code128 do `CT…` (20 caracteres)
  na bobina de 58 mm (passa da largura útil; fica no roteiro do primeiro caixa). Testes: `CreditoCascosTests`,
  `ContratosEventosTests`, `RecuperacaoTests`, `LayoutCupomTrocaTests`, `CascosEmValeTelasTests`,
  `vasilhame-vale-eventos.test.ts`, `fila-decisao.spec.ts`, `eventos.spec.ts`.

#### F3-B50 – ERP: vales, trocas na venda, comodato na pessoa, alertas e o vale no cancelamento (ERP 15.4.3, 15.4.4)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro: emite e cancela vale e libera reserva)
- **Entregas – vales:** `GET /vales` com filtros (código, cliente, loja, situação derivada pela F3-Q17), `GET /vales/:id` com o extrato,
  `POST /vales/:id/cancelar` (`vendas.cancelar` e motivo, como a ERP 15.4.4; movimento `cancelamento`; desce aos caixas) e
  `POST /vales/:id/liberar-reserva` (`vendas.cancelar`, motivo e auditoria: a reserva "em uso" de um caixa quebrado prende o saldo até
  7 dias), com a loja permitida conferida pela loja de emissão; tela `/vendas/vales` e o **item de menu novo "Vales"** no grupo Vendas do
  `menu.ts`, com `vendas.ver`; nenhuma resposta leva o `conferencia_hash`.
- **Entregas – venda e pessoa:** bloco "Trocas" no detalhe da venda; o filtro "Devolução" da listagem de Vendas já existe
  (`DEVOLUCOES_FILTRO_VENDA`: sem devolução, parcial, total): só conferir com vendas trocadas; cascos em comodato e o extrato (lido de
  `movimentos_comodato`, F3-B39) na ficha da pessoa.
- **Entregas – o vale na forma de devolução do cancelamento (F3-B11):** o ERP emite o vale na mesma transação: código por
  `montarCodigoVale(loja, CAIXA_ERP, sequencial)` com a `numeracoes` `vale` do caixa 0 (já existe), `origem_tipo = 'venda'`, a loja da venda,
  validade por `pdv.vale_compra_validade_dias`, cliente obrigatório acima de `pdv.vale_exige_cliente_acima` (o da venda, ou escolhido no
  modal), movimento `emissao` e, com `pdv.vale_exige_conferencia`, o resumo dos 4 dígitos (`gerarCodigoConferenciaVale`,
  `resumirCodigoConferenciaVale`). O valor é o total **menos a parte que foi paga com vale**, que volta ao próprio vale pelo
  `estorno_utilizacao` do F3-B42 (senão o cliente receberia duas vezes). Os 4 dígitos voltam **uma única vez** na resposta, para o vale
  impresso pelo navegador, e nunca vão a log nem à auditoria; fechou sem imprimir, cancela-se o vale e emite-se um avulso no caixa. A opção só
  fica disponível (na prévia `GET /vendas/:id/cancelamento` e na gravação) com a v3 do `venda.finalizada` anunciada no
  `versoesSchemaAceitas()`: antes disso nenhum caixa aceita vale. Trocar os testes que hoje fixam a recusa (`vendas.spec.ts`,
  `cancelamento-erp.test.ts`, `Vendas.test.tsx`). O F3-B59 (devolução no ERP) reusa a emissão.
- **Entregas – alertas no painel do Dashboard (D40):** `VALE_SALDO_NEGATIVO` e `VALE_INVALIDO_UTILIZADO` gravados como **críticos** e em
  `TIPOS_ALERTA_PAINEL`, com o link para `/vendas/vales/:id` (o `AlertaCriticoDashboard` ganha o vale e a venda) e visíveis a quem tem `vendas.ver` (os
  dos terminais continuam com `terminais.ver`; a chave do cache passa a separar os dois). "Ciente" na tela do vale, com `vendas.cancelar` e
  auditoria; o do saldo negativo fecha sozinho quando o saldo volta a zero ou mais. O `CANCELAMENTO_DE_VENDA_COM_TROCA` (F3-B44, dinheiro
  em dobro) também é **crítico** e entra no painel, com o link e o "Ciente" na venda. Os demais alertas de troca são **avisos** no
  detalhe da venda, fora do painel; o `VALE_DESCONHECIDO` (aviso) aparece na tela de Vales, com "Ciente". As entidades `vales` e `trocas`
  entram na tela de Auditoria (`apps/erp-web/src/paginas/auditoria/entidades.ts`).
- **Migrações:** nenhuma.
- **Testes:** integração do cancelamento do vale (o cancelado desce; usado depois abre `VALE_INVALIDO_UTILIZADO`) e da liberação da
  reserva; venda cancelada com vale: o vale emitido paga uma venda no caixa de teste com os 4 dígitos, a venda paga em parte com vale emite só
  o restante, a repetição do pedido não emite outro, dois cancelamentos ao mesmo tempo não repetem o código, e os dígitos não aparecem
  no log nem na auditoria; sem a v3 anunciada, 422; Dashboard com só `vendas.ver`, só `terminais.ver` e os dois; o alerta fecha com o saldo
  em zero; 403 e loja não permitida; vitest das telas.
- **Pronto:** o alerta do vale negativo aparece no Dashboard e leva ao vale; o dono acha qualquer vale pelo código; o vale emitido no
  cancelamento pelo ERP é aceito no caixa.
- **Depende de:** F3-B11, F3-B39, F3-B42, F3-B43, F3-B45.
- **[Feito (F3-B50)]** README da API › decisão 274 e do ERP › decisão 121; sem migração, sem pacote novo, sem tocar no PDV e
  sem D nova. Arquivos novos: `apps/api/src/vendas/{vales-erp.ts,vales.controller.ts}`, `packages/shared/src/vales-erp.ts` e,
  no ERP, `paginas/vendas/{Vales.tsx,Trocas.tsx,AlertasVendas.tsx}` e `paginas/pessoas/ComodatoPessoa.tsx`. Decisões de
  implementação (sem pergunta nova ao dono): o vale com saldo negativo não se cancela (422; o alerta se resolve com o
  "Ciente", senão a dívida sumiria sem conferência); o cancelamento libera as reservas ativas e só lança o movimento com
  saldo > 0; a liberação da reserva não trava a 7300001 (`reservas_vale` não desce); o `VALE_DESCONHECIDO` sai em
  `GET /vales/alertas`; a página da troca (`/vendas/trocas/:id`) dá destino ao link da Auditoria; o vale do cancelamento
  é um `vale_compra` com `origem_tipo = 'venda'`, sem terminal, e o movimento `emissao` sem `venda_id`; o filtro
  "Devolução" da listagem de Vendas só foi conferido (não mudou).

#### F3-B50A – Trocas e devoluções nos relatórios de venda (ERP 16.11, 16.13, 16.15, 16.17; D131)
- **Tamanho:** M · **Rigor:** completo (dinheiro; muda números que o dono já usa)
- **Entregas:** o que o PR-REL deixou para as trocas (D131; plano dos relatórios › fora do escopo), pela **D221**: a devolução abate no
  **dia operacional da troca** (o da sessão do caixa; na feita no ERP, o de `ocorrida_em` pelo corte da loja), em linha própria, e o dia da
  venda original, talvez já fechado e conferido, **nunca muda**:
  - Tipo **"Trocas"** no Vendas geral (`TIPOS_VENDAS_GERAL`): uma linha por troca registrada (não cancelada), do caixa ou do ERP, com a
    loja, o caixa, o cliente, a venda de origem (ou "sem venda de origem"), a resolução e o valor devolvido, com os totais à parte, como o
    "Canceladas"; tela e Excel iguais;
  - **a regra da devolução** numa peça comum no `comum-vendas.ts`: Σ `itens_troca.valor_total` das trocas registradas no período, com a
    quantidade e o custo da entrada (inclusive na avaria; no produzido e no complemento, os insumos não voltam, então o custo fica inteiro);
  - **Produtos vendidos, Produtos x Clientes e Curva ABC:** a devolução entra como linha ou coluna "Devolvido" do produto no período da
    troca, e os totais, o custo e o lucro saem líquidos dela. O produto devolvido e não vendido no período aparece com o valor negativo;
    na Curva ABC ele fica em C, fora do 100%, como o de lucro negativo (D160). O Produtos x Clientes usa o cliente da venda de origem
    (senão o da troca);
  - **Vendas geral (Tipo "Vendas"), Evolução e Dashboard:** a venda continua com o total cobrado, o período ganha "Devolvido" e o total
    líquido é vendas − devolvido. Sem isso, a troca imediata contaria a mercadoria duas vezes: na venda original e na venda nova paga com o
    vale. **Por forma de pagamento** não muda: mostra o que foi recebido em cada forma, e a nota explica a diferença.
- **Migrações:** nenhuma (se a carga pedir um índice, a próxima livre na hora do bloco, conferida, com o merge depois das 17h).
- **Testes:** a massa comum ganha troca parcial, total, com avaria, de produzido, sem origem, cancelada e **feita num dia posterior ao da
  venda**, com conta à mão: o dia da venda original com os mesmos números de antes da troca; no período da troca, o mesmo líquido em Vendas
  geral, Produtos vendidos, Evolução, Curva ABC e Dashboard; a troca imediata sem contar a mercadoria duas vezes; sem troca, os números de
  hoje não mudam; sem `vendas.ver_lucro`, custo e lucro nulos; tela × Excel; carga; vitest.
- **Pronto:** o critério 23.3 nº 4 ("o ERP mostra a troca no Relatório Geral de Vendas") passa em integração e na tela.
- **Depende de:** F3-B43, F3-B44, F3-B50.
- **[Feito (F3-B50A)]** README da API › decisão 275 e do ERP › decisão 122; sem migração (a carga com 5 trocas por dia
  passou nas metas sem índice novo), sem pacote novo, sem tocar no PDV e sem D nova. A regra comum no `comum-vendas.ts`
  (`TROCA_CONTA`, `DIA_TROCA`, `CLIENTE_TROCA`, `CUSTO_DEVOLVIDO`, `condicoesTrocas`, `sqlItensDevolvidos`); testes em
  `apps/api/test/integracao/relatorios-trocas.test.ts`, sobre a massa comum (`carregarExtrasTrocas`). Decisões de
  implementação (sem pergunta nova ao dono): o custo devolvido é o da entrada no estoque que a troca lançou (zero no
  produzido, no complemento e no serviço); o Tipo "Trocas" é só por linha (o agrupado e a forma de pagamento dão 422 e
  ficam desabilitados na tela); com o filtro de produto, entram as trocas que devolveram o produto, com todos os itens;
  o vendedor da troca é o da venda de origem; o Devolvido do Tipo "Vendas" some com a forma de pagamento filtrada; o
  valor unitário médio dos Produtos vendidos é o do vendido; a troca de uma venda depois cancelada continua contando; no
  Início, o ticket médio e o gráfico por dia seguem sobre o total vendido, e a loja inativa só com troca não entra no
  "por loja"; a Evolução ganhou o Devolvido e o Líquido de cada ano (a variação é a do total). A troca do ERP e o
  cancelamento da troca da massa são gravados por SQL (a tela de troca do ERP e o cancelamento da troca pela nuvem ainda
  não existem).

### PR-27 – Baixa interna e a release R4 (PDV 0.15.0)

A baixa interna deixou de ser condicional: a F3-Q32 foi decidida (A) na **D102**. Os blocos F3-B52b e F3-B52c nasceram na revisão do
plano de 24/12/2026: o primeiro porque os relatórios do PR-REL e o Dashboard passaram a contar toda venda finalizada; o segundo porque,
sem o PR-22, a R4 sairia sem versão mínima e sem volta de uma migração local que falha. Ordem: F3-B51, B52, B52b, B52c, B53. Decisões
desta revisão: D232 a D243 (roadmap §16; `docs/planos/decisoes-do-dono.md`).

**No dia do merge** (o vigia implanta sozinho, D119): os caixas instalados (0.13.0 e 0.14.0) continuam iguais; no ERP, as formas de
baixa interna continuam inativas e não se deixam ativar (a trava do F3-B51) até todos os caixas estarem na 0.15.0; os relatórios dão os
mesmos números, porque ainda não há baixa interna. O PR não tem migração, então o merge não precisa esperar a noite.

#### F3-B51 – Baixa interna na nuvem (PDV 16.14; ERP 10.2; MD 7.3; SYNC 10.1, 10.2, 10.4) — D102
- **Tamanho:** M/G · **Rigor:** completo (estoque)
- **Entregas:**
  - **uma detecção só**, no lugar da que hoje vive dentro do `dadosComissao` e só roda com vendedor válido: a venda é baixa interna
    quando há pagamento aprovado e **todos** têm `tipo_forma = 'consumo_interno'` no evento **e** no cadastro da forma. Roda em toda
    venda e serve à comissão, ao tipo de movimento e ao alerta;
  - **estoque**, só no evento que nasceu na v3 (`versaoOrigem >= 3`): `BAIXA_INTERNA` no lugar de `VENDA_PDV`, `VASILHAME_VENDIDO` e
    `BAIXA_INSUMO`, isto é, no item, no componente do combo, no casco cobrado, no insumo da ficha técnica e no complemento (próprio ou
    por ficha). A v1 e a v2 continuam com os movimentos de hoje, também no Reprocessar;
  - **vasilhames**: o caixa não aceita a forma com casco emprestado nem vazio trazido (F3-B52). Se o evento chegar assim mesmo, aplica:
    os `VASILHAME_DEVOLVIDO` e `VASILHAME_EMPRESTADO` do bloco `vasilhames` ficam com o tipo próprio;
  - **mistura** com forma comum, ou `tipo_forma` do evento diferente do cadastro: aplica como venda comum (nunca recusa, Padrões), com o
    alerta crítico `BAIXA_INTERNA_MISTURADA` (deduplicação `baixa_interna_misturada:<venda_id>`), no painel da D40 (`TIPOS_ALERTA_PAINEL`)
    com o texto "Venda <número> do caixa <n>: baixa interna misturada com outra forma; entrou como venda. Confira e, se for o caso,
    cancele." e o link para a venda. Fecha com o cancelamento da venda ou pelo "Ciente" do F3-B50;
  - **cancelamento** (caixa e ERP): `BAIXA_INTERNA: 'ESTORNO_BAIXA_INTERNA'` no mapa `ESTORNO_DO_MOVIMENTO`, ao custo da saída original.
    Sem essa linha o cancelamento não devolve nada ao estoque e não dá erro;
  - **troca de uma venda de baixa interna** (achado da revisão do bloco): o caixa não a oferece (F3-B52), mas a nuvem aplica o evento que
    chegar (P6). O `troca.registrada` devolve a `BAIXA_INTERNA` do **produto e da variação do próprio item**, como o `VENDA_PDV` (a entrada
    `TROCA_PDV` ao custo e no lote da saída; o insumo da ficha e o componente do combo, no mesmo tipo e item, não voltam, D93, D218). Sem
    isso a troca subia a `quantidade_devolvida` sem entrada e o cancelamento seguinte estornava só o vendido menos o devolvido: a
    mercadoria que voltou nunca entraria no saldo;
  - **comissão:** nada a fazer; o F3-B28 já grava `comissao_pct` e `valor_comissao` **nulos** (D142), não 0. A detecção nova não muda isso;
  - **`tipo_forma` de forma usada não muda:** `PUT /formas-pagamento/:id` recusa com 422 no campo `tipoForma` quando existe pagamento com
    a forma (`ix_pagamentos_venda_forma_pagamento_id`), e a tela desabilita o campo com a explicação. Vale para todas as formas: a
    comissão e o tipo do movimento leem o `tipo_forma`. Contra a corrida com a primeira venda, o handler relê o `tipo_forma` depois do
    `INSERT` dos pagamentos (a FK já segura a linha da forma): mudou no meio, a transação do evento é refeita;
  - **trava por versão na forma** (a baixa interna é uma forma, não uma chave, e o `VERSAO_PDV_DA_CHAVE` não a cobre): no `POST` e no
    `PUT`, a gravação que passa a oferecer uma forma `consumo_interno` (ativa e com `usa_pdv`) numa loja é recusada com 422
    `TERMINAIS_DESATUALIZADOS` enquanto houver terminal ativo abaixo da `VERSAO_PDV_R4` nessa loja (forma sem loja = todas). Reusa
    `terminaisAtivos`, `abaixoDaVersao` e a regra de detalhes de `configuracoes/versao-pdv.ts`, com o mapa `VERSAO_PDV_DA_FORMA` no
    shared. Desativar, tirar loja e regravar o que já valia sempre pode;
  - a marca dos relatórios sai dos pagamentos (**sem** `vendas.baixa_interna`, Padrões); a condição é do F3-B52b.
- **Arquivos:** `apps/api/src/sync/handlers/{vendas.ts,cancelamento.ts,alertas.ts}` (`dadosComissao`, `montarMovimentos`),
  `apps/api/src/vendas/estorno-venda.ts`, `apps/api/src/formas-pagamento/formas-pagamento.controller.ts`,
  `apps/api/src/configuracoes/versao-pdv.ts`, `apps/api/src/dashboard/dashboard.controller.ts`, `packages/shared/src/configuracoes.ts`,
  `apps/erp-web/src/paginas/formas-pagamento/FormasPagamento.tsx`.
- **Migrações:** nenhuma (os tipos de movimento vieram na 0029 e a permissão na 0031).
- **Testes:** integração nos PostgreSQL 16 e 18:
  - FEFO por lote, custo médio, combo, ficha técnica, complemento e casco cobrado, todos como `BAIXA_INTERNA`; vazio trazido e casco
    emprestado forjados mantêm o tipo próprio;
  - cancelamento pelo **caixa** e pelo **ERP** devolvendo tudo ao custo original, com combo, ficha técnica e complemento;
  - troca forjada de uma baixa interna (o item volta ao custo da saída, o insumo da ficha não) seguida do cancelamento, que estorna só o
    resto;
  - mistura e forma divergente aplicadas como venda, com um alerta só no reenvio; a detecção sem vendedor na venda;
  - a **v1 e a v2** iguais a hoje (o 0.14.0 grava a v2); o Reprocessar dando o mesmo resultado;
  - `tipo_forma` de forma usada recusado; a primeira venda chegando ao mesmo tempo que a edição, nas duas ordens;
  - a trava: ativar, acrescentar loja, criar já ativa, terminal de outra loja, desativar; loja não permitida e 403;
  - `recalcular-saldos` idêntico; vitest da tela Formas de pagamento.
- **Pronto:** a parte da Movimentação do critério 16.14 ("o ERP mostra a saída como `BAIXA_INTERNA`"); a despesa quitada pelo custo é da
  **Fase 4** (F3-B52b).
- **Depende de:** F3-B39 e F3-B42 (criam e completam a v3), F3-B10 e F3-B11 (o núcleo de estorno e o cancelamento pelo ERP), F3-B50
  (a baixa do alerta).

#### F3-B52 – Baixa interna no caixa (PDV 16.14, 13.3, 21.2, 21.6)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:**
  - **a forma no pagamento:** `consumo_interno` liberada no `RegrasFormaPagamento.Fluxo` só com a v3 do `venda.finalizada` anunciada
    (`RecursoNuvem.OndaR4`, do F3-B46); sem ela, `Indisponivel`, como hoje. Valor sempre o total, sem mistura nos dois sentidos, sem
    troco, sem gaveta, sem CPF na nota nem cliente obrigatório;
  - **recusas com o motivo na tela:** desconto ou acréscimo **manual** ("Remova o desconto (ou o acréscimo) para lançar a baixa
    interna"), casco emprestado, vazio trazido e crédito de casco. A **promoção automática** é aceita e não mexe no preço: a baixa vale
    pelo custo e fica fora das vendas;
  - **sem vendedor e sem limite de valor:** a forma já pede o supervisor. Hoje as duas perguntas saem no F10, antes da forma; com uma
    forma `consumo_interno` oferecida na loja, a `pdv.solicita_vendedor_finalizacao` e o `ConferirLimiteValorAsync` passam para o
    lançamento do primeiro pagamento que não seja baixa. Sem a forma oferecida, nada muda;
  - **liberação:** `pdv.pagamento.consumo_interno` no `PermissoesParaLancar` (soma com a de forma com senha); a ação `consumo_interno`
    passa de `ACOES_LIBERACAO_FASE3` para `ACOES_LIBERACAO_VENDA` no shared e entra no `AcaoLiberacao` do PDV
    (`testes/sync/eventos.conferencias.json`). Quem já tem a permissão não gera a linha de liberação, mas **também** informa o motivo;
  - **motivo** de 3 a 255 caracteres (sem os espaços das pontas), por uma operação nova na `Venda` que grava a `Observacao` (hoje com
    `set` privado) junto com o pagamento e a limpa se o pagamento for removido; o `FabricaEventos` já envia a coluna;
  - **comprovante** "BAIXA INTERNA — NÃO É DOCUMENTO FISCAL" (1 via: itens, quantidades, motivo, operador, quem liberou, data e hora);
  - **fechamento:** `consumo_interno` fora das `oferecidas` do `PrepararFechamentoAsync` **e** dos pagamentos do `ApurarAsync` e do
    `ApuracaoCaixa.Calcular`, para a forma não aparecer na contagem nem com zero; no resumo diário (`ResumoDiario`), linha própria
    "Baixa interna" (quantidade e valor de venda), fora do total e do ticket;
  - **cancelamento:** caso próprio no `RegrasEstorno.Opcoes` só com `credito_cancelado` ("Cancelar a baixa (nada sai da gaveta)"). Hoje a
    forma quitada cai em "Devolver em dinheiro" como padrão, e o caixa devolveria um dinheiro que nunca entrou;
  - **troca:** a venda de origem paga com a forma `consumo_interno` é recusada na troca (`RegrasTroca.Validar`: "Baixa interna não tem
    troca; para desfazer, cancele a baixa"), porque o vale ou o dinheiro sairiam por um item que ninguém pagou. A nuvem, se o evento
    chegar assim mesmo, devolve o estoque pela regra do F3-B51.
- **Arquivos:** `apps/pdv/src/GenesisPDV.Core/Vendas/{PagamentoVenda.cs,CancelamentoVenda.cs,Constantes.cs,Venda.cs,Troca.cs}`,
  `GenesisPDV.Core/Caixa/{ApuracaoCaixa.cs,ResumoDiario.cs,PermissoesPdv.cs}`, `GenesisPDV.Data/Repositorios/RepositorioCaixa.cs`,
  `GenesisPDV.App/Servicos/{ServicoVenda.cs,ServicoCaixa.cs}`, `GenesisPDV.App/ViewModels/VendaViewModel.cs`,
  `GenesisPDV.Fiscal/LayoutComprovanteVenda.cs`, `packages/shared/src/sync/eventos.ts`.
- **Migrações:** nenhuma.
- **Testes:** os critérios 16.14 do caixa (o da loja NFC-e fica para a 3F e o da despesa para a Fase 4); mistura recusada nas duas ordens;
  cada recusa (também a troca de uma baixa interna); promoção automática aceita; limite e vendedor pedidos só na venda comum; motivo (bordas, remoção do pagamento); a forma
  ausente do fechamento pelas **duas origens** (oferecidas e pagamentos), com e sem baixa na sessão; o cancelamento não tira dinheiro da
  gaveta; com a v3 não anunciada, a forma fica escondida; a venda recuperada da nuvem mantém o motivo; TelasTests.
- **Pronto:** "Avarias" lançada num caixa de teste com supervisor e motivo, sem dinheiro no fechamento, e cancelada sem mexer na gaveta.
- **Depende de:** F3-B51, F3-B46, F3-B24, F3-B28, F3-B36.
- **[Feito (F3-B52)]** README do PDV › decisão 136 e da API › decisão 277; sem migração, sem chave nova e sem a `<Version>` subir. Além do
  plano: a busca online da venda para a troca (`GET /sync/consultas/vendas/busca`) ganhou o `baixa_interna`, para o caixa recusar também
  a troca de uma baixa de outro caixa (a API anterior não o manda e o instalado o ignora); o vendedor que sai do `F10` volta ao primeiro
  pagamento comum, e o limite a todo pagamento comum, ainda na tela de pagamento, antes da maquininha, e o serviço confere o limite de novo
  no lançamento; nenhuma ação nova de auditoria (o motivo vai na própria venda, `vendas.observacao`, e, com liberação, na descrição e no
  `depois` da auditoria `liberacao`; a linha de `liberacoes` leva o motivo do supervisor). **Revisão do bloco:** o F10 da venda que já tem
  um pagamento comum confere o limite de novo (o Esc com o pagamento lançado não o contorna); a liberação só da forma com senha, para quem
  tem a permissão, grava `forma_pagamento`; o preço abaixado à mão (Ctrl+F6) é recusado como desconto; a baixa cancelada sai das
  canceladas do resumo diário (o resumo do turno não muda); o "Liberado por" vem do próprio pagamento da baixa.

#### F3-B52b – Baixa interna fora das vendas no ERP: relatórios, Dashboard, caixa e cancelamento (ERP 10.2, 15.4, 16)
- **Tamanho:** M · **Rigor:** completo (dinheiro)
- **Entregas:**
  - **uma condição só** em `relatorios/comum-vendas.ts`, com a regra do F3-B51: a venda tem pagamento e todos (aprovados, ou estornados
    na cancelada) são `consumo_interno` no pagamento e na forma. O pagamento já guarda o `tipo_forma`, e o do cadastro não muda depois
    de usado, então o resultado de um período fechado não muda;
  - aplicada em: `VENDA_CONTA` (Vendas geral, Produtos vendidos, Vendas por forma de pagamento, Evolução, Produtos x Clientes e Curva
    ABC), `VENDA_CANCELADA` do Vendas geral, as **duas** consultas de venda do Dashboard, o resumo de vendas do detalhe
    da sessão (`sessoes-caixa.controller.ts`) e os totais da listagem de Vendas. O relatório Fechamento de caixa não muda: ele não soma
    vendas, e a forma não chega à contagem (F3-B52);
  - o resumo da sessão ganha "Baixas internas: N", para a quantidade de vendas do caixa e a do ERP não parecerem divergentes;
  - **tela Vendas:** a baixa aparece na lista com a marca "Baixa interna", fora dos totais, e o filtro "Baixa interna" (todas, só elas,
    sem elas); no detalhe, a marca e o motivo;
  - **cancelar pelo ERP:** `exigeFormaDevolucao` falso na baixa interna (não houve pagamento de cliente), e o modal troca o texto de
    devolução por "A mercadoria volta ao estoque; não há dinheiro a devolver.";
  - na nuvem, o `devolvido_em_dinheiro` de um `consumo_interno` cancelado **não** é recusado (fato consumado): aplica, como hoje;
  - **o que fica para a Fase 4**, escrito no roadmap: a despesa já quitada pelo custo (PDV 16.14, item 8), gerada **também para as baixas
    gravadas antes dela**, a partir do `custo_total` da venda e do `plano_contas_id` da forma, sem as canceladas.
- **Arquivos:** `apps/api/src/relatorios/{comum-vendas.ts,vendas-geral.ts}`, `apps/api/src/dashboard/dashboard.controller.ts`,
  `apps/api/src/vendas/{vendas.controller.ts,sessoes-caixa.controller.ts,cancelamento-erp.ts}`,
  `apps/erp-web/src/paginas/vendas/{Vendas.tsx,CancelarVenda.tsx,FechamentosCaixa.tsx}`, o texto da base dos relatórios.
- **Migrações:** nenhuma; se a carga pedir um índice, a próxima livre na hora do bloco, conferida (e o merge depois das 17h, para o
  vigia implantar de madrugada).
- **Testes:** uma baixa interna, uma cancelada e uma venda misturada na `massa-relatorios-vendas.ts`, com um teste em **cada** relatório,
  no Dashboard, no resumo da sessão e nos totais da listagem: a baixa fora, a misturada dentro, e o mesmo total em todos; a prévia do
  cancelamento sem a forma de devolução; `pnpm --filter api carga:relatorios-vendas` refeito com baixas na massa, dentro das metas do
  PR-REL (a condição pesa nas consultas otimizadas lá); vitest das telas.
- **Pronto:** a parte "nada aparece no relatório de vendas" do critério 16.14; uma avaria não muda nenhum número de faturamento, lucro ou
  quantidade de vendas.
- **Depende de:** F3-B51.
- **[Feito (F3-B52b)]** README da API › decisão 278 e do ERP › decisão 124; sem migração, sem chave nova e sem a `<Version>` subir. A
  condição única tem duas formas do mesmo conjunto (`baixaInterna`, correlata, para a marca linha a linha; `NAO_BAIXA_INTERNA`, um
  InitPlan com os ids num objeto JSON, para as somas), porque o `not exists` e o `not in` tiravam o paralelismo dos relatórios na carga
  (Produtos vendidos e Curva ABC passavam das metas); com o InitPlan, todos ficaram nas metas e não foi preciso índice. Além do plano:
  o resumo da sessão traz também o valor das baixas (`totalBaixasInternas`, "a preço de venda"); a busca da venda para a troca (F3-B52)
  passou a usar a mesma condição; a troca forjada de uma baixa interna continua abatendo a devolução (o dinheiro ou o vale saiu).

#### F3-B52c – Versão mínima do caixa e a volta de uma atualização que falha, sem o Velopack (SYNC 17.3, 17.4; PDV 32.5, 32.6)
- **Tamanho:** M · **Rigor:** completo (banco do caixa, ativação)
- **Objetivo:** a parte do PR-22 que a R4 não pode esperar. Hoje nada grava em `versoes_app_pdv`, então a trava só confere os caixas na
  hora de ligar o recurso: um caixa reinstalado depois com um instalador antigo entraria e cobraria outro preço. E a migração local que
  falha deixa o caixa numa tela de erro sem saída.
- **Entregas:**
  - **versão mínima:** `implantar.sh pdv minima <X.Y.Z>` na VPS, que lê o instalador **publicado** na página de download (arquivo,
    tamanho, sha256) e chama o comando novo `dist/cli/pdv-versao.js` para gravar a versão em `versoes_app_pdv` (`windows_x64`,
    `estavel`) com `versao_minima = true`. Recusa versão que não é a publicada e, sem `--forcar`, enquanto houver terminal ativo abaixo
    dela em alguma empresa (mostra só a contagem); `--desfazer` tira a marca. Sem tabela nova: o heartbeat (aviso no login) e a ativação
    (426) já leem a tabela;
  - **alerta no ERP** quando um terminal ativo fica abaixo da versão de um recurso com trava **já ligado** (chave do
    `VERSAO_PDV_DA_CHAVE` com `trava`, ou forma do `VERSAO_PDV_DA_FORMA` oferecida na loja): aviso na linha do terminal e no Dashboard, com
    o recurso e a versão pedida; fecha quando o caixa atualiza ou o recurso é desligado;
  - **migração local que falha:** o `InicializadorBanco` fecha as conexões, devolve o banco pela cópia `antes-migracao` que ele mesmo
    acabou de fazer (arquivo temporário conferido e troca do arquivo, sem `-wal` nem `-shm`) e lança uma exceção própria; o
    `ShellViewModel` mostra "A atualização do caixa não deu certo. Nada foi perdido: instale de novo a versão anterior e avise o
    suporte", com o endereço dos instaladores. Abrir de novo a versão nova tenta outra vez, com a mesma volta. Nenhuma venda se perde: a
    falha acontece antes do login. O fato vai para o log do dia;
  - **volta depois de atualizar bem** (defeito achado em uso): em Restaurar backup, a cópia "antes de atualizar o banco" ganha "Voltar à
    versão anterior", que restaura e **fecha** o programa em vez de reabrir (reabrir migraria de novo). Só com a fila de envio vazia, ou
    com a confirmação do suporte: as vendas já enviadas voltam da nuvem pela re-hidratação (SYNC 22.2); as não enviadas ficam na cópia
    `antes-restauracao`. O caminho preferido continua sendo uma versão corrigida por cima;
  - o roteiro da volta em `docs/implantacao/roteiro-volta-versao-pdv.md` (as duas situações, o instalador anterior no GitHub Release e o
    que acontece com as vendas feitas depois), com a ordem: com a mínima já marcada, `--desfazer` antes de voltar um caixa.
- **Arquivos:** `apps/api/src/cli/pdv-versao.ts` (novo), `infra/producao/implantar.sh`, `apps/api/src/configuracoes/versao-pdv.ts`,
  `apps/api/src/terminais/`, `apps/api/src/dashboard/dashboard.controller.ts`, `apps/pdv/src/GenesisPDV.Data/InicializadorBanco.cs`,
  `apps/pdv/src/GenesisPDV.Data/Backup/RestauracaoBackup.cs`, `apps/pdv/src/GenesisPDV.App/ViewModels/{ShellViewModel.cs,RestaurarBackupViewModel.cs}`.
- **Migrações:** nenhuma.
- **Testes:** integração do comando (publicada, não publicada, terminal abaixo, desfazer) e da **ativação com versão antiga com o recurso
  ligado** (426); o heartbeat com a mínima lido pelo 0.13.0 e pelo 0.14.0 sem erro; o alerta abre e fecha; o dublê do `implantar.sh` e o
  shellcheck; PDV com uma migração que **falha de propósito** (na primeira e no meio de várias): o banco volta igual ao
  da cópia, com a fila pendente, e a versão anterior o abre; a volta depois de vendas enviadas, com o PDV da tag `pdv-v0.14.0` e os
  eventos v3 que ele não conhece (não pode travar a re-hidratação nem repetir número de venda).
- **Pronto:** "falha de migração com o banco intacto" da Definição de pronto demonstrada sem o PR-22; "canal beta e atualização
  automática" continua pendente do PR-22.
- **Depende de:** F3-B51 (a trava da forma), F3-B12.
- **[Feito (F3-B52c)]** README da API › decisão 279, do ERP › decisão 125 e do PDV › decisão 137; sem migração (Drizzle e
  local), sem chave nova e sem a `<Version>` subir. A mínima: `terminais/versao-minima-pdv.ts` + `cli/pdv-versao.ts`
  (`minima`, `desfazer`, `estado`), com a auditoria da plataforma, e o `implantar.sh pdv minima` (confere o
  `atual.json`, o instalador, o `.sha256` e o tamanho; o endereço pelo `DOWNLOAD_DOMINIO`). O alerta é **derivado** (sem
  linha em `alertas`: some sozinho quando o caixa atualiza ou o recurso é desligado): `recursosAcimaDaVersao` em cada
  terminal (a marca "cobra diferente" na listagem e a linha no detalhe) e o painel `caixasAbaixoDeRecurso` no Início.
  No caixa: `MigracaoBancoFalhouException` e `DevolverBancoDaCopia` no `InicializadorBanco`, a tela "A atualização do
  caixa não deu certo", e o F2 "Voltar à versão anterior" no Restaurar backup (`VOLTAR`, ou `VOLTAR <n> SUPORTE` com a
  fila cheia; fecha sem reabrir; a auditoria com `volta_de_versao`). O roteiro em
  `docs/implantacao/roteiro-volta-versao-pdv.md`. **Não coberto na sessão:** a volta com o PDV da tag `pdv-v0.14.0`
  re-hidratando eventos v3 (vai para o ensaio da R4, F3-B53) e o Windows de verdade.

#### F3-B53 – Release R4 (PDV 0.15.0): anúncio da v3 e ensaio
- **Tamanho:** M · **Rigor:** enxuto (versão e documentação), mas com o ensaio completo
- **Pré-requisitos:**
  - o **roteiro da R3** rodado e registrado pelo dono. Se a loja for direto do 0.13.0 para a 0.15.0, o roteiro da R4 leva também os itens
    da R3 (gelada, F8, complementos, lote, etiqueta, logotipo, crachá);
  - a **cópia do banco fora da VPS** (BV-B5, D163) em produção, com uma restauração ensaiada a partir dela: da R4 em diante a nuvem guarda
    o que o caixa não consegue reenviar (vale emitido ou cancelado no ERP);
  - o **F3-B71** (PR próprio) em produção: sem o `db:pos-restauracao`, um banco restaurado deixaria os caixas com o cadastro velho.
- **Entregas:**
  - **anúncio:** `venda.finalizada` passa a **[1, 2, 3]** e `vasilhame.movimentado` a [1, 2], mais os tipos novos em v1
    (`troca.registrada`, `vale.*`, `pessoa.criada_no_caixa`). A **v2 não sai**: o 0.14.0 só abre as telas da onda R3 com a versão 2 exata
    na lista (`RecursoNuvem.OndaR3`); com [1, 3], perderia complementos, gelada, F8, lote e suspensão e voltaria a gravar a v1;
  - versão 0.15.0 no `Directory.Build.props`; READMEs (API, ERP, PDV);
  - **ensaio** `ReleaseR4E2ETests` (PDV desta árvore × API desta árvore) com promoção, cliente novo, comodato, vale, troca, baixa interna e
    o cancelamento dela; mais a **atualização direta de um banco da 0.13.0** (e da 0.14.0) para a 0.15.0, com venda pendente na fila;
  - **matriz de compatibilidade:** o 0.13.0 e o 0.14.0 das tags contra a API nova **vendendo normalmente**, com os dados novos descendo no
    pull (promoções, vales, formas `consumo_interno` inativas e ativas). Eles não têm troca, vale nem baixa: o ensaio não pede isso deles.
    A lista de tags é a do job `compatibilidade` (PR-24); conferir antes, no ERP › Terminais, a versão de cada caixa em uso;
  - **publicação, sem canal beta** (o canal por terminal é do PR-22): com a API da onda no ar, o dono cria o release `pdv-v0.15.0` marcado
    como **pre-release** (o vigia e a página de download o ignoram) e instala só no caixa da **Treino**, pelo arquivo do release; roteiro
    aprovado, desmarca o pre-release, e o vigia publica para todos. O `preparar-release-manual.sh --conferir`, que hoje recusa o
    pre-release, ganha a opção `--pre-release` (confere os arquivos e a tag e diz que ainda não está na página); o `PASSO-A-PASSO.txt` traz
    os dois momentos;
  - **mínima:** com **todos** os caixas na 0.15.0, o dono roda `implantar.sh pdv minima 0.15.0` (F3-B52c) e só depois liga os recursos;
  - **o que o dono liga, e com qual trava:** promoções e comodato pela chave (`VERSAO_PDV_DA_CHAVE`, trava dura); "Avarias" e "Baixas de
    utilização em loja" ativadas em ERP › Formas de pagamento (a trava do F3-B51), sem migração que as ative sozinha; o vale como
    pagamento **sem chave nem trava** (D225): aparece com a v3 anunciada e a forma "Vale Compra" ativa e com "usa no PDV". O comodato só depois do "ok" do contador, e a primeira troca só com todos os caixas da loja na
    0.14.0 ou mais nova;
  - **documentos:** `docs/implantacao/notas-versao-pdv-0.15.0.md` (com "as formas de baixa interna só se ativam com todos os caixas na
    0.15.0") e `docs/implantacao/roteiro-release-r4.md` (instalação, promoção, cliente, comodato, vale, troca, **uma baixa interna e o
    cancelamento dela** na Treino, fechamento sem a forma na contagem, volta de versão), com a tabela "coberto na sessão / no roteiro /
    não coberto"; a parte da R4 do `docs/implantacao/checklist-ligar-fase3.md` (F3-B69: recurso, tela, valor sugerido, versão mínima,
    permissões, teste no balcão), criada aqui se ainda não existir; a frase da trava no `roteiro-release-r3.md` conferida.
- **Arquivos:** `apps/api/src/sync/handlers/` (os `anunciada: false` da onda), `apps/api/src/sync/contratos-eventos.spec.ts`,
  `apps/api/test/integracao/versoes-eventos.test.ts`, `apps/pdv/tests/GenesisPDV.E2E.Tests/`,
  `apps/pdv/instalador/linux-wine/{preparar-release-manual.sh,publicar-release.sh,teste/}`, `docs/implantacao/`.
- **Migrações:** nenhuma.
- **Testes:** a lista exata de versões anunciadas (`contratos-eventos.spec.ts` e `versoes-eventos.test.ts`) com a **v2 exigida**; a matriz
  com o `pdv-v0.13.0` e o `pdv-v0.14.0`, este ainda com as telas da R3 abertas e gravando a v2; o dublê do `--conferir --pre-release`.
- **Pronto:** a API da onda em produção antes do release; `verificar-local.sh` verde com a matriz na tabela do PR; D63 feita; `dotnet test`
  do PDV no Windows do dono; o roteiro da Treino registrado **antes** de desmarcar o pre-release.
- **Depende de:** F3-B34..B52c, inclusive o B37A e o B50A; F3-B71; BV-B5.
- **[Feito (F3-B53)]** README da API › decisão 280, do ERP › decisão 126 e do PDV › decisão 138; SYNC 17.5; sem migração
  (Drizzle e local), sem evento, handler, pacote ou chave novos. A API anuncia `venda.finalizada: [1, 2, 3]` (a v2
  exigida), `vasilhame.movimentado: [1, 2]` e os tipos novos na v1; a `<Version>` 0.15.0. O ensaio `ReleaseR4E2ETests`
  (sétimo caixa do `servidor.ts`; promoção criada pelo ERP no próprio ensaio, porque o e2e das tags 0.14.x confere uma
  promoção só no espelho; a baixa do comodato no F11 › V e o crédito de casco em vale, o `vasilhame.movimentado` v2 que
  o PDV monta passando pelo handler; a trava da chave fica com a integração do F3-B12) e o `AtualizacaoReleaseR4Tests` (a atualização direta do banco do 0.13.0 e do 0.14.x com a
  venda pendente); a matriz com a `pdv-v0.14.1`; o `--pre-release` do `preparar-release-manual.sh` e o teste do dublê;
  as notas da 0.15.0, o roteiro da R4 e a parte da R4 do `checklist-ligar-fase3.md`. **Publicação:** com a D282 o merge
  cria o release já publicado; a D241 (pre-release na Treino primeiro) segue pelo dono, que marca o release automático
  como pre-release no site antes da meia-noite (o merge entre 17h e 22h dá o tempo) e só instala na Treino depois do
  "ok" da implantação da API: **D284**, padrão até a confirmação do dono. A devolução em vale do ERP, que vale em todas
  as lojas com a API nova, só numa loja que já tem caixa na 0.15.0: **D285**, padrão até a confirmação do dono. **Não
  coberto na sessão:** o `dotnet test` no Windows, o roteiro da Treino e a volta com o PDV da tag re-hidratando as vendas
  da v3 (só no roteiro, se precisar); os pré-requisitos (roteiro da R3, restauração da cópia fora da VPS, F3-B71) ficam
  com o dono antes do release.

### PR-28 – Venda no ERP e devolução

**Regras do PR inteiro (revisão de 24/12/2026):**
- **Dependências de `main`:** começa com os PR-23 a PR-27 juntados. O PR-24 (comodato), o PR-25 (vale e troca) e o PR-27 (baixa
  interna) ainda mudam o `montarMovimentos`, e a extração do F3-B57 parte da versão final dele.
- **Numeração:** a migração, as decisões técnicas (API, ERP, PDV) e as do dono usam **o próximo número livre na hora do bloco,
  conferido** no journal do Drizzle, nos READMEs e no roadmap §16. A única migração do PR é a do F3-B56. Nenhuma migração EF, nenhum
  evento novo e nenhuma mudança em `versoes_schema`.
- **O merge é a implantação** (D119). Este PR recria um trigger da `vendas`: o corpo do PR pede a liberação do merge **depois das 17h**,
  para o vigia implantar depois da meia-noite, com as lojas fechadas.
- **O que muda no dia do merge** (vai no corpo do PR): no ERP, quem tem `vendas.criar` passa a ver "Nova venda", e quem tem
  `vendas.cancelar` e `vendas.ver`, "Devolução"; quem edita as configurações vê o editor de templates. Nos caixas instalados, nada: eles
  recebem o template que o dono editar, mas nenhuma versão até o 0.14.0 lê templates, e só a partir do 0.14.0 mostram a devolução feita
  no ERP. A tela só aparece no menu com o PR inteiro (nenhum bloco é juntado sozinho).
- **Matriz de compatibilidade obrigatória**, embora o PR seja só de nuvem: mexe no handler do `venda.finalizada`, nas tabelas que descem
  (`vales`, `vendas_status_pdv`, `templates_documentos`) e na `packages/shared`. Roda o `apps/api/test/e2e-pdv/compatibilidade.sh` (o job
  `compatibilidade` do `verificar-local.sh`, do PR-24) com um vale emitido no ERP e uma venda devolvida no ERP descendo, e o resultado
  vai na tabela do PR.
- **Dado que só existe na nuvem:** o caixa não consegue reenviar a venda, a devolução e o vale feitos no ERP. A cópia do banco fora da
  VPS (BV-B5) tem de estar em produção, com um ensaio de restauração, antes de o dono começar a usar a venda do ERP; com ela em uso,
  avaliar um backup extra no meio do dia.
- O PR preenche as suas linhas do `docs/implantacao/checklist-ligar-fase3.md` (F3-B69): permissões, "Nº da próxima venda", as chaves da
  aba Vendas e os templates.
- **Decisões desta revisão:** D244 a D251, com a D230 e a D231 do PR-26 (roadmap §16; `docs/planos/decisoes-do-dono.md`).

#### F3-B54 – Cálculo da venda no shared, em decimal e com paridade com o caixa
- **Tamanho:** G · **Rigor:** completo (dinheiro, estoque)
- **Entregas:** `packages/shared/src/venda-calculo.ts`, tudo em `Dec`:
  - **preço:** `resolverPrecoDec`, a regra do `resolverPreco` (que já tem o F8 e o parcelado, F3-B17/B18) com o que falta, a
    **embalagem** (candidato `preço ÷ fator` sem arredondar, com o desempate do `MotorPreco`) e o preço **manual**; sem promoção
    automática (F3-Q40/D110). O `resolverPreco` atual (Simular do mix) passa a usar o `resolverPrecoDec` por baixo: uma regra só;
  - **combo:** `expandirCombo` (como o `Venda.AdicionarCombo`): uma linha por componente com as colunas `kit_*`, a alternativa e o
    acréscimo dela, e o rateio do `RateioCombo.cs` (peso = preço de varejo × quantidade; Σ = valor do combo; nenhuma linha abaixo de
    R$ 0,01);
  - **ficha técnica:** `componentesDaFicha` (como o `Venda.ComponentesEstoque`): os insumos do Produzido multiplicados, com a perda e em
    3 casas, e a ficha do produto vinculado ao complemento;
  - **totais:** `ratearVenda` com as garantias do `Rateio.cs` e a regra do líquido mínimo; `calcularVenda` (totais, frete em
    `frete_rateado` e limite de desconto, excluído o de origem `cliente`);
  - **vetores:** ampliar o `packages/shared/testes/precos/regra-preco.vetores.json`, que os dois lados já conferem (`precos.spec.ts` e
    `PrecosVetoresTests.cs`), com a embalagem e o manual; arquivos novos só para rateio, combo, ficha e totais, lidos pelo vitest e por
    um xUnit do PDV.
- **Migrações:** nenhuma.
- **Testes:** propriedade (Σ partes = valor; líquido mínimo); paridade com o `MotorPreco`, o `Rateio.cs`, o `RateioCombo.cs` e o
  `Venda.ComponentesEstoque`; combo com alternativa e acréscimo, com peso zero e com preço menor que R$ 0,01 por componente (recusado);
  ficha com perda; `calcularVenda` passa no `conferirSomasVenda` (inclusive a soma do combo e o frete); o Simular do mix com os mesmos
  resultados de antes; nenhum vetor exige `valor_bruto = preço × quantidade` com `origem_preco = 'balanca'`.
- **Pronto:** o ERP e a API calculam igual ao caixa, do preço à ficha técnica.
- **Depende de:** F3-B17, F3-B18, F3-B35, F3-B36 (a regra geral do líquido mínimo em C# nasce com as promoções).
- **[Feito (F3-B54)]** README da API › decisão 281 e do PDV › decisão 139; ERP 15.4.3; sem migração (Drizzle e local), sem
  evento, rota, pacote ou chave novos, sem a `<Version>` subir. O `venda-calculo.ts` com `resolverPrecoDec` (a embalagem
  sem arredondar e o manual, com o `preco_tabela` do `PrecoTabelaParaPrecoManual`), `valorDaLinha`, `precoSemQuantidade`,
  `ratearCombo`/`expandirCombo`, `componentesDaFicha`/`componentesDaFichaComplemento`, `ratearVenda` e `calcularVenda`
  (o desconto do cliente primeiro e fora do limite, o frete rateado como acréscimo pela mesma base); o `resolverPreco`
  e o `faixaAplicavel` do Simular por cima dele. Os vetores: 18 casos novos no `regra-preco.vetores.json` (embalagem e
  manual, 16 com a linha inteira conferida pela `Venda`) e os arquivos `rateio`, `combo`, `ficha` e `totais`
  (`VendaCalculoVetoresTests` no PDV). Duas escolhas registradas na decisão 281: o shared **recusa** o que o caixa
  ajusta em silêncio ao recalcular (o desconto acima do máximo), porque recebe a venda inteira de uma vez; e o desconto
  do item numa linha de combo é recusado (o caixa o reparte pelo combo, `AplicarDescontoCombo`, que fica fora; no ERP o
  desconto do combo vai no total). Sem D nova.

#### F3-B55 – Templates de documentos (ERP 9.6)
- **Tamanho:** M · **Rigor:** completo (XSS)
- **Entregas:**
  - **catálogo único de variáveis** no shared, por tipo de template, que aceita os nomes dos templates já gravados pelo seed em todas as
    empresas (`{{orcamento.codigo}}`, `{{orcamento.itens}}`, `{{orcamento.total}}`, `{{venda.itens}}`,
    `{{configuracao.vendas.titulo_recibo}}`) **e** os da ERP 9.6 (`{{orcamento.numero}}`, `{{itens}}`, `{{totais.*}}`), como
    sinônimos; `renderizarTemplate(conteudo, dados)` com escape. Variável desconhecida é recusada ao gravar (422, com o nome dela);
  - **template padrão novo** `impressao_venda` em `TEMPLATES_PADRAO` (hoje falta, e é o do botão Imprimir): o seed é idempotente e o cria
    também nas empresas existentes, na pós-migração;
  - CRUD `/templates-documentos` com as permissões de configurações e sanitização do HTML no servidor. O **formato é definido pelo
    tipo**: `recibo_venda`, `vale_compra` e `cupom_*` são sempre `texto` (impressora térmica); os demais editados aqui, `html`. A **loja
    não muda** depois de gravada (422 legível, antes do `tg_templates_documentos_filtro_imutavel`). Toda gravação com `travaVersao`,
    porque a tabela desce aos caixas (`TEMPLATES_PDV`);
  - ERP: editor `@mantine/tiptap` só nos `html` e texto simples nos `texto`; aba Orçamentos e seleção dos templates de venda e recibo na
    aba Vendas; pré-visualização com dados inventados; `vendas.titulo_recibo` e `vendas.usa_recibo` com a ajuda do efeito real no ERP
    (saem do "sem efeito ainda", com o aviso de que o caixa ainda não as lê, se for o caso no merge).
- **Migrações:** nenhuma (o índice é do F3-B2).
- **Testes:** XSS (`<script>`, `onerror`, `javascript:`); **todos os `TEMPLATES_PADRAO` renderizados sem variável desconhecida nem vazia**;
  sinônimos com o mesmo resultado; `impressao_venda` criado numa empresa existente e não recriado se já houver padrão; formato divergente
  do tipo e troca de loja recusados; um padrão por tipo e loja; 403 e loja não permitida.
- **Pronto:** imprimir venda e orçamento usa o template padrão, com os templates que as empresas já têm.
- **Depende de:** F3-B2, F3-B12.
- **[Feito (F3-B55)]** README da API › decisão 282 e do ERP › decisão 127; ERP 9.6, 9.10; sem migração, sem evento, sem
  mudança no que desce aos caixas, sem a `<Version>` subir. Pacotes novos: `sanitize-html` na API; `@mantine/tiptap` e o
  Tiptap 3 no ERP (carregado sob demanda). O `templates.ts` do shared (catálogo, sinônimos, `renderizarTemplate` com
  escape, `formatoDoTipo`, `valoresDaVenda`, contratos), o `impressao_venda` no seed (criado nas empresas existentes pela
  pós-migração), as rotas `/templates-documentos` (CRUD, `pre-visualizar` e `padrao`, o padrão em vigor que o Imprimir do
  F3-B58 e do F3-B61 lê) e, no ERP, a aba Orçamentos, o bloco dos templates da venda e do recibo na aba Vendas, a
  pré-visualização num quadro isolado e o `util/impressao-template.ts`. Escolhas técnicas registradas na decisão 282
  (complementos da D251, sem pergunta nova ao dono): só os tipos com catálogo são editáveis (OS, remessa de boleto e
  WhatsApp ficam com a fase deles); o tipo também não muda depois de gravado; o padrão de todas as lojas não se desmarca,
  desativa nem exclui (marca-se outro). Os botões Imprimir são do F3-B58 e do F3-B61. Sem D nova.

#### F3-B56 – Rascunho da venda ERP
- **Tamanho:** M/G · **Rigor:** completo (grava documento, migração)
- **Entregas:**
  - **API:** `POST /vendas` (rascunho, caixa 0, `canal = 'erp'`, `tipo = 'venda'`, `operador_id` = usuário), `PUT /vendas/:id` (itens,
    pagamentos, complementos; venda com `for update` e a `versao` lida pela tela, 409 se mudou), `DELETE /vendas/:id` (só rascunho,
    exclusão lógica) e `PUT /vendas/:id/complementos` (também depois de finalizada);
  - **número:** reservado com o `lerNumeracaoVendaErp(tx, lojaId, true)` que já existe (F3-B12: trava o contador e considera o maior número
    gravado), gravando o `proximoNumero` no contador; nada de numeração nova. O comentário dele, que aponta o F3-B54, passa a F3-B56;
  - **o servidor recalcula tudo** pelo cadastro com o F3-B54 (preço, combo, ficha, rateio, totais) e não confia na conta da tela. A lista
    da ficha não é gravada no item: o Finalizar a calcula de novo;
  - **permissões** (D244, sem permissão nova): `POST` com `vendas.criar`; `PUT` e `DELETE` do rascunho, os Complementos e
    o Finalizar com `vendas.editar`, **ou** com `vendas.criar` quando o rascunho é do próprio usuário (o perfil Vendedor só tem
    `vendas.criar` e precisa terminar a própria venda); mais `vendas.alterar_preco` e `vendas.desconto_acima_limite`. As que devolvem o
    detalhe exigem também `vendas.ver`, como o cancelamento;
  - `vendas.permite_produtos_iguais` = Não recusa o mesmo produto (e variação) em duas linhas;
  - **leitura:** `SITUACOES_FILTRO_VENDA` ganha `rascunho`; com ele, o período vale sobre `iniciada_em` (o rascunho não tem dia
    operacional, e o filtro padrão "hoje" o esconderia); "Todas" continua sem o rascunho; toda consulta de rascunho filtra
    `excluido_em is null`; a prévia e o cancelamento continuam recusando rascunho. O `GET /vendas/:id` passa a ler o rascunho e a devolver
    o que o formulário precisa: complementos, promoção, colunas do combo, frete, volumes, endereço, parcelas e a `versao`;
  - **triggers:** o `tg_itens_venda_imutavel` do F3-B1 já deixa o rascunho incluir, alterar e excluir itens. Na migração, o
    `tg_vendas_imutavel` é **recriado** com `data_entrega`, `observacao`, `observacao_nfe`, `frete_modalidade`, `frete_tipo`, `volumes` e
    `transportadora_id` na lista livre (um trigger novo sozinho não libera nada: o antigo recusaria com `DOCUMENTO_IMUTAVEL`), e o
    `fn_vendas_complementos_erp` novo recusa mudá-las na venda fechada quando `canal <> 'erp'` ou `status = 'cancelada'`.
    **`valor_frete` fica de fora**: entra no total e não muda depois de finalizada.
- **Arquivos:** `apps/api/src/vendas/{vendas.controller.ts,rascunho-erp.ts (novo)}`, `apps/api/src/lojas/numeracao-venda-erp.ts`,
  `packages/shared/src/vendas.ts`, `apps/api/drizzle/empresa/`.
- **Migrações:** empresa, a próxima livre na hora do bloco, conferida (`<n>_vendas_erp`; só triggers, sem coluna nova).
- **Testes:** numeração em corrida (dois rascunhos; um rascunho e o "Nº da próxima venda"; contador atrasado); "Numeração própria";
  rascunho excluído não devolve o número nem aparece; Vendedor termina o próprio rascunho e recebe 403 no de outro; loja não permitida;
  preço ou combo adulterado pela tela sai recalculado; o filtro Rascunho de um dia anterior; os triggers nos PostgreSQL 16 e 18 (venda do
  PDV finalizada continua imutável nessas colunas; ERP finalizada libera só elas, nunca o `valor_frete`; ERP cancelada não libera nada);
  `contratos-eventos.spec` sem mudança.
- **Pronto:** um rascunho criado, editado e excluído pela API, com o número certo e sem aparecer em nenhum relatório.
- **Depende de:** F3-B54, F3-B12.
- **[Feito (F3-B56)]** README da API › decisão 283; ERP 15.4.2; MD 3.11.2 e 3.11.3; migração `0035_vendas_erp` (só
  triggers), sem evento novo, sem mudança no que desce aos caixas, sem a `<Version>` subir, sem D nova. `vendas/rascunho-erp.ts`
  (criar, gravar, excluir e a aba Complementos, com o recálculo pelo F3-B54), as rotas no `vendas.controller.ts`, o
  `lerNumeracaoVendaErp` devolvendo o caixa 0, os contratos do rascunho e o detalhe ampliado no `vendas.ts` do shared, a
  situação Rascunho no filtro do ERP. Escolha técnica (decisão 283): a role do runtime não apaga as linhas com `versao`,
  então o `PUT` exclui logicamente as linhas vivas e regrava cada posição na mesma linha (`on conflict` nos índices únicos
  da sequência), e o detalhe lê só as vivas; a versão do rascunho é a maior entre a da venda e a das linhas, lida num
  comando depois da trava (lida no mesmo comando, um `PUT` concorrente que mudou só as linhas passava sem o 409). Também
  no contrato: o lote escolhido do item (`loteId`, conferido e gravado em `lote_id`/`lote`/`validade_lote`, devolvido
  no detalhe; a baixa e o FEFO são do F3-B57), o `formularioRascunho` do detalhe (o desconto do cliente ligado ou
  retirado, o do operador e o acréscimo como digitados, lidos da auditoria da última gravação) e o `iniciadaEm` da
  lista. **Para o
  F3-B57:** os relatórios, o estoque, o estorno e as trocas leem `itens_venda`/`pagamentos_venda` sem `excluido_em is null`
  (a venda do caixa nunca tem linha excluída): o Finalizar tem de garantir que a venda do ERP só conte as linhas vivas.
  Os triggers foram conferidos no PostgreSQL 16 local; o 18 fica para a verificação local completa do PR.

#### F3-B57 – Finalizar a venda ERP
- **Tamanho:** G · **Rigor:** completo (estoque, dinheiro)
- **Entregas:**
  - **1º passo, extração sem mudar comportamento:** o `montarMovimentos` de `sync/handlers/vendas.ts` vai para
    `apps/api/src/vendas/movimentos-venda.ts` com uma **origem explícita** `{estoqueId, lojaId, usuarioId, terminalId | null,
    eventoId | null, tipoVenda: 'VENDA_PDV' | 'VENDA_ERP'}` no lugar do `ContextoHandler`, e a baixa do complemento já resolvida por quem
    chama (a `versaoOrigem` fica no handler; a venda ERP usa sempre a regra da v2). O `tipoVenda` vale no item **e** no complemento.
    Extraídos junto: `comissoesDosItens`, `custoDosItens` e `custoDosComplementos`;
  - **`POST /vendas/:id/finalizar`**, numa transação com a venda travada: recalcula pelo F3-B54 e valida soma dos pagamentos = total,
    vendedor com `pdv.forca_escolha_vendedor`, modalidade de frete com `vendas.exige_tipo_frete`, forma que exige pessoa e estoque pela
    F3-Q39; grava `finalizada_em` e `dia_operacional`; `VENDA_ERP`, `BAIXA_INSUMO` e componentes; FEFO; custos; comissão prevista;
    pagamentos e parcelas pela F3-Q41; auditoria; o segundo clique devolve a venda já finalizada, sem lançar de novo;
  - **estoque (D109, sem chave nova):** com `vendas.valida_estoque`, o item sem saldo dá 422 com a lista; sem ela, finaliza e abre
    `ESTOQUE_NEGATIVO` igual à venda do PDV. A mesma chave desce aos caixas e bloqueia a venda no balcão: a ajuda dela em `rotulos.ts`
    passa a "Vale para a venda do ERP e para todos os caixas";
  - **formas aceitas** (D246): as comuns, inclusive a prazo, como registro manual; recusadas, com mensagem clara, `vale`,
    `consumo_interno` e a cobrança integrada (`integracao` `tef` ou `pix_dinamico`). O limite de crédito do cliente só **avisa** até a
    Fase 4 (ainda não há contas a receber para somar);
  - **cancelamento da venda ERP** pelo endpoint do F3-B11, que hoje a barra: `VENDA_ERP → CANC_VENDA_ERP` em `ESTORNO_DO_MOVIMENTO` (sem
    isso a venda cancelaria sem devolver a mercadoria); o bloqueio `nao_pdv` passa a valer só para canal de integração, com a mensagem e o
    comentário corrigidos em `packages/shared/src/vendas.ts`; `exigeFormaDevolucao` verdadeiro também no `canal = 'erp'` com total acima
    de zero (não há sessão, e hoje não perguntaria nada), sem desfazer os ajustes do F3-B42 e do F3-B52; auditoria com "do ERP" no lugar de
    "do caixa 00";
  - **relatórios:** a venda do caixa 0 conta em todos os relatórios de venda pela `VENDA_CONTA`. A coluna Caixa mostra **"ERP"** (tela e
    Excel), o filtro de caixa aceita o 0, o operador é quem lançou no ERP e, sem vendedor, ela entra em "Sem vendedor". A nota do
    Fechamento de caixa diz que a venda do ERP fica fora por não ter sessão, então a soma dos fechamentos pode ser menor que o Vendas geral.
- **Migrações:** nenhuma.
- **Testes:** o handler do PDV verde depois da extração, com os mesmos movimentos e custos; combo com alternativa, ficha técnica e
  complemento (este como `VENDA_ERP`); lote escolhido e FEFO; saldo negativo com a chave ligada e desligada; dois Finalizar ao mesmo tempo;
  cada forma recusada; frete e vendedor obrigatórios; limite de crédito só avisa; **cancelar a venda ERP com lote, combo, ficha e
  complemento volta tudo e pede a forma de devolução**; **uma venda do caixa 0, finalizada e depois cancelada, em cada relatório**
  (Dashboard, Movimentação, Vendas geral, Produtos vendidos, Por forma de pagamento, Evolução, Produtos x Clientes e Curva ABC), com o
  mesmo total em Dashboard, Vendas geral, Por forma e Curva ABC, e fora do Fechamento de caixa; `recalcular-saldos` idêntico.
- **Pronto:** "Venda feita no ERP (caixa 0) baixa o estoque da loja e aparece nos relatórios junto com as do PDV".
- **Depende de:** F3-B56, F3-B11, F3-B39, F3-B42, F3-B51 (as mudanças do `montarMovimentos` e do estorno já juntadas).
- **[Feito (F3-B57)]** README da API › decisão 284; ERP 15.4.2 e 15.4.3; sem migração, sem evento novo, sem mudança no
  protocolo com os caixas, sem a `<Version>` subir, sem D nova. `vendas/movimentos-venda.ts` (a extração com a origem explícita; o
  handler do caixa monta a dele), `vendas/finalizar-erp.ts` e a rota `POST /vendas/:id/finalizar` (o corpo é o do `PUT`:
  grava o rascunho recalculado e finaliza na mesma transação; o segundo clique volta `jaFinalizada`), os contratos
  (`finalizarVendaSchema`, `RECUSAS_FINALIZAR_VENDA`, `FaltaEstoqueFinalizar`, `RespostaFinalizarVenda`,
  `rotuloCaixaVenda`) no shared, o cancelamento da venda do ERP (`CANC_VENDA_ERP`, `nao_pdv` só na integração, a forma de
  devolução sempre pedida quando há valor recebido a devolver, sem o que ficou a prazo, "do ERP" na auditoria), a
  relevância `compra` do cliente na loja da venda (MD 3.5.4), as trocas aceitando a venda do ERP como origem, o Caixa "ERP" na tela e
  no Excel do Vendas geral, a nota do Fechamento de caixa e a ajuda do `vendas.valida_estoque`. Escolhas técnicas (decisão
  284): o movimento leva a hora do Finalizar, sem terminal nem evento; a ficha técnica é calculada no Finalizar (o rascunho
  não a grava); a venda do ERP não mexe em vasilhame nem grava a `vendas_status_pdv`; o `excluido_em is null` (a
  pendência do F3-B56) entrou nas condições dos relatórios, no estorno, no cancelamento, nas trocas e nos filtros da
  listagem; a forma a prazo que chega sem vencimentos ganha as parcelas mensais a partir do dia da venda com
  `vendas.gera_datas_parcelamento` ligada (o servidor só completa o que faltar: os vencimentos editáveis são da tela do
  F3-B58). Os testes de integração rodaram no
  PostgreSQL 16 local; o 18 e a matriz de compatibilidade ficam para a verificação local completa do PR. A tela (o botão
  Finalizar, as recusas, a lista do que falta e os avisos) é do F3-B58.

#### F3-B58 – Telas da venda ERP e listagem completa (ERP 15.4)
- **Tamanho:** M · **Rigor:** enxuto (tela)
- **Entregas:**
  - `/vendas/nova` (registrada **antes** da rota `/vendas/:id/:aba?` que já existe, senão "nova" é lida como id) e `/vendas/:id/:aba`:
    Dados Gerais com `GradeItens` (Produto, Lote, Qtd, Preço, Desconto, Total, Saldo; combo com a escolha das alternativas);
    Complementos; Financeiro; Histórico; Documento fiscal "Fase 3F". Gravar, Finalizar, Imprimir (`impressao_venda`), Cancelar, Voltar;
    aviso fixo da F3-Q38;
  - Complementos editáveis depois de finalizada, menos o valor do frete; Financeiro com o aviso do limite de crédito e só as formas aceitas;
  - `vendas.gera_datas_parcelamento` = Sim gera os vencimentos mensais, editáveis; sai o "sem efeito ainda" dela, de
    `vendas.exige_tipo_frete` e de `vendas.permite_produtos_iguais` (a constante `VENDA_ERP` de `rotulos.ts` some);
  - listagem: "Rascunho" na Situação, o filtro **"Documento fiscal: Sem documento"** (ERP 15.4.1), Nova venda e Exportar. A coluna e o
    filtro Vendedor já existem desde o F3-B28. O **Exportar** usa o mecanismo que já existe (`ExportacaoRelatorios`, na hora ou em
    tarefa), com um provedor de acesso próprio, como o do catálogo (`produtos/exportacao.ts`): `garantirPodeExportar(sessao, 'vendas')`
    (`vendas.exportar` ou `relatorios.exportar`) e `vendas.ver`, conferidos de novo na execução da tarefa; custo e lucro só com
    `vendas.ver_lucro`;
  - detalhe mostrando complementos, lote, promoção, origem do preço e peso digitado.
- **Migrações:** nenhuma.
- **Testes:** vitest (totais ao vivo pelo shared; os filtros; `/vendas/nova` abre o formulário; as datas do parcelamento; nenhuma chave da
  venda ERP com "sem efeito ainda"); integração da exportação (só com `vendas.exportar` exporta; sem `vendas.ver_lucro` não sai custo;
  permissão retirada antes da tarefa recusa; loja não permitida); e2e Playwright fora do CI, rodado localmente.
- **Pronto:** um usuário sem treino faz uma venda ERP do começo ao fim.
- **Depende de:** F3-B57, F3-B55.
- **[Feito (F3-B58)]** README da API › decisão 285, do ERP › decisão 128; ERP 15.4.1 e 15.4.2; sem migração, sem evento
  novo, sem mudança no protocolo com os caixas, sem a `<Version>` subir, sem D nova. No ERP, `paginas/vendas/FormularioVenda.tsx`
  (`/vendas/nova` antes de `/vendas/:id/:aba?`, o rascunho de quem pode alterá-lo no mesmo formulário, a grade com Produto,
  Lote, Qtd, Preço, Desconto, Total e Saldo, as escolhas do combo e dos complementos, as abas, os botões com os modais de
  confirmação, as recusas do Finalizar e o aviso fixo da F3-Q38), os Complementos editáveis depois de finalizada sem o valor do
  frete, o detalhe com o lote, os complementos, a promoção e a origem do preço, o Imprimir com o recibo não fiscal quando a
  loja usa recibo, e a listagem com Nova venda, o filtro "Documento fiscal: Sem documento" e o Exportar (o `Listagem` aceita
  a exportação em tarefa); as três chaves saem do "sem efeito ainda" (a `VENDA_ERP` saiu de `rotulos.ts`). Na API, `GET
  /vendas/opcoes-erp` (as formas aceitas, os vendedores e as chaves, para o Vendedor sem `formas_pagamento.ver`), `POST
  /vendas/previa` (o cálculo da gravação sem gravar, com o cadastro e o aviso do limite), `vendas/listagem.ts` (as
  condições comuns à tela e ao arquivo) e o provedor `GET /vendas/exportacao` (o acesso conferido de novo na tarefa; custo e
  lucro só com `vendas.ver_lucro`), o filtro `documentoFiscal` e o `emUso` do padrão do `recibo_venda`. Escolhas técnicas: os
  totais ao vivo saem do `calcularVenda` do shared sobre as linhas da prévia do servidor (o preço tem uma regra só, a que
  grava); as parcelas mensais foram para o shared (`parcelasMensaisVenda`, a mesma conta da tela e do servidor); a embalagem
  não é escolhida na tela. Na revisão do bloco: o Finalizar recusado da venda nova abre o rascunho que criou (sem outro
  `POST /vendas` nem número gasto); `/vendas/nova` só com `vendas.criar` (D244); o modal "Preço parcelado" com o novo
  total (ERP 15.4.2); o aviso do limite de desconto antes de gravar; a prévia sem o saldo do estoque da loja fora dos
  estoques permitidos (decisões 89/149); uma função só para as alternativas do combo (`alternativaOferecida`); a ajuda de
  `vendas.gera_datas_parcelamento` falando da forma a prazo. Testes: `FormularioVenda.test.tsx` (vitest), `telas-venda-erp.test.ts` (integração no PostgreSQL
  16 local) e o e2e `e2e/fluxo-venda-erp.spec.ts` (Playwright, rodado localmente: a venda do começo ao fim, verde); o
  PostgreSQL 18 e a matriz de compatibilidade ficam para a verificação local completa do PR.

#### F3-B59 – Devolução no ERP (ERP 15.4.3)
- **Tamanho:** G · **Rigor:** completo (estoque, dinheiro)
- **Entregas:**
  - **`POST /vendas/:id/devolucoes`** (`travaVersao`, e então a venda com `for update`), com motivo obrigatório de 15 a 255
    (`trocas.motivo` não aceita nulo): quantidade ≤ vendida − já devolvida, valor pela regra do restante (Padrões); `DEVOLUCAO_ERP` ao
    `custo_unitario` do item, no lote dado pela `partesDevolvidas` do F3-B10 (como no F3-B43), destino avaria no tipo Avaria; combo por
    `pdv.troca_kit_parcial`; Produzido só devolve o valor; o casco cobrado segue a regra do F3-B43. Grava `quantidade_devolvida`,
    `vendas.devolucao`, `trocas.origem = 'erp'` e `registrarStatusPdv` (na venda do ERP não grava nada: não há caixa que a leia);
  - **bloqueios e avisos do cancelamento reaproveitados** (D245): venda do PDV com a **sessão ainda aberta** não se
    devolve no ERP ("faça a troca no caixa", como a D112); bloqueiam também a cancelada, a que tem documento fiscal e a que tem
    cancelamento do caixa pendente ou parado na fila. `avisosCancelamento` (caixa offline, eventos pendentes, caixa abaixo da
    `VERSAO_PDV_LE_STATUS_VENDA`) com o "Estou ciente". Ficam numa função comum, com os textos de cada ação e sem o `com_troca`, porque
    devolver o resto de uma venda já devolvida em parte é permitido; `GET /vendas/:id/devolucoes/previa` para o modal;
  - **resolução** `vale_troca` ou `dinheiro` (F3-Q45). O vale usa a emissão pelo ERP do F3-B50 (`montarCodigoVale` com o caixa `CAIXA_ERP`,
    numeração `vale` do caixa 0, movimento `emissao`), com `origem_tipo = 'troca'`, validade por `pdv.vale_compra_validade_dias` e cliente
    acima de `pdv.vale_exige_cliente_acima`;
  - **código de conferência** (F3-Q25/D96, D230): a nuvem guarda só o resumo, então os 4 dígitos vêm **uma única vez**, na resposta da emissão, com
    a impressão aberta na hora e o aviso "Imprima agora: este código não aparece de novo". Se a impressão falhar, a saída é cancelar a
    devolução (vale não usado) e refazer. Os dígitos nunca vão para a auditoria nem para o log. O id da devolução vem
    da tela: a repetição do mesmo pedido não devolve de novo nem emite outro vale (e não repete os dígitos);
  - **`POST /vendas/:id/devolucoes/:trocaId/cancelar`** (`travaVersao`, motivo de 15 a 255): `ESTORNO_DEVOLUCAO_ERP`, a quantidade e a
    situação da venda voltam, o vale é cancelado; 409 com o vale já usado ou com reserva ativa. Quem cancelou fica na auditoria (a `trocas`
    não tem essa coluna);
  - **permissões** (D244): devolver e cancelar a devolução com `vendas.cancelar` e `vendas.ver`, como o cancelamento;
  - ERP: modal no formulário da venda, e as devoluções no bloco "Trocas" do detalhe (F3-B50), com o Cancelar.
- **Migrações:** nenhuma.
- **Testes:** parcial e total; o restante na última unidade; avaria; saída dividida em lotes; combo e Produzido; duas devoluções
  concorrentes; devolução no ERP + troca offline no caixa da mesma venda (limita e alerta); sessão aberta e cancelamento parado na fila
  bloqueiam; o `venda.cancelada` do caixa chegando **depois** da devolução (estorna só o que sobrou e alerta, F3-B44); caixa 0.13.0 pede o
  "Estou ciente"; o vale emitido aceito no caixa com o código certo e recusado com o errado; os dígitos fora da auditoria e do log;
  cancelar com o vale usado ou reservado dá 409; **a devolução com `origem = 'erp'` abatida nos relatórios de venda e no Dashboard, e a
  cancelada deixando de abater**, pelo dia da devolução (D221); 403 e loja não permitida; `recalcular-saldos` idêntico.
- **Pronto:** estoque e caixa corretos na nuvem para a devolução do ERP, e o vale emitido no ERP usado num caixa.
- **Depende de:** F3-B41, F3-B43, F3-B44, F3-B50, F3-B50A (o abatimento das devoluções nos relatórios), F3-B57.
- **[Feito (F3-B59)]** README da API › decisão 286, do ERP › decisão 129; ERP 15.4.3; MD 3.13.1; SYNC 15.4; sem migração, sem
  evento novo, sem mudança no `versoes_schema` (o PDV continua 0.15.0) e sem D nova. Na API, `vendas/devolucao-erp.ts` com a prévia, a
  gravação e o cancelamento; os bloqueios e avisos comuns com o cancelamento (`bloqueioDaVendaNoErp`/`avisosDaVendaNoErp`, com os textos
  de cada ação); no shared, o contrato e a regra do restante e do combo inteiro (`devolucao-erp.ts`); a emissão do vale pelo ERP
  generalizada (`emitirValeNoErp`) e, do handler da troca, `movimentosDevolvidosDosItens` e `anularLotesForaDoEstoque`. No ERP, o modal
  "Devolver itens" fica no **detalhe** da venda finalizada (a venda finalizada, do caixa ou do ERP, abre no detalhe; o formulário é só do
  rascunho) e o "Cancelar devolução" no `CartaoTroca`. Escolhas técnicas: o custo e o lote do `DEVOLUCAO_ERP` seguem a regra da troca do
  caixa (cada saída da venda no lote e ao custo dela) em vez do `itens_venda.custo_unitario`, que soma os complementos e a ficha; os três
  avisos do caixa pedem o "Estou ciente" na devolução; a venda de integração e a do ERP se devolvem; a devolução não se cancela na venda
  cancelada depois dela; o caixa que troca depois o mesmo item acima do vendido entra no excedente (D283) com o alerta; a
  `VENDA_INTEGRACAO` entra nas saídas devolvidas; o vale usado e depois cancelado em Vendas › Vales também barra o cancelamento
  da devolução. No modal, o id só muda com a recusa (4xx), a repetição já gravada com vale avisa que os dígitos não voltam, e o
  vale na tela não fecha por Esc nem clique fora; a impressão fica no botão (o navegador bloqueia o `window.open` depois do
  `await`), em vez de abrir na hora (README do ERP › decisão 129). Testes:
  `devolucao-erp.test.ts` (integração no PostgreSQL 16 local), `devolucao-erp.spec.ts` (API e shared), `Vendas.test.tsx`,
  `Trocas.test.tsx` e `ImprimirVale.test.tsx`; o PostgreSQL 18 e a matriz de compatibilidade ficam para a verificação local completa do PR.

### PR-29 – Orçamentos e a release R5 (PDV 0.16.0)

**O que muda no dia do merge** (D119: merge na `main` = implantação, fora das 17h à meia-noite): o menu Vendas › Orçamentos e a
conversão em venda ficam utilizáveis no ERP; no caixa instalado (0.13.0 a 0.15.0) nada muda, porque os tipos `orcamento.*` só são
anunciados no F3-B65 e nenhum desses caixas tem a ação do F9 (a tecla bipa mesmo com a chave ligada). Isso vai no corpo do PR, com o
teste que o prova. Nenhum bloco deste PR prevê migração Drizzle; se um precisar de uma, usa a próxima livre na hora do bloco,
conferida, e o merge fica para depois das 17h (o vigia implanta após a meia-noite). A migração EF do F3-B63 só chega à loja com a
0.16.0. Decisões desta revisão: D252 a D261 (roadmap §16; `docs/planos/decisoes-do-dono.md`).

**Revisto no F3-B65 (29/12/2026):** o F3-B63 ficou feito em parte (sem o "Salvar como orçamento", os diálogos na
importação, soltar ao esvaziar e renovar ao recuperar a suspensa), e o mesmo merge que implanta a API publica a 0.16.0
(D282). Publicar a R5 assim é a **F3-Q49** (D291): ★(A) seguir e entregar o resto numa 0.16.1, padrão até a
confirmação do dono; (B) segurar a R5. **O corpo do PR e o pedido de liberação do merge dizem isso com todas as letras**
(o que a 0.16.0 não traz e que o merge a publica).

#### F3-B60 – Orçamentos na nuvem: eventos e reserva (SYNC 9.19; PDV 24)
- **Tamanho:** M · **Rigor:** completo (concorrência)
- **Entregas:**
  - **contratos v1** `orcamento.criado_no_caixa` e `orcamento.convertido` no shared e nos handlers, os dois com `anunciada: false` até
    o F3-B65 (tipo sem versão anunciada fica fora de `versoes_schema`); as tabelas do payload conferidas pelo
    `contratos-eventos.spec.ts` com as `COLUNAS_FORA_DO_PAYLOAD` que já existem (F3-B3);
  - **`orcamento.criado_no_caixa`:** resultado `{codigo}`, `origem = 'pdv'`, `origem_terminal_id` = o do evento. `pessoa_id` e
    `vendedor_id` **têm FK** (`fk_orcamentos_pessoa_id`, `fk_orcamentos_vendedor_id`), então são conferidos **antes** do insert: a
    pessoa mesclada é trocada pela do alias (`pessoas_aliases`) e a que não existe vira nulo com alerta (o `nome` é obrigatório e
    fica); o vendedor inexistente, excluído ou não vendedor vira nulo com `VENDA_VENDEDOR_INVALIDO`. O evento **depende da pessoa
    local**: com o `pessoa.criada_no_caixa` do mesmo caixa em `erro` ou `retido`, o orçamento fica retido, em vez de bater na FK
    (SYNC 8.5 corrigida);
  - **`orcamento.convertido`:** idempotente pela mesma venda; grava `venda_id` e `convertido_em` e limpa a reserva; outra venda aplica
    com `ORCAMENTO_CONVERTIDO_DUAS_VEZES` (tipo novo, no painel do Dashboard); cancelado aplica com alerta; o `venda.finalizada`
    confere o `orcamento_id` sem recusar;
  - **rotas online**, pelo `atenderOnline` do F3-B6 (que já exige o hardware do terminal), filtradas pela **loja do terminal**, com
    recusa ao terminal `desativando` (como em `sync/consultas.ts`) e limite de taxa por terminal: `GET
    /sync/consultas/orcamentos/:codigo`; `POST /sync/consultas/orcamentos/:id/reservar` (2 h; 409 com outro terminal na reserva
    vigente e com o orçamento convertido, cancelado, inativo ou excluído; vencido pode reservar, porque se importa recalculando);
    `DELETE /sync/consultas/orcamentos/:id/reservar`, idempotente e só do terminal dono (de outro terminal, sem efeito). O 404 do
    orçamento que não existe leva `detalhes`, para o caixa separá-lo do 404 de uma API antiga;
  - o `POST` e o `DELETE` declaram **`travaVersao: true`** (a reserva grava `orcamentos`, que desce: a 7300001 vem antes da linha de
    `requisicoes_terminal`, decisão 225 da API, senão inverte a ordem com o push); no caixa usam o **prazo curto do balcão** criado no
    F3-B45, não os 30 s por tentativa (≈ 91 s no pior caso);
  - o **mesmo terminal** com outro `X-Requisicao-Id` **renova** a reserva, sem 409; o fim por tempo não tem tarefa: vale
    `reservado_ate > now()`;
  - a regra de canal único (definida para as comandas na SYNC 9.20 e P24 e aplicada ao orçamento pela PDV 24.1); a guarda única "com
    reserva vigente" que o ERP usa no F3-B61 e no F3-B62; PDV 24.1 e SYNC 1.4, 9.20, 16.2 e 20.4 corrigidas para as rotas.
- **Migrações:** nenhuma.
- **Testes:** duas reservas do mesmo orçamento em dois terminais (a segunda 409); o mesmo terminal renova; reserva solta pelo dono e
  não solta por outro; reserva expirada; **corrida reserva × push do mesmo terminal** sem deadlock; repetição com o mesmo
  `X-Requisicao-Id`; outra loja, terminal `desativando` e limite de taxa; conversão offline dupla aplica e alerta; pessoa mesclada,
  pessoa inexistente, pessoa local em `erro` (o orçamento fica retido e sobe depois) e vendedor inválido; os dois tipos fora do
  `versoes_schema`; o criado no caixa desce para o outro caixa da loja pelo `operacao`.
- **Pronto:** critério 24.3 "o mesmo orçamento não é convertido em dois caixas online" em integração.
- **Depende de:** F3-B6, F3-B7, F3-B37 (o alias e a pessoa local), F3-B45 (o prazo curto e o limite de taxa).
- **A medir, sem travar o bloco:** o fluxo `operacao` manda todos os orçamentos da loja, sem janela de tempo (os vales e o status da
  venda têm 90 dias), e cada reserva desce de novo aos caixas da loja. Registrar no README da API e medir no F3-B66; se fizer falta,
  a janela de 90 dias vale para convertido, cancelado e vencido, com a purga local pelo complemento exato (`PurgaJanelas`).
- **[Feito (F3-B60)]** README da API › decisão 289; SYNC 2.5 (o `409 ORCAMENTO_INDISPONIVEL`), 9.19 e 21.3; PDV 24.3; sem
  migração, sem D nova e sem mudança no `versoes_schema` (os dois `orcamento.*` v1 `anunciada: false` até o F3-B65; o PDV continua
  0.15.0). No shared, os contratos e as fixtures (`orcamento.*.payload.json`, o hash conferido também no xUnit do PDV), a resposta da
  consulta online (`respostaOrcamentoOnlineSchema`, `MOTIVOS_ORCAMENTO_INDISPONIVEL`, `RESERVA_ORCAMENTO_TTL_HORAS`) e os alertas
  (`orcamentos.ts`; o `ORCAMENTO_CONVERTIDO_DUAS_VEZES` crítico no painel do Dashboard). Na API, `sync/handlers/orcamentos.ts`,
  `sync/online/orcamentos-online.ts` (o gancho novo `RotaOnline.admitir` põe a recusa do `desativando` e o limite de taxa antes da
  transação), a guarda única do ERP em `orcamentos/reserva.ts` (`exigirSemReservaVigente`, para o F3-B61 e o F3-B62) e, no
  `venda.finalizada`, a dependência do orçamento (só pelo `orcamento.criado_no_caixa`, `agregado_tipo = 'orcamento_criado'`, sem ciclo
  com a conversão) e o aviso `ORCAMENTO_DESCONHECIDO`. Teste: `orcamentos-eventos-online.test.ts`. O
  "a medir" ficou registrado na decisão 289, para o F3-B66.

#### F3-B61 – Orçamentos no ERP: cadastro, situação e impressão (ERP 15.1)
- **Tamanho:** M/G · **Rigor:** completo (dinheiro, permissões)
- **Entregas:**
  - shared: zod e `situacaoOrcamento` no fuso da loja; `subtotal_bruto`, `desconto_valor` e `total` saem do **`calcularVenda`** do
    F3-B54, na tela e no servidor (nunca uma segunda conta), com os mesmos vetores de paridade do caixa;
  - API: CRUD com `orcamentos.*`, desconto dentro do limite do usuário (`limite_desconto_pct`, `vendas.desconto_acima_limite`), Marcar
    resposta, Duplicar, Cancelar; a loja só se escolhe na criação (`tg_orcamentos_filtro_imutavel`);
  - **Excluir** (`orcamentos.excluir`) é **exclusão lógica** (`excluido_em`, que desce ao caixa), porque o banco proíbe o `DELETE` nas
    duas tabelas (`tg_orcamentos_sem_delete`, `tg_itens_orcamento_sem_delete`, 0030); convertido não se exclui;
  - **edição da grade:** os itens casam pelo `id`; o removido recebe `excluido_em`; o novo recebe uma `sequencia` **acima da maior já
    usada no orçamento, contando os excluídos** (o `uq_itens_orcamento_sequencia` não é parcial, e a sequência do excluído continua
    ocupada); reordenar dá a todos os itens vivos sequências novas acima da maior. A tela e o caixa mostram pela ordem da `sequencia` e
    numeram na exibição, sem supor 1..N;
  - com reserva vigente, editar, cancelar, excluir e converter são recusados (SYNC 16.2), com o caixa e o horário da reserva na
    mensagem; **"Liberar reserva"** com `vendas.cancelar`, motivo e auditoria, como no vale (F3-B50): o Vendedor tem
    `orcamentos.editar`, mas não deve soltar a reserva de um caixa em uso;
  - ERP: listagem com os filtros da ERP 15.1 (inclusive **Loja e Vendedor**), formulário com o `GradeItens`, Imprimir pelo template
    `orcamento_logado` (o catálogo de variáveis do F3-B55) e **"Copiar texto"**, para colar no WhatsApp à mão (D116);
  - Auditoria: `orcamentos` em `ROTULOS_ENTIDADE_AUDITORIA` (shared) e em `FORMULARIOS_AUDITORIA` (`paginas/auditoria/entidades.ts`,
    rota `/vendas/orcamentos`, `orcamentos.ver`), o botão Histórico no formulário, a rota no `rotas.tsx` e o "Fase 3" fora do item do
    `menu.ts`.
- **Migrações:** nenhuma (sem permissão nova).
- **Testes:** permissões e loja não permitida; limite de desconto; situação na virada do dia; dias de validade 0 a 365; excluir
  orçamento convertido recusado; **remover e reincluir item, reordenar, e o item e o orçamento excluídos chegando ao caixa como
  excluídos**; reserva vigente bloqueia as quatro ações; liberar reserva (403 para quem só tem `orcamentos.editar`); os totais iguais
  aos do `calcularVenda`; "Abrir registro" da Auditoria; vitest.
- **Pronto:** critério 24.3 "orçamento criado no PDV aparece em Vendas › Orçamentos"; um orçamento do ERP importável pelo caixa.
- **Depende de:** F3-B54, F3-B55, F3-B60.
- **[Feito (F3-B61)]** README da API › decisão 290, do ERP › decisão 131; ERP 15.1 (as regras Revisar, Limite de desconto, Combo e
  Duplicar e as rotas); sem migração, sem permissão nova, sem D nova e sem mudança no `versoes_schema`. No shared,
  `orcamentos-erp.ts` (zod, `situacaoOrcamento` no fuso da loja, `calcularOrcamento` sobre o `calcularVenda`, `textoOrcamento` do
  "Copiar texto") e o `valoresDoOrcamento` do `orcamento_logado` em `templates.ts`. Na API, `orcamentos/orcamentos.controller.ts`
  (CRUD, prévia, opções, Marcar resposta, Cancelar, Duplicar, Liberar reserva com `vendas.cancelar`) e `orcamentos/calculo.ts` (a
  precificação do caixa, o combo numa linha com o preço do kit, o preço mantido na revisão, o id repetido recusado); o limite do
  usuário é o `orcamentoCabeNoLimite` do shared (a tela e o servidor): cada medida cabe no limite ou não passa do % efetivo do
  orçamento gravado (no Duplicar, o de origem), com a redução do "Alterar preço" contando, então revisar o texto não pede
  liberação, mas reduzir a quantidade ou tirar um item com o mesmo R$ pede. No ERP, `paginas/vendas/Orcamentos.tsx`. Testes: `orcamentos-erp.test.ts`, o bloco F3-B61 do
  `orcamentos-eventos-online.test.ts` (o critério 24.3 na listagem, o do ERP importável pelo caixa e os tombstones pelo
  `operacao`), `orcamentos-erp.spec.ts` e `Orcamentos.test.tsx`. Fora: a conversão no ERP (F3-B62), o caixa (F3-B63), o envio por
  e-mail e o link público (D116) e o anúncio (F3-B65).

#### F3-B62 – Converter orçamento em venda no ERP
- **Tamanho:** M · **Rigor:** completo (grava documento)
- **Entregas:**
  - `POST /orcamentos/:id/converter` cria o rascunho da venda ERP com `orcamento_id`, `item_orcamento_id` e
    `desconto_total_origem = 'orcamento'`; "Manter preços" ou "Atualizar"; expirado só com confirmação e recalculando por padrão;
    recusado com reserva vigente (F3-B60);
  - o orçamento vira Convertido **já na criação do rascunho** (ERP 15.1), na mesma transação, travado com `for update`;
  - **excluir o rascunho devolve o orçamento a `aberto`** (`venda_id`, `convertido_em` limpos) na mesma transação do `DELETE
    /vendas/:id` do F3-B56, com auditoria. Se um caixa offline também o converteu nesse meio-tempo, ele **não** reabre: continua
    Convertido e passa a apontar para a venda do caixa. Cancelar a venda já finalizada não reabre o orçamento: usa-se Duplicar;
  - o desconto somado pelo usuário por cima do desconto do orçamento segue a regra do F3-B63 (só a parte dele conta no limite, e a
    origem passa a `operador`).
- **Migrações:** nenhuma.
- **Testes:** duas conversões em corrida; inativo recusado; expirado; `orcamentos.converter`; loja não permitida; reserva vigente;
  **excluir o rascunho reabre**, excluir depois da conversão pelo caixa não reabre, cancelar a venda finalizada não reabre.
- **Depende de:** F3-B56, F3-B61.
- **[Feito (F3-B62)]** README da API › decisão 291, do ERP › decisão 132; ERP 15.1 (a regra Converter no ERP e a rota); sem
  migração, sem permissão nova, sem D nova e sem mudança no `versoes_schema` (nada desce diferente ao caixa: o orçamento convertido
  já descia pelo `operacao`). No shared, a parcela do orçamento no `calcularVenda` (`descontoOrcamento` no total e
  `descontoItemOrcamento` por item, fora do limite; o que o usuário dá por cima conta e a origem passa a `operador`), o
  `converterOrcamentoSchema` e o `vendaId` da prévia. Na API, `orcamentos/conversao.ts` (o rascunho a partir do orçamento),
  `vendas/orcamento-da-venda.ts` (o modo de preço lido da auditoria, as parcelas na proporção da quantidade e a devolução do
  orçamento ao excluir o rascunho) e o `rascunho-erp.ts` (Manter na linha do orçamento: as unidades até a quantidade dele
  com o preço dele e as a mais pelo cadastro, o preço de volume perdido no `preco_tabela`, que conta no limite; o vínculo
  `item_orcamento_id` conferido). A rota pede também `vendas.ver`, como o `POST /vendas`. O `desconto_total_origem` fica `orcamento` quando o orçamento tem desconto no total e o usuário não
  deu nada por cima (sem desconto no total, nulo, como em qualquer venda). No ERP, o botão e o `ModalConverter` em `Orcamentos.tsx` e
  o aviso e as parcelas no `FormularioVenda.tsx`. Testes: o bloco F3-B62 do `orcamentos-erp.test.ts`, os dois do
  `orcamentos-eventos-online.test.ts` (a reserva vigente; o caixa que também converteu), o `venda-calculo.spec.ts`,
  `Orcamentos.test.tsx` e `FormularioVenda.test.tsx`. Fora: o caixa (F3-B63) e o anúncio (F3-B65).

#### F3-B63 – Orçamento no caixa: importar (F9) e criar
- **Tamanho:** G · **Rigor:** completo (dinheiro)
- **[Feito em parte (F3-B63)]** README do PDV › decisão 140, da API › decisão 292; PDV 24.1; migração EF só local `OrcamentosCaixa` (`vendas_orcamento_locais`, `itens_venda_orcamento_locais`); nenhuma na nuvem. Entregue: o portão da onda, a tecla (a API liga o F9 da empresa), a pergunta do início, importar (F9 e `ORC`), a reserva e o canal único com o fallback offline (a consulta antes da reserva, a versão nova no ERP recusa e chama a sincronização, o `POST` sem resposta conferido pela consulta, o evento pendente do caixa), o mesmo orçamento numa venda só do caixa, o cliente e as observações como na conversão do ERP, os "Cascos trazidos" das retornáveis, o preço da linha mantida igual ao do `rascunho-erp.ts` (vetores no shared), tirar o orçamento com a regra do F4 e a auditoria, a terceira parcela do desconto, o `orcamento.convertido` no mesmo commit com o espelho Convertido, soltar ao cancelar e ao tirar o orçamento e a linha adiada. Fica para um bloco seguinte do PR-29: **criar** ("Salvar como orçamento", o encerramento sem venda e a impressão), os diálogos normais na importação (hoje o item com complemento obrigatório, lote, balança, variação, combo ou preço digitado fica de fora com o aviso), soltar ao esvaziar a venda, renovar ao recuperar a suspensa, o aviso do ERP com o botão para a tabela de atalhos (hoje a ajuda da chave) e o aviso do ERP com só `vendas.solicita_id_orcamento` ligada (hoje só a ajuda dela diz que depende de `pdv.orcamento_pdv`; lacuna registrada).
- **Entregas:**
  - **portão da onda:** `RecursoNuvem.OrcamentoR5 = ("orcamento.criado_no_caixa", 1)`, ao lado do `OndaR3` e do `ComodatoR4`; abre o
    F9, o `ORC` + código e a pergunta do início. Sem o anúncio, o F9 bipa e a venda segue normal;
  - **a tecla:** o F9 (`pedidos_orcamentos`) nasce **desligado** na tabela de atalhos (seed da nuvem e catálogo do `MapaAtalhos`), então
    ligar só `pdv.orcamento_pdv` não bastaria. Ao gravar a chave = Sim, na empresa ou numa loja, a API liga a linha
    `pedidos_orcamentos` **da empresa** na mesma transação, com auditoria; a loja sem a chave continua bipando, porque o `AcaoLigada`
    do caixa exige a chave e o recurso da onda. Se a tecla já estiver em uso por outra ação habilitada, a chave é gravada, a linha não,
    e o ERP avisa com um botão para a tabela de atalhos (no F3-B63, só a ajuda da chave diz; o aviso com o botão fica para
    depois). Desligar a chave não mexe na linha;
  - **a pergunta no início da venda** ("Nº do orçamento") só aparece com `vendas.solicita_id_orcamento` **e** `pdv.orcamento_pdv`
    ligadas, o recurso da onda e `pdv.orcamento.importar` no operador; senão a venda começa direto. O ERP avisa quando só a primeira
    está ligada (no F3-B63, só a ajuda estática de `vendas.solicita_id_orcamento`; o aviso pela chave em vigor fica para depois);
  - **importar** (`pdv.orcamento.importar`): F9 › Importar (a lista local dos abertos da loja) ou `ORC` + código; válido mantém o
    preço (`origem_preco = 'orcamento'`) e o desconto; vencido recalcula, sem o desconto, com aviso; reserva online com o fallback
    offline e o aviso, e a regra de canal único (PDV 24.1); o casco não vem do orçamento, entra pela regra normal da venda. Produto com
    grupo de complemento obrigatório, com lote ou pesável abre o diálogo normal, e só o preço do orçamento é mantido (o adicional do
    complemento escolhido na hora soma por cima). `orcamento.convertido` na mesma transação do `venda.finalizada`, com a linha local
    marcada como convertida; nas `dependencias` do envelope da venda, o orçamento só como `{agregado_tipo: "orcamento_criado"}`
    (ou nada: a nuvem recalcula), **nunca** `orcamento`, que casaria com a própria conversão e prenderia as duas (SYNC 8.5; README
    da API › decisão 289);
  - **soltar a reserva:** cancelar a venda, tirar o orçamento dela ou esvaziá-la chama o `DELETE` do F3-B60, com melhor esforço
    (offline, vence sozinha em 2 h); a venda suspensa **mantém** a reserva até vencer, e recuperá-la renova;
  - **o desconto do orçamento é uma terceira parcela** do desconto no total no Core (hoje só há a do operador e o crédito dos cascos,
    `Venda.cs`), persistida para a queda de energia e a suspensão, e fica **fora do limite do operador**, como os descontos de item que
    vieram do orçamento. Desconto adicional do operador (F6) passa `desconto_total_origem` a `operador`, e só a parte dele conta no
    limite; sem ele, a origem é `orcamento` (mesmo com crédito de cascos). Item removido ou quantidade reduzida recalcula a parcela do
    orçamento na proporção; quantidade aumentada e item novo entram a preço normal, sem aumentar a parcela. Com mais de uma parcela,
    `desconto_total_pct` fica nulo. A API não confere o limite pela origem (conferido na `bb7d007`): nada muda no handler;
  - **criar** (`pdv.orcamento.criar`): F9 › "Salvar como orçamento" só com internet (F3-Q48, D118), nesta sequência: conferir a
    conexão; **no mesmo commit**, gravar o orçamento local (`versao = 0`, `criado_localmente = 1`, MD 4.2), o
    `orcamento.criado_no_caixa` no outbox e o encerramento da venda; empurrar a fila na hora, com o prazo curto; com o `codigo` do
    resultado, gravá-lo na linha local e imprimir. Sem resposta no prazo (a internet caiu, há eventos na frente): "orçamento salvo,
    número pendente", e o caixa oferece a impressão quando o número chegar, **sem criar outro orçamento**. Evento em `erro` ou `retido`
    aparece na Central como qualquer outro, e o orçamento fica na lista do F9 com o número pendente;
  - **o que não vira orçamento:** venda com complemento, com combo de componente trocado ou com item de balança por valor é recusada,
    com o motivo e o item na tela (`itens_orcamento` não guarda esses dados, e importar perderia a baixa do estoque); venda com
    pagamento lançado também. O gelado vai dentro do preço unitário, com o aviso de que a marca "GELADO" se perde; o desconto de
    promoção vai no `desconto_item`; lote e casco não vão;
  - **o encerramento sem venda** (PDV 24.2) não cria status novo: o `ck_vendas_status` é o mesmo da nuvem. Segue o precedente do
    F3-B23 (decisão 110 do PDV): a linha numa **tabela só local** `vendas_orcamento_locais` (`venda_id`, `orcamento_id`), fora do
    `Esquema.g.cs`, e `excluido_em` na venda, que as consultas do fechamento, do resumo e do F12 já filtram; nenhum `venda.cancelada`, e
    o número da venda fica sem uso;
  - **linha adiada:** a `alteracoes_adiadas` (F3-B46) passa a guardar também a linha de `orcamentos` e `itens_orcamento` que desce com um
    evento local daquele orçamento ainda pendente (o criado no caixa, o convertido), aplicada quando ele é confirmado ou descartado; o
    F3-B68 só a usa.
- **Migrações:** EF só local, **certa** (a tabela `vendas_orcamento_locais` e a parcela do desconto do orçamento, também em tabela só
  local: nenhuma coluna nova em `vendas`), sem volta de cursor; nenhuma na nuvem.
- **Testes:**
  - Core: válido mantém, vencido recalcula; a parcela do orçamento fora do limite, com F6 por cima, com crédito de cascos, com item
    removido, quantidade reduzida e item novo; os vetores de paridade do F3-B54 no orçamento importado;
  - criar: timeout **depois** de a nuvem ter aplicado (um orçamento só, o número chega depois), fila com eventos na frente, evento
    recusado; cada recusa (complemento, combo trocado, balança por valor, pagamento lançado), o gelado e a promoção;
  - importar: complemento obrigatório, lote e pesável abrem o diálogo com o preço mantido; ordem do outbox; reserva, canal único,
    soltar ao cancelar e ao esvaziar, suspender e recuperar;
  - o `operacao` descendo o orçamento com o `orcamento.convertido` pendente não desfaz a conversão local, e a linha adiada entra depois;
  - o encerrado como orçamento fora do fechamento, do resumo diário, do F12 e da nuvem, e depois da reidratação e do reinício;
  - o F9 a partir do **seed real** (só a chave ligada no ERP habilita a tecla depois do pull; loja sem a chave bipa; tecla ocupada
    avisa); a pergunta com cada combinação das duas chaves e da permissão; API sem o anúncio; TelasTests.
- **Pronto:** os três critérios 24.3 num caixa de teste.
- **Depende de:** F3-B60, F3-B61, F3-B54, F3-B13, F3-B23, F3-B45, F3-B46 (a linha adiada).

#### F3-B64 – Envio por e-mail e link público do orçamento — não entra (D116 = A)
- O dono respondeu a F3-Q46 com a **(A)** em 25/11/2026: sem e-mail e sem link público por ora. O bloco sai do PR, e com ele a rota
  pública, o token e o uso do template `orcamento_nao_logado`; o número fica reservado para não renumerar os seguintes. O que substitui
  o envio é o "Copiar texto" do F3-B61; a resposta do cliente se registra à mão em "Marcar resposta". Se o dono quiser o envio depois,
  o bloco volta com rigor completo e revisão de segurança dedicada (rota pública).

#### F3-B65 – Release R5 (PDV 0.16.0)
- **Tamanho:** P · **Rigor:** enxuto (versão e documentação), mas com o ensaio completo
- **Entregas:**
  - tirar o `anunciada: false` dos **dois** tipos `orcamento.*` juntos; versão 0.16.0 no `Directory.Build.props`; READMEs;
  - ensaio 0.16 × API nova; a matriz `compatibilidade.sh` com o caixa mais antigo em uso e as versões até a 0.15 × API nova, com
    orçamento aberto, reservado, convertido e excluído nas linhas que descem; e a **atualização direta** do banco da versão mais antiga
    em uso para a 0.16.0, com venda pendente na fila e venda suspensa;
  - **volta de versão:** a migração EF do F3-B63 que falha volta ao backup `antes-migracao` pelo caminho entregue na R4, ensaiado aqui
    com uma falha de propósito;
  - publicação pelo fluxo atual (D119, D120): o dono cria o release `pdv-v0.16.0` pelo site depois do "ok" da API, e o vigia o publica
    na página de download, **sem canal**. A ordem de teste é do dono: primeiro só o caixa da Treino, depois as lojas (o caixa não se
    atualiza sozinho). A mínima continua a da R4 (F3-B52c): nenhuma chave desta onda muda preço num caixa antigo, e as duas do orçamento
    seguem só com o aviso de versão;
  - `docs/implantacao/roteiro-release-r5.md` e a nota de versão, com as pendências do roteiro da R4 que ainda estiverem abertas; a
    parte da R5 na lista do que ligar na loja (F3-B69): `pdv.orcamento_pdv`, `vendas.solicita_id_orcamento`, o F9, as permissões
    `orcamentos.*` e `pdv.orcamento.*` e um teste rápido no balcão;
  - se até esta release o roteiro do Velopack (F3-B8) não tiver sido rodado, a F3-Q33 volta ao dono.
- **Migrações:** nenhuma.
- **Pronto:** a API da onda em produção antes da 0.16.0; `verificar-local.sh` verde com a matriz de compatibilidade na tabela do PR; D63
  feita; `dotnet test` do PDV no Windows do dono; roteiro registrado.
- **Depende de:** F3-B60..B63, F3-B53.
- **[Feito (F3-B65)]** README da API › decisão 293, do PDV › decisão 141, do ERP › decisão 133; SYNC 9.19, 17.5; PDV 24.1;
  sem migração (nem Drizzle nem EF nova), sem evento, chave ou pacote novo. Os dois `orcamento.*` v1 anunciados juntos;
  `<Version>` 0.16.0; o ensaio `ReleaseR5E2ETests` (o oitavo caixa: ORC + número, F9, pagamento com o convertido, o
  cancelamento que solta a reserva); a matriz com a `pdv-v0.15.0` e os quatro estados do orçamento descendo
  (`vigiarOrcamentosR5` no `servidor.ts`, conferidos no `conferir-compatibilidade.ts`); a atualização direta do 0.13.0,
  do 0.14.x e do 0.15.0 com a venda pendente e a suspensa e a volta da `OrcamentosCaixa` com a falha de propósito
  (`AtualizacaoReleaseR5Tests`); `docs/implantacao/roteiro-release-r5.md`, `notas-versao-pdv-0.16.0.md` e a R5 do
  `checklist-ligar-fase3.md`. **Revisto na hora do bloco:** a publicação não é mais pelo site (D120) e sim pelo workflow
  "PDV release" no merge (D282), com o pre-release marcado pelo dono (D284) e o merge de dia (D286). O roteiro do
  Velopack (F3-B8) não foi rodado: **a F3-Q33 volta ao dono** (a pergunta no roteiro da R5; o protótipo fica no
  repositório até a resposta). **O F3-B63 ficou feito em parte** (o "Salvar como orçamento", os diálogos na importação,
  soltar ao esvaziar, renovar ao recuperar a suspensa), e este bloco depende dele: publicar a 0.16.0 assim é a
  **F3-Q49** (D291), com ★(A) seguir e entregar o resto numa 0.16.1 — padrão até a confirmação do dono; o pedido de
  liberação do merge do PR-29 diz isso. Ficam abertos: o resto do F3-B63, o roteiro da R4 sem registro, e o
  "Pronto" que depende do dono (a API em produção antes da 0.16.0, o `verificar-local.sh` com a tabela no PR, a D63, o
  `dotnet test` no Windows e o roteiro registrado).

### PR-29b – O resto do orçamento no caixa e a release PDV 0.16.1 (D291 (A))

> **Aberto em 29/12/2026** pela D291 (A) ("Sim, A nas quatro"): a 0.16.0 saiu sem o resto do F3-B63, e o resto vem
> numa **0.16.1**, em PR próprio, com o roteiro na Treino. Os três blocos abaixo saem num PR só (branch
> `claude/fase3-pdv-0-16-1`). O merge sobe a `<Version>` e **publica o PDV** pelo workflow "PDV release" (D282); o dono
> marca o release como pre-release (D284). Merge de dia pela D286. Os números de decisão dos READMEs são o próximo livre
> na hora do bloco, conferido.

#### F3-B73 – Orçamento no caixa: "Salvar como orçamento" (o critério nº 3 da PDV 24.3; F3-Q48 = D118)
- **Tamanho:** M · **Rigor:** completo (dinheiro, sincronização, documento gravado)
- **Hoje:** o F3-B63 entregou o portão da onda, a tecla, a pergunta do início e a importação; o "Salvar como orçamento" do
  F9 não existe. A nuvem já aceita o `orcamento.criado_no_caixa` v1 (F3-B60, anunciado no F3-B65), devolve o `codigo` no
  resultado do evento e desce o orçamento no fluxo `operacao`.
- **Entregas** (as do F3-B63 › Entregas › **criar**, **o que não vira orçamento** e **o encerramento sem venda**, que valem
  aqui como escritas; resumo):
  - F9 › "Salvar como orçamento" com `pdv.orcamento.criar` no operador, a chave `pdv.orcamento_pdv` e o recurso da onda;
    **só com internet** (D118): sem conexão, a opção avisa "requer conexão" e a venda segue aberta;
  - as recusas antes de gravar, com o motivo e o item na tela: complemento, combo com componente trocado, item de balança por
    valor, pagamento já lançado, venda vazia, e a venda que veio de um orçamento importado (não se salva orçamento de
    orçamento: o operador tira o orçamento antes). O gelado vai dentro do preço unitário, com o aviso de que a marca
    "GELADO" se perde; o desconto de promoção vai no `desconto_item`; lote e casco não vão; o cliente da venda vai no
    orçamento (sem cliente, o operador informa o nome, como no ERP);
  - **no mesmo commit** do SQLite: o orçamento local (`versao = 0`, `criado_localmente = 1`, MD 4.2) com os itens, o
    `orcamento.criado_no_caixa` no outbox e o **encerramento da venda sem venda** (a linha na `vendas_orcamento_locais` e o
    `excluido_em` na venda, sem `venda.cancelada`, o número da venda sem uso, o precedente da decisão 110 do PDV). A venda
    encerrada não aparece no fechamento, no resumo diário, no F12 nem sobe para a nuvem, também depois da reidratação e do
    reinício;
  - empurrar a fila na hora com prazo curto; com o `codigo` do resultado, gravá-lo na linha local e **imprimir** (o template
    `orcamento` da nuvem, F3-B55, pela fila de impressão; sem template, o layout simples do caixa). Sem resposta no prazo
    (a internet caiu, há eventos na frente): "orçamento salvo, número pendente", e o F9 › Importar mostra o orçamento com o
    número pendente e oferece a impressão quando o número chegar, **sem criar outro orçamento**. O evento em `erro` ou
    `retido` aparece na Central como qualquer outro;
  - a linha adiada (F3-B46) do orçamento criado no caixa: a linha de `orcamentos`/`itens_orcamento` que desce com o evento
    ainda pendente espera a confirmação, como a do convertido (já entregue no F3-B63; conferir e testar o caso do criado);
  - auditoria local da criação; a permissão `pdv.orcamento.criar` já existe no shared (conferir) e entra no perfil como no
    F3-B3.
- **Migrações:** EF só local se faltar alguma coluna da linha local (o número pendente cabe no `codigo` nulo da linha do
  espelho? conferir); nenhuma na nuvem.
- **Testes:** Core e App: cada recusa, o gelado, a promoção, o cliente; o commit único (o orçamento, o evento e o
  encerramento juntos, ou nada); o timeout **depois** de a nuvem ter aplicado (um orçamento só, o número chega depois e a
  impressão é oferecida), a fila com eventos na frente, o evento recusado; o encerrado fora do fechamento, do resumo, do F12
  e da subida, depois da reidratação e do reinício; o `operacao` descendo o orçamento com o `orcamento.criado_no_caixa`
  pendente; e2e-sync: criar no caixa, a nuvem aplica, o número volta e outro caixa importa o mesmo orçamento.
- **Pronto:** o critério nº 3 da PDV 24.3 num caixa de teste (o e2e).
- **Depende de:** F3-B63, F3-B60, F3-B55, F3-B46.
- **[Feito (F3-B73)]** README do PDV › decisão 144; PDV 24.2 e o critério nº 3 da 24.3; sem migração (nem EF nem Drizzle: o
  número pendente é o `codigo` 0 da linha local), sem evento, chave, permissão ou pacote novos, sem versão nova (F3-B75). No
  F9, `Ctrl+S` salva e `Ctrl+P` imprime; as recusas do plano mais duas (a venda em pagamento e o acréscimo no total, que o
  contrato do orçamento não tem); o commit único com o encerramento sem venda (o `excluido_em`,
  nenhum evento da venda; a trava do backup e a consulta de cliente do pull passaram a ignorar a venda excluída); a espera
  pelo número de 8 s (`ServicoVenda.EsperaNumeroOrcamento`) com o "Nº pendente" na lista do F9 e a impressão depois; a linha
  adiada do criado conferida e testada. Fora: o template `orcamento` da nuvem na impressão (o caixa não tem o renderizador
  do HTML; imprime sempre o layout simples da térmica, `LayoutOrcamento`, a lacuna registrada na decisão 144, com a
  F3-Q51 (D294) ao dono e o bloco **F3-B76** no padrão (A); feito no PR-30, decisão 148). O e2e
  `OrcamentoSalvoE2ETests` (os caixas 10 e 11, novos no `servidor.ts` do e2e) cobre o "Pronto".

#### F3-B74 – Orçamento no caixa: os diálogos na importação, a reserva ao esvaziar e ao recuperar, e os avisos do ERP
- **Tamanho:** M · **Rigor:** completo (dinheiro, reserva na nuvem)
- **Hoje:** na importação, o item com complemento obrigatório, lote, balança, variação, combo ou preço digitado fica de fora
  com o aviso (`MontarImportacaoAsync`, `AvisoItensDeFora`); esvaziar a venda não solta a reserva; recuperar a suspensa não a
  renova; o ERP só tem a ajuda estática das duas chaves.
- **Entregas:**
  - **os diálogos normais na importação** (F3-B63 › Entregas › importar): o item que pede complemento obrigatório, lote, peso
    (pesável), variação, combo montável ou preço digitado abre o mesmo diálogo da venda, um por vez na ordem do orçamento, e
    só o preço do orçamento é mantido (o adicional do complemento escolhido na hora soma por cima; o peso digitado ou lido
    multiplica o preço por quilo do orçamento). Cancelar um diálogo deixa aquele item de fora com o aviso de hoje, e os outros
    seguem. A parcela do desconto do orçamento continua na proporção dos itens que entraram (a regra do Core do F3-B63);
  - **soltar a reserva ao esvaziar a venda** (remover o último item, ou o "Limpar venda"), pelo mesmo `DELETE` de melhor
    esforço do cancelamento; a venda continua com o vínculo até sair o último item;
  - **renovar ao recuperar a suspensa**: a suspensa mantém a reserva até vencer (2 h); recuperar chama a reserva de novo
    (`ReservarNaNuvemAsync`): reservou, segue; a versão nova no ERP ou outro canal recusou, o caixa avisa e oferece tirar o
    orçamento (a regra do F4) ou seguir com os preços que estão na venda (a nuvem decide no `orcamento.convertido`, como hoje
    no offline); sem internet, o aviso do offline de hoje;
  - **os avisos do ERP** (F3-B63 › a tecla e a pergunta): ao gravar `pdv.orcamento_pdv = Sim` com a tecla do F9 ocupada por
    outra ação habilitada, a resposta da API diz isso e o ERP mostra o aviso com o botão para a tabela de atalhos; com
    `vendas.solicita_id_orcamento` ligada e `pdv.orcamento_pdv` desligada (na chave em vigor da empresa ou da loja), a tela das
    chaves mostra o aviso de que a pergunta não aparece. A ajuda estática continua.
- **Migrações:** nenhuma prevista (conferir).
- **Testes:** Core/App: cada diálogo com o preço mantido (complemento com adicional, lote, pesável digitado, variação, combo,
  preço digitado), o cancelar de um diálogo, a proporção da parcela, a ordem do outbox; esvaziar solta (online e offline);
  suspender e recuperar renova (reservou, recusado, offline); API: a resposta com a tecla ocupada (integração); ERP: os dois
  avisos (vitest).
- **Pronto:** um orçamento com complemento, lote e pesável importado no caixa de teste com o preço do orçamento.
- **Depende de:** F3-B63, F3-B73 (o mesmo PR).
- **[Feito (F3-B74)]** README do PDV › decisão 145, da API › decisão 299, do ERP › decisão 134; PDV 24.1 e o critério nº 1
  da 24.3; sem migração (conferido: nem EF nem Drizzle), sem evento, chave, permissão ou pacote novos, sem versão nova
  (F3-B75); a API só ganhou o campo opcional `atalhoOcupado` na resposta do `PUT /configuracoes`. Na importação, a
  primeira leva entra junta e, dali em diante, um item por vez na ordem do orçamento: o complemento obrigatório, o lote, o
  pesável, o combo montável e o preço digitado do orçamento **vencido** abrem o diálogo normal (o do orçamento válido entra
  direto com o preço dele, como a conversão do ERP, até a quantidade dele); os cascos e a mensagem com os avisos no fim. O
  cancelar de um diálogo, a liberação negada e a recusa na inclusão deixam o item de fora com o aviso; nenhum item, a venda
  sai do orçamento e a reserva é solta. O F4 no último item tira o orçamento e solta a reserva (o caixa não tem "Limpar
  venda"). Recuperar a suspensa renova a reserva: recusada, a pergunta (S tira o orçamento, Esc segue com os preços); sem
  internet, o aviso. A "versão nova no ERP" da renovação é o espelho conferido contra o que a venda importou (o desconto,
  a base e cada linha), mais a versão da nuvem acima da do espelho, fora com a reserva vigente deste caixa (a versão que a
  própria reserva sobe). Fora: a variação continua de fora (o caixa ainda não vende variação, D44), o item de balança que
  não é o pesável (o vendido pela etiqueta) também, e o Del da lista das suspensas (recuperar para cancelar) não renova. O
  `OrcamentoDialogosTelasTests` cobre o "Pronto".

#### F3-B75 – Release PDV 0.16.1
- **Tamanho:** P · **Rigor:** enxuto (versão e documentação), mas com o ensaio completo
- **Entregas:**
  - `<Version>` 0.16.1 no `apps/pdv/Directory.Build.props`; READMEs; nenhum tipo de evento novo para anunciar (o
    `orcamento.criado_no_caixa` já foi anunciado no F3-B65);
  - a matriz `compatibilidade.sh` com a `pdv-v0.16.0` acrescentada em `tags-compatibilidade.txt` (a 0.16.0 publicada), e a
    atualização direta do banco da 0.16.0 (e da mais antiga em uso) para a 0.16.1 com venda pendente na fila e venda
    suspensa com orçamento importado;
  - sai junto a **parte do caixa do F3-B71** (a marca `ressincronizar = 1` atendida no ciclo do pull), já no código desde o
    PR #36 e sem versão até aqui: as notas de versão dizem isso;
  - `docs/implantacao/notas-versao-pdv-0.16.1.md` e o roteiro curto na Treino (o "Salvar como orçamento", os diálogos na
    importação, a reserva ao esvaziar e ao recuperar), no `roteiro-release-r5.md` ou num arquivo próprio; a publicação pelo
    workflow "PDV release" no merge (D282), o pre-release marcado pelo dono (D284);
  - a mínima não muda (nenhuma chave nova muda preço num caixa antigo).
- **Migrações:** nenhuma além das dos blocos F3-B73 e F3-B74, se houver.
- **Pronto:** `verificar-local.sh` verde com a matriz na tabela do PR; D63 feita; o corpo do PR diz que o merge publica o PDV.
- **Depende de:** F3-B73, F3-B74.
- **[Feito (F3-B75)]** README do PDV › decisão 146; PDV 24.1; SYNC 17.5; sem migração (conferido: nem EF nem Drizzle, a
  última local continua a `OrcamentosCaixa`), sem evento, chave, permissão ou pacote novos e sem mudança na API. A
  `<Version>` 0.16.1 (`Directory.Build.props` e os exemplos do instalador); a `pdv-v0.16.0` na matriz
  (`tags-compatibilidade.txt`, a da R5, a última antes da 0.16.1); a atualização direta do banco da 0.16.0 (sem migração
  pendente nem a cópia "antes de atualizar o banco", com a venda pendente na v3 e a **suspensa com o orçamento
  importado**, que volta com o vínculo, as linhas com o preço do orçamento e o que a renovação da reserva compara igual ao
  espelho) e do 0.13.0 (todas as migrações, a `OrcamentosCaixa` por último, com a venda pendente na v1; o 0.13.0 não
  suspende venda) no `AtualizacaoPdv0161Tests`; `docs/implantacao/notas-versao-pdv-0.16.1.md` (com a parte do caixa do
  F3-B71, que sai pela primeira vez em versão) e o roteiro curto num arquivo próprio, `docs/implantacao/roteiro-pdv-0.16.1.md`;
  a R5 do `checklist-ligar-fase3.md` diz que o "Salvar como orçamento" vale da 0.16.1 em diante. A mínima não muda (a da
  R4). **Revisto na hora do bloco:** sem o pre-release marcado pelo dono (D284) — pela **D295 (A)** (padrão até a
  confirmação do dono), enquanto nenhuma loja usa o Genesis a 0.16.1 vai direto para a página de download no merge (o
  workflow "PDV release", D282), e o roteiro na Treino fica para quando a primeira loja entrar (aí voltam as D241 e D284).
  Ficam com a sessão principal: a revisão de segurança D63, o `verificar-local.sh` completo com a tabela no PR e o corpo
  do PR dizendo que o merge publica o PDV 0.16.1.

### PR-30 – Escala, ressincronização e fechamento

> **Revisto em 24/12/2026** contra a `main` `bb7d007` (auditoria dos planos; escolhas pela recomendação, com o aval do dono). O
> **F3-B71 sai antes, em PR próprio e pequeno, até a R4**; os demais ficam no fim da fase. Como o merge entra em produção sozinho
> (D119), o corpo do PR pede ao dono para liberar o merge **depois das 17h**: o vigia implanta depois da meia-noite, e os índices e a
> ressincronização não disputam com a loja aberta. Os números de migração e de decisão dos READMEs são **o próximo livre na hora do
> bloco, conferido** (hoje: empresa 0032, API 254, ERP 109, PDV 118). Decisões desta revisão: D262 a D272 (roadmap §16;
> `docs/planos/decisoes-do-dono.md`).

#### F3-B71 – Banco da nuvem restaurado: `db:pos-restauracao` e o caixa que se recupera (SYNC 6.3, 22.5)
- **Tamanho:** M · **Rigor:** completo (sincronização, operação)
- **Quando:** PR próprio, **antes da release R4** (com vales, a venda do ERP e os orçamentos, a nuvem guarda o que o caixa não reenvia).
- **Hoje:** o reenvio das vendas funciona, mas o cadastro não se acerta. Com o teto da nuvem abaixo do cursor, o caixa grava
  `ressincronizar = 1` (`AplicadorPull.RegistrarErroAsync`) e o pull **pula o fluxo** até um comando do ERP; e, mesmo com o cursor em 0,
  a linha local com `versao` maior que a da nuvem restaurada não é trocada (`excluded.versao > versao`).
- **Entregas:**
  - **comando** `apps/api/src/cli/pos-restauracao.ts` (`db:pos-restauracao --empresa <codigo>`; na VPS, `implantar.sh tarefa
    pos-restauracao --empresa <codigo>`), com a **API parada** e a role dona do banco, nesta ordem:
    1. `setval` da `seq_versao` para o maior entre o valor dela e os cursores de `terminais.cursor_pull`, mais 1.000.000.000;
    2. **toque** nas linhas das tabelas que descem (`TABELAS_DOS_FLUXOS`), em lotes de até 500 por transação, com
       `genesis.forcar_versao`: todas ganham `versao` acima de qualquer uma que um caixa guarde, e o 0.13.0 e o 0.14.0 as aceitam sem
       atualização. Em `vales` e `vendas_status_pdv` só as linhas dentro da janela de 90 dias (o toque muda o `atualizado_em` e traria
       as antigas de volta, D90);
    3. `numeracoes` = o maior entre o valor restaurado, o maior número gravado nos documentos e o último informado em `terminais`
       (`venda_ultimo_numero`, `vale_ultimo_numero`); o heartbeat e o push seguintes completam;
    4. `ressincronizar` a todos os terminais `ativo`/`desativando` (`enfileirarComandos`), que também limpa a marca do caixa.
    Repetir o comando é seguro (só salta e toca de novo). Imprime contagens, nunca linhas;
  - **onde é chamado:** nos dois roteiros de restauração do `infra/producao/README.md` (uma empresa e tudo), logo depois do
    `migrar-empresas` e antes de subir a API, e no ensaio de desastre do `testar-local.sh`; no `implantar.sh migrar-banco`, entre a
    migração das empresas e a API, se a migração da VPS ainda não estiver concluída na hora do bloco. **Se já estiver**, o corpo do PR
    leva o roteiro de uma vez só: ERP › Terminais › o caixa (erro do pull), API parada de madrugada, o comando, a API de volta;
  - **caixa** (sai na primeira release depois do bloco): a marca `ressincronizar = 1` passa a ser **atendida** no ciclo do pull, sem
    esperar o suporte: cursor 0 e `versao` local 0 nas tabelas do fluxo, fora as linhas `criado_localmente = 1` ou com evento pendente;
    a ocorrência continua no log local. O F3-B68 troca esse caminho pela sombra;
  - documentos que prometem demais corrigidos: `infra/producao/README.md` › Restaurar e `docs/planos/banco-na-vps-plano.md`.
- **Limite conhecido, escrito no roteiro:** o cadastro criado no ERP **depois** do backup não existe mais na nuvem e continua no caixa
  até a sombra (F3-B68); nesse intervalo, recriar o produto deixa dois no caixa com o mesmo código.
- **Migrações:** nenhuma (nem na nuvem nem no caixa).
- **Testes:** integração nos PostgreSQL 16 e 18: banco restaurado de dias antes, `seq_versao` acima do maior cursor, vale fora da janela
  não tocado, numeração nunca menor, repetição; **ensaio com o PDV compilado das tags 0.13.0 e 0.14.0** (`compatibilidade.sh`): restaura,
  roda o comando, muda um preço no ERP e confere **o preço no SQLite**, não só o cursor; Sync.Tests da marca atendida, com um vale
  emitido no caixa e ainda não enviado preservado; shellcheck e o `testar-migrar-banco.sh`, se o `migrar-banco` mudar.
  **O ensaio com as tags não coube no PR do bloco: é a F3-Q50** (D292; ★(A) num PR próprio logo depois, com o preço
  conferido à mão na Treino até lá; padrão até a confirmação do dono). **Entregue (29/12/2026, branch
  `claude/fase3-b71-ensaio-tags`; README da API › decisão 297):** o `compatibilidade.sh` injeta
  `apps/api/test/e2e-pdv/ensaio-restauracao/EnsaioRestauracaoTests.cs` no projeto E2E da tag extraída (as tags de
  `ensaio-restauracao/tags.txt`: `pdv-v0.13.0` e `pdv-v0.14.0`) e o roda depois do roteiro da tag: carga inicial e pull
  (4,11), o backup, o ERP muda o preço (4,22) e o caixa puxa (o cursor acima da `seq_versao` do backup), a restauração
  (o caixa grava a marca `ressincronizar` e fica com 4,22), o `db:pos-restauracao` de verdade com a API parada e a API
  de volta (o 4,11 restaurado chega ao SQLite, com `versao` acima do cursor antigo), e o preço novo do ERP (4,33) chega
  ao SQLite do caixa da tag. Passou nas duas tags; ~15 s a mais por tag no job `compatibilidade`.
- **Pronto:** depois de uma restauração, o preço alterado no ERP chega ao caixa instalado sem ninguém mexer nele.
- **Depende de:** F3-B7.

#### F3-B72 – O FEFO da venda do ERP pula o lote vencido e o inativo (D290 (A); ERP 15.4.2; README da API › decisão 288)
- **Tamanho:** P · **Rigor:** completo (motor de estoque)
- **Quando:** PR próprio e pequeno (branch `claude/fase3-d290-fefo-erp`), antes do PR-30 e da 0.16.1. Respondida pelo dono em
  29/12/2026: "Sim, A nas quatro".
- **Hoje:** na venda do ERP, o item sem lote escolhido ("FEFO (o que vence primeiro)", a opção padrão da tela) vai ao Finalizar
  sem lote, e o motor de estoque (`dividirFefo` em `apps/api/src/estoques/movimentos.ts`, `dividirSaidaFefo` do shared) baixa dos
  lotes com saldo do que vence antes para o que vence depois, **sem pular o vencido nem o inativo**. Com um lote vencido ainda com
  saldo, a venda do ERP baixa justamente ele, mesmo com a D287 recusando o vencido escolhido à mão.
- **Entregas:**
  - **só na venda do ERP** (o Finalizar do `finalizar-erp.ts`: as saídas `VENDA_ERP` e as `BAIXA_INSUMO` da ficha técnica e dos
    componentes da mesma venda), a divisão FEFO usa só os lotes **ativos** (`produtos_lotes.ativo = true`) e **não vencidos**:
    validade nula, ou validade maior ou igual a hoje, sendo hoje a data de calendário no fuso da loja da venda (a mesma conta da
    D287: `loteVencido` do shared e `now() at time zone fuso_horario`; no dia da validade ainda vende). O lote excluído
    logicamente segue a mesma regra do inativo, se a coluna existir. Sem nenhum lote válido com saldo, a saída fica **sem lote**
    (como o produto sem saldo de lote), e a parte da quantidade que passa do saldo dos lotes válidos também;
  - o caminho do motor é uma **opção explícita** de quem chama (ex.: um filtro de lotes elegíveis por documento ou por linha, com a
    data de hoje já resolvida no fuso da loja), sem mudar o padrão: a venda do caixa (`venda.finalizada` sem lote, em qualquer
    versão), a baixa interna, as transferências, o consumo, as perdas, a produção e os demais documentos continuam baixando como
    hoje (D290 (A), não a (C)). O estorno, a compensação e a devolução continuam herdando o lote do fato;
  - a chave `estoque.lote_baixa_sem_informar` continua mandando: com o modo diferente de `fefo`, nada se divide, como hoje;
  - o lote escolhido à mão continua como na D287 (recusado vencido ou inativo ao gravar e ao finalizar);
  - a tela da venda do ERP: o rótulo da opção padrão do lote diz que pula o vencido (ex.: "FEFO (o que vence primeiro, sem os
    vencidos)"), e a ajuda ou o detalhe da venda continua mostrando o lote de cada saída;
  - documentos: README da API › decisão 288 (o "Não mudou" vira a regra nova) e uma decisão nova (o próximo número livre,
    conferido), ERP 15.4.2 da especificação, `docs/andamento.md`, roadmap §16 (D290 entregue) e este plano.
- **Migrações:** nenhuma.
- **Testes:** integração nos PostgreSQL 16 e 18 (`apps/api/test/integracao`): a venda do ERP sem lote com um lote vencido e um
  válido baixa só o válido; com só o vencido e o inativo, sai sem lote; a sobra além do saldo dos válidos sai sem lote; o lote que
  vence hoje no fuso da loja entra (e o de ontem não), com o fuso da loja diferente do UTC na virada do dia; a ficha técnica e o
  componente do combo da venda do ERP seguem a mesma regra; o cancelamento devolve ao mesmo lote da saída; a **venda do caixa** sem
  lote, com o mesmo cenário, continua baixando o vencido primeiro (a regra não vaza); um documento que não é venda do ERP
  (transferência ou perda) também não muda; o modo `estoque.lote_baixa_sem_informar` diferente de `fefo` não divide. Unitário do
  shared, se a filtragem ficar lá. Vitest do ERP do rótulo.
- **Pronto:** a venda do ERP sem lote escolhido nunca baixa um lote vencido nem inativo; a do caixa segue como está.
- **Depende de:** F3-B57, PR-28 (D287).
- **[Feito (F3-B72)]** README da API › decisão 298 (e a 288 atualizada), do ERP: só o rótulo; ERP 15.4.2; sem migração, sem
  contrato, evento, chave ou pacote novos, sem mudança no `versoes_schema` (nada desce diferente ao caixa). No motor, a opção
  `OpcoesLancamento.fefoLotesVendaveis: { hoje }` do `lancarDocumento` (por documento: o Finalizar só lança as saídas da venda):
  com ela, o `dividirFefo` tira da lista o lote inativo, o excluído e o vencido em `hoje` (`loteVencido` do shared) antes de
  dividir, e sem nenhum vendável com saldo a saída fica sem lote. O Finalizar (`vendas/finalizar-erp.ts`) resolve o `hoje`
  no fuso da loja (`now() at time zone fuso_horario`, o `now()` da transação, o mesmo da recusa do lote escolhido) e passa a
  opção; nenhum outro chamador passa. A filtragem ficou na API (não há função nova no shared: a regra do vencido é a
  `loteVencido`, já com unitário). No ERP, o rótulo "FEFO (o que vence primeiro, sem os vencidos)". Testes de integração em
  `finalizar-venda-erp.test.ts` e `lotes-motor.test.ts` (os casos da lista acima; o "perda" é a Saída do acerto sem lote) e o
  vitest do `FormularioVenda.test.tsx`.

#### F3-B66 – Catálogos grandes e longo período offline (SYNC 6.13, 19.3; PDV 32.4)
- **Tamanho:** M · **Rigor:** completo (migração de índices, desempenho)
- **Entregas:**
  - **índices compostos do pull**, candidatos: `produtos_lojas (loja_id, versao)`, `saldos_estoque (estoque_id, versao)` e
    `saldos_lote (estoque_id, versao)`. Vale o critério do F2-B28: **só entra o que a medição justifica**, com o pull medido antes e
    depois **e a gravação também** (os saldos ganham `versao` nova a cada venda: cada índice encarece o push). Os simples
    `ix_*_versao` **ficam**, porque o cálculo do teto (`PullSync.teto`) desce por eles;
  - criação com `concurrently` pela preparação da tag: o `garantirIndicesRazao` (hoje preso a `movimentos_estoque`) vira uma função
    geral que recebe a tabela, usada pelos dois casos. A chave em `PREPARACOES_MIGRACAO_EMPRESA` tem de ser **igual à tag** do journal
    (com a chave errada a preparação não roda e o índice trava a tabela dentro da transação): um teste confere que toda chave existe
    no journal;
  - **carga do pull** com 50 mil produtos e a troca de preço de 10 mil (páginas, bytes, tempo, `EXPLAIN`);
  - **carga do push** com 8.000 eventos de um terminal (≈160 lotes de 50) e outros dois vendendo, com venda com promoção, vale, troca,
    comodato (D84 = B) e cancelamento pelo ERP na massa, medindo a espera na trava 7300001;
  - **no limite da produção** (D161, D165): as duas cargas rodam num container `postgres:18` com a memória e os parâmetros do
    `genesis-postgres` de `infra/producao/docker-compose.yml` (512 MB, `shared_buffers` de 128 MB, `work_mem` de 4 MB,
    `maintenance_work_mem` de 64 MB), que também mede a criação de cada índice. Sem latência injetada: o banco fica na mesma VPS da API;
  - **pendências no detalhe do terminal** (ERP 12.4), sem tabela nova: "Eventos pendentes", o **evento mais antigo**
    (`terminais.evento_mais_antigo_em`, já gravado pelo heartbeat, que falta no contrato) e o **ritmo** entre as leituras da própria
    tela, que já se atualiza a cada 30 s ("caindo ~120 por minuto, faltam ~4 min"; "sem baixar há 5 min"). Gráfico histórico fica fora
    (tabela e retenção próprias);
  - **no PDV headless**, a inclusão de item por código com 50 mil produtos e as promoções vigentes: a medida do F3-B36 repetida com o
    código final da fase (meta < 150 ms p95, PDV 32.4), registrada como referência e repetida no caixa da Treino;
  - **roteiros da homologação** (D106 = A; **opcional**, não segura o PR), em `infra/homologacao/`: um monta o ambiente no servidor da
    Oracle (API, ERP e PostgreSQL 18 no mesmo limite, dados inventados, TLS, sem porta pública do banco nem segredo de produção); outro
    busca o branch, roda os checks, as cargas e o teste de dois caixas do F3-B70 e imprime **só a tabela** para o dono colar no chat.
    Sem o servidor, tudo roda na sessão.
- **Arquivos:** `apps/api/test/carga/pull-catalogo.ts` e `push-offline.ts` (novos) e os `carga:*` do `apps/api/package.json`;
  `apps/api/src/database/migracoes/preparacoes-empresa.ts`, `apps/api/src/estoques/indices-razao.ts`,
  `apps/api/src/database/empresa/schema/produtos.ts` e `estoque.ts`, `apps/api/drizzle/empresa/<n>_indices_pull.sql`;
  `packages/shared/src/terminais.ts`, `apps/api/src/terminais/terminais.service.ts`,
  `apps/erp-web/src/paginas/terminais/DetalheTerminal.tsx`; `apps/pdv/tests/` (a medida da inclusão); `infra/homologacao/`.
- **Migrações:** empresa, a próxima livre no journal na hora do bloco (`<n>_indices_pull`); nenhuma se a medição não justificar índice.
- **Testes:** os de carga fora do `pnpm test`, com os números de cada máquina no README e sem comparar valores absolutos; a definição de
  cada índice igual pelo journal e pela preparação, e o índice inválido refeito (como o `migracao-indices-razao`), nos PostgreSQL 16 e
  18; vitest do ritmo (caindo, parado, zerado, primeira leitura); shellcheck dos roteiros.
- **Pronto:** números medidos no limite da produção; se 8.000 eventos passarem de 5 min, o bloco corrige (ex.: `preparar` mais leve, a
  trava pega mais tarde) antes de fechar.
- **Depende de:** F3-B36 (promoções), F3-B39 (comodato), F3-B42 e F3-B43 (vale e troca). O cancelamento pelo ERP (F3-B11) já está pronto.

#### F3-B67 – Ressincronização publicada pela migração da nuvem (SYNC 6.11, 17.4, 17.6)
- **Tamanho:** P/M · **Rigor:** completo (sincronização)
- **Já existe (só conferir):** a rota, o contrato e o menu por fluxo no ERP 12.4 e o `ressincronizarFluxos`
  (`apps/api/src/sync/comandos.ts`). O menu esconde o fluxo `operacao`, que ganhou tabelas no F3-B7: passa a mostrá-lo.
- **Entregas:**
  - registro **por tag** `RESSINCRONIZAR_POR_MIGRACAO` (tag → fluxos), ao lado de `PREPARACOES_MIGRACAO_EMPRESA`. O executor grava os
    comandos **na mesma transação da migração, antes do commit**, com `ressincronizarFluxos(tx, 'todas', fluxos)`: a migração que
    falha não deixa comando, e a repetição não duplica. (O `posMigracao` não serve: roda depois do commit, e uma falha ali perderia o
    comando.) Um teste confere que toda tag do registro existe no journal;
  - **a API antiga não entrega o comando:** as empresas migram **antes** de a API nova subir (`implantar.sh`, passos 3 e 4), e a antiga
    ainda no ar gastaria o comando com a projeção velha. O comando leva `parametros.migracao = <tag>`, e o heartbeat só o entrega se a
    tag está no journal **da própria API**. O caixa ignora o parâmetro a mais. O mecanismo nasce neste bloco, então **nenhuma migração
    do PR-30 é marcada**;
  - **entrega em lotes:** o comando com `parametros.migracao` desce a no máximo 2 terminais da empresa a cada 5 min (pelo
    `entregue_em`), para os caixas não baixarem o catálogo todos juntos no banco de 512 MB, nem ao abrir a loja de manhã. O pedido à mão
    no ERP sai na hora;
  - **a regra de quando declarar** (SYNC 17.6 e README da API):

    | O que a migração ou o código muda | O que fazer |
    |---|---|
    | (a) Linhas que **passaram a entrar** no filtro do fluxo | Marcar a tag: o comando basta (o caixa não tem essas linhas) |
    | (b) O **valor projetado** de uma coluna que o caixa já conhece | O comando **não** basta: o caixa ignora a linha com a mesma `versao`. A **preparação da tag** toca as linhas (fora da transação, lotes de 500, `genesis.forcar_versao`), num merge **depois** de a projeção nova estar no ar, e elas descem sem comando |
    | (c) **Tabela ou coluna nova** | Sem comando: o caixa antigo a descarta. A volta do cursor (e da versão local) é da migração EF da versão nova do PDV (SYNC 17.4) |

- **Arquivos:** `apps/api/src/database/migracoes/executor.ts` e o registro novo ao lado de `preparacoes-empresa.ts`,
  `apps/api/src/plataforma/migrador-empresas.ts`, `apps/api/src/sync/comandos.ts` e `heartbeat.ts`,
  `apps/erp-web/src/paginas/terminais/DetalheTerminal.tsx`.
- **Migrações:** nenhuma de esquema (os testes usam um journal de teste).
- **Testes:** integração nos PostgreSQL 16 e 18: a migração marcada gera o comando para todo `ativo` e `desativando`, e a não marcada,
  nenhum; falha no meio (nenhum comando) e repetição (sem duplicar); tag desconhecida pela API não é entregue; o limite por lote e o
  pedido à mão fora dele; **PDV compilado das tags 0.13.0 e 0.14.0** nos casos (a) e (b), conferindo **o valor no SQLite**, não a
  chegada do comando.
- **Pronto:** nos casos (a) e (b), o dado certo aparece no caixa instalado, sem ninguém ir à loja.
- **Depende de:** F3-B7.
- [**Feito no F3-B67** (README da API › decisão 302, do ERP › 136; SYNC 17.6): como descrito, com o registro em
  `apps/api/src/database/migracoes/ressincronizar-empresa.ts` (vazio) e o passo por tag `naTransacao` no executor. O lote
  conta o `entregue_em` da **primeira** entrega do comando de migração (o do pedido à mão continua sendo o do ack), sob
  uma trava consultiva da transação. O caso (b) ganhou o `tocarNaPreparacao` (o toque do `db:pos-restauracao` com filtro).
  O ensaio com o PDV das tags é o `EnsaioMigracaoTests.cs`, ao lado do da restauração, no caixa 12 do servidor do e2e.]

#### F3-B68 – Ressincronização sem parar o caixa: banco sombra no PDV (SYNC 6.11; MD 4.4.12) e a R6
- **Tamanho:** G · **Rigor:** completo (sincronização)
- **Entregas:**
  - banco sombra `pdv_ressinc.db` e a troca por renomeação, pelos passos da SYNC 6.11, nos três gatilhos: o comando, a marca
    `ressincronizar = 1` (no lugar do caminho simples do F3-B71) e a migração local futura (SYNC 17.4). É a primeira vez que a linha que
    saiu do filtro sem exclusão sai do caixa;
  - **linhas preservadas por regra, não por lista:** toda linha de espelho com `criado_localmente = 1` ou com evento pendente (hoje
    `vales`, `orcamentos` e `itens_orcamento`). A versão da sombra da linha preservada vai para `alteracoes_adiadas`, que já existe desde
    o F3-B46, estendida aos orçamentos no F3-B63; este bloco só a usa. As tabelas só locais (`pessoas_locais`,
    `vendas_suspensas_locais`, `itens_venda_gelados`) ficam fora dos fluxos e a troca **não as toca**;
  - a cópia usa a **lista de colunas não geradas** do `Esquema.g.cs` (`orcamentos.valido_ate` é calculada pelo SQLite e recusaria o
    valor);
  - para o fluxo em troca ficam **pausadas** as rotinas que apagam linhas ou mexem no mesmo cursor: a purga e a recarga da janela de 90
    dias (`PurgaJanelas`, `RecarregarJanelaSeParadoAsync`) e a purga de pessoa sem relevância; retomam no ciclo seguinte;
  - **pesquisa F2:** a troca marca a reconstrução na mesma transação e reusa a do `IndiceBuscaProdutos` (lotes de 5.000; a pesquisa
    segue em memória enquanto isso). **Sem** `pessoas_busca`, que não existe;
  - depois de descartar `<tabela>__velho`, os índices voltam ao **nome do modelo EF** (os `_g<n>` são provisórios): senão uma migração EF
    futura que mexa no índice não o acharia;
  - confere o espaço livre no disco antes de começar e retoma ou descarta a sombra ao reabrir o caixa;
  - **release própria R6 = 0.17.0**, separada da R5: a troca do espelho é a mudança mais arriscada do banco local, e um defeito nela não
    se confunde com os orçamentos. A volta de versão segue o caminho da R4 (F3-B52c: backup de antes da migração e o roteiro de volta),
    com ou sem o PR-22. Ensaio 0.17 × API nova e o mais antigo em uso, atualização direta do mais antigo com venda pendente na fila,
    roteiro manual e `docs/implantacao/notas-versao-pdv-0.17.0.md`.
- **Migrações:** nenhuma prevista (a `alteracoes_adiadas` vem do F3-B46).
- **Testes:** Data.Tests da sombra: queda em cada passo, venda finalizada durante a cópia e na troca, renomeação e nomes dos índices
  iguais aos do modelo no fim, coluna gerada, purga e recarga durante a troca, pesquisa F2 reconstruída, vale e orçamento locais
  preservados e a linha adiada aplicada depois; **as tabelas só locais intactas** (contagem e conteúdo antes e depois); linha que saiu do
  filtro some; disco cheio; o tempo da troca com 50 mil produtos; ensaio com a nuvem restaurada (F3-B71).
- **Pronto:** um `ressincronizar_fluxo` de `catalogo` com o caixa vendendo, sem perder venda nem dado local.
- **Depende de:** F3-B67, F3-B71, F3-B46, F3-B63.
- **[Feito (F3-B68), 30/12/2026, PR-30]** README do PDV › decisão 149; SYNC 6.11, 17.4, 22.5; MD 4.4.12; PDV 32.3; sem
  migração (nem EF nem Drizzle), sem chave, evento ou pacote novos; `<Version>` 0.17.0. Como descrito, com estes ajustes:
  o comando passa a **só marcar** o fluxo (`ressincronizar = 1`, o pedido durável dos três gatilhos; o resultado vira
  `{fluxos, sombra: true}`), e antes da carga concluída, na desativação e sem espaço no disco a marca vai pelo caminho
  simples do F3-B71; a troca é **híbrida** (a tabela com até 2.000 linhas é regravada na transação e só a maior é
  renomeada: cada `ALTER … RENAME` relê o esquema, ~6 ms, e as 25 tabelas do catálogo davam ~300 ms; com 50 mil
  produtos, 24 ms); a linha preservada entra por `insert or replace` (a do espelho vence a da sombra); o pull normal do
  fluxo também pausa durante a sombra, uma sombra por vez (o outro fluxo marcado espera a vez com o pull normal, sem
  descartar a sombra em andamento; um pedido novo do mesmo fluxo a descarta); o teto abaixo do cursor no meio da sombra
  a recomeça do 0; as `__velho` saem no fim de um ciclo seguinte com o caixa livre, e a abertura arruma as sobras antes
  das migrações (uma falha nela não impede o caixa de abrir). Ficam também, entre as linhas que não voltaram, a pessoa
  com venda em curso e o vale no pagamento dela (as seguras das purgas); com a nuvem restaurada, a linha preservada das
  tabelas com adiamento ganha a marca `-cursor` do F3-B71 e a versão da sombra vai para a adiada mesmo menor. O disco
  cheio (`SQLITE_FULL`) em qualquer passo, inclusive na cópia para as `__novo`, descarta a sombra e vai pelo caminho
  simples; a troca que falha no banco local tenta de novo e desiste na terceira (ou logo, se não pode dar certo) com a
  ocorrência `RESSINCRONIZACAO_SEM_SOMBRA`. O e_sqlite3 do PDV não tem a `dbstat`: o espaço é estimado pelas linhas do
  fluxo. Efeito conhecido: na nuvem restaurada, um vale confirmado que ela perdeu sai do espelho até o reenvio dos
  eventos o recriar. A R6: `ReleaseR6E2ETests` (o 13º caixa do `servidor.ts`), a matriz com a `pdv-v0.16.1`,
  `AtualizacaoPdv0170Tests` (a atualização direta do 0.13.0 e da 0.16.1 com venda pendente e a volta à 0.16.1), as notas
  `notas-versao-pdv-0.17.0.md`, o roteiro `roteiro-release-r6.md` e a R6 do `checklist-ligar-fase3.md` (nada a ligar).
  Fora: o arquivo da sombra preso por outro programa no Windows (o Linux da sessão não simula).

#### F3-B69 – Material curto de treinamento e a lista do que ligar (roadmap §14)
- **Tamanho:** P · **Rigor:** enxuto (documentação)
- **Entregas:** em `docs/implantacao/`, sem dado real, com telas descritas em texto e a partir das notas
  `docs/implantacao/notas-versao-pdv-*.md`:
  - **operador de caixa:** suspender, troca e vale, comodato, etiqueta, peso digitado, promoções no cupom, orçamento (F9) e, se a loja
    ligar (D102), baixa interna;
  - **quem libera** (o dono e o Encarregado): liberações novas, crachá, conferência do fechamento e, se ligada, a baixa interna;
  - **escritório:** venda ERP, cancelamento e devolução pelo ERP, vales, orçamentos, promoções;
  - **`checklist-ligar-fase3.md`:** a lista única do que o dono liga (quase tudo da fase nasce desligado). Por recurso: tela do ERP,
    valor sugerido para a Ice Beer, versão mínima do caixa, permissões por cargo (inclusive os personalizados) e o teste rápido no
    balcão, **na ordem de ligar**. Nasce na R4 e cresce na R5 (cada release preenche a sua parte); aqui só se confere e fecha.
  - A R6 não muda nada para o operador (o caixa segue vendendo enquanto baixa de novo). Se o PR-22 sair, entra uma linha sobre a
    atualização sozinha.
- **Migrações:** nenhuma.
- **Pronto:** os três roteiros e a lista revisados pelo dono.
- **Depende de:** F3-B30, F3-B53, F3-B65, F3-B68.
- **[Feito (30/12/2026, PR-30; README do PDV › decisão 150; sem código, sem migração, sem `<Version>` nova, sem D nova).
  Falta a revisão do dono (o "Pronto").** Os três roteiros: `docs/implantacao/treinamento-fase3-operador.md`,
  `treinamento-fase3-quem-libera.md` e `treinamento-fase3-escritorio.md`, com as telas em texto, os exemplos inventados,
  a versão mínima de cada parte, um "treino rápido" por recurso e a lista "Para a revisão do dono" no fim. O
  `checklist-ligar-fase3.md` conferido e fechado: a R3 em tabela (com a conferência do fechamento e a tolerância, D114,
  na linha 0), as permissões conferidas com os perfis padrão (o comodato pede `pdv.vasilhame.comodato`; o lote vencido
  só o Gerente libera), os caminhos das telas conferidos com o ERP (a foto, o limite de suspensas e o de valor ficam na
  aba Parâmetros; os perfis em Cadastros › Perfis de acesso; a tecla `F9` na tabela de atalhos da aba PDV) e o resumo
  da ordem inteira. O caminho do template nas notas da 0.17.0 e no passo 8 do roteiro da R3 corrigido. A atualização
  sozinha (PR-22) não entra, só a nota de que vem depois (D293).

#### F3-B70 – Teste com dois caixas, homologação e fechamento da Fase 3
- **Tamanho:** M · **Rigor:** enxuto
- **Entregas:**
  - **teste de ponta a ponta** com dois PDVs simulados contra a API local (e, opcional, no servidor de homologação pelos roteiros do
    F3-B66): vale em dois caixas offline; troca no caixa 1 com o vale usado no caixa 2 de outra loja; comodato de 2 cascos e a devolução
    (com a ordem inversa entre os caixas); o mesmo CPF em dois caixas e no ERP; o orçamento disputado; a troca de uma venda cancelada no
    ERP. A venda do ERP nos relatórios é provada pelos testes do F3-B57 (Dashboard, Movimentação e os de venda), só apontados aqui;
  - **tabela única das pendências do Windows:** o que ficou "não coberto" em cada release (R3 a R6), com o resultado do dono. Começa pela
    R3 (caixa no 0.14.0, `dotnet test` no Windows, `roteiro-release-r3.md`, etiqueta, peso e lote no caixa de teste);
  - **com ou sem o PR-22:** a fase **não espera** o Velopack. No roadmap o item da atualização se divide: "a falha de migração mantém o
    banco intacto e tem volta" fecha com a R4 (F3-B52c); "canal beta e atualização automática" fica **pendente do PR-22**, separado. As
    releases seguem pelo instalador atual (decisões 93 e 94 do PDV). Se o `ROTEIRO-WINDOWS.txt` não tiver sido rodado até a R5, a F3-Q33
    volta ao dono, e este bloco remove o protótipo `apps/pdv/instalador/velopack-spike/` e corrige o roadmap;
  - **o dia de operação da loja piloto** (critério PDV-2), com roteiro sem dado real e a **lista de entrada**: checklist da Fase 2 feito
    (`checklist-fechamento-fase2.md`), caixas na última release, `checklist-ligar-fase3.md` cumprido, cópia do banco fora da VPS
    funcionando (BV-B5) e a conciliação com o Nuvem3 combinada. Recomendação aplicada: **um caixa da loja piloto, num dia fraco, com a
    NFC-e lançada no Nuvem3 na hora de cada venda** (D42) e os totais dos dois sistemas conferidos no fim do dia. O dono diz a loja, a
    data e quem lança. O ensaio na Treino vem antes e **não** prova o item;
  - **"código pronto" separado de "item demonstrado":** com o PR mergeado e a R6 publicada, a Fase 3 fica com o código pronto e a
    **Fase 4 pode começar**; os itens que dependem da loja, do Windows ou do PR-22 seguem abertos com o motivo escrito;
  - **documentos:** só o que os blocos ainda não registraram em SYNC, MD, PDV, ERP e READMEs; roadmap (itens [x] e a divisão acima) e
    `andamento.md`, sempre com o próximo número livre na hora do merge (D72 a D165 já estão no roadmap).
- **Migrações:** nenhuma.
- **Pronto:** a Definição de pronto registrada item a item (demonstrado, com a prova, ou pendente, de quem e por quê), sem marcar nada do
  Windows ou da loja antes do roteiro manual executado.
- **Depende de:** todos os blocos que entrarem na fase, **menos o PR-22**.
- **Feito (30/12/2026, PR-30; README do PDV › decisão 151; sem migração, sem `<Version>` nova: fica a 0.17.0 da R6).**
  O e2e `apps/pdv/tests/GenesisPDV.E2E.Tests/DoisCaixasE2ETests.cs` (três testes, cada um com o seu par de caixas: os
  caixas 14 a 18 e o caixa 01 de uma segunda loja da Treino no `servidor.ts`) prova os seis cenários pelo valor no banco
  da empresa (o `Npgsql` só no E2E, com a conexão local que o servidor grava em `doisCaixas.conexaoBanco`): o vale de
  dois caixas sem internet (saldo −2,50, `VALE_SALDO_NEGATIVO` no Dashboard); a troca na loja 1 com o vale usado na
  loja 2 (vale 0, pagamento por vale e o estoque das duas lojas); o comodato de 2 cascos com a ordem inversa realista
  (−2 com o `VASILHAME_COMODATO_NEGATIVO`, 0 com ele resolvido); o mesmo CPF em dois caixas e no ERP (uma pessoa, a do
  ERP, os aliases e as duas vendas nela); o orçamento disputado (online, a reserva; sem internet, o
  `ORCAMENTO_CONVERTIDO_DUAS_VEZES` na venda que chegou depois); a troca da venda cancelada no ERP (online, recusada;
  sem internet, `TROCA_DE_VENDA_CANCELADA`, o vale e o estoque sem a entrada de novo). O ERP só cancela a venda de uma
  sessão fechada, então o cenário fecha o caixa antes. A venda do ERP nos relatórios fica nos testes do F3-B57
  (`finalizar-venda-erp.test.ts`), só apontados. **Documentos:** a tabela única das pendências do Windows R3..R6
  (`docs/implantacao/pendencias-windows-fase3.md`, todas "pendente do dono": nenhum resultado registrado), o roteiro e a
  lista de entrada do dia da loja piloto (`docs/implantacao/roteiro-dia-loja-piloto.md`, pendente do dono: a loja, a
  data e quem lança a NFC-e no Nuvem3), o roadmap com as entregas de código marcadas, o item da atualização dividido e a
  Definição de pronto item a item. **Não feito, de propósito:** o protótipo `apps/pdv/instalador/velopack-spike/` fica e
  a F3-Q33 não volta ao dono (respondida (A) Velopack em 29/12/2026, D293; o roteiro do Velopack segue pendente do
  dono, no PR-22). O servidor de homologação (opcional) não foi usado.

#### F3-B76 – O template de orçamento na térmica do caixa (a lacuna do F3-B73; F3-Q51 = D294, padrão (A))
- **Tamanho:** M · **Rigor:** enxuto (impressão, sem dinheiro nem protocolo novos) · **PR:** a definir com o dono (fora do
  PR-29b; antes da R6, se a F3-Q51 ficar na (A)).
- **Hoje:** o "Salvar como orçamento" do F9 (F3-B73) e o Ctrl+P imprimem sempre o layout simples da térmica
  (`LayoutOrcamento`); o template `orcamento_logado` desce ao espelho do caixa (`TEMPLATES_PDV`), mas é HTML para o A4 do
  ERP, e o caixa não tem o renderizador. O texto e as condições que a loja configura no ERP › Configurações › aba
  Orçamentos não saem no orçamento impresso pelo caixa.
- **Entregas:** uma versão em texto do template de orçamento para a térmica (no shared, com o catálogo de variáveis do
  F3-B55: a variante de texto do `orcamento_logado`, ou o texto extraído do HTML com as quebras), o ERP com a
  pré-visualização dela na aba Orçamentos, e o caixa imprimindo essa versão no lugar do layout simples (sem o template no
  espelho, o layout simples, como hoje). Conferir se o cabeçalho e o rodapé do cupom (`cupom_cabecalho`, `cupom_rodape`),
  que o caixa também não usa, entram juntos.
- **Migrações:** a conferir (provavelmente nenhuma: o template já desce no fluxo `operacao`).
- **Testes:** shared (os vetores do texto), ERP (a pré-visualização), PDV (o Ctrl+P e o salvar com o template no espelho
  e sem ele).
- **Pronto:** o orçamento salvo no caixa de teste sai com o texto do template da loja.
- **Depende de:** F3-B55, F3-B73; a resposta da F3-Q51 (com a (C), o bloco sai do plano).
- **Feito (30/12/2026, PR-30, no padrão (A) da F3-Q51; README da API › decisão 303, do ERP › decisão 137, do PDV ›
  decisão 148; sem migração, sem `<Version>` nova: chega às lojas com a 0.17.0 do F3-B68).** A versão em texto é o
  **texto extraído do HTML** do próprio `orcamento_logado` (sem uma variante a mais para a loja manter):
  `packages/shared/src/templates-termico.ts` converte o HTML em blocos (título, texto, duas colunas, separador e a lista
  dos itens) e os preenche com o catálogo do F3-B55; o caixa (`GenesisPDV.Core/Templates/TemplateTermico.cs`) faz o
  mesmo, conferido pelos vetores `packages/shared/testes/sync/orcamento.termico.vetores.json`. O
  `POST /templates-documentos/pre-visualizar` devolve o texto em `termico`, e o modal da aba Orçamentos o mostra. O
  caixa imprime pelo template padrão da loja (senão o de todas as lojas) e põe sempre o fim dele (o `Code128` do `ORC` +
  número e o "Documento não fiscal"); sem template, com o **padrão de fábrica** do seed (mais pobre que o layout simples)
  ou com falha na conversão, o layout simples. **Conferido e fora:** o `cupom_cabecalho` e o `cupom_rodape` não entram
  (são do cupom da venda, perto da parte fiscal; o orçamento não é cupom). Testes: shared (`templates-termico.spec.ts`,
  os vetores), API (`templates.spec.ts`, `templates-documentos.test.ts`), ERP (`TemplatesDocumentos.test.tsx`) e PDV
  (`TemplateTermicoVetoresTests`; `OrcamentoSalvoCaixaTelasTests`: o salvar e o `Ctrl+P` com o template no espelho e
  sem ele).

---

## Definição de pronto da Fase 3 × blocos

| Item da Definição de pronto (roadmap) | Onde é demonstrado |
|---|---|
| Critério PDV-2: um dia de operação da loja piloto sem abrir o ERP para nada do balcão (fora crediário, cartão integrado e PIX automático) | Roteiro do F3-B70, com a **lista de entrada** dele (D270, D271) e as releases R3..R5 instaladas (F3-B30, B53, B65). **Ajuste de texto:** sem variações (D43) e, pela F3-Q47, sem pré-venda |
| Vale usado em dois caixas offline ao mesmo tempo: a nuvem aplica os dois, o saldo fica negativo e o alerta aparece no Dashboard | Integração do F3-B42; Dashboard no F3-B50; dois caixas no F3-B70 |
| Etiqueta de balança por peso e por valor e produto com lote vencido seguem as regras do PDV ("critérios 10.10") | Critérios escritos no F3-B19 (começo do PR-20); testes do F3-B20 e do F3-B21 |
| Cliente identificado leva 2 cascos em comodato; o termo sai em 2 vias e a devolução posterior baixa o saldo do cliente | F3-B39 (nuvem) e F3-B40 (caixa). Com a F3-Q13 (A), o item vira "não se aplica" |
| Troca com vale-troca e uso do vale em outra loja; estoque e caixa corretos na nuvem | F3-B43 (integração), F3-B45 (online), F3-B47 (caixa), F3-B50A (relatórios), F3-B70 |
| Uma falha de migração do banco do caixa volta ao backup de antes, com o banco intacto e a versão anterior reinstalável | F3-B52c (release R4; migração que falha de propósito) e o roteiro da volta de versão |
| Atualização no canal `beta` chega só ao caixa do canal beta e nunca é aplicada com venda em andamento | F3-B31..B33 (testes com feed falso) e o roteiro manual no Windows, **executado e registrado**. **Pendente do PR-22; não segura o fechamento da fase nem o começo da Fase 4** (D268, D269) |
| Venda feita no ERP (caixa 0) baixa o estoque da loja e aparece nos relatórios junto com as do PDV | F3-B57 (um teste por relatório de venda, inclusive os do PR-REL); o F3-B70 aponta para eles |

Itens de entrega do roadmap sem critério próprio, cobertos pelos critérios de cada bloco: atalhos configuráveis e Nova venda (F3-B13);
tipo de preço, parcelado, alteração de preço e acréscimo (F3-B16..B18); promoções e gelada (F3-B18, B34..B36); vendedor (F3-B28);
cadastro rápido (F3-B37, B38); orçamentos (F3-B60..B63); suspender e limites (F3-B23, B24); tabela de preços, foto e logotipo (F3-B24..B26);
crachá (F3-B27); baixa interna (F3-B51, B52, B52b); conferência e comprovantes (F3-B9); Parâmetros-PDV (F3-B12); fluxo `operacao` e
`vendas_status_pdv` (F3-B7, B10, B29); upcasters e versões do app (F3-B4, B31, B52c); catálogos grandes, longo offline e a meta de 150 ms
(F3-B36, B66); ressincronização e banco restaurado (F3-B67, B68, B71); material de treinamento e lista do que
ligar (F3-B69). Variações e pré-venda: fora (D43; F3-Q47).

---

## Riscos

| Risco | Mitigação |
|---|---|
| **Base instalada heterogênea** (caixas no 0.10..0.13, "falta atualizar os caixas") | Conferir a versão de cada caixa no começo do PR-17; matriz de compatibilidade com o mais antigo em uso (tags `pdv-v0.10.0`..`pdv-v0.13.0`); caixa abaixo do 0.10 atualizado antes da R3 |
| **PDV novo diante de API antiga** (a API da onda ainda não implantada, ou voltada a uma versão anterior): pagamento com vale gravado sem baixar o saldo, comodato recusado | Versões por onda (F3-B4): a v2/v3 só é anunciada no último bloco da onda; com `versoes_schema_nuvem` nulo, sempre a v1; o caixa só oferece o recurso com a versão anunciada; a API sempre antes do PDV, escrito no corpo de cada PR de release |
| **Auditoria com ação desconhecida** trava o evento para sempre (`auditoria.registros` não passa pelo T13) | As ações novas só com o recurso da onda disponível, e a API grava `acao_desconhecida` com alerta em vez de recusar (F3-B4); as ações no catálogo antes de qualquer PDV que as grave (F3-B3) |
| **Dois caixas da mesma loja em versões diferentes** (o antigo não aplica promoção nem pede complemento obrigatório) | Trava dura nas chaves de preço e pagamento: só ligam com 0 terminais ativos abaixo da versão (F3-B12); aviso nas demais; a versão mínima marcada depois de todos atualizados e o alerta de caixa abaixo da versão de um recurso ligado (F3-B52c); a release começa como pre-release, só na Treino (F3-B53) |
| **Volta de cursor** perde linhas que o caixa antigo já descartou | Uma migração EF `FaseTres` com os três cursores a 0 na R3 (F3-B7) e o teste com o mais antigo em uso compilado da tag |
| **Migrações grandes** (muitas tabelas, triggers e seed) | Três migrações menores (F3-B1..B3), cada uma revisada com 3 lentes, aplicadas numa base de teste com dados das Fases 1 e 2, nos PostgreSQL 16 e 18; o diagnóstico de órfãos só de leitura antes da implantação; a deduplicação dos templates "padrão" antes do índice |
| **Coluna nova em tabela de movimento** quebraria o `Esquema.g.cs` e o PDV num bloco só da nuvem | Nenhuma coluna nova nas tabelas de movimento (Padrões): gelado dentro do preço, baixa interna pela forma, situação do fechamento derivada |
| **Corridas offline** (vale em dois caixas, troca dupla, comodato em ordem inversa, mesmo CPF no ERP e no caixa, orçamento duplo) | Regra única "aplica e alerta" (P6); nenhum CHECK que estoure no handler (o `promocao_id` cru; o comodato comutativo); `for update` no vale; a mesma trava de documento do ERP na pessoa; reservas online com idempotência atômica; teste com dois caixas (F3-B70) |
| **Troca × cancelamento da mesma venda** (entrada dupla no estoque) | Regra nos dois sentidos (Padrões; F3-B11, F3-B44), testada nas duas ordens de chegada |
| **Troca antes da venda de outro caixa chegar** (a SYNC 8.5 só retém por evento do mesmo terminal) | Sem FK na origem de outro terminal; alerta `TROCA_ORIGEM_DESCONHECIDA` e o acerto da `quantidade_devolvida` quando a venda chega (F3-B44) |
| **Emissão do vale em dobro** na troca imediata | O vale de todo o crédito só dentro do `troca.registrada` (SYNC 9.16, PDV 23.2); `vale.utilizado` só no resgate em dinheiro (F3-B41, B43) |
| **Fraude com código de vale previsível** | F3-Q25: código de conferência de 4 dígitos impresso, conferido no caixa e também na reserva online, sem devolver o resumo (F3-B45); 5 erros bloqueiam o vale (F3-B45, F3-B46); o vale nominal acima de `pdv.vale_exige_cliente_acima`; auditoria do uso |
| **Reservas presas** por um caixa que quebrou (vale até 7 dias, orçamento 2 h) | "Liberar reserva" no ERP, com permissão e auditoria (F3-B50, F3-B61); o caixa solta a do orçamento ao cancelar ou esvaziar a venda (F3-B60, F3-B63) |
| **LGPD**: vales com `pessoa_id` descendo a todos os caixas; pessoas criadas no caixa; busca de compras por CPF com o token de um terminal | F3-Q19 (janela de 90 dias e purga local); consultas com janela, limite de resultados, CPF mascarado, limite de taxa e auditoria (F3-B45); o CPF de cliente excluído não religa o histórico dele (F3-B37); fixtures inventadas |
| **Arredondamento** (promoção distribuída em centavos, devolução parcial repetida, etiqueta por valor, adicional com 4 casas, rateio da venda ERP) | Regra única do líquido mínimo; todo arredondamento pelo `Arredondamento`/`dec` com o teste que recusa `Math.Round` fora dele; testes de propriedade e vetores JSON compartilhados (F3-B35, B43, B54); decimal em tudo, nunca `number` para gravar |
| **Estoque** (complemento sem baixa, lote desconhecido no `INSERT`, custo da troca, baixa interna sem estorno próprio) | F3-B14, B20, B43, B51; `recalcular-saldos` "idêntico" em todo bloco que move estoque, inclusive o cancelamento e a devolução pelo ERP; tipos de estorno novos no seed |
| **Reprocessar não determinístico** (upcaster que lê o banco; forma editada depois da venda) | Upcaster puro com a regra da versão de origem (F3-B4); o `tipo_forma` de forma usada não muda (F3-B51) |
| **Código interno igual a uma etiqueta de balança** | O gerador fica fora do formato da etiqueta (F3-B21) |
| **Atalhos configuráveis** que não existem no caixa e são a base de todas as teclas novas | F3-B13 no começo do PR-19, com os critérios 28.4 |
| **Atualizador como porta de entrada** para executar código em todos os caixas | Feed fixo no build, só `https`, manifesto assinado com a chave no PC do dono, versão mínima permitida assinada, volta só por decisão local, revisão de segurança dedicada (F3-B32, D63) |
| **Velopack sem assinatura própria nem volta automática** | Spike com critérios de "segue / não segue" comprovados no Windows (F3-B8); o PR-22 não começa sem eles, e nenhuma release o espera (D268) |
| **R3 com funções novas e troca de instalador juntas** | A R3 sai pelo instalador atual; a passagem é uma versão própria, a seguinte à que estiver nas lojas, sem mudança de venda, caixa por caixa (F3-B33) |
| **Certificado Authenticode** demora e hoje só vem em token ou nuvem (o `.pfx` em segredo do `gerar-instalador.ps1` não serve mais) | F3-Q35: conferir o Smart App Control antes de comprar; assinar no PC do dono; o roadmap corrige "instalador assinado" |
| **Release do PDV sem o runner Windows** (D70) | OP-B3 (Wine) ou o PC Windows do dono; o `dotnet test` do PDV no Windows do dono antes da R3, R4 e R5; o que só o Windows cobre vai para o roteiro manual na Treino |
| **Primeira instalação Velopack em cada caixa** (duas cópias, mutex, atalho) | Roteiro de passagem do F3-B33, caixa por caixa; os dados em `%ProgramData%` não mudam; a mínima só sobe depois de todos migrados |
| **Balança** com protocolos variados e sem inventário | F3-Q1: etiqueta e peso digitado primeiro; a serial só com o modelo informado; D66 (arquivos do Nuvem3) |
| **Venda ERP sem nota em loja obrigada à NFC-e** (D67) | F3-Q38 com aviso fixo e o filtro "Documento fiscal: Sem documento" (F3-B58) |
| **Trava 7300001 com 8.000 eventos** compete com os outros caixas e o ERP | A trava pega o mais tarde possível (Padrões); medir no F3-B66 com vale, troca e comodato na massa antes de prometer "3–5 min" |
| **Medida de carga em máquina mais folgada que a produção** (o banco tem 512 MB na VPS) | Carga e criação dos índices num PostgreSQL 18 com o limite e a configuração do compose de produção; números de máquinas diferentes registrados sem comparar valores absolutos (F3-B66) |
| **Banco, arquivos e backup no mesmo disco da VPS**: perder o disco apaga o que só existe na nuvem (vale, venda e devolução do ERP, orçamento, conferência) | A cópia fora da VPS (BV-B5, D163) no ar, com uma restauração ensaiada a partir dela, **antes da R4** (F3-B53) e do uso da venda do ERP (PR-28); com ela em uso, avaliar um backup extra no meio do dia. O caixa que tem o vale no espelho ainda o aceita, e a nuvem abre `VALE_DESCONHECIDO` (F3-B41) |
| **Banco da nuvem restaurado de um backup** deixa o caixa com preço velho sem aviso | `db:pos-restauracao` nos roteiros de restauração e a marca atendida pelo caixa, antes da R4 (F3-B71) |
| **Linha adiada** (evento local pendente) sobrescrita pelo pull entre a R4 e a R6 | `alteracoes_adiadas` já no F3-B46 e no F3-B63; o F3-B68 só a usa |
| **Merge de dia implanta migração ou ressincronização com a loja aberta** (D119) | Merge depois das 17h nos PRs com migração, índice ou ressincronização; o comando da migração desce em lotes de 2 caixas (F3-B67) |
| **Servidor de homologação da Oracle** recuperado por ociosidade ou exposto | Tudo recriável por roteiro, sem dado que só exista nele; nenhum segredo de produção; Postgres sem porta pública; nada de runner do Actions (F3-Q36) |
| **Homologação da NFC-e (3F) esperar o fim das fases** | Com a ordem 2 → 3 → 4 → 5 → 3F, a preparação administrativa começa no início da Fase 5 (F3-Q37); o roadmap corrige o texto deste risco |
| **XSS nos templates** | Sanitização no servidor e escape (F3-B55); D63 |
| **Escopo grande** (74 blocos, muitos pequenos, sem contar o F3-B64, que não entra) | Ordem por valor e por dependência; só o PR-22 (B31..B33) continua condicional, fora do caminho das releases; o PR-18 entrega valor sem release do PDV |

---

## Decisões e documentos que este plano atualiza

- **Roadmap, Fase 3:**
  - Objetivo (critério PDV-2) e Entregas: tirar as **variações** (D43/D44, sem pergunta) e a **pré-venda** (F3-Q47); "Orçamentos e
    pré-vendas" vira "Orçamentos";
  - entrega de atualização: "instalador assinado" conforme a F3-Q35(b); o canal pela exceção do terminal (F3-Q34);
  - Definição de pronto: "critérios 10.10" passa a apontar a seção criada no F3-B19; o item da atualização conforme a F3-Q33 e a F3-Q34;
    o item do comodato conforme a F3-Q13;
  - Riscos: "Homologação da NFC-e" reescrito para a ordem 2 → 3 → 4 → 5 → 3F (F3-Q37); "Certificado Authenticode" conforme a F3-Q35;
  - §16 a partir da D72 (as respostas) e da D200 a D272 (a revisão dos PR-24 a PR-30);
  - Definição de pronto: o item da atualização dividido em dois (volta da migração, na R4; canal beta, pendente do PR-22); Fase 4: a
    despesa das baixas internas já gravadas.
- `docs/planos/decisoes-do-dono.md`: as escolhas da revisão (D200 a D272) e as respostas F3-Q1..F3-Q48 (e a D15, a D66, a D28 confirmada e o servidor da Oracle da D70).
- READMEs: o próximo número livre na hora do merge, conferido, com os Padrões desta fase.
- **SYNC:** 1.4 (rotas online), 8.5 (o orçamento depende da pessoa local), 9.6, 9.7 e 9.9, 9.16 e 9.17 (o restante da troca imediata como
  saldo do mesmo vale; o `vale.utilizado` só no resgate; a conferência no exemplo; o vale desconhecido), 9.18 a 9.20, 9.26, 10.1, 10.2,
  10.4 (estorno do comodato e da baixa interna, vale no cancelamento, troca × cancelamento), 11.2 (`VALE_CODIGO_DUPLICADO`), 13.4 (`CT` com
  DV e o código de conferência), 14.4 (rotas em `/sync/consultas/*` e a conferência na reserva), 16.2, 16.3, 17.3 a 17.6 (anúncio no fim da
  onda, `versoes_schema` nulo → v1, upcaster puro, auditoria desconhecida, versão mínima, volta da migração, ressincronização por migração),
  19.3, 20.4, 21.1, 21.3, 22.2, 22.5, 6.11 a 6.13 e a lista de alertas.
- **MD:** 1.5, 2.7, 3.5.4 e 3.5.6 com a tabela `movimentos_comodato`, 3.11.1 a 3.11.3, 3.13.1 e 3.13.2, 4.3, 4.4 (`vasilhame_termo`,
  `nascimento`, `cascos_emprestados_venda`, `vales_tentativas`, `vendas_orcamento_locais`), 4.5 (vale e comodato estimados), 6.2, 7.3, 7.7,
  7.8 e 7.12.
- **PDV:** 10.1, 10.4 (lacuna), 10.10 (criada), 10.12, 13.3, 14.3, 16.11, 16.14, 19.3, 21.2, 23.1, 23.2, 23.3 nº 4 (F3-B50A), 24.1 e 24.2, 28.2,
  31.2, 32.6, 35 e `CT`.
- **ERP:** 6, 7.2, 9.3.1, 9.6, 9.10, 10.2, 12.4, 13 (tipos de movimento), 15.1, 15.2/15.3 (comprovante com layout fixo), 15.4 e 16.
