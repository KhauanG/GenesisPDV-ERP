# Pendências do Windows da Fase 3 (R3 a R6): a tabela única

A lista única do que **só o Windows de verdade** prova em cada release da Fase 3 (F3-B70): o que cada roteiro deixou
"não coberto" na sessão (Linux, sem impressora, sem leitor, sem o Windows), com o resultado do dono. A sessão testa o
PDV inteiro no Linux, e o instalador sai pelo Wine e pelo Windows do GitHub ("PDV release", D282); o que fica aqui é o
caixa de verdade: o `dotnet test` no Windows, o instalador por cima da versão anterior, a impressora térmica, o leitor,
a gaveta e as proteções do Windows (Smart App Control, as permissões das pastas, o AppMutex).

**Como preencher:** o dono roda o roteiro da release no caixa da **Treino** (nunca no da loja) e anota na coluna
"Resultado do dono" a data e o que viu ("ok" ou o problema, com a foto da tela). Enquanto não houver anotação, a linha
fica **pendente do dono**. Nenhum item desta tabela entra como feito na Definição de pronto da Fase 3 (roadmap) antes da
anotação (D269: "código pronto" não é "item demonstrado").

**Situação em 30/12/2026:** nenhum roteiro do Windows da Fase 3 tem resultado registrado. Todas as linhas estão
**pendentes do dono**.

## A tabela

| Release (caixa) | O que só o Windows prova | Onde | Resultado do dono |
|---|---|---|---|
| **R3** (0.14.0) | O caixa de teste no 0.14.0 (instalado por cima do 0.13.0, com a venda pendente subindo) | `roteiro-release-r3.md` › passo 2 | pendente do dono |
| R3 | O `dotnet test` do PDV no Windows | `roteiro-release-r3.md` › passo 1 | pendente do dono |
| R3 | A venda do balcão com o leitor e a impressora: a gelada, o F8, os complementos, o **lote** (a lista e o vencido), o **peso** digitado e a **etiqueta** da balança | `roteiro-release-r3.md` › passo 3 | pendente do dono |
| R3 | O logotipo no cupom, o crachá do supervisor pelo leitor, a consulta e a tabela de preços na térmica | `roteiro-release-r3.md` › passos 4 a 6 | pendente do dono |
| R3 | O desempenho de referência no hardware do caixa (PDV 32.4) | `roteiro-release-r3.md` › passo 7 | pendente do dono |
| R3 | A balança serial (só quando a loja tiver uma no caixa) | `roteiro-balanca-serial.md` | não se aplica até haver balança (pendente do dono) |
| **R4** (0.15.0) | O `dotnet test` do PDV no Windows | `roteiro-release-r4.md` › passo 1 | pendente do dono |
| R4 | A instalação por cima da versão do caixa | `roteiro-release-r4.md` › passo 2 | pendente do dono |
| R4 | Promoção, cliente novo, **comodato com o termo em 2 vias**, troca e vale (impressos), a baixa interna e o cancelamento dela (a gaveta que não abre) | `roteiro-release-r4.md` › passos 3 a 8 | pendente do dono |
| R4 | A volta de versão com o PDV da tag (só se algo der errado) | `roteiro-release-r4.md` › passo 9 | só se precisar |
| **R5** (0.16.0) | O `dotnet test` do PDV no Windows | `roteiro-release-r5.md` › passo 1 | pendente do dono |
| R5 | A instalação por cima da versão do caixa | `roteiro-release-r5.md` › passo 2 | pendente do dono |
| R5 | O orçamento importado pelo F9 e pelo ORC + número, o cancelamento, a reserva de outro caixa e o cupom da venda com orçamento na térmica | `roteiro-release-r5.md` › passos 3 a 8 | pendente do dono |
| **0.16.1** | A instalação por cima da 0.16.0 | `roteiro-pdv-0.16.1.md` › passo 1 | pendente do dono |
| 0.16.1 | O "Salvar como orçamento" impresso, os diálogos na importação e a reserva ao esvaziar e ao recuperar | `roteiro-pdv-0.16.1.md` › passos 2 a 6 | pendente do dono |
| **R6** (0.17.0) | O `dotnet test` do PDV no Windows | `roteiro-release-r6.md` › passo 1 | pendente do dono |
| R6 | A instalação por cima da versão do caixa | `roteiro-release-r6.md` › passo 2 | pendente do dono |
| R6 | Ressincronizar o catálogo com uma venda aberta, o que é do caixa fica, fechar o programa no meio | `roteiro-release-r6.md` › passos 3 a 6 | pendente do dono |
| R6 | O orçamento salvo pelo template da loja na térmica de verdade | `roteiro-pdv-0.16.1.md` › passo 2, com a 0.17.0 | pendente do dono |
| Todas | Smart App Control, as permissões das pastas, o AppMutex (e, na R6, o antivírus com o `pdv_ressinc.db`) | o roteiro do primeiro caixa | pendente do dono |
| **PR-22** (Velopack) | O canal `beta` e a atualização automática (o caixa do canal beta recebe, nunca com venda em andamento) | o `ROTEIRO-WINDOWS.txt` do pacote do Velopack no Drive (D293) | **pendente do PR-22** (D268, D269): o dono roda o roteiro na Treino; não segura o fim da Fase 3 nem o começo da Fase 4 |

## O que **não** está nesta tabela

- **A falha de migração do banco do caixa** (volta ao banco de antes, com a versão anterior reinstalável) fechou na R4
  (F3-B52c): é provada na sessão (`VoltaMigracaoTests`, `AtualizacaoReleaseR5Tests` › volta) e não depende do
  Velopack. O "voltar à versão anterior" pelo instalador da tag, no Windows, fica nas linhas "só se precisar" acima.
- **As corridas entre dois caixas** (o mesmo vale, o comodato em ordem inversa, o mesmo CPF, o orçamento disputado, a
  troca de venda cancelada) são provadas na sessão pelo e2e com dois caixas (`DoisCaixasE2ETests`, F3-B70), com o valor
  conferido no banco: não dependem do Windows.
- **O dia de operação da loja piloto** (PDV-2) tem roteiro próprio: `roteiro-dia-loja-piloto.md`.
