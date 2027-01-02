# Decisões do dono

Fonte da verdade das respostas do dono (Fase 2: perguntas F2-Q1..F2-Q14 do `fase2-plano.md`; Central do PDV: PC-1..PC-13 do `pdv-central-plano.md`; e as decisões D do roadmap §16). Enquanto uma pergunta não tiver
resposta aqui, vale a RECOMENDAÇÃO do plano (configurável), registrada no README como "padrão até a confirmação do dono".

## Respondidas

Respostas do dono em 04/11/2026 (as demais seguem a recomendação do plano, "padrão até a confirmação do dono"):

- **F2-Q1 (D43) — RESPONDIDA (04/11/2026): complementos SIM, variações NÃO.** A Petiscaria 2 vende com adicionais
  escolhidos na hora (ex.: porção + cheddar/bacon; caipirinha escolhendo fruta e bebida). Logo:
  - **Complementos entram na Fase 2:** as tabelas de complementos no F2-B45 e o F2-B51 (cadastro de grupos/itens no ERP,
    com preço adicional e baixa de estoque; liga `produtos.complementos_habilitados`). A **venda com complementos no caixa
    vai para a Fase 3** (PDV-2), não para o backlog/Fase 8: registrar no roadmap.
  - **Variações continuam travadas** (opção (a) para variações): F2-B48–B50 vão para o backlog; `produtos.variacoes_habilitadas`
    = false. F2-Q2 (D44) segue a recomendação (recusar no caixa o EAN de variação).
- **F2-Q3 (D6) — RESPONDIDA: (b).** O CD TEM CNPJ próprio, e cada loja tem o seu CNPJ. O CD é cadastrado como loja do
  tipo "depósito" com o CNPJ dele; a NF-e de compra pode vir com o CNPJ do CD ou de qualquer loja, e o estoque de
  destino é escolhido entre os permitidos. Avisado ao dono: transferência física entre CNPJs diferentes exige NF-e de
  transferência, que o Genesis só emitirá na fase fiscal — até lá, o documento fiscal da transferência sai por fora
  (Nuvem3/contador) e o Genesis registra o movimento de estoque (F2-B22..B27 devem deixar um campo para a chave/número
  da NF-e de transferência emitida por fora, opcional).
- **F2-Q5 (D46) — RESPONDIDA: (c).** Saldo inicial pela exportação de saldos do Nuvem3 na virada; depois contagens
  ("vamos auditando") com a loja aberta.
- **F2-Q8 (D49) — RESPONDIDA: (a) + preço de custo maleável.** Entram todos (ICMS-ST, FCP-ST, IPI, frete, seguro,
  outras despesas) e os créditos não são descontados. ALÉM disso, o dono quer o **"Preço de custo" cadastrável à mão**
  (já existe `produtos.preco_custo`) e o **custo do produto por fornecedor** editável: em `produtos_fornecedores`,
  além do último custo (somente leitura, vindo da compra), um **custo do fornecedor editável** (F2-B13), com a opção de
  levar esse custo para o preço de custo do produto. A NF-e/recebimento atualiza custo médio e último custo; o preço de
  custo manual NÃO é sobrescrito sem confirmação (chave `estoque.compra_atualiza_preco_custo` = 'perguntar', opções
  'sempre' | 'perguntar' | 'nunca'). "Bem maleável": a margem/preço sugerido pode usar preço de custo, custo médio ou
  último custo (chave `produtos.custo_base_margem`, padrão 'preco_custo').
- Demais (F2-Q2, Q4, Q6, Q7, Q9–Q14): sem resposta explícita; vale a recomendação do plano.

## Contexto da implantação informado pelo dono (04/11/2026)

- Duas lojas no piloto: **Loja 1** e **Petiscaria 2**, cada uma com CNPJ próprio; CD com CNPJ próprio.
- PCs: Windows 10 numa loja e Windows 11 na outra; rede por cabo; impressora térmica USB (modelo a comprar).
- Usuários: o dono (Master); Loja 1: 3 atendentes (Atendente 1, 2 e 3); Petiscaria 2: 1 atendente ("Caixa
  Central"). Sem gerentes por enquanto.
- **Convivência com o Nuvem3 (D42) — RESPONDIDA (04/11/2026): Genesis no caixa + NFC-e no Nuvem3.** O Genesis é o caixa
  principal e o estoque oficial nas lojas reais (Loja 1 e Petiscaria 2, não a loja Treino); a NFC-e de cada venda continua
  sendo emitida no Nuvem3 até a Fase 3F (digitação dupla, decisão do dono, ciente). Atualizar D42 no roadmap e a seção 5 do
  docs/implantacao/roteiro-piloto.md. Ordem das fases mantida: 2 → 3 → 4 → 5 → 3F (fiscal por último).
- **Liberações (supervisor) — RESPONDIDA (04/11/2026):** por enquanto só o PIN do dono (Master), nas duas lojas; o dono criará
  depois, no ERP, um login de "Encarregado" para liberar. Avisado: com o padrão atual, todo PIX confirmado à mão pede o PIN do
  supervisor (chave `pdv.pix_manual_exige_supervisor` e permissão `pdv.pagamento.confirmar_pix_manual`).
  **Confirmado pelo dono (04/11/2026): cada PIX confirmado à mão pede o PIN dele** (mantém o padrão:
  `pdv.pix_manual_exige_supervisor = true` e os atendentes sem `pdv.pagamento.confirmar_pix_manual`). Ciente de que, sem ele
  na loja, a venda em PIX manual não fecha até o login de "Encarregado" existir.


## Central do PDV (engrenagem) — decisões do dono

- **PC-1 / D23 mantida (04/11/2026):** venda de caixa FECHADO só se cancela pelo ERP (Fase 3). Na Central do PDV, as vendas e os
  caixas antigos ficam só para consulta e reimpressão; o cancelamento no PDV continua só para a sessão de caixa aberta.
- **Cancelamento de venda de caixa fechado pelo ERP (04/11/2026):** o dono prefere ESPERAR a Fase 3 (não antecipar). Até lá,
  venda de caixa fechado não se cancela em lugar nenhum; o erro fica registrado e é corrigido na Fase 3.
- **PC-7 (04/11/2026):** sim — o operador vê o Painel de saúde e o Sobre, só leitura, sem PIN.
- **PC-8 (04/11/2026):** sim — criar o perfil de sistema "Encarregado" (Supervisor + vendas/caixas antigos + diagnóstico +
  pacote de suporte; sem histórico de uso e sem parâmetros). Ninguém recebe sozinho.
- **PC-9 (04/11/2026):** não — caixas antigos no PDV só como foram impressos; calculado/diferença só no ERP (O3 mantida).
- **PC-13 (04/11/2026):** bloqueio de tela por inatividade existe, desligado por padrão, configurável por caixa.
- PC-2, PC-11, PC-12: valem as recomendações (regras da loja só no ERP; não apagar histórico, telas até 90 dias; pacote de
  suporte em pendrive agora, envio pelo ERP depois).
- **Vendas e caixas antigos na Central (04/11/2026), no lugar dos "90 dias":** a aba Vendas abre só com as vendas do CAIXA
  ABERTO (no topo); um filtro escolhe um dos **10 últimos caixas fechados** deste terminal; mais antigos, só no ERP. A aba
  Caixas segue o mesmo limite (10 últimos fechamentos). O banco local continua guardando tudo (nada é apagado, PC-11).
- **Ajuste (04/11/2026):** o limite passa a ser **30 dias** (não 10 caixas): o filtro lista os caixas fechados deste terminal
  nos **últimos 30 dias** (pelo dia operacional do fechamento); mais antigos, só no ERP. Vale para Vendas e Caixas.

## Respostas de 05/11/2026

Todas as decisões abaixo saem de "padrão até a confirmação do dono" e passam a "Decidida (dono, 05/11/2026)" no roadmap §16.

- **D47 (tolerância da conferência do inventário):** confirmada — 1% do valor contado a custo no total e 5% por item, e
  **ajustável** por loja nas Configurações (`estoque.tolerancia_conferencia_total_pct` / `_item_pct`).
- **D48 (venda sem lote):** confirmada — baixa por FEFO (o que vence primeiro sai primeiro).
- **D55 (Tipos de Estoque):** confirmada — tipo novo nasce não vendável; só deixa de ser vendável com saldo zero. O dono
  acrescentou: **a loja nunca deve travar a venda por estoque negativo** (`pdv.bloqueia_venda_sem_estoque` = false é o
  padrão; a API nunca recusa venda do PDV por saldo negativo).
- **Importação dividida (planilha > 5.000 itens):** 4A — as partes já efetivadas ficam valendo e o aviso diz qual parte
  falhou (cada parte é um acerto estornável sozinho).
- **D56 (estorno de recebimento/NF-e que deixa saldo negativo):** A **com aviso** — bloqueado, salvo Master ou
  `estoque.permite_negativo_erp`; quando permitido, a tela mostra os produtos que ficarão negativos e pede confirmação, e a
  auditoria registra a confirmação.
- **D57 (lotes):** confirmada — o estoque do lote não muda depois de gravado; lote com saldo/movimento/acerto em rascunho só
  se inativa.
- **Estoquista:** pode cadastrar fornecedor **e pessoas** (cadastro completo): ganha `pessoas.criar_fornecedor` (cadastro
  rápido de fornecedor no recebimento, inclusive dar a categoria Fornecedor a uma pessoa existente) e `pessoas.criar`;
  não ganha editar, excluir nem importar pessoas. README da API › decisões 165 e 168.
- **Pergunta "preço geral / só desta loja" no recebimento:** escondida para quem não pode alterar preço.
- **D50 (assinatura do XML que não confere):** confirmada — avisa (`notas_entrada.assinatura_invalida = 'avisar'`).
- **XMLs reais de fornecedores:** o dono envia depois. Com o repositório público (D60), **não entram no repositório**:
  ficam em `apps/api/test/fixtures/nfe/reais/` só na máquina de quem testa (no `.gitignore`), e o teste com eles roda
  só localmente.
- **Encarregado:** **pode** cancelar venda paga com o caixa aberto (diferente do Supervisor).
- **Painel de saúde do PDV:** vermelho com o caixa sem internet e venda pendente há mais de **1 h** (confirmado).
- **2ª via do fechamento (Central › Caixas):** quem não vê o "calculado" precisa do PIN de quem vê (confirmado).
- **Histórico de uso (Central):** o filtro "Quem" inclui também quem **liberou** com o PIN.
- **Decisões antigas confirmadas em bloco:** D31 (abertura de caixa), D37 (PIX manual e maquininha), D40 (alertas críticos
  no Dashboard), D44 (produto com variações recusado no caixa), D45 (acesso ao CD como antes da virada).
- **Infra:** GitHub Pro assinado em 05/11/2026 (Actions voltou); o dono roda a Implantação.
- **PDV só no Windows (D58):** o dono pediu para focar só no Windows daqui para frente — o Linux era só para os testes,
  foi o que mais gastou minutos no Actions e nenhum computador dos PDVs usa Linux. O PDV na CI roda só no Windows (a
  formatação do C# num job leve no Linux), o `.deb` sai do CI e do release (só o `.exe`), e o Linux deixa de ser
  plataforma de distribuição (o código continua compilando e os testes rodam no Linux do desenvolvimento). README do
  PDV › decisão 80; CONTRIBUTING.md › CI.
- **Integração da API na CI só no PostgreSQL 18 (D59):** o dono mandou seguir a recomendação (05/11/2026). A suíte de
  integração roda só no job do PostgreSQL 18 (a versão da produção); o 16 fica no `pnpm test` local. CONTRIBUTING.md › CI.
- **Pedidos de economia (05/11/2026):** CI só no push da `main` (#27); a memória do projeto fica no repositório
  (`CLAUDE.md`, `docs/andamento.md`, este arquivo) para qualquer sessão do Claude Code continuar; o dono vai pôr US$ 10
  de orçamento no Actions.

## Repositório público (06/11/2026)

- **D60 — RESPONDIDA (06/11/2026): opção B.** Para o GitHub Actions deixar de cobrar minutos, o código vai para um
  **repositório público novo**, com uma única versão limpa (sem histórico), feita a partir da branch
  `infra/repositorio-publico` (bloco PUB-1); o repositório atual fica **privado, como arquivo**, sem reescrever o
  histórico. O relatório do Nuvem3 (a pasta de referências) saiu do repositório: o dono recebeu uma cópia em
  06/11/2026 e a guarda fora dele. Regra nova (`CLAUDE.md`): nada de dado real (cliente, funcionário, fornecedor, catálogo, planilha,
  XML de nota real), log de produção, IP ou credencial no repositório; os XMLs reais de fornecedores ficam só na
  máquina de quem testa. Ficam com o dono: criar o repositório novo, recadastrar os segredos, environments e variáveis,
  ligar a proteção da `main` (PR obrigatório com 0 aprovações, sem a revisão do `CODEOWNERS`: os PRs saem da conta do
  dono, e o GitHub não deixa o autor aprovar o próprio PR; o `CODEOWNERS` só pede a revisão), a regra de branch dos
  environments (`producao`: só `main`; `release-pdv`: `main` e tags `pdv-v*`, com o tag ruleset), apagar os logs antigos do Actions e endurecer o SSH da
  VPS (`infra/producao/README.md` › Proteger o SSH da VPS). Roadmap §16, D60.
  **Feito em 06/11/2026:** o repositório antigo virou `KhauanG/GenesisPDV-ERP-arquivo` (privado; como fica privado,
  os logs antigos do Actions não precisaram ser apagados) e o novo `KhauanG/GenesisPDV-ERP` (público) começou com a
  versão única `a66397f`. O dono configurou os environments, o ruleset da `main`, as permissões do Actions e o secret
  scanning, gerou a chave SSH nova da implantação e revogou a antiga; o PDV 0.10.0 e a `main` foram implantados pelo
  repositório novo. Sem certificado de assinatura do PDV (o dono nunca teve; padrão do README do PDV). A chave PIX
  `pix@icebeer.com.br` dos testes é só de teste (confirmado pelo dono). Falta: proteger o SSH da VPS.

## Transferência CD ⇄ loja — PR-6 (06/11/2026)

O dono concordou com todas as recomendações ("Concordei com tudo!", 06/11/2026). Todas já eram o padrão aplicado
nos blocos F2-B22..B26; nada muda no código, só deixam de ser "padrão até a confirmação do dono".

- **F2-Q10 (D51) — RESPONDIDA: (b).** A diferença recebida a menor que é perda volta ao CD (`TRANSF_RETORNO`) e
  sai de lá na hora como perda (acerto de Saída de origem `perda_transferencia`): o saldo do CD não muda e a perda
  fica registrada ao custo do envio. README da API › decisões 170 e 172.
- **F2-Q11 (D52) — RESPONDIDA: (a).** A sugestão de reposição arredonda para cima até o fardo ou a caixa fechada (a
  embalagem de compra de maior fator), sem passar do saldo do CD (`estoque.reposicao_arredonda_embalagem` = true,
  configurável). README da API › decisão 173.
- **D61 — RESPONDIDA: as recomendações.** (1) Trata a diferença quem tem a origem **ou** o destino entre os estoques
  permitidos, com `transferencias.receber`. (2) No modo de uma etapa, quem envia não precisa ter o destino: a chave é
  a autorização e o recebimento fica em nome de quem enviou. (3) O lote preso ao estoque de origem entra no lote de
  mesmo código e validade no destino (criado com os mesmos dados se não existir); com o mesmo código e outra validade
  no destino, o item é recusado. README da API › decisão 172.
- **D62 — RESPONDIDA: as recomendações.** (1) A Ice Beer usa a transferência em **duas etapas** (o CD envia e a
  loja confere e recebe; `estoque.transferencia_recebimento_automatico` fica desligada). (2) A sugestão de reposição
  exige o estoque da loja de destino entre os permitidos de quem pede, porque mostra o saldo, o mínimo e o máximo
  dela: quem monta as cargas no CD precisa ter liberados o CD e as lojas que abastece (Usuários › Estoques
  permitidos); criar e enviar à mão continua sem exigir o destino. (3) A "Divergência a tratar" aparece no estoque de
  **origem**, onde a diferença se trata. (4) O alerta de transferência parada sai depois de **3 dias**
  (`estoque.transferencia_alerta_dias`, configurável). README da API › decisões 173 e 174.

## PDV: guarda e consulta — PR-8 (10/11/2026)

- **F2-Q12 (D53) — vale a recomendação (sem resposta explícita do dono).** Pela regra acima ("Demais (F2-Q2, Q4, Q6,
  Q7, Q9–Q14): sem resposta explícita; vale a recomendação do plano"), o `F4` "Outras lojas" da pesquisa do caixa
  mostra a opção (a): só o estoque vendável das lojas reais e do CD, sem a loja Treino, liberado a qualquer operador,
  só quantidades e nunca o custo, desligável por `pdv.consulta_outras_lojas` (padrão Sim, por loja). Implementado no
  F2-B35 (README da API › decisão 182, do ERP › 70, do PDV › 82; roadmap §16, D53). Se o dono preferir (b) — também
  avaria e vasilhame vazio — ou (c) — só com permissão de supervisor —, muda a consulta da API e o diálogo do PDV.

## Catálogo operacional — PR-9 (10/11/2026)

- **F2-Q13 (D54) — vale a recomendação (sem resposta explícita do dono).** Pela regra acima ("Demais (F2-Q2, Q4, Q6,
  Q7, Q9–Q14): sem resposta explícita; vale a recomendação do plano"), a opção (a): a Ice Beer não contrata agora uma
  base externa de códigos de barras; o "Pesquisar EAN" do cadastro em massa procura só na base da empresa (o código já
  cadastrado vira "Atualização"). Implementado no F2-B39 (README da API › decisão 185, do ERP › 73; roadmap §16, D54).
  Se o dono preferir (b) — contratar um serviço como o Cosmos —, ele indica o serviço e quem contrata, e o F2-B47 sai
  do backlog para sugerir nome, NCM, marca e foto na mesma pesquisa.
- **F2-Q14 (D66) — vale a recomendação (sem resposta explícita do dono).** Pela regra acima ("Demais (F2-Q2, Q4, Q6,
  Q7, Q9–Q14): sem resposta explícita; vale a recomendação do plano"), a opção (b): até o dono mandar exportações reais
  do Nuvem3 com a coluna `UsaBalancaEtiquetadoraStr` preenchida e com o "grupo de itens" (combo), a importação mantém o
  mapeamento provisório da balança (Peso/Sim = pesado, Unidade = por unidade, Não = não usa; README da API › decisão
  104) e o combo pela coluna `composicao` (decisão 95), isolados num ponto só (`MAPEAMENTO_PROVISORIO_NUVEM3`).
  Implementado no F2-B40 (README da API › decisão 186; roadmap §16, D66). Se o dono mandar os arquivos — opção (a) —,
  fecha-se o mapeamento definitivo trocando só esse ponto.
- **D65 — RESPONDIDA (11/11/2026): (A) 100 linhas por gravação do cadastro em massa, tudo ou nada.** A ERP 8.3
  dizia 500; a revisão do F2-B39 mediu que cada linha da grade faz de 9 a ~50 idas ao banco com a trava de ordenação
  presa, e 500 linhas prenderiam os caixas e o ERP por 40 a 75 s na produção (100 ficam em 8 a 15 s). Opções
  apresentadas: (a) 100 linhas, tudo ou nada (recomendada, a escolhida); (b) voltar a 500, aceitando a espera; (c)
  gravar em partes de 100 sem o "tudo ou nada" da grade inteira. Catálogos grandes continuam pela importação de
  planilha. README da API › decisão 185; roadmap §16, D65.

## Segurança: revisão por PR e auditoria completa (10/11/2026)

- **D63 — RESPONDIDA: (A) sim, a partir do PR-9.** Antes de abrir cada PR, além da revisão por bloco do
  `genesis-bloco`, roda a revisão de segurança do PR inteiro (skill `security-review`, já disponível nas sessões). Os
  achados confirmados são corrigidos no próprio PR e citados no corpo dele. Roadmap §16, D63; CLAUDE.md › Regras de
  trabalho.
- **D64 — RESPONDIDA: (A) no fim da Fase 2.** Auditoria completa de segurança do sistema inteiro antes de levá-lo a
  todas as lojas: principal pelo plugin oficial `claude-security` (catálogo da Anthropic; o dono instala na hora) e,
  como segunda opinião, a skill `cloudflare/security-audit-skill`. Nada a instalar antes. Roadmap §16, D64;
  `docs/andamento.md` › Pendências.
  - **13/11/2026 (dono):** "Use o da cloudflare" — a auditoria do fim da Fase 2 roda com a skill
    `cloudflare/security-audit-skill` (o repositório público dela, lido por inteiro antes do uso), no perfil
    `standard`, com o método completo de 6 fases e o código só executado num sandbox isolado (sem rede, alvo somente
    leitura, limites de CPU, memória e tempo). Os resultados ficam fora do repositório (que é público) até as correções.
    O `claude-security` não foi instalado.
- **D69 — RESPONDIDA (14/11/2026): "1A e 2A".** A auditoria completa (D64) terminou com achados confirmados e
  pistas que dependem de checagens do dono; os detalhes ficam **fora do repositório** (público, D60) até as correções
  estarem em produção.
  - **(1A)** Um **PR-15 de segurança**, em blocos, cada um com a revisão completa (3 lentes), a tentativa de refutar
    cada achado e todos os checks: primeiro o achado mais grave e os médios, depois os leves. Merge só com a liberação
    do dono, como sempre; o texto do PR e dos commits descreve as proteções, não como explorar.
  - **(2A)** As pontas que a auditoria deixou em aberto (os itens sem decisão final e a parte não examinada) são
    verificadas no começo do PR-15, na área isolada de testes; os que se confirmarem são corrigidos no mesmo PR.
  - Opções que não foram escolhidas: (1B) só os graves e médios agora; (1C) dois PRs; (2B) uma segunda auditoria
    completa depois das correções; (2C) deixar para depois. Roadmap §16, D69.
- **Plugins sugeridos pelo dono (caveman, claude-mem, karpathy-guidelines):** não adotados, pela recomendação — o
  caveman encurta as respostas (o contrário do que o dono pede), a memória do projeto já é o `andamento.md` e este
  arquivo (versionados; as sessões na nuvem são descartáveis e o repositório é público) e as diretrizes de código já
  estão cobertas pelo processo de bloco.

## Documento da venda na fase fiscal (11/11/2026)

- **D67 — RESPONDIDA: as três situações ("As três opções são ótimas para se ter").** Vale para a fase fiscal (3F);
  nada muda antes dela.
  1. **Loja de regime dispensado da NFC-e** (no PR, o MEI: Res. SEFA 145/2015, art. 7º;
     `parametros_fiscais_uf.regime_dispensa_nfce`): o padrão é o comprovante "Não fiscal", com uma tecla no caixa
     para **emitir a NFC-e só para o cliente que pedir**. A opção só aparece em loja desse regime: em loja obrigada o
     ERP não deixa ligar.
  2. **Loja obrigada a emitir:** a NFC-e sai em **toda venda**, em segundo plano. O CPF na nota só entra quando o
     cliente pede (F5), e a impressão segue a forma mais curta que a UF permitir. **Não existe "venda sem nota"** em
     loja obrigada: o dono perguntou pela nota só a pedido também nessas lojas, e foi explicado que isso é omissão de
     receita (Lei 8.137/1990, art. 1º, V).
  3. **Cliente PJ:** NF-e modelo 55 a pedido (`nfe_solicitada`, especificação do PDV, Fase 6).
  - Para o dono, antes da fase fiscal: confirmar com o contador o regime de cada CNPJ da Ice Beer e se os produtos com
    ICMS-ST e PIS/COFINS monofásico estão sendo separados no DAS.
  - Roadmap §16, D67; especificação do PDV › 18.

## ST retido por loja: dado de custo (13/11/2026)

- **D68 — RESPONDIDA (13/11/2026): (A).** O dono respondeu "1A" à pergunta D68 em 13/11/2026, depois da abertura do
  PR-14: os valores em R$ do ST retido são dado de custo, só com `produtos.ver_custo`. A revisão do F2-B52 achou que o ST
  retido por loja (vICMSSubstituto, vBCSTRet e os demais valores em R$) aparecia no detalhe do produto, na auditoria e
  no Histórico de produtos para quem tem `produtos.ver` mas não `produtos.ver_custo`, e que com eles dá para chegar ao
  preço de compra (vICMSSubstituto ÷ alíquota própria; vBCSTRet ÷ (1 + MVA)). Opções: (A) tratá-los como custo, só com
  `produtos.ver_custo` (recomendada, a escolhida e implementada); (B) registrar que não são sensíveis e mostrá-los a todos que veem
  o produto. Efeito da (A): sem a permissão, os cinco valores em R$ (vBCSTRet, vICMSSubstituto, vICMSSTRet,
  vBCFCPSTRet, vFCPSTRet) saem vazios no ERP e na API, não são gravados nem apagados por esse usuário e somem da
  auditoria e do histórico dele; os percentuais (pST, pFCPSTRet) continuam visíveis. README da API › decisão 195; do
  ERP › 80; roadmap §16, D68.

## Fechamento da Fase 2 (13/11/2026)

- **Nenhuma resposta nova do dono neste fechamento** (F2-B53). O quadro das F2-Q1 a F2-Q14 com a situação de cada uma
  está no fim do roadmap §16: respondidas ou confirmadas pelo dono as F2-Q1 a F2-Q11 (D43, D44, D6, D45, D46 a D52);
  **valem as recomendações, sem resposta explícita**, a F2-Q12 (D53), a F2-Q13 (D54) e a F2-Q14 (D66). A **D68** (ST
  retido em R$ como custo) foi respondida pelo dono depois, no mesmo dia: (A) (seção acima).
- **Para o dono:** a execução real que fecha a Fase 2 na loja piloto (importação, carga do Nuvem3, contagens, NF-e
  reais, transferência, conferência e `db:recalcular-saldos`) está em `docs/implantacao/checklist-fechamento-fase2.md`;
  o resultado de cada passo é anotado lá e no `docs/andamento.md`, sem dado real.

## Operação sem o GitHub Actions (24/11/2026)

- **D70 — RESPONDIDA (24/11/2026):** "minha cota de Actions acabou, continue o projeto, usando sandbox para testes,
  para não precisarmos dos actions". A verificação local completa na sessão (OP-B1) passa a ser o portão no lugar da
  CI; os workflows ficam no repositório para quando a cota voltar. Plano: `docs/planos/operacao-sem-actions-plano.md`.
  - **D70-Q1 = (A) e D70-Q2 = (A) — RESPONDIDAS (24/11/2026), com autonomia:** "Eu autorizo você a fazer as duas
    coisas de forma autonoma, usar o VPS para os comandos de terminal e tambem tudo relacionado ao release no
    GitHub". Efeito:
    - **Implantação (D70-Q1):** pela VPS, com o `infra/producao/implantar-sem-actions.sh` (OP-B2). Como a sessão não
      alcança a VPS por SSH (a rede da sessão só sai por HTTPS), o dono instala **uma vez** o vigia da implantação
      (OP-B4): a VPS confere de tempos em tempos o repositório público e implanta o commit da `main` que a sessão
      marcar com uma tag `implantar/…`. A sessão passa a poder pedir a implantação de um commit **que já está na
      `main`** sem esperar o dono; o merge na `main` continua só com a liberação explícita do dono, PR a PR.
    - **Release do PDV (D70-Q2):** a sessão monta o instalador pelo Wine (OP-B3), confere e cria o GitHub Release
      `pdv-vX.Y.Z` (tag na `main`) com o `.exe` e o `.exe.sha256`, e pede a publicação na página de download pelo
      vigia. A atualização dos caixas nas lojas continua com o dono, um caixa de cada vez.
- **D71 = (A) — RESPONDIDA (25/11/2026):** "Sobre o D71, faça o que você recomenda". A sessão desliga o workflow
  "PDV release" pela API na hora do primeiro release sem o Actions e avisa o dono. Pergunta original: **desligar o workflow "PDV release" enquanto durar a D70?** A tag `pdv-vX.Y.Z` criada
  pela sessão (OP-B3, `publicar-release.sh`) é um push de tag e dispara o `pdv-release.yml` (`on: push: tags`).
  ★(A) **recomendada**: a sessão desliga só esse workflow pela API do GitHub (reversível: "Enable workflow" na aba
  Actions, ou a sessão religa quando a cota voltar) na hora do primeiro release sem o Actions, e avisa. (B) manter
  ligado e criar a tag mesmo assim (`--aceitar-disparo`): uma execução fica na fila ou falha sem cota, e se rodar
  pode tentar publicar no mesmo release. Padrão até a resposta: o `publicar-release.sh` recusa enquanto o workflow
  estiver ligado (README do PDV › decisão 93); nenhum release está previsto antes do PDV 0.14.0 (Fase 3).
  - **D70-Q3 — SEM RESPOSTA (24/11/2026; levantada na revisão do OP-B3): vale a recomendação (A), padrão até a
    confirmação do dono.** Quando a sessão cria a tag `pdv-vX.Y.Z` para o release (`publicar-release.sh`), o GitHub
    dispara sozinho o workflow "PDV release" (`pdv-release.yml`, que roda em todo push de tag `pdv-v*`; a tag criada
    com o login de uma pessoa conta como push). Sem cota, cada release deixa uma execução falhada no histórico público
    do Actions; com cota, o Windows monta outro instalador ao mesmo tempo, e o job do release dele falha ("já tem
    arquivos") ou, se o da sessão parou no meio, sobe os binários dele no rascunho. O que fazer?
    - **(A) recomendada:** desligar o workflow "PDV release" no GitHub enquanto durar a D70 (o arquivo continua no
      repositório, só fica "desabilitado"; um comando o liga de novo quando a cota voltar, junto com a volta do release
      pelo Windows). Desligado, a tag não dispara nada. Até a resposta, o `publicar-release.sh` confere o estado do
      workflow (só leitura) e **recusa** criar a tag com ele ligado; `--aceitar-disparo` cria assim mesmo, com o aviso.
      Com a resposta (A), a sessão o desliga uma vez (comando no README do PDV › decisão 93).
    - (B) aceitar a execução disparada como esperada: o script só avisa, e cada release deixa uma execução vermelha do
      "PDV release" no histórico público.
    - (C) cancelar pela API a execução disparada logo depois de criar a tag: ela fica no histórico como cancelada e,
      com cota, pode já ter começado.
  - **Servidor da Oracle oferecido pelo dono (24/11/2026; ARM Ampere, 2 CPU, 12 GB):** não usado agora, pela
    recomendação: a sessão já roda todos os testes de Linux; ele é ARM (as imagens da produção x86 não sairiam dele
    sem montagem cruzada) e não roda os testes que só o Windows cobre; dar acesso a ele exigiria uma credencial nova
    na sessão. Fica como opção para um ambiente de homologação na Fase 3.
- **D119 = (A) — RESPONDIDA (25/11/2026):** "Opção A (recomendada)". A rede da sessão recusa escrita no caminho
  `git/refs` da API do GitHub (HTTP 403 do proxy da sessão; criar e juntar PR continua funcionando), então a sessão
  não cria a tag `implantar/…` do OP-B4. Decisão: o vigia passa a implantar **sozinho cada commit novo da `main`**
  (cada merge que o dono libera vale também como "pode implantar"), **uma vez por commit**, **fora das 17h à
  meia-noite** (horário de Brasília; o merge nesse horário é implantado depois da meia-noite), e publica na página de
  download o PDV do release mais novo quando ele for diferente do que a página serve. A tag continua valendo como
  pedido manual do dono (forçar ou voltar uma versão). Bloco OP-B7.
- **D120 — release do PDV sem a sessão escrever no GitHub (25/11/2026, "Faça o que você recomendar"):** pela mesma
  recusa da rede da sessão, o `publicar-release.sh` não cria o release daqui. Recomendação seguida: a sessão gera e
  confere o instalador (OP-B3) e manda os dois arquivos (`.exe` e `.exe.sha256`) ao dono; o dono cria o release
  `pdv-vX.Y.Z` pelo site do GitHub (Releases › Draft a new release, tag nova na `main`) com o passo a passo da sessão,
  e, antes, desliga o workflow "PDV release" pela aba Actions (a D71, feita pelo dono porque a sessão também não
  consegue). O vigia publica o release na página de download (D119). Bloco OP-B8.

- **D121 — o vigia aplica sozinho até as mudanças do próprio agendamento (25/11/2026, "1A"):** o dono perguntou se,
  liberando o SSH, a sessão deixaria tudo automático, inclusive o comando de reinstalar o vigia. Não dá: a rede da
  sessão só sai pela web (a porta 22 está fechada), não há onde guardar uma chave SSH com segurança (e a chave nunca
  vem pelo chat) e o conector da Hostinger não roda comandos. Decisão (A), a recomendada: o dono reinstala o vigia uma
  única vez, depois do merge do PR-16b, e o vigia passa a se atualizar por inteiro a cada implantação "ok" (o
  programa, que já se atualizava, e também a unidade e o timer do systemd e o resto da instalação, conferidos antes de
  trocar), para o dono não precisar mais rodar comando na VPS por causa do vigia. Bloco OP-B9. Sem SSH para a sessão.

## Fase 3 — perguntas F3-Q1 a F3-Q48 (25/11/2026)

- **RESPONDIDAS (25/11/2026):** "Sobre as perguntas, faça tudo pelo que você recomendou." Todas seguem a recomendação
  (★) do `docs/planos/fase3-plano.md` › Perguntas ao dono; o texto completo de cada uma (opções e o efeito na loja) está
  lá. Numeração: **D72 a D118**, na ordem das perguntas; a F3-Q27 fecha a **D15** (já aberta). A **D66** (arquivos
  reais do Nuvem3) continua aberta, com a recomendação dela valendo (citada na F3-Q1).

- **D72 (F3-Q1) = (B)** — A loja usa balança? Qual modelo?
  - Fazer já a etiqueta de balança (código que começa com 2, impresso pela balança do açougue/petiscaria) e o peso digitado com permissão, e deixar a balança ligada no caixa para quando o dono disser o modelo.
  - **Balança serial: substituída pela D129 (30/11/2026)** — o F3-B22 entra com o protocolo Toledo como padrão e as variantes, desligado por padrão (ver "Balança serial no caixa — PR-20").
- **D73 (F3-Q2) = (A)** — No Nuvem3, o preço de atacado vale por quantidade, por escolha do operador ("Tipo de preço", F8) ou pelos dois? (PDV 35, item 3)
  - Os dois, como na especificação: o atacado por quantidade (já existe) continua, e o F8 troca a venda inteira para atacado com `pdv.venda.tipo_preco_atacado` ou liberação.
- **D74 (F3-Q3) = (A)** — O preço parcelado (preço maior quando o cliente parcela no cartão) é usado?
  - Fazer como na especificação; produto sem "Preço parcelado" cadastrado não muda nada.
- **D75 (F3-Q4) = (A)** — Complemento repetido (2× o mesmo molho)
  - Cada opção 0 ou 1 vez por unidade do item; o "máximo" do grupo conta opções.
- **D76 (F3-Q5) = (A)** — Lote digitado que não está na lista do caixa
  - A nuvem procura o lote pelo código no produto, só entre os lotes com `estoque_id` nulo ou igual ao estoque da venda (regra da MD 3.6.9); achou, baixa esse lote; não achou, baixa pelo FEFO e guarda o texto do lote no item.
- **D77 (F3-Q6) = (B)** — A loja usa "Serviço avulso" (`Ctrl+S`: um item de serviço com descrição e preço digitados)?
  - Não agora: as lojas são obrigadas à NFC-e (D1); fica no backlog.
- **D78 (F3-Q7) = (A)** — Quais tipos de promoção primeiro?
  - "Leve 3 pague 2", % no item (com faixas por quantidade), preço fixo em horário (happy hour) e % por forma de pagamento (ex.: PIX à vista). O combo promocional depois.
- **D79 (F3-Q8) = (A)** — Duas promoções no mesmo item ("acumulativa")? O item da venda só guarda uma.
  - Uma promoção por item: vale a de maior desconto (a regra da PDV 11.4 sem `acumulativa`); a marca "acumulativa" fica guardada para depois.
- **D80 (F3-Q9) = (A)** — Desconto por forma de pagamento com pagamento misto (parte PIX, parte dinheiro)
  - Só quando a venda inteira é paga nas formas da promoção; ao lançar a forma, o caixa oferece "pagar tudo no PIX com 5%".
- **D81 (F3-Q10) = (A)** — **Confirmação da D28** ("não há vendedor nem comissão no balcão").
  - Mantém a D28: o recurso do vendedor fica pronto e **desligado** (`pdv.forca_escolha_vendedor` = Não; o F7 existe; a comissão só é calculada para quem tiver %); trocar o vendedor de venda já finalizada pelo ERP fica para a Fase 5, com o relatório de comissão.
- **D82 (F3-Q11) = (A)** — Cadastro rápido de cliente no caixa: CPF obrigatório?
  - Obrigatório para pessoa física: evita cliente duplicado e permite juntar automaticamente com o cadastro da nuvem (sem CPF, o operador usa só "nome na nota").
- **D83 (F3-Q12) = (A)** — O cliente criado no caixa tem o CPF de um cliente que já existe
  - A nuvem junta automaticamente (mantém o cadastro da nuvem, preenche só o que estava vazio e guarda o apelido); sem tela de mescla manual no ERP por ora.
- **D84 (F3-Q13) = (B)** — A Ice Beer **empresta cascos em comodato** a clientes identificados (PDV 35, item 4)? Se sim, quem pode emprestar e com que limite?
  - Empresta (ou pode vir a emprestar): o recurso fica pronto, desligado em `pdv.vasilhame_comodato` até o dono ligar; com permissão nova `pdv.vasilhame.comodato` e limite por cliente (`pdv.vasilhame_comodato_max_por_cliente`, ex.: 6 cascos); acima, o supervisor libera.
- **D85 (F3-Q14) = (A)** — Venda com cascos emprestados é cancelada: os cascos voltam?
  - Sim: o cancelamento devolve o empréstimo (os vazios voltam ao estoque e saem do saldo do cliente), como a D29 faz com os cascos trazidos; o caixa orienta recolher os cascos. **Precisado pela D200:** o casco volta ao tipo de estoque de onde saiu (o padrão), não aos vazios.
- **D86 (F3-Q15) = (A)** — O cliente devolve cascos que comprou e leva crédito em vale?
  - Sim, pelo preço atual do casco, com o mesmo teto e liberação da D38 (R$ 50,00 por operação sem supervisor).
- **D87 (F3-Q16) = (A)** — Prazo da troca e validade do vale
  - 30 dias para trocar (`pdv.dias_validade_cupom_troca`) e vale válido por 90 dias (`pdv.vale_compra_validade_dias`), os padrões atuais.
- **D88 (F3-Q17) = (A)** — Vale vencido com saldo
  - O saldo continua registrado e aparece no extrato; o caixa recusa o vale vencido, e o supervisor pode liberar (`pdv.troca.fora_prazo`); a nuvem não zera nada sozinha. **Precisado pela D224:** quem libera é o Encarregado, o Gerente ou o Administrador; o perfil Supervisor de caixa não tem `pdv.troca.fora_prazo`.
- **D89 (F3-Q18) = (A)** — O caixa pode aceitar vale sem internet?
  - Sim (`pdv.vale_exige_online` = Não): aceita o vale que o caixa conhece; se o mesmo vale for usado em dois caixas sem internet, o saldo fica negativo e o alerta aparece no Dashboard.
- **D90 (F3-Q19) = (A)** — Quais vales ficam guardados em cada caixa?
  - Os ativos e os que mudaram nos últimos 90 dias; o caixa apaga sozinho os que saíram da janela (vencidos ou zerados há mais de 90 dias); online, o caixa consulta qualquer vale.
- **D91 (F3-Q20) = (A)** — Devolução em dinheiro na troca (e o resgate do vale em dinheiro)
  - Só com `pdv.troca.devolver_dinheiro`, que nos perfis de sistema fica com o Administrador (o dono) e o Encarregado (PC-8); o operador pede a liberação, e hoje quem libera é o dono com o PIN.
- **D92 (F3-Q21) = (A)** — Troca sem a venda de origem (cliente sem cupom, ou o caixa offline e a venda de outro caixa)
  - Só com o supervisor (`pdv.troca.fora_prazo`), pelo preço de venda atual como teto, e só como vale (sem dinheiro); a mercadoria volta ao estoque pelo custo médio atual. **Precisado pela D224:** quem libera é o Encarregado, o Gerente ou o Administrador; o perfil Supervisor de caixa não tem `pdv.troca.fora_prazo`.
- **D93 (F3-Q22) = (A)** — Para onde vai o produto devolvido?
  - O operador escolhe "volta ao estoque" ou "avaria" (padrão "volta ao estoque"); drink ou porção feitos na loja (ficha técnica) nunca voltam ao estoque.
- **D94 (F3-Q23) = (A)** — Troca de uma venda feita em outra loja?
  - Sim, com internet (busca da venda na empresa toda, com os limites de privacidade do F3-B45); a mercadoria entra no estoque da loja que recebeu a troca.
- **D95 (F3-Q24) = (A)** — Cupom de troca (comprovante sem preços para o cliente trocar depois)
  - Só a pedido (Ctrl+Shift+T logo após a venda ou pela Gestão de vendas), com `pdv.imprime_cupom_troca` = Não.
- **D96 (F3-Q25) = (A)** — O código do vale (`VC` + loja + caixa + sequência + 1 dígito) é **previsível**: quem tem o vale ...80 pode tentar o ...81 de outro cliente, e sem internet o caixa aceita qualquer vale que conheça. Proteger?
  - Um código de conferência de 4 dígitos aleatórios impresso no vale (guardado só como resumo criptográfico); no uso, o leitor lê o código e o operador digita os 4 dígitos (chave `pdv.vale_exige_conferencia`, padrão Sim).
- **D97 (F3-Q26) = (A)** — Operações de vale **fora** da troca, no caixa (SYNC 9.17): emitir um vale avulso (ex.: crédito por reclamação), devolver o saldo do vale em dinheiro e cancelar um vale emitido errado na mesma sessão. A loja usa?
  - Sim, as três: o contrato na nuvem já sai no F3-B41; as permissões já existem (`pdv.vale.emitir`, `pdv.troca.devolver_dinheiro`, `pdv.troca.realizar`).
- **D15 (F3-Q27) = (A)** — O que fazem "Limite de Valor de Vendas PDV" e "Limite Venda em Aberto" (PDV 35, item 1)?
  - Como na especificação: venda acima do valor pede o supervisor ao concluir; o "em aberto" é o máximo de vendas suspensas por caixa. Vazio = sem limite; 0 no "em aberto" = não deixa suspender. Sugestão para a Ice Beer: valor vazio e 3 suspensas.
- **D98 (F3-Q28) = (A)** — Fechar o caixa com venda suspensa
  - Bloqueia e lista as suspensas para retomar ou cancelar (PDV 21.2).
- **D99 (F3-Q29) = (A)** — Preço da venda suspensa ao recuperar
  - Fica como estava (o que o cliente viu), como na venda recuperada depois de uma queda.
- **D100 (F3-Q30) = (A)** — Tabela de preços no caixa
  - Na tela e impressa na impressora do caixa, só a lista filtrada, com confirmação acima de 200 linhas.
- **D101 (F3-Q31) = (A)** — Foto do produto no caixa
  - Ligar `pdv.exibe_foto_produto` na Ice Beer, no painel do item e na consulta, só para produto com foto.
- **D102 (F3-Q32) = (A, se usam)** — Avaria e consumo interno são registrados no caixa hoje (no Nuvem3)? (ERP 23.2, questão 20)
  - Sim: as formas "Avarias" e "Baixas de utilização em loja" são ativadas, com liberação do supervisor e motivo; a baixa sai do estoque e não conta como venda.
- **D103 (F3-Q33) = (A)** — Como atualizar os caixas?
  - Velopack por usuário do Windows. A R3 (0.14.0, com as funções novas) sai ainda pelo instalador atual; depois, uma versão **sem nenhuma mudança de venda** (0.14.1) faz a passagem, com **uma** instalação manual em cada caixa, caixa por caixa; daí em diante as versões chegam sozinhas, sem senha de administrador, só com o caixa livre (no login ou depois do fechamento). **Revisto em 24/12/2026 (D268):** a passagem é a versão seguinte à que estiver nas lojas, não a 0.14.1; sem o roteiro do Velopack rodado até a R5, a pergunta volta ao dono. **Reconfirmada pelo dono em 29/12/2026 (D293): (A)**, com o roteiro rodado na Treino antes da R6.
- **D104 (F3-Q34) = (A)** — Canal "beta" (versão de teste antes de todos)
  - O canal da empresa (já existe) mais uma exceção por terminal no ERP: a Ice Beer é uma empresa só, então sem a exceção o "beta" atualizaria todos os caixas; o beta vai primeiro ao caixa da loja Treino.
- **D105 (F3-Q35) = ((a) = (A); (b) = conferir o Smart App Control antes)** — Assinatura das atualizações e do instalador
  - (a) uma chave de assinatura própria das atualizações, gerada e guardada no PC do dono (nunca na VPS nem na sessão); a parte pública vai dentro do PDV e o caixa recusa pacote sem a assinatura certa. (b) Certificado Authenticode: **o dono confere antes** se algum PC de caixa tem o "Controle Inteligente de Aplicativos" (Smart App Control) ligado; se tiver, (A) comprar um certificado OV e assinar no PC do dono; se não tiver, (C) não comprar por ora, e o roadmap troca "instalador assinado" por "atualização com assinatura própria; Authenticode quando houver Smart App Control". **Pendente (dono):** a conferência nos caixas.
- **D106 (F3-Q36) = (A)** — O servidor da Oracle (ARM Ampere, 2 CPU, 12 GB) que o dono ofereceu de novo ("quer testar por lá?"). A D70 já o deixou "como opção de homologação na Fase 3"; a pergunta agora é **como**.
  - Usar como **homologação**, operado por **roteiros que o dono cola no terminal do servidor** (como o OP-B2): um roteiro monta o ambiente (API, ERP e PostgreSQL 18 com dados inventados, TLS e um nome separado, ex.: `homolog.<domínio>`), outro busca o branch e roda os checks, a carga do F3-B66 e o teste de dois caixas do F3-B70 e imprime **só a tabela de resultado**, que o dono cola no chat. A sessão **nunca** recebe chave nem senha.
- **D107 (F3-Q37) = (B)** — A preparação administrativa da fase fiscal (credenciamento da NFC-e na SEFAZ-PR, CSC, certificado A1 de cada loja, conversa com o contador). O roadmap manda começar "durante a Fase 3", mas a ordem do dono põe a 3F depois das Fases 4 e 5.
  - Começar no início da Fase 5: o certificado A1 vale 1 ano e comprar agora desperdiça a validade; o credenciamento e o CSC levam poucas semanas. Agora, só a conversa com o contador sobre as dúvidas da PDV 35, itens 4 e 6, sem compromisso.
- **D108 (F3-Q38) = (A)** — Para que a venda feita no ERP vai servir antes da fase fiscal?
  - Venda a bares e clientes a prazo e lançar venda esquecida, **sem documento fiscal**, com o aviso fixo "Sem documento fiscal: emita a nota no Nuvem3 até a fase fiscal" e o filtro "Documento fiscal: Sem documento" da listagem (ERP 15.4.1).
- **D109 (F3-Q39) = (A)** — A venda do ERP pode deixar o estoque negativo?
  - Segue `vendas.valida_estoque` (padrão Não), como a D27 decidiu para o caixa ("a loja nunca trava a venda por falta de estoque"), com o alerta `ESTOQUE_NEGATIVO`.
- **D110 (F3-Q40) = (A)** — A venda do ERP aplica as promoções automáticas do caixa?
  - Não: preço da loja, quantidade, mix e atacado; promoção vira desconto manual.
- **D111 (F3-Q41) = (A)** — Antes do financeiro (Fase 4), o que a venda do ERP grava do pagamento?
  - Pagamentos e parcelas gravados, sem contas a receber; a Fase 4 gera as contas das vendas antigas.
- **D112 (F3-Q42) = (A)** — Cancelar pelo ERP uma venda do caixa cuja sessão **ainda está aberta**
  - Bloquear com "cancele no caixa": o dinheiro está na gaveta e o fechamento ficaria errado.
- **D113 (F3-Q43) = (A)** — Venda de **caixa já fechado** cancelada no ERP: como registrar a devolução ao cliente?
  - Escolher a forma (dinheiro do cofre, estorno no cartão ou PIX, ou vale), só registrada até a Fase 4; o vale vira vale de verdade quando os vales entrarem.
- **D114 (F3-Q44) = (A)** — Conferência do fechamento: tolerância e correção (PDV 35, item 7).
  - "Conferida" quando a diferença de cada forma está dentro de `pdv.tolerancia_diferenca_caixa`, senão "Divergente"; quem tem `fechamentos_caixa.conferir` pode refazer, com auditoria. **Atenção:** o padrão é R$ 0,00, e aí qualquer centavo deixa a sessão "Divergente"; se o dono preferir, informar outro valor (ex.: R$ 0,05).
- **D115 (F3-Q45) = (A)** — Devolução no ERP com "dinheiro" antes da Fase 4
  - Registrada como "devolvido em dinheiro" (informativo, sem saída de conta).
- **D116 (F3-Q46) = (A)** — Orçamentos: até onde ir?
  - Orçamento no ERP com impressão/PDF pelo navegador, importado no caixa (F9 ou "ORC" + código) e criado no caixa; sem e-mail e sem link público por ora (o texto se copia para o WhatsApp à mão).
- **D117 (F3-Q47) = (A)** — Pré-venda (o atendente monta a venda num computador e o caixa recebe pelo código)
  - Não agora (depende de um terminal "utilitário" na loja e de internet entre os terminais); sai do roadmap da Fase 3 e vai para o backlog.
- **D118 (F3-Q48) = (A)** — Orçamento criado **no caixa sem internet**: o número do orçamento (`ORC00321`) é dado pela nuvem só quando o caixa sobe o orçamento (SYNC 9.19), então a impressão feita offline sairia sem número.
  - "Salvar como orçamento" só com internet: o caixa sobe na hora e imprime com o número; offline, a tecla avisa "requer conexão".

## Caixa: atalhos, complementos e preços — PR-19 (30/11/2026)

Os blocos F3-B13..B18 acharam pontos que o plano e a especificação deixaram em aberto; o padrão recomendado foi aplicado e o
dono confirmou todos em 30/11/2026 ("Aplique A em todas as opções"), junto com a liberação do merge do PR-19. Nada muda no
código: só deixam de ser "padrão até a confirmação do dono" (roadmap §16).

- **D122 = (A)** — Atalhos que não se desligam: Concluir venda e Menu de funções ficam sempre ligados (o ERP trava o Switch,
  a API recusa, o caixa liga a linha desligada); só a tecla deles pode ser trocada. O ⚙ Central fica na barra mesmo com
  `configuracao_terminal` desabilitada. README do PDV › decisão 101.
- **D123 = (A)** — Preço digitado, `Ctrl+F6` e acréscimo no total: o operador sem `pdv.venda.alterar_preco` abre o `Ctrl+F6`
  e o supervisor libera cada alteração com PIN e motivo, na auditoria; as telas só com a onda da R3; o acréscimo maior ou
  igual ao valor dos itens é recusado. README do PDV › decisão 103.
- **D124 = (A)** — F8: alterna Varejo ↔ Atacado mostrando o total antes e depois; cada venda começa no Varejo; o Atacado pede
  `pdv.venda.tipo_preco_atacado` ou o supervisor, e a volta ao Varejo é livre. README do PDV › decisão 104.
- **D125 = (A)** — Gelada e parcelado: o `Alt+G` marca a linha inteira do item; as parcelas são escolhidas antes da
  maquininha; o parcelado vale só nos produtos com "Preço parcelado" e a venda volta sozinha ao preço anterior se o cliente
  desistir ou pagar à vista. README do PDV › decisão 105.

## Balança serial no caixa — PR-20 (30/11/2026)

- **D129 = balança serial com o protocolo Toledo como padrão e as variantes, desligada por padrão** — mensagem do dono
  (30/11/2026): "a loja não tem balança serial no caixa. Adicione ao PDV suporte a um modelo genérico padrão, bem
  conhecido, e às variantes dele". **Substitui a D72 (F3-Q1 = (B)) só na balança serial**: o F3-B22 entra no PR-20 e deixa
  de ser condicional; a etiqueta de balança e o peso digitado com permissão da D72 continuam como estão.
  - Protocolo padrão: **Toledo P03** (o da linha Prix, o mais comum no Brasil, que muitas balanças de outras marcas
    emulam). Variantes: **Filizola, Urano, Elgin DP e o ENQ genérico**, tratadas como variações de enquadramento e de
    comando de um leitor comum (todas pedem o peso com o ENQ).
  - A balança fica **desligada por padrão** (nenhum modelo configurado: a loja não tem balança no caixa); o caixa
    continua no peso digitado e na etiqueta. Quando houver balança, ela é escolhida na Central do PDV (aba 3) com o
    "Ler peso" para o teste.
  - Falha de comunicação cai no peso digitado (F3-B21), com a mesma permissão. Os critérios de balança da PDV 10.10
    (F3-B19) valem como escritos.
  - O "Pronto" do plano (item pesado com o modelo da loja) vira: os protocolos conferidos com a porta simulada e a
    `BalancaSimulada` nas telas, e o roteiro manual numerado para quando houver balança
    (`docs/implantacao/roteiro-balanca-serial.md`; não coberto na sessão). README do PDV › decisão 109.

## Caixa: lote, etiqueta e peso — PR-20 (01/12/2026)

O dono respondeu "1A, 2A, 3A" em 01/12/2026, junto com a liberação do merge do PR-20. As decisões D126..D128 eram o padrão
aplicado pelos blocos F3-B19..B21 nos pontos que o plano e a especificação deixaram em aberto; nada muda no código: só
deixam de ser "padrão até a confirmação do dono" (roadmap §16).

- **D126 = (A)** — As 15 regras da etiqueta de balança, do peso digitado e do lote da PDV 10.10 (a etiqueta tipo Valor
  pelo preço base, as recusas, o peso digitado com `pdv.venda.peso_manual` e a auditoria, a lista FEFO, o vencido pelo
  calendário do fuso da loja, a liberação do vencido e o lote pelo texto com o desempate). README do PDV › decisão 106.
- **D127 = (A)** — O lote no caixa e o `Alt+V`: os filtros com "Todos", o `Alt+V` na barra, o `lote_id` de outro estoque
  vira nulo, o lote achado pelo texto vai só ao movimento e os avisos de lote numa faixa que nunca bloqueia. README do PDV ›
  decisão 107; README da API › decisão 236.
- **D128 = (A)** — A etiqueta e o peso digitado: o peso antes dos outros diálogos, o `Ctrl+F6` recusado na etiqueta tipo
  Valor, a etiqueta com o multiplicador pendente recusada, o alerta de unidade uma vez por produto, o PLU no tamanho do
  código e o "Gerar código interno" fora da faixa da etiqueta. README do PDV › decisão 108; README da API › decisão 237;
  README do ERP › decisão 93.
- **D130 = (A)** — Lote vencido e a quantidade da linha (pergunta nova, da revisão de segurança do PR-20): a liberação do
  vencido vale para a linha inteira; aumentar a quantidade dela pelo `F3`, pela janela do item ou pelo `+` não pede outra
  liberação (o evento leva a quantidade final, o lote e quem liberou). Recusada a (B): pedir a liberação a cada aumento,
  como no peso digitado. README do PDV › decisão 107.

## Relatórios adiantados e o ERP sem "Em construção" (01/12/2026)

O dono pediu a estimativa de quando o ERP fica inteiro funcional, sem tela "Em construção", com ênfase nos relatórios. O
levantamento (20 telas no menu, o ritmo medido no git e as faixas de data) foi mandado em 01/12/2026, com as perguntas
abaixo; o dono respondeu "Tudo recomendado, 8A" (a 8 dele = a pergunta do crediário), junto com "1A" para começar o PR-21
e "A" para a correção do teste intermitente da CI (`c56f0dc`) ir junto com o PR-21.

- **D131 = (B)** — Adiantar relatórios: um PR "Relatórios do dia a dia" **logo depois do PR-21**, com os relatórios que
  dependem só de dados que já existem (Vendas geral sem o Tipo "Trocas", Produtos vendidos, Fechamento de caixa,
  Sangria/Reforço, Por forma de pagamento, Evolução, Produtos x Clientes e a Auditoria; Comissão e Produtos x Vendedor
  depois do F3-B28, conforme a D10). Muda a ordem 2 → 3 → 4 → 5 só nesses relatórios: o Financeiro geral continua depois
  da Fase 4, e o que só a Fase 3 grava (trocas, vales, venda no ERP) entra no relatório quando o bloco da Fase 3 chegar.
  Recusadas a (A), seguir a ordem, e a (C), um relatório por PR da Fase 3.
- **D132 = (A)** — A D10 ("quais relatórios do Nuvem3 são usados de verdade? falta algum?") é perguntada já, e não no
  fim da Fase 4: a resposta ordena e corta o PR "Relatórios do dia a dia" e a Fase 5.
- **D133 = (A)** — Recibos x Cupons (ERP 16.14) passa para a Fase 3F (sem a NFC-e não há cupom fiscal para comparar).
- **D134 = (A)** — Cadastros › Integrações sai do menu até a Fase 7 (a rota continua, sem o item no menu).
- **D135 = (A)** — Entram já, num PR enxuto: a tela de Auditoria (ERP 17.3; a API já existe), a aba Acessos dos
  Usuários (sessões ativas com "Encerrar sessão", últimos logins e terminais) e os textos desatualizados (o título
  "Em construção · Fase 1" do usuário ainda não gravado, a "NFC-e com a Fase 1D" das Vendas, as abas de Configurações e o
  TEF da Lojas, que é da Fase 6).
- **D136 = (A)** — A loja usa crediário/caderneta, crédito de funcionário ou boleto: a Fase 4 inclui o crediário na
  nuvem e no caixa (estimativa de cerca de 33 blocos). A D8 e a D9 continuam para o início da Fase 4.
- **D10 — respondida em 01/12/2026: "1A, 2B e D".**
  - **D10-1 = (A)** — O PR "Relatórios do dia a dia" leva, nesta ordem: Vendas geral, Produtos vendidos (com os
    descontos), Fechamento de caixa, Sangria/Reforço, Por forma de pagamento, Evolução (gráfico), Produtos x Clientes e
    Auditoria. Comissão e Produtos x Vendedor ficam fora até a loja usar vendedor (D28). Recusadas a (B), os 8 mais os dois
    de vendedor, e a (C), a lista do que ele abre no Nuvem3.
  - **D10-2 = (B) e (D)** — Faltavam a **Curva ABC** e a **DRE**. A Curva ABC entra como o 9º relatório do PR "Relatórios do
    dia a dia" (A, B e C por faturamento, por quantidade e por lucro bruto, com o custo já gravado em cada item vendido). A
    DRE é a D145. Não marcou o Inventário (C) nem Outro (E).
- **D145** — A DRE (resultado do mês) sai da Fase 8 e entra **depois da Fase 4**, junto do Financeiro geral: as despesas
  só existem no Genesis com o Contas a Pagar e o plano de contas da Fase 4, e uma DRE antes disso mostraria só o lucro
  bruto. As datas não mudam: os relatórios do dia a dia ficam por volta de 10/12/2026 e a DRE com o Financeiro geral por
  volta de 15/01/2027. (Avisada ao dono como "D137" no canal; o número foi corrigido para D145 porque as D137 a D144 já
  eram os padrões aplicados dos blocos do PR-21.)


## Caixa no balcão e a release R3 — PR-21 (02/12/2026)

O PR-21 (F3-B23..B30, KhauanG/GenesisPDV-ERP#22) foi aberto em 02/12/2026 com as escolhas em aberto de cada bloco no
padrão recomendado. O dono respondeu "1A, 2A" no canal e mandou, pelo cartão de aprovação, "Libero o merge do PR-21
(#22) e confirmo as escolhas D137 a D144": o merge foi feito em 02/12/2026 (`0380acb`), e as oito ficam **(A)**, como
estão no roadmap §16.

- **D137 = (A)** — Suspender e recuperar a venda: a recuperada passa a ser de quem a recupera; a suspensa com dinheiro ou
  vale lançado não muda de sessão de caixa e só se cancela; o caixa não fecha com suspensa. README do PDV › decisão 110.
- **D138 = (A)** — Limite de valor e painel do item: quem tem a permissão passa do limite sem PIN, com a auditoria; a
  liberação vale até o total liberado; "0" = sem limite; a foto e o estoque no painel pelas chaves do ERP. README do PDV
  › decisão 111.
- **D139 = (A)** — Logotipo no cupom: a variante `cupom_mono` em preto e branco, só no comprovante da venda; o logotipo
  enviado antes precisa ser enviado de novo pelo ERP (Lojas › Anexos). README do PDV › decisão 112.
- **D140 = (A)** — Consulta de preço e tabela de preços: a tabela mostra só o promocional vigente; o modo utilitário
  entra com as duas consultas. README do PDV › decisão 113.
- **D141 = (A)** — Crachá do supervisor: `U` + o código do usuário; só identifica, o PIN continua obrigatório; crachá
  perdido, troca-se o PIN. README do PDV › decisão 114.
- **D142 = (A)** — Vendedor e comissão: a nuvem aceita o vendedor inativo ou de outra loja (venda offline é fato
  consumado; o caixa confere a loja no F7), inclusive o ponto de confiança baixa da revisão de segurança do PR-21; a
  comissão é só prevista; tudo desligado, porque a loja não usa vendedor (D28, D81). README da API › decisão 241.
- **D143 = (A)** — F12 com o status da nuvem: a venda cancelada ou devolvida no ERP não se cancela de novo no caixa e a
  cancelada não se reimprime. README do PDV › decisão 116.
- **D144 = (A)** — Release R3: nenhuma chave muda de padrão; o release `pdv-v0.14.0` só depois do merge e do "ok" da
  implantação da API (D119, D120). README do PDV › decisão 117.


## Relatórios do dia a dia — PR-REL (02/12/2026)

As REL-Q1..Q5 foram mandadas ao dono em 02/12/2026 e ele respondeu no mesmo dia "1A 2A 3A 4A 5A": as respostas são as
**D146 a D150**, na ordem das perguntas, e confirmam o que os blocos já tinham feito pela recomendada.

- **D146 (decidida, 02/12/2026)** — REL-Q1 (A): nos relatórios por produto (Produtos vendidos, Produtos x Clientes e
  Curva ABC), o combo aparece pelos produtos de dentro dele (o que sai do estoque e tem custo), nunca como linha própria.
- **D147 (decidida, 02/12/2026)** — REL-Q2 (A): Produtos vendidos com uma tabela e a escolha "Visão" (Mais vendidos,
  Menos vendidos, Não vendidos, Todos).
- **D148 (decidida, 02/12/2026)** — REL-Q3 (A): Vendas geral com "Agrupado por" mostra uma linha por grupo com as somas
  e o botão "Ver vendas", que mostra as vendas daquele grupo na mesma tela.
- **D149 (decidida, 02/12/2026)** — REL-Q4 (A): no Sangria/Reforço, o fundo de troco da abertura conta como Reforço e a
  sangria do fechamento como Sangria, com a coluna "Tipo" e o filtro para separar.
- **D150 (decidida, 02/12/2026)** — REL-Q5 (A): o Produtos x Clientes traz só as vendas com cliente cadastrado. As escolhas que o plano deixou como padrão sem pergunta ficam
uma por bloco, a partir da **D151**, como "padrão aplicado, até a confirmação do dono" (o texto inteiro está no
`docs/roadmap.md` §16). O PR-REL (KhauanG/GenesisPDV-ERP#23) foi aberto em 03/12/2026 e o dono respondeu em 04/12/2026
"1A e 2A": libera o merge do PR #23 e confirma as escolhas D151 a D160, que ficam **(A)**, como estão no roadmap §16.

- **D151 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B1 (a base dos relatórios de venda): período pelo dia operacional, até 366
  dias, abrindo no mês corrente; lojas em multisseleção (vazio = todas as permitidas; a de treino fora por padrão); o
  caixa só com uma loja; só a venda finalizada conta; o lucro pelo custo gravado e só para quem tem "Vendas: ver lucro",
  também no Excel. README da API › decisão 243; README do ERP › decisão 98.
- **D152 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B2 (Vendas geral, ERP 16.15): o "Agrupado por" com o botão "Ver vendas"
  (a REL-Q3 na opção (A), respondida pelo dono (02/12/2026), D148); no agrupado por forma, a venda paga em duas formas entra
  nas duas com o valor de cada uma e as outras somas ficam "—"; a venda sem custo gravado fica fora do custo e do lucro
  (o lucro % e o markup % sobre as vendas com custo); "Sem cliente" e "Sem vendedor" como filtros; a venda cancelada
  aparece no Tipo "Canceladas" com a forma estornada. README da API › decisão 244; README do ERP › decisão 99.
- **D153 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B3 (Produtos vendidos, ERP 16.13): o combo pelos produtos de dentro
  dele (a REL-Q1 na opção (A), respondida pelo dono (02/12/2026), D146) e uma tabela com a escolha "Visão" (a REL-Q2 na
  (A) do dono (02/12/2026), D147); nos mais e nos menos vendidos o critério é o "Ordenado por" (a direção
  vem da visão) e o nome só vale em "Todos os vendidos"; os não vendidos são os produtos ativos sem os combos e as
  matérias-primas, paginados e pelo nome; "Considerar descontos" com Sim de padrão, e o "Não" pelo preço de tabela da
  regra (no combo, a parte rateada); o custo pelos itens, com o lucro e a margem só dos itens com custo; os totais são da
  lista inteira, sem a quantidade; o Excel leva sempre a lista completa. README da API › decisão 245; README do ERP ›
  decisão 100.
- **D154 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B4 (Fechamento de caixa, ERP 16.7): só as sessões com o fechamento do
  caixa, pelo dia operacional da sessão (a aberta e a fechada pela nuvem sem o fechamento ficam numa nota); a diferença
  sem o sinal na tela, com a cor (vermelho falta, azul sobra), e com o sinal no Excel; os totais com a soma das
  diferenças sem o sinal (na linha de totais), a soma das diferenças de cada forma e o saldo líquido (com o sinal); o
  fechamento cego: o valor calculado, as diferenças e o valor conferido só para quem tem "Fechamento de caixa: ver"
  (sem ela, aparecem o valor digitado e a situação da conferência); a coluna "Diferença entre formas" só quando as
  formas erram mais que o total; o link para abrir a sessão. README da API › decisão 246; README do ERP › decisão 101.
- **D155 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B5 (Sangria/Reforço, ERP 16.8): o fundo de troco da abertura conta como
  Reforço e a sangria do fechamento como Sangria, com a coluna "Tipo" dizendo qual é e os filtros Tipo e Subtipo para
  separar (a REL-Q4 na opção (A), respondida pelo dono (02/12/2026), D149); o estorno de venda e a devolução de troca ficam
  fora; a data é o dia operacional da sessão de caixa (a sangria do fechamento depois da meia-noite conta no dia em que
  o caixa abriu); os quadros somam as sangrias e os reforços não cancelados e, à parte, os cancelados, e o filtro
  Situação ("Somente cancelados") muda a lista, não os quadros; sem linha de totais (somar sangria com reforço não diz
  nada); a lista pela data e hora; o link para abrir o movimento (com o comprovante) só para quem vê as telas de
  Sangria e Reforço. README da API › decisão 247; README do ERP › decisão 102.
- **D156 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B6 (Vendas por forma de pagamento, ERP 16.16): o **gráfico** é um
  componente próprio, desenhado no ERP sem biblioteca nova (sai igual na impressão e não pesa para abrir), com as barras
  deitadas do maior para o menor e a tabela com os números sempre embaixo; entram só os pagamentos aprovados (o estornado
  da venda cancelada e a tentativa recusada ficam fora); a coluna **Vendas** conta as vendas distintas de cada forma (a
  venda paga em duas formas conta nas duas, e uma vez só no Total geral); a **taxa estimada** usa o percentual da
  maquininha gravado em cada pagamento na hora da venda (não o de hoje), arredondada pagamento a pagamento; a forma
  aparece com o **nome atual** (a renomeada depois aparece com o nome novo); sem paginação; o Excel sai sem a linha de
  Total geral (a planilha soma). README da API › decisão 248; README do ERP › decisão 103.
- **D157 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B7 (Evolução de vendas, ERP 16.10): o **gráfico de duas séries** é um
  componente próprio, como o de barras (sem biblioteca nova), em linhas por dia e por semana e em colunas lado a lado por
  mês e por hora; a tela abre no **mês atual** do ano passado × o atual, com a opção "Ano inteiro"; a **semana** é a
  semana ISO inteira (segunda a domingo): no ano inteiro, as do ano ISO (os primeiros dias de janeiro podem ficar na
  última semana do ano anterior e os últimos de dezembro na semana 1 do seguinte, então o total pode diferir do total do
  ano; a nota avisa), e com um mês escolhido entram todas as semanas que tocam o mês, inteiras, sem deixar nenhum dia do
  mês fora (a semana da virada do ano entra na ponta, como o Réveillon de 29 a 31/12/2025, da semana 1 de 2026; o total
  pode passar do total do mês, nunca ficar abaixo); o **29/02**, o dia 31 de um mês de 30 e a semana 53 do ano de 52 semanas aparecem como
  linha com "—" no ano em que não existem; **por hora**, a hora da venda no fuso de cada loja, a partir da hora de corte
  do dia operacional; a tabela mostra o período todo, mesmo sem venda; a **variação** fica "—" quando o Ano 1 não tem
  venda; sem paginação; o Excel sai sem a linha de totais. README da API › decisão 249; README do ERP › decisão 104.
- **D158 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B8 (Produtos x Clientes, ERP 16.11): só as vendas com **cliente
  cadastrado** (a REL-Q5 na opção (A), respondida pelo dono (02/12/2026), D150): a venda só com o CPF ou o nome digitado na
  nota fica fora; o cadastro rápido do caixa já mesclado aparece como o cliente em que foi mesclado; o combo pelos
  produtos de dentro dele, com o nome do combo ao lado (a REL-Q1 na recomendada, D146), e o filtro Produto com um combo
  traz os produtos vendidos por ele; uma linha por produto vendido, com o valor já com os descontos e acréscimos
  rateados da venda; a ordem pelo nome do cliente e, dentro dele, a venda mais recente primeiro; os cards com quantos
  clientes, quantas vendas e o valor total, e a linha de totais só com o valor (sem somar quantidades de unidades
  diferentes); o **CPF/CNPJ do cliente não aparece** na tela nem no Excel (só o código e o nome); o filtro de Caixa (só
  com uma loja) como nos outros relatórios; o número da venda é o link "Visualizar venda" (só para quem vê as vendas).
  README da API › decisão 250; README do ERP › decisão 105.
- **D159 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B9 (tela de Auditoria, ERP 17.3): a tela abre no dia de hoje já
  gerada; o período vai até **92 dias** (um trimestre); com o Registro e a Entidade escolhidos, o período não vale (o
  histórico inteiro do registro, como o Histórico do formulário); o Registro aceita o id ou o **código** do produto, da
  pessoa e do usuário, ou o **número da venda** como o caixa mostra (L01-C02-000123, que já traz a loja: não pede a loja),
  em Vendas ou em Venda (caixa), com a trilha inteira (as linhas do ERP e as do caixa);
  o detalhe abre numa gaveta com o antes × depois lado a lado e os campos alterados, incluídos e removidos destacados
  (por padrão só os que mudaram, com a opção de mostrar os iguais), e o IP, o navegador e os ids técnicos só nela; o
  Excel sai com as mesmas linhas e textos da tela, com a Loja e o IP, **sem o antes e o depois**; a Loja aparece também
  na tela; o filtro Usuário só para quem vê os usuários; os nomes da ação, da origem e da entidade são os mesmos na tela
  e no Excel; a Auditoria continua só do Administrador por padrão (o Gerente não ganha `auditoria.ver`); o Histórico de
  cada formulário ganhou o link "Abrir na Auditoria" (só com a permissão). README da API › decisão 251; README do ERP ›
  decisão 106.
- **D160 = (A)** (confirmada pelo dono, 04/12/2026) — Escolhas do REL-B10 (Curva ABC, ERP 16.17, nova; D10-2): uma **permissão própria**
  "Relatório: Curva ABC", que o Administrador e o Gerente ganham sozinhos na implantação (nos cargos personalizados, o
  dono liga quando quiser; ela é só do ERP e não vai para o caixa); os cortes de padrão **80% / 95%** (A, B, C),
  ajustáveis na tela; o produto que passa do corte fica na classe de cima, o primeiro é sempre A e o **empate vai pelo
  código**; o faturamento com os descontos e acréscimos rateados; o combo pelos produtos de dentro dele (a REL-Q1 na
  recomendada, D146); na **quantidade**, uma curva para cada unidade (UN com UN, KG com KG), e os cards e o gráfico só
  contam os produtos; o **lucro** só para quem tem "Vendas: ver lucro", com o produto de lucro zero ou negativo em C e
  fora do 100% e a nota avisando dos produtos de custo zero; as três classes de cada produto lado a lado (por
  faturamento, por quantidade e por lucro); o gráfico de barras com o % do critério em cada classe; acima de 20.000
  produtos vendidos, o relatório pede para refinar os filtros. README da API › decisão 252; README do ERP › decisão 107.

## Banco e arquivos na VPS — saída do Cloud SQL (23/12/2026)

O Cloud SQL (instância de teste grátis) foi suspenso por volta de 03/12/2026 e a API ficou fora do ar. Pelo canal
"status-genesis", em 23/12/2026, o dono perguntou "O A, cabe na nossa vps?", respondeu "Vamos de A" e perguntou "Sera um
container novo pra isso? Ou não precisa? Para separar do restante dos projetos que rodam la". Plano:
`docs/planos/banco-na-vps-plano.md` (BV-B1..BV-B7). Às quatro perguntas (BV-Q1..Q4, com a (A) recomendada em todas), o dono
respondeu no mesmo canal, em 23/12/2026: "Se isso for o recomendado, tem meu OK" — as quatro ficam **(A)**. Isso não
libera o merge nem o comando da mudança na VPS, que serão pedidos à parte.

- **D161 = (A)** (decidida pelo dono, 23/12/2026) — Sair do Cloud SQL suspenso e levar o banco do Genesis para a VPS da
  Hostinger, num **container próprio** (PostgreSQL 18, separado dos outros projetos da VPS, com volume e limite de
  memória próprios e sem porta aberta na internet), restaurando as cópias diárias de 03/12/2026, sem custo novo. O
  backup passa a ser nosso. Nada pago é ativado no Google Cloud e a instância e o bucket não são alterados nem apagados.
- **D162 = (A)** (decidida pelo dono, 23/12/2026; BV-Q1) — Fotos, XMLs e exportações também na VPS (RustFS, um segundo container separado), com a cópia do que
  está no Google se ele ainda deixar ler.
- **D163 = (A)** (decidida pelo dono, 23/12/2026; BV-Q2) — Cópia diária do banco fora da VPS: Backblaze B2 (grátis até 10 GB, S3 compatível; o dono cria a
  conta e grava a chave direto na VPS). Entra no PR seguinte (BV-B5); até lá, o backup vai para a própria VPS.
- **D164 = (A)** (decidida pelo dono, 23/12/2026; BV-Q3) — O código entra no PR-REL ([#23](https://github.com/KhauanG/GenesisPDV-ERP/pull/23)), o mesmo
  branch; o merge passa a pedir um novo "ok".
- **D165 = (A)** (decidida pelo dono, 23/12/2026; BV-Q4) — O teto de memória do Genesis na VPS passa de 2,5 GB para ~3,1 GB (3136 MiB: o banco 512 MB e o
  armazenamento 256 MB; sai o proxy de 192 MB), com um swap de 2 GB na VPS. (A VPS de produção já tem 8 GB de swap,
  conferido pelo dono em dezembro de 2026: nada a criar, só conferir com `free -h`; README de `infra/producao` ›
  Banco e arquivos na VPS.)

## Aval amplo do dono e a cópia fora da VPS — BV-B5 (24/12/2026)

Em 24/12/2026 o dono disse que todas as dúvidas vão na opção recomendada e que aprova tudo (D180). As escolhas do
BV-B5 (`docs/planos/banco-na-vps-plano.md` › BV-B5; o Backblaze B2 é a D163) não viraram pergunta: são as D181..D189, D273 e D274,
aplicadas pela recomendação, e o dono pode mudar qualquer uma. As D166..D179 estão reservadas para outro branch.

- **D180** (decidida pelo dono, 24/12/2026) — Aval amplo do dono, 24/12/2026: as dúvidas seguem a recomendação; a
  sessão envia os branches, abre os PRs seguintes e faz o merge de cada um depois da verificação local completa verde
  e da revisão de segurança D63.
- **D181 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — O que vai para a cópia fora
  da VPS: os bancos do dia com o manifesto e os arquivos das empresas (fotos, XMLs de fornecedor, planilhas), só os
  novos a cada dia; ficam fora os relatórios exportados (vencem em 7 dias e se refazem) e os segredos da VPS
  (continuam no cofre do dono). (B) só os bancos: as fotos e os XMLs se perderiam com a VPS.
- **D182 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — Quando a cópia sai: todo dia,
  logo depois do backup das 04:30; se falhar, tenta de novo a cada hora, sem começar das 17h à meia-noite; os dias
  atrasados que ainda estão na VPS (14) vão na próxima. (B) uma vez por semana: perderia até 7 dias.
- **D183 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — Quanto tempo a cópia fica lá
  fora: 30 dias de cópias diárias e 12 meses de cópias mensais (a primeira de cada mês), apagadas pelas regras do
  próprio Backblaze, com mais 30 dias ocultas antes de sumir (180 nas mensais e nos arquivos, 90 até a D189: é o tempo para
  recuperar o que alguém ocultar ou trocar); os arquivos das empresas ficam sem prazo. (B) a rotina
  da VPS apaga: a chave da VPS precisaria poder apagar as cópias.
- **D184 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — Cifra antes de sair da VPS:
  sim, com o programa `age` e um par de chaves: a VPS guarda só a que cifra; a que abre fica só com o dono, no cofre e
  numa via impressa. Sem ela ninguém abre as cópias. (B) sem cifra nossa: quem entrasse na conta do Backblaze leria os
  dados de todas as empresas.
- **D185 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — A chave do Backblaze que fica
  na VPS: presa a um bucket e sem poder apagar (sem `deleteFiles`); segunda barreira: a trava do bucket (Object Lock
  *compliance*) segura cada cópia por 30 dias, e nem o dono apaga antes. (B) a chave comum do site: talvez possa
  apagar.
- **D186 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — O Backblaze fora do ar ou
  ainda não configurado: o backup da VPS continua valendo e a implantação não para; a cópia tenta de novo e avisa no
  log, no `implantar.sh estado` e no monitoramento (`falhou` ou mais de 48 h sem cópia); aviso também acima de 8 GB
  guardados (o grátis vai até 10 GB). (B) tratar como falha do backup inteiro: esconderia que o backup local está bom.
- **D187 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — Como saber que a cópia
  presta: todo dia a VPS baixa de volta os bancos cifrados e compara; ao configurar e a cada 3 meses o dono roda um
  ensaio que restaura em bancos de teste, apagados no fim. (B) só conferir o envio: o problema apareceria no dia do
  desastre.
- **D188 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5) — O que o dono faz: uma vez,
  cerca de 20 minutos: cria a conta no Backblaze, cola um comando no PowerShell do computador dele (cria o bucket, as
  regras e a chave limitada) e roda `copia-externa configurar` na VPS. Nenhuma chave passa pelo chat e a chave mestra
  nunca vai para a VPS. (B) tudo pelo site, à mão: mais passos, e a chave talvez possa apagar (fica como plano B).
- **D189 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5, revisão de segurança de
  25/12/2026) — Se alguém roubar a chave que grava as cópias, o que protege a loja, sempre pela opção mais segura:
  - **a VPS desconfia do que está lá fora:** guarda nela mesma a lista do que enviou e a confere todo dia; o que foi
    trocado, ocultado ou gravado por outra pessoa vira aviso e vai de novo. (B) só contar os arquivos: uma troca por
    cima passava sem ninguém saber;
  - **180 dias para recuperar** o que for trocado ou ocultado nas cópias mensais e nos arquivos (eram 90, menos que os 3
    meses entre um ensaio e outro). Custa um pouco mais de espaço e deixa dados antigos lá por até ~18 meses. (B) manter
    os 90 e ensaiar todo mês;
  - **o ensaio só restaura a cópia que é a do backup da VPS,** e abre também a última mensal e alguns arquivos; o dono põe o
    ensaio dos 3 meses no próprio calendário, porque uma VPS invadida pode não lembrar. (B) restaurar o dia mais novo
    que estiver lá, seja de quem for;
  - **um arquivo de banco forjado não consegue rodar programa na VPS** ao ser restaurado. O que sobra: ele ainda mexeria no
    banco em que for restaurado, e por isso, depois de uma invasão, só se usa uma cópia de data anterior.
- **D273 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5, revisão da D189 de 25/12/2026) — Quando
  o dono manda trazer de volta as fotos e os XMLs (`baixar-arquivos`), a VPS só aceita a versão que ela mesma enviou,
  conferida com a lista dela, mesmo que alguém tenha trocado ou escondido o arquivo lá fora; o que não é dela não entra, e
  o aviso da troca continua. Numa VPS refeita não há lista: vem o que está lá, e depois de uma invasão se usa o `--ate`.
  (B) trazer o que estiver lá: a foto do invasor entraria no sistema e o aviso sumiria.
- **D274 = (A)** (padrão aplicado pela recomendação (aval de 24/12/2026, D180); BV-B5, revisão da D189 de 25/12/2026) — Uma
  cópia forjada com data futura não para mais o ensaio dos 3 meses: ele avisa, no meio e no fim, e ensaia com o dia e o mês
  de verdade. Depois de uma invasão, os prazos do bucket voltam sem depender de o ensaio passar. (B) parar o ensaio: a
  trava não deixa apagar a cópia forjada, e o dono ficaria meses sem a prova.

## Correções dos defeitos achados na caça (24/12/2026)

Escolhas de comportamento das correções, com a opção mais conservadora (padrão pela recomendação, aval do dono de
24/12/2026). Se o dono preferir outra, basta responder com o número.

- **D190 = (A)** — Caixa com a data do computador muito errada: as vendas entram no ERP com a hora do caixa e o alerta do
  relógio; só a linha da auditoria fica com a hora em que chegaram, com a do caixa ao lado. (README da API › decisão 254)
- **D191 = (A)** — Produto em mais de uma linha da compra (ex.: bonificação): o preço de custo e o último custo do
  fornecedor são os da compra inteira, ponderados pela quantidade. (decisão 255)
- **D192 = (A)** — Importação de clientes: o código da planilha só acha o cadastro quando o nome também é o dele; com
  outro nome a linha é recusada (ou vira pessoa nova, se o CPF/CNPJ também é outro). O número do cliente do Nuvem3 não é
  usado. Nota (revisão de segurança, 25/12/2026): quem não tem "Pessoas: Ver" só altera um cadastro pelo CPF/CNPJ; a
  linha com o Id, ou só com o código, é recusada, para a prévia não dizer qual CPF é de qual código. (decisão 256)
- **D193 = (A)** — Ninguém marca demissão ou totem no próprio cadastro, e a empresa sempre fica com um Master que
  consegue entrar, também no dia de uma demissão marcada para depois: para tirar um Master, precisa sobrar outro sem
  demissão marcada. Só o Master pode limpar a própria demissão. (decisão 258)
- **D194 = (A)** — "1.000" digitado no ERP sem vírgula: a tela não grava e pede para escrever 1000 ou 1,000 (antes virava
  1 unidade, ou R$ 1,00). (README do ERP › decisão 109)
- **D195 = (A)** — Cadastro de usuário: o Salvar grava também as permissões mexidas nas abas; definir o PIN, ou outra
  pessoa gravar, não apaga o que está sendo digitado, em nenhum cadastro. (decisões 110 e 111)
- **D196 = (A)** — Cadastro em massa: se a internet cair na hora de gravar, clicar em Gravar de novo não soma o estoque
  duas vezes. Se a grade foi mexida nesse meio-tempo, o sistema recusa e mostra o acerto que já entrou. (decisão 114)
- **D197 = (A)** — NF-e: com itens ou destino alterados e não salvos, o Movimentar fica desligado até salvar. (decisão 113)
- **D198 = (A)** — Configurações: trocar de aba com algo por gravar pergunta antes. Lojas: o Salvar grava também a aba
  Parâmetros. (decisão 115)
- **D199 = (A)** — "1.500" digitado num valor em dinheiro no caixa: o PDV não aceita e pede 1500 ou 1.500,00 (antes virava
  R$ 1,50). Peso e quantidade não mudam. (README do PDV › decisão 118)
- **D275 = (A)** — Troco acima de R$ 500,00 (o valor muda em Configurações › PDV): o caixa pergunta e só a tecla S
  confirma. Troco de mais de R$ 99.999,99 é recusado: é código de barras lido no campo do valor. (decisão 119)
- **D276 = (A)** — Se a luz cair logo depois do pagamento, a venda volta marcada como paga e o F10 fecha, sem cobrar de
  novo. (decisão 120)
- **D277 = (A)** — O casco cobrado não sai pelo F4: o operador informa os cascos trazidos no produto cheio. (decisão 121)
- **D278 = (A)** — Backup do caixa: todos os dos últimos 7 dias e um de cada uma das 4 semanas anteriores. (decisão 122)
- **D279 = (A)** — Cartão que pede supervisor: o PIN vem antes de passar o cartão, não depois. No crédito parcelado, vem
  depois da escolha das parcelas, para o supervisor ver o valor que será cobrado. (decisão 124)

## Revisão do plano da Fase 3 — PR-24 a PR-30 (24/12/2026)

A auditoria dos planos do PR-24 ao PR-30 (`docs/planos/fase3-plano.md`) achou contradições e pontos que o plano não respondia. O dono
determinou em 24/12/2026 que **toda dúvida segue a recomendação**. Cada item abaixo é, então, **padrão pela recomendação, aval do dono de
24/12/2026**: ele pode mudar qualquer um quando quiser, avisando o número. A D166 a D199 estão reservadas a outros trabalhos em paralelo.
**Falta o dono informar** só o que está na D270: a loja, a data e quem lança a NFC-e no dia de operação.

### PR-24 – Cliente no caixa e comodato

- **D200** — **Casco emprestado sai do estoque comum, não dos vazios.** O empréstimo baixa o casco no tipo de estoque padrão, como o casco cobrado; os vazios só mudam quando o cliente traz ou devolve cascos, e o estorno volta ao tipo de onde saiu. Assim o estoque de vazios bate com a contagem da loja. Precisa o texto da D85: onde ela diz "os vazios voltam ao estoque", o casco volta ao tipo de estoque de onde saiu. (F3-B39)
- **D201** — **Registro próprio dos empréstimos.** A nuvem guarda cada empréstimo, baixa e estorno em `movimentos_comodato`, mesmo de casco sem controle de estoque; o saldo do cliente é a soma, e o extrato sai dali. (F3-B39)
- **D202** — **Saldo de comodato pode ficar negativo por um tempo, com o alerta `VASILHAME_COMODATO_NEGATIVO`**, que se fecha sozinho quando o saldo volta a zero ou mais. Substitui o `VASILHAME_COMODATO_DIVERGENTE` e a regra "aplica até zerar" da SYNC 9.26. (F3-B39)
- **D203** — **O empréstimo volta sempre no cancelamento da venda**, pelo caixa ou pelo ERP, mesmo com `pdv.cancelamento_devolve_vazios` desligada (que só vale para os vazios trazidos); o ERP avisa quantos cascos recolher. (F3-B39)
- **D204** — **Quem deve cascos continua aparecendo no caixa, em todas as lojas**, até devolver (relevância `comodato`), e o ERP não deixa excluir o cadastro com saldo: só inativar. (F3-B39)
- **D205** — **CPF de cliente excluído cria um cadastro novo, sem ligação com o antigo** (nenhum alias; só a auditoria registra), por causa da LGPD. (F3-B37)
- **D206** — **Limite de compras do cliente criado no caixa** = `pdv.limite_padrao_cliente_pdv` da loja (padrão R$ 0,00, sem crediário). O cadastro que já existia mantém o seu. (F3-B37)
- **D207** — **CNPJ obrigatório para pessoa jurídica no cadastro rápido**, pelo mesmo motivo do CPF da D82. (F3-B38)
- **D208** — **A consulta online de clientes sai do PR-24**: a junção por CPF já resolve; se voltar, é depois do F3-B45, em `/sync/consultas/pessoas`. (F3-B37)
- **D209** — **Trocar ou retirar o cliente da venda transforma o empréstimo em casco cobrado**, com aviso. (F3-B40)
- **D210** — **O comodato só é ligado depois do "ok" do contador** sobre a remessa de cascos; o desenvolvimento segue, e o termo impresso é um documento não fiscal. (F3-B40, F3-B53)
- **D211** — **O teste com os caixas instalados (0.13.0 e 0.14.0) passa a fazer parte da verificação local** obrigatória dos PRs que mexem na API ou no `packages/shared`. (F3-B37A)

### PR-25 – Vales e trocas na nuvem

- **D212** — **Vale que a nuvem ainda não conhece (F3-B41, B42).** A venda ou o resgate é gravado e abre o alerta `VALE_DESCONHECIDO`, um por uso; quando o vale chega, a nuvem lança sozinha as utilizações pendentes, acerta o saldo e fecha os alertas. Na loja: nada trava e o saldo fecha.
- **D213** — **Código de vale repetido (F3-B41, B43, B49).** Caixa restaurado de backup que repete um código, num vale avulso, de troca ou da devolução de cascos: erro próprio `VALE_CODIGO_DUPLICADO` e a ação "Aplicar com novo código" na fila do ERP (código do caixa 00, sem os 4 dígitos; o dono entrega o código novo ao cliente). Código com dígito errado, ou de outra loja ou caixa, é recusado como defeito do caixa.
- **D214** — **Conferência de 4 dígitos no uso online (F3-B45; completa a D96).** A reserva exige os 4 dígitos; 5 erros por vale ou 10 por terminal em 15 min bloqueiam por um tempo; cada erro vai para a auditoria; o resumo nunca sai na consulta, então o vale que não está no espelho do caixa só se usa com internet, conferido pela nuvem.
- **D215** — **Cancelamento de venda paga com vale (F3-B42, B46; completa a D113).** O valor pago em vale volta ao vale; a forma de devolução do ERP vale só para o resto, e a venda paga só com vale não pede forma. No caixa, o vale nunca é devolvido em dinheiro no cancelamento (dinheiro só pelo resgate, com a permissão da D91).
- **D216** — **Venda já trocada e cancelada inteira por um caixa desatualizado ou sem internet (F3-B44).** A nuvem aplica e abre o alerta crítico `CANCELAMENTO_DE_VENDA_COM_TROCA`, com o valor em dobro a conferir. Antes da primeira troca, todos os caixas da loja no 0.14.0 ou acima.
- **D217** — **Lote na troca que chega antes da venda de outro caixa (F3-B44).** (A) Aceita-se a diferença por lote (o total do produto fecha) e o alerta orienta o acerto. (B, não escolhida) Reclassificar o lote quando a venda chegar.
- **D218** — **Complemento de item trocado (F3-B43, B44).** Só o valor é devolvido; os ingredientes do complemento não voltam ao estoque, nem na troca nem no cancelamento posterior da parte trocada (como a ficha técnica, D93).
- **D219** — **Casco cobrado na troca (F3-B43, B47).** (A) O casco não entra na troca: devolve-se pelo `F11` › V, em dinheiro ou vale (D86). Se a nuvem receber um, entra como vazio, com alerta. (B, não escolhida) Aceitar na troca, com entrada nos vazios.
- **D220** — **Troca sem venda de origem paga em dinheiro (F3-B44; completa a D92).** O caixa bloqueia; se chegar à nuvem, ela aplica e abre `TROCA_SEM_ORIGEM_EM_DINHEIRO`, porque o dinheiro já saiu.
- **D221** — **Dia da devolução nos relatórios (F3-B50A).** (A) A devolução abate no dia operacional da troca, em linha própria "Trocas", sem mexer em dia já fechado: Produtos vendidos, Curva ABC e Produtos x Clientes ficam líquidos do devolvido no período da troca; Vendas geral, Evolução e Dashboard mostram o "Devolvido" à parte e o líquido; Por forma de pagamento não muda; o Tipo "Trocas" entra no Vendas geral. (B, não escolhida) Abater na venda original.
- **D222** — **Consulta do estado da venda antes de cancelar ou trocar (F3-B45, B47; cumpre a D143, item 6).** Com internet, o caixa pergunta à nuvem, em até 3 s, se a venda dele já foi cancelada ou devolvida; sem resposta, segue com o que sabe.
- **D223** — **Busca da venda pelo número (F3-B45; completa a D94).** Exige também a loja e o caixa; o cupom de troca já traz os três. A busca por CPF acha a nota e o cliente cadastrado, com CPF mascarado e auditoria.

### PR-26 – Vales e trocas no caixa e no ERP

- **D224** — **Troca fora do prazo, sem a venda de origem e vale vencido: o Encarregado também libera.** `pdv.troca.fora_prazo` entra no perfil Encarregado (além do Gerente e do Administrador); o Supervisor de caixa continua sem ela. Alinha o perfil ao que a D88 e a D92 já supunham. A empresa que tirou a permissão do perfil não a recebe de volta. (F3-B47)
- **D225** — **Vale como pagamento sem chave nova de liga/desliga.** Ele aparece quando a nuvem anuncia a v3 e a forma "Vale Compra" está ativa e com "usa no PDV"; para desligar numa loja, desliga-se a forma. O caixa antigo já esconde a forma, então não há trava dura, só o aviso de caixas desatualizados. (F3-B46, F3-B53)
- **D226** — **Vale perdido ou impressora com falha.** Falhou a impressão: reimprime pela fila, com os mesmos 4 dígitos. Vale perdido: cancela e emite outro com o saldo, com motivo e liberação; não existe "gerar novos dígitos". O texto impresso do vale some da fila no fechamento do caixa, ou em até 7 dias se não saiu. (F3-B47, F3-B48)
- **D227** — **Cinco erros nos 4 dígitos bloqueiam o vale** naquele caixa por 15 minutos, ou até o supervisor liberar, com auditoria. (F3-B46)
- **D228** — **Venda que já teve troca não se cancela no caixa**, como no ERP ("cancele a troca primeiro"). (F3-B47)
- **D229** — **O vale no fechamento é preenchido sozinho:** o operador não conta os papéis, porque no uso parcial o papel fica com o cliente e o sistema sabe o valor certo. (F3-B46)
- **D230** — **Cancelamento pelo ERP com devolução em vale:** o ERP emite o vale (caixa 00) e mostra os 4 dígitos uma única vez, para imprimir (vale também para a devolução feita no ERP: se a impressão falhar, cancela-se a devolução com o vale ainda não usado e refaz-se; no cancelamento, cancela-se o vale e emite-se outro); o valor é o total menos o que foi pago com vale; só vale depois da release R4. (F3-B50, F3-B59)
- **D231** — **Alertas de vale no Dashboard:** saldo negativo e vale inválido usado são críticos, para quem vê Vendas; o "Ciente" é de quem pode cancelar venda; o do saldo negativo fecha sozinho quando o saldo volta a zero ou mais. O da venda trocada e depois cancelada inteira (D216) também é crítico e entra no painel; os demais de troca são avisos na venda. (F3-B50)

### PR-27 – Baixa interna e release R4

- **D232** — **Baixa interna, o que vira `BAIXA_INTERNA` no estoque (F3-B51):** item, componente do combo, casco cobrado, insumo da ficha técnica e complemento. Vazios trazidos e cascos emprestados não entram (o caixa recusa a forma com eles; se chegarem, a nuvem mantém o movimento próprio do vasilhame). Vale só no evento que nasce na v3; a v1 e a v2 seguem como venda.
- **D233** — **Baixa interna misturada ou com a forma divergente do cadastro (F3-B51):** entra como venda comum, nunca é recusada, e abre um alerta crítico `BAIXA_INTERNA_MISTURADA` por venda no painel do Dashboard.
- **D234** — **Desconto, promoção, vendedor e limite na baixa interna (F3-B52):** desconto e acréscimo manuais precisam ser removidos antes; a promoção automática é aceita (a baixa vale pelo custo); não pede vendedor e não passa pelo limite de valor da venda, porque a forma já pede o supervisor. Quem tem a permissão também informa o motivo.
- **D235** — **Baixa interna fora das vendas em todo o ERP (F3-B52b):** relatórios de venda, Curva ABC, Dashboard, resumo da sessão e totais da listagem a excluem, por uma condição só; na tela Vendas ela aparece marcada e com filtro. O cancelamento não pede forma de devolução nem tira dinheiro da gaveta.
- **D236** — **Despesa da baixa interna (F3-B52b, Fase 4):** a despesa quitada pelo custo sai na Fase 4 e cobre também as baixas feitas antes dela; o critério 16.14 fecha parcialmente na Fase 3.
- **D237** — **Trava por versão na forma de pagamento (F3-B51):** uma forma de baixa interna só fica ativa e com uso no PDV com todos os caixas ativos das lojas dela na 0.15.0 ou mais nova. O dono ativa "Avarias" e "Baixas de utilização em loja" pelo ERP; nada as ativa sozinho.
- **D238** — **`tipo_forma` de forma já usada em venda não muda (F3-B51):** vale para todas as formas de pagamento, com 422 e o campo desabilitado no ERP.
- **D239** — **Versão mínima do caixa sem o PR-22 (F3-B52c, F3-B53):** o dono marca a mínima por um comando na VPS, depois de todos os caixas atualizados e antes de ligar os recursos; a ativação passa a recusar instalador antigo, e o ERP avisa quando um caixa ativo fica abaixo da versão de um recurso ligado.
- **D240** — **Migração local que falha e a volta de versão, sem o Velopack (F3-B52c):** o caixa devolve sozinho o banco de antes da atualização e manda reinstalar a versão anterior; a volta depois de atualizar bem é pelo Restaurar backup, com a fila vazia. Na Definição de pronto, "falha de migração com o banco intacto" fecha na R4; "canal beta e atualização automática" fica com o PR-22.
- **D241** — **Publicação da R4 sem canal beta (F3-B53):** o release sai primeiro como pre-release, instalado só no caixa da Treino; aprovado o roteiro, o dono desmarca e o vigia publica para todos.
- **D242** — **O anúncio da R4 mantém a v2 (F3-B53):** `venda.finalizada` [1, 2, 3], para o 0.14.0 não perder as telas da R3.
- **D243** — **Pré-requisitos da R4 (F3-B53):** o roteiro da R3 registrado (ou os itens dele dentro do da R4) e a cópia do banco fora da VPS (BV-B5, D163) em produção, com restauração ensaiada.

### PR-28 – Venda no ERP e devolução

- **D244** — **Permissões da venda do ERP, sem permissão nova.** Criar: `vendas.criar`. Editar e excluir o rascunho, mudar os Complementos e Finalizar: `vendas.editar`, ou `vendas.criar` quando o rascunho é do próprio usuário (o Vendedor termina só a própria venda). Devolver e cancelar a devolução: `vendas.cancelar` + `vendas.ver`, como o cancelamento.
- **D245** — **Devolução no ERP de venda de caixa ainda aberto: bloqueada**, com "faça a troca no caixa" (a mesma regra da D112), e com os mesmos bloqueios e avisos do cancelamento. Alternativa descartada: permitir só com vale-troca.
- **D246** — **Formas de pagamento da venda do ERP:** as comuns, inclusive a prazo, como registro manual; não aceita vale, baixa interna (`consumo_interno`) nem cobrança integrada (TEF, PIX dinâmico). O limite de crédito do cliente só avisa até a Fase 4. Alternativa descartada: aceitar também o vale.
- **D247** — **Venda do ERP finalizada:** só os Complementos e as observações continuam editáveis; o valor do frete não, porque entra no total. Cancelada, nada muda.
- **D248** — **Cancelar a venda do ERP** também pede a forma de devolução ao cliente quando o total é maior que zero, só registrada até a Fase 4 (estende a D113, que falava da venda de caixa fechado).
- **D249** — **Rascunho na listagem de Vendas:** só com a Situação "Rascunho", pelo período da data de criação; "Todas" continua sem ele.
- **D250** — **Venda do ERP nos relatórios:** entra em todos os de venda, com "ERP" na coluna Caixa e quem lançou como operador; fica fora do Fechamento de caixa, por não ter sessão, com a nota na tela.
- **D251** — **Templates de documentos:** o formato segue o tipo (recibo, vale e cupom sempre texto simples; os demais, texto formatado), a loja não muda depois de gravada, e os nomes de variáveis do seed e os da ERP 9.6 valem como sinônimos.

### PR-29 – Orçamentos e release R5

- **D252** — **Excluir orçamento e editar os itens (F3-B61).** Excluir é exclusão lógica, que desce ao caixa. Na edição, o item removido fica marcado como excluído e o novo recebe uma sequência acima da maior já usada (contando os excluídos), sem migração. Alternativa: índice único parcial na nuvem, com migração.
- **D253** — **O que não vira orçamento no caixa (F3-B63).** Venda com complemento, combo de componente trocado, item de balança por valor ou pagamento lançado é recusada, com o motivo na tela. O gelado vai dentro do preço, com aviso de que a marca se perde; a promoção vira desconto do item; lote e casco não vão. Ao importar, complemento obrigatório, lote e peso abrem o diálogo normal, e só o preço é mantido. Alternativa: tabela de complementos do orçamento, com migração, fluxo novo e volta de cursor.
- **D254** — **Orçamento salvo no caixa e a internet cai antes do número (F3-B63, completa a D118).** O orçamento fica salvo com "número pendente", a venda sai da tela, e o caixa oferece a impressão quando o número chegar, sem criar outro.
- **D255** — **Reserva do orçamento (F3-B60, F3-B63).** O caixa solta a reserva ao cancelar a venda, esvaziá-la ou tirar o orçamento; a venda suspensa a mantém até vencer (2 h); o mesmo caixa pode renovar. Com reserva vigente, o ERP não edita, cancela, exclui nem converte.
- **D256** — **"Liberar reserva" do orçamento no ERP (F3-B61)** exige `vendas.cancelar`, com motivo e auditoria, como no vale. Sem permissão nova.
- **D257** — **Conversão no ERP e rascunho excluído (F3-B62).** O orçamento vira Convertido ao criar o rascunho; excluir o rascunho o devolve a Aberto, a não ser que um caixa o tenha convertido no meio-tempo. Cancelar a venda finalizada não o reabre: usa-se Duplicar.
- **D258** — **Desconto do orçamento somado a outros (F3-B63, F3-B62).** O desconto do orçamento é uma parcela à parte, fora do limite do operador. Desconto a mais do operador passa a origem para `operador`, e só a parte dele conta no limite. Tirar item ou reduzir a quantidade diminui o desconto do orçamento na proporção; item novo entra a preço normal.
- **D259** — **Ligar o F9 (F3-B63).** Ligar "Orçamento PDV" no ERP, na empresa ou numa loja, liga também a linha do F9 na tabela de atalhos da empresa; a loja sem a chave continua bipando. Com a tecla ocupada por outra ação, o ERP avisa em vez de trocar.
- **D260** — **Pergunta "Nº do orçamento" no início da venda (F3-B63).** Só aparece com "Solicita Id do Orçamento" e "Orçamento PDV" ligados e com a permissão do operador; senão a venda começa direto, e o ERP avisa quando só a primeira está ligada.
- **D261** — **Orçamentos antigos no caixa (F3-B60).** Por ora descem todos os da loja, sem janela de tempo; o F3-B66 mede e, se fizer falta, aplica 90 dias a convertido, cancelado e vencido.

### PR-30 – Escala, ressincronização e fechamento

- **D262** — **Banco da nuvem restaurado (F3-B71).** O comando `db:pos-restauracao` (salto da `seq_versao`, toque nas linhas que descem, `numeracoes` e `ressincronizar` a todos) sai em PR próprio antes da R4 e entra nos roteiros de restauração. O toque é o que faz os caixas 0.13.0 e 0.14.0 se acertarem sem atualização. O caixa novo atende sozinho a marca `ressincronizar`.
- **D263** — **Ressincronização por migração (F3-B67).** Registro por tag, gravado na mesma transação da migração; só a API que conhece a tag entrega; no máximo 2 caixas a cada 5 min. Linha nova no filtro = comando; valor projetado mudado = tocar as linhas, num merge depois da projeção; tabela ou coluna nova = migração EF do PDV.
- **D264** — **Ressincronização em sombra em release própria:** R6 = PDV 0.17.0, separada da R5.
- **D265** — **Índices compostos do pull só com medição** (critério do F2-B28), contando também o custo na gravação, no limite de memória da produção (512 MB) e sem latência injetada (D161). Os índices simples por `versao` ficam.
- **D266** — **Pendências do terminal sem histórico:** a tela do ERP mostra pendentes, evento mais antigo e o ritmo entre as leituras da própria tela; gráfico histórico fica fora da fase.
- **D267** — **Homologação no servidor da Oracle opcional** (D106): os roteiros são entregues no F3-B66 e não seguram o PR.
- **D268** — **A Fase 3 fecha sem esperar o PR-22.** O item da atualização se divide em dois (volta da migração, na R4; canal beta e atualização automática, pendente do PR-22). A passagem para o Velopack é a versão seguinte à que estiver nas lojas, não a 0.14.1. Sem o roteiro do Velopack até a R5, a F3-Q33 volta ao dono e o protótipo sai do repositório. **No F3-B65 (release R5, 29/12/2026):** o roteiro não foi rodado, e a F3-Q33 voltou ao dono, com as opções e a recomendada (★(A) rodar o roteiro agora na Treino, antes da R6) em `docs/implantacao/roteiro-release-r5.md` › Perguntas ao dono: **respondida pelo dono em 29/12/2026: (A)** (D293). O protótipo fica no repositório, e o dono roda o roteiro na Treino antes da R6.
- **D269** — **"Código pronto" × "item demonstrado":** a Fase 4 pode começar com o código da Fase 3 pronto; os itens que dependem da loja ou do Windows seguem abertos.
- **D270** — **Dia de operação da loja piloto:** um caixa, num dia fraco, com a NFC-e lançada no Nuvem3 na hora da venda e os totais conferidos no fim do dia. **Falta o dono informar** a loja, a data e quem lança a NFC-e.
- **D271** — **Lista única do que ligar na loja** (`docs/implantacao/checklist-ligar-fase3.md`), preenchida a cada release e entrada obrigatória do dia de operação.
- **D272** — **Merge do PR-30 liberado depois das 17h**, para o vigia implantar os índices depois da meia-noite.

## Merges da Fase 3 e o endereço novo da página de download (25/12/2026)

- **D280** — **Liberação dos merges da Fase 3.** Palavras do dono (25/12/2026, 09h41 de Brasília): "Libero o merge na
  main do PR #27 e de cada próximo PR da Fase 3, depois que a verificação completa e a revisão de segurança passarem,
  e o vigia pode implantar cada um." A sessão junta cada PR da Fase 3 sem perguntar de novo, só depois da
  verificação local completa verde (`scripts/verificar-local.sh`, com a tabela no corpo do PR) e da revisão de
  segurança do PR inteiro (D63), e acompanha cada implantação. O PR com mudança de banco segue a janela do vigia
  (fora das 17h à meia-noite) e o que o plano pedir (a D272). Não vale para PR fora da Fase 3, que continua pedindo
  a liberação do dono.
- **D281** — **A página de download do PDV também em `downloadgenesis.grupoicebeer.com.br`.** Palavras do dono
  (25/12/2026, 09h45 de Brasília): "Hospede essa versão do pdv e as próximas em downloadgenesis.grupoicebeer.com.br".
  Aplicado pela recomendação do plano (OP-B10, `docs/planos/operacao-sem-actions-plano.md`): os dois endereços ficam
  no ar, com a mesma página, o mesmo instalador e o mesmo `estado.json`; o antigo (`download.grupoicebeer.com.br`)
  continua nas conferências (a do release, a do `implantar-sem-actions.sh`, o `scripts/acompanhar-implantacao.sh`) e
  no `estado.json` do vigia; o novo é o que se passa às lojas (README do PDV › Instalar na loja). Cada versão nova do
  PDV continua vindo do GitHub Release `pdv-vX.Y.Z` criado pelo dono pelo site (D120): o vigia publica nos dois
  endereços ao mesmo tempo. O registro A `downloadgenesis` no DNS da Hostinger, para a mesma VPS, é criado fora do
  repositório (criado em 25/12/2026). README de `infra/producao` › Página de download do PDV; README da API › decisão 263.
  Merge liberado pelo dono (25/12/2026, 10h18 de Brasília): "Libero o merge na main do PR do endereço
  downloadgenesis.grupoicebeer.com.br (OP-B10), depois que a verificação completa e a revisão de segurança passarem,
  e o vigia pode implantar."

## Merges da Fase 3 sem esperar as 17h (28/12/2026)

- **D286 — RESPONDIDA (28/12/2026, 08h43 de Brasília).** Palavras do dono: "Olha, não estamos utilizando o Genesis em
  loja, se quiser fazer os merges o quanto antes, vocês tem meu aval". Enquanto nenhuma loja usar o Genesis, o merge de
  cada PR da Fase 3 sai assim que a verificação local completa e a revisão de segurança do PR passarem (as duas
  condições da D280 continuam), sem esperar as 17h que o plano pedia aos PRs com migração, trigger, índice ou
  ressincronização (`fase3-plano.md` › Padrões) nem a faixa das 17h às 22h da D284. O que não muda: o vigia da VPS
  continua sem implantar das 17h à meia-noite (a trava é do próprio vigia, D119), então um merge de dia vai para o ar em
  5 a 15 minutos e um merge depois das 17h, depois da meia-noite; e o PR que sobe a `<Version>` do PDV continua criando
  o release que o dono marca como pre-release (D284). Num merge de dia, a página de download pode receber a versão nova
  antes da marca; sem loja usando o Genesis, isso não muda nada no balcão. Quando a primeira loja passar a usar o
  Genesis, volta a regra das 17h. Registro: roadmap §16 (D286).

## Venda e devolução no ERP: perguntas da revisão do PR-28 (28/12/2026)

A revisão de segurança do PR-28 (D63) achou um defeito, corrigido no próprio PR (a devolução da venda do ERP com parte
**a prazo** devolvia ao cliente o valor inteiro em dinheiro ou vale, quando o cancelamento já descontava o a prazo nunca
recebido: README da API › decisão 287), e quatro pontos que são regra da loja, abaixo.

- **D287 — RESPONDIDA (28/12/2026, 11h44 de Brasília): (A).** Palavras do dono, à pergunta "1A, 2A e 3A?" das D287, D288 e D289: "Sim, 1A, 2A e 3A". A venda feita no ERP (Vendas › Nova venda)
  deixava escolher um lote **vencido** ou **inativo** no item. O caixa nunca vende o lote vencido sem a liberação do
  gerente (PDV 10.7), mas o ERP não tem essa liberação. Pergunta: **o ERP pode vender um lote vencido ou inativo?**
  - ★**(A) recomendada (a aplicada, a escolhida pelo dono): não.** O ERP recusa sempre o lote inativo e o lote vencido (validade antes de hoje,
    no fuso da loja, a mesma conta do caixa: no próprio dia da validade ainda vende), ao gravar e ao finalizar; a tela
    não oferece o vencido na lista de lotes, e o lote já gravado que venceu depois aparece marcado "vencido: escolha
    outro". Quem precisa vender um vencido (doação, desconto de ponta de estoque) acerta a validade do lote no cadastro
    ou vende pelo caixa com a liberação do gerente.
  - (B) Deixar vender o vencido no ERP com um aviso (e só o inativo recusado).
  - (C) Uma permissão nova ("vender lote vencido no ERP") para o gerente.
  Atenção: a recusa vale só para o lote **escolhido** no item. O item deixado em "FEFO (o que vence primeiro)", a
  opção padrão da tela, **ainda baixa o lote vencido primeiro** (a pergunta própria é a D290, logo abaixo).
  Na loja hoje: nada, porque nenhuma loja usa o Genesis (D286); vale a partir do merge do PR-28. Registro: README da
  API › decisão 288; roadmap §16 (D287).

- **D288 — RESPONDIDA (28/12/2026, 11h44 de Brasília): (A).** Palavras do dono, à pergunta "1A, 2A e 3A?" das D287, D288 e D289: "Sim, 1A, 2A e 3A". Na venda do ERP com **frete**, o frete é
  rateado entre os itens e entra no valor de cada um (o `valor_liquido`). A devolução de parte dos itens devolve, junto,
  a parte do frete daqueles itens. Pergunta: **a devolução parcial devolve a parte do frete?**
  - ★**(A) recomendada (a aplicada, a escolhida pelo dono): sim, em proporção.** O cliente que devolve metade dos itens recebe a metade do
    frete deles; a devolução de tudo devolve o frete inteiro. É a conta que já está gravada no item (a mesma regra da
    devolução do caixa, item a item), sem caso especial.
  - (B) Não devolver o frete na devolução parcial (só na total ou no cancelamento da venda).
  Na loja hoje: nada (D286). Registro: roadmap §16 (D288).

- **D289 — RESPONDIDA (28/12/2026, 11h44 de Brasília): (A).** Palavras do dono, à pergunta "1A, 2A e 3A?" das D287, D288 e D289: "Sim, 1A, 2A e 3A". Na venda do ERP, o tipo de preço **Atacado**
  pode ser escolhido por quem cria a venda, sem permissão própria e sem quantidade mínima (a regra das permissões da
  venda do ERP, D244). **No caixa é diferente:** o Atacado (F8) pede a permissão `pdv.venda.tipo_preco_atacado`, que o
  perfil operador não tem (o supervisor libera na hora); no ERP, quem cria a venda escolhe o Atacado sem essa
  permissão. Pergunta: **o atacado no ERP precisa de permissão?**
  - ★**(A) recomendada (a aplicada, a escolhida pelo dono): manter como está.** Quem cria a venda escolhe o tipo de preço; o desconto acima do
    limite do usuário continua pedindo a permissão, e a auditoria mostra o tipo de preço de cada venda.
  - (B) Exigir uma permissão para o atacado no ERP (o vendedor sem ela só vende no varejo).
  Na loja hoje: nada (D286). Registro: roadmap §16 (D289).

- **D290 — RESPONDIDA (29/12/2026, 08h41 de Brasília): (A).** Palavras do dono, à pergunta das D290, D291, D292 e F3-Q33: "Sim, A nas quatro". Até o bloco próprio no motor de estoque, vale o de hoje (o FEFO do ERP ainda baixa o vencido).** Na venda do ERP, o item que
  fica **sem lote escolhido** ("FEFO, o que vence primeiro", a opção padrão da tela) vai para o Finalizar sem lote, e
  quem escolhe o lote é o motor de estoque: ele baixa dos lotes com saldo, do que vence antes para o que vence depois,
  **sem pular o vencido nem o inativo**. Ou seja: com um lote vencido ainda com saldo, a venda do ERP baixa justamente
  ele, mesmo com a D287 recusando o vencido escolhido à mão. No caixa, o produto com "Solicita Lote PDV" pede o lote
  ao operador, e o vencido só sai com a liberação do gerente (PDV 10.7); o produto sem essa opção vai sem lote, o caixa
  só avisa do vencimento, e a nuvem baixa pelo mesmo FEFO (também sem pular o vencido). Pergunta: **o FEFO da venda do
  ERP deve pular o lote vencido e o inativo?**
  - ★**(A) recomendada (a escolhida pelo dono; bloco próprio a fazer): sim, só na venda do ERP.** A escolha automática usa só os lotes ativos e não vencidos (no fuso
    da loja); sem nenhum, baixa sem lote (como o produto sem saldo de lote). A venda do caixa continua como está (o
    caixa já avisa do vencimento na hora). É uma mudança no motor de estoque (bloco próprio, com a revisão completa),
    por isso não entrou na correção do PR-28.
  - (C) Pular o vencido e o inativo no FEFO de todas as vendas, do ERP e do caixa sem lote.
  - (B) Manter como está: o FEFO do ERP baixa o vencido primeiro (quem não quer isso escolhe o lote no item).
  Na loja hoje: nada (D286). Registro: README da API › decisão 288; roadmap §16 (D290). **Entregue no F3-B72**
  (README da API › decisão 298): o Finalizar da venda do ERP divide o FEFO só entre os lotes ativos, não excluídos e não
  vencidos no fuso da loja; a venda do caixa e os outros documentos seguem como estavam.

## A release R5 sem o resto do orçamento no caixa (F3-B65, 29/12/2026)

- **D291 (F3-Q49) — RESPONDIDA (29/12/2026, 08h41 de Brasília): (A).** Palavras do dono, à pergunta das D290, D291, D292 e F3-Q33: "Sim, A nas quatro".** O plano prometia a R5 (PDV 0.16.0)
  com o orçamento completo no caixa: o F3-B65 (a release) depende do F3-B60..B63. O F3-B63 ficou **feito em parte**: o
  caixa já importa o orçamento do ERP (o `F9` e o ORC + número, com a reserva, o preço e o desconto do orçamento e o
  "Convertido" depois do pagamento), mas **falta** o "Salvar como orçamento" (criar e imprimir o orçamento no caixa; o
  critério nº 3 da PDV 24.3, "orçamento criado no PDV aparece em Vendas › Orçamentos do ERP", fica sem cumprir), os
  diálogos de complemento, lote, balança, variação, combo e preço digitado na importação (hoje esse item fica de fora,
  com o aviso, e o operador o passa à mão), soltar a reserva ao esvaziar a venda e renová-la ao recuperar a venda
  suspensa. O merge do PR-29 sobe a `<Version>` e por isso **publica a 0.16.0 sozinho** (D282). Pergunta: **publicar
  a 0.16.0 assim?**
  - ★**(A) recomendada (a aplicada, a escolhida pelo dono): seguir.** A 0.16.0 sai como está, e o resto do F3-B63 vem numa
    **0.16.1** (PR próprio logo depois do PR-29, com o roteiro dele na Treino), com mais uma instalação em cada caixa.
    Nenhuma loja usa o Genesis ainda (D286), então a instalação a mais custa pouco, e importar o orçamento do ERP já é
    útil sozinho.
  - (B) Segurar a R5: o merge do PR-29 espera o resto do F3-B63 entrar no próprio PR (o release só sai com tudo).
  Na loja hoje: nada (D286). O pedido de liberação do merge do PR-29 diz isso. A pergunta, para o dono responder, está em
  `docs/implantacao/roteiro-release-r5.md` › Perguntas ao dono, nº 2. Registro: plano › F3-Q49 e F3-B65; README do PDV ›
  decisão 141; roadmap §16 (D291).

## O ensaio do banco restaurado com o PDV instalado (F3-B71, 29/12/2026)

- **D292 (F3-Q50) — RESPONDIDA (29/12/2026, 08h41 de Brasília): (A).** Palavras do dono, à pergunta das D290, D291, D292 e F3-Q33: "Sim, A nas quatro".** O F3-B71 (o `db:pos-restauracao`,
  que faz os caixas voltarem a receber o ERP depois de restaurar o banco da nuvem de um backup) pedia um ensaio com o
  PDV que está nas lojas: o caixa compilado das versões 0.13.0 e 0.14.0, o banco restaurado, o comando rodado, um preço
  mudado no ERP e o preço conferido no banco do caixa. Esse ensaio não coube no PR do bloco: o teste de compatibilidade
  roda os testes da própria versão antiga, que não têm esse cenário, e montar um cenário novo para cada versão é um
  trabalho à parte. O que o PR confere: pela API, que o caixa no cursor antigo recebe o preço restaurado e depois o novo
  (com o número de versão acima do que o caixa já viu, que qualquer caixa desde a 0.13.0 aceita); e o caixa novo
  (0.16.1) inteiro. Pergunta: **o PR do F3-B71 segue sem o ensaio?**
  - ★**(A) recomendada (a aplicada, a escolhida pelo dono): seguir.** O ensaio entra num PR próprio logo depois, antes da
    0.16.1 e antes de a primeira loja usar o Genesis (D286); até lá, o roteiro de uma vez só do PR confere à mão, num
    caixa da Treino, que o preço mudado no ERP chega.
  - (B) Segurar o merge do F3-B71 até o ensaio entrar no próprio PR.
  - (C) Ficar com a cobertura atual, sem o ensaio.
  Na loja hoje: nada (D286). O pedido de liberação do merge diz isso. Registro: plano › F3-Q50 e F3-B71; README da API ›
  decisão 295; roadmap §16 (D292).
  **Andamento (29/12/2026), seguindo o padrão (A):** o PR do F3-B71 entrou (#36) e o ensaio veio no PR próprio, no
  branch `claude/fase3-b71-ensaio-tags`: a verificação de compatibilidade agora compila o caixa das versões 0.13.0 e
  0.14.0 com um teste a mais e, com ele, faz o caminho inteiro (o caixa recebe o cadastro, o banco da nuvem vai para o
  backup, volta no tempo, o comando roda com a API parada, a API volta) e confere no banco do próprio caixa que o preço
  restaurado e, depois, o preço novo mudado no ERP chegaram. Passou nas duas versões. README da API › decisão 297.

## A atualização dos caixas, de volta ao dono pela D268 (29/12/2026)

- **D293 (F3-Q33, reconfirma a D103) — RESPONDIDA (29/12/2026, 08h41 de Brasília): (A).** Palavras do dono, à pergunta das D290, D291, D292 e F3-Q33: "Sim, A nas quatro".** O roteiro do Velopack não tinha sido rodado até a R5, e pela
  D268 a pergunta voltou ao dono (`docs/implantacao/roteiro-release-r5.md` › Perguntas ao dono, nº 1).
  - ★**(A) recomendada (a escolhida pelo dono): Velopack, rodando o roteiro agora no caixa da Treino, antes da R6
    (PDV 0.17.0).** A sessão mandou o `velopack-spike-roteiro.zip` (em partes, pelo Google Drive) e o `.sha256`, com o
    passo a passo; o dono roda e devolve as anotações e os dois logs. Se der certo, o PR-22 entra e a passagem é a
    versão seguinte à que estiver nas lojas (D268); se falhar, a pergunta volta com o resultado.
  - (B) Atualizar por um serviço do Windows, mantendo o instalador de hoje.
  - (C) Continuar manual, só com o aviso de versão.
  O protótipo do Velopack fica no repositório (a (A) precisa dele). **Pendente (dono):** rodar o roteiro na Treino.
  Registro: plano › F3-Q33; roadmap §16 (D103 e D293).

## O orçamento salvo no caixa impresso pelo template da nuvem? (F3-B73, 29/12/2026)

- **D294 (F3-Q51) — ABERTA (29/12/2026); padrão até a confirmação do dono: (A).** O plano do F3-B73 manda imprimir o
  orçamento salvo no caixa pelo template `orcamento` da nuvem (o que a loja edita no ERP › Configurações › aba
  Orçamentos, F3-B55), e o layout simples do caixa só quando não houver template. O template é uma página em HTML
  pensada para a folha A4 do ERP, e o caixa não tem como montar HTML na impressora térmica (a de bobina); por isso o
  F3-B73 imprime **sempre** o layout simples da térmica: a loja, o número "ORC…" com o código de barras, a data e a
  validade, o cliente e o telefone, os itens, o subtotal, o desconto, o total, a observação, o operador e "Documento não
  fiscal". O texto e as condições que a loja personalizar no ERP não saem no orçamento impresso pelo caixa (o do ERP
  sai com eles). Pergunta: **o orçamento salvo no caixa deve sair com o que a loja configurou no template?**
  - ★**(A) recomendada (a aplicada até a resposta):** imprimir o layout simples agora (o 0.16.1 sai assim) e fazer um
    bloco próprio depois, o **F3-B76** (o template de orçamento na térmica do caixa: uma versão em texto do template,
    com o cabeçalho e as condições da loja, que o caixa imprime no lugar do layout simples). O cliente já leva o número,
    os itens e o total; o que falta é o texto da loja.
  - (B) Fazer a versão em texto do template já no PR-29b, antes do 0.16.1 (atrasa a release).
  - (C) Ficar com o layout simples de vez (o caixa nunca usa o template; o template vale só para o ERP).
  Na loja hoje: nada (D286). Registro: plano › F3-Q51, F3-B73 e F3-B76; README do PDV › decisão 144; roadmap §16
  (D294). **Seguindo a (A), o F3-B76 foi feito no PR-30 (30/12/2026; chega às lojas com a PDV 0.17.0):** o caixa
  imprime o orçamento salvo com o texto do template da loja (o do ERP, convertido para a bobina, com o código de barras
  e o "Documento não fiscal" do caixa no fim), e o ERP mostra na pré-visualização como ele sai na térmica. Enquanto a
  loja não editar o template que veio de fábrica, o caixa continua com o layout simples, que traz mais informação que
  ele (README do PDV › decisão 148, da API › decisão 303, do ERP › decisão 137).

## A marca de pre-release enquanto nenhuma loja usa o Genesis (29/12/2026)

- **D295 — ABERTA (29/12/2026); padrão até a confirmação do dono: (A).** Pelas D241 e D284, cada release do PDV sai
  primeiro como **pre-release** (o dono marca no site do GitHub), a página de download a ignora e só o caixa da Treino
  a recebe até o roteiro passar. O dono avisou (recado de 29/12/2026, pela outra sessão): "Da última vez não foi feito
  também. Tô sem tempo para ficar acompanhando o pessoal. Vocês têm que rodar de forma autônoma". A sessão não consegue
  marcar (D120: sem escrita no GitHub). Como nenhuma loja usa o Genesis (D286) e nenhum caixa se atualiza sozinho (o
  Velopack ainda não entrou), a versão ir direto para a página não muda nada no balcão. Pergunta: **continuar marcando
  pre-release?**
  - ★**(A) recomendada (a aplicada até a resposta):** não marcar pre-release enquanto nenhuma loja usar o Genesis
    (vale para a 0.16.0, a 0.16.1 e as próximas); a release vai direto para a página no merge. Quando a primeira loja
    entrar, volta a regra das D241 e D284 (pre-release até o roteiro da Treino).
  - (B) O workflow "PDV release" criar a release já como pre-release: nenhuma versão chega à página sem o dono
    desmarcar no site.
  Na loja hoje: nada (D286). Registro: roadmap §16 (D295).

## Perguntas da Fase 4 e os merges das Fases 4 e 5 (31/12/2026)

Palavras do dono (31/12/2026, 00h00 UTC, ou seja, 30/12 às 21h00 de Brasília; recado copiado pelo servidor e repassado
pela outra sessão): "A nas 15 e libero", à pergunta "Você responde A nas 15 e libera os merges das Fases 4 e 5, sempre
depois da verificação completa e da revisão de segurança?". Um minuto depois (00h01 UTC): "Libero tudo que está pausado
com as respostas recomendadas."

- **F4-Q1 a F4-Q15 (D8, D9 e D296 a D308) — RESPONDIDAS (31/12/2026): (A) nas 15.** São as perguntas do plano da Fase 4
  (`docs/planos/fase4-plano.md` › Perguntas ao dono), cada uma com a ★(A) recomendada; os blocos já seguiam a (A), que
  agora vale como decidida. Registro: roadmap §16 (D8, D9, D296 a D308).

| Pergunta | Decisão | Resposta | O que muda na loja |
|---|---|---|---|
| F4-Q1 venda à vista: uma conta por venda ou por sessão de caixa | D8 | (A) por sessão (dinheiro e PIX); cartão, crediário, crédito do funcionário e boleto por venda | Contas a receber mostra uma linha "Dinheiro – caixa 2 – 15/01" por turno, em vez de uma por venda; o cartão aparece por venda, como no extrato da maquininha |
| F4-Q2 crediário com o caixa sem internet | D9 | (A) aceita offline com o limite e o saldo do último sync; a chave `pdv.crediario_exige_online` fica com padrão Não | A caderneta funciona com a internet fora; o estouro entre dois caixas sem internet aparece depois no ERP como "Limite de crédito excedido" |
| F4-Q3 em que conta entra o dinheiro do caixa, e o reforço | D296 | (A) tudo na "Caixa – loja"; sangria, reforço e abertura são transferências com a conta de destino da loja | O extrato da "Caixa – loja" mostra o dinheiro que está na loja (gaveta e cofre) |
| F4-Q4 quebra e sobra de caixa | D297 | (A) só a diferença do dinheiro vira lançamento, na conferência (ou no fechamento, com a chave ligada) | O gerente confere o caixa e o financeiro já mostra a quebra do dia, sem lançamento duplicado |
| F4-Q5 forma de pagamento mudada depois de usada | D298 | (A) cada conta guarda o que valia quando nasceu; as marcas "a prazo" não mudam depois de usadas | A taxa nova do cartão vale da próxima venda em diante; para trocar uma forma, cria-se outra |
| F4-Q6 quando a integração começa e as vendas de antes | D299 | (A) o dono liga em Configurações › Financeiro (não desliga depois) e o ERP oferece gerar o passado | Nada aparece no financeiro antes de o dono estar pronto |
| F4-Q7 notas e recebimentos movimentados antes da Fase 4 | D300 | (A) não entram no reprocessamento; à mão, nota por nota, pelo "Gerar financeiro" | Contas a pagar começa só com as compras novas e o que vier do Nuvem3 |
| F4-Q8 duplicata sem vencimento e soma diferente do total | D301 | (A) a tela pede o vencimento (sugere nota + 30 dias) e mostra a diferença para confirmar | O estoquista confere o boleto do fornecedor e completa a data na tela |
| F4-Q9 vale-troca e devoluções em dinheiro | D302 | (A) a parte paga com vale não gera conta; o dinheiro devolvido sai da "Caixa – loja" em "Devoluções de vendas" | O total de vendas não conta duas vezes a mercadoria trocada; a devolução em dinheiro aparece no extrato |
| F4-Q10 caderneta recebida a mais no caixa sem internet | D303 | (A) o excedente vira crédito do cliente ("Créditos de clientes"), com o alerta | O cliente nunca perde o dinheiro e o escritório vê quanto deve a ele |
| F4-Q11 limite de crédito na venda do ERP | D304 | (A) passa a bloquear; quem tem `pessoas.editar_credito` passa com confirmação e auditoria | O escritório não vende fiado além do limite sem quem pode mudar o limite |
| F4-Q12 tempo da reserva de crédito do caixa online | D305 | (A) 10 minutos; com o pagamento gravado no caixa, até os dias máximos offline | Se o caixa travar no meio da venda, o limite do cliente volta em 10 minutos |
| F4-Q13 quem mexe no financeiro | D306 | (A) nada muda: o perfil "Financeiro" e o Master; nenhuma permissão nova | Só o escritório vê o financeiro; o caixa continua recebendo a caderneta pelo F11 › R |
| F4-Q14 contas em aberto do Nuvem3 (a caderneta) | D307 | (A) importação por planilha no ERP, com ensaio numa cópia antes | O caixa já conhece o fiado de cada cliente no primeiro dia |
| F4-Q15 "Enviar cobrança" por e-mail | D308 | (A) fora da Fase 4 (vai com o WhatsApp e o boleto, Fase 7); nesta fase, o recibo impresso | A cobrança continua por telefone ou pessoalmente |

- **Ficou de fora: a F4-Q16 = D309** (a baixa menor que os juros apaga os juros que faltaram?). Ela nasceu na revisão do
  F4-B2, depois de as 15 perguntas irem ao dono, e foi perguntada à parte: **decidida pelo dono em 31/12/2026: (A)**
  (o período dos juros só fecha com a baixa que chega ao principal; os juros que faltaram continuam devidos; já feito
  assim no F4-B2).
  A **D5** (TEF e PIX dinâmico) continua aberta, só lembrada, para o começo da Fase 6.
- **Também de fora: a D311** (a baixa pode cair na conta corrente de outra loja?). Nasceu no F4-B8, depois das 15
  perguntas: foi **decidida pelo dono em 31/12/2026: (A)** (não: só a conta corrente da loja
  da conta ou a da empresa, para o dinheiro de cada loja não se misturar; (B) seria qualquer conta corrente visível).
  Registro: roadmap §16 (D311); README da API › decisão 315.
- **Resposta do dono às duas (31/12/2026, por outra sessão):** "A na D311 e na D309". Nada muda no sistema: as duas
  já funcionavam pelo padrão (A).
- **Também de fora: a D312** (em que plano de contas sai da "Caixa – loja" o troco dado em dinheiro por outra
  forma?). Nasceu no F4-B16, depois das 15 perguntas: foi **decidida pelo dono em 01/01/2027: (A)** ("A na D312", por
  outra sessão): o troco sai como conta a pagar quitada na "Caixa – loja" no **plano da própria forma que deu o
  troco** (o vale de papel ou o cheque), abatendo a receita dela pelo que voltou em dinheiro; (B) seria um plano
  próprio "Troco em dinheiro", com migração. Nada muda no sistema: já funcionava pelo padrão (A) desde o F4-B16, e no
  estorno do cancelamento (F4-B17) o troco não volta, porque o cliente o levou. Registro: roadmap §16 (D312); README
  da API › decisão 324.
- **Também de fora: a D313** (onde o caixa lê a base dos juros e da multa da parcela do crediário?). Nasceu no
  F4-B21, da pendência da revisão do F4-B2: sem o início dos juros, os juros já pagos no período e a multa já paga, o
  caixa cobraria de novo os juros desde o vencimento e a multa da parcela que já teve baixa parcial. ★(A) recomendada:
  três colunas novas no espelho da caderneta que desce ao caixa, calculadas pela nuvem a cada baixa; (B) o caixa pede
  a base à nuvem na hora do recebimento (só funcionaria com internet). **Padrão até a confirmação do dono: (A)**, pela
  liberação de 31/12 ("Libero tudo que está pausado com as respostas recomendadas"); feito no F4-B21. Na loja hoje:
  nada (o caixa só usa as colunas a partir do PDV 0.18.0). Registro: roadmap §16 (D313); README da API › decisão 331.
- **Também de fora: a D314** (os juros e a multa do recebimento de crediário do caixa valem, ou a nuvem recalcula?).
  Nasceu no F4-B25, da pendência da revisão do F4-B2: o caixa sem internet, com o espelho de antes, pode cobrar juros
  ou multa diferentes dos que a nuvem calcula quando o recebimento chega. ★(A) recomendada: valem os do caixa (os do
  recibo que o cliente levou), sem recalcular, e o escritório recebe o aviso "Juros ou saldo do recebimento
  diferentes" para conferir; (B) a nuvem troca pelos dela e manda a diferença ao principal da parcela (ou ao crédito do
  cliente). Com (A), o que o cliente pagou, o recibo e o financeiro batem; com (B), o financeiro fica com a conta da
  nuvem e o recibo diz outra coisa. **Padrão até a confirmação do dono: (A)**, sem chave (é a regra do recebimento);
  feito no F4-B25. Na loja hoje: nada (o caixa só manda o recebimento a partir do PDV 0.18.0). Registro: roadmap §16
  (D314); README da API › decisões 336 e 337.
- **Também de fora: a D315** (a venda a prazo com a parcela paga no caixa, cancelada depois de fechada a sessão do
  recebimento: o que acontece com o valor pago?). Nasceu no F4-B25b, do portão que a revisão do F4-B25 deixou para
  antes do anúncio (F4-B29): o caixa não cancela o recebimento de uma sessão que já fechou, e o ERP não estorna a baixa
  feita no caixa, então o cancelamento da venda ficava com uma pendência que ninguém fechava. ★(A) recomendada: o valor
  que o cliente já pagou vira crédito dele (aparece no Resumo financeiro e abate numa compra seguinte, ou o escritório
  devolve); o dinheiro continua na conta corrente em que entrou. (B) O ERP desfaz o recebimento e o dinheiro sai da
  Caixa – Loja como devolvido ao cliente na hora. Com (A), nada sai da gaveta sem alguém contar; com (B), o escritório
  teria de devolver o dinheiro no ato do cancelamento. **Padrão até a confirmação do dono: (A)**, sem chave (é o
  caminho do estorno da venda); feito no F4-B25b. Na loja hoje: nada (o caixa só manda o recebimento a partir do PDV
  0.18.0). Registro: roadmap §16 (D315); README da API › decisões 338 e 339.
- **D310 — Liberação dos merges das Fases 4 e 5.** Pela resposta acima ("A nas 15 e libero"), nas mesmas condições da
  Fase 3 (D280, D286): a sessão junta cada PR das Fases 4 e 5 sem perguntar de novo, só depois da verificação local
  completa verde (`scripts/verificar-local.sh`, com a tabela no corpo do PR) e da revisão de segurança do PR inteiro
  (D63), com `merge_method: "merge"` (nunca squash), e acompanha cada implantação. Enquanto nenhuma loja usa o Genesis,
  o merge não espera as 17h (D286); o vigia continua implantando cada commit só fora das 17h à meia-noite de Brasília
  (D119). O PR que sobe a `<Version>` do PDV (o PR-37, 0.18.0, a R7) publica o caixa novo no merge pelo workflow "PDV
  release" (D282), e o aviso ao dono diz isso antes do merge. Não vale para PR fora das Fases 4 e 5, que continua
  pedindo a liberação do dono. Registro: roadmap §16 (D310); `docs/planos/fase4-plano.md` › PRs e Padrões › Merges.

## Troca acima do vendido: o que passa entra no estoque? (F3-B43, 26/12/2026)

- **D283 — PERGUNTA PENDENTE (padrão até a confirmação do dono: (A)).** Quando dois caixas sem internet trocam o mesmo
  item da mesma venda (vendido 2, devolvido 2 + 1), a nuvem já aplica a troca, deixa a quantidade devolvida no vendido
  e abre o alerta `TROCA_ACIMA_DO_VENDIDO` para o gerente conferir (plano e SYNC 9.16). O plano não dizia o que fazer
  com o **estoque** da unidade que passou do vendido, e isso muda o saldo e o custo. Pergunta: **a mercadoria que
  passou do vendido entra no estoque?**
  - ★**(A) recomendada (a aplicada):** entra no estoque, sem lote, ao custo da saída (o do primeiro movimento da venda
    daquele item). O caixa registrou que a mercadoria voltou à loja; o saldo sobe com o que voltou e o alerta manda
    conferir com o operador e o cliente o que foi devolvido em dobro.
  - (B) não dar entrada do excedente: o saldo fica como se só o vendido tivesse voltado, e o ajuste (se a mercadoria
    estiver mesmo na loja) é feito pelo acerto de estoque no ERP depois da conferência.
  Na loja hoje: nada, porque nenhum caixa grava troca antes do F3-B47 e o anúncio é do F3-B53; dá para trocar para (B)
  antes disso. Registro: README da API › decisão 269; roadmap §16 (D283).

## A devolução em vale do ERP antes de a loja ter caixa na 0.15.0 (F3-B53, 27/12/2026)

- **D285 — PERGUNTA PENDENTE (padrão até a confirmação do dono: (A)).** Com a API da R4 no ar, o cancelamento pelo ERP
  de uma venda de caixa fechado passa a oferecer a devolução em **"Vale compra"** (D230) em **todas** as lojas. Só que o
  cliente só gasta esse vale num caixa 0.15.0: a 0.13.0 e a 0.14.x escondem a forma "Vale". Como os caixas que vendem só
  sobem para a 0.15.0 depois do roteiro da Treino aprovado (D241, D284), pode haver dias em que uma loja ofereceria um
  vale que nenhum caixa dela aceita. Pergunta: **o que fazer nesse intervalo?**
  - ★**(A) recomendada (a aplicada): sem trava no código, com o aviso nos documentos.** O roteiro da R4 (passo 0.1), a
    lista do que ligar (`checklist-ligar-fase3.md`, linha 0) e as notas da 0.15.0 mandam usar a devolução em vale só
    numa loja que já tem caixa na 0.15.0; antes disso, devolver pelo cofre, pelo cartão ou pelo PIX. O vale escolhido
    sem querer se cancela no ERP › Vendas › Vales e a devolução é feita de outro jeito (D230). É o mesmo caminho do vale
    como pagamento (D225, sem trava), e o intervalo acaba quando as lojas atualizam.
  - (B) Regra na API: o ERP só oferece (e a API só aceita) o vale no cancelamento quando a loja da venda tem pelo menos
    um caixa ativo na 0.15.0, pela mesma consulta dos caixas desatualizados da trava das formas (F3-B51). Mais seguro,
    mas é código novo num bloco que só anuncia.
  Na loja hoje: nada; vale a partir da implantação da API do PR-27. Registro: README da API › decisão 280; roadmap §16
  (D285).

## A release R4 com a publicação automática (F3-B53, 27/12/2026)

- **D284 — PERGUNTA PENDENTE (padrão até a confirmação do dono: (A)).** A D241 (aval de 24/12/2026) pede o release
  `pdv-v0.15.0` primeiro como **pre-release** (o vigia e a página de download o ignoram), instalado só no caixa da loja
  Treino até o roteiro da R4 ser aprovado. A D282 (25/12/2026) fez o merge que sobe a versão do PDV criar o release já
  **publicado** pelo workflow "PDV release", e o vigia o põe na página. Na loja, nada muda sozinho: os caixas só se
  atualizam quando o dono instala, um de cada vez. Pergunta: **como fazer a Treino primeiro com a publicação automática?**
  - ★**(A) recomendada (a aplicada): manter a D241 dentro da D282.** O merge do PR-27 é liberado entre 17h e 22h (o
    vigia só publica o PDV depois da meia-noite; o release leva de 20 a 40 minutos, e um merge mais tarde o faria nascer
    já fora da janela, com o vigia podendo publicá-lo antes da marca). Quando o release `pdv-v0.15.0` aparecer em
    Releases, o dono o marca como pre-release no site antes da meia-noite (o lápis, Edit › "Set as a pre-release" ›
    Update release; se não der tempo, marca mesmo assim: a página pode ficar com a 0.15.0 até a próxima implantação, e
    nada muda nas lojas), espera o "ok" da implantação da API (a sessão avisa depois da meia-noite), instala no caixa da
    Treino pelo arquivo do release, roda o `docs/implantacao/roteiro-release-r4.md` e só então desmarca; o vigia publica para todos. Se a página receber a 0.15.0 antes da marca, nada muda nas lojas
    (nenhum caixa se atualiza sozinho, e a Treino continua primeiro pela ordem de instalação), e as travas seguram o que
    muda preço e pagamento (as chaves de promoções e comodato e as formas de baixa interna só ligam com todos os caixas
    na 0.15.0). Com todos atualizados, a versão mínima (`implantar.sh pdv minima 0.15.0`) e só então os recursos. No
    release de reserva pelo site (quando o Actions não roda), o `preparar-release-manual.sh 0.15.0 --pre-release`
    prepara os dois momentos e a sessão confere cada um.
  - (B) Sem pre-release: a página recebe a 0.15.0 no merge, e a Treino primeiro fica só pela ordem de instalação do dono.
  - (C) Separar a subida da versão num PR só dela, depois do roteiro (mas o roteiro precisaria de um instalador gerado
    antes do merge, fora do caminho automático).
  Na loja hoje: nada; vale a partir do merge do PR-27. Registro: README do PDV › decisão 138; roadmap §16 (D284).

## Publicação automática do PDV pelo GitHub Actions (25/12/2026)

- **D282 — RESPONDIDA (25/12/2026): (A).** "Legal, faz dessa forma então" e "Libero o merge na main do PR da publicação automática do PDV (OP-B11), depois que a verificação completa e a revisão de segurança passarem, e autorizo religar o workflow PDV release e rodá-lo para publicar a 0.14.1 do commit d593ffe." A sessão religa o workflow e o roda para a 0.14.1 pela API depois do merge; se a API ou a rede recusar, os dois passos ficam com o dono, pelo celular (README do PDV › Release automático pelo Actions). Pedido do dono (25/12/2026):
  "Automatize a publicação do Pdv nas paginas. Procure uma forma". O que se viu pela API do GitHub (só leitura), no
  mesmo dia: o Actions **roda** de novo (a CI completa, com o Windows, passou em cada merge de 25/12); os releases
  0.10.0 a 0.13.0 foram criados pelo próprio workflow "PDV release" e só o 0.14.0 à mão (D120); o vigia (D119) já
  publica sozinho na página de download, nos dois endereços (D281), o release mais novo. O único passo à mão que
  sobrava era criar o release no GitHub. Pergunta: **como publicar cada versão nova do PDV sem passo à mão?**
  - ★**(A) recomendada:** religar o workflow "PDV release" (desligado pela D71) com um gatilho automático novo: o
    merge na `main` que sobe a versão do PDV cria o release sozinho (o Windows do GitHub monta e testa o instalador),
    e o vigia o põe na página fora das 17h à meia-noite. Uma versão de um commit anterior da `main` (o caso da 0.14.1,
    do commit `d593ffe83f2bfc0b97e05016f969fbd97dfac264`, o merge do PR #26: a `main` já tem código do caixa posterior
    com o mesmo número) o dono publica uma vez à mão, pelo celular (Run workflow com o commit). O portão não muda: o
    release só sai de um merge que o dono liberou, depois da verificação local completa. A sessão continua sem
    escrever no GitHub. O caminho pelo site (D120) fica de reserva para quando o Actions não rodar.
  - (B) manter o release pelo site (D120): a sessão prepara, o dono cria o release em cada versão (uns 5 minutos).
  - (C) religar o workflow só com os gatilhos de antes (a tag ou à mão): o dono criaria a tag ou rodaria o workflow em
    cada versão.
  Aplicado pela recomendação no OP-B11 (`docs/planos/operacao-sem-actions-plano.md`; README do PDV › Release
  automático pelo Actions e decisão 128): o arquivo do workflow muda com o merge, mas nada roda antes de o dono
  **religar o workflow** (Enable workflow em
  https://github.com/KhauanG/GenesisPDV-ERP/actions/workflows/pdv-release.yml). Com a resposta acima, a sessão o
  religa e o roda para a 0.14.1 pela API depois do merge; se a API ou a rede recusar, o dono faz pelo celular.
