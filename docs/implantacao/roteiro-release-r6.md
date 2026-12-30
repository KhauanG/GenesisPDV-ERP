# Roteiro manual da release R6 (PDV 0.17.0, F3-B68)

A R6 é a quarta versão do caixa da Fase 3: **a ressincronização em sombra**. Quando o ERP pede para o caixa baixar de
novo um grupo de cadastros (ou a nuvem é restaurada de um backup), o caixa baixa tudo numa cópia separada
(`pdv_ressinc.db`, ao lado do banco), **sem parar de vender**, e troca no fim; o cadastro que o ERP não manda mais para
a loja sai do caixa. Vem junto a impressão do orçamento salvo no caixa pelo template da loja (F3-B76). O que muda para o
operador e para o dono está nas notas curtas, `docs/implantacao/notas-versao-pdv-0.17.0.md`; nada a ligar
(`docs/implantacao/checklist-ligar-fase3.md` › R6). Este roteiro é o que só o Windows e a loja mostram; a sessão do
Claude já conferiu o resto (a tabela no fim).

Rode no **caixa da loja Treino**, antes de atualizar qualquer caixa que vende. Anote o resultado de cada número (ok, ou o
que apareceu) e mande a lista no chat: ela vai para o `docs/andamento.md`. **Os outros caixas só se atualizam depois do
roteiro aprovado.**

## Antes de começar (pré-requisitos)

1. **O roteiro do Velopack** (F3-Q33 (A), D293): o dono roda o `ROTEIRO.txt` do pacote do Google Drive no caixa da
   Treino **antes da R6**. Se ainda não rodou, rode antes deste roteiro e mande o resultado junto.
2. Os roteiros da R4 e da R5 (`roteiro-release-r4.md`, `roteiro-release-r5.md`) rodados e registrados no
   `docs/andamento.md`. Se ainda estiverem abertos, rode os passos que faltarem neste mesmo caixa, logo depois da
   instalação da 0.17.0 (passo 2; a 0.17.0 traz tudo das versões de antes), e mande os resultados juntos.
3. No ERP › PDVs/Terminais, anote a versão de cada caixa em uso.

## 0. A ordem da publicação (D119, D282, D295; SYNC 17.2: a API sempre antes do caixa)

1. O merge do PR-30 sobe a versão para 0.17.0. O **vigia** da VPS implanta a API sozinho, fora das 17h à meia-noite;
   a sessão acompanha e avisa o "ok". Nada muda nos caixas instalados no dia do merge.
2. O workflow **"PDV release"** cria sozinho o release `pdv-v0.17.0` (uns 20 a 40 minutos, D282), e o vigia o põe na
   página de download. **Sem o pre-release** (D295 (A), padrão até a confirmação do dono, enquanto nenhuma loja usa o
   Genesis): os caixas não se atualizam sozinhos, então a versão na página não muda nada no balcão. Quando a primeira
   loja entrar, voltam as D241 e D284 (pre-release até o roteiro aprovado).
3. **De reserva** (o Actions não rodou): a sessão prepara o release para o dono criar pelo site com
   `apps/pdv/instalador/linux-wine/preparar-release-manual.sh 0.17.0` e confere com `--conferir`. README do PDV ›
   Release pelo site do GitHub.

Se a API ainda não estiver no ar quando o caixa for atualizado, nada quebra: a 0.17.0 não depende de nada novo da API
(nenhum evento, chave ou campo novo). O passo 3 usa o "Ressincronizar" do ERP, que já existe.

## 1. Os testes do PDV no Windows (antes de instalar)

No PC Windows do dono, com o SDK do .NET 10 e o repositório no commit do merge:

1. `cd apps\pdv`
2. `dotnet test --solution GenesisPDV.slnx -c Release`

Esperado: tudo verde (os testes do e2e aparecem como pulados sem a API local; é o normal). Anote o total de
"succeeded". Os testes da sombra (`SombraRessincronizacaoTests`) medem a troca com 50 mil produtos: se o tempo dela
falhar só no Windows, mande a linha do erro (ela traz a medida).

## 2. Instalação por cima da versão do caixa

1. Na Treino, faça uma venda e **não** espere ela subir (tire o cabo de rede antes de pagar). Faça outra venda com um
   item e **suspenda** (`Ctrl+Espaço`). Feche **só o programa**, com o caixa aberto.
2. Baixe o `GenesisPDV-Setup-0.17.0.exe` e o `.exe.sha256` (do release no GitHub ou da página de download) e confira
   o sha256 (README do PDV › Instalar na loja).
3. Instale por cima (Avançar até o fim). Esperado: o instalador não pede para apagar nada.
4. Ponha o cabo de volta e abra o GenesisPDV. Esperado: o rodapé do login mostra **0.17.0**; o login entra com o mesmo
   usuário e PIN; a venda do passo 1 sobe sozinha; a suspensa continua na lista (`Ctrl+Shift+Espaço`); no ERP ›
   PDVs/Terminais o caixa aparece na **0.17.0** (depois de 1 a 2 minutos).
5. Na pasta de backups (Central › Backup) **não** há uma cópia nova "antes de atualizar o banco": a 0.17.0 não muda o
   banco da 0.16.x (vindo do 0.13.0 ao 0.15.0, há a cópia, como nas outras versões).

## 3. Ressincronizar o catálogo com uma venda aberta (o "pronto" do bloco)

1. No ERP › Cadastros, na loja Treino, crie uma **marca de teste** ("MARCA R6") e um produto de teste com ela. Espere
   1 a 2 minutos e confira no caixa que o produto aparece na pesquisa (`F2`).
2. No ERP, **tire a marca de teste do caixa sem excluí-la**: o jeito mais simples é desativar o produto de teste e a
   marca (se a tela pedir exclusão, use o produto de outra loja: cadastre um produto só para outra loja, confira que ele
   **não** aparece no caixa da Treino e pule para o 3.3). Anote o que fez.
3. No caixa, comece uma venda e bipe dois produtos comuns. **Não pague.**
4. No ERP › Terminais › o caixa da Treino › **Ressincronizar** › "Catálogo" › confirmar.
5. No caixa, com a venda aberta, bipe mais um produto a cada 10 segundos durante uns 2 minutos. Esperado: a venda segue
   normal, sem travar e sem mensagem de erro.
6. Na Central › aba 5 (ocorrências), espere aparecer **"Cadastros baixados de novo"** (de 1 a 5 minutos, conforme o
   tamanho do catálogo). Anote o que o detalhe mostra (linhas, removidas, preservadas, tempos: `troca_ms` é o tempo em
   que o caixa ficou travado, esperado bem abaixo de 1 segundo).
7. Pague a venda em dinheiro. Esperado: o cupom sai normal, com todos os itens; a venda sobe e aparece no ERP › Vendas
   com o mesmo total.
8. Pesquise (`F2`) pelo produto do 3.1. Esperado: se ele saiu do filtro, **não aparece mais**; os produtos comuns
   aparecem normalmente.
9. Na pasta do banco do caixa (Central › Backup › abrir a pasta; uma acima), **não** há `pdv_ressinc.db` depois de
   uns minutos (a cópia separada é apagada no fim).

## 4. O que é do caixa fica (vale e cliente novo)

1. Tire o cabo de rede. Emita um **vale avulso** (F11 › C) e cadastre um **cliente rápido** (F5 › Ins).
2. Ponha o cabo de volta e, **logo em seguida**, peça no ERP o Ressincronizar de **"Vales"** e de **"Pessoas"**.
3. Esperado: no caixa, o vale continua utilizável (consulte o saldo pelo `VC` + número) e o cliente continua na
   pesquisa do `F5`; no ERP, o vale e o cliente aparecem depois da sincronização.

## 5. Fechar o programa no meio (a queda)

1. Peça de novo o Ressincronizar de "Catálogo" e, **antes** de aparecer "Cadastros baixados de novo", feche o programa.
2. Abra de novo. Esperado: o caixa abre normal (o login não demora mais que o de sempre), vende normal e, alguns
   minutos depois, a ocorrência "Cadastros baixados de novo" aparece (ele retomou de onde parou).

## 6. Fechamento

1. Recupere a venda suspensa do passo 2.1 e pague ou cancele.
2. Feche o caixa (F11 › 3). Esperado: o fechamento não muda; as vendas dos passos 3 e 4 contam no dinheiro esperado.

## 7. Depois do roteiro aprovado: atualizar os outros caixas

1. Atualize os outros caixas, um de cada vez (passo 2, sem as vendas de teste).
2. **A mínima continua a da R4** (`implantar.sh pdv minima 0.15.0`): não suba a mínima para 0.17.0.

## Volta de versão (o caminho da R4, F3-B52c)

O caminho preferido é uma versão corrigida por cima. **A 0.17.0 não muda o banco da 0.16.x** (nenhuma migração), então
voltar um caixa da 0.16.x para a 0.16.1 **não usa o Restaurar backup** da `roteiro-volta-versao-pdv.md` › Situação 2 (a
cópia "antes de atualizar o banco" é de uma atualização mais antiga e perderia as vendas desde ela): envie tudo antes
(o passo 1 de lá), feche o programa e instale o `GenesisPDV-Setup-0.16.1.exe` por cima. O instalador avisa que o
computador já tem a 0.17.0, mais nova; só nesta volta, com o suporte, responda **Sim** (o aviso fala do banco
atualizado, o que não acontece da 0.16.x para a 0.17.0). A 0.16.1 abre o mesmo banco, e nada se perde. Uma ressincronização pela metade não atrapalha a 0.16.1: ela não lê a cópia separada nem as tabelas
provisórias, e atende o pedido do ERP pelo caminho dela (baixa por cima). A 0.17.0 instalada de novo limpa as sobras
na abertura. Vindo do 0.13.0 ao 0.15.0, a volta é a de sempre (a cópia "antes de atualizar o banco").

## Coberto na sessão × neste roteiro × não coberto

| O quê | Na sessão | Neste roteiro |
|---|---|---|
| Um `ressincronizar_fluxo` de `catalogo` com uma venda em andamento que ganha itens durante a cópia e na troca: nenhuma venda nem dado local perdido, o que saiu do filtro some, a fila de eventos intacta | `RessincronizacaoSombraTests` (Sync) e o ensaio `ReleaseR6E2ETests` (PDV desta árvore × API desta árvore, o décimo terceiro caixa do `servidor.ts`) | passo 3 |
| A queda em cada passo (antes e depois do commit da troca), a retomada e a limpeza na abertura | `SombraRessincronizacaoTests`, `RessincronizacaoSombraTests` | passo 5 |
| O vale e o orçamento criados no caixa ou com evento pendente preservados, e a versão do ERP aplicada depois; o cliente da venda aberta e o vale no pagamento dela | `RessincronizacaoSombraTests` | passo 4 |
| As tabelas só locais (`pessoas_locais`, `vendas_suspensas_locais`, `itens_venda_gelados`) e as de movimento intactas | `SombraRessincronizacaoTests` (o conteúdo antes e depois) | passos 4 e 6 |
| A troca com 50 mil produtos abaixo do teto de consulta | `SombraRessincronizacaoTests` (24 ms na sessão, Linux) | passo 3.6 (o `troca_ms` do catálogo da Treino) |
| Sem espaço no disco: o caminho de antes, com o aviso | `RessincronizacaoSombraTests` (a estimativa e o disco que enche no meio da cópia), `SombraRessincronizacaoTests` (a estimativa pelo fluxo) | — |
| A troca que falha no banco local: tenta de novo e desiste na terceira, com o aviso "Cadastros baixados por cima" | `RessincronizacaoSombraTests` | — |
| Dois fluxos marcados (o `ressincronizar` de todos): cada um na vez dele, sem descartar a sombra do outro | `RessincronizacaoSombraTests` | — |
| A nuvem restaurada no meio da sombra | `RessincronizacaoSombraTests`, `NuvemRestauradaTests` | — |
| O 0.13.0 ao 0.16.1 instalados continuam vendendo com a API nova | matriz `compatibilidade.sh` (as tags, agora com a `pdv-v0.16.1`) | — |
| A atualização direta do banco do 0.13.0 e da 0.16.1 com venda pendente na fila e o catálogo marcado | `AtualizacaoPdv0170Tests` | passo 2 |
| A volta à 0.16.1 com a troca por limpar e a sombra pela metade | `AtualizacaoPdv0170Tests` › volta | **não coberto** (só se precisar) |
| O orçamento salvo pelo template da loja | `OrcamentoSalvoCaixaTelasTests`, `TemplateTermicoVetoresTests` (F3-B76) | a impressora térmica de verdade: **não coberto** neste roteiro (o `roteiro-pdv-0.16.1.md` › salvar como orçamento serve) |
| O instalador | gerado e testado no Windows do GitHub pelo "PDV release" (D282); de reserva, gerado e conferido no Wine | passo 2 |
| Os testes do PDV no Windows | — | passo 1 |
| Smart App Control, permissões das pastas, AppMutex, o antivírus com o `pdv_ressinc.db` | — | **não coberto** (o roteiro do primeiro caixa) |
