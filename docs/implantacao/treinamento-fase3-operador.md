# Treinamento da Fase 3: operador de caixa

Material curto para o operador de caixa (F3-B69; roadmap §14, trilha "Treinamento e suporte"), feito a partir das notas
de cada versão (`notas-versao-pdv-0.14.0.md` até `notas-versao-pdv-0.17.0.md`). As telas estão descritas em texto: o
nome da janela, o que aparece nela e a tecla que se aperta. Os exemplos são inventados (loja Treino, "Cliente Teste",
preços de exemplo).

**Antes de treinar, confira três coisas com o dono:**

1. O caixa está na **0.17.0** (a Central do PDV, engrenagem ⚙, mostra a versão). Cada parte abaixo diz a versão mínima;
   abaixo dela a tecla bipa e nada acontece.
2. O que a loja **ligou** no ERP (`checklist-ligar-fase3.md`). Quase tudo da Fase 3 nasce desligado: o que não foi
   ligado não aparece no caixa, e o treino dessa parte fica para quando o dono ligar.
3. Nada fiscal mudou: o cupom continua o comprovante **não fiscal** de hoje, e a NFC-e continua no Nuvem3.

A atualização sozinha dos caixas (sem instalar à mão) **vem depois**: até lá, quem instala a versão nova é o dono, um
caixa de cada vez.

## As teclas novas, numa folha

| Tecla | O que faz | Parte |
|---|---|---|
| `Ctrl+Espaço` | suspende a venda em andamento | 1 |
| `Ctrl+Shift+Espaço` | mostra as vendas suspensas para trazer de volta | 1 |
| `Ctrl+T` | troca e devolução | 2 |
| `Ctrl+Shift+T` | imprime o cupom de troca (sem preços, para presente) | 2 |
| `F11` › C | vales avulsos: emitir, resgatar em dinheiro, cancelar | 2 |
| `F11` › V | devolução de cascos (e o crédito do casco em vale) | 3 |
| `F9` | pedidos e orçamentos: importar, salvar como orçamento, tirar da venda | 7 |
| `F5` › `Ins` | cadastrar um cliente novo no caixa | 3 |
| `F1` | a lista de todas as teclas do caixa (seguem o que a loja configurou no ERP) | — |

## 1. Suspender e recuperar a venda (desde a 0.14.0)

**Quando usar:** o cliente esqueceu a carteira ou foi buscar mais um produto, e a fila não pode esperar.

- `Ctrl+Espaço` guarda a venda em andamento e deixa a tela livre para o próximo cliente. O `Ctrl+N` (nova venda) também
  oferece "Suspender (S)".
- `Ctrl+Shift+Espaço` abre a janela das **vendas suspensas**: uma linha por venda, com a hora, o total e os itens; a de
  mais de 24 horas aparece destacada. Escolha com as setas e Enter traz de volta, com os mesmos preços que o cliente
  viu.
- A loja pode limitar quantas vendas ficam suspensas por caixa (a sugestão para a Ice Beer é 3): passando do limite, o
  caixa recusa com o aviso.
- **O caixa não fecha com venda suspensa:** no fechamento, ele lista as suspensas para trazer de volta ou cancelar.

**Treino rápido:** comece uma venda com dois itens, suspenda, faça outra venda inteira, traga a suspensa de volta e
pague.

## 2. Troca, devolução e vale (desde a 0.15.0)

### Troca e devolução (`Ctrl+T`)

1. `Ctrl+T` abre **Troca e devolução**. Leia o cupom de troca (ou o cupom da venda), ou digite o número da venda ou o
   CPF do cliente.
2. Aparece a lista dos itens da venda: marque os que voltam e a quantidade.
3. Escolha a saída:
   - **Vale-troca:** sai impresso, com um código e **4 números de conferência**. É o que o cliente leva.
   - **Dinheiro:** sai da gaveta. Pede a liberação de quem tem a permissão (o Encarregado ou o gerente).
   - **Troca imediata:** o cliente já leva outro produto, e o vale paga a venda seguinte na hora.
4. Sai o comprovante da troca.

Regras que o operador precisa saber:

- A troca pede a permissão de troca (o Supervisor de caixa e o Encarregado têm). Sem ela, o caixa chama quem libera.
- A troca **fora do prazo** ou **sem a venda** (o cliente perdeu o cupom e não achamos a venda) só sai com o
  Encarregado ou o gerente.
- A venda que teve troca **não se cancela mais no caixa**.

### Cupom de troca (`Ctrl+Shift+T`)

Para o cliente que vai dar de presente: imprime o cupom **sem os preços**, que depois serve para a troca. A Gestão de
vendas (`F12`) também imprime.

### Pagar com vale

No pagamento, escolha a forma **"Vale Compra"**, leia o código do vale e digite os 4 números de conferência impressos
nele. O cupom mostra o saldo que sobrou no vale. Sem internet, o caixa aceita pelo saldo que conhece. O vale vencido
pede o Encarregado.

### Vales avulsos (`F11` › C)

- **Emitir** um vale-compra impresso (um crédito por reclamação, por exemplo).
- **Resgatar em dinheiro** o saldo de um vale: o dinheiro sai da gaveta, com a liberação do Encarregado ou do gerente.
- **Cancelar** um vale emitido errado **nesta mesma sessão**.
- O vale perdido se troca por outro com o mesmo saldo.

**Treino rápido:** venda de teste com dois produtos; troca de um deles por vale-troca; a próxima venda paga com esse
vale (código e os 4 números); confira o saldo no cupom.

## 3. Cliente no caixa e comodato de cascos (desde a 0.15.0)

### Cliente novo (`F5` › `Ins`)

`F5`, digite o CPF (ou o CNPJ) e aperte `Ins`: abre **Novo cliente** com o documento já preenchido. Digite o nome (o
telefone e o endereço são opcionais) e Enter. O cliente entra na venda e vai para o ERP sozinho.

### Comodato de cascos (só se o dono ligar, depois do "ok" do contador)

O cliente leva o casco emprestado e devolve depois. Só funciona **com o cliente na venda** (`F5`).

1. Ao passar o produto retornável, o diálogo dos cascos mostra a opção **"Emprestar"**: informe quantos cascos vão
   emprestados.
2. Os cascos emprestados **não são cobrados**.
3. Sai o **termo de empréstimo de vasilhame em 2 vias**, com a linha de assinatura: o cliente assina, a loja guarda uma
   via e a outra é do cliente.
4. Acima do limite por cliente (a sugestão é 6 cascos), o caixa pede o supervisor.

**A devolução** é no `F11` › V: escolha o cliente e quantos cascos voltaram; o saldo de cascos dele baixa. O cliente que
devolve cascos também pode levar o crédito do casco num vale.

**Casco trazido na venda normal (desde a 0.14.1):** o `F4` não tira a linha do casco. Se o cliente trouxe o vazio, vá ao
produto cheio, `F3`, Enter, e informe os cascos trazidos.

**Treino rápido:** cadastre o "Cliente Teste" no `F5` › `Ins`, empreste 2 cascos (confira as 2 vias do termo) e devolva
os 2 no `F11` › V.

## 4. Etiqueta de balança (desde a 0.14.0)

A etiqueta que a **balança da loja** imprime (o código de barras que começa com 2) entra direto com o valor (ou o peso)
impresso nela: não se digita nada.

- A linha da etiqueta **não muda de quantidade** (o `5*` antes da etiqueta é recusado: a etiqueta já contém a
  quantidade) e, na etiqueta por valor, também não se altera o preço nem se marca gelado.
- "Etiqueta de balança ilegível, bipe de novo": o código não fechou a conta. Bipe outra vez; se continuar, chame o
  encarregado (a etiqueta pode estar amassada ou o produto não está ligado à balança no cadastro).

## 5. Peso digitado (desde a 0.14.0)

- **Com balança ligada ao caixa:** ao passar um produto pesado, abre **"Balança ─ <produto>"**, que já começa a ler.
  Ponha o produto no prato e espere: o peso parado entra sozinho. Enter lê de novo; `Esc` volta sem incluir.
- **Sem balança, ou se ela falhar:** abre **"Peso (kg)"** para digitar. Digitar o peso pede a permissão (o Supervisor de
  caixa tem); quem não tem chama o supervisor. Cada peso digitado fica registrado com quem digitou e quem liberou.
- Digite o peso em quilos: `0,350` é 350 gramas.

## 6. Promoções no cupom (desde a 0.15.0, quando o dono ligar)

Nada a digitar. Com as promoções ligadas pelo dono:

- O "leve 3 pague 2", o desconto em % no item e o preço fixo entram **sozinhos** quando o produto é passado; o desconto
  aparece na linha e no cupom, com o nome da promoção.
- A promoção por forma de pagamento ("pagar tudo no PIX com 5%", por exemplo) aparece no pagamento.
- A promoção **não gasta** o limite de desconto do operador.

**Treino rápido:** passe 3 unidades do produto de teste da promoção "leve 3 pague 2" e confira o desconto no cupom.

## 7. Orçamento no caixa (`F9`; desde a 0.16.0, quando o dono ligar "Orçamento PDV")

### Importar um orçamento feito no ERP

1. `F9` abre **"Pedidos e orçamentos"**: digite o número do orçamento (321, 00321 ou ORC00321) ou escolha um da lista
   dos abertos da loja (setas e Enter). Também dá para digitar **ORC + número** direto no campo do produto.
2. Os itens entram com o preço e o desconto do orçamento; o cliente e as observações vêm junto. Cada retornável pergunta
   os "Cascos trazidos", como na leitura normal.
3. O item com complemento, lote, peso, combo ou preço digitado abre o mesmo diálogo da venda normal, **um por vez**
   (0.16.1). `Esc` num diálogo deixa só aquele item de fora, com o aviso no fim.
4. Pague normalmente: o orçamento fica "Convertido" no ERP.

O que acontece no caminho:

- **O orçamento fica reservado para este caixa** enquanto a venda está aberta; outro caixa recebe "está em uso no caixa
  N".
- **Orçamento vencido:** entra pelos preços de hoje, sem o desconto do orçamento (a mensagem avisa).
- **Tirar o orçamento da venda:** `F9` e `Ctrl+Del` (os itens dele saem cancelados). Sem a permissão de cancelar item,
  o supervisor libera, como no `F4`. Cancelar a venda (`Shift+F4`) ou tirar o último item também solta o orçamento.
- Se o dono ligou "Nº do orçamento no início da venda", a primeira leitura pergunta o número; Enter vazio ou `Esc`
  começam a venda sem orçamento.

### Salvar a venda como orçamento (`F9` › `Ctrl+S`; desde a 0.16.1)

O cliente montou a venda e pediu só o orçamento:

1. Com a venda na tela, `F9` e `Ctrl+S` abrem **"Salvar como orçamento"**: o nome do cliente (sem cliente na venda,
   digite o nome), o telefone, o e-mail, a validade (15 dias) e uma observação.
2. Enter salva: a venda sai da tela **sem cobrar nada e sem baixar estoque**, e sai impresso o orçamento com o número
   ORC… e o código de barras. Na 0.17.0, a impressão segue o texto que a loja editou no ERP.
3. O cliente traz o papel depois, em qualquer caixa da loja (ou o ERP converte em venda).

Cuidados:

- **Só com internet:** sem conexão, o caixa avisa "requer conexão com a nuvem" e a venda continua na tela.
- **"Nº pendente":** se a nuvem demorar a dar o número, o orçamento fica salvo assim mesmo e aparece no `F9` com "Nº
  pendente". Quando o número chegar, selecione-o e `Ctrl+P` imprime. **Não salve de novo.**
- O caixa explica quando a venda não pode virar orçamento (pagamento já lançado, acréscimo no total, complemento,
  balança por valor, venda vazia).

**Treino rápido:** importe um orçamento de teste do ERP pelo `F9` e pague; depois monte outra venda e salve como
orçamento.

## 8. Baixa interna (só se a loja usa e o dono ativou; D102)

A mercadoria que sai **sem venda** (lata amassada, consumo da loja) passa no caixa normalmente, e no pagamento se
escolhe a forma da baixa: **"Avarias"** ou **"Baixas de utilização em loja"**.

1. Passe os itens como numa venda.
2. No pagamento, escolha a forma da baixa. Ela vale pelo **total**, sozinha (sem outra forma junto), sem troco e sem
   abrir a gaveta.
3. O caixa pede o **motivo** (de 3 a 255 letras, por exemplo "lata amassada no recebimento") e, para quem não tem a
   permissão, o **supervisor**.
4. Sai o comprovante **"BAIXA INTERNA — NÃO É DOCUMENTO FISCAL"**.

- Desconto e acréscimo à mão, casco emprestado, vazio trazido e crédito de casco são recusados na baixa.
- **Desfazer:** `F12`, escolha a baixa e "Cancelar a baixa" (nada sai da gaveta). A baixa não tem troca.
- No fechamento, a baixa **não entra na contagem do dinheiro**; no resumo do dia ela tem uma linha própria.

**Treino rápido:** uma baixa de teste com o motivo e o cancelamento dela no `F12`.

## 9. Quando o caixa chama o supervisor

O caixa abre a janela de liberação e o supervisor passa o **crachá** (ou digita o usuário), digita o **PIN** e o
**motivo** (sempre obrigatório, em toda liberação). As liberações da Fase 3:

- preço de atacado (`F8`), alterar preço (`Ctrl+F6`), peso digitado, venda acima do limite de valor;
- lote vencido: só o **gerente** libera, com o motivo (o Supervisor de caixa e o Encarregado recebem "Liberação
  negada");
- troca sem a permissão, troca fora do prazo ou sem a venda, dinheiro saindo da gaveta na troca e no resgate de vale;
- comodato acima do limite por cliente, baixa interna para quem não tem a permissão;
- tirar o orçamento da venda (`F9` › `Ctrl+Del`) sem a permissão de cancelar item.

## 10. O que não muda (0.17.0)

A 0.17.0 não traz nada novo para o balcão. Às vezes o caixa baixa de novo os cadastros, por pedido do ERP, **sem parar
de vender**: dá para bipar, pagar, suspender e recuperar normalmente. A pesquisa de produto (`F2`) pode ficar um pouco
mais lenta por alguns segundos depois disso; ela nunca trava.

## Para a revisão do dono

- [ ] O texto está claro para o operador (o dono lê como se fosse o operador novo).
- [ ] Os "treinos rápidos" cabem num turno fraco, no caixa da Treino.
- [ ] As partes que a loja não vai ligar (comodato, baixa interna, orçamento) estão marcadas para pular.
