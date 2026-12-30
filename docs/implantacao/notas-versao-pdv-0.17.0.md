# GenesisPDV 0.17.0 (release R6): o que mudou no balcão

Notas curtas da versão (F3-B68), para o operador e para o dono. Servem de base para o material de treinamento da Fase 3
(F3-B69). O passo a passo de instalação e de conferência está em `docs/implantacao/roteiro-release-r6.md`, e a ordem do
que ligar, em `docs/implantacao/checklist-ligar-fase3.md` › R6 (nada a ligar nesta versão). Nada fiscal mudou: o cupom
continua o comprovante não fiscal de hoje.

A 0.17.0 traz também tudo o que veio até a 0.16.1 (a R3, a R4, a R5 e a 0.16.1). A loja que for direto de uma versão mais
antiga para a 0.17.0 lê também as notas dessas versões (`notas-versao-pdv-0.14.0.md` até `notas-versao-pdv-0.16.1.md`).

**Nesta versão não há chave nova para ligar.** O que muda é por dentro: quando o ERP pede para um caixa baixar de novo
um grupo de cadastros (Terminais › o caixa › Ressincronizar), ou quando a nuvem é restaurada de um backup, o caixa
baixa tudo numa cópia separada, **sem parar de vender**, e troca no fim. A diferença para as versões de antes: o
cadastro que o ERP não manda mais para esta loja (um tipo de estoque que deixou de ser vendável, um produto de outra
loja, uma marca que saiu) **sai do caixa**. Antes ele ficava até alguém apagá-lo no ERP.

## Para o operador de caixa

- **Nada muda no balcão.** A venda continua normal durante a ressincronização: dá para bipar, pagar, suspender e
  recuperar enquanto o caixa baixa os cadastros de novo. A troca no fim leva uma fração de segundo.
- **A pesquisa de produto (`F2`)** pode ficar um pouco mais lenta por alguns segundos depois da troca, enquanto o caixa
  refaz o índice da pesquisa; ela nunca trava.
- **O orçamento salvo no caixa** (o "Salvar como orçamento" do `F9`) sai na impressora térmica com o texto do template
  que a loja editou no ERP (Cadastros › Configurações › aba Orçamentos; a pré-visualização mostra como fica). Sem
  edição, sai como na 0.16.1.

## Para o dono (no ERP)

- **Ressincronizar um caixa** (Terminais › o caixa › Ressincronizar, com o grupo de cadastros) agora também tira do
  caixa o que saiu do filtro da loja. O resultado aparece no Painel de saúde do caixa (Central › aba 5) como
  "Cadastros baixados de novo".
- **O que foi criado no caixa e ainda não subiu** (um vale emitido aqui, um orçamento salvo aqui, um cliente novo) fica
  guardado durante a troca; a versão do ERP desse cadastro entra quando o caixa terminar de subir o que é dele. O
  cliente de uma venda aberta ou suspensa e o vale que está pagando uma venda em curso também ficam.
- **Pouco espaço no disco do caixa:** a cópia separada precisa de mais ou menos o dobro do tamanho dos cadastros. Sem
  espaço (também se o disco encher no meio), o caixa baixa por cima, como a 0.16.1, e o Painel de saúde mostra "Pouco
  espaço para baixar os cadastros": libere espaço e peça a ressincronização de novo pelo ERP. Se a troca falhar três
  vezes por outro motivo, o caixa também baixa por cima e mostra "Cadastros baixados por cima".
- **No ERP, o comando de ressincronizar aparece "executado" assim que o caixa o recebe** (ele marcou os cadastros para
  baixar); a troca em si aparece depois, no Painel de saúde do caixa e nas ocorrências do terminal.
- **A versão mínima continua a da R4** (0.15.0): nada desta versão muda preço ou dinheiro num caixa antigo. O caixa da
  0.13.0 à 0.16.1 continua funcionando com a API nova; só o que saiu do filtro fica nele até atualizar.
- **Atualização que dá errado:** a 0.17.0 não muda o banco do caixa da 0.16.1 (nenhuma migração). Voltar à 0.16.1 é
  instalar a 0.16.1 por cima, respondendo "Sim" ao aviso de versão mais antiga, sem o Restaurar backup
  (`docs/implantacao/roteiro-release-r6.md` › Volta de versão); nada se perde.

## Pendências que continuam abertas

- **Os roteiros da R4, da R5 e da 0.16.1 na Treino** ainda não estão registrados no `docs/andamento.md` (pela D295 o da
  0.16.1 fica para quando a primeira loja entrar): rode o que faltar no mesmo caixa, antes do roteiro da R6.
- **O roteiro do Velopack no Windows** (F3-Q33 (A), D293): o dono roda o `ROTEIRO.txt` do pacote no caixa da Treino
  **antes da R6**. Até lá, os caixas seguem pelo instalador de hoje, um de cada vez.
- **A cópia do banco fora da VPS** (BV-B5) com uma restauração ensaiada, antes das lojas.
