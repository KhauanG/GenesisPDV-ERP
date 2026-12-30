# Roteiro manual da release R3 (PDV 0.14.0, F3-B30)

A R3 é a primeira versão do caixa da Fase 3: o **balcão** (suspender a venda, complementos, lote, etiqueta de balança e
peso digitado, gelada, F8 atacado, consulta e tabela de preços, crachá, logotipo no cupom, vendedor). O que muda para o
operador e para o dono está nas notas curtas, `docs/implantacao/notas-versao-pdv-0.14.0.md`. Este roteiro é o que só o
Windows e a loja mostram; a sessão do Claude já conferiu o resto (a tabela no fim).

Rode no **caixa da loja Treino** ou no **PC Windows do dono**, antes de instalar no caixa que vende. Anote o resultado de
cada número (ok, ou o que apareceu) e mande a lista no chat: ela vai para o corpo do PR e o `docs/andamento.md`.

## 0. A ordem da publicação (D119, D120; SYNC 17.2: a API sempre antes do caixa)

1. O dono libera o merge do PR-21. O **vigia** da VPS implanta a API sozinho (fora das 17h à meia-noite); a sessão
   acompanha e avisa o "ok".
2. **Só depois do "ok" da API**, o dono cria o release `pdv-v0.14.0` pelo site do GitHub com os dois arquivos e o
   `PASSO-A-PASSO.txt` que a sessão manda (gerados pelo `apps/pdv/instalador/linux-wine/preparar-release-manual.sh
   0.14.0`, README do PDV › Release pelo site do GitHub). A sessão confere o release com `--conferir`.
3. O vigia põe o 0.14.0 na página de download. Daí em diante o caixa novo baixa o 0.14.0.

Se a API ainda não estiver no ar quando o caixa for atualizado, nada quebra: o 0.14.0 diante da API antiga continua
vendendo como o 0.13.0 (sem as telas novas) até falar com a API nova.

## 1. Os testes do PDV no Windows (antes de instalar)

A CI do Windows está parada (D70). No PC Windows do dono, com o SDK do .NET 10 e o repositório no commit do merge:

1. `cd apps\pdv`
2. `dotnet test --solution GenesisPDV.slnx -c Release`

Esperado: tudo verde (os testes do e2e aparecem como pulados sem a API local; é o normal). Anote o total de "succeeded".

## 2. Instalação por cima do 0.13.0

1. Baixe o `GenesisPDV-Setup-0.14.0.exe` e o `.exe.sha256` da página de download e confira o sha256 (README do PDV ›
   Instalar na loja). **Feche o caixa** (F11 › 3) antes de instalar.
2. Instale por cima (Avançar até o fim). Esperado: o instalador não pede para apagar nada; o banco, os backups e a
   ativação ficam.
3. Abra o GenesisPDV. Esperado: o rodapé do login mostra **0.14.0**; o login entra com o mesmo usuário e PIN; no ERP ›
   PDVs/Terminais o caixa aparece com a versão **0.14.0** (depois de 1 a 2 minutos) e sem o aviso de caixa
   desatualizado.
4. Esperado também: a primeira abertura demora um pouco mais (o caixa atualiza o banco local e baixa de novo o
   catálogo, os cadastros e a operação uma vez só); as vendas antigas continuam no F12 e na Central › Vendas.
5. **Caixa novo, ativado pela primeira vez já no 0.14.0:** depois da carga inicial, **feche e abra o programa uma vez**.
   As telas novas abrem quando o caixa conversa com a nuvem na abertura do programa; antes disso ele vende como o
   0.13.0 (nada se perde). O caixa atualizado por cima (o passo 3) não precisa.

## 3. Uma venda do balcão (com o leitor e a impressora de verdade)

Use produtos de teste (inventados) cadastrados no ERP: uma lata com o **acréscimo de gelada** da loja e um **preço de
atacado**; uma porção com um grupo de **complementos**; um produto com **Solicita Lote PDV** e um lote cadastrado; um
produto **pesável** (unidade KG, Balança: Tipo = Peso, com PLU) e uma etiqueta impressa pela balança da loja.

1. Bipe a lata e aperte **Alt+G**. Esperado: o preço sobe o acréscimo e a linha diz GELADO.
2. Aperte **F8**. Esperado: "PREÇO ATACADO" na tela; a lata no preço de atacado mais a gelada. (Quem não tem a permissão
   chama o supervisor.)
3. Bipe a porção. Esperado: abre a escolha dos complementos; escolha pelo número e Enter. A linha mostra os
   complementos embaixo.
4. Bipe o produto com lote. Esperado: a lista dos lotes (o que vence primeiro em cima); Enter escolhe.
5. Bipe o pesável pelo código (não a etiqueta). Esperado: "Peso (kg)"; digite o peso e Enter.
6. Passe a **etiqueta da balança**. Esperado: o item entra com o valor impresso na etiqueta, sem perguntar o peso.
7. **Ctrl+Espaço** suspende a venda; bipe outro item, pague; **Ctrl+Shift+Espaço** mostra a suspensa; Enter a recupera;
   pague em dinheiro. Esperado: as duas vendas no ERP › Vendas, sem erro em PDVs/Terminais › Eventos com erro.
8. No ERP › Vendas, abra a venda do passo 6: atacado, o lote, "peso digitado" no item do passo 5 e "etiqueta" no do 6.

## 4. Logotipo no cupom

1. No ERP › Lojas › a loja › Anexos, **envie de novo** o logotipo (o enviado antes desta versão não tem a variante do
   cupom; a tela avisa). PNG de fundo branco.
2. No caixa, saia da venda e volte (ou faça o login de novo). Faça uma venda. Esperado: o cupom sai com o logotipo no
   alto, em preto e branco, sem cortar nas laterais (papel de 80 mm e, se a loja tiver, 58 mm).
3. Tire o cabo de rede e faça outra venda. Esperado: o cupom continua com o logotipo (ele fica guardado no caixa).

## 5. Crachá do supervisor

1. No ERP › Usuários › o supervisor › **Imprimir crachá** (folha A4) ou no caixa pela Central › Impressora e gaveta ›
   F10 "Imprimir meu crachá".
2. Na liberação de uma ação (ex.: cancelar um item sem a permissão), **passe o crachá no leitor** no campo do usuário.
   Esperado: o foco vai sozinho ao PIN; com o PIN certo, libera. Errar o PIN 5 vezes bloqueia, como sempre.
3. Passe o crachá no campo do código da venda. Esperado: "Crachá não vende…", nada incluído.
4. Anote se o leitor leu de primeira (a velocidade do "teclado" do leitor é o que só o Windows mostra).

## 6. Consulta e tabela de preços

1. **Ctrl+L**: bipe um produto. Esperado: os preços (varejo, loja, atacado, faixas) sem mexer na venda.
2. **Ctrl+P**: filtre uma categoria e imprima. Esperado: a lista impressa confere com a tela (48 colunas).

## 7. Desempenho de referência (PDV 32.4)

Com o catálogo da loja (cerca de 1,7 mil produtos), anote:

1. Do clique no ícone até a tela do login (meta: menos de 5 s).
2. Do bipe até a linha na tela (meta: menos de 150 ms; anote "instantâneo" ou "demora").
3. A pesquisa F2 por um texto (meta: menos de 300 ms) e o Ctrl+L (a mesma ordem).
4. Do Enter do pagamento até o caixa livre (meta: menos de 1 s, sem NFC-e).

## 8. Depois da R3: o que o dono já decidiu ligar e o que fica a critério dele

Com **todos** os caixas da loja no 0.14.0, o dono aplica pelo ERP (Cadastros › Configurações › aba Parâmetros) o que
já decidiu:

1. **Foto do produto** no painel do item e na consulta (`pdv.exibe_foto_produto` = Sim): pela D101 (F3-Q31 = A) o
   dono decidiu ligar na Ice Beer; a D138 (item 8) só deixou o "ligar" para depois da R3. Esperado: o produto com foto
   mostra a foto no painel; o sem foto, nada.
2. **Limite de vendas suspensas** (`pdv.limite_venda_em_aberto` = 3): a sugestão da D15 (F3-Q27 = A) para a Ice
   Beer. Esperado: a quarta suspensão no mesmo caixa é recusada com o aviso do limite.

Continua desligado (ou sem limite) até o dono mudar, a critério dele:

- **Limite de valor da venda** (`pdv.limite_valor_venda`): vazio = sem limite (a sugestão da D15 é deixar vazio).
- **Chaves do vendedor** (força escolha no primeiro item, solicita na finalização e atendente; D28, D81). O **F7 não
  tem chave**: aparece sozinho com um usuário marcado "É vendedor" na loja, e a venda começa com o operador quando ele
  é vendedor da loja (D142 item 6). Quem não quer o vendedor no caixa desmarca o "É vendedor" antes de atualizar.
- **Balança serial** no caixa (D129): roteiro próprio, `docs/implantacao/roteiro-balanca-serial.md`.

As chaves que mudam o preço ou o pagamento (promoções e comodato) e as formas de baixa interna chegam na R4 (PDV
0.15.0); o ERP só as deixa ligar (as formas, ativar) com **todos** os caixas ativos da loja na versão que as entende. O
vale como pagamento não tem chave nem trava (D225): aparece com a forma "Vale Compra" ativa, e o caixa antigo a esconde
(a ordem de ligar está no `checklist-ligar-fase3.md`).

## Coberto na sessão × neste roteiro × não coberto

| O quê | Na sessão | Neste roteiro |
|---|---|---|
| A API anuncia o `venda.finalizada` v2 e o 0.14.0 grava a v2 | ensaio `ReleaseR3E2ETests` (PDV desta árvore × API desta árvore) | — |
| A venda com complemento, lote, etiqueta, peso digitado, gelada, F8 e vendedor aplicada na nuvem | ensaio `ReleaseR3E2ETests` (detalhe do ERP, baixa do molho, auditorias) | passo 3 |
| O 0.13.0 instalado continua vendendo com a API nova | matriz `compatibilidade.sh pdv-v0.13.0` | — |
| A atualização do banco local do 0.13.0 | `MigracaoFaseTresTests`, `MigracaoLogotipoLojaTests` e as demais | passo 2 |
| O instalador | gerado e conferido no Wine (job `pdv-instalador`) | passo 2 |
| Os testes do PDV no Windows | — | passo 1 |
| Impressora térmica de verdade (logotipo, tabela de preços, crachá) | o cupom e o raster simulados (goldens) | passos 4 a 6 |
| Leitor de código de barras com o crachá | o crachá digitado no campo | passo 5 |
| Desempenho no hardware do caixa | medidas de referência na sessão | passo 7 |
| Balança serial | porta simulada | roteiro da balança (quando houver) |
| Smart App Control, permissões das pastas, AppMutex | — | **não coberto** (o roteiro do primeiro caixa) |
