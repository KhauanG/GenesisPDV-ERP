# Roteiro manual da release R4 (PDV 0.15.0, F3-B53)

A R4 é a segunda versão do caixa da Fase 3: **promoções, cliente novo no caixa, comodato de cascos, vales e trocas e a
baixa interna**, mais a versão mínima do caixa e a volta de uma atualização que falha. O que muda para o operador e para
o dono está nas notas curtas, `docs/implantacao/notas-versao-pdv-0.15.0.md`; a ordem do que ligar, no
`docs/implantacao/checklist-ligar-fase3.md`. Este roteiro é o que só o Windows e a loja mostram; a sessão do Claude já
conferiu o resto (a tabela no fim).

Rode no **caixa da loja Treino**, antes de atualizar qualquer caixa que vende. Anote o resultado de cada número (ok, ou o
que apareceu) e mande a lista no chat: ela vai para o `docs/andamento.md`. **Os outros caixas só se atualizam depois do
roteiro aprovado.**

## Antes de começar (pré-requisitos do plano)

1. O **roteiro da R3** (`roteiro-release-r3.md`) rodado e registrado. Se a loja vai direto do 0.13.0 para a 0.15.0, rode
   também os passos 3 a 6 da R3 (gelada, F8, complementos, lote, etiqueta, logotipo e crachá) neste mesmo caixa.
2. A **cópia do banco fora da VPS** (BV-B5) funcionando, com uma restauração ensaiada a partir dela: da R4 em diante a
   nuvem guarda o que o caixa não consegue reenviar (o vale emitido ou cancelado no ERP).
3. O **F3-B71** ("banco restaurado", PR próprio) em produção: sem ele, um banco restaurado deixaria os caixas com o
   cadastro velho.
4. No ERP › PDVs/Terminais, anote a versão de cada caixa em uso (0.13.0, 0.14.0 ou 0.14.1).

## 0. A ordem da publicação (D119, D282; SYNC 17.2: a API sempre antes do caixa)

1. O dono libera o merge do PR-27, **de preferência entre 17h e 22h** (horário de Brasília), para dar tempo de marcar o
   pre-release antes da meia-noite (passo 3). O **vigia** da VPS implanta a API sozinho (o merge desse horário entra
   depois da meia-noite); a sessão acompanha e avisa o "ok". No dia do merge nada muda nos caixas instalados: as formas
   de baixa interna continuam inativas e não se deixam ativar, e os relatórios dão os mesmos números.
   **Uma mudança no ERP já vale com a API nova, em todas as lojas:** no cancelamento pelo ERP de uma venda de caixa já
   fechado, a devolução ao cliente pode ser em **"Vale compra"** (D230). Só que esse vale só se gasta num caixa 0.15.0:
   a 0.13.0 e a 0.14.x escondem a forma "Vale". **Até a loja ter um caixa na 0.15.0, não escolha "Vale compra" no
   cancelamento pelo ERP de uma venda daquela loja** (use "Dinheiro do cofre", "Estorno no cartão" ou "Devolução por
   PIX"); se escolher sem querer, cancele o vale no ERP › Vendas › Vales e devolva de outro jeito. (D285, padrão até a
   confirmação do dono.)
2. O mesmo merge sobe a versão para 0.15.0, e o workflow **"PDV release"** cria sozinho o release `pdv-v0.15.0` (uns 20 a
   40 minutos, D282). **Os caixas não se atualizam sozinhos**: nenhum caixa muda enquanto o dono não instalar.
3. **O pre-release da Treino (D241; como fazer com a publicação automática: D284, padrão até a confirmação do dono):**
   assim que o release `pdv-v0.15.0` aparecer em *Releases* no GitHub, abra-o › lápis (**Edit**) › marque **"Set as a
   pre-release"** › **Update release**, **antes da meia-noite**. O vigia e a página de download ignoram o pre-release, e
   dentro da janela das 17h à meia-noite o vigia não publica o PDV: com o merge até as 22h, o release aparece até umas
   22h40 e sobra tempo. Um merge mais tarde (23h40, por exemplo) faz o release nascer já depois da meia-noite, e o vigia
   pode pôr a 0.15.0 na página antes da marca. **Se a marca não der tempo, marque mesmo assim:** marcar depois não tira
   a 0.15.0 da página na hora, e nada muda nas lojas (nenhum caixa se atualiza sozinho; os outros continuam esperando o
   roteiro, porque só o dono os atualiza). Baixe o instalador do caixa da Treino pelo próprio release (o `.exe` e o
   `.exe.sha256`), **mas só instale depois do "ok" da implantação da API** (passo 2), que a sessão avisa depois da
   meia-noite (`scripts/acompanhar-implantacao.sh`). Com o roteiro aprovado (passo 10), Edit › desmarque o pre-release ›
   Update release, e o vigia publica para todos.
4. **De reserva** (o Actions não rodou): a sessão prepara o release para o dono criar pelo site com
   `apps/pdv/instalador/linux-wine/preparar-release-manual.sh 0.15.0 --pre-release`; o `PASSO-A-PASSO.txt` traz os dois
   momentos (publicar marcado como pre-release e, com o roteiro aprovado, desmarcar), e a sessão confere cada um
   (`--conferir --pre-release`, depois `--conferir`). README do PDV › Release pelo site do GitHub e decisão 138.

Se a API ainda não estiver no ar quando um caixa for atualizado, nada quebra: a 0.15.0 diante da API antiga vende como a
0.14.x (sem as telas da R4) até falar com a API nova. Mas **o roteiro só vale com a API nova no ar**: os passos 3 a 7
dependem do que só ela anuncia, e diante da API antiga as telas da R4 não abrem sem que haja defeito.

## 1. Os testes do PDV no Windows (antes de instalar)

A CI do Windows está parada (D70). No PC Windows do dono, com o SDK do .NET 10 e o repositório no commit do merge:

1. `cd apps\pdv`
2. `dotnet test --solution GenesisPDV.slnx -c Release`

Esperado: tudo verde (os testes do e2e aparecem como pulados sem a API local; é o normal). Anote o total de "succeeded".

## 2. Instalação por cima da versão do caixa

**Só comece depois de a sessão avisar o "ok" da implantação da API** (o merge da noite entra depois da meia-noite; passo
0.1). Até lá, só o pre-release fica marcado (passo 0.3).

1. Na Treino, faça uma venda e **não** espere ela subir (tire o cabo de rede antes de pagar). **Feche o caixa** (F11 › 3)
   e o programa.
2. Baixe o `GenesisPDV-Setup-0.15.0.exe` e o `.exe.sha256` (da página de download ou, com o pre-release, do release no
   GitHub) e confira o sha256 (README do PDV › Instalar na loja).
3. Instale por cima (Avançar até o fim). Esperado: o instalador não pede para apagar nada; o banco, os backups e a
   ativação ficam.
4. Ponha o cabo de volta e abra o GenesisPDV. Esperado: o rodapé do login mostra **0.15.0**; o login entra com o mesmo
   usuário e PIN; a venda do passo 1 sobe sozinha (some de "pendentes" na Central › Sincronização) e aparece no ERP ›
   Vendas; no ERP › PDVs/Terminais o caixa aparece com a versão **0.15.0** (depois de 1 a 2 minutos).
5. **Feche e abra o programa uma vez.** As telas da R4 abrem quando o caixa conversa com a nuvem na abertura (antes disso
   ele vende como a 0.14.x; nada se perde).
6. Na pasta de backups do caixa (Central › Backup) há uma cópia "antes de atualizar o banco" de hoje.

## 3. Promoção

Com a chave `pdv.promocoes` ligada **só na loja Treino** (Configurações › PDV › a loja; a trava só confere os caixas da
loja) e uma promoção de teste ativa nela (Promoções › Nova: "leve 3 pague 2" num produto de teste):

1. Bipe 3 unidades do produto. Esperado: o desconto da promoção aparece sozinho na linha; o cupom mostra a promoção.
2. No ERP › Vendas, o item mostra o desconto da promoção.

## 4. Cliente novo no caixa

1. Numa venda, `F5`, digite um CPF de teste que ninguém tem e aperte `Ins`. Esperado: o "Novo cliente" abre com o CPF.
2. Digite o nome e Enter. Esperado: "Cliente … cadastrado e na venda."; pague.
3. No ERP › Pessoas, o cliente aparece (com o CPF); a venda está no nome dele.

## 5. Comodato (só depois do "ok" do contador)

Com a chave `pdv.vasilhame_comodato` ligada **só na Treino**:

1. Numa venda com o cliente do passo 4, bipe 2 retornáveis. Esperado: o diálogo dos cascos mostra "Emprestar".
2. Cascos trazidos 0, emprestar 2, Enter; pague. Esperado: os cascos não são cobrados; o **termo de empréstimo sai em 2
   vias** (assinatura do cliente e da loja; o documento mascarado).
3. No ERP › Pessoas › o cliente › Vendas e Financeiro: 2 cascos em comodato.
4. `F11` › V com o mesmo cliente: devolva os 2 cascos. Esperado: o saldo do cliente volta a 0.

## 6. Troca e vale

1. `Ctrl+Shift+T` na venda do passo 4 (ou pelo F12): sai o **cupom de troca** sem preços.
2. `Ctrl+T`, leia o cupom de troca, escolha 1 item e **vale-troca**. Esperado: o vale sai impresso com os **4 números de
   conferência**; a venda trocada não se cancela mais no F12.
3. Numa venda nova, pague com a forma **"Vale Compra"**: leia o código do vale e digite os 4 números. Esperado: aceito; o
   resto em dinheiro; o cupom mostra o saldo do vale.
4. No ERP › Vendas › Vales, o vale aparece com o saldo zerado (ou o que sobrou); no detalhe da venda de origem, a troca.
5. `F11` › C: emita um vale-compra avulso, resgate o saldo dele em dinheiro (a gaveta abre) e confira no ERP.

## 7. Baixa interna e o cancelamento dela

Só com **todos** os caixas da loja Treino na 0.15.0 (o ERP recusa antes):

1. No ERP › Formas de pagamento, ative **"Avarias"** só na loja Treino (Lojas: Treino). Esperado: grava; com um caixa
   abaixo da 0.15.0 na loja, o ERP recusa com a lista dos caixas.
2. No caixa (depois de 1 a 2 minutos, ou ao reabrir), bipe 1 produto de teste e aperte F10. Esperado: "Avarias
   (supervisor)" na lista das formas.
3. Escolha "Avarias", digite o motivo ("Lata amassada no estoque") e, se pedir, o supervisor libera. Esperado: sai o
   comprovante **"BAIXA INTERNA — NÃO É DOCUMENTO FISCAL"** (itens, motivo, operador, quem liberou); a gaveta não abre.
4. Tente uma baixa com desconto à mão (F6): recusada com o motivo na tela.
5. No ERP › Vendas, a baixa aparece marcada "Baixa interna", fora dos totais; o Início e os relatórios de venda não
   mudam; no ERP › Estoque, a saída está como `BAIXA_INTERNA`.
6. No caixa, F12 › a baixa › `Ctrl+Del`, motivo e o gerente libera. Esperado: só "Cancelar a baixa (nada sai da gaveta)";
   a gaveta não abre; no ERP a venda fica cancelada e o produto volta ao estoque.

## 8. Fechamento

1. Feche o caixa (F11 › 3). Esperado: "Avarias" **não aparece** na contagem (nem com zero); o dinheiro esperado não conta
   a baixa; o resumo do dia tem a linha "Baixa interna", fora do total e do ticket.

## 9. Volta de versão (só se algo der errado)

O caminho preferido é uma versão corrigida por cima. Se for preciso voltar o caixa para a 0.14.x, siga o
`docs/implantacao/roteiro-volta-versao-pdv.md` (com a mínima já marcada, `--desfazer` antes de voltar um caixa).

## 10. Depois do roteiro aprovado: atualizar os outros caixas, a mínima e ligar

1. Desmarque o pre-release (passo 0.3), se ele ainda estiver marcado.
2. Atualize os outros caixas, um de cada vez (passo 2, sem a venda de teste).
3. Com **todos** os caixas na 0.15.0 (ERP › PDVs/Terminais), na VPS: `implantar.sh pdv minima 0.15.0` (F3-B52c). Daí em
   diante, um caixa reinstalado com um instalador antigo não ativa.
4. Ligue os recursos na ordem do `checklist-ligar-fase3.md`.

## Coberto na sessão × neste roteiro × não coberto

| O quê | Na sessão | Neste roteiro |
|---|---|---|
| A API anuncia o `venda.finalizada` `[1, 2, 3]` (a v2 continua), o `vasilhame.movimentado` `[1, 2]` e os tipos novos na v1 | `contratos-eventos.spec.ts`, `versoes-eventos.test.ts` e os testes de cada tipo | — |
| Promoção, cliente novo, comodato (o empréstimo na venda e a baixa no `F11` › V, com o excedente como devolução comum), troca, vale, o crédito de casco em vale e a baixa interna com o cancelamento, aplicados na nuvem (o `venda.finalizada` v3 e o `vasilhame.movimentado` v2 que o PDV monta, passando pelos handlers) | ensaio `ReleaseR4E2ETests` (PDV desta árvore × API desta árvore) | passos 3 a 7 |
| A trava das chaves `pdv.promocoes` e `pdv.vasilhame_comodato` (o ERP recusa ligar com caixa ativo abaixo da 0.15.0) | integração do F3-B12 (`parametros-pdv.test.ts`, "trava dura por versão"); o ensaio liga as chaves antes de existir caixa | passos 3 e 5 (ligar só na Treino) |
| O 0.13.0, o 0.14.0 e o 0.14.1 instalados continuam vendendo com a API nova (a v3 anunciada; o 0.14.x continua na v2), com a promoção, o vale, as chaves ligadas e a forma "Avarias" ativa descendo no pull | matriz `compatibilidade.sh` (as três tags) | — |
| A atualização direta do banco do 0.13.0 e do 0.14.x para a 0.15.0 com venda pendente na fila | `AtualizacaoReleaseR4Tests`, `MigracaoTrocasValesTests` e as demais | passo 2 |
| A migração do banco que falha volta ao banco de antes | `VoltaMigracaoTests` (F3-B52c) | — |
| A volta à versão anterior com o PDV da tag re-hidratando as vendas da v3 | — | **não coberto** (passo 9, só se precisar) |
| O instalador | gerado e testado no Windows do GitHub pelo "PDV release" (D282); de reserva, gerado e conferido no Wine | passo 2 |
| Os testes do PDV no Windows | — | passo 1 |
| Impressora térmica de verdade (termo em 2 vias, vale, cupom de troca, comprovante da baixa) | os layouts simulados (goldens) | passos 5 a 7 |
| Gaveta que não abre na baixa e no cancelamento dela | o movimento de caixa conferido | passos 7 e 8 |
| Smart App Control, permissões das pastas, AppMutex | — | **não coberto** (o roteiro do primeiro caixa) |
