# Roteiro manual da release R5 (PDV 0.16.0, F3-B65)

A R5 é a terceira versão do caixa da Fase 3: **o orçamento do ERP importado no caixa** (o `F9` e o ORC + número), com a
reserva do orçamento para o caixa, o desconto do orçamento fora do limite do operador e o orçamento "Convertido" no ERP
depois do pagamento. O que muda para o operador e para o dono está nas notas curtas,
`docs/implantacao/notas-versao-pdv-0.16.0.md`; a ordem do que ligar, no `docs/implantacao/checklist-ligar-fase3.md` › R5.
Este roteiro é o que só o Windows e a loja mostram; a sessão do Claude já conferiu o resto (a tabela no fim).

Rode no **caixa da loja Treino**, antes de atualizar qualquer caixa que vende. Anote o resultado de cada número (ok, ou o
que apareceu) e mande a lista no chat: ela vai para o `docs/andamento.md`. **Os outros caixas só se atualizam depois do
roteiro aprovado.**

## Antes de começar (pré-requisitos)

1. O **roteiro da R4** (`roteiro-release-r4.md`) rodado e registrado no `docs/andamento.md`. **Hoje ainda está aberto**
   (nenhum resultado registrado até o F3-B65): rode os passos 1 a 8 da R4 neste mesmo caixa, logo depois da instalação
   da 0.16.0 (passo 2 abaixo; a 0.16.0 traz tudo da 0.15.0), e mande os dois resultados juntos. Se a loja vai direto do
   0.13.0, rode também os passos 3 a 6 da R3 (`roteiro-release-r3.md`).
2. Também continuam abertos da R4: o **F3-B71** ("banco restaurado", ainda não feito: entra no PR-30 ou num PR próprio
   logo depois deste) e a **cópia do banco fora da VPS** (BV-B5) com uma restauração ensaiada. Da R5 em diante a nuvem
   guarda também o orçamento e a reserva dele, que o caixa não reenvia: sem os dois, um banco restaurado perderia os
   orçamentos do dia. Enquanto nenhuma loja usa o Genesis (D286), isso não segura a Treino; segura as lojas (passo 9).
3. No ERP › PDVs/Terminais, anote a versão de cada caixa em uso (0.13.0, 0.14.0, 0.14.1 ou 0.15.0).

## 0. A ordem da publicação (D119, D282, D284, D286; SYNC 17.2: a API sempre antes do caixa)

1. O merge do PR-29 pode sair de dia (D286: nenhuma loja usa o Genesis ainda). O **vigia** da VPS implanta a API
   sozinho, fora das 17h à meia-noite (5 a 15 minutos depois de um merge de dia; um merge depois das 17h entra depois da
   meia-noite); a sessão acompanha e avisa o "ok". No dia do merge nada muda nos caixas instalados: o `F9` continua
   bipando, porque "Orçamento PDV" nasce desligado e só a 0.16.0 tem a tela. **No ERP, os orçamentos já valem desde
   o PR-29**: cadastro, impressão, "Copiar texto", converter em venda e liberar reserva (Vendas › Orçamentos).
2. O mesmo merge sobe a versão para 0.16.0, e o workflow **"PDV release"** cria sozinho o release `pdv-v0.16.0` (uns 20 a
   40 minutos, D282). **Os caixas não se atualizam sozinhos**: nenhum caixa muda enquanto o dono não instalar.
3. **O pre-release da Treino (D284; suspenso pela D295 enquanto nenhuma loja usa o Genesis: a versão vai direto para a
   página, e este passo volta quando a primeira loja entrar):** assim que o release `pdv-v0.16.0` aparecer em *Releases* no GitHub, abra-o › lápis
   (**Edit**) › marque **"Set as a pre-release"** › **Update release**. Com o merge de dia, o vigia pode pôr a 0.16.0 na
   página de download antes da marca (D286); sem loja usando o Genesis, isso não muda nada no balcão, e a marca vale
   assim mesmo (o vigia e a página ignoram o pre-release a partir da próxima volta). Baixe o instalador do caixa da
   Treino pelo próprio release (o `.exe` e o `.exe.sha256`), **mas só instale depois do "ok" da implantação da API**
   (passo 0.1). Com o roteiro aprovado (passo 9), Edit › desmarque o pre-release › Update release, e o vigia publica para
   todos.
4. **De reserva** (o Actions não rodou): a sessão prepara o release para o dono criar pelo site com
   `apps/pdv/instalador/linux-wine/preparar-release-manual.sh 0.16.0 --pre-release`; o `PASSO-A-PASSO.txt` traz os dois
   momentos (publicar marcado como pre-release e, com o roteiro aprovado, desmarcar), e a sessão confere cada um
   (`--conferir --pre-release`, depois `--conferir`). README do PDV › Release pelo site do GitHub.

Se a API ainda não estiver no ar quando um caixa for atualizado, nada quebra: a 0.16.0 diante da API antiga vende como a
0.15.0 (o `F9` bipa mesmo com a chave ligada) até falar com a API nova. Mas **o roteiro só vale com a API nova no ar**:
os passos 3 a 7 dependem do que só ela anuncia.

## 1. Os testes do PDV no Windows (antes de instalar)

A CI do Windows está parada (D70). No PC Windows do dono, com o SDK do .NET 10 e o repositório no commit do merge:

1. `cd apps\pdv`
2. `dotnet test --solution GenesisPDV.slnx -c Release`

Esperado: tudo verde (os testes do e2e aparecem como pulados sem a API local; é o normal). Anote o total de "succeeded".

## 2. Instalação por cima da versão do caixa

**Só comece depois de a sessão avisar o "ok" da implantação da API** (passo 0.1).

1. Na Treino, faça uma venda e **não** espere ela subir (tire o cabo de rede antes de pagar). Faça outra venda com um
   item e **suspenda** (`Ctrl+Espaço`). Feche **só o programa**, com o caixa aberto (com a venda suspensa o caixa não
   fecha, e é ela que o passo 4 confere).
2. Baixe o `GenesisPDV-Setup-0.16.0.exe` e o `.exe.sha256` (do release no GitHub, com o pre-release, ou da página de
   download) e confira o sha256 (README do PDV › Instalar na loja).
3. Instale por cima (Avançar até o fim). Esperado: o instalador não pede para apagar nada; o banco, os backups e a
   ativação ficam.
4. Ponha o cabo de volta e abra o GenesisPDV. Esperado: o rodapé do login mostra **0.16.0**; o login entra com o mesmo
   usuário e PIN; a venda do passo 1 sobe sozinha (some de "pendentes" na Central › Sincronização) e aparece no ERP ›
   Vendas; a venda suspensa continua na lista (`Ctrl+Shift+Espaço`), com o item; no ERP › PDVs/Terminais o caixa aparece
   com a versão **0.16.0** (depois de 1 a 2 minutos).
5. **Feche e abra o programa uma vez.** O orçamento no caixa abre quando o caixa conversa com a nuvem na abertura (antes
   disso ele vende como a 0.15.0; nada se perde).
6. Na pasta de backups do caixa (Central › Backup) há uma cópia "antes de atualizar o banco" de hoje.
7. Rode agora os passos 1 a 8 do roteiro da R4 (pré-requisito 1) neste caixa, se ainda não foram rodados.

## 3. Ligar o orçamento só na Treino

1. No ERP › Cadastros › Configurações › aba PDV, na loja **Treino**, ligue **"Orçamento PDV"** e grave. Esperado: grava;
   se houver caixa da Treino abaixo da 0.16.0, a tela avisa "N caixas desatualizados" (só aviso, não trava).
2. Na mesma aba PDV, na tabela de atalhos logo abaixo, a linha **F9 "Pedidos/Orçamentos"** aparece habilitada. Se o `F9`
   já estava ocupado por outra ação, a chave grava e a tecla não: troque a tecla daquela ação (na mesma tabela) e grave a
   chave de novo.
3. No ERP › Vendas › Orçamentos, crie um orçamento de teste na Treino: 3 unidades de um produto comum (sem complemento,
   lote, balança, variação ou combo), um cliente de teste e um desconto de R$ 1,00 no total. Anote o número.

## 4. Importar pelo F9 e pagar

1. No caixa (depois de 1 a 2 minutos, ou ao reabrir), aperte `F9`. Esperado: abre "Pedidos e orçamentos", com o
   orçamento do passo 3.3 na lista dos abertos.
2. Escolha o orçamento (setas e Enter). Esperado: os 3 itens entram com o preço do orçamento; o desconto de R$ 1,00
   aparece no total; o cliente e as observações vêm junto.
3. No ERP › Vendas › Orçamentos, o orçamento mostra **"Reservado pelo caixa NN"** (o número deste caixa).
4. Pague em dinheiro. Esperado: o cupom sai normal; no ERP, o orçamento fica **"Convertido"**, com a venda; a venda tem o
   mesmo total do caixa e mostra o orçamento.

## 5. Importar pelo ORC + número e cancelar

1. Crie no ERP outro orçamento de teste (1 item) e anote o número.
2. No caixa, digite **ORC** e o número no campo do produto (ex.: `ORC00321`) e Enter. Esperado: o orçamento entra; no
   ERP, "Reservado pelo caixa NN".
3. Cancele a venda inteira (`Shift+F4`, com o motivo). Esperado: no ERP, a reserva some (o orçamento volta a
   "Aberto"), e outro caixa pode importá-lo.

## 6. Tirar o orçamento da venda e a reserva em outro caixa

1. Importe de novo o orçamento do passo 5 e bipe mais 1 produto avulso.
2. `F9` › `Ctrl+Del` (tirar o orçamento). Esperado: os itens do orçamento saem cancelados, o avulso fica; sem a
   permissão de cancelar item, o supervisor libera; no ERP, a reserva some.
3. **Se houver um segundo caixa na Treino na 0.16.0:** importe o orçamento num caixa e tente o mesmo número no outro.
   Esperado: o segundo recusa com "Orçamento … está em uso no caixa N: termine ou cancele
   a venda lá". Cancele a venda do primeiro.
4. **Sem internet** (tire o cabo): importe o orçamento pelo `F9`. Esperado: entra com o aviso "Sem resposta da nuvem: o
   orçamento entrou sem a reserva"; pague, ponha o cabo de volta e confira no ERP o orçamento "Convertido" depois da sincronização.

## 7. "Nº do orçamento" no início da venda (opcional)

1. No ERP › Cadastros › Configurações › aba Vendas, na Treino, ligue **"Solicita o número do orçamento ao iniciar a venda"** e grave.
2. No caixa, comece uma venda bipando um produto. Esperado: abre "Nº do orçamento"; Enter vazio segue a venda sem
   orçamento; um número válido importa o orçamento.
3. Desligue a chave de novo (se a Treino não for usar).

## 8. Fechamento

1. Recupere a venda suspensa do passo 2.1 (`Ctrl+Shift+Espaço`) e pague ou cancele (`Shift+F4`): com ela suspensa, o
   caixa não fecha.
2. Feche o caixa (F11 › 3). Esperado: o fechamento não muda por causa do orçamento; as vendas dos passos 4 e 6.4 contam
   no dinheiro esperado.

## 9. Depois do roteiro aprovado: atualizar os outros caixas e ligar

1. Desmarque o pre-release (passo 0.3), se ele ainda estiver marcado.
2. Antes das lojas: o roteiro da R4 registrado, o F3-B71 em produção e a cópia fora da VPS com a restauração ensaiada
   (pré-requisitos 1 e 2).
3. Atualize os outros caixas, um de cada vez (passo 2, sem as vendas de teste).
4. **A mínima continua a da R4** (`implantar.sh pdv minima 0.15.0`, com todos os caixas na 0.15.0 ou acima): nenhuma
   chave desta versão muda preço num caixa antigo, e as duas do orçamento só avisam. Não suba a mínima para 0.16.0.
5. Ligue "Orçamento PDV" nas lojas que fazem orçamento, na ordem do `checklist-ligar-fase3.md` › R5.

Volta de versão (só se algo der errado): o caminho preferido é uma versão corrigida por cima. Se a atualização do banco
falhar, o caixa volta sozinho ao banco de antes e pede para instalar de novo a versão anterior (nada se perde). Para
voltar um caixa à 0.15.0 à mão, siga o `docs/implantacao/roteiro-volta-versao-pdv.md`.

## Perguntas ao dono

Responda com o número e a letra (ex.: "1A, 2A"). As letras são as mesmas das tabelas de perguntas do
`docs/planos/fase3-plano.md` (F3-Q33 e F3-Q49), onde a resposta é registrada.

**Respondidas pelo dono em 29/12/2026: 1A e 2A** ("Sim, A nas quatro"; D293 e D291).

**1. Como atualizar os caixas (F3-Q33, de volta pela D268).** O roteiro do Velopack no Windows (F3-B8: o `ROTEIRO.txt`
do `velopack-spike-roteiro.zip`, num Windows com a conta comum) não foi rodado até esta release. Pela D268, a pergunta
volta ao dono:

- **★(A) Velopack: rodar o roteiro agora, no caixa da Treino, antes da R6 (PDV 0.17.0).** A sessão manda o zip e o
  `.sha256` de novo; são uns 20 minutos. Se der certo, a passagem para a atualização automática é a versão seguinte à que
  estiver nas lojas (D268), com uma instalação manual em cada caixa e, daí em diante, as versões chegando sozinhas, sem
  senha de administrador, só com o caixa livre. Recomendada: nenhuma loja usa o Genesis ainda (D286), e é a hora mais
  barata de provar a passagem, antes de haver caixas para visitar.
- **(B) Atualizar por um serviço do Windows**, mantendo o instalador de hoje (pede administrador na instalação e roda com
  privilégio).
- **(C) Continuar manual, só com o aviso de versão:** os caixas continuam pelo instalador de hoje, um de cada vez, com o
  aviso de versão do ERP e a versão mínima.

Com (B) ou (C), o protótipo do Velopack sai do repositório (D268) e o item da Definição de pronto sobre a atualização
automática muda no roadmap (o PR-22 não é feito). Até a resposta, nada muda: os caixas seguem pelo instalador, e o
protótipo fica no repositório sem uso.

**2. Publicar a 0.16.0 sem o "Salvar como orçamento" (F3-Q49, D291).** O plano prometia a R5 com o orçamento completo no
caixa (o F3-B63 antes do F3-B65), mas o F3-B63 ficou feito em parte: **falta** o "Salvar como orçamento" (criar e
imprimir o orçamento no caixa; o critério nº 3 da PDV 24.3, "orçamento criado no PDV aparece em Vendas › Orçamentos do
ERP", não é cumprido), os diálogos de complemento, lote e balança (e variação, combo e preço digitado) na importação (o
item fica de fora, com o aviso, e o operador o passa à mão), soltar a reserva ao esvaziar a venda e renovar a reserva ao
recuperar a venda suspensa. **O merge do PR-29 publica a 0.16.0 sozinho** (D282: ele sobe a `<Version>`):

- **★(A) Seguir: a 0.16.0 sai como está, e o resto do F3-B63 vem numa 0.16.1** (um PR próprio logo depois, com o
  roteiro dele na Treino), com mais uma instalação em cada caixa. Recomendada: nenhuma loja usa o Genesis ainda (D286),
  então a instalação a mais custa pouco, e importar o orçamento do ERP já é útil sozinho.
- **(B) Segurar a R5:** o merge do PR-29 espera o resto do F3-B63 entrar no próprio PR (o release só sai com tudo).

Respondida pelo dono em 29/12/2026: (A).

## Coberto na sessão × neste roteiro × não coberto

| O quê | Na sessão | Neste roteiro |
|---|---|---|
| A API anuncia o `orcamento.criado_no_caixa` e o `orcamento.convertido` na v1 (os dois juntos; os outros tipos como estavam) | `contratos-eventos.spec.ts`, `versoes-eventos.test.ts` e `orcamentos-eventos-online.test.ts` | — |
| O orçamento do ERP importado pelo ORC + número e pelo `F9` (escolhido na lista dos abertos com as setas e o Enter, sem digitar), com o desconto do orçamento, a reserva do caixa, o pagamento, o `orcamento.convertido` depois do `venda.finalizada` e o orçamento "Convertido" na venda; o cancelamento que solta a reserva | ensaio `ReleaseR5E2ETests` (PDV desta árvore × API desta árvore, o oitavo caixa do `servidor.ts`) | passos 4 e 5 |
| Tirar o orçamento (`F9` › `Ctrl+Del`), a reserva de outro caixa, o fallback sem internet, a pergunta do início | `OrcamentoVendaTests`, `OrcamentoVendaDadosTests`, `OrcamentoCaixaTelasTests`, `ConsultasOnlineTests` | passos 6 e 7 |
| O 0.13.0, o 0.14.0, o 0.14.1 e o 0.15.0 instalados continuam vendendo com a API nova, com "Orçamento PDV" ligado e os orçamentos aberto, reservado, convertido e excluído descendo no pull | matriz `compatibilidade.sh` (as quatro tags; o `conferir-compatibilidade.ts` exige os quatro estados) | — |
| A atualização direta do banco do 0.13.0, do 0.14.x e do 0.15.0 para a 0.16.0 com venda pendente na fila e venda suspensa (a suspensa desde o 0.14.x) | `AtualizacaoReleaseR5Tests` | passo 2 |
| A migração do banco que falha (a `OrcamentosCaixa`, com a falha de propósito) volta ao banco de antes, e a inicialização seguinte termina | `AtualizacaoReleaseR5Tests` › volta e `VoltaMigracaoTests` (F3-B52c) | — |
| A volta à versão anterior com o PDV da tag | — | **não coberto** (só se precisar) |
| O instalador | gerado e testado no Windows do GitHub pelo "PDV release" (D282); de reserva, gerado e conferido no Wine | passo 2 |
| Os testes do PDV no Windows | — | passo 1 |
| Impressora térmica de verdade (o cupom da venda com orçamento) | os layouts simulados (goldens) | passo 4 |
| O "Salvar como orçamento" no caixa | — | **não está nesta versão** (o resto do F3-B63; pela F3-Q49 = D291 (A), veio na 0.16.1: `roteiro-pdv-0.16.1.md`) |
| Smart App Control, permissões das pastas, AppMutex | — | **não coberto** (o roteiro do primeiro caixa) |
