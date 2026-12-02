# GenesisPDV 0.14.0 (release R3): o que mudou no balcão

Notas curtas da versão (F3-B30), para o operador e para o dono. Servem de base para o material de treinamento da Fase 3
(F3-B69). O passo a passo de instalação e de conferência está em `docs/implantacao/roteiro-release-r3.md`.

## Para o operador de caixa

- **Suspender a venda:** `Ctrl+Espaço` guarda a venda em andamento e deixa o caixa livre para o próximo cliente;
  `Ctrl+Shift+Espaço` mostra as suspensas (a de mais de 24 horas aparece destacada) e o Enter traz de volta. O
  `Ctrl+N` (nova venda) também oferece "Suspender (S)". O caixa não fecha com venda suspensa.
- **Complementos:** a porção (ou outro produto com complementos) abre a escolha dos molhos e adicionais; escolha pelo
  número e Enter. O adicional entra no preço do item.
- **Gelada:** `Alt+G` no item marca a bebida gelada (com o acréscimo da loja).
- **Atacado:** `F8` passa a venda para o preço de atacado (e volta ao varejo); quem não tem a permissão chama o
  supervisor.
- **Lote:** o produto com "Solicita Lote PDV" mostra a lista dos lotes (o que vence primeiro em cima); o vencido só sai
  com o supervisor. `Alt+V` mostra os produtos vencidos e a vencer.
- **Etiqueta de balança:** a etiqueta impressa pela balança da loja entra direto com o valor (ou o peso) impresso.
- **Peso digitado:** o produto pesado no caixa pede o peso (kg); quem não tem a permissão chama o supervisor.
- **Preço:** o produto genérico ou "Solicita preço PDV" pede o preço; `Ctrl+F6` altera o preço do item (com o limite de
  desconto); `F6` › 3 dá acréscimo no total.
- **Consulta de preço** (`Ctrl+L`) e **tabela de preços** (`Ctrl+P`, com impressão) sem mexer na venda.
- **Painel do item:** a origem do preço (atacado, mix…), o lote e o estoque da loja; a foto, quando o dono ligar.
- **Gestão de vendas (F12):** a venda cancelada ou devolvida pelo ERP aparece marcada ("CANCELADA NO ERP") e não se
  cancela de novo no caixa.
- **Atalhos:** as teclas da barra seguem o que a loja configurar no ERP; `F1` mostra a lista.

## Para quem libera (o dono e o Encarregado)

- **Crachá:** o supervisor passa o crachá no campo do usuário da liberação e digita o PIN (o PIN continua obrigatório).
  O crachá se imprime no ERP (Usuários › Imprimir crachá) ou no caixa (Central › Impressora e gaveta).
- **Liberações novas:** atacado, alterar preço, lote vencido, peso digitado e venda acima do limite de valor.

## Para o dono (no ERP)

- O **logotipo da loja** sai no cupom: envie o logotipo de novo em Lojas › Anexos (o enviado antes não tem a versão do
  cupom).
- A **venda do caixa** chega com o vendedor, o lote, a marca de peso digitado e o tipo de preço; o molho vinculado ao
  complemento baixa do estoque e entra no custo.
- Com **todos** os caixas no 0.14.0, ligue pelo ERP (Configurações › PDV) o que já foi decidido: a **foto do produto**
  no caixa (D101) e o **limite de 3 vendas suspensas** por caixa (sugestão da D15); o roteiro da R3 tem o passo a passo.
- Continuam **desligados** (ou sem limite) até o dono mudar: as chaves do vendedor (força escolha, solicita na
  finalização e atendente), o limite de valor da venda e a balança serial.
- O **F7 (vendedor)** não tem chave: aparece sozinho quando a loja tem um usuário marcado "É vendedor", e a venda começa
  com o operador quando ele é vendedor da loja.
- Nada fiscal mudou: o cupom continua o comprovante não fiscal de hoje.
