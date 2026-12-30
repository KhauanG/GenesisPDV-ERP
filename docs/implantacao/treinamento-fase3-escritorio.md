# Treinamento da Fase 3: escritório (ERP)

Material curto para quem trabalha no ERP do escritório (F3-B69; roadmap §14): a venda feita no ERP, o cancelamento e a
devolução pelo ERP, os vales, os orçamentos e as promoções. Feito a partir das notas de cada versão
(`notas-versao-pdv-0.14.0.md` até `notas-versao-pdv-0.17.0.md`) e da especificação do ERP (15.1, 15.4, 8.8). As telas
estão descritas em texto (o caminho no menu, os botões e os campos); os exemplos são inventados (loja Treino, "Cliente
Teste", "Bar Exemplo").

**Nada fiscal:** nenhuma tela desta fase emite nota. A NFC-e e a NF-e continuam no Nuvem3 até a fase fiscal.

Cada parte diz a permissão que pede. Nos perfis padrão (Cadastros › Perfis de acesso), o **Gerente** tem todas; o
**Vendedor** tem os orçamentos (ver, criar, editar e converter) e a venda (ver e criar), sem cancelar.

## 1. Venda no ERP (Vendas › Vendas › Nova venda)

**Para quê** (D108): venda a bares e a clientes a prazo, e lançar uma venda esquecida, **sem documento fiscal**. A tela
mostra sempre o aviso fixo **"Sem documento fiscal: emita a nota no Nuvem3 até a fase fiscal"**, e a listagem tem o
filtro "Documento fiscal: Sem documento" para achar as que faltam emitir.

Permissões: `vendas.ver` e `vendas.criar`.

**A tela** tem as abas **Dados gerais**, **Complementos**, **Financeiro**, **Documento fiscal** (fica para a Fase 3F) e
**Histórico**, e os botões **Gravar**, **Finalizar**, **Imprimir**, **Cancelar** e **Voltar**.

1. **Dados gerais:** a loja, o cliente, o vendedor e o tipo de preço (varejo ou atacado). Na grade de itens: o produto,
   o lote (quando o produto tem lote), a quantidade, o preço, o desconto, o total e o saldo do estoque. O combo mostra
   a escolha das alternativas. O desconto no total e o acréscimo ficam embaixo.
2. **Complementos:** a entrega (endereço, data), o frete (tipo, modalidade, valor, transportadora, volumes) e a
   observação.
3. **Financeiro:** os pagamentos (**Adicionar pagamento**: a forma, o valor e, no a prazo, as parcelas). Com a geração
   de datas ligada, os vencimentos mensais aparecem sozinhos e podem ser editados. O cliente acima do limite de crédito
   mostra o aviso.
4. **Gravar** guarda um **rascunho**: nada sai do estoque ainda. O rascunho aparece na listagem com a situação
   "Rascunho" e pode ser aberto e mudado depois, ou excluído (**Cancelar** › "Excluir o rascunho").
5. **Finalizar** › "Confirmar e finalizar": a soma dos pagamentos tem de dar o total. A venda baixa o estoque da loja
   (o lote que vence primeiro, pulando o vencido e o inativo, D290) e passa a aparecer nos relatórios, com o caixa
   **"ERP"**.
6. **Imprimir:** "Venda (A4)" ou "Recibo não fiscal", pelos templates da loja (Cadastros › Configurações › Vendas).

O que saber:

- **Estoque:** com "Valida estoque" desligado (o padrão, D109), a venda finaliza mesmo sem saldo e abre o alerta de
  estoque negativo, como no caixa; ligado, o Finalizar mostra a lista do que falta.
- **Promoções do caixa não entram** na venda do ERP (D110): vale o preço da loja, a quantidade, o mix e o atacado; a
  promoção vira desconto à mão.
- **Pagamento** (D111): os pagamentos e as parcelas ficam gravados, mas ainda **não viram contas a receber**; a Fase 4
  gera as contas das vendas antigas.
- Depois de finalizada, só os complementos se editam (menos o valor do frete).

**Treino rápido:** na loja Treino, uma venda a prazo para o "Bar Exemplo" com 2 produtos e 2 parcelas; grave, abra de
novo, finalize e imprima o recibo.

## 2. Cancelar uma venda pelo ERP (Vendas › Vendas › a venda › Cancelar venda)

Permissões: `vendas.ver` e `vendas.cancelar`. Serve para a venda do caixa (inclusive a de caixa já fechado) e para a
venda do ERP.

1. Abra a venda e aperte **"Cancelar venda"**. A janela mostra antes o que impede ou o que avisar.
2. **Motivo do cancelamento:** de 15 a 255 letras (escreva o que aconteceu).
3. **Venda de caixa já fechado** (e a venda do ERP com valor recebido): escolha **"Como a devolução ao cliente foi
   feita"**: Dinheiro do cofre, Estorno no cartão, Devolução por PIX ou **Vale compra** (D113). Por enquanto é só
   registrado: o dinheiro não sai de nenhuma conta do sistema até a Fase 4. No vale, informe o **cliente do vale**; o
   vale sai impresso pelo botão da janela.
4. Com o aviso de caixa desligado ou com vendas a enviar, marque **"Estou ciente…"** para seguir.

Quando o ERP **não deixa** cancelar:

- **O caixa ainda está aberto** (D112): o dinheiro está na gaveta. Cancele no caixa (`F12`).
- **A venda teve troca** ("cancele a troca primeiro"): depende de onde a troca foi feita.
  - **Devolução feita no ERP** (parte 3): no cartão da devolução, dentro da venda, aperte **"Cancelar devolução"** (só
    enquanto o vale dela não foi usado). Depois a venda se cancela.
  - **Troca feita no caixa** (`Ctrl+T`): o cartão dela não tem botão. Essa troca não se cancela nem pelo ERP nem pelo
    caixa, e a venda **não se cancela mais**. O que o cliente ainda devolver se resolve com uma devolução pelo ERP
    (parte 3, até a quantidade vendida menos a já devolvida ou trocada) ou com o suporte.
- A venda já cancelada, ou com documento fiscal (só na fase fiscal).

**Cuidado com o vale** (D285): o "Vale compra" aparece em todas as lojas, mas o vale só se gasta num caixa na 0.15.0 ou
mais nova. Antes de a loja ter um caixa assim, devolva pelo cofre, pelo cartão ou pelo PIX; o vale escolhido sem querer
se cancela em Vendas › Vales.

O caixa de origem fica sabendo: a venda aparece no `F12` dele como "CANCELADA NO ERP" e não se cancela de novo lá.

## 3. Devolver itens pelo ERP (Vendas › Vendas › a venda › Devolver itens)

Para quando o cliente devolve **parte** da compra e o caixa não fez a troca. Permissões: `vendas.ver` e
`vendas.cancelar`.

1. Abra a venda finalizada (do caixa ou do ERP) e aperte **"Devolver itens"**.
2. **Itens a devolver:** a quantidade de cada item que volta (o combo volta inteiro) e o destino dele: **Estoque**
   (volta para a venda) ou **Avaria** (o produto estragado).
3. **Como o valor volta ao cliente:** **Vale-troca** (informe o cliente do vale) ou **Dinheiro (devolvido fora do
   caixa)**. O dinheiro, até a Fase 4, é só registrado (D115): sai do cofre, não de uma conta do sistema.
4. **Motivo da devolução** e, com os avisos do caixa, o "Estou ciente…".
5. A mercadoria volta ao estoque da loja, no lote e ao custo da venda. O vale aparece na tela com o código e os 4
   números: imprima pelo botão antes de fechar (os números não voltam a aparecer).

A devolução aparece na venda como um cartão de troca; **"Cancelar devolução"** desfaz, desde que o vale não tenha sido
usado.

## 4. Vales (Vendas › Vales)

A lista de todos os vales (os do caixa e os do ERP), com os filtros Código, Cliente, Loja de emissão, Situação, Tipo e
as datas de emissão. Permissão: `vendas.ver` para ver; `vendas.cancelar` para cancelar e liberar reserva.

- **O vale** abre com as abas **Dados gerais** (o tipo, a loja, o cliente, o saldo e a validade), **Extrato** (cada
  emissão, uso e cancelamento), **Reservas** (o caixa que está usando o vale numa venda aberta) e **Histórico**.
- **"Cancelar vale":** o vale emitido errado (com o motivo). O vale com **saldo negativo** não se cancela: o alerta dele
  se resolve com o "Ciente" (abaixo).
- **"Liberar reserva":** solta o vale preso numa venda de caixa que não terminou (o caixa caiu no meio do pagamento).
- **Alertas** (contados no Início; o de cada vale ou venda aparece no topo dela, e os vales ainda desconhecidos, no topo
  da lista dos vales): o vale usado em dois caixas sem internet ao mesmo tempo (o saldo fica negativo), o vale que a
  nuvem não conhece e a devolução em dobro (o caixa e o ERP devolveram o mesmo item). Confira e aperte **"Ciente"**,
  escrevendo o que foi conferido.

## 5. Orçamentos (Vendas › Orçamentos)

Permissões: `orcamentos.ver`, `.criar`, `.editar`, `.excluir` e `.converter`. Converter pede também `vendas.criar` e
`vendas.ver`; "Liberar reserva", `vendas.cancelar`.

**A listagem** mostra a situação de cada orçamento: **Aberto**, **Respondido – aprovado**, **Respondido – recusado**,
**Expirado**, **Convertido** ou **Cancelado**, e a origem (ERP ou PDV: os salvos no caixa também aparecem aqui).

1. **Novo:** a loja, a data, os dias de validade, o cliente (do cadastro, ou só o nome, o telefone e o e-mail), o
   vendedor, os itens, o desconto no total, as condições de pagamento e as observações. **"Ativo"** marcado: o caixa só
   importa o orçamento ativo.
2. **Gravar.** Depois: **Imprimir** (o PDF pelo navegador, pelo template da loja) ou **"Copiar texto"** (para colar no
   WhatsApp: não há envio por e-mail nem link, D116).
3. **"Marcar resposta":** o cliente aprovou ou recusou.
4. **"Converter em venda":** cria o rascunho da venda do ERP (parte 1) com os itens. Escolha **"Manter preços"** (os do
   orçamento) ou **"Atualizar"** (os de hoje); o orçamento expirado pede confirmação e atualiza por padrão. O orçamento
   fica "Convertido" na hora; **excluir o rascunho** o devolve a "Aberto".
5. **"Duplicar"** faz um orçamento novo igual (por exemplo, para refazer o de uma venda cancelada).
6. **"Liberar reserva":** o orçamento importado num caixa fica "Reservado pelo caixa NN até …" por 2 horas; o botão
   solta na hora, com o motivo.
7. **"Cancelar orçamento"** e **"Excluir"**, para o que não vai mais ser usado.

**O texto do orçamento** (o cabeçalho, as condições) se edita em Cadastros › Configurações › **Orçamentos** ›
"Templates de orçamento". O de "impressão e envio" é o do Imprimir do ERP e, desde a 0.17.0, também o do orçamento salvo
no caixa (a pré-visualização mostra como sai na impressora térmica).

**Treino rápido:** um orçamento para o "Cliente Teste" na loja Treino, "Copiar texto", importe no caixa da Treino pelo
`F9` e veja "Reservado pelo caixa" na listagem; depois um segundo orçamento convertido em venda no ERP.

## 6. Promoções (Produtos › Promoções)

Permissões: `promocoes.ver`, `.criar`, `.editar` e `.excluir` (o Gerente e o Estoquista têm; excluir, só o Gerente).
Com "Altera Preço do Produto no ERP" desligado, mexer numa promoção pede também a permissão de alterar preço.

1. **Nova promoção:** o **nome** (sai no cupom, por exemplo "LEVE 3 PAGUE 2 – Cerveja Exemplo"), o **tipo**, a
   regra do tipo, a **vigência** (início e fim), os **dias da semana** e a **faixa do dia** (happy hour), as **lojas**,
   a **prioridade** e **"Ativo"**.
2. **Os tipos:** **Leve e pague** (leve N, pague M), **Desconto % no item** (ou por faixas de quantidade), **Preço
   fixo** e **Desconto por forma de pagamento** (a forma e o %; sem item, vale para a venda inteira). O combo
   promocional ainda não se grava (D78).
3. **Itens:** o produto ou a categoria (a categoria inclui as subcategorias). Combos, kits, vasilhames e matérias-primas
   não entram.
4. A listagem mostra a situação (**Vigentes**, **Futuras**, **Encerradas**, **Inativas**) e a regra numa frase; o
   cadastro do produto mostra as promoções que o atingem.

**Para valer no caixa**, a chave **"Aplica as promoções do cadastro no caixa"** (Cadastros › Configurações › PDV) tem de
estar ligada na loja, e ela **só liga com todos os caixas da loja na 0.15.0 ou mais nova** (a tela mostra os que estão
abaixo). A promoção não entra na venda feita no ERP (parte 1).

**Treino rápido:** uma "Leve e pague" (leve 3, pague 2) de um produto de teste só na loja Treino, com vigência de hoje;
passe 3 unidades no caixa da Treino e confira o desconto no cupom.

## O que vem depois

- **A atualização sozinha dos caixas** vem depois (o PR-22, que espera o roteiro no caixa da Treino): até lá, o dono
  instala cada versão nova à mão, um caixa de cada vez.
- **Contas a receber** das vendas e o destino do dinheiro devolvido: Fase 4.
- **Nota fiscal** da venda do ERP e do caixa: fase fiscal (3F).

## Para a revisão do dono

- [ ] Quem no escritório faz a venda do ERP, os cancelamentos e os orçamentos (e com qual perfil).
- [ ] O texto do orçamento na aba Orçamentos já foi editado para a Ice Beer (o padrão de fábrica sai mais simples).
- [ ] Quais promoções entram primeiro, e em que lojas.
