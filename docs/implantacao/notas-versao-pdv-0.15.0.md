# GenesisPDV 0.15.0 (release R4): o que mudou no balcão

Notas curtas da versão (F3-B53), para o operador e para o dono. Servem de base para o material de treinamento da Fase 3
(F3-B69). O passo a passo de instalação e de conferência está em `docs/implantacao/roteiro-release-r4.md`, e a ordem do
que ligar, em `docs/implantacao/checklist-ligar-fase3.md`. Nada fiscal mudou: o cupom continua o comprovante não fiscal
de hoje.

A 0.15.0 traz também tudo o que veio na 0.14.0 (a R3: suspender, complementos, gelada, F8, lote, etiqueta, peso
digitado, logotipo, crachá, vendedor) e as correções da 0.14.1. A loja que for direto do 0.13.0 para a 0.15.0 lê também
as notas da 0.14.0 (`notas-versao-pdv-0.14.0.md`) e da 0.14.1 (`notas-versao-pdv-0.14.1.md`).

**Quase tudo desta versão nasce desligado.** O caixa atualizado vende como antes até o dono ligar cada recurso no ERP, e
as formas de baixa interna ("Avarias" e "Baixas de utilização em loja") **só se ativam com todos os caixas da loja na
0.15.0**: o ERP recusa ativá-las enquanto houver um caixa ativo mais antigo.

## Para o operador de caixa

- **Promoções:** com as promoções ligadas pelo dono, o "leve 3 pague 2" e as outras entram sozinhas no item (o desconto
  aparece na linha e no cupom); "pagar tudo no PIX com 5%" aparece no pagamento. Nada a digitar.
- **Cliente novo no caixa:** `F5`, digite o CPF (ou CNPJ) e aperte `Ins`: abre o "Novo cliente" com o documento; preencha
  o nome (o telefone e o endereço são opcionais) e Enter. O cliente entra na venda e vai para o ERP sozinho.
- **Comodato de cascos** (quando o dono ligar, depois do "ok" do contador): com o cliente na venda, o diálogo dos cascos
  mostra "Emprestar". Os cascos emprestados não são cobrados; o termo de empréstimo sai em 2 vias (uma para o cliente
  assinar, outra para a loja). Acima do limite por cliente, o supervisor libera. A devolução é no `F11` › V.
- **Troca e devolução (`Ctrl+T`):** leia o cupom de troca (ou digite o número da venda ou o CPF), escolha os itens e a
  saída: **vale-troca** (sai impresso, com 4 números de conferência), **dinheiro** (sai da gaveta) ou **troca imediata**
  (o vale paga a venda seguinte na hora). A venda que teve troca não se cancela mais no caixa.
- **Cupom de troca (`Ctrl+Shift+T`):** imprime o cupom sem preços para o cliente que vai presentear; a Gestão de vendas
  (`F12`) também imprime.
- **Vale como pagamento:** a forma "Vale Compra" no pagamento: leia o código do vale e digite os 4 números de
  conferência impressos nele. Sem internet, o caixa aceita pelo saldo que conhece. O cupom mostra o saldo que sobrou.
- **Vales avulsos (`F11` › C):** emitir um vale-compra impresso, resgatar o saldo de um vale em dinheiro (pela gaveta) e
  cancelar um vale emitido nesta sessão; o vale perdido se troca por outro com o mesmo saldo.
- **Cascos em vale (`F11` › V):** o cliente que devolve cascos pode levar o crédito num vale.
- **Baixa interna** (quando o dono ativar "Avarias" ou "Baixas de utilização em loja"): a mercadoria que sai sem venda
  (lata amassada, consumo da loja) passa no caixa normalmente e, no pagamento, escolhe-se a forma da baixa. Ela vale pelo
  total, sozinha (sem outra forma junto), sem troco e sem gaveta; o caixa pede o **motivo** (de 3 a 255 letras) e, para
  quem não tem a permissão, o **supervisor**. Sai o comprovante "BAIXA INTERNA — NÃO É DOCUMENTO FISCAL". O desconto e o
  acréscimo à mão, o casco emprestado, o vazio trazido e o crédito de casco são recusados (a promoção automática pode).
  Para desfazer, cancele a baixa no `F12`: só "Cancelar a baixa", nada sai da gaveta. A baixa não tem troca.
- **Fechamento:** a baixa interna não aparece na contagem; no resumo do dia ela tem uma linha própria ("Baixa interna"),
  fora do total de vendas.

## Para quem libera (o dono e o Encarregado)

- **Liberações novas:** o comodato acima do limite por cliente, a baixa interna para quem não tem a permissão
  (`pdv.pagamento.consumo_interno`), a troca para quem não tem `pdv.troca.realizar`, a troca fora do prazo
  (`pdv.troca.fora_prazo`, que o Encarregado tem e o Supervisor não) e o dinheiro que sai da gaveta na troca com saída
  em dinheiro e no resgate de vale no `F11` › C (`pdv.troca.devolver_dinheiro`, também só do Encarregado: com o
  Supervisor de caixa, o Encarregado ou o gerente libera).
- O motivo da baixa interna vai na própria venda e na auditoria da liberação.

## Para o dono (no ERP)

- **A ordem de ligar** está no `checklist-ligar-fase3.md`: primeiro todos os caixas na 0.15.0, depois a versão mínima
  (`implantar.sh pdv minima 0.15.0`, na VPS), e só então os recursos.
- **Promoções** e **comodato** ligam pelas chaves do ERP (Configurações › PDV), com a trava dura: o ERP só deixa ligar
  com **todos** os caixas ativos na 0.15.0. O comodato, só depois do "ok" do contador.
- **"Avarias" e "Baixas de utilização em loja"** se ativam em ERP › Formas de pagamento, com a mesma trava. A baixa
  interna fica **fora** de todos os relatórios de venda, do Início e dos totais da tela Vendas (aparece marcada "Baixa
  interna", com o filtro). A despesa pelo custo é da Fase 4.
- **Devolução em vale no cancelamento pelo ERP:** desde a API da R4, o cancelamento pelo ERP de uma venda de caixa
  fechado oferece "Vale compra" em **todas** as lojas, mas o vale só se gasta num caixa 0.15.0. Até a loja ter um caixa
  na 0.15.0, devolva pelo cofre, pelo cartão ou pelo PIX (D285, padrão até a confirmação do dono); o vale escolhido sem
  querer se cancela em Vendas › Vales.
- O **vale como pagamento** não tem chave nem trava: aparece com a forma "Vale Compra" ativa e com "usa no PDV". O caixa
  antigo já a esconde.
- A **primeira troca** só com todos os caixas da loja na 0.14.0 ou mais nova.
- **Vales** têm tela própria no ERP (Vendas › Vales); as trocas aparecem no detalhe da venda e nos relatórios.
- **Caixa abaixo da versão de um recurso ligado:** a linha do terminal mostra "cobra diferente" e o Início avisa.
- **Atualização que dá errado:** se a atualização do banco do caixa falhar, o caixa volta o banco ao de antes sozinho e
  pede para instalar de novo a versão anterior (nada se perde). O roteiro da volta é o
  `docs/implantacao/roteiro-volta-versao-pdv.md`.
