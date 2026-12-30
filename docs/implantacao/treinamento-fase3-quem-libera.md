# Treinamento da Fase 3: quem libera (o dono e o Encarregado)

Material curto para quem libera as ações no caixa e confere o dinheiro do dia (F3-B69; roadmap §14), feito a partir das
notas de cada versão (`notas-versao-pdv-0.14.0.md` até `notas-versao-pdv-0.17.0.md`). As telas estão descritas em
texto; os exemplos são inventados. Quem libera também precisa conhecer o material do operador
(`treinamento-fase3-operador.md`): é ele que chama você.

Os nomes dos perfis abaixo são os **padrões** do ERP (Cadastros › Perfis de acesso): Operador de caixa, Supervisor de
caixa, Encarregado e Gerente. Um perfil personalizado libera o que as permissões dele tiverem, marcadas na mesma tela.

## 1. Como liberar no caixa

O caixa abre a janela **"Liberação do supervisor · <ação>"** (por exemplo "Peso digitado") com os campos:

1. **Usuário:** passe o **crachá** no leitor (ou digite o usuário).
2. **PIN:** digite o seu PIN. O PIN é sempre obrigatório, mesmo com o crachá.
3. **Motivo:** sempre obrigatório, em toda liberação (de 1 a 255 letras; sem ele o caixa recusa com "Informe o motivo
   da liberação"). Escreva o que aconteceu ("balança sem leitura", "cliente de atacado"). Enter libera; `Esc` desiste,
   e nada muda na venda.

Se o seu perfil não tem a permissão da ação, aparece **"Liberação negada"** e nada muda na venda. Quando a mesma ação
precisa de duas liberações (o peso digitado de um produto sem estoque, por exemplo), o caixa pede a segunda logo em
seguida. Cada liberação fica gravada com quem liberou e o motivo, e aparece na Auditoria do ERP.

**O crachá** se imprime no ERP (Cadastros › Usuários › o usuário › Imprimir crachá, em folha A4) ou no próprio caixa
(Central do PDV, engrenagem ⚙ › Impressora e gaveta). Guarde o crachá com você: com ele e o seu PIN, alguém libera em
seu nome.

## 2. As liberações novas da Fase 3

| O caixa pede | Permissão | Quem libera (perfis padrão) | O que conferir antes |
|---|---|---|---|
| Preço de atacado (`F8`) | `pdv.venda.tipo_preco_atacado` | Supervisor de caixa, Encarregado, Gerente | a quantidade é mesmo de atacado |
| Alterar o preço (`Ctrl+F6`) ou o preço de produto sem preço | `pdv.venda.alterar_preco` | Supervisor de caixa, Encarregado, Gerente | o preço novo; o limite de desconto continua valendo |
| Peso digitado (sem balança ou com ela falhando) | `pdv.venda.peso_manual` | Supervisor de caixa, Encarregado, Gerente | o peso, na balança da loja |
| Venda acima do limite de valor (se a loja definir um limite) | `pdv.venda.exceder_limite_valor` | Supervisor de caixa, Encarregado, Gerente | o total e a forma de pagamento |
| Lote vencido | `pdv.venda.vender_vencido` | **só o Gerente** (com o motivo) | a validade; o normal é não vender |
| Troca e devolução (`Ctrl+T`) por quem não tem a permissão | `pdv.troca.realizar` | Supervisor de caixa, Encarregado, Gerente | o cupom e o estado do produto |
| Troca fora do prazo, troca sem a venda e o vale vencido | `pdv.troca.fora_prazo` | Encarregado, Gerente | por que o cliente não tem o cupom ou passou do prazo |
| Dinheiro saindo da gaveta (troca com saída em dinheiro e resgate de vale no `F11` › C) | `pdv.troca.devolver_dinheiro` | Encarregado, Gerente | o valor, contado na frente do cliente |
| Comodato acima do limite por cliente (padrão 6 cascos) | `pdv.vasilhame.comodato` ("Emprestar cascos em comodato") | Supervisor de caixa, Encarregado, Gerente | quantos cascos o cliente já tem emprestados |
| Baixa interna por quem não tem a permissão | `pdv.pagamento.consumo_interno` | Supervisor de caixa, Encarregado, Gerente | o produto e o motivo (parte 4) |
| Tirar o orçamento da venda (`F9` › `Ctrl+Del`) sem a permissão de cancelar item | `pdv.venda.cancelar_item` | o mesmo do `F4` | os itens que saem |

O Supervisor de caixa **não** libera dinheiro saindo da gaveta nem a troca fora do prazo: isso é do Encarregado ou do
Gerente (decisões do dono D91 e D224).

## 3. Conferência do fechamento (no ERP; desde a Fase 3)

Depois que o caixa fecha, o dono (ou quem tem `fechamentos_caixa.conferir`: nos perfis padrão, o Gerente, o Financeiro
e o Administrador) confere o dinheiro de cada sessão.

1. ERP › **Financeiro › Fechamento de caixa**. A lista mostra cada sessão com a situação: **Aberta**, **Fechada**,
   **Conferida** ou **Divergente**. O filtro **"Somente com diferença"** mostra só as que têm diferença.
2. Abra a sessão. O bloco **"Resumo por forma de pagamento"** mostra o que o caixa calculou e o que o operador contou.
3. No bloco **"Conferência por forma de pagamento"**, o valor contado vem preenchido com o que o operador informou.
   Corrija cada forma com o que você contou de verdade (o dinheiro no cofre, o relatório da maquininha, o extrato do
   PIX). A diferença aparece enquanto você digita, e o selo muda entre "Conferida" e "Divergente".
4. Escreva a **observação** quando houver diferença (o que foi visto) e aperte **"Conferir"**.
5. Errou? **"Refazer conferência"** grava a nova, e a anterior fica na Auditoria.

Avisos que podem aparecer no topo da conferência:

- **Eventos pendentes do caixa:** ainda há vendas desse caixa a chegar na nuvem. Espere o caixa enviar (ele precisa
  estar ligado e com internet) antes de conferir.
- **O cálculo da nuvem difere do enviado pelo caixa:** veja a fila de decisão do terminal (Cadastros › PDVs/Terminais ›
  o caixa) ou chame o suporte.

**A tolerância** (Cadastros › Configurações › PDV › "Tolerância de diferença no fechamento"): o padrão é **R$ 0,00**, e
aí qualquer centavo deixa a sessão "Divergente" (D114). Se preferir, informe outro valor (por exemplo R$ 0,05). A
conferência **não muda** nada do que veio do caixa: ela só registra o que você contou.

**O comprovante de reforço e de sangria:** Vendas › Reforço de caixa (ou Sangria) › o movimento › **"Imprimir
comprovante"**, em 2 vias, com a assinatura de quem retira.

## 4. Baixa interna (só se a loja usa e o dono ativou; D102)

A baixa interna tira do estoque a mercadoria que sai sem venda: **"Avarias"** (lata amassada, produto quebrado) e
**"Baixas de utilização em loja"** (o consumo da própria loja). O operador passa os itens e escolhe a forma no
pagamento; para quem não tem a permissão, você libera.

Antes de liberar, confira:

- o produto e a quantidade (a baixa vale pelo total da "venda", sozinha, sem troco e sem gaveta);
- o **motivo** que o operador digitou (de 3 a 255 letras): escreva o que aconteceu, não só "avaria". O motivo vai na
  baixa e na auditoria da liberação.

Depois:

- Sai o comprovante **"BAIXA INTERNA — NÃO É DOCUMENTO FISCAL"**. Guarde junto com o produto avariado, se a loja
  costuma devolver ao fornecedor.
- **Desfazer:** no caixa, `F12`, a baixa, "Cancelar a baixa" (nada sai da gaveta).
- No fechamento, a baixa não aparece na contagem; no resumo do dia ela tem a linha "Baixa interna".
- **No ERP**, a baixa aparece em Vendas › Vendas marcada "Baixa interna" (com o filtro) e fica **fora** dos relatórios
  de venda, do Início e dos totais da tela. A despesa pelo custo é da Fase 4.

## 5. O que muda para quem libera em cada versão

- **0.14.0:** o crachá e as liberações de atacado, alterar preço, lote vencido, peso digitado e limite de valor.
- **0.14.1:** a segunda liberação logo em seguida quando a ação precisa de duas.
- **0.15.0:** troca, troca fora do prazo, dinheiro saindo da gaveta, comodato acima do limite e baixa interna.
- **0.16.0 e 0.16.1:** tirar o orçamento da venda; o "Salvar como orçamento" pede `pdv.orcamento.criar` (o Operador já
  tem); o peso e o preço nos diálogos da importação pedem a mesma liberação da venda normal.
- **0.17.0:** nada novo para liberar.

A atualização sozinha dos caixas **vem depois**: até lá, quem instala a versão nova é o dono, um caixa de cada vez.

## Para a revisão do dono

- [ ] A tabela da parte 2 bate com quem libera na loja (se um Encarregado de verdade precisar de mais ou de menos, a
      mudança é na tela Perfis de acesso, não no caixa).
- [ ] A tolerância do fechamento: fica em R$ 0,00 ou muda (parte 3).
- [ ] Quem confere o fechamento em cada loja (o dono, ou quem tem `fechamentos_caixa.conferir`: nos perfis padrão, o
      Gerente, o Financeiro e o Administrador; tire a permissão do perfil de quem não deve conferir).
