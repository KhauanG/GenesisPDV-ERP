# GenesisPDV 0.16.1: o que mudou no balcão

Notas curtas da versão (F3-B75; PR-29b), para o operador e para o dono. Servem de base para o material de treinamento da
Fase 3 (F3-B69). O passo a passo para conferir no caixa da Treino está em `docs/implantacao/roteiro-pdv-0.16.1.md`, e a
ordem do que ligar, em `docs/implantacao/checklist-ligar-fase3.md` › R5. Nada fiscal mudou: o cupom continua o comprovante
não fiscal de hoje, e o orçamento impresso diz "Documento não fiscal".

A 0.16.1 completa o orçamento no caixa da 0.16.0 (a R5): é o resto do F3-B63 que a 0.16.0 deixou para depois (F3-Q49,
D291, respondida (A) pelo dono em 29/12/2026). A loja que for direto de uma versão mais antiga para a 0.16.1 lê também
as notas da 0.16.0 e das anteriores (`notas-versao-pdv-0.16.0.md`, `notas-versao-pdv-0.15.0.md`,
`notas-versao-pdv-0.14.1.md` e `notas-versao-pdv-0.14.0.md`).

**Nada novo para ligar.** As chaves continuam as da 0.16.0 ("Orçamento PDV" e "Solicita o número do orçamento ao iniciar
a venda"), e o caixa atualizado vende como antes enquanto "Orçamento PDV" estiver desligado.

## Para o operador de caixa

- **Salvar a venda como orçamento (`F9` › `Ctrl+S`):** o cliente montou a venda e pediu só o orçamento. Com a venda na
  tela, aperte `F9` e `Ctrl+S`: abre "Salvar como orçamento", com o nome do cliente da venda (sem cliente, digite o nome),
  o telefone, o e-mail, a validade (15 dias) e uma observação. Enter salva: a venda some da tela **sem cobrar nada e sem
  baixar estoque**, e sai impresso o orçamento com o número ORC…, que o cliente traz depois para qualquer caixa da loja
  (ou o ERP converte em venda). O número da venda que virou orçamento fica sem uso.
- **Só com internet:** sem conexão, o caixa avisa "requer conexão com a nuvem" e a venda continua na tela.
- **"Nº pendente":** se a nuvem demorar a devolver o número (mais de 8 segundos), o orçamento fica salvo assim mesmo. Ele
  aparece no `F9` com "Nº pendente"; quando o número chegar, selecione-o e aperte `Ctrl+P` para imprimir. **Não salve de
  novo**: o orçamento já existe.
- **O que não vira orçamento** (o caixa explica o motivo e o item): venda com pagamento já lançado ou em pagamento, com
  acréscimo no total, com complemento, com item de balança vendido por valor, com combo de componente trocado, venda
  vazia. Na venda que veio de um orçamento, o `F9` nem mostra a opção (tire o orçamento antes, `F9` › `Ctrl+Del`). O item gelado vai com o preço
  de gelado, mas a marca "GELADO" se perde (o caixa avisa); lote e casco não vão para o orçamento.
- **Importar um orçamento com complemento, lote, peso, combo ou preço digitado:** na 0.16.0 esses itens ficavam de fora,
  com o aviso. Agora o caixa abre o mesmo diálogo da venda normal, **um item por vez, na ordem do orçamento**, e mantém o
  preço do orçamento: o complemento escolhido na hora soma o adicional por cima; o peso digitado ou lido multiplica o
  preço por quilo do orçamento; o combo entra pelo "Montar combo", com o valor do orçamento mais o acréscimo das trocas.
  `Esc` num diálogo deixa só aquele item de fora (com o aviso no fim), e os outros seguem. No orçamento vencido, o item
  de preço digitado pede o preço, como numa venda normal. Continua de fora o produto com variação (o caixa ainda não vende
  variação).
- **Esvaziar a venda solta o orçamento:** o `F4` no último item tira o orçamento da venda e o libera para outro caixa
  (antes, só cancelando a venda ou tirando o orçamento).
- **Recuperar uma venda suspensa com orçamento** (`Ctrl+Shift+Espaço`): o caixa renova a reserva do orçamento para este
  caixa. Se outro caixa estiver com ele, ou o ERP o alterou depois da importação, o caixa pergunta: `S` tira o orçamento
  da venda (os itens dele saem cancelados), `Esc` segue com os preços que estão na venda. Sem internet, a venda volta com
  o aviso de sempre.

## Para quem libera (o dono e o Encarregado)

- **"Salvar como orçamento"** pede `pdv.orcamento.criar` (já nos perfis desde a 0.16.0, sem efeito até aqui).
- **O peso digitado e o preço** nos diálogos da importação pedem a mesma permissão (ou a liberação do supervisor) da
  venda normal.

## Para o dono (no ERP)

- **O orçamento salvo no caixa** aparece em Vendas › Orçamentos com a origem "PDV", o número e o cliente, como os do
  ERP; ele se converte e se imprime igual.
- **"Orçamento PDV" com o `F9` ocupado:** ao gravar a chave, o ERP agora avisa que a tecla `F9` está ocupada por outra
  ação e leva à tabela de atalhos para trocar.
- **"Solicita o número do orçamento" sem "Orçamento PDV":** a tela das chaves avisa que a pergunta não aparece no caixa
  enquanto "Orçamento PDV" estiver desligado.
- **A impressão do orçamento salvo no caixa** é o layout simples da térmica (a loja, o número com o código de barras, os
  itens, o total, o cliente e a observação). O texto e as condições do template de orçamento do ERP (Configurações ›
  Orçamentos › Templates de orçamento) ainda não saem no caixa: pergunta F3-Q51 (D294), com a recomendação de trazer uma versão em texto
  do template num bloco depois (F3-B76).
- **A versão mínima continua a da R4** (0.15.0): nada desta versão muda preço num caixa antigo. O caixa na 0.16.0 com
  "Orçamento PDV" ligado continua importando orçamento; só não tem o "Salvar como orçamento" nem os diálogos.

## Também nesta versão: o caixa se acerta sozinho depois de uma restauração da nuvem

Se um dia o banco da nuvem precisar voltar de um backup (F3-B71), o caixa percebe sozinho e baixa de novo o cadastro, sem
o suporte mexer nele: as vendas e os vales feitos no caixa e ainda não enviados ficam guardados, e o log da Central mostra o
aviso "Nuvem voltou de um backup" (avise o suporte: um produto cadastrado no ERP depois do backup pode ter de ser
conferido). Na primeira carga de um caixa novo, se isso acontecer no meio, o login pede "Tente de novo:
o caixa baixa tudo outra vez". Essa parte está no código desde o PR #36, mas a 0.16.0 foi publicada antes dele: **esta é a
primeira versão que a leva para o caixa**. Na operação do dia a dia nada muda.

## A publicação (D282, D295)

- **Sem pre-release enquanto nenhuma loja usa o Genesis** (D295, padrão (A) até a confirmação do dono): o merge do PR-29b
  sobe a versão, o workflow "PDV release" cria o release `pdv-v0.16.1` e o vigia o põe direto na página de download. Os
  caixas não se atualizam sozinhos: nada muda num caixa enquanto alguém não instalar a 0.16.1 nele.
- **O roteiro na Treino fica para quando a primeira loja entrar** (`roteiro-pdv-0.16.1.md`): aí volta a regra das D241 e
  D284 (a versão como pre-release até o roteiro aprovado na Treino), e o roteiro roda antes de qualquer caixa que vende
  receber a 0.16.1.
- **Atualização que dá errado:** a 0.16.1 não mexe no banco do caixa que já está na 0.16.0 (não há migração). Vindo de
  uma versão mais antiga, se a atualização do banco falhar, o caixa volta o banco ao de antes sozinho e pede para
  instalar de novo a versão anterior (nada se perde). O roteiro da volta é o `docs/implantacao/roteiro-volta-versao-pdv.md`.

## Pendências que continuam abertas

- **Os roteiros da R4 e da R5 na Treino** (`roteiro-release-r4.md` e `roteiro-release-r5.md`) não estão registrados no
  `docs/andamento.md`; pela D295 eles também ficam para quando a primeira loja entrar, antes do roteiro da 0.16.1.
- **O roteiro do Velopack no Windows** (F3-Q33 = D293 (A)): o pacote está no Drive do dono; falta rodar na Treino.
- **O template de orçamento do ERP na térmica** (F3-Q51 = D294, aberta; padrão (A): o F3-B76 depois).
