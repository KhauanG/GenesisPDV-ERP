# O que ligar na loja na Fase 3 (lista única)

A lista única do que o dono liga (D271): quase tudo da Fase 3 nasce **desligado**, e o caixa atualizado vende como antes
até cada recurso ser ligado aqui. Cada release preenche a sua parte, **na ordem de ligar** (a R4 nasce com esta lista, a
R5 acrescenta a dela, e o F3-B69 confere e fecha). Por recurso: a tela do ERP, o valor sugerido para a Ice Beer, a versão
mínima do caixa, as permissões por cargo e o teste rápido no balcão. Os cargos personalizados recebem as permissões pela
tela Perfis (ERP › Usuários › Perfis), como os padrões.

Regra geral: **primeiro todos os caixas na versão**, depois a versão mínima na VPS, e só então os recursos. As chaves
que mudam o preço ou o pagamento têm **trava dura**: o ERP só deixa ligar com 0 caixas ativos abaixo da versão que as
entende (a tela mostra quais estão abaixo). As demais só avisam "N caixas desatualizados".

## R3 (PDV 0.14.0)

Ver `docs/implantacao/roteiro-release-r3.md` › passo 8 (a foto do produto, D101, e o limite de 3 vendas suspensas, D15;
o limite de valor, as chaves do vendedor e a balança serial continuam desligados até o dono mudar).

## R4 (PDV 0.15.0; F3-B53)

Antes de tudo: o roteiro da R4 aprovado na loja Treino (`roteiro-release-r4.md`), **todos** os caixas da loja na 0.15.0
(ERP › PDVs/Terminais) e, na VPS, `implantar.sh pdv minima 0.15.0` (F3-B52c; um caixa reinstalado com um instalador
antigo não ativa mais). A linha 0 é a exceção: já vale no dia em que a API da R4 entra no ar, antes de tudo isso.

| Ordem | Recurso | Onde no ERP | Valor sugerido (Ice Beer) | Versão do caixa | Trava | Permissões (padrão) | Teste no balcão |
|---|---|---|---|---|---|---|---|
| 0 (já vale) | Devolução em "Vale compra" no cancelamento pelo ERP (D230) | sem chave: Vendas › a venda de caixa fechado › Cancelar; aparece com a API da R4, em **todas** as lojas | só numa loja que já tem caixa na 0.15.0 (D285, padrão até a confirmação do dono) | 0.15.0 para gastar o vale (o caixa antigo esconde a forma) | **nenhuma** | as do cancelamento pelo ERP | — (antes de a loja ter um caixa na 0.15.0, devolva pelo cofre, cartão ou PIX) |
| 1 | Vale como pagamento | Formas de pagamento › "Vale Compra": ativa e com "usa no PDV" (já vem assim) | como vem | 0.15.0 (o caixa antigo esconde a forma) | **nenhuma** (D225): aparece com a v3 anunciada | — (o vale vencido pede `pdv.troca.fora_prazo`) | pagar uma venda com um vale de teste (código e os 4 números) |
| 2 | Troca e devolução (Ctrl+T) e os vales avulsos (F11 › C) | sem chave: aparecem com a API da R4 | — | 0.15.0; a **primeira troca** só com todos os caixas da loja na 0.14.0 ou mais nova | — | `pdv.troca.realizar` (Supervisor e Encarregado), `pdv.troca.fora_prazo` (Encarregado; a troca fora do prazo e sem a venda, o vale vencido), `pdv.troca.devolver_dinheiro` (Encarregado; a troca com saída em dinheiro e o resgate do vale em dinheiro no F11 › C); sem a permissão, quem a tem libera | uma troca por vale-troca e o vale pagando a venda seguinte |
| 3 | Cadastro rápido de cliente (F5 › Ins) | sem chave: aparece com a API da R4 | — | 0.15.0 | — | `pdv.cliente.cadastro_rapido` | cadastrar um cliente de teste e conferir no ERP › Pessoas |
| 4 | Promoções | Configurações › PDV › "Aplica as promoções do cadastro no caixa" (`pdv.promocoes`) e Promoções | Sim, depois de cadastrar as promoções | 0.15.0 | **dura** | — | o "leve 3 pague 2" de um produto de teste entra sozinho |
| 5 | Baixa interna | Formas de pagamento › "Avarias" e "Baixas de utilização em loja": ativar (com "usa no PDV") | as duas, se a loja usa | 0.15.0 | **dura, na forma** (F3-B51): o ERP recusa ativar com caixa abaixo na loja | `pdv.pagamento.consumo_interno` (Supervisor e Encarregado); sem ela, o supervisor libera | uma baixa de teste com o motivo e o cancelamento dela (nada sai da gaveta) |
| 6 | Comodato de cascos | Configurações › PDV › "Comodato de cascos" (`pdv.vasilhame_comodato`) | Sim, **só depois do "ok" do contador** | 0.15.0 | **dura** | — (acima do limite, a liberação `comodato`) | emprestar 2 cascos ao cliente de teste (termo em 2 vias) e a devolução no F11 › V |
| 7 | Limite de cascos por cliente | Configurações › PDV › `pdv.vasilhame_comodato_max_por_cliente` | 6 (o padrão) | 0.15.0 | aviso | — | o sétimo casco pede o supervisor |

Depois de ligar: um caixa que ficar abaixo da versão de um recurso já ligado aparece com "cobra diferente" em
PDVs/Terminais e no Início (F3-B52c). Para desligar, a mesma tela; a baixa interna desativada some do caixa no próximo
pull.

## R5 (PDV 0.16.0; F3-B65)

Antes de tudo: o roteiro da R5 aprovado na loja Treino (`roteiro-release-r5.md`) e os caixas que vão usar o orçamento na
0.16.0 (ERP › PDVs/Terminais). **A versão mínima continua a da R4** (`implantar.sh pdv minima 0.15.0`): as duas chaves
desta onda só avisam, e o caixa abaixo da 0.16.0 com elas ligadas só bipa no `F9` e segue vendendo (não vê o orçamento).
Os orçamentos do ERP (linha 0) já valem com a API da R5 no ar, antes de tudo isso.

| Ordem | Recurso | Onde no ERP | Valor sugerido (Ice Beer) | Versão do caixa | Trava | Permissões (padrão) | Teste no balcão |
|---|---|---|---|---|---|---|---|
| 0 (já vale) | Orçamentos no ERP (cadastro, impressão, "Copiar texto", converter em venda, liberar reserva) | sem chave: Vendas › Orçamentos | — | — (só o ERP) | — | `orcamentos.ver`, `.criar`, `.editar`, `.excluir` e `.converter` (Gerente: todas; Vendedor: ver, criar, editar e converter); converter pede também `vendas.criar` e `vendas.ver`, e "Liberar reserva", `vendas.cancelar` | — (no ERP: criar um orçamento de teste na Treino e imprimir) |
| 1 | Orçamento no caixa (`F9` e ORC + número) | Configurações › PDV › "Orçamento PDV" (`pdv.orcamento_pdv`), na loja; liga também a tecla `F9` "Pedidos/Orçamentos" da empresa (Configurações › Atalhos; com o `F9` ocupado por outra ação, a chave grava e a tecla não: troque a tecla na aba Atalhos) | Sim, nas lojas que fazem orçamento | 0.16.0 (o caixa antigo bipa no `F9`) | aviso ("N caixas desatualizados") | `pdv.orcamento.importar` (Operador, Supervisor de caixa e Encarregado); tirar o orçamento da venda (`F9` › `Ctrl+Del`) segue o `F4`: `pdv.venda.cancelar_item` ou o supervisor libera | importar um orçamento de teste pelo `F9` (ou ORC + número), conferir "Reservado pelo caixa NN" no ERP, pagar e ver o orçamento "Convertido" com a venda |
| 2 | "Nº do orçamento" no início da venda | Configurações › Vendas › "Solicita o número do orçamento ao iniciar a venda" (`vendas.solicita_id_orcamento`), na loja; só vale com a linha 1 ligada | Não (só a loja que vende quase tudo por orçamento) | 0.16.0 | aviso | `pdv.orcamento.importar` (sem ela, a venda começa direto) | a primeira leitura abre "Nº do orçamento"; Enter vazio segue sem orçamento |

**Da 0.16.1 em diante** (F3-B75, sem chave nova): o "Salvar como orçamento" no caixa (`F9` › `Ctrl+S`, com a linha 1
ligada e a permissão `pdv.orcamento.criar`, já nos perfis e sem efeito na 0.16.0) e os diálogos de complemento, lote,
peso, combo e preço na importação vêm sozinhos com a versão; o teste no balcão está no `roteiro-pdv-0.16.1.md`. A mínima
continua a da R4. Para desligar, a mesma tela: o `F9` volta a bipar no caixa no próximo pull (a tecla
continua na tabela de Atalhos). O F3-B69 confere e fecha esta lista.

## R6 (PDV 0.17.0; F3-B68)

**Nada a ligar.** A ressincronização em sombra (o caixa baixa os cadastros de novo numa cópia separada, sem parar de
vender, e tira o que saiu do filtro da loja) vem sozinha com a versão e vale para o pedido do ERP (Terminais › o caixa ›
Ressincronizar) e para a nuvem restaurada. A impressão do orçamento pelo template da loja (F3-B76) também vem sozinha.
Antes de atualizar os caixas: o roteiro da R6 aprovado na loja Treino (`roteiro-release-r6.md`). **A versão mínima
continua a da R4** (`implantar.sh pdv minima 0.15.0`): um caixa abaixo da 0.17.0 segue vendendo, só sem tirar o que saiu
do filtro. Teste rápido no balcão: o passo 3 do roteiro (ressincronizar o catálogo com uma venda aberta).
