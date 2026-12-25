# GenesisPDV 0.14.1: correções no caixa

Notas curtas da versão, para o operador e para o dono. É só correção: nenhuma função nova, nada fiscal, e o caixa no
0.13.0 ou no 0.14.0 continua funcionando enquanto não for atualizado. A instalação é a mesma da versão anterior, por cima
(`docs/implantacao/roteiro-release-r3.md`, a parte da instalação).

## Para o operador de caixa

- **Venda já paga:** se a luz cair ou o programa fechar logo depois do pagamento, a venda volta com o aviso "ela já está
  paga". Aperte `F10` para fechar; não cobre de novo.
- **Troco alto:** troco acima de R$ 500,00 mostra "Troco de R$ X. Confirma?". Confira o dinheiro e aperte `S`; o Enter não
  confirma, e o Esc volta para corrigir o valor. Se o leitor passar um código de barras no campo do valor, o caixa recusa.
- **Dinheiro com ponto:** "1.500" não é mais aceito num valor em dinheiro. Digite `1500` ou `1.500,00`.
- **Casco:** o `F4` não tira mais a linha do casco. Se o cliente trouxe o vazio, vá ao produto cheio, `F3`, Enter, e informe
  os cascos trazidos.
- **Cartão que pede o supervisor:** o PIN é pedido antes de passar o cartão na maquininha (no parcelado, depois da escolha
  das parcelas, com o valor que será cobrado).
- **Quantidade fixada** (`5*`): vale só para a venda em andamento; não passa mais para o próximo cliente.

## Para quem libera (o dono e o Encarregado)

- Quando a mesma ação precisa de duas liberações (o peso digitado de um produto sem estoque, por exemplo), o caixa pede a
  segunda logo em seguida. Antes, só recusava.

## Para o dono

- **Sincronização:** uma falha passageira no banco do caixa não para mais o envio das vendas até reabrir o programa; o
  caixa tenta de novo sozinho.
- **Backup do caixa:** passa a guardar de verdade um backup de cada uma das 4 semanas anteriores, além dos últimos 7 dias,
  e não para depois de uma falha nem quando o relógio do computador é acertado.
- **Troco máximo:** o valor é o "Troco máximo sem confirmação" das configurações do PDV no ERP (padrão R$ 500,00), por
  empresa ou por loja.
