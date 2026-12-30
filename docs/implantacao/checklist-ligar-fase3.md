# O que ligar na loja na Fase 3 (lista única)

A lista única do que o dono liga (D271): quase tudo da Fase 3 nasce **desligado**, e o caixa atualizado vende como antes
até cada recurso ser ligado aqui. Cada release preencheu a sua parte, **na ordem de ligar** (a R4 nasceu com esta lista,
a R5 e a R6 acrescentaram as delas), e o F3-B69 conferiu e fechou (30/12/2026): a R3 ganhou a tabela, as permissões e os
caminhos das telas foram conferidos com o ERP, e o resumo no fim junta a ordem inteira. **Falta a revisão do dono** (o
"Pronto" do F3-B69). Por recurso: a tela do ERP, o valor sugerido para a Ice Beer, a versão mínima do caixa, as
permissões por cargo e o teste rápido no balcão. Os cargos personalizados recebem as permissões pela tela **Cadastros ›
Perfis de acesso**, como os padrões (abaixo, a permissão pela chave; a tela mostra o nome dela, por exemplo
`pdv.troca.realizar` = "Troca/devolução").

Os caminhos do ERP que começam em "Configurações", "Formas de pagamento", "PDVs/Terminais" e "Lojas" ficam no menu
**Cadastros** (Cadastros › Configurações, com as abas Geral, Parâmetros, PDV, Vendas e Orçamentos; Cadastros › Formas de
Pagamento; Cadastros › PDVs / Terminais; Cadastros › Lojas). O material de
treinamento de cada um está em `treinamento-fase3-operador.md`, `treinamento-fase3-quem-libera.md` e
`treinamento-fase3-escritorio.md`.

Regra geral: **primeiro todos os caixas na versão**, depois a versão mínima na VPS, e só então os recursos. As chaves
que mudam o preço ou o pagamento têm **trava dura**: o ERP só deixa ligar com 0 caixas ativos abaixo da versão que as
entende (a tela mostra quais estão abaixo). As demais só avisam "N caixas desatualizados".

## R3 (PDV 0.14.0)

Antes de tudo: **todos** os caixas da loja no 0.14.0 (ERP › PDVs/Terminais). As chaves da R3 só avisam ("N caixas
desatualizados"); o passo a passo está no `roteiro-release-r3.md` › passo 8. A linha 0 é do ERP e vale desde o PR-18,
sem caixa novo.

| Ordem | Recurso | Onde no ERP | Valor sugerido (Ice Beer) | Versão do caixa | Trava | Permissões (padrão) | Teste no balcão |
|---|---|---|---|---|---|---|---|
| 0 (já vale) | Conferência do fechamento | Financeiro › Fechamento de caixa › a sessão › Conferir; a tolerância em Configurações › PDV › "Tolerância de diferença no fechamento" (`pdv.tolerancia_diferenca_caixa`) | R$ 0,00 (o padrão: qualquer centavo fica "Divergente"; D114 permite outro valor, ex.: R$ 0,05) | — (só o ERP) | — | `fechamentos_caixa.conferir` (Gerente, Financeiro e Administrador) | — (no ERP: conferir uma sessão fechada da Treino) |
| 1 | Foto do produto no caixa | Configurações › Parâmetros › "Exibe foto do produto no PDV" (`pdv.exibe_foto_produto`) | Sim (D101) | 0.14.0 | aviso | — | o produto com foto mostra a foto no painel do item |
| 2 | Limite de vendas suspensas | Configurações › Parâmetros › "Limite de vendas em aberto por terminal" (`pdv.limite_venda_em_aberto`) | 3 (D15) | 0.14.0 | aviso | — (suspender não pede permissão) | a quarta suspensão no mesmo caixa é recusada |
| 3 | Etiqueta de balança | Configurações › Geral › Balança (tipo, prefixo, dígitos do código e do valor) e o PLU no produto | o que a balança da loja imprime (o padrão: valor, prefixo 2, código 5, valor 6) | 0.14.0 | aviso | — | a etiqueta de um produto de teste entra com o valor impresso |
| 4 | Limite de valor da venda | Configurações › Parâmetros › "Limite de valor de vendas PDV" (`pdv.limite_valor_venda`) | vazio = sem limite (D15) | 0.14.0 | aviso | acima do limite: `pdv.venda.exceder_limite_valor` (Supervisor de caixa, Encarregado) | — |
| 5 | Chaves do vendedor (força escolha, solicita na finalização, atendente) | Configurações › PDV | Não (D28, D81); o `F7` aparece sozinho com um usuário "É vendedor" na loja | 0.14.0 | aviso | — | — |
| 6 | Balança serial | no caixa (Central do PDV › Hardware) | só com a balança ligada ao caixa (D129) | 0.14.0 | — | sem a balança, o peso digitado: `pdv.venda.peso_manual` (Supervisor de caixa, Encarregado) | `roteiro-balanca-serial.md` |

Sem chave, vêm com a 0.14.0: suspender, complementos, gelada (`Alt+G`), atacado (`F8`, `pdv.venda.tipo_preco_atacado`),
lote (o vencido só com o Gerente, `pdv.venda.vender_vencido`), peso digitado, alterar preço (`pdv.venda.alterar_preco`),
consulta e tabela de preços, o logotipo no cupom (envie de novo em Lojas › Anexos) e o crachá (Cadastros › Usuários ›
Imprimir crachá).

## R4 (PDV 0.15.0; F3-B53)

Antes de tudo: o roteiro da R4 aprovado na loja Treino (`roteiro-release-r4.md`), **todos** os caixas da loja na 0.15.0
(ERP › PDVs/Terminais) e, na VPS, `implantar.sh pdv minima 0.15.0` (F3-B52c; um caixa reinstalado com um instalador
antigo não ativa mais). A linha 0 é a exceção: já vale no dia em que a API da R4 entra no ar, antes de tudo isso.

| Ordem | Recurso | Onde no ERP | Valor sugerido (Ice Beer) | Versão do caixa | Trava | Permissões (padrão) | Teste no balcão |
|---|---|---|---|---|---|---|---|
| 0 (já vale) | Devolução em "Vale compra" no cancelamento pelo ERP (D230) | sem chave: Vendas › Vendas › a venda de caixa fechado › Cancelar venda; aparece com a API da R4, em **todas** as lojas | só numa loja que já tem caixa na 0.15.0 (D285, padrão até a confirmação do dono) | 0.15.0 para gastar o vale (o caixa antigo esconde a forma) | **nenhuma** | `vendas.ver` e `vendas.cancelar` (Gerente) | — (antes de a loja ter um caixa na 0.15.0, devolva pelo cofre, cartão ou PIX) |
| 1 | Vale como pagamento | Formas de pagamento › "Vale Compra": ativa e com "usa no PDV" (já vem assim) | como vem | 0.15.0 (o caixa antigo esconde a forma) | **nenhuma** (D225): aparece com a v3 anunciada | — (o vale vencido pede `pdv.troca.fora_prazo`) | pagar uma venda com um vale de teste (código e os 4 números) |
| 2 | Troca e devolução (Ctrl+T) e os vales avulsos (F11 › C) | sem chave: aparecem com a API da R4 | — | 0.15.0; a **primeira troca** só com todos os caixas da loja na 0.14.0 ou mais nova | — | `pdv.troca.realizar` (Supervisor e Encarregado), `pdv.troca.fora_prazo` (Encarregado; a troca fora do prazo e sem a venda, o vale vencido), `pdv.troca.devolver_dinheiro` (Encarregado; a troca com saída em dinheiro e o resgate do vale em dinheiro no F11 › C); sem a permissão, quem a tem libera | uma troca por vale-troca e o vale pagando a venda seguinte |
| 3 | Cadastro rápido de cliente (F5 › Ins) | sem chave: aparece com a API da R4 | — | 0.15.0 | — | `pdv.cliente.cadastro_rapido` | cadastrar um cliente de teste e conferir no ERP › Pessoas |
| 4 | Promoções | Produtos › Promoções (cadastrar primeiro) e Configurações › PDV › "Aplica as promoções do cadastro no caixa" (`pdv.promocoes`) | Sim, depois de cadastrar as promoções | 0.15.0 | **dura** | no caixa, nenhuma; o cadastro, `promocoes.*` (Gerente e Estoquista; excluir, só o Gerente) | o "leve 3 pague 2" de um produto de teste entra sozinho |
| 5 | Baixa interna | Formas de pagamento › "Avarias" e "Baixas de utilização em loja": ativar (com "usa no PDV") | as duas, se a loja usa | 0.15.0 | **dura, na forma** (F3-B51): o ERP recusa ativar com caixa abaixo na loja | `pdv.pagamento.consumo_interno` (Supervisor e Encarregado); sem ela, o supervisor libera | uma baixa de teste com o motivo e o cancelamento dela (nada sai da gaveta) |
| 6 | Comodato de cascos | Configurações › PDV › "Empréstimo de cascos (comodato)" (`pdv.vasilhame_comodato`) | Sim, **só depois do "ok" do contador** | 0.15.0 | **dura** | `pdv.vasilhame.comodato` (Operador, Supervisor de caixa e Encarregado; acima do limite, a liberação `comodato` do supervisor) | emprestar 2 cascos ao cliente de teste (termo em 2 vias) e a devolução no F11 › V |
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
| 0 (já vale) | Orçamentos no ERP (cadastro, impressão, "Copiar texto", converter em venda, liberar reserva) | sem chave: Vendas › Orçamentos; o texto em Configurações › Orçamentos › Templates de orçamento | — | — (só o ERP) | — | `orcamentos.ver`, `.criar`, `.editar`, `.excluir` e `.converter` (Gerente: todas; Vendedor: ver, criar, editar e converter); converter pede também `vendas.criar` e `vendas.ver`, e "Liberar reserva", `vendas.cancelar` | — (no ERP: criar um orçamento de teste na Treino e imprimir) |
| 1 | Orçamento no caixa (`F9` e ORC + número) | Configurações › PDV › "Orçamento PDV" (`pdv.orcamento_pdv`), na loja; liga também a tecla `F9` "Pedidos/Orçamentos" da empresa (a tabela de atalhos, na mesma aba PDV; com o `F9` ocupado por outra ação, a chave grava e a tecla não: troque a tecla na tabela de atalhos) | Sim, nas lojas que fazem orçamento | 0.16.0 (o caixa antigo bipa no `F9`) | aviso ("N caixas desatualizados") | `pdv.orcamento.importar` (Operador, Supervisor de caixa e Encarregado); tirar o orçamento da venda (`F9` › `Ctrl+Del`) segue o `F4`: `pdv.venda.cancelar_item` ou o supervisor libera | importar um orçamento de teste pelo `F9` (ou ORC + número), conferir "Reservado pelo caixa NN" no ERP, pagar e ver o orçamento "Convertido" com a venda |
| 2 | "Nº do orçamento" no início da venda | Configurações › Vendas › "Solicita o número do orçamento ao iniciar a venda" (`vendas.solicita_id_orcamento`), na loja; só vale com a linha 1 ligada | Não (só a loja que vende quase tudo por orçamento) | 0.16.0 | aviso | `pdv.orcamento.importar` (sem ela, a venda começa direto) | a primeira leitura abre "Nº do orçamento"; Enter vazio segue sem orçamento |

**Da 0.16.1 em diante** (F3-B75, sem chave nova): o "Salvar como orçamento" no caixa (`F9` › `Ctrl+S`, com a linha 1
ligada e a permissão `pdv.orcamento.criar`, já nos perfis e sem efeito na 0.16.0) e os diálogos de complemento, lote,
peso, combo e preço na importação vêm sozinhos com a versão; o teste no balcão está no `roteiro-pdv-0.16.1.md`. A mínima
continua a da R4. Para desligar, a mesma tela: o `F9` volta a bipar no caixa no próximo pull (a tecla
continua na tabela de atalhos).

## R6 (PDV 0.17.0; F3-B68)

**Nada a ligar.** A ressincronização em sombra (o caixa baixa os cadastros de novo numa cópia separada, sem parar de
vender, e tira o que saiu do filtro da loja) vem sozinha com a versão e vale para o pedido do ERP (Terminais › o caixa ›
Ressincronizar) e para a nuvem restaurada. A impressão do orçamento pelo template da loja (F3-B76) também vem sozinha.
Antes de atualizar os caixas: o roteiro da R6 aprovado na loja Treino (`roteiro-release-r6.md`). **A versão mínima
continua a da R4** (`implantar.sh pdv minima 0.15.0`): um caixa abaixo da 0.17.0 segue vendendo, só sem tirar o que saiu
do filtro. Teste rápido no balcão: o passo 3 do roteiro (ressincronizar o catálogo com uma venda aberta).

## Fechamento da lista (F3-B69): a ordem inteira, numa página

1. **ERP, sem caixa novo:** a conferência do fechamento e a tolerância (R3, linha 0), a devolução em vale no
   cancelamento (R4, linha 0; só onde já há caixa na 0.15.0) e os orçamentos no ERP (R5, linha 0). A venda no ERP, a
   devolução pelo ERP e a tela Vales não têm chave: valem com a API no ar (`treinamento-fase3-escritorio.md`).
2. **Todos os caixas da loja na última versão** (hoje a **0.17.0**, que traz tudo das anteriores), um de cada vez pelo
   instalador, depois do roteiro da release aprovado no caixa da Treino.
3. **A versão mínima na VPS:** `implantar.sh pdv minima 0.15.0` (a das R4 a R6).
4. **R3:** a foto, o limite de 3 suspensas e a configuração da etiqueta (as linhas 1 a 3).
5. **R4, na ordem da tabela:** o vale como pagamento, a troca, o cadastro rápido, as promoções (cadastre antes), a
   baixa interna (se a loja usa, D102) e o comodato (só com o "ok" do contador).
6. **R5:** "Orçamento PDV" nas lojas que fazem orçamento e, se a loja quiser, o "Nº do orçamento" no início da venda.
7. **R6:** nada a ligar.

Depois de cada chave, o teste rápido da linha no caixa da Treino (ou no primeiro caixa da loja, num horário fraco).
Uma linha que a loja não vai usar fica desligada; desligar depois é a mesma tela.

**A atualização sozinha dos caixas** (o canal beta e o Velopack, PR-22) não entra nesta lista: ela vem depois do roteiro
no caixa da Treino (D293), e até lá os caixas seguem pelo instalador, um de cada vez.

### Para a revisão do dono

- [ ] Os valores sugeridos para a Ice Beer (a coluna "Valor sugerido" de cada tabela).
- [ ] A ordem de ligar, loja por loja (quais lojas fazem orçamento, usam baixa interna, emprestam cascos).
- [ ] As permissões dos perfis personalizados da empresa, se houver, conferidas em Cadastros › Perfis de acesso.
