# Roteiro: voltar um caixa à versão anterior do GenesisPDV

_F3-B52c (D240; README do PDV › decisão 137; README da API › decisão 279). Vale da R4 (PDV 0.15.0) em diante, sem o
Velopack: o caixa não atualiza sozinho nem volta sozinho de programa; o banco é o que volta._

**O caminho preferido é sempre uma versão corrigida por cima** (o suporte publica a 0.15.1, a loja instala por cima e
nada volta). Este roteiro é para quando isso não dá a tempo e o caixa precisa vender hoje.

## Antes de tudo: com a versão mínima marcada, desfaça antes de voltar

Se a versão nova já foi marcada como mínima na VPS (`implantar.sh pdv minima`), o caixa na versão anterior avisa no
login que precisa atualizar e, se for preciso ativá-lo de novo, a ativação é recusada. Por isso, na VPS, como root,
**antes** de mexer no caixa:

```bash
/opt/genesis/implantar.sh pdv minima                    # mostra a mínima em vigor
/opt/genesis/implantar.sh pdv minima 0.15.0 --desfazer  # tira a marca da versão que vai ser deixada
```

Com a marca tirada, vale a mínima marcada antes (se havia); sem nenhuma, a nuvem passa a mandar ao caixa uma mínima
neutra, e o aviso "a nuvem pede o GenesisPDV 0.15.0" some do login (e da Central › Saúde) no próximo contato do caixa
com a nuvem, também no caixa que já tinha guardado o aviso. Os recursos com trava continuam ligados: o caixa antigo
aparece no ERP › Terminais com a marca "cobra diferente" e no Início, no painel "Caixas com o PDV antigo para o que está
ligado". **Desligue para a loja dele** as promoções e o comodato (ERP › Configurações ou Lojas › Parâmetros) e tire a
loja das formas de baixa interna (ERP › Formas de pagamento) enquanto ele estiver na versão anterior: senão ele cobra
diferente dos outros caixas.

## Onde está o instalador anterior

- Na página de Releases do GitHub (https://github.com/KhauanG/GenesisPDV-ERP/releases): o `GenesisPDV-Setup-X.Y.Z.exe`
  de cada versão, com o `.sha256` ao lado. A versão que o caixa tinha aparece no ERP › Terminais (coluna Versão,
  antes da troca) ou no log do dia do caixa.
- A página de download (https://downloadgenesis.grupoicebeer.com.br) só oferece a versão publicada mais nova.

## Situação 1: a atualização não deu certo (a tela "A atualização do caixa não deu certo")

O que aconteceu: a versão nova tentou atualizar o banco do caixa e falhou. **O caixa já devolveu o banco sozinho**,
pela cópia "antes de atualizar o banco" que ele faz antes de atualizar. Nada foi perdido: a falha é antes do login, e
as vendas que ainda não tinham subido continuam na fila.

1. Anote o que a tela diz e feche o GenesisPDV (Alt+F4).
2. Se a mínima já estava marcada para a versão nova, faça o "Antes de tudo" acima.
3. Baixe o instalador **da versão que o caixa tinha** (Releases do GitHub) e rode por cima, como numa atualização.
4. Abra o GenesisPDV: ele abre com o banco de antes, sem pedir ativação, e a fila de envio segue sozinha.
5. Avise o suporte, com o log do dia do caixa (`C:\ProgramData\GenesisPDV\logs`, o arquivo do dia): lá estão a
   atualização que falhou, o erro e a cópia usada.

Abrir de novo a versão nova (sem reinstalar a anterior) tenta a atualização outra vez, com a mesma volta automática:
não estraga nada, mas o caixa não abre enquanto o problema não for corrigido.

Se a tela disser que **a volta automática também não deu certo** (raro: disco cheio, arquivo preso por outro
programa): não use o caixa e chame o suporte. A tela mostra onde está a cópia de antes da atualização; o suporte a
restaura pelo Restaurar backup.

## Situação 2: atualizou bem, mas a versão nova tem um defeito sério

O caixa vendeu com a versão nova e é preciso voltar. O banco já está no formato novo, que a versão anterior não lê;
por isso a volta é pela cópia "antes de atualizar o banco", no Restaurar backup.

**Quanto tempo a volta fica disponível:** o caixa guarda a cópia "antes de atualizar o banco" **da última atualização**
fora da limpeza automática dos backups (que apaga os de mais de 7 dias): ela fica na pasta de backup até a próxima
atualização do banco, mesmo semanas depois. Quando o caixa atualiza de novo (por exemplo, para a 0.15.1), a cópia nova
passa a ser a guardada e a antiga segue a limpeza comum: a volta é sempre para a versão de antes da **última**
atualização. Se a cópia não aparece na lista do Restaurar backup (apagada à mão, pasta de backup perdida), não há volta
por este caminho: só uma versão corrigida por cima.

1. **Envie tudo antes.** Com internet, espere a fila de envio zerar (o ícone da barra da venda; ou a Central do PDV ›
   Saúde). Feche o caixa (fechamento) se for o fim do turno.
2. Se a mínima já estava marcada para a versão nova, faça o "Antes de tudo" acima.
3. No login, Ctrl+Alt+C (Central do PDV) › 3 Impressora e gaveta › F9 (Restaurar backup).
4. Escolha a cópia **"antes de atualizar o banco"** (a da hora da atualização; os backups feitos depois dela ficam acima
   na lista: desça com as setas até ela). Com ela escolhida, a linha "F2: Voltar à versão anterior" aparece embaixo da
   lista e o rodapé anuncia o F2. Aperte **F2 — Voltar à versão anterior**.
5. A liberação: usuário e PIN de quem tem a permissão de configurar o terminal.
6. A confirmação:
   - fila vazia: digite `VOLTAR` e Enter;
   - fila com eventos ainda não enviados: o caixa pede `VOLTAR <n> SUPORTE`. **Só continue com o suporte na linha**: os
     eventos que não subiram não estão na cópia; eles ficam guardados no arquivo `antes-restauracao` da pasta de backup,
     e o suporte decide o que fazer com eles.
7. Enter **fecha** o programa (não reabre: abrir a versão nova agora atualizaria o banco de novo).
8. Rode por cima o instalador **da versão anterior** (Releases do GitHub) e abra o GenesisPDV.
9. Ao abrir, o caixa confere com a nuvem antes de liberar as vendas: as vendas feitas com a versão nova que já tinham
   subido **voltam da nuvem** para o caixa (a reidratação), e a numeração segue sem repetir número de venda.

### O que acontece com as vendas feitas depois da atualização

| Venda feita com a versão nova | Depois da volta |
|---|---|
| Já enviada à nuvem | Volta para o caixa quando a versão anterior abre e conversa com a nuvem; continua no ERP e nos relatórios. |
| Ainda não enviada (só com o suporte) | Fica no arquivo `antes-restauracao` da pasta de backup do caixa; não volta sozinha. |
| Troca, vale ou baixa interna (só a versão nova faz) | As já enviadas continuam na nuvem e no ERP; a versão anterior não as mostra no caixa (não tem essas telas). |

## Depois

- Quando a versão corrigida sair, instale por cima, como qualquer atualização (o banco migra de novo, desta vez com a
  correção).
- Com todos os caixas de novo na versão nova, marque a mínima outra vez na VPS (`implantar.sh pdv minima X.Y.Z`) e
  religue para a loja os recursos que foram desligados.
