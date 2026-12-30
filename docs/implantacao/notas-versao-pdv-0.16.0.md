# GenesisPDV 0.16.0 (release R5): o que mudou no balcão

Notas curtas da versão (F3-B65), para o operador e para o dono. Servem de base para o material de treinamento da Fase 3
(F3-B69). O passo a passo de instalação e de conferência está em `docs/implantacao/roteiro-release-r5.md`, e a ordem do
que ligar, em `docs/implantacao/checklist-ligar-fase3.md` › R5. Nada fiscal mudou: o cupom continua o comprovante não
fiscal de hoje.

A 0.16.0 traz também tudo o que veio na 0.14.0 (a R3), nas correções da 0.14.1 e na 0.15.0 (a R4: promoções, cliente
novo no caixa, comodato, vales e trocas, baixa interna). A loja que for direto de uma versão mais antiga para a 0.16.0 lê
também as notas dessas versões (`notas-versao-pdv-0.14.0.md`, `notas-versao-pdv-0.14.1.md` e `notas-versao-pdv-0.15.0.md`).

**O orçamento no caixa nasce desligado.** O caixa atualizado vende como antes até o dono ligar "Orçamento PDV" no
ERP. As duas chaves desta versão **só avisam** quantos caixas estão desatualizados (não têm a trava dura das chaves que
mudam o preço): com a chave ligada, o caixa abaixo da 0.16.0 só bipa no `F9` e segue vendendo normalmente.

## Para o operador de caixa

- **Importar um orçamento do ERP (`F9`):** com "Orçamento PDV" ligado, o `F9` abre "Pedidos e orçamentos": digite o
  número do orçamento (321, 00321 ou ORC00321) ou escolha um da lista dos abertos da loja (setas e Enter). Também dá
  para digitar **ORC + número** direto no campo do produto (como o `VC` do vale). Os itens entram com o preço e o
  desconto do orçamento (mesmo acima do limite do operador), o cliente e as observações vêm junto, e cada retornável
  pergunta os "Cascos trazidos", como na leitura normal.
- **O orçamento fica reservado para este caixa** por 2 horas enquanto a venda está aberta: outro caixa que tentar o mesmo
  orçamento recebe "está em uso no caixa N". Sem internet, o caixa importa assim mesmo pelo que conhece, com o aviso na tela.
- **Orçamento vencido:** entra pelos preços de hoje, sem o desconto do orçamento (a mensagem avisa).
- **Item que não dá para trazer pronto** (com complemento obrigatório, lote, balança, variação, combo ou preço digitado)
  fica de fora, com o aviso; passe-o à mão.
- **Tirar o orçamento da venda:** `F9` e `Ctrl+Del`. Os itens dele saem cancelados e a reserva é solta; sem a permissão de
  cancelar item, o supervisor libera (a mesma regra do `F4`).
- **Cancelar a venda** (`Shift+F4`) também solta a reserva: o orçamento volta a ficar livre para outro caixa.
- **Pagou:** o orçamento fica "Convertido" no ERP, ligado à venda.
- **"Nº do orçamento" no início da venda:** se o dono ligar "Solicita o número do orçamento ao iniciar a venda", a primeira leitura de cada
  venda pergunta o número; Enter vazio ou `Esc` começam a venda sem orçamento.

**Ainda não vem nesta versão** (o resto do F3-B63, que o plano prometia para a R5): o "Salvar como orçamento" (criar o
orçamento no caixa e imprimir), os diálogos de complemento, lote, balança, variação, combo e preço durante a importação,
soltar a reserva ao esvaziar a venda (só cancelando ou tirando o orçamento) e renovar a reserva ao recuperar uma venda
suspensa com orçamento. **Publicar a 0.16.0 assim é uma pergunta ao dono** (F3-Q49, D291; `roteiro-release-r5.md` ›
Perguntas ao dono): pela recomendação, a 0.16.0 sai como está e o resto vem numa **0.16.1** (mais uma instalação em cada
caixa); a outra opção é segurar a R5 até o F3-B63 terminar.

## Para quem libera (o dono e o Encarregado)

- **Tirar o orçamento da venda** sem a permissão de cancelar item pede o supervisor (`pdv.venda.cancelar_item`), como o `F4`.
- A importação pede `pdv.orcamento.importar` (o Operador, o Supervisor de caixa e o Encarregado já têm).

## Para o dono (no ERP)

- **A ordem de ligar** está no `checklist-ligar-fase3.md` › R5: primeiro o roteiro da R5 na Treino e os caixas na 0.16.0,
  depois "Orçamento PDV" e, se a loja quiser, "Solicita o número do orçamento ao iniciar a venda".
- **"Orçamento PDV"** (Configurações › PDV, `pdv.orcamento_pdv`) liga também a tecla `F9` "Pedidos/Orçamentos" da
  empresa (a tabela de atalhos, na mesma aba PDV). Se o `F9` estiver ocupado por outra ação, a chave grava mas a tecla
  não: troque a tecla na tabela de atalhos.
- **"Solicita o número do orçamento ao iniciar a venda"** (Configurações › Vendas, `vendas.solicita_id_orcamento`) só
  vale com "Orçamento PDV" ligado.
- **Orçamentos** (Vendas › Orçamentos) mostram a reserva do caixa ("Reservado pelo caixa NN até …"), e "Liberar reserva"
  (com `vendas.cancelar` e o motivo) solta na hora. O orçamento importado e pago fica "Convertido", com a venda.
- **A versão mínima continua a da R4** (0.15.0): nenhuma chave desta versão muda preço num caixa antigo.
- **Caixa abaixo da 0.16.0 com a chave ligada:** a tela da chave mostra "N caixas desatualizados"; o caixa antigo só
  bipa no `F9` (nada se perde, ele não vê o orçamento).
- **Atualização que dá errado:** se a atualização do banco do caixa falhar, o caixa volta o banco ao de antes sozinho e
  pede para instalar de novo a versão anterior (nada se perde). O roteiro da volta é o
  `docs/implantacao/roteiro-volta-versao-pdv.md`.

## Pendências que continuam abertas

- **O roteiro da R4 na Treino** (`roteiro-release-r4.md`) ainda não está registrado no `docs/andamento.md`: rode-o (ou os
  passos que faltarem) no mesmo caixa, antes do roteiro da R5.
- **A 0.16.0 sem o "Salvar como orçamento"** e sem as outras partes do F3-B63 (acima): pergunta F3-Q49 ao dono.
- **O roteiro do Velopack no Windows** (F3-B8) não foi rodado até esta release: pela D268, a pergunta F3-Q33 (como
  atualizar os caixas) **volta ao dono** (`roteiro-release-r5.md` › Perguntas ao dono). Até a resposta, os caixas seguem
  pelo instalador de hoje, um de cada vez.
