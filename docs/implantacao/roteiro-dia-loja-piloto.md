# Um dia de operação da loja piloto com o Genesis (critério PDV-2 da Fase 3)

O último item da Definição de pronto da Fase 3 (roadmap › Fase 3; plano › F3-B70; D270): **um dia inteiro da loja
piloto sem abrir o ERP para nada do balcão** (fora o crediário, o cartão integrado e o PIX automático, que são da Fase 4
e da Fase 6). O caixa faz a venda, a troca, o vale, o comodato, o orçamento, a sangria e o fechamento; o escritório só
olha o resultado no fim do dia. Sem variações (D43) e sem pré-venda (F3-Q47).

**Este roteiro não tem dado real:** a loja, a data, os produtos e as pessoas são os da Ice Beer no dia, escolhidos pelo
dono; nada disso entra no repositório (público, D60). As anotações do dia ficam com o dono (o "Registro do dia", no fim,
vai preenchido só com "ok" ou o problema, sem nome de cliente, CPF, valor de venda ou foto de cupom).

**O ensaio na loja Treino vem antes e não prova o item:** ele mostra que o caixa e o ERP estão prontos; o item só fecha
com o dia de verdade na loja piloto.

## O que o dono decide antes (pendente do dono)

A recomendação já aprovada (D270, aval do dono em 24/12/2026): **um caixa da loja piloto, num dia fraco, com a NFC-e de
cada venda lançada no Nuvem3 na hora** (D42: o Genesis não emite nada fiscal até a Fase 3F) e **os totais dos dois
sistemas conferidos no fim do dia**. Falta o dono dizer:

1. **A loja** (qual das lojas do piloto; o caixa é um só).
2. **A data** (um dia fraco; de preferência começo de semana, longe de feriado e de jogo).
3. **Quem lança a NFC-e no Nuvem3** a cada venda do Genesis (e quem confere os totais no fim do dia).

Até o dono responder, o item fica **pendente do dono** no roadmap.

## Lista de entrada (tudo marcado antes do dia)

Nenhum item abaixo pode estar em aberto no dia. Se algum faltar, o dia muda de data.

| # | Item | Como conferir | Feito |
|---|---|---|---|
| 1 | O fechamento da Fase 2 executado (o estoque da loja conferido, as NF-e reais, a transferência e a tolerância) | `checklist-fechamento-fase2.md` › Registro da execução, todos os passos com "ok" | [ ] |
| 2 | O caixa da loja piloto na **última release** do PDV (a 0.17.0, R6, ou a que vier depois dela) e a versão mínima na VPS | ERP › Cadastros › PDVs / Terminais: a versão do caixa; `implantar.sh pdv minima` na VPS | [ ] |
| 3 | Os roteiros do Windows das releases rodados no caixa da Treino, sem problema aberto | `pendencias-windows-fase3.md`: nenhuma linha "pendente do dono" que o dia use (impressora, leitor, gaveta, instalação) | [ ] |
| 4 | A lista do que ligar cumprida na loja piloto, na ordem dela (as chaves, as permissões por cargo e o teste rápido de cada recurso) | `checklist-ligar-fase3.md`, com a revisão do dono (o "Pronto" do F3-B69) | [ ] |
| 5 | A **cópia do banco fora da VPS** funcionando (a diária no Backblaze, com a restauração ensaiada) | `infra/producao/README.md` › Cópia fora da VPS: `implantar.sh estado` com a cópia ligada e o último dia completo; a restauração do ensaio registrada (BV-B5, D163) | [ ] |
| 6 | A **conciliação com o Nuvem3 combinada**: quem lança a NFC-e, em que momento, e como os totais do dia são conferidos | as três respostas do dono acima, anotadas no Registro do dia | [ ] |
| 7 | O treinamento dado a quem trabalha no dia (o operador, quem libera e o escritório) | `treinamento-fase3-operador.md`, `treinamento-fase3-quem-libera.md`, `treinamento-fase3-escritorio.md` | [ ] |
| 8 | O fundo de troco, a impressora com papel, o leitor e a gaveta testados no caixa na véspera | `roteiro-piloto.md` › 2.3 e 2.5 | [ ] |

## O dia

1. **Abertura (antes de a loja abrir).** O operador abre o caixa com o fundo de troco. No ERP, o escritório confere o
   caixa "Online" em PDVs / Terminais e **fecha o ERP** até o fim do dia (o teste é não precisar dele).
2. **A venda do balcão, a cada cliente.** O caixa vende pelo Genesis (o leitor, a balança ou o peso digitado, o lote,
   os complementos, a gelada, as promoções, o vendedor, o F8 e o parcelado quando a loja usar). **A NFC-e de cada venda
   sai pelo Nuvem3 na hora**, por quem o dono escolheu, com o mesmo total. Venda com cliente: F5 (o cliente da loja ou
   o cadastro rápido, Ins).
3. **O que aparecer no dia, sempre pelo caixa** (o que não aparecer não precisa ser forçado):
   - a **troca** (Ctrl+T) com o vale-troca e o uso de um vale no pagamento (F10 › Vale, com os 4 dígitos);
   - o **comodato** de cascos a um cliente identificado (o termo em 2 vias) e a devolução no F11 › V;
   - o **orçamento** (F9: importar o do ERP ou salvar um no caixa);
   - a **baixa interna** (avaria ou consumo), com o motivo e a liberação;
   - a **venda suspensa** e recuperada; o **cancelamento** da última venda com o supervisor;
   - a **sangria** e o **reforço**.
4. **Sem internet (se acontecer):** o caixa continua vendendo; ao voltar, a fila sobe sozinha. Anote o horário e quanto
   tempo ficou sem.
5. **Fechamento (fim do dia).** O operador fecha o caixa (a contagem por forma). Depois, e só então, o escritório abre o
   ERP:
   - Financeiro › Fechamento de caixa › a sessão do dia › **Conferir** (a diferença dentro da tolerância da loja);
   - os **totais do dia** do Genesis (Relatórios › Vendas por forma de pagamento, a loja e o dia) contra os do Nuvem3
     (as NFC-e do dia): o mesmo total e a mesma quantidade de vendas, fora as canceladas;
   - PDVs / Terminais › o caixa: **nada em "Eventos com erro"** e a fila zerada;
   - o Dashboard: os alertas do dia lidos (um alerta não reprova o dia; um alerta sem explicação, sim).

## O que reprova o dia

- Alguém precisou abrir o ERP durante o expediente para uma coisa do balcão (fora o crediário, o cartão integrado e o
  PIX automático, que o caixa ainda não faz).
- Os totais do Genesis e do Nuvem3 não batem e a diferença não se explica por uma venda que não teve NFC-e lançada.
- Ficou evento com erro no caixa, ou a fila não zerou no fim do dia com a internet no ar.

Reprovado, o dono anota o motivo; a sessão corrige o que for do sistema e o dia é marcado de novo.

## Registro do dia (preenchido pelo dono)

| Campo | Anotação |
|---|---|
| Loja e data | pendente do dono |
| Quem lançou a NFC-e no Nuvem3 / quem conferiu os totais | pendente do dono |
| Lista de entrada (itens 1 a 8) | pendente do dono |
| Precisou abrir o ERP durante o dia? (o quê e por quê) | pendente do dono |
| Totais Genesis × Nuvem3 (bateram? a diferença explicada) | pendente do dono |
| Eventos com erro / fila no fim do dia | pendente do dono |
| Ficou sem internet? (quanto tempo) | pendente do dono |
| Resultado (aprovado ou o motivo da reprovação) | pendente do dono |
