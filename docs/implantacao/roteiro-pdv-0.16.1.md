# Roteiro curto da PDV 0.16.1 na Treino (F3-B75)

A 0.16.1 completa o orçamento no caixa da 0.16.0 (a R5): o **"Salvar como orçamento"** (`F9` › `Ctrl+S`), os
**diálogos na importação** (complemento, lote, peso, combo e preço digitado com o preço do orçamento) e a **reserva** solta
ao esvaziar a venda e renovada ao recuperar a suspensa. O que muda para o operador e para o dono está nas notas curtas,
`docs/implantacao/notas-versao-pdv-0.16.1.md`. Este roteiro é o que só o Windows e a loja mostram; a sessão do Claude já
conferiu o resto (a tabela no fim).

**Quando rodar (D295, padrão (A) até a confirmação do dono):** enquanto nenhuma loja usa o Genesis, a 0.16.1 vai direto
para a página de download no merge (o workflow "PDV release", D282), sem pre-release, e **este roteiro fica para quando a
primeira loja entrar**. Aí volta a regra das D241 e D284: a versão nova fica como pre-release até o roteiro ser aprovado na
Treino, e nenhum caixa que vende recebe a 0.16.1 antes disso. Anote o resultado de cada número (ok, ou o que apareceu) e
mande a lista no chat: ela vai para o `docs/andamento.md`.

## Antes de começar (pré-requisitos)

1. Os roteiros da **R4** e da **R5** (`roteiro-release-r4.md` e `roteiro-release-r5.md`) rodados e registrados neste
   mesmo caixa. A 0.16.1 traz tudo da 0.16.0: se a Treino ainda não passou por eles, instale a 0.16.1 (passo 1) e rode os
   dois roteiros logo depois, antes do passo 2.
2. "Orçamento PDV" ligado na Treino (`roteiro-release-r5.md` › passo 3) e o operador de teste com `pdv.orcamento.criar`
   (ERP › Usuários › perfil).
3. No ERP, um produto com complemento obrigatório, um com "Solicita Lote PDV" (com dois lotes no estoque), um pesável
   (`balanca_tipo = peso`) e um combo montável na Treino. Anote os códigos.

## 1. Instalação por cima da 0.16.0

1. Com o caixa da Treino na 0.16.0 e **com internet** (a importação reserva o orçamento na nuvem), importe um orçamento
   de teste do ERP (`F9`) e **suspenda** a venda (`Ctrl+Espaço`). Só depois **tire o cabo de rede**, faça outra venda e
   pague: sem rede, ela fica pendente na fila (Central › Sincronização). Feche **só o programa**, com o cabo ainda fora
   (com a rede de volta, a 0.16.0 mandaria a venda antes da instalação, e é ela que o passo 1.3 confere).
2. Baixe o `GenesisPDV-Setup-0.16.1.exe` e o `.exe.sha256` (do release no GitHub ou da página de download; num outro
   computador, ou antes de tirar o cabo) e confira o sha256 (README do PDV › Instalar na loja). Instale por cima, **com o
   cabo ainda fora**.
3. Ponha o cabo de volta e abra o GenesisPDV. Esperado: o rodapé do login mostra **0.16.1**; a venda paga sem rede no
   passo 1.1 sobe sozinha (some de "pendentes" na Central › Sincronização e aparece no ERP › Vendas); no ERP ›
   PDVs/Terminais o caixa aparece com a versão **0.16.1**. Não aparece cópia nova "antes de atualizar o banco" na pasta
   de backups (a 0.16.1 não muda o banco da 0.16.0).
4. Recupere a suspensa (`Ctrl+Shift+Espaço`, Enter). Esperado: a venda volta com os itens e os preços do orçamento, e no
   ERP › Vendas › Orçamentos o orçamento continua "Reservado pelo caixa NN" (a reserva foi renovada). Cancele a venda
   (`Shift+F4`): a reserva some.

## 2. Salvar como orçamento

1. Bipe 2 produtos comuns e aperte `F9` › `Ctrl+S`. Esperado: abre "Salvar como orçamento" com o total; digite o nome de
   um cliente de teste e Enter.
2. Esperado: a venda some da tela; sai impresso o orçamento com o número ORC… (o código de barras, os itens, o total e
   "Documento não fiscal"); o fechamento não conta essa venda (passo 6).
3. No ERP › Vendas › Orçamentos, o orçamento aparece com a origem "PDV", o cliente e os mesmos itens e total.
4. Num segundo caixa da Treino (se houver), digite `ORC` e o número no campo do produto: o orçamento entra.
5. **Sem internet** (tire o cabo): bipe um produto e `F9` › `Ctrl+S`. Esperado: "requer conexão com a nuvem", e a venda
   continua na tela. Ponha o cabo de volta.
6. **Recusa:** bipe o produto com complemento do pré-requisito 3 (escolha o complemento) e `F9` › `Ctrl+S`. Esperado:
   recusa com o motivo e o item, e a venda continua na tela. Numa venda que importou um orçamento, o `F9` nem mostra o
   "Salvar como orçamento". Cancele a venda.

## 3. Os diálogos na importação

1. No ERP, crie um orçamento com os quatro produtos do pré-requisito 3, nesta ordem: o complemento, o lote, o pesável e
   o combo, com um preço diferente do de tabela em cada um.
2. No caixa, importe-o (`F9`). Esperado: os diálogos abrem **um por vez, na ordem do orçamento** (o complemento, o lote,
   o peso e o "Montar combo", como no passo 3.1), e cada item entra com o preço do orçamento (o complemento soma o
   adicional por cima; o peso multiplica o preço por quilo do orçamento).
3. Importe de novo (outra venda) e aperte `Esc` no diálogo do lote. Esperado: só esse item fica de fora, com o aviso no
   fim, e os outros entram.

## 4. A reserva ao esvaziar a venda

1. Importe um orçamento de 1 item e aperte `F4` nele. Esperado: a venda fica vazia e, no ERP, a reserva some (o orçamento
   volta a "Aberto"); outro caixa pode importá-lo.

## 5. A reserva ao recuperar a suspensa

1. Importe um orçamento, suspenda a venda e, no ERP, use **"Liberar reserva"** no orçamento e altere o preço de um item.
2. Espere 1 a 2 minutos (o pull) e recupere a suspensa. Esperado: o caixa pergunta "Orçamento ORC… na venda recuperada"
   (foi alterado no ERP). `Esc` segue com os preços que estão na venda; repita e responda `S`: os itens do orçamento
   saem cancelados. Cancele a venda.

## 6. Fechamento

1. Feche o caixa (F11 › 3). Esperado: o orçamento salvo do passo 2 não aparece nas vendas nem no dinheiro esperado.

Volta de versão (só se algo der errado): a 0.16.1 não muda o banco da 0.16.0, então instalar a 0.16.0 por cima abre o
banco como está (o "Salvar como orçamento" some; um orçamento com "Nº pendente" sobe do mesmo jeito). O roteiro geral é
o `docs/implantacao/roteiro-volta-versao-pdv.md`.

## Coberto na sessão × neste roteiro × não coberto

| O quê | Na sessão | Neste roteiro |
|---|---|---|
| A atualização direta do banco da 0.16.0 (com venda pendente e a suspensa que importou um orçamento) e do 0.13.0 para a 0.16.1, sem migração nova | `AtualizacaoPdv0161Tests` | passo 1 |
| O 0.13.0, o 0.14.0, o 0.14.1, o 0.15.0 e o 0.16.0 instalados continuam vendendo com a API nova | matriz `compatibilidade.sh` (as cinco tags) | — |
| "Salvar como orçamento": o commit único, o número pendente, as recusas, a venda fora do fechamento, do F12 e da subida | `OrcamentoDaVendaTests`, `OrcamentoSalvoNoCaixaDadosTests`, `OrcamentoSalvoCaixaTelasTests` e o e2e `OrcamentoSalvoE2ETests` (salvo num caixa, o número volta, outro caixa importa e converte) | passo 2 |
| Os diálogos na importação, a reserva ao esvaziar e ao recuperar a suspensa | `OrcamentoVendaTests`, `OrcamentoDialogosTelasTests` | passos 3, 4 e 5 |
| O caixa que se acerta sozinho depois de uma restauração da nuvem (F3-B71) | `NuvemRestauradaTests` e o ensaio do `compatibilidade.sh` com as tags 0.13.0 e 0.14.0 | — (só numa restauração de verdade) |
| A impressora térmica de verdade (o orçamento salvo) | o layout simulado | passo 2 |
| O instalador | gerado e testado no Windows do GitHub pelo "PDV release" (D282) | passo 1 |
| O template de orçamento do ERP na térmica | — | **não está nesta versão** (F3-Q51 = D294; F3-B76) |
| Os testes do PDV no Windows, Smart App Control, permissões das pastas, AppMutex | — | **não coberto** (`roteiro-release-r5.md` › passo 1 e o roteiro do primeiro caixa) |
