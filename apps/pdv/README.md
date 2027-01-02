# GenesisPDV — frente de caixa (desktop)

PDV do GenesisPDV & ERP em **C# .NET 10 + Avalonia 12 + SQLite (EF Core)**, conforme a ADR-07. Roda no **Windows**,
o sistema dos caixas das lojas e o único distribuído e conferido na CI (decisão 80); o código também compila e os
testes rodam no Linux do ambiente de desenvolvimento. Funciona offline e grava tudo primeiro no banco local (ADR-08).

Este é o esqueleto da **Fase 0 – Fundação** (parte PDV do `docs/roadmap.md`): banco local com migrações e backup,
regras de venda no Core com testes, telas de ativação, login e venda operáveis só pelo teclado, hardware e emissor
"não fiscal" simulados, logs e tratamento global de erros. A ligação com a nuvem (ativação real, pull, push) entra na
Fase 1.

**Fase 1A (PDV)**: espelhos locais do catálogo (`produtos`, códigos de barras/embalagens, preços por loja e por
quantidade, grupos de preço por quantidade, combos com alternativas, restrições de horário, formas de pagamento,
unidades), a regra oficial de preço (PDV 11.3/11.3.1: varejo, loja, promocional, atacado, faixas, fardo e mix — vale o
menor), combo/kit com troca de componente e rateio para a NFC-e (10.9.1) e cobrança do casco retornável (10.12). A tela
de venda lê o catálogo local; em modo demonstração ele é carregado com produtos de exemplo.

## Estrutura

```
apps/pdv/
├── GenesisPDV.slnx               # solução (.NET 10, formato slnx)
├── Directory.Build.props         # net10.0, nullable, LangVersion latest, warnings como erro
├── Directory.Packages.props      # versões centralizadas dos pacotes NuGet
├── global.json                   # SDK 10 e "dotnet test" no Microsoft.Testing.Platform
├── dotnet-tools.json             # dotnet-ef (migrações)
├── nuget.config                  # só nuget.org (feeds da máquina não entram); cada projeto tem packages.lock.json
├── instalador/                   # implantação I3 (decisão 62; "Instalar na loja")
│   ├── windows/                  #   GenesisPDV.iss (Inno Setup 6), gerar-instalador.ps1 e testar-instalador.ps1 (CI);
│   │                             #   preparar-impressora-teste.ps1 (impressora RAW do teste do spooler, I4)
│   ├── linux-wine/               #   o mesmo instalador do Windows gerado no Linux (Inno Setup no Wine), a conferência
│   │                             #   dele e o GitHub Release pela sessão, sem o Actions (OP-B3, decisão 93); teste/
│   └── linux/                    #   gerar-pacote.sh/gerar-deb.sh (.deb), testar-deb.sh, postinst/postrm e o .desktop
│                                 #   (sem uso na CI nem no release desde a decisão 80; ficam como referência)
├── src/
│   ├── GenesisPDV.Core/          # domínio, sem UI nem banco: Venda, rateio, arredondamento, gramática do código;
│   │                             #   Precos/ (MotorPreco 11.3, RateioCombo 10.9.1), Produtos/ (ProdutoVenda, combo)
│   ├── GenesisPDV.Data/          # EF Core SQLite: PdvDbContext, conversores, migrações, repositórios, backup,
│   │                             #   espelhos dos 6 fluxos (Entidades/Tabelas*.cs) e CatalogoLocal;
│   │                             #   Esquema.g.cs gerado pela API (pnpm --filter api gerar:esquema-pdv)
│   ├── GenesisPDV.Sync/          # contratos do protocolo (formato da API), JCS, eventos do outbox, cliente HTTP;
│   │                             #   Ativacao/ (assistente real, id de hardware, X25519/ECIES, protetor de segredos)
│   │                             #   Token/ (guarda do token e rotação), Pull/ (aplicador do pull e carga inicial),
│   │                             #   Acesso/ (login offline pelo PIN, argon2id via libsodium), Push/ (lote de
│   │                             #   auditoria, envelope e envio do outbox), Ciclo/ (comandos), Relogio/ (desvio) e
│   │                             #   Cliente/ServicoSincronizacaoHttp (ciclo online: handshake, pull, push, heartbeat)
│   ├── GenesisPDV.Hardware/      # impressora ESC/POS (perfis Epson/Bematech/Genérica, adaptador, QR, transportes
│   │                             #   spooler RAW/TCP/serial/dispositivo, decisão 63), gaveta, leitor, balança e simuladores
│   ├── GenesisPDV.Fiscal/        # IEmissorDocumento / IEmissorFiscal + emissor "não fiscal", layout do cupom e
│   │                             #   validadores de CPF, CNPJ alfanumérico e chave de acesso
│   └── GenesisPDV.App/           # Avalonia 12, MVVM (CommunityToolkit.Mvvm), Serilog; Assets/ (ícone do exe,
│                                 #   da janela, do instalador e do .deb)
└── tests/
    ├── GenesisPDV.Core.Tests/    # regras de venda, rateio, preço, combo e casco (propriedades com 10.000 vendas/combos), parser
    ├── GenesisPDV.Data.Tests/    # PRAGMAs, backup antes da migração, inteiro escalado, outbox no mesmo commit,
    │                             #   modelo EF × Esquema.g.cs
    ├── GenesisPDV.Fiscal.Tests/  # validadores com a tabela de casos de packages/shared (validadores.casos.json)
    ├── GenesisPDV.Sync.Tests/    # contrato do sync com as fixtures de packages/shared/testes/sync, vetores JCS e
    │                             #   ECIES, ativação/rotação contra a ApiFalsa, protetores, payload da venda,
    │                             #   aplicador do pull, carga retomável, login offline (vetores argon2 da API) e o
    │                             #   ciclo online (push, comandos, handshake, desativação, relógio, indicador)
    ├── GenesisPDV.App.Tests/     # UI headless (venda, Montar combo, Cascos trazidos, desativação, revogado) + hardware
    └── GenesisPDV.E2E.Tests/     # e2e PDV ↔ API: o PDV headless contra a API local (só com GENESIS_E2E_API)
```

Dependências entre projetos: `App → Core, Data, Sync, Hardware, Fiscal`; `Data → Core`; `Sync → Core, Data`;
`Fiscal → Core, Hardware`. O Core não conhece UI nem banco (interfaces de repositório).

## Pré-requisitos

- **.NET SDK 10** (10.0.100 ou mais novo; o `global.json` aceita qualquer 10.0.x mais recente).
- Windows 10 22H2+/Windows 11 64 bits, ou Linux 64 bits (Ubuntu 22.04+/Debian 12).
- Linux com interface gráfica X11 (ou Wayland com XWayland). Em servidores sem tela use `xvfb-run` (abaixo).
  Pacotes usados pelo Avalonia no Debian/Ubuntu: `libx11-6 libice6 libsm6 libfontconfig1`.

## Compilar e testar

### Windows (PowerShell)

```powershell
cd apps\pdv
dotnet restore GenesisPDV.slnx
dotnet build GenesisPDV.slnx
dotnet test --solution GenesisPDV.slnx
```

### Linux (bash)

```bash
cd apps/pdv
dotnet restore GenesisPDV.slnx
dotnet build GenesisPDV.slnx
dotnet test --solution GenesisPDV.slnx
```

O `dotnet test` usa o **Microsoft.Testing.Platform** (configurado no `global.json`). Um projeto só:
`dotnet test --project tests/GenesisPDV.Core.Tests`. Os testes de UI são headless (não abrem janela) e rodam igual em
Windows e Linux; na CI, só no Windows (decisão 80).

**E2E PDV ↔ API** (Fase 1B e 1C; job `e2e-sync` do CI): da raiz do repositório, com o PostgreSQL local e o pnpm
instalado, `apps/api/test/e2e-pdv/rodar.sh` sobe a API do e2e (`apps/api/test/e2e-pdv/servidor.ts`: faixa de empresas
600000–699999, a loja de treino com quatro caixas — o quarto é o da recuperação do backup de 2 h, C17 —, operador e
gerente com PIN, um produto e o catálogo do caixa da 1C),
espera o estado ficar pronto e roda o `GenesisPDV.E2E.Tests` com `GENESIS_E2E_API`/`GENESIS_E2E_ESTADO`; no fim a API
apaga os bancos que criou. Sem essas variáveis, os roteiros são pulados (no `dotnet test` da solução); o `rodar.sh` os
exige (`GENESIS_E2E_EXIGIR=1`, `--fail-skips on`, `--minimum-expected-tests 5`), então ali nenhum é pulado em silêncio.
`GENESIS_E2E_RELATORIOS=<pasta>` grava o resultado do PDV 30.7 (`pdv-30-7.json`) e `GENESIS_E2E_30_7_MINUTOS=240`
espalha as 200 vendas pelas 4 h do critério (o workflow manual "Aceite PDV", decisão 57). Se
o servidor falhar no meio do preparo, ele mesmo apaga o que criou; restos de execuções mortas (`kill -9`) saem com
`pnpm --filter api test:limpar`.

**Ensaio do piloto com a carga real** (implantação I5; local, fora do CI; decisão 64): da raiz,
`GENESIS_PLANILHA_REAL=/caminho/Produtos.xlsx apps/api/test/e2e-pdv/ensaio-piloto.sh` importa a planilha do Nuvem3
pelo importador de verdade (`apps/api/test/e2e-pdv/ensaio-piloto.ts`) e roda só o `EnsaioPilotoTests` (`--explicit
only`): ativação e carga inicial, busca no catálogo real, vendas sorteadas em dinheiro, PIX, débito e crédito, sangria,
fechamento cego e a conferência no ERP e na Prontidão da loja. `GENESIS_ENSAIO_RELATORIO` (arquivo) recebe os tempos e
as contagens, sem nome de produto nem código; `GENESIS_ENSAIO_VENDAS` muda as 30 vendas. Sem a planilha, sai com 0
dizendo que pulou. A planilha nunca entra no repositório.

Capturas de tela dos testes de UI (PNG renderizado pelo Skia, sem janela):

```bash
GENESISPDV_CAPTURAS=/tmp/telas dotnet test --project tests/GenesisPDV.App.Tests
```

## Executar

```bash
# Linux
dotnet run --project src/GenesisPDV.App
# Linux sem tela (servidor)
xvfb-run -a dotnet run --project src/GenesisPDV.App
```

```powershell
# Windows
dotnet run --project src\GenesisPDV.App
```

Pastas (PDV 5.1):

| Item | Windows | Linux |
|---|---|---|
| Banco local | `%ProgramData%\GenesisPDV\dados\pdv.db` | `/var/lib/genesispdv/pdv.db` |
| Backups | `%ProgramData%\GenesisPDV\backup\` | `/var/lib/genesispdv/backup/` |
| Logs (Serilog, diário, 30 arquivos de até 20 MB; decisão 67) | `%ProgramData%\GenesisPDV\logs\` | `/var/log/genesispdv/` |
| Impressora simulada (`.bin` ESC/POS + `.txt`) | `%ProgramData%\GenesisPDV\impressao\` | `/var/lib/genesispdv/impressao/` |

No Linux, se `/var/lib/genesispdv` não for gravável pelo usuário (rodando sem o pacote instalado, ou fora do grupo
`genesispdv` que o `.deb` cria, decisão 62), o PDV usa `~/.local/share/genesispdv/`. Para desenvolvimento e testes, a variável **`GENESISPDV_DADOS=/alguma/pasta`** coloca
tudo (dados, backup, logs, impressão) sob essa pasta.

### Roteiro rápido (modo demonstração)

1. Primeira execução: abre o **Assistente de ativação** (boas-vindas com os requisitos → conexão → código →
   confirmação). A ativação real fala com a API (`POST /sync/ativar`): para usar a API local, defina
   `GENESISPDV_API=http://localhost:3000` (http só para localhost) e gere o código no ERP (Cadastros › PDVs /
   Terminais). Depois da carga inicial e do login pelo PIN, o ciclo online roda em segundo plano (pull a cada 30 s,
   heartbeat, comandos e o push da auditoria); desde a 1C (C11a) o terminal ativado vende de verdade (fim da D18, decisão 54).
2. **F8** ativa um terminal de demonstração (Loja 1, Caixa 02) sem nuvem — só nos builds de desenvolvimento: no
   executável publicado (o do instalador) a tecla e o botão não existem (decisão 62).
3. Login: usuário **1** (MARIA, limite de desconto 10%) senha **1234**, ou **2** (CARLOS, gerente/Master) senha
   **4321**. Esses operadores só existem nos builds de desenvolvimento (`dotnet build/run/test`); veja "Publicar".
4. Tela de venda — o campo de código está sempre com foco:

| Código | Produto | Preço |
|---|---|---|
| `7891149103102` (`0123`) | CERV BRAHMA LT 350ML | 3,49; atacado 12+ a 3,19; membro do MIX LATAS 350ML |
| `17891149103109` | Fardo com 12 BRAHMA (fator 12, preço do fardo 37,90) | baixa 12 UN e ativa o "12+" |
| `7891991010856` (`0125`) | CERV SKOL LT 350ML | 2,99; atacado 12+ a 2,79; MIX LATAS 350ML |
| `7891991000826` (`0126`) | CERV ANTARCTICA LT 350ML | 3,29; atacado 12+ a 2,99; MIX LATAS 350ML |
| `7896045506873` | ÁGUA CRYSTAL 500ML | 2,50; faixas 6–11 a 2,29 (geral) e 12+ a 1,99 (só nesta loja) |
| `7894900027013` | REFRI COCA-COLA 2L | 9,99 |
| `7896045504831` | CERV HEINEKEN LN 330ML | 6,99 geral; 6,49 nesta loja (`produtos_lojas`) |
| `0044` ou `44` | GELO ESCAMA 5KG | 12,90 |
| `0050` | QUEIJO COALHO KG (fracionável) | 19,99/kg |
| `0077` | CARVÃO VEGETAL 3KG | 18,90 |
| `0500` ou `7890000005003` | COMBO DE WHISKY 1L (abre Montar combo) | 129,90; Monster +2,00 |
| `0510` | KIT CHURRASCO (combo sem alternativas) | 49,90 |
| `0600` ou `7891991015301` | CERV ORIGINAL 600ML RET (pergunta os cascos) | 9,90 + casco 2,50 se não trouxer |
| `17891991015308` | Engradado 24 ORIGINAL 600ML RET | 24 × 9,90, 24 cascos devidos |
| `0999` | produto inativo (para ver a recusa) | — |

   O MIX LATAS 350ML está no modo `produto`: 6 Brahma + 6 Skol somam 12 e cada uma cai para o próprio atacado. O
   terminal de demonstração liga "Usa Produto Preço Volume" (faixas por quantidade).

   Combo: `0500` ⏎ abre **Montar combo** (↑/↓ ou 1–9 escolhe, ⏎ confirma a posição — ⏎ ⏎ aceita os padrões, Esc
   volta). Retornável: `0600` ⏎ pergunta **Cascos trazidos** (⏎ aceita todos; 0 cobra o casco). `12*7891149103102` ⏎
   mostra "ATAC 12+" e a economia; `6*7891149103102` + `6*0125` ativam o mix.
   Exemplos: `3*0044` ⏎ (três gelos), `0,795*0050` ⏎ (queijo pesado), `2*` ⏎ e depois o código (multiplicador
   pendente), `+`/`-` ⏎ no último item, texto (`cerv`) ⏎ abre a pesquisa.
5. Atalhos: **F1** ajuda · **F2** pesquisar · **F3** quantidade · **F4** remover item · **Shift+F4** cancelar venda
   (a MARIA pede a liberação do CARLOS; motivo livre de 15 a 255) · **F6** desconto (1 item, 2 total, 4 remover o do total, 5 remover o do item) · **F10** pagamento · **↑/↓** seleciona item ·
   **Ctrl+Alt+T** tema claro/escuro · **F11** funções: **1** sangria (F2 quem retira, F3 cédulas, F12 movimentos com
   Ctrl+Del cancelando, liberado pelo CARLOS), **2** reforço, **3** fechamento, **4** reimprimir e **5** cancelar a
   última venda, **6** resumo diário, **S** status do sync, **V** devolução de cascos (com a venda em andamento,
   desconta os vazios a mais pelo valor do casco; F3 passa a só a entrada). **F12** gestão de vendas da
   sessão (Enter detalhes, **Ctrl+R** reimprime com a marca da 2ª via, **Ctrl+Del** cancela a venda paga: F2/F3
   escolhem a devolução de cada pagamento, o CARLOS libera). **F5** CPF na nota ou cliente (Ctrl+Del tira).
   **Ctrl+N** nova venda (com o caixa livre limpa o troco e o cupom da anterior; com itens, C cancela e Esc volta).
   F7, F8 e Ctrl+T dão um bipe com "Ação indisponível" e ficam fora da barra (chegam com os blocos deles; o F9 vem
   desabilitado no padrão). As teclas habilitadas que esta versão tem também são **botões** na barra de baixo, na
   ordem da tabela de atalhos (F2, F4, F10, F12, Ctrl+N, F1, …, com o ⚙ Central no fim; o mesmo comando, decisões 65 e
   101), e o **duplo clique** num item abre a janela do item (quantidade, desconto, remover).
6. Pagamento (F10): as formas da loja (espelho `formas_pagamento`; a demonstração só tem Dinheiro — débito, crédito e
   PIX vêm do ERP › Formas de pagamento), **↑/↓** ou **Alt+1..9** escolhem; o valor vem preenchido com o saldo, o troco
   aparece enquanto se digita (só no dinheiro) e, quitado o total, a venda finaliza: grava venda + evento
   `venda.finalizada` no outbox num único commit, emite o comprovante não fiscal, imprime na impressora simulada (o
   cupom aparece no painel direito e em arquivo), abre a gaveta simulada (só ligada na configuração do terminal e com
   forma "Abrir gaveta", decisão 63) e mostra
   **TROCO R$ x** até a próxima leitura. Cartão abre "Passe na maquininha" (bandeira obrigatória); PIX mostra o QR da
   chave da loja e pede o nome de quem pagou, o horário do banco e o supervisor. O contador `⇅ N` mostra os eventos
   pendentes.
7. Feche o aplicativo no meio de uma venda (ou mate o processo): ao entrar de novo, a venda volta com a faixa
   "Venda recuperada após interrupção". Alt+F4 com venda em andamento é bloqueado.

## Publicar o executável do Windows (self-contained, arquivo único)

Funciona tanto no Windows quanto cruzado a partir do Linux:

```bash
cd apps/pdv
dotnet publish src/GenesisPDV.App/GenesisPDV.App.csproj -c Release -r win-x64 --self-contained \
  -p:PublishSingleFile=true -p:GenesisUrlApiPadrao=https://api.grupoicebeer.com.br -o publish/win-x64
```

Resultado: `publish/win-x64/GenesisPDV.exe` (não precisa de .NET instalado; as bibliotecas nativas do SQLite, Skia e
HarfBuzz vão dentro do exe e são extraídas na primeira execução). Para Linux: troque por `-r linux-x64`
(`publish/linux-x64/GenesisPDV`). Para a loja, use o **instalador** (`GenesisPDV-Setup-x.y.z.exe`), que publica e
confere o executável sozinho: veja "Instalar na loja" e as decisões 62 e 80.

**Demonstração fica fora de todo `dotnet publish`**: a propriedade MSBuild `ModoDemonstracao` (símbolo
`MODO_DEMONSTRACAO`) vale `true` em build/run/test e `false` ao publicar, então o executável entregue a uma loja não
aceita `maria/1234` nem `carlos/4321`, a tela de login não mostra a dica e o assistente não tem o **F8** (terminal de
demonstração) nem o botão dele. Para gerar um executável de demonstração, peça explicitamente:
`dotnet publish ... -p:ModoDemonstracao=true`.

**O que o build grava no executável** (decisão 62): a versão (`<Version>` do `Directory.Build.props`, ou
`-p:Version=X.Y.Z`), a URL padrão da API do assistente (`-p:GenesisUrlApiPadrao=https://...`, padrão
`https://api.genesispdv.com.br`; os instaladores do piloto saem com `https://api.grupoicebeer.com.br`) e o modo de
demonstração. `GenesisPDV --info-build arquivo.json` grava os três e sai, sem abrir tela nem banco (é assim que o CI
confere o executável publicado).

## Instalar na loja

O caixa da loja usa o **instalador do Windows** (`GenesisPDV-Setup-x.y.z.exe`): as lojas são todas Windows (D21). Ele
sai do CI e do workflow **PDV release** (decisão 62), que desde o OP-B11 (D282) **publica sozinho** cada versão nova
que entra na `main` ("Release automático pelo Actions", abaixo; decisão 128). De reserva, quando o Actions não roda
(D70), a própria sessão do Claude Code gera o mesmo instalador no Linux pelo Wine e o confere (decisão 93 e "Sem o
GitHub Actions", abaixo), e o dono cria o release pelo site do GitHub com os arquivos que a sessão prepara (D120,
decisão 94 e "Release pelo site do GitHub", abaixo). Desde 05/11/2026 não há pacote para Linux (decisão 80).

**Na loja, baixe sempre pela página de download: <https://downloadgenesis.grupoicebeer.com.br>.** É o endereço que se
passa à loja desde a D281 (25/12/2026; sem procurar o arquivo certo no GitHub). A mesma página continua em
<https://download.grupoicebeer.com.br>, para quem já tem esse link, e é por ele que a sessão confere o release e a
implantação (`preparar-release-manual.sh --conferir`, o `estado.json` do vigia; infra/producao/README.md › Página de
download do PDV); a página oferece o instalador do release `pdv-vX.Y.Z` mais novo
publicado, com a versão, o tamanho, o sha256 e estas instruções resumidas. Ela passa a oferecer uma versão nova
**sozinha**: o "PDV release" cria o release quando a versão nova entra na `main` (decisão 128), e o vigia da VPS vê o
release e o publica nos dois endereços, fora das 17h à meia-noite (infra/producao/README.md › Vigia da implantação e
Página de download do PDV). O mesmo vale para o release criado de reserva pelo site ("Release pelo site do GitHub",
abaixo).

**Requisitos mínimos** (PDV 32.7): Windows 10 64 bits 22H2 ou Windows 11 (o instalador recusa versões mais antigas e
32 bits), 2 núcleos, 4 GB de memória, SSD com 20 GB livres, tela 1024×768, internet só para ativar (depois o caixa
funciona offline). Recomendado: 8 GB, SSD, cabo de rede e **nobreak**.

### Windows, passo a passo

1. **Baixe o instalador** no próprio PC do caixa: abra <https://downloadgenesis.grupoicebeer.com.br> e clique em **Baixar o
   instalador** (`GenesisPDV-Setup-X.Y.Z.exe`; a página mostra a versão, o tamanho e o sha256). Enquanto o
   instalador não for assinado, o navegador pode segurar o download: no Edge, "GenesisPDV-Setup-X.Y.Z.exe não é
   baixado com frequência", e o arquivo só vai para Downloads depois de **"..." › Manter › Mostrar mais › Manter
   assim mesmo** (no Chrome, **Manter** ou **Baixar mesmo assim**). Se a página disser que o instalador ainda não foi
   publicado, falta o release ou a implantação seguinte (acima). Com acesso ao
   repositório, também dá para baixar do GitHub, em *Releases* › `pdv-vX.Y.Z` (o `.exe` e o `.exe.sha256`). Para
   testar uma versão ainda sem release: em *Actions › CI*, na execução verde, o artefato `GenesisPDV-Setup`, guardado
   por 14 dias.
2. **Confira o arquivo** (garante que veio inteiro e é o publicado): a página mostra o comando pronto para o
   PowerShell, que responde `True` quando confere. À mão, na pasta do download:
   `Get-FileHash .\GenesisPDV-Setup-X.Y.Z.exe -Algorithm SHA256` — o número tem de ser igual ao sha256 da página (ou
   ao do `.sha256`, aberto no Bloco de Notas; maiúsculas e minúsculas não importam).
3. **Instale** com dois cliques no arquivo e **Sim** no aviso do Windows (pede administrador: na conta comum do caixa,
   o Windows pede o usuário e a senha de um administrador do computador). Enquanto o instalador
   não for assinado, o Windows pode mostrar "O Windows protegeu o computador" (SmartScreen): clique em
   **Mais informações › Executar assim mesmo**. As opções "Criar o atalho na área de trabalho" e "Abrir o GenesisPDV
   ao entrar no Windows" já vêm marcadas; deixe-as assim. No fim, "Abrir o GenesisPDV agora" abre o caixa.
   - **"O Controle Inteligente de Aplicativos bloqueou um aplicativo que pode não ser seguro"** (Windows 11, comum em PC
     novo instalado do zero): esse bloqueio não tem "Executar assim mesmo" e vale para o instalador e para o
     `GenesisPDV.exe` instalado enquanto eles não forem assinados. A saída é desligar o recurso em **Segurança do
     Windows › Controle de aplicativos e navegador › Configurações do Controle Inteligente de Aplicativos ›
     Desativado** e instalar de novo. Atenção: em algumas versões do Windows 11 ele não volta a ser ligado sem
     reinstalar o sistema (versões mais novas já deixam religar). Com o instalador assinado (o certificado da decisão
     62) o bloqueio não acontece; enquanto não houver certificado, prefira para o caixa um PC em que o recurso esteja
     em "Avaliação" ou "Desativado".
4. **Use sempre a mesma conta do Windows no caixa.** A ativação fica protegida pela conta do Windows que ativou o PDV
   (DPAPI, D21), mas o banco é do computador e o PDV abre sozinho para **qualquer** conta que entrar no Windows. Em
   outra conta (a do técnico, a do administrador), ele mostra **"Caixa ativado com outra conta"**, com o nome da conta
   certa (ex.: `LOJA-PC\Caixa`): saia (Alt+F4), entre com ela e abra de novo, nada se perde. Ele **não** reativa por
   cima: se a conta que ativou não existe mais, chame o suporte (as vendas ainda não enviadas só sobem por ela, e a
   reativação começa com um banco local novo). O instalador abre o PDV com a conta de quem o executou, não com a do
   administrador que digitou a senha: **ative entrando com a conta do caixa** (a conta comum da loja).
5. **Ative.** Na primeira abertura aparece o **Assistente de ativação**, com o endereço do servidor já preenchido
   (`https://api.grupoicebeer.com.br`; só mude se o suporte pedir). No ERP, em **Cadastros › PDVs / Terminais ›
   Gerar código de ativação**, escolha a loja e o caixa e anote o código da empresa e o código de ativação; digite os
   dois no caixa, confira loja e caixa e deixe a carga inicial terminar. Depois, cada operador entra com o próprio
   usuário e PIN.

**Atualizar:** baixe o instalador da versão nova, **feche o PDV pelo próprio programa** (termine a venda em andamento
e saia com Alt+F4: a saída faz o backup do caixa) e instale por cima. Banco, backups e ativação continuam, e o caixa
abre já ativado. Se o PDV estiver aberto, o instalador avisa e espera ele ser fechado (nunca fecha o caixa sozinho).
Quando a nuvem passa a exigir uma versão mais nova, o login mostra em âmbar qual instalar
(`GenesisPDV-Setup-X.Y.Z.exe`); o caixa continua vendendo até lá. **Nunca instale uma versão mais antiga por cima**
(o Setup velho que ficou em Downloads): o instalador avisa e, em silêncio, desiste; e o PDV antigo não abre um banco que
a versão nova já atualizou ("Este caixa já usa uma versão mais nova do GenesisPDV"), sem mexer em nada — basta
instalar de novo a versão nova.

**Desinstalar:** *Configurações › Aplicativos › GenesisPDV › Desinstalar*. O programa sai, mas **os dados do caixa
ficam** em `C:\ProgramData\GenesisPDV` (o desinstalador diz onde): reinstalando, o PDV continua de onde parou. Para
apagar de vez, confira antes no ERP (PDVs / Terminais) que o caixa não tem nada pendente e apague a pasta à mão.

**Onde fica cada coisa no Windows:**

| Item | Pasta |
|---|---|
| Programa | `C:\Program Files\GenesisPDV\GenesisPDV.exe` |
| Banco do caixa | `C:\ProgramData\GenesisPDV\dados\pdv.db` |
| Backups (a cada 2 h, no fechamento e na saída) | `C:\ProgramData\GenesisPDV\backup\` |
| Logs (30 arquivos, cerca de 30 dias) | `C:\ProgramData\GenesisPDV\logs\` |
| Impressão simulada | `C:\ProgramData\GenesisPDV\impressao\` |

O instalador dá ao grupo **Usuários** permissão de modificar `C:\ProgramData\GenesisPDV` (o caixa roda com a conta
comum da loja). Só um GenesisPDV abre por computador: o segundo avisa "já está aberto".

### Release automático pelo Actions (D282, decisão 128)

**Desde o OP-B11 (D282, decidida pelo dono em 25/12/2026), o release do PDV volta a ser do GitHub
Actions, sem a sessão e sem o site.** O Actions voltou a rodar (a CI completa, com o job do Windows, passou em cada
merge de 25/12/2026), e o workflow **PDV release** (`.github/workflows/pdv-release.yml`) publica sozinho:

1. O PR que sobe a `<Version>` do `apps/pdv/Directory.Build.props` (ex.: 0.14.1 → 0.15.0) entra na `main` com a
   liberação do dono, depois da verificação local completa, como todo PR.
2. O push na `main` dispara o "PDV release". O primeiro job (segundos) confere se a versão mudou, se é maior que a do
   release publicado mais alto e se a tag `pdv-vX.Y.Z` ainda não existe. Se sim, o Windows do GitHub monta o
   instalador, testa (instala, abre até "Banco local pronto", reinstala e desinstala: o que o Wine não cobre) e cria a
   tag e o release com o `.exe` e o `.exe.sha256` no commit do merge, em uns 20 a 40 minutos. O push que não muda a
   versão para no primeiro job, sem nada vermelho. Cada push tem a execução dele (nenhum cancela outro na fila); se a
   execução do push que subiu a versão **falhar** (vermelha), o push seguinte não a refaz, porque já vê a versão
   igual: refaça-a pelo **Re-run jobs** da própria execução ou à mão (Run workflow com "publicar" e o "commit" do
   merge, como a 0.14.1 abaixo).
3. O vigia da VPS vê o release novo e o publica nos dois endereços da página de download, fora das 17h à meia-noite
   (horário de Brasília), em até uns 15 minutos (dentro da janela, depois da meia-noite). A sessão confere por
   `https://download.grupoicebeer.com.br/pdv/atual.json`.
4. A atualização dos caixas continua com o dono, um de cada vez (passo a passo acima; a "Conferência no primeiro
   caixa", abaixo, continua valendo no primeiro caixa de cada versão).

Se um dia o ambiente `release-pdv` ganhar **Required reviewers**, o job do Windows espera a aprovação do dono (a
execução › **Review deployments** › **Approve and deploy**); hoje ele não tem (`docs/andamento.md` › Repositório).

**O que o dono faz, uma vez, pelo celular, depois do merge do PR do OP-B11** (com a D282, a sessão tenta antes os
dois passos pela API; se a API ou a rede recusar, ficam com o dono):

*Religar o workflow* (ele foi desligado pela D71, para o release pelo site; a D282 autorizou religá-lo):

1. No navegador do celular, logado no GitHub, abra
   <https://github.com/KhauanG/GenesisPDV-ERP/actions/workflows/pdv-release.yml>.
2. No aviso *"This workflow was disabled manually"*, toque em **Enable workflow**. Se a página já mostra o botão
   **Run workflow**, ele já está ligado: pule.

Religar não dispara nada sozinho: o "PDV release" só roda no próximo push que mudar a versão, numa tag `pdv-v*` ou à
mão.

*Publicar a 0.14.1* (já está na `main`, mas sem release; a ponta da `main` já tem código do PDV posterior com o mesmo
número, então o release sai do commit do merge da 0.14.1, o do PR #26:
`d593ffe83f2bfc0b97e05016f969fbd97dfac264`). Se a 0.14.1 já foi publicada pelo site (decisão 94), pule.

1. Na mesma página, toque em **Run workflow**.
2. **Use workflow from:** `Branch: main` (o padrão; não troque).
3. **Versão X.Y.Z:** `0.14.1`.
4. **Commit da main a publicar:** `d593ffe83f2bfc0b97e05016f969fbd97dfac264` (os 40 caracteres, inteiro).
5. Marque **Criar o GitHub Release pdv-vX.Y.Z** (o "publicar"); deixe **Trocar os arquivos de um release que já
   existe** desmarcado.
6. Toque no botão verde **Run workflow**. Em alguns segundos a execução aparece na lista e leva uns 20 a 40 minutos.
   Avise a sessão, que acompanha e confere o release e a página.

Se a página do celular não mostra o **Enable workflow**, o **Run workflow** ou os campos (o GitHub no celular às vezes
esconde esses menus), abra a mesma página na **versão para computador** do navegador e siga igual: no Chrome, menu
**⋮** › marque **Site para computador**; no Safari, botão **aA** › **Solicitar Site para Computador**. Use o navegador,
não o app do GitHub.

**O que o workflow recusa** (a execução fica vermelha e o resumo diz o motivo; nada é publicado): à mão, uma versão
que não é maior que a do release publicado mais alto (a correção é subir a versão; "substituir" só refaz os arquivos
do mesmo commit da tag, e por isso exige que a tag ou o release dessa versão já exista), um "commit" que não está na `main`, que não tem os 40 caracteres ou cuja `<Version>` é outra,
"publicar" fora da `main`; em qualquer caminho, a tag que já existe em outro commit, o release que já tem arquivos sem
"substituir" e um rascunho do release (de uma execução interrompida ou feito no site: confira-o em *Releases*, apague
e rode de novo). No push da `main`, a versão que não sobe ou que já tem tag ou release só gera um aviso no resumo,
sem falhar.

**Caminho de reserva:** quando o Actions não rodar (sem cota, fora do ar), o release volta a sair pela sessão
(decisão 93, abaixo) ou pelo site (decisão 94, "Release pelo site do GitHub"); desligar o "PDV release" antes de
criar a tag pelo site continua sendo o passo 1 de lá, e religá-lo depois, o último.

### Sem o GitHub Actions: gerar, conferir e publicar pela sessão (D70-Q2, decisão 93)

**De reserva desde a D282** (o release normal é o automático, acima). Quem faz é a sessão do Claude Code (o dono
autorizou em 24/11/2026), num commit que **já está na `main`** e com a árvore do `apps/pdv` limpa; nada disso vai para o repositório (a saída fica em `apps/pdv/publish/`, ignorada):

```bash
apps/pdv/instalador/linux-wine/gerar-instalador.sh         # publica win-x64, compila o GenesisPDV.iss no Wine (~1 min)
apps/pdv/instalador/linux-wine/testar-instalador.sh        # confere contra a publicação e o último release (~1 min)
apps/pdv/instalador/linux-wine/preparar-release-manual.sh X.Y.Z    # desde a D120: a pasta para o dono publicar pelo site
apps/pdv/instalador/linux-wine/publicar-release.sh X.Y.Z --simular   # só as conferências e o que faria
apps/pdv/instalador/linux-wine/publicar-release.sh X.Y.Z   # tag pdv-vX.Y.Z, release com o .exe e o .exe.sha256
```

**Desde a D120 (25/11/2026) a rede da sessão recusa escrita no GitHub** (HTTP 403 em `git/refs` e nos releases): o
`publicar-release.sh` fica para quando a sessão voltar a ter escrita (recusado com 403, ele para e aponta o caminho
manual; não tente contornar), e o release o dono cria pelo site, com o roteiro abaixo.

Precisa do Wine com 32 bits e do `osslsigncode` (`dpkg --add-architecture i386 && apt-get install wine64 wine32:i386
osslsigncode`), de ~2 GB livres e, para o release, do `gh` com permissão de escrita no repositório. O release só sai do
instalador conferido contra o **último release publicado** (o padrão do teste) e com a URL da API de produção; os dois
scripts sem opções fazem isso. **Criar a tag dispara o workflow "PDV release"** (`pdv-release.yml`, em todo push de tag
`pdv-v*`): neste caminho de reserva ele fica desligado no GitHub (D70-Q3; desde a D282 ele fica ligado no dia a dia,
decisão 128), e o `publicar-release.sh` recusa criar a tag com ele ligado (`--aceitar-disparo` cria assim mesmo;
decisão 93). Depois do
release, a página de download só muda com a implantação `--publicar-pdv`; a atualização dos caixas continua com o dono,
um de cada vez.

**Conferência no primeiro caixa (o que só o Windows de verdade confere).** O `testar-instalador.sh` instala,
atualiza, reinstala e desinstala num Windows simulado (Wine), mas não confere a permissão das pastas, o PDV aberto
nem o aviso de "PDV aberto". Enquanto o release sair sem o runner Windows, no **primeiro caixa** atualizado:

1. Atualize como sempre (passo a passo acima: feche o PDV pelo programa, instale por cima).
2. **Entre com a conta comum do caixa** e abra o GenesisPDV pelo atalho: ele abre já ativado, com as vendas de antes.
   (Se aparecer erro de banco ou de permissão em `C:\ProgramData\GenesisPDV`, pare aqui e chame o suporte antes de
   atualizar outro caixa: os dados continuam na pasta.)
3. No rodapé (ou na Central › Sobre o terminal), a versão é a nova.
4. Com o PDV **aberto**, dê dois cliques no mesmo instalador: ele tem de dizer "O instalador encontrou o GenesisPDV
   aberto neste computador". Clique em **Cancelar** (nada muda).
5. Feche o PDV com Alt+F4 e abra de novo: abre normalmente. Se os quatro passos deram certo, siga para os outros caixas.

### Release pelo site do GitHub (D120, decisão 94)

**De reserva desde a D282** (o release normal é o automático, acima: decisão 128). A sessão gera e confere o
instalador (acima) e prepara tudo; o dono só cria o release no site; a página de download o vigia atualiza sozinho.
Nada disso escreve no GitHub pela sessão. Com o "PDV release" ligado (D282), o passo 1 abaixo o desliga antes da tag
nova e, depois de publicar, o dono o religa (**Enable workflow**, na mesma página).

**1. A sessão prepara** (com o commit do release já na `main`, a árvore limpa e o instalador conferido):

```bash
apps/pdv/instalador/linux-wine/preparar-release-manual.sh X.Y.Z   # [--saida <pasta>]; as opções do publicar-release.sh
```

Faz as mesmas conferências do `publicar-release.sh` antes de publicar (o `.sha256`, o `.conferido` e a origem deste
mesmo arquivo com a árvore limpa, a URL da API de produção, nenhuma assinatura, a referência = o último release
publicado, o commit na `origin/main` com o `<Version>` X.Y.Z, a tag e o release que já existam), só com leituras, e
deixa em `apps/pdv/publish/release-manual/pdv-vX.Y.Z/` (ignorada pelo git): `GenesisPDV-Setup-X.Y.Z.exe` e
`GenesisPDV-Setup-X.Y.Z.exe.sha256` (os dois a anexar), `notas-do-release.md` (o texto das notas, o mesmo do workflow)
e `PASSO-A-PASSO.txt` (o roteiro abaixo com os valores deste release: o commit, o tamanho, o sha256, o estado do
workflow "PDV release" e o **link do formulário já preenchido** com a tag, o commit, o título e as notas). A sessão manda
ao dono os dois arquivos e o `PASSO-A-PASSO.txt` (o `.exe` tem uns 50 MB) e avisa qual commit vai no release.

**2. O dono publica** (no navegador, logado no GitHub; uns 5 minutos):

1. **Desligue o workflow "PDV release"** (D71; só na primeira vez: o `PASSO-A-PASSO.txt` diz se ainda está ligado).
   No repositório, aba **Actions** › na lista da esquerda, **PDV release** › botão **"..."** no alto, à direita ›
   **Disable workflow**. Sem isso, a tag nova dispara o workflow (sem cota, uma execução falhada no histórico
   público; com cota, um segundo instalador montado no Windows tentando publicar no mesmo release). O arquivo continua
   no repositório; quando a cota voltar, o mesmo botão tem **Enable workflow**.
2. **Abra o link do `PASSO-A-PASSO.txt`**: é o formulário **Releases › Draft a new release** com a tag `pdv-vX.Y.Z`,
   o commit (Target), o título `GenesisPDV X.Y.Z` e as notas já preenchidos. À mão: *Choose a tag* › digite
   `pdv-vX.Y.Z` › **Create new tag: pdv-vX.Y.Z on publish**; *Target* › o commit indicado (aba *Recent commits*; não
   escolha a `main` se ela já avançou); título e notas do `PASSO-A-PASSO.txt`.
3. **Confira** a tag, o commit (os 7 primeiros caracteres), o título e as notas.
4. **Anexe os dois arquivos** (`.exe` e `.exe.sha256`, sem renomear): arraste para *"Attach binaries by dropping them
   here or selecting them"* e espere as duas barras terminarem.
5. Deixe **"Set as a pre-release" desmarcado** (a página de download não oferece pre-release) e **"Set as the latest
   release" marcado**.
6. **Publish release** (não *Save draft*). Avise a sessão.

Se já existir um rascunho ou um release sem arquivos dessa versão, o `PASSO-A-PASSO.txt` diz para editá-lo (o lápis,
*Edit*) em vez de criar outro. **Nunca troque os arquivos de um release publicado**: se a conferência abaixo apontar
arquivo errado, a correção é uma versão nova (X.Y.Z+1), como sempre (decisão 62).

**3. A sessão confere o que foi publicado:**

```bash
apps/pdv/instalador/linux-wine/preparar-release-manual.sh X.Y.Z --conferir
```

Só leituras: a tag `pdv-vX.Y.Z` no commit do instalador, o release publicado (sem rascunho nem pre-release) só com os
dois arquivos do tamanho certo, o download público com o mesmo sha256 e o mesmo `.sha256` dos que foram preparados, o
aviso se o workflow "PDV release" ficou ligado e a página de download: o vigia da VPS (OP-B7, D119) vê o release novo
e o publica em `https://download.grupoicebeer.com.br` sem trocar a versão no ar, na rodada seguinte fora das 17h à
meia-noite (horário de Brasília); a conferência diz se `https://download.grupoicebeer.com.br/pdv/atual.json` já mostra
a versão e o sha256 (senão, rode de novo mais tarde). A sessão conta o resultado ao dono. Depois, a atualização dos
caixas continua com o dono, um de cada vez, começando pela "Conferência no primeiro caixa" (acima).

**Com a loja Treino primeiro (`--pre-release`; release R4, F3-B53, decisão 138):** `preparar-release-manual.sh X.Y.Z
--pre-release` prepara o mesmo, mas o `PASSO-A-PASSO.txt` manda **marcar** "Set as a pre-release" (e desmarcar "Set as
the latest release"): o vigia e a página de download ignoram o pre-release, e o caixa da Treino instala pelo arquivo do
próprio release. `--conferir --pre-release` exige a marca, confere a tag e os dois arquivos como sempre e diz que a
versão ainda não está na página. O mesmo roteiro traz o segundo momento: com o roteiro da Treino aprovado, o dono edita
o release, desmarca o pre-release e a sessão confere de novo com `--conferir` (sem `--pre-release`); só então o vigia
publica para todos.

### Linux (.deb) — sem distribuição desde a decisão 80

O Linux deixou de ser plataforma de distribuição: nem o CI nem o **PDV release** geram ou testam o `.deb`, e a página
de download só oferece o instalador do Windows. Os scripts de `instalador/linux` ficam no repositório, sem uso na CI
e sem garantia de que continuem funcionando; o texto abaixo vale só para quem gerar o pacote à mão
(`instalador/linux/gerar-pacote.sh`).

```bash
sha256sum -c genesispdv_X.Y.Z_amd64.deb.sha256
sudo apt install ./genesispdv_X.Y.Z_amd64.deb
sudo usermod -aG genesispdv <a conta que opera o caixa>   # e saia e entre de novo na sessão
```

O pacote instala `/opt/genesispdv/GenesisPDV`, o comando `genesispdv` e o atalho "GenesisPDV" no menu, e cria o grupo
`genesispdv` com `/var/lib/genesispdv` (banco e backups) e `/var/log/genesispdv` (`root:genesispdv`, `2770`). Quem não
está no grupo usa `~/.local/share/genesispdv`. `sudo apt remove genesispdv` (ou `purge`) tira o programa e mantém os
dados.

**Use sempre a mesma conta do Linux no caixa**, como no Windows: a chave que protege a ativação fica por conta
(`~/.config/genesispdv`). Outra conta do grupo abre o PDV (o banco, os backups e o log saem com escrita para o grupo:
`umask 007` no PDV e `g+rw` no `pdv.db`), mas cai na tela "Caixa ativado com outra conta", que diz com qual entrar.

### Gerar o instalador e publicar uma versão (desenvolvimento)

- **Versão única:** a `<Version>` do `apps/pdv/Directory.Build.props` (hoje `0.15.0`: a `0.9.0` abriu o piloto, decisão 62; a `0.9.1` trouxe a usabilidade da decisão 65; a `0.10.0` traz a Central do PDV, decisões 66 a 79; a `0.11.0`, a R1 da Fase 2, decisões 81 a 84; a `0.12.0`, a R2 da Fase 2, decisões 85 e 86; a `0.13.0`, os reforços do caixa do PR-15 de segurança, decisões 88 a 90; a `0.14.0`, a R3 da Fase 3, o balcão, decisões 95 a 117; a `0.14.1`, só correções, decisões 118 a 125; a `0.15.0`, a R4 da Fase 3 (promoções, cliente no caixa, comodato, vales e trocas, baixa interna), decisões 126, 127 e 129 a 138). A mesma aparece no
  nome do instalador, no rodapé do login e do assistente e no `versao_app` que vai à nuvem.
- **Windows** (SDK do .NET 10; o Inno Setup 6 vem pelo Chocolatey se faltar):
  `pwsh apps/pdv/instalador/windows/gerar-instalador.ps1 [-Versao X.Y.Z] [-UrlApi https://...]` →
  `apps/pdv/publish/instalador/GenesisPDV-Setup-X.Y.Z.exe` e o `.sha256`. O `testar-instalador.ps1` é o teste de
  fumaça do CI (instala, abre, reinstala e desinstala; mexe na máquina: rode só numa VM ou no runner).
- **Linux (sem distribuição, decisão 80):** `apps/pdv/instalador/linux/gerar-pacote.sh [X.Y.Z] [URL]` →
  `apps/pdv/publish/deb/`; o `testar-deb.sh` instala de verdade (sudo). Fora do CI e do release.
- **Release:** desde o OP-B11 (decisão 128), o merge na `main` que sobe a `<Version>` publica sozinho ("Release
  automático pelo Actions", acima). À mão: `git tag pdv-vX.Y.Z && git push origin pdv-vX.Y.Z` num commit **da main**
  (ou *Actions › PDV release › Run workflow* **na main**, com "publicar" marcado, que cria a tag; o campo "commit"
  publica um commit anterior da `main`) gera, testa e publica o Release com o `.exe` e o `.exe.sha256` (só Windows,
  decisão 80). A URL padrão vem da variável do repositório `PDV_URL_API_PADRAO` (sem ela, a do piloto). O
  workflow recusa publicar commit fora da main, uma tag que já existe em outro commit (suba a versão: os binários de
  uma tag nunca mudam) e um release que já tem arquivos; para refazer o mesmo commit (ex.: upload interrompido), rode
  à mão escolhendo a própria tag em *Use workflow from*, com "publicar" e "substituir" marcados. Sem cota do Actions
  (D70) e sem escrita da sessão no GitHub (D120): o release sai pelo site, com a pasta do
  `preparar-release-manual.sh` ("Release pelo site do GitHub", acima; decisão 94).
- **Assinatura (opcional):** com os segredos `PDV_CERT_PFX_BASE64` (o `.pfx` em base64) e `PDV_CERT_SENHA`, o
  executável, o instalador e o desinstalador saem assinados (Authenticode com carimbo de tempo); o `.pfx` nunca entra no
  repositório. Configure assim, senão qualquer pessoa com escrita no repositório consegue ler o certificado de um
  branch próprio:
  1. *Settings › Environments › New environment* `release-pdv`; em *Deployment branches and tags*, só `main` e o
     padrão de tag `pdv-v*`; recomendado: *Required reviewers* com o dono (cada release espera a aprovação dele).
  2. Os dois segredos como **segredos do ambiente** `release-pdv` (nunca do repositório).
  3. *Settings › Rules › Rulesets › New tag ruleset* para `pdv-v*`: criar, mover e apagar restritos, com só o dono na
     lista de exceção; senão qualquer um com escrita cria a tag que libera o ambiente. Com o ruleset, o release sai da
     tag que o dono cria (o "Run workflow" com "publicar" cria a tag pelo token do workflow, que o ruleset pode
     recusar). Em 25/12/2026 esse ruleset não existe (só o da `main`); se for criado, o release automático da decisão
     128 também cria a tag pelo token do workflow: o ruleset tem de deixar o GitHub Actions criá-la, ou o job do
     release falha nesse passo.

## Configurar a impressora (e a gaveta)

Passo a passo para o dono (implantação I4, decisão 63). As lojas do piloto terão **Epson** (TM-T20 II/III/X ou
TM-T88 V/VI) ou **Bematech MP-4200 TH**; sem impressora configurada o caixa **vende normalmente** e a barra mostra
"🖶 Sem impressora" (o cupom fica guardado para a reimpressão).

1. **Instale o driver do fabricante** no computador do caixa, com a impressora ligada no USB: Epson "Advanced Printer
   Driver" (APD) da TM-T20/TM-T88, ou o "Bematech MP-4200 TH Driver" (USB/spooler). Imprima a página de teste do
   Windows para conferir que ela aparece em *Configurações › Impressoras*. **Bematech:** deixe a MP-4200 TH no **modo
   ESC/POS** (utilitário da Bematech, "Modo de comandos: ESC/POS"); no modo ESC/Bema os acentos e o corte saem errados.
2. **Abra a Central do PDV, aba 3 Impressora e gaveta:** no login, **Ctrl+Alt+C** (ou o botão **⚙ Central do PDV**),
   o usuário e o PIN, e a tecla **3** (ou o clique em "3 Impressora e gaveta"); com o caixa aberto, **F11 › 8** (ou o
   **⚙** no fim da barra) e o **3**. Quem não tem a permissão de configurar o terminal vê o cadeado: a aba pede o
   usuário e o PIN do gerente/Master. Esc volta ao menu e, de lá, ao login ou à venda (decisão 68).
3. **Escolha** o modelo, a conexão **"Impressora instalada no Windows"** e a impressora na lista (o nome do driver),
   o papel (**80 mm**, o comum; 58 mm = bobina estreita), a guilhotina (corte parcial) e deixe "A do modelo" na página
   de código e no QR. Abaixo do papel a tela mostra as colunas do modelo: **48** no 80 mm e **32** no 58 mm na TM-T20,
   na MP-4200 TH e na Genérica; **42** e **30** na **TM-T88** (a cabeça dela tem menos pontos) — escolha o modelo certo,
   senão a linha passa da largura. Impressora de rede: "Rede", o IP e a porta 9100. Na serial (ou na COM virtual que o driver USB
   cria): a porta (`COM3`) e a velocidade da impressora (9600/115200, a da etiqueta de autoteste).
4. **F5 Imprimir teste:** sai o nome da loja, o modelo, os acentos `ÁÉÍÓÚ ÇÃÕ âêô`, uma régua com as colunas do modelo
   (48/32; 42/30 na TM-T88), um QR de exemplo e o corte. Confira: a régua cabe numa linha só e os acentos saíram certos.
   - **Acento trocado por outro sinal** (ex.: `Ã` virou `Ò`): troque a página de código (CP860 ↔ CP850) e imprima de
     novo; na Epson há ainda a WPC1252. Na Bematech, confira o modo ESC/POS (passo 1).
   - **Régua quebrada em duas linhas:** confira primeiro o **modelo** (a TM-T88 escolhida como TM-T20 sai com 48 colunas
     onde só cabem 42); com o modelo certo, o papel é o de 58 mm — escolha "58 mm".
   - **Régua curta (sobra papel à direita):** o contrário — papel de 80 mm marcado como 58 mm, ou a TM-T20 marcada como
     TM-T88.
   - **QR não saiu ou saiu riscado:** escolha "Imagem" no QR Code.
   - **Nada saiu:** a mensagem diz o motivo (impressora não encontrada no Windows, sem papel, offline, "Usar impressora
     offline" marcado, rede sem resposta, porta ocupada, nenhuma resposta no tempo limite).
5. **F2 Salvar.** A mudança fica na auditoria (quem, quando, antes e depois).
6. **Gaveta:** só se a gaveta estiver ligada na impressora (cabo RJ-11). Marque "Gaveta ligada", o pino (2 é o comum; 5
   em algumas gavetas) e **F6 Abrir gaveta (teste)** (o pulso é de verdade: cada F6 fica na auditoria `gaveta_aberta`
   com quem está na tela e quem liberou). Ligada, ela abre na venda com forma "Abrir gaveta" (o dinheiro) e
   pelo **F11 › 9** (com a liberação do gerente e o motivo); "Abrir também na abertura, sangria…" é opcional. As lojas da
   Ice Beer **não** têm gaveta na impressora: deixe desmarcado (padrão), e nenhum comando de gaveta é enviado.
7. **Se a impressora falhar** no meio do dia (papel, cabo, desligada): a venda segue, o operador vê "Cupom não impresso
   — ficou na fila" e pode reimprimir pelo **F12 › Ctrl+R**; resolvido o problema, **F7 Imprimir pendentes** na
   configuração manda o que ficou (ou **F8 Descartar pendentes**, se não interessa mais). A cobrança PIX do F4 que não
   saiu **não** fica pendente (o QR só serve na frente do cliente).
   - **Pela impressora do Windows** (a conexão padrão), o Windows guarda o documento na fila dele e imprimiria sozinho
     quando a impressora voltasse. O PDV evita isso: pergunta ao Windows se a impressora está pronta antes de mandar (sem
     papel, tampa aberta, desligada/offline, "Usar impressora offline", pausada → falha na hora) e acompanha o documento
     até ele sair; com erro ou parado mais de 10 s, **tira o documento da fila do Windows** e marca a falha na fila do PDV.
     Limite: um driver que não informa a situação (sem "comunicação bidirecional") e aceita o documento num buffer próprio
     ainda parece impresso — no driver da Epson/Bematech, deixe a comunicação bidirecional ligada (padrão).
   - **Sobrou documento na fila do Windows** (uma versão antiga do PDV, outro programa, a impressora pausada à mão):
     *Configurações › Impressoras › a impressora › Abrir fila › Impressora › Cancelar todos os documentos* antes de
     religar, senão eles saem todos juntos.
8. **Balança do caixa** (opcional; F3-B22, D129, decisão 109): as lojas **não** têm balança no caixa, e o padrão é
   **Nenhuma** (o produto pesável pede o peso digitado, com a permissão). Quando houver uma: na mesma aba, em **Balança do
   caixa**, o modelo (Toledo Prix, o padrão; Filizola, Urano, Elgin DP ou Genérica), a porta (`COM3`), a velocidade, a
   paridade e os bits do manual da balança, **F4 Ler peso** com um peso conhecido no prato e **F2 Salvar**. O roteiro
   completo, com o teste na venda, está em `docs/implantacao/roteiro-balanca-serial.md`.

## Banco local e migrações

- `PRAGMA journal_mode=WAL`, `synchronous=FULL`, `foreign_keys=ON`, `busy_timeout=5000` em **toda** conexão
  (interceptor `PragmasSqlite`); `PRAGMA integrity_check` na inicialização (falhou → tela de erro, nada é apagado).
- Na inicialização: se o `pdv.db` já existe e há migração pendente, é feito um **backup pela API de backup online do
  SQLite** em `backup/pdv-<data>-antes-migracao.db` e só então as migrações são aplicadas.
- Banco com migração aplicada que este executável não conhece (versão mais antiga instalada por cima da nova): **não
  abre** (`BancoDeVersaoMaisNovaException`, tela "Este caixa já usa uma versão mais nova do GenesisPDV"), antes de
  apagar o `encerramento.json` e de migrar; nada é gravado (decisão 62).
- Decimais em `INTEGER` escalado (MD 4.1): toda propriedade `decimal` mapeada precisa de `[Escala(n)]`; o conversor
  `EscalaDecimal` lança exceção se o valor tiver mais casas que a coluna. UUID v7 (`Guid.CreateVersion7()`) em TEXT
  minúsculo de 36 caracteres; datas em TEXT `AAAA-MM-DDTHH:MM:SS.fffZ` (24 caracteres). Colunas em snake_case
  derivadas das propriedades.
- **Espelhos do catálogo** (MD 4.2, fluxo `catalogo`/`configuracao`): `produtos`, `produtos_codigos_barras`,
  `produtos_lojas`, `produtos_precos_quantidade`, `grupos_preco_quantidade` (+ `_faixas`), `produtos_componentes`
  (+ `_alternativas`), `restricoes_horario_venda`, `formas_pagamento`, `unidades_medida` e `configuracoes`, com a projeção do MD 6.2
  (sem custo, markup etc.), `versao`/`criado_localmente` com `DEFAULT 0`, sem FKs entre espelhos e com os índices das
  buscas do caixa. `RepositorioEspelhos.GravarAsync` faz o upsert por `id` só com versão maior (base do pull).
- **Índice da pesquisa F2** (decisão 83): `produtos_busca` (FTS5, trigrama) sobre `produtos_busca_texto`, criados por
  migração com SQL, fora do modelo do EF e do `Esquema.g.cs`; preenchidos e conferidos na abertura
  (`IndiceBuscaProdutos.GarantirAsync`) e mantidos pelo pull. Ausente ou corrompido, a pesquisa usa a busca em memória e
  a abertura refaz.
- **`Esquema.g.cs`** (MD 4.1) é gerado pela API a partir do schema Drizzle: `pnpm --filter api gerar:esquema-pdv`
  (o CI roda `verificar:esquema-pdv` e falha se o arquivo versionado estiver diferente). Ele descreve as tabelas lidas
  pelos fluxos do pull e as de movimento que já existirem no Drizzle (nome, tipo, escala do `numeric(p,s)`, nulidade,
  CHECKs); o teste `EsquemaNuvemTests` compara o modelo EF com ele em toda tabela presente nos dois lados.
- Nova migração:

  ```bash
  cd apps/pdv && dotnet tool restore
  cd src/GenesisPDV.Data && dotnet tool run dotnet-ef migrations add NomeDaMigracao --output-dir Migracoes
  ```

## Pacotes e versões

| Pacote | Versão | Observação |
|---|---|---|
| .NET SDK / runtime | 10.0 (testado com SDK 10.0.403) | LTS |
| Avalonia, Avalonia.Desktop, .Themes.Fluent, .Fonts.Inter, .Skia, .Headless, .Headless.XUnit | 12.1.4 | |
| CommunityToolkit.Mvvm | 8.4.2 | propriedades parciais `[ObservableProperty]` |
| Microsoft.EntityFrameworkCore.Sqlite / .Design, dotnet-ef | 10.0.14 | a 11.0 ainda é RC |
| Microsoft.Extensions.DependencyInjection / Logging / Http | 10.0.14 | |
| Serilog / Serilog.Sinks.File / Serilog.Extensions.Logging | 4.4.0 / 7.0.0 / 10.0.0 | |
| BouncyCastle.Cryptography | 2.7.0 | X25519 (chave do terminal e ECIES da API): o .NET não tem X25519 no Linux |
| System.Security.Cryptography.ProtectedData | 10.0.14 | DPAPI do token no Windows (D21) |
| Sodium.Core (libsodium 1.0.22) | 1.4.1 | argon2id do login offline (`crypto_pwhash_str_verify`, SYNC 4.2); nativo de win-x64 e linux-x64 no pacote |
| QRCoder | 1.6.0 | QR do PIX estático na tela de pagamento (PDV 16.7; C11a): só o PNG da matriz (`PngByteQRCode`), sem System.Drawing; no Hardware, a matriz do QR em imagem `GS v 0` (I4) |
| System.IO.Ports | 10.0.14 | impressora na serial/COM virtual do USB (I4, decisão 63); traz o `runtime.native.System.IO.Ports` de cada RID no lock |
| xunit.v3 | **3.2.2** (fixado) | ver abaixo |

- **xunit.v3 fixado em 3.2.2** (a mais nova é 4.0.2): o `Avalonia.Headless.XUnit` 12.1.4 é compilado contra
  `xunit.v3.extensibility.core` 3.2.2 e, com o xunit.v3 4.x, todos os testes `[AvaloniaFact]` falham na descoberta
  com `MissingMethodException` (`TestIntrospectionHelper.GetTestCaseDetails`). Voltar ao 4.x quando o Avalonia
  publicar o adaptador compatível.
- O `SQLitePCLRaw` vem transitivo do EF Core (2.1.x); não foi forçado para a 3.x.
- **Restore travado**: `RestorePackagesWithLockFile` gera um `packages.lock.json` por projeto (versionados) e o CI usa
  `dotnet restore --locked-mode` com cache do NuGet pela chave desses arquivos. Ao trocar uma versão em
  `Directory.Packages.props`, rode `dotnet restore GenesisPDV.slnx --force-evaluate` e versione os lock files. O
  `GenesisPDV.App` declara `RuntimeIdentifiers` `win-x64;linux-x64`, mas o `dotnet publish -r win-x64` ainda edita os
  lock files (acrescenta `Microsoft.NET.ILLink.Tasks` e seções `net10.0/win-x64`): **não versione essas mudanças**;
  depois de publicar, rode `git checkout -- '**/packages.lock.json'` (o `instalador/linux-wine/gerar-instalador.sh`
  já os devolve como estavam: decisão 93).

## Decisões de implementação

Precedência usada nas divergências entre documentos: ADR > MD (modelo de dados) > SYNC > ERP/PDV.

1. **Pastas `src/` e `tests/`**: o MD 4.1 já cita `apps/pdv/src/GenesisPDV.Data/Esquema.g.cs`.
2. **`IEmissorDocumento` × `IEmissorFiscal`**: a ADR-11 fala em `IEmissorFiscal`; o emissor "não fiscal" não é fiscal.
   Ficou `IEmissorDocumento` (base, usada pela venda) e `IEmissorFiscal : IEmissorDocumento` (acrescenta o
   cancelamento) para NFC-e/SAT/MFE.
3. **Colunas novas do MD** (migração `ColunasMdAtualizado`): `vendas.desconto_total_origem`
   (`ck_vendas_desconto_total_origem`), `idade_confirmada_por_id`/`idade_confirmada_em` (`ck_vendas_idade_confirmada`);
   `itens_venda.desconto_promocao`, `promocao_id` (`ck_itens_venda_promocao`), `origem_entrada`
   (`ck_itens_venda_origem_entrada`), `peso_digitado`, `vasilhame_item_origem_id`; `pagamentos_venda.valor_taxa_servico`
   (no `ck_pagamentos_venda_valor`) e `transferido_de_id`; `eventos_saida.versao_nuvem_fim`;
   `identidade_terminal.restaurado_em`; `estado_conexao.desvio_amostra_utc_local`, `desvio_amostra_boot_id`,
   `maior_hora_vista`, `segundos_offline_acumulados`; `log_auditoria_local.sessao_caixa_id` e `motivo`. A base do rateio
   é `valor_bruto − desconto_item − desconto_promocao` (PDV 12.4) e `desconto_total_origem = 'operador'` quando o
   operador dá desconto no total (o de origem `cliente` não conta no limite, 12.3). Na Fase 0 `desconto_promocao` fica 0,
   `origem_entrada` só é preenchida como `busca` (F2), porque o leitor ainda não está ligado à tela, e as colunas de
   idade/taxa de serviço/transferência ficam nulas/zero. Como no SQLite o EF reconstrói a tabela para mudar CHECKs, as
   colunas novas não têm `DEFAULT` no banco (como as da migração inicial): quem grava é sempre o EF, com todos os valores.
4. **`eventos_saida.payload` é `NOT NULL` no MD**, mas o MD/SYNC dizem que o payload de confirmados é apagado após 90
   dias. Mantido `NOT NULL`; a limpeza (fase futura) precisa que o MD defina se vira nulo ou `{}`.
5. **Modelo EF escrito à mão, conferido contra o gerado**: o `Esquema.g.cs` (gerador `pnpm --filter api
   gerar:esquema-pdv`) é um descritor (colunas, tipos, escalas, nulidade, CHECKs), não as entidades EF: as tabelas de
   movimento (`vendas`, `itens_venda`…) só entraram no Drizzle na 1C (decisão 48) e as espelho só serão usadas
   com o pull. As tabelas de fluxo vêm de `TABELAS_FN_VERSAO` (`versionamento.ts`), que é o registro de fluxos até o
   `src/sync/fluxos.ts` existir. O teste `EsquemaNuvemTests` falha se uma tabela mapeada no EF que também está no
   gerado tiver coluna faltando/sobrando, tipo, escala ou nulidade diferente. Só as tabelas necessárias na
   inicialização e na venda foram criadas:
   `identidade_terminal`, `configuracao_terminal`, `estado_sincronizacao`, `estado_conexao`, `eventos_saida`,
   `sequencias_locais`, `estado_operacao`, `fila_impressao`, `log_local`, `log_auditoria_local`, `vendas`,
   `itens_venda`, `pagamentos_venda`, `parcelas_venda` (estas com todas as colunas do MD 3.11). Tabela de histórico de
   migrações: `__ef_migracoes`.
6. **Ativação de demonstração (F8)**: grava `identidade_terminal` com `url_api = demonstracao://local`, token vazio e
   `empresa_codigo = 0`, os 7 cursores de `estado_sincronizacao` e as sequências locais, na mesma transação da ativação
   real (SYNC 3.5). `IdentidadeTerminal.Demonstracao` (não é coluna) marca esse terminal: a guarda do token não tem
   candidatos, a rotação não roda e a venda continua completa. Nome e código da loja vêm de valores de demonstração até
   os espelhos `lojas`/`caixas` descerem.
7. **Venda em andamento**: cada operação é um commit (venda + itens + pagamentos + `estado_operacao.venda_atual_id`).
   O número da venda (`sequencias_locais['venda']`) só é reservado depois que o primeiro produto passa nas validações,
   para um produto recusado não gastar número.
8. **Com pagamento lançado, não se reduz o total** (cancelar item, diminuir quantidade, desconto, diminuir o
   acréscimo): é preciso remover o pagamento antes (Del na tela de pagamento). A especificação só exige isso para pagamento eletrônico; a regra
   conservadora garante Σ pagamentos ≤ total sem estorno parcial de dinheiro.
9. **Cancelamento parcial** de item com desconto é recusado (remova o desconto antes), para não ter de ratear o
   desconto do item entre a linha cancelada e a nova.
10. **Rateio (PDV 12.4)**: além da regra da âncora, quando o arredondamento "meio para cima" de muitos itens passa do
    valor (ex.: R$ 0,05 em 10 itens iguais), a âncora fica em 0,00 e os centavos excedentes voltam, um a um, do fim da
    ordem para o começo — garante "nenhuma parte negativa". O desconto no total máximo é Σ base − R$ 0,01 por item.
11. **Limite de desconto**: o Core suporta a liberação por supervisor (`Liberacao`); desde a 1C/C10a, desconto acima do
    limite do operador abre o diálogo de liberação (decisão 52) e entra em `liberacoes` da venda. Usuário Master =
    100% para operador e supervisor (`LimiteDesconto.DoUsuario`, PDV 12.3), qualquer que seja
    `usuarios.limite_desconto_pct`.
    - **Folga do arredondamento**: o % digitado vira R$ com arred2 (12.1), então 10% de 0,99 = 0,10 (10,10%). Para
      "limite 10% aplica 10% sem senha" (12.5) valer, cada desconto que pode ter vindo de um % ganha meio centavo de
      folga: aceita-se `desconto ≤ valor_tabela × limite ÷ 100 + 0,005 × n` (n = descontos em % na conta). Desconto
      digitado em R$ não tem folga (R$ 0,10 em 0,99 pede liberação). O % informado continua o exato (10,10%).
    - **Revalidação depois de diminuir/cancelar**: o desconto do item fica em R$ (o MD não tem coluna para o % do
      item), então diminuir a quantidade ou cancelar um item (com desconto fixo em R$ no total) faz o % subir.
      `AlterarQuantidade`/`CancelarItem` recebem o limite do operador e recusam (desfazendo a operação) quando o novo %
      passa do limite e do % já aceito antes (um desconto liberado por supervisor não é derrubado por arredondamento). A
      tela orienta a remover o desconto: **F6 › 5** remove o desconto do item selecionado (o 12.2 só numera 1–4).
12. **Login**: operadores simulados validados localmente; o bloqueio por 5 tentativas é em memória. Na Fase 1 vira
    `usuarios.senha_pdv_hash` (argon2id) + `bloqueios_senha_local`. Os simulados só são compilados com
    `MODO_DEMONSTRACAO` (fora de todo `dotnet publish`, ver "Publicar"); sem ele o login responde que não há operadores.
13. **Desconto no total em %** é recalculado quando os itens mudam; em R$ fica fixo e é zerado com aviso se passar do
    máximo (PDV 12.2).
14. **Sincronização**: o ciclo online é o `ServicoSincronizacaoHttp` (decisões 40–47); sem identidade real
    (demonstração) ele só conta o outbox. O cliente HTTP (`ClienteSyncHttp`) monta os cabeçalhos da SYNC 2.2, traduz o
    envelope de erro, aplica o tempo limite de cada rota (`TemposLimiteSync`, decisão 40) e é usado pela ativação, pela
    rotação do token (decisões 30–34) e pelo ciclo.
    `X-Requisicao-Id` (SYNC 20.4): leituras (pull, saúde) usam um id novo por envio; a ativação usa o
    `requisicao_ativacao_id`, o push aceita o id do lote e as chamadas online que alteram estado (`AlterarAsync`) exigem
    o id da operação lógica, repetido em toda nova tentativa. Na renovação de token (Fase 1) esse id é o gravado em
    `configuracao_terminal['token.pendente']` antes do `POST /sync/token/renovar`.
15. **Payload `venda.finalizada`/`venda.cancelada`**: chaves = nomes de tabela, colunas do MD, decimais em string na
    escala da coluna, serializado em JCS próprio (não `System.Text.Json`, que escaparia acentos) e `payload_sha256`.
16. **Banco cifrado (SQLCipher) e backups cifrados** (MD 4, PDV 32.5) ainda não (a proteção do token, decisão 32, já
    está). Retenção de backups e backup periódico (2 h / fechamento) também ficam para a PDV-1.

17. **Venda atômica**: toda operação pública do agregado `Venda` é tudo-ou-nada (foto do estado antes; qualquer
    exceção devolve itens, pagamentos e totais ao que eram). O `ServicoVenda` também relê do banco a venda atual em
    qualquer falha (da regra ou do SQLite), e a auditoria local (`desconto_item`, `desconto_total`, `item_cancelado`,
    `venda_cancelada`…) é gravada **no mesmo commit** da mudança da venda (PDV 32.1, 32.3).
18. **Item de R$ 0,00 é recusado**: `arred2(quantidade × preço) < 0,01` (ex.: 0,001 kg × 3,49) não entra, nem por
    alteração de quantidade nem como sobra de cancelamento parcial — um item sem valor não tem base de rateio (12.4).
    Venda antiga com item de base zero é restaurada com esse item fora do rateio.
19. **Pagamentos acima do total** só podem vir de dado antigo/corrompido (as regras acima impedem); `Finalizar` dá
    uma mensagem própria ("os pagamentos passam do total") em vez de "Falta R$ 0,00".
20. **Espelhos do catálogo** (migração `CatalogoPrecosCombo`): mesmas colunas do `Esquema.g.cs` menos as que não
    descem (MD 6.2: `produtos.preco_custo`/`custo_medio`/`markup_pct`/peso/…, `produtos_lojas.estoque_maximo`/
    `st_nota_entrada_id`, `formas_pagamento.conta_corrente_id`/`plano_contas_id`/`dias_recebimento`), mais os campos
    calculados `produtos.foto_url`/`foto_sha256`. A projeção vem do próprio `Esquema.g.cs` (`DescidaColuna.Omitida`/
    `Projetada`, geradas do registro de fluxos da API): o `EsquemaNuvemTests` não tem mais lista à mão e recusa coluna
    omitida no espelho. Por isso `peso_g`/`peso_abatimento_g`/`peso_pacote_kg`, que a API nunca mandou, saíram do
    espelho (migração `ProdutosSemPeso`). Os CHECKs de domínio
    da nuvem não são repetidos nos espelhos (a linha já foi validada lá e um valor novo de enumeração não pode travar o
    pull). O MD 4.1 não lista `time` nem arrays: `time` vira TEXT `HH:MM:SS` (`TimeOnly`) e `smallint[]` vira TEXT
    JSON (`short[]`, `json_valid`). `itens_venda` ganhou `grupo_preco_quantidade_id`, `quantidade_referencia_preco`,
    as colunas `kit_*` (com `ck_itens_venda_kit` e `ix_itens_venda_kit_grupo_id`), `v_fcp`, `v_icms_st_ret`,
    `v_fcp_st_ret` e `ck_itens_venda_origem_preco`.
21. **Regra de preço** (`Core/Precos/MotorPreco`, PDV 11.3/11.3.1): função pura que monta os candidatos e escolhe o
    menor (desempate do passo 10). A `Venda` guarda o produto da **primeira inclusão** (faixas, grupo, preço base e a
    vigência da promoção fixada nesse instante) e, a cada inclusão/alteração/cancelamento, recalcula todas as linhas
    que contam (não contam combo e casco). Faixa: `inicial ≤ Q ≤ final` (final inclusivo, como no 11.3; se duas faixas
    se tocam no limite, vale a de maior início) e a da loja prevalece sobre a geral na mesma quantidade.
    `preco_tabela` = preço aplicado pela regra, então atacado/mix/embalagem/combo não são "redução de preço manual"
    (12.3: `reducao_preco_manual` só existe para origem `manual`).
    - Recuperação após queda: o snapshot da primeira inclusão de cada produto (`ProdutoVenda` + `TabelaPreco` em JSON e
      a vigência da promoção) fica na tabela só local `produtos_venda_snapshot` (PK `venda_id, produto_id`, FK para
      `vendas`, não sobe), gravada **no mesmo commit** do item e apagada no encerramento da venda. A venda relida é
      reconstituída com ele, nunca com o espelho atual: um pull no meio da venda (preço, atacado, DUN excluído) não muda
      as linhas já incluídas nem a do fardo, e o "varejo 3,49"/"Economia no atacado" do cupom são os da hora da venda
      (PDV 11.3.1). Componentes de combo e cascos também entram no snapshot. Um fardo cujo código foi cadastrado depois
      da primeira inclusão é acrescentado ao snapshot; a linha usa o preço do fardo do snapshot quando código e fator
      são os mesmos. Produto **sem** snapshot (venda gravada antes da migração `SnapshotProdutosConfiguracoes`) é lido do
      espelho, mas as linhas já gravadas dele ficam com o preço fixo (`PrecoFixado`, nunca recalculadas), sem "varejo"
      nem limiar no cupom ("ATACADO" sem "12+": o limiar nunca é a quantidade do cliente).
    - Com pagamento lançado, uma inclusão/alteração cujo recálculo **reduza** o total (a 12ª lata) é recusada e desfeita
      (decisão 8 estendida).
    - Desconto do item: o % digitado fica só em memória (o MD não tem coluna) e é reaplicado quando o preço muda; em R$ é
      mantido e limitado a `valor_bruto − 0,01` com aviso. Venda recuperada trata o desconto como R$.
    - `pdv.usa_preco_volume`: lido do espelho `configuracoes` (decisão 28) a cada entrada na tela de venda; o terminal de
      demonstração grava a chave ligada para a loja de demonstração. Enquanto o aplicador do pull não existir, um
      terminal real fica no padrão (`false`): faixas por quantidade e mix modo `grupo` não valem nele (o mix modo
      `produto` e o atacado valem sempre).
    - Faixa da loja × faixa geral: quando as duas contêm Q, **vale a da loja** mesmo mais cara (texto do 11.3: "a da
      loja prevalece na mesma quantidade"; teste "faixa da loja prevalece mesmo mais cara"). Isso contraria "vale o
      menor" e é armadilha de cadastro (loja 6+ a 3,39 esconde a geral 12+ a 3,09): **confirmado pelo dono** (O7 da 1C,
      roadmap D34, C11a): a faixa da loja prevalece quando existe, mesmo mais cara; o "menor preço vence" vale só entre
      mix e atacado.
22. **Embalagem/fardo** (10.2): `valor_bruto = arred2(preço do fardo × multiplicador)` é autoritativo e o preço do fardo
    (`preço ÷ fator`) é mais um candidato; alterar ou cancelar parcialmente a linha do fardo só em múltiplos do fator e
    `+`/`−` soma/tira um fardo.
23. **Combo** (10.9.1): uma linha de `itens_venda` por posição (o título do combo existe só na tela e no cupom). Preço de
    1 combo = varejo/loja/promocional do kit (nunca atacado, faixa ou mix) + acréscimos; rateio (`RateioCombo`) pelo
    varejo do componente escolhido × quantidade, resíduo na linha de maior peso e, além da especificação, **mínimo de
    R$ 0,01 por linha** (um `det` da NFC-e não pode ter `vProd` zero; combo mais barato que 1 centavo por componente é
    recusado). `preco_unitario = arred4(valor_bruto ÷ quantidade)`. Componente/alternativa exige ativo, vendável e preço
    **≥ 0** com até 4 casas (preço 0 = "GELO BRINDE", fica com o mínimo de R$ 0,01; todos 0 = rateio pela quantidade); o
    preço > 0 vale só para o kit e para o item avulso. **Retornável** (`vasilhame_produto_id`) e **produzido** não
    entram em combo na Fase 1 (a linha do kit não pergunta/cobra cascos e o produzido não tem estoque próprio): a opção
    aparece indisponível ("retornável"/"produzido") e `AdicionarCombo` recusa — defesa para cadastros antigos ou
    importados, já que o ERP recusa no cadastro (PDV 10.9.1). O rodapé "Combo: R$ …" do diálogo usa `Venda.PrecoKit`
    com o relógio corrigido da venda (30.5), o mesmo da inclusão. A quantidade de combos é inteira; alterar a
    quantidade ou cancelar parte de uma linha do combo é recusado (cancela-se o grupo e inclui de novo); desconto de item
    numa linha vale para o combo e é rateado pelo `valor_bruto`. A opção "sem estoque" depende do saldo estimado, que
    ainda não é local (`saldos_estoque`): hoje só fica fora a alternativa inativa na loja. `pdv.desmembra_produto_kit`
    ainda não desce: a tela mostra sempre os componentes sob o título. Diálogo Montar combo: ↑/↓ ou 1–9, Enter confirma
    a posição (na última inclui), Tab/Shift+Tab andam, Esc volta e, na primeira posição, fecha sem incluir.
24. **Casco** (10.12, parte PDV-1): os cascos **trazidos** não têm coluna no MD; são derivados (`devidos − cobrados`,
    com o item do casco ligado por `vasilhame_item_origem_id`) e vão no bloco `vasilhames` do `venda.finalizada`. Por
    isso o diálogo aceita de 0 aos devidos: excedente é devolução avulsa (F11 › V: entrada dos vazios no C10b, decisão 53,
    ou desconto na venda no C11c, decisão 56). Esc não fecha
    a pergunta; uma queda entre a inclusão e a resposta deixa "todos trazidos". O casco tem preço sem quantidade
    (varejo/loja/promocional) e não é recalculado; diminuir o item cheio limita o casco ao devido e a tela pergunta de
    novo; o cancelamento parcial do cheio cancela o casco e pergunta para o restante. Casco com preço 0 não pode ser
    cobrado (seria item de R$ 0,00, decisão 18): a resposta com faltantes é recusada com "Casco … sem preço".
25. **Payload `venda.finalizada`**: itens com `grupo_preco_quantidade_id`, `quantidade_referencia_preco`, `kit_*` e
    `componentes_estoque: []` (vazio também no combo, sincronizacao.md 9.7); bloco `vasilhames` com
    `{produto_vasilhame_id, devolvidos, vendidos, emprestados: 0, pessoa_id: null}`. Completo pelo contrato na 1C
    (decisão 49).
26. **Catálogo de demonstração** (`App/Servicos/CatalogoDemonstracao.cs`, só com `MODO_DEMONSTRACAO`): gravado nos
    espelhos na ativação F8 e na inicialização de um terminal de demonstração com catálogo vazio. A tela de venda usa
    sempre o `CatalogoLocal`; o antigo `CatalogoSimulado` em memória foi removido.
27. **Desconto em R$ e recálculo de preço** (12.3 × 11.3.1): a especificação só limita o desconto do item a
    `valor_bruto − 0,01` quando o preço muda; aqui o desconto em R$ também não pode passar do **teto aceito** — o maior
    entre o limite do operador e o % efetivamente aceito (liberado por supervisor). Quando a 12ª lata derruba a linha ao
    atacado (38,39 → 35,09), o desconto de R$ 3,83 (9,98%, limite 10%) vira R$ 3,50 com aviso, em vez de 10,91% sem
    supervisor. Vale para o desconto do item (`TetoDescontoPct`, só em memória) e para o desconto no total em R$ nas
    inclusões e aumentos de quantidade; ao diminuir/cancelar continua a recusa da decisão 11. O desconto em % continua
    reaplicado em %. Na recuperação o teto é o limite do operador logado ou o % gravado, o que for maior. Cortar o
    desconto (em vez de pedir supervisor) foi escolhido porque a inclusão não pode ficar bloqueada por um diálogo.
28. **Espelho `configuracoes`** (fluxo `configuracao`, MD 3.1.1): todas as colunas da nuvem (`valor` jsonb em TEXT
    JSON, `valor_cifrado` BLOB, que desce nulo), índice `ix_configuracoes_chave`. `RepositorioConfiguracoes` lê a chave
    com a linha da loja do terminal prevalecendo sobre a da empresa e, sem linha (só existem as diferentes do padrão),
    o padrão do catálogo de chaves. Hoje só `pdv.usa_preco_volume` é lida (`SessaoTerminal.CarregarConfiguracoesAsync`).
29. **Contratos do sync no formato da API** (Fase 1B, bloco B1): `Protocolo/Contratos.cs` espelha os schemas zod de
    `packages/shared/src/sync/contratos.ts` (ativação com `nome_maquina`/`sistema_operacional`/`plataforma`/
    `versao_schema_local` e `chave_publica_terminal`; resposta completa com numerações, fluxos e chave de backup;
    estado; pull com `desde`/`cursor_teto`; push com `lote_id`/`terminal_id`/`enviado_em`; heartbeat). O JSON usa
    `ContratosJson.Opcoes` (nulo omitido na escrita: o zod recusa `null` em campo só opcional); instantes ficam em
    texto ISO para a ida e volta não mudar a forma. O `ClienteSyncHttp` ganhou `EstadoAsync`, `HeartbeatAsync`,
    `PullAsync(…, teto)` e `PushAsync(lote)`, este com `X-Requisicao-Id` = `lote_id` (o reenvio do lote repete os
    dois). `RespostaAtivacao.ToString()` omite o token. O `GenesisPDV.Sync.Tests` faz ida e volta de cada fixture de
    `packages/shared/testes/sync` (as mesmas do Vitest), recalcula o `payload_sha256` e roda os vetores JCS; o `Jcs`
    passou a escrever números no formato ES6 (vetor "números do envelope") e continua recusando `decimal`. A ida e
    volta compara sem nulos, então os testes desserializam com `Fixtures.Estritas` (`UnmappedMemberHandling.Disallow`):
    campo da fixture sem propriedade no record quebra mesmo quando vem `null` (em produção o PDV tolera campo novo).
    `ErroSyncException.RepetirApos` expõe o `Retry-After` de 429/503 (SYNC 18.3), conferido pelo caso `IP_BLOQUEADO`
    de `erros.json`.
30. **Ativação real** (SYNC 3.2–3.5; PDV 5.3; Fase 1B, B3). `ServicoAtivacao` (GenesisPDV.Sync) monta o
    `POST /sync/ativar` com a máquina (`MaquinaLocal`: nome, sistema, id de hardware, versão, plataforma,
    `versao_schema_local` = migrações aplicadas) e dois pares X25519 novos (permanente do terminal e efêmero de backup).
    Uma **tentativa** (mesmo servidor, empresa e código) guarda em memória o `requisicao_ativacao_id` e os pares: a
    repetição depois de rede caída, 503 ou falha local leva o mesmo corpo, e a API devolve o mesmo terminal com token
    novo (SYNC 3.4). Só a resposta 201 conferida grava algo, numa transação (`RepositorioTerminal.RegistrarAtivacaoAsync
    (DadosAtivacao)`, o Data não conhece os contratos do Sync): identidade com o token protegido e a `url_api`
    normalizada (barra no fim, para `sync/*` não perder um caminho como `/genesis`); `sequencias_locais` `evento` = 0,
    `venda`, `vale` e `nfce:<serie>:<ambiente>` como a API mandou (com o salto da 13.3); os 7 cursores em 0;
    `estado_conexao` online com o desvio do relógio (hora do servidor contra o meio da ida e volta) e o par da amostra
    (`IdBoot`), sem desvio nem par quando a ida e volta passa de 3 s (regra da SYNC 12.2: o primeiro heartbeat ou
    `/sync/estado` mede); a auditoria local `terminal_ativado`, no mesmo commit; `configuracao_terminal` `backup.chave` (decifrada do envelope ECIES da API e re-protegida),
    `terminal.chave_privada` (protegida) e `ativacao.resumo` (empresa, loja, CNPJ e caixa para o cabeçalho do login
    até os espelhos `lojas`/`caixas` descerem; as chaves internas ficam em `ChavesConfiguracaoTerminal.Internas`, MD
    4.4.2). Depois do commit nada mais grava: uma falha local sempre significa "nada gravado" e a repetição usa a mesma
    tentativa; se a falha vier na releitura logo depois, o assistente relê a identidade e, gravada, segue para a
    confirmação em vez de pedir outra tentativa (que gastaria o código). `IdBoot` é calculado uma vez por processo:
    `boot_id` do kernel no Linux, contador `BootId` do registro no Windows e, sem eles, o instante do boot arredondado
    ao minuto (SYNC 12.2). Token de outro terminal ou chave de backup que não abre →
    "resposta não pôde ser conferida" e nada gravado. Recusas da API têm mensagem própria (`MensagensAtivacao`:
    `CODIGO_INVALIDO`, `CODIGO_EXPIRADO`, `CODIGO_USADO`, `LIMITE_PLANO`, `CAIXA_OCUPADO`, `PDV_DESABILITADO`,
    `LOJA_INATIVA`, 426 com a versão mínima, `IP_BLOQUEADO`, `ATIVACAO_BLOQUEADA`, 503/5xx); sem resposta, "sem
    conexão" com o mesmo código ainda valendo. Nunca vão para log o token, o código de ativação nem as chaves.
    **Confirmação depois de gravar**: o passo 4 do assistente mostra empresa, loja, CNPJ e caixa de um terminal já
    ativado (a nuvem já emitiu o token; guardar só em memória até o "confirmar" arriscaria perder o terminal numa
    queda). Loja ou caixa errados → revogar no ERP e gerar outro código. O assistente: 1 boas-vindas com os
    requisitos da 32.7 que dá para medir (sistema 64 bits, núcleos, memória, disco livre; a resolução fica de fora),
    2 conexão (`GET /saude`, Enter tenta de novo; endereço padrão `https://api.genesispdv.com.br` ou `GENESISPDV_API`),
    3 código, 4 confirmação, 5 carga inicial (decisão 38); o proxy HTTP do passo 2 e o passo 6 (hardware) ficam para
    depois. Esc volta (no código, primeiro limpa); F8 (demonstração) vale até a confirmação.
31. **Id de hardware**: `sha256_hex` do `MachineGuid` (Windows, visão de 64 bits do registro) ou do
    `/etc/machine-id` (Linux), normalizado (minúsculas, sem espaços). O número de série da placa-mãe da SYNC 3.2 ficou
    de fora: no Linux só root o lê e no Windows exige WMI, e um id que muda com o usuário que roda o PDV daria `409
    HARDWARE_ALTERADO` falso. Sem id no sistema (contêiner), um aleatório fica em `dados/id_maquina`.
32. **Proteção dos segredos** (SYNC 3.6; D21). `IProtetorSegredos` com a finalidade de cada valor
    (`token:<terminal>`, `backup.chave:<terminal>`, `terminal.chave_privada:<terminal>`) como entropia/AAD e o 1º byte
    com o esquema (um banco copiado de outro sistema falha ao abrir em vez de devolver lixo). **Windows**:
    `ProtetorDpapi`, DPAPI `CurrentUser` (a conta do Windows que roda o caixa; outro usuário ou outra máquina não abre;
    `LocalMachine` não é usado). A chave CNG não exportável/TPM da SYNC 3.6 fica como endurecimento depois do piloto
    (a SYNC 3.6 e a PDV 5.3 foram alinhadas). **Linux**: `ProtetorArquivo`, AES-256-GCM com chave HKDF-SHA256 de 32
    bytes aleatórios num arquivo `0600` (pasta `0700`) com o `machine-id` como sal; o arquivo é
    `/etc/genesispdv/chave_terminal` quando o pacote o instala, senão `~/.config/genesispdv/chave_terminal` e, com
    `GENESISPDV_DADOS`, `<raiz>/chave/chave_terminal` (fora da pasta `dados`, para uma cópia do `pdv.db` não levar a
    chave). Criado na 1ª proteção; ausente na leitura é erro (nunca gera chave nova que não abriria nada); permissão
    aberta volta a `0600`. Sem libsecret (D21). O teste da DPAPI roda no job `windows-latest` do CI.
33. **Chaves e envelope**: X25519 pelo BouncyCastle (o .NET não tem a curva no Linux), SPKI/PKCS#8 com os prefixos
    DER fixos da RFC 8410 (os mesmos do `generateKeyPairSync('x25519')` da API). `Ecies.Decifrar` é o lado PDV de
    `apps/api/src/seguranca/ecies.ts` (HKDF com a SPKI efêmera como sal, info `genesis-ecies-v1`, AES-256-GCM);
    `packages/shared/testes/ecies/vetores.json`, gerado pela API e conferido pelo Vitest dela, passa no
    `CriptografiaTests`. O PDV só decifra; o lado que cifra, para a `ApiFalsa` montar respostas, é o `EciesApi` dos
    testes (escrito de novo, não reaproveita o do PDV). `chave_publica_terminal.algoritmo` é sempre `x25519` nesta fase.
34. **Token e rotação** (SYNC 3.7). `CofreToken` (`IFonteToken` do `ClienteSyncHttp`) decifra o token e o
    `token.pendente` só quando precisa e os guarda em memória; o cliente tenta "pendente, depois atual": `401
    TOKEN_INVALIDO` passa ao próximo, e o primeiro 200 com o pendente o promove (`identidade_terminal.token_protegido`
    = novo e `token.pendente` apagado no mesmo commit). Depois de cada 401 o cliente relê os candidatos: se outra
    chamada promoveu o pendente nesse meio-tempo, repete com ele, e não com o atual da lista antiga (que já virou o
    anterior; a API o trataria como cópia, mesmo com a margem de 30 s dela). `RotacaoToken.RenovarAsync` gera o segredo (32 bytes de
    CSPRNG, base64url), grava o pendente protegido (`{token_protegido, requisicao_id, criado_em}`) **antes** do
    `POST /sync/token/renovar` e manda só o `sha256_hex` do segredo; com pendente já gravado repete com o mesmo id e o
    mesmo hash. O pendente só é descartado quando o atual responde 200, ele vem levando 401 há mais de 24 h e nenhuma
    renovação foi confirmada nesse meio-tempo (descartar um pendente que a API aplicou deixaria o PDV só com o
    anterior, que vence em 7 dias). O 200 da própria renovação, obtido com o atual, não conta: é ele que aplica o
    pendente na API (`CofreToken.IniciarRenovacao` marca a chamada). Quem chama a rotação é o ciclo online, quando o heartbeat responder
    `renovar_token: true` (B5); a mecânica está pronta e testada contra a `ApiFalsa`
    (`tests/GenesisPDV.Sync.Tests/ApiFalsa.cs`, também ligada ao App.Tests) e contra a API local.
35. **D18 já no B3**: com identidade real (não demonstração), `ServicoVenda` recusa pagamento e finalização
    (`MensagemVendaSoMontagem`): um `venda.finalizada` no outbox não teria quem o aplicasse na nuvem até a 1C. Itens,
    quantidade, desconto e consulta de preço funcionam. O plano previa o bloqueio no B5; entrou junto com a ativação
    real porque é ela que cria a identidade real. No B5 a **venda em andamento voltou a poder ser cancelada**
    (Shift+F4; a D18 só veda finalizar e cancelar venda finalizada): sem isso o caixa ficava preso numa venda aberta
    (Alt+F4 bloqueado, desativação sem "terminar a venda em andamento"). O cancelamento grava a venda `cancelada` no
    banco local **sem** `venda.cancelada` no outbox (o envio pararia no `SCHEMA_DESCONHECIDO` até a 1C) e a auditoria
    `cancelar` (catálogo da nuvem) sobe no `auditoria.registros`; o número da venda não volta. **Encerrada no C11a**
    (decisão 54): o terminal real finaliza e o cancelamento em andamento gera o `venda.cancelada` forma B.
36. **Espelhos dos 6 fluxos** (MD 4.2, 6.1; Fase 1B, B4). Todas as tabelas espelho do `Esquema.g.cs` têm entidade
    (`Entidades/TabelasAcesso.cs`, `TabelasConfiguracao.cs`, `TabelasReferencia.cs`, `TabelasEstoque.cs`,
    `TabelasPessoas.cs`, `TabelasCatalogoComplementar.cs`), geradas a partir do esquema e conferidas pelo
    `EsquemaNuvemTests` (colunas, tipos, escala, nulidade, **chave primária e fluxo**; um espelho novo na nuvem sem
    entidade aqui falha o teste). Bases: `LinhaEspelho` (id + autoria), `LinhaEspelhoSemAutoria` (projeções P, como
    saldos e relevância) e `LinhaReferencia` (chave natural: `ufs.sigla`, `ncms.codigo`, `permissoes.chave`…); as três
    têm `criado_localmente`. Arrays (`text[]`, `smallint[]`) em TEXT JSON. Locais novas: `bloqueios_senha_local` e
    `comandos_recebidos` (usada pelo ciclo online do B5). Migração `EspelhosDescida`.
37. **Aplicador do pull** (SYNC 6.10; `Pull/AplicadorPull.cs`, `Pull/ConversorLinha.cs`). SQL em lote gerado do
    `Esquema.g.cs`, não o change tracker do EF: `insert … on conflict(<chave>) do update set <colunas presentes> where
    excluded.versao > versao`, um comando preparado por tabela e conjunto de colunas. Colunas locais pelo `pragma
    table_info` (coluna ou tabela desconhecida → ignorada com log, sem travar o cursor; coluna conhecida ausente fica
    fora do `update` e mantém o valor local; numa linha nova, `NOT NULL` ausente recebe valor neutro). Decimal em texto
    → INTEGER na escala da coluna, sem arredondar (casa a mais = erro e a página inteira volta). Página e cursor
    (`estado_sincronizacao`) no mesmo commit. `criado_localmente` nunca vem da nuvem (o valor da linha é ignorado) e a
    versão da nuvem que substitui a linha grava `0` (MD 4.2: a linha criada no caixa passa a ser a da nuvem); o
    `RepositorioEspelhos` (carga de demonstração e testes) segue a mesma regra. **Purga de pessoa** (MD 3.5.4):
    relevância excluída sem outra ativa e sem venda em andamento/evento pendente da pessoa → a pessoa e as filhas saem
    do espelho; se só sobrou `funcionario`, saem telefones e endereços (D19). A purga adiada é reavaliada a cada ciclo
    e só o trabalho em curso a segura (decisão 91).
38. **Carga inicial** (SYNC 6.9; PDV 5.3 passo 5; `Pull/CargaInicial.cs`, `CargaInicialViewModel`). Fluxos na ordem
    da 6.1, `limite = 2000` e `teto` = `cursor_teto` da 1ª página; fluxo concluído quando `tem_mais = false` e
    `novo_cursor ≥ cursor_teto` (o `operacao` vazio termina na 1ª página), com `carga_inicial_concluida = 1` no commit
    da última página. `cursor_teto` menor que o cursor salvo (a nuvem voltou de um backup, SYNC 6.3 e 22.5; a API
    responde página vazia com `novo_cursor = desde`, que pareceria fim de carga) para a carga: nada é aplicado, o fluxo
    não conclui, fica com `ressincronizar = 1` e, desde a 0.16.1, o erro "... Tente de novo: o caixa baixa tudo outra
    vez" em `ultimo_erro` (até a 0.16.0, "Chame o suporte"); a tentativa seguinte atende a marca e recomeça o fluxo do
    cursor 0 (decisão 142). `synchronous=NORMAL` só nas conexões da carga (as do EF voltam a `FULL` ao abrir). Login liberado
    quando `configuracao`, `acesso`, `referencia`, `catalogo` e `estoque` concluíram: a tela mostra uma barra por fluxo
    e Enter entra no caixa enquanto `pessoas`/`operacao` terminam em segundo plano. Interrompida, a abertura do app
    volta para a carga (identidade real sem os bloqueantes concluídos) e retoma do cursor de cada fluxo; com o login já
    liberado, o que falta continua em segundo plano. O snapshot NDJSON fica para depois (a API não o oferece).
39. **Login offline pelo PIN** (PDV 7.2; SYNC 4; `Acesso/AutenticadorOffline.cs`, `Acesso/VerificadorArgon2.cs`,
    `Servicos/Operadores.cs`). Regras na ordem 1 (login ou código), 7 (bloqueio antes de verificar), 2 (argon2id), 3
    (`ativo`, que já desce calculado com a demissão, D19), 4 (loja do terminal ou Master), 5 (`pdv.acesso.entrar`;
    negar do usuário vence o conceder do usuário ou do perfil) e 6 (totem). PIN nulo (sem a loja, modo perdido) ou
    hash fora dos limites → "Usuário ou senha inválidos" sem contar tentativa (o fora dos limites vai para `log_local`
    e para a auditoria `hash_fora_dos_limites`). Os motivos (`MotivoRecusa`, inclusive `sem_acesso_pdv`, `totem` e
    `hash_fora_dos_limites`) e as ações gravadas estão no catálogo da nuvem (`ACOES_AUDITORIA`, `MOTIVOS_FALHA_LOGIN`):
    a fixture `auditoria.registros.payload.json` é conferida pelo zod e pelo `ContratosTests`. Bloqueio: 5 erros seguidos dentro de 5 min → 5 min, persistido em
    `bloqueios_senha_local` (sobrevive a reinício), zerado no acerto. O libsodium recebe a string remontada na ordem
    canônica `m,t,p` (o node-argon2 escreve `m,p,t`); limites da SYNC 4.2 conferidos antes; uma verificação por vez.
    Compatibilidade provada pelos vetores que a API gerou (`packages/shared/testes/sync/argon2.vetores.json`), os mesmos
    do Vitest dela. O terminal de demonstração continua com os operadores simulados (só no build de demonstração); o
    real usa sempre o espelho. A tela diz "PIN (senha do PDV)" e o `login_negado` grava o motivo. Nome e código da loja
    no cabeçalho vêm do espelho `lojas` assim que ele desce. Ficam para depois: senha do ERP online, desbloqueio pelo
    supervisor (`pdv.usuario.desbloquear`) e o bloqueio do PIN do cliente (30 min).

40. **Ciclo online** (SYNC 5, 6.5, 7.5, 18, 21.1; PDV 30; `Cliente/ServicoSincronizacaoHttp.cs`). Um laço só em
    segundo plano, uma chamada por vez, sem transação do SQLite aberta durante a rede (18.4). Pull a cada `pull_s`
    (30 s) na ordem da 6.1, página seguinte na hora com `tem_mais`, página e cursor no mesmo commit (o
    `AplicadorPull` da carga) e o fluxo marcado com teto menor que o cursor esperando o suporte; heartbeat no intervalo
    que a nuvem manda (30 s; com comandos ou resoluções, o próximo sai em 1 s com os acks); push 500 ms depois de cada
    gravação no outbox e a cada `push_pendente_s` enquanto houver pendentes. Backoff de heartbeat/pull de 5 s a 5 min
    com jitter, nunca menos que o `Retry-After` (429/503), zerado no primeiro sucesso; o handshake refeito pelo laço
    tem o mesmo backoff, próprio (`_proximoHandshake`, também na espera do laço): um 503 `MANUTENCAO` ou um 403 no
    `/sync/estado` não gera mais um `GET` a cada volta do laço (15 s com o outbox vazio). A volta de offline e o
    Ctrl+Alt+S zeram esse backoff. Toda falha reagenda, também as
    que mudam o estado (401, 409): push parado e pull sem token ficam fora da espera do laço, que nunca gira sem pausa.
    401 `TOKEN_INVALIDO` com o laço rodando para push e pull e deixa só o heartbeat, com backoff; o primeiro 200 dele
    (401 passageiro de proxy ou da rotação) libera tudo de novo. Offline = 2 falhas de transporte seguidas ou 1 timeout
    de heartbeat; offline por mais de 1 h refaz o handshake no reencontro. Os intervalos de `OpcoesSincronizacao` são o padrão até o
    primeiro heartbeat (os testes os trocam). O laço liga no login do terminal real (e na tela de desativação) e
    substitui a "carga em segundo plano" de `pessoas`/`operacao` do B4 (o pull periódico conclui esses fluxos). Sem
    identidade real (demonstração), nada sobe nem desce. Tempo limite por rota (SYNC 2.1, `TemposLimiteSync`):
    heartbeat 10 s (é o "timeout de heartbeat" da 18.3), `/sync/estado` 10 s (o handshake antes do login desiste em
    segundos numa rede que aceita a conexão e não responde), pull 30 s, push 60 s, ativação 30 s; o `HttpClient` fica
    sem `Timeout` próprio e a conexão tem 5 s no handler.
41. **Handshake antes do login** (SYNC 5; `ShellViewModel`). Terminal real: `GET /sync/estado` depois do banco e
    antes da carga/login. `sequencias_locais.evento` abaixo de `ultima_recebida` → **regressão**: tela de bloqueio e
    push parado (a recuperação 22.1 é da 1C); abaixo do `ultima_sequencia_gerada` informado → **perda provável** só
    vai para o log e o heartbeat (o salto obrigatório da 22.1 é da 1C); `id_hardware_confere = false` → tela "Hardware
    alterado — aguardando aprovação no ERP" (Enter tenta de novo; o laço continua com heartbeat e pull, o push espera);
    `desativando` → grava e vai para a tela de desativação; 401 `TERMINAL_REVOGADO` (ou `revogado` já gravado, sem
    rede) → tela de terminal desativado; 401 `TOKEN_INVALIDO` e protocolo abaixo do mínimo → bloqueio "chame o
    suporte". 403 da empresa ou da loja (`EMPRESA_SUSPENSA`, `EMPRESA_CANCELADA`, `PDV_DESABILITADO`,
    `LOJA_INATIVA`; SYNC 2.5, MD 2.3) no handshake, no pull ou no heartbeat → estado `Suspenso` com o texto do código
    (`MensagensBloqueioNuvem`) na tela de bloqueio (abertura; Enter tenta de novo) ou na barra (no expediente), nunca
    "Sem conexão": a venda aberta termina e a próxima é recusada (`MensagemTerminalBloqueado`); o push continua (a
    nuvem só o recusa com a empresa cancelada), heartbeat, pull e handshake seguem com backoff e a primeira resposta
    200 de um deles libera. Efeito prático pequeno na 1B: pela D18 o terminal real já não finaliza venda, então o
    bloqueio só impede abrir uma venda nova para montar. **Sem conexão: o caixa abre com os dados locais** (regra de bloqueio definida no B5: só bloqueia o que a
    nuvem afirmou) e o handshake é refeito pelo laço no primeiro contato. Cada handshake reavalia os bloqueios do
    zero (nada fica herdado da publicação anterior): o Enter da tela de bloqueio libera de verdade quando a regressão
    foi recuperada, o token voltou a ser aceito ou o hardware foi aprovado. `versao_minima` fica em
    `estado_conexao.versao_minima_app` (a regra de prazo da 17.3 vem com a atualização do app).
42. **Push mínimo** (SYNC 7.2–7.5, 9.22; `Push/OutboxSync.cs`, `Push/EnvioPush.cs`). Na 1B só sobe
    `auditoria.registros`: lote de até 200 registros do `log_auditoria_local` a cada 5 min (ou já, na desativação),
    com o `evento_id` gravado nos registros no mesmo commit do evento. Sobem só as ações do catálogo da nuvem
    (`CatalogosNuvem`, conferido contra `packages/shared/src/enums.ts` pelo `CicloOnlineTests`); login e login negado
    viram também `logins` (`historico_logins`), com o `login_informado` gravado no `depois` pelo login e o motivo só
    quando é do catálogo. As ações do caixa fora do catálogo (desconto, item cancelado, venda recuperada) ficam locais:
    são detalhes da venda e sobem com os eventos dela na 1C. Envelope completo da 7.3 a partir de `eventos_saida`, que
    ganhou `usuario_id`, `contexto` (JSON: loja, caixa, número, `estoque_id` vigente do espelho, versões),
    `ocorrido_em_local`, `desvio_relogio_ms` e `relogio_confiavel` (migração `EnvelopeEventos`; evento antigo sem
    contexto usa o da identidade). Lote de até 50 eventos, sempre prefixo contínuo da frente (evento em backoff segura
    a fila); o reenvio repete **o mesmo lote**: mesmos eventos, mesmo `lote_id` e `X-Requisicao-Id`, mesmo corpo
    (`enviado_em` gravado, `eventos_pendentes_total` omitido). Máquina de status da 7.2: `aplicado`/`duplicado` →
    `confirmado`; `rejeitado`/`retido`/`descartado` → `rejeitado` (não reenvia); `nao_processado` → `pendente` fora do
    lote; `erro_temporario`, `fora_de_ordem` (como no diagrama da 7.2; a tabela diz `pendente`, mas o `fora_de_ordem`
    repetido de uma lacuna local ou da nuvem restaurada, 22.5, viraria reenvio sem fim), status desconhecido e falha de
    rede → `erro_temporario` com backoff de 5 s a 10 min (`Retry-After` nunca encurtado); 409 de hardware e 401
    devolvem o lote intacto; 409 `REGRESSAO_DETECTADA` grava os resultados parciais e para o push. Lote em que nenhum
    evento saiu da fila não é repetido na hora. Na abertura, `enviando` volta a `pendente` mantendo o lote. Cada
    caminho tem teste no `CicloOnlineTests` contra a `ApiFalsa`, que segue o `push.ts` (sequência maior = `fora_de_ordem`
    e para o lote; menor com evento novo = 409 `REGRESSAO_DETECTADA` com `detalhes.resultados`).
43. **Comandos** (SYNC 21.1; `Ciclo/ProcessadorComandos.cs`). Dedupe por `comando_id` em `comandos_recebidos`
    (gravado antes de executar; a repetição devolve o resultado gravado) e ack no heartbeat seguinte, em fatias do
    máximo do `heartbeatSchema` (100 `comandos_resultado`, 500 `eventos_resolvidos_ack`): o resto vai no heartbeat
    seguinte, 1 s depois, e o comando entregue de novo com o ack ainda na fila não duplica. Heartbeat recusado como
    inválido (400/422) descarta os acks pendentes em vez de repeti-los para sempre: a nuvem entrega de novo o que ficou
    sem ack e o dedupe refaz o mesmo ack, sem executar de novo. `revogar` grava
    `desativando`; `ressincronizar`/`ressincronizar_fluxo` zeram o cursor (de todos ou do fluxo) e o pull periódico
    baixa de novo com o caixa funcionando (desde a 0.17.0 o comando só marca o fluxo, e a ressincronização em sombra
    da 6.11 baixa num banco à parte e troca o espelho, tirando o que não voltou: decisão 149); `mensagem` aparece no topo da janela até o operador fechar; `enviar_logs`, `atualizar_app` e
    `reservar_faixa` respondem `falhou` "não suportado". `eventos_resolvidos` do heartbeat passam `aplicado` a
    `confirmado` e guardam o resultado do descarte, com ack.
44. **Desativação e revogação no PDV** (SYNC 3.8). `desativando` (heartbeat, handshake ou `revogar`) é gravado em
    `identidade_terminal.status` (só avança: `RepositorioTerminal.AvancarStatusAsync`) e, a partir desse commit,
    `ReservarNumeroVendaAsync` recusa na mesma transação da reserva. Com o caixa livre (no login ou sem venda aberta) a
    tela vira "Terminal em desativação — enviando pendências (N)"; com venda aberta, a barra avisa e a troca vem quando
    ela fechar, e o heartbeat só leva `desativando_confirmado` sem venda aberta (o cancelamento dela ainda grava a
    auditoria `cancelar`, que precisa subir antes). O lote de auditoria é forçado, o push esvazia o outbox e o
    heartbeat leva `desativando_confirmado` com os números finais (eventos `rejeitado` não seguram: a nuvem já os tem,
    D20). A lacuna aceita da 1B (o que fosse gravado entre montar esse heartbeat e receber o `revogado` ficava só no
    banco local) foi fechada na 1C pela D22 (decisão 51). `revogado` (resposta do heartbeat ou
    401 `TERMINAL_REVOGADO` em qualquer chamada, também num pull da carga inicial, antes do login) é gravado, o laço para e a tela mostra "Terminal desativado pelo ERP"
    com o diagnóstico (terminal, pendências, pasta de dados); o banco local nunca é apagado e a reabertura vai direto
    para essa tela, sem rede. Na carga inicial o 401 não oferece "Enter tenta de novo": `TERMINAL_REVOGADO` vai para
    a tela de desativado e `TOKEN_INVALIDO` para o bloqueio "chame o suporte" do handshake (sem gravar nada; Enter
    refaz o handshake e, aceito o token, volta para a carga). Hardware alterado no meio do expediente para o push e recusa nova venda
    (`MensagemTerminalBloqueado`) até o heartbeat voltar `ativo` ou `desativando` (a API só manda os dois com o
    hardware conferido): aprovado durante a desativação, o push volta e a tela de bloqueio vira a de desativação.
45. **Relógio mínimo** (SYNC 12.2–12.3; `Relogio/RelogioSync.cs`). Toda resposta com `X-Agora-Servidor` vira amostra
    (`servidor − (envio + ida_e_volta/2)`, ida e volta medida no relógio monotônico, descartada acima de 3 s); o desvio
    é a mediana das 5 últimas e fica em `estado_conexao` com o par da amostra (UTC local e boot), regravado quando muda
    100 ms ou a cada minuto. Na abertura vale o desvio persistido; de outro boot ele é usado com `relogio_confiavel =
    false` até a primeira amostra (NTP do SO, SEFAZ e NTP direto ficam para o fiscal). O `ocorrido_em` do envelope é
    `agora_local + desvio` com a monotonicidade limitada a 2 min (12.3; acima disso, hora corrigida pura e aviso no
    log), `ocorrido_em_local` é a hora do SO; o heartbeat leva `hora_local`, o desvio e `relogio_confiavel`. O
    `IRelogio` do app continua sendo o do SO (os registros locais e o `ocorrido_em` de cada registro de auditoria levam
    a hora do SO). Na 1C (decisão 51) os fatos do caixa passaram à hora corrigida (`RelogioCorrigido`) e todo evento
    entra pelo `GravadorOutbox`.
46. **Indicador da barra** (PDV 30.2; `IndicadorSync`). Login e venda mostram, nesta ordem de prioridade: terminal
    desativado, hardware alterado, em desativação (N), erro de sync (regressão/token), bloqueio da nuvem (empresa
    suspensa ou cancelada, PDV desabilitado, loja inativa: o motivo, com o texto completo na dica), demonstração (sem nuvem),
    "Offline há N min", "Erro de sync" (eventos em quarentena), "Sincronizando", "Cadastros de N dias atrás" (pull com
    sucesso há mais de 24 h) e "Online"; verde/âmbar/vermelho sempre com ícone e texto, recalculado a cada segundo. O
    último erro do sync fica na dica. Ctrl+Alt+S "Sincronizar agora" na venda e na desativação. O status detalhado
    (F11 › S) fica para depois.
47. **E2E PDV ↔ API** (`tests/GenesisPDV.E2E.Tests`, job `e2e-sync`). O roteiro do B5 com o PDV de verdade sem tela
    e a API local: código gerado pela rota do ERP e ativação pelo assistente, carga dos 7 fluxos, login pelo PIN
    definido na rota do ERP, preço alterado por `PUT /api/produtos/:id` (a API não tem `PATCH`; a tela manda o detalhe
    com o preço novo) chegando ao caixa em até 60 s pelo pull de 30 s, heartbeat com o `cursor_pull` do catálogo igual
    ao teto, revogação aceitando pendências até a confirmação (com a auditoria do login na nuvem) e um segundo terminal
    no mesmo caixa — sem o salto de +1000, porque a desativação foi confirmada — revogado imediatamente até a tela de
    desativado. Na revogação aceitando pendências a venda fica aberta: a tela continua na venda até ela ser cancelada,
    passa pela de desativação e só então a nuvem confirma (com a auditoria do `cancelar`). Só polling com tempo limite;
    intervalos de produção. O projeto tem um teste que roda sempre (`EstadoE2ETests`): ele lê o exemplo versionado
    `apps/api/test/e2e-pdv/estado.exemplo.json`, contra o qual o `servidor.ts` confere o estado que grava, e evita que o
    `dotnet test` da solução saia com o código 8 (nenhum teste executado). No `rodar.sh` o roteiro é exigido (ver
    "Compilar e testar"). Os passos pelo teclado comuns aos roteiros ficam em `RoteiroE2E` (C13, decisão 57).

### Fase 1C – vendas e caixa (PDV)

48. **Venda local alinhada às tabelas da nuvem** (bloco C3 da 1C; MD 3.11.2–3.11.4, 4.1; crítica da 1C, item 8). A
    migração `0012_vendas_caixa` da API criou `vendas`, `itens_venda`, `pagamentos_venda`, `parcelas_venda` e as de
    caixa no Drizzle, e o `Esquema.g.cs` passou a descrever as 12 tabelas de movimento (`TABELAS_MOVIMENTO_PDV`). O
    modelo EF já tinha as colunas do MD; faltava `vendas.relogio_confiavel` (decisão técnica T5: `false` quando a
    venda foi finalizada sem hora confiável; preenchida pelo `GravadorOutbox` do C9 com o `relogio_confiavel` do
    envelope, decisão 51). A migração EF `VendasAlinhadasNuvem` acrescenta a coluna (as linhas da 1B ficam `true`) e os
    CHECKs da nuvem que faltavam: `ck_vendas_canal`, `ck_vendas_status_fiscal`, `ck_vendas_cancelamento_origem`,
    `ck_vendas_cpf_cnpj_nota` (a regra `~ '^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$'` reescrita com `GLOB`, que o SQLite
    não tem expressão regular), `ck_pagamentos_venda_tipo_integracao` e `ck_pagamentos_venda_uf_pagamento`. Como
    CHECK novo no SQLite só entra recriando a tabela, o EF recria `vendas` e `pagamentos_venda` (com o backup
    automático antes da migração; o `MigracaoVendasTests` confere que a venda gravada antes, com item e pagamento,
    sobrevive e que o que a nuvem recusa passa a ser recusado aqui). Novo teste no `EsquemaNuvemTests`: toda tabela
    de movimento mapeada no PDV tem todos os CHECKs da nuvem, com o mesmo nome **e a mesma expressão** (espaços
    normalizados), para que o que viraria `PAYLOAD_INVALIDO` na nuvem seja recusado antes de virar evento: uma
    enumeração estreitada na nuvem (`CANAIS_VENDA`, `STATUS_FISCAL_VENDA`) regenera o `Esquema.g.cs` e quebra o teste
    até o PDV acompanhar. Só os CHECKs reescritos para o SQLite (`ChecksReescritosParaSqlite`, hoje apenas
    `ck_vendas_cpf_cnpj_nota`) são conferidos só pelo nome. O `Esquema.g.cs` marca as colunas geradas da nuvem
    (`ColunaEsquema.Gerada`, a `diferenca` dos fechamentos), e o teste `Colunas_geradas_da_nuvem_sao_calculadas_no_pdv`
    exige que, quando a tabela entrar no modelo (C9), a coluna seja `HasComputedColumnSql` aqui também. As tabelas de caixa (`sessoes_caixa`, `movimentos_caixa`, `fechamentos_caixa`,
    `fechamentos_caixa_formas`) e `movimentos_vasilhame` entraram no modelo do PDV no C9 (decisão 51), com a
    `diferenca` calculada.

49. **Payload de venda no contrato** (bloco C4 da 1C; sincronizacao.md 9.1, 9.7, 9.9; decisões técnicas T17 e T18;
    dono, O6). A `FabricaEventos` gera cada linha com **todas** as chaves do contrato zod
    (`packages/shared/src/sync/eventos.ts`): entraram as chaves de topo `itens_venda_complementos`, `transacoes_tef`,
    `cobrancas_pix` (vazias até o PIX estático do C11a), `liberacoes`, `nfe_solicitada` e `nfe_pendente_erp`
    (`false` até a 1D); nos itens, lote, comanda, orçamento, vendedor e o bloco fiscal (`cfop`, `ncm`,
    `fiscal_snapshot`, `v_ibs`, `v_cbs`, `v_is`, `v_fcp`, `v_icms_st_ret`, `v_fcp_st_ret`), nulos até cada um ter dado;
    nos pagamentos, cliente da forma, grupo card/detPag, TEF, PIX, vale e `autorizado_por_id`, nulos até as formas do
    C11a. O `ContratosEventosTests` reconstitui a venda da fixture (ids e horários da sincronizacao.md 9.1) e exige o
    payload **igual** a `venda.finalizada.payload.json` e `venda.cancelada.em_andamento.payload.json`, com o mesmo
    `payload_sha256`; o Vitest passa as mesmas fixtures pelo zod. Uma venda montada pelas operações do caixa (atacado,
    combo, casco, desconto liberado) tem de gerar as mesmas chaves em cada linha. As fixtures de caixa e vasilhame
    passaram a ser geradas pelo PDV no C9 (decisão 51); as do alerta e da forma A do cancelamento, no C11a e no C11b;
    até lá o lado C# confere delas só o `payload_sha256` do JCS contra `eventos.conferencias.json`, o mesmo que o Vitest calcula com o
    `jcs` do TS (uma diferença de serialização entre as linguagens quebra um dos lados). O mesmo arquivo traz as bordas
    do motivo (14/15 e 255/256 caracteres, com e sem espaços nas pontas), que `Venda.Cancelar` e o zod rodam igual, e
    as ações de liberação, comparadas com as constantes de `AcaoLiberacao`.
    - **Liberações**: `Liberacao` (Core) ganhou `ConcedidaEm` (o instante do PIN, obrigatório). Desconto de item, de
      combo ou no total que **passou pelo limite do supervisor** (`ResultadoDesconto.PorLiberacao`) registra uma
      `LiberacaoVenda` (`desconto_item`/`desconto_total`, item, % pedido, supervisor, motivo sem os espaços das pontas,
      de 1 a 255 caracteres) e preenche o `autorizado_por_id` do item; dentro do limite do próprio operador a
      `Liberacao` informada é ignorada, sem exigir o motivo (o diálogo do C10a pode montá-la antes de saber se precisa,
      e um `motivo: ""` no payload seria `PAYLOAD_INVALIDO`). A linha é o último passo da operação atômica (depois do
      `Recalcular`; o `Reverter` também a desfaz, decisão 17) e fica se o desconto for removido depois. A tabela só local `liberacoes_venda`
      (migração EF `LiberacoesVenda`) guarda as linhas no mesmo commit da venda, para a venda em andamento voltar com
      elas depois de uma queda; não é apagada no encerramento (o fechamento do C10a conta o `qtd_liberacoes` por ela).
      As outras ações com supervisor (preço manual, limite de valor, PIX manual) entram com o diálogo de cada uma.
    - **Motivo do cancelamento**: `Venda.Cancelar` exige de 15 a 255 caracteres (`Venda.MotivoCancelamentoMinimo`;
      O6, roadmap D23), contados sem os espaços das pontas, como o zod da nuvem; fora disso o `venda.cancelada` seria
      `PAYLOAD_INVALIDO`. O motivo fixo da tela de hoje ("Cancelada pelo operador no caixa") já cabe; o diálogo com
      texto livre entra no C11b.
50. **Formas de pagamento da loja** (bloco C8b da 1C; dono, O9a/D25 e O23; MD 3.10.1; README da API › decisão 136). O
    espelho `formas_pagamento` perdeu `loja_id` e ganhou `exige_supervisor`; entrou o espelho
    `formas_pagamento_lojas` (`FormaPagamentoLojaRegistro`, fluxo `configuracao`), em que a linha de `loja_id` nulo
    vale para todas as lojas (migração EF `FormasPagamentoLojas`). Descem só os vínculos de "todas" e da loja do
    terminal, vivos ou excluídos, e só as formas que já valeram nesta loja. A forma que o caixa oferece é a de
    `CatalogoLocal.FormasPagamentoAsync`: não excluída, ativa, de uso no PDV e com vínculo vivo, na ordem dos botões. A
    exclusão do vínculo que desce (loja tirada da forma no ERP, ou "todas" trocada por lojas escolhidas) tira a forma
    daqui sem apagar a linha, que as vendas antigas citam (não há purga, ao contrário das pessoas). O aplicador do pull
    grava a tabela nova pelo `Esquema.g.cs`, sem código próprio. A tela de pagamento continua com a forma Dinheiro fixa
    da demonstração (`ServicoVenda.Dinheiro`, que ganhou o vínculo de "todas" no catálogo de demonstração): ler daqui,
    com "dá troco" (`permite_troco`, só sem integração e fora de cartão/PIX, O23) e "exige supervisor" (somado à
    `pdv.pix_manual_exige_supervisor`), é do C11a; o fechamento por forma, do C10a.
    **Espelho novo num fluxo existente (SYNC 17.4.2)**: o PDV anterior, puxando de uma API já com a 0014, descarta
    `formas_pagamento_lojas` e `exige_supervisor` (tabela e coluna desconhecidas não travam o cursor) e avança o cursor
    de `configuracao` além delas. Por isso a migração EF volta esse cursor a 0 e a `versao` local das formas também
    (sem a segunda, a mesma versão da nuvem, agora com o `exige_supervisor` real, seria ignorada pelo `excluded.versao
    > versao`): o ciclo baixa o fluxo de novo, por upsert, com o caixa funcionando, como o comando
    `ressincronizar_fluxo`. Não usa `ressincronizar = 1`, que é a marca do teto menor que o cursor (a nuvem restaurada):
    até a 0.16.0 queria dizer "esperar o suporte" e fazia o pull pular o fluxo; desde a 0.16.1 é atendida no ciclo e
    zera a `versao` local do fluxo inteiro, fora o criado aqui e o pendente (decisão 142), mais do que uma migração
    precisa. Regra para as próximas migrações: espelho novo num fluxo que já existe, ou
    coluna nova cujo valor o caixa precisa, volta o cursor do fluxo (e, na coluna, a versão das linhas da tabela).
    Implantação: API primeiro (o app novo se acerta no primeiro pull); na ordem contrária, o caixa fica sem forma até
    a 0014 rodar na API (os vínculos nascem então com versão acima do cursor e descem). Testes:
    `MigracaoFormasPagamentoLojasTests` (cursor e versão voltam a 0; os outros fluxos e a carga inicial ficam) e
    `AplicadorPullTests` (o PDV anterior descarta vínculo e coluna e avança o cursor; depois da migração a mesma
    página grava os dois e a forma aparece com supervisor).

51. **Caixa no banco local, gravador único do outbox e o que a nuvem aceita** (bloco C9 da 1C; MD 3.12, 4.3, 4.4.4,
    4.4.5; sincronizacao.md 3.8, 7.1, 7.3, 8.5, 9.3–9.6, 9.26, 12.3, 17.5; decisões técnicas T13 e T5; dono, D7 e D22).
    - **Tabelas de caixa** (`Entidades/TabelasCaixa.cs`, migração EF `TabelasCaixa`): `sessoes_caixa`,
      `movimentos_caixa`, `fechamentos_caixa`, `fechamentos_caixa_formas` e `movimentos_vasilhame` com todas as colunas
      e os CHECKs da nuvem (o `EsquemaNuvemTests` passou a compará-las), a `diferenca` calculada pelo SQLite
      (`HasComputedColumnSql(..., stored: true)`, como a coluna gerada da nuvem), uma sessão aberta por terminal
      (`uq_sessoes_caixa_aberta`, o índice parcial da nuvem) e FKs só entre elas. O CHECK de booleano da convenção ganha
      o sufixo `_bool` quando o nome curto já é de um CHECK da nuvem (`ck_movimentos_caixa_cancelado`).
      `RepositorioCaixa` grava cada fato (abrir, reforço/sangria, cancelar movimento, fechar, devolução avulsa) com o
      evento num commit; recusa abrir em desativação (fechar continua, SYNC 3.8), com outra sessão aberta ou fora da
      sessão aberta. As regras de tela (fundo, fechamento cego, supervisor) são do C10a.
    - **Fábricas** (`Eventos/FabricaEventosCaixa.cs`): os cinco `caixa.*` e o `vasilhame.movimentado` a partir das linhas
      locais, com as chaves do contrato zod; o `ContratosEventosTests` exige o payload **igual** a cada
      `caixa.*.payload.json` e `vasilhame.movimentado.payload.json` (o mesmo `payload_sha256`). Cada evento declara o
      operador (`usuario_id`), a sessão e as dependências da 8.5: o movimento, a sangria, o fechamento, a devolução e a
      venda dependem da sessão; o `caixa.aberto` da troca de turno, da sessão anterior; o cancelamento, do movimento.
      O que a nuvem recusaria (sangria sem quem retira, cancelamento sem motivo, troca de turno com sangria, abertura
      diferente do fundo de troco, cancelamento de movimento que não é sangria nem reforço) nem vira evento.
    - **`GravadorOutbox`** (`Data/Outbox`): único caminho para `eventos_saida` — venda (`RepositorioVendas`), caixa e o
      lote de auditoria (`OutboxSync`). Na transação do fato: sequência `evento`; hora do envelope = a do payload (os
      fatos do caixa usam o `RelogioCorrigido`, `agora_local + desvio`) com a monotonicidade de 2 min e
      `relogio_regrediu` quando não aplicada (colunas novas `eventos_saida.relogio_regrediu` e `dependencias`);
      `ocorrido_em_local`, desvio e `relogio_confiavel` (que a venda repete em `vendas.relogio_confiavel`, T5);
      `usuario_id`; `contexto` com a sessão e o `estoque_id` do espelho `lojas`. O envelope (`OutboxSync.Envelope`)
      lê as dependências gravadas. A hora do SO continua nos registros locais (logs, bloqueio de senha, backoff).
    - **T13** (o que a nuvem aceita): o handshake grava o `versoes_schema` em `estado_conexao.versoes_schema_nuvem`
      (vale offline) e o gravador recusa o tipo e a versão não anunciados com `RegraNegocioException` (nada do fato fica
      gravado): uma API sem o handler do `caixa.aberto` não recebe caixa, em vez de `SCHEMA_DESCONHECIDO` parar o lote
      (o motivo da D18). `auditoria.registros` e `terminal.configuracao_alterada` (da 1B) não dependem do anúncio; o
      terminal de demonstração, também não. A tela pergunta antes (`RepositorioCaixa.TipoAceitoAsync`). **Sem nenhum
      handshake desde a migração `TabelasCaixa`** (coluna nula: o terminal da 1B atualizado que reabre sem internet),
      todo tipo vale como aceito — **padrão até a confirmação do dono**: a implantação é sempre API primeiro (quando o
      PDV da 1C chega, a API já aplica `caixa.*` e `venda.*`) e o caixa nunca trava por falta de internet (O18). Se a
      API ainda não tiver o tipo, o evento fica pendente com `SCHEMA_DESCONHECIDO` (transitório) até ela ser
      atualizada; depois do primeiro handshake vale o anúncio. A alternativa recusada seria bloquear o caixa até o
      primeiro handshake (passo de implantação "abrir o PDV online uma vez depois de atualizar"). Testes:
      `GravadorOutboxTests` (envelope da fixture pelo push, dependência da sessão, abertura recusada sem anúncio e aceita
      depois do handshake com a API nova, abertura offline sem handshake nenhum, monotonicidade e regressão,
      `relogio_confiavel` da venda).
    - **`RepositorioCaixa`** repete as regras da nuvem que, recusadas lá, seriam permanentes: a abertura leva o
      movimento `abertura` no valor do `fundo_troco` (fundo 0,00 sem movimento; refinamento do
      `payloadCaixaAbertoSchema`, senão `PAYLOAD_INVALIDO` e a sessão inteira retida) e só sangria e reforço se cancelam
      (`TipoMovimentoCaixa.Cancelaveis`, a mesma lista do `MOVIMENTOS_CAIXA_CANCELAVEIS` do contrato, que o handler da
      nuvem usa e o `ContratosEventosTests` confere pela `eventos.conferencias.json`; senão `TRANSICAO_INVALIDA` e a
      gaveta estimada sem o fundo). A `FabricaEventosCaixa` recusa o mesmo. Testes: `RepositorioCaixaTests` (abertura
      fora do fundo, cancelamento de abertura/estorno/devolução e depois do fechamento recusados sem gravar nada,
      devolução avulsa de cascos gravando linha, evento e sequência num commit só na sessão aberta, CHECKs e FK de
      `movimentos_vasilhame` numa gravação real).
    - **`SessaoTerminal.Contexto()`**: sessão aberta (`CarregarSessaoCaixaAsync`, relida ao entrar na venda), fuso da
      loja (espelho `lojas`, depois `empresa`, depois Brasília) e a hora de corte do dia operacional
      (`geral.dia_operacional_hora_corte`, loja sobre empresa). **D7 (dono)**: corte às 05:00 na empresa, ajustável
      por loja; o padrão do catálogo (`packages/shared/src/configuracoes.ts`) passou de `00:00` para `05:00` e o PDV
      repete o mesmo padrão sem a chave no espelho (conferido pelo `CicloOnlineTests`). Teste: `SessaoTerminalTests`.
    - **D22 (dono)**: entre montar o heartbeat com `desativando_confirmado` e receber o `revogado`, nada que suba é
      gravado. A contagem do heartbeat roda numa transação `IMMEDIATE` (a gravação em voo comita antes e entra nos
      números finais) que marca `estado_conexao.confirmando_desativacao_em`; os gatilhos `BEFORE INSERT` de
      `eventos_saida` e `log_auditoria_local` (migração EF `TravaDesativacao`, separada da `TabelasCaixa` porque o EF
      recria as tabelas no fim da migração e o gatilho se perderia) recusam com `RAISE(ABORT)`, que o `PdvDbContext`
      traduz em `RegraNegocioException` com `TravaDesativacao.Mensagem`. Sem resposta, ou com status diferente de
      `revogado`, o ciclo limpa a marca e o heartbeat seguinte reconta; com `revogado`, ela fica. A marca que sobrou de
      um processo que caiu no meio é limpa no handshake e no início do laço (um semáforo impede que a limpeza cruze com
      a marcação). O ciclo publica `SituacaoSincronizacao.ConfirmandoDesativacao`: o logout e o Ctrl+Alt+C, que chegam
      com as telas do C10a, usam o sinal para avisar antes (o banco já os recusa). **Regra para as próximas
      migrações**: recriar `eventos_saida` ou `log_auditoria_local` (CHECK novo no SQLite) apaga o gatilho; recrie-o
      numa migração seguinte (o `MigracaoTabelasCaixaTests` confere no banco com todas as migrações). O caso inverso
      quebra a migração: recriar `estado_conexao` (a tabela do `WHEN` dos gatilhos) aborta no `RENAME` do EF ("no such
      table: main.estado_conexao", o SQLite revalida os gatilhos com `legacy_alter_table` desligado); essa migração
      começa com o `DROP TRIGGER` dos dois gatilhos (operação `Sql`) e a seguinte os recria. Testes: `CicloOnlineTests`
      (trava em voo recusa o logout, pelo gatilho de `log_auditoria_local`, e o fechamento do caixa aberto antes da
      desativação, que é permitido em desativação e por isso só o gatilho de `eventos_saida` recusa, pelo caminho
      repositório → `GravadorOutbox`, com `TravaDesativacao.Mensagem` e a sessão ainda aberta; sem resposta destrava e
      o logout entra na confirmação seguinte; revogado mantém; sobra limpa no handshake) e `MigracaoTabelasCaixaTests`
      (o SQL cru também é recusado; a recriação de `estado_conexao` como o EF faz quebra com os gatilhos e passa com o
      `DROP TRIGGER` antes).
    - Ficou para os próximos blocos: o fim da D18 com a venda real (C11a). As telas de abertura, fechamento cego e
      troca de turno, as permissões e a liberação por supervisor chegaram no C10a (decisão 52); F11, sangria, reforço,
      limite de gaveta e o heartbeat com sessão e gaveta, no C10b (decisão 53). O `vendas.sessao_caixa_id` não ganhou FK local (recriaria `vendas`) e o
      `RepositorioVendas` não confere a sessão: ela vem do `SessaoTerminal` (`CarregarSessaoCaixaAsync`) e é conferida
      pela nuvem; a conferência local (sessão aberta deste terminal no `EncerrarAsync`) entra com o C11a, junto com a
      abertura da venda exigindo a sessão (o C10a já atualiza o `SessaoTerminal` na abertura e no fechamento).

52. **Abertura, fechamento cego, troca de turno, permissões e liberação por supervisor** (bloco C10a da 1C; PDV 7.2,
    8.1–8.3, 21.2–21.4, 21.7, 31; dono, O3/D12; padrões O4 e O1b, roadmap D31).
    - **Fluxo do login** (`ShellViewModel.AposLoginAsync`, `ServicoCaixa.AposLoginAsync`): sessão do mesmo operador →
      venda; de outro operador → "O caixa está aberto por FULANO desde 08:02 — [1] troca de turno [2] operar no caixa
      dele [Esc] sair"; sem sessão → **abertura** (`AberturaCaixaViewModel`). Com `pdv.solicita_abertura_caixa`
      desligada o login abre a sessão sozinho (`abertura_automatica`, fundo herdado ou 0,00, sem pedir a permissão nem
      abrir a gaveta). A abertura automática recusada (desativação, tipo não anunciado) volta ao login com a mensagem.
      **Sessão nova bloqueada** (8.1): com `geral.ativa = false` (modo implantação, "Empresa em implantação") ou com
      `lojas.usa_pdv = false` no espelho da loja (sem a linha, não bloqueia), o login sem sessão fica no login com a
      mensagem e a tela de abertura relê as regras no Enter (`ServicoCaixa.GarantirAberturaPermitida`); a sessão já
      aberta segue até o fechamento.
    - **Abertura** (8.2; **O4, padrão até a confirmação do dono**: abertura obrigatória com o fundo contado): o campo
      começa vazio (Enter sem valor é recusado), salvo o valor deixado pela troca de turno (`RepositorioCaixa
      .TurnoHerdadoAsync`: o último fechamento deste terminal, se não zerou e nenhuma sessão nasceu dele). Contar outro
      valor pede um segundo Enter ("o valor contado difere do deixado pelo turno anterior") e grava
      `diferenca_recebimento`; a sessão nova leva `sessao_anterior_id` e `valor_recebido_anterior` e o `caixa.aberto`
      depende da anterior. **F2 Contar cédulas** (`ContagemCedulas`, 200 a 0,05) soma e preenche o fundo; o
      detalhamento vai no `contagem_cedulas` do evento (a nuvem guarda na auditoria `caixa_contagem_cedulas`). A
      observação vai no movimento `abertura` (com fundo 0,00 não há movimento, e ela não fica). Depois do commit:
      comprovante (com `pdv.imprime_sangria_automaticamente`) e gaveta. Esc sai (volta ao login).
    - **Sessão antiga** (8.1; **O1b, padrão até a confirmação do dono**: continua vendendo): faixa amarela "Caixa aberto
      desde 28/10 08:02 — faça o fechamento" depois de `pdv.horas_alerta_sessao` (24 h) ou de dia operacional anterior;
      com `pdv.bloqueia_sessao_dia_anterior` a de dia anterior recusa a venda nova (`ServicoVenda`, a em andamento
      termina) até fechar e abrir de novo (`RegrasSessaoCaixa.Avaliar`).
    - **Fechamento** (F11 › 3; 21.2; `FechamentoCaixaViewModel`): só com o caixa livre. A venda em andamento, em
      pagamento ou suspensa da sessão é conferida **no banco antes da contagem** (`PrepararFechamentoAsync` →
      `RepositorioCaixa.VendaPendenteAsync`, de qualquer operador: a que ficou de uma queda de energia também conta), com
      a D22; o commit repete a guarda. Se a gravação ainda recusar (a venda que apareceu depois, a D22 que começou
      durante a contagem, o tipo não anunciado), a máquina **não** fica confirmada: `FechamentoCego.Confirmar` só monta o
      fechamento e a tela chama `MarcarConfirmado` depois do commit, então o Enter seguinte tenta de novo sem recontar; na
      conferência, o Esc passa a sair depois de uma recusa (antes dela continua preso, o operador já viu o calculado), e o
      F4 só reconta com a máquina na conferência. Fora da contagem os valores ficam **só leitura** (o Enter da
      conferência grava o que foi contado). A forma **Dinheiro** sai das oferecidas na loja, dos pagamentos da sessão ou,
      sem elas, de qualquer forma do tipo dinheiro do espelho, mesmo inativa, excluída ou desvinculada no meio do turno (a
      nuvem tem a linha); sem nenhuma, a mensagem aponta o cadastro. A apuração (`ApuracaoCaixa`, Core) segue a 20.4/21.2
      só com os fatos da sessão: Dinheiro = gaveta (fundo + dinheiro − troco de outra forma + reforço − sangria −
      `sangria_fechamento` − `estorno_venda` em dinheiro − `devolucao_troca`); as outras formas = pagamentos aprovados
      das vendas **finalizadas na sessão** (mesmo canceladas depois) − o `estorno_venda` da forma (D24). Linhas:
      **Dinheiro sempre primeiro** (todas as formas do tipo dinheiro são a mesma gaveta), as formas oferecidas na loja
      (contagem por forma da O3, pega o pagamento lançado na forma errada) e as que tiveram movimento; vazio = 0,00.
      **D12/O3 (dono)**: `FechamentoCego` com `RegrasFechamento.PadraoDono` — ninguém vê o esperado no PDV (nem com
      `pdv.caixa.ver_calculado_fechamento`), sem conferência nem recontagem, o relatório só com o contado; a
      justificativa é **opcional e sempre oferecida** (pedi-la só com diferença revelaria que a contagem não bateu) e a
      diferença não bloqueia. **Chave nova `pdv.fechamento_mostra_conferencia`** (catálogo do shared, padrão `false`;
      `pdv.permite_recontagem` passou a `false`, como pediu o dono): ligada, volta o fluxo da especificação
      (conferência, justificativa acima de `pdv.tolerancia_diferenca_caixa`, F4 reconta uma vez com
      `valor_primeira_contagem`). F5 alterna o zera caixa; F3 conta as cédulas do dinheiro. A confirmação grava num
      commit fechamento, formas, `sangria_fechamento` (só ao zerar e com dinheiro contado, quem retira = o operador),
      sessão `fechada`, `caixa.fechado` (resumo com as chaves da SYNC 9.6 e `ultima_sequencia_evento` = a sequência do
      último evento gravado antes dele) e o `logout`; depois o relatório (21.4) e a gaveta; Enter volta ao login (o
      próximo operador entra por ele). O dia operacional do fechamento é o do `ocorrido_em` (MD 3.12.3).
    - **Troca de turno pelo próximo operador** (opção 1 do diálogo): ele fecha a sessão do anterior às cegas com o zera
      fixo em "não" (`usuario_anterior_id` = quem abriu; o próximo vira o `usuario_subsequente_id` quando a nuvem aplica
      o `caixa.aberto` dele), sem o `logout`, e segue para a própria abertura com o valor herdado. O `usuario_id` do
      envelope do `caixa.fechado` é **quem contou e confirmou** (SYNC 7.3, "quem executou"), e a auditoria da nuvem do
      fechamento fica com ele (`depois.usuario_anterior_id` = o dono da sessão). Venda pendente da sessão do anterior
      recusa antes da contagem com a mensagem própria ("escolha [2] Operar no caixa de FULANO para finalizá-la…"). A
      abertura automática recusada depois da troca (chave desligada) volta ao login com a mensagem, como no login.
      **Operar no caixa de
      outro** (opção 2) exige `pdv.caixa.operar_de_outro` ou a liberação; fica na auditoria local
      `caixa_operar_de_outro` (e na `liberacao`, que sobe).
    - **Permissões** (31.1): o login carrega as `pdv.*` efetivas (`AutenticadorOffline.PermissoesPdvAsync`: perfil ∪
      concedidas do usuário − negadas do usuário; Master tem todas) em `Operador.Permissoes`; os operadores de
      demonstração usam o perfil padrão "Operador de caixa" (`PermissoesPdv.PerfilOperador`, conferido contra
      `PDV_OPERADOR` do shared pelo `CicloOnlineTests`) e o CARLOS é Master. O caixa confere `pdv.caixa.abrir`,
      `pdv.caixa.fechar`, `pdv.caixa.operar_de_outro`, `pdv.caixa.ver_calculado_fechamento` (sem liberação) e o desconto.
    - **Liberação por supervisor** (31.3; `PedidoLiberacaoViewModel`, `AutenticadorOffline.LiberarAsync`): login ou
      código, PIN e motivo (1 a 255) de quem tem `pdv.supervisor` e a permissão da ação, ativo e da loja, nunca o próprio
      operador; só pelo PIN, offline, e o PIN errado conta no mesmo bloqueio local do login. Três recusas fecham o
      pedido. A liberação vale só para aquela ação: abertura e fechamento a gravam na auditoria `liberacao` do mesmo
      commit (com `autorizado_por_id` e o motivo); no desconto acima do limite (12.3), também o limite do supervisor
      precisa cobrir o pedido, a linha entra em `liberacoes` da venda (decisão 49) e o mesmo commit grava a auditoria
      `liberacao` no formato da fixture da SYNC 9.22 (`itens_venda`/`vendas`, `PDV › Desconto`, o valor no `depois`),
      que sobe no lote mesmo com a D18 segurando a venda. O **motivo sobe em `depois.motivo`** (`OutboxSync`, junto do
      que o `depois` já tiver): a auditoria da nuvem não tem coluna de motivo. As permissões efetivas são calculadas uma
      vez no login (`PermissoesPdvAsync`; a regra 5 confere `pdv.acesso.entrar` no mesmo conjunto) e as constantes vêm
      de `PermissoesPdv`.
    - **D22**: abrir e fechar avisam antes ("O terminal está confirmando a desativação…") quando o ciclo publica
      `ConfirmandoDesativacao`; o banco recusa de qualquer modo. O fechamento continua permitido em desativação.
    - Testes: `CaixaTests` (Core: gaveta e calculado, turno A × turno B da 21.7, O3, conferência e recontagem, sessão
      antiga, cédulas), `RepositorioCaixaTests` (apuração, venda aberta bloqueia, turno herdado), `LoginOfflineTests`
      (permissões efetivas e liberação), `CicloOnlineTests` (padrões das chaves e as permissões do shared) e
      `CaixaTelasTests` (abrir com o contador, vender e fechar às cegas; troca de turno com o herdado; sessão de outro
      operador; conferência ligada com justificativa e recontagem; abertura automática e bloqueio do dia anterior;
      liberação do desconto, com a auditoria `liberacao`; fechamento recusado no commit e o Enter seguinte; Esc e campos
      só leitura na conferência; troca de turno com venda pendente e a abertura recusada; empresa em implantação e loja
      sem PDV; Dinheiro desativado; liberação no caixa de outro, no fechamento e na abertura; chaves do resumo contra a
      fixture; o segundo Enter da diferença de recebimento). `LoginOfflineTests` confere o bloqueio local pelo diálogo
      de liberação e `CicloOnlineTests` o motivo em `depois.motivo`. `AmbienteUi.LogarAsync` passou a abrir o caixa com
      fundo 0 quando o login cai na abertura.
    - Fora deste bloco: F11 › 1/2/6/S/V, F12 Movimentos e o limite de gaveta (chegaram no C10b, decisão 53); a
      abertura da venda exigir a sessão e a venda real (C11a); o bloqueio de tela e a troca de operador por F11 › 0 (7.4).
53. **F11, sangria, reforço, movimentos, limite de gaveta, cascos, resumo diário e status do sync** (bloco C10b da 1C;
    PDV 10.12, 20.1–20.5, 21.6, 28.2, 30.2; SYNC 9.4, 9.5, 9.26, 10.1; dono, O5/D32, O14/D3 e O3/D12).
    - **Menu F11** (`DialogoFuncoesViewModel`): 1 Sangria, 2 Reforço, 3 Fechamento, 6 Resumo diário, S Status da
      sincronização e V Vasilhames; as demais teclas da 28.2 (4, 5, 7, 8, 9, 0) chegam com as telas delas. Sangria,
      reforço e cascos exigem o **caixa livre** (venda em andamento: "Finalize ou cancele a venda atual antes"); resumo e
      status abrem a qualquer hora. Toda função que grava confere antes a D22, a sessão aberta e o tipo anunciado pela
      nuvem (T13: `caixa.sangria`, `caixa.reforco`, `caixa.movimento_cancelado`, `vasilhame.movimentado`), e a função
      nem abre sem eles.
    - **Sangria e reforço** (`DialogoMovimentoCaixaViewModel`, `ServicoCaixa.RegistrarMovimentoAsync`; **O5 do dono**):
      o operador faz sozinho (`pdv.caixa.sangria`/`reforco` estão no perfil; sem elas, a liberação vira o
      `autorizado_por_id` e a auditoria `liberacao` do mesmo commit). Valor > 0, em centavos, até 99.999,99; na
      sangria, **quem retira é obrigatório** — o usuário do F2 (`BuscarUsuariosAsync`: ativos do espelho com vínculo
      na loja ou Master, sem totem; na demonstração, os operadores simulados), que grava `quem_retira_usuario_id` e o
      nome, cortado nos 60 do `quem_retira_nome` quando o do cadastro é maior (até 100 em `usuarios`; o id identifica,
      e o mesmo corte vale para a `sangria_fechamento`), ou o nome digitado (até 60) — e o valor **não passa do
      dinheiro estimado** (`pdv.sangria_limitada_ao_saldo`, ligada; desligada, passa com aviso). **Cada recusa acima do
      saldo grava a auditoria `sangria_recusada`** (`depois` com `valor_tentado` e `dinheiro_estimado`; ação nova em
      `ACOES_AUDITORIA` e no `CatalogosNuvem`, sobe no lote): com o estimado oculto (O3), a própria recusa diz ao
      operador que o valor passou do esperado, e as tentativas para localizá-lo ficam à vista do gerente no ERP; no
      reforço, quem entrega é opcional (as mesmas colunas, MD 3.12.2).
      Observação e inf. adicionais até 255. F3 conta as cédulas (o contador da abertura; o detalhamento vai no
      `contagem_cedulas`). O evento leva `dinheiro_estimado_antes`. Depois do commit: comprovante (com
      `pdv.imprime_sangria_automaticamente`) em **2 vias na sangria** ("1ª VIA - CAIXA", "2ª VIA - QUEM RETIRA", cada
      uma cortada, com as assinaturas do operador e de quem retira; `fila_impressao.vias = 2`) e 1 no reforço, a gaveta e
      a faixa. `pdv.sangria_exige_senha_quem_retira` não é lida (O5: quem retira só é informado). Sem limite de sangria
      no piloto (O5: `pdv.valor_limite_sangria` nulo) e sem sangria pelo ERP.
    - **F12 Movimentos** (20.3; `DialogoMovimentosViewModel`, a partir da sangria ou do reforço): os movimentos da
      sessão (abertura, sangria, reforço e os que chegarem), com o cancelado e o motivo; ↑/↓ escolhem, **Ctrl+Del**
      cancela só sangria e reforço, com motivo obrigatório (até 255). **Cancelar pede o supervisor** (O5):
      `pdv.caixa.cancelar_movimento` não está no perfil do operador, e o supervisor que libera vira o
      `autorizado_cancelamento_por_id`, com a auditoria `liberacao`; quem tem a permissão cancela sem autorizador. O
      cancelado sai do estimado na hora.
    - **Limite de gaveta** (20.4; `LimiteGaveta` no Core): `dinheiro_gaveta` é a linha Dinheiro do fechamento
      (`ApuracaoCaixa.DinheiroGaveta`, uma fórmula só; `RepositorioCaixa.DinheiroGavetaAsync` lê só pagamentos e
      movimentos). Com `pdv.valor_limite_sangria` > 0, faixa âmbar a partir de 80% e vermelha no limite; no vermelho,
      **nenhuma venda nova começa** (`ServicoVenda` confere ao abrir a venda; a em andamento termina) e a tela oferece a
      liberação do supervisor (`pdv.caixa.ignorar_limite_sangria`), que vale **uma venda** e fica na auditoria
      `liberacao` (entidade `sessoes_caixa`); quem tem a permissão não é bloqueado. A liberação guardada é da sessão
      **e do operador** que a pediu, e só enquanto a gaveta continua no vermelho: a apuração fora do bloqueio (a sangria
      que tira a faixa, um limite que sobe), o login seguinte e outro operador na sessão a descartam — a liberação das
      10h nunca cobre a venda das 16h. A sangria que leva abaixo do limite tira a faixa. A faixa é reapurada depois de
      abrir, de cada venda paga, de cada movimento e antes de cada venda nova, relendo as chaves (o pull pode mudar o
      limite no meio do turno). **O bloqueio é calculado, não gravado**: `sessoes_caixa.status` fica `aberta`
      (`bloqueada_sangria`, como o `em_fechamento` do C10a, é estado conceitual da PDV 34.2 e da MD 3.12.1, que agora o
      dizem; o CHECK mantém os valores). Padrão do dono (O5): sem limite.
    - **O estimado não aparece no PDV no fechamento cego** (decisão técnica derivada da **O3** do dono, que proíbe ver o
      esperado no PDV): o dinheiro estimado da sangria (o mock da 20.1 o mostra), o valor da faixa da gaveta e a
      mensagem da sangria acima do saldo só trazem o valor quando a regra do fechamento deixaria o operador ver o
      calculado (`ServicoCaixa.EstimadoVisivel` = `RegrasFechamento.VeCalculadoNaContagem`); no padrão do dono, nunca.
      Pela mesma razão, o **resumo diário sai sem os valores que compõem o esperado** (`ResumoDiario.ValoresOcultos`:
      total e ticket das vendas, valor por forma, totais de sangria e reforço zerados; ficam as quantidades, os
      cancelamentos, os itens cancelados e os descontos, com a linha "Fechamento cego: valores de vendas, sangrias e
      reforços só no ERP (gerente)") **em todas as sessões do período, a aberta e as fechadas**: depois do fechamento
      o operador tem o fundo e a própria contagem impressa, e as vendas por forma da sessão fechada dariam o esperado e
      a diferença que a O3 reserva ao gerente. A versão anterior deste bloco só tirava a sessão aberta ("entra depois de
      fechada"), o que reabria o esperado logo depois do fechamento. Isso estende a O3 à 21.6 (que mostrava os valores)
      e foi **confirmado pelo dono em 01/11/2026** (O26, opção (a): só quantidades; roadmap D33). Sem o fechamento cego
      (ou com a conferência e a permissão), tudo aparece.
    - **Resumo diário** (F11 › 6, 21.6; `ResumoDiario` e `PeriodoResumo` no Core): `pdv.relatorio.resumo_diario` (perfil)
      ou a liberação. `pdv.resumo_diario_modo` define o filtro: `intervalo_dias` (padrão; de/até em dias operacionais,
      cada um começando na hora de corte, D7; até 31 dias) ou `horario` (das/às dentro de um dia operacional; antes do
      corte é a madrugada seguinte). Só deste terminal: vendas finalizadas no período que continuam finalizadas, por
      forma (Dinheiro primeiro, o valor aplicado), canceladas no período (em andamento ou finalizadas antes), itens
      cancelados e descontos das vendas, sangrias e reforços não cancelados (os cancelados só contados). Enter mostra,
      Ctrl+P imprime (`fila_impressao` `resumo_diario`). Sem a permissão, a liberação do supervisor vale para o diálogo
      aberto (consultas e impressões até o Esc) e grava a auditoria `liberacao` (31.3) **uma vez**, na primeira
      consulta (`ServicoCaixa` guarda a última auditada, por referência: cada pedido ao supervisor é outra).
    - **Status da sincronização** (F11 › S, 30.2; `StatusDetalhadoSync`, GenesisPDV.Sync): o indicador da barra, o
      último pull com sucesso, o último push confirmado (a última confirmação de evento: o ciclo não grava
      `ultimo_push_sucesso_em`), o último heartbeat, o desvio do relógio, o cursor de cada fluxo, os pendentes por tipo,
      os eventos em quarentena (os 20 primeiros, com o erro), a fila de impressão e o último erro; Enter sincroniza agora
      e relê. A fila de NFC-e em contingência chega com a NFC-e (1D).
    - **Vasilhames** (F11 › V, 10.12; **O14 do dono**: na 1C só a entrada dos vazios): escolhe o casco (produtos do tipo
      `vasilhame` ativos, por nome — o casco genérico por tamanho serve para todas as marcas) e a quantidade inteira
      (1 a 9.999); grava `movimentos_vasilhame` destino `entrada` e o `vasilhame.movimentado` num commit (a nuvem gera o
      `VASILHAME_DEVOLVIDO`, C7). Não abre a gaveta nem imprime. O desconto na venda atual pelo valor do casco chegou no
      C11c (decisão 56).
    - **Heartbeat** (SYNC 10.1, 21.1): passa a levar `sessao_caixa_id` (a sessão aberta do banco local) e
      `dinheiro_estimado_gaveta` (o mesmo cálculo do limite, com sinal) — a nuvem já guardava os dois em `terminais` e
      o T12 cuida da disputa com o `caixa.fechado`.
    - Testes: `MovimentosCaixaTests` (Core: faixas e o valor oculto, valor, sangria acima do saldo, quem retira,
      motivo, o nome do usuário cortado, a gaveta igual à linha Dinheiro, períodos por dias e por horário, o resumo com os
      valores ocultos),
      `RepositorioCaixaTests` (estimado = apuração, auditoria no commit da sangria, só sangria/reforço avulsos, movimentos
      da sessão, resumo filtrado no SQLite), `CicloOnlineTests` (heartbeat com a sessão e a gaveta, status detalhado com
      pendentes, push confirmado e quarentena; padrões das chaves novas e as permissões contra o shared) e
      `MovimentosCaixaTelasTests` (sangria com quem retira pelo F2, recusa acima do saldo sem o valor, 2 vias e o
      evento; reforço; F12 Movimentos com Ctrl+Del, motivo e a liberação do supervisor como autorizador; caixa livre;
      limite de gaveta âmbar e vermelho, venda nova recusada, liberação de uma venda e a sangria que desbloqueia; a venda
      em andamento que termina com o limite atingido no meio dela, a liberação que cai fora do vermelho, no login e com
      outro operador, e o supervisor com `ignorar_limite_sangria` sem bloqueio; a sangria recusada na auditoria e, com a
      chave desligada, a que passa com aviso e o nome longo do F2 cortado; resumo sem os valores no fechamento cego,
      também depois de fechar, e com eles sem o cego, por horário e impresso, no dia operacional da venda — não no do
      relógio, que cruzaria as 05:00 —, e a liberação do resumo auditada uma vez; status do sync; devolução de cascos).
    - Fora deste bloco: a venda real (C11a) e o desconto pelo valor do casco (C11c, decisão 56); o cancelamento da venda finalizada com o
      `estorno_venda` e a gestão de vendas (F12 da tela de venda, C11b); a senha de quem retira e o comprovante do
      cancelamento de sangria (sem pedido do dono); a abertura avulsa da gaveta (F11 › 9) e as demais teclas do F11.

54. **Venda real: fim da D18, formas da loja, maquininha, PIX estático, CPF/cliente, saldo e tempo offline** (bloco C11a
    da 1C; PDV 8.1, 10.9.2, 10.11, 14.1–14.2, 16.1–16.7, 19.2, 29.1, 30.6; SYNC 9.7, 15.2; dono, D17, D18, D25–D30, O7,
    O9b/O9c, O18, O20, O21; decisões técnicas T13 e T18).
    - **Fim da D18** (`ServicoVenda`): sai a guarda `GarantirVendaCompleta`; o terminal ativado paga e finaliza, e o
      cancelamento em andamento (Shift+F4) gera o `venda.cancelada` forma B. Se a nuvem ainda não anunciar o
      `venda.cancelada` (API entre o C6b e o C7, só em homologação), cancela como na 1B — sem evento, com a auditoria
      `cancelar` — para o caixa não ficar preso na venda. O `TelasTests` passou a esperar a venda concluída no terminal
      real, com o cupom da loja e os eventos `venda.finalizada`/`venda.cancelada` dependentes da sessão.
    - **Abertura da venda** (8.1, 8.3): nenhum item entra sem o caixa aberto (`MensagemCaixaFechado`) nem com o
      `venda.finalizada` não anunciado pela nuvem (T13), e as duas recusas vêm **antes** de reservar o número, como a
      regra do item. O `RepositorioVendas.EncerrarAsync` confere, quando há evento, que a sessão da venda continua aberta
      neste terminal (`MensagemSessaoDaVendaFechada`; a venda de uma sessão fechada subiria fora do fechamento contado).
    - **Venda da 1B sem sessão** (revisão do C11a): o terminal real da 1B montava venda sem caixa (D18) e ela volta na
      recuperação com `sessao_caixa_id` nulo — a nuvem recusaria o `venda.finalizada` e o `venda.cancelada` B sem a
      sessão (`PAYLOAD_INVALIDO`). Com o caixa aberto e sem pagamento (a D18 não deixava pagar), a recuperação a inclui
      na sessão aberta (`Venda.VincularSessaoCaixa`, gravado antes de seguir; a auditoria `venda_recuperada` o diz); sem
      isso, F10 e a finalização recusam (`MensagemVendaSemSessao`) e o cancelamento sai **sem evento**, com a auditoria
      `cancelar`, como o de uma venda cuja sessão não é mais a aberta — o caixa nunca fica preso numa venda órfã.
    - **Formas de pagamento** (16.1; C8b): `ServicoVenda.FormasPagamentoAsync` lê o espelho da loja
      (`CatalogoLocal.FormasPagamentoAsync`) e mapeia para `FormaPagamentoInfo` (integração, "exige supervisor" ou
      senha de liberação, QR do PIX, parcelas, exige pessoa). `RegrasFormaPagamento.Fluxo` decide como lançar: direto
      (dinheiro, VA/VR, "outros"), **maquininha** (cartão sem integração ou `pos_externo`) ou **PIX manual** (tipo PIX
      ou integração PIX; o PIX dinâmico da Fase 6 cai na confirmação manual, o fallback da 16.7); TEF, crediário,
      crédito funcionário, vale, boleto, cheque e consumo interno ficam fora da lista (PDV-2 e Fase 6). Várias formas na
      mesma venda, até 10. A tela: ↑/↓ ou Alt+1..9 escolhem a forma, o valor vem com o saldo (0,00 na "sempre
      zerado"), Enter lança, Del remove o último, F5 identifica o cliente.
    - **Troco** (16.4; O23/D30): `FormaPagamentoInfo.DaTroco` — só a forma com "dá troco", sem integração e fora de
      cartão e PIX (a marca num cartão de cadastro antigo não faz o cartão passar do total). A gaveta abre na
      finalização com troco ou com algum pagamento de forma "Abrir gaveta" (só PIX e cartão: não abre, 16.12).
    - **Maquininha** (16.5; **O9c, padrão aplicado até a confirmação do dono**): "Passe o cartão na maquininha.
      Aprovado?" — Enter com a **bandeira obrigatória** (o código `tBand` da lista), NSU/CV (até 12 dígitos) e
      autorização (até 6) opcionais, parcelas informativas no crédito com "Permite parcelar"; grava `tipo_integracao =
      2`, `bandeira`, `bandeira_nome`, `nsu`, `autorizacao` e `parcelas`; Esc volta ao pagamento sem lançar. O
      cupom mostra a bandeira ao lado da forma.
    - **PIX estático/manual** (16.7; **O9b, padrão aplicado até a confirmação do dono**: a confirmação sempre pede o
      supervisor, `pdv.pix_manual_exige_supervisor` ligada): `PixEstatico` (Core) monta o BR Code (EMV, CRC16/CCITT) com
      a chave, o recebedor e a cidade da loja (`lojas.chave_pix`, `pix_nome_recebedor`, `pix_cidade_recebedor`), o
      valor e o `txid` = número da venda sem hífens, offline; a tela mostra o QR (`QrPix`, pacote QRCoder) e o "copia e
      cola" — na forma com "Gera QR Code Pix" (ou integração PIX estático) e com a chave na loja; sem isso, confirmação
      manual sem QR. O operador confere no app/extrato do banco da loja e informa o nome de quem pagou e o horário
      (`RegrasFormaPagamento.HorarioDoBanco`: o horário à frente do relógio é da véspera só perto da meia-noite — a
      véspera fica até 2 h antes do relógio, como o PIX das 23:58 confirmado às 00:03 —; fora disso, mais de 5 min à
      frente é recusado, e o horário mais de 30 min anterior ao início da venda também: o `paga_em` errado não casaria
      com o extrato na conciliação). A cobrança vira uma linha de `cobrancas_pix` (`estatico`, `paga`, `pagador_nome`, `paga_em`) ligada ao
      pagamento (`pix_cobranca_id`), gravada no mesmo commit da venda (tabela local nova, migração EF `CobrancasPix`,
      conferida pelo `EsquemaNuvemTests`), e sobe no `venda.finalizada`; o pagamento removido ou a venda cancelada
      deixa a cobrança `cancelada`. Auditoria `pix_confirmado_manual` (ação nova em `ACOES_AUDITORIA` e no
      `CatalogosNuvem`, com nome, horário, valor e `txid` no `depois`), para a conciliação do ERP (Fase 4).
    - **Liberação da forma** (16.2, 31.3): a confirmação do PIX (com a chave ligada, ou quando o operador não tem
      `pdv.pagamento.confirmar_pix_manual`) e a forma com "exige supervisor" ou senha de liberação (C8b; o supervisor
      precisa de `pdv.pagamento.forma_com_senha`; a senha própria da forma fica para quando houver pedido) pedem o
      supervisor; uma liberação cobre as duas, mas as regras se somam: quem libera o PIX de uma forma com "exige
      supervisor" precisa das duas permissões (`ServicoVenda.PermissoesParaLancar`; o diálogo pede a da forma e o
      lançamento confere todas, sem confiar só na tela). Ela vira o `autorizado_por_id` do pagamento, uma linha de `liberacoes`
      (ações novas `pix_manual` e `forma_pagamento`, em `ACOES_LIBERACAO_VENDA`, `AcaoLiberacao` e
      `eventos.conferencias.json`) e a auditoria `liberacao` (`pagamentos_venda`, `PDV › Pagamento`) do mesmo commit.
    - **CPF na nota e cliente** (14.1–14.2; O8/D26): **F5**, opcional e só quando o cliente pede — o fluxo padrão não
      pergunta nada, e `pdv.pergunta_cpf_na_finalizacao` passou a `false` no catálogo do shared. CPF/CNPJ com ou sem
      máscara, com os dígitos verificadores conferidos (`CpfValidador`/`CnpjValidador`); se for de uma pessoa ativa do
      espelho, a venda leva também o `cliente_id` (a nuvem cria a relevância `compra`); a busca acha o cliente por nome,
      apelido, CPF/CNPJ ou código (inativo aparece e não é escolhido). Ctrl+Del tira a identificação. O cupom mostra o
      documento e o nome na nota; o cadastro no caixa é da 1D. Com um pagamento ativo de forma que **exige pessoa**
      (16.2), o cliente não sai nem é trocado (remova o pagamento antes), e a finalização confere de novo — o devedor
      não se perde no `venda.finalizada`.
    - **VA/VR e a idade mínima** (MD 3.10.1; ERP 10.2; revisão do C11a): a forma com `restringe_idade_minima` só paga
      até o `valor_liquido` dos itens ativos sem `idade_minima` (`ProdutoVenda.IdadeMinima`, no snapshot), menos o que
      outras formas restritas já pagaram — "Vale Alimentação não pode pagar bebida alcoólica: máximo R$ 20,00" — e a
      finalização confere de novo. A restrição e o "exige pessoa" ficam no `PagamentoVenda` e, sem coluna própria em
      `pagamentos_venda`, voltam do espelho da forma na venda recuperada. No piloto o VA/VR está desligado (O9a).
    - **Comprovante** (19.2): cabeçalho do espelho `lojas` (nome fantasia, razão social, CNPJ com máscara, IE,
      endereço com o município, telefone e a frase do rodapé), com a `empresa` nos vazios (`ConsultasVendaLocal
      .DadosLojaAsync`); a demonstração, sem a linha da loja, segue com os dados de exemplo.
    - **Ficha técnica** (10.9.2; D17): o produto `produzido` traz a ficha do espelho `produtos_componentes`
      (`ProdutoVenda.FichaTecnica`, no snapshot da primeira inclusão) e o item leva `componentes_estoque` com os insumos
      × quantidade × (1 + perda), em 3 casas, `origem = ficha_tecnica` (`Venda.ComponentesEstoque`); o `simples` com ficha
      não baixa insumo. Nova fixture `venda.finalizada.formas.payload.json` (maquininha, PIX com a cobrança e a
      liberação, CPF/cliente e o produzido), gerada pela `FabricaEventos` e passada pelo zod.
    - **Saldo estimado** (SYNC 15.2; PDV 29.1; **O15/D27**): `ConsultasVendaLocal.SaldosEstimadosAsync` = saldo do
      espelho `saldos_estoque` (estoque da loja; sem a linha cujo tipo está não vendável no espelho `tipos_estoque`, que
      saiu do filtro do pull mas não sai do espelho sem a sombra da 6.11, que chegou na 0.17.0 (decisão 149) — Fase 2, F2-B7; README da API › decisão 152)
      − as baixas dos `venda.finalizada` deste caixa ainda não refletidos
      (refletido = confirmado e cursor `estoque` ≥ `versao_nuvem_fim`, ou a linha com versão acima de `versao_nuvem`;
      rejeitado conta, descartado no ERP não; a baixa vem do payload, com os insumos do produzido); a venda em andamento
      entra por `Venda.BaixasEstimadas`. Saldo negativo na inclusão: **aviso âmbar** (faixa própria, a venda segue) — o
      padrão do dono. Com `pdv.bloqueia_venda_sem_estoque` ou `vendas.valida_estoque` ligada e online (offline só com
      `pdv.bloqueio_estoque_offline`), a inclusão é recusada **antes de reservar o número** e a tela pede o supervisor com
      `pdv.venda.vender_sem_estoque`, que libera o produto naquela venda (auditoria `liberacao`, gravada **antes** de
      liberar: se ela falha, nada fica liberado). A liberação é amarrada ao login do operador e à venda — a da tela, ou,
      quando o bloqueio foi no primeiro item, a próxima que esse login abrir com o produto; a venda que abre sem ele,
      outro login e o fim da venda a descartam, e ela nunca passa para outra venda sem o supervisor. Combo e produzido não
      têm saldo próprio; produto sem `controla_estoque` nunca avisa. A demonstração não tem estoque e não confere.
    - **Tempo máximo offline** (30.6; **O18 do dono: sem limite**): `pdv.dias_max_offline` passou a nula no catálogo; o
      PDV a lê (`ObterInteiroOuNuloAsync`) e, preenchida, recusa a venda nova além do prazo, com `TempoOffline`:
      `max(maior_hora_vista − último pull de acesso/configuração, segundos offline acumulados)`, sem confiar no relógio do
      Windows. Os segundos acumulados ainda não são somados pelo ciclo (ficam 0) e a extensão por 24 h
      (`pdv.offline.estender`) não existe: com a chave nula do dono nada disso atua.
    - **Preço** (11.3; **O7 do dono, confirmado**): a faixa por quantidade da loja prevalece sobre a da empresa quando
      existe, mesmo mais cara (o `MotorPreco.Faixa` de sempre); "menor preço vence" só entre mix e atacado.
    - **Maioridade e horário restrito** (10.11; **O20 e O21 do dono**): não entram na 1C nem como padrão —
      `pdv.confirmacao_idade` passou a `desligado` no catálogo, `vendas.idade_confirmada_por_id` fica nulo, e o espelho
      `restricoes_horario_venda` desce mas não é lido (nenhuma loja tem horário proibido).
    - **Vendedor** (O24/D28): `vendedor_id` nulo, sem comissão.
    - Testes: `VendaRealTests` (Core: troco O23, fluxos, maquininha, PIX e a cobrança, liberação da forma, CPF/cliente,
      ficha técnica, BR Code e CRC16, horário do banco, saldo e tempo offline), `VendaRealDadosTests` (POS e PIX voltam
      depois de uma queda, encerramento só na sessão aberta, saldo estimado, dados da loja, busca de cliente e ficha do
      espelho), `ContratosEventosTests` (a fixture nova), `GravadorOutboxTests` (a venda da sessão aberta),
      `VendaRealTelasTests` (débito + PIX com o QR e o supervisor sem abrir a gaveta, cartão acima do total recusado, F5
      com CPF inválido, cliente vinculado e a busca, venda recusada sem caixa sem gastar número) e `TelasTests`
      (venda real concluída e cancelada com evento; bloqueio de estoque ligado pedindo o supervisor sem gastar número,
      liberado pelo supervisor do perfil padrão e descartado no fim da venda e em outro login; o PIX liberado pelo
      supervisor não Master e as duas permissões somadas; o PIX sem liberação com a chave desligada e o operador com a
      permissão; os dois ramos do T13; a venda da 1B sem sessão). Na revisão do C11a: VA/VR × idade mínima, exige
      pessoa, horário do PIX à frente e anterior à venda (Core) e a ficha, a idade e as regras da forma depois de uma
      queda (Data).
    - Fora deste bloco: o **desconto na venda atual pelo valor do casco** (O14; chegou no C11c, decisão 56) e o cancelamento da venda finalizada com o estorno por forma e a gestão de
      vendas (F12) vão para o C11b; a impressão do QR do PIX (`pdv.imprime_qr_pix`), o troco máximo
      (`pdv.troco_maximo`; chegou na 0.14.1, decisão 119), a pergunta do CPF na finalização (chave desligada pelo dono) e a "exibe estoque na busca"
      ficam sem pedido; o cadastro rápido de cliente é da 1D.

55. **Cancelamento da venda paga, gestão de vendas (F12) e reimpressão** (bloco C11b da 1C; PDV 13.2, 13.3, 20.4,
    21.2, 22.1, 22.2; SYNC 8.5, 9.9 A, 15.2; dono, D23/O6, D24/O22, D29/O25; decisão técnica T13).
    - **`Venda.CancelarFinalizada`** (Core): só a venda `finalizada` **da sessão de caixa aberta** (O6;
      `Venda.MensagemCancelamentoForaDaSessao` — a de sessão fechada só o ERP cancela, Fase 3), motivo livre de 15 a
      255 (`Venda.ValidarMotivoCancelamento`, o mesmo do Shift+F4). Cada pagamento aprovado volta como o operador
      escolheu (`RegrasEstorno.Opcoes`, a primeira é o padrão; as combinações são as que o `estornosInvalidos` da nuvem
      aceita): dinheiro → `dinheiro_devolvido` ou `dinheiro_nao_devolvido`; cartão e VA/VR → `pos_cancelado_na_maquininha`
      ou `devolvido_em_dinheiro`; PIX → `pix_devolucao_manual` (a cobrança fica `devolvida`) ou `devolvido_em_dinheiro`;
      "outros"/personalizadas → `credito_cancelado` (a prazo) ou `devolvido_em_dinheiro`. Fica `estornado` e os
      efetivados viram **uma linha `estorno_venda` por forma** na ordem dos pagamentos, a devolução em dinheiro de cartão
      ou PIX na forma Dinheiro da loja (O22, D24). Totais, itens, `finalizada_em` e o dia operacional não mudam (o
      documento é imutável; o estoque é da nuvem, SYNC 10.4). TEF e PIX pela API (Fase 6/PDV-2) e o vale (Fase 3) ficam
      de fora; o `pix_devolucao_pendente` não é oferecido (o gerente está no caixa para liberar; sem devolver agora,
      escolhe o dinheiro).
    - **Banco e evento**: `RepositorioCaixa.CancelarVendaFinalizadaAsync` grava só as colunas de cancelamento, o
      `estornado` dos pagamentos, a cobrança PIX (`devolvida`, com `valor_devolvido` = o valor e `devolvida_em` = a hora
      do cancelamento, como a nuvem grava no `cancelamento.ts`) e os `estorno_venda` (`RepositorioCaixa.LinhasEstorno`: operador = quem
      cancelou, `autorizado_por_id` = o gerente, "Estorno da venda L01-C02-…") com o `venda.cancelada` forma A
      (`FabricaEventos.VendaCanceladaFinalizada`) e a auditoria num commit, conferindo de novo dentro da transação a
      sessão aberta, a venda ainda finalizada e da sessão. O evento: agregado `venda`, quem cancelou no `usuario_id`, a
      sessão do cancelamento no contexto, **dependências da venda e da sessão** (o `venda.finalizada` retido retém o
      cancelamento, SYNC 8.5), `transacoes_tef` vazio. A reconferência recusa também a venda cujo `venda.finalizada`
      foi **descartado no ERP** (`resultado.descartado`, `ConsultasVendaLocal.FinalizadaDescartadaAsync`;
      `Venda.MensagemCancelamentoDescartada`): a nuvem não tem a venda e o cancelamento viraria `TRANSICAO_INVALIDA`
      (ou `DEPENDENCIA_DESCARTADA`), mais um item na fila de decisão, com a saída de gaveta que nunca chega à nuvem; a fábrica recusa o que o zod recusaria (`estorno_venda` sem
      estorno efetivado, de outra sessão ou sem a forma) e a forma B passou a recusar a venda paga. O
      `ContratosEventosTests` gera exatamente `venda.cancelada.finalizada.payload.json` (a fixture do C4 não mudou).
    - **Gaveta e fechamento** (20.4, 21.2): o pagamento `estornado` **continua somando** na sessão em que foi pago
      (`DinheiroGavetaAsync` e `ApurarAsync` passaram a ler `aprovado` e `estornado`) e o estorno subtrai pela linha
      `estorno_venda` — só a da forma Dinheiro sai da gaveta; o cartão cancelado na maquininha zera na linha dele e o
      cartão devolvido em dinheiro fica no calculado da forma (a credenciadora ainda paga, O22). Sem isso o estorno saía
      duas vezes. A exceção é o **lançamento a prazo cancelado** (`credito_cancelado` em forma com `lanca_quitada =
      false`: crediário, fiado e "outros"/personalizadas a prazo; `EstornoPagamento.SaiDoCalculado`): não gera linha e
      nada dele fica no caixa (a conta a receber é cancelada), então o `ApurarAsync` o **tira do calculado da forma** —
      sem isso o fechamento cego (O3) mostraria ao gerente uma falta igual ao valor. O banco local guarda só o
      `estornado`; o estorno escolhido vem do payload do `venda.cancelada` forma A no outbox
      (`pagamentos_venda[].estorno`; o outbox não é expurgado). Continuam somando o `dinheiro_nao_devolvido` e o
      `credito_cancelado` da forma quitada (o valor ou o documento fica na gaveta) e o a prazo devolvido em dinheiro (a
      linha sai da forma Dinheiro). No `DinheiroGavetaAsync` nada muda: o lançamento a prazo não é dinheiro e o troco
      dele saiu da gaveta de qualquer jeito. A gaveta abre depois do commit quando sai dinheiro, e a faixa do limite
      acompanha.
    - **Cascos** (D29, confirmada pelo dono): com `pdv.cancelamento_devolve_vazios` (padrão ligado,
      `ChavesConfiguracao.CancelamentoDevolveVazios`) a tela mostra "Devolva ao cliente N casco(s) de <casco>" com os
      vazios do bloco `vasilhames` (`Venda.VaziosTrazidos`; o casco do produto cheio vem do espelho, porque o snapshot
      da venda é apagado no encerramento); desligada, nada é dito (a nuvem também não estorna a entrada).
    - **Saldo estimado** (SYNC 15.2): o `venda.cancelada` ainda não refletido devolve ao estimado o que o
      `venda.finalizada` da mesma venda baixou (o payload da forma A não traz itens); a forma B não baixou nada.
    - **Telas**: F12 (fora da sangria) abre a **Gestão de vendas** da sessão aberta (`pdv.venda.consultar`, no perfil do
      operador; sem ela, a liberação): a mais nova primeiro, filtro pelo número ou CPF/CNPJ, as canceladas com o motivo e
      o número novo quando a nuvem renumerou a venda ("Aplicar com novo número", T27, lido do `resultado` do
      `venda.finalizada`). O filtro casa o **número inteiro**: o `numero_exibicao` completo (sem diferenciar maiúsculas),
      ou o texto só de dígitos igual ao número com ou sem os zeros ("13", "000013") — nunca os dígitos da loja e do caixa
      do prefixo "L01-C02" nem um pedaço do número —, o do caixa ou o novo da nuvem (o que o ERP imprime); o CPF/CNPJ
      casa com ou sem a máscara. Enter mostra os detalhes; **Ctrl+R reimprime** (22.2: o conteúdo original da
      `fila_impressao`, ou gerado de novo se o comprovante não saiu, precedido de "2ª VIA - REIMPRESSÃO dd/mm hh:mm" —
      hífen, a página 860 não tem o travessão —, na fila como `cupom_reimpressao`, auditoria **`reimpressao`**, ação nova
      em `ACOES_AUDITORIA` e no `CatalogosNuvem`; a cancelada não se reimprime); **Ctrl+Del cancela** a venda paga: o
      diálogo lista os pagamentos com a devolução (F2 passa ao próximo, F3 alterna), "Sai da gaveta: R$ …", os cascos e
      o motivo; Enter grava — quem não tem `pdv.venda.cancelar_venda_finalizada` (no seed, o gerente e o encarregado:
      O6 e decisão 78) pede a liberação de quem a tem, que vira o `cancelamento_autorizado_por_id`, o
      `autorizado_por_id` dos estornos e a
      auditoria `liberacao` do mesmo commit. A lista volta com as instruções ("Devolva ao cliente R$ …", "cancelado na
      maquininha", os cascos). F11 › 4 reimprime e F11 › 5 cancela a última venda paga da sessão. O cancelamento pede
      o caixa livre (a gaveta abre), fora da confirmação da desativação (D22), com o `venda.cancelada` anunciado (T13:
      o estorno nunca fica sem evento) e com o `venda.finalizada` não descartado no ERP; a reimpressão vale também com
      uma venda em andamento.
    - **Shift+F4** (13.2; O6): o motivo fixo saiu — o diálogo pede o texto livre (15 a 255) e, sem
      `pdv.venda.cancelar_venda_aberta` (fora do perfil do operador), a liberação do supervisor **antes** do motivo; quem
      liberou vai no `cancelamento_autorizado_por_id` da forma B e na auditoria `liberacao`. O
      `ServicoVenda.CancelarVendaAsync` confere a permissão também (sem ela e sem a liberação,
      `ServicoCaixa.MensagemSemPermissao`), como o cancelamento da venda paga e a reimpressão, sem confiar só na tela; os
      testes que cancelam direto pelo serviço logam um operador com a permissão, e o e2e PDV ↔ API cria o operador com o
      perfil `supervisor_caixa`.
    - Testes: `CancelamentoFinalizadaTests` (Core: padrões por forma, linhas por forma, devolução em dinheiro somando na
      linha Dinheiro, apuração com o estorno uma vez, valor não devolvido e fiado sem movimento, recusas de sessão,
      motivo, estorno e status, vazios), `CancelamentoFinalizadaDadosTests` (commit só das colunas de cancelamento, gaveta
      e resumo, segunda tentativa recusada, venda de outra sessão — pela sessão não aberta e pela linha do banco gravada
      noutra sessão —, venda descartada no ERP, PIX devolvido com a hora e o valor, fiado cancelado fora do calculado
      com o cheque quitado e o fiado devolvido em dinheiro somando, filtro pelo número inteiro com 1, 2 e 13 e o número
      novo da nuvem, saldo estimado com o cancelamento pendente, refletido pela linha e refletido pelo cursor),
      `ContratosEventosTests` (a fixture da forma A) e `GestaoVendasTelasTests` (venda paga no débito e em dinheiro
      cancelada com o débito devolvido em dinheiro e a liberação, evento e dependências, gaveta e fechamento; cascos
      devolvidos pelo F11 › 5 com o gerente logado; reimpressão pelo F11 › 4 e o filtro; Shift+F4 com o supervisor e o
      motivo livre; as recusas do serviço: caixa ocupado, cancelamento em andamento sem a permissão, D22 e venda
      descartada, sem gravar nada) e `TelasTests` (terminal real sem o `venda.cancelada` anunciado não cancela a venda
      paga).
    - Fora deste bloco: o **desconto na venda atual pelo valor do casco** (O14; o C11a o mandou para cá, mas o plano do
      C11b não o traz: chegou no bloco próprio C11c, decisão 56); o comprovante impresso do cancelamento (sem pedido do dono); a lista "hoje/data/
      cliente/status" da 22.1 além do filtro por número ou documento, o "Todas as lojas/caixas" online, o comprovante TEF
      e o cupom de troca (Fase 6 e Fase 3); o cancelamento fiscal (110111, Fase 3F).

56. **Desconto na venda atual pelo valor do casco** (bloco C11c da 1C; PDV 10.12, 12.3, 13.3, 19.2; SYNC 9.7, 9.26; MD
    3.11.2; dono, D3/O14 e D29/O25; decisão técnica T29).
    - **Regra** (`Venda.DescontarCascos`, Core): o cliente trouxe cascos vazios **além** dos devidos pelos itens (o casco
      excedente) e quer o valor deles nesta compra. Cada casco genérico (O14: por tamanho, para todas as marcas) entra
      como um `CascoDescontado` — quantidade inteira × o preço do casco (`MotorPreco.PrecoSemQuantidade`, o mesmo do
      casco cobrado, sem atacado; fixado na primeira vez, como o snapshot da 11.3). A quantidade **substitui** a anterior
      do mesmo casco e 0 tira o desconto dele. Recusa: venda sem item, em pagamento ou com pagamento lançado (como os
      demais descontos), produto que não é `vasilhame`, casco sem preço, o mesmo casco ainda **cobrado** num item cheio
      (os trazidos vêm antes: o desconto é só para o que passa dos devidos) e o crédito que, **somado ao desconto no
      total do operador**, passaria do total da venda (cada item fica com ao menos R$ 0,01): a recusa diz quanto ainda
      cabe em cascos e manda reduzir ou tirar o desconto no total (F6 › 4) ou registrar o resto só como entrada dos
      vazios — a mesma recusa da ordem inversa (desconto no total depois dos cascos), sem o recálculo tirar em silêncio
      o desconto do operador, liberado ou não. O inverso também: com o casco descontado, os "Cascos trazidos" de um item
      cheio do mesmo casco não aceitam faltantes (cobrar e descontar o mesmo casco na venda).
    - **Cheio depois do desconto** (`Venda.AbaterDescontadosPelosDevidos`): incluir (ou aumentar) um item cheio do
      mesmo casco já descontado usa primeiro os vazios descontados — eles estão no balcão: os novos devidos passam a
      trazidos e o desconto diminui (5 descontados + 2 cervejas = 2 trazidos + 3 descontados, R$ 7,50), com aviso
      ("N casco(s) … passaram a trazidos do item S"). Sem isso o "Cascos trazidos", que com o casco descontado só aceita
      todos os devidos, contaria os mesmos vazios duas vezes (estoque `vasilhame_vazio` e crédito a mais). O diálogo
      mostra os que sobraram no desconto ("N casco(s) … descontado(s) nesta venda, além destes"); se o cliente trouxe
      outros vazios, o operador desconta de novo no F11 › V.
    - **Permissão e teto** (`ServicoVenda.DescontarCascosAsync`; roadmap D38, **decidida pelo dono em 03/11/2026: R$ 50,00 serve**):
      aumentar o crédito exige `pdv.venda.desconto_total` (no perfil do operador; sem ela, o supervisor libera) e, acima
      de `pdv.desconto_cascos_max_sem_supervisor` (**R$ 50,00 por venda** no padrão, por loja; 0 = sem teto), a
      liberação do supervisor — com ela o operador não zera a venda com vazios que não existem. O serviço confere, sem
      confiar só na tela; reduzir ou tirar não pede nada. A liberação vira a linha `desconto_cascos` de `liberacoes`
      (item e % nulos; `ACOES_LIBERACAO_VENDA` e `AcaoLiberacao`) e a auditoria `liberacao`, que sobem; o operador e o
      crédito já sobem na própria venda (`operador_id`, `desconto_total` de origem `cliente`, `devolvidos`). O crédito
      continua fora do limite de % do operador (é do cliente).
    - **Contrato sem mudança (T29)**: nenhuma chave nova. O crédito vai no `desconto_total` (rateado nos itens como o
      desconto no total, 12.4; a NFC-e da 1D o leva no `vDesc` dos itens) e os vazios nos `devolvidos` do bloco
      `vasilhames` (a nuvem já dava a entrada `VASILHAME_DEVOLVIDO` no tipo `vasilhame_vazio`, C6b; a SYNC 9.26 já dizia
      que o desconto não usa o `vasilhame.movimentado`). `desconto_total_origem` = `cliente` quando o desconto é só o dos
      cascos (o valor do MD que não conta no limite do operador, 12.3); com o desconto no total do operador por cima, os
      dois **somam** no `desconto_total` e a origem é `operador`. `desconto_total_pct` vai nulo sempre que há crédito de
      cascos (`Venda.DescontoTotalPctDocumento`: o total deixou de ser aquele % da venda); o banco local guarda o % do
      operador para a venda recuperada refazer a parte dele. Um PDV com o C11c fala com a API anterior sem nada novo:
      nenhum tipo, versão ou campo novo, então a T13 não muda. A nuvem confere as somas como sempre (sem
      `VENDA_INCONSISTENTE`); a fixture `venda.finalizada.cascos.payload.json` sai exatamente da `FabricaEventos`
      (`ContratosEventosTests`) e passa pelo zod e pelo push real (`cancelamento-vasilhame-eventos.test.ts`).
    - **Desconto do operador separado** (Core): `_descontoTotalOperador` guarda a parte dele; `DescontoTotal` = a parte
      do operador + `DescontoCascos`, refeito em cada recálculo. O limite do operador (12.3), o teto da decisão 27 e o %
      recalculado valem só sobre a parte dele; o máximo do desconto no total do operador é o da 12.4 menos o crédito.
      Quando a venda encolhe (item cancelado, quantidade menor) e o crédito passa do total, ele sai **com aviso**
      ("Desconto dos cascos de R$ … removido … Registre os vazios de novo pelo F11 › Vasilhames") antes do desconto do
      operador, como o desconto no total já fazia. "Remover desconto no total" (F6 › 4) tira só o do operador; com só o
      crédito dos cascos, recusa e manda para o F11 › V.
    - **Banco local**: tabela só local `cascos_descontados_venda` (PK venda + casco; quantidade de 1 a 9.999, preço > 0;
      migração EF `CascosDescontados`), gravada no mesmo commit da venda como as `liberacoes_venda` e **não** apagada no
      encerramento: a venda finalizada volta com ela no cancelamento (D29) e na reimpressão (22.2). Não espelha a nuvem
      (o `EsquemaNuvemTests` só olha as tabelas do `Esquema.g.cs`). A venda recuperada separa as partes: operador =
      `desconto_total` gravado − crédito dos cascos.
    - **Tela**: F11 › V com a venda em andamento abre "Vasilhames · cascos devolvidos na venda" com o destino **descontar
      na venda** (padrão) e F3 alterna para **só a entrada dos vazios** (o `vasilhame.movimentado` do C10b, que não mexe
      na venda); o casco já descontado aparece com a quantidade e "Já descontados nesta venda: N (R$ …)". Em pagamento
      (F10), pede voltar aos itens. A tela de venda mostra "Cascos descontados: 2 GARRAFA 600ML … -5,00" abaixo dos
      totais (o valor já está em Descontos). Auditoria local `cascos_descontados` (fora do catálogo da nuvem, como
      `cascos_trazidos` e `desconto_total`; com o supervisor, também a `liberacao`, que sobe).
    - **Comprovante** (19.2): "Desconto casco: <casco>" e "N x preço  -valor" por casco, depois de "Cascos devolvidos: N"
      (que soma os trazidos e os descontados); o rodapé "Descontos" inclui o crédito.
    - **Cancelamento** (D29, confirmada): os descontados estão nos `devolvidos`, então a venda paga cancelada orienta
      "Devolva ao cliente N casco(s)" com eles e a nuvem estorna a entrada de todos (`ESTORNO_VASILHAME_DEVOLVIDO`); o
      estorno do pagamento é o que o cliente pagou, já com o crédito — coerente: ele recebe de volta o dinheiro e os
      cascos. Com `pdv.cancelamento_devolve_vazios` desligada, os vazios ficam na loja e o cliente perde o crédito (a
      consequência que a D29 já registrava). A forma B (venda em andamento cancelada) leva o bloco como veio, sem
      estoque.
    - Testes: `CascosDescontadosTests` (Core: desconto de origem `cliente` e os devolvidos; soma com os trazidos e a
      substituição com o preço fixado; o desconto do operador por cima, fora do limite e removido sem tirar os cascos; o
      máximo que sobra para o operador; as recusas sem mudar a venda; o item cancelado que tira o crédito com aviso; a
      venda recuperada com as duas partes; o cancelamento da venda paga com os 4 vazios e o valor pago; os cascos depois
      do desconto do operador liberado, recusados com o que cabe; o cheio incluído e aumentado depois do desconto; a linha
      `desconto_cascos` e o crédito previsto com o preço fixado),
      `CascosDescontadosDadosTests` (gravação, preço escalado, recuperação, quantidade alterada e o desconto tirado, a
      venda encerrada com as linhas), `ContratosEventosTests` (a fixture nova) e `ComboCascoTelasTests` (venda com 2
      garrafas descontadas pelo F11 › V, a entrada avulsa no meio dela pelo F3, o cupom e o `venda.finalizada` com
      `desconto_total` 5,00 de origem `cliente` e 3 devolvidos; 21 garrafas acima do teto liberadas pelo supervisor, a
      redução sem pedido e o F11 › V recusado na venda retomada em pagamento).
    - Fora deste bloco: comodato e vale pelo valor do casco (Fase 3, O14); o desconto padrão do cliente
      (`pessoas.desconto_pct`, a outra metade da origem `cliente`), que quando chegar soma no mesmo crédito fora do limite.

57. **E2E do caixa, PDV 30.7 e o backoff zerado na reconexão** (bloco C13 da 1C; PDV 30.7; SYNC 18.3; roadmap, Fase 1
    › Definição de pronto; crítica da 1C, itens 6 e 24). Três peças, todas contra a API de verdade
    (`apps/api/test/e2e-pdv/servidor.ts`) e o PDV sem tela pelo teclado:
    - **Rede simulada** (`RedeSimulada`, no e2e): um `DelegatingHandler` no cliente HTTP `sync` (pelo `ajustar` do
      `AmbienteUi`) que, desligado, falha toda chamada como o cabo puxado (`HttpRequestException`) e, sob pedido, deixa
      o push chegar à API e perde a resposta no caminho de volta. Conta os `/sync/push` por `X-Requisicao-Id` (o
      `lote_id`): o teste vê o mesmo lote indo duas vezes. Nada no app muda para o teste; o handler entra só no e2e.
    - **`CaixaPontaAPontaTests`** (o "e2e curto" do plano): ativação, abertura com o fundo, uma venda com o fardo de
      12 pelo DUN, a retornável sem o vazio (casco cobrado) e o combo de whisky; sangria pelo F11; uma venda paga
      cancelada pelo F12 com o gerente (forma A); cabo puxado, venda com o casco trazido e o fechamento cego offline;
      cabo de volta e o outbox vazio sem ninguém pedir. O ERP confere pelas consultas da tela (C12): as vendas da
      sessão só aparecem com o filtro da loja de treino (O10/D39 — o servidor do e2e marca a loja como a "Treino" do
      piloto), a soma bate com o caixa, a sangria e a `sangria_fechamento`, a sessão fechada com o contado, nenhum
      evento com erro (`/terminais/:id/eventos-erro`) e o estoque por tipo (fardo −12, lata da venda cancelada
      devolvida, gelos do combo, casco cobrado no disponível e o trazido nos vazios).
    - **`Aceite307Tests`** (o critério do PDV 30.7 e da definição de pronto da Fase 1): 200 vendas offline (lata,
      fardo, retornável com o casco e um combo a cada 20), uma sangria e o fechamento contando a gaveta estimada; na
      reconexão a resposta do primeiro lote se perde e o PDV reenvia o mesmo lote; tudo chega sem duplicar, o contador
      de pendentes cai a 0 e o ERP confere 200 vendas com o total do caixa, a sessão fechada sem diferença e a lata
      baixada exatamente. **As 4 h**: o único comportamento do PDV que depende do tempo offline é o handshake na volta
      depois de 1 h (`OpcoesSincronizacao.HandshakeAposOffline`, SYNC 18.3: "handshake (se > 1 h) → push até
      esvaziar"); não há limite de dias (O18) e o token do PDV não vence. Então no CI as vendas saem em seguida e o
      roteiro comprimido põe esse limite em 1 s (`RoteiroE2E.IniciarAsync(handshakeAposOffline:)`), passando pelo
      handshake antes do push com o outbox cheio como o de 4 h; o teste confere que houve handshake na volta
      (`RedeSimulada.Handshakes`, `handshakesNaVolta` no relatório). `GENESIS_E2E_30_7_MINUTOS` espalha as vendas pelo
      tempo pedido com os tetos de backoff e o limite do handshake de produção, no workflow manual
      `.github/workflows/aceite-pdv.yml` (240 min, junto da carga de 4 terminais da API, README da API › decisão 138),
      disparado à mão ou pela etiqueta `aceite-pdv` no PR (antes do merge, o disparo à mão não existe: o arquivo ainda não
      está no branch padrão).
      O token do **ERP** vence (15 min, e a sessão cai com 60 min ociosa): o gerente do teste entra no ERP de novo
      depois da reconexão para as conferências, senão a rodada longa caía num 401 antes de gravar o relatório. O
      resultado vai em `pdv-30-7.json` (`GENESIS_E2E_RELATORIOS`), anexado como artefato: é condição de merge do PR
      1C-1 (crítica da 1C, item 24); a PDV 30.7 e o roadmap só marcam o critério das 4 h com ele anexado.
    - **Defeito achado pelo 30.7 — backoff que não zerava na reconexão** (SYNC 18.3: "zera no primeiro sucesso"; "ao
      voltar de um período offline: … push até esvaziar"): o backoff do evento da frente cresce durante a queda (jitter
      completo até 10 min) e, na volta, o `AgendarPush(0)` do `MarcarOnlineAsync` só achava o evento ainda em espera;
      a primeira falha depois da volta (a resposta perdida) sorteava de novo até 10 min, porque o expoente vinha das
      tentativas acumuladas offline. Agora a transição offline → online chama `EnvioPush.ZerarBackoffAsync`: os
      `erro_temporario` **por falha de transporte** perdem o `proxima_tentativa_em` e a contagem de `tentativas` (que
      só serve ao expoente) recomeça; o lote continua o mesmo (`lote_envio_id`, corpo). Só a passagem por offline (2
      falhas de transporte) zera: uma falha isolada com a rede no ar espera o backoff normal. A origem da espera fica
      no `ultimo_erro` do evento: a falha sem resposta da nuvem (rede, DNS, TLS, prazo, corpo ilegível) grava com o
      prefixo `EnvioPush.PrefixoTransporte` (`transporte: `), e só essa é zerada. A espera que a nuvem pediu fica:
      o `Retry-After` do 429/503 gravado pelo push vale até o fim (SYNC 18.3, "nunca menos que o informado") mesmo
      quando a volta para online vem de outro 503, do heartbeat; e o `erro_temporario`/`fora_de_ordem` por evento que
      a resposta do push acabou de gravar não volta no Debounce, nem a escala dele recomeça a cada oscilação da rede.
      Quando o próprio push é a primeira resposta depois da queda (`EnviarAsync(voltaDeOffline: true)`), as tentativas
      que só falharam no transporte saem do expoente do backoff que a nuvem devolver (fica a 1ª, 5 s), como o zerar
      faria. Lacuna aceita: um `fora_de_ordem` que já vinha escalando e no meio leva uma falha de transporte recomeça a
      escala na volta (um POST a mais por queda, nunca um reenvio sem fim). Na rodada local, o outbox de 200 vendas
      esvaziou em ~10 s depois da volta (zerando só a espera, sem recomeçar as tentativas, foram 86 s; sem nada, a
      espera sorteada podia passar de 10 min).
      Testes (`CicloOnlineTests`): `Ao_voltar_online_o_backoff_do_outbox_zera_e_o_mesmo_lote_sobe_na_hora` (duas
      falhas offline de verdade, 5 s → 10 s, e na volta a confirmação com `tentativas = 1`; relógio falso: sem o zerar,
      o lote esperaria), `Retry_after_gravado_pelo_push_vale_mesmo_quando_a_volta_vem_de_um_503_do_heartbeat` (um só
      push, a espera de 300 s intacta) e
      `Erro_temporario_devolvido_pela_nuvem_na_volta_espera_o_backoff_sem_as_tentativas_da_queda` (sem reenvio no
      Debounce, espera de 5 s).
    - **Tempo do teste curto**: os roteiros da 1C põem o teto do backoff do heartbeat em 5 s (`OpcoesSincronizacao`,
      só no e2e) para perceber a volta da rede sem os 5 min de produção; o 30.7 longo usa os tetos de produção. Os
      roteiros do e2e rodam um de cada vez (`DisableTestParallelization`): o PontaAPonta troca o preço e revoga
      terminais, e cada roteiro usa o seu caixa e os seus produtos.
    - Fora deste bloco: a recuperação 22.1 e o backup de 2 h (C17), o "evento rejeitado em quarentena no status
      detalhado" do 30.7 (C17, junto do e2e do backup: decisão 58), o relógio atrasado de 5 dias do 30.7 (C16), o
      `409 HARDWARE_ALTERADO` com o terminal real (já
      coberto nos `TelasTests` e `CicloOnlineTests` contra a API falsa) e o critério de 50 mil produtos (1D).

58. **Rede de segurança dos `rejeitado`: consulta horária do `GET /sync/eventos-status`** (bloco C14 da 1C; SYNC 7.2,
    18.2, 21.1; README da API › decisão 139). O `eventos_resolvidos` do heartbeat continua sendo o caminho normal da
    decisão do ERP; a consulta cobre a entrega que se perdeu.
    - **Quando** (`ServicoSincronizacaoHttp.ConsultarEventosStatusAsync`): a cada
      `OpcoesSincronizacao.ConsultaEventosStatus` (1 h), só com a nuvem respondendo e o token aceito, também em
      `desativando` e com o hardware divergente (a API aceita, T6); a primeira sai na primeira volta online do laço e o
      "Sincronizar agora" (F11 › S) a antecipa. Fica fora da espera do laço (o heartbeat acorda o laço): uma rede de
      segurança de 1 h não precisa de horário exato.
    - **O quê**: os `rejeitado` na ordem da sequência, em fatias de 200 (`ClienteSyncHttp.MaximoIdsEventosStatus`,
      ids por vírgula numa query), **fora os já descartados** (`resultado.descartado`, `ConsultasVendaLocal.Descartado`:
      decisão final na nuvem, nada mais muda) e **fora os rejeitados por `EVENTO_DIVERGENTE`** (`ultimo_erro` com o
      código, `Divergente`): a linha da nuvem com aquele `evento_id` é a do envio original, de outro conteúdo, e a
      consulta devolveria a situação dela (quase sempre `aplicado`, com as versões do original), tirando da quarentena
      um evento cujo efeito local difere do da nuvem. A SYNC 11.2 o trata como permanente, de suporte; o ERP tem o
      alerta crítico com o "Ciente" no detalhe do terminal (README da API › decisão 139). Pelo mesmo motivo o
      `AplicarResolvidosAsync` não o confirma quando o `eventos_resolvidos` do heartbeat traz a resolução do original
      (o ack sai igual, para a nuvem parar de mandar). Sem `rejeitado` a consultar, nenhuma chamada.
    - **Resposta**: `aplicado`/`descartado` passam pelo mesmo `AplicarResolvidosAsync` do heartbeat
      (`StatusEventoNuvem.ComoResolvido`: `aplicado` → `confirmado` com as versões; `descartado` guarda o resultado);
      `erro`/`retido` e o id que a nuvem não devolve não mudam a situação; desde o bloco G7 da Central (decisão 72) o
      `erro`/`retido` atualiza o `ultimo_erro` local com o motivo atual da nuvem (o vermelho da aba 4). **Nenhum ack**: a
      consulta é só leitura na nuvem, e a resolução repetida no heartbeat seguinte não tem efeito (o ack sai de lá).
    - **Falha**: o erro passa pelo `TratarErroAsync` de sempre (401 `TERMINAL_REVOGADO` grava o revogado, 403 suspende,
      rede conta para o offline) e a próxima consulta espera o backoff de 18.3 (5 s a 5 min, nunca menos que o
      `Retry-After`), sem tocar no push, no heartbeat e no pull.
    - Testes: `CicloOnlineTests.Eventos_status_resolve_os_rejeitados_sem_ack_ignora_erro_e_retido_e_repete_no_intervalo`
      (aplicado confirma com as versões, descartado guarda o resultado, retido intacto, o já descartado e o confirmado
      fora da consulta, a segunda consulta só com o que sobrou, nenhum ack no heartbeat) e
      `Eventos_status_so_sai_com_rejeitados_e_falha_espera_o_backoff_sem_parar_o_ciclo` e
      `Rejeitado_por_evento_divergente_fica_em_quarentena_fora_da_consulta_e_do_heartbeat` (fora da consulta, o
      `aplicado` do original no heartbeat com ack e sem confirmar, o outro rejeitado resolvido); `ContratosTests` (a fixture
      `eventos-status.resposta.json` ida e volta, a query com os ids e os limites de 1 a 200). A `ApiFalsa` responde a
      rota como a API (`SituacaoNaNuvem`, 400 fora de 1–200).
    - Fora deste bloco: o critério do PDV 30.7 "evento rejeitado em quarentena no status detalhado … quando o ERP
      reprocessa, o heartbeat o marca como confirmado" contra a API de verdade fica para o **C17**, junto do e2e do
      backup de 2 h: o servidor do e2e força a falha na nuvem (a referência excluída antes do push offline, que gera
      `REFERENCIA_INEXISTENTE`, ou a linha alterada por SQL), o roteiro confere a quarentena no status detalhado,
      reprocessa pela API do ERP e confere o `confirmado` no caixa. Até lá os dois lados estão cobertos isolados (o PDV
      na `ApiFalsa`, a API em `fila-decisao.test.ts`). Também fora: o relógio atrasado do 30.7 (o C16 não o cobre:
      decisão 60), lacunas (C15, decisão 59) e a recuperação e o backup (C17).
59. **Lacunas de sequência: procurar, declarar e liberar o reenvio** (bloco C15 da 1C; SYNC 7.4, 7.5, 8.6; PDV 30.2,
    31.3; README da API › decisão 140). Antes o `fora_de_ordem` só ficava em backoff para sempre.
    - **Procura** (`EnvioPush.ProcurarFaltantesAsync`, na mesma transação que grava os resultados do lote): no
      `fora_de_ordem`, as sequências de `proxima_sequencia_esperada` até a anterior à da frente são procuradas em
      `eventos_saida` como `confirmado` ou `rejeitado` com payload — a nuvem restaurada de backup as esqueceu (22.5) — e
      voltam a `pendente` (lote limpo, `ultimo_erro` = `EnvioPush.ReenvioLacuna`). Achada a esperada, o lote do
      `fora_de_ordem` também volta, sem espera, e tudo sai de novo em ordem já (contam em `Enviados`: o laço repete na
      hora). O que não existe mais é a **lacuna**: de a esperada até a anterior à primeira que o caixa tem
      (`LacunaEventos`, com a faixa no log crítico). O PDV não compacta payload (a regra dos 90 dias da 8.6 não se
      aplica ainda): confirmado sem payload não acontece.
    - **Lacuna a declarar** (`EstadoTerminalSync.Lacuna`, T39): a venda **nova** é recusada com a faixa
      (`ServicoVenda.MensagemLacuna`; a em andamento termina, como no 403 da empresa), a barra mostra "■ Lacuna de
      eventos X–Y — chame o supervisor (F11 › S)" e o push segue em backoff (o `fora_de_ordem` repetido não gira).
      Em **F11 › S** a linha da lacuna e o **F4** "Declarar a lacuna": com `pdv.config.fiscal` (sem liberação no
      catálogo: no perfil padrão, só do Master) o próprio operador declara; sem ela, o PIN de um supervisor que a tem
      (31.3, `PedidoLiberacaoViewModel` com a permissão; o motivo da liberação vai como `observacao`). A declaração
      (`ServicoSincronizacaoHttp.DeclararLacunaAsync` → `EnvioPush.DeclararLacunaAsync`) é um lote sem eventos com
      `declarar_lacuna` (motivo `banco_local_perdido`), sob o mesmo semáforo do push do laço (uma chamada de push por
      vez); aceita, a espera dos eventos em `erro_temporario` cai (`LiberarEsperaAsync`) e eles sobem já. A liberação
      vai para o `log_auditoria_local` (`liberacao`, com o supervisor e o motivo; sobe no `auditoria.registros`).
      Recusa da nuvem (`LACUNA_INVALIDA`: outro envio andou; `LIBERACAO_INVALIDA`: o supervisor não tem mais a
      permissão ou a loja do caixa na nuvem) ou sem conexão → mensagem na tela, nada muda. No `LACUNA_INVALIDA` a
      faixa é esquecida, a espera do `fora_de_ordem` cai (`EnvioPush.LiberarEsperaDaLacunaAsync`) e o push sai na
      hora, revelando a faixa certa — sem isso a lacuna só voltaria quando o backoff do evento da frente vencesse
      (até 10 min), com as vendas novas liberadas nesse tempo. Só online: declarar sem a nuvem não faz sentido.
    - **Lacuna recuperável** (eventos de uma lacuna já declarada, `lacuna_recuperavel` com a faixa em
      `resultado.lacuna`): o evento fica em backoff, como o `fora_de_ordem` (a 7.4 diz "volta a pendente"; sem espera o
      laço reenviaria a cada 500 ms), e a barra avisa "▲ Eventos da lacuna X–Y — liberação do supervisor" **sem**
      bloquear vendas (nada se perdeu: os eventos estão no caixa). O F4 de F11 › S libera o reenvio
      (`AutorizarRecuperacaoLacunaAsync`, sob o semáforo do push como a declaração: o resultado de um push em voo não
      grava o backoff por cima da espera liberada): `EnvioPush.RecuperacaoAutorizada` vai como `recuperar_lacuna` em
      todo lote enquanto o outbox tiver evento a enviar dentro da faixa (`EnvioPush.TemAEnviarNaFaixaAsync`) — a faixa
      pode ter até 5.000 sequências e o lote leva 50, e o supervisor libera uma vez só. Cai quando sai o último evento
      da faixa, com o outbox vazio ou com outra faixa (só vale para os placeholders que o supervisor viu). Na nuvem,
      cada lote gera o seu `LACUNA_RECUPERADA` e a sua tarefa de reprocessamento (README da API › decisão 140).
    - O aviso some no primeiro push que avança sem lacuna (ou com o outbox vazio). A lacuna fica só em memória; na
      abertura do app a espera dos eventos em `erro_temporario` por `fora_de_ordem`/`lacuna_recuperavel` (prefixos
      `EnvioPush.PrefixoForaDeOrdem` e `PrefixoLacunaRecuperavel` no `ultimo_erro`) cai e o primeiro push a revela já,
      e não só quando o backoff vencer (reabrir o app não escapa do bloqueio; o `Retry-After` e o backoff dos outros
      erros ficam como estão). A re-hidratação pelo `GET /sync/recuperar` antes de declarar (8.6, "tentar a
      reidratação") é do **C17**.
    - Testes: `LacunasTests` (a nuvem que recebeu e esqueceu — `ApiFalsa.EsquecerDesde` — reenvia os confirmados sem
      lacuna; sequências perdidas viram lacuna, a declaração libera a fila e a repetição não grava de novo; a lacuna vai
      até a primeira sequência que o caixa tem; o evento da lacuna declarada espera e reenvia com `recuperar_lacuna`; o
      ciclo bloqueia na lacuna, recusa declarar sem lacuna, declara com o supervisor e grava a liberação; o ciclo avisa
      a recuperável sem bloquear e a liberação reenvia; 120 eventos da faixa em vários lotes, todos com a liberação e
      uma liberação só; reabrir o app revela a lacuna sem esperar o backoff; o `LACUNA_INVALIDA` revela a faixa certa
      na hora), `LacunaTelasTests` (a venda nova recusada com a faixa, F11 › S com a linha e o F4, a liberação de
      CARLOS, a venda liberada; a recuperável não bloqueia a venda e é liberada pelo F4; CARLOS, que tem a permissão,
      declara pelo F4 sem PIN, com a recusa no diálogo) e `ContratosTests` (as três fixtures novas). A `ApiFalsa` imita
      a API: placeholders, `declarar_lacuna` só a partir da esperada e `lacuna_recuperavel`.
60. **Auditoria local `relogio_regrediu`** (bloco C16 da 1C; SYNC 12.3, 12.4; PDV 30.5; T9; README da API › decisão
    141). O C9 já gravava e enviava o `relogio_regrediu` do envelope (decisão 51); faltava a auditoria local que a 12.3
    pede. O `GravadorOutbox`, quando a monotonicidade não é aplicada (o evento anterior mais de 2 min à frente da hora
    corrigida), grava no mesmo commit do fato um `log_auditoria_local` `relogio_regrediu` (`GravadorOutbox.AcaoRelogioRegrediu`):
    `entidade = 'eventos_saida'`, `registro_id` = o evento, o operador e a sessão do fato, `localizacao = 'pdv.relogio'`,
    a hora corrigida do fato, a descrição com o recuo e, em `depois`, `evento_id`, `sequencia`, `tipo`, `ocorrido_em`,
    `ultimo_ocorrido_em`, `ocorrido_em_local`, `desvio_relogio_ms` e `recuo_ms` (as horas pelo `DataHoraUtcTexto.Formatar`,
    o formato canônico do PDV; o recuo na descrição pelo `GravadorOutbox.DuracaoLegivel`, com as faixas do
    `duracaoLegivel` do `@genesis/shared`, o mesmo texto dos alertas de relógio no ERP). **Uma por regressão** sem estado
    novo: só o evento que deixou de seguir o anterior é marcado — o seguinte já compara com ele e volta à monotonicidade
    normal. A ação entrou no catálogo da nuvem (`ACOES_AUDITORIA` e `CatalogosNuvem.AcoesAuditoria`, na mesma posição:
    o `Catalogos_do_pdv_sao_os_da_nuvem` confere a ordem), então sobe no próximo lote `auditoria.registros`; também a
    regressão detectada ao gravar o próprio lote de auditoria (o registro novo fica para o lote seguinte). Na nuvem, o
    evento marcado abre o `RELOGIO_SUSPEITO` informativo (12.4). Testes:
    `GravadorOutboxTests.Hora_do_envelope_e_monotonica_e_marca_relogio_regrediu_quando_nao_aplica` (uma auditoria com
    as horas e o recuo, nenhuma no evento seguinte, o registro no lote que chega à `ApiFalsa`),
    `GravadorOutboxTests.DuracaoLegivel_mesmas_faixas_do_shared` e
    `CicloOnlineTests.Catalogos_do_pdv_sao_os_da_nuvem`.
    - Fora deste bloco: o critério do PDV 30.7 "atrasar a hora do Windows em 5 dias com o terminal offline … gera a
      auditoria `relogio_retrocedido`" é do relógio de alta-água (`maior_hora_vista`, PDV 30.6) e do prazo de
      `pdv.dias_max_offline`, que o dono desligou (O18, D35): não é o `relogio_regrediu` e não entrou no C16.

61. **Backup local, "Restaurar backup" e a recuperação 22.1** (bloco C17 da 1C; PDV 32.2, 32.5; SYNC 5, 22.1, 22.2;
    O12 do dono, roadmap D41; T6, T7, T41–T45; README da API › decisão 142).
    - **Backup** (`Data/Backup/BackupLocal`): cópia pela API de backup online do SQLite para um temporário, com o
      `identidade_terminal.ultimo_backup_em` gravado **na própria cópia** (a prova de que nada se perdeu compara a hora
      do arquivo restaurado), num arquivo só (`journal_mode=DELETE`), gzip, nome temporário e renomeado no fim:
      `backup/pdv-AAAAMMDD-HHMMSS-fff-<motivo>.db.gz`; o sha256 sai do arquivo pronto. Depois, o banco em uso ganha o
      `ultimo_backup_em`, a cópia vai para a pasta secundária (`configuracao_terminal['backup.pasta_secundaria']`;
      falha só no `log_local`), numa subpasta com o `terminal_id` (a pasta de rede comum a vários caixas: cada um lista e
      retém só os seus), e a retenção roda nas duas pastas: tudo dos últimos 7 dias e o mais novo de cada semana até 4
      semanas (`OpcoesBackup`), só os arquivos com o nome do PDV e nunca o `antes-restauracao` (pode ser a única cópia
      do que o banco substituído não enviou; sai à mão, pelo suporte). Um backup por vez no processo. **Sem cifra até
      a 1D** (O12; a chave em custódia, SYNC 22.3, chega com o SQLCipher; decisão técnica T44).
    - **Quando** (`App/Servicos/ServicoBackup`): a cada 2 h com o caixa aberto (o laço confere de tempos em tempos a
      sessão aberta e o `ultimo_backup_em`, que sobrevive ao app fechado), logo depois do fechamento de caixa (em
      segundo plano, `ServicoCaixa.FecharAsync`) e ao fechar o aplicativo (`desktop.Exit`, fora da thread da tela e com
      prazo de 60 s, e a falha só no log): o **backup de saída** e o `encerramento.json` (`MarcadorEncerramento`, com o
      sha256 dele, na pasta de dados), só com o banco que passou pelo `InicializadorBanco` neste processo
      (`ServicoBackup.BancoConferido`): fechado na restauração automática ou no erro fatal, o banco corrompido não vira
      backup de saída nem troca o marcador do último encerramento bom. A inicialização apaga o marcador logo depois do `integrity_check` bem-sucedido (`InicializadorBanco`);
      com a integridade falha ele fica. Antes de migração continua o backup do `InicializadorBanco` (`.db` sem compactar,
      motivo `antes-migracao`). Falha de backup nunca para o caixa.
    - **Restaurar** (`Data/Backup/RestauracaoBackup`, tela `RestaurarBackupViewModel`): Ctrl+Alt+C no login (a
      configuração do terminal da Fase 1 começa por aqui) → a lista das duas pastas, do mais novo para o mais antigo; o
      Enter já confere o arquivo (`RestauracaoBackup.ConferirAsync`: extração, `integrity_check`, terminal), com o caixa
      funcionando, e o recusado fica na lista sem parar nada → a liberação de quem tem `pdv.config.terminal` (usuário e
      PIN, `PermissoesPdv.ConfigTerminal`) → digitar `RESTAURAR` (com eventos ainda não enviados no banco em uso, a tela
      mostra quantos — eles não estão no backup e ficam só no `antes-restauracao` — e exige `RESTAURAR <quantidade>`) →
      o ciclo de sincronização para, o backup periódico e o de saída ficam suspensos (o de saída gravaria o
      `ultimo_backup_em` no arquivo restaurado) → Enter fecha e reabre o app (`ShellViewModel.AoReiniciar`: um processo
      novo e este sai). A falha depois de parar (o arquivo que sumiu, o disco) também termina no reinício: sem
      sincronismo nem backup, o caixa não volta ao login. Com o banco que falhou no `integrity_check`, a mesma tela abre sozinha, sem a liberação (não há
      banco para conferir o PIN) e sem voltar ao login; sem backup, a tela de erro com a pasta. A restauração extrai para
      um temporário e confere (`integrity_check`, identidade presente, o mesmo terminal do banco em uso — com ele
      corrompido, o da leitura direta da linha de `identidade_terminal`, sem o `integrity_check`, quando ela sai); guarda o banco em uso (`antes-restauracao` em `backup/`; ilegível, `pdv.db.corrompido-…` ao lado);
      grava no arquivo restaurado, por SQL direto (o backup pode ser de um schema anterior, migrado na abertura),
      `restaurado_em`, **o token do banco em uso** no lugar do antigo (T44: o do backup pode já ter sido rotacionado;
      com o banco corrompido, o da leitura direta; se nem ela sai, fica o do backup — rotacionado depois dele, a nuvem
      o aceita como anterior por 7 dias, com o alerta `TOKEN_ANTERIOR_REUTILIZADO`, e depois o terminal pede nova
      ativação), a
      `configuracao_terminal['restauracao.pendente']` (`RestauracaoPendente`: quando, o arquivo, a sequência dele, o
      `ultimo_backup_em` e se o `encerramento.json` conferia) e a auditoria local `restaurar`; e troca o `pdv.db`
      (o `-wal`/`-shm` do antigo saem antes). Nada é apagado.
    - **Reidratação** (`Sync/Recuperacao/ReidratacaoLocal`): no handshake, com a regressão, com o `409
      REGRESSAO_DETECTADA` do push (o laço refaz o handshake na hora, desde a anterior à sequência recusada) ou com a
      restauração pendente (desde a sequência do arquivo). Primeiro, numa transação, a pendência
      (`configuracao_terminal['reidratacao.pendente']`: o `desde`, a regressão, o início), os eventos ainda a enviar acima
      de `desde` — os do modo restaurado — numa sequência negativa provisória, e `sequencias_locais.evento` até a
      `ultima_recebida` do estado. Enquanto a pendência (ou um evento com sequência ≤ 0) existir, o push não manda nada
      (`DesfechoPush.ReidratacaoPendente`, também com o app reaberto: o evento novo subiria na frente dos deslocados e a
      nuvem veria uma lacuna falsa), e o handshake, refeito com backoff, retoma desde o `desde` gravado, com a regressão
      dela; o evento do caixa gravado no meio (a venda que termina, a sangria, o fechamento, a auditoria) cai acima do
      que a nuvem tem, nunca numa sequência que uma página vai gravar. Depois uma transação por página de 50 do `GET /sync/recuperar`: o evento que o banco tem fica com
      a sequência e a situação da nuvem, o que não tem é gravado com o mesmo id, a mesma sequência e o payload
      (`aplicado` → `confirmado`; `erro`/`retido`/`descartado` → `rejeitado`, como no push) e os fatos voltam às
      tabelas de movimento pelos nomes de coluna do payload (`ReidratacaoLocal.Tabelas`: sessão, movimentos e
      fechamento do caixa, venda com itens, pagamentos, parcelas, PIX e liberações, devolução de cascos); a linha
      parcial (fechamento, cancelamento) só atualiza a que existe; o documento de venda troca as linhas filhas da venda
      em andamento do backup, e a venda que a nuvem já tem encerrada não volta para a tela; o placeholder de lacuna (T7)
      e o evento sem payload só ocupam a sequência; a sequência local acompanha a `ultima_recebida` de cada página. No
      fim, numa transação, os provisórios e os gravados no meio vão, na ordem em que foram gerados, para depois da
      última sequência da nuvem (T42), `sequencias_locais.evento` fica no último deles e a pendência é apagada. Repetir
      não muda nada; interrompida, a seguinte recomeça do mesmo ponto e pula o que já gravou. Com regressão, as vendas
      ficam bloqueadas até terminar; interrompida na abertura, a tela "Recuperando os dados do caixa…" liga o ciclo
      online e vai sozinha para o login quando o handshake seguinte termina. Restaurado sem regressão, a falha só adia
      (o caixa segue no modo restaurado, com o envio parado). Com o `/sync/estado` recusado pela empresa suspensa (403),
      a regressão do push ou a pendência reidratam assim mesmo (o `recuperar` responde na suspensão, T41; a
      `ultima_recebida` vem das páginas) e o push volta; o salto fica para o handshake depois da reativação, com as
      vendas bloqueadas pela regressão até lá. Ficam de fora a auditoria (já na nuvem), os cascos descontados na venda (tabela só
      local, sem payload: a reimpressão da venda recuperada sai sem a linha do desconto pelos cascos) e o snapshot.
    - **Salto** (`RegraRestauracao`, T43): depois da reidratação, regressão, perda provável (sequência ou numeração
      local abaixo do que a nuvem sabe) ou restauração sem a prova → venda e vale em `max(local, numeracoes) + 1000`
      (`SaltoNumeracao`); a prova (backup de saída com o marcador conferido, nenhum heartbeat depois do
      `ultimo_backup_em` do arquivo, números locais ≥ os da nuvem) dispensa. Na perda provável de eventos, a sequência
      local vai até a `ultima_sequencia_gerada` informada: os perdidos viram a lacuna que o supervisor declara (C15). O
      **modo restaurado** offline salta +1000 sobre o local na primeira reserva de venda (`RepositorioVendas`, na mesma
      transação; uma vez, `salto_aplicado_em`); o handshake depois só salta de novo se a nuvem conhecer número acima do
      local. A restauração pendente é apagada e o desfecho vai para o `log_local`. NFC-e é da 1D.
    - **Lacuna** (T45): a re-hidratação antes de declarar (SYNC 8.6/22.2) não entra: a nuvem espera a sequência `de`,
      então não tem nada da faixa.
    Testes: `BackupLocalTests` (o arquivo compactado, íntegro e com o próprio `ultimo_backup_em`, a cópia secundária na
    subpasta do terminal e a secundária fora do ar, a pasta de rede de dois caixas sem misturar lista nem retenção, a
    retenção, o `antes-restauracao` fora dela, o marcador apagado só com o banco íntegro, a restauração com o banco em
    uso guardado, o token atual e a pendência, o token do banco corrompido pela leitura direta, a conferência sem tocar
    em nada e com os não enviados contados, as recusas do arquivo inválido e do outro terminal, o backup de saída
    conferido e o salto offline de uma vez), `RecuperacaoTests` (a regressão que recria caixa e venda, com os eventos na
    situação da nuvem e o placeholder, salta e repete sem duplicar; páginas de 50 com a terceira caindo e a repetição;
    o restaurado com eventos offline renumerados depois dos da nuvem e enviados; a reidratação interrompida com o push
    parado, também com o app reaberto, e o evento novo enviado só depois dos deslocados; o evento do caixa no meio da
    regressão interrompida acima da nuvem; a empresa suspensa que reidrata depois do 409 do push; a prova, o heartbeat
    depois do backup e o salto offline suficiente; a perda provável), `CicloOnlineTests` (a regressão bloqueada sem o `recuperar` e
    liberada com ele; o 409 do push que reidrata e manda o evento do caixa na sequência nova), `ContratosTests`
    (`recuperar.resposta.json`), `RestaurarBackupTelasTests` (o periódico com o caixa aberto e o de saída com o
    marcador; o periódico só com o caixa aberto e depois de vencer o intervalo (`DevidoAsync`); Ctrl+Alt+C com a
    liberação recusada para MARIA e aceita para CARLOS, a confirmação exata, o app reaberto que salta a primeira venda;
    o backup de outro terminal recusado sem parar o sync nem o backup; a falha depois de parar que termina no
    reinício; os não enviados que exigem `RESTAURAR <quantidade>`; a reidratação interrompida na abertura que liga o
    ciclo e vai sozinha ao login; o banco corrompido que abre a restauração sozinho e não vira backup de saída),
    `CaixaTelasTests` (o backup do fechamento) e o e2e `RecuperacaoBackupTests` contra a API de verdade (o critério do
    roadmap: o backup de 2 h restaurado, a regressão detectada — o motivo `regressao` no `log_local`, e não só a
    restauração pendente —, a reidratação das duas vendas e da sangria, a sessão que continua, a venda nova com o
    número saltado e o ERP com as quatro, sem repetir, no quarto caixa da loja Treino).
    - Fora deste bloco: a cifra do backup e a chave em custódia, a "Recuperar dados de terminal antigo" (22.3), o
      `PERDA_PROVAVEL` (22.4), a NFC-e (série nova ou +500), as demais telas do Ctrl+Alt+C e a pasta secundária
      editável pela tela (por ora só a chave).

### Implantação do piloto (PDV)

62. **Instalador do Windows, pacote `.deb` e versão única** (implantação I3; PDV 5.1, 32.6, 32.7; SYNC 17.3 e 23,
    cenário 13; D21; passo a passo do dono em "Instalar na loja").
    - **Build de produção sem demonstração:** já era assim para os operadores (`ModoDemonstracao=false` em todo
      `dotnet publish`), mas o **F8** do assistente ainda ativava um terminal de demonstração sem catálogo nem
      operadores — no caixa da loja, um beco sem saída. Agora o F8, o botão e a dica do rodapé só existem com
      `MODO_DEMONSTRACAO` (`ConfiguracaoBuild.ModoDemonstracao`, `AtivacaoViewModel.PermiteDemonstracao`). O CI confere o
      executável publicado pelo `GenesisPDV --info-build` (`modo_demonstracao: false`) antes de empacotar e de novo
      depois de instalar.
    - **URL padrão da API no build:** propriedade MSBuild `GenesisUrlApiPadrao` (padrão `https://api.genesispdv.com.br`,
      só `https://`, conferida antes de compilar) gravada como `AssemblyMetadata` e lida por `ConfiguracaoBuild`; os
      instaladores do CI e do release saem com a do piloto, `https://api.grupoicebeer.com.br` (o domínio da implantação
      I1, DNS criado em 03/11/2026), trocável pela variável do repositório `PDV_URL_API_PADRAO`. `GENESISPDV_API`
      continua sobrepondo e o campo continua editável no assistente.
    - **Versão única:** a `<Version>` do `Directory.Build.props` passou de `0.1.0` a **`0.9.0`**: SemVer pré-1.0 durante o
      piloto, sem sufixo de pré-lançamento — o `VersionInfo` do Windows
      só aceita números e o `versao_app` é comparado pela nuvem (`VersaoApp.Comparar`, a mesma regra do
      `compararVersoes` da API). A tag `pdv-vX.Y.Z` sobrepõe no release (`-p:Version`, só `X.Y.Z`, com aviso quando
      difere da do arquivo). Nome do instalador, rodapé do login e do assistente e `versao_app` mostram a mesma.
    - **Instalador (Inno Setup 6.3+, `instalador/windows/GenesisPDV.iss`):** por máquina (administrador), só x64,
      Windows 10 22H2 (`MinVersion=10.0.19045`) ou mais novo; o executável único em `{autopf}\GenesisPDV`;
      `%ProgramData%\GenesisPDV\{dados,backup,logs,impressao}` (as pastas do `CaminhosPdv`) com **MODIFICAR para
      Usuários** (`users-modify`, o PDV roda com a conta comum); atalhos no menu Iniciar e na área de trabalho;
      "Iniciar com o Windows" **marcada por padrão** (PDV 5.1) em `HKLM\...\Run` para quem entrar, e desmarcada numa
      reinstalação a entrada sai; o "Abrir agora" do fim roda com a conta de quem chamou o instalador
      (`runasoriginaluser`: a DPAPI da ativação é da conta, D21); ícone, `VersionInfo*` e mensagens em português. O
      `AppId` é fixo: a versão nova instala por cima e mantém banco, backups e ativação. Desinstalar não apaga
      `%ProgramData%\GenesisPDV` e diz onde os dados ficaram. Sem regra de firewall (o PDV só faz saída HTTPS).
      Versão **mais antiga** por cima da instalada (a `DisplayVersion` do registro de desinstalação): o
      `InitializeSetup` do `.iss` pergunta com "Não" como padrão e, em silêncio, desiste sem mudar nada.
    - **Outra conta do Windows abre o caixa:** o banco é da máquina e o `Run` em HKLM abre o PDV para quem entrar, mas o
      token está na DPAPI CurrentUser da conta que ativou (no Linux, na chave de `~/.config` dela). Antes, a
      `CryptographicException` do `CofreToken` escapava do handshake e do `ShellViewModel.IniciarAsync` (que o `App` não
      aguarda) e a janela ficava vazia. Agora o cofre a troca por `TokenIlegivelException`, o handshake devolve
      `DesfechoHandshake.ContaDiferente` (o ciclo não liga, nada sobe nem desce, o banco fica como está) e a tela
      **"Caixa ativado com outra conta"** diz com qual conta entrar — gravada na ativação em
      `configuracao_terminal['ativacao.conta']` (`DOMÍNIO\usuário`; num banco ativado antes disto, a tela diz "outra
      conta"). Não há reativação por cima (a nova ativação começa com um banco novo e as pendências só sobem pela conta
      certa: suporte). Qualquer outra falha na abertura vira a tela de erro "O caixa não conseguiu abrir" com a pasta
      dos logs (nunca mais a janela vazia), e o `App` registra a Task da abertura. **Padrão até a confirmação do dono:
      o `Run` continua em HKLM** (abre para qualquer conta, e a outra conta vê a explicação) em vez de HKCU só da conta
      que ativa, que o instalador elevado nem sempre consegue gravar na conta certa (o administrador que digita a senha
      pode ser outro).
    - **PDV aberto na atualização:** o app prende o mutex `Global\GenesisPDV.Instancia` (`InstanciaUnica`) com
      permissão de sincronizar para Todos (o instalador elevado pode ser de outra conta de administrador) e o `.iss`
      procura o mesmo nome (`AppMutex`): achando o PDV aberto, pede para fechá-lo **pelo próprio programa** — a saída
      normal faz o backup de saída e o `encerramento.json` (decisão 61); `CloseApplications=no`, então o instalador
      nunca fecha o processo. Em modo silencioso ele desiste (código ≠ 0) sem trocar o exe. O mesmo mutex é a "segunda
      instância não abre" da SYNC 23 (cenário 13): o segundo PDV avisa "já está aberto" (caixa de mensagem no Windows)
      e sai com o código 2; o processo do reinício depois de restaurar um backup (`--reinicio`, C17) espera até 90 s o
      anterior soltar. No Linux, falha ao criar o mutex (arquivo de outro usuário) só vai para o log: a trava nunca
      impede o caixa de abrir.
    - **Assinatura:** opcional, só no workflow `pdv-release` (`signtool` no exe e o `SignTool` do Inno no instalador e
      no desinstalador, SHA-256 com carimbo de tempo); o CI de PR e da `main` gera sem assinar. Os segredos
      `PDV_CERT_PFX_BASE64` e `PDV_CERT_SENHA` ficam no **ambiente `release-pdv`** (regra de implantação: `main` e tags
      `pdv-v*`, revisor obrigatório recomendado, tags `pdv-v*` protegidas por ruleset — "Gerar o instalador e publicar
      uma versão"); segredo do repositório chegaria a qualquer workflow de qualquer branch de quem tem escrita. Só o job
      do Windows de uma publicação usa o ambiente. No script, os dois saem do ambiente do processo antes do
      `dotnet publish` (nenhum filho os herda), o Inno Setup vem num passo anterior sem segredos e numa versão fixa do
      Chocolatey (`6.4.3`, nunca "a mais nova"), e a senha nunca vai para linha de comando nem para a saída do ISCC: o
      `.pfx` entra em `Cert:\CurrentUser\My` só durante a geração e o `signtool` assina por `/sha1 <impressão
      digital>`; o certificado e a chave saem no fim. **Padrão até a confirmação do dono: sem certificado** (é uma
      compra do dono) — o SmartScreen mostra "O Windows protegeu o computador" e o README ensina "Mais informações ›
      Executar assim mesmo". Num **Windows 11 novo com o Controle Inteligente de Aplicativos ligado**, porém, o
      executável sem assinatura é bloqueado sem essa opção (o README ensina a desligar o recurso, o que em algumas
      versões não se desfaz sem reinstalar o Windows): para esses PCs o certificado é **pré-requisito prático**
      (padrão até a confirmação do dono: sem certificado, com o passo a passo do README).
    - **Publicação:** só de commit da `main` (à mão, só rodando na `main`); a tag `pdv-vX.Y.Z` que já existe tem de
      apontar para o commit da execução (senão recusa: os binários de uma tag nunca mudam, suba a versão); um release que
      já tem arquivos só é refeito com "substituir" marcado e a tag no mesmo commit (upload interrompido), nunca com
      `--clobber` por padrão.
    - **`.deb` (`instalador/linux`):** `/opt/genesispdv/GenesisPDV`, `/usr/bin/genesispdv`, `.desktop` e ícone;
      `postinst` cria o grupo de sistema `genesispdv` e `/var/lib/genesispdv` (+ `backup`, `impressao`) e
      `/var/log/genesispdv` com `root:genesispdv 2770` (o setgid mantém o grupo); quem opera entra no grupo, e quem não
      está nele cai em `~/.local/share/genesispdv` como antes. O setgid passa o grupo, mas não a escrita: o PDV aplica
      `umask 007` no início (`PermissoesGrupo.AplicarUmask`, no Linux) e dá `g+rw` ao `pdv.db`, ao `-wal`/`-shm` e aos
      backups numa pasta com escrita do grupo (o SQLite cria com `0644` qualquer que seja a umask), então outra conta do
      grupo abre o mesmo banco e escreve no mesmo log do dia em vez de cair em "attempt to write a readonly database".
      A chave do token continua **por usuário** (`~/.config/genesispdv`, D21, o par da DPAPI CurrentUser): o pacote não
      gera `/etc/genesispdv/chave_terminal`, que o `ProtetorArquivo` exige `0600` e o caixa (outra conta) não leria; por
      isso o caixa usa **sempre a mesma conta do Linux**, e outra conta vê a tela "Caixa ativado com outra conta".
      `remove` e `purge` mantêm os dados.
      `Depends` com as alternativas de ICU/OpenSSL de Debian 12 e Ubuntu 22.04/24.04. O `Maintainer` é
      `Genesis <suporte@genesispdv.com.br>` (**padrão até a confirmação do dono**; `GENESISPDV_DEB_MANTENEDOR` troca).
      AppImage fica como próximo passo (as lojas são Windows).
    - **Versão mínima (PDV-1):** o PDV já gravava o `versao_minima` do handshake e do heartbeat em
      `estado_conexao.versao_minima_app` sem mostrar nada. Agora o login avisa em âmbar ("A nuvem pede o GenesisPDV X
      (este é o Y). Instale o GenesisPDV X ou mais novo pelo instalador (GenesisPDV-Setup-X.exe), por cima deste: …"),
      e a recusa `426`/`PROTOCOLO_NAO_SUPORTADO` da ativação e o bloqueio de protocolo do handshake dizem o mesmo
      (`MensagensAtivacao.ComoAtualizar`; na recusa da ativação, sem "a ativação continua", que ainda não existe, e com
      "Depois, abra o GenesisPDV e faça a ativação"). Só avisa: a carência de 3 dias e a atualização obrigatória no login da
      PDV 32.6 vêm com a atualização automática (PDV-2), sem bloquear a subida dos eventos.
    - **CI** (`.github/workflows/ci.yml`, job do PDV): no Windows, `gerar-instalador.ps1` (publica com a versão e a
      URL, confere o `--info-build`, exige que a publicação seja só o `GenesisPDV.exe`, instala/atualiza o Inno Setup
      pelo Chocolatey, compila o `.iss`, grava o `.sha256`) e o `testar-instalador.ps1` de verdade no runner: instala em
      silêncio e confere exe, as cinco pastas com MODIFICAR para Usuários (SID `S-1-5-32-545`), atalhos, a entrada do
      `Run`, o registro de desinstalação com a versão e o `--info-build` do exe instalado; abre o PDV instalado **com os
      caminhos da loja** (sem `GENESISPDV_DADOS`) até "Banco local pronto" no log de `ProgramData\GenesisPDV\logs` e
      confere o `pdv.db` em `ProgramData\GenesisPDV\dados`; com ele aberto, o instalador por cima desiste com o aviso
      do `AppMutex` no log e o exe não muda; fechado, reinstala por cima (o `pdv.db` com o mesmo sha256, um marcador e
      "Iniciar com o Windows" ficam) e o PDV reabre com o mesmo banco; com a `DisplayVersion` trocada para `99.0.0`, o
      instalador (mais antigo) desiste sem mexer no exe nem no banco; desinstala em silêncio e confere que o app, os
      atalhos, o `Run` e o registro saíram e o `pdv.db` e o marcador ficaram. Artefato `GenesisPDV-Setup` (exe + `.sha256`). No Linux,
      `gerar-pacote.sh` + `testar-deb.sh`: `sha256sum -c`, `dpkg-deb --field/--contents`, `apt install`, grupo e
      pastas `2770`, `--info-build`, o PDV aberto por um usuário do grupo (`sg`) com o banco em `/var/lib/genesispdv`,
      o `pdv.db` e o log do dia `660`, uma **segunda conta do grupo** abrindo o mesmo banco e escrevendo no mesmo log sem
      "readonly database", `dpkg --remove`/`--purge` mantendo banco e logs; artefato `GenesisPDV-deb`. O artefato antigo `GenesisPDV-win-x64`
      (só o exe) saiu. **Release** (`.github/workflows/pdv-release.yml`): tag `pdv-v*` ou manual; gera e testa os dois
      como o CI e cria o GitHub Release com o `.exe`, o `.deb` e os `.sha256` (os artefatos baixados pelo
      `gh run download`, conferidos por `sha256sum -c`; as recusas do item "Publicação"); nenhum segredo novo
      obrigatório.
    - **Ícone:** `src/GenesisPDV.App/Assets/genesispdv.ico` (o "G" do favicon do ERP, 16–256 px) no exe
      (`ApplicationIcon`), na janela, no instalador e no desinstalador; o PNG de 256 px no `.deb`.
    Testes: `InstalacaoTests` (a URL do `AssemblyMetadata` do build e a de um assembly com a do piloto, a variável que
    sobrepõe; a versão igual à do `Directory.Build.props` e o `--info-build`; a comparação de versões com os casos da
    API; um PDV por computador, o segundo recusado e o reinício que espera o anterior; o F8 e o botão no build de
    desenvolvimento e, com `permiteDemonstracao: false` — o ramo do executável publicado —, nem F8, nem botão
    `BotaoDemonstracao`, nem dica no rodapé em nenhum passo; o aviso de versão mínima no login, que não impede a
    entrada; o caixa aberto por outra conta, com um protetor que recusa, na tela "Caixa ativado com outra conta" com a
    conta da ativação e sem nenhum `/sync/estado`; a falha inesperada na abertura na tela de erro; o banco migrado por
    uma versão mais nova recusado sem backup de saída), `AtivacaoTests` (a recusa 426 com o instalador da versão
    mínima, sem prometer que "a ativação continua"), `CicloOnlineTests` (o handshake com o token de outra conta —
    chave de outro usuário e `CryptographicException` da DPAPI — vira `ContaDiferente` com a conta gravada, ou sem ela
    num banco antigo, sem lançar), `InicializacaoTests` (o banco com uma migração desconhecida recusado sem tocar no
    histórico, no marcador nem na pasta de backup; no Linux, o `pdv.db`, o `-wal`/`-shm` e o backup com `g+rw` numa
    pasta `2770` e intocados na pasta do usuário). O que só o Windows prova (instalação, ACL, atalhos, `Run`, `AppMutex`,
    desinstalação) roda no CI Windows; o `.deb` também foi instalado, aberto e removido numa máquina Linux.
    - Fora deste bloco: impressora e gaveta reais (I4), a atualização automática com canais e pacote assinado
      (Velopack, PDV-2), o AppImage, a hospedagem do instalador em `download.grupoicebeer.com.br` (infra da VPS, outro
      branch), a regra de firewall (desnecessária) e a conta de serviço do Windows com a chave CNG/TPM (SYNC 3.6, depois
      do piloto).

63. **Impressora térmica e gaveta reais** (implantação I4; PDV 6, 6.2, 6.3, 19, 21.4, 22.2, 32.7; dono, 03/11/2026 —
    "I4 – impressora e gaveta"; passo a passo em "Configurar a impressora").
    - **Perfis** (`Hardware/Impressora/PerfilImpressora`): Epson TM-T20 (II/III/X) e TM-T88 (V/VI) com `ESC t 3` = PC860,
      `2` = PC850 e `16` = WPC1252 e o QR nativo (`GS ( k` modelo 2, correção M); **Bematech MP-4200 TH em modo ESC/POS**
      com `ESC t 3`/`2` (a numeração da Epson, conferida no manual de programação rev. 1.0, cap. 4; no modo ESC/Bema
      seria `4` = PC860), sem WPC1252 e **sem QR nativo** (o `GS ( k` dela só tem PDF417: o QR sai como imagem
      `GS v 0`, gerada pelo QRCoder); "Genérica ESC/POS" como a Bematech (o mais aceito). Página padrão **CP860** em
      todos (a 6.9 da spec pede acentos em CP860 na TM-T20); a página que o modelo não tem é recusada na tela. O perfil
      ESC/Bema nativo não entrou (a MP-4200 TH muda de modo pelo utilitário; um perfil a mais só dobraria os testes).
      Corte: `ESC d <linhas_avanco>` + `GS V 1` (parcial) / `GS V 0` (total) / nada (sem corte) — a função A do `GS V`,
      igual nas duas marcas (a Bematech não tem o `GS V 65`). Gaveta: `ESC p m t1 t2` (pino 2 → `m = 0`, 5 → `m = 1`;
      `t1` = pulso/2, `t2` = 250 = 500 ms).
    - **Documento canônico e adaptação na hora de imprimir:** os layouts (`ConstrutorEscPos`) continuam gerando o mesmo
      formato (PC860, `GS V 66`, QR nativo), que é o gravado na `fila_impressao`; o `AdaptadorEscPos` traduz para o
      perfil e a configuração no envio (recodifica o texto, troca o `ESC t`, o corte e o QR e **retira todo `ESC p`**).
      Assim a reimpressão (22.2) e a nova tentativa de um trabalho antigo saem certas depois de trocar a impressora, e a
      impressora simulada (`.bin`/`.txt`) segue mostrando o mesmo texto. As colunas (48 no 80 mm, 32 no 58 mm) são as do
      papel no momento do documento (o `EmissorNaoFiscal` as lê a cada venda); o texto maior que a bobina **quebra na
      palavra** e o valor encostado à direita nunca é partido; o relatório de fechamento divide as colunas de valores pela
      largura quando cada valor cabe com um espaço antes (80 mm) e, senão (58 mm com o calculado), põe Calculado, Contado e
      Diferença um por linha; o avanço fixo antes do corte saiu dos layouts (vale o `impressora.linhas_avanco`, padrão
      4). Todo caractere de controle do texto (descrição de produto ou nome de cliente vindo do ERP, observação) vira
      espaço no `ConstrutorEscPos`, e o adaptador descarta byte de controle solto (um trabalho antigo da fila): só o PDV
      emite comandos — um `DLE DC4` (pulso da gaveta em tempo real) numa descrição abriria a gaveta desligada, e um
      `GS ( k` engoliria o resto do cupom.
    - **Colunas por modelo** (`PerfilImpressora.Colunas80/Colunas58`, fonte A 12 × 24, a do `ESC @`): 48/32 na TM-T20,
      na MP-4200 TH e na Genérica (576 pontos no 80 mm; no 58 mm a TM-T20 tem 35 e as bobinas comuns, 384 pontos = 32) e
      **42/30 na TM-T88 V/VI** (180 dpi: 512 e 360 pontos; ficha da Epson "80 mm: 42/48/56, 58 mm: 30/36/40", os maiores
      em outras fontes, que o PDV não usa). `impressora.colunas` grava as do modelo e a leitura volta ao papel (até 35 =
      58 mm); a tela mostra as colunas abaixo do papel. O QR em imagem (360/300 pontos) cabe na menor largura de cada papel.
    - **Transportes** (`Transportes.cs`, todos com falha virando `FalhaImpressoraException`): `TransporteSpoolerWindows`
      (`OpenPrinter`/`StartDocPrinter` com `RAW`/`WritePrinter` do `winspool.drv`, e a lista de impressoras pelo
      `EnumPrinters` nível 4) — **o padrão da loja** (o driver do fabricante instalado, USB); `TransporteTcp` (9100,
      4 s para conectar e enviar, fora da thread da tela); `TransporteSerial` (`System.IO.Ports`, 8N1, DTR/RTS ligados, por
      uma `IPortaSerial` que os testes simulam; serve à COM virtual do USB); `TransporteDispositivo` (`/dev/usb/lp0` no
      Linux, grupo `lp`). A `ImpressoraArquivoSimulada` continua como a conexão "Simulada", padrão do build de
      desenvolvimento; no build da loja, sem configuração, a conexão é **nenhuma**. A situação (DLE EOT) não é lida.
      - **Spooler sem fila escondida:** o `WritePrinter` só grava no spool — com a impressora desligada, sem papel ou
        offline ele dá certo e o Windows imprimiria tudo sozinho quando ela voltasse (cupom de cliente que já foi embora,
        em dobro com a reimpressão). Antes do envio, `GetPrinter` nível 2 (`Status` sem papel/tampa/atolada/offline/não
        disponível/pausada/erro e o atributo `WORK_OFFLINE`) recusa o documento; depois do `EndDocPrinter`, o `JobId` do
        `StartDocPrinter` é acompanhado pelo `GetJob` (a cada 200 ms) até sair da fila; com erro, sem papel, offline,
        excluído ou parado mais de `Transportes.TempoFilaWindows` (10 s), `SetJob(JOB_CONTROL_DELETE)` e
        `FalhaImpressoraException` (`falhou` na fila do PDV). Falha no `StartPagePrinter`/`WritePrinter`/`EndPagePrinter`/
        `EndDocPrinter` (os retornos agora são conferidos) chama o `AbortPrinter`: o pedaço gravado nunca sai no papel.
        Limite que sobra: o driver sem comunicação bidirecional que aceita o documento num buffer próprio parece impresso.
        A tradução da situação para o operador (`SituacaoSpooler`) fica fora da classe com P/Invoke e tem teste em
        qualquer sistema.
      - **Tempo limite em todo envio** (`ImpressoraEscPos.EnviarBrutoAsync`, `WaitAsync` com
        `Transportes.TempoEnvio`): rede e dispositivo 8 s, spooler 18 s (inclui a espera da fila), serial pelo tamanho.
        O transporte preso numa chamada bloqueante (o `write()` do `usblp` sem papel ou com a tampa aberta, o spooler de
        um servidor de impressão que caiu, a impressão direta com a impressora desligada) vira `FalhaImpressoraException`
        e a venda segue — a gaveta, a faixa e o sync rodam, a tela não fica "ocupada" para sempre —, mesmo que a thread
        dele continue presa até o sistema a soltar.
      - **Serial pelo tamanho:** `WriteTimeout` = o tempo da linha (10 bits por byte) com 50% de folga + 4 s
        (`Transportes.TempoSerial`); o QR em imagem da Bematech (cerca de 15 KB) leva uns 15 s a 9600 baud e com os 4 s
        fixos saía sempre cortado.
      - **Dispositivo só de impressora:** o caminho é texto livre da tela, então só vale no Linux e só dentro de `/dev`
        (`usb/lpN`, `lpN`, `ttyUSBN`, `ttyACMN`; o link vale pelo destino), conferido ao salvar e de novo antes de abrir
        (`TransporteDispositivo.Validar`). Um arquivo comum — o `pdv.db` (o `FileShare.ReadWrite` não conflita com os locks
        do SQLite), um backup, o `encerramento.json` — nunca é aberto para escrita; só o root cria arquivo em `/dev`. No
        Windows a conexão é recusada na tela e no transporte.
    - **Fila e falha** (`ServicoImpressao`, o único caminho de impressão do caixa e da venda): o trabalho é gravado antes
      de ir à impressora; a falha fica `falhou` com o erro e o aviso de sempre ("… não impresso — ficou na fila"), sem
      travar nem desfazer nada; **sem impressora**, o trabalho fica `cancelado` ("sem impressora configurada") — o
      conteúdo serve à reimpressão, a fila e o `fila_impressao_pendentes` do heartbeat não crescem e não há aviso por
      venda, só o "🖶 Sem impressora" discreto na barra — salvo no que o operador pediu de propósito: o F4 do PIX e a
      reimpressão dizem "Sem impressora configurada neste caixa" (antes a tela dizia "enviado"/"reimpressa" sem nada ter
      saído; `ServicoImpressao.ImprimirAsync(semImpressora:)`). A **cobrança PIX** que falha fica `cancelado` com o erro
      (`novaTentativa: false`): fora do F7, do `fila_impressao_pendentes` e do "Descartar" — o QR de uma venda encerrada
      nunca sai horas depois. Nova tentativa **manual** (F7 na configuração: do mais antigo ao
      mais novo, para na primeira falha) e F8 para descartar: reimprimir sozinho minutos depois tiraria cupom de cliente
      que já foi embora.
    - **Gaveta** (`ServicoGaveta`; dono): **desligada por padrão** e, desligada, nenhum `ESC p` sai — nem pela
      simulada; ligada, abre **só** na finalização com algum pagamento de forma "Abrir gaveta" (o troco sozinho deixou de
      abrir: ele só existe em forma "dá troco", e a decisão do dono fala das formas) e pela abertura avulsa **F11 › 9**
      com `pdv.gaveta.abrir_avulsa` (nova em `PermissoesPdv`, já no catálogo do shared; fora do perfil do operador — o
      supervisor libera), motivo obrigatório e a auditoria `gaveta_aberta` (no catálogo da nuvem) com quem liberou e a
      sessão, gravada **antes** do pulso (se a auditoria falhar, a gaveta não abre; se o pulso falhar depois, o log local
      registra). O **F6 Abrir gaveta (teste)** da configuração também manda o pulso real — e a tela abre com o caixa
      aberto (F11 › 8) —, então grava a mesma `gaveta_aberta` antes do pulso (motivo "teste na configuração do terminal",
      quem está na tela, quem liberou, a sessão do caixa). Abertura de caixa, sangria, reforço, fechamento e a devolução em dinheiro do cancelamento, que a 19.4
      listava, **não abrem**: o dono decidiu "só nas formas com abre gaveta e por comando manual". Ficou a chave
      `gaveta.abre_nos_movimentos` para quem quiser a 19.4 inteira — **padrão até a confirmação do dono: não**. Sem
      impressora, a gaveta (que é pela impressora) também não abre. Gaveta em porta serial própria e sensor: depois.
    - **Configuração do terminal** (desde o G3 da Central, decisão 68: aba 3 "Impressora e gaveta", `AbaHardwareViewModel`;
      o que segue continua igual): **Ctrl+Alt+C** no login (usuário e PIN de quem tem
      `pdv.config.terminal`) e **F11 › 8** com o caixa livre (o operador com ela ou a liberação do supervisor). Modelo,
      conexão (lista das impressoras do Windows / IP e porta / COM e velocidade com as portas encontradas / dispositivo),
      papel, guilhotina e linhas de avanço, página de código e QR ("o do modelo" por padrão), gaveta (ligada, pino,
      pulso, nos movimentos); **F5 Imprimir teste** e **F6 Abrir gaveta (teste)** com o que está na tela (antes de
      salvar), **F2 Salvar** (valida, grava as chaves `impressora.*`/`gaveta.*` e a auditoria `editar` de
      `configuracao_terminal` com antes/depois **num commit**, `RepositorioTerminal.GravarConfiguracoesAsync`), F7/F8 a
      fila e, **só pelo login**, **F9 Restaurar backup** — o Ctrl+Alt+C do C17 agora passa por esta tela, e a restauração
      chega já liberada (sem a segunda liberação; decisão 61). Sem tabela nova: as chaves são as de `configuracao_terminal`
      (`ChavesHardware`; valor desconhecido ou ilegível cai no padrão e nunca impede o caixa de abrir). O evento
      `terminal.configuracao_alterada` da spec 6 fica para quando o ERP tiver a tela do suporte (a auditoria já sobe).
    - **Documentos:** o comprovante não fiscal (com "NÃO É DOCUMENTO FISCAL" no topo e no rodapé), abertura, sangria,
      reforço, fechamento/troca de turno, resumo diário e a reimpressão com "2ª VIA - REIMPRESSÃO" saem nas colunas do
      modelo (48/32; 42/30 na TM-T88); novo: a **cobrança PIX impressa** (**F4** na tela do PIX: valor, o QR do BR Code — nativo ou imagem — e o
      "copia e cola"; "NÃO É COMPROVANTE DE PAGAMENTO"; a confirmação continua manual).
    - **Padrões até a confirmação do dono:** `gaveta.abre_nos_movimentos` = não; nova tentativa da fila só manual; a
      Genérica sem QR nativo; CP860 como página de todos os modelos; fonte A (sem as 56 colunas da fonte B); o documento
      parado na fila do Windows é excluído depois de 10 s.
    Testes: `GoldensImpressoraTests` (o teste de impressão e um comprovante de venda fixo adaptados para cada modelo nos
    papéis de 80 e 58 mm, **byte a byte** contra `tests/GenesisPDV.App.Tests/goldens/impressora/*.hex`, com o `.txt` do
    papel ao lado; regravar com `GENESISPDV_REGRAVAR_GOLDENS=1` e conferir o diff), `ImpressoraTests` (golden de bytes por perfil — Epson CP860/WPC1252, Bematech CP860/CP850, Genérica —, corte
    parcial/total/sem e o avanço, QR nativo na Epson com o módulo do papel × imagem na Bematech, na Genérica e na Epson
    com "imagem", a imagem com a zona de silêncio, `ESC p` dos pinos 2 e 5 e nenhum `ESC p` no documento adaptado de
    nenhum modelo, a `GavetaImpressora` desligada sem envio, o teste de impressão e a cobrança PIX em 48 e 32 colunas sem
    linha maior que o papel, a quebra na palavra, o TCP contra um `TcpListener` local e a porta fechada, a serial por uma
    porta falsa e a ocupada, o dispositivo só dentro da `/dev` (o arquivo comum e o link para o banco recusados sem gravar
    nada; fora do Linux, recusado), as colunas de cada modelo e papel sem linha maior que a largura (a TM-T88 em 42/30) e
    as chaves de volta ao mesmo papel, o envio que nunca termina virando falha no tempo limite, o tempo da serial pelo
    tamanho, a situação do spooler e do trabalho na fila do Windows, o caractere de controle que nunca vira comando, o
    fechamento com o calculado sem valor colado em 48/42/32/30 colunas, a cobrança PIX com o número e o valor na mesma
    linha, e as chaves ida e volta com o padrão e os valores estragados),
    `ImpressoraTelasTests` (headless, com um transporte em memória: o cupom em 32 colunas adaptado e cortado, nenhum `ESC
    p` com a gaveta desligada e só o pulso do pino 5 ligada; a falha que não trava a venda, fica `falhou` e sai pelo F7
    do F11 › 8 liberado pelo supervisor; sem impressora a venda sem aviso, o trabalho `cancelado` e a barra; o Ctrl+Alt+C
    com o teste em 32 colunas, a gaveta de teste com a auditoria, a página recusada, as chaves e a auditoria; o F6 pelo
    F11 › 8 com o caixa aberto auditado com a sessão e quem liberou, e a auditoria que fica quando o pulso falha; a
    gaveta ligada sem "nos movimentos" sem nenhum `ESC p` na sangria, no reforço, no cancelamento com devolução em
    dinheiro, no fechamento e na venda com troco cuja forma não tem "Abrir gaveta"; o F4 do PIX sem impressora, enviado
    e com a impressora caída (a cobrança `cancelado`, fora dos pendentes e do F7); a reimpressão sem impressora com o
    aviso; o F11 › 9 desligado e ligado com a liberação e a auditoria `gaveta_aberta`) e `SpoolerWindowsTests` (só no CI
    Windows). Os testes que
    contavam aberturas da gaveta ligam a gaveta antes (`AmbienteUi.LigarGavetaAsync`) e a abertura de caixa não conta
    mais; os do "Restaurar backup" entram pela configuração do terminal.
    - **Só o CI Windows prova:** o spooler RAW. O passo "Impressora de teste do spooler" (`preparar-impressora-teste.ps1`)
      liga o serviço Spooler, instala o driver "Generic / Text Only", cria uma porta local que grava num arquivo e a
      impressora "GenesisPDV Teste RAW"; o `SpoolerWindowsTests` confere que ela aparece no `EnumPrinters`, manda o
      teste de impressão adaptado pelo `TransporteSpoolerWindows` e exige o arquivo **byte a byte** igual (o driver não
      tocou em nada; agora o envio também espera o trabalho sair da fila do Windows), e que a impressora inexistente vira
      falha. **No GitHub Actions a prova é obrigatória:** o preparo que falha (spooler, driver, porta, erro no próprio
      script) sai com `::error::` e código 1, e o teste, sem as variáveis no Windows do CI, falha em vez de pular — um aviso
      amarelo com o teste pulado deixaria o CI verde sem prova nenhuma. Para tolerar de propósito um runner sem spooler,
      a variável do repositório `PDV_SPOOLER_OPCIONAL=1` (vira `GENESISPDV_SPOOLER_OPCIONAL` no job). Fora do CI o preparo
      só avisa e o teste fica pulado. Com a impressora de verdade (acentos no papel, guilhotina, QR lido pelo app do banco, a gaveta) só o teste
      na loja prova — o roadmap mantém o item.
    - Fora deste bloco: logotipo da loja (`impressora.imprime_logotipo`), código de barras no teste, vias de TEF, 56
      colunas (fonte B), DLE EOT, perfil ESC/Bema, gaveta serial/sensor, impressoras de produção (FUT) e tudo fiscal (DANFE NFC-e).

64. **Ensaio do piloto com a carga real e o roteiro do dono** (implantação I5; PDV 5.1, 16.7, 32.4; README da API ›
    decisão 143; `docs/implantacao/roteiro-piloto.md`).
    - **`EnsaioPilotoTests`** (`tests/GenesisPDV.E2E.Tests`): o PDV de verdade (Avalonia headless) contra a API do
      `ensaio-piloto.ts`, que importou a planilha real do Nuvem3, criou a loja de ensaio (a "Treino" do O10, com uma
      chave PIX aleatória de mentira) e o caixa 01 pelas rotas do ERP e o operador (perfil padrão) e o gerente com PIN.
      Ativa pelo assistente e mede a ativação + carga inicial e o tamanho do `pdv.db`; mede o `ICatalogoProdutos` em
      300 códigos sorteados do banco local (`ResolverAsync`, o que o leitor chama) e em 50 palavras de nomes
      (`PesquisarAsync`, o F2); abre o caixa e faz 30 vendas de 1 a 4 itens sorteados (semente fixa) de uma amostra
      vendável do catálogo (produto ativo, com preço, sem balança nem "solicita preço", com um código só dele e, no
      combo, componentes ativos; quantidade 1 a 3, `0,5*` no fracionado, o diálogo do combo pelos padrões), pagando em
      rodízio dinheiro, PIX (QR da chave da loja, pagador e horário, liberação do gerente, O9b), débito e crédito
      (bandeira); sangria no meio, fechamento cego com a gaveta estimada, outbox vazio. Confere pelo ERP as vendas e o
      total (`treino=somente`), a sessão fechada, nenhum evento com erro, o saldo de cada produto vendido baixado pela
      quantidade e a Prontidão da loja sem nenhum `falta`. O relatório só tem tempos e contagens (nenhum nome nem
      código); o estado com os códigos da amostra fica na pasta temporária do script e some no fim.
    - **`Explicit = true`**: o teste só roda pedido (`--explicit only` no `ensaio-piloto.sh`). Assim o `rodar.sh` do CI
      (`--fail-skips on`, `--minimum-expected-tests 5`) não muda: o explícito aparece como "não executado" e o job
      segue verde (conferido localmente com o `rodar.sh`). `RoteiroE2E.AtivarECarregarAsync` e `ErpE2E.EntrarAsync`
      ganharam a sobrecarga com a API e a empresa à parte (o ensaio não tem o `EstadoE2E` do CI).
    - **Resultado do ensaio de 04/11/2026** (1.664 produtos, 1.658 códigos, Linux, API e PostgreSQL na mesma máquina):
      importação 0,4 s de prévia e 36,4 s de confirmação, nenhum erro; ativação + carga 3,8 s, `pdv.db` 10,6 MB com
      1.664 produtos; busca por código p50 4,6 ms / p95 7,1 ms, por texto p50 14 ms / p95 23 ms; 30 vendas (84 itens:
      8 dinheiro, 8 PIX, 7 débito, 7 crédito) com p50 0,59 s e p95 1,6 s do primeiro bipe ao caixa livre pelo teclado
      simulado; outbox vazio 0,5 s depois do fechamento; no ERP 30 vendas com o mesmo total, sessão fechada, 0 eventos
      com erro, 36 produtos com o estoque baixado certo; Prontidão pronta (25 ok, 6 avisos: produtos sem código, EAN com
      dígito errado, código repetido, NCM, estoque negativo e o backup "não verificável aqui"). O catálogo real não tem
      combos nem fracionados (a amostra saiu com 40 unidades e 2 fardos): esses seguem cobertos pelos e2e do C13.
    - **O que o ensaio confirmou do caixa:** o código de barras repetido entre dois produtos entra pelo primeiro
      encontrado (`CatalogoLocal.ResolverAsync`, sem diálogo de escolha) — a Prontidão avisa ("pode sair o produto
      errado") e o roteiro manda corrigir no cadastro. A chave PIX da loja, que o caixa já lia (`lojas.chave_pix`),
      agora tem onde ser cadastrada (ERP › Lojas › Dados, com o nome do recebedor obrigatório). **Padrão até a
      confirmação do dono:** trocar a chave, o nome ou a cidade pede `lojas.editar_pix`, só do Administrador no seed
      (o Gerente edita o resto da loja), com a auditoria `pix_recebedor_alterado` (README da API › decisão 144): é a
      conta que recebe todo QR do caixa. Se a planilha tiver produtos inativos, a descida os leva também: o
      `EnsaioPilotoTests` compara o total local com o total da nuvem e os ativos com os ativos, e soma à baixa esperada
      de um produto da amostra a dos combos vendidos que o têm como componente.
    - **Prontidão × caixa:** a Prontidão segue as regras do `AutenticadorOffline` (totem e quem não tem
      `pdv.acesso.entrar` não contam, nem como liberador; o liberador não pode ser o próprio operador nas liberações
      que o caixa sempre pede) e as do `ServicoVenda.PermissoesParaLancar` (com o PIX manual sem a chave, o operador sem
      `pdv.pagamento.confirmar_pix_manual` ainda pede o supervisor); a configuração do terminal conta só quem tem
      também `pdv.supervisor`, porque o Ctrl+Alt+C do login e o "Restaurar backup" chamam o `LiberarAsync` sem operador.
    - **Convivência com o Nuvem3 no piloto — decidida pelo dono** (roadmap D42, registrada em 05/11/2026): o Genesis é
      o caixa principal da loja do piloto e a NFC-e é emitida no Nuvem3 durante o piloto (o Genesis não emite nada
      fiscal até a Fase 3F). Isto substitui o padrão provisório que estava aqui (o Nuvem3 como sistema da loja e o
      Genesis só na loja "Treino"). O passo a passo da convivência está no roteiro
      (`docs/implantacao/roteiro-piloto.md`) e a decisão completa, na D42 do roadmap (§16).
    - Fora deste bloco: medir com 50 mil produtos (a meta da 32.4; o catálogo real tem 1,7 mil), o ensaio em Windows
      com a impressora de verdade (só na loja) e a conferência automática do `/api/saude/detalhada` (é do PR da
      infraestrutura: o roteiro manda olhar pelo Hermes).
65. **Barra de funções clicável, pesquisa só por números, janela do item e o F4 com permissão** (versão **0.9.1**;
    pedido do dono de 04/11/2026 depois da aprovação da implantação; PDV 6.8, 9.1, 10.3, 12.2, 12.3, 13.1, 31.3).
    - **Barra de funções** (`VendaViewModel.Atalhos`, `AtalhoBarraViewModel`): o rodapé da venda virou 15 botões
      (duas linhas de 8, `UniformGrid`), com a tecla e a função, cada um com o **mesmo comando** da `KeyBinding`
      (`AcionarAtalhoCommand` executa o `ICommand` da tecla: as permissões e liberações são as mesmas por construção);
      os das próximas fases (F7, F8, F9, Ctrl+N, Ctrl+T) esmaecidos e com o aviso de sempre; o F10 em destaque. Os
      botões (`Button.atalho`, `Button.acao`, `Button.opcao` no `Estilos.axaml`) **nunca recebem o foco**, e as linhas
      das listas da venda também não (`ListBoxItem` não focável no `VendaView`): o foco fica no campo de código, e
      sem diálogo aberto ele volta para lá depois da ação (o leitor de código de barras digita no campo focado; o
      teste bipa logo depois do clique). Os diálogos do dia a dia ganharam botões com a tecla no rótulo (pagamento,
      com as formas clicáveis; maquininha; PIX; o menu do F11 com cada item clicável; F12 e o detalhe; desconto,
      quantidade, remover, cliente, liberação do supervisor, cascos, motivo do cancelamento, sangria/reforço,
      movimentos, resumo, status, vasilhames, ajuda) e as listas aceitam clique (escolhe) e duplo clique
      (`Comportamentos/Comandos.DuploClique`: confirma, com o modelo da linha). Em 1366×768 os botões têm 44 px de
      altura; em 1920×1080 a barra continua em duas linhas.
    - **Preferências do terminal** (`PreferenciasCaixa`, `ChavesPreferencias`): `tela.barra_funcoes` (`botoes`, padrão,
      ou `texto`, a legenda antiga) e `pesquisa.somente_numeros` (padrão `false`) em `configuracao_terminal`, no bloco
      **Tela do caixa** da configuração do terminal (Ctrl+Alt+C / F11 › 8). **Sem tabela nem migração**: o
      `ServicoHardware` lê as chaves com as da impressora e grava tudo no mesmo commit, com a mesma auditoria `editar`
      (antes/depois com as chaves novas e a descrição "barra de funções em …; pesquisa …"). A tela de venda lê as
      preferências ao abrir (a configuração volta para uma venda nova).
    - **Pesquisa só por números** (`ICatalogoProdutos.PesquisarCodigoAsync`, `CatalogoLocal`; `ServicoVenda.PesquisarAsync`
      e `ProcessarEntradaAsync` com a opção): só dígitos (letras recusadas com `MensagemPesquisaSoNumeros`, no F2 e no
      texto do campo de código que não é código), no código interno, no código numérico e nos códigos de barras **de
      venda** (EAN principal e os adicionais das embalagens; os só de compra não), produto ativo; ordem exato → começa
      → contém, por nome em cada grupo, até 50 (o "contém" vai ao SQLite, a ordem em memória). **Uma linha por produto
      e embalagem** (`ProdutoPesquisado`): o código de uma embalagem (fator ≠ 1 ou preço próprio, a mesma regra do
      bipe) dá a linha dela, com o código que bateu e a embalagem ("FD 12", o preço do fardo), e o Enter/duplo clique
      inclui **a embalagem** já resolvida (`IncluirResolvidoAsync` com o `ProdutoResolvido` do código, como o bipe:
      o DUN do fardo entra como fardo, nunca como 1 lata); os códigos da unidade dão a linha da unidade. **No campo de
      código**, dígitos são sempre código (o leitor): com a opção ligada, os que não acham produto (parte do código,
      "7891149", ou "2*7891149" com o multiplicador) **abrem a pesquisa só por números com eles** em vez do "Produto
      não encontrado" — quem só tem o teclado numérico chega à pesquisa sem o F2; sem resultado, ela diz "Nenhum
      produto com os números …" e o Esc volta. Desligada, nada muda (inclusive o "Produto não encontrado").
    - **Janela do item** (`DialogoItemViewModel`): duplo clique num item lançado (o título do combo vale pelo combo);
      item cancelado não abre (mensagem). Quantidade pela regra do F3 (`VendaViewModel.AlterarQuantidadeAsync`, que o
      F3 passou a usar: o Core recusa decimal fora das unidades fracionáveis, combo e casco — a janela já diz antes e
      desabilita o campo nesses dois), desconto pela do F6 (`VendaViewModel.AplicarDescontoAsync`, que o
      `DialogoValorDescontoViewModel` passou a usar: limite do operador, liberação do supervisor com o limite dele e
      `liberacoes` da venda; com a liberação a janela volta), "Tirar desconto" (`RemoverDescontoItemAsync`) e "Remover
      item" (o fluxo do F4 abaixo). **R$ ou % pelo clique**: o teclado numérico não tem a tecla %, então a janela e o
      valor do F6 têm os botões **"Aplicar em R$"** e **"Aplicar em %"** (`Desconto.Ler(texto, tipo)`: o número
      digitado vale no tipo do botão; "10%" com o botão do R$ é recusado); o Enter no campo continua lendo "2,50" ou
      "10%". A janela fica aberta com os valores novos (o retornável pergunta os cascos, como
      o F3); Esc fecha. **Diminuir a quantidade é cancelar parte do item** (PDV 13.1): quem pode cancelar item sozinho
      diminui como sempre (F3, janela, "−"; sem auditoria própria, como antes); sem `pdv.venda.cancelar_item` (ou com
      `pdv.cancelar_item_exige_supervisor`) o `ServicoVenda.AlterarQuantidadeAsync` (e o "−") recusa com
      `ReducaoExigeLiberacaoException` e a tela pede o supervisor ("Cancelar 9,000 UN do item 1 — … (de 10,000, R$ …)");
      liberado, a redução vira o **cancelamento parcial** do F4 (`CancelarItemAsync(seq, qtd, liberacao)`: a linha
      original cancelada com o `autorizado_por_id` e o motivo, a nova com o restante, `item_cancelado` e `liberacao`).
      Aumentar não pede nada. Assim tirar a permissão do perfil não tem contorno pelo campo de quantidade. Não há regra nova de item pesado: a balança/etiqueta ainda não existem no caixa (PDV-2) e o
      item de KG segue a regra do F3 (até 3 casas). A lista não recebe o foco (o campo de código fica sempre com ele),
      então o "Enter na lista" não se aplica; pelo teclado continuam as setas + F3/F4/F6.
    - **F4 com `pdv.venda.cancelar_item`** (`PermissoesPdv.CancelarItem`): a permissão estava no perfil mas o caixa
      nunca a conferia, nem a chave `pdv.cancelar_item_exige_supervisor` (catálogo do shared, padrão `false`, já no
      ERP › Configurações › Avançado), que a PDV 13.1 manda respeitar. Agora `ServicoVenda.CancelarItemExigeLiberacaoAsync`
      (sem a permissão ou com a chave) faz o F4, o botão e o "Remover item" da janela pedirem a liberação
      (`PedirLiberacao` → `LiberarAsync`: PIN de outra pessoa com `pdv.supervisor` e a permissão, motivo, nunca o
      próprio operador); o diálogo do cancelamento mostra quem liberou e `CancelarItemAsync(…, liberacao)` grava na
      linha cancelada o `autorizado_por_id` e o motivo (colunas que o Core já tinha) e, no mesmo commit, a auditoria
      `item_cancelado` com o autorizador e a `liberacao` (`itens_venda`, `PDV › Venda`, o motivo sobe em
      `depois.motivo`). O serviço confere de novo (sem confiar só na tela). O pedido diz **qual item** o supervisor
      libera ("Cancelar item 2 — CERV BRAHMA LT 350ML (1,000 UN, R$ 3,49)"; o combo, com o total das linhas); sem item
      selecionado, o F4 pede a seleção antes. Liberado, a **sequência fica travada** no diálogo do cancelamento (só
      leitura, foco na quantidade): só a quantidade a cancelar muda, nunca o item. O perfil padrão do operador tem a
      permissão: **por padrão nada muda**. O fluxo `acesso` da API já descia a permissão (`perfis_permissoes` com
      `pdv.%`, `permissoes` do módulo `pdv`) e o ERP já a mostrava em português ("PDV – Venda › Cancelar item", do
      catálogo `PERMISSOES` do shared); o `CicloOnlineTests` passou a conferir o rótulo, o perfil e a chave nova do
      `PadroesBool`. **Resposta ao dono** ("essas funções de baixo já são liberadas por login?"): sim — F11 (cada
      função), F12, Shift+F4, as formas do F10 e agora o F4 conferem permissão do perfil; o F6 é controlado pelo
      **Limite de desconto %** do usuário (acima dele, o supervisor; 0% = todo desconto pede o supervisor) **e** pela
      permissão `pdv.venda.desconto_item` (item) / `pdv.venda.desconto_total` (total) do perfil: sem ela, o limite do
      operador vale 0% (`ServicoVenda.LimiteDoDesconto`) e todo desconto pede o supervisor ("… (sem a permissão de
      desconto)"), com a liberação gravada como as outras (`liberacoes`, `autorizado_por_id`, auditoria); F2, F3 e F5
      não têm permissão no catálogo (o F3 que diminui pede a de cancelar item, acima).
    - **Saída por clique das telas abertas pelo clique**: a tela do fechamento (F11 › 3) ganhou os botões das teclas da
      legenda ("Conferir/Confirmar [Enter]", "Contar cédulas [F3]", "Zera caixa [F5]", "Recontar [F4]", "Voltar [Esc]",
      cada um visível quando a tecla vale, e "Seguir [Enter]" no fim), e o contador de cédulas (fechamento e
      sangria/reforço) ganhou "Usar o total [Enter]" e "Voltar [Esc]": o caixa só com teclado numérico e mouse não
      fica preso numa tela que só saía pelo Esc.
    - **Versão 0.9.1**: `<Version>` do `Directory.Build.props` (e os exemplos do `.iss` e do `gerar-instalador.ps1`).
    Testes: `UsabilidadeTelasTests` (headless, mouse simulado: os botões F3, F4, F6, F10 — com o Lançar do pagamento
    —, F11 — com o item S clicado —, F12, Shift+F4 e F7 disparam o mesmo da tecla e o foco volta ao código, com um
    bipe logo depois do clique; nenhum botão focável e com 44 px; a barra em 1920×1080; a opção "texto" pela
    configuração do terminal liberada pelo supervisor, com as chaves e a auditoria antes/depois; a pesquisa só por
    números com o exato antes do começa e do contém, o código adicional do fardo, letras recusadas no F2 e no campo de
    código, setas + Enter e o duplo clique incluindo, e desligada como antes; a janela do item pelo duplo clique — um
    clique só seleciona e mantém o foco —, quantidade, desconto dentro do limite e com a liberação (auditoria e
    `autorizado_por_id`), tirar desconto, o KG com 3 casas, o decimal recusado na unidade, o combo sem quantidade e
    removido pela janela, o cancelado que não abre; o F4 sem a permissão pedindo a liberação, a própria operadora
    recusada, o supervisor gravado no item e nas duas auditorias, o serviço recusando sem liberação; a chave
    `pdv.cancelar_item_exige_supervisor` pedindo mesmo com a permissão; e o terminal real com o perfil da nuvem sem a
    permissão liberado pelo supervisor do perfil padrão; o pedido do F4 com o item e a sequência travada; o desconto
    de 10% só por clique ("10" + "Aplicar em %", na janela e no F6) e o número com o botão do R$ em reais; o DUN do
    fardo na pesquisa incluindo o fardo (12 a 37,90); dígitos sem produto no campo de código abrindo a pesquisa, com o
    multiplicador, e desligada como antes; diminuir sem cancelar item pedindo o supervisor na janela, no F3 e no "−",
    a própria operadora recusada e o cancelamento parcial auditado; o desconto sem a permissão do operador pedindo o
    supervisor na janela e no F6; a saída por clique do fechamento e do contador de cédulas; e a barra em 1366×768 e
    1920×1080 sem estourar a largura nem cortar rótulo), `CatalogoLocalTests` (a ordem exato > começa > contém,
    código adicional como linha da embalagem, o DUN resolvido como o bipe, código só de compra, inativo e letras),
    `VendaTests` (`Desconto.Ler` com o tipo do botão) e `CicloOnlineTests` (o catálogo do shared). Capturas:
    `GENESISPDV_CAPTURAS` grava `pdv-40` a `pdv-46` (barra, pagamento, configuração, pesquisa, janela do item, 1920,
    a linha do fardo na pesquisa).
    - Fora deste bloco: o "Enter na lista" (a lista não toma o
      foco), botões clicáveis nas opções do Montar combo (o catálogo real não tem combos; os botões de navegação e
      confirmação existem), a grade de produtos (cardápio interno, FUT) e o teclado numérico na tela (toque).

### Central do PDV (engrenagem)

66. **Contratos da Central na nuvem: 6 permissões novas e o perfil de sistema "Encarregado"** (Central do PDV, bloco
    G1; decisões do dono de 04/11/2026: PC-1 com a D23 mantida, PC-7, PC-8, PC-9, PC-13 e o limite de 30 dias; PDV
    31.2; ERP 11.3, 11.4; MD 7.9). A nuvem conhece as permissões antes de qualquer PDV com a Central; **nenhuma tela
    muda neste bloco** e o PDV 0.9.1 continua igual (as chaves novas descem no fluxo `acesso` como as outras e o caixa
    não as confere ainda).
    - **Permissões** (`PERMISSOES` do shared, grupo novo **"PDV – Central do PDV"**, todas com liberação; espelho em
      `PermissoesPdv`): `pdv.venda.consultar_historico` (vendas dos caixas fechados do terminal nos **últimos 30
      dias**; sem ela, só as do caixa aberto), `pdv.caixa.consultar_fechamentos` (fechamentos dos mesmos 30 dias,
      **só como foram impressos**, PC-9: calculado e diferença só no ERP, O3), `pdv.diagnostico.ver` (sincronização,
      logs, ocorrências, backups), `pdv.diagnostico.pacote_suporte`, `pdv.auditoria.ver_local` (histórico de uso) e
      `pdv.config.parametros_locais` (bloqueio de tela e pasta secundária do backup, "Fazer backup agora"). Painel de
      saúde e Sobre ficam com `pdv.acesso.entrar`, sem PIN (PC-7). Os rótulos do ERP (Perfis de acesso e Permissões
      Gerais do usuário) vêm do próprio catálogo; não há tela nova no ERP.
    - **D23 mantida (PC-1 = A):** **não** se cria `pdv.venda.cancelar_venda_sessao_fechada` nem as quatro chaves
      `pdv.cancelamento_posterior_*` do plano; venda de caixa fechado continua sem cancelamento em lugar nenhum até a
      Fase 3 (pelo ERP). Testes do shared e do `CicloOnlineTests` falham se a permissão ou as chaves aparecerem.
    - **Perfis padrão:** Operador nenhuma; **Supervisor de caixa** as 4 de consulta (histórico, fechamentos,
      diagnóstico, pacote); Gerente e Administrador as 6 (o Gerente é `pdv.*` menos o `SOMENTE_MASTER`; o
      Administrador, tudo menos o `SOMENTE_MASTER`). `pdv.caixa.consultar_fechamentos` só mostra o fechamento:
      reimprimi-lo continua com `pdv.documento.reimprimir` (plano 3.1), e o rótulo no ERP não fala em reimprimir.
    - **Perfil de sistema "Encarregado"** (`chave_sistema = 'encarregado'`, PC-8 ao pé da letra: "Supervisor +
      vendas/caixas antigos + diagnóstico + pacote de suporte; sem histórico de uso e sem parâmetros"): para a loja sem
      gerente, quem libera no lugar do PIN do dono. Como o Supervisor de caixa já recebe as 4 consultas, o Encarregado
      tem **as mesmas permissões do Supervisor de caixa** (libera item, venda em andamento, sangria acima do limite,
      cancelar sangria/reforço, fechar ou operar o caixa de outro, PIX manual, forma com senha, vender sem estoque; vê
      as consultas da Central). **Não cancela a venda paga** (O6/D23: só o Gerente, e o caixa continua dizendo "só o
      gerente") — **revisto pelo dono em 05/11/2026: cancela a do caixa aberto (decisão 78)**. **Desconto acima do limite** não é permissão do perfil: vale o **Limite de desconto %** do usuário
      (PDV 12.3), que o dono define no cadastro dele. **Fica de fora** (continua com o Gerente ou o Master):
      `pdv.venda.cancelar_venda_finalizada` (até a decisão 78), `pdv.config.terminal` (configuração e restaurar backup),
      `pdv.config.fiscal`, `pdv.config.parametros_locais`, `pdv.auditoria.ver_local` (histórico de uso),
      `pdv.offline.estender` e o que é só do Gerente na matriz (lote vencido, horário restrito, crediário acima do
      limite, troca fora do prazo e em dinheiro). Só PDV (sem permissão do ERP, não entra no ERP). Ninguém recebe o
      perfil sozinho: o dono o escolhe no usuário. A descrição do perfil começa com "Perfil do sistema" e diz que
      libera ações no caixa.
    - **Pergunta ao dono — respondida em 05/11/2026 (sim; decisão 78):** o Encarregado ganha o cancelamento da venda paga
      do caixa aberto (muda a O6), ou basta usar o Supervisor de caixa? Se ele aprovar, entra num bloco próprio: o seed acrescenta a
      permissão ao perfil de sistema e incrementa `permissoes_versao`; os textos do caixa ("só o gerente" no
      `ServicoVenda` e na ajuda F1), a Prontidão (O6) e o roteiro do piloto mudam junto. A ordem é essa porque o seed
      só acrescenta: conceder antes e tirar depois exigiria uma migração de dados nas empresas já migradas.
    - **Empresas já criadas** (`aplicarSeedEmpresa`, rodado pelo pós-migração de `db:migrate:empresas` e
      `db:referencias`): insere o perfil que falta pela `chave_sistema`, acrescenta aos perfis de sistema só as
      permissões que faltam e incrementa `permissoes_versao` dos usuários de cada perfil que ganhou alguma (uma vez:
      reaplicar não muda nada). Correção no seed: se a empresa já tem um perfil **próprio** com o mesmo nome (o dono
      pode ter criado um "Encarregado" à mão), `uq_perfis_nome` derrubava o pós-migração; agora o de sistema entra
      como **"Encarregado (padrão)"** (depois "(padrão 2)", "(padrão 3)"…, sem limite, para nunca ficar sem nome) e o
      dela fica intocado, sem permissão nova. O "padrão" no nome separa os dois no seletor de perfil do usuário, que
      só mostra o nome (a lista de Perfis de acesso já marca o de sistema com o selo "padrão").
    - **Perfis personalizados:** **sem migração de concessão** (o plano pedia conferir o banco do piloto, que este
      fluxo não alcança). Nada que existe passa a exigir as permissões novas neste bloco, então nenhum perfil perde
      acesso; quem tem um perfil próprio só não vê as abas novas até alguém marcar a permissão no ERP. Antes do bloco
      que fechar algo hoje aberto (por exemplo o F11 › S atrás de `pdv.diagnostico.ver`), conferir na nuvem:
      `select p.nome, pp.permissao from perfis p join perfis_permissoes pp on pp.perfil_id = p.id and pp.excluido_em
      is null where p.chave_sistema is null and p.excluido_em is null and pp.permissao like 'pdv.%'`.
    - **Chaves da loja:** nenhuma nova. O plano previa a marca `sensivel` no catálogo de configurações para a aba
      Parâmetros mascarar; não há chave que desça ao PDV e seja segredo (`segredo` já existe e nunca desce em claro),
      então não se cria outra marca: um teste do shared garante que nenhuma chave com `pdv = true` é `segredo`.
    Testes: `permissoes.spec.ts` (grupo e liberação das 6, ausência das de cancelamento posterior, a tabela por
    perfil, o rótulo do fechamento sem "reimprimir", o Encarregado = Supervisor, sem cancelar venda paga,
    configuração, histórico nem ERP), `configuracoes.spec.ts`, `provisionamento.test.ts` (empresa "antiga" sem o
    Encarregado, com perfil próprio "ENCARREGADO" e o supervisor sem as permissões: o pós-migração cria "Encarregado
    (padrão)" com a lista do shared, não mexe no perfil dela, completa o supervisor e incrementa `permissoes_versao`
    uma vez; a segunda rodada não muda nada; com "Encarregado", "(padrão)" e "(2)" a "(9)" ocupados, entra
    "Encarregado (padrão 2)") e `CicloOnlineTests` (espelho das 6 constantes, supervisor e a declaração do
    Encarregado sem chave a mais no `perfis-padrao.ts`).

67. **Fundação de segurança e logs da Central (sem tela)** (Central do PDV, bloco G2; plano 3.3, 5.4 e 5.5; decisões do
    dono de 04/11/2026: PC-7 e D23 mantida; PDV 31.3, 32.1). As peças que impedem vazamento e o log limpo, antes de
    qualquer aba da Central (a tela chega no G3). **Nenhuma migração, nenhum contrato novo com a nuvem.**
    - **`ChavesExibiveis`** (`Data/Entidades/TabelasLocais.cs`, ao lado de `ChavesConfiguracaoTerminal.Internas`): lista
      de **permitidos** das chaves de `configuracao_terminal` que podem aparecer numa tela, no pacote de suporte ou no
      antes/depois da auditoria: as 16 da impressora e da gaveta e as do caixa (`tela.tema`, `tela.barra_funcoes`,
      `pesquisa.somente_numeros`, `backup.pasta_secundaria`). Chave fora das duas listas **não aparece**. O Data não
      conhece o Hardware nem o App, então a lista é de textos e o `ChavesTerminalTests` confere que batem com
      `ChavesHardware`, `ChavesPreferencias` e `ServicoTema`, que as duas listas não se cruzam, que toda constante de
      chave está em exatamente uma (inclusive as internas, por reflexão) e que **nenhum código** chama
      `Obter/Gravar/Remover/LerConfiguracao(es)Async` (ou o SQL da restauração) com a chave escrita à mão; o teste com a
      tela confere o banco depois da ativação real, da impressora, do tema e da pasta do backup. Chave nova (por exemplo
      `tela.bloqueio_inatividade_min`, no G11) entra numa constante e numa das duas listas.
    - **`MascaradorSuporte`** (`App/Servicos/Diagnostico`): um só, para o visor, o pacote e a auditoria, **por
      contexto** (nunca "toda sequência de dígitos"): `Bearer …` e `Authorization:` (só o esquema e a credencial; o resto
      da linha fica); o valor de `nome=valor` e `nome: valor` (solto ou entre aspas) e dos campos JSON (texto, número,
      lista ou objeto inteiros; também no JSON escapado dentro de outro, `\"token\":\"…\"`, e no JSON de uma célula de
      CSV, `""token"":""…""`) com nome sensível: `token`, `chave`, `senha`, `pin`, `secret`, `segredo`, `privada`,
      `authorization`, `cpf`, `cpf_cnpj`, `br_code`, `payload_pix`, `documento`, `email`, `telefone`, `celular`, sozinhos
      ou com prefixo/sufixo ligado por `_`, `.` ou em camelCase (`access_token`, `backup.chave`, `senhaPdvHash`,
      `accessToken`; `gaveta.pino` e `tipo_pinpad` não); CPF e CNPJ **pontuados**; BR Code lido campo a campo (EMV) do
      `000201` até o CRC (campo `63`), sem engolir o que vem depois; hash argon2 (`$argon2id$…`); bloco PEM de chave
      privada; a pasta do perfil (`C:\Users\fulano`, também escapada no JSON e com espaço no nome, e `/home/fulano` fora
      de um endereço) vira `%USERPROFILE%`; no Windows, o caminho exato do perfil desta máquina e a conta
      (`DOMÍNIO\usuário`, a que o log grava no "ativado com outra conta") viram `%USERPROFILE%` e
      `%USERDOMAIN%\%USERNAME%`. Idempotente. **Não** mascara `true`/`false` (as regras da loja que o suporte lê, como
      `pdv.permite_pin_curto`), o nome terminado em `_em` (data, como `token_expira_em`), o campo JSON `chave` sozinho
      (no PDV é a coluna com o **nome** da configuração) nem `payload_sha256`, GTIN-14, número da venda, uuid, valores ou
      CPF sem pontuação (não se distingue de um código; o campo `cpf_cnpj_*` é que mascara). Aplicado na exibição e na
      exportação, **não** no gravador do Serilog (nenhum log grava segredo hoje; o mascarador é a segunda barreira).
    - **Log** (`ConfiguracaoLog`, usado pelo `Programa` e pelos testes): `Microsoft.*` e `System.Net.Http.HttpClient.*`
      só a partir de `Warning` (acabam as 4 linhas do `IHttpClientFactory` por chamada: heartbeat a cada 30 s, pull,
      push); arquivo do dia até **20 MB** com `rollOnFileSizeLimit` (passou, `…_001.log` no mesmo dia), **30 arquivos**
      guardados (até 600 MB): 30 dias num caixa normal, menos num dia de erro em laço (os `_001`, `_002` contam). Cada linha leva o **código curto do terminal** depois do nível (`[INF] cx2-9f3a01bc Categoria …`),
      posto pelo `EnriquecedorTerminal` quando o `SessaoTerminal` recebe a identidade; antes dela a linha é **igual à de
      antes** (data, nível, categoria, mensagem; a exceção nas linhas seguintes). São dois formatos no mesmo arquivo (e
      os arquivos de versões anteriores só têm o sem código): o leitor do G8 aceita os dois. Nada de pessoa. O código (`IdentidadeTerminal.CodigoCurto`, sem coluna) usa os 8 **últimos** dígitos do `terminal_id` e
      não os 8 primeiros do plano: o UUIDv7 começa pelo horário e dois caixas ativados no mesmo minuto teriam o mesmo
      começo. Sem pacote NuGet novo.
    - **`IAutenticadorOperador.AutenticarParaCentralAsync`**: o PIN pelas regras do login (7.2: usuário, bloqueio por
      tentativas — o erro conta no **mesmo** bloqueio do terminal —, PIN, ativo, loja, `pdv.acesso.entrar`, totem) e o
      operador com as permissões efetivas, **sem abrir sessão de operador** (não troca o operador logado, não grava o
      `login`, não mexe no caixa). No espelho é o próprio `AutenticarAsync` (que nunca abriu sessão: quem abre é o
      `LoginViewModel`); a demonstração usa os operadores simulados.
    - **`AcessoCentral`** e **`AbasCentral`** (`App/Servicos/Diagnostico`, singleton): uma Central aberta por vez,
      `AbrirPelaVenda(operador)` ou `AbrirPeloLoginAsync(usuario, pin)` até o `Encerrar`. As 11 abas (0 a 9 e P) com a
      permissão de cada uma; Painel de saúde e Sobre com `pdv.acesso.entrar` (PC-7). **Liberar** (Ctrl+L na Central,
      não F2 como no plano 3.3: o F2 já é o "Salvar" das abas 3 e 7): usuário e PIN de quem tem `pdv.supervisor` (como
      toda liberação, 31.3) e alguma permissão liberável a mais; não o próprio usuário. Empresta **só dentro da Central**
      e **só as permissões de ver** as abas e as consultas (`acesso.entrar`, `venda.consultar`,
      `venda.consultar_historico`, `caixa.consultar_fechamentos`, `diagnostico.ver`, `auditoria.ver_local`,
      `diagnostico.pacote_suporte`). As de ação ficam fora mesmo quando abrem uma aba: `pdv.config.terminal` (aba
      Impressora e gaveta: editar, testar, abrir a gaveta, F5 a F8), `pdv.config.parametros_locais` (editar os
      parâmetros, fazer backup) e `pdv.documento.reimprimir` pedem a **própria liberação** (31.3, com o liberador no
      `autorizado_por_id`), como fora da Central; e **nunca** as sem liberação do catálogo (`pdv.config.fiscal`, que pede
      o PIN de quem a tem na hora da ação, e `pdv.caixa.ver_calculado_fechamento`, O3). A ação que a tela grava com uma
      permissão emprestada (o `exportar` do pacote, no G9) leva o `AcessoCentral.AutorizadoPor(permissao)` no
      `autorizado_por_id`. Vale até sair da Central ou **5 min sem uso**, contados pelo relógio **monotônico** (o do
      Windows pode ser acertado para trás ou para a frente; a hora do sistema fica só na auditoria e na contagem da
      tela). Só o **uso** renova: `RegistrarUso` (tecla, clique) e abrir uma aba pela liberação; `Tem`/`PodeAbrir` só
      consultam, para a tela redesenhar o menu e a contagem sem esticar a liberação. Expirada, é esquecida (e
      `AbasLiberadas` esvazia). É a única "elevação" do PDV (31.3 diz que a liberação vale só para a ação): a Central só
      empresta o ver, e o que muda algo continua pedindo a própria liberação. Sem motivo (não há ação a justificar; a
      `liberacao` sobe sem `depois.motivo`). A resposta do PIN que chega depois de sair (ou reabrir) a Central é
      descartada: nada é emprestado nem gravado em nome da Central que já acabou.
    - **Auditoria:** a liberação grava `liberacao` (já no catálogo da nuvem; sobe no lote) com `entidade = central_pdv`,
      `localizacao = pdv.central`, o usuário, o `autorizado_por_id` e no `depois` a origem (`venda` ou `login`), as abas
      e as permissões emprestadas. Entrar pelo login e abrir Sincronização, Logs ou Histórico de uso (uma vez por
      abertura, de novo depois de outra liberação, com o liberador quando a aba só abriu por ele) grava a ação **local**
      `central_acessada`: fica fora do `CatalogosNuvem.AcoesAuditoria`, o `OutboxSync` não a põe no lote e o lote com a
      `liberacao` continua válido (teste). Sem permissão a aba não abre e nada é gravado; a mesma aba apertada duas vezes
      seguidas grava um acesso só. O PIN recusado ao **entrar pelo login** grava o `login_negado` (`localizacao =
      pdv.central`, o motivo e o `depois.login_informado`), como o login do caixa: sobe e vira `historico_logins`, e quem
      testa PINs pela engrenagem aparece no ERP. O PIN recusado no **Liberar** não grava nada, como o diálogo de liberação
      da 31.3 (conta no mesmo bloqueio; a liberação não é um login).
    - **Desativação (D22):** o gatilho recusa a auditoria; a `RegraNegocioException` vira `SomenteLeitura` (a Central
      continua só para ver) e a liberação é recusada com a mensagem da trava: sem a `liberacao` gravada, nada é
      emprestado. Já só leitura, o Liberar devolve a mensagem sem conferir o PIN (não roda o argon2 nem gasta tentativa
      do bloqueio).
    - Fora deste bloco: as telas (G3 em diante), o leitor do arquivo de log (G8), o pacote (G9) e o bloqueio por
      inatividade (G11). Não se criou `pdv.backup.restaurar` nem tempo de liberação configurável (plano 3.2).
    Testes: `MascaradorSuporteTests` (tabela do que mascara, do que não pode mascarar, o perfil e a conta do Windows com
    espaço no nome e a linha com segredos plantados), `ChavesTerminalTests` (também: toda constante de texto com o
    prefixo de uma chave do terminal está na lista do teste), `ConfiguracaoLogTests` (a composição real do
    `IHttpClientFactory` com 5 heartbeats: com a configuração de antes saem as linhas do HttpClient, com a nova nenhuma;
    o aviso dele e o `Information` do PDV continuam; o código do terminal só depois da identidade; a virada para o
    `_001` com um limite pequeno) e `AcessoCentralTests` (abas do operador, liberação com as abas e sem as de ação nem
    as sem liberação, `AutorizadoPor`, 5 min que só o uso renova e pelo relógio monotônico, recusas sem auditoria, o
    `login_negado` da entrada pelo login no lote, `central_acessada` uma vez por abertura, o lote sem ela, D22 sem
    conferir o PIN, a resposta do PIN depois de sair descartada e, com a tela e o espelho de verdade, o PIN da Central
    no mesmo bloqueio do login e sem sessão de operador).

68. **Casca da Central do PDV e a aba Impressora e gaveta** (Central do PDV, bloco G3; plano 1, 3.3 e 4; decisões do
    dono de 04/11/2026: PC-7 e D23 mantida; PDV 6, 28.2, 31.3). A antiga tela de configuração do terminal vira a
    **Central do PDV** (a engrenagem ⚙), sem mudar o que já funcionava. **Nenhuma migração, nenhum contrato novo com a
    nuvem, nenhuma permissão nova.**
    - **Onde abre:** no login, **Ctrl+Alt+C** ou o botão **⚙ Central do PDV** (usuário e PIN pelas regras do login, sem
      sessão de operador, `AcessoCentral.AbrirPeloLoginAsync`; o PIN recusado grava o `login_negado`); na venda, **F11 ›
      8** ou o **⚙ Central** no fim da barra de funções (o 16º botão, "F11 › 8": a barra de 0.9.1 fica em 2 linhas de
      8, sem cortar rótulo em 1366 nem em 1920), com o operador logado e as permissões dele. Na venda só com o **caixa
      livre** (a mesma mensagem do F11 › 3); nos dois lugares, nunca durante a **confirmação da desativação** (D22,
      `ServicoCaixa.MensagemConfirmandoDesativacao`, como o logout). A legenda em texto (barra "Texto", 0.9.1), o F1 e o
      F11 dizem onde fica.
    - **Tela** (`ViewModels/Central/CentralPdvViewModel`, `Views/Central/CentralPdvView`): cabeçalho com loja, caixa e
      quem está na Central ("MARIA (operador do caixa)", "CARLOS (entrou pelo login)"); menu lateral com as 11 abas de
      `AbasCentral` (0 a 9 e P), que **rola** quando não cabe (a janela na altura mínima de 700 px com as duas faixas);
      **dígito** (ou `NumPad`, ou `P`) com o foco no menu, **clique** ou Enter no botão. Todos os botões da Central, os
      da aba 3 inclusive, têm no mínimo **44 px** (plano 4; o `Button.acao` do resto do caixa continua com 42). Abre no
      **Painel de saúde** (PC-7). A aba que a pessoa não pode ver tem o **cadeado** (a que só
      abriu pela liberação, o cadeado aberto). Esc: dentro de uma aba volta ao menu; no menu sai para o login ou a venda
      (as duas pelo botão também; o rodapé diz os dois). Se a venda não carregar na volta (banco ocupado, erro de
      leitura), a Central continua ativa com a mensagem e o Esc tenta de novo (quem encerra a Central é a troca de
      página, não o Esc). Toda tecla e todo clique na Central contam como uso da liberação
      (`AcessoCentral.RegistrarUso`); um relógio de 1 s só redesenha os cadeados e a faixa (não renova nada) e, quando a
      liberação acaba (5 min sem uso), a aba que só abria por ela volta ao Painel com o aviso. Sair da Central por
      qualquer caminho (Esc, restaurar backup, desativação ou revogação trocando a tela) acaba a liberação: o
      `ShellViewModel` chama o `Encerrar` ao trocar de página.
    - **Liberar** (Ctrl+L, o botão, ou o clique numa aba de **consulta** com cadeado): usuário e PIN do supervisor num
      diálogo sobre a Central, a mensagem de recusa sem fechar, e a aba pedida abre sozinha depois do PIN; a faixa azul
      diz quem liberou, as abas e até que horas vale sem uso. É o `AcessoCentral.LiberarAsync` do G2 (só as permissões
      de ver; auditoria `liberacao`). Quando quem liberou não vê a aba pedida (o Encarregado e o Histórico de uso,
      PC-8), a liberação vale para as outras e a mensagem diz "ENCARREGADO não vê a aba 6 Histórico de uso".
    - **Aba 3 "Impressora e gaveta"** (`AbaHardwareViewModel`, antes `ConfiguracaoTerminalViewModel`, movida com o
      histórico): a configuração de antes, inteira — impressora, gaveta, o bloco **Tela do caixa** da 0.9.1 (barra de
      botões ou texto, pesquisa só por números), a fila de impressão, F2/F5/F6/F7/F8 e, **só na Central aberta pelo
      login**, F9 Restaurar backup. Como `pdv.config.terminal` é permissão de **ação** (o Liberar da Central não a
      empresta), a aba com cadeado **abre e pede ela mesma** o usuário e o PIN de quem a tem (31.3, sem motivo, como o
      Ctrl+Alt+C de antes): `IAutenticadorOperador.LiberarAsync` com o usuário da Central como solicitante (o próprio
      usuário não libera). Abre direto: na venda, com `pdv.config.terminal` do operador (como o F11 › 8 de antes); pelo
      login, só com `pdv.config.terminal` **e** `pdv.supervisor` de quem entrou (o que o Ctrl+Alt+C de antes exigia; o
      perfil personalizado com a permissão sem supervisor pede a liberação, e a prontidão do ERP continua certa). O menu
      segue a mesma regra: a aba 3 tem o cadeado enquanto pede a liberação e o cadeado aberto depois da liberação dada nela. A
      auditoria: na venda, o operador e quem liberou; pelo login, quem entrou com as duas permissões fica também como
      quem autorizou; com a liberação na aba, quem está na Central e quem liberou. A liberação dada **na aba** vale só
      enquanto ela fica aberta: trocar de aba descarta a aba e a volta pede o supervisor de novo (como sair da
      configuração de antes; senão a gaveta, F6, e a configuração ficariam abertas em nome do supervisor até sair da
      Central). A aba aberta com a permissão do próprio usuário fica a mesma ao trocar de aba e voltar. As teclas
      também são **botões** (F2 Salvar … Esc Voltar ao menu) que não tiram o foco do campo; o "F9 Restaurar backup" só
      aparece pelo login e depois da permissão.
    - **Restaurar backup: PIN na hora** (plano 3.3). O F9 abre a tela do C17, que pede **sempre** o usuário e o PIN de
      quem tem `pdv.supervisor` e `pdv.config.terminal` (`LiberarAsync` com o solicitante vazio: pode ser o próprio
      gerente que entrou), mesmo que a Central já tenha conferido o PIN da entrada ou que a aba tenha sido liberada: a
      Central aberta e esquecida no caixa não restaura um banco em nome de ninguém. A aba fica ocupada enquanto a lista
      de backups carrega, e o `ShellViewModel.IrParaRestaurarBackupAsync` só troca a página se a Central que pediu
      ainda estiver na frente (quem saiu dela nesse meio-tempo não recebe a restauração por cima do login).
    - **As outras abas** (Painel, Vendas, Caixas, Sincronização, Logs, Histórico de uso, Parâmetros, Backup, Sobre,
      Pacote) mostram, por ora, o que vão trazer (texto para o dono) e "chega numa próxima atualização": elas chegam nos
      blocos G4 a G11, todas na 0.10.0 (a versão continua 0.9.1 até lá). Abrir Sincronização, Logs e Histórico de uso já
      grava o `central_acessada` (G2).
    - **Desativação (D22):** durante a confirmação a Central **não abre** (o ⚙ e o F11 › 8 da venda, o Ctrl+Alt+C e o
      ⚙ do login e a entrada com o PIN, sem conferir o PIN). Quando a trava chega com a Central já aberta, ela fica: a
      auditoria recusada vira a faixa vermelha "só para consulta", salvar na aba 3 mostra a mensagem da trava sem sair
      da tela e o Liberar é recusado sem conferir o PIN.
    - Mudou de texto: o F11 › 8 ("⚙ Central do PDV"), a dica do "🖶 Sem impressora", a mensagem da gaveta desligada e o
      título do "Restaurar backup" ("Central do PDV › Restaurar backup"; o Esc dele continua indo ao login, como
      antes), o erro do dispositivo de impressora do Linux ("confira a impressora na Central do PDV › 3 Impressora e
      gaveta") e o roteiro do piloto (F11 › 8 › 3). A `localizacao` da auditoria da impressora
      continua "PDV › Configuração do terminal" (o ERP já filtra por ela).
    Testes: `CentralTelasTests` (o ⚙ da barra abre no Painel com o foco no menu e os cadeados do operador; o dígito e o
    clique; Esc à venda sem gravar nada; com a venda em andamento nem o ⚙ nem o F11 › 8 abrem; a aba com cadeado pede o
    supervisor, recusa o PIN errado, abre depois do certo, grava `liberacao` e o `central_acessada` com quem liberou, não
    libera a aba 3; sair acaba a liberação; a liberação que acaba sem uso fecha a aba emprestada, com o uso renovando; o
    ⚙ do login com o PIN errado (`login_negado`) e o certo, sem sessão de operador; a D22 só leitura e as três recusas
    de abrir na confirmação; a liberação da aba 3 que acaba ao trocar de aba; pelo login, o TECNICO com
    `pdv.config.terminal` sem supervisor pedindo a liberação e o restaurar pedindo o PIN na hora; a restauração que
    carrega depois de sair não abre por cima do login; o Encarregado que não vê a aba pedida; o Esc que não consegue
    voltar à venda e tenta de novo; o menu que rola em 1024 × 700 e os botões de 44 px; o rodapé e o texto da aba
    Vendas; o `AutenticadorComExtras` dos testes traz o TECNICO e o ENCARREGADO) e os de antes
    adaptados ao caminho novo: `ImpressoraTelasTests` (F11 › 8 › 3 com a liberação na aba, F7 da fila, F9 inexistente
    pela venda; Ctrl+Alt+C › 3 testa, grava e audita com o CARLOS como antes), `UsabilidadeTelasTests` (16 botões na
    barra, a aba 3 pelo mouse, o bloco Tela do caixa) e `RestaurarBackupTelasTests` (a MARIA na Central não vê o F9 nem
    libera a si mesma; o CARLOS libera a aba, o F9 pede o PIN de novo, a MARIA não libera a restauração e o CARLOS
    sim, que fica no `autorizado_por_id` do `restaurar`).

69. **Painel de saúde, Sobre o terminal e o disco quase cheio** (Central do PDV, bloco G4; plano 4 e 4.1; decisões do
    dono de 04/11/2026: PC-7; spec 6.1, 32.2). O operador vê o que está errado e o que fazer, sem PIN e sem internet.
    **Nenhuma migração, nenhum contrato novo com a nuvem, nenhuma permissão nova** (a versão continua 0.9.1).
    - **`VerificadorSaude`** (`App/Servicos/Diagnostico`): as 12 verificações de `Verificacoes/` (`IVerificacaoSaude`),
      **todas locais** (banco local, memória e disco; nada vai à nuvem), rodadas **em paralelo** com `Task.Run` (fora da
      tela) e **2 s cada** (`OpcoesSaude.LimitePorVerificacao`): a que trava ou falha vira um item amarelo "não deu para
      conferir agora" (mensagem mascarada) e as outras aparecem assim mesmo — o tempo total fica no limite, nunca na
      soma. A que passou do limite e ainda roda não é disparada de novo (a rodada seguinte espera a mesma: uma thread
      presa, nunca uma por minuto). Cada verificação lê só o que mostra (contagens e a linha mais recente, pelo índice
      quando há; nunca a tabela inteira na memória). Ordem do Painel: vermelho, amarelo, verde; dentro da cor, a do
      plano. Os limites ficam em `OpcoesSaude` (constantes do código, não chaves da loja). Antes de restaurar um backup
      (C17), junto do backup e do sync, o `MonitorSaude` para e o `VerificadorSaude.SuspenderAsync` espera as
      verificações em curso (até 10 s) e não deixa outra começar até o app reabrir: no Windows, uma conexão aberta no
      `pdv.db` impediria a troca do arquivo. Cada item tem a frase, o **o que fazer** e, quando ajuda, um botão
      (abrir a aba certa ou Sincronizar agora):
      | Item | Amarelo | Vermelho |
      |---|---|---|
      | Internet e envio ao ERP | sem internet com a fila em dia; online com registro esperando envio há mais de 1 h | terminal bloqueado pela nuvem (revogado, hardware, regressão, token, 403); **sem internet com a fila parada** (registro esperando há mais de 1 h); com `pdv.dias_max_offline` preenchida, a um dia de parar de vender |
      | Registros recusados | — | algum `rejeitado` no outbox: "quem resolve é o ERP, em Cadastros › PDVs / Terminais › este caixa › Eventos com erro" |
      | Sequência (lacuna, C15) | lacuna recuperável | lacuna a declarar (F11 › S › F4, supervisor fiscal) |
      | Relógio (C16) | desvio da nuvem > 2 min | > 5 min (os limites do ERP) ou `relogio_regrediu` nas últimas 24 h |
      | Impressora | sem impressora configurada; comprovante esperando | comprovante que falhou (o erro, F7 na aba 3) |
      | Gaveta | — | o último pulso falhou (deste processo, ou o último registro da gaveta no `log_local` é a falha, nas 24 h) sem outro que deu certo depois; desligada é verde |
      | Disco (spec 32.2) | < 1 GB livre | < 200 MB (abrir caixa novo bloqueado) |
      | Backup | caixa aberto (há mais de 15 min) e o último sucesso há mais de 4 h, ou nenhum | a última tentativa deste processo falhou depois do último sucesso |
      | Banco local | — | o `integrity_check` da abertura falhou (guardado em `EstadoBanco`; o Painel nunca o roda) |
      | Caixa aberto | há mais de `pdv.horas_alerta_sessao` | de dia operacional anterior ("F11 › 3") |
      | Versão | — | abaixo da mínima da nuvem (o como atualizar de sempre) |
      | Erros recentes | erro no `log_local` nas últimas 24 h: só a quantidade e a hora do último (o texto fica na aba 5) | — |
      **Sem internet com a fila parada é vermelho** (o "pronto quando" do G4: o operador vê o ⚠ na venda e, no Painel,
      o que fazer e o código do terminal), com o mesmo limite de 1 h do amarelo online; a tabela do plano 4.1 só punha o
      vermelho perto do `pdv.dias_max_offline` (nula por padrão, O18), e aí o caso do critério de aceite nunca acendia o
      ⚠. Sem internet com a fila em dia (nada esperando há mais de 1 h) continua amarelo: a venda segue e nada está em
      risco. Se o dono preferir o ⚠ só mais tarde, o limite é o `OpcoesSaude.PendenteAntigo`. **Erros recentes** mostra
      só a quantidade e a hora: o Painel abre sem PIN (PC-7) e a mensagem pode ser a de qualquer exceção (com nome, CPF
      sem pontuação ou trecho de payload que o mascarador não reconhece); o texto fica na aba 5, que pede
      `pdv.diagnostico.ver`. O motivo da recusa do ERP e o erro da impressora continuam na frase (mascarados).
      Para a gaveta e o backup, o `ServicoGaveta` guarda o último pulso bom e o que falhou (`UltimoPulsoOkEm`,
      `UltimaFalhaEm`) e grava a falha da venda e do movimento também no `log_local` (antes só o teste e o F11 › 9
      gravavam); o primeiro pulso bom depois de uma falha registrada grava "A gaveta voltou a abrir" (`info`, origem
      `gaveta`; uma linha por recuperação, a consulta uma vez por processo), e o Painel compara o último registro da
      gaveta: o app reaberto não fica vermelho por até 24 h por uma falha que já passou. O `ServicoBackup` guarda a
      última falha (`UltimaFalha`). O Painel não declara lacuna, não reprocessa nem
      mexe na impressora: as teclas de hardware (F5 a F8) continuam na aba 3, que pede ela mesma `pdv.config.terminal`.
    - **Aba 0 Painel de saúde** (`AbaPainelViewModel`/`AbaPainelView`; `pdv.acesso.entrar`, sem PIN, PC-7): abre já
      verificando, com o resumo ("2 problemas e 1 ponto de atenção · verificado às 14:32") e o **código do terminal para
      o suporte** (decisão 67) no topo; verifica de novo a cada visita. Foco: a Central abre com o foco no menu (o dígito
      escolhe a aba, como no G3); o **0 de novo** (ou Enter no botão da aba) leva o foco à lista; ↑/↓ escolhem a linha,
      **Enter faz a ação dela**, **F5** verifica de novo, **Ctrl+Alt+S** sincroniza agora (a demonstração diz que não
      sincroniza) e **Esc** volta ao menu. A rodada refaz a lista: se o foco estava na aba (na lista, ou na própria aba
      pelo 0 de novo antes da primeira rodada terminar), ele volta à linha escolhida, e ↑/↓, Enter e F5 seguem sem
      clique. Tudo também pelo mouse: o botão de cada linha e os de baixo (os botões do
      caixa não recebem o foco, decisão 65). A bolinha tem a palavra ao lado (OK, ATENÇÃO, PROBLEMA) para quem não
      distingue as cores.
    - **Aba 9 Sobre o terminal** (`AbaSobreViewModel`/`AbaSobreView`; `pdv.acesso.entrar`, sem PIN): empresa (código e
      razão social do resumo da ativação), loja, caixa, o código curto e o `terminal_id` completo, o servidor (só o
      host; "Demonstração" sem nuvem), a situação, quando foi ativado, o nome do computador, a versão do app, as
      migrações aplicadas e a última, o sistema, o disco livre e o tamanho e a pasta do banco, dos logs e dos backups
      (lidos fora da tela; as pastas pelo `MascaradorSuporte`). Nada secreto. **Enter** (ou Ctrl+C, ou o botão) copia
      "código · terminal id · versão" para a área de transferência (montado já ao abrir a aba, da identidade em
      memória: o Enter antes de terminar de carregar copia o certo); sem ela, a tela diz o código a ditar. F5 atualiza,
      Esc volta ao menu; o 9 de novo leva o foco à aba.
    - **Ícone ⚠ na barra da venda** (ao lado da conexão): o `MonitorSaude` roda a rodada **barata** (o disco sem somar
      as pastas) a cada **60 s**, ligado depois do banco conferido (como o backup periódico); a barra só lê o resultado
      guardado (`VerificadorSaude.Ultimo`) no relógio de 1 s, nada roda na tela. Com item vermelho aparece "⚠ Disco" (ou
      "⚠ 2 problemas"), com a frase na dica; o clique abre a Central no Painel com as regras do ⚙ (caixa livre, fora da
      D22). O Painel aberto também atualiza o ícone.
    - **Disco quase cheio** (spec 32.2 revista; plano 4.1): abaixo de **200 MB** livres o caixa **não abre sessão nova**
      (`DiscoCheioException` no `ServicoCaixa.AbrirAsync`; gravar com o disco cheio pode corromper o banco), mas **a venda
      em curso nunca é bloqueada** (a spec dizia "bloqueia novas vendas": não bloqueia, o risco é parar a loja num falso
      positivo). Na tela de abertura, depois do fundo e da diferença do turno herdado conferidos, o operador pede o
      supervisor (`pdv.supervisor`, usuário, PIN e motivo na hora, 31.3; o próprio usuário não libera) e, liberado, a
      abertura segue sozinha; Esc no pedido deixa o aviso do disco e nada é gravado. O supervisor logado confirma com
      outro Enter, e a `liberacao` dele leva o motivo fixo "Disco quase cheio: abertura liberada pelo próprio supervisor
      logado" (o motivo é obrigatório na liberação). O log de texto (Serilog, que vai no pacote de suporte) grava o id
      de quem liberou, nunca o nome; o nome fica na auditoria. A liberação vale **1 h** para qualquer abertura deste caixa, medida pelo relógio monotônico (acertar a hora
      do Windows não a estica; some ao fechar o app), e grava a `liberacao` (já no catálogo; sobe no lote) com o livre
      e a validade no `depois`; na D22 nada é gravado nem liberado. A abertura automática (`pdv.solicita_abertura_caixa`
      desligada) com o disco quase cheio vira a tela de abertura, que diz por quê, mostra o fundo herdado só leitura (sem
      observação nem F2) e pede a liberação; liberada, abre **como a automática** (`abertura_automatica`, o fundo
      herdado ou 0,00, sem pedir `pdv.caixa.abrir` nem abrir a gaveta), não como a manual. Sem como medir o disco, não
      bloqueia. O `MedidorDisco` mede o disco da pasta de dados (o do `pdv.db`), como o `disco_livre_mb` do heartbeat.
    - Fora deste bloco: as abas 1, 2, 4 a 8 e P continuam mostrando o que vão trazer (G5 a G11); o filtro da aba 5 pelo
      item do Painel chega com ela (G8); o `saude.json` do pacote, no G9; o ERP mostrar a saúde do terminal, no G15
      (decisão 77).
    Testes: `PainelSaudeTests` (sem tela: as 12 na ordem do plano; cada verificação em verde, amarelo e vermelho com o
    estado simulado — sync (offline com a fila parada vermelho, com a fila em dia amarelo), outbox,
    `pdv.dias_max_offline`, relógio pelo desvio e pela regressão, fila de impressão, gaveta pelo log local e pelo pulso
    (e o app reaberto depois do "voltou a abrir", uma linha por recuperação), disco nos limites, backup que falhou,
    banco, versão mínima e erros sem o texto; uma rodada completa e a barata sem nenhum `integrity_check` entre os
    comandos SQL e sem chamada à nuvem; a verificação travada e a que lança não seguram o Painel, que termina perto do
    limite de uma; a presa de forma síncrona não é disparada de novo a cada rodada; a suspensão para a restauração
    espera a rodada em curso e não começa outra) e
    `PainelSaudeTelasTests` (o ícone ⚠ que aparece com o disco e a impressora em vermelho e abre a Central no Painel
    pelo mouse, o vermelho primeiro com o que fazer e o código do terminal, o 0 de novo levando o foco à lista e o Enter
    da linha abrindo a aba 3, o F5 e o Ctrl+Alt+S, nada gravado só por olhar; o caixa aberto há 30 h e de dia anterior
    e o backup velho; o Sobre com o código, o id, a versão e o banco, e o Enter que copia; o disco quase cheio
    recusando a abertura da MARIA, o CARLOS liberando com o PIN e o motivo, a `liberacao` gravada, a venda finalizada
    com 150 MB livres e a liberação que acaba depois de 1 h; o Esc no pedido do supervisor; o supervisor logado
    confirmando com outro Enter, com o motivo fixo; a abertura automática liberada que abre como a automática com um
    PIN só; o caixa já aberto vendendo com o disco caindo para 150 MB, sem liberação, e a liberação recusada na D22; o
    foco que volta à lista depois da primeira rodada e do F5; o Sobre com o texto a copiar antes de carregar), mais o
    `CentralTelasTests` adaptado (o Painel e o Sobre de verdade no lugar do "chega numa próxima atualização") e o
    `RestaurarBackupTelasTests` (o Painel suspenso depois da restauração).

70. **Vendas na Central: o caixa aberto e os fechados dos últimos 30 dias** (Central do PDV, bloco G5; plano 4.2 e 5.3;
    decisões do dono de 04/11/2026: D23 mantida, PC-11 e o limite de **30 dias** no lugar dos 90 do plano; PDV 22.1,
    22.2). A aba **1 Vendas** acha e reimprime uma venda antiga sem internet. **Nenhuma migração, nenhum contrato novo
    com a nuvem, nenhuma permissão nova** (a versão continua 0.9.1).
    - **Escopo** (`ConsultasHistoricoLocal`, Data): o **caixa aberto** deste terminal (de qualquer data) e os **fechados
      nos últimos 30 dias**, contados pelo **dia operacional** (o começo do dia de 29 dias atrás, com o fuso e a hora de
      corte da loja, `DiaOperacional.Inicio`; o fechamento a partir dele). Mais antigo, só no ERP (Vendas / Fechamentos
      de caixa); o banco local não apaga nada (PC-11). O teto fica **no SQL**: o caixa de 31 dias, ou de outro terminal,
      volta vazio mesmo pedido pelo id. O filtro "Caixa" (`F3`/`Shift+F3` ou a lista) tem o **caixa aberto primeiro**
      ("desde 08:02 · MARIA · 12 vendas", o padrão, como o dono pediu), **"Todos os caixas dos últimos 30 dias"** (a busca
      da "venda 4512 da semana passada" sem saber o caixa: `1`, `F3`, o número) e cada fechado ("Fechado 03/11 18:30 ·
      aberto 03/11 08:00 · JOÃO · 85 vendas"). Sem `pdv.venda.consultar_historico` (a própria ou a emprestada pelo
      **Ctrl+L** da Central, decisão 67), só o caixa aberto: quem decide é o `ServicoHistoricoVendas` (App), que lê a
      permissão do `AcessoCentral` ele mesmo (quem chama não passa a permissão; fora da Central, sem usuário, só o aberto)
      e troca qualquer caixa pedido pelo aberto (a tela não é a única barreira); a soma das pagas também é decidida lá
      (só a permissão do próprio usuário, O3). A faixa diz como liberar. A liberação que acaba (5 min sem uso) devolve a
      lista ao caixa aberto com o aviso (o relógio de 1 s da Central confere) e fecha na hora o detalhe e o pedido do
      supervisor de uma venda de caixa fechado; o Ctrl+R ou o Enter que chega antes do relógio confere o histórico na hora
      e é recusado com o mesmo aviso (nada sai de novo). Com o histórico, a última página (ou a busca sem nada) diz "mais de 30
      dias: consulte no ERP"; o caixa escolhido que passa dos 30 dias (a hora de corte virou o dia) sai da lista com esse
      aviso, não com o de liberação acabada.
    - **Filtros no SQL**: número (inteiro, como o F12: o de exibição completo sem diferenciar maiúsculas, só os dígitos
      sem os zeros, o novo da nuvem do "Aplicar com novo número", T27) ou CPF/CNPJ com ou sem máscara; situação (`F4`:
      todas, pagas, canceladas); operador; forma (as usadas no alcance); valor de/até. **50 por página por cursor**
      (hora desc, número desc; a hora é a finalização ou, na em andamento cancelada, o cancelamento), `PgDn` mais
      antigas, `PgUp` volta (os botões também), sem repetir nem pular com várias vendas na mesma hora. Rodapé "Vendas 51
      a 62 de 62 · página 2" e, **só para quem vê o calculado do caixa** (`pdv.caixa.ver_calculado_fechamento`, O3), a
      soma das pagas do filtro (na primeira página). `F6` limpa (volta ao caixa aberto), `F5` lê de novo.
    - **Lista e detalhe**: número (e o novo da nuvem), data e hora, operador, total, formas, o **CPF mascarado**
      (`***.456.789-**`; CNPJ `**.345.678/0001-**`), o caixa ("aberto" ou "fech. 03/11") e o selo **CANCELADA** ou
      **CANCELADA DEPOIS** (`cancelada_em` depois do `fechada_em` do caixa dela: nenhum caminho do PDV faz isso, D23; o
      selo só aparece se o dado chegar assim, sem recalcular nada). **Enter** (ou o duplo clique) abre o detalhe: o
      operador, o caixa da venda (aberto em, por quem, fechado em), os itens, os pagamentos, as liberações, o
      cancelamento e o **CPF inteiro** (as linhas são as do Enter do F12, `TextoDetalheVenda`). O atalho para a aba 2
      Caixas (`F7`) chegou com ela (G6, decisão 71).
    - **Ações**: **Ctrl+R** a 2ª via (`ServicoVenda.ReimprimirAsync`, que não depende da sessão: o comprovante original
      da fila com a marca; aberta pelo login, sem operador no caixa, quem está na Central assina a auditoria) com a
      `localizacao` "PDV › Central do PDV › Vendas"; sem `pdv.documento.reimprimir`, o **supervisor libera na hora**
      (31.3: usuário, PIN e motivo, sobre a aba; o liberador no `autorizado_por_id`), porque a liberação da Central só
      empresta o ver. Com a permissão própria, a venda de caixa fechado achada só pelo histórico emprestado leva no
      `autorizado_por_id` quem o emprestou (o contrato do `AcessoCentral.AutorizadoPor`). O comprovante **gerado de
      novo** (sem o original na fila, por exemplo depois da restauração e da reidratação, C17) sai com o **operador da
      venda** (o nome pelo `operador_id` dela), nunca o de quem reimprime (vale também para o F12 depois da troca de
      turno). Com o detalhe aberto, Ctrl+R e Ctrl+Del agem sobre a venda **do detalhe**, não sobre a escolhida da lista;
      a releitura (o relógio, a volta à aba) que tira essa venda da lista fecha o detalhe e o pedido do supervisor, e o
      F5 não relê com eles abertos.
      **Ctrl+Del**: venda de **caixa fechado não se cancela no PDV** ("só se consulta e reimprime"; D23 mantida, o dono
      espera a Fase 3); a paga do **caixa aberto**, pela Central aberta na venda, sai para a venda com o **F12 nela** e o
      diálogo do cancelamento de sempre (o gerente ou o encarregado, a devolução por pagamento, o motivo; se ela não
      estiver no F12, nada abre); pela Central do login, a mensagem "entre no caixa e use o F12".
    - **F12 continua o mesmo** (Enter, Ctrl+R, Ctrl+Del, com a venda em andamento para reimprimir) e ganha o **F3
      "Caixas anteriores"** (e o botão), que abre a Central › 1 Vendas com as regras do ⚙ (caixa livre, fora da D22).
      Desvio do plano 4 ("F12 abre a aba Vendas"): o F12 é da tela de venda (funciona com a venda em andamento, o
      cancelamento mexe na gaveta e no troco da venda) e a Central exige o caixa livre; o F12 virou o caso particular
      "uma sessão" da mesma consulta (`ConsultasVendaLocal.VendasDaSessaoAsync` chama a `ConsultasHistoricoLocal`, com os
      filtros no SQL no lugar do filtro em memória). O F1 e o F12 dizem onde fica.
    - **Foco e mouse** (decisão 65): o `1` abre a aba já com o foco no campo do número (como a aba 3; o `1` de novo volta
      a ele; pelo F3 do F12 também, mesmo quando a aba fica pronta antes da tela da Central e o menu tomaria o foco); ↑/↓, Enter, Ctrl+R e as teclas F funcionam dali; Esc fecha o pedido do supervisor, depois o detalhe,
      depois volta ao menu. Toda ação tem botão de 44 px; caixa, situação, operador e forma são listas clicáveis e, ao
      fechar (escolhida pelo mouse ou pelo teclado), devolvem o foco ao campo (o ComboBox com o foco tomaria o Enter, o
      F4 e as setas); a lista cabe em 1024 × 700. A aba lê de novo a cada visita (os filtros ficam). **Teclado
      numérico** (plano 4): `+` mais antigas, `−` mais novas (só com o campo vazio: no CPF com máscara o `−` é o traço) e
      `*` abre o detalhe (onde ficam as ações da linha, Ctrl+R e Ctrl+Del, que o plano punha num menu); o caractere
      dessas teclas não entra no campo. Os nomes dos operadores são lidos fora da thread da tela.
    - **Sem migração** (o plano previa `IndicesHistoricoVendas`): medido com **120 mil vendas sintéticas em 90 dias**
      (o volume do plano; cerca de 40 mil nos 30 dias) **e o outbox como o da loja** (que não é expurgado: um
      `venda.finalizada` por venda com o payload de ~5 KB, que passa da página do SQLite, o `resultado` `{}` dos
      confirmados e alguns renumerados, o `venda.cancelada` das canceladas e os eventos de caixa), toda leitura entra
      pelos índices que já existem (`ix_vendas_sessao_caixa_id`, o da venda nos pagamentos, o do agregado no outbox) e a
      página fica em 25–55 ms (primeira, do meio, um caixa, número, CPF com e sem máscara, o número sendo digitado,
      operador + forma + valor, nada achado, forma que ninguém usou), longe dos 300 ms. O número novo da nuvem (T27)
      é o único que lê o `resultado` dos eventos do alcance (~40 mil, cada um depois do payload): ~125 ms, e só quando
      o texto cabe na faixa da renumeração (`ConsultasHistoricoLocal.InicioFaixaRenumeracao`, o
      `INICIO_FAIXA_RENUMERACAO` da API: acima de 9.000.000, com até 10 dígitos, inteiro ou no fim do número de
      exibição). Sem essa regra, cada tecla do CPF ou do número em "Todos os caixas" custava ~120 ms (medido); o teste
      confere que o CPF, o CNPJ e o número do caixa não fazem essa leitura. A consulta do caixa aberto de quem vê só
      ele é curta (`CaixaAbertoAsync`, sem contar as vendas dos 30 dias). Os índices do plano não seriam usados (o
      filtro do texto é um OR com o número em maiúsculas) ou trocariam o custo de lugar: um índice pela hora deixaria
      a primeira página instantânea, mas o filtro que acha pouco (CPF, forma rara) passaria a varrer **o histórico
      inteiro** em ordem (anos de vendas), e todo índice novo pesa em cada venda gravada. O teste confere o plano do
      SQLite: nenhuma leitura de vendas, pagamentos ou eventos varre a tabela (só a lista de sessões, algumas por dia).
      Sem coluna nova (o `EsquemaNuvemTests` não muda).
    - Fora deste bloco: a aba 2 Caixas e a reimpressão do fechamento (G6), a sincronização detalhada e as "vendas a
      copiar" (G7). Venda de caixa fechado continua sem cancelamento em lugar nenhum até a Fase 3.
    Testes: `ConsultasHistoricoLocalTests` (Data: o aberto primeiro e os fechados nos 30 dias deste terminal, o aberto
    antigo que conta, operadores e formas do alcance; filtros combinados e o teto mesmo pelo id; formas, número da
    nuvem e o selo só pelo dado; o cursor de 137 vendas em grupos da mesma hora sem repetir nem pular, a página exata
    sem página vazia; 120 mil vendas e o outbox delas com cada consulta abaixo de 300 ms, o plano sem varredura e o
    número novo da nuvem procurado só na faixa da renumeração; a consulta curta do caixa aberto),
    `DiaOperacionalTests` (o começo do dia operacional), `VendasCentralTelasTests` (a MARIA só com o caixa aberto e o
    serviço recusando o fechado pelo id sem a tela dizer a permissão; o CARLOS libera e a 4512 aparece em "todos", com o
    CPF mascarado, o detalhe com o caixa e o CPF inteiro, o Ctrl+Del recusado, a 2ª via auditada na Central com o CARLOS
    no `autorizado_por_id`, o caixa de 40 dias de fora com o aviso do ERP, F6 e Esc; o
    Ctrl+Del da venda do caixa aberto que abre o cancelamento do F12 nela e o F3 do F12 que abre a aba (e fica na
    mensagem com a venda em andamento); pelo login, o CARLOS com a soma das pagas, 62 vendas em duas páginas pelo teclado
    e pelos botões, o aviso do ERP na última página, o `+`/`−`/`*` do numérico (e o `−` do CPF com máscara), o detalhe
    da página 2 que fecha na volta à aba, a situação escolhida pelo mouse que devolve o foco ao campo (o F4 seguinte é
    da aba) e o TECNICO que reimprime com o CARLOS liberando na hora; a janela de 1024 × 700 com os botões de 44 px e o
    duplo clique; a liberação que acaba devolvendo a lista ao caixa aberto e fechando o detalhe e o pedido do supervisor
    da venda de caixa fechado (e o Ctrl+R antes do relógio, recusado), com a 2ª via gerada de novo no nome do operador da venda; o caixa que passa dos 30 dias
    com o aviso do ERP), o `CentralTelasTests` adaptado (a aba 1 de verdade, com o foco no campo) e o
    `CancelamentoFinalizadaDadosTests` de antes (o filtro do F12, agora no SQL, igual).

71. **Caixas na Central: o aberto e os fechados dos últimos 30 dias, como foram impressos** (Central do PDV, bloco G6;
    plano 4.3 e 5.2; decisões do dono de 04/11/2026: PC-9 opção A, PC-11 e o limite de **30 dias**, D23 mantida; PDV
    21.4, 21.6, 22.2). A aba **2 Caixas** acha e reimprime o fechamento de um caixa antigo sem internet e **sem recalcular
    nada**. Nenhum contrato novo com a nuvem, nenhuma permissão nova (a versão continua 0.9.1); **uma migração** só de
    índice (`IndiceFilaImpressaoDocumento`).
    - **Escopo e permissão:** os mesmos caixas da aba Vendas (decisão 70): o **aberto** deste terminal primeiro e os
      **fechados nos últimos 30 dias** pelo dia operacional (`ServicoHistoricoVendas.Desde`), mais antigos só no ERP; o
      teto fica no SQL (`ConsultasHistoricoLocal.SessoesAsync` e `RetratoAsync`: o de 31 dias, ou de outro terminal,
      não volta nem pedido pelo id). A aba pede `pdv.caixa.consultar_fechamentos` (a própria ou a emprestada pelo
      **Ctrl+L** da Central, decisão 67); quem decide é o `ServicoHistoricoCaixas`, pelo `AcessoCentral` (a tela não
      passa a permissão), e toda ação (`Enter`, `Ctrl+R`, `F6`, `F7`) confere de novo na hora (a liberação que acabou
      entre o relógio de 1 s e a tecla é recusada; o serviço também confere na lista, no detalhe e no resumo do dia).
      Quando a liberação acaba, o relógio da Central (`AbaCaixasViewModel.ConferirPermissoes`) esvazia a aba guardada: a
      lista, o detalhe, a 2ª via, o resumo e o pedido do supervisor (o PIN digitado depois não reimprime nada); a próxima
      visita lê de novo. Sem paginação: são alguns caixas por dia, lidos numa consulta.
    - **Como foram impressos (PC-9 A):** a fonte única é o **retrato** gravado no fechamento — `fechamentos_caixa` (tipo,
      hora, o que ficou na gaveta, o **total contado**, a justificativa e o `resumo` do turno, SYNC 9.6),
      `fechamentos_caixa_formas` (só o **contado** de cada forma) e as sangrias e os reforços da sessão (como o relatório
      21.4 os lista; a abertura, a sangria do fechamento e os estornos ficam de fora) — e os **bytes** do relatório na
      `fila_impressao`. **Nunca** o `RepositorioCaixa.ApurarAsync` nem os estornos escolhidos no outbox (recalcular
      mudaria o calculado das formas a prazo canceladas depois): os tipos que a aba lê (`CaixaHistorico`,
      `FechamentoRetrato`, `FormaContada`, `RetratoCaixa`) **não têm** o calculado nem a diferença (O3: só no ERP); o
      detalhe termina com "Calculado e diferença: só no ERP (Fechamentos de caixa)". O resumo guardado fora do contrato
      (por exemplo vindo da nuvem) só some do detalhe; nada quebra.
    - **Lista:** situação (ABERTO, Fechamento, Troca de turno, ou Fechado sem o retrato neste banco), abertura,
      fechamento, operador, vendas, o contado ("—" no aberto) e o **envio do `caixa.fechado` ao ERP** (enviado,
      aguardando, recusado pelo ERP — quem resolve é o ERP —, ou sem registro), lido sem o payload; e o selo
      **"canceladas depois: n · R$ x"** (vendas do caixa com `cancelada_em` depois do `fechada_em` dele: nenhum caminho
      do PDV faz isso, D23; o selo só aparece se o dado chegar assim, sem recalcular nada). Rodapé com a quantidade e
      "mais de 30 dias: consulte no ERP".
    - **Detalhe** (`Enter`, o `*` do numérico ou o duplo clique): operador, abertura e fundo, vendas, o fechamento (zerou
      ou o que ficou na gaveta), o contado por forma (Dinheiro primeiro), o total contado, a justificativa, o resumo do
      turno guardado (vendas, ticket médio, canceladas, itens cancelados, descontos e liberações), o envio, as sangrias
      e os reforços (hora, tipo, valor e os cancelados, como o relatório: quem retirou e a observação ficam no
      comprovante do movimento e no ERP, e o `MovimentoRetrato` nem os lê) e o bloco **"Depois do fechamento"** (número, valor e hora de cada
      cancelada depois, e "o fechamento impresso deste caixa não mudou"). O caixa aberto mostra o que já tem (abertura,
      vendas, sangrias e reforços) e diz que o fechamento ainda não foi feito. A venda local não guarda a sessão do
      cancelamento: "em que caixa o dinheiro saiu" fica para quando houver um cancelamento posterior (não há, D23).
    - **2ª via (`Ctrl+R`):** os **bytes originais** do relatório (o primeiro trabalho `fechamento_caixa` do fechamento na
      fila; a 2ª via entra como `fechamento_caixa_reimpressao` e não o troca) com a marca "2ª VIA - REIMPRESSÃO dd/mm
      hh:mm" do cupom (`LayoutComprovanteVenda.Reimpressao`). É o papel daquele dia, mas **o calculado não sai para quem
      não o vê**: o relatório que saiu com o calculado e a diferença (a loja fora do padrão O3: conferência ligada para
      quem tem `pdv.caixa.ver_calculado_fechamento`, fechamento não cego ou `pdv.imprime_calculado_no_fechamento`) só
      sai de novo, e só aparece na tela, para quem está na Central e o veria no próprio fechamento **pelas regras de
      agora** (`RegrasFechamento.ImprimeCalculadoNoRelatorio` com a permissão **própria** — ela não se empresta, e o
      supervisor que libera a reimpressão não a passa); os outros recebem "este relatório saiu com o calculado: consulte
      no ERP", antes do PIN e sem gravar nada (PC-9; a O3 vale também para a 2ª via). Saber se o original trouxe o
      calculado: pelo texto dos bytes (`ServicoHistoricoCaixas.TrazCalculado`, a palavra "calculado", que todo layout do
      fechamento com o calculado imprime desde o C10a — "Total calculado:" sempre — e o cego nunca); na dúvida (a
      palavra numa forma, na justificativa ou no nome da loja) vale como se trouxesse, nunca o contrário. Nenhuma coluna
      nova nem chave no `resumo` (que sobe no `caixa.fechado`): o original antigo também é reconhecido. A tela mostra o
      texto da 2ª via abaixo do detalhe e rola até ele (`BringIntoView`; ↑/↓ e PgUp/PgDn, ou o 8/2/9/3 do numérico,
      rolam o detalhe); pela lista, sem impressora (a única cópia é a da tela), o detalhe abre com ela. Sem o original
      (o banco recuperado pela nuvem, C17): "comprovante indisponível; consulte no ERP", **sem montar de novo** e sem
      gravar nada — e isso é conferido **antes** de pedir o supervisor. Pede
      `pdv.documento.reimprimir` (a própria, ou o supervisor na hora com usuário, PIN e motivo, 31.3: a liberação da
      Central só empresta o ver). Auditoria `reimpressao` (já no catálogo; sobe no lote) **antes** da impressora, com a
      entidade `fechamentos_caixa` (o nome da tabela, como as outras auditorias do caixa; o plano dizia `fechamento`), o
      id do fechamento, a `localizacao` "PDV › Central do PDV › Caixas", quem está na Central e no `autorizado_por_id` o
      supervisor da hora ou, sem ele, quem emprestou a consulta dos fechamentos; no `depois`, o documento, a sessão e o
      tipo. O caixa aberto não tem o que reimprimir (a mensagem diz que o relatório sai no F11 › 3).
    - **Atalhos entre as abas (`F7`):** na aba Caixas, "Vendas do caixa" abre a aba 1 com o filtro naquele caixa (os
      outros filtros limpos; sem o histórico de vendas, a aba 1 diz como liberar; sem a aba 1, o cadeado pede quem pode);
      na aba Vendas, "Caixa da venda" (na lista ou no detalhe) abre a aba 2 já no detalhe do caixa da venda (sem a aba 2,
      o cadeado; depois do PIN ela abre na lista). O pedido do supervisor deixado aberto na aba Caixas (a pessoa foi à
      aba Vendas pelo mouse) fecha quando o `F7` de lá abre o detalhe.
    - **Resumo do dia (`F6`):** o resumo diário do F11 › 6 (21.6) para o dia operacional do caixa escolhido, num painel
      sobre a aba (`Ctrl+P` imprime, `Esc` volta), com as regras de lá aplicadas a **quem está na Central**:
      `pdv.relatorio.resumo_diario` (ou o supervisor na hora; a `liberacao` gravada uma vez) e, para quem não vê o
      calculado, só as quantidades (O3). `ServicoCaixa.ResumoDiarioAsync` ganhou o parâmetro `quem` (a Central aberta
      pelo login não tem operador logado).
    - **Teclado e mouse** (decisão 65; o dono usa o numérico): o `2` abre a aba com o foco no painel da lista (o `2` de
      novo volta a ele); ↑/↓ escolhem (no detalhe, rolam; as setas ficam no code-behind porque os `KeyBinding` são
      lidos antes do túnel da tela), `Enter`/`*` detalhe, `Ctrl+R`, `F5` atualiza, `F6`, `F7`; `Esc` fecha o pedido do
      supervisor, depois o resumo, depois o detalhe, depois volta ao menu. A mensagem e o erro de um caixa não seguem
      para o detalhe de outro nem voltam à lista com o `Esc`. Toda ação tem botão de 44 px; a lista cabe em 1024 × 700.
      A aba lê de novo a cada visita.
    - **Índice da fila (`IndiceFilaImpressaoDocumento`, `ix_fila_impressao_documento` em `fila_impressao(tipo_documento,
      referencia_id)`):** a fila também não é expurgada (um cupom por venda, com os bytes), e o original do fechamento
      (e o do cupom, na reimpressão da venda) era procurado varrendo a tabela. Migração nova (a do G5 não existiu: a
      decisão 70 ficou sem índice); roda depois do backup `antes-migracao` como as outras; `fila_impressao` é só local,
      então o `EsquemaNuvemTests` não muda. Medido com o volume do G5 (120 mil vendas em 90 dias, o outbox e um cupom de
      1,5 KB por venda na fila, o fechamento de cada caixa): lista ~30 ms, detalhe ~5 ms, o original ~1 ms; nada que
      cresce com as vendas é varrido (a fila pelo índice novo; vendas, outbox, formas e movimentos pela sessão ou pelo
      fechamento). Só as tabelas de uma linha por caixa podem ser lidas inteiras (as sessões e, com poucos caixas, os
      fechamentos).
    - Fora deste bloco: a sincronização detalhada e as "vendas a copiar" (G7); o cancelamento de venda de caixa fechado
      continua fora do PDV (D23, Fase 3 pelo ERP); a sessão onde o dinheiro de uma cancelada depois saiu.
    Testes: `ConsultasHistoricoCaixasTests` (Data: o aberto primeiro e os fechados nos 30 dias deste terminal pelo
    retrato, o contado por forma, o resumo, as sangrias e os reforços do relatório, as canceladas depois só pelo dado, o
    envio, nenhuma propriedade de calculado ou diferença nos tipos lidos, o teto mesmo pelo id, o resumo fora do
    contrato, o original como o primeiro trabalho da fila, o volume sintético abaixo de 300 ms com a fila pelo índice
    novo) e `CaixasCentralTelasTests` (o fechamento de 15 dias reimpresso com os bytes originais e a marca, offline, sem
    o calculado nem a diferença na tela, auditado, e **nenhuma consulta da apuração** no banco durante a lista, o
    detalhe e a 2ª via — um interceptador de SQL que pega a apuração de verdade quando chamada —; o de 40 dias de fora;
    o F7 até as vendas do caixa e de volta ao detalhe; sem o original, "indisponível" sem gravar nada; o ENCARREGADO que
    reimprime e tira o resumo do dia com o CARLOS na hora — só as quantidades para ele (O3) e os valores quando a loja
    tira o fechamento cego —, cujo pedido esquecido não segura o F7 da aba Vendas, cujo "indisponível" vem antes do PIN e
    cujo F7 cai no cadeado da aba 1; a MARIA com a aba pela liberação da Central, o caixa aberto primeiro, o selo e o
    bloco das canceladas depois, o `*` do numérico, o duplo clique, os botões de 44 px em 1024 × 700 e a 2ª via do
    relatório com o calculado recusada; o CONFERENTE, sem ver o calculado, recusado do mesmo jeito, cujo F7 sem o
    histórico de vendas diz como liberar, e a 2ª via que sai quando a loja liga o calculado no relatório — pela lista,
    sem impressora, no detalhe, rolada até a vista e rolável pelo teclado em 1024 × 700; o TECNICO cuja liberação acaba
    com o pedido do supervisor aberto — a aba esvazia — e entre o relógio e o `F6`/`F7`, recusados na tela e no serviço),
    o `ImpressoraTests` (o relatório do fechamento reconhecido com e sem o calculado em 48, 42, 32 e 30 colunas, lido
    em outra largura) e o `MovimentosCaixaTelasTests` com o parâmetro novo do resumo.

72. **Sincronização na Central: as vendas que a nuvem ainda não confirmou ("vendas a copiar")** (Central do PDV, bloco
    G7; plano 4 e 5.5; pedido do dono de 04/11/2026, como no Nuvem3; decisões do dono: PC-7, D23 mantida; PDV 30.2,
    30.4; SYNC 7.2, 8.5, 8.6, 12.5). A aba **4 Sincronização** mostra o que não subiu, por quê e desde quando, sem tocar
    no que é do ERP. **Nenhuma migração, nenhum contrato novo com a nuvem, nenhuma permissão nova** (a versão continua
    0.9.1).
    - **Onde abre:** o **`⇅ N`** da barra da venda virou botão e abre a Central já na aba 4 (as regras do ⚙: o caixa
      livre, fora da D22; com a venda em andamento, a mensagem de sempre). A aba pede `pdv.diagnostico.ver` (a própria
      ou a emprestada pelo **Ctrl+L**, decisão 67): a MARIA clica no `⇅` e o pedido do supervisor já aparece com o foco
      no usuário (a `CentralPdvView` foca a liberação quando a Central nasce numa aba com cadeado); depois do PIN, a aba
      abre. Abrir grava o `central_acessada` (G2). O **F11 › S** continua (funciona com a venda em andamento e tem o
      F4 da lacuna) e ganha o **F3 "Lista completa"** (e o botão; a linha diz "F3  Lista completa: … (abre a Central › 4
      Sincronização; caixa livre)", para não ler como caminho de menu) para a aba 4, com a mesma regra do caixa livre. Desvio
      do plano ("F11 › S vira atalho"): o mesmo do F12 na decisão 70 — o status rápido é da tela de venda, a Central
      exige o caixa livre.
    - **Vendas não confirmadas (a primeira lista, o pedido do dono)** (`ConsultasSincronizacaoLocal.VendasNaoConfirmadasAsync`):
      uma linha **por venda**, não por evento (o `venda.finalizada` e o `venda.cancelada` dela juntos). **Vermelho
      RECUSADA** quando algum evento dela está `rejeitado` (com o motivo da nuvem); **amarelo** AGUARDANDO, ENVIANDO ou
      NOVA TENTATIVA (com as tentativas e a próxima); as recusadas primeiro, depois na ordem de envio (a menor sequência).
      A cor nunca vem sozinha: a palavra fica ao lado (PDV 9.1). **A confirmada sai da lista**; a que estava na tela e
      a nuvem confirmou (o envio passou ou o ERP reprocessou) fica **verde "✓ CONFIRMADA"** até a próxima leitura manual
      (F5, outra página, outra lista, outra visita): "a venda fica verde sozinha". A que estava na tela e o ERP
      **descartou** fica **sem cor, "DESCARTADA NO ERP · decisão final"**, nunca verde: o descarte é a decisão final e a
      nuvem não tem a venda (`VendasResolvidasAsync` devolve as confirmadas e as descartadas separadas; antes a descartada
      virava "✓ CONFIRMADA" na lista enquanto o detalhe dizia "descartada"). A lista acompanha o sync sozinha: o relógio de 1 s
      da Central (`AbaSincronizacaoViewModel.Tique`) relê quando os pendentes, os recusados ou a conexão mudam, ou a cada
      15 s (as tentativas andam), sem nada na thread da tela; o detalhe aberto acompanha também. A venda cujos eventos
      não confirmados foram todos **descartados no ERP** (decisão final) não aparece; o rodapé diz quantas.
      O `EVENTO_DIVERGENTE` (SYNC 8.4) é vermelho com "chame o suporte" no lugar do ERP. 50 por página, por cursor
      (recusada?, sequência do **primeiro evento da venda**, o `venda.finalizada`, mesmo já confirmado): a venda nova
      entra no fim e a que tem um evento confirmado entre as páginas não muda de lugar (a chave não é o primeiro evento
      *aberto*, que mudaria e a repetiria no fim). O limite: a pendente que vira recusada entre as páginas sobe para o
      grupo das recusadas, que fica antes do cursor, e só aparece na primeira página (F5); o contador do rodapé a conta.
    - **O motivo da nuvem pelo `eventos-status`** (revisa a decisão 58): o `erro`/`retido` da consulta horária passa a
      gravar o motivo atual no `ultimo_erro` do `rejeitado` (antes ficava o do push): o ERP pode ter reprocessado e a
      nuvem recusado de novo por outro motivo, e é ele que o vermelho mostra. A situação não muda (continua `rejeitado`,
      a decisão é do ERP), o divergente fica como está, nada é confirmado. O "Reenviar agora" antecipa a consulta. O
      **`ERRO_INTERNO` vira o texto genérico do push** ("Falha ao aplicar o evento."): a nuvem guarda no
      `eventos_recebidos.erro` a mensagem crua da falha (a do PostgreSQL ou da exceção, até 2000 caracteres, com tabela,
      coluna e às vezes o valor), que o push esconde do terminal de propósito e o `eventos-status` devolve; ela não vai
      para o banco local (backup, pacote de suporte do G9) nem para a tela, e o mascarador não a pegaria. O certo do lado
      da API é o `eventos-status` também não devolver o texto interno (TS, fora deste bloco).
    - **Detalhe** (`Enter`, o `*` do numérico ou o duplo clique; `DetalheAsync`): a faixa colorida com o que está
      acontecendo e o que fazer — recusada: "A nuvem recusou: <motivo>. Quem decide é o ERP: Cadastros › PDVs /
      Terminais › este caixa › Eventos com erro (reprocessar ou descartar). Quando o ERP resolver, a venda fica verde aqui
      sozinha"; pendente: "o caixa envia sozinho, na ordem…" —; o caixa e o operador; os **itens e os pagamentos**
      (`TextoDetalheVenda`, com o CPF/CNPJ **mascarado**, e cada linha passa pelo `MascaradorSuporte`, também o motivo do
      cancelamento digitado: aqui é diagnóstico, não consulta de venda) **só da venda "a copiar"** (algum evento ainda não
      confirmado nem descartado: o pedido do dono). Da venda que a nuvem já tem, os itens seguem a regra da aba 1 Vendas
      (decisão 70): só com `pdv.venda.consultar_historico` (a própria ou a emprestada) e da venda dos últimos 30 dias pelo
      dia operacional (`ServicoSincronizacaoCentral.VendaDoDetalheAsync`); senão, "veja na aba 1 Vendas ou no ERP". Sem
      isso a visão "Todos os registros" › confirmados (o outbox nunca é expurgado) abria itens, pagamentos e documento de
      venda de meses atrás a quem só tem `pdv.diagnostico.ver`. **Cada envio**
      (o tipo, a sequência, a situação, quando foi gravado, as tentativas, o envio do lote atual, a próxima tentativa, a
      confirmação, o último erro mascarado e as **dependências** com a situação delas aqui — "depende de: caixa
      (abertura e fechamento) — aguardando" explica a venda parada atrás da abertura); e as **ocorrências do log**
      ligadas (o `log_local` que cita a venda pelo id ou pelo número, ou um dos eventos pelo id, a partir de 5 min antes
      do primeiro). **Nunca o payload nem o contexto**: os tipos lidos não têm essas propriedades e as consultas não
      leem essas colunas (o teste confere o SQL); "o conteúdo do registro não aparece aqui: o suporte o vê no ERP".
    - **Ocorrências ligadas, gravadas agora** (`EnvioPush.OcorrenciaRecusa`, `ServicoSincronizacaoHttp.OcorrenciaResolvida`):
      o evento que a nuvem recusa (rejeitado, retido ou descartado no push) grava no `log_local` (origem `sync`, `aviso`)
      o tipo, a sequência e o motivo, com o id do evento e do agregado e o código no `detalhes` (sem payload), na mesma
      transação do resultado; a decisão do ERP que chega (o reprocessado aceito, `info`; o descartado, uma vez) também.
      Sem isso o detalhe não teria log ligado (o `log_local` não citava evento nenhum). É o começo dos "pontos de
      gravação" do G8 (plano 5.5); o leitor do log e as dicas ficam lá. O `log_local` não sobe nem tem a trava da D22.
    - **"Reenviar agora" (F6, o botão, ou Ctrl+Alt+S)** (`ServicoSincronizacaoCentral.ReenviarAgora`): **só** o
      "Sincronizar agora" de sempre (push, heartbeat, pull e a consulta das recusadas no ERP na hora). Não muda nenhum
      evento: o lote é o mesmo, a ordem é a mesma, a espera que a nuvem pediu (`Retry-After`) continua valendo, e
      apertar de novo não duplica nada (a nuvem reconhece o `evento_id`). Na recusada o botão se chama "Conferir no ERP
      agora" (é o mesmo ciclo, que busca a decisão). Na demonstração: "nada sobe nem desce". O plano punha o "Sincronizar
      agora" no `Enter` da aba; aqui o `Enter` é o detalhe, como nas abas 1 e 2, e o reenvio fica no F6 (e no
      Ctrl+Alt+S de sempre). **Não há descartar nem
      reprocessar no PDV** (continua só no ERP, plano 8): nem comando, nem botão (o teste confere).
    - **As outras listas (F3 troca; os botões no topo, com a quantidade):** **Caixa não confirmado** (a segunda seção
      do pedido): abertura e fechamento (`sessao_caixa`), sangria, reforço e o cancelamento deles (`movimento_caixa`),
      um por evento, com o tipo, o valor e a hora do movimento (sem o payload: da tabela do movimento ou da sessão), as
      mesmas cores, os recusados primeiro, o descartado de fora. **Todos os registros**: o outbox inteiro, 50 por
      página, por situação (F7: a enviar e recusados na ordem de envio; confirmados e todos, o mais novo primeiro) e,
      nos a enviar e recusados, por tipo (F8; nos confirmados o tipo leria o outbox inteiro, que não é expurgado, atrás
      de um tipo raro: a consulta recusa). **Comandos do ERP**: os 100 mais novos do `comandos_recebidos` (o tipo em
      palavras, quando, executado/falhou e o resultado mascarado). O resumo no topo: o indicador, a última confirmação,
      quantos a enviar, os **recusados que esperam o ERP** (`ContagemRecusadosAsync`; o descartado lá é citado à parte,
      "1 descartado no ERP", sem vermelho — o `QuarentenaTotal` do F11 › S conta todo `rejeitado` e deixaria o resumo
      vermelho para sempre depois do descarte), a fila de impressão; o **último erro da conexão** (401, DNS, TLS: o porquê
      de as vendas ficarem amarelas), mascarado; a lacuna em vermelho com o F4. **F9 "Situação completa"** (e o botão):
      tudo do F11 › S no painel do detalhe — último pull, push e heartbeat, desvio do relógio, cursores, pendentes por tipo,
      quarentena, lacuna, fila de impressão e o último erro —, com as mesmas linhas (`TextoStatusSync`, que o F11 › S passou
      a usar), mascaradas; o plano pedia o `StatusDetalhadoSync` inteiro na aba.
    - **Lacuna (F4)**: como no F11 › S (decisão 59), com `pdv.config.fiscal` de quem está na Central ou de quem a tem,
      na hora (usuário, PIN e motivo; 31.3). A Central **não empresta** essa permissão (decisão 67): o ENCARREGADO que
      liberou a aba não declara a lacuna. Sem lacuna, o F4 só avisa. A auditoria `liberacao` leva **quem está na Central**
      e pediu e a tela "PDV › Central do PDV › Sincronização" (`OrigemLiberacaoLacuna`, parâmetro opcional do
      `DeclararLacunaAsync`/`AutorizarRecuperacaoLacunaAsync`; sem ele, o operador da venda e o F11 › S de sempre): a
      Central aberta pelo login não tem operador na sessão, e o registro saía sem quem pediu.
    - **O detalhe não abre vazio**: o detalhe tem a versão dele (`_versaoDetalhe`); a releitura da lista que o relógio
      dispara no meio da leitura do detalhe não o descarta mais (antes a versão era a da lista: o painel abria com o
      título e as linhas vazios até a releitura seguinte, até 15 s). O caixa não confirmado mostra o fundo de troco só na
      abertura (no fechamento e no cancelamento do movimento, "—"; no detalhe da sessão, "fundo de troco R$ …").
    - **Teclado e mouse** (decisão 65; o dono usa o numérico): o `4` abre com o foco no painel da lista; ↑/↓ escolhem,
      `Enter`/`*` detalhe, `PgDn`/`PgUp` ou `+`/`−` página, `F3`/`Shift+F3` lista, `F4`, `F5`, `F6`, `F7`, `F8`, `F9`; no detalhe
      ↑/↓ e PgUp/PgDn (ou 8/2/9/3) rolam; `Esc` fecha o pedido do supervisor, depois o detalhe, depois volta ao menu.
      Toda ação tem botão de 44 px, cabe em 1024 × 700. A liberação que acaba esvazia a aba (`ConferirPermissoes`, como
      na aba Caixas) e o serviço recusa a leitura sem a permissão (a tela não é a única barreira).
    - **Desempenho, sem migração** (o plano previa um índice `eventos_saida(status, criado_em)` "se não existir"): o
      `ix_eventos_saida_status (status, sequencia_terminal)` já existe e dá a ordem de envio. Toda consulta entra por ele
      **com igualdade, uma por situação** (a enviar são três consultas): com o `IN` de várias situações e as estatísticas
      de um outbox quase todo confirmado (o `ANALYZE` do teste), o SQLite preferia varrer a tabela ou o índice da
      sequência; com a igualdade e a ordem do índice, não. O agregado entra pelo `ix_eventos_saida_agregado`, o evento
      pelo id, o log pelo `ix_log_local_ocorrido_em` (a partir do primeiro evento da venda, nunca o log inteiro pela
      chave). Medido com o volume do G5 (120 mil vendas, o outbox delas com o payload de ~5 KB) e **3 mil vendas na fila**
      (uns dias sem internet) com 40 recusadas: 2 a 52 ms por consulta (a primeira página das vendas ~33 ms), longe dos
      300 ms; nenhuma varre a tabela; o índice da sequência só é percorrido com o `LIMIT` da página; nenhuma lê o
      payload. Sem coluna nova (o `EsquemaNuvemTests` não muda).
    - Fora deste bloco: o leitor do arquivo de log, as dicas e os demais pontos de gravação (G8); o pacote de suporte com
      o `status-sync.json` e o `outbox.csv` (G9); reprocessar ou descartar no PDV (fica no ERP); o envio remoto dos logs.
    Testes: `ConsultasSincronizacaoTests` (Data: uma linha por venda, as recusadas primeiro com o motivo, a confirmada e a
    descartada fora, o divergente, o cancelamento na fila com a finalizada confirmada, as que ficam verdes e as
    descartadas à parte, a contagem dos recusados sem a descartada; a paginação de 137 vendas com uma nova entre as
    páginas, sem repetir nem pular, e a venda com a finalizada confirmada entre as páginas, que não se repete; o caixa não confirmado com o valor do movimento;
    "todos" por situação, tipo e cursor; o detalhe com a dependência e as ocorrências só da venda; os comandos; nenhuma
    propriedade de payload ou contexto nos tipos; o volume sintético abaixo de 300 ms, sem varredura e sem ler o payload
    nem o contexto no SQL), `SincronizacaoCentralTelasTests` (o `⇅` da MARIA que pede o ENCARREGADO e abre a aba; a
    recusada vermelha com o motivo e a pendente amarela; o detalhe com os itens, o pagamento, o envio, o último erro, a
    dependência, a ocorrência ligada e nada do payload; o F6 e o botão que só pedem o ciclo, duas vezes, sem evento novo;
    o ERP que resolve e a venda verde no detalhe e na lista até o F5; o caixa não confirmado com o reforço; "todos" com o
    F7 até os confirmados; os comandos; nenhum descartar/reprocessar; os botões de 44 px em 1024 × 700 e o `*`; a
    liberação que acaba esvaziando a aba; o F11 › S com a venda em andamento recusando o F3 e, com o caixa livre, levando
    à aba; o F4 sem lacuna, e com ela pedindo `pdv.config.fiscal` na hora — o ENCARREGADO recusado, o CARLOS declarando;
    o gerente que abre direto, com o `central_acessada` e sem `liberacao`, a demonstração que "nada sobe" e o `⇅` com a
    venda em andamento; a confirmada aberta pelos confirmados sem os itens para quem só tem o diagnóstico; o motivo do
    cancelamento com CPF mascarado; o fundo de troco só na abertura; a origem da lacuna na auditoria; a descartada no
    ERP sem cor e o resumo fora do vermelho, com os itens para o CARLOS; a troca de página sem a linha resolvida; a
    releitura no meio da leitura do detalhe, que não o deixa vazio; o último erro da conexão e o F9), `CicloOnlineTests` (a ocorrência ligada do rejeitado no push, sem o payload; o `eventos-status`
    que atualiza o motivo do retido e grava as ocorrências do reprocessado e do descartado, e nenhuma do já descartado;
    o `ERRO_INTERNO` cru da nuvem que vira o texto genérico), `LacunasTests` (a origem da liberação na auditoria).
    As três classes com o volume sintético (G5, G6 e esta) rodam numa coleção sem paralelismo (`ColecaoVolumeSintetico`):
    juntas, as cargas de 120 mil vendas disputavam a máquina e a medição de uma pegava o pico da outra.

73. **Logs e ocorrências na Central: o erro de ontem com o que fazer, sem abrir o Windows Explorer** (Central do PDV,
    bloco G8; plano 4, 5.4 e 5.5; decisões do dono de 04/11/2026: PC-7, PC-12; PDV 32.2). A aba **5 Logs e
    ocorrências** acha um erro de ontem em menos de um minuto, offline. **Nenhuma migração, nenhum contrato novo com a
    nuvem, nenhuma permissão nova** (a versão continua 0.9.1).
    - **Onde abre:** o `5` no menu da Central (ou o clique), com `pdv.diagnostico.ver` (a própria ou a emprestada pelo
      **Ctrl+L**, decisão 67); abrir grava o `central_acessada` (G2). O botão do item **"Erros recentes"** do Painel de
      saúde (decisão 69) abre a aba já filtrada nos **erros das últimas 24 h** (`AcaoSaude.Filtro`,
      `VerificacaoErros.FiltroErrosRecentes`); com o cadeado, o filtro espera o PIN do supervisor e entra depois dele.
    - **Duas fontes (F3 alterna; os dois botões no topo):** as **ocorrências** do `log_local` (impressora, gaveta,
      sincronização, backup, login, sistema), cada uma com a **dica do que fazer** (`CatalogoOcorrencias`), e o
      **arquivo técnico** (o Serilog do dia escolhido, o que o suporte lê), do mais novo ao mais antigo, com a exceção
      inteira no detalhe. Filtros, todos também pelo mouse: o **nível** (F4: todos, avisos e erros, só erros), o
      **período** nas ocorrências (F6: últimas 24 h, hoje, ontem, 7 dias — o padrão —, 30 dias, tudo; pelo dia do
      calendário da loja) ou o **dia** no arquivo (F6, os dias com arquivo de log, com o tamanho), a **origem** (F7, nas
      ocorrências) e o **texto** (o campo, que recebe o foco). O F4, o F6 e o F7 avançam e, com **Shift**, voltam um
      (como o Shift+F3 das abas 1 e 4; pelo mouse, as listas). **F8 limpa** (cada aba tem as suas teclas: na aba 1 o F6
      é o limpar, aqui o F6 é o período, o filtro mais usado, e o limpar ficou no F8, livre nesta aba). F5 lê de novo,
      50 por página pelo cursor (PgDn/PgUp, ou `+` e `−` do numérico; o `−` só pagina com o campo vazio); o rodapé conta
      as linhas já mostradas ("Ocorrências 51 a 55"), não 50 por página. Trocar um filtro apaga o aviso do filtro de
      antes (o "erros das últimas 24 h" do Painel, o fim do dia). Enter (ou `*`, ou o duplo clique) abre o detalhe:
      quando, o nível (a palavra ao lado da cor, PDV 9.1), a origem, o código, o que aconteceu, os dados ligados (o
      documento, a venda, o evento) e o **texto técnico**; Esc fecha o detalhe e volta ao menu. Botões de 44 px, cabe em
      1024 × 700.
    - **Tudo mascarado** (`MascaradorSuporte`, decisão 67) antes de chegar à tela: a mensagem, o detalhe e cada registro
      do arquivo. O `detalhes` é um JSON (abaixo), e o texto técnico (a exceção) fica escapado dentro dele: a quebra de
      linha vira `\n` e a aspa vira `\"`, e as regras de `senha=`, `token:` e `Bearer` (que exigem que o nome não venha
      grudado numa letra) e a do valor entre aspas não pegavam. Por isso o `MascararDetalhes` abre o JSON e mascara
      **valor a valor**, cada texto já decodificado, e o campo de nome sensível vira `"***"` inteiro; o JSON volta
      montado (o texto solto das linhas antigas e o JSON quebrado, pela máscara do texto inteiro). O detalhe da tela
      mascara de novo o que tira do JSON. O pacote do G9 (o `ocorrencias.csv`) deve usar o mesmo `MascararDetalhes`.
    - **A busca** é a mesma nas duas fontes: **sem diferença de acento nem de maiúscula** ("nao" acha "não", "IMPRESSÃO"
      acha "impressão"; `BuscaSemAcento`), e nas ocorrências também pelo **título da dica** (a coluna "Resumo":
      "documento não impresso" acha a falha do cupom). O `LIKE` do SQLite só ignora a maiúscula no ASCII, então o SQL só
      **pré-seleciona** (a vogal, o c e toda letra fora do ASCII viram o curinga de uma letra; os códigos cujo título
      tem o texto e as linhas sem código das origens cujo título tem o texto também entram) e a conferência exata é em
      memória, **depois da máscara**: procurar um CPF pontuado ou um token não "acha" a linha onde ele foi escondido. As
      linhas que a conferência descarta não deixam buraco: o serviço lê mais do banco até encher a página, até **2.000
      linhas lidas** por página (então "a busca parou nas 2.000 ocorrências já procuradas: PgDn procura mais para trás",
      como o arquivo técnico); o cursor só vem quando há linhas depois. Assim o termo que só existe escondido responde
      como o que não existe ("Nenhuma ocorrência", sem o PgDn aceso), salvo se aparecer em mais de 2.000 linhas. Só lê:
      nada é gravado nem apagado pela aba (nem na D22). Quem decide é o `ServicoLogsCentral`, pelo `AcessoCentral` (sem
      a permissão, recusa: a tela não é a única barreira); a liberação que acaba esvazia a aba (`ConferirPermissoes`,
      como nas abas 2 e 4).
    - **Ocorrências com código e origem padronizados** (`Data/Repositorios/OcorrenciasLocais.cs`): o `log_local` ganha o
      **código** dentro do `detalhes` (JSON, sem mudar o schema; o `EsquemaNuvemTests` não muda), com a origem dele. O
      conjunto é **fechado** (`CodigoOcorrencia`, construtor privado): `IMPRESSAO_FALHOU`, `IMPRESSAO_FALHOU_SEM_FILA`,
      `FILA_IMPRESSAO_PAROU`, `CONFIGURACAO_ALTERADA` (impressora); `GAVETA_FALHOU`, `GAVETA_VOLTOU`;
      `REGISTRO_RECUSADO`, `REGISTRO_RESOLVIDO_ERP`, `COMANDO_FALHOU`, `MENSAGEM_ERP`, `RECUPERACAO_NUMERACAO` (sync);
      `BACKUP_FALHOU`, `BACKUP_COPIA_FALHOU`, `RESTAURADO_OFFLINE` (backup); `PIN_FORA_DOS_LIMITES` (login);
      `ERRO_INESPERADO` (sistema). Toda linha nasce no `Ocorrencias.Nova` (ou no
      `RepositorioTerminal.RegistrarOcorrenciaAsync`, que o usa; o `RegistrarLogAsync` de texto solto saiu): o código,
      os dados que ligam a ocorrência e, em `texto`, o detalhe técnico (a exceção); acentos como texto (a busca acha
      "não"). O código que a nuvem devolve na recusa fica à parte, em `codigo_nuvem` (antes estava no `codigo`). As
      linhas de antes desta versão continuam: sem código, a dica vem da origem; a origem `app` (o erro inesperado de
      antes) conta como **sistema** no filtro. As origens `caixa` e `venda` do plano entram com o primeiro ponto de
      gravação delas (nenhuma opção morta no filtro).
    - **Pontos de gravação novos** (plano 5.5): o documento que não saiu na impressora (`ServicoImpressao`: o tipo, a
      venda ou o fechamento e o erro; `aviso`, para não acender os "Erros recentes", que o Painel já mostra na
      Impressora), com o nome do documento em português ("Cupom da venda", "QR do PIX", "Relatório de fechamento do
      caixa"; o tipo cru fica no detalhe). O que só vale na hora e não fica na fila (o QR do PIX, `cancelado`, fora do
      F7) grava `IMPRESSAO_FALHOU_SEM_FILA`, cuja dica é "mostre a tela ao cliente", não o F7. A fila que parou no F7; a
      configuração da aba 3 gravada (`info`, o resumo; o antes e o depois ficam na auditoria); o comando do ERP que
      falhou (`ProcessadorComandos`, uma vez por comando: o `falhou` e a ocorrência na **mesma transação**, senão a
      repetição devolveria o resultado gravado e a ocorrência sumiria; o "não suportado nesta versão" tem a dica de que
      é normal); o backup que falhou (`ServicoBackup`, `aviso` pelo mesmo motivo da impressora: o item Backup do Painel
      já fica vermelho; se o banco também falhar, fica só no arquivo; com a restauração em curso, nada vai para o
      banco). O evento recusado e a decisão do ERP já gravavam desde o G7 (decisão 72) e ganharam o código. Os do plano
      que dependem de blocos seguintes ficam com eles: parâmetro alterado e backup manual (G11), pacote gerado (G9). O
      campo do documento na ocorrência é `tipo_impressao`, não `tipo_documento`: o mascarador esconde todo campo com
      "documento" no nome (o CPF/CNPJ).
    - **`LeitorLogArquivo`** (`App/Servicos/Diagnostico`): lê **pelo final**, em blocos de 64 KB, com
      `FileShare.ReadWrite` (o Serilog continua escrevendo o do dia), sem carregar o arquivo (até 20 MB, decisão 67): a
      primeira página de um arquivo de 20 MB lê dois blocos. A linha que começa com a data e o nível abre um registro; as
      seguintes (a exceção) são dele. Aceita os dois formatos da decisão 67 (com e sem o código do terminal) e a
      categoria do `ILogger`. Um dia com `_001`, `_002` (o limite de tamanho) é lido do mais novo ao mais antigo, como um
      só; o cursor é a **parte** do arquivo (o `_001`, não a posição na lista: o `_001` que o Serilog abre entre duas
      páginas entra no começo da lista, e o F5 relê a lista) e a posição do começo do registro (o arquivo só cresce no
      fim: nada se repete nem se pula; a parte que sumiu continua do fim da seguinte).
      Com um filtro que acha pouco, a página para depois de ler **8 MB** e diz "a busca parou na parte já lida do
      arquivo" (o PgDn continua dali): a tela nunca espera o arquivo inteiro. Linha solta no começo do arquivo vira um
      registro sem data; linha gigante sem quebra é cortada em pedaços de 1 MB; o BOM e o `\r` do Windows somem. A troca
      de filtro cancela a leitura em curso. O nível do arquivo vira o do `log_local` (`[WRN]` → aviso).
    - Fora deste bloco (plano 7): o pacote de suporte com `ocorrencias.csv` e `logs/` mascarados (G9, que usa estas
      peças); o envio remoto dos logs pelo ERP (`enviar_logs` continua "não suportado", PC-12); o nível Debug temporário
      com tela; a retenção do `log_local` (PC-11: só medir). Sem índice novo: a consulta entra pelo
      `ix_log_local_ocorrido_em` (o id é o rowid, a mesma ordem do índice; nenhuma ordenação à parte, o teste confere o
      plano), então o índice `(ocorrido_em, nivel)` do plano não foi preciso.
    Testes: `ConsultasLogLocalTests` (Data: o código, a origem, os dados e o texto no detalhe, os acentos como texto e
    as linhas de antes sem código; os filtros de nível, período, origem com o legado `app` e texto com o `%` e o `_`
    escapados, combinados (o texto no SQL é a pré-seleção); 137 linhas em 3 páginas sem repetir nem pular, com a mesma
    hora em várias e uma nova entre as páginas; o plano pelo `ix_log_local_ocorrido_em` sem `TEMP B-TREE`),
    `LeitorLogArquivoTests` (o Serilog de verdade escrevendo, com o arquivo aberto, nos dois formatos, a exceção junto
    do registro e mascarada, os filtros de nível e texto sem acento e o token que a busca não acha; o arquivo de 20 MB
    cuja primeira página lê até 2 blocos em menos de 1 s e o filtro do começo do dia que para no orçamento e acha na 3ª
    página; o dia com o `_001` paginado de 7 em 7 com blocos de 17 e 64 bytes, com acentos e `\r\n`, sem repetir nem
    pular, e a pasta do perfil mascarada na pilha; a linha solta, a sem fim de linha e o CPF pontuado),
    `CatalogoOcorrenciasTests` (todo código, achado por reflexão, tem dica e está no `Todos`; toda origem do filtro tem
    código; e nenhum arquivo do código cria `LogLocal` à mão nem usa o `RegistrarLogAsync`; todo tipo de documento
    impresso tem nome legível), `ServicoLogsCentralTests` (os segredos plantados no texto técnico — depois de uma
    quebra, entre aspas, no começo, num dado — mascarados no detalhe, no JSON que continua abrindo e na busca; a busca
    sem acento nem maiúscula e pelo título da dica, também o das linhas antigas; a página que a máscara esvaziaria
    completada do banco, sem pular nem repetir, e o limite de leitura; os períodos pelo dia da loja com a máquina em
    Tóquio; 20 mil linhas — um ano sem retenção, PC-11 — com o texto que não existe e o escondido que para nas 2.000
    lidas; e o serviço que recusa sem a permissão), `LogsCentralTelasTests` (o cupom que não saiu numa impressora de
    rede que não responde vira a ocorrência com a venda; levado a ontem, a MARIA abre a aba pela liberação do
    ENCARREGADO, o F6 até "Ontem" mostra só ele com "Documento não impresso", o detalhe com o código, o documento, a
    venda e o "F7 imprime de novo", a busca, o F8, o F3 para o arquivo do dia com a exceção mascarada, o F4, o mouse e
    os botões de 44 px em 1024 × 700, e nada gravado no `log_local` só por olhar; o "Erros recentes" do Painel que pede
    o supervisor e abre a aba nos erros de 24 h com o CPF mascarado, o F4 que apaga o aviso do Painel e o Shift+F4 que
    volta, o botão do Painel com a liberação já ativa (sem o PIN de novo), e a liberação que acaba esvaziando a aba e o
    serviço recusando; a busca que a máscara esvaziaria enchendo a página, com o rodapé "51 a 55"; o F7 com a
    impressora ainda desligada que grava um `FILA_IMPRESSAO_PAROU`, e o F7 que imprime, que não grava outro), mais o
    `CicloOnlineTests` (o `codigo` do PDV e o `codigo_nuvem` na recusa; o comando não feito e a mensagem do ERP gravados
    uma vez cada; o `log_local` que recusa a linha deixa o comando em `recebido`, e a repetição grava os dois), o
    `LeitorLogArquivoTests` (o `_001` aberto entre as páginas), o `ImpressoraTelasTests` (o QR do PIX que não saiu com o
    código sem fila) e o `PainelSaudeTests` (adaptado ao `RegistrarOcorrenciaAsync`; o `BACKUP_FALHOU` gravado; o backup
    que falha com a restauração em curso não grava nada).

74. **Histórico de uso na Central: quem cancelou, deu desconto ou abriu a gaveta, por operador, sem internet** (Central
    do PDV, bloco G10; plano 4.4 e 5.4; decisões do dono de 04/11/2026: PC-7, PC-8; PDV 32.1). A aba **6 Histórico de
    uso** mostra o `log_auditoria_local` em frases e o resumo da semana por operador, offline. **Uma migração de índices
    (`IndicesHistoricoUso`), nenhum contrato novo com a nuvem, nenhuma permissão nova** (a versão continua 0.9.1).
    - **Quem vê:** `pdv.auditoria.ver_local` (o Gerente e o Master; decisão 66), a própria ou a emprestada pelo
      **Ctrl+L** de quem a tem (decisão 67). O Encarregado não vê (PC-8): a liberação dele vale para as outras abas e a
      Central diz "ENCARREGADO não vê a aba 6" (decisão 68). Quem decide é o `ServicoHistoricoUso`, pelo `AcessoCentral`
      (sem a permissão, recusa: a tela não é a única barreira); a liberação que acaba esvazia a aba
      (`ConferirPermissoes`, como nas abas 2, 4 e 5: a lista, o resumo, o detalhe e também os nomes do filtro F7 e o
      texto buscado). Abrir grava o `central_acessada` (G2); a aba só lê, não grava nem apaga nada (nem na D22).
    - **A lista** (`ConsultasAuditoriaLocal`, Data): o mais novo primeiro, 50 por página pelo cursor (PgDn/PgUp, ou `+`
      e `−` do numérico; o rodapé conta as linhas mostradas). Cada linha: a hora (no fuso da loja), o grupo, a **frase**
      ("MARIA cancelou um item · liberado por CARLOS"; sem pessoa, o nome curto: "Relógio do Windows voltou"), a
      descrição que o caixa gravou (mascarada) e a **marca de envio**, com a palavra ao lado da cor (PDV 9.1): **só
      local** (a ação fora do `CatalogosNuvem.AcoesAuditoria`: desconto, item cancelado, Central aberta… ficam só neste
      caixa), **a enviar** (no catálogo, sem lote ou com o lote esperando), **✓ enviado** (o lote `auditoria.registros`
      confirmado: já está guardado na nuvem; o ERP não tem tela da auditoria do PDV), **recusado** (o lote rejeitado;
      quem resolve é o ERP, aba 4) e **descartado no ERP** (o lote recusado que o ERP descartou na fila de decisão:
      continua `rejeitado` e só o `resultado` diz, `ConsultasVendaLocal.Descartado`; não entra na nuvem). O cursor é a
      hora e os ids já mostrados nesse mesmo instante: o `id` é texto no SQLite e o EF não compara `Guid` com `<`; nada
      se repete nem se pula (o registro gravado no mesmo milissegundo do cursor entre duas páginas aparece uma vez na
      seguinte).
    - **Filtros, todos também pelo mouse:** o **período** (F3: hoje, ontem, 7 dias — o padrão, "o resumo da semana" — e
      30 dias; pelo **dia operacional** da loja, o fuso e a hora de corte, como as abas 1 e 2, não o calendário da aba
      5: a madrugada depois do corte é do dia de antes). **No máximo os últimos 30 dias**, na lista e no resumo, como as
      vendas e os caixas da Central (decisão do dono de 04/11/2026, no lugar dos 90 dias da PC-11): não há "tudo", e o
      `ServicoHistoricoUso` não lê antes disso seja qual for o filtro pedido; o banco guarda o resto (nada é apagado,
      PC-11) e a tela diz que vendas e caixas mais antigos ficam no ERP. O **grupo** (F4: acessos, vendas, caixa,
      configuração, sistema, plano 4.4; a ação de outra versão só aparece em "todos"), **quem fez** (F7: quem tem algum
      registro no período, pelo nome; o supervisor que só liberou aparece na frase, não como quem fez — **revisto pelo
      dono em 05/11/2026: o F7 traz também o que a pessoa liberou com o PIN, decisão 78**) e o **texto** (o
      campo, que recebe o foco). F3, F4 e F7 avançam e, com **Shift**, voltam um (como nas abas 1, 4 e 5); F8 limpa; F5
      lê de novo. A busca é a da aba 5 (decisão 73): sem diferença de acento nem de maiúscula, na descrição, no motivo e
      também no **verbo e no nome curto da ação** ("gaveta" acha a gaveta aberta; "venda paga" acha o cancelamento da
      paga), nunca nos nomes de quem fez ou liberou que a frase mostra (o SQL não os pré-seleciona; a pessoa é o F7); o
      SQL só pré-seleciona (pode trazer a mais, nunca a menos: as ações cuja descrição a tela troca, abaixo, entram
      sempre) e a conferência é no texto exibido, depois da máscara (o CPF que a operadora escreveu no motivo, o PIN do
      login negado e o pagador do PIX não "acham" a linha onde foram escondidos); a página é completada do banco até
      2.000 registros lidos.
    - **O detalhe** (Enter, `*` ou o duplo clique; Esc volta): quando, a frase, o grupo e a nuvem, o registro, o motivo
      e onde, todos mascarados (`MascaradorSuporte`), e do antes/depois **só os campos exibíveis**
      (`DescritorAuditoria.CamposExibiveis`: as `ChavesExibiveis` do terminal — na edição da impressora, só o que mudou,
      "impressora.ip: 192.168.0.50 → 192.168.0.51" — e os valores e referências que o caixa grava: valor, desconto,
      forma, número, documento, abas…), cada valor mascarado; o resto vira "+2 campos não mostrados aqui". Ficam de
      fora, mesmo mascarados: o `login_informado` do login negado (pode ser um PIN digitado no campo errado), o pagador
      e o `txid` do PIX à mão, o **`dinheiro_estimado`** da sangria recusada (o esperado da gaveta: O3, o fechamento
      cego) e todo campo de outra versão. Nunca o `chave`/token interno (`ChavesConfiguracaoTerminal.Internas` não cruza
      a lista). **A descrição que repete o que fica de fora** é trocada antes da máscara
      (`DescritorAuditoria.DescricaoExibivel`), na lista, no detalhe e na busca: o login negado vira "Login negado" (ou
      "Login negado na Central do PDV"), sem o que foi digitado no campo do usuário — o `LoginViewModel` e a Central
      gravam "Login negado para '9876'", e a máscara não reconhece um PIN solto de 4 a 6 dígitos —, e o PIX à mão vira
      "PIX de R$ 25,00 confirmado manualmente às 14:32", sem o nome do cliente. O `documento` só aparece quando é um
      impresso que o caixa grava (`cupom`, `fechamento_caixa`); outro valor vira `***` (o mascarador esconde o documento
      pelo **nome** do campo, o CPF, e o valor sozinho perde esse contexto).
    - **As frases** (`DescritorAuditoria`, App): cada ação que o caixa grava hoje tem grupo, verbo e nome curto, e
      também todas as do catálogo da nuvem (a versão seguinte não aparece crua); a desconhecida vira "registrou …" no
      grupo Sistema. Duas frases dependem do registro, não só da ação (`Descrever(registro)`): o **`venda_cancelada`** é
      a ação do caminho normal do cancelamento da **venda paga** (F12, com o dinheiro que sai da gaveta) e também da
      **em andamento** (o Shift+F4 com o `venda.cancelada` aceito; o `cancelar` fica só para a em andamento fora da
      sessão ou na nuvem T13), então a frase sai da venda do `registro_id` (`finalizada_em`: a em andamento nunca foi
      paga; sem a venda no banco, o `sai_da_gaveta` do `depois`, que só a paga grava): "cancelou uma venda paga" ou
      "cancelou uma venda em andamento"; e a **liberação dada a si mesmo** (o supervisor que libera o próprio caixa com
      o disco quase cheio: quem pediu e quem autorizou são ele) é "liberou com a própria permissão de supervisor", não
      "pediu uma liberação". O `DescritorAuditoriaTests` **varre o código** (o `RegistroAuditoria(…)`, o
      `RegistrarAuditoriaAsync(…)`, a entidade montada à mão, as constantes `Acao…`, o `Auditoria(…)` do caixa, o
      `new("liberacao", operador.Id…)` e o SQL da restauração) e quebra se surgir ação sem frase; a lista mínima do
      teste prova que a varredura não ficou cega.
    - **F6 Resumo por operador** do período (o "pronto quando" do plano; F3 muda o período; F6 ou Esc volta à lista):
      por pessoa, os **logins**, a primeira e a última atividade, as **vendas pagas** (pela hora do pagamento; a
      cancelada depois conta como venda e o cancelamento aparece à parte), os **itens cancelados**, as **vendas pagas
      canceladas** e as **em andamento canceladas**, os **descontos** — quantas vezes deu (pela auditoria) e em quantas
      vendas pagas e quanto (pelas vendas que continuam pagas: o desconto do item sem a promoção, que é da loja, e o no
      total sem os cascos descontados, C11c; o valor sai das vendas porque o desconto tirado ou a venda cancelada não
      deixam dinheiro a menos na gaveta) —, as **gavetas abertas sem venda** (o F11 › 9 e o teste da aba 3) e as
      **liberações** que pediu a outra pessoa e as que **deu como supervisor** (pelo `autorizado_por_id`; a "dada" ou
      "pedida" a si mesmo, como o gerente que entra pela Central com a permissão ou o supervisor que libera o próprio
      caixa, não conta em nenhuma das duas). As vendas pagas canceladas e as em andamento saem pela venda
      (`CancelamentosDeVendaAsync`, a mesma regra da frase): o Shift+F4 da operadora não aparece como "venda paga
      cancelada", o número que o dono usa para desconfiar de dinheiro tirado da gaveta. Entra quem fez algo, vendeu ou
      liberou no período, pelo nome. **Enter** numa pessoa (ou o botão) volta à lista só com o que ela fez; quem só
      vendeu ou só liberou não está no filtro "Quem" (quem fez): a lista mostra todos e a mensagem diz por quê ("CARLOS
      só deu liberações neste período: elas aparecem na frase de quem pediu"). As vendas são as **deste terminal** (o
      banco local é deste caixa).
    - **Índices (`IndicesHistoricoUso`, a migração do plano):** `log_auditoria_local(ocorrido_em, id)` (o período, na
      ordem da lista e do cursor, sem ordenação à parte), `(usuario_id, ocorrido_em)` (quem fez, a primeira e a última
      atividade) e `(acao, ocorrido_em)` (o grupo e as contagens do resumo). Diferente das vendas (decisão 70), aqui o
      índice paga: a auditoria não é expurgada (PC-11) e toda consulta é por período; sem ele, cada página varria a
      tabela inteira. Roda depois do backup `antes-migracao` como as outras (o teste aplica a migração sobre um banco na
      anterior com um registro e confere o backup, os três índices e o registro); não recria a tabela (os gatilhos da
      D22 ficam); `log_auditoria_local` é só local, então o `EsquemaNuvemTests` não muda. Medido com **um ano de
      auditoria (200 mil registros, ~550 por dia)** e as 120 mil vendas do G5: cada página, o filtro "quem", o grupo, o
      grupo raro em "tudo", o texto que não existe, as contagens, os cancelamentos de venda, as liberações pedidas e
      dadas, a atividade e as vendas da semana e do mês (o mês é o maior período da tela) ficam entre 1 e 40 ms (longe
      dos 300 ms); o teste confere pelo plano do SQLite que o `log_auditoria_local` entra sempre por um dos três índices
      (nunca a tabela inteira), que a lista do período não ordena à parte e que as vendas do resumo entram pelas sessões
      do período e pelo `ix_vendas_sessao_caixa_id` (nada que cresce com as vendas é varrido).
    - **Teclas e mouse:** ↑/↓ escolhem (a linha ou a pessoa do resumo), Enter detalhe, PgDn/PgUp página, F3 período, F4
      grupo, F7 quem, F6 resumo, F5 atualiza, F8 limpa, Esc fecha o detalhe ou o resumo e volta ao menu; toda tecla tem
      botão de 44 px; cabe em 1024 × 700. O foco fica no campo do texto (no resumo, na lista das pessoas); o ComboBox
      escolhido pelo mouse devolve o foco.
    - Fora deste bloco: o bloqueio de tela (`bloqueio`, G11) e o pacote de suporte com o `auditoria-resumo.csv` (G9)
      usam estas peças; a página de auditoria do PDV no ERP e ações novas no catálogo da nuvem continuam fora do plano;
      a retenção do `log_auditoria_local` (PC-11: só medir). A busca pelo **nome** de quem fez é o filtro F7 (o texto
      procura no que foi gravado, onde o nome do supervisor costuma estar).
    Testes: `ConsultasAuditoriaLocalTests` (Data: a migração sobre o banco anterior com o backup `antes-migracao`, os
    índices e o registro de antes; os filtros de período, quem, grupo e texto com o `%` e o `_` escapados, combinados, e
    a situação do lote pelo outbox, também o descartado pelo ERP; 137 registros em grupos do mesmo instante em 7
    páginas, com um novo entre as páginas e outro no mesmo milissegundo do cursor, sem repetir nem pular; as contagens,
    as liberações dadas e pedidas sem a "dada a si mesmo", os cancelamentos de venda paga e em andamento separados pela
    venda (e, sem a venda no banco, pelo `sai_da_gaveta`), na lista, no detalhe e nas contagens, a atividade e as vendas
    com o desconto do item sem a promoção, o do total sem os cascos, a cancelada que conta como venda e não como
    desconto, o item cancelado, a de outro terminal e a de fora do período; um ano de auditoria e 120 mil vendas abaixo
    de 300 ms pelos índices, pelo plano do SQLite), `DescritorAuditoriaTests` (a varredura do código e o catálogo da
    nuvem com frase; a frase com quem e quem liberou, sem pessoa e a de outra versão; a marca de envio pelo catálogo e
    pelo lote, com o descartado; a frase do cancelamento pela venda e a da liberação dada a si mesmo; a descrição
    exibível sem o PIN do login negado e sem o pagador do PIX; o antes/depois só com os exibíveis, mascarados: a edição
    da impressora só com o que mudou e sem a chave interna, o login digitado, o dinheiro estimado, o pagador do PIX, o
    `documento` só com os impressos conhecidos, o JSON quebrado) e `HistoricoUsoCentralTelasTests` (a MARIA vende com
    10% de desconto no item, cancela uma venda em andamento pelo caminho normal com o CARLOS liberando, tem uma venda
    paga cancelada no F12, abre a gaveta sem venda com um CPF no motivo, confirma um PIX à mão com o nome do pagador,
    tem uma sangria recusada; o login negado com o PIN no campo do usuário, como o código grava; o cadeado e o CARLOS
    que libera; as frases, "só local" e "a enviar", e o "✓ enviado" depois do lote confirmado; "cancelou uma venda paga"
    e "cancelou uma venda em andamento"; nem o PIN nem o pagador na lista, no detalhe ou na busca; a busca, o CPF
    escondido que não acha nada, o texto exibido que acha, os nomes da frase que não acham; o detalhe da sangria sem o
    estimado e o do login negado sem o login digitado; F4 e Shift+F4, F7, F8, o `*`; o F6 com os totais da MARIA — 1
    login, 1 venda paga, 1 venda paga cancelada e 1 em andamento, 1 desconto em 1 venda de R$ 1,29, 1 gaveta, 2
    liberações pedidas — e as 2 dadas pelo CARLOS; o F3 que vai de 30 dias a hoje, sem "tudo"; o Enter no CARLOS, que só
    liberou, com a mensagem, e o Enter que volta à lista só com ela; os botões de 44 px em 1024 × 700; nada gravado além
    da liberação e do acesso; a liberação que acaba esvaziando a aba, os nomes do F7 e o texto, e o serviço recusando;
    e, pelo login do dono, o registro de 40 dias atrás que não volta nem pelo serviço sem período, a liberação dada a si
    mesmo que não é "pedida", a busca que a máscara esvaziaria enchendo a página, com o rodapé "51 a 55", e as três
    páginas sem repetir).

75. **Parâmetros e backup na Central, e o bloqueio da tela por inatividade (desligado por padrão)** (Central do PDV,
    bloco G11; plano 4, 4.5 e 7; decisões do dono de 04/11/2026: PC-2, PC-7, PC-13; PDV 6.2.2, 6.8, 6.9, 7.4, 32.5). O
    gerente ajusta o que é do próprio caixa com validação e auditoria, vê as regras da loja como estão valendo e faz um
    backup agora, offline. **Nenhuma migração** (as chaves novas são de `configuracao_terminal`), **nenhum contrato novo
    com a nuvem, nenhuma permissão nova** (a versão continua 0.9.1).
    - **`ServicoParametrosLocais`** (App): os parâmetros do caixa — `tela.tema`, **`tela.bloqueio_inatividade_min`**
      (chave nova, de 0 a 120; **0 = desligado, o padrão**: PC-13 no lugar do 10 da spec 6.2.2) e
      `backup.pasta_secundaria` — gravados só no que mudou, num commit com a auditoria `editar` de `configuracao_terminal`
      (antes e depois só dessas chaves; o mesmo padrão do `ServicoHardware.GravarAsync`), e a ocorrência nova
      `PARAMETRO_ALTERADO` (`info`, origem sistema) no `log_local`. A pasta vai para a auditoria (que sobe no lote) e
      para a ocorrência **já pelo `MascaradorSuporte`** (o perfil do Windows no caminho vira `%USERPROFILE%`); só a
      `configuracao_terminal` guarda o caminho inteiro. Lê do banco antes de gravar (duas telas não gravam
      por cima com um "antes" velho) e recusa o que não mudou. Valida antes: os minutos na faixa e, **só quando ela muda**,
      a **pasta secundária** com o caminho completo, **fora das pastas do GenesisPDV** (dados, backup, logs, impressão e a
      pasta que contém dados e backup: a cópia no mesmo lugar do banco não protege de nada) e com o **teste de escrita**
      (cria a pasta se faltar, grava, lê e apaga um arquivo `.genesispdv-teste-…`; o mesmo do "Testar pasta"; a mensagem
      de falha sai mascarada). Vale pendrive, outra pasta da máquina ou **pasta de rede** (`\\servidor\…`, como a spec
      6.2.2 prevê; o backup já grava numa subpasta por terminal). A tela avisa que o backup é o banco inteiro, sem cifra
      (até a D41), com CPFs, e pede um pendrive guardado ou uma pasta (local ou de rede) que só a loja acessa. Gravar na
      Central pede `pdv.config.parametros_locais` (a própria, ou o supervisor na hora com usuário, PIN e motivo, 31.3: a
      liberação da Central só empresta o ver), com o liberador no `autorizado_por_id` e o motivo na auditoria. O
      **`PrepararAsync`** faz tudo o que se confere sem gravar (a faixa, o "nada mudou" lendo do banco, a regra da pasta e
      a unidade presente — o pendrive ligado —, só lendo o disco) e a aba 7 o chama **antes** do PIN do supervisor; o teste
      de escrita vem com a liberação. **Ctrl+Alt+T** (tema) continua sem permissão, mas passa pelo serviço e é auditado
      (`localizacao` "PDV › Venda › Ctrl+Alt+T"): parte do que está **no banco** (não da memória, que fica no padrão se a
      leitura da abertura falhou) e muda só o `tela.tema` — o bloqueio e a pasta ficam como estão, e a pasta de antes do
      G11 fora das regras de hoje não impede a troca; na D22 a auditoria recusada deixa o tema como estava e a mensagem da
      trava aparece. O `ServicoTema` só lê e aplica.
    - **Aba 7 Parâmetros** (`AbaParametrosViewModel`/`AbaParametrosView`; abre com `pdv.diagnostico.ver`, a própria ou a
      emprestada pelo Ctrl+L): os do caixa (o campo dos minutos recebe o foco — o numérico já digita —, o tema numa lista
      que devolve o foco ao fechar e a pasta), F2 Salvar, F6 Testar pasta, F5 Atualizar, Esc fecha o pedido do supervisor
      e volta ao menu; todos com botão de 44 px. Tudo o que se confere sem gravar vem **antes** do PIN do supervisor (ele
      não libera o que não vai gravar: 999 minutos, nada mudou, a pasta sem caminho completo). O **F6 Testar pasta** cria a
      pasta e grava um arquivo nela, então pede a **própria** `pdv.config.parametros_locais` (o ver emprestado pelo Ctrl+L
      não grava em disco); sem ela, o F2 testa a pasta depois da liberação. A mensagem do gravado fala só do que mudou (a
      pasta "testada agora" só quando ela mudou), e um texto de andamento ("Testando a pasta…", "Gravando…") aparece
      enquanto o disco ou a rede respondem. Abaixo, **as regras da loja só leitura** (PC-2: os caixas da mesma loja não
      divergem; editar continua só no ERP): cada chave de `ChavesConfiguracao` com o rótulo do ERP, o valor que está valendo em português
      ("Sim", "R$ 300,00", "sem limite", "Horário"), a origem (**definido no ERP para esta loja**, **para a empresa** ou
      **padrão do sistema**), o selo "🔒 definido no ERP" (spec 6.9), onde mudar ("ERP › Cadastros › Configurações › PDV
      (por loja: Lojas › Parâmetros)") e quando as regras desceram (o último pull do fluxo `configuracao`). O valor de
      outro tipo aparece como o padrão com o aviso, porque é o que o caixa usa (cada `Obter…Async` cai no padrão); o
      `null` também, nas chaves em que ele não quer dizer nada (as booleanas, as horas, a tolerância do fechamento): só
      onde ele tem sentido ("desligado", "sem limite", "sem teto") aparece como valor. O
      `RepositorioConfiguracoes.ValoresEfetivosAsync` lê todas numa consulta (loja ?? empresa ?? padrão, sem a de outra
      loja nem a excluída). Os rótulos ficam no `CatalogoRotulosConfiguracao` (App); nenhuma destas chaves é segredo
      (decisão 66), e nenhuma chave interna do terminal é regra da loja. A liberação da Central que acaba esvazia a aba
      (`ConferirPermissoes`, como nas outras), inclusive os campos do caixa (a pasta traz o perfil do Windows).
    - **Aba 8 Backup** (`AbaBackupViewModel`/`AbaBackupView`; `pdv.diagnostico.ver`): os backups deste caixa da pasta do
      PDV e da secundária, **uma linha por arquivo com onde está** ("pasta do PDV e secundária", "só na secundária";
      `ArquivoBackup.NaSecundaria`, lido fora da tela), quando, por quê em português (a cada 2 h, fechamento do caixa,
      saída do aplicativo, feito agora…) e o tamanho; o último backup que deu certo (`ultimo_backup_em`) e a última falha
      deste processo; a pasta secundária configurada. **F5 Fazer backup agora** (`ServicoBackup.FazerAgoraAsync`, motivo
      novo **`manual`**): o mesmo backup do periódico (a API de backup online, as duas pastas, a retenção), **fora da
      thread da tela** (`Task.Run`, como o periódico e o do fechamento: a cópia online, o sha256 e a cópia para o pendrive
      são síncronos e levariam a janela a "Não respondendo"); pede `pdv.config.parametros_locais` (a própria ou o
      supervisor na hora); **recusa com uma venda em andamento** (aberta ou em pagamento) no caixa aberto e durante a
      restauração, **antes** do PIN do supervisor (`ConferirAgoraAsync`: ele não libera o que vai ser recusado); com outro backup em curso, **espera** (um por vez) e a aba diz que está esperando. A falha vira a
      mensagem (mascarada) e conta como a do periódico (`UltimaFalha`, `BACKUP_FALHOU`); feito, grava a ocorrência nova
      `BACKUP_MANUAL` e a auditoria `criar` de `backup_local` (no catálogo; sobe no lote; no Histórico de uso, "fez um
      backup agora") com o arquivo, o tamanho e se a cópia saiu, quem pediu e quem liberou. Esse registro é melhor
      esforço: na D22, com o banco ocupado ou com a restauração começada nesse meio-tempo, o backup fica feito e a tela
      diz que o registro não foi gravado (não "não deu certo"). A tela do "Restaurar backup" usa os mesmos rótulos de
      motivo (`MotivosBackup.Rotulo`). O
      Painel de saúde fica verde no Backup (o item agora também diz "aba 8 Backup, F5"). **F9 Restaurar backup** aparece
      também aqui, só na Central aberta pelo login, e pede o PIN na hora na tela da restauração (como na aba 3). F6
      atualiza (F5 é o backup, como o plano e o Painel dizem), Esc volta.
    - **Bloqueio da tela** (PDV 7.4; PC-13: existe, desligado por padrão). `MonitorInatividade` (App): a janela avisa
      toda tecla, texto, clique, roda e movimento do mouse (o túnel, também o já tratado), medido pelo relógio
      **monotônico** (acertar a hora do Windows não bloqueia nem impede). A tela de venda (no relógio de 1 s, só a que
      está na frente) e a **Central aberta pela venda** conferem; com o `tela.bloqueio_inatividade_min` ligado, o
      operador logado e esse tempo sem uso, o `ShellViewModel.BloquearTelaAsync` troca a página pela
      **`TelaBloqueadaViewModel`** — a Central acaba ao trocar de página (com a liberação dela). **Nunca no meio do
      pagamento**: com a venda em pagamento ou um diálogo de pagamento na frente (o QR do PIX à espera do app do banco, a
      maquininha), o bloqueio por inatividade espera, porque o cliente está pagando e o QR sumiria. Também **F11 › 7** e
      **Ctrl+Alt+B**, mesmo com o bloqueio desligado (e no pagamento: o operador decidiu). A venda fica **como
      estava**: a tela de venda é a mesma, guardada na tela bloqueada (os itens, o diálogo aberto, que volta com o foco
      dele); nada é cancelado nem gravado de novo, e as teclas da venda não chegam
      atrás do bloqueio (a tela de venda sai da janela). Desbloqueia o **PIN do operador logado** (as regras e o bloqueio
      por tentativas do login, `AutenticarParaCentralAsync` com o login dele, sem abrir outra sessão) ou, com **F2**, um
      **supervisor** (`pdv.supervisor`, que não seja o próprio operador; spec 7.4); Esc volta do supervisor ao PIN ou
      limpa o PIN; os botões fazem o mesmo. O que não tem cara de PIN (fora de 4 a 8 dígitos: o leitor de código bipando
      no campo, 13 dígitos e o Enter) é recusado na tela, sem conferir: não conta tentativa nem bloqueia a operadora.
      Depois do desbloqueio volta a mesma tela de venda (a da Central bloqueada carrega a venda de novo) e o desbloqueio conta como uso. Alt+F4 na tela bloqueada com a venda em andamento é
      recusado como na venda. Auditoria, com a entidade **`tela_pdv`** (no ERP, `bloqueio` também é a conta de
      `usuarios` bloqueada por tentativas; quem filtra lá não confunde a tela do caixa com força bruta): **`bloqueio`**
      (já no catálogo; sobe) com `como` (`inatividade` ou `manual`) e os minutos; pelo PIN do operador, a ação nova
      **`desbloqueio`**, **só local** (fora do `CatalogosNuvem.AcoesAuditoria`, como o `central_acessada`: não entra no
      lote); pelo **supervisor**, a **`liberacao`** (já no catálogo; sobe, com ele no `autorizado_por_id`: é a sessão de
      outra pessoa reaberta com o PIN dele); e o **PIN recusado** (do operador ou do supervisor) grava o
      **`login_negado`** com o `login_informado`, como o login e a Central (sobe e vira `historico_logins` no ERP: quem
      testa PINs num caixa bloqueado aparece lá). Todas com frase no Histórico de
      uso. A auditoria é melhor esforço: na D22 o gatilho a recusa e a tela bloqueia e desbloqueia do mesmo jeito (o
      caixa nunca fica preso). Fica de fora: o bloqueio nas outras telas com operador (abertura, fechamento, troca de
      turno) e na Central aberta pelo login (sem operador no caixa; a liberação dela já acaba em 5 min sem uso).
    - **Chaves:** `tela.bloqueio_inatividade_min` entrou em `ChavesExibiveis.Caixa` (decisão 67; o antes/depois aparece
      no Histórico de uso) e na lista do `ChavesTerminalTests`. O `DescritorAuditoria` ganhou a frase do `desbloqueio` e
      os campos exibíveis `como`, `minutos`, `copia_secundaria`, `tamanho_bytes` e `motivo_backup`.
    - Fora deste bloco: o pacote de suporte (G9) com o `configuracao-terminal.json` e o `backups.csv`;
      `venda.qtd_alerta_multiplicador` e `pagamento.finaliza_ao_quitar` (6.2.2) continuam sem tela; exportar backup pela
      tela continua fora (o backup tem o banco inteiro sem cifra até a D41).
    Testes: `ParametrosCentralTelasTests` (pelo login, o CARLOS vê os do caixa no padrão e as regras da loja com o valor,
    a origem e onde mudar; a pasta sem caminho completo, a do próprio PDV e um arquivo no lugar da pasta recusados sem
    gravar nada; F6 testa o pendrive sem deixar arquivo; F2 grava o bloqueio e a pasta com o antes/depois só do que mudou,
    a ocorrência e o "nada mudou" na segunda vez; na aba 8, o F5 faz o backup nas duas pastas, a linha diz onde, a
    auditoria `criar` e o Painel verde no Backup; os botões de 44 px; a MARIA pela liberação da Central, com o gravar e o
    backup pedindo o supervisor na hora — Esc fecha sem gravar —, o CARLOS no `autorizado_por_id` com o motivo e sem o
    F9 pela venda; o backup agora recusado com a venda em andamento (pela tela, antes do PIN do supervisor); o bloqueio desligado que não bloqueia em 1 h, ligado
    em 10 min que a tecla adia e que bloqueia com a venda guardada, as teclas da venda presas, o PIN errado e o certo
    voltando à mesma venda com o item, o `bloqueio` com os minutos e a entidade `tela_pdv`, o `login_negado` do PIN
    errado, o `desbloqueio` só local, e o uso depois do desbloqueio; a Central da venda que bloqueia e volta à venda, e a
    do login que não bloqueia; Ctrl+Alt+B e F11 › 7, o F2 do supervisor, a própria operadora recusada (com o
    `login_negado`) e a `liberacao` com o CARLOS no `autorizado_por_id`; o Ctrl+Alt+T auditado; a faixa e a pasta do PDV
    recusadas no serviço e a permissão exigida; e, da revisão do bloco: o backup agora com um periódico em curso, que
    espera, avisa e lê o relógio fora da thread da tela; o backup feito com o registro recusado pelo banco e pela D22, e
    a tela que bloqueia e desbloqueia na D22; o Ctrl+Alt+T que parte do banco e não mexe no bloqueio nem na pasta; a
    MARIA pela liberação com a faixa, o "nada mudou" e a pasta recusados antes do PIN, o F6 recusado sem criar a pasta,
    o teste de escrita com a liberação e a aba que esvazia quando a liberação acaba; o leitor de código no PIN, que não
    conta tentativa; a inatividade que não bloqueia no pagamento e o Ctrl+Alt+B que volta ao pagamento com o foco; a
    pasta mascarada na auditoria e na ocorrência; a mensagem que só promete o teste da pasta quando ela mudou; o rótulo
    do `manual` na restauração), `CatalogoRotulosConfiguracaoTests` (toda chave de
    `ChavesConfiguracao`, por reflexão, com rótulo e nenhuma a mais nem interna; os padrões iguais aos do código; o valor
    em português, a origem e o inválido que vale o padrão, também o `null` onde ele não quer dizer nada),
    `DescritorAuditoriaTests` (o "fez um backup agora"), `CatalogoLocalTests` (Data: o valor efetivo pela loja, pela
    empresa ou pelo padrão, sem outra loja nem a excluída, e o último pull), `BackupLocalTests` (o `manual` nas duas
    pastas com o local de cada cópia e a retenção dele nas duas), mais o `AcessoCentralTests` e o `ChavesTerminalTests`
    com a chave e o tema novos.

76. **Pacote de suporte: o zip que o suporte entende sozinho, no pendrive, sem segredo** (Central do PDV, bloco G9; plano
    4, 4.6, 5.4 e 7; decisões do dono de 04/11/2026: PC-12 — o pendrive agora, o envio pelo ERP depois —, PC-7, D23
    mantida; PDV 32.1, 32.2). **Nenhuma migração, nenhum contrato novo com a nuvem, nenhuma permissão nova** (a versão
    continua 0.9.1).
    - **Onde gera:** a aba **P Pacote de suporte** (`AbaPacoteViewModel`/`AbaPacoteView`), com
      `pdv.diagnostico.pacote_suporte` — a própria ou a emprestada pelo **Ctrl+L** (decisão 67: o pacote só lê) —; o
      botão **"P  Pacote para o suporte"** no rodapé do Painel de saúde (e a tecla `P` nele), que leva à aba pelo mesmo
      caminho do menu (o cadeado pede o supervisor e a aba abre depois do PIN); e as telas **sem login**: a de **erro
      fatal** (`ErroFatalViewModel`: o banco corrompido sem backup, o de versão mais nova, a falha inesperada na abertura)
      e a de **terminal bloqueado** (desativado, hardware, suporte: `TerminalBloqueadoViewModel`), com **F2** ou o botão
      "Gerar pacote para o suporte". Do caixa ao pendrive em **três cliques**: ⚙, P e "Gerar e salvar" (o "pronto
      quando" do plano). A spec dizia "F11 › S › Gerar pacote"; o F11 › S continua só o status (o pacote fica na Central,
      que exige o caixa livre, e nas telas de erro). As abas "chega numa próxima atualização" acabaram: a P era a última
      (o `AbaEmBreveViewModel` saiu).
    - **Onde salva** (`IDestinosPacote`, `DestinosPacoteSistema`): os pendrives ligados e prontos (a raiz da unidade) e,
      por último e sempre, a pasta **`Documentos\GenesisPDV-suporte`** (criada na hora). Pendrive (`EhPendrive`): no
      Windows, o `DriveType.Removable` (o HD externo e o pendrive que o Windows vê como disco fixo não entram; a aba diz
      "nenhum pendrive reconhecido… salve nos Documentos e copie de lá"); no **Linux** o .NET tira o tipo do sistema de
      arquivos, não do barramento (só o `vfat` dá `Removable`; `exfat` e `ntfs` dão `Fixed`, `ntfs3` dá `Unknown`, o
      `fuseblk` do ntfs-3g dá `Network`; conferido no .NET 10), então vale a montagem sob `/media`, `/run/media` ou
      `/mnt` com `vfat`, `msdos`, `exfat`, `ntfs`, `ntfs3` ou `fuseblk` (e a `/boot/efi`, que é `vfat`, não entra). A aba lista
      os dois com ↑/↓ (o primeiro pendrive já escolhido), **F5** procura o pendrive de novo (o que acabou de ser ligado),
      **Enter** ou **F2** gera; as telas sem login usam o primeiro (o pendrive, ou os Documentos). O nome é
      `suporte-loja<código>-cx<nn>-AAAAMMDD-HHMM.zip` (a hora da loja; sem terminal, `suporte-caixa-…`); o do mesmo minuto
      ganha `-2`, `-3` (nunca apaga outro). Grava num `.parcial` e só no fim troca pelo nome certo: o pendrive tirado no
      meio não deixa um zip pela metade com o nome de pronto. Fora da thread da tela, um por vez (o segundo espera), e a
      tela diz "gerando…"; o Esc volta ao menu sem cancelar, e a volta à aba durante a geração não mexe em nada (o
      "gerando…" fica e o Enter não enfileira outro); depois de pronto, a volta procura o pendrive de novo sem apagar a
      frase com o nome do arquivo. Quem pede é conferido de novo **depois de esperar** o pacote da frente (a liberação do
      Ctrl+L que expirou ou a Central que fechou nesse meio-tempo recusam: o pacote não sai em nome de quem já não
      libera), e a liberação que acaba durante a geração a cancela (o `.parcial` é apagado); com o zip pronto, o registro
      sai mesmo assim.
    - **O que entra, por lista de permitidos** (`ServicoPacoteSuporte.ArquivosPermitidos`; o nome fora dela é recusado
      por `ExigirPermitido`, a segunda barreira): `manifesto.json` (a versão do app, o sistema, o computador, o código
      curto e o `terminal_id`, a empresa pelo código, a loja e o caixa, a situação, o servidor só pelo host, quando foi
      ativado, o último backup e a restauração, as pastas pelo mascarador, as migrações, quem gerou e quem liberou,
      quando, os avisos e o **SHA-256 e o tamanho de cada arquivo**), `saude.json` (a rodada completa do Painel de saúde),
      `status-sync.json` (a situação do ciclo, o `StatusDetalhadoSync` do F11 › S, os recusados sem decisão e os
      descartados no ERP, e a contagem do outbox por situação, pelo índice), `outbox.csv` (id, tipo, sequência, situação,
      descartado no ERP, tentativas, as datas, o lote, o último erro e as dependências — **sem payload, contexto nem o
      `resultado` da nuvem**: os não confirmados até **20.000 por situação** e os **2.000 confirmados mais novos**; o
      manifesto diz o corte de cada um, com o total), `comandos.csv` (os 100 mais novos; o tipo mascarado e o resultado,
      que é JSON — `{"erro": e.Message}` com a quebra de linha e a aspa escapadas —, pelo `MascararDetalhes`, valor a
      valor: como texto, o `senha=` depois do `\n` e o `"token"` escapado passavam; o mesmo na lista de comandos da aba 4),
      `ocorrencias.csv` (o `log_local` dos últimos 30 dias, até 20.000, o `detalhes` pelo `MascararDetalhes` da decisão 73,
      valor a valor), `logs/` (o arquivo técnico dos **últimos 7 dias**, mascarado), `configuracao-terminal.json` (só as
      `ChavesExibiveis`, filtradas **no SQL** e de novo na escrita; o valor pelo `MascararDetalhes`, como o
      `valor_json` das regras: o caminho da pasta do backup com o perfil escondido e o campo de nome sensível inteiro,
      para a chave nova que entrar na lista com um segredo dentro),
      `configuracoes-efetivas.json` (as regras da loja do `CatalogoRotulosConfiguracao` com o valor exibido, o JSON, a
      origem e o último pull: a mesma lista de permitidos da aba 7, nunca outra chave do espelho), `backups.csv` (nome,
      quando, por quê, tamanho, pasta do PDV ou secundária; sem o caminho), `fila-impressao.csv` (os 500 mais novos de
      cada situação, **sem os bytes**), `disco.json` e `auditoria-resumo.csv` (quantas vezes cada ação por dia da loja nos
      últimos 7 dias, até 100.000 registros, o corte dito no manifesto: **sem quem, motivo, descrição nem antes/depois**). As leituras são as do `ConsultasPacoteSuporte`
      (Data), que só projetam as colunas que o pacote leva: a identidade **sem o `token_protegido`**, o outbox sem o
      payload, a fila sem o conteúdo, a configuração sem as internas; cada uma entra por um índice que já existe (o
      outbox por situação, com a igualdade, como a aba 4). Cada parte é à parte: a que falha (o banco ocupado) vira um aviso
      no manifesto e o resto entra.
    - **O que nunca entra** (nenhum é lido): o `pdv.db`, o `-wal`, o `-shm`, os backups (`*.db`, `*.gz`), a
      `chave_terminal`, as chaves internas do terminal (`backup.chave`, `terminal.chave_privada`, `token.pendente`, o
      resumo da ativação — por isso o manifesto não tem a razão social, que o Sobre lê de lá), o token, os hashes de PIN
      (o espelho `usuarios` não é lido), os payloads e o contexto do outbox, os bytes dos impressos e o
      `encerramento.json`. Todo texto passa pelo `MascaradorSuporte` (decisão 67) antes de entrar: o CPF/CNPJ pontuado, o
      campo de nome sensível (também o CPF sem pontuação num `cpf_cnpj`), o BR Code, o hash argon2, o bloco PEM, o
      `Bearer`, o `senha=`, o perfil e a conta do Windows. A **conta que ativou o caixa** (`ativacao.conta`, uma chave
      interna que a tela de "ativado com outra conta" mostra) é lida só para ser escondida: vira `%CONTA_ATIVACAO%` em
      todo arquivo do zip (`MascaradorSuporte.OcultarConta`: `DOMÍNIO\usuário` em qualquer lugar, também escapada no JSON;
      o nome curto do Linux só entre aspas). No CSV, o texto que o Excel leria como fórmula (`=`, `+`, `@`, tabulação,
      retorno e o `-` quando o valor todo não é um número: `-1+cmd|' /C calc'!A0` vindo do `ultimo_erro` da nuvem ou do
      resultado de um comando) ganha um apóstrofo (`CampoCsv`; só o número negativo fica como está); `;` e BOM, para o
      Excel em português abrir direto.
    - **O arquivo técnico** é mascarado **registro a registro** (a linha que abre um registro e a exceção que vem atrás,
      `LeitorLogArquivo.AbreRegistro`): o bloco PEM e o JSON de várias linhas não se partem entre duas máscaras. Lido do
      mais novo ao mais antigo com `FileShare.ReadWrite` (o Serilog continua escrevendo o do dia), até **200 MB** lidos
      (sete dias normais cabem com folga, decisão 67); passou, os mais antigos ficam de fora e o manifesto diz quais. O
      registro gigante (um laço que grava um texto enorme) é mascarado em pedaços de 4 MB; cortado no meio de uma chave
      privada, o pedaço é escondido do `BEGIN` ao fim e as linhas seguintes até o `END` ficam de fora (o resto da chave
      nunca sai sem o `BEGIN` que a reconheceria); se o `END` nunca vem (o log truncado dentro da chave), o descarte para
      no registro seguinte, com a linha "[restante da chave privada omitido…]" no lugar e um aviso no manifesto (o resto
      do arquivo não some junto).
    - **Modo sem banco** (as telas sem login; plano 4.6): só o `manifesto.json` (sem o "gerado por"), os `logs/`
      mascarados e o `diagnostico.txt` (o título e o texto da tela, mascarados, com o aviso); **não abre o banco** (o banco
      pode ser o problema: o teste confere que nenhum byte do `pdv.db` muda e nada é criado ao lado). O
      `ServicoPacoteSuporte` pede no construtor **só o que este modo usa** (os caminhos, o relógio, a sessão, os destinos,
      o leitor do log e o logger); a Central, o banco, o sync, o Painel de saúde, o backup e as configurações são pedidos
      ao `IServiceProvider` na hora, dentro de cada parte do modo completo — o "O caixa não conseguiu abrir" nasce
      justamente da falha de um desses, e o pacote dele não pode depender deles (o teste quebra o `VerificadorSaude` ao
      montar e gera pelo botão). A mensagem de erro do F2 só fala do pendrive quando a falha é de disco. A ocorrência só
      onde o banco abriu: na tela de terminal bloqueado grava o `PACOTE_GERADO` (melhor esforço; a mensagem diz "sem login,
      na tela de terminal bloqueado" e a dica explica que aí não há quem no histórico de uso); na de erro fatal, só o log
      de texto. As duas telas mostram "o pacote contém registros técnicos do caixa…: entregue só ao suporte", e os botões
      têm 44 px.
    - **Restauração do backup** (aba 3 › F9 e aba 8, pelo login): como o backup, o Painel e o sync, o pacote é suspenso
      (`SuspenderParaRestauracaoAsync`, chamado pelo `RestaurarBackupViewModel`): cada leitura e a gravação do pacote no
      banco passam uma por vez com ela (a restauração espera a em curso por até 10 s), e depois que ela começou nenhuma
      parte lê nem grava — o pacote sai só com o manifesto e os logs, o aviso diz por quê, e a auditoria e a ocorrência
      não vão para o banco restaurado.
    - **Auditoria e ocorrência** (modo completo): a `exportar` (já no catálogo da nuvem; sobe no lote) com a entidade
      **`pacote_suporte`**, quem está na Central, quem liberou no `autorizado_por_id` (`AcessoCentral.AutorizadoPor`,
      decisão 67), a `localizacao` "PDV › Central do PDV › Pacote de suporte" e no `depois` o arquivo, o tamanho, o
      **SHA-256 do zip** e o destino (`pendrive` ou `documentos`, nunca o caminho, que tem o perfil do Windows); e a
      ocorrência nova **`PACOTE_GERADO`** (`info`, origem sistema, com a dica). No Histórico de uso, "gerou o pacote de
      suporte" (`DescritorAuditoria`; os campos `sha256` e `destino` exibíveis). Melhor esforço, como o backup agora
      (decisão 75): na D22 (o gatilho recusa a auditoria) ou com o banco ocupado, o pacote fica pronto e a tela diz que não
      ficou no histórico.
    - Fora deste bloco (plano 8, PC-12): o envio remoto do pacote pelo ERP (`enviar_logs` continua "não suportado";
      `POST /sync/logs`, o armazenamento e o "Pedir logs" no ERP ficam para a fase seguinte); o nível Debug temporário; a
      retenção do `log_local` e do outbox (PC-11: só medir); exportar o backup pela tela.
    Testes: `PacoteSuporteTelasTests` — a **varredura de segredos** (o critério de bloqueio do bloco): token (nos bytes
    do `token_protegido`, no `token.pendente`, num `Authorization: Bearer` do log, no `detalhes`, no erro do outbox, no
    resultado de um comando e na auditoria), chave privada (`terminal.chave_privada` e um PEM na exceção do log),
    `backup.chave` (na configuração e num JSON do log), hash de PIN (no espelho `usuarios`, no log e no texto técnico de
    uma ocorrência), CPF (pontuado e em `cpf_cnpj`) e BR Code (no payload do outbox, nos bytes da fila, no log e numa
    ocorrência) plantados no banco, na configuração e no log; **nenhum** aparece nos bytes do zip nem em nenhum arquivo
    dele descompactado (também com as aspas do CSV e do JSON desfeitas, e o token em base64); o zip sem `.db`, `-wal`,
    `-shm` nem `.gz` e só com nomes da lista; o manifesto que confere o tamanho e o SHA-256 de cada arquivo; o que entrou
    está lá, mascarado (o recusado, a ocorrência, o comando, a contagem da auditoria, a fila, a exceção do log com a
    chave escondida); a `exportar` com o hash do zip e sem o caminho, e o `PACOTE_GERADO`; o segundo pacote do mesmo
    minuto que não apaga o primeiro e vai para os Documentos sem pendrive (F5); ↑/↓, Enter, os botões de 44 px e o Esc;
    a MARIA pelo botão do Painel com o cadeado, o CARLOS liberando e o `autorizado_por_id`; o pacote na D22 com o aviso;
    o serviço que recusa sem a Central e sem a permissão e os nomes fora da lista; o **erro fatal com o banco corrompido
    e sem backup**: F2 gera o pacote sem banco (manifesto, `diagnostico.txt`, logs) com o banco intocado; o terminal
    bloqueado que gera sem login e grava a ocorrência; e o registro gigante cortado no meio da chave privada, que não vaza
    o resto dela. Na revisão do bloco: o comando que falhou com o erro em várias linhas e aspas (o `senha=` e o `Bearer`
    escapados) entra na varredura, e a aba 4 também o mascara; a conta que ativou o caixa na tela de terminal bloqueado
    (`%CONTA_ATIVACAO%`); a chave privada sem o `END` (o resto do log fica, com o marcador); o `CampoCsv` (`-1+1` e o DDE
    com apóstrofo, `-12.5` sem); o valor da configuração com `senha` e `pin`; o `EhPendrive` (exFAT, NTFS e FAT sob
    `/media`, a `/boot/efi` fora); o erro fatal por um serviço que não monta, pelo botão; a volta à aba P durante a
    geração (Esc, a aba 0 e a tecla `P` do Painel: o "gerando…" fica, o botão não gera outro, um zip só, e a frase do
    último pacote fica depois da volta pelo botão do Painel); a Central fechada enquanto o pedido esperava (recusado,
    nada gravado); a restauração suspendendo o pacote (só os logs, sem a `exportar`, e o `Suspenso` depois da
    restauração de verdade); e o outbox e a auditoria além do limite (volume sintético por `INSERT … WITH RECURSIVE`),
    com o corte no manifesto. As pastas de destino dos testes ficam dentro da pasta do PDV de teste (apagadas junto).
    Mais o `CatalogoOcorrenciasTests` (o código novo com dica) e o `DescritorAuditoriaTests` (a frase).

77. **O ERP mostra a saúde do computador do caixa** (Central do PDV, bloco G15; plano 6 e 7; PDV 32.2; SYNC 21.1, 21.2;
    ERP 12.4). Só a nuvem e o ERP mudam: **o PDV não muda** (continua 0.9.1, nada no contrato do heartbeat, nenhuma
    migração em nenhum banco). O dono vê pelo ERP o que o heartbeat já mandava desde a 1B e ninguém mostrava.
    - **API:** o `GET /api/terminais/:id` (`TerminalDetalhe` do shared) ganhou `discoLivreMb`, `tamanhoBancoMb` e
      `filaImpressaoPendentes`, lidos das colunas que o `POST /sync/heartbeat` já gravava em `terminais` (MD 3.15.1). Só
      o detalhe: a listagem (`TerminalResumo`) não muda, porque o plano pediu o detalhe e a coluna nova na lista seria
      uma decisão de tela à parte. Como o heartbeat grava o disco e o banco só quando vêm preenchidos (`?? undefined`, a
      regra de sempre da telemetria), um heartbeat que não conseguiu medir não apaga o último valor; a fila vem sempre
      (padrão 0 no contrato).
    - **Limites no shared** (`terminais.ts`): `nivelDiscoLivre` com `DISCO_LIVRE_AVISO_MB = 1024` e
      `DISCO_LIVRE_CRITICO_MB = 200`, os mesmos do Painel de saúde (`OpcoesSaude.DiscoAvisoBytes`/`DiscoBloqueioBytes`,
      decisão 69): o PDV compara bytes e manda MB arredondado para baixo, então "menos de 1 GB" lá é exatamente `< 1024`
      aqui (e `< 200` para o vermelho, em que o caixa não abre sessão nova sem o supervisor). `nivelFilaImpressao`:
      qualquer comprovante é âmbar. O heartbeat soma o que espera e o que falhou (`fila_impressao` `pendente` ou
      `falhou`), por isso o ERP **nunca pinta a fila de vermelho** (o Painel separa os dois; o ERP não sabe). O tamanho
      do banco não tem cor (PC-11: só medir; não há expurgo nem limite).
    - **SYNC 21.2 revista:** a linha "Disco" dizia "< 1 GB vermelho (PDV 32.2)"; a 32.2 revista no G4 diz < 1 GB amarelo
      e < 200 MB vermelho, e o ERP segue o PDV (o dono vê a mesma cor nos dois lugares).
    - **Tela** (`DetalheTerminal.tsx`, bloco novo **"Saúde do computador"** depois dos quatro blocos de cima, na largura
      toda como o Histórico: no grid de duas colunas o quinto bloco ficaria sozinho, com meia linha vazia): **Disco
      livre** ("47,1 GB"; abaixo de 1 GB o selo âmbar "850 MB · pouco espaço", abaixo de 200 MB o vermelho "150 MB ·
      quase cheio"), **Banco do caixa** ("412 MB", GB com uma casa a partir de 1024 MB) e **Fila de impressão** ("Nenhum"
      ou o selo âmbar "2 comprovantes não impressos": não "esperando", porque o número inclui os que falharam). O banco
      do ERP é **só o arquivo `pdv.db`** que o heartbeat mede (`FileInfo.Length`), sem o `-wal` e o `-shm`; o Sobre e o
      Painel somam os três (`MedidorDisco.TamanhoBanco`), então com um WAL grande antes do checkpoint o caixa mostra mais
      que o ERP. Só o formato segue o Sobre; o PDV não muda. Quando há cor, **o que fazer vai escrito embaixo**, numa
      linha própria na largura toda do bloco (não ao lado do rótulo, que ficaria espremido no celular; não só na dica: o
      dono olha de relance, e no celular não há passar o mouse), com as frases do Painel de saúde (`VerificacaoDisco`):
      no âmbar, "Libere espaço: apague arquivos que não são do caixa (downloads, fotos, vídeos) ou chame o suporte",
      e que abaixo de 200 MB o caixa não abre caixa novo e o supervisor pode liberar por 1 h; no vermelho, que abrir
      caixa novo está bloqueado (a venda em curso continua), a mesma frase de apagar e a liberação de 1 h. Nunca
      "programas que não usa": o driver da impressora, o TEF e o acesso remoto do suporte são programas. Para a fila,
      conferir papel e impressora e imprimir de novo na Central do PDV › 3 Impressora e gaveta (F7). A última linha diz
      de quando são os números: "Fila do último heartbeat (há 3 min); disco e banco da última medida." (a fila vem em
      todo heartbeat; o disco e o banco só quando o caixa conseguiu medir, e o anterior não é apagado; "há menos de 1
      min" no lugar de "agora") ou "O caixa ainda não mandou heartbeat.". **Sem heartbeat há mais de 24 h** (o
      `sem_contato` do ERP 12.1, pelo `ultimoHeartbeatEm`): os selos ficam **cinza** com o mesmo texto e, no lugar do
      que fazer, "Dado antigo: o caixa não manda heartbeat há mais de 24 h. Confira no Painel de saúde do caixa (Central
      do PDV › 0) antes de agir." (o disco pode já ter sido liberado ou enchido; mandar liberar espaço hoje com um dado
      de dez dias seria pedir o que talvez não precise). Sem o campo ("—", caixa que nunca informou). No **revogado**,
      só os últimos valores, sem selo nem cor (não há mais o que resolver). Os componentes `<DiscoLivre>` e
      `<FilaImpressao>` (o selo, com `modo` normal/antigo/sem_cor), o `dicaDiscoLivre`/`dicaFilaImpressao` (o que fazer)
      e o `tamanhoMb` ficam em `rotulos.tsx`, com o `data-nivel` (normal/aviso/critico) e o `data-antigo` que os testes
      conferem, como o `<DesvioRelogio>` (README do ERP › decisão 44). O `Campo` do detalhe ganhou a `dica` (a linha de
      baixo) e o valor passou a ser um `div` (o selo não cabe num parágrafo).
    - **Fora deste bloco:** coluna ou selo de disco na listagem de terminais e no Dashboard; alerta automático de disco
      quase cheio (`alertas`, SYNC 21.3 não tem um e criar exigiria regra de abrir/fechar como o `RELOGIO_DESVIO`); o
      "Solicitar logs" (envio remoto do pacote, PC-12, fase seguinte).
    Testes: `packages/shared/src/terminais.spec.ts` (`nivelDiscoLivre` nos limites 1024/1023 e 200/199, sem valor
    `null`; `nivelFilaImpressao` 0 e mais), `apps/erp-web/src/paginas/terminais/Terminais.test.tsx` (o `tamanhoMb`; o
    `<DiscoLivre>` e o `<FilaImpressao>` em cada faixa com o `data-nivel` e a cor que o Mantine grava no selo, cinza no
    dado antigo e sem cor no revogado; o `dicaDiscoLivre` nas duas faixas com as frases do Painel e sem "programa", e
    o `dicaFilaImpressao`; o detalhe com o disco crítico, o banco, a fila "não impressos" em âmbar, o que fazer fora da
    linha do rótulo, a origem "há 3 min" e o bloco fora do grid; a faixa âmbar com o que fazer e "há menos de 1 min";
    o heartbeat de dez dias com os selos cinza e o "Dado antigo" no lugar do que fazer; o detalhe sem os campos, com
    "—", "Nenhum" e "ainda não mandou heartbeat", e o revogado sem nenhum `data-nivel`) e
    `apps/api/test/integracao/terminais.test.ts` (os nulos e o 0 antes de qualquer medida; o heartbeat real com 850 MB,
    412 MB e 2 na fila chegando ao detalhe; o seguinte sem medir mantendo o disco e o banco e zerando a fila; a listagem
    sem a telemetria).

78. **Respostas do dono de 05/11/2026 na Central: o Encarregado cancela a venda paga e o "Quem" do Histórico de uso traz
    quem liberou** (Central do PDV, depois do G15; decisões do dono de 05/11/2026; PDV 13.3, 31.2, 32.1; roadmap D23).
    Duas respostas, sem pergunta nova: as duas saem decididas (não há "padrão até a confirmação do dono"). Versão
    continua **0.9.1**; nenhum contrato novo com a nuvem; **uma migração local de índice** (`IndiceAuditoriaAutorizadoPor`)
    e **nenhuma migração SQL na nuvem**.
    - **Encarregado cancela a venda paga do caixa aberto** (resposta à pergunta da decisão 66; diferente do Supervisor de
      caixa, que continua sem). `PDV_ENCARREGADO` em `perfis-padrao.ts` passa a ser `[...PDV_SUPERVISOR,
      'pdv.venda.cancelar_venda_finalizada']` — a permissão que o `ServicoVenda.CancelarFinalizadaAsync` e o
      `DialogoCancelarVendaFinalizadaViewModel` conferem desde o C11b: com ela, o encarregado logado cancela sem pedir
      ninguém; o operador e o supervisor pedem a liberação do PIN dele (`AutenticadorOffline.LiberarAsync` exige
      `pdv.supervisor` + a permissão, como sempre), e ele vai em `cancelamento_autorizado_por_id`, no `autorizado_por_id`
      dos estornos e na auditoria. **D23 continua valendo**: a permissão só alcança a venda **da sessão de caixa aberta**
      (`PrepararCancelamentoAsync` recusa a de outra sessão; a aba 1 Vendas mostra "Venda de caixa já fechado não se
      cancela no caixa" seja quem for) e não existe permissão de cancelar venda de caixa fechado (os testes do G1 que
      falham se ela aparecer continuam). Nada muda no código de cancelamento do caixa; mudam os textos que diziam "só o
      gerente": a recusa da liberação de quem não tem a permissão ("… não tem a permissão para cancelar venda paga
      (gerente ou encarregado)."), a ajuda F1 ("Ctrl+Del cancelar venda paga (gerente ou encarregado)"), o aviso da aba
      1 Vendas e os comentários; na nuvem, a explicação da regra "Quem libera o cancelamento da venda paga" da Prontidão
      (README da API › decisão 143), que passa a contar o encarregado com PIN como liberador. **Empresas já criadas:** pelo
      **seed idempotente do pós-migração**, o mesmo caminho do G1 (README da API › decisão 10): o `db:migrate:empresas`
      reaplica o seed em toda empresa, acrescenta a permissão ao perfil de sistema que nunca a teve e sobe o
      `permissoes_versao` dos usuários dele (o caixa recebe o perfil novo no próximo pull); a empresa que tirar a
      permissão do perfil não a recebe de volta. Por isso **não há migração SQL de empresa** (nem número novo de
      migração Drizzle: este branch está na 0019, a `main` na 0023 e o `funcionalidade/fase2-p5` na 0024 — e lá a
      resposta do Estoquista também foi pelo seed, sem a 0025 —; nada a renumerar no merge). A **descrição** do perfil
      de sistema mudou ("Supervisor de caixa + cancelar a venda paga do caixa aberto…"); o seed só a troca na empresa que
      ainda tem a descrição do G1 (`descricoesAnteriores` em `PerfilPadrao`; a que a empresa reescreveu fica).
    - **"Quem" do Histórico de uso inclui quem liberou com o PIN.** O `FiltroAuditoria.UsuarioId` passa a trazer o que a
      pessoa **fez** (`usuario_id`) **e** o que ela **liberou** para outra (`autorizado_por_id`), no SQL
      (`ConsultasAuditoriaLocal.Filtrar`); a lista de nomes do F7 (`UsuariosAsync`) junta os dois (duas leituras, cada uma
      pelo seu índice): o supervisor ou encarregado que só liberou passa a aparecer no F7 e, pelo Enter do resumo F6, a
      lista dele deixa de cair em "todos" (a mensagem "só deu liberações" saiu). **Como a tela diz que a linha entrou por
      ter liberado:** o `RegistroHistoricoUso.PorLiberacao` (a pessoa do filtro não é quem fez e é quem autorizou) põe o
      selo **LIBEROU** antes da frase (em âmbar, a palavra sempre ao lado da cor, PDV 9.1), a frase continua a de sempre
      ("MARIA cancelou uma venda em andamento · liberado por CARLOS"), a leitura para o leitor de tela começa por "CARLOS
      liberou com o PIN:", o rodapé explica o selo (`"LIBEROU": a ação foi de outra pessoa e CARLOS liberou com o PIN`) e
      o detalhe ganha a linha "Na lista porque CARLOS liberou com o PIN (a ação foi de MARIA).". O que a pessoa fez com a
      liberação de outro, ou liberou para si mesma, é "fez" (sem selo). O rótulo de acessibilidade do filtro passou a
      "Quem fez ou liberou". O resumo por operador não muda (as liberações dadas já eram contadas à parte).
      **Índice:** `ix_log_auditoria_local_autorizado_ocorrido_em` (`autorizado_por_id, ocorrido_em`), migração EF
      `IndiceAuditoriaAutorizadoPor` (depois do backup "antes-migracao" de sempre; só cria o índice, nenhum dado muda):
      com o `OR` das duas colunas o SQLite usa os dois índices, e o "quem liberou" de 30 dias com um ano de auditoria
      fica abaixo dos 300 ms do G10.
    - Testes: `permissoes.spec.ts` do shared (o Encarregado = Supervisor + só o cancelamento da venda paga; o Supervisor
      sem; a descrição nova e a anterior), `provisionamento.test.ts` (a empresa do G1, sem a permissão e com a descrição
      antiga: o pós-migração acrescenta só no Encarregado, troca a descrição, sobe o `permissoes_versao` do encarregado
      uma vez e não o do supervisor; reaplicado, nada muda; tirada pela empresa, não volta, e a descrição reescrita
      fica), `prontidao.test.ts` (o supervisor com PIN não resolve "Quem libera o cancelamento da venda paga"; o
      encarregado resolve), `CicloOnlineTests` (a declaração do `PDV_ENCARREGADO` acrescenta só essa chave ao supervisor),
      `GestaoVendasTelasTests` (a liberação do SUPERVISOR é negada e a venda continua paga; a do ENCARREGADO cancela, com
      ele em quem autorizou e na auditoria; o serviço recusa a liberação do supervisor sem a tela),
      `ConsultasAuditoriaLocalTests` (o filtro pela pessoa que só liberou, o F7 com ela, a migração do índice com a
      liberação de antes e o desempenho com o índice novo no plano) e `HistoricoUsoCentralTelasTests` (o F7 com o CARLOS,
      cada linha dele com o selo na tela, a leitura, o rodapé e o detalhe; a MARIA sem selo; o Enter no CARLOS pelo resumo
      vai à lista dele).

## Lacunas conhecidas (próximas fases)

SSE e snapshot, a recuperação de terminal antigo e a cifra do backup (22.3; a 22.1 chegou no C17, decisão 61),
exportação de pendências na
tela de desativado, comandos `enviar_logs`/`atualizar_app`/`reservar_faixa`,
as demais teclas do F11 (sangria, reforço, movimentos, limite de gaveta, resumo diário, status do sync e devolução de
cascos chegaram no C10b, decisão 53; a configuração do terminal e a abertura avulsa da gaveta, na I4, decisão 63), TEF, PIX dinâmico, crediário e as demais formas
da PDV-2 (dinheiro, maquininha e PIX estático chegaram no C11a, decisão 54), confirmação de idade e
horário restrito (fora da 1C pela O20 e a O21 do dono; só o espelho `restricoes_horario_venda` existe), "Bloqueia venda
sem estoque" nas alternativas do combo, a opção "Com estoque" do filtro da pesquisa F2 (PDV 10.3; a "Promoção" chegou no F3-B36, decisão 127; o
resto da 10.3 chegou no F2-B36, decisão 83), a venda de variações (até a Fase 3, o caixa recusa o produto com variações, decisão 81), a
escolha do lote no caixa (Fase 3: a nuvem baixa o lote por FEFO, D48; a venda com complementos chegou no F3-B15,
decisão 102; o preço digitado do "Produto genérico" e do "Solicita preço PDV", lacuna da Fase 1 que faltava nesta lista,
o `Ctrl+F6` e o acréscimo no total, no F3-B16, decisão 103; o serviço avulso `Ctrl+S` fica no backlog, D77), a foto do produto na tela (`pdv.exibe_foto_produto`, decisão 86; no painel do item desde o F3-B24, decisão 111), agrupamento configurável (`pdv.agrupa_produtos`) e `pdv.desmembra_produto_kit`,
na Central do PDV (Ctrl+Alt+C ou F11 › 8, aba 3: impressora, gaveta e "Restaurar backup", decisões 61, 63 e 68) o leitor serial, o
TEF e a tela (a balança serial chegou no F3-B22, decisão 109), SQLCipher, AppImage e atualização automática (o instalador do Windows e o `.deb` chegaram na implantação I3, decisão 62; o `.deb` saiu da distribuição na decisão 80; a reimpressão e a gestão de vendas chegaram no C11b,
decisão 55; o desconto pelo valor do casco, no C11c, decisão 56). A senha da forma
(`formas_pagamento.senha_liberacao_hash`) e a do cliente usam o mesmo `VerificadorArgon2` quando as telas chegarem (a
ordem dos parâmetros do node-argon2 já é tratada).

Fila de decisão da nuvem (1C/C8, README da API › decisão 135): o reprocessamento e o descarte pelo ERP chegam ao
caixa pelo `eventos_resolvidos` que já existe (o `aplicado` vira `confirmado`, o `descartado` guarda o resultado); o
catálogo `CatalogosNuvem` ganhou a ação `evento_reprocessado`. A venda renumerada pela nuvem ("Aplicar com novo
número", faixa a partir de 9.000.001, T27) continua com o número do caixa no banco local: o `resultado` do evento traz
o número novo, que a gestão de vendas (F12, C11b, decisão 55) mostra ao lado do número do caixa; o comprovante
reimpresso continua o original, com o número do caixa.

79. **Versão 0.10.0: a Central do PDV** (05/11/2026). A `<Version>` do `Directory.Build.props` passa de 0.9.1 para
    **0.10.0** (e os exemplos do `GenesisPDV.iss` e do `gerar-instalador.ps1`), porque a Central (blocos G1 a G11, G9 e
    G15, decisões 66 a 78) muda o que o operador vê: a engrenagem ⚙ e o ⚠ na barra, as abas novas e as migrações locais de
    índices. Sobe o número do meio, e não o último, porque é funcionalidade nova, não correção. Nada muda no protocolo
    com a nuvem (`versoes_schema`), então o 0.9.x instalado continua vendendo com a API nova até a loja atualizar. O
    release sai pelo workflow "PDV release" e entra na página de download pela Implantação com `publicar_pdv`.

80. **PDV só no Windows: na CI, no release e na distribuição** (decisão do dono de 05/11/2026, para economizar minutos
    do GitHub Actions: GitHub Pro, 3.000 minutos por mês, e o runner Windows cobra 2×; D21; CONTRIBUTING.md › CI). As
    lojas usam só Windows, e o PDV no Linux era só para testes — e o job do PDV no Linux era o que mais gastava. O
    Linux deixa de ser **plataforma suportada de distribuição**:
    - **CI** (`.github/workflows/ci.yml`): o job do PDV deixa a matriz `ubuntu-latest`/`windows-latest` e roda só no
      `windows-latest`, com o mesmo nome de antes (`PDV (.NET 10) – windows-latest`): restore `--locked-mode`, build,
      a impressora de teste do spooler (decisão 63), os testes, o instalador e o teste dele (decisão 62). Saem o `.deb`
      (`gerar-pacote.sh` e `testar-deb.sh`), o artefato `GenesisPDV-deb` e a abertura do app com Xvfb no Linux. A
      definição de pronto da Fase 0 ("o PDV abre, cria o `pdv.db` e aplica as migrações locais") continua conferida no
      Windows pelo `testar-instalador.ps1`, que abre o PDV instalado com os caminhos da loja até "Banco local pronto".
    - **Formatação:** o `dotnet format --verify-no-changes`, que só rodava no PDV do Linux, vai para um job leve no
      `ubuntu-latest`, `PDV (.NET 10) – formatação` (checkout, SDK pelo `global.json`, `restore --locked-mode` e o
      format; sem build nem teste), com a mesma condição de mudanças do PDV (saída `pdv` do `mudancas.sh`). Fica no
      Linux para não depender do runner Windows (cobrado a 2× e mais lento para subir) nem das quebras de linha do
      checkout dele: o resultado é o mesmo da conferência local do `CLAUDE.md` › Checks.
    - **E2E PDV ↔ API** (`e2e-sync`, decisão 47): continua no Linux, como estava — é o teste da sincronização com a
      API (o PDV headless contra a API e o PostgreSQL do runner), não da distribuição.
    - **Release** (`.github/workflows/pdv-release.yml`): gera, testa e publica só o instalador do Windows (o `.exe` e o
      `.exe.sha256`); saem o job do `.deb` e o `.deb` das notas e dos arquivos do release. A Implantação
      (`implantacao.yml`, `publicar_pdv`) já só baixava e publicava o `.exe` e não muda; a página de download nunca
      ofereceu o `.deb`.
    - **O código continua multiplataforma:** nada muda no C# (o `ProtetorArquivo` do token no Linux, o
      `PermissoesGrupo`, as pastas de `/var/lib/genesispdv`, o transporte de dispositivo da impressora); o PDV compila e
      a suíte inteira roda no Linux do ambiente de desenvolvimento (as sessões na nuvem rodam os checks do `CLAUDE.md`
      no Linux), e os testes só de Windows (spooler, DPAPI) seguem pulando lá. O inverso também vale: os ramos só de
      Linux dos testes (as permissões `2770`/`g+rw` do `InicializacaoTests`, o `ProtetorArquivo` do `CriptografiaTests`)
      deixam de rodar na CI e ficam para a rodada local. Os scripts de `instalador/linux` ficam
      no repositório, **sem uso na CI** e sem garantia de que continuem funcionando; voltar a distribuir para Linux
      exige trazer de volta o job do `.deb` (o histórico do git tem o desenho da decisão 62) e o AppImage, que nunca
      chegou.
    - Nada muda no protocolo com a nuvem (`versoes_schema`) nem na versão do PDV: o instalado nas lojas continua igual.
    Na mesma economia, fora do PDV: o job TypeScript da CI roda só os testes unitários (shared, API e ERP), e a
    integração da API roda só no job do PostgreSQL 18, a versão da produção (antes rodava também no 16, no job
    TypeScript). Isso não foi pedido pelo dono, que falou só do PDV: foi escolha técnica, depois **decidida pelo dono
    em 05/11/2026** seguindo a recomendação (roadmap §16, D59); CONTRIBUTING.md › CI.

81. **Guarda do produto com variações: o caixa recusa em vez de vender o pai** (Fase 2, F2-B34; F2-Q2 = roadmap D44,
    **decidida pelo dono em 05/11/2026: recusar** — o dono respondeu em 04/11/2026 que as variações não entram na
    Fase 2, D43; PDV 10.2; MD 6.1; README da API › decisão 181; sai na release R1 do PDV, no fechamento do PR-8; sem
    migração local, sem mudança no `Esquema.g.cs` nem no protocolo). Antes, o EAN de uma variação resolvia para o produto pai e
    vendia com o preço e o saldo do pai — a baixa errada só aparecia no inventário.
    - **Quem recusa:** `ProdutoResolvido.ExigeVariacao` (Core) é verdadeiro quando o código lido é o de uma variação
      (`VariacaoId`, novo no `ProdutoResolvido`, de `produtos_codigos_barras.variacao_id`) ou quando o produto é o pai
      `com_variacoes` com variação ativa (`ProdutoVenda.TemVariacoesAtivas`); `GuardaVariacoes.Motivo` devolve
      "Produto com variações: venda disponível na próxima versão" com a chave ligada. O `ServicoVenda.IncluirResolvidoAsync`
      — o caminho do bipe (`ProcessarEntradaAsync`) e da pesquisa F2 (`IncluirDaPesquisaAsync`) — confere antes de
      tudo, e a recusa é uma `RegraNegocioException` comum: a mensagem na barra (ou o erro no diálogo da pesquisa), o
      campo limpo, a venda não abre e o número não é gasto. O combo e a venda recuperada após queda não passam por
      aqui (o componente do combo com variações fica para a Fase 3, com o ERP já travando a criação do tipo, F2-B1).
    - **O catálogo só marca** (`CatalogoLocal`): o `ResolverAsync` leva a `variacao_id` do código; o `MontarAsync` marca
      os pais `com_variacoes` com alguma `produtos_variacoes` ativa e não excluída (uma consulta só, e só quando há pai
      desse tipo entre os produtos); na pesquisa só por números, o código de uma variação dá a linha dele (como o de
      uma embalagem), para a inclusão saber que é a variação. O pai **sem** variação ativa (o legado do Nuvem3 sem
      grade, ou só com inativas) vende como simples, e o `com_complementos` vende sem os complementos (PDV 10.2): só
      `com_variacoes` é recusado (a crítica do plano). `TemVariacoesAtivas` é `[JsonIgnore]`: é fato da resolução, não
      entra no snapshot da venda (`produtos_venda_snapshot`).
    - **Chave `pdv.recusa_produto_com_variacoes`** (`ChavesConfiguracao.RecusaProdutoComVariacoes`, padrão `true`, por
      loja; desce no fluxo `configuracao` como toda `pdv.*`), lida da loja do terminal a cada inclusão de produto com
      variações (só desse; os outros não leem a chave). Desligada, vende o pai como antes, e a nuvem aceita e abre o
      alerta de cadastro (API › decisão 181). Na aba 7 Parâmetros da Central, "Recusa produto com variações no caixa"
      (`CatalogoRotulosConfiguracao`), e o padrão confere com o catálogo (`CicloOnlineTests`, `CatalogoRotulosConfiguracaoTests`).
    - **Compatibilidade:** o PDV 0.10.0 das lojas continua vendendo o pai (a nuvem não recusa), e o ERP avisa ao ligar
      `produtos.variacoes_habilitadas` com caixa abaixo de `VERSAO_PDV_GUARDA_VARIACOES` (`0.11.0`, a versão prevista da
      R1; README do ERP › decisão 69). A versão do PDV não muda neste bloco (fica para o fechamento do PR-8).
    - Testes: `GuardaVariacoesTests` (Core: a recusa com a chave ligada e nenhuma com ela desligada, o item do pai com
      ela desligada; pai sem variação ativa, complementos e simples entram), `CatalogoLocalTests` (Data: o EAN da
      variação com a `VariacaoId`, o do pai e o código interno marcados, o legado só com variação inativa e excluída e o
      "Com complementos" sem marca, a pesquisa por nome e a só por números com a linha da variação) e
      `VariacoesTelasTests` (App: a recusa pelo bipe do EAN da variação, do pai e do código interno sem abrir a venda,
      pela pesquisa F2 no diálogo; o legado e a porção com complementos vendem; com a chave desligada na loja, o EAN da
      variação vende o pai).

82. **F4 "Outras lojas" na pesquisa: o saldo online das lojas e do CD, sem travar a venda** (Fase 2, F2-B35; F2-Q12 =
    roadmap D53, **vale a recomendação, sem resposta explícita do dono** — padrão até a confirmação do dono; PDV 10.3;
    SYNC 1.4, 17.5, 20.2; README da API › decisão 182, do ERP › decisão 70; sai na release R1 do PDV, no fechamento do
    PR-8; sem migração local, sem mudança no `Esquema.g.cs` e **fora do T13**: nenhum tipo de evento nem versão nova).
    - **Cliente:** `IClienteSync.SaldosOutrasLojasAsync` (`GET /sync/consultas/saldos-outras-lojas?produto_id=`) com o
      prazo próprio `TemposLimiteSync.Consulta` = **3 s** (o operador está com o cliente no balcão; o do pull é 30 s).
      Records `RespostaSaldosOutrasLojas`/`SaldoLocalOnline` em `Protocolo/Contratos.cs`, pela fixture
      `saldos-outras-lojas.resposta.json` (`ContratosTests`). Só leitura: `X-Requisicao-Id` novo a cada envio.
    - **`IConsultaOutrasLojas`/`ConsultaOutrasLojasHttp`** (`GenesisPDV.Sync/Cliente/ConsultaOutrasLojas.cs`) devolve os
      saldos ou o aviso, **nunca exceção para a tela** (só o cancelamento de quem chamou): o terminal sem nuvem
      (demonstração) e o caixa **já dado como offline** pelo ciclo (2 falhas seguidas, `OfflineDesde` preenchido) nem
      chamam; a falha de rede, o prazo estourado, o 5xx/503, a resposta fora do contrato e o **404 da API antiga** (sem
      `detalhes.produto_id`) dão "Consulta indisponível (requer conexão)"; o 404 com `detalhes.produto_id` dá "Produto
      não encontrado na nuvem"; o 403 `ESCOPO_INVALIDO` com `detalhes.chave` (a chave desligada na nuvem) dá "desligada no
      ERP", e o mesmo 403 sem ela (o terminal em desativação, SYNC 3.8) dá a mensagem da API; o 429, "aguarde
      um minuto"; o 409 `HARDWARE_ALTERADO`, o aviso do hardware. Ainda sem contato nenhum (antes do primeiro heartbeat)
      tenta: pode estar online. A consulta não mexe na situação do ciclo (não conta como falha de transporte).
    - **Tela:** `F4` (e o botão "Outras lojas [F4]") no diálogo da pesquisa (`DialogoPesquisaViewModel.OutrasLojas`; o
      `F4` da tela de venda continua sendo Remover item, porque a tecla do diálogo trata antes) abre
      `DialogoOutrasLojasViewModel` sobre o produto selecionado: "Consultando a nuvem…", depois cada local com a
      quantidade na unidade do produto ("1.250 UN", "120,5 UN", "-2 UN"), a loja do caixa primeiro em negrito com
      "(esta loja)", e a nota de que é a quantidade vendável na nuvem agora (sem as vendas não sincronizadas) — ou, no
      produto que não controla estoque (`controla_estoque` falso: sem controle, combo, serviço ou produzido), a nota
      disso. A chave **`pdv.consulta_outras_lojas`**
      (`ChavesConfiguracao.ConsultaOutrasLojas`, padrão `true`, por loja; na aba 7 da Central, `CatalogoRotulosConfiguracao`)
      é lida do espelho antes: desligada, o aviso sem chamar a API. **`Enter` ou `Esc` voltam à pesquisa** (o mesmo
      `DialogoPesquisaViewModel`, com o filtro e a seleção) e cancelam a consulta em andamento: a venda nunca espera.
      Liberada a qualquer operador (sem permissão própria, D53). O `F1` cita o `F4` da pesquisa.
    - **Compatibilidade:** o PDV novo diante da API anterior ao F2-B35 recebe 404 e mostra "requer conexão" (a ordem
      de implantação continua API primeiro). A versão do PDV não muda neste bloco (fica para o fechamento do PR-8).
    - Testes: `ConsultaOutrasLojasTests` (Sync: a rota com o `produto_id` e o token, a fixture; o prazo de 3 s por
      padrão e o estourado em "requer conexão" antes de 3 s; a API antiga, a rede fora e o 503; o sem nuvem e o
      offline confirmado sem envio, o ainda sem contato com envio; os avisos do 404 do produto, do 403 da chave e do sem
      ela, do 429, do 409 e de outra recusa; o cancelamento de quem chamou), `ContratosTests` (a fixture) e
      `OutrasLojasTelasTests` (App, com a consulta trocada: online as quantidades e a loja do caixa marcada; offline
      "requer conexão"; a chave desligada na loja avisa sem consultar; o produto sem saldo próprio com a nota "não
      controla estoque"; a consulta que demora, cancelada pelo `Esc` com o `ct` repassado, e o `F4` seguinte consultando
      de novo; em todos, `Esc` ou `Enter` voltam à pesquisa com o filtro sem incluir nada e o `Enter` nela inclui o
      produto).

83. **Pesquisa F2 pelo índice FTS5 local, com marca, localização, atacado, promocional e estoque** (Fase 2, F2-B36,
    bloco marcado opcional no plano e incluído na R1 do PDV pela recomendação do plano, sem resposta explícita do dono;
    PDV 10.3; MD 4.2; SYNC 6.10; sai na release R1, no fechamento do PR-8; uma migração local nova, **sem mudança no
    `Esquema.g.cs`, sem migração na nuvem e fora do T13**: nenhum evento, nenhum tipo novo em `versoes_schema`).
    - **Estrutura** (migração EF `BuscaProdutosFts`, SQL escrito nela): a tabela de conteúdo `produtos_busca_texto`
      (`id` inteiro, `produto_id` único, `texto`: nome, código interno, código numérico, marca e categoria principal, em
      maiúsculas e sem acento, normalizados no C# como a busca da Fase 1) e a tabela virtual **`produtos_busca`** (FTS5,
      `content='produtos_busca_texto'`, **tokenizador `trigram`**), mantida pelos três gatilhos da tabela de conteúdo.
      Não é espelho: fica fora do modelo do EF e do `Esquema.g.cs`. A migração é idempotente (apaga o que existir com
      esses nomes antes de criar). O SQLite empacotado (`SQLitePCLRaw.bundle_e_sqlite3` 2.1.13, o do EF; nenhum pacote
      novo) tem a FTS5 compilada em todas as plataformas: o `IndiceBuscaProdutosTests` confere o `ENABLE_FTS5`, e roda
      no job do PDV no Windows da CI.
    - **Por que trigrama:** a pesquisa continua casando **trechos** em qualquer ordem, igual à da Fase 1 ("350" acha
      "LT350ML", "neken" acha "HEINEKEN"); o tokenizador por palavras só acharia o começo das palavras. A palavra de 3
      letras ou mais vai ao `MATCH` (entre aspas, as aspas internas dobradas: nunca vira operador); a mais curta ("2L"),
      que o trigrama não indexa, é filtrada com `instr` no próprio SQLite. Ativos e não excluídos, por nome, até 50. O
      código de barras fica fora do texto de propósito: no meio de 13 dígitos quase todo trecho de 3 números aparece, e
      "350" traria centenas de produtos pelo EAN; o EAN continua no bipe e na pesquisa só por números (decisão 65).
    - **Preenchimento sem voltar o cursor:** a abertura (`InicializadorBanco` → `IndiceBuscaProdutos.GarantirAsync`, logo
      depois das migrações e antes do login) confere a estrutura, a marca pendente e a contagem contra `produtos`; a
      primeira abertura depois da atualização acha a contagem diferente e preenche com o espelho que já existe, em lotes
      de 5.000 produtos, cada um numa transação curta (50 mil produtos ≈ 2 s). O SQLite não tira acento em SQL, por isso
      o texto sai do C# e o preenchimento é da abertura, não da migração. A falha do índice nunca impede a abertura.
    - **Manutenção:** o `AplicadorPull` recalcula, na mesma transação da página, o texto dos produtos gravados e dos
      produtos das marcas e categorias gravadas (a marca renomeada muda o texto dos produtos dela); o
      `RepositorioEspelhos` (demonstração e testes) faz o mesmo. Tudo sob um `SAVEPOINT`, com um `SAVEPOINT` aninhado que
      força a FTS5 a gravar ali dentro (ela junta as escritas em memória e só grava no `SAVEPOINT`, no `RELEASE` ou no
      `COMMIT`: a falha no `RELEASE` desfaria o ponto e voltaria no `COMMIT` da página, que nunca passaria). Se falhar
      (FTS5 corrompida), desfaz só o índice, marca a reconstrução (`configuracao_terminal` `busca.reconstruir_indice`,
      chave interna) e **a página e o cursor seguem**; o próprio pull refaz o índice logo depois, no máximo uma vez a cada
      15 minutos. No caso extremo em que o ponto de salvamento se perde (a falha desfez a transação inteira, como num
      disco cheio: o Microsoft.Data.Sqlite recusa o `ROLLBACK TO` com `InvalidOperationException`, tratada junto com a
      `SqliteException`), a página falha uma vez e a atualização fica suspensa neste processo até a reconstrução, para o
      cursor nunca parar numa página.
    - **Recuperação:** sem a estrutura completa, com a marca pendente ou com a consulta da FTS5 falhando (a falha marca a
      reconstrução), a pesquisa usa **a busca em memória da Fase 1**, com as mesmas regras e o mesmo texto: o caixa nunca
      fica sem pesquisa. O `integrity_check` da abertura que acusa **só** a `produtos_busca` (toda linha a cita) descarta
      a estrutura e a abertura refaz, em vez de bloquear o caixa como banco corrompido; qualquer outro problema continua
      bloqueando. O descarte só acontece **depois** da conferência das migrações desconhecidas: o banco de uma versão mais
      nova (I3) continua recusado sem nenhuma escrita. A restauração de backup (PDV 32.5) aplica a mesma regra: o backup
      tirado com a FTS5 corrompida (offline o índice só se refaz na abertura seguinte, e os backups do dia a levam junto)
      continua válido; a restauração descarta o índice no arquivo restaurado e marca a reconstrução, e a abertura o refaz.
    - **Tela:** o diálogo da pesquisa (980 px) ganhou o cabeçalho e as colunas Código, EAN, Descrição, **Marca**,
      **Local.** (`produtos.localizacao`), **Estoque**, Un., Varejo, **Atac.** e **Promo.** (em destaque âmbar). Atac. e
      Promo. mostram só o que a venda cobraria, com a regra do `MotorPreco` (o menor candidato vale): o promocional
      vigente e **menor que o varejo da linha** (que pode ser o preço da loja, `produtos_lojas.preco_venda`: a loja com
      preço próprio menor que a promoção geral não vê a promoção), e o atacado menor que esse varejo e **fora do combo**
      (que não recebe atacado, PDV 10.9.1); os dois ficam vazios na linha da embalagem. O estoque é o estimado da inclusão (PDV 29.1, `SaldosEstimadosAsync`),
      só no terminal real e com **`pdv.exibe_estoque_busca`** ligada na loja (chave que já existia no catálogo, padrão
      ligada; agora lida pelo PDV e na aba 7 da Central); "—" no produto sem saldo próprio (não controla, combo,
      produzido, serviço); desligada, a coluna some inteira. O saldo é sempre na unidade do produto: na linha da embalagem
      (o DUN do fardo, com Un. "FD 12") ele vem com a sigla ("240 UN"), para não ser lido como 240 fardos. A resposta de
      um filtro já trocado é descartada (só a do
      último filtro aparece). `ICatalogoProdutos.PesquisarAsync` passou a devolver `ProdutoPesquisado` (com a marca e a
      localização).
    - **Fora deste bloco:** o filtro `(Tab) Todos | Com estoque | Promoção` do desenho da PDV 10.3 não entrou (o plano
      do F2-B36 não o traz); fica nas lacunas conhecidas, para um plano futuro. A
      opção "Promoção" chegou no F3-B36 (decisão 127).
    - **Desempenho:** 50 mil produtos, "heineken 600" com a marca e o estoque: ≈ 30 ms (o critério do plano é < 300 ms;
      a CI usa o teto de `GENESISPDV_TETO_CONSULTA_MS`).
    - Testes: `IndiceBuscaProdutosTests` (Data: a FTS5 no SQLite empacotado; o banco do PDV anterior, já em uso,
      migrado e preenchido na abertura com o cursor intacto, e a segunda abertura sem refazer; a reconstrução com o mesmo
      esquema da migração; trechos, acento, ordem, marca, categoria, palavra curta, aspas, inativo e excluído; o índice e
      a busca em memória dão o mesmo resultado; a marca, a categoria e o produto renomeados; a FTS5 ausente e a
      corrompida, com a pesquisa em memória e a abertura refazendo; a corrompida num banco de versão mais nova, recusado
      sem descarte; o backup com a FTS5 corrompida restaurável; a suspensão de último recurso e a reconstrução que a tira;
      50 mil produtos). As regras e a medição conferem que quem respondeu foi o índice (direto em
      `IndiceBuscaProdutos.PesquisarAsync` e o índice ainda pronto depois das buscas), e não a busca em memória de
      reserva. `AplicadorPullTests` (Sync: o pull recalcula o texto do produto, o da marca e o da categoria, a versão
      velha não muda nada e o tombstone tira da pesquisa; a FTS5 corrompida não impede a página nem o cursor, e o pull
      refaz o índice; a reconstrução que falha só é tentada de novo depois dos 15 minutos) e `PesquisaTelasTests` (App:
      as colunas novas, o estoque no terminal real com "—" no combo e com a sigla na linha da embalagem, o promocional
      vencido, futuro, maior ou igual ao varejo e maior que o preço da loja escondido, o atacado do combo e o não menor
      que o varejo escondido, a resposta de um filtro velho descartada, e a coluna escondida com a chave desligada e na
      demonstração).

84. **Versão 0.11.0: a release R1 da Fase 2** (10/11/2026, fechamento do PR-8). A `<Version>` do `Directory.Build.props`
    passa de 0.10.0 para **0.11.0** (e os exemplos do `GenesisPDV.iss` e do `gerar-instalador.ps1`), porque o PR-8 muda
    o que o operador vê: a recusa do produto com variações (decisão 81), o F4 "Outras lojas" (decisão 82) e a pesquisa
    F2 com as colunas novas pelo índice FTS5 (decisão 83, com a migração local `BuscaProdutosFts`). Sobe o número do
    meio, como na decisão 79. É a versão que a nuvem usa para saber quem tem a guarda das variações
    (`VERSAO_PDV_GUARDA_VARIACOES` em `packages/shared/src/produtos.ts`, o aviso do ERP ao ligar as variações): as duas
    precisam andar juntas. Nada muda no protocolo (`versoes_schema`): o 0.10.0 instalado continua vendendo com a API
    nova até a loja atualizar. **Ordem na implantação:** primeiro a API (a rota do F4 é nova; o 0.11.0 com a API antiga
    só mostra "Consulta indisponível"), depois o release "PDV release" e a Implantação com `publicar_pdv`.

85. **Versão 0.12.0: a release R2 da Fase 2, com uma migração só e uma volta só do cursor do `catalogo`** (11/11/2026,
    fechamento do PR-10, F2-B45; SYNC 17.4.2, 17.5; MD 3.6.8, 6.2; README da API › decisões 191 e 192).
    - **O que muda no espelho:** as colunas calculadas das imagens nas marcas (`logotipo_url`, `logotipo_sha256`) e nas
      categorias (`imagem_url`, `imagem_sha256`) — os produtos já tinham `foto_url`/`foto_sha256` desde a 1A, como
      colunas só locais, e agora elas estão no `Esquema.g.cs` como projetadas e conferidas pelo `EsquemaNuvemTests`
      (saíram da lista `ColunasSoLocais`) — e os espelhos `produtos_grupos_complementos` e `produtos_complementos`
      (`ProdutoGrupoComplementosRegistro`, `ProdutoComplementoRegistro` em `Entidades/TabelasCatalogoComplementar.cs`,
      com o índice pelo produto e pelo grupo; F2-Q1 = D43). Só o espelho: o uso dos complementos na venda é da Fase 3, e
      o caixa continua vendendo o `com_complementos` sem eles (decisão 81).
    - **Uma migração EF só** (`Migracoes/<data>_FaseDois.cs`), no padrão da `FormasPagamentoLojas` (C8b): adiciona as
      colunas e as tabelas e volta o cursor do `catalogo` a 0, e a versão local das **marcas** e das **categorias** a 0
      (o PDV anterior descartou as colunas novas delas, e a mesma versão da nuvem, agora com a imagem, seria ignorada).
      Os produtos não voltam a versão: o PDV anterior já grava `foto_url`/`foto_sha256` (as colunas existem nele), e a
      foto só existe a partir da API nova. O cursor de outro fluxo, a carga inicial concluída e a marca `ressincronizar`
      não mudam; a venda segue durante a nova descida (upsert por versão, nada local é apagado). Toda mudança de
      `Esquema.g.cs` da Fase 2 entra nesta migração: as fotos enviadas antes da atualização também chegam. Como a
      abertura aplica todas as migrações pendentes, o banco do 0.10.0 que passa direto para o 0.12.0 (a
      `BuscaProdutosFts` e a `FaseDois` juntas) também tem o cursor do `catalogo` voltado (o `IndiceBuscaProdutosTests`
      do banco em uso confere isso agora).
    - **Protocolo:** `venda.finalizada` continua v1 e `versoes_schema` não muda (SYNC 17.5). O 0.11.0 instalado continua
      sincronizando com a API nova: campo e tabela desconhecidos são descartados com log, sem travar o cursor (SYNC
      6.10). **Ordem na implantação: a API primeiro**, depois o release "PDV release" do 0.12.0 e a Implantação com
      `publicar_pdv` (roteiro em `docs/andamento.md` › Próximo passo). O 0.12.0 diante da API antiga só não acha a rota
      `/sync/arquivos` (o download dá 404 e a tela fica no placeholder) e não recebe os campos novos.
    - **Versão:** a `<Version>` do `Directory.Build.props` passa de 0.11.0 para **0.12.0** (e os exemplos do
      `GenesisPDV.iss` e do `gerar-instalador.ps1`), o número do meio como nas decisões 79 e 84. **A
      `VERSAO_PDV_GUARDA_VARIACOES` do shared fica em 0.11.0:** ela é a *primeira* versão com a guarda das variações,
      não a versão atual; subir para 0.12.0 faria o ERP avisar que os caixas 0.11.0 (que já têm a guarda) venderiam o
      produto com variações pelo pai. O "andam juntas" da decisão 84 vale só para a release que trouxe a guarda.
    - Testes: `MigracaoFaseDoisTests` (Data: o banco do 0.11.0 recebe só a `FaseDois`, o cursor do `catalogo` e a
      versão das marcas e das categorias vão a 0, os outros fluxos, a carga concluída e o `ressincronizar` ficam, as
      tabelas novas nascem vazias), `AplicadorPullTests` (Sync: o banco do 0.11.0 grava o produto com a foto, descarta a
      coluna da marca e as tabelas de complementos com log e avança o cursor; depois da `FaseDois`, a mesma página grava
      o logotipo da marca e os complementos com os decimais na escala) e `EsquemaNuvemTests` (as colunas calculadas
      projetadas e anuláveis, os espelhos novos com a mesma chave e o mesmo fluxo).

86. **Cache das imagens do catálogo: o sha256 conferido antes de gravar e nunca uma falha que trave o caixa** (F2-B45;
    SYNC 6.12; README da API › decisão 192; `GenesisPDV.Sync/Cliente/CacheImagens.cs`, `ClienteSyncHttp.BaixarArquivoAsync`,
    `CaminhosPdv.PastaCacheImagens`).
    - **Do `*_url` só sai o id:** `CacheImagens.IdDaUrl` aceita só o formato exato `/sync/arquivos/{uuid}?variante=pdv_256`
      (outro host, outra variante, `..`, parâmetro a mais: nulo, nem vai à rede), e o `ClienteSyncHttp` monta a rota
      relativa pelo id contra a `url_api` da identidade: o token nunca vai a um endereço que veio na linha.
    - **O nome local é do PDV:** `<sha256>.webp` sob `PastaCacheImagens` (`<dados>\cache\imagens`; fora do backup, que
      copia só o `pdv.db`), com o sha256 conferido como 64 hexadecimais minúsculos; outro texto não vira caminho (sem
      path traversal). A pasta é criada no primeiro download.
    - **Integridade e tamanho:** o download só aceita `image/webp`, recusa o `Content-Length` acima de
      `CacheImagens.LimiteBytes` (512 KB, o mesmo teto da API) e lê o corpo em blocos, cortando quando passa do limite
      (o `HttpClient` não junta o corpo inteiro antes: `ResponseHeadersRead`). O sha256 do conteúdo precisa ser o da
      linha; só então grava num temporário da mesma pasta e troca pelo nome final de uma vez (`File.Move`): nunca fica
      meia imagem com o nome certo. O `If-None-Match` com o sha256 e o `304` estão no cliente para o cache LRU.
    - **Offline-first:** `ObterAsync` nunca lança (só o cancelamento de quem chama): rede fora, prazo de 15 s
      (`TemposLimiteSync.Arquivo`), 404 da API antiga, tipo ou tamanho errado, sha256 diferente, disco cheio — devolve
      nulo e a tela fica no placeholder; a venda e a sincronização não passam por ele. A imagem que falhou espera
      `EsperaAposFalha` (10 min) antes de outra tentativa; no máximo 2 downloads ao mesmo tempo (SYNC 6.12).
    - **Fora deste bloco** (plano, "Fora do escopo"): a exibição da foto no caixa e o descarte LRU de 500 MB, para quando
      `pdv.exibe_foto_produto` (padrão `false`) for ligada — o serviço já está registrado no app; ligar depois não exige
      ressincronização, porque os campos já estão no espelho. (Os dois chegaram no F3-B24, decisão 111.) O logotipo da loja no cupom (variante `cupom_mono`) segue
      pendente (`docs/andamento.md`).
    - Testes: `CacheImagensTests` (Sync: a rota pelo id com o token, o sha256 conferido, o nome gerado sem temporário
      sobrando e o segundo pedido sem rede; as URLs fora do formato e os sha256 fora do formato sem rede nem pasta; o
      conteúdo com outro sha256 não gravado e a espera antes de tentar de novo; o 404, o tipo errado, o grande e a rede
      fora viram nulo; o corpo sem `Content-Length` cortado no limite; o `If-None-Match` e o `304`; no máximo 2
      downloads presos na API ao mesmo tempo; e a mesma imagem pedida durante o download, que espera a vaga, relê o
      disco e não vai à rede).

87. **Fechamento da Fase 2 no PDV: as releases R1 e R2 e a guarda das variações** (Fase 2, F2-B53; roadmap Fase 2;
    README da API › decisão 196, do ERP › decisão 81). **Só documentação**: nenhum código, migração EF, pacote,
    `Esquema.g.cs` nem versão muda; o PDV da Fase 2 é o **0.12.0**.
    - **R1 = 0.11.0** (PR-8, decisão 84): a guarda das variações (decisão 81), o `F4` "Outras lojas" (decisão 82) e a
      pesquisa F2 pelo índice FTS5 local (decisão 83). **R2 = 0.12.0** (PR-10, decisão 85): as colunas das imagens e os
      espelhos dos complementos numa migração só e numa volta só do cursor do `catalogo`, e o cache das imagens
      (decisão 86). Os blocos seguintes da Fase 2 (F2-B46 a F2-B52) não mexeram no PDV: o 0.12.0 já recebe o que eles
      gravam (a tabela NCM atualizada pelo `ressincronizar_fluxo referencia`, os grupos de complementos do modal, a
      Tributação por UF e o ST retido por loja, só guardados no espelho e sem uso até a Fase 3F).
    - **Protocolo na Fase 2 inteira**: `venda.finalizada` continua v1 e `versoes_schema` não mudou (SYNC 17.5); nenhum
      evento novo. O caixa instalado continua sincronizando com a API nova (campo e tabela desconhecidos são descartados
      com log, SYNC 6.10), e o 0.10.x pode ir direto para o 0.12.0 (a abertura aplica as migrações da R1 e da R2
      juntas). A ordem de sempre: a API antes do PDV (SYNC 17.2).
    - **Guarda das variações** (D43: as variações ficaram fora da Fase 2; D44, decidida pelo dono: recusa): a guarda
      não é provisória "até a R2" — vale enquanto o caixa não souber escolher a variação (Fase 3, PDV-2) e a chave
      `pdv.recusa_produto_com_variacoes` (padrão Sim, por loja) continua a desligá-la. O pai "Com variações" **sem**
      variação ativa e o "Com complementos" continuam vendendo (o complemento só é escolhido na Fase 3). A
      `VERSAO_PDV_GUARDA_VARIACOES` do shared fica em 0.11.0, a primeira versão com a guarda (decisão 85).
    - **Pendência do dono** (`docs/andamento.md`): atualizar os caixas das lojas para o 0.12.0, um de cada vez, antes
      da execução real do fechamento (`docs/implantacao/checklist-fechamento-fase2.md`, passo 0); o saldo novo dos
      passos 2 a 5 é conferido também na pesquisa F2 do caixa.

88. **Diminuir a quantidade passa pelo controle de cancelar item em toda redução que o Core aceita** (PR-15 de
    segurança, SEG-B12; PDV 13.1; decisão 65). Diminuir a quantidade de um item já lançado é um cancelamento parcial:
    sem `pdv.venda.cancelar_item`, ou com `pdv.cancelar_item_exige_supervisor` ligada, o `ServicoVenda` recusa com
    `ReducaoExigeLiberacaoException` e a tela pede o supervisor (linha cancelada, `autorizado_por_id`, auditorias
    `item_cancelado` e `liberacao`).
    - **Uma regra só:** quem decide se a redução pede o controle usa `Venda.QuantidadeAceita` (Core), a mesma regra de
      formato que o `AlterarQuantidade` aplica — maior que zero e até 9.999,999, no máximo 3 casas, inteira fora do
      fracionável e múltipla do fator da embalagem **só quando o fator é maior que 1**. A fração do item pesado (KG, L,
      M) sem embalagem entra no controle: a redução do queijo de 2 para 1,5 ou para 0,001 pede o supervisor como a de 2
      para 1.
    - O que o Core recusaria de qualquer jeito (decimal na unidade, 4 casas, fora do fator do fardo, combo, casco)
      continua recusado antes de qualquer PIN. Aumentar continua livre.
    - Testes: `PrecosTests.Quantidade_aceita_e_a_mesma_regra_da_alteracao` (Core) e
      `UsabilidadeTelasTests.Diminuir_item_pesado_para_quantidade_fracionada_tambem_pede_o_supervisor_e_vira_cancelamento_parcial`
      (a fração pelo serviço e pelo F3, a liberação com as auditorias e a chave da loja).

89. **A conferência do fechamento é gravada antes de aparecer e a mesma sessão volta a ela** (PR-15 de segurança,
    SEG-B12; PDV 21.2; vale com `pdv.fechamento_mostra_conferencia` ligada — o padrão O3 do dono não mostra conferência).
    - **Gravada antes de mostrar:** o Enter da contagem passa pelo `ServicoCaixa.ContarFechamentoAsync`, que confere a
      contagem (`FechamentoCego.ValidarContagem`) e, quando a conferência vem em seguida, grava num commit só a
      `configuracao_terminal['fechamento.conferencia']` (chave interna: a sessão, a contagem mostrada e a primeira
      contagem depois da recontagem, a hora e quem contou — só o que o operador digitou, nunca o calculado) e a
      auditoria local `fechamento_conferencia` (grupo Caixa do Histórico de uso; fora do catálogo da nuvem: o que chega
      ao ERP é o `caixa.fechado` com `recontagem` e `valor_primeira_contagem`). Só depois do commit a tela mostra
      Calculado × Digitado × Diferença; se a gravação falhar, nada é mostrado e a contagem pode ser repetida.
    - **A mesma sessão volta a ela:** a preparação do fechamento (`PrepararFechamentoAsync`, também a troca de turno pelo
      próximo operador) lê a conferência da sessão aberta e monta o `FechamentoCego` a partir dela (`Retomada`): a tela
      abre já na conferência com a contagem gravada (somente leitura, o aviso "A conferência deste caixa já foi
      mostrada…"), o Esc continua sem sair dela e a recontagem segue a regra de sempre (uma vez, só com
      `pdv.permite_recontagem`; a mostrada vira a primeira contagem). A diferença acima da tolerância continua pedindo a
      justificativa. Fechar o app, reiniciar o computador ou faltar energia na conferência não dá uma contagem nova.
    - **A sessão fica presa ao fechamento:** enquanto a chave existir, nada muda o calculado que a contagem gravada
      confere. A venda nova, a sangria e o reforço, o cancelamento de movimento ou de venda finalizada, a venda antiga
      sem sessão que entraria nela e o "Operar no caixa de FULANO" (opção 2 da troca de turno) são recusados com
      `ServicoCaixa.MensagemConferenciaMostrada`. O login do dono da sessão vai direto ao fechamento (a conferência
      gravada); sem `pdv.caixa.fechar`, a venda abre com o aviso e o F11 › 3 pede o supervisor. O próximo operador
      fecha pela troca de turno (opção 1), que também volta na conferência. Sem isso, uma venda depois do reinício
      faria a retomada comparar a contagem velha com um calculado novo (diferença falsa), e uma sangria lançada depois
      de ver uma falta a esconderia.
    - **Conferência desligada depois de mostrada:** a contagem nova é cega (nada do calculado aparece, O3) e é gravada
      como recontagem, com a mostrada como a primeira contagem. Se a mostrada já era a recontagem (a regra de recontar
      uma vez já foi usada), não há contagem nova: a tela mostra a contagem gravada, somente leitura e sem o calculado
      (`FechamentoCego.ContagemFixa`), e o Enter confirma com a recontagem e a primeira contagem como estavam.
    - **Fim:** o commit do `caixa.fechado` apaga a chave; a de outra sessão é ignorada, e um valor ilegível não prende o
      fechamento. Sem migração EF nem mudança de protocolo (chave nova em `ChavesConfiguracaoTerminal.Internas`: nunca
      aparece na tela, no pacote de suporte nem no `terminal.configuracao_alterada`).
    - Testes: `CaixaTests.Conferencia_ja_mostrada_volta_na_conferencia_e_a_recontagem_segue_a_regra` (Core),
      `RepositorioCaixaTests.Conferencia_do_fechamento_grava_com_a_auditoria_vale_so_para_a_sessao_e_o_fechamento_a_consome`
      (Data) e, no App, `CaixaTelasTests.Conferencia_mostrada_fica_gravada_e_reiniciar_o_app_volta_nela_sem_contagem_nova`,
      `Com_recontagem_a_conferencia_retomada_reconta_uma_vez_e_guarda_a_primeira_contagem`,
      `Conferencia_mostrada_prende_a_sessao_ao_fechamento_sem_venda_nem_movimento_depois_de_reiniciar`,
      `Conferencia_desligada_depois_de_mostrada_reconta_as_cegas_e_grava_a_recontagem` e
      `Troca_de_turno_volta_na_conferencia_mostrada_e_operar_no_caixa_do_outro_e_recusado` (o app reiniciado na mesma
      pasta).

90. **Versão 0.13.0: os reforços do caixa do PR-15 de segurança** (SEG-B12; decisões 88 e 89). A `<Version>` do
    `Directory.Build.props` passa de 0.12.0 para **0.13.0** (e os exemplos do `GenesisPDV.iss` e do
    `gerar-instalador.ps1`), o número do meio como nas decisões 84 e 85; o SEG-B13 entra na mesma versão. **Sem
    migração EF, sem `Esquema.g.cs` novo e sem mudança de protocolo** (`versoes_schema` e a `versao_schema_local` não
    mudam): o 0.12.0 instalado continua sincronizando com a API do PR-15, e o 0.13.0 funciona com a API anterior. A ordem
    de sempre na implantação: a API antes do PDV (SYNC 17.2).

91. **A purga da pessoa que deixou de ser relevante é reavaliada a cada ciclo** (PR-15 de segurança, SEG-B13; MD 3.5.4;
    decisão 37). A relevância excluída desce uma vez só (o cursor passa dela, e nada mais da pessoa desce
    depois): se naquela hora o trabalho local em curso segurava a pessoa, a purga ficava para nunca. Agora a purga é por
    estado: na última página do pull de `pessoas` de cada ciclo, o `AplicadorPull` confere de novo toda pessoa do
    espelho que já teve relevância na loja (alguma linha excluída) e não tem nenhuma viva, e purga a que não está mais
    presa — a pessoa, as filhas e o `senha_hash` saem do SQLite.
    - **O que segura:** só o que ainda está em curso — venda da pessoa não finalizada nem cancelada (em andamento, em
      pagamento, suspensa, pedido pendente) e evento dela ou de venda dela ainda a subir (`pendente`, `enviando`,
      `erro_temporario`). O evento recusado (`rejeitado`, em quarentena com a decisão no ERP) não segura mais: a nuvem
      guarda a cópia dele e decide por ela, e a quarentena podia durar para sempre. Terminada a venda ou confirmado o
      evento, o ciclo seguinte purga.
    - **O que fica:** a pessoa sem nenhuma linha de relevância (o cadastro do caixa cuja relevância ainda não desceu) e
      a que tem relevância viva; a relevância excluída fica gravada (é o rastro da saída). A pessoa purgada que volta a
      ser relevante desce de novo pelo toque da nuvem (a linha nova e a pessoa com versão maior).
    - **Custo:** uma consulta por ciclo (não por página), pelo índice de `pessoa_id`; a página do meio de uma carga com
      várias páginas só trata as exclusões que trouxe, como antes. O log da espera repetida fica em debug.
    - Sem migração EF, `Esquema.g.cs` nem protocolo; a API não muda (o modo perdido já anula a senha de cliente de toda
      pessoa que já foi relevante para a loja, README da API › decisão 211). Entra no 0.13.0 (decisão 90).
    - Teste: `AplicadorPullTests.Purga_adiada_por_trabalho_local_e_refeita_nos_ciclos_seguintes_quando_ele_termina`.

92. **A restauração de backup não devolve o que só avança** (PR-15 de segurança, SEG-B13; SYNC 3.8 e 22.1; PDV 32.5).
    O backup é uma foto antiga do `pdv.db`; o `RestauracaoBackup` já trazia do banco em uso o token atual e o pendente.
    Agora traz também o que nunca volta:
    - **`identidade_terminal.status`:** fica o mais restritivo entre o do arquivo e o do banco em uso, na ordem
      `ativo → desativando → revogado` (`StatusIdentidade.Ordem`, a mesma do `AvancarStatusAsync`). O backup tirado
      antes da ordem de desativação do ERP não devolve o caixa a `ativo`: a reserva do número de venda e a abertura do
      caixa (que conferem o status na própria transação) continuam recusadas, também offline, até o handshake. Vale na
      restauração pela Central e na automática depois do banco corrompido (o status vem da leitura direta da linha da
      identidade, como o token).
    - **`estado_conexao.maior_hora_vista`:** fica a maior das duas (relógio de alta-água, PDV 30.5: nunca diminui), e o
      tempo offline e a hora corrigida não recuam com o arquivo mais antigo. Backup de schema sem a coluna fica como
      está.
    - O resto do arquivo é o do backup, como antes (sequências com o salto do modo restaurado, eventos, cursor). Sem
      migração EF, `Esquema.g.cs` nem protocolo. Entra no 0.13.0 (decisão 90).
    - Testes: `BackupLocalTests.Restaurar_backup_de_antes_da_ordem_do_erp_mantem_o_status_e_o_caixa_nao_vende_nem_abre`
      (desativando e revogado, banco em uso legível e corrompido) e
      `Restaurar_com_o_terminal_ativo_fica_ativo_e_a_maior_hora_vista_mais_nova_vale`.

93. **Instalador do Windows e GitHub Release sem o runner Windows: o Inno Setup no Wine e a API REST pelo `gh`**
    (OP-B3; D70-Q2 = (A), decidida pelo dono em 24/11/2026 com autonomia para a sessão, roadmap §16; plano
    `docs/planos/operacao-sem-actions-plano.md` › OP-B3; decisões 62 e 80). Sem cota do Actions, o `pdv-release.yml`
    não roda (e fica desligado no GitHub enquanto durar a D70: D70-Q3, abaixo); os scripts de `instalador/linux-wine/` fazem o mesmo caminho no Linux da sessão, com o mesmo
    `GenesisPDV.iss` (sem mudança) e sem tirar nada do caminho do Windows, que volta a valer quando a cota voltar:
    - **`gerar-instalador.sh [--versao X.Y.Z] [--url-api URL] [--runtime 10.0.N]`**: o `dotnet publish` `win-x64`
      autocontido e de arquivo único com as opções do `gerar-instalador.ps1` (a versão do `Directory.Build.props`, a
      URL `https://api.grupoicebeer.com.br`), os `packages.lock.json` guardados antes e devolvidos depois (o
      `publish -r` os edita; "Restore travado"), a conferência do `--info-build` rodando o exe no Wine, e o ISCC do
      **Inno Setup 6.4.3** (o `$VersaoInnoSetup` fixo do script do Windows) num prefixo do Wine próprio, apagado no fim
      mesmo com falha. O instalador do Inno vem dos releases imutáveis do projeto no GitHub (desde março de 2026 o
      `files.jrsoftware.org` só guarda as assinaturas `.issig` e manda para lá), com o **sha256 fixado no script**
      (`f3c42116…723b`, o mesmo `file-hash` do `innosetup-6.4.3.exe.issig` do `files.jrsoftware.org`, conferido em
      24/11/2026), conferido antes de cada uso (o download errado nem roda, nem fica no cache). Saída em
      `publish/instalador/`: o `.exe`, o `.exe.sha256` no formato do `sha256sum` (o do release e o que o
      `implantar.sh pdv publicar` confere) e o `.exe.origem.json` (versão, URL da API, commit, árvore do `apps/pdv`
      limpa ou não, Inno Setup e .NET), que o release confere. **Árvore limpa** quer dizer: nada no `git status` do
      `apps/pdv`, nenhum arquivo ignorado pelo git nele fora de `bin/`, `obj/` e `publish/` (o build lê sozinho alguns
      deles: o `<projeto>.csproj.user`, que o MSBuild importa, um `.props`, `.targets` ou `.rsp` local) e, acima do
      `apps/pdv` até a raiz do disco, nenhum `Directory.Build.*` ou `nuget.config` fora do git (o MSBuild e o NuGet os
      procuram para cima); o que sujou sai na tela. O runner do workflow fazia um checkout limpo; aqui é conferido.
    - **O .NET embutido é a última correção do .NET 10 do nuget.org** (`-p:RuntimeFrameworkVersion`, o pacote
      `Microsoft.NETCore.App.Runtime.win-x64`): o SDK 10.0.100 da sessão (o do `global.json`) embutiria o 10.0.0 de
      novembro de 2025, e o runner Windows monta com o SDK mais novo da faixa (`rollForward: latestFeature`) — o
      `pdv-v0.13.0` publicado tem o 10.0.15. Com isso o exe gerado aqui tem o mesmo runtime do publicado (versão de
      arquivo `10.0.1526.53008` nos dois); `--runtime` fixa outro. O compilador continua o do SDK da sessão.
    - **Sem assinatura**, como o release atual: o `osslsigncode verify` no `GenesisPDV-Setup-0.13.0.exe` publicado diz
      "No signature found". O certificado da decisão 62 só existe no caminho do Windows: com `PDV_CERT_PFX_BASE64` no
      ambiente, o script recusa em vez de gerar sem assinar em silêncio, e o teste falha se o publicado de referência
      estiver assinado e o gerado não. O `osslsigncode` é **obrigatório** no `testar-instalador.sh` (sem ele, essa
      conferência sumiria em silêncio), e as duas assinaturas vão para o `.conferido`: o release recusa o que não diz
      "nenhuma" nas duas.
    - **Wine:** o Setup e o ISCC do Inno Setup 6 são de 32 bits (no Ubuntu, `wine64` e `wine32:i386`); o prefixo é
      `win64` com o driver gráfico `null` (sem tela) e sem Mono/Gecko; o Inno se instala com `/ALLUSERS` (no modo "só
      para mim" o Setup não acha a pasta `{autopf}` no Wine) e só depois do `wineserver -w` (sem esperar o fim do
      `wineboot`, ele falha em "Error reading FPreparingMemo.Lines.Strings"); o Wine 9 do Ubuntu sem `/run/user/<uid>`
      aborta ("free(): invalid pointer"), e como root os scripts criam a pasta. O Wine **não isola** o programa do
      Windows do resto da máquina (o disco do Linux aparece como `Z:`): só rodam nele o Inno Setup de sha256 fixado,
      o exe que acabou de ser publicado aqui e o instalador do próprio release do repositório (a referência do teste).
    - **`testar-instalador.sh`** confere sem instalar o que dá (o `.sha256`, o PE e o VERSIONINFO lidos pelo
      `ler-versao-pe.py` — FileVersion X.Y.Z.0, ProductVersion X.Y.Z —, o Inno Setup do cabeçalho, a assinatura e a
      origem) e, num prefixo descartável, o resto. O `innoextract` previsto no plano não serve: o do Ubuntu (1.9) só lê
      até o Inno Setup 6.0.5 e o master dele até o 6.4.0, nem o 6.4.3 fixado nem o **6.7.0** com que o runner montou o
      `pdv-v0.13.0` (o `gerar-instalador.ps1` usa o Inno da imagem do runner quando ele é 6.3 ou mais novo). Por isso a
      lista de arquivos sai da instalação silenciosa no Wine, que é mais forte: instala o último release publicado
      (a lista de releases da API pública, sem rascunho nem pre-release, como o `implantar-sem-actions.sh` escolhe: a
      tag de um release que parou no meio não conta; o `.exe` baixado do release com o `.sha256` conferido; ou
      `--referencia-release pdv-vX.Y.Z`, `--referencia <exe>`, `--sem-referencia`), anota o que ficou (o programa, as pastas de dados, os dois atalhos, o "Iniciar com o
      Windows" e o registro de desinstalação: 22 itens), atualiza por cima com o gerado (o caminho das lojas; com a
      referência mais nova, confere que o gerado desiste), desinstala, instala o gerado do zero e exige a **mesma
      lista** (só a versão muda); o `GenesisPDV.exe` instalado é, byte a byte, o da publicação `win-x64` (que tem só
      ele), com a ProductVersion `X.Y.Z+<commit>` da origem e o .NET embutido igual ou mais novo que o do publicado; o
      `--info-build` do instalado; reinstala por cima sem mexer no `pdv.db`; um instalador "mais antigo" que o
      instalado (DisplayVersion 99.0.0, como o `testar-instalador.ps1`) desiste sem mexer; desinstala e os dados de
      `%ProgramData%\GenesisPDV` ficam; a URL da origem tem de ser a do `--url-api` da conferência. Verde, grava o
      `.exe.conferido`: o sha256 conferido, a URL da API, a versão e o sha256 da referência, o .NET embutido deste e o
      dela e as duas assinaturas, que o release exige e confere.
    - **Diferenças esperadas em relação ao `pdv-v0.13.0` publicado:** o Inno Setup (6.4.3 × 6.7.0 do runner), os bytes
      e o tamanho do instalador (a compressão e o exe de outro commit) e mais nada na lista do que a instalação deixa.
      Atualizar por cima de um caixa instalado pelo 6.7.0 foi conferido no Wine: o 6.4.3 acrescenta ao log de
      desinstalação existente e mantém o `unins000.exe` mais novo; desinstalar depois funciona.
    - **`publicar-release.sh X.Y.Z [--simular] [--commit <sha>] [--aceitar-referencia X.Y.Z] [--aceitar-disparo]`**: as
      recusas do workflow e mais algumas, todas antes de qualquer escrita no GitHub — sem o `.sha256` conferido, o
      `.conferido` e a origem deste mesmo arquivo; árvore suja na geração; a URL padrão da API, na origem ou na
      conferência, diferente da de produção (`https://api.grupoicebeer.com.br`; `GENESIS_URL_API_RELEASE` troca, como o
      `vars.PDV_URL_API_PADRAO` do workflow: um instalador de homologação nunca sai como oficial); assinatura diferente
      de "nenhuma"; a conferência sem referência, ou contra outra que não o **último release publicado** (fora este
      mesmo, sem rascunho nem pre-release; `--aceitar-referencia` aceita outro publicado, com aviso; sem nenhum
      publicado, só sem referência), ou com um instalador de referência cujo sha256 não é o do `.sha256` desse release
      (uma cópia local antiga não serve); o .NET embutido mais velho que o da referência; commit da origem fora da
      `origin/main` (o script faz `git fetch origin main` antes); `<Version>` do `Directory.Build.props` desse commit
      diferente; tag `pdv-vX.Y.Z` (leve ou anotada) em outro commit; release publicado que já tem arquivos (o workflow
      só os trocava com "substituir" marcado; aqui nunca: suba a versão).
    - **A tag dispara o "PDV release" (D70-Q3, padrão até a confirmação do dono: recomendação (A)).** O GitHub só deixa
      de disparar workflows nos eventos do `GITHUB_TOKEN`; a tag criada pela API com o login de uma pessoa é um push de
      tag, e o `pdv-release.yml` roda em todo push de tag `pdv-v*`, já com a publicação ligada. Sem cota, fica uma
      execução falhada no histórico público a cada release; com cota, o runner monta outro instalador (assinado, se o
      ambiente `release-pdv` tiver o certificado), e o job do release dele falha com "já tem arquivos" ou, se a sessão
      parou no meio, sobe os binários dele no rascunho (que a próxima execução do script apagaria). Por isso, enquanto
      durar a D70, o workflow fica **desligado** no GitHub (o arquivo continua no repositório):
      `gh api --method PUT repos/KhauanG/GenesisPDV-ERP/actions/workflows/pdv-release.yml/disable` (e `/enable` quando
      a cota voltar, junto com a volta do release pelo Windows). Antes de criar a tag, o script lê o estado do workflow
      (`GET actions/workflows/pdv-release.yml`): ligado, recusa; `--aceitar-disparo` cria a tag assim mesmo, com o
      aviso. Com a tag já criada (o rascunho de uma execução anterior), nada é disparado de novo.
      Depois, pela API REST (`gh api`; a GraphQL é bloqueada nas sessões): a tag no commit, o release **em rascunho**
      (ninguém o vê nem baixa), o `.exe` e o `.exe.sha256` por `uploads.github.com`, a conferência dos dois (nome,
      tamanho e estado), a publicação do rascunho e o download público de volta com o sha256 conferido. As notas e o
      título são os do workflow. Uma execução interrompida deixa o release em rascunho, invisível; rodar de novo
      reaproveita o rascunho (tira os arquivos parciais). Um release **publicado sem arquivos** (criado à mão, ou um
      workflow que parou antes dos envios) volta para rascunho antes dos envios: uma falha no meio não deixa à vista um
      release só com o `.exe`, e rodar de novo continua dali. `--simular` só lê e diz o que faria (inclusive o estado do
      workflow). A página de download
      só muda com a implantação `--publicar-pdv` (OP-B2; depois, o vigia do OP-B4).
    - **Testes:** `teste/testar-gerar-instalador.sh` (dublês do dotnet, Wine e curl: as opções do publish, os lock files
      devolvidos — também pelo trap, com o publish que falha depois de editá-los —, o sha256 do Inno conferido antes de
      rodar, o cache adulterado, o `--info-build` que não confere, os `/D` do ISCC, a origem com a árvore limpa ou suja
      — o `.csproj.user` ignorado e o `Directory.Build.targets` acima sujam; `bin/` e `obj/` não — e as recusas) e
      `teste/testar-publicar-release.sh` (`gh` e `curl` falsos sobre um clone com um `origin` local: a ordem das
      chamadas, o `--simular` só com leituras, cada recusa sem escrita — inclusive a URL de homologação, a assinatura,
      o .NET, a referência ausente, antiga ou local e o workflow ligado —, o `--aceitar-referencia`, o
      `--aceitar-disparo`, o primeiro release, a tag anotada, o release publicado sem arquivos com e sem falha no
      envio, o rascunho interrompido, a falha no envio e o download que não confere), no job `scripts` do `scripts/verificar-local.sh`, com o `shellcheck` deles. O job novo
      **`pdv-instalador`** do `verificar-local.sh` gera o instalador da versão do `Directory.Build.props` e o confere
      contra o último release; sem o Wine instalado, sai da rodada como "pulado (sem o Wine)", com o aviso.
    - **Não coberto** (só o Windows de verdade: o `testar-instalador.ps1` no runner, quando a cota voltar, ou o
      roteiro "Conferência no primeiro caixa" de "Instalar na loja"): a permissão MODIFICAR do grupo Usuários nas pastas
      de dados (o Wine não tem ACL), o PDV instalado aberto até "Banco local pronto", o AppMutex com o PDV aberto, a
      DPAPI, o SmartScreen e o Windows 10 22H2 de verdade (o prefixo do teste diz Windows 11).
    - Rodada na sessão em 24/11/2026: o instalador do **0.13.0** gerado no Wine e conferido contra o `pdv-v0.13.0`
      publicado, verde (as mesmas 22 linhas na lista, o mesmo .NET 10.0.15). **Nenhum release nem tag criados por este
      bloco.** Nada muda no C#, no `GenesisPDV.iss`, nos workflows, no protocolo (`versoes_schema`) nem na versão do PDV.
94. **Release do PDV pelo site do GitHub, preparado e conferido pela sessão** (OP-B8; D120, decidida pelo dono em
    25/11/2026 pela recomendação, roadmap §16; plano `docs/planos/operacao-sem-actions-plano.md` › OP-B8; decisões 62
    e 93). A rede das sessões na nuvem recusa escrita no GitHub (HTTP 403 do proxy em `git/refs` e nos releases;
    criar e juntar PR continua): o `publicar-release.sh` não cria o release daqui, e a sessão não contorna a recusa.
    - **Mesmas conferências, outra mão:** o preparo é o `publicar-release.sh --preparar-manual` (o
      `preparar-release-manual.sh` é só a porta de entrada, para o roteiro ter um nome claro), então tudo o que o
      release pela sessão confere antes de escrever vale igual, sem duplicar código: o `.sha256`, o `.conferido` e a
      origem do mesmo arquivo, a árvore limpa, a URL de produção, nenhuma assinatura, a referência = o último release
      publicado (sha256 e .NET dele), o commit na `origin/main` (depois do `git fetch`) com o `<Version>` X.Y.Z, a tag
      que já exista no mesmo commit e o release publicado sem arquivos (com arquivos, recusa: nunca se trocam). Só
      leituras (`gh api` GET, que a rede da sessão deixa, e o `.sha256` da referência pelo `curl`).
    - **O workflow ligado não recusa o preparo:** quem cria a tag é o dono, então desligar o "PDV release" (D71: com a
      D120, o dono o desliga pela aba Actions, porque a sessão também não consegue) vira o passo 1 do roteiro, com o
      estado lido do GitHub (ligado, desligado, inexistente ou "a tag já existe, nada é disparado"). A tag criada pelo
      formulário do release no site também é um push de tag e dispara o `on: push: tags`. Na conferência, o workflow
      ainda ligado vira aviso.
    - **A pasta:** `apps/pdv/publish/release-manual/pdv-vX.Y.Z/` (dentro do `publish/` ignorado) ou `--saida`, que tem
      de ser nova, vazia ou de um preparo anterior (só os quatro nomes que ele deixa, reescritos; qualquer outro arquivo
      recusa, para nunca misturar). Os dois arquivos são cópias conferidas de novo pelo `sha256sum -c` na pasta. O
      `PASSO-A-PASSO.txt` leva o link `releases/new?tag=…&target=<commit>&title=…&body=…` (o formulário do GitHub
      aceita esses campos pela URL; os anexos, só à mão) e diz se a `main` já avançou depois do commit (o alvo tem de
      ser o commit do instalador, não a `main`), se há rascunho a editar e o botão final (*Publish release* ou *Update
      release*). As notas e o título são os do workflow e do `publicar-release.sh` (uma variável só).
    - **A conferência depois (`--conferir`, o `--conferir-publicado`):** a tag tem de existir no commit do instalador
      (em outro commit, a mesma recusa de sempre: suba a versão); o release publicado, sem pre-release (o vigia e a
      página só pegam release publicado sem a marca), com exatamente os dois arquivos, cada um com o tamanho daqui e
      `uploaded`; o download público do `.exe` com o sha256 conferido e o do `.exe.sha256` igual byte a byte ao daqui.
      A página de download (`GENESIS_URL_DOWNLOAD/pdv/atual.json`, padrão `https://download.grupoicebeer.com.br`) é
      informativa: já servindo a versão, diz; senão, que o vigia publica na rodada seguinte fora da janela; fora do ar,
      só avisa (o release em si está conferido). Arquivo errado no release nunca é trocado: versão nova.
    - **Aviso da escrita recusada:** no `publicar-release.sh` sem opção, uma escrita (`--method`) recusada com
      `HTTP 403` imprime que, nas sessões na nuvem, é a rede (D120), que não se contorna, e o comando do caminho manual;
      o script para na primeira recusa (antes de criar a tag, nada fica pela metade). O resto do script não mudou e
      continua para quando a sessão tiver escrita.
    - **Testes:** `teste/testar-publicar-release.sh` ganhou a escrita recusada com 403, o preparo (os quatro arquivos e
      o conteúdo, o link, o workflow desligado e ligado, a tag e o rascunho que já existem, a `main` que avançou,
      `--saida`), as recusas do preparo sem escrita e sem pasta (fora da `main`, versão, árvore suja, sem conferência,
      `.sha256` errado, release com arquivos, pasta com outro arquivo, `--simular`/`--aceitar-disparo`, `--saida` na
      conferência, os dois modos juntos), a conferência (página com a versão antiga, a nova e fora do ar; o workflow
      ainda ligado) e as recusas dela (sem tag, rascunho, pre-release, tag em outro commit, arquivo pela metade, arquivo
      a mais, sem o release, o `.exe` e o `.sha256` públicos trocados), no job `scripts` do `verificar-local.sh`, com o
      `shellcheck` dos scripts. Nada muda no C#, no `GenesisPDV.iss`, nos workflows, no protocolo (`versoes_schema`)
      nem na versão do PDV; nenhum release nem tag criados por este bloco. Na sessão de 25/11/2026, o workflow "PDV
      release" ainda estava ligado (`GET actions/workflows/pdv-release.yml`): o primeiro release pelo site começa pelo
      passo 1.

95. **Permissões e ações de auditoria da Fase 3 no catálogo, sem mudar o caixa** (F3-B3; PDV 10.12 e 31.2; D84, D91,
    D102; README da API › decisão 222). O shared ganhou `pdv.vasilhame.comodato` (no perfil do Operador e, por ele, no
    do Supervisor e no do Encarregado), a `pdv.troca.devolver_dinheiro` no Encarregado e a
    `pdv.pagamento.consumo_interno` no Supervisor, as chaves `pdv.vasilhame_comodato_max_por_cliente` e
    `pdv.vale_exige_conferencia` e as ações de auditoria da fase (`ACOES_AUDITORIA_FASE3`). No PDV só muda o
    `PermissoesPdv.PerfilOperador` (o operador de demonstração e os testes), para continuar igual ao `PDV_OPERADOR`:
    nenhuma tela lê o comodato ainda (F3-B40). O `CatalogosNuvem.AcoesAuditoria` **não** ganha as ações novas: é a
    lista do que o caixa envia no `auditoria.registros`, e o caixa só as envia com o recurso da onda disponível
    (`RecursoDisponivel`, F3-B4); o `CicloOnlineTests.Catalogos_do_pdv_sao_os_da_nuvem` passou a conferir que a lista
    da nuvem é a do caixa mais a da fase (espalhada) e que as duas não se cruzam, e o
    `Permissoes_do_caixa_e_o_perfil_do_operador_sao_os_do_shared`, que o Encarregado é o Supervisor mais o cancelamento
    da venda paga e a devolução em dinheiro. `venda_recuperada`, que o caixa já grava só localmente (a venda
    interrompida por uma queda), é também o nome da ação da venda suspensa recuperada (F3-B23): quando o caixa passar
    a enviá-la, sobem as duas. Sem migração EF, `Esquema.g.cs`, protocolo nem versão nova.

96. **A versão do evento, o portão dos recursos da onda e as ações de auditoria da Fase 3** (F3-B4; SYNC 17.5 e 9.22;
    plano da Fase 3 › Padrões, "O PDV escolhe a versão"; README da API › decisão 223; `GravadorOutbox.cs`,
    `OutboxSync.cs`). Só o mecanismo: nenhum evento do caixa muda de versão ainda.
    - **A versão que a fábrica grava** é a **maior versão comum anunciada** (`GravadorOutbox.VersaoParaGravar`): a maior
      das que o caixa sabe montar que está no `versoes_schema` do último handshake. Sem handshake (coluna nula ou vazia),
      **sempre a v1**: a v1 nunca sai do anúncio, toda API que tem o tipo a aplica, e a versão nova só é anunciada no fim
      da onda. Nenhuma versão comum dá nulo (a tela não deixa começar a função, como o T13). O `TipoAnunciado` (o portão
      da gravação, decisão 51) continua aceitando a v1 sem handshake, e uma versão acima da v1 passa a exigir o anúncio,
      também nos tipos da 1B (`TiposSempreAceitos` vale para a v1).
    - **`RecursoDisponivel(tipo, versao)`** é o portão das telas novas de uma onda e das ações novas de auditoria que elas
      gravam: o recurso existe só com o tipo na versão anunciado no último handshake. Ao contrário da gravação da v1, **sem
      handshake o recurso fica indisponível**: o caixa recém-atualizado que abre sem internet continua como a versão
      anterior até falar com a nuvem. O `RepositorioCaixa` expõe os dois (`RecursoDisponivelAsync`, com o terminal de
      demonstração sempre disponível, e `VersaoParaGravarAsync`) para as telas dos blocos seguintes.
    - **As ações de auditoria da Fase 3** (`CatalogosNuvem.AcoesAuditoriaFase3`) só sobem no lote com o recurso da onda
      delas anunciado (`CatalogosNuvem.AcoesEnviaveis`, lido a cada lote): a onda R3 (preço, F8, acréscimo, lote vencido,
      peso digitado, venda suspensa e recuperada, limite de valor) pelo `venda.finalizada` v2, e o comodato (onda R4) pelo
      `vasilhame.movimentado` v2. Uma API anterior ao F3-B3 recusaria o lote inteiro com a ação; a API do F3-B4 grava a
      desconhecida como `acao_desconhecida`, mas a ordem de publicação não garante que o caixa só fale com ela. Até o
      anúncio, a ação gravada fica no caixa (a Central mostra "só local"; com o recurso anunciado e ainda sem lote, "a
      enviar", pelo mesmo `versoes_schema` do último handshake, porque o próximo lote a leva; já num lote, pelo lote:
      `DescritorAuditoria.Envio`, com o `versoes_schema` lido pelo `ConsultasAuditoriaLocal`). Isso inclui a
      `venda_recuperada` que o caixa grava só localmente desde a 1C: as anteriores sobem juntas quando a R3 for
      anunciada (o F3-B23 distingue a da venda suspensa pelo `depois`). A associação ação → recurso é escolha técnica do
      bloco; o bloco que anunciar outra versão para uma ação muda aqui.
    - **`acao_desconhecida`** entra no `CatalogosNuvem.AcoesAuditoria` (é do catálogo da nuvem e reservada ao servidor;
      o caixa nunca a grava, e o Histórico de uso tem a frase dela, "Ação de outra versão registrada").
    - **Testes.** `DescritorAuditoriaTests.Marca_de_envio_da_acao_da_fase3_pelo_recurso_anunciado` (só local antes do
      anúncio, a enviar depois dele, pelo lote quando já num lote), `GravadorOutboxTests` (a maior versão comum, a v1
      sem handshake, o recurso indisponível sem handshake e disponível com o anúncio, e o lote que leva a ação da R3 só
      depois do handshake que a anuncia, com o comodato ainda de fora) e o `CicloOnlineTests.Catalogos_do_pdv_sao_os_da_nuvem` (as ações da fase do caixa são as do shared).
      Sem migração EF, `Esquema.g.cs`, protocolo nem versão nova do PDV; o PDV instalado não muda de comportamento.
97. **Códigos do vale e do cupom de troca e o código de conferência do vale no Core** (F3-B5; SYNC 13.4, MD 3.13.2,
    D95 e D96; README da API › decisão 224; `GenesisPDV.Core/Vales/CodigoVale.cs`). A mesma regra do
    `packages/shared/src/vales.ts`, conferida pelos mesmos vetores (`vale.codigo.vetores.json`, ligado ao
    `GenesisPDV.Core.Tests` como o da apuração): um código ou um resumo diferente entre o caixa e a nuvem faria o vale
    emitido de um lado ser recusado do outro.
    - **`CodigoVale`**: `MontarVale(loja, caixa, sequencial)` e `MontarCupomTroca(loja, caixa, numeroVenda)` (fora dos
      limites, `ArgumentOutOfRangeException`), `ConferirVale`/`ConferirCupomTroca` (devolvem um `CodigoLido` com o
      código normalizado e as partes, ou o `MotivoCodigoInvalido`: formato, DV, loja 00 ou número 0, o DV antes dos
      limites) e `DigitoLuhn`. A leitura tira das pontas só espaço, tab, CR e LF (não o `Trim()`, que tira o NEL U+0085
      e não o BOM, ao contrário do `trim()` do JS) e passa a maiúsculas só as letras ASCII; os padrões terminam em `\z`,
      não em `$` (no .NET o `$` casa antes de um `\n` final, e no JS não).
    - **`ConferenciaVale`**: `Gerar()` (4 dígitos do `RandomNumberGenerator.GetInt32`, sem viés), `Resumir` (PBKDF2 do
      `Rfc2898DeriveBytes.Pbkdf2`, SHA-256, 100.000 iterações, sal de 16 bytes) e `Conferir` (iterações de 10.000 a
      1.000.000, `CryptographicOperations.FixedTimeEquals`; entrada inválida dá `false`). Tudo da BCL: nenhum pacote novo.
    - Só a regra: nenhuma tela, evento, migração EF, `Esquema.g.cs` nem versão do PDV muda (quem emite e lê o vale no
      caixa é do F3-B41/F3-B46, pelo `RecursoDisponivel` da decisão 96). O PDV instalado não muda de comportamento. A
      janela do protocolo da API (decisão 224 dela) não muda nada para o caixa: todos mandam o protocolo 1.
    - **Testes.** `CodigoValeVetoresTests` (os vetores do vale, do cupom e da conferência; as constantes iguais às do
      shared; qualquer dígito trocado recusado; o `\n` no fim, o BOM e o NEL recusados como no shared; o sorteio e o resumo
      novo) e o `ContratosTests` do Sync, que agora sabe
      que o arquivo novo da pasta é do Core.
98. **Repetição das chamadas online que alteram estado com o mesmo `X-Requisicao-Id`** (F3-B6; SYNC 20.4 e 2.5; README
    da API › decisão 225; `GenesisPDV.Sync/Cliente/ChamadaOnline.cs`). O lado do caixa da idempotência online: a API
    guarda a resposta da primeira em `requisicoes_terminal` e devolve a mesma; o caixa só precisa repetir com o mesmo id.
    - **`ChamadaOnline.AlterarComRepeticaoAsync`** (extensão do `IClienteSync`, sobre o `AlterarAsync` que já mantinha o
      id da operação): repete com o **mesmo** id e o mesmo corpo quando o caixa não sabe se a nuvem aplicou — o prazo da
      rota estourou (`TaskCanceledException` com `TimeoutException`), a conexão caiu (`HttpRequestException`) ou o
      gateway respondeu 502/504 sem o envelope da API — e quando a nuvem pede (`409 REQUISICAO_EM_ANDAMENTO`, com o
      `Retry-After` limitado a `EsperaMaxima`, 3 s). `RepeticaoOnline.Padrao`: 3 tentativas no total, 500 ms entre elas.
      A política não tem prazo total: cada tentativa tem o prazo da rota no `ClienteSyncHttp`, o
      `TemposLimiteSync.Outras` (30 s, o mesmo da renovação do token), então com a API que aceita a conexão e não
      responde o pior caso é 3 × 30 s + 2 × 0,5 s ≈ 91 s com o cliente no balcão. O prazo próprio das chamadas do balcão
      (como os 3 s do `TemposLimiteSync.Consulta` das consultas) fica para o F3-B45, que traz as rotas e o primeiro uso.
      Qualquer outra resposta sobe na hora: o `422 REQUISICAO_DIVERGENTE` (o mesmo id com outro corpo é bug e não se
      repete), as recusas de regra, o 500 (a transação da API foi desfeita; repetir só repetiria o erro) e o
      cancelamento de quem chamou. Esgotadas as tentativas, sobe a última falha e quem chama (as reservas do F3-B45 e do
      F3-B63) consulta o estado antes do caminho offline (SYNC 9.20).
    - Nenhuma tela, evento, migração EF, `Esquema.g.cs` nem versão do PDV muda; ninguém chama a extensão ainda (as rotas
      online da API chegam com o F3-B45). O PDV instalado não muda de comportamento.
    - **Testes.** `ChamadaOnlineTests` (Sync.Tests): o timeout repete com o mesmo id e o mesmo corpo e devolve a resposta
      da API; a queda de conexão e o 504 sem envelope também repetem; o `REQUISICAO_EM_ANDAMENTO` espera o `Retry-After`
      no teto (o de 30 s espera os 200 ms do teto, nem menos nem mais) e abaixo dele (o de 1 s espera 1 s, e não a
      `Espera` da política); o 422 `REQUISICAO_DIVERGENTE`, o 409 de regra, o `HARDWARE_ALTERADO`, o 500 e o 404 não repetem; as
      tentativas esgotadas sobem o timeout com todas no mesmo id e o prazo inteiro da rota em cada uma; o cancelamento de quem chamou e a política de uma
      tentativa não repetem.

99. **Espelhos da Fase 3, uma volta de cursor só na migração `FaseTres` e a purga das janelas por tempo** (F3-B7; SYNC
    6.1, 16.3, 17.4.2; MD 4.2, 6.2, 3.11.9, 3.13.2; D90; README da API › decisão 226). Só o espelho: nenhuma tela lê as
    tabelas ainda (promoções a partir do F3-B35, vales no F3-B46, orçamentos no F9 e o status na Gestão de vendas do
    F3-B29), nenhum evento nem `versoes_schema` muda, e a `<Version>` continua 0.13.0 até a release R3 (0.14.0, F3-B30).
    - **Espelhos novos:** `promocoes` e `promocoes_itens` (fluxo `catalogo`; `Entidades/TabelasCatalogoComplementar.cs`),
      `vales` (`pessoas`; `TabelasPessoas.cs`) e `orcamentos`, `itens_orcamento` e `vendas_status_pdv` (`operacao`;
      `TabelasOperacao.cs`, novo), com os índices do MD 4.2 (`vales(codigo)`, `orcamentos(codigo)`, `promocoes_itens`
      pelo produto e pela categoria) e os da purga (`atualizado_em` dos vales e do status). O `uuid[]` da nuvem
      (`promocoes.lojas`) é TEXT JSON com o UUID canônico (`ListaGuidJson`, como o `text[]` e o `smallint[]`), e o
      `ConversorLinha` grava o mesmo formato; `parametros`, `dias_semana` e `lojas` com o CHECK `json_valid`. A
      `orcamentos.valido_ate`, gerada na nuvem, é gerada aqui (`date(data, '+' || dias_validade || ' days')`, stored):
      o `pragma table_info` não a lista e o aplicador do pull a pula em silêncio pela marca `Gerada` do `Esquema.g.cs`
      (o SQLite recusaria o valor). Os CHECKs de domínio da nuvem não se repetem nos espelhos (como desde a 1B).
    - **Uma migração EF só** (`Migracoes/<data>_FaseTres.cs`), no padrão da `FaseDois` (decisão 85): cria as seis tabelas
      e volta a 0 os cursores do `catalogo`, do `pessoas` e do `operacao` — o PDV anterior descartou as linhas delas e a
      API vai antes à produção — e também do `configuracao`, porque o filtro dos `templates_documentos` ganhou
      `recibo_venda` e `orcamento_*` (MD 3.1.3), cujas linhas do seed são antigas (o plano listava três; o fluxo é
      pequeno). Nenhuma versão local volta (nenhuma coluna nova em tabela existente); a carga inicial concluída, a marca
      `ressincronizar` e o restante do estado ficam; a venda segue durante a nova descida (upsert por versão). Saem só
      as cópias do `recibo_receber`, que deixou de descer (saída de filtro sem tombstone, SYNC 4.1; o caixa nunca o
      imprimiu). O 0.10.0 que passa direto para a versão nova aplica a `BuscaProdutosFts`, a `FaseDois` e a `FaseTres`
      juntas, com o mesmo resultado. A publicação de `ressincronizar_fluxo` por migração da nuvem é do F3-B67.
    - **Purga das janelas por tempo** (`Manutencao/PurgaJanelas.cs`, chamada pelo `AplicadorPull`): o vale e o status
      que saem da janela só pelo relógio não ganham versão nova na nuvem, então nada os "desce". Na **última página** do
      `pessoas` saem os vales sem mudança há mais de 90 dias que não são mais utilizáveis (vencidos há mais de 90 dias
      pela data no fuso da empresa do espelho, zerados ou negativos, usados, expirados ou cancelados) — o complemento
      exato do `valeNaJanela` da API —, menos o emitido aqui e ainda não confirmado (`criado_localmente`), o de uma venda
      local em curso (pagamento com o `vale_id`) e o de um evento ainda a subir (pendente, enviando, erro temporário; o
      recusado em quarentena não segura, como na purga de pessoas da decisão 91). Na última página do `operacao` sai o
      status de venda com mais de 90 dias. Por estado, uma vez por ciclo; a página com `tem_mais` não purga. Só com o
      espelho no banco (o aplicador também roda sobre o banco de uma versão anterior nos testes de compatibilidade).
      `PurgaJanelas.DiasJanela = 90` é o `DIAS_JANELA_PDV` da API. A hora da purga é a **corrigida para a nuvem** (o
      `RelogioSync`, passado ao `AplicadorPull` só para as janelas): o filtro da API corta pelo `now()` de lá, e o
      Windows adiantado apagaria o que a nuvem ainda tem na janela, sem volta (a linha não ganha versão nova). Sem amostra
      confiável do relógio neste boot (`relogio_confiavel = false`), a purga fica para o ciclo seguinte.
    - **Recarga do fluxo parado** (`AplicadorPull.RecarregarJanelaSeParadoAsync`, chamado pelo ciclo antes do pull de
      cada fluxo; SYNC 6.8): a mudança que tira a linha da janela e envelhece enquanto o caixa está parado (o ERP cancela
      o vale no 5º dia, o caixa volta no 100º) não desce mais, e a cópia local ainda diria "ativo, com saldo" — com a
      `pdv.vale_exige_online` = Não (D89), aceito sem internet. Pela D35 nada impede o caixa de ficar parado esse tempo.
      Por isso, sem pull com sucesso do `pessoas` ou do `operacao` há mais de `DiasJanela − MargemRecargaDias` (80) dias
      — a folga de 10 cobre a diferença entre o relógio do caixa, que gravou o `ultimo_pull_sucesso_em`, e o da nuvem; a
      idade é a maior pelos dois relógios — ou nunca, com o cursor já andado, o PDV apaga a cópia da tabela com janela do
      fluxo (`PurgaJanelas.DescartarCopiaAsync`: os `vales` menos o `criado_localmente`, o de venda local em curso e o de
      evento a subir; os `vendas_status_pdv`) e volta o cursor a 0 na mesma transação. A descida traz de novo o que está
      na janela (as outras tabelas do fluxo passam pelo upsert por versão sem mudar), e a primeira página renova o último
      pull. Até a recarga terminar, o vale da nuvem só se consulta online (F3-B45); é a exceção ao "cursor nunca expira".
    - **Compatibilidade.** O 0.13.0 e o 0.10.0 instalados (o mais antigo em uso tratado como 0.10.0 até a lista do dono,
      que vai no corpo do PR-17) descartam as tabelas novas com log e o cursor avança; conferido com o PDV compilado das
      tags contra a API nova pelo `apps/api/test/e2e-pdv/compatibilidade.sh` (README da API › decisão 226).
    - **Testes.** `MigracaoFaseTresTests` (Data.Tests: sobre o banco do 0.10.0 e do 0.13.0 com dados, só os quatro
      cursores voltam, uma migração da Fase 3, a versão local e os dados ficam, o `recibo_receber` sai, as tabelas novas
      vazias; a `valido_ate` calculada pelo SQLite e lida pelo EF), `PurgaJanelasTests` (o vale zerado há 91 dias sai e o
      de 89 fica; o criado localmente nunca sai; o negativo, o cancelado e o vencido há 91 dias saem; o vencido há 89 dias
      e o que mudou ontem ficam; o da venda em curso e o do evento pendente ficam até terminar, o do recusado sai; o status
      de 91 dias sai e o de 89 fica; a recarga apaga até o vale utilizável e todo status, menos o vale local, o da venda
      em curso e o do evento), `AplicadorPullTests` (o 0.13.0 descarta as seis tabelas e o cursor avança, a
      `FaseTres` volta os cursores e o app novo grava promoções com as listas, o vale negativo com o resumo da
      conferência, o orçamento com a `valido_ate` calculada, os itens e o status; a última página purga e a do meio não;
      com o Windows 91 dias adiantado e a nuvem 1 dia depois nada sai, sem amostra do relógio a purga espera; o fluxo
      parado 100 dias recarrega do cursor 0 e o de 80 não, o cursor 0 não recarrega de novo e o cursor andado sem pull
      registrado recarrega; os testes com a purga fixam o relógio na data das linhas, para não quebrarem com o tempo;
      o exemplo de tabela desconhecida passou de `promocoes` para `comandas`), `EsquemaNuvemTests` com as tabelas novas e
      os testes da `FaseDois` e da `FormasPagamentoLojas` com um fluxo que a `FaseTres` não volta; no e2e (`PontaAPontaTests`), a
      promoção, o vale e o orçamento com item que o `servidor.ts` semeia chegam ao SQLite na carga inicial.

100. **Spike do Velopack: empacotar no Linux, manifesto assinado e volta local depois de uma migração que falhou**
     (F3-B8; plano da Fase 3 › F3-B8 e PR-22; F3-Q33 = D103 (A), F3-Q35 = D105; PDV 32.6; plano
     `docs/planos/operacao-sem-actions-plano.md` › OP-B3 ampliado). **Protótipo descartável** em
     `instalador/velopack-spike/` (fora do `GenesisPDV.slnx`, com `Directory.Build.props` e `Directory.Packages.props`
     próprios, que param a busca do MSBuild: nada dele entra no PDV, e o `packages.lock.json` dele é versionado e não
     muda no publish, porque o RID, o autocontido e o arquivo único estão no csproj). Sai no F3-B33. Nada muda no PDV,
     no instalador Inno, no protocolo (`versoes_schema`) nem na versão (0.13.0).
     - **Critério (a), comprovado na sessão:** o `vpk "[win]" pack -r win-x64` do **vpk 1.2.161** (fixo, com o
       `contentHash` do nuget.org conferido; a biblioteca `Velopack` na mesma versão) monta no Linux, sem Wine, o
       completo, o delta, o feed `releases.<canal>.json` (SHA1 e SHA256), o `Setup.exe` e o portátil; só pede o `zstd`
       do apt para o delta. O `gerar-pacotes-teste.sh` confere a lista de arquivos de cada `.nupkg` (o exe, o stub, o
       `Squirrel.exe`/`Update.exe`, o `sq.version`), a versão, o RID e o canal do `.nuspec` e o Setup da 1.0.0.
     - **Critério (b): o manifesto assinado** (`manifesto.<canal>.json` + `.sig`, ao lado do feed;
       `ProtoAtualizacao/FonteAssinada.cs`, um `IUpdateSource` na frente do `UpdateManager`). Antes de o Velopack ver
       qualquer versão: a assinatura sobre os bytes exatos do manifesto, com a chave pública embutida no build; o app e o
       canal escritos nele; o **piso** (a maior "versão mínima permitida" já aceita, que só sobe); o sha256 do feed; e cada
       pacote do feed igual ao do manifesto (nome, tipo, versão, tamanho e sha256 obrigatório; o Velopack cairia para o
       SHA1 sem ele). Os abaixo da mínima permitida saem do feed. Cada download é conferido de novo contra o manifesto.
       **Assinatura = o formato SSHSIG do OpenSSH** (`ssh-keygen -Y sign -n genesispdv-atualizacao`, Ed25519): o dono
       assina no PC dele com o OpenSSH que já vem no Windows 10/11, sem instalar nada, com a chave protegida por senha;
       o caixa confere com o BouncyCastle 2.7.0 que o PDV já usa (`AssinaturaSsh.cs`, ~100 linhas, só Ed25519, contexto
       fixo, a chave tem de ser a embutida). Sem assinatura do Authenticode: o `Update.exe` e o `setup.exe` do Velopack
       também saem sem ela.
     - **Achado: o completo remontado pelos deltas não é o completo publicado.** O `Update.exe patch` monta os mesmos
       arquivos, byte a byte, num zip diferente (outro sha256 do `.nupkg`; conferido arquivo por arquivo), e o
       `UpdateManager` **não** confere o remontado contra o feed. O manifesto leva então, no completo, o sha256 de cada
       arquivo de dentro dele (`conteudo`), e antes de aplicar o app aceita o `.nupkg` da pasta do Velopack só se o
       sha256 do arquivo for o assinado ou se a lista de arquivos (sem nome repetido) e o sha256 de cada um forem
       exatamente os assinados. O `DownloadUpdatesAsync` extrai o `Update.exe` novo do pacote antes disso (no
       `finally`): por isso o manifesto e o feed são conferidos **antes** do download, e os deltas e a base são todos
       conferidos (a base é o pacote local).
     - **Achado: o Velopack apaga o pacote instalado da pasta dele quando um download é recusado** (o
       `CleanPackagesExcept` no `finally`), e sem ele não há delta nem para onde voltar. O app guarda o pacote da versão
       que abriu sem erro numa pasta própria (`%LocalAppData%\GenesisPDV.Spike.Estado\anterior`, com o sha256), já na
       abertura, e o devolve à pasta do Velopack antes de procurar atualização.
     - **Critério (c): a volta local.** `SetAutoApplyOnStartup(false)`: o Velopack não aplica sozinho, na abertura, o
       pacote mais novo da pasta (é o padrão dele, e passaria por cima das conferências e da regra "só no login ou depois
       do fechamento"). Antes de aplicar: o backup do banco e a atualização pendente gravada (de, para, backup). Na
       abertura da versão nova, a migração falhou: o app restaura o banco do backup, **recusa a versão neste computador**
       (não a baixa de novo até sair uma mais nova), confere o pacote guardado (sha256 e o piso da mínima permitida: a
       volta abaixo dela é proibida e o caixa pede o suporte com o banco já restaurado), tira da pasta do Velopack todos
       os `.nupkg`, copia o anterior e o aplica pelo `Update.exe` (`ApplyUpdatesAndRestart`). A pasta limpa é
       obrigatória: o `UpdateExe.Apply` **omite** o `--package` quando o arquivo não está lá, e o `Update.exe` aplica o
       mais novo da pasta (a versão que falhou). O `apply --package` do `Update.exe` aceita versão menor (não confere
       "downgrade"), e é ele que reescreve a entrada de desinstalação (DisplayVersion volta) e os atalhos. Nenhum
       comando, argumento ou campo do manifesto pede volta: só a falha local da migração. **A ordem da volta (ajuste
       da revisão do F3-B8):** a atualização pendente, com o backup, **só sai quando a versão de destino da volta
       abre**; até lá a volta fica gravada como **em andamento** (de, para, motivo, tentativas), não como feita. Na
       abertura, o "VOLTA FEITA" só aparece (e o estado só é limpo) com a versão instalada igual à de destino. Se a
       versão que falhou abre de novo com a volta em andamento (o `Update.exe` não aplicou: falta de energia entre o
       fechamento e o apply, arquivo travado pelo antivírus, a chamada lançou exceção), o app **não migra**: restaura o
       banco do backup outra vez e repete a volta, até 3 tentativas (depois, pede o suporte com o banco restaurado).
       Sem isso, uma volta que não chegou a ser aplicada deixava o estado dizendo "voltou", sem a referência ao backup,
       e a abertura seguinte da versão que falhou migrava o banco pela metade sem ter como desfazer. Uma busca de
       atualização com a volta em andamento é recusada. O ensaio no Wine força a primeira tentativa a falhar (a
       variável `GENESIS_SPIKE_FALHAR_VOLTA`, lida só pelo pacote de teste da migração que falha). Os ganchos de
       primeira execução e de reabertura do Velopack só registram: rodam dentro do `VelopackApp.Run()`, antes de o log
       existir, então as linhas deles ficam guardadas e entram no `spike.log` logo depois (o console já em UTF-8): a
       reabertura pelo `Update.exe` fica provada no log que o dono manda.
     - **Regra de publicação da mínima permitida (para o F3-B31/B33):** a `versao_minima_permitida` do manifesto fica
       **sempre igual ou abaixo da versão anterior em uso nos caixas**, nunca a própria versão publicada: o caixa grava
       a mínima do manifesto como piso **antes** de baixar, e a volta abaixo do piso é proibida, então um manifesto da
       0.14.2 com mínima 0.14.2 tiraria a volta automática justo da publicação que força a atualização (a migração da
       0.14.2 falha, o banco é restaurado, mas o caixa fica na 0.14.2, que não abre o banco, até o suporte). Ela é um
       valor **diferente** do `versao_minima` do heartbeat (o que força a atualização, com os 3 dias de carência e o
       426 na ativação): o `implantar.sh pdv publicar` do F3-B31 recebe os dois separados e **recusa** a mínima
       permitida igual ou acima da versão publicada. Subir a mínima permitida serve para barrar uma versão velha com
       defeito (impedir que o caixa volte a ela), não para forçar a versão nova.
     - **Critério (d): convivência com o Inno.** O Velopack instala por usuário (`%LocalAppData%\<packId>`, sem
       administrador, com a entrada de desinstalação em HKCU), com os atalhos da área de trabalho, do menu Iniciar e o
       da pasta Inicializar **do usuário** (`--shortcuts Desktop,StartMenuRoot,Startup`), no lugar do "Iniciar com o
       Windows" do HKLM do Inno (para qualquer usuário): o caixa passa a abrir sozinho só na conta em que foi instalado,
       o que já é o caso pela DPAPI CurrentUser do token (D21). O mutex `Global\GenesisPDV.Instancia` é do app, não do
       instalador: o app instalado pelo Velopack vê o do PDV do Inno aberto. Os dados continuam em
       `%ProgramData%\GenesisPDV`, que o Inno criou com MODIFICAR para Usuários e não apaga ao desinstalar: na passagem
       (F3-B33), desinstalar o Inno e instalar o Velopack não mexe neles. **Um caixa novo, sem o Inno antes**, não terá
       essa ACL (o Velopack não roda como administrador): a pasta criada pela conta do caixa serve a ela, mas o F3-B33
       decide como preparar um caixa novo (o Inno só para a primeira vez, ou um passo de administrador do roteiro).
       O piso e as recusadas ficam fora da pasta do Velopack e sobrevivem a desinstalar e reinstalar (a proteção contra a
       versão velha não some com uma reinstalação).
     - **Desenho do F3-B32/B33, confirmado com estes ajustes:** a fonte com o manifesto na frente do `UpdateManager`; o
       sha256 de cada arquivo do completo no manifesto; o auto-aplicar desligado; o pacote instalado guardado na
       abertura; a pasta do Velopack limpa antes da volta; a volta em andamento até a versão de destino abrir (a
       pendente e o backup mantidos, repetida se a que falhou abrir de novo); a versão que falhou recusada localmente; o
       piso persistido, com a mínima permitida do manifesto nunca a versão publicada; a assinatura pelo `ssh-keygen` do
       Windows (a chave pública do dono no build, a privada só no PC dele, com senha).
       O endereço do feed vem fixo no build (só `https`); no protótipo, o `--fonte <pasta>` é só para o roteiro.
     - **Ensaio no Wine (sessão, 26/11/2026):** `ensaiar-no-wine.sh --com-inno publish/instalador/GenesisPDV-Setup-0.13.0.exe`
       verde — instala a 1.0.0 pelo Setup (os três atalhos), recusa as quatro adulteradas antes de aplicar (outra
       chave, feed refeito com o sha256 do invasor, pacote trocado, manifesto do canal beta), atualiza para a 1.0.1 pelo
       delta (o remontado conferido arquivo por arquivo, com o "Reaberto pelo Velopack na 1.0.1" no `spike.log`), a
       1.0.2 falha na migração e a primeira tentativa da volta é forçada a não ser aplicada (a 1.0.2 fica com a volta
       em andamento, sem dizer que voltou), a abertura seguinte da 1.0.2 restaura o banco sem migrar e volta para a
       1.0.1 na segunda tentativa, com o banco no esquema 2 e a "Versão instalada: 1.0.1", a 1.0.2 fica recusada, a
       versão velha assinada e o manifesto anterior são recusados como antigos, e o GenesisPDV 0.13.0 instalado pelo
       Inno fica intocado, com o mutex dele visto pelo app do Velopack (conferido a cada 5 s, por até 120 s, em vez da
       espera fixa de 20 s). Refeito depois da revisão do bloco, com o pacote do roteiro gerado de novo. O gancho da
       primeira execução não se confere no Wine (o ensaio abre o app direto, sem o `VELOPACK_FIRSTRUN` do Setup).
     - **Pendente (o que decide o PR-22):** o `ROTEIRO-WINDOWS.txt` no Windows de verdade, pelo dono (o pacote é o
       `publish/velopack-spike/velopack-spike-roteiro.zip` que o `gerar-pacotes-teste.sh` gera, ~150 MB, com o
       `.sha256`): (b) e (c) comprovados lá, o SmartScreen do Setup.exe baixado (uma vez por caixa; as atualizações não
       passam por ele) e o Smart App Control (F3-Q35 b: ligado, os binários sem Authenticode devem ser bloqueados; o
       passo P4 do roteiro anota e para). Sem o roteiro registrado, o PR-22 não começa e a F3-Q33 volta ao dono (plano ›
       F3-B8).
101. **Atalhos configuráveis no caixa e a Nova venda** (F3-B13; PDV 28.1–28.4; MD 3.10.2, 7.8; README do ERP › decisão
     92, README da API › decisão 231; `GenesisPDV.Core/Atalhos/MapaAtalhos.cs`, `RepositorioConfiguracoes.MapaAtalhosAsync`,
     `App/Servicos/ServicoAtalhos.cs`, `VendaViewModel.cs`, `VendaView.axaml(.cs)`, `Dialogos.cs`). O caixa passa a aplicar
     a tabela `atalhos_pdv` que já descia desde a 1B. Sem migração (EF ou Drizzle), sem `Esquema.g.cs`, sem evento e sem
     protocolo novo; a versão do PDV não sobe (vai às lojas na R3, 0.14.0, PR-21). O 0.13.0 instalado ignora a tabela como
     antes. Escolhas técnicas, sem pergunta ao dono:
     - **O mapa no Core** (`MapaAtalhos`, puro): o catálogo das 36 ações com a tecla, o habilitado e a ordem padrão do seed
       da nuvem (`ATALHOS_PDV_PADRAO`, MD 7.8; o `MapaAtalhosTests` lê o `tabelas-md.ts` da API e confere ação, tecla,
       habilitado e ordem, na ordem), mais o rótulo da barra e o texto do F1. Por ação: a linha da loja do terminal, a da
       empresa ou o padrão; ação que o caixa não conhece (de um ERP mais novo) é ignorada. A tecla é a do
       `normalizarTeclaAtalho` do shared, conferida pelos mesmos vetores (`packages/shared/testes/sync/atalhos.teclas.vetores.json`,
       também no `cadastros.spec.ts`). As teclas fixas da 28.3 (Enter, Esc, Tab, setas, Del, dígitos, `+`/`-`) nem têm
       formato de atalho, e `Alt+F4`, `Ctrl+Alt+Del` e o **`Ctrl+Alt+T` do tema** (PDV 6.8, fixo) são recusados (o
       `Ctrl+Alt+T` passou a ser recusado também no ERP e na API). Os códigos que já descem valem sobre os nomes do plano
       (`suspender_venda`, `recuperar_venda`, `cupom_troca_ultima`).
     - **Tecla recusada ou repetida que chega da nuvem cai na padrão.** A recusada vai direto para a padrão da ação. Duas
       habilitadas com a mesma tecla (só acontece com a linha da loja sobre a da empresa, ou gravada fora do ERP): cada uma
       que está fora da padrão volta a ela, repetindo até não sobrar repetição (as padrões não se repetem entre si, então
       sempre termina, e nenhuma ação habilitada fica sem tecla). A desabilitada não briga: a tecla dela só bipa quando
       nenhuma habilitada a usa.
     - **O alerta fica no caixa, não no `alerta.cadastro`.** O plano pedia o `alerta.cadastro`, mas ele é do produto
       (`produto_id` obrigatório, `tipo_alerta` fechado na v1 da nuvem) e o caixa nunca o gerou: mandar o alerta de um
       atalho exigiria uma versão nova do evento, contra a regra do anúncio no fim da onda. Como o ERP e o
       `uq_atalhos_pdv_tecla` já recusam a tecla inválida ou repetida na mesma linha de loja, a única origem é a
       sobreposição por loja (sem tela no ERP) ou uma gravação fora do ERP. O caixa grava a ocorrência
       **`ATALHO_INVALIDO`** (nível aviso, origem sistema; a aba 5 Logs da Central mostra com a dica "Atalho do ERP não
       aplicado" e o caminho do ERP para corrigir), uma vez por conjunto de alertas (o pull se repete a cada 30 s), com a
       ação, a tecla recebida, a aplicada e o motivo no detalhe.
     - **Quando relê:** ao abrir a venda (`CarregarAsync`) e a cada pull com sucesso (`UltimoPullSucessoEm` mudou na
       situação do sync); só remonta a barra, a legenda e as teclas quando a assinatura do mapa muda. Uma falha de
       leitura mantém o mapa que já valia. O terminal de demonstração usa o espelho dele (normalmente vazio: o padrão).
     - **As teclas** saem do XAML: a View liga uma `KeyBinding` por tecla do mapa (o dígito também no teclado
       numérico), todas no `TeclaAtalhoCommand`, e troca as ligações a cada mapa novo (a tecla antiga deixa de valer: o
       `F4` depois do `Ctrl+R`). Fica no XAML só o `Ctrl+Alt+T` (fixo). A ação habilitada que esta versão tem roda o
       mesmo comando de antes (as permissões, a liberação do supervisor e a guarda do diálogo aberto ficam nele); a
       desabilitada no ERP e a que esta versão ainda não tem emitem o bipe (`MessageBeep` do Windows; nos testes, o
       contador `ServicoAtalhos.Bipes`) e "Ação indisponível (F8 Tipo de preço)". A ligação só consome a tecla quando ela
       é da venda: com um diálogo aberto, só o bloquear e o sincronizar (que já valiam por cima dele), e a tecla fica
       para o diálogo e os campos dele (o `Ctrl+A` no campo dos cascos continua selecionando o texto); sem diálogo, as de
       edição (`Ctrl+A/C/V/X/Z/Y`) de uma ação sem efeito continuam editando o campo de código. O `Ctrl+Alt+C` do login
       continua fixo (o caminho do técnico para a Central não depende da tabela); na venda, a tecla de
       `configuracao_terminal` abre a Central como o ⚙.
     - **A barra** (decisão 65): as ações habilitadas que esta versão tem, pela `ordem` da tabela, até 15, e o ⚙ no fim
       (16 botões, duas linhas de 8). O ⚙ mostra a tecla de Funções que vale (`F11 › 8` no padrão; `Ctrl+U › 8` com
       Funções no `Ctrl+U`), e a dica do ⚠ da saúde também; ele **fica mesmo com `configuracao_terminal` desabilitada
       no ERP** (D122, decidido pelo dono em 30/11/2026, (A)): é a opção 8 do menu de funções, que não depende da tabela, e o
       caminho do técnico (decisão 68); desabilitada, só a tecla dela (`Ctrl+Alt+C` na venda) bipa. As que esta versão
       ainda não tem (F7, F8, F9, Ctrl+T, …) saíram da barra (antes
       apareciam apagadas, com "disponível nas próximas fases") e entram com o bloco de cada tela. **Com o padrão da
       nuvem, a ordem muda para o caixa:** F2, F4, F10, F12, Ctrl+N, F1, F3, Shift+F4, F5, F6, F11, Ctrl+Alt+B, Ctrl+Alt+S
       e o ⚙ (a ordem do MD 7.8, que começa pelas do Nuvem3); a coluna Ordem do ERP rearranja. A legenda em texto (barra
       de botões desligada) é a mesma lista, em duas linhas.
     - **Concluir venda e Funções não se desligam** (D122, decidido pelo dono em 30/11/2026, (A); roadmap §16). Com a tabela
       aplicada, desligar `concluir_venda` tiraria o F10 e o CONCLUIR (nenhuma venda termina), e desligar
       `menu_funcoes` tiraria o F11 e o botão Funções, o único caminho da sangria, do reforço, da troca de turno e do
       fechamento: o caixa ficaria preso até alguém religar no ERP e o caixa sincronizar. As duas
       (`MapaAtalhos.Essenciais`, o mesmo `ACOES_ATALHO_ESSENCIAIS` do shared, conferido pelo `acoesEssenciais` dos
       vetores) ficam sempre ligadas: o ERP trava o Switch delas (a linha antiga desligada grava ligada no próximo
       Gravar), a API recusa gravá-las desligadas (`itens.N.habilitado`), e a linha desligada que chegar mesmo assim (a
       da loja ou gravada fora do ERP) vale ligada no caixa, com a `ATALHO_INVALIDO` (motivo "ação essencial: não se
       desliga"). A tecla delas continua configurável. A Ajuda (F1) pode ser desligada (o caixa não fica preso).
     - **F1** lista as teclas fixas e cada ação habilitada desta versão com a tecla configurada (as teclas do F11 depois
       do menu), e, em listas corridas, as que "chegam numa próxima versão" e as "desabilitadas no ERP"; rola quando não
       cabe.
     - **Nova venda (`Ctrl+N`)**: com o caixa livre, limpa o que ficou da venda anterior (o troco e o cupom na tela, o
       multiplicador, o código digitado); o vendedor e o tipo de preço entram nessa limpeza com os blocos deles
       (F3-B17 e o do vendedor). Com a venda em andamento, "Cancelar a venda [C] / Voltar [Esc]" (Enter também volta: só
       o C cancela); o C é o cancelamento do Shift+F4 (o motivo e, sem `pdv.venda.cancelar_venda_aberta`, o supervisor).
       O "Suspender (S)" entra com o F3-B23.
     - **Testes.** `MapaAtalhosTests` (os vetores, o catálogo × seed, o padrão, a loja sobre a empresa e a de outra loja
       ignorada, a tecla proibida e a inválida, a repetida e a troca em cadeia, a ação desconhecida e a barra até caber,
       as essenciais desligadas que ficam ligadas e as mesmas do shared);
       `AtalhosTelasTests` (os critérios 28.4: o `Ctrl+R` do pull da API falsa remove e o `F4` não faz nada, e a ação
       desabilitada sai da barra e só bipa; a tecla repetida e a reservada com a ocorrência uma vez e o F1 com as teclas
       configuradas; a Nova venda sem e com itens; o roteiro abrir, vender em dinheiro e débito, sangria e fechar sem
       nenhum evento de ponteiro; o CONCLUIR e Funções desligados na nuvem que continuam valendo, com o ⚙ na tecla nova
       de Funções e o Ctrl+Alt+C desligado que bipa); `UsabilidadeTelasTests` com a barra nova, o F7 que bipa e o clique
       no Ctrl+Alt+S (botão sem diálogo) seguido do bipe do leitor.
102. **Complementos no caixa: o diálogo, a camada de acréscimos do item e a v2 do `venda.finalizada`** (F3-B15; PDV
     10.2; MD 3.6.8, 3.11.3; SYNC 9.7, 17.5; D43, D75 = F3-Q4 (A); README da API › decisão 232; `Core/Produtos/Complementos.cs`,
     `Core/Vendas/{ItemVenda,Venda}.cs`, `Data/Repositorios/{CatalogoLocal,MapeadorVenda}.cs`, `Sync/Eventos/FabricaEventos.cs`,
     `App/ViewModels/DialogosComplementos.cs`, `Fiscal/LayoutComprovanteVenda.cs`). O produto "Com complementos" deixa de
     vender sem eles: o caixa abre o diálogo dos grupos e a venda sobe na v2, com a baixa do vinculado Produzido calculada
     aqui. A `<Version>` não sobe (vai às lojas na R3, 0.14.0, PR-21) e o 0.13.0 instalado não muda. Escolhas técnicas,
     sem pergunta ao dono:
     - **O portão é o recurso da onda** (decisão 96): o diálogo só abre com o `venda.finalizada` v2 anunciado no último
       handshake (`ServicoVenda.ComplementosDisponiveisAsync`; na demonstração, sempre). Sem ele (a nuvem de hoje, que só
       anuncia a v2 no F3-B30, ou o caixa recém-atualizado que abriu sem internet), o produto vende como antes, sem
       diálogo nem complemento. A finalização grava a maior versão comum anunciada (`VersoesVendaFinalizada` = 1 e 2); a
       venda montada com os complementos que fecha depois de um handshake sem a v2 vai na v1 com as mesmas linhas de
       `itens_venda_complementos` sem a `componentes_estoque` (a nuvem grava os complementos sem baixa nem custo, como
       antes): o fato consumado nunca trava. O `venda.cancelada` forma B continua v1 e leva os complementos sem a chave.
     - **O cadastro no caixa** (`CatalogoLocal`): os grupos vivos (`excluido_em` nulo) do `com_complementos` com as opções
       ativas, na `ordem`; o grupo sem opção ativa não aparece e o produto sem grupo vende sem diálogo. A opção vinculada
       sem descrição própria leva o nome do vinculado; a de um vinculado que o espelho não tem, sem descrição, some. A
       opção carrega a baixa (`baixa_estoque`, `quantidade_baixa`), se o vinculado tem saldo próprio e a ficha do
       vinculado Produzido. Os grupos entram no snapshot da venda (`produtos_venda_snapshot`), e uma opção cadastrada no
       meio da venda é acrescentada a ele sem mudar as que estavam (`RegrasComplementos.Juntar`): a recuperação acha por
       ele o vinculado e a ficha de toda linha gravada. **Uma fonte por linha:** a escolha é conferida contra o cadastro
       lido agora (o que o diálogo mostrou: grupos, mínimo, máximo e opções ativas), mas o adicional e a baixa de cada
       opção saem da opção do snapshot quando ele já a tem (`RegrasComplementos.DoSnapshot`), como o preço e a ficha do
       item (11.3, D17): a opção alterada por um pull no meio da venda (outro adicional, outra `quantidade_baixa`, outra
       ficha) segue a da primeira inclusão nas linhas novas, e elas agrupam com as de antes; a opção nova vale como veio.
     - **A escolha** (`RegrasComplementos.Conferir`, a mesma no diálogo e na venda): cada opção uma vez por unidade do item
       (D75; `quantidade` sempre 1), só opções dos grupos do produto, e por grupo entre o mínimo (o obrigatório pede ao
       menos 1) e o máximo, que conta opções diferentes; o grupo obrigatório com menos opções ativas que o mínimo pede o
       gerente. `null` na inclusão é "sem complementos" (o caminho sem o recurso); a lista vazia é a escolha de nenhum.
       `grupo_nome` e `descricao` vão cortados em 40 e 60 caracteres (os do contrato).
     - **A camada de acréscimos do item** (Padrões da Fase 3: regra 11.3 → adicionais → gelada → promoções): o
       `ItemVenda.AcrescimoUnitario` (Σ adicionais por unidade, derivado das linhas de complemento, sem coluna nova) soma
       ao preço da regra 11.3 no `preco_unitario` e no `preco_tabela` em todo recálculo (`AplicarPreco`): o atacado por
       quantidade e o mix trocam só a parte do produto, e a embalagem com preço próprio soma o adicional por unidade base
       antes do arredondamento do valor. O F8 (F3-B17) e a gelada (F3-B18) reusam a camada. O "varejo 3,49" do cupom, o
       varejo riscado da tela e a economia no atacado usam o varejo com os adicionais (`PrecoVarejoComAcrescimos`).
     - **Agrupamento e cancelamento.** Linhas com complementos diferentes não se agrupam; as com a mesma lista (opção,
       textos, quantidade e adicional comparados como número, sem a ordem) sim, quando o agrupamento estiver ligado (o
       caixa ainda não liga o `pdv.agrupa_produtos`, Lacunas). Os complementos são fixos desde a inclusão (trocar é
       cancelar o item e incluir de novo); cancelar o item cancela os complementos (a nuvem não baixa os do item
       cancelado), e o restante do cancelamento parcial leva a mesma escolha com ids novos. Os ids das linhas saem em
       ordem crescente na ordem da escolha (`RegrasComplementos.IdsEmOrdem`, também na cópia): o UUIDv7 do mesmo
       milissegundo desempata pela parte aleatória e as linhas do item gravam o mesmo `criado_em`, então é o id que
       devolve a ordem do cadastro na venda relida depois de uma queda e na reidratada (tela, cupom e evento).
     - **A baixa calculada no caixa** (como a ficha do item, D17): o complemento com baixa cujo vinculado é Produzido
       manda os insumos da ficha já multiplicados (item × complemento × `quantidade_baixa`, com a perda, 3 casas) na
       `componentes_estoque` da linha (v2); o vinculado com saldo próprio a nuvem baixa pelo cadastro dela, o livre não
       baixa. O saldo estimado do caixa (SYNC 15.2) passa a contar os dois: na venda em andamento pelo
       `Venda.BaixasEstimadas`, e nas finalizadas ainda não refletidas (e na devolução da cancelada forma A) pelo
       `ConsultasVendaLocal.SaldosEstimadosAsync`, que lê também as `itens_venda_complementos` do payload. Só na v2 e
       só do item não cancelado, a regra do `baixaDoComplemento` da nuvem: os insumos da `componentes_estoque` da linha
       ou, sem ela, o vinculado da opção no espelho `produtos_complementos` (pelo id, como a nuvem lê o cadastro dela)
       com `baixa_estoque` e saldo próprio (`controla_estoque`, nem kit, nem produzido, nem serviço), na quantidade item
       × complemento × `quantidade_baixa` em 3 casas; na v1 a nuvem não baixa os complementos, e o estimado também não.
       O aviso e o bloqueio da 29.1 na inclusão continuam olhando só o item (o vinculado vendido avulso já vê o
       consumo dos complementos no estimado).
     - **Persistência local**: a tabela de movimento `itens_venda_complementos` (as colunas da nuvem, conferidas pelo
       `EsquemaNuvemTests`; FK para o item com `cascade`), gravada no mesmo commit do item e relida com ele (a venda em
       andamento volta com os complementos depois de uma queda, PDV 32.3). Pede uma migração EF só local,
       `Migracoes/<data>_ComplementosVenda.cs`, que só cria a tabela (o plano dizia "sem migração" contando com uma
       tabela local que não existia; nenhum cursor volta, nenhuma versão local muda, e o 0.10.0 e o 0.13.0 que passam
       direto para a versão nova a aplicam depois da `FaseTres`). A reidratação (SYNC 22.2) recria as linhas do
       documento da venda e apaga as do backup antes dos itens.
     - **O diálogo** (`DialogoComplementosViewModel`, só pelo teclado, como o Montar combo): um grupo por vez com a regra
       ("Escolha de 1 a 2", "Opcional, até 2") e "N de no máximo M"; ↑/↓ andam entre as opções, Espaço ou 1–9 (também no
       teclado numérico) marcam e desmarcam (no grupo de no máximo 1, marcar outra troca a escolha; nos demais, passar do
       máximo mostra a mensagem); Enter confere o grupo e passa ao próximo, e no último inclui o item; Tab/Shift+Tab
       andam sem conferir (o Enter final confere todos e volta ao que falta); Esc volta ao grupo anterior e, no primeiro,
       fecha sem incluir nada (nenhum número de venda é gasto). Com `3*<código>`, as 3 unidades levam os mesmos
       complementos. A tela mostra os complementos sob o item ("└ + MOLHO BARBECUE, + CHEDDAR CREMOSO (+4,50)") e o
       cupom, um por linha sob a descrição, com o adicional por unidade.
     - **Testes.** `ComplementosTests` (Core: preço e ordem das linhas; mínimo, máximo, obrigatório, repetida e de fora;
       o grupo sem opções suficientes; sem a escolha vende como antes; agrupamento; atacado que preserva o adicional e
       volta ao varejo; cancelamento total e parcial; a baixa estimada e a `componentes_estoque`; a venda recuperada que
       reprecifica com o adicional e acha a ficha pelo snapshot; a opção e o grupo novos no meio da venda que entram no
       snapshot e baixam pelo cadastro deles; a opção alterada que segue o preço e a baixa da primeira inclusão; os ids na
       ordem da escolha), `ComplementosDadosTests` (Data: o catálogo com os grupos vivos e as opções ativas, o nome do
       vinculado e a ficha; a venda gravada e relida com os complementos na ordem do cadastro, o snapshot com eles e a
       migração; o saldo estimado que desconta o vinculado e os insumos das finalizadas não refletidas, só na v2 e não do
       item cancelado, e devolve na cancelada forma A), `RecuperacaoTests` (a venda v2 reidratada com as 4 linhas de
       complemento da fixture, sem duplicar), `ContratosEventosTests` (a fixture `venda.finalizada.v2.complementos.payload.json`, que o
       Vitest passa pelo `payloadVendaFinalizadaV2Schema` e o `contratos-eventos.spec.ts` da API pelo upcast da v2, e a
       mesma venda na v1 sem a chave), `LayoutComprovanteTests` (impressão simulada com os complementos e o atacado),
       `ComplementosTelasTests` (App headless: "2*" porção com 2 molhos e o cheddar pelo teclado, com as mensagens do
       mínimo e do máximo, a tela, o cupom e o evento v2 com os insumos; o Tab/Shift+Tab que pulam o obrigatório e o
       Enter do último grupo que volta a ele sem incluir; o Esc que não inclui e o terminal real sem a v2 que vende sem
       diálogo); na API, `venda-eventos.test.ts` aplica a fixture do caixa com os ids do ambiente (o
       barbecue baixa pelo cadastro, o cheddar pelos insumos do caixa, o livre e o item cancelado não).

103. **Preço digitado, alteração de preço (`Ctrl+F6`) e acréscimo no total (F6 › 3)** (F3-B16; PDV 10.4, 10.5, 12.2,
     12.3, 12.5; D77 = F3-Q6 (B); README da API › decisão 233; `Core/Vendas/{PrecoManual,Venda,Desconto,Constantes}.cs`,
     `Core/Produtos/ProdutoVenda.cs`, `Core/Numeros/Arredondamento.cs`, `Core/Caixa/PermissoesPdv.cs`,
     `Data/Repositorios/{CatalogoLocal,RepositorioConfiguracoes}.cs`, `App/Servicos/ServicoVenda.cs`,
     `App/ViewModels/{VendaViewModel,Dialogos,DialogosPreco,ItemLinhaViewModel}.cs`). Fecha a lacuna da Fase 1 do
     "Produto genérico" e do "Solicita preço PDV" (o produto de preço zero era recusado e as marcas do cadastro não valiam:
     a lacuna não estava na lista abaixo) e entrega o `Ctrl+F6` e o acréscimo, previstos para a PDV-2. Sem migração (EF ou
     Drizzle), sem coluna nova e sem evento novo; a `<Version>` não sobe (vai às lojas na R3, 0.14.0, PR-21) e o 0.13.0
     instalado não muda. O serviço avulso (`Ctrl+S`, `geral.utiliza_servico_avulso`) fica no backlog (D77). Escolhas
     técnicas, **decidido pelo dono em 30/11/2026, (A)** (roadmap §16, D123):
     - **O portão é o recurso da onda** (decisão 96; Padrões da Fase 3): as três telas gravam ações novas de auditoria
       (`preco_alterado`, `acrescimo_total`, que só sobem com o `venda.finalizada` v2 anunciado,
       `CatalogosNuvem.AcoesAuditoriaFase3`), então só abrem com ele (`ServicoVenda.RecursoDaOndaAsync`; na
       demonstração, sempre). Sem ele o caixa vende como antes: o produto que pede preço sai pelo preço do cadastro, e o
       de preço zero continua "Produto sem preço" (com ou sem `pdv.venda.alterar_preco`); o F6 não mostra o 3 e o
       `Ctrl+F6` bipa. A tela de venda guarda o recurso e o `pdv.altera_preco_pdv` com o mapa de atalhos, **em campos
       separados** (relidos ao abrir a venda e depois de cada pull, decisão 101), para o F6 e a tecla responderem na hora
       e o F1 dizer a causa certa; o diálogo do preço consulta o recurso em cada inclusão.
     - **Preço digitado (10.4).** `ProdutoVenda.SolicitaPreco`/`Generico` (as colunas `solicita_preco_pdv` e `generico` do
       espelho, também no snapshot da venda); `PedePreco` vale fora do combo. A inclusão (`TipoResultadoEntrada.InformarPreco`)
       abre o `DialogoPrecoDigitadoViewModel`: no genérico, a descrição (o nome do produto pré-preenchido, de 1 a 120
       caracteres aparados) e o preço; no "Solicita preço", só o preço; nos dois, o preço do cadastro pré-preenchido
       quando é maior que zero (o ERP exige preço > 0 em todo vendável, `regrasProduto`, e esta fase não muda isso: o
       genérico do ERP vem com um preço de referência, e o de preço zero de uma importação também abre o diálogo vazio).
       **O produto de preço zero sem as marcas** (não é genérico nem "Solicita preço", de uma importação) segue a tabela da
       PDV 10.1: com `pdv.venda.alterar_preco` no operador logado, o caixa o trata como "Solicita preço PDV" e abre o
       mesmo diálogo, vazio (`ServicoVenda.PedePrecoNoCaixa`; o Core aceita o digitado só com `liberaSemPreco`, que o
       serviço tira da permissão do logado, sem confiar na tela: `Venda.PedePreco`); sem a permissão, "Produto sem preço —
       procure o supervisor", como antes. A auditoria leva a origem `sem_preco`.
       O produto com complementos que pede preço abre o diálogo dos complementos primeiro e o do preço depois. A linha
       entra com `origem_preco = 'manual'` e o preço digitado (mais os adicionais dos complementos) **também no
       `preco_tabela`**: o preço digitado é a natureza do produto e não conta no limite de desconto (12.3), e o manual
       nunca é recalculado (atacado, mix, F8) nem agrupa; conta, sim, na quantidade de referência das outras linhas do
       mesmo produto. A auditoria `preco_alterado` leva a origem (`generico`/`solicita_preco`/`sem_preco`), o preço e a
       descrição no `depois`.
     - **Bordas do preço** (`RegrasPrecoManual`, as mesmas no digitado e no alterado): maior que zero, em R$ com até 2
       casas (o operador digita reais; o `preco_unitario` continua com 4 casas no banco), até o teto de **R$ 999.999,99**
       por unidade (`RegrasPrecoManual.PrecoMaximo`: o contrato do `venda.finalizada` aceita o preço com 11 dígitos
       inteiros e o `valor_bruto` com 13; acima disso a nuvem recusaria a venda inteira, e com a quantidade máxima o bruto
       deste teto ainda cabe com folga), e acima de `pdv.limite_preco_digitado` (padrão R$ 9.999,99; vazio = sem limite;
       `ChavesConfiguracao.LimitePrecoDigitado`) o primeiro Enter avisa e o segundo, com o mesmo preço, confirma (a
       especificação diz "pede confirmação", não recusa; o teto recusa). Toda linha também passa a recusar o
       `valor_bruto` acima do máximo do contrato (`Venda.ValorBrutoMaximo`, 9.999.999.999.999,99), o que só um preço de
       cadastro absurdo alcança.
     - **`Ctrl+F6` (10.5).** A ação `alterar_preco` do mapa (decisão 101) só existe com `pdv.altera_preco_pdv` ligada na
       loja (padrão desligada; `ChavesConfiguracao.AlteraPrecoPdv`) e o recurso: fora disso fica fora da barra e a tecla
       bipa "Ação indisponível". O F1 separa as causas: com o recurso e a chave desligada, lista a ação em "Desligadas na
       loja … (ERP › Configurações › PDV)"; sem o recurso (a API ainda sem a R3, uma volta de versão ou um handshake
       perdido), em "Chegam numa próxima versão", como as ações que esta versão não tem. Com o item selecionado, o
       `DialogoAlterarPrecoViewModel` mostra o de tabela e o atual e pede o preço novo por unidade; o
       `Venda.AlterarPrecoItem` grava `origem_preco = 'manual'`, mantém o `preco_tabela` e recusa o combo (o preço é o do
       combo), o item com desconto (remova antes: o desconto em R$ sobre um preço novo seria outro %), o mesmo preço e a
       venda com pagamento lançado. **Na linha de atacado, faixa, mix ou embalagem** o `preco_tabela` passa a ser o
       varejo/loja com os adicionais (nunca abaixo do que a linha tinha; `ItemVenda.PrecoTabelaParaPrecoManual`, e o
       diálogo mostra esse de tabela): esses preços dependem da quantidade e a linha manual não é mais recalculada, então
       a redução medida contra o atacado congelado sumiria do limite ao diminuir a quantidade depois (12 latas a 3,19 de
       atacado alteradas para 3,20 e depois 1 lata sairiam 8% abaixo do varejo sem limite nem liberação). Por isso o preço
       acima do atacado e abaixo do varejo conta como redução. A redução `reducao_preco_manual = max(0, arred2(qtd ×
       tabela) − valor_bruto)`, que o
       `ItemVenda.ReducaoPrecoManual` já contava (12.3), entra no % do item e no da venda com meio centavo de folga (dois
       `arred2`); acima do limite do operador o supervisor libera (o mesmo pedido de liberação do desconto, PDV 31.3) e a
       liberação vai em `liberacoes` da venda com a ação nova **`alterar_preco`** (o item e o % pedido; `AcaoLiberacao` e
       `ACOES_LIBERACAO_VENDA` do shared, conferidas pelo `ContratosEventosTests`; o campo é texto livre no contrato, a
       nuvem de hoje aceita). A alteração que não aumenta a redução do item (subir o preço, ou reduzir menos) passa sem o
       limite. **Sem `pdv.venda.alterar_preco`** (o padrão do operador; supervisor e encarregado a têm, F3-B3): toda
       alteração é do supervisor, como o desconto sem a permissão (12.2), com o limite dele para a redução e a liberação
       sempre registrada. Isso diverge do texto do plano e da PDV 10.5 ("flag ligada + permissão"), que deixariam a tela
       fechada para quem não tem a permissão: a tela abre e o supervisor libera cada alteração (D123, até o dono
       confirmar). A auditoria `preco_alterado` leva o antes e o depois; com a liberação, também a `liberacao`. A
       linha mostra "└ preço alterado (tabela 12,90)"; no cupom e na NFC-e o item vai com o preço alterado, sem desconto.
     - **Acréscimo no total (F6 › 3; 12.2).** `Desconto.LerAcrescimo` (o formato e as bordas do desconto: o % menor que
       100 com até 4 casas, o R$ com até 2; os mesmos botões "Aplicar em R$"/"Aplicar em %" da decisão 65) e
       `Venda.AplicarAcrescimo`: substitui o anterior, o % vira valor na hora com arred2 sobre Σ(valor_bruto −
       desconto_item − desconto_promocao) e fica fixo em R$ (a venda não tem coluna do % do acréscimo, 12.1), maior que
       zero e menor que essa base. O rateio em `acrescimo_rateado` (12.4) e o "Falta" do pagamento já existiam; o cupom
       já imprimia "Acréscimos". `pdv.venda.acrescimo` está no perfil do operador; sem ela, o supervisor libera antes do
       valor, e a liberação fica só na auditoria (`liberacao` com o `acrescimo_total`), porque a SYNC 9.7 não tem a ação
       de acréscimo em `liberacoes`. O F6 › 4 passa a tirar o desconto do operador e o acréscimo no total, o que houver,
       num commit só. O acréscimo é recusado quando é maior ou igual ao valor dos itens (a 12.2 só pede > 0; o de 100% ou
       mais é dedo que escorregou), também decidido pelo dono em 30/11/2026, (A) (D123).
     - **Arredondamento** (Padrões da Fase 3): o `ArredondamentoTests` varre o código do PDV e recusa `Math.Round`/
       `decimal.Round` fora do `Core/Numeros/Arredondamento.cs` (só os de `double`, milissegundos do relógio e do boot,
       ficam de fora). Saíram três: o `FormatoProtocolo.Decimal` (o bancário, sem efeito nos valores já na escala, agora o
       `Arredondamento.Arred`), o % das `liberacoes` e o ticket médio do resumo; o peso da `BalancaSimulada` também passa
       pelo `Arred3`, e o `GenesisPDV.Hardware` ganhou a referência ao Core (os `packages.lock.json` foram refeitos com
       `dotnet restore --force-evaluate`).
     - **Testes.** `PrecoManualTests` (Core: o genérico com a descrição e o preço, o preço zero e as 3 casas recusados,
       sem o diálogo continua sem preço; o "Solicita preço" abaixo da tabela fora do limite e sem agrupar; o manual que
       não muda com o atacado; os critérios da 12.5 "10,00 → 8,00 com limite de 10% pede senha (20%)", o supervisor de
       12% que não libera e o de 20% que libera; dentro do limite e o aumento sem supervisor; sem a permissão; a redução
       que soma com o desconto no total; as recusas; a quantidade do item alterado; o atacado 12 → 1 e o mix com a linha
       cancelada medidos contra o varejo; o produto de preço zero só com a permissão; o genérico com complementos que
       soma o adicional ao digitado; o teto do preço e do bruto; o acréscimo em % e em R$, as bordas e o F6 › 4; a
       propriedade de 2.000 vendas aleatórias com desconto no item, desconto e acréscimo no total: Σ acréscimo rateado
       exata, Σ líquidos = total e nenhum líquido abaixo de R$ 0,01, com o acréscimo que dá R$ 0,00 tratado como a recusa
       esperada, para não depender da semente), `ArredondamentoTests` (a
       varredura), `CicloOnlineTests` e `CatalogoRotulosConfiguracaoTests` (as permissões, o perfil e os padrões das
       chaves novas contra o shared), `PrecoManualTelasTests` (App headless: o genérico com o zero recusado e a
       confirmação acima do limite; o "Solicita preço" com o de tabela; o `Ctrl+F6` que bipa sem a chave e, com ela, pede
       o supervisor e sobe a liberação e o `manual` no `venda.finalizada`; o F1 com "Desligadas na loja" só com o recurso
       e com o `Ctrl+F6` em "próxima versão" sem ele; o produto de preço zero recusado à MARIA e, com a permissão, com o
       diálogo e a origem `sem_preco`; o genérico com complementos (os complementos e depois o preço); o F6 › 3 em %, sem
       a permissão de acréscimo com a liberação do CARLOS nas duas auditorias, o F6 › 4 sozinho e com o desconto no
       total junto, e o cupom; sem o recurso nada aparece); na API, `venda-eventos.test.ts` aplica a venda v1 com o preço alterado, a liberação
       `alterar_preco` e o acréscimo rateado, sem alerta.

104. **Tipo de preço `F8` (Varejo · Atacado)** (F3-B17; PDV 11.2, 11.3.1, 11.5; F3-Q2 = D73 (A); README da API › decisão
     234; `Core/Vendas/{Venda,Constantes}.cs`, `Core/Precos/{MotorPreco,TabelaPreco}.cs`, `Core/Caixa/PermissoesPdv.cs`,
     `App/Servicos/ServicoVenda.cs`, `App/ViewModels/VendaViewModel.cs`, `App/Views/VendaView.axaml`). O atacado por
     quantidade (PDV-1) continua, e o `F8` troca a venda inteira para o atacado. Sem migração (EF ou Drizzle), sem coluna
     nova e sem evento novo: `vendas.tipo_preco` já existia (no banco local, no `MapeadorVenda` e no `venda.finalizada`
     v1, que a nuvem de hoje aceita com `atacado`); a `<Version>` não sobe (vai às lojas na R3, 0.14.0, PR-21). Escolhas
     técnicas, **decidido pelo dono em 30/11/2026, (A)** (roadmap §16, D124):
     - **O recálculo.** `Venda.AlterarTipoPreco(tipo, temPermissaoAtacado, liberacao)` muda o `TipoPreco` (que deixou de
       ser só leitura e entra na foto do `Atomico`: uma falha volta o tipo) e recalcula pela regra 11.3 todas as linhas
       que o `OrigemPreco.Recalculavel` aceita. No Atacado o `MotorPreco` põe o candidato atacado **sem a quantidade
       mínima** (sem o "12+": a etiqueta fica "ATAC" e a economia aparece; a linha sobe com a `quantidade_referencia_preco`
       nula, porque o preço veio do tipo da venda, não da quantidade, README da API › decisão 234) e continua valendo o menor: a faixa, o mix, o
       promocional, o preço da loja e o **fardo** menores ganham dele (a embalagem é recalculada, como dizem os Padrões da
       Fase 3, resolvendo a lista da 11.2 que a excluía; "não altera o mix", 11.3.1). O produto sem preço de atacado fica
       no que já valia. O preço manual (digitado ou do `Ctrl+F6`), o combo, o casco, o orçamento e as linhas sem snapshot
       (venda recuperada de antes da tabela) ficam como estão, e os adicionais dos complementos voltam somados (a camada
       de acréscimos, decisão 102). A diferença varejo − atacado não é desconto (12.3). O desconto do item em % é refeito
       e o em R$ fica dentro do teto, e o desconto no total em R$ também (decisão 27: `Recalcular` com o ajuste ao teto).
       Um item incluído depois já entra no tipo da venda. Cada venda começa no varejo (`Venda.Iniciar`): o tipo não passa
       para a próxima, e a venda recuperada depois de uma queda volta no tipo gravado.
     - **Recusas.** O F8 só troca entre Varejo e Atacado (`TipoPrecoVenda.DoF8`): o parcelado vem do pagamento (11.2,
       F3-B18), e pedir o mesmo tipo é recusado. Só sem pagamento lançado (`ExigirSemPagamentos`, como o `Ctrl+F6`): o
       total mudaria por baixo de um pagamento (e, com o eletrônico aprovado, os itens já estão travados, 16.1). Com o
       caixa livre o F8 avisa "Inclua o primeiro item": a venda só nasce no primeiro item, e guardar um tipo "para a
       próxima" exigiria a liberação e a auditoria fora de uma venda.
     - **Permissão.** O Atacado pede `pdv.venda.tipo_preco_atacado` (`PermissoesPdv.TipoPrecoAtacado`; fora do perfil do
       operador, no do supervisor e do encarregado, F3-B3); sem ela o supervisor libera (PIN e motivo, PDV 31.3) e a
       liberação vai em `liberacoes` da venda com a ação **`tipo_preco`** (da venda toda: item e % nulos; `AcaoLiberacao` e
       `ACOES_LIBERACAO_VENDA` do shared, conferidas pelo `ContratosEventosTests`; o campo é texto livre, a nuvem de hoje
       aceita). Com a permissão, a liberação informada é ignorada. A volta ao Varejo não pede nada (só sobe o preço).
     - **A tecla e a tela.** A ação `tipo_preco` do mapa de atalhos (decisão 101; `F8` no padrão) **alterna** Varejo ↔
       Atacado: são só dois tipos e o operador vê o resultado na hora ("Preço ATACADO: 2 itens recalculados, total de R$ X
       para R$ Y"); um F8 a mais volta. A tela marca o tipo ativo à direita do cabeçalho, "PREÇO ATACADO (F8 volta ao
       varejo)" com a tecla configurada, além do "Preço: ATACADO" que o cabeçalho já mostrava.
     - **O portão é o recurso da onda** (decisão 96; Padrões da Fase 3): o F8 grava a ação nova de auditoria
       `tipo_preco_alterado` (que só sobe com o `venda.finalizada` v2 anunciado, `CatalogosNuvem.AcoesAuditoriaFase3`),
       então o Atacado só existe com ele, como o `Ctrl+F6` (`VendaViewModel.AcaoLigada`); sem ele fica fora da barra, a
       tecla bipa "Ação indisponível" e o F1 o lista em "Chegam numa próxima versão". A **volta ao Varejo** fica fora do
       portão: se o recurso some no meio de uma venda no Atacado (a API voltou de versão e o pull relê o handshake), a
       tecla e o botão continuam enquanto a venda está no Atacado, para o operador desfazer a troca sem cancelar a venda (a
       auditoria dela fica no caixa até o recurso voltar); de volta ao Varejo, o F8 sai da barra (a `AtualizarTela`
       remonta a barra quando isso muda) e o comando recusa o Atacado mesmo pelo botão de antes. A auditoria leva o tipo e o total antes e
       depois e quantas linhas mudaram; com a liberação, também a `liberacao`. A Central descreve a ação
       (`DescritorAuditoria`).
     - **Vetores de preço** (`packages/shared/testes/precos/regra-preco.vetores.json`): 31 casos da regra 11.3 com e sem o
       F8 (varejo, loja, promocional, atacado por quantidade e pelo F8, faixas da loja e gerais, empates e o mix nos dois
       modos), que o `PrecosVetoresTests` (`MotorPreco`) e o `precos.spec.ts` (`resolverPreco` do shared, o espelho do
       "Simular" do mix no ERP) conferem: um caso diferente lá e cá é o caixa e o ERP calculando diferente. A embalagem e
       o parcelado ficam fora do espelho até o F3-B54 (o cálculo da venda em `Dec`) e o F3-B18.
     - **Testes.** `TipoPrecoTests` (Core: o critério 11.5 "Atacado recalcula e mantém os manuais", a liberação do
       supervisor e a ignorada com a permissão, as recusas, o fardo com o F8 nos dois sentidos, o mix modo grupo com o F8
       acima e abaixo da soma, os adicionais dos complementos e o combo, o desconto em % refeito e o tipo da venda
       recuperada, o desconto do item e o do total em R$ ajustados ao teto (com o aviso, e sem subir na volta), a falha
       no recálculo que volta o tipo e as linhas pela foto do `Atomico` (o fracionável que no atacado daria R$ 0,00), o
       motivo longo que não muda nada e o candidato sem limiar no motor, sem a quantidade de referência), `PrecosVetoresTests`,
       `TipoPrecoTelasTests` (App headless: o F8 da MARIA com a liberação do CARLOS, a marca na tela, as auditorias e a
       venda finalizada com `tipo_preco = 'atacado'` e a liberação no `venda.finalizada`; com a permissão, o vai e volta
       sem supervisor e a próxima venda no varejo, depois da finalizada e da cancelada pelo Ctrl+N › C; com pagamento
       lançado, recusado; sem o recurso, a tecla bipa; o recurso que some com a venda no Atacado ainda deixa voltar ao
       Varejo); na API,
       `venda-eventos.test.ts` aplica a venda v1 com `tipo_preco = 'atacado'` e a liberação `tipo_preco`, sem alerta.
105. **Preço gelada (`Alt+G`) e preço parcelado** (F3-B18; PDV 11.2, 11.3 passo 9, 11.4, 11.5; F3-Q3 = D74 (A); README da
     API › decisão 235; `Core/Precos/{MotorPreco,TabelaPreco}.cs`, `Core/Vendas/{Venda,ItemVenda,PagamentoVenda,Constantes}.cs`,
     `Data/Repositorios/{CatalogoLocal,RepositorioVendas,MapeadorVenda}.cs`, `Data/Entidades/TabelasLocais.cs`,
     `Data/Migracoes/*_GeladoParcelado.cs`, `App/Servicos/ServicoVenda.cs`, `App/ViewModels/{VendaViewModel,
     DialogoPagamentoViewModel,ItemLinhaViewModel}.cs`, `App/Views/VendaView.axaml`, `Fiscal/LayoutComprovanteVenda.cs`,
     `packages/shared/src/precos.ts`). Sem migração Drizzle, sem coluna nova na nuvem e sem evento novo: o gelado vai
     **dentro** do `preco_unitario` e do `preco_tabela`, e o parcelado é o `vendas.tipo_preco = 'parcelado'` e o
     `origem_preco = 'parcelado'` que o contrato v1 já tinha; uma migração EF **só local** (`GeladoParcelado`, sem volta de
     cursor); a `<Version>` não sobe (vai às lojas na R3, 0.14.0, PR-21). Escolhas técnicas, **decidido pelo dono em 30/11/2026, (A)**
     (roadmap §16, D125):
     - **As fontes.** A `TabelaPreco` ganhou o `AcrescimoGelada` (`produtos_lojas.acrescimo_gelada` da loja do terminal) e o
       `PrecoParcelado` (`produtos.preco_parcelado`), lidos pelo `CatalogoLocal` e guardados no snapshot da primeira
       inclusão (11.3: um pull no meio da venda não muda a gelada nem o parcelado dos itens já incluídos; o snapshot antigo,
       sem os campos, lê nulo).
     - **Gelada.** `Venda.AlternarGelado(sequencia)` liga e desliga: `ItemVenda.AcrescimoGelada` (> 0 = gelado) entra na
       camada de acréscimos do item (`AcrescimoUnitario` = complementos + gelada, decisão 102), somada por unidade a todo
       preço recalculado (atacado, faixa, mix, embalagem, `F8` e parcelado: regra 11.3 → complementos → gelada →
       promoções), ao `preco_unitario` e ao `preco_tabela`; a origem do preço não muda, e não é acréscimo da venda nem
       desconto (a economia do atacado é contra o varejo com o gelado). Só com `acrescimo_gelada > 0` no snapshot; desligar
       tira o valor que foi somado (não o do espelho de agora). Recusado no combo, no casco, na balança tipo Valor, no
       orçamento, no preço digitado ou alterado (o preço manual é o final: cancelar e incluir de novo) e na linha
       recuperada sem snapshot. Com pagamento lançado, ligar pode (o total sobe, como incluir um item) e desligar não (o
       total cairia, decisão 8). Gelado e natural **não se agrupam** (o agrupamento da inclusão exige o natural); o
       cancelamento parcial leva o gelado à linha que sobra. Sem auditoria: o acréscimo é um preço do cadastro.
     - **A marca só no caixa.** Nenhuma coluna nova em `itens_venda` (Padrões da Fase 3): a marca fica na tabela local
       `itens_venda_gelados` (PK o item, o acréscimo por unidade em escala de preço, FK cascata ao item e à venda; MD
       4.4.14), gravada no mesmo commit da venda e espelhando os itens gelados (o tirado sai), e não é apagada no
       encerramento (a reimpressão mostra "GELADO"). A venda recuperada depois de uma queda volta com ela (o agrupamento e
       o desfazer); a reidratação (SYNC 22.2) recria os itens sem ela.
     - **Parcelado** (D74: "produto sem Preço parcelado cadastrado não muda nada"). O `MotorPreco` ganhou o passo 9: com
       `ParametrosPreco.Parcelado`, o `preco_parcelado > 0` **substitui** todos os candidatos (não é o menor; a quantidade
       de referência sobe nula); o `TipoPreco` dos parâmetros continua o do `F8` de antes, para as linhas sem o
       parcelado. A `Venda` guarda esse tipo em `TipoPrecoAntesParcelado`. `PreverPrecoParcelado()` dá o "total passa de R$
       X para R$ Y" sem mudar nada (a foto do `Atomico`); `AplicarPrecoParcelado()` (na tela de pagamento) passa a venda a
       `parcelado` e recalcula; nenhuma linha passando a `parcelado`, volta tudo e não muda o tipo. Recusado com pagamento
       eletrônico aprovado (`PagamentoVenda.Eletronico`: cartão ou PIX, e também o VA/VR ou o "outros" passado na
       maquininha, com a bandeira, ou no PIX, com a cobrança; o vale de papel lançado direto, não); o dinheiro antes não
       impede (o "Falta" sobe). O parcelado menor que o preço atual (D125, decisão 3) com dinheiro lançado é recusado quando
       derruba o total até o já pago ou deixa o cartão em parcelas com valor zero ou negativo
       (`Venda.MotivoParceladoSemValor`, conferido na prévia e de novo no `AplicarPrecoParcelado(valor)`; decisão 8).
       `VoltarDoPrecoParcelado()` volta ao tipo do F8 quando não há pagamento ativo em mais de uma parcela, chamado ao
       remover o pagamento, ao lançar outro à vista, ao voltar aos itens, ao abrir o pagamento e na venda recuperada na
       abertura do caixa (`ServicoVenda.RecuperarAsync`, com a auditoria; não no `RegistrarProdutos`, que também refaz a
       venda depois de um erro com a maquininha ainda na tela): o parcelado confirmado nunca fica sem o pagamento parcelado.
       A tela desfaz esse estado (`Venda.ParceladoSemPagamentoParcelado`, `ServicoVenda.VoltarDoPrecoParceladoAsync`, com
       a auditoria) antes de mostrar valores à vista: no Esc da maquininha (também na segunda tentativa, já no parcelado),
       na liberação da forma negada ou cancelada (o `aoDesistir` do `PedirLiberacao`), no F10 que reabre o pagamento e,
       como defesa, no Enter do pagamento (recusa e pede para conferir o valor); o lançamento à vista que sai do parcelado
       dentro do Core grava a saída na auditoria do mesmo commit ("(pagamento à vista)"). O `OrigemPreco.Recalculavel`
       passou a aceitar o `parcelado` (o preço vem do tipo da venda e volta com ele); com o pagamento parcelado lançado, o
       Esc aos itens mantém o parcelado e o item novo já entra nele. O F8 continua recusado com pagamento lançado.
     - **O tipo do F8 de antes, só no caixa.** A coluna local `estado_operacao.tipo_preco_antes_parcelado` (MD 4.4.7), gravada
       com a venda atual e limpa no encerramento: a venda recuperada no parcelado volta ao Atacado certo ao remover o
       pagamento (sem ela, ao Varejo). A nuvem só vê o `parcelado`.
     - **A tela.** No crédito com "Permite parcelar" e mais de uma parcela, o Enter da tela de pagamento abre as **parcelas
       antes da maquininha** (`DialogoParcelasViewModel`; sem TEF, o operador escolhe antes de passar o cartão). Em 2× ou
       mais com a prévia mudando o total, "Preço parcelado: total passa de R$ X para R$ Y — [Enter] Confirmar / [Esc]
       Voltar"; confirmado, a maquininha (`DialogoPosViewModel`, com as parcelas fixas no título) cobra o valor informado
       mais a diferença do parcelado (o "Falta" todo no caso comum; num pagamento parcial, a diferença vai inteira no
       cartão parcelado, que é quem a causa). O "Não aprovado" volta os preços. A tela marca "PREÇO PARCELADO" no
       cabeçalho e a coluna de preço "PARC". O `Alt+G` (a ação `gelada` do mapa, decisão 101) marca "GELADO (+1,00)" sob o
       item, na tela e no cupom; com ele a barra do padrão fica com 16 botões (o máximo).
     - **O portão é o recurso da onda** (decisão 96): o parcelado grava a auditoria `tipo_preco_alterado` (a entrada e as
       saídas, com o total antes e depois e as parcelas), e o `Alt+G` é tela nova da R3; os dois só existem com o recurso.
       Sem ele, as parcelas ficam informativas na maquininha e o preço não muda (como no 0.13.0), e o `Alt+G` bipa; como o
       F8, desfazer o gelado fica fora do portão (o recurso que some no meio da venda). Nenhuma chave nova: o cadastro do
       preço parcelado é o que liga a regra (o PDV instalado o ignora, e há um caixa só em uso).
     - **Vetores de preço:** 7 casos novos do parcelado em `regra-preco.vetores.json` (substitui o varejo, o atacado do F8,
       a faixa e o promocional, e o menor que o varejo; o produto sem parcelado segue no F8; zero não vale; sem o pagamento
       parcelado não vale), conferidos pelo `MotorPreco` e pelo `resolverPreco` do shared (que ganhou o `precoParcelado` e o
       `parcelado`).
     - **Testes.** `GeladaParceladoTests` (Core: o `Alt+G` liga e desfaz; com o atacado por quantidade e com o F8; gelado e
       natural sem agrupar e o cancelamento parcial; o desconto em % refeito; as recusas, com o pagamento lançado; a venda
       recuperada com o gelado; o critério 11.5 "crédito 3× aplica o parcelado; remover volta"; sem preço parcelado nada
       muda; o F8 no Atacado e a volta a ele; o gelado por cima do parcelado; a recusa com o eletrônico e o dinheiro que não
       impede; o VA na maquininha que recusa e o de papel que não; o parcelado menor que o já pago; a volta pelo
       lançamento à vista e pelo Esc; a recuperada nos três casos, e com o gelado ou o complemento no atacado mantendo o
       "ATAC 12+"; as recusas do `Alt+G` no casco, na balança, no orçamento, sem snapshot e no acréscimo inválido; o passo
       9 do motor),
       `PrecosVetoresTests`, `GeladoParceladoDadosTests` e `CatalogoLocalTests` (Data: a tabela local e a coluna do estado,
       a recuperação, o encerramento, a gelada da loja do terminal e o parcelado do produto), `GeladaParceladoTelasTests` (App
       headless: o `Alt+G`, a linha natural, a recusa, o cupom e o payload sem chave nova; o crédito em 3× com a
       confirmação, o "PARC" sem o varejo riscado, o "Não aprovado" que volta, a venda finalizada no parcelado; a liberação
       negada que volta os preços e o F10 seguinte no débito à vista; o pagamento à vista e o F10 reaberto com a auditoria;
       o Del do cartão parcelado e o Esc do pagamento; a venda recuperada entre a confirmação e a maquininha; sem o recurso,
       as parcelas na maquininha e o `Alt+G` que bipa, e o recurso que some com o gelado ainda deixa tirá-lo), `AtalhosTelasTests` e `UsabilidadeTelasTests` atualizados (o `Alt+G` é desta versão);
       `ContratosEventosTests` gera a fixture `venda.finalizada.gelada_parcelado.payload.json` (v1) e confere que as
       operações do caixa dão as mesmas linhas, e o `venda-eventos.test.ts` da API a aplica (o `conferirSomasVenda` aceita o
       gelado dentro do preço). A matriz de compatibilidade não roda neste bloco: o handler e o protocolo da API não mudaram.
106. **Critérios de aceite da balança, do peso digitado e do lote escritos antes do código** (F3-B19; PDV 10.10, 10.6–10.8,
     27.3; MD 3.6.9; D72 = F3-Q1 (B), D76 = F3-Q5 (A)). Só documentação: sem código, sem migração, sem evento e sem
     versão nova. A Definição de pronto da Fase 3 citava os "critérios 10.10", que não existiam (a PDV ia da 10.9 à 10.11);
     a seção 10.10 "Critérios de aceite – balança, peso e lote" passa a ter os casos que o F3-B20 (lote, `Alt+V` e a regra
     da D76 na nuvem) e o F3-B21 (etiqueta, peso digitado, o PLU e o "Gerar código interno") testam, e os do F3-B22
     (balança serial), que fica fora pela D72. Tudo atrás do recurso da onda R3 (decisão 96): sem ele, o caixa vende como o
     0.13.0. As regras que a 10.6–10.8 e o plano deixavam em aberto ficaram na tabela da 10.10 (regras 1 a 15), como
     **decidido pelo dono em 01/12/2026, (A)** (roadmap §16, D126):
     - **Etiqueta.** Tipo Valor pelo preço com que a balança a imprimiu (o preço base da 11.3: o da loja, sem ele o do
       produto), qualquer que seja o tipo de preço da venda, sem promocional nem atacado (nem o do F8): um preço menor que
       o da balança daria uma quantidade maior que a pesada, com baixa e custo a mais na nuvem, e a quantidade dependeria
       de bipar antes ou depois do F8. A linha `balanca` fica fora de todo recálculo (F8, mix, parcelado, gelada); tipo
       Peso é uma linha comum. Recusadas: a etiqueta zerada, a quantidade
       calculada 0,000 ou acima do máximo, o produto de preço zero, o combo, o com complementos, o genérico e o "Solicita
       preço". A combinação código 6 + valor 6 (14 dígitos) desliga a leitura de etiqueta no caixa, e o ERP e a API a
       recusam no F3-B21 (que registra essa trava e a do PLU nos READMEs da API e do ERP). A etiqueta vale pelo PLU,
       qualquer que seja o `balanca_tipo`; a linha não muda de quantidade e não agrupa.
     - **Peso digitado.** "Pesável" = `balanca_tipo = 'peso'` com unidade fracionável; toda quantidade digitada dele (a
       inclusão sem quantidade, o multiplicador, o pendente, a pesquisa F2 e o `F3` que aumenta a linha) é peso digitado,
       com o peso antes da liberação e a auditoria `peso_digitado` sempre; diminuir é o cancelamento parcial da 13.1.
     - **Lote.** A lista traz os lotes do estoque da loja (mesmo sem saldo: a validade digitada no cadastro) e os sem
       estoque com saldo diferente de zero, em FEFO com a ordem do ERP 8.2.12; vencido pela data do calendário no fuso
       da loja (o que vence hoje vende, em âmbar); o operador com `pdv.venda.vender_vencido` (nos perfis padrão, o
       Gerente e o Administrador) libera só com o motivo, sem ela libera com PIN quem tem `pdv.supervisor` e a permissão
       (31.3: o PIN do Supervisor de caixa ou do Encarregado é recusado), e a auditoria `lote_vencido_liberado` sai
       sempre; o texto igual a um lote da lista (sem diferença de maiúsculas) é esse lote, e com mais de um igual (o
       índice diferencia maiúsculas: "lote7" e "LOTE7") vale o de texto exato, depois o do estoque da loja e por fim a
       ordem FEFO (validade, código, id); o lote só é pedido no item que o operador inclui; o aviso de saldo soma as
       linhas do mesmo lote; sem "Solicita lote", com `pdv.aviso_vencimento` ligada, o caixa só avisa. Na nuvem, o texto
       é comparado do mesmo jeito, com o mesmo desempate (o exato, depois o do estoque do movimento, depois a ordem
       FEFO), e o reprocessamento baixa o mesmo lote. A D126 do roadmap numera os padrões como a tabela da 10.10 (1 a
       15), para o dono responder pelo número.
     - **Exemplos corrigidos.** O código de etiqueta dos exemplos (`2001230015905`, na PDV 10.1, 10.6 e nos critérios da
       10, e na SYNC 9.7 e 9.24) tinha o DV errado: o certo é `2001230015909` (e `2004560123450` no segundo exemplo da
       10.6), e o leitor do F3-B21, que confere o DV, recusaria o exemplo. Os critérios usam uma massa inventada (PLU,
       lotes e datas) e códigos com o DV conferido.
107. **Lote no caixa e produtos vencidos** (Fase 3, F3-B20; PDV 10.8, 27.3 e os critérios do lote da 10.10; MD 3.6.9;
     D76, D126 e D127; README da API › decisão 236). Sem migração EF (as colunas `lote_id`, `lote` e `validade_lote` de
     `itens_venda` já existiam e subiam nulas) e sem versão nova do PDV (vai às lojas na R3, 0.14.0). Tudo só com o recurso
     da onda R3 (decisão 96): sem ele, o produto com "Solicita Lote PDV" vende sem lista e sem lote, como o 0.13.0, o
     `Alt+V` bipa e o aviso de vencimento não aparece.
     - **Core** (`Core/Vendas/Lotes.cs`): `LoteCaixa` (o lote da lista, com o saldo da loja), `LoteItem` (o do item: o da
       lista com o id e a validade, ou o digitado só com o texto, `NaoListado`), `AutorizacaoVencido` e `RegrasLote`: a
       lista da regra 8 (`DaLista`: os do estoque da loja e os sem estoque com saldo ≠ 0) na ordem do caixa (`Comparar`:
       validade, sem validade por último, código ordinal, id), o "hoje" pela data do calendário no fuso da loja (`Hoje`;
       não o dia operacional), o vencido e o âmbar (regra 9), o texto digitado (`EscolherPeloTexto`, a mesma escolha do
       `escolherLotePeloTexto` do shared, com os vetores `testes/sync/lote.texto.vetores.json`), o aviso de saldo (regra
       13) e o do produto sem "Solicita lote" (regra 14). `ItemVenda.Lote` (fixo desde a inclusão): `Venda.AdicionarItem`
       recebe o lote e a autorização do vencido, agrupa só com o mesmo lote, recusa o texto acima de 30 caracteres e o
       vencido sem o motivo (a liberação do supervisor vira a linha `lote_vencido` do item em `liberacoes`); o
       cancelamento parcial leva o lote à linha restante. `ProdutoVenda.SolicitaLote`; `AcaoLiberacao.LoteVencido`;
       `PermissoesPdv.VenderVencido`.
     - **Data e Sync**: `CatalogoLocal.LotesAsync` (os lotes vivos e ativos, sem variação, do estoque da loja ou sem
       estoque, com o saldo do `saldos_lote` no estoque da loja só dos tipos vendáveis e a descrição do produto; sem o
       produto, os de todos, para o `Alt+V`) e o `solicita_lote_pdv` no produto; o `MapeadorVenda` grava e reidrata o lote
       do item; a `FabricaEventos` manda `lote_id`, `lote` e `validade_lote` (o digitado só com o texto) no
       `venda.finalizada` da v1 e da v2, e a fixture `venda.finalizada.lote.payload.json` sai das operações do caixa;
       `ChavesConfiguracao.AvisoVencimento`/`AvisoVencimentoDias` (padrões do catálogo: desligada e 30) com o rótulo da
       Central.
     - **Tela**: o produto com "Solicita Lote PDV" que o operador inclui (o bipe, o `<qtd>*`, a pesquisa F2; depois dos
       complementos e do preço, que vêm antes) abre a lista (`DialogoLoteViewModel`: ↑/↓, o vencido em vermelho e o que
       vence no prazo em âmbar, com os dias escritos; o campo do lote digitado; Enter inclui, Esc não inclui nada); um lote
       para a linha toda, também com o multiplicador; o componente do combo nunca pede lote. O vencido com
       `pdv.venda.vender_vencido` pede só o motivo (`DialogoMotivoVencidoViewModel`); sem ela, a liberação (PIN e motivo)
       de quem tem `pdv.supervisor` e a permissão; nos dois, a auditoria `lote_vencido_liberado` (lote, validade, motivo,
       quem liberou), que sobe só com o recurso (`CatalogosNuvem`, F3-B4). Os avisos (o "Lote não cadastrado", o saldo do
       lote menor que a soma das linhas dele e o vencimento do produto sem "Solicita lote" com `pdv.aviso_vencimento`) vão
       numa faixa própria sob a venda (âmbar, ou vermelha no vencido; ícone e texto, nunca só cor), e nunca bloqueiam. O
       do saldo é refeito quando a quantidade de uma linha com lote muda depois da inclusão (F3 e a janela do item, `+`,
       `−`, o cancelamento do item; `ServicoVenda.ReavaliarSaldoLoteAsync`, com o saldo de agora): passou, avisa; voltou
       a caber, o aviso do saldo desse lote sai (os outros avisos ficam até a próxima inclusão). O vencido do `Enter` na
       lista é decidido pelo relógio de agora (`ServicoVenda.LoteVencido`), não pelo "hoje" de quando a lista abriu: a
       lista aberta às 23h59 e o `Enter` às 00h01 pedem a liberação, como o Core exige.
       O `Alt+V` (`DialogoProdutosVencidosViewModel`) lista os lotes da regra 8 de todos os produtos com o produto, a
       validade, o saldo e os dias, nos filtros V (vencidos), P (vencem no prazo do aviso) e T (todos); só leitura. A
       linha do item e o cupom mostram "Lote L-B (val. 05/12/2026)" ou "Lote X99 (não cadastrado)". O caixa não agrupa
       itens pela tela (sem "Agrupa produtos" no caixa ainda); o agrupamento pelo mesmo lote fica no Core para quando
       entrar.
     - **Decididos pelo dono em 01/12/2026, (A)** (roadmap §16, D127; e a D130, (A): a liberação do vencido vale para a linha inteira, e aumentar a quantidade dela pelo `F3` ou pelo `+` não pede outra): o `Alt+V` com o filtro "Todos" além dos dois da 27.3 e
       aberto no "Vencidos"; o `Alt+V` entra na barra pela ordem do padrão (depois do `Ctrl+N`), e com a barra cheia o
       `Alt+G`, o último pela ordem, fica só na tecla e no F1 (a loja reordena no ERP); o lote achado pelo texto vai só ao
       movimento (decisão 236 da API). O lote de outro estoque informado pelo caixa vira nulo no item na nuvem, como o
       plano e a 10.10 (D126) pedem (decisão 236 da API).
     Testes: `LoteTests` (Core: a lista, a ordem, o fuso às 23h30 e às 00h10, os vetores do shared, o vencido com o motivo
     e com a liberação, o agrupamento e o cancelamento parcial), `LotesDadosTests` (Data: a consulta da regra 8 com o saldo
     vendável, o inativo, o excluído e o de variação fora, e a venda que volta com o lote), `ContratosEventosTests` (a
     fixture nova pelas operações e pelo estado), `LoteTelasTests` (a lista e o digitado, o vencido com o CARLOS e com o
     motivo, negado à própria MARIA, ao Supervisor de caixa e ao Encarregado, que têm `pdv.supervisor` sem a permissão, o
     vencido na virada da meia-noite com a lista aberta, o saldo do L-B e do L-C, a soma das linhas do lote e o aviso
     refeito no F3, no `+` e no `−`, o combo com componente de "Solicita Lote PDV" sem a lista, o `Alt+V` com os
     filtros, o aviso do requeijão com a chave ligada e nada com ela desligada, e sem o recurso nada disso), `CicloOnlineTests` e
     `CatalogoRotulosConfiguracaoTests` (as duas chaves), `UsabilidadeTelasTests` (a barra com o `Alt+V`).
108. **Etiqueta de balança e peso digitado** (Fase 3, F3-B21; PDV 10.6, 10.7 e os critérios da etiqueta e do peso da 10.10;
     D72 = F3-Q1 (B), D126 e D128; README da API › decisão 237; README do ERP › decisão 93). Sem migração EF (as colunas
     `origem_entrada`, `peso_digitado` e `codigo_lido` de `itens_venda`, o índice local `ix_produtos_balanca_plu` e as
     colunas `balanca_tipo`/`balanca_plu` do espelho de produtos já existiam), sem evento novo (o `venda.finalizada` v1
     já levava as colunas) e sem versão nova (vai às lojas na R3, 0.14.0). Tudo só com o recurso da onda R3 (decisão 96):
     sem ele, o código de etiqueta sem código exato cai no "Produto não encontrado" e o pesável entra com a quantidade
     do campo (1 sem multiplicador), sem diálogo nem auditoria, como o 0.13.0. A balança serial (F3-B22) ficava fora pela
     D72: todo peso do pesável é digitado (até a D129 e a decisão 109, que a trouxeram, desligada por padrão).
     - **Core** (`Core/Vendas/EtiquetaBalanca.cs`, `Peso.cs`): `ConfiguracaoBalanca` (o layout em vigor; `Valida` recusa
       o código 6 + valor 6, que não cabe em 13 dígitos, e as faixas fora do catálogo) e o leitor puro `LeitorEtiqueta`
       (prefixo, PLU, enchimento ignorado, valor/peso com as casas e o DV do EAN-13; `NaoEtiqueta`, `Ilegivel`, `Lida`).
       `Venda.AdicionarEtiqueta`: sempre uma linha nova, `origem_entrada = 'etiqueta'`, o código no `codigo_lido`; tipo
       **Valor** pelo preço base do snapshot (o da loja, sem ele o do produto; sem promocional nem atacado, também no
       Atacado do F8), quantidade = `Arredondamento.Arred3(valor ÷ preço)`, `valor_bruto` = o da etiqueta e
       `origem_preco = 'balanca'` (nunca recalculada; o `Ctrl+F6` e o `Alt+G` nela são recusados); tipo **Peso** como
       linha comum (o preço da 11.3 com o peso, recalculável). As recusas da regra 3 (`MotivoEtiquetaRecusada`: combo,
       com complementos, genérico, "Solicita preço PDV"; e o preço zero, o inativo, a quantidade 0,000 ou acima de
       9.999,999). O produto sem unidade fracionável entra com `KG` no item (`UnidadeEtiqueta`). A linha da etiqueta não
       muda de quantidade (`ItemVenda.EhEtiqueta`: `F3`, `+`, `-` e o cancelamento parcial recusados, com
       `MensagemQuantidadeEtiqueta`; `QuantidadeAceita` falso, para a redução nem pedir o supervisor) e nunca recebe o
       agrupamento de outra inclusão. O lote vencido da etiqueta segue o `AdicionarItem` (o mesmo
       `ExigirAutorizacaoDoVencido`). **Peso digitado**: `ProdutoVenda.BalancaTipo`/`BalancaPlu` (no snapshot) e
       `Pesavel` (`balanca_tipo = 'peso'` com unidade fracionável, regra 5); `AdicionarItem(…, pesoDigitado:
       AutorizacaoPeso)` marca `peso_digitado = true`, `origem_entrada = 'teclado'`, confere o peso
       (`RegrasPeso.MotivoPesoInvalido`: > 0, 3 casas, até 9.999,999) e, com a liberação, grava a linha `peso_manual`
       (`AcaoLiberacao.PesoManual`); `AlterarQuantidade(…, pesoDigitado)` faz o mesmo no aumento da linha pesável
       (`Venda.Pesavel(item)`); `ItemVenda.PesoDigitado` passou a mudar (e entra no `Atomico`).
       `EntradaCodigo` diz se a quantidade foi digitada (`ComMultiplicador`: o `qtd*código` e o pendente, até o `1*`).
       `OrigemEntradaItem` (as constantes de `origem_entrada`; o nome evita o `OrigemEntrada` do leitor de hardware).
     - **Data e Sync**: `CatalogoLocal.ResolverPluAsync` (o produto vivo pelo `balanca_plu`, pelo índice local; com mais
       de um no espelho, o de menor código) e o `balanca_tipo`/`balanca_plu` no produto; `RepositorioConfiguracoes
       .ConfiguracaoBalancaAsync` (as quatro chaves `geral.*balanca*` da loja ou da empresa, cada uma com o padrão do
       catálogo; a combinação misturada que não cabe fica inválida e o leitor não a lê); `FabricaEventos.AlertaCadastro`
       (o `alerta.cadastro` v1, agregado `produto`; o `ContratosEventosTests` confere com a fixture do contrato) e
       `RepositorioCaixa.RegistrarEventoAvulsoAsync` (o evento sozinho no outbox; o terminal em desativação não grava).
     - **Tela e serviço**: `ServicoVenda.ProcessarEntradaAsync` tenta a etiqueta só sem o código exato (10.2 passo 3),
       antes do "não encontrado" e da pesquisa só por números: com a quantidade digitada, "a etiqueta já contém a
       quantidade"; com o DV errado, "Etiqueta de balança ilegível, bipe de novo" com o bipe de erro
       (`EtiquetaIlegivelException`); o PLU sem produto, "Produto não encontrado: <etiqueta>"; o produto com "Solicita Lote
       PDV" abre a lista dos lotes com a etiqueta pendente (`InclusaoPendente.Etiqueta`). Depois da inclusão do produto
       sem unidade fracionável, o `alerta.cadastro` `unidade_nao_fracionavel_balanca`, uma vez por produto enquanto o
       caixa está aberto (a falha só vai ao log; nunca impede a venda). O pesável (`PedePesoAsync`) pede o peso **antes**
       dos outros diálogos (a quantidade dos complementos, do preço e do lote é o peso): sem a quantidade digitada, o
       diálogo "Peso (kg)" (`DialogoPesoViewModel`; o `Enter` da pesquisa F2 também); com ela (`0,750*código`, o pendente),
       direto. Com `pdv.venda.peso_manual` (`PermissoesPdv.PesoManual`; o Supervisor de caixa, o Encarregado, o Gerente e o
       Administrador) entra sem PIN; sem ela (o Operador de caixa), a liberação de quem tem `pdv.supervisor` e a permissão,
       com o produto e o peso no pedido ("Peso digitado — QUEIJO COALHO KG 0,750 kg"). O peso autorizado segue nos
       diálogos seguintes (`ResultadoEntrada.Peso`, `InclusaoPendente.Peso`). O `F3` e a janela do item que **aumentam** a
       linha pesável seguem a mesma regra (`PesoExigeLiberacaoException` sem a permissão; liberado, a alteração refeita
       com a liberação); diminuir é o cancelamento parcial de sempre. A auditoria `peso_digitado` (o produto, o peso ou a
       quantidade de antes e a nova, quem liberou e o motivo) sai nos dois casos e sobe só com o recurso
       (`CatalogosNuvem.AcoesAuditoriaFase3`). Os rótulos das quatro chaves da balança na Central (aba 7).
     - **Decididos pelo dono em 01/12/2026, (A)** (roadmap §16, D128): o peso pedido antes dos outros diálogos; o `Ctrl+F6`
       recusado na linha da etiqueta tipo Valor; a etiqueta com o multiplicador pendente recusada (o pendente fica, como
       nas outras recusas); o alerta de unidade uma vez por produto por sessão de caixa (o caixa fechado e reaberto sem
       reiniciar o programa avisa de novo); as recusas da etiqueta que não dependem do lote (a zerada, o produto sem
       preço, a quantidade fora da faixa: `Venda.ValidarEtiqueta`) antes da lista dos lotes; o `Ctrl+Enter` da pesquisa F2,
       citado na regra 6, não existe no caixa (a pesquisa inclui com o `Enter`, e o pesável pede o peso), fica para quando
       a pesquisa ganhar o "Incluir com qtd".
     Testes: `BalancaTests` (Core: o leitor com os exemplos da 10.10, o código 4 + valor 5 com o enchimento, o DV e o
     layout 6 + 6; o tipo Valor com 0,398 e 15,90, o arredondamento meio para cima de 0,3925; o tipo Peso com 63,44 e o da
     loja; o produto UN com KG; as recusas; a linha que não muda nem agrupa; o preço base com o F8, o atacado sem mínimo
     e o promocional; o mix, o parcelado, o gelado e o `Ctrl+F6`; o lote vencido; o peso digitado com e sem a liberação,
     o não pesável, o peso inválido e o `F3` que aumenta e o que diminui), `BalancaTelasTests` (a etiqueta por valor com
     a ilegível e o bipe, o multiplicador, o PLU sem produto e a zerada; a por peso pela configuração da loja; o produto
     UN com o alerta uma vez; o código exato com prioridade; o layout 6 + 6; o peso digitado da MARIA com o CARLOS, o Esc,
     os pesos inválidos, o `F3` que aumenta com a liberação e o `0,500*` com a permissão; o KG `nao_usa` e o peso UN; a
     pesquisa F2 que pede o peso; sem o recurso, como o 0.13.0), `ContratosEventosTests` (a fixture
     `venda.finalizada.balanca.payload.json` pelas operações e pelo estado; a do alerta pela fábrica),
     `CatalogoRotulosConfiguracaoTests` (as quatro chaves).
109. **Balança serial no caixa: Toledo P03 como padrão, as variantes por um leitor comum, desligada por padrão** (Fase 3,
     F3-B22; PDV 6.5, 10.7 e os critérios da balança serial da 10.10; D129, decidida pelo dono em 30/11/2026, que
     substitui a D72 só na balança serial; decisão 108). Sem migração (nem Drizzle nem EF: a configuração fica em
     `configuracao_terminal`, chave e valor), sem evento novo (o `venda.finalizada` já levava `origem_entrada = 'balanca'`,
     aceito pela nuvem desde a 1C), sem pacote NuGet novo (o `System.IO.Ports` já era do Hardware) e sem versão nova (vai às
     lojas na R3, 0.14.0). A balança fica **desligada por padrão** (`ModeloBalanca.Nenhuma`, sem chave gravada): o caixa
     segue no peso digitado e na etiqueta, como na decisão 108. A leitura na venda só com o recurso da onda R3 (o mesmo
     portão do peso digitado, `PedePesoAsync`): sem ele, o pesável entra com a quantidade do campo, como o 0.13.0.
     - **Hardware** (`GenesisPDV.Hardware/Balanca/`): `ConfiguracaoBalancaSerial` (o nome evita a `ConfiguracaoBalanca` do
       Core, que é o layout da etiqueta; modelo, protocolo, porta, velocidade 2400–115200, paridade, 7 ou 8 bits, tempo de
       espera 200–5000 ms e peso mínimo 0,001–1 kg, com a `Validar`; sem balança, os campos não importam; o "conforme o
       modelo" da 6.5 é o `ProtocoloDoModelo`) e `ChavesBalanca` (as oito chaves `balanca.*` em JSON, como as da
       impressora; o valor desconhecido ou fora da faixa volta ao padrão, a configuração ilegível nunca derruba o caixa).
       `ProtocolosBalanca`: **um leitor comum com as variações** (D129) — todas pedem com o ENQ (`05h`) e respondem o peso
       em ASCII com o STX antes (**obrigatório na Toledo e na Filizola**, que sempre o mandam; opcional nas outras); muda o
       fim do quadro (o ETX na **Toledo P03**, o padrão, e na **Filizola**; o ETX ou o CR na **Urano** e na **Elgin DP**;
       o ETX, o CR ou o LF no **ENQ genérico**) e o número de dígitos (de 5 a 6, ou a 7 no genérico). O conteúdo: o número
       sem separador com 3 casas implícitas (`01234` = 1,234 kg) ou com a vírgula ou o ponto (um dígito antes, até 3
       casas), a unidade `kg` no fim ignorada, o sinal de menos (negativo) e só uma letra repetida (`I` instável, `N`
       negativo, `S` sobrecarga); qualquer outra coisa é **resposta fora do protocolo** = falha de comunicação (a
       velocidade, a paridade ou o protocolo errados), com até 20 caracteres imprimíveis da resposta na mensagem. A
       `BalancaSerial` (atrás da `IPortaSerialLeitura`, a `IPortaSerial` da impressora com a leitura e o descarte da
       entrada; a do sistema é a `PortaSerialBalancaSistema`, 1 bit de parada, sem controle de fluxo, DTR/RTS ligados)
       descarta a sobra da entrada, manda o ENQ e lê até fechar o quadro ou passar o tempo de espera; a porta abre na
       primeira leitura e fica aberta até o `Dispose` (uma pesagem faz várias leituras); a falha fecha a porta. Porta em
       branco, ausente, ocupada, sem resposta, lixo sem o fim do quadro (64 bytes) e resposta fora do protocolo viram
       `FalhaBalancaException` (a balança que respondeu sem um quadro do protocolo até o tempo de espera é "fora do
       protocolo", não "não respondeu"). A `PesagemBalanca`: **2 leituras estáveis iguais seguidas acima do mínimo** = o
       peso; o igual ou abaixo do mínimo é o prato ainda vazio (a 10.7: "Coloque o produto na balança…" e espera até o
       tempo de espera), a leitura continua e o produto posto a tempo entra sozinho, sem Enter; só no fim do tempo de
       espera (`balanca.timeout_ms`, o mesmo do pedido, com **pelo menos duas leituras**, 100 ms entre elas) ele volta com
       a mensagem do mínimo, e o instável com "Peso instável" (Enter lê de novo); o negativo e a sobrecarga voltam na hora;
       a falha, `SemComunicacao`. A `BalancaSimulada` passou a devolver o negativo como leitura (antes, a
       exceção) e uma sequência de leituras, para os testes; nunca é escolhida na tela (só pela fábrica dos testes).
     - **App**: `BalancaDoTerminal` (a `FabricaBalanca` do DI, que no caixa cria a serial; a pesagem com a configuração
       gravada ou com a da tela; **uma pesagem de cada vez**: a largada pelo `Esc` no meio de uma leitura segura a porta
       até a resposta ou o tempo de espera, e a seguinte espera por ela, em vez de achar a porta ocupada e cair no peso
       digitado à toa; a falha vai ao arquivo de log). O `ServicoHardware` lê e grava a balança junto com a impressora (um
       commit, a auditoria `editar` de `configuracao_terminal` com as chaves `balanca.*` no antes/depois e "balança …" na
       descrição); as chaves entram nas `ChavesExibiveis` (o pacote de suporte e o histórico de uso as mostram; nada
       secreto). Na venda, o pesável sem quantidade (o bipe, o `Enter` da pesquisa F2, o multiplicador vazio) abre
       **"Balança ─ <produto>"** (`DialogoBalancaViewModel`) com a balança configurada; o diálogo já abre lendo, **sem
       prender a entrada do código** (o `Esc` no meio da leitura fecha na hora e o próximo bipe é aceito); o peso estável
       inclui pelo `ServicoVenda.IncluirResolvidoAsync(pesoDaBalanca: true)` (só no pesável, com o recurso e na faixa do
       peso), com `origem_entrada = 'balanca'`, `peso_digitado = false`, **sem a permissão** `pdv.venda.peso_manual` e sem a
       auditoria `peso_digitado`; os diálogos seguintes (complementos, preço, lote) levam o peso, como o digitado (D128,
       1). A falha de comunicação abre o "Peso (kg)" com o motivo no aviso (`DialogoPesoViewModel.Aviso`), com a mesma
       permissão e a auditoria do F3-B21. O `<qtd>*<código>` e o `F3` que aumenta continuam **peso digitado** mesmo com a
       balança (10.10, regra 6). Central › 3 Impressora e gaveta: a parte **Balança do caixa** (modelo, que põe o
       protocolo dele; protocolo; porta, com a lista das portas encontradas; velocidade; paridade; bits; tempo de espera;
       peso mínimo), o **F4 Ler peso** (uma pesagem com a tela, sem gravar; sem modelo, recusa) e o F2 Salvar; com a
       balança "Nenhuma", grava só o padrão. O nome da aba não mudou.
     - **Padrões deste bloco** (pontos que a 6.5, a 10.7 e a 10.10 não fixavam; a D129 decidiu o resto): a sobrecarga
       (`SSSSS`) tratada como o negativo (mensagem e nova leitura); o tempo de espera conta com pelo menos duas leituras;
       a resposta fora do protocolo é falha de comunicação (cai no peso digitado) e não "instável"; a inclusão recusada
       depois do peso lido (a regra do produto) deixa o diálogo aberto com o erro; a sobra da entrada é descartada antes
       de cada pedido; o negativo volta na hora (o prato com tara errada não melhora esperando), enquanto o mínimo espera
       o produto até o tempo de espera; o diálogo decide pela `ResultadoPesagem.TentaDeNovo` (o que não pode ser lido de
       novo vai ao peso digitado). **O quadro cortado nunca vira peso** (a balança no modo de transmissão contínua, ou a
       resposta atrasada que chega no meio da leitura): na Toledo e na Filizola o que fecha antes do STX desta resposta é
       pulado, e em todas o peso sem separador pede pelo menos **5 dígitos** (`ProtocolosBalanca.MinimoDigitosPeso`) e o
       com separador, um dígito antes e até 3 casas; o pedaço (`34`, `,234`) é fora do protocolo, que cai no peso digitado
       com a permissão, e nunca um peso estável errado sem ela. Nas variantes sem o STX obrigatório (Urano, Elgin DP, ENQ
       genérico) o pedaço com o mesmo formato do quadro (`2,345` do fim de `12,345`) não se distingue: o roteiro manual
       manda configurar a balança para responder só ao ENQ (sem a transmissão contínua).
     - **Não coberto na sessão** (D70): a balança de verdade, o cabo, a porta COM do Windows e os parâmetros de cada
       modelo; ficam no roteiro manual numerado `docs/implantacao/roteiro-balanca-serial.md`, para quando a loja tiver
       balança no caixa.
     Testes: `BalancaSerialTests` (os quadros de cada protocolo, o instável, o negativo e a sobrecarga, as respostas fora
     do protocolo, o fim do quadro de cada variante, o pedaço de quadro cortado com o ETX antes do quadro completo e o
     pedaço curto fora do protocolo; a `BalancaSerial` com a porta simulada: o ENQ, a resposta em pedaços, a sobra
     descartada, o quadro cortado do modo contínuo, a porta aberta uma vez e fechada no `Dispose`, sem resposta, a
     Toledo sem o STX (fora do protocolo), ocupada, lixo e a porta em branco; a `PesagemBalanca`: 2 leituras iguais, a
     leitura instável que quebra a sequência, o prato vazio e depois o produto (0,000, 0,000, 0,795, 0,795 = 0,795), o
     instável até o tempo de espera e com o tempo menor que uma leitura, o mínimo igual (só no fim do tempo de espera) e
     acima, o negativo, a sobrecarga e a falha; as chaves: o padrão
     desligado, a ida e volta, o valor fora da faixa; a validação), `BalancaSerialTelasTests` (o peso estável sem
     permissão com a origem `balanca` no evento; o instável com o Enter; o produto posto depois do bipe, que entra sem
     Enter; o mínimo e o negativo com o Esc; a inclusão recusada depois do peso lido, com o diálogo aberto e o Enter que
     pesa de novo; a trava do `pesoDaBalanca` no `ServicoVenda` (o não pesável, a autorização do peso digitado, outra
     origem, fora da faixa e sem o recurso recusados; o caminho certo sem liberação nem auditoria); o `0,750*código`
     que não lê a balança; o peso pela lista dos lotes; o Esc no meio da leitura e o bipe seguinte que espera a porta; a
     falha que cai no peso digitado com o supervisor; sem o recurso, nada é lido; a Central com o F4, o modelo que põe o
     protocolo, a porta obrigatória, a gravação e a auditoria), `ChavesTerminalTests` (as chaves `balanca.*` exibíveis).
110. **Suspender e recuperar a venda, e o limite de vendas em aberto** (Fase 3, F3-B23; PDV 22.3, 29.3, 32.3, 21.2, 28.3;
     D15 = F3-Q27 (A), D98 = F3-Q28 (A), D99 = F3-Q29 (A); os pontos em aberto na D137, decidida pelo dono em 02/12/2026: (A)).
     Sem migração Drizzle (nada muda na nuvem: a suspensa nunca sobe; sobe só a venda encerrada, como antes), sem evento
     novo, sem pacote NuGet novo e sem versão nova (vai às lojas na R3, 0.14.0). **Uma migração EF só local**,
     `VendasSuspensas` (`20261201155124`), sem volta de cursor: a tabela `vendas_suspensas_locais` (`venda_id` PK e FK de
     `vendas`, `suspensa_em`, `suspensa_por_id`), **fora do `Esquema.g.cs`** (o `EsquemaNuvemTests` só compara as tabelas
     dos dois lados). O status `suspensa` já estava no `ck_vendas_status` desde a migração inicial e ninguém o usava.
     - **Core** (`Venda`): `Suspender()` — da venda em andamento ou em pagamento, com item ativo e **sem pagamento
       eletrônico** ativo (cartão ou PIX, aprovado ou pendente: o cliente já pagou fora do caixa); o dinheiro e o vale de
       papel lançados ficam na venda. O preço parcelado confirmado sem o pagamento parcelado volta aos preços do `F8` antes
       (o tipo de antes do parcelado só existe para a venda da tela). `Recuperar(operador, sessão)` — volta a
       `em_andamento` (o operador vai de novo ao `F10`), **passa a ser de quem recupera** (o `OperadorId`) e, de outra
       sessão, da sessão atual — só sem pagamento lançado (o valor está na gaveta da outra sessão). A suspensa não é
       "aberta" (`StatusVenda.Aberta`): nada a altera, e o `Cancelar` já a aceitava.
     - **Data** (`RepositorioVendas`): `SuspenderAsync` grava a venda, a linha local e a auditoria num commit e libera a
       tela (`estado_operacao.venda_atual_id` e o tipo de antes do parcelado vão a nulo); com `pdv.limite_venda_em_aberto`,
       **conta as outras suspensas na mesma transação** e recusa no limite ("Limite de vendas em aberto (N) atingido —
       recupere ou cancele uma (Ctrl+Shift+Espaço)"; 0 = "Suspender venda está desligado nesta loja…"; nulo, o padrão, sem
       limite). A tecla da dica é a de `recuperar_venda` no mapa da loja (F3-B13: o ERP a troca ou a desliga), que só a
       tela conhece: o repositório lança a `LimiteSuspensasException` sem ela e a tela a troca pela mensagem com a tecla
       (`ServicoAtalhos.TeclaRecuperarVenda`; desligada, sem a dica); a do fechamento bloqueado e a do `F11 › 3` também.
       O `SuspenderAsync` grava as auditorias na ordem dada: o preço parcelado confirmado sem o pagamento parcelado que o
       `Venda.Suspender` desfaz leva a `tipo_preco_alterado` ("suspensa sem o pagamento parcelado") antes da
       `venda_suspensa`, no mesmo commit, como toda saída do parcelado (F3-B18). `RecuperarSuspensaAsync` confere no banco que a venda **ainda está suspensa** e que não há outra aberta na
       tela, grava, apaga a linha local e a marca como a venda da tela. O `GravarAsync` aceita regravar a suspensa (a
       recuperação e o cancelamento dela); finalizada e cancelada continuam imutáveis. O encerramento apaga a linha local,
       e a reidratação pela nuvem (o documento de uma venda encerrada) também. `SuspensasAsync`: as suspensas do caixa,
       da mais antiga à mais nova, com o total, os itens, a sessão, quem e quando suspendeu (sem a linha local, a hora da
       última gravação) e se há pagamento. O snapshot da primeira inclusão (`produtos_venda_snapshot`) fica com a suspensa:
       a recuperada sai com os preços de quando foi suspensa (F3-Q29 = (A)), como a venda recuperada depois de uma queda.
     - **App**: `Ctrl+Espaço` (`suspender_venda`) e o **"Suspender (S)"** do `Ctrl+N` com itens (28.3) suspendem pelo
       `ServicoVenda.SuspenderAsync` (auditoria `venda_suspensa`, com o número, o total e os itens); `Ctrl+Shift+Espaço`
       (`recuperar_venda`) abre **"Vendas suspensas"** (`DialogoVendasSuspensasViewModel`): ↑/↓, **Enter recupera**, **Del
       recupera e abre o cancelamento da venda inteira** (o mesmo do `Shift+F4`: motivo e, sem a permissão, o supervisor),
       Esc fecha; a de **mais de 24 h aparece destacada** ("HÁ MAIS DE 24 H", em vermelho), a de outra sessão e a com
       pagamento, marcadas. A de **outra sessão** só volta depois da confirmação (S/N: "Ela passa para a sessão atual");
       o serviço recusa transferir sem ela (`MensagemConfirmarOutraSessao`). A de outra sessão **com pagamento lançado** não
       volta (o Enter avisa, sem a confirmação): o **Del** a cancela direto, sem voltar à tela
       (`ServicoVenda.CancelarSuspensaDeOutraSessaoAsync`; `suspensa → cancelada`, MD 4.x), com o motivo e, sem a
       permissão, o supervisor, como o `Shift+F4` da venda fora da sessão aberta (T13): sem o `venda.cancelada` (a nuvem
       recusaria o documento fora da sessão) e com a auditoria `cancelar`. É o caso da venda da 1B sem sessão (D18)
       suspensa no login pelo 32.3 e da suspensa de uma sessão já fechada que a restauração trouxe de volta. O **F12** mostra as suspensas no topo (o
       filtro por número ou CPF/CNPJ vale para elas): Enter recupera, `Ctrl+Del` cancela como o Del da lista (22.1). A
       recuperação exige o caixa livre, a sessão aberta e fora da conferência mostrada (decisão 89); auditoria
       `venda_recuperada` ("suspensa recuperada", "passada para a sessão de caixa aberta", "por outro operador").
       As duas auditorias são da Fase 3 (`AcoesAuditoriaFase3`): sobem no lote só com o recurso da onda.
     - **Fechamento** (F3-Q28 = (A); 21.2): as suspensas da sessão bloqueiam o fechamento e a troca de turno. O `F11 › 3`
       abre a lista com o motivo ("Há N venda(s) suspensa(s) neste caixa: recupere (e finalize) ou cancele…"), e o
       `PrepararFechamentoAsync` e o commit do fechamento recusam com a mesma mensagem (a venda da tela tem a mensagem de
       sempre; a de outro operador, a da troca de turno, que já dizia "em andamento ou suspensa").
     - **32.3, outro operador**: a venda da queda que o login de **outro operador** encontra (a troca de turno recusada, o
       "Operar no caixa de…") **fica suspensa** no `ServicoVenda.RecuperarAsync`, fora do limite (ela não se perde), com a
       auditoria `venda_suspensa` ("ao entrar outro operador no caixa") e o aviso na tela ("A venda … do operador
       anterior ficou suspensa: Ctrl+Shift+Espaço ou F12 para recuperar"). A que não se suspende (pagamento eletrônico,
       nenhum item) e a suspensão recusada (a trava da desativação, o banco) reabrem na tela como antes.
     - **Saldo estimado** (29.1; SYNC 15.2): as suspensas do caixa seguram a mercadoria no balcão e **saem do estimado**
       na inclusão (o aviso âmbar e, com o bloqueio ligado, a liberação) e na coluna de estoque da pesquisa `F2`, pela
       mesma conta da venda da tela (`Venda.BaixasEstimadas` com o snapshot).
     - **Desativação e restauração**: a tela da desativação avisa as suspensas ("venda suspensa não sobe à nuvem e a
       desativação não espera por ela"; com dinheiro lançado, "confira a gaveta com o gerente"): a confirmação da
       desativação continua esperando só a venda da tela. A confirmação da restauração do backup conta as suspensas dos
       dois bancos (`ConferenciaRestauracao.SuspensasEmUso`/`SuspensasBackup`): as de agora ficam só no
       `antes-restauracao`, e as do backup voltam à lista.
     - **Portão da onda R3** (até o F3-B30): suspender (o `Ctrl+Espaço`, o S do `Ctrl+N`, o 32.3) só com o recurso;
       **recuperar não depende dele** — a suspensa bloqueia o fechamento, então ela sempre volta (a API que volta de
       versão com vendas suspensas): o `Ctrl+Shift+Espaço` fica na barra sem o recurso enquanto houver suspensa, e o F12 a
       mostra sempre. Na barra (até 15 por ordem, decisão 101), o `Ctrl+Espaço` (ordem 30) e o `Ctrl+Shift+Espaço` (31)
       entram com o recurso e, no padrão da nuvem, tiram dela o `Ctrl+Alt+B` e o `Ctrl+Alt+S` (33 e 34), que continuam na
       tecla, no F1 e no `F11 › 7` (bloquear) e no ⇅ da barra (sincronizar); o ERP reordena se a loja quiser.
     - **E2E** (`SuspensaE2ETests`, no quinto caixa do `servidor.ts`): a suspensa finalizada **três dias depois**, com o
       número menor que os já enviados, é aceita pela nuvem (decisão 212 da API: só o número muito acima do último
       conhecido é recusado, o "número plausível" do SEG-B15) e a numeração do caixa na nuvem não volta. Sem a R3
       anunciada (F3-B30), o roteiro suspende pelo repositório e recupera pela tela.
     Testes: `SuspensaoTests` (Core: as transições, a recusa com o eletrônico e sem item, o dinheiro que fica, a outra
     sessão com e sem pagamento, quem recupera), `SuspensaoDadosTests` (Data: o commit, o reinício, o limite na transação
     e o zero, a recuperação recusada com outra venda na tela e com a venda já resolvida, a linha local apagada no
     encerramento, a migração sobre o banco da `FaseTres`/`GeladoParcelado` com a suspensa sem a linha local),
     `SuspensaoTelasTests` (duas vendas em paralelo no mesmo caixa com o preço de quando foi suspensa; o limite e o zero;
     a tecla da dica trocada e desligada no ERP; o S do `Ctrl+N` e o F12; o `Ctrl+Del` do F12; o fechamento bloqueado
     com a lista e o Del; o 32.3 com o CARLOS, mesmo com o limite 0; a outra sessão com a confirmação; a outra sessão com
     pagamento, recusada no Enter e cancelada pelo Del sem evento; sem o recurso; o saldo estimado na inclusão e na
     coluna da pesquisa `F2`, a desativação e a restauração), `GeladaParceladoTelasTests` (a suspensão com o parcelado sem
     o pagamento parcelado, com a auditoria), `BackupLocalTests` (as suspensas contadas em cada banco na conferência da
     restauração), `UsabilidadeTelasTests` (a barra nova), `CatalogoRotulosConfiguracaoTests` (a chave na Central › 7 Parâmetros) e o `SuspensaE2ETests`.

111. **Limite de valor da venda e o painel do item com estoque, lote e foto** (Fase 3, F3-B24; PDV 9.1, 29.1, 29.3, 29.4;
     SYNC 6.12; D15 = F3-Q27 (A), D101 = F3-Q31 (A); os pontos em aberto na D138, decidida pelo dono em 02/12/2026: (A)). Sem
     migração (nem Drizzle nem EF), sem evento novo, sem pacote NuGet novo e sem versão nova (vai às lojas na R3, 0.14.0).
     - **Limite de valor** (`pdv.limite_valor_venda`; `ServicoVenda.LimiteValorVendaAsync`): o total da venda — depois dos
       descontos (inclusive o dos cascos) e dos acréscimos — **acima** do limite pede `pdv.venda.exceder_limite_valor`;
       igual passa, nulo e zero são "sem limite" (PDV 29.3). A conta é do Core (`Venda.AcimaDoLimite`,
       `Venda.ExigeLiberacaoLimiteValor`, `Venda.LiberarLimiteValor`). O `F10` confere antes de abrir o pagamento
       (`ServicoVenda.ConferirLimiteValorAsync`, também na tela de pagamento reaberta, a da venda que voltou de uma queda
       nele): o operador com a permissão segue sem PIN, com a auditoria `limite_valor_liberado` ("concluída pelo operador
       com a permissão", sem a linha da liberação); sem ela, a `LimiteValorExigeLiberacaoException` vira o pedido ao
       supervisor (`VendaViewModel.PedirLiberacaoLimiteValor`; "Venda acima do limite de valor — R$ 12,92 (limite R$
       12,91)"), que, liberado, grava a linha `limite_valor` da venda toda (item e % nulos; `AcaoLiberacao.LimiteValor`,
       agora em `ACOES_LIBERACAO_VENDA` e na conferência dos dois lados, README da API › decisão 238), a auditoria
       `limite_valor_liberado` (o total e o limite no `depois`) e a `liberacao`, num commit; negada, a venda fica na tela
       como estava. A liberação **cobre a venda até o total liberado** (`Venda.LimiteValorLiberadoAte`): o F10 de novo
       com o mesmo total (ou menor) não pede outra vez; um item novo que passa dele pede de novo. Sem coluna: a venda
       relida do banco (a queda, a suspensa recuperada, o `VoltarAoGravado` de qualquer operação recusada) volta liberada
       só com a linha `limite_valor` e **só até o total que o supervisor liberou** — o maior `depois.total` das auditorias
       `limite_valor_liberado` dela com o supervisor (`RepositorioVendas`, lido só com a linha; `Venda.Restaurar`),
       **nunca** até o total gravado agora: o Esc volta aos itens sem limpar a liberação, e o item incluído depois é
       gravado na hora sem passar pelo limite (só o F10 confere), então o total gravado pode passar do liberado. Sem a
       auditoria (a venda reidratada da nuvem) ou com o operador que tinha a permissão (sem a linha), nada fica liberado e
       o F10 confere de novo. O **preço parcelado** (F3-B18), o único caminho que sobe o total na
       tela de pagamento, passa pela mesma conferência com o total do parcelado **antes da maquininha**
       (`AplicarPrecoParceladoAsync` com a liberação; `DialogoParcelasViewModel`): negada, volta à tela de pagamento no
       varejo. A `limite_valor_liberado` é da Fase 3 (`AcoesAuditoriaFase3`): o limite inteiro fica atrás do recurso da onda
       R3 — sem ele, o caixa conclui como o 0.13.0.
     - **Painel do item** (PDV 9.1; `ServicoVenda.PainelItemAsync` e `FotoDoItemAsync`; `VendaViewModel.AtualizarPainelAsync`):
       abaixo da descrição e da quantidade × preço, a **origem do preço** ("Preço: ATACADO a partir de 12", "MIX a partir
       de 6", "PROMOCIONAL", "DIGITADO", "+ GELADA"…; nenhuma no combo, que tem o preço da regra dele), o **lote** com o
       destaque da validade (⚠ A VENCER no prazo de `pdv.aviso_vencimento_dias`, ⛔ VENCIDO) e, com
       `pdv.exibe_estoque_busca` (a mesma chave da coluna da pesquisa `F2`, PDV 29.1) no terminal real, o **estoque
       estimado** ("Estoque est.: 29 UN": o espelho menos as vendas não refletidas, a venda da tela e as suspensas, a mesma
       conta da inclusão) ou, na linha do combo, os **combos montáveis** (o menor ⌊estimado do componente ÷ quantidade dele
       no combo⌋ entre as posições com saldo próprio, pelos componentes escolhidos na venda, já sem os desta venda). A
       consulta não trava a tela (a resposta de uma seleção trocada é descartada; uma falha deixa só a descrição) e a
       limpeza do painel espera a seleção nova, para a foto do mesmo item não piscar a cada atualização da lista.
     - **Foto** (`pdv.exibe_foto_produto`, padrão desligada; D101: ligar na Ice Beer depois da R3, pelo ERP): só do produto
       que tem foto (no combo, a do combo), do campo calculado do pull (`CatalogoLocal.FotoProdutoAsync`, fora do snapshot:
       a foto é sempre a do cadastro atual) pelo `CacheImagens.ObterAsync`; aberta pela memória (o arquivo não fica preso).
       Sem a imagem no cache e sem internet, com o download falhando ou com o arquivo que não abre, o **placeholder**
       "Foto indisponível"; nunca trava a venda. Com a chave desligada ou no produto sem foto, nada (nem o placeholder).
     - **Cache de imagens** (`CacheImagens`): o **descarte LRU de 500 MB** (`LimiteCache`): cada uso de uma imagem do disco
       renova a data dela (pelo relógio do caixa, a mesma do download); passado o limite depois de um download, saem as de
       data mais antiga até 90% dele, **nunca a imagem em uso** na tela (`MarcarEmUso`, que o painel chama) nem a que
       acabou de chegar. A conta do total é feita uma vez e mantida pelos downloads. A imagem do disco é conferida pelo
       sha256 a cada uso: a corrompida é apagada e baixada de novo (sem internet, o placeholder).
     - **Portão da onda R3** (até o F3-B30): o limite e tudo o que é novo no painel (a origem, o lote, o estoque, os combos
       e a foto) só com o recurso; sem ele, o painel do 0.13.0 (descrição e quantidade × preço).
     - Chaves na Central › 7 Parâmetros (`CatalogoRotulosConfiguracao`): o limite de valor e a foto; o padrão da foto em
       `ChavesConfiguracao.PadroesBool` (conferido contra o catálogo do shared).
     Testes: `LimiteValorTests` (Core: a borda — igual passa, um centavo acima pede —, nulo e zero, o total depois do
     acréscimo e do desconto, a linha do supervisor, a cobertura até o total liberado, o operador com a permissão sem a
     linha, o total do parcelado liberado antes, as recusas, diminuir e voltar até o liberado, e a venda relida do banco
     liberada só até o total liberado, nunca até o gravado), `LimiteValorTelasTests` (o F10 igual ao limite e um centavo
     acima, a liberação negada e a concedida, a venda finalizada com a linha `limite_valor` no payload, o item novo
     acima do liberado, a venda relida pela operação recusada, que segue liberada, e a suspensa recuperada com um item
     incluído depois da liberação, que pede de novo, a tela de pagamento reaberta da venda que já estava nele, o
     operador com a permissão, nulo, zero e sem o recurso, e o parcelado que passa do limite antes da maquininha, negado
     e liberado), `PainelItemTelasTests` (o estoque estimado (com as suspensas), a origem do preço e os combos montáveis
     (um mínimo só, e o combo × 2) com a chave ligada e nada com ela desligada, o lote a vencer e o vencido, a foto do
     cache com a chave ligada e nada com ela desligada nem no produto sem foto, sem o recurso nada, e o placeholder da
     foto ausente sem internet, da corrompida e da que não abre, com a venda seguindo), `CacheImagensTests` (o descarte
     LRU que preserva a em uso e a recém-baixada, mesmo acima do limite; a data renovada a cada uso; a corrompida
     baixada de novo e, sem internet, nula e apagada), `CatalogoRotulosConfiguracaoTests`/`CicloOnlineTests` (as chaves)
     e o `ContratosEventosTests` (a `limite_valor` dos dois lados).
112. **Logotipo da loja no cupom** (Fase 3, F3-B25; SYNC 6.12; README da API › decisão 239; os pontos em aberto na D139,
     decidida pelo dono em 02/12/2026: (A)). Migração EF `LogotipoLoja` (sem pacote NuGet novo; vai às lojas na R3, 0.14.0).
     - **Espelho** (`LojaRegistro.LogotipoUrl`/`LogotipoSha256`; `Esquema.g.cs` regenerado): os campos calculados da loja
       no `configuracao`, com a variante `cupom_mono`. Não deu para levar a coluna à `FaseTres` (o plano pedia, mas ela e
       três migrações seguintes já estão commitadas com os Designer delas): a `LogotipoLoja` vai na mesma release, roda
       junto na atualização do 0.13.0 e zera a versão local da loja e o cursor do `configuracao` (o PDV anterior descartou
       a coluna e a linha não ganha versão nova só por ela, como a `FaseDois` fez com as marcas). Na prática, a volta do
       cursor do `configuracao` continua uma só (a da `FaseTres` é a mesma).
     - **Download** (`CacheImagens`, `VarianteImagem`; `IClienteSync.BaixarArquivoAsync` agora com a variante): a
       `cupom_mono` pela rota montada do id (`?variante=cupom_mono`, só se a URL da linha for dessa variante), `Content-Type`
       fixo `image/png`, o sha256 conferido antes de gravar `<sha256>.png` na mesma pasta das fotos. **Antes de liberar
       vendas**: a tela da venda, ao abrir (`ShellViewModel.IrParaVendaAsync` → `ServicoVenda.PrepararLogotipoAsync`),
       confere o logotipo do espelho; no cache (o mesmo sha256), nada vai à rede; mudou ou falta, baixa, esperando no
       máximo 3 s (`EsperaLogotipo`; o download segue em segundo plano). Sem internet, com a API recusando ou passado o
       prazo, a tela abre sem esperar mais: nunca bloqueia. O descarte LRU conta o PNG e **nunca apaga o logotipo**
       marcado (`MarcarLogotipo`).
     - **Cupom** (`LayoutComprovanteVenda`; `CabecalhoDocumento.LogotipoSha256`): o logotipo vem **só do disco**
       (`LogotiposCupom`, pelo `CacheImagens.NoDiscoAsync`), nunca esperando a rede, e sai centralizado acima do nome da
       loja. **O canônico da fila leva só a referência**, como o QR (`GS ( k`, expandido na hora de imprimir): a marca do
       `LogotipoEscPos` (um `GS ( k` de `cn` privado `0xE0`, `fn` `L`, com o sha256 em 64 hexadecimais; 77 bytes com o
       alinhamento) no lugar dos pontos. Assim a `fila_impressao`, que guarda cada cupom para a reimpressão e não tem
       purga (a retenção de 7 dias da MD 4.4.8 não foi implementada), não cresce os ~14–20 KB de raster por cupom (uns 7 MB
       por dia a 500 vendas, ~2,5 GB por ano no `pdv.db` e em cada backup); o cupom continua com ~1–1,5 KB. Na impressora
       real (`ImpressoraDoTerminal` → `ImpressoraEscPos`), o `AdaptadorEscPos` troca a marca pela imagem raster `GS v 0`
       do cache, em blocos de 128 linhas, **na largura do papel da impressora de agora**
       (`ConfiguracaoImpressora.LarguraImpressaoPontos`: a reimpressão depois de trocar o papel sai certa); sem a imagem
       no cache (o logotipo antigo que o descarte LRU apagou depois de uma troca), o cupom sai sem ele. A impressora
       simulada grava o canônico, e a visualização mostra `[imagem]` no lugar da marca. A marca só entra no cupom quando a
       imagem já está no disco e abre; fora do disco (o logotipo mudou durante o dia, ou o download antes da venda
       falhou), o cupom sai sem ela e o download começa para o próximo. Sem logotipo, sem o recurso ou sem a imagem, os
       bytes do cupom são os de antes. Só o comprovante da venda (a reimpressão repete o original, com o logotipo do
       sha256 gravado nele); abertura, fechamento, sangria, reforço, o QR do PIX e os recibos seguem sem ele.
     - **Leitura em memória** (`LogotiposCupom`, singleton): guarda só o resultado definitivo do último sha256 — a imagem
       lida, ou o PNG fora do formato (`FormatException`, que não muda relendo). A falha passageira de leitura
       (`IOException`/`UnauthorizedAccessException`: o antivírus ou o indexador do Windows segurando o arquivo) não fica
       guardada: aquele cupom sai sem o logotipo e o próximo lê de novo.
     - **PNG de 1 bit sem biblioteca** (`ImagemMonocromatica`, no Hardware): lê só o formato da `cupom_mono` — 1 bit por
       ponto, cinza (0 = preto) ou paleta de até 2 cores (a de luminância abaixo da metade é preta), sem entrelaçamento,
       os 5 filtros de linha do PNG, até 576 × 576 pontos, os dados descomprimidos só até o tamanho esperado; qualquer
       outra coisa é `FormatException` (o cupom sai sem o logotipo e o log registra). O CRC não é conferido: a
       integridade é o sha256 do cache. **Larguras**: a variante tem até 576 pontos (80 mm, 48 colunas); no papel de
       58 mm (32 colunas, 384 pontos), na TM-T88 (42/30 colunas, 512/360 pontos), a imagem é reduzida na proporção, cada
       ponto novo preto quando pelo menos metade da área que ele cobre era preta (`Reduzir`), na hora de imprimir.
     - **Portão da onda R3** (até o F3-B30): o download e a impressão só com o recurso; sem ele, o cupom do 0.13.0.
     Testes: `LogotipoCupomTests` (Fiscal: a fixture da API `packages/shared/testes/imagens/logotipo.cupom_mono.png` lida
     ponto a ponto igual aos pontos que o sharp lê dela; os 5 filtros em cinza e em paleta; as recusas — 8 bits,
     entrelaçado, filtro 5, 577 de largura ou de altura, paleta ausente, dados cortados —; a redução a 384 e os blocos
     `GS v 0`; o cupom com só a marca no topo — 77 bytes a mais, nenhum ponto — e, sem ela, com os mesmos bytes de antes;
     o adaptador que troca a marca pela imagem na largura do papel de agora, 80 ou 58 mm, e por nada sem a imagem),
     `LogotipoCupomTelasTests` (o download ao abrir a tela da venda e o cupom com o logotipo sem internet depois do
     primeiro download; o ERP tirando o logotipo com o PNG ainda no cache e já impresso: o cupom de antes; sem internet e
     sem cache, a tela abre e o cupom sai sem ele; sem logotipo na loja, nada a baixar; a impressora de rede no papel de
     58 mm recebendo a imagem de 384 pontos com a fila guardando só a marca; sem o recurso da onda, nem download nem
     logotipo, mesmo no cache), `LogotiposCupomTests` (a falha passageira de leitura não guardada e o próximo cupom
     lendo de novo; o PNG fora do formato guardado), `CacheImagensTests` (a
     `cupom_mono` em PNG, o disco que atende o cupom sem rede, a variante da URL e o tipo da variante conferidos, o LRU
     que preserva o logotipo marcado) e `MigracaoLogotipoLojaTests` (sobre o 0.13.0 e sobre o banco com a `FaseTres`: a
     versão da loja e o cursor do `configuracao` a 0, os outros fluxos e a carga inicial como estavam).
113. **Consulta de preço (`Ctrl+L`), tabela de preços (`Ctrl+P`) e o modo utilitário** (Fase 3, F3-B26; PDV 7.2, 27.1,
     27.2 e os critérios 27.4; D100 = F3-Q30 (A), D101; os pontos em aberto na D140, decidida pelo dono em 02/12/2026: (A)).
     Sem migração (nem Drizzle nem EF), sem evento novo, sem pacote NuGet novo e sem versão nova (vai às lojas na R3,
     0.14.0); o protocolo e os handlers da API não mudaram (a matriz de compatibilidade não roda).
     - **Core** (`Core/Precos/ConsultaPrecos.cs`): `PrecosProduto` (as colunas do cadastro da loja: o varejo, o preço da
       loja, o `preco_promocional` com a vigência, o atacado com a quantidade mínima, as faixas, o mix e as embalagens; a
       promoção do motor entrou no F3-B36, decisão 127) e `RegrasConsultaPreco`: as faixas que valem na loja (`FaixasDaLoja`: os trechos
       de quantidade em que o próprio `MotorPreco.Faixa` escolhe cada faixa, avaliado em cada início, em cada fim e entre
       eles — a da loja prevalece só nas quantidades que ela cobre, e acima do fim dela a geral volta a valer: a geral
       "6+: 4,60" com a da loja "6 a 11: 4,50" sai "6 a 11: 4,50; 12+: 4,60"; entre as que se tocam no limite, a de maior
       início; a de outra loja fica fora. O trecho cortado vira o inteiro seguinte quando a quantidade da venda é sempre
       inteira — o produto que não fraciona, fora da balança e fora do mix do modo "produto", `QuantidadeInteira` — e, fora
       disso (o KG, a soma de um mix), aparece como é: "acima de 11", "1 a menos de 6"), sem faixas e sem as do mix sem `pdv.usa_preco_volume` (a venda não as
       usa), o grupo inativo fora, a embalagem sem preço próprio pelo fator × o varejo da loja (a conta da pesquisa F2), o
       promocional da tabela só vigente e menor que o varejo da loja (o que a venda cobraria), a vigência no fuso da loja
       ("de … a … (vigente)", "ainda não começou", "encerrada") e os textos das colunas (`LinhaTabelaPrecos`), **os mesmos
       na tela e na impressão**. `PermissoesPdv.Vender`.
     - **Data** (`ConsultasPrecoLocal`): a tabela por SQL direto (o catálogo inteiro tem de voltar em menos de 300 ms): os
       produtos vivos, ativos e ativos na loja, fora a matéria-prima e o insumo, por nome, só com as colunas da tabela (a
       categoria, a marca e a localização ficam para a consulta de um produto: cada coluna lida custa nas 50 mil linhas),
       numa passada só, síncrona, fora da thread da interface (`ServicoConsultaPrecos.TabelaAsync`); as faixas, os grupos
       (as faixas de cada mix calculadas uma vez) e as embalagens antes, de uma vez. O texto pela FTS5 da pesquisa F2 (`IndiceBuscaProdutos.FiltroPorTexto`, as mesmas regras do
       `PesquisarAsync`, sem limite); sem o índice pronto, ou com a FTS5 falhando (marca a reconstrução), a mesma regra em
       memória. A categoria com as filhas (o `caminho` materializado, `like '<caminho>/%'`); a marca exata. Com a chave
       `pdv.recusa_produto_com_variacoes` ligada (o padrão), o pai "Com variações" com variação ativa fica fora (o caixa o
       recusa; **confirmado pelo dono em 02/12/2026**, D140 item 12); desligada, ele aparece e vende. As opções dos
       filtros (`CategoriasAsync`, `MarcasAsync`) e os detalhes de um produto (`DetalhesAsync`).
     - **Consulta de preço** (`ServicoConsultaPrecos.ConsultarAsync`, `ConsultaPrecoViewModel`): o código pela mesma
       resolução da venda (o de barras, o interno ou o numérico; com mais de um produto, o primeiro, com o aviso; sem
       nenhum deles, a **etiqueta de balança** da loja pelo PLU — `ServicoVenda.LerEtiquetaAsync`, o layout em vigor e o
       mesmo portão da onda —, com a linha "Etiqueta lida" (o valor ou o peso e o PLU) e a recusa "ilegível" no DV errado); o
       pai "Com variações" com variação ativa aparece com o aviso da recusa da venda (`GuardaVariacoes`, pela chave
       `pdv.recusa_produto_com_variacoes`, D44), como o inativo; o preço
       em destaque é o varejo da loja ou, no código de uma embalagem, o dela inteira; o estoque estimado só com
       `pdv.exibe_estoque_busca` (o mesmo da coluna da pesquisa F2: o espelho menos as vendas não refletidas e as
       suspensas, sem a venda em andamento; `ServicoVenda.ColunasDaPesquisaAsync`); a foto com `pdv.exibe_foto_produto`
       (D101; `ServicoVenda.FotoDoProdutoAsync`, o mesmo cache e o mesmo placeholder do painel do item); o produto inativo
       aparece, com o aviso. O campo esvazia a cada consulta: o próximo bipe consulta o próximo, o Enter vazio ou o Esc
       sai. **Nunca mexe na venda**; o `Ins` (só na venda) fecha a consulta e inclui o código consultado como se digitado
       no campo (o multiplicador pendente vale; os diálogos da inclusão abrem como no bipe).
     - **Tabela de preços** (`TabelaPrecosViewModel`): abre com todos os produtos da loja (a lista é virtualizada); o texto
       aplica no Enter, a categoria e a marca ao escolher; as colunas Código, Descrição, Un., Varejo, Loja, Promo., Atacado
       e "Faixas · Mix · Embalagens". O `Ctrl+P` imprime **só a lista da tela** (a do último filtro aplicado) na impressora
       do caixa, pela fila (`fila_impressao.tipo = tabela_precos`; a falha fica cancelada, fora da nova tentativa do F7, e
       o operador imprime de novo pela tela); acima de 200 produtos o primeiro `Ctrl+P` só avisa e o segundo imprime (o
       Esc desfaz a confirmação). **Layout** (`LayoutTabelaPrecos`, na largura do papel; 48 colunas no 80 mm): o cabeçalho
       (loja, caixa, operador, hora, filtro, quantos produtos) e, por produto, o código e a descrição numa linha e, abaixo,
       recuadas, as colunas preenchidas da tela ("UN Varejo 3,49  Atac 3,19 (12+)  Emb FD 12: 37,90"), quebradas entre elas.
     - **Onde vale** (PDV 27.1: "também no modo utilitário e sem caixa aberto"): na venda (as teclas do mapa de atalhos,
       que agora tem as duas ações na barra e no F1: pela ordem do padrão, 15 e 27, e com a barra cheia o `Ctrl+Espaço` e o
       `Ctrl+Shift+Espaço` saem dela e ficam na tecla, no F1 e no `Ctrl+N` › S; a loja reordena no ERP); na **abertura do caixa** (as mesmas teclas do mapa, ligadas na tela,
       menos a que cair no F2 dela; a consulta abre por cima e o Esc volta ao fundo de troco, sem o `Ins`); e no **modo
       utilitário** (`UtilitarioViewModel`): o usuário com "Usa PDV como utilitário" e sem `pdv.venda.vender` entra numa
       tela própria depois do login, sem abrir caixa nem vender, só com as duas consultas; o Esc sai (volta ao login). As
       demais funções do utilitário da 7.2 (vencidos, gestão de vendas, reimpressão, comandas, pedidos) chegam com os
       blocos delas.
     - **Portão da onda R3** (até o F3-B30): as duas telas e o modo utilitário só com o recurso; sem ele, o `Ctrl+L` e o
       `Ctrl+P` bipam ("Ação indisponível") e o usuário utilitário entra como no 0.13.0.
     Testes: `ConsultaPrecosTests` (Core: a faixa da loja sobre a geral e a de outra loja fora, a geral que volta a valer
     acima do fim da da loja, conferida quantidade a quantidade com o `MotorPreco.Faixa`, inteira e fracionada, sem preço por volume, o
     grupo inativo, a embalagem pelo fator, o atacado e o zero, o promocional e a vigência no fuso, as colunas da linha),
     `ConsultasPrecoLocalTests` (Data: os vendáveis da loja por nome com as colunas, os filtros pelo índice e sem ele com o
     mesmo resultado, a categoria com as filhas, a faixa geral cortada pela da loja, o pai com variações fora da tabela com a
     chave, e os **50 mil produtos** — a tabela inteira e um filtro de texto, a mediana
     de 5 — abaixo do teto de 300 ms da `ColecaoVolumeSintetico`), `ConsultaPrecoTelasTests` (o `Ctrl+L` na venda com o
     atacado, o mix, as faixas, a embalagem lida, o engradado sem preço, o não encontrado e o inativo, a venda igual depois
     e o `Ins` incluindo; a etiqueta de balança e o aviso do pai com variações; o `Ctrl+P` filtrando e imprimindo a lista da tela em até 48 colunas, conferida linha a linha com
     a tela; a confirmação acima de 200; a abertura do caixa e o modo utilitário; sem o recurso, as teclas bipando) e
     `UsabilidadeTelasTests`/`AtalhosTelasTests` (a barra com as duas ações). O desempenho no caixa da loja Treino com o
     catálogo de verdade e a impressão numa térmica de verdade ficam no roteiro manual da R3.
114. **Crachá do supervisor** (Fase 3, F3-B27; PDV 31.3; os pontos em aberto na D141, decidida pelo dono em 02/12/2026: (A)).
     Sem migração (nem Drizzle nem EF), sem evento novo, sem ação de auditoria nova, sem pacote NuGet novo e sem versão nova
     (vai às lojas na R3, 0.14.0); o protocolo e os handlers da API não mudaram (a matriz de compatibilidade não roda).
     - **O crachá** é o Code128 com o prefixo `U` e o código do usuário (`U12`; `usuarios.codigo` vai de 1 a 999.999):
       `Core/Caixa/Cracha.cs` (`TentarLer`, `Conteudo`), o mesmo do `cracha.ts` do shared, conferido pelos vetores
       `packages/shared/testes/sync/cracha.vetores.json` (`CrachaTests`). Aceita o `u` minúsculo (o leitor que "digita"
       com o Caps Lock trocado), os espaços em volta e zeros à esquerda; só dígitos ASCII. **O crachá só identifica**: o PIN
       continua obrigatório, com o mesmo bloqueio de 5 erros em 5 min do login (o erro conta no usuário do crachá, e o
       bloqueio vale pelo login e pelo código também) e as mesmas regras de usuário inativo, loja e permissão.
     - **Login e liberação** (`AutenticadorOffline`, regra 1): o login (sem maiúsculas), depois o código numérico, depois o
       crachá — o login vem antes, então quem já entrava com um login como "u12" continua entrando (o ERP avisa no crachá
       quando um login é igual ao texto dele). O crachá só vale com o **recurso da onda R3** (até o F3-B30; sem ele, "U12"
       segue como um login que não existe, como no 0.13.0). Vale em todo campo de usuário que passa pelo autenticador: o
       login, a liberação do supervisor (`PedidoLiberacaoView`), o desbloqueio da tela pelo supervisor, a Central (a
       entrada e o "Liberar"), a liberação da aba Impressora e gaveta e a do Restaurar backup; o operador simulado da
       demonstração também o aceita.
     - **O foco no PIN** (`Comportamentos/CampoCracha.cs`, `c:CampoCracha.Pin="{Binding #CampoSenha}"` nos sete campos
       de usuário): o leitor manda `U12` e o Enter; com o texto na forma do crachá e o PIN vazio, o Enter leva o foco ao PIN
       em vez de tentar entrar sem ele (sem o "Usuário ou senha inválidos" e sem o `login_negado`); com o PIN já digitado,
       ou outro texto, o Enter segue como antes. É uma `KeyBinding` de Enter no próprio campo com o `CanExecute` falso fora
       disso: no Avalonia 12 as `KeyBindings` da tela rodam antes do túnel chegar ao campo, e as do campo focado vêm antes
       das da tela. Não depende do recurso (é só o foco). Os rótulos dizem "login, código ou crachá".
     - **Recusado na venda** (`ServicoVenda.ProcessarEntradaAsync`): o crachá lido no campo de código (que, por ter letra,
       abriria a pesquisa F2 com ele) dá "Crachá não vende: passe o crachá no login ou na liberação do supervisor.", com o
       bipe da mensagem de erro, sem item e sem pesquisa; sem o recurso da onda, abre a pesquisa como no 0.13.0.
     - **Code128 na térmica** (`ConstrutorEscPos.Code128`, reusado pelo F3-B49 no vale): o comando nativo `GS k 73`
       (conjunto B: `{B` antes dos dados, o `{` dos dados dobrado; a impressora calcula o dígito de controle), com `GS h 80`
       (10 mm), `GS w 2` (módulo de 0,25 mm, cabe no 58 mm até o `U999999`), `GS H 2` (o texto embaixo) e `GS f 0`, iguais
       na Epson e na Bematech em modo ESC/POS; só ASCII imprimível, até 253 bytes. O `AdaptadorEscPos` passa o `GS k m n
       d1…dn` inteiro (o `n` abaixo de 0x20 não pode cair no descarte de controle solto) e o `RenderizadorEscPos` o mostra
       como `[Code128 U12]`.
     - **Imprimir crachá pela Central** (`LayoutCracha`; Central › 3 Impressora e gaveta, **F10 Imprimir meu crachá**): o
       crachá de quem está na Central (a loja, o nome, o código, o Code128 e o lembrete do PIN), direto na impressora da
       tela, como o teste (fora da fila e da reimpressão; sem auditoria, como o crachá A4 do ERP). Só com a aba editável
       (a mesma regra do F5) e com o recurso da onda; sem ele, a mensagem diz que o crachá vale depois da atualização da
       nuvem. Cada um imprime o próprio crachá (é preciso o PIN dele para entrar na Central); o de outro usuário sai pelo
       ERP (Usuários › "Imprimir crachá", README do ERP › decisão 95).
     Testes: `CrachaTests` (Core, os vetores), `LoginOfflineTests` (o crachá só com o recurso, o login igual vem antes, o
     código inexistente sem contar erro de ninguém, o PIN errado que conta no bloqueio do dono do crachá; a liberação
     pelo crachá, o inativo, o próprio operador e o bloqueio de 5
     erros que vale pelo login e pelo código), `CrachaTelasTests` (o `U1` + Enter leva ao PIN sem o `login_negado` e entra;
     o crachá recusado na venda e, sem o recurso, a pesquisa como antes; o supervisor libera o desconto passando o crachá e
     digitando o PIN; com o PIN já digitado o Enter entra; o F10 da Central imprime o crachá do CARLOS e, sem o recurso
     da onda, recusa com a `MensagemCrachaIndisponivel` sem imprimir) e
     `Code128EscPosTests` (os bytes do `GS k`, as recusas, o adaptador nos quatro modelos e o layout). A velocidade do
     leitor real (o "teclado" do leitor com o Enter no fim) e a leitura do Code128 impresso numa térmica e no A4 ficam no
     roteiro manual da R3.
115. **Vendedor no caixa** (Fase 3, F3-B28; PDV 15; D28/D81 = a loja não usa vendedor: tudo pronto e desligado; os pontos
     em aberto na D142, decidida pelo dono em 02/12/2026: (A); README da API › decisão 241). Sem migração (nem Drizzle nem EF:
     `vendas.vendedor_id` e o espelho `usuarios.vendedor` já existiam), sem evento novo, sem ação de auditoria nova (trocar
     o vendedor não grava auditoria: não muda valores), sem pacote NuGet novo e sem versão nova (vai às lojas na R3,
     0.14.0). Tudo atrás do **recurso da onda R3**: sem ele, o `F7` bipa, as chaves valem desligadas e a venda sobe com o
     vendedor nulo, como o 0.13.0 (sem vendedor, a nuvem não calcula comissão; com ele, calcula em qualquer versão do
     evento, também na v1 que o caixa grava se a API deixou de anunciar a v2 antes do F10: README da API › decisão 241).
     - **Core** (`Core/Vendas/Vendedor.cs`): `ConfiguracaoVendedor` (as três chaves: `ExigeAntesDoPrimeiroItem`,
       `PedeNaFinalizacao`, `Obrigatorio`, `Rotulo` "Vendedor"/"Atendente"), `RegrasVendedor` (a lista do F7 com a busca
       — vazia, todos por nome; o código exato primeiro; o nome com todas as palavras, sem acento —, até 50; e o padrão da
       venda nova: o escolhido antes do primeiro item, senão o operador quando ele é vendedor da loja), `VendedorLocal` e
       `VendedorObrigatorioException`; `Venda.DefinirVendedor` (na venda aberta, também na tela de pagamento; nulo tira;
       não muda valores) e o `vendedorId` do `Venda.Iniciar`.
     - **Data**: `ConsultasVendaLocal.VendedoresAsync` (o espelho `usuarios` ativos, não excluídos, com "É vendedor" e a
       loja do terminal em `usuarios_lojas`; o Master vale em todas, como no login) e `NomeUsuarioAsync`; as chaves
       `pdv.forca_escolha_vendedor`, `pdv.solicita_vendedor_finalizacao` e `pdv.atendente_ao_inves_vendedor` (padrão
       desligadas) em `ChavesConfiguracao` e na Central › 7.
     - **Sync**: o `vendedor_id` da venda vai também em cada item (o caixa não tem vendedor por item; ele é da comanda) e
       na forma B do `venda.cancelada`.
     - **App** (`ServicoVenda` › vendedor; `DialogosVendedor.cs`): o `F7` (com o recurso **e** com ao menos um vendedor na
       loja; sem nenhum, fora da barra e no F1 em "Desligadas na loja", para não tirar outra ação da barra numa loja que
       não usa vendedor) abre a lista (busca por código ou nome, ↑↓, Enter usa, `Ctrl+Del` tira, Esc volta); com o caixa
       livre, a escolha vale para a próxima venda (guardada com o login de quem escolheu; o `Ctrl+N` e a venda que começa a
       esquecem). **"Força escolha"**: o código lido (e o `F2`) espera a escolha antes do primeiro item, que entra logo
       depois dela; o Esc descarta o item; o operador vendedor vem marcado na lista; o vendedor não sai da venda (sem o
       `Ctrl+Del`); a guarda no `ServicoVenda` recusa a venda nova sem ele por qualquer outro caminho. **"Solicita na
       finalização"** (e a "Força escolha" na venda que chegou ao F10 sem vendedor): o `F10` pede o vendedor antes do
       pagamento; o Esc segue sem ele, salvo com a "Força escolha". **"Atendente ao invés de vendedor"**: o título da
       lista, o cabeçalho da venda ("ATENDENTE: JOÃO") e o cupom. Sem as chaves, a venda começa com o operador quando ele
       é vendedor. O cabeçalho mostra o vendedor; o cupom ganha a linha "Vendedor: JOÃO" depois do caixa e do operador
       (`CabecalhoDocumento.NomeVendedor`/`RotuloVendedor`; sem vendedor, o cupom sai igual ao de antes, e a reimpressão
       usa o nome do espelho).
     Testes: `VendedorTests` (Core: as três chaves, a busca, o padrão, o `DefinirVendedor` e a venda encerrada) e
     `VendedorTelasTests` (a "Força escolha" que abre a lista no primeiro item só com o vendedor da loja, inclui o item
     depois do Enter, não deixa tirar, sobe o `vendedor_id` na venda e nos itens e imprime "Vendedor: JOÃO"; o Esc que
     descarta o item e o F7 com o caixa livre para a próxima venda; o "Solicita na finalização" com o Esc que segue sem e o
     "Atendente" no F10 e no cupom; o operador vendedor como padrão, a troca pela busca do código, o `Ctrl+Del`, o F7 na
     barra só com vendedor na loja e, sem o recurso, o F7 que bipa e a venda sem vendedor; da revisão: o `F2` com a "Força
     escolha" que espera o vendedor e abre a pesquisa depois dele, o `Ctrl+N` e outro login que esquecem o escolhido com o
     caixa livre, o `F10` com a "Força escolha" na venda sem vendedor em que o Esc volta aos itens sem abrir o pagamento, e
     a "Força escolha" sem vendedor na loja, em que o item não entra e o caixa aponta o ERP); `AtalhosTelasTests` e
     `PrecoManualTelasTests` ajustados (o F7 da demonstração, sem vendedor, fica desligado na loja) e
     `UsabilidadeTelasTests` com o `Ctrl+T` Troca no lugar do F7 como a ação que esta versão ainda não tem (da revisão). A escolha com o leitor de crachá e a impressão do cupom numa térmica real ficam no roteiro manual da R3.
116. **Gestão de vendas (F12) com o status da nuvem** (Fase 3, F3-B29; SYNC 16.3; MD 3.11.9; os pontos em aberto na D143,
     decidida pelo dono em 02/12/2026: (A)). Sem migração (nem Drizzle nem EF: o espelho `vendas_status_pdv` existe desde a
     `FaseTres` e desce no fluxo `operacao` desde o F3-B7), sem evento novo, sem ação de auditoria nova, sem pacote NuGet
     novo, sem mudança no protocolo nem nos handlers da API (a matriz de compatibilidade não roda) e sem versão nova (vai às
     lojas na R3, 0.14.0, a `VERSAO_PDV_LE_STATUS_VENDA` do ERP). **Não fica atrás do recurso da onda R3**: é só leitura de
     uma tabela que a própria nuvem enche, não sobe nada e só tira opções (cancelar, reimprimir) de uma venda que a nuvem
     já cancelou ou devolveu; amarrá-la ao anúncio da v2 deixaria o cliente receber o dinheiro duas vezes enquanto a API
     não anunciasse a onda.
     - **Core** (`Core/Vendas/CancelamentoVenda.cs`): `StatusNuvemVenda` (a cópia de `status`, `devolucao`, `cancelada_em`
       e `cancelamento_origem`; o `status_fiscal` fica para a 3F): `Selo` ("CANCELADA NO ERP"; "CANCELADA FORA DO CAIXA"
       quando a origem não é o ERP; "DEVOLUÇÃO NO ERP" na total e "DEVOLUÇÃO PARCIAL NO ERP"; nulo quando a linha não muda
       nada para o caixa) e `MotivoRecusaCancelamento` (a cancelada fora do caixa e a devolvida, parcial ou total, não se
       cancelam mais no caixa: o cliente receberia duas vezes).
     - **Data**: `VendaDaSessao.Nuvem` (o `left join` da projeção na página do F12 e da aba Vendas da Central, pelo id, só
       as linhas com cancelamento ou devolução), `CanceladaEmAlgumLugar`, `Ativa` e `SeloNuvem`. **O que a projeção
       acrescenta prevalece, o cancelamento local nunca volta atrás**: a linha que ainda diz `finalizada` de uma venda que
       o caixa já cancelou (o `venda.cancelada` ainda não chegou à nuvem quando ela gravou a linha por outra mudança) não
       desfaz o cancelamento. O filtro "Pagas" da Central tira a cancelada no ERP e o "Canceladas" a inclui (subconsulta
       correlacionada pela chave primária da projeção, sem varrer nada: o teste das 120 mil vendas mede também as pagas com
       a soma); a soma das pagas segue o filtro. `ConsultasVendaLocal.StatusNuvemAsync` (também num contexto aberto) e a
       **reconferência dentro da transação** do `RepositorioCaixa.CancelarVendaFinalizadaAsync` (o pull pode trazer a linha
       entre o preparo e o commit). O caixa **nunca** regrava a própria `vendas` com a projeção.
     - **App**: o F12 (`LinhaVendaSessaoViewModel.Situacao`, `Ativa`, `RecusaNuvem`, `Cancelavel`) mostra o selo, o
       `Ctrl+Del` recusa com a mensagem da nuvem antes da regra geral, o `F11 › 5` "Cancelar última venda" pula a cancelada
       e a devolvida no ERP (como já pulava a cancelada aqui) e o `F11 › 4` pula também a cancelada no ERP; sem nenhuma
       que atenda, os dois escolhem a encerrada mais nova (a recusa dela aparece), **nunca a suspensa do topo** (F3-B23: o
       `Ctrl+Del` a recuperaria para a tela), e, sem venda encerrada, param em "Nenhuma venda encerrada nesta sessão."
       (`DialogoGestaoVendasViewModel.SelecionarUltimaEncerrada`); o detalhe (Enter) leva o selo
       no título e as linhas "Cancelada no ERP em dd/MM HH:mm." e "A devolução ao cliente foi feita lá: nada sai desta
       gaveta." (ou "Devolução total/parcial registrada no ERP."); a aba Vendas da Central mostra o mesmo selo
       (`TemSelo`), recusa o `Ctrl+Del` e o `Ctrl+R` da cancelada no ERP e mostra as mesmas linhas no detalhe. O
       `ServicoVenda.PrepararCancelamentoAsync` recusa a venda cancelada ou devolvida fora do caixa e o `ReimprimirAsync`
       recusa a cancelada no ERP (o comprovante não vale mais; a devolvida se reimprime). O fechamento do caixa não muda: a
       devolução do cancelamento pelo ERP sai do cofre, não da gaveta (D112, F3-B11).
     Testes: `StatusNuvemVendaTests` (Core: o selo e a recusa por status, devolução e origem; a linha só do status fiscal),
     `ConsultasHistoricoLocalTests` (o selo e a projeção nas listas, os filtros e a soma das pagas, o cancelamento local que
     a linha velha não desfaz, a linha só fiscal que não muda nada; as pagas com a projeção no volume de 120 mil vendas, sem
     varredura), `CancelamentoFinalizadaDadosTests` (a recusa dentro da transação para a cancelada no ERP, a cancelada
     fora do caixa e a devolução parcial e total, sem gravar nada; a linha só fiscal que não impede) e
     `StatusNuvemVendasTelasTests` (o F12 com os selos, o `Ctrl+Del` e o `Ctrl+R` recusados, o detalhe, o `F11 › 5` que
     abre a única cancelável e o serviço que recusa sem a tela, sem regravar a venda nem pôr nada no outbox; o `F11 › 4` e
     o `F11 › 5` com uma suspensa no topo, que nunca a escolhem, pulam a cancelada no ERP e param na recusa sem venda
     encerrada; o `ReimprimirAsync` chamado direto, com a liberação, que recusa a cancelada no ERP; a aba Vendas
     da Central com os selos, as recusas e o filtro Pagas/Canceladas). Fora deste bloco: a consulta à API antes de
     cancelar ou trocar venda antiga com o caixa online (SYNC 16.3, "operações destrutivas … consultam a API"; sem
     endpoint ainda, entra com a troca, F3-B43/B47), o `vendas_cancelamento_pendente` no heartbeat (a nuvem já o lê) e o
     `status_fiscal` da projeção (3F).

117. **Versão 0.14.0: a release R3 da Fase 3, o balcão** (02/12/2026, F3-B30, fechamento do PR-21; SYNC 17.2, 17.5;
     README da API › decisão 242; README do ERP › decisão 97; os pontos em aberto na D144, decidida pelo dono em 02/12/2026: (A)). A `<Version>` do `Directory.Build.props` passa de 0.13.0 para **0.14.0** (e os exemplos do `GenesisPDV.iss` e
     do `gerar-instalador.ps1`): é a `VERSAO_PDV_R3` e a `VERSAO_PDV_LE_STATUS_VENDA` do shared, com que o ERP compara a
     versão de cada caixa (as três andam juntas). Sobe o número do meio, como nas decisões 79 e 84.
     - **O que vai às lojas:** as decisões 96 a 116 (o portão da onda, os atalhos, os complementos, o preço digitado e o
       `Ctrl+F6`, o F8, a gelada e o parcelado, o lote, a etiqueta e o peso digitado, a balança serial desligada, as
       suspensas, o limite de valor e o painel do item, o logotipo no cupom, a consulta e a tabela de preços, o crachá, o
       vendedor e o status da nuvem no F12). As notas curtas para o operador e o dono estão em
       `docs/implantacao/notas-versao-pdv-0.14.0.md`, e o roteiro manual (testes no Windows, instalação, a venda do
       balcão, o logotipo, o crachá, o desempenho de referência) em `docs/implantacao/roteiro-release-r3.md`.
     - **O anúncio:** a API desta release anuncia `venda.finalizada: [1, 2]` (README da API › decisão 242). O 0.14.0 abre
       as telas da onda e grava a v2 depois do primeiro handshake com ela; antes dele (o caixa atualizado que abre sem
       internet) ou diante de uma API antiga, vende como o 0.13.0 (decisão 96). O caixa atualizado por cima faz o
       handshake na abertura do programa; o **terminal recém-ativado** só o faz na abertura seguinte (a carga inicial e
       o login não passam pelo `/sync/estado`), então o roteiro manda fechar e abrir o programa uma vez depois de ativar
       um caixa novo (D144, item 3). O 0.13.0 instalado continua gravando a v1, que a nuvem aplica como antes.
     - **A atualização do banco local do 0.13.0:** as migrações EF da release rodam juntas na primeira abertura
       (`FaseTres`, `ComplementosVenda`, `GeladoParcelado`, `VendasSuspensas`, `LogotipoLoja`; o backup antes da migração
       continua, PDV 32.5) e os cursores do `catalogo`, do `pessoas`, do `operacao` e do `configuracao` voltam a 0 **uma
       vez** (decisão 99 e a `LogotipoLoja`, decisão 112): a primeira sincronização demora um pouco mais.
     - **Ensaio na sessão** (`GenesisPDV.E2E.Tests`, contra o `servidor.ts` desta árvore): o `ReleaseR3E2ETests` ativa um
       sexto caixa, faz o handshake da abertura, escolhe o vendedor (F7 com o caixa livre), passa a lata gelada (`Alt+G`)
       no atacado (F8), a porção com o molho (o diálogo dos complementos), o iogurte com o lote da lista, o queijo com o
       peso digitado e a etiqueta por valor do mesmo queijo, paga, e confere a v2 confirmada no outbox, o detalhe do ERP
       (atacado, vendedor, lote, peso digitado, etiqueta, os valores de cada item), a baixa do molho vinculado e as
       auditorias `tipo_preco_alterado` e `peso_digitado` na nuvem. O `SuspensaE2ETests` passa a suspender pelo
       `Ctrl+Espaço` da tela (até o F3-B29 suspendia pelo repositório) e confere `venda_suspensa`/`venda_recuperada` na
       nuvem. Os auxiliares `RoteiroE2E.EsperarOndaR3Async` (o handshake da abertura) e `EnviarAuditoriaAsync` (o lote
       de auditoria já, como na desativação, em vez dos 5 min). O PDV instalado diante da API nova é a matriz
       `apps/api/test/e2e-pdv/compatibilidade.sh pdv-v0.13.0` (o 0.13.0 é o mais antigo em uso: um só caixa ativo).
     - **Instalador:** pelo caminho atual (decisões 93 e 94: o Inno Setup no Wine, job `pdv-instalador` do
       `scripts/verificar-local.sh`, e o release `pdv-v0.14.0` criado pelo dono no site com a pasta do
       `preparar-release-manual.sh 0.14.0`); o Velopack fica para o PR-22 (na
       versão seguinte à 0.14.1, que saiu só com correções, decisão 125). **Ordem:** a API do PR-21 em produção
       (o vigia, D119) antes de o dono criar o release (D120). Rodada na sessão em 02/12/2026: o instalador do 0.14.0
       gerado no Wine e conferido pelo `testar-instalador.sh` (a atualização por cima do 0.13.0 publicado, o exe 0.14.0
       com o mesmo .NET embutido, o `pdv.db` mantido na reinstalação); o `preparar-release-manual.sh 0.14.0` recusou o
       instalador gerado com a árvore suja, como deve (a pasta do release sai depois do merge, com a árvore limpa).
     - **A `ApiFalsa` dos testes** continua anunciando só a v1 por padrão: os testes que precisam da onda a anunciam no
       `estado_conexao` (`ComplementosTelasTests.AnunciarV2Async` e os das telas da onda), e o comportamento do 0.13.0 sem
       o anúncio continua coberto.

118. **Dinheiro digitado com ponto: "1.500" é recusado** (24/12/2026, PDV 0.14.1, correções da caça a defeitos; PDV
     32.8; D199, padrão pela recomendação). Num campo de dinheiro, um ponto seguido de exatamente três dígitos, sem
     vírgula, tem duas leituras (R$ 1,50 ou R$ 1.500,00), e o caixa lia a primeira calado: o fundo, a sangria ou o valor
     recebido entrava mil vezes menor. O `NumeroBr.TentarLerDinheiro` recusa e diz como digitar ("para R$ 1.500,00,
     digite 1500 ou 1.500,00"). Vale no fundo de abertura e na contagem do fechamento, na sangria e no reforço, no valor
     do pagamento, no preço digitado, no desconto e no acréscimo em R$ e no filtro de valor das vendas. `12.50`, `12.5`,
     `1500` e `1.500,00` continuam valendo; peso, quantidade e percentual não mudam ("1.500" kg é um quilo e meio).
     Testes: `ArredondamentoTests` e `CorrecoesCacaTelasTests` (fundo e pagamento).
119. **Troco máximo com confirmação, e o código de barras no campo do valor** (24/12/2026, PDV 0.14.1; PDV 16.4; D275,
     padrão pela recomendação). A `pdv.troco_maximo` existia no ERP e o caixa não a lia: um EAN bipado no campo do valor,
     com o Enter do leitor, fechava a venda com troco de trilhões. Agora o troco acima da chave (padrão R$ 500,00; a da
     loja vale antes da empresa) abre "Troco de R$ X. Confirma?", e só a tecla `S` (ou o botão) confirma: o Enter não,
     porque o leitor manda Enter (32.8). Esc ou N voltam ao valor. Acima de R$ 99.999,99 de troco (`Venda.TrocoTeto`) o
     Core recusa sempre, sem confirmação possível, com a mensagem do código de barras. No ERP, a chave perde o selo "sem efeito
     ainda" e ganha "Tem efeito a partir do PDV 0.14.1" (`VERSAO_PDV_DA_CHAVE`). Testes: `VendaRealTests`,
     `CorrecoesCacaTelasTests` e, no ERP, `configuracoes.spec.ts` e `ParametrosPdv.test.tsx`.
120. **A venda já paga finaliza com F10 ou Enter** (24/12/2026, PDV 0.14.1; PDV 16.1, 32.3; D276, padrão pela
     recomendação). O pagamento e a finalização são duas gravações (o pagamento aprovado não pode se perder): a queda, ou
     a falha do banco, entre as duas deixava a venda com o total pago e sem saída, porque o F10 pedia mais um pagamento e
     a tela recusava ("não há saldo"). `Venda.Quitada` marca esse estado; o F10 na venda e o Enter ou o F10 na tela de
     pagamento finalizam sem cobrar de novo, a venda recuperada avisa "ela já está paga. F10 finaliza." e, quando a
     finalização é recusada por uma regra, a tela de pagamento abre com o motivo. Não finaliza sozinha na abertura: quem
     confirma é o operador, com o cliente na frente. Teste: `CorrecoesCacaTelasTests` (a queda simulada no banco).
121. **O casco cobrado não sai pelo F4** (24/12/2026, PDV 0.14.1; PDV 10.12, 13.1; D277, padrão pela recomendação).
     Cancelar só a linha "(casco)" tirava a cobrança e a venda subia sem casco cobrado e sem vazio devolvido. O Core
     recusa o cancelamento (inteiro ou em parte) da linha do casco, e a tela recusa antes de pedir o PIN: "Item de casco:
     informe os cascos trazidos no item do produto cheio (F3 nele e Enter pergunta de novo)." Pelo "Remover item" da janela
     do item, a recusa aparece na própria janela. Cancelar o item cheio continua levando o casco junto. Testes: `VasilhameTests` e `CorrecoesCacaTelasTests`.
122. **A retenção do backup conta semanas do calendário** (24/12/2026, PDV 0.14.1; PDV 32.5; D278, padrão pela
     recomendação). As semanas eram contadas a partir de "agora": como a retenção roda a cada backup, o semanal de ontem
     mudava de semana hoje e era apagado, e no uso real não sobrava nada com mais de 8 dias. Agora a semana é a do
     calendário (segunda a domingo, UTC): fica o mais novo de cada uma das 4 semanas anteriores, além de todos os dos
     últimos 7 dias. O `antes-restauracao` continua fora da retenção. Teste: `BackupLocalTests` (60 dias seguidos).
123. **O ciclo de sincronização e o do backup não morrem na primeira falha** (24/12/2026, PDV 0.14.1; SYNC 18.3; PDV
     32.5). Uma exceção inesperada (o banco local ocupado, uma página do pull que não grava) encerrava o laço até reabrir
     o programa: o caixa vendia e nada subia, sem aviso. Agora cada passo (handshake, envio, heartbeat, cadastros,
     consulta dos recusados) roda isolado: a falha vai para o log e para a situação da tela ("o caixa tenta de novo
     sozinho"), só aquele passo espera o backoff e os outros seguem. O aviso fica até o passo voltar a funcionar: a venda que
     sobe no meio não o apaga. No pull, o fluxo que não grava não segura os
     seguintes; no envio, o lote de auditoria que falha não segura as vendas (menos na desativação, que só confirma com
     tudo enviado). O laço só para sem terminal, na demonstração e no terminal revogado. O `ServicoBackup` segue a mesma
     regra. Nada muda no protocolo. Testes: `CicloOnlineTests` e `CorrecoesCacaTelasTests`.
124. **A liberação da forma vem antes da maquininha** (24/12/2026, PDV 0.14.1; PDV 16.2, 16.5; D279, padrão pela
     recomendação). O cartão com "Exige supervisor" pedia o PIN depois de aprovado: negado, o cliente estava cobrado e a
     venda sem o pagamento. Agora o caixa pede as parcelas (com a confirmação do preço parcelado), depois a liberação e só
     então a maquininha: o supervisor vê e autoriza o valor que será cobrado, e o pagamento sai com ele, sem pedir de novo.
     Negada, o parcelado sai, os preços voltam e o caixa volta à tela de pagamento. A forma que exige cliente é recusada
     antes da maquininha pelo mesmo motivo. O PIX manual não muda: a liberação dele é a conferência do comprovante, depois
     de o cliente pagar (16.7). Testes: `CorrecoesCacaTelasTests` e `GeladaParceladoTelasTests`.
125. **Versão 0.14.1: só correções** (24/12/2026). Sem protocolo novo, sem migração da nuvem nem do banco local, sem
     pacote NuGet novo; o 0.13.0 e o 0.14.0 instalados continuam valendo, e a API pode ir antes ou depois. As notas estão
     em `docs/implantacao/notas-versao-pdv-0.14.1.md`. A passagem para o Velopack (PR-22, F3-B33), que o plano chamava de
     0.14.1, fica com o número seguinte, ainda sem mudança de venda. Vão junto quatro acertos sem escolha de
     comportamento:
     - a ação já liberada que bate em outra regra liberável (o peso digitado e, em seguida, o estoque bloqueado) abre o
       segundo pedido, em vez de só recusar (`VendaViewModel.PedirLiberacaoDaRecusa`, um lugar só para as quatro recusas);
     - a quantidade fixada (`5*` ou F3) acaba com a venda, finalizada ou cancelada, e o Esc da pesquisa desfaz a que veio
       no código não achado (`3*99999`);
     - as telas de venda, de login e de desativação que saem param o relógio e soltam o ciclo online (antes, cada login
       deixava mais uma tela trabalhando até fechar o programa); a venda atrás da tela bloqueada continua;
     - o backup periódico volta a ser devido quando o último tem data no futuro (o relógio do computador acertado para
       trás).

126. **Motor de promoções** (Fase 3, F3-B35; PDV 11.4; MD 3.6.11; D78, D79, D80; escolhas na D167, padrão até a
     confirmação do dono; `Core/Precos/MotorPromocao.cs` e `Promocao.cs`). Puro, sem banco e sem relógio: recebe as linhas
     com o preço já resolvido, as promoções e o contexto (hora corrigida, fuso, loja e a forma que paga a venda inteira) e
     devolve o desconto e a promoção de cada linha, e o total de cada promoção (o cupom). Quem carrega
     o espelho, confere `pdv.promocoes` e grava `desconto_promocao`/`promocao_id` é a venda (F3-B36, decisão 127).
     - **Regra lida do espelho** (`RegraPromocao.Ler`): o formato que o ERP grava (README da API › decisão 262). O combo
       (D78), um tipo futuro ou um parâmetro fora do formato dão nulo, e a promoção é ignorada: a venda não trava nem ganha um
       desconto adivinhado.
     - **Quando vale** (`Promocao.ValeEm`): início e fim inclusive, como o promocional do produto; dia e horário no fuso da
       loja. A faixa do dia acaba **ao chegar** no fim (às 19:00 o happy hour das 17:00 às 19:00 já acabou) e, com o fim menor
       que o início, atravessa a meia-noite: a madrugada pertence ao dia em que a faixa começou.
     - **Quem recebe** (`LinhaPromocao.De`): não entram o cancelado, o componente de combo, o casco, o item de orçamento e o
       preço manual, nem o produto dos tipos do `TIPOS_PRODUTO_SEM_PROMOCAO` do shared (combo, vasilhame e matéria-prima): o
       casco vendido avulso, bipado, só se reconhece pelo tipo, por isso o `De` o exige de quem chama. O atacado, o mix, o
       fardo, o parcelado e a etiqueta de balança entram. A categoria inclui as
       subcategorias, pelo `categorias.caminho` (`CategoriasDosCaminhos`). Quem carregar os itens deixa de fora só a linha de
       `promocoes_itens` excluída, nunca a do produto ou da categoria excluídos: sem itens, a de forma de pagamento valeria
       para a venda inteira.
     - **Uma promoção por linha, a de maior desconto** (D79). % no item, preço fixo e forma de pagamento se decidem linha a
       linha, comparando em centavos; no empate, a maior prioridade e depois o menor id (a mais antiga). O "leve N pague M"
       junta linhas: as unidades vão do maior preço para o menor, de N em N, e cada grupo dá (N − M) × o menor preço dele (o
       agrupamento de maior desconto); só unidades inteiras de cada linha contam. O motor escolhe **exatamente** o conjunto de
       linhas em que ele mais supera as promoções por linha, em linhas × N passos (programação dinâmica sobre o resto da
       divisão por N), sem abrir a quantidade unidade por unidade. Com vários "leve e pague" disputando as mesmas linhas, entra
       primeiro o de maior ganho e os outros são refeitos com o que sobrou; com até quatro na disputa, as outras ordens de
       aplicação também são conferidas e vale a de maior total. Mesmo assim não é o ótimo garantido: cada um escolhe as
       linhas dele sem olhar os seguintes, e com cinco ou mais vale só a ordem do maior ganho.
     - **A linha que completou o grupo está usada**, mesmo que a parte dela no rateio dê R$ 0,00 (a bala de R$ 0,50 com a
       garrafa de R$ 60,00): ela não volta a receber outra promoção.
     - **Centavos:** o "leve e pague" e a forma de pagamento são arredondados uma vez, no total da promoção, e repartidos pelo
       mesmo `Rateio` do desconto no total (12.4): Σ exata e nenhuma linha abaixo de R$ 0,01 (líquido mínimo, contando o
       desconto que o operador já deu); o que não couber não é dado. No "leve e pague" isso vale **por grupo**: o desconto de um
       grupo sai só das linhas que têm unidade nele, e o que não cabe numa linha já descontada pelo operador não passa para as
       linhas de outro grupo. A escolha das linhas já conta esse limite. Com o mesmo preço, o agrupamento segue a ordem da
       venda, mesmo que outro coubesse mais; e, para limitar o tempo, a escolha guarda até 8 alternativas por resto nesse caso
       (com muitas linhas quase zeradas pelo operador, ela pode não ser a melhor). Na forma de pagamento, por linha, 5% em
       dez balas de R$ 0,09 daria zero. O % no item segue a fórmula da 11.4, `arred2(valor_bruto × pct)` por linha.
     - **Tempo:** medido na sessão, 100 linhas com 100 "leve e pague" sobre as mesmas linhas e 100 promoções de % levam de 30 a
       45 ms; com 4 "leve e pague" (todas as ordens), cerca de 8 ms. Com desconto do operador de 50% ou mais em **todas** as
       linhas, 20 linhas e 4 "leve e pague" levam de 1 a 7 ms, e 100 linhas, de 30 a 130 ms. A medida da inclusão de item
       inteira está na decisão 127.
     Testes: `MotorPromocaoTests`, com os 58 vetores de `packages/shared/testes/precos/promocoes.vetores.json` (o
     `promocoes.spec.ts` do shared confere que o ERP grava cada promoção deles com aqueles parâmetros), 3.000 vendas
     sorteadas (Σ exata, líquido mínimo, o mesmo resultado em qualquer ordem), 8.000 de até sete linhas comparadas por força
     bruta com todas as escolhas possíveis de um "leve e pague" (com itens de centavos junto dos caros e com desconto do
     operador: o total do motor é sempre o maior) e 1.000 com dois a quatro "leve e pague" em disputa.

127. **Promoções na venda, no pagamento, no cupom e nas consultas** (Fase 3, F3-B36; PDV 10.3, 11.4, 11.5, 19.2, 27.1,
     27.2; D78, D79, D80; escolhas na D168, padrão até a confirmação do dono). Sem migração (Drizzle nem EF), sem evento
     novo e sem pacote novo: `desconto_promocao` e `promocao_id` já existiam no item, no SQLite e na `venda.finalizada`.
     - **Chave `pdv.promocoes`** (loja ou empresa; padrão desligada; a trava dura do ERP só a liga com todos os caixas na
       0.15.0). Desligada, a venda, a pesquisa, as consultas e o pagamento ficam como antes; desligada no meio de uma venda,
       o desconto sai na próxima inclusão.
     - **Carga** (`Data/Repositorios/PromocoesLocal.cs`): a lista fica em memória e só é relida quando o carimbo das versões de
       `promocoes` e `promocoes_itens` muda (o pull). O carimbo é conferido antes e depois da leitura, para não juntar a
       promoção nova com os itens antigos. As categorias do produto (as dele e as acima) vêm com o `ProdutoVenda` e entram no
       `produto_snapshot`: a venda recuperada dá as mesmas promoções sem depender do cadastro atual.
     - **Quando recalcula** (`Venda.Recalcular`): toda mudança dos itens refaz a conta inteira pelo motor (decisão 126). A
       **lista e a hora** das promoções só avançam ao incluir um item ou aumentar a quantidade; cancelar, reduzir, dar desconto
       ou mudar o tipo de preço refazem a conta com as da última inclusão (SYNC 16.2: a promoção que venceu durante a venda
       mantém o preço até a próxima inclusão). A operação recusada relê a venda e devolve a ela a mesma lista e a mesma hora,
       mesmo que um pull tenha mudado o cadastro no meio. A sobra do cancelamento parcial guarda o `incluido_em` da linha
       cancelada, e a linha do casco não conta como inclusão.
     - **Volta de uma queda ou da suspensão:** a lista e a hora não são gravadas (o bloco não tem migração). O desconto já
       praticado continua, e a próxima mudança usa as promoções do cadastro na hora da última linha incluída. **Limite
       conhecido:** aumentar a quantidade não muda o `incluido_em` da linha. Se a promoção começou entre a inclusão da linha e
       esse aumento, a redução ou o desconto feito depois da volta a tira, e a próxima inclusão a devolve (se ainda valer).
     - **Fora do limite do operador:** a promoção é aplicada antes do desconto no item e do rateio do desconto no total; o
       limite (12.3) só conta o que o operador deu, e o máximo do item é `ValorBruto − DescontoPromocao`. O preço digitado
       (`Ctrl+F6`) tira a promoção do item.
     - **Teto do desconto no total em %** (revisão de segurança D63 do PR-23): o % é aplicado sobre o que a promoção deixou,
       mas medido sobre a tabela, então 90% de uma vodka de R$ 40,00 por R$ 4,00 são R$ 3,60 (9%) e cabem no limite de 10%.
       Quando a base volta a crescer (inclusão, aumento da quantidade, promoção vencida, `Ctrl+F6`, tipo de preço, gelado,
       pagamento da forma removido), o `Recalcular` segura o desconto no teto aceito (o limite do operador ou o % liberado,
       com o meio centavo do arredondamento), avisa, e ele vira **valor em R$** (`desconto_total_pct` nulo): a venda relida
       do banco não volta ao % de antes. Diminuir e cancelar continuam recusados acima do limite (decisão 11). Numa venda
       relida, o teto do desconto liberado é o % que ele tem naquele momento: se cair na volta, o supervisor libera de novo.
     - **Forma de pagamento** (D80; `Venda.PreverPromocaoDaForma`, `DialogoOfertaFormaViewModel`): ao confirmar o valor da
       forma, o caixa oferece "Pagar tudo em PIX com 5%: total passa de R$ 20,00 para R$ 19,00". Enter lança o total novo (o
       QR e a maquininha já com ele; no crédito, à vista) e o desconto entra **no mesmo commit do pagamento**; `S` segue com o
       valor digitado, sem o desconto; Esc volta à tela de pagamento sem lançar nada (PDV 28.3). Só há oferta quando os
       pagamentos já lançados são todos da mesma forma e, no VA/VR (`restringe_idade_minima`), quando a venda inteira cabe no
       que ele pode pagar (MD 3.10.1): a conferência vem antes da maquininha. O PIX não pago
       ou o cartão não aprovado não mexem na venda; remover o pagamento tira o desconto dele. No dinheiro, o que o
       cliente entregou acima do total novo vira troco, e a oferta mostra o recebido e o troco antes do Enter. Só o valor
       **digitado** conta como entregue, mesmo igual ao total antigo (R$ 20,00 digitados, total de R$ 19,00: troco de
       R$ 1,00); o que a tela sugeriu dá lugar ao total novo, sem troco, com o aviso para voltar e digitar o recebido.
       **Com as correções da 0.14.1:** a forma que exige cliente é recusada antes da oferta; no cartão com "Exige
       supervisor", a liberação vem depois da oferta aceita (com o total novo) e antes da maquininha (decisão 124); o troco
       máximo é conferido sobre o total com o desconto (decisão 119); e a venda já paga com a promoção da forma finaliza com
       o desconto, sem nova oferta (decisão 120).
     - **Tela e cupom:** a linha do item mostra "Leve 3 pague 2  -3,49"; o cupom traz o nome da promoção abaixo do item, e a da
       forma sai uma vez, no rodapé: "Desconto PIX à vista: -R$ 1,00". Os nomes vêm do espelho mesmo com a promoção excluída
       depois (a segunda via); sem o nome, "PROMOÇÃO".
     - **Pesquisa F2:** o `Tab` alterna "Todos" e "Promoção" sem tirar o foco do texto; o filtro mostra os produtos que uma
       promoção de item vigente atinge e os com o `preco_promocional` vigente, na foto de quando foi ligado. A opção "Com
       estoque" do desenho da 10.3 segue nas lacunas (fora do plano deste bloco).
     - **Coluna do promocional** (F2, `Ctrl+L`, `Ctrl+P`; `Core/Precos/PromocaoNaPrateleira.cs`): o preço de **uma unidade** com
       a melhor promoção. A que depende da quantidade ("leve 3 pague 2", faixas) não tem preço de uma unidade: a consulta
       mostra o nome, e a coluna fica vazia. A da forma de pagamento não aparece.
     - **Medida** (PDV 32.4: < 150 ms p95), do código digitado ao item gravado, com 50 mil produtos, 200 promoções vigentes
       (metade atinge todos eles) e a venda crescendo até 100 itens, na sessão de 25/12/2026, em máquina dividida com outros
       processos: **mediana de 57 a 62 ms e p95 de 95 a 110 ms** (o pior, com a máquina sobrecarregada: 82 e 130 ms); com a
       chave desligada, mediana de 46 a 50 ms e p95 de 76 a 109 ms. As promoções custam uns 10 a 15 ms. O teste cobra a
       mediana (150 ms, ou o teto de `GENESISPDV_TETO_CONSULTA_MS` na CI e na verificação local) e escreve o p95 na saída. **Falta repetir no caixa da loja Treino.**
     Testes: `PromocaoVendaTests` (Core), `PromocoesLocalTests` (Data) e `PromocaoTelasTests` (App: o critério 11.5 do leve 3
     pague 2 sem senha, o PIX aceito, recusado, misto e com a liberação do supervisor, o troco da oferta no dinheiro (e o
     troco máximo), o débito, o cartão com supervisor, a venda já paga, a volta da queda e da suspensão, a operação recusada, a promoção de outra loja ou vencida, o filtro, as
     consultas e a medida).

128. **Release automático do PDV pelo workflow "PDV release"** (OP-B11; D282, **decidida pelo dono em 25/12/2026**:
     religar o workflow com o gatilho automático; plano
     `docs/planos/operacao-sem-actions-plano.md` › OP-B11; decisões 62, 93 e 94). Pedido do dono (25/12/2026):
     "Automatize a publicação do Pdv nas paginas". O que se viu pela API do GitHub, só leitura, no mesmo dia: o Actions
     roda de novo (a CI completa, com o `windows-latest`, passou em cada merge de 25/12), os releases 0.10.0 a 0.13.0
     foram criados pelo próprio workflow (só a 0.14.0 à mão, D120), o ruleset protege só a `main`, e o vigia (OP-B7,
     D119) já publica sozinho, nos dois endereços da página (OP-B10), o release `pdv-v*` mais alto. O único passo à mão
     que sobrava era criar o release; agora o workflow o cria com o token dele (a sessão continua sem escrever no
     GitHub, D120). O arquivo vai para a `main` com o merge; o workflow só volta a rodar quando o dono o religar
     (**Enable workflow**, "Release automático pelo Actions", acima; a D282 autorizou a sessão a religá-lo).
     - **Gatilhos:** `push` na `main` com `paths: apps/pdv/Directory.Build.props` (o filtro de paths não vale para push
       de tag, então a tag `pdv-v*` continua como antes, no mesmo `push`); `workflow_dispatch` com a entrada nova
       `commit` (opcional, os 40 hexadecimais), para publicar um commit anterior da `main` (o caso da 0.14.1, do
       `d593ffe83f2bfc0b97e05016f969fbd97dfac264`: a ponta da `main` já tem código do PDV posterior com o mesmo número).
     - **A decisão num script testável** (`.github/scripts/versao-release-pdv.sh`; o YAML só o chama): escreve no
       `GITHUB_OUTPUT` `versao`, `commit`, `publicar`, `executar` e `motivo`, e o resumo. No push, publica só se a
       `<Version>` do commit difere da do `before` (zerado, vazio ou fora do clone conta como "mudou") **e** é maior
       (X.Y.Z, `sort -V`) que a do release publicado mais alto (sem rascunho nem pre-release, a mesma regra do vigia e
       da página), **e** nem a tag nem um release `pdv-vX.Y.Z` existem; senão, nada roda além do job que decide, com
       aviso no resumo e sem falhar (o push não pediu nada). A versão que não mudou nem chama a API. À mão, o `commit`
       tem de existir, estar na `origin/main` e ter a `<Version>` da versão informada (vazia, vale a dele); sem
       `commit`, como antes (a informada diferente só avisa). Publicar à mão continua só rodando na `main`, só commit da
       `main`, e a versão só sobe, a não ser com "substituir", que exige a tag ou o release `pdv-vX.Y.Z` já existente (sem
       eles, o job do release não teria tag para conferir e criaria um release novo de versão menor; o job do release
       confere o commit da tag). A ordem das versões é a do `sort -V` (0.14.10 > 0.14.9). Na tag, como
       antes: a versão da tag, o commit dela, que tem de estar na `main`. O `gh` que falha ao listar os releases ou as
       tags é erro: nunca publica às cegas.
     - **O commit decidido vai a todos os jobs:** o job do Windows roda só com `executar=true` e faz o checkout desse
       commit (os scripts do instalador vêm dele; o YAML, da execução), e o job do release cria a tag nele
       (`--target`) e compara com ele a tag que já existe (antes, o `GITHUB_SHA`).
     - **Rascunho para o job do release:** antes, um release em rascunho (o `gh release create` cria como rascunho,
       envia os arquivos e publica; interrompido, sobra o rascunho) recebia os arquivos e continuava rascunho,
       invisível para o vigia. Agora o job para com a instrução (conferir, apagar e rodar de novo, ou publicar pelo
       site). O job que decide não vê rascunhos (o token só de leitura não os lista); quem os encontra é o do release.
     - **Proteções que ficam:** o ambiente `release-pdv` (os segredos do certificado só no job do Windows de uma
       publicação; a regra de implantação, `main` e `pdv-v*`, aceita o push da `main`), o release com arquivos nunca
       sobrescrito sem "substituir", a tag que já existe apontando para o commit, só commit da `main`, permissões
       mínimas por job (o que decide e o do Windows com `contents: read`; só o do release com escrita), as Actions
       fixadas pelo SHA e o `persist-credentials: false` nos checkouts. A tag e o release criados pelo `GITHUB_TOKEN`
       não disparam outro workflow.
     - **Concorrência por commit no push:** num grupo de `concurrency` só, o GitHub guarda a mais nova das execuções
       pendentes e cancela as outras (cinza, sem aviso); como o push decide pela `<Version>` do `before`, o push que
       subiu a versão e foi cancelado na fila nunca mais publicaria (o seguinte já vê a versão igual). Por isso o grupo
       é por commit no push (`github.ref` e `github.sha`) e por `github.ref` à mão, sem cancelar a que roda: cada push
       tem a execução dele, e duas publicações ao mesmo tempo são de versões (tags) diferentes; o job do release recusa
       a tag em outro commit. Os disparos à mão seguidos na mesma ref continuam na fila de antes. A execução de push que
       falhou se refaz pelo Re-run (o mesmo `before`) ou à mão com o `commit` do merge ("Release automático pelo
       Actions", passo 2).
     - **Resumo:** o do release diz que o vigia publica sozinho nos dois endereços, fora da janela, em até uns 15
       minutos, e onde conferir (`/pdv/atual.json`); o do job que decide diz a versão, o commit, o release publicado
       mais alto e o motivo.
     - **O que não muda:** o portão continua a verificação local completa e a liberação do dono antes de cada merge (o
       release sai depois do merge); os caminhos de reserva (decisões 93 e 94, o instalador pelo Wine no job
       `pdv-instalador`) continuam para quando o Actions não rodar; o `publicar-release.sh` continua recusando criar a
       tag com o workflow ligado (D70-Q3), e a sessão não cria tag. Nada muda no C#, no `GenesisPDV.iss`, no protocolo
       (`versoes_schema`), na versão do PDV, na API, no banco nem na VPS.
     - **Testes:** `.github/scripts/testar-versao-release-pdv.sh`, no job `scripts` do `scripts/verificar-local.sh`
       (a CI não tem job que teste os scripts de `.github/scripts`): um repositório git temporário e um dublê do `gh`
       com os releases e as tags; o push (sobe, não muda, menor, igual, tag ou rascunho que já existem, pre-release
       que não conta, `before` zerado, vazio ou fora do clone, fora da `main`, versão malformada, `gh` que falha), à
       mão (sem e com `commit`, fora da `main`, malformado, inexistente, de outra `<Version>`, publicar fora da `main`,
       sem publicar, a versão que não sobe com e sem "substituir", e o "substituir" sem tag nem release, que é erro),
       a ordem por versão que difere da alfabética (0.14.10 depois da 0.14.9, no push e à mão: um `sort` sem `-V` não
       passa), a tag como antes; e o YAML pelo PyYAML (gatilhos, o grupo de `concurrency` por commit no push, a
       entrada, o checkout e o `--target` no commit decidido, o ambiente só ao publicar, permissões, SHAs) e o
       `actionlint`, quando instalado (na sessão de 25/12/2026, o 1.7.12 sem apontamentos). Nada foi disparado nem
       religado no GitHub por este bloco.

129. **Cadastro rápido de cliente no caixa e `pessoas_locais`** (Fase 3, F3-B38; PDV 14.3; MD 4.4.9; SYNC 9.18; D82, D83,
     D205, D206, D207). Migração EF só local (`20261225123942_PessoasLocais`), sem volta de cursor e sem pacote novo; nada
     na API, no shared ou no ERP (o handler é do F3-B37).
     - **Portão:** o `Ins` do F5 só abre o "Novo cliente" com `RecursoDisponivel("pessoa.criada_no_caixa", 1)` (o tipo no
       `versoes_schema` do último handshake; o terminal de demonstração sempre), **nunca** com o `TipoAceito`, que conta a
       v1 de qualquer tipo como aceita sem handshake. Contra a API de hoje (o tipo fica fora do anúncio até o F3-B53), o
       F5 mostra "Cadastro de cliente no caixa ainda não disponível nesta loja (a nuvem precisa ser atualizada): cadastre
       pelo ERP › Pessoas." e o caixa segue com o "nome na nota". O
       `ServicoVenda.CadastrarClienteAsync` repete a conferência (a tela não é a única porta).
     - **Permissão** `pdv.cliente.cadastro_rapido`; sem ela, o cadeado pede o supervisor (que precisa tê-la), e a liberação
       vai para a auditoria (`liberacao`). O cadastro em si não gera ação de auditoria: o evento já leva quem cadastrou
       (`criado_por_id`).
     - **Campos e regras** (`Core/Pessoas/CadastroRapidoCliente.cs`, puro e testado): PF/PJ (`F2` troca); nome de 3 a 60
       caracteres (espaços juntados); **CPF obrigatório na PF e CNPJ na PJ** (D82, D207), com o DV (o CNPJ alfanumérico
       inclusive) e recusando o CPF na PJ e o CNPJ na PF; telefone de 10 ou 11 dígitos (DDD sem zero), gravado em `ddd` e
       `telefone`; e-mail no formato, em minúsculas; nascimento `dd/mm/aaaa` (ou só os dígitos) no passado e depois de
       1900; endereço todo ou nada (CEP de 8 dígitos, UF válida, a cidade achada no espelho de `municipios` sem olhar
       acento, que dá o `municipio_ibge` do JSON). O CPF/CNPJ saiu do `GenesisPDV.Fiscal` para o
       `Core/Pessoas/DocumentoPessoa.cs` (o Core não referencia o Fiscal); os validadores fiscais delegam a ele.
     - **Documento único** contra `pessoas` ∪ `pessoas_locais` (consulta antes e de novo dentro da transação, e o índice
       único filtrado `uq_pessoas_locais_cpf_cnpj`): achado, nada é gravado; o diálogo mostra "Já cadastrado: NOME (código N)"
       (ou "cadastrado neste caixa") e o `Enter` seguinte põe o achado na venda (critério 14.5: não duplica). O achado
       **inativo** no espelho não pode ser escolhido nem cadastrado de novo: o aviso diz "Já cadastrado, mas inativo: NOME
       (código N). Reative pelo ERP › Pessoas, ou use só o CPF/CNPJ na nota", sem oferecer o `Enter`.
     - **Gravação** (`Data/Repositorios/RepositorioPessoasLocais.cs`): a linha `pendente` (UUID v7, `criado_por_id` = o
       operador) e o `pessoa.criada_no_caixa` v1 (agregado `pessoa`, sem dependência; payload igual à fixture do contrato)
       no mesmo commit; com venda aberta, o cliente entra nela (o CPF vai para a nota) e o push é acordado.
     - **Busca do F5** (`ConsultasVendaLocal`): `pessoas` ∪ `pessoas_locais`, **um resultado por cliente**. A local aparece
       enquanto `pendente` e depois de `incorporada`, até o espelho ter a pessoa (pelo id local, pelo `pessoa_id_final`,
       por um alias que aponta para ela ou pelo mesmo CPF/CNPJ); a coluna do código mostra "novo". O `ClienteAsync` e a
       busca pelo documento também caem na local (a venda recuperada acha o nome).
     - **Fim de vida da linha local** (`no_espelho_em`): quando a pessoa definitiva chega ao espelho, o pull marca a linha
       no commit da página que a trouxe (antes da purga da mesma página; `RepositorioPessoasLocais.MarcarNoEspelhoAsync`)
       e o resultado do evento a marca se a pessoa já estava lá (`IncorporarAsync`). Marcada, a linha não volta à busca,
       ao "CPF na nota" nem ao documento único, mesmo que a pessoa saia do espelho depois (a purga da D19 quando a loja perde
       a relevância, ou a exclusão no ERP, em que o CPF faz um cadastro novo, D205), e o documento, o contato, o
       nascimento e o endereço saem dela (o evento já subiu com eles); ficam o nome (o `ClienteAsync` das vendas antigas
       que citam o id local) e o `pessoa_id_final` (o saldo do comodato do F3-B39). A linha não é apagada.
     - **Incorporação:** o resultado do push (aplicado ou duplicado, no `EnvioPush`, no `ServicoSincronizacaoHttp` e na
       reidratação 22.1) marca `incorporada` e grava o `pessoa_id_final` (o da resposta; sem ele, o próprio id). As vendas
       continuam com o id local, e a nuvem resolve pelo alias. A reidratação recria a linha perdida a partir do evento,
       menos quando outra linha local já tem o documento (o banco restaurado em que o operador, offline, cadastrou o mesmo
       cliente de novo): essa fica, a recriada não entra (o índice único travaria a reidratação e o push), e o log avisa.
     - **Dependência visível:** a `venda.finalizada`, a forma B da `venda.cancelada` e o `vasilhame.movimentado` (este, na
       fábrica, pronto para o F3-B40; a devolução avulsa de hoje não tem cliente e não consulta) declaram `{"agregado_tipo":"pessoa"}` quando o cliente é local; a Central mostra "depende de:
       cliente — aguardando" e o evento como "Cadastro de cliente". A nuvem não exige a dependência (já recalcula), então o
       PDV instalado e a API de hoje não mudam.
     - **Fora do bloco:** a busca de CEP online (precisa de uma rota nova na API; o CEP é digitado), o limite de crediário
       do cliente local (o crediário no caixa é de outra fase) e o anúncio do tipo (F3-B53).
     Testes: `CadastroRapidoClienteTests` (Core), `PessoasLocaisDadosTests` (Data: documento único, busca antes, durante e
     depois do pull, alias, o mesmo documento com outro id, incorporação, a pessoa purgada ou excluída depois de chegar ao
     espelho), `ContratosEventosTests`, `AplicadorPullTests`, `GravadorOutboxTests` e `RecuperacaoTests` (Sync: a fixture,
     as dependências, o pull que marca e a purga ou exclusão que não traz a local de volta, o push e o heartbeat que
     incorporam, a reidratação e a com o documento em outra linha) e `CadastroRapidoTelasTests` (App: o fluxo pelo
     teclado, o documento repetido, o inativo, a cidade fora do espelho, a liberação do supervisor com a auditoria e o
     supervisor sem a permissão, a dependência na Central, e sem handshake ou contra a API antiga o "Novo cliente" não
     abre).
130. **Comodato no caixa: emprestar, termo em 2 vias e baixa** (Fase 3, F3-B40; PDV 10.12 [PDV-2] e 19.3; MD 4.4.16 e
     4.5; D84 = F3-Q13 (B), D200, D201, D209, D210). Migração EF só local (`20261225171413_CascosEmprestados`), sem volta de
     cursor e sem pacote novo; nada na API nem no ERP (a nuvem é do F3-B39). No shared, a liberação `comodato` passou de
     `ACOES_LIBERACAO_FASE3` para `ACOES_LIBERACAO_VENDA` (e para `eventos.conferencias.json`, que o
     `ContratosEventosTests` confere com o `AcaoLiberacao`): o campo continua texto livre, então nada muda para o PDV
     instalado.
     - **O empréstimo não é item:** fica em `cascos_emprestados_venda` (uma linha por item cheio: casco, quantidade, valor de
       referência do casco no momento e o saldo até o qual o supervisor liberou), gravada no commit da venda. A conta do
       item passa a devidos = trazidos + cobrados + emprestados (`Venda.Cascos`); sem a tabela, a venda recuperada mandaria
       os emprestados como devolvidos. O `ResumoVasilhame` leva os emprestados e a pessoa (o cliente da venda). A venda que
       nunca teve empréstimo não consulta a tabela (`Venda.TeveCascosEmprestados`). O desconto pelos cascos (C11c,
       `Venda.DescontarCascos`) é recusado com o mesmo casco emprestado na venda, como já era com ele cobrado: descontar os
       vazios e emprestar o mesmo casco na mesma venda daria o desconto e o empréstimo pelos mesmos cascos (e travaria a
       troca do cliente, que volta os emprestados a cobrados); os vazios trazidos se informam no item.
     - **O empréstimo acompanha a venda:** responder os cascos de novo substitui o do item (o mesmo id e o valor de
       referência); mudar a quantidade do cheio limita o empréstimo aos devidos e pergunta de novo; cancelar o item o
       desfaz; **trocar ou retirar o cliente volta os emprestados a cascos cobrados** (D209), com o aviso "Cliente trocado
       ou retirado: N casco(s) emprestado(s) passaram a cobrados (+R$ X)…"; na venda em pagamento a troca é recusada com a
       orientação de voltar aos itens. O casco sem preço não se empresta (o termo leva o valor de referência).
     - **Portão:** o campo "Emprestar" do diálogo dos cascos só aparece com `pdv.vasilhame_comodato` ligada (padrão
       desligada; D210: depois do ok do contador), `RecursoDisponivel("venda.finalizada", 3)` (a onda R4, F3-B53; o
       terminal de demonstração sempre) e o cliente **cadastrado** na venda (o CPF na nota sem cadastro não basta). Sem
       isso, o diálogo é o de antes. A baixa exige a chave e o `RecursoNuvem.ComodatoR4` (`vasilhame.movimentado` v2).
       Contra a API de hoje (nada anunciado) o caixa grava as versões de antes.
     - **Limite e liberação** (D84): o saldo do cliente **depois** do empréstimo (o estimado, somando todos os cascos, mais
       os emprestados da venda) até `pdv.vasilhame_comodato_max_por_cliente` (padrão 6; 0 = sempre o supervisor) passa
       com `pdv.vasilhame.comodato`; acima, ou sem a permissão, o supervisor com ela libera (liberação `comodato` com o item
       cheio e % nulo, e a auditoria `liberacao`). O saldo liberado fica na linha: o mesmo empréstimo conferido de novo não
       pede outra vez. O empréstimo grava `comodato_emprestado` (sobe com a onda R4, `CatalogoNuvem.AcoesAuditoriaFase3`).
       O F10 e a conclusão conferem de novo a chave, o recurso, a versão que vai ser gravada e o limite (o estimado pode ter
       crescido com outra venda do mesmo cliente): recusada, a mensagem manda voltar aos itens e responder os cascos de
       novo, cobrando-os ou com a liberação.
     - **Versões (SYNC 17.5):** o `venda.finalizada` v3 (mesmo contrato da v2) é a única versão que leva `emprestados`; a
       fábrica recusa montar a v1 ou a v2 com empréstimo, e a v1/v2 sai com `emprestados` 0 e sem a pessoa (a linha que
       fica vazia não sai). A forma B do `venda.cancelada` (sempre v1) também sai sem eles. Na demonstração, sem handshake,
       a venda com empréstimo grava a v3. A baixa é o `vasilhame.movimentado` v2 com o destino `baixa_comodato` e a pessoa;
       a `entrada` comum continua na v1.
     - **Termo** (`LayoutsCaixa.TermoComodato`; PDV 19.3): "Termo de empréstimo de vasilhame" pela `FilaImpressao`, tipo
       `vasilhame_termo`, `Vias = 2` (a do cliente e a da loja, cada uma com o corte), depois do cupom da venda finalizada:
       loja, venda, data, cliente, **documento mascarado** (`***.456.789-**`, o CNPJ `**.345.678/0001-**`), **o código só
       do cliente da nuvem** (o do cadastro rápido ainda não tem), os cascos com a quantidade e o valor de referência, o
       compromisso de devolver ou pagar o valor de referência, o operador, a assinatura e "Documento não fiscal". A falha
       da impressora deixa o termo na fila (F7), como o cupom.
     - **Saldo estimado** (`ConsultasVendaLocal.ComodatoEstimadoAsync`; MD 4.5): o espelho `saldos_vasilhame_pessoas` mais
       os emprestados dos `venda.finalizada` v3 não refletidos e não cancelados, menos as baixas (`vasilhame.movimentado` v2,
       `baixa_comodato`) não refletidas, menos os emprestados já na nuvem das vendas canceladas cujo cancelamento não se
       refletiu; o descartado não conta. Agrupado pelo **id definitivo** (o `pessoa_id_final` do cadastro rápido ou o
       alias), mostrado no mínimo 0 e por casco. A venda suspensa não entra (o empréstimo dela só vale na conclusão). A
       `eventos_saida` não é purgada e, com a v3 anunciada, toda venda é v3: a consulta corta no SQL o que já está
       refletido (o confirmado com `versao_nuvem_fim` até o cursor do fluxo `pessoas`, como o saldo estimado do estoque),
       menos as finalizadas das vendas com o cancelamento ainda não refletido, e só lê os payloads com algum emprestado
       (`GLOB` em `"emprestados":` seguido de 1 a 9) e só as baixas `baixa_comodato`.
     - **Baixa** (`F11` › `V`): com a venda do cliente cadastrado com saldo, o `F3` passa por descontar → só a entrada →
       **baixa do comodato**. Com o **caixa livre** (a devolução avulsa da PDV 10.12: o cliente veio só devolver os cascos
       emprestados, sem comprar), o `F3` alterna só a entrada ↔ baixa do comodato sempre que a chave e o recurso estão
       ligados, e o diálogo mostra a busca do cliente (a do F5: nome, apelido, CPF/CNPJ ou código; ↑/↓ no campo escolhem
       entre os achados), sem exigir uma venda; sem o cliente escolhido, o Enter pede a busca. Com a venda em andamento, a
       baixa é só do cliente dela (`ServicoVenda.BaixarComodatoAsync` recusa outro). A quantidade sugerida é o saldo do
       casco. Até o saldo, o movimento `baixa_comodato`; o que passar, um
       movimento `entrada` separado (devolução comum, sem a pessoa), os dois num commit
       (`RepositorioCaixa.RegistrarVasilhamesAsync`), com a dependência da pessoa quando o cliente é local.
     - **Cancelamento:** a gestão de vendas (F12) lista "Recolha do cliente N casco(s) … emprestado(s) em comodato" junto
       dos vazios; a nuvem desfaz o comodato pelo `venda.cancelada` (F3-B39).
     - **Reidratação** (`ReidratacaoLocal`): a tabela volta do bloco `vasilhames`, uma linha por casco **sem o item cheio**
       (o payload não o traz), com o valor de referência do espelho do casco (0 sem ele). Na venda reidratada, o empréstimo
       sem item se reparte pelos itens cheios ativos do mesmo casco (na ordem, até os não cobrados de cada um) e sai dos
       trazidos deles (`Venda.Cascos` e `ResumoVasilhames`): sem isso, o cancelamento no F12 mandaria devolver ao cliente
       os emprestados como vazios e, ao mesmo tempo, recolhê-los. O que não cabe nos cheios entra pelo casco.
     - **Fora do bloco:** o anúncio da v3 e do `vasilhame.movimentado` v2 e a versão 0.15.0 com a trava da chave (F3-B53;
       as versões ficam fora do anúncio e a `pdv.vasilhame_comodato` segue com a trava dura no 0.15.0); o e2e-sync com
       empréstimo e baixa contra a API de verdade: a API já aplica a v3 e o vasilhame v2 sem o anúncio (`anunciada: false`
       só os tira do `versoes_schema`), mas com o handshake de verdade o caixa só grava a v3 anunciada, e o ensaio
       `ReleaseR4E2ETests` do F3-B53 (o PDV desta árvore contra a API desta árvore, com o empréstimo, a baixa no F11 › V
       com o excedente e o crédito de casco em vale) é o que cobre o contrato ponta a ponta, e a trava da chave fica com
       a integração do F3-B12 (`parametros-pdv.test.ts`); o
       tratamento fiscal da remessa em comodato (com o contador, D210; nada fiscal é emitido).
     Testes: `ComodatoTests` (Core: em parte e todos, recusas, liberação, quantidade e cancelamento do item, cliente trocado
     e retirado, venda restaurada, empréstimo sem item, o empréstimo sem item da venda reidratada com os cheios fora dos
     trazidos, o desconto de cascos recusado com o casco emprestado, operação recusada desfeita), `ComodatoDadosTests`
     (Data: gravação e recuperação, o estimado com o evento pendente, confirmado e refletido, a baixa, o cancelamento antes
     e depois de refletir, o descartado, o cadastro rápido incorporado e a pessoa fundida, o refletido fora da leitura e o
     payload com inteiros), `ContratosEventosTests` e
     `RecuperacaoTests` (Sync: a v3 com a pessoa, a v1/v2 recusadas, a baixa v2, a reidratação sem duplicar) e
     `ComodatoTelasTests` (App: o campo escondido sem a chave ou sem o cliente, o empréstimo até o limite com o termo em 2
     vias, acima dele o supervisor, o cliente retirado que cobra os emprestados, a baixa com o excedente, a queda e a
     suspensa recuperada com os 2 emprestados, o termo do cliente local sem código; a baixa com o caixa livre buscando o
     cliente; a conferência no F10 e na conclusão, com a chave desligada, o limite que caiu e o liberado pelo supervisor;
     o cliente do cadastro rápido com o termo pelo serviço, mesclado, pedindo o supervisor antes e depois do pull; a
     orientação de recolher os emprestados no cancelamento).
131. **Consultas e reservas online de vale e de venda no cliente do sync, e o prazo do balcão** (Fase 3, F3-B45; SYNC
     1.4, 14.4, 20.4, 21.1; PDV 16.11, 23.1; D214, D222, D223; README da API › decisão 271). Sem migração, sem pacote novo,
     sem tela: o cliente pronto para o pagamento com vale (F3-B46) e a troca (F3-B47), que são quem o liga.
     - **Contratos** (`Protocolo/Contratos.cs`, as mesmas fixtures do zod, `ContratosTests`): `RespostaConsultaVale`
       (sem o resumo da conferência: só `ExigeConferencia`), `RequisicaoReservaVale` (a `conferencia` nula não vai no
       JSON), `RespostaReservaVale`, `RespostaEstadoVenda`/`ItemEstadoVenda`, `RespostaBuscaVendas`/`VendaTroca`/
       `ItemVendaTroca`; o `RequisicaoHeartbeat.ReservasValeEmUso` (lista vazia por padrão; a API antiga ignora o campo).
     - **`ConsultasOnline`** (`Cliente/ConsultasOnline.cs`): `ConsultarValeAsync`, `ReservarValeAsync`,
       `MarcarReservaEmUsoAsync`, `LiberarReservaValeAsync`, `EstadoVendaAsync` e `BuscarVendasAsync` (`FiltroBuscaVendas`:
       o cupom, a loja + caixa + número, ou o documento com o operador), sempre com um `ResultadoOnline<T>`: a resposta,
       a recusa da nuvem (o 404 **com** `detalhes`, o 409 do saldo ou da reserva divergente, o 422 da conferência, o 429,
       o hardware alterado) ou `Indisponivel` (sem nuvem, o caixa já offline — nem tenta —, a rede fora, o prazo
       estourado, o 5xx, o gateway sem envelope, a original ainda em andamento e **a API anterior ao F3-B45**, que
       responde 404 sem `detalhes` porque não tem a rota). Nunca exceção para a tela; só o cancelamento de quem chamou.
     - **O prazo do balcão** (a pendência do F3-B6): `TemposLimiteSync.Balcao` = **5 s por tentativa** das chamadas que
       alteram estado com o cliente no balcão, pela `RepeticaoOnline.Balcao` (as mesmas 3 tentativas com o mesmo
       `X-Requisicao-Id` e 0,5 s entre elas): o pior caso cai de ≈ 91 s (3 × 30 s do `Outras`) para **16 s**, e o caixa
       segue pelo caminho offline. A conferência de 4 dígitos na nuvem (PBKDF2) e a trava da linha do vale cabem com
       folga. As leituras (o vale, o estado e a busca) usam o `TemposLimiteSync.Consulta` (3 s), como o F4 "Outras
       lojas". `IClienteSync.AlterarAsync` ganhou o `noBalcao` e o `ConsultarAsync<T>` (o GET das consultas).
     - **O 409 das reservas não é transitório** (`ErroSyncException.Transitorio`): `SALDO_INSUFICIENTE` e
       `RESERVA_DIVERGENTE` são recusas de regra; repetir não muda o desfecho.
     - **Catálogo da nuvem:** `vale_conferencia_recusada` e `consulta_cliente` entram em `CatalogosNuvem.AcoesAuditoria`
       (o `CicloOnlineTests` confere a lista com o `enums.ts`) e no `DescritorAuditoria` (grupo Sistema). São reservadas
       ao servidor: o caixa nunca as grava (o `DescritorAuditoriaTests` confere).
     - **Compatibilidade:** nada muda para o caixa instalado (0.13.0, 0.14.0 e 0.14.1): ele não chama as rotas novas, e o
       heartbeat dele segue sem o campo novo.
     Testes: `ConsultasOnlineTests` (as rotas, o token, a conferência no corpo e a ausente fora dele, as fixtures; a API
     antiga, a rede fora, o 5xx e o caixa offline como indisponível; as recusas com o código e sem repetição; o prazo do
     balcão fixado em 5 s e o pior caso de 16 s, e as 3 tentativas cortadas no prazo do balcão com o mesmo
     `X-Requisicao-Id`); `ContratosTests` (as cinco fixtures novas e o heartbeat com o campo novo).
132. **Vale como pagamento no caixa** (Fase 3, F3-B46; PDV 13.3, 16.11, 21.2; MD 4.3, 4.4.12, 4.5; SYNC 6.10, 14.4,
     22.2; D96, D214, D224, D227; F3-Q17, F3-Q18, F3-Q25). Migração local `TrocasVales` (sem volta de cursor), sem pacote
     novo e **sem chave nova para ligar o vale**: a forma `vale` aparece com o `venda.finalizada` v3 anunciado
     (`RecursoNuvem.OndaR4`) e a forma ativa e com "usa no PDV" na loja (desligar a forma desliga o vale). Sem o anúncio, a
     forma fica escondida (`FormaPagamentoInfo.ValeLiberado`, um fluxo próprio, `FluxoPagamento.Vale`, conferido antes da
     integração da forma e fora do `TiposDaFase`) e a venda sai na v2, como hoje.
     - **Base local** (`Entidades/TabelasTrocasVales.cs`, migração `20261226054522_TrocasVales`): as tabelas de movimento
       `trocas`, `itens_troca` e `movimentos_vale` (agora no `TABELAS_MOVIMENTO_PDV` da API, com o `Esquema.g.cs`
       regenerado e o `migracao-vales-trocas.test.ts` invertido), e duas só locais: `alteracoes_adiadas` (MD 4.4.12, PK
       `tabela` + `registro_id`, a versão mais nova vence) e `vales_tentativas` (os erros dos 4 dígitos e o bloqueio, por
       vale). O `movimentos_vale.evento_id` é o id do evento do outbox que leva o movimento: a junção única do saldo
       estimado, da purga e da linha adiada.
     - **Saldo estimado** (`RepositorioVales.SaldoEstimadoAsync`, MD 4.5): `vales.saldo` + os `movimentos_vale` ainda não
       refletidos − os pagamentos em vale aprovados das vendas abertas (em andamento, em pagamento ou suspensas).
       "Refletido" é a regra do `ConsultasVendaLocal.SaldosEstimadosAsync`: confirmado **e** (`vales.versao` >
       `versao_nuvem` **ou** cursor de `pessoas` ≥ `versao_nuvem_fim`); o rejeitado continua descontando, o descartado no
       ERP deixa de descontar. **Padrão até a confirmação do dono:** descontar também a venda aberta (o mesmo vale não
       paga duas vendas deste caixa ao mesmo tempo). A linha de `vales` adiada pelo pull (abaixo), mais nova que o espelho
       e já sem evento pendente sobre o vale, é a base do estimado (o saldo, o status e a validade) até a próxima página
       a aplicar: sem isso, entre a confirmação e o próximo pull, o movimento confirmado sairia da conta sem o saldo novo
       ter entrado (o estimado mostraria a mais). A situação (`RegrasVale.Situacao`) lê os status reais da nuvem
       (`StatusVale`: `ativo`, `utilizado`, `expirado`, `cancelado`; o "usado por inteiro" é o `utilizado`).
     - **Gravação:** a utilização (`utilizacao`, valor negativo) entra no mesmo commit do `venda.finalizada` v3
       (`RepositorioVendas.EncerrarAsync`); o cancelamento da finalizada grava o `estorno_utilizacao` local
       (`RepositorioCaixa`), só para o estimado: a nuvem cria o dela pelo `vale_restituido` (F3-B42). **Padrão até a
       confirmação do dono** nos dois.
     - **Linha adiada** (`AplicadorPull`, SYNC 6.10): a linha de `vales` que desce enquanto um evento local sobre o vale
       está pendente (o do próprio agregado ou o que leva um movimento dele; a subir, ou recusado e não descartado) vai
       para `alteracoes_adiadas` e não toca o espelho; no começo de **cada página de qualquer fluxo**, as adiadas cujo
       evento se resolveu passam pelo mesmo upsert por versão e saem, na mesma transação (padrão até a confirmação do dono).
     - **Purga e recuperação:** `PurgaJanelas` não apaga o vale com movimento ainda não refletido nem com linha adiada; a
       `ReidratacaoLocal` ganhou `trocas`, `itens_troca` e `movimentos_vale` e recria a utilização do `venda.finalizada`
       v3 e o estorno do `venda.cancelada` com `vale_restituido`, sem duplicar.
     - **Pagamento** (`ServicoVenda.Vales.cs`, `DialogoValeViewModel`, tela no `VendaView`): F10 › a forma vale › o código
       `VC…` (bipado ou digitado, DV pelo `CodigoVale.ConferirVale`) e os 4 dígitos (`PasswordChar`). Com a nuvem, a
       consulta e a reserva do F3-B45 levam sempre os dígitos digitados, e quem confere é a nuvem (ela nunca devolve o
       resumo, D214); o id do pagamento é o da reserva (`ValeParaPagamento.PagamentoVendaId`), que passa a "em uso" depois
       da gravação e é liberada no Del, no Esc ou na gravação que falhou; os pagamentos em vale ainda por confirmar (a
       venda aberta ou o evento a subir, até 50) vão no `reservas_vale_em_uso` do heartbeat
       (`RepositorioVales.ReservasEmUsoAsync`), e a nuvem estende as reservas vivas deles. Sem resposta (F3-Q18 = A), só o vale do espelho,
       com o saldo estimado e os dígitos conferidos aqui contra o `conferencia_hash`; com `pdv.vale_exige_online` ligada,
       recusa (a reserva sem resposta também cai no espelho, **com o id do pagamento da reserva tentada**: se a nuvem a
       gravou e só a resposta se perdeu, a venda a consome e o Esc, o Del ou a gravação que falhou a liberam, em vez de ela
       ficar órfã até expirar; recusada pelo espelho, a tentada é liberada na hora). Online, o saldo usado é o **menor
       entre o disponível da nuvem e o estimado do espelho** (a venda feita aqui offline e ainda por subir já desconta,
       e a nuvem não a conhece). `pdv.vale_exige_conferencia` (padrão ligada): desligada, o
       caixa offline não pede os dígitos; o vale sem resumo nunca os pede; online, quem decide é a nuvem
       (`exige_conferencia` da consulta). Pagamento ≤ saldo e ≤ o que falta, sem troco, **o mesmo vale uma vez por
       venda** (padrão até a confirmação do dono); o valor pedido acima do saldo (o padrão da tela é o que falta) vira o
       saldo (`RegrasVale.ValorSugerido`), conferido antes da reserva e reservado já com o valor certo, com o aviso "O
       vale tinha só R$ X: o pagamento em vale ficou em R$ X." (`ValePreparado.Valor`), em vez de recusar depois dos
       dígitos. Vencido (F3-Q17): passa com `pdv.troca.fora_prazo` ou a liberação do
       supervisor, gravada como a linha `forma_pagamento` de `liberacoes` com o motivo (padrão até a confirmação do dono).
     - **Limite de tentativas** (D227): 5 erros seguidos (os daqui e o `CONFERENCIA_INVALIDA` da nuvem) bloqueiam o vale
       neste caixa por 15 min, ou até a liberação de quem tem `pdv.troca.realizar` (F6 no diálogo); o contador resiste à
       reabertura e zera no acerto; o 5º grava a auditoria nova `vale_conferencia_bloqueada` (o vale, nunca os dígitos),
       no `ACOES_AUDITORIA_FASE3`, no `CatalogosNuvem.AcoesAuditoriaFase3` pela `OndaR4` e no `DescritorAuditoria`.
     - **Campo da venda:** o `VC…` com o DV certo é interceptado antes da pesquisa (como o crachá): "Vale: use no pagamento
       (F10)", só com o recurso da onda.
     - **Finalizar e cancelar:** a venda com vale sai sempre na v3; se a nuvem deixou de anunciá-la no meio da venda, a
       finalização recusa e pede para tirar o pagamento em vale (`MensagemValeSemV3`; padrão até a confirmação do dono). A
       venda aberta com pagamento em vale não se cancela inteira (Shift+F4): tira-se o vale antes, o que libera a reserva
       (padrão até a confirmação do dono). Na finalizada, o vale tem **opção única** de devolução, `vale_restituido`
       ("Devolver o saldo ao vale (nada sai da gaveta)"), sem `estorno_venda` e saindo do calculado.
     - **Cupom:** "Saldo restante do vale: R$ X - válido até dd/mm/aaaa" sob a forma (hífen, não travessão: a página 860
       da impressora); o saldo é o lido nesta sessão menos o pago, ou, na reimpressão, o estimado do espelho.
     - **Fechamento:** a linha da forma `vale` sai preenchida com o calculado (`preenchido_automatico`), sem o operador a
       digitar nem a ver no cego, e fica fora do relatório cego impresso ("Total contado" é só o que o operador contou).
     - **Ficou para depois:** a reserva da venda suspensa ou abandonada sem o Esc expira pelo prazo da nuvem (a liberação é
       de melhor esforço); a emissão e o resgate do vale e a troca são do F3-B47 a F3-B49.
     - **Compatibilidade:** o caixa instalado (0.13.0, 0.14.0, 0.14.1) não vê a forma (não conhece o fluxo) e segue na v2;
       a migração sobre o banco dele não mexe na fila nem nos cursores (`MigracaoTrocasValesTests`). Nada entra no anúncio
       da nuvem aqui (F3-B53).
     Testes: `ValePagamentoTests` (Core: a forma, os limites, uma vez por venda, o id da reserva, a situação, as
     tentativas, a conferência, o estorno único, o fechamento); `ValesCaixaTests` (o estimado nos quatro estados, a venda
     aberta, a purga, o bloqueio que resiste à reabertura); `MigracaoTrocasValesTests` (0.13 e 0.14 com venda pendente);
     `ValesPullTests` (a linha adiada, o rejeitado e o descartado); `ContratosEventosTests` (o `vale_id` só na v3 e o
     `vale_restituido` sem `estorno_venda` no cancelamento); `RecuperacaoTests` (a utilização reidratada sem duplicar,
     também pelo caminho que recria com o movimento já no banco, e o estorno do `venda.cancelada` com `vale_restituido`,
     uma vez só); `LayoutComprovanteTests` (o saldo no cupom); `ImpressoraTests` (o relatório cego sem a linha do vale e
     o "Total contado" só do operador; com o calculado, ela sai); `CicloOnlineTests` (o `reservas_vale_em_uso` do
     heartbeat); `ValesCaixaTests` também cobre a linha adiada como base do estimado, os ramos do
     `ReservasEmUsoAsync` (a finalizada com o evento a subir, a confirmada, a recusada, o pagamento estornado, o limite)
     e da purga (confirmado sem refletir, recusado, descartado) e a recarga do fluxo parado que guarda o vale;
     `ValeCaixaTelasTests` (o vale do espelho de ponta a ponta: o campo da venda, os dígitos, a v3, o movimento, o cupom e
     o cancelamento que devolve o saldo sem tirar dinheiro da gaveta; o Del que libera o saldo; o Shift+F4 recusado com
     vale; o fechamento que bate depois da venda cancelada, com o vale `preenchido_automatico`; sem a v3 anunciada, a
     forma escondida, o `VC…` na pesquisa, a `MensagemValeSemV3` e a venda na v2 sem `vale_id`);
     `ValeOnlineTelasTests` (o caminho online pelo serviço, com a nuvem dublê: a reserva com os 4 dígitos e o id do
     pagamento, o Esc, o "em uso" e o Del, o pagamento parcial online na v3; o `CONFERENCIA_INVALIDA` que conta, o 5º
     erro que bloqueia com a auditoria e a liberação só com a permissão de troca; o 409 e o 429 sem contar tentativa; a
     reserva sem resposta (3 tentativas com o mesmo `X-Requisicao-Id`) que segue pelo espelho com o id tentado; o vale
     fora do espelho sem internet; `pdv.vale_exige_online`; o menor entre a nuvem e o estimado e o valor ajustado ao
     saldo; o vencido que pede `pdv.troca.fora_prazo`). Na v1/v2 (e no `venda.cancelada` v1) o `vale_id` sai nulo em
     todo pagamento, também no pagamento em vale removido (cancelado).
133. **Troca e devolução no caixa (Ctrl+T) e o vale impresso** (Fase 3, F3-B47; PDV 19.3, 23, 16.11; MD 4.5; SYNC 8.5,
     9.16; D87, D88, D91, D92, D93, D218, D219, D220, D222, D224, D226, D228; F3-Q20, F3-Q21, F3-Q22). Sem migração local
     (as tabelas são do F3-B46), sem pacote novo, sem chave nova (as do catálogo da nuvem: `pdv.dias_validade_cupom_troca`,
     `pdv.vale_compra_validade_dias`, `pdv.vale_exige_cliente_acima`, `pdv.troca_kit_parcial`, `pdv.vale_exige_conferencia`,
     `vendas.vale_frase_bloqueio`, `vendas.vale_rodape`, agora em `ChavesConfiguracao` e no `CatalogoRotulosConfiguracao`,
     que ganhou o tipo `Texto` para as frases) e **sem a `<Version>` subir**. O `Ctrl+T` só funciona com o
     `troca.registrada` v1 anunciado (`RecursoNuvem.TrocaR4`; a demonstração o tem sempre): até o F3-B53, um caixa de
     verdade bipa com "Ação indisponível (Ctrl+T Troca)", como antes. Na ordem padrão da barra (MD 7.8), o `Ctrl+T` (ordem
     8) entra e tira dela o `Ctrl+L`, que fica na tecla e no F1 (a loja reordena no ERP).
     - **Regras** (`Core/Vendas/Troca.cs`, `RegrasTroca`): o valor devolvido é o líquido pela **regra do restante**
       (`Arred2(VL×(D+q)/V) − Arred2(VL×D/V)`: devolver as unidades uma a uma soma exatamente o líquido da linha, critério
       23.3 nº 1) e o unitário é `Arred4(total/q)`; o devolvível desconta o já devolvido: com a resposta online, o da
       nuvem **mais** o das trocas daqui que ela ainda não tem (`DevolvidoNaoEnviadoAsync`: o `troca.registrada` pendente,
       enviando, em erro temporário ou recusado e não descartado; nunca menos que o das trocas daqui), porque a nuvem e o
       caixa contam devoluções diferentes; sem resposta, o das trocas daqui, e a projeção `vendas_status_pdv` com a
       devolução `total` zera o que pode voltar (a `parcial` que o caixa não explica vira aviso, "confira com o cliente o
       que já voltou"); a linha de casco cobrado não é oferecida nem aceita ("devolva
       pelo F11 › V", D219); o kit volta inteiro na mesma proporção em todos os componentes (conferida em produto cruzado,
       sem arredondar a divisão), ou por componente com `pdv.troca_kit_parcial`; o motivo é obrigatório; o vale acima de
       `pdv.vale_exige_cliente_acima` (> 0) pede o cliente. **Sem a venda de origem** (D92, D220): só vale (a resolução em
       dinheiro fica desabilitada) e o valor tem o **preço atual** do produto como teto. O destino (estoque ou avaria,
       F3-Q22) é o escolhido; o produto "só valor" (kit, produzido, serviço ou sem controle de estoque) nunca entra no
       estoque estimado, qualquer que seja o destino (D93).
     - **Permissões** (`ServicoVenda.PermissoesDaTroca`): `pdv.troca.realizar` sempre; `pdv.troca.fora_prazo` fora do prazo
       ou sem a venda de origem (D224: o Encarregado tem, o Supervisor de caixa não); `pdv.troca.devolver_dinheiro` no
       dinheiro (D91). Quem libera precisa ter **todas** as que faltam ao operador, senão "Liberação negada" (decisão de
       implementação: uma liberação só, sem pedir um PIN por permissão); a liberação grava a auditoria `liberacao` com o
       motivo. **A busca da venda também pede `pdv.troca.realizar`** (revisão de segurança D63 do PR-26: pelo CPF/CNPJ, a
       busca trazia o histórico de compras da pessoa, de todas as lojas, a quem não tem a permissão de troca): o Enter da
       busca (o cupom, o número ou o CPF/CNPJ) pede antes a liberação de quem a tem. A tela guarda essa liberação só
       para a busca daquele texto e, na gravação, só para a `pdv.troca.realizar` da venda achada por ela
       (`LiberacaoCobreTroca`: o PIN uma vez só na troca comum). Fora do prazo, sem a venda de origem ou em dinheiro, a
       gravação pede **outra** liberação, com "Troca de R$ …", porque o supervisor da busca não viu o valor nem a
       resolução; outro texto na busca pede outra liberação, e o Enter vazio (sem a venda de origem) a descarta. O serviço confere de novo na busca pelo CPF/CNPJ
       (`LocalizarVendasTrocaAsync` com a liberação; sem ela, "sem permissão") e a busca liberada grava a auditoria
       `liberacao` (entidade `trocas`) com o documento **mascarado** (`***.444.777-**`). A consulta em si fica na
       auditoria `consulta_cliente` que a nuvem já grava: a ação é **só do servidor** (`ACOES_AUDITORIA_SO_SERVIDOR`), e o
       caixa não inventa uma ação nova (o caixa antigo e a nuvem não a conheceriam); a busca só deste caixa pelo operador
       com a permissão não grava auditoria local. A 2ª via (o `VC…` na busca, `pdv.documento.reimprimir`) e o Enter
       vazio (sem a venda de origem, que pede as permissões na gravação) ficam fora desse portão.
     - **Localizar** (`LocalizarVendasTrocaAsync`): o `CT…` com o DV (`CodigoVale.ConferirCupomTroca`), o número de exibição
       `L01-C02-000123`, o número simples ou o CPF/CNPJ válido do cliente; primeiro no banco local (as vendas deste caixa;
       pelo CPF/CNPJ, as com o documento na nota ou do cliente cadastrado com ele, `VendasPorDocumentoAsync`, só com a
       projeção, sem a consulta do estado por venda), depois na nuvem (`BuscarVendasAsync`, 3 s), juntando as duas listas
       sem repetir; sem resposta, as daqui com o aviso; a lista mostra as achadas e o operador escolhe (com o CPF/CNPJ,
       até 20, decisão de implementação). Offline e sem a venda, segue "sem venda de origem" (F3-Q21). O `CT…` lido no campo da
       venda recebe "Cupom de troca: use Ctrl+T". Antes de trocar **e** de cancelar uma venda daqui, com internet, a
       consulta do estado (`GET /sync/consultas/vendas/:id/estado`, D222; sem resposta ou API antiga, segue com o que sabe):
       cancelada fora do caixa não troca; com devolução não se cancela.
     - **Gravação** (`RepositorioCaixa.RegistrarTrocaAsync`, um commit): a troca, os itens (o devolvível reconferido dentro
       da transação), o `troca.registrada` v1 (`FabricaEventosTroca`, dependência da sessão e da pessoa local) e, conforme a
       resolução, o vale com a emissão (`movimentos_vale` `emissao`, ligada ao evento) ou a saída da gaveta
       (`devolucao_troca`, com o `troca_id` e quem autorizou; o dinheiro na gaveta estimada é conferido antes). O código
       `VC…` sai de `sequencias_locais['vale']` dentro do mesmo commit, com o código da loja da ativação; os 4 dígitos
       (`ConferenciaVale.Gerar`, com `pdv.vale_exige_conferencia`) ficam só na memória para a impressão, e o
       `conferencia_hash` é calculado sobre o código final. O vale local nasce `criado_localmente`, saldo 0 e versão 0 (o
       estimado conta a emissão; a purga não o apaga até a nuvem confirmar); no payload o `saldo` é o valor (a linha que a
       nuvem cria). Validade = hoje + `pdv.vale_compra_validade_dias` (90, D87).
     - **Troca imediata:** o crédito (`CreditoTrocaPendente`: o vale, o código e os dígitos) fica **só na memória**; a venda
       seguinte paga com o mesmo vale sem pedir os dígitos (o código vem preenchido no diálogo do vale; **só para o operador
       que fez a troca**: o crédito guarda o `OperadorId`, e outro operador no caixa digita os dígitos do vale impresso) e
       o vale sai impresso depois do cupom, com o restante como saldo; se a venda não chega ao fim (cancelada, nova troca,
       fechamento do caixa), o vale sai com o saldo inteiro, e a **saída do app** com o crédito na memória (Alt+F4, a
       atualização) é segurada: o vale sai impresso antes e a tela pede para sair de novo. Usado por inteiro, o vale não
       sai impresso (não há saldo), e a venda paga com ele **não se cancela no caixa**
       (`MensagemVendaComCreditoSemVale`, reconferida na transação do cancelamento): pelo ERP, que cancela o vale e emite
       outro (sem "gerar novos dígitos", D226). Com queda de energia antes da impressão, vale a regra do vale perdido
       (cancelar e emitir outro, F3-B48/F3-B50). **O papel nunca sai com mais que o saldo livre** (revisão de segurança
       D63 do PR-26): toda impressão do crédito (`ImprimirCreditoPendenteAsync`) usa o menor entre o resto calculado e o
       saldo estimado do vale (`RepositorioVales.SaldoEstimadoAsync`, que já desconta os pagamentos das vendas abertas e
       suspensas deste caixa com ele), e o resto 0 não sai. Antes, a venda suspensa paga com o crédito deixava o vale ao
       portador com o valor inteiro no Ctrl+T, no F11 › C, no fechamento ou na saída, e outro caixa sem internet o
       aceitaria. A alternativa (segurar o crédito na memória enquanto houver venda suspensa com ele) foi descartada: a
       saída do app e a troca seguinte precisam imprimir de qualquer jeito, e seriam mais caminhos para conferir. Se a
       venda suspensa for cancelada depois, o saldo dela volta ao vale na nuvem, mas o papel mostra o livre da hora da
       impressão (ou nenhum, com tudo na suspensa): o vale sem papel se cancela e se emite outro (F11 › C › 3 ou ERP ›
       Vales). O que ficou retido vira aviso ao operador (`MensagemCreditoEmParteNaSuspensa`, `MensagemCreditoTodoNaSuspensa`)
       no Ctrl+T, no F11 › C, na troca seguinte e no fechamento; na saída do app, a mensagem diz o valor impresso
       ("com o saldo livre (R$ …)") ou que nada saiu. O **Del do pagamento** com o vale de uma troca deste caixa que nunca
       entrou na fila de impressão (e que não é mais o crédito na memória) avisa que o valor voltou a um vale sem papel nem
       dígitos (`MensagemCreditoSemPapelRemovido`). O Del não é recusado: a venda suspensa precisa sair para o caixa
       fechar, e o cancelamento no caixa exige a remoção do pagamento em vale antes. O 404
       com detalhes da nuvem para o vale ainda local cai no espelho **só** com o `troca.registrada` dele a caminho
       (pendente, enviando ou em erro temporário); a troca recusada pela nuvem, ou o vale que não é daqui, continua "Vale …
       não encontrado". A `pdv.vale_exige_online` não barra o vale do crédito deste operador (o caixa acabou de emiti-lo).
       **Dependência `{troca}` (SYNC 8.5):** a venda declara uma para **cada** vale pago que veio de uma troca deste caixa
       ainda não refletida na nuvem (o crédito da troca imediata, o vale-troca impresso usado depois, o restante impresso),
       para a nuvem segurar a venda até a troca ser aplicada.
     - **Vale impresso** (`Hardware/Impressora/LayoutVale.cs`): a loja, o título, o Code128 do `VC…`, valor, saldo,
       validade, emissão, cliente, operador, os 4 dígitos e as frases da loja, em 48 ou 32 colunas; trabalho `vale` na
       `fila_impressao`; **sem impressora configurada, o trabalho fica `pendente`** (não `cancelado`, como os outros
       documentos), para o F7 da Central › 3 Impressora e gaveta imprimi-lo quando a impressora for configurada. A 2ª via
       (`ReimprimirValeAsync`: o `VC…` lido na busca do Ctrl+T; `pdv.documento.reimprimir` ou a liberação, auditoria
       `reimpressao` com o código e nunca os dígitos) sai do **conteúdo original da fila** com a marca "*** 2ª VIA ***"
       (trabalho `vale_2via`, D226), **só do vale que não saiu** (o original ou uma 2ª via já `impresso` recusa: o vale
       impresso e perdido se cancela e se emite outro) e substitui o original pendente ou com falha (fica `cancelado`, para
       o F7 não imprimir o mesmo vale duas vezes); sem impressora, a 2ª via também fica pendente para o F7. O conteúdo dos
       dois tipos é apagado no fechamento da sessão (o impresso e o substituído) e na abertura e no fechamento para o de
       mais de 7 dias (o que não saiu fica `cancelado`); depois disso, a 2ª via responde "cancele
       o vale e emita outro com o saldo". Os dígitos não vão a log, auditoria, evento nem pacote de suporte.
     - **Estoque estimado e cancelamento:** o `SaldosEstimadosAsync` soma os itens com destino "estoque" do
       `troca.registrada` ainda não refletido (nunca avaria nem "só valor"); a venda com troca (local, projeção ou online)
       **não se cancela no caixa** (`MensagemVendaComTroca`, D228; reconferido dentro da transação do cancelamento); se o
       cancelamento chegar mesmo assim, o estimado devolve o vendido menos o devolvido (F3-B44).
     - **Fechamento e recuperação:** `qtd_trocas` e `total_vales_emitidos` no resumo do turno (`caixa.fechado`), no resumo
       diário e no comprovante; na troca imediata o vale conta uma vez, pelo restante (o usado nas vendas da sessão sai do
       total). A `ReidratacaoLocal` recria a troca, os itens, a emissão (ligada ao evento), a saída da gaveta e a linha local
       do vale, sem duplicar.
     - **Tela** (`DialogoTrocaViewModel`, `VendaView`): busca (Enter; o `VC…` lido ali pede a 2ª via), lista das
       vendas, itens com quantidade, valor e avaria por linha, produto sem origem (Insert), o **campo Cliente** do vale
       (CPF/CNPJ, nome ou código de um cliente ativo do espelho; vazio, o da venda de origem; achada pelo CPF/CNPJ de um
       cliente cadastrado, a venda sem cliente já leva esse), motivo e a resolução por `Ctrl+1` troca imediata, `Ctrl+2` vale e
       `Ctrl+3` dinheiro (decisão de implementação, sem tecla no MD 7.8); só sem venda aberta.
     - **Compatibilidade:** o caixa instalado (0.13.0, 0.14.0, 0.14.1) não conhece o Ctrl+T nem o tipo; nada entra no
       anúncio da nuvem (F3-B53).
     Testes: `TrocaTests` (Core: a regra do restante, o já devolvido, o valor adulterado, o prazo, sem origem só vale com o
     teto do preço, o casco, o kit inteiro e parcial, a proporção torta recusada, cancelada, motivo e cliente); `LayoutValeTests` (48 e 32 colunas, sem
     a conferência, a 2ª via com os mesmos dígitos); `ContratoTrocaTests` (as três fixtures compartilhadas e o hash, as
     dependências); `TrocaDadosTests` (o conteúdo do vale apagado no fechamento e em 7 dias; a 2ª via só do que não saiu, substituindo o
     original); `RecuperacaoTests` (a troca
     com vale e com dinheiro reidratada sem duplicar); `TrocaCaixaTelasTests` (vale impresso usado na venda seguinte com a
     dependência `{troca}`, sem os dígitos no evento nem na auditoria, a troca acima do devolvido barrada no banco, estoque
     estimado (e a venda trocada cancelada devolvendo só o resto), cancelamento barrado, resumo, a 2ª via recusada para o
     impresso e a do que falhou, e limpeza; troca imediata com a dependência, o restante impresso, a avaria fora do
     estimado, o resumo diário, o comprovante e o `caixa.fechado`; o crédito impresso ao cancelar a venda, ao sair do app,
     sem os dígitos para outro operador, aceito com `pdv.vale_exige_online` sem nuvem e, usado por inteiro, barrando o
     cancelamento; o diálogo com o cliente pelo campo Cliente e a liberação, o CPF achando a venda daqui sem nuvem, sem
     origem só vale (Ctrl+3 recusado, Insert com o teto) e a 2ª via pelo `VC…`; os dígitos fora do log e do pacote de
     suporte; dinheiro com a liberação e a saída da gaveta; sem origem só vale, o
     Supervisor negado e o Encarregado liberando; o Ctrl+T com e sem o recurso; da revisão D63 do PR-26: a busca pelo
     CPF sem `pdv.troca.realizar` recusada no serviço, a liberação pedida antes da busca, a auditoria com o documento
     mascarado e a gravação com a mesma liberação; a liberação da busca que não serve à troca sem a venda de origem nem à
     devolução em dinheiro, que pedem outra com o valor; e o crédito usado na venda suspensa impresso só com o saldo
     livre, ou não impresso quando todo comprometido, com o aviso, a mensagem da saída e o Del avisando do vale sem
     papel); `TrocaOnlineTelasTests` (com a nuvem
     dublê: o devolvido da nuvem na conta da troca e o cancelamento barrado; a venda cancelada no ERP; sem resposta e o 404
     da API antiga seguindo com o aviso, sem barrar o cancelamento; a nuvem mais a troca daqui ainda não enviada; o vale
     novo no 404 só com a troca a caminho; sem resposta, a projeção total zerando e a parcial avisando). A auditoria grava a entidade `trocas` (o rótulo
     "Trocas" no filtro do ERP, `packages/shared/src/auditoria.ts`). Fora deste bloco: as operações avulsas
     de vale (F3-B48), o cupom de troca impresso e o Ctrl+Shift+T (F3-B49), o ERP (F3-B50) e o anúncio (F3-B53).
134. **Operações de vale avulsas no caixa (F11 › C)** (Fase 3, F3-B48; PDV 23, 28.2; MD 4.5; SYNC 9.17, 14.4; D212,
     D226, D227; D97 = F3-Q26 (A), as três operações no caixa, decidida pelo dono). Sem migração (local e
     Drizzle), sem pacote novo, sem chave nova, a API intocada e **sem a `<Version>` subir**. A opção "C Vales" do F11
     (a tecla `C`, livre na PDV 28.2) só aparece com algum dos três tipos anunciados, e **cada operação abre pelo recurso
     do próprio tipo** (`RecursoNuvem.ValesR4` = `vale.emitido` v1, `ValeUtilizadoR4`, `ValeCanceladoR4`; a demonstração
     tem os três): até o F3-B53, um caixa de verdade não mostra a opção, a tecla `C` responde "Opção indisponível nesta
     versão." e o serviço recusa as três (`MensagemValesIndisponivel`). Só sem venda aberta e com o caixa aberto.
     - **Emitir** (`pdv.vale.emitir`, do catálogo do F3-B3, agora em `PermissoesPdv.ValeEmitir`; o Supervisor de caixa
       e o Encarregado têm): o valor (> 0, centavos), o **motivo** obrigatório (até 255; o vale não tem a coluna, então
       ele vai na auditoria `criar` da entidade `vales`, decisão de implementação), o cliente acima de
       `pdv.vale_exige_cliente_acima` (> 0). O `VC…` sai da mesma sequência local do F3-B47 (`sequencias_locais['vale']`, o código da loja da ativação), validade = hoje + `pdv.vale_compra_validade_dias`,
       os 4 dígitos com `pdv.vale_exige_conferencia` só na memória até a impressão (o `conferencia_hash` no banco). O vale
       local nasce `criado_localmente`, saldo 0 e versão 0, com `origem_tipo = 'manual'`, tipo `vale_compra`, o terminal e
       a hora da emissão; impresso pelo layout do F3-B47 com o título **"VALE-COMPRA"** (`LayoutVale.TituloCompra`,
       trabalho `vale` da fila; sem impressora, fica pendente para o F7, D226). Um crédito de troca imediata pendente sai
       impresso antes. `vale.emitido` v1 (`FabricaEventosVale.ValeEmitido`), com a dependência da sessão e da pessoa local.
     - **Resgatar em dinheiro** (`pdv.troca.devolver_dinheiro`; o vencido também pede `pdv.troca.fora_prazo`): o vale é
       lido como no pagamento (F3-B46): a consulta online (online vale o menor entre o disponível da nuvem e o estimado do
       espelho; a linha local já cancelada continua cancelada), sem resposta o espelho (recusado com
       `pdv.vale_exige_online`), o bloqueio pelos erros nos dígitos (D227) e a situação (o cancelado e o zerado não; o
       vencido sim). **O vale que este caixa emitiu e a nuvem ainda não tem** (o `troca.registrada` da troca dele, ou o
       `vale.emitido` do avulso, pendente, enviando ou com erro temporário: `RepositorioCaixa.ValesEmitidosNaoRefletidosAsync`)
       segue pelo espelho no 404 da consulta, no resgate e no pagamento, e nem `pdv.vale_exige_online` o recusa (só
       existe neste caixa: nenhum outro o tem para usar ao mesmo tempo; vale também para o da troca no pagamento, que
       antes a chave recusava); o recusado pela nuvem continua "não encontrado". Assim o substituto do vale perdido se usa
       na hora, mesmo online. **O crédito da troca imediata que ainda não saiu não se resgata** (como não se cancela: ele
       sairia impresso depois com o valor inteiro), na leitura e na confirmação. O valor vai até o saldo e até o
       **dinheiro estimado da gaveta** (senão "faça um reforço antes"). As permissões saem da situação da leitura, e a
       confirmação confere de novo a validade com a data de agora: se o dia virou e o vale venceu (ou o contrário), recusa
       e pede uma leitura nova (a liberação de fora do prazo, D88, não seria pedida). Os 4 dígitos: **online, pela reserva
       da nuvem** (SYNC 14.4: `POST …/reservar` com uma venda nova e o `pagamento_venda_id` = o id do movimento de
       utilização; o `CONFERENCIA_INVALIDA` conta na `vales_tentativas` como no pagamento); offline, contra o resumo do
       espelho. **Sem resposta da reserva** (a consulta respondeu), como no pagamento: o espelho, recusado com
       `pdv.vale_exige_online` (salvo o vale da troca a caminho), e em qualquer recusa (a chave, os dígitos, o vale fora
       do espelho, a gravação que falha) a reserva tentada sai por garantia. Um commit grava o movimento `utilizacao`
       (−valor) e a saída da gaveta `devolucao_troca` **sem troca** (observação "Resgate do vale VC…", quem autorizou),
       com o `vale.utilizado` v1 (`saldo_local_antes` = o saldo lido; dependências da sessão, do vale e da troca a
       caminho); a gaveta abre. **A reserva fica até a nuvem confirmar o `vale.utilizado`** (decisão de implementação;
       a feita e a tentada sem resposta): o handler dele não consome reserva (só a venda consome), e liberá-la logo depois
       da gravação mostraria o saldo inteiro aos outros caixas online enquanto o evento não chega (o envio só é agendado:
       a fila acumulada de quando o caixa estava offline ou a rede que cai alongam a janela, e o dinheiro sairia duas
       vezes antes do alerta `VALE_SALDO_NEGATIVO`). O caixa a libera (`DELETE …/reservas/:id`) na leitura de vale seguinte
       (resgate, cancelamento ou pagamento) depois da confirmação; a do evento recusado, ou com o app fechado antes, expira
       sozinha em 10 min, contando o valor duas vezes no disponível nesse intervalo (o lado conservador).
     - **Cancelar** (`pdv.troca.realizar`): **só o vale emitido neste terminal desde a abertura da sessão aberta**
       (`RegrasValeAvulso.ValidarCancelamento`; o de outro caixa, o do ERP e o de uma sessão anterior: "cancele pelo
       ERP"), nunca o crédito da troca imediata que ainda não saiu, nem o já cancelado, usado ou expirado (com a nuvem
       respondendo, também o que ela já cancelou). O motivo é obrigatório. Um commit grava a linha local já `cancelada`
       (o próximo uso recusa: resgate, cancelamento e pagamento), o movimento `cancelamento` de −saldo (só com saldo;
       o saldo é o menor entre o da nuvem e o estimado) e o `vale.cancelado` v1 (o objeto `vales` com as colunas do
       cancelamento e o `saldo_local_antes`; dependência do vale e da troca a caminho). `cancelado_por` é quem liberou, ou
       o operador; o `usuario_id` do envelope e o do movimento `cancelamento` são o operador que executou (SYNC 7.3), e
       com a liberação os dois aparecem na nuvem. **O vale em uso não se cancela** (revisão de segurança D63 do PR-26):
       com a nuvem respondendo e uma reserva ativa (o `disponivel` menor que o `saldo`: o vale numa venda aberta ou
       suspensa de outro caixa, ou deste, que ainda vai virar uso), a leitura e a gravação recusam com "O vale … está em
       uso agora (…): tente de novo depois que essa venda terminar." (`MensagemValeEmUso`); a gravação consulta a nuvem
       de novo, porque a reserva pode aparecer enquanto o operador digita o motivo. Antes, o cancelamento pelo saldo e o
       vale substituto davam o valor duas vezes (a mercadoria no outro caixa e o vale novo). Sem a nuvem, segue a regra
       de sempre: o saldo estimado pelo caixa, com o aviso "Sem conexão", só para o vale emitido aqui nesta sessão.
     - **O vale perdido** (o "Pronto" do bloco): cancelado com saldo e com a emissão disponível, a tela abre em seguida a
       emissão de um vale novo **com o saldo e o motivo "Substitui o vale VC…"** já preenchidos (Enter emite; Esc
       desiste). Sem "gerar novos dígitos" para o mesmo vale (D226).
     - **Permissões e liberação:** como na troca (decisão 133), quem não tem pede a liberação e quem libera precisa de
       **todas** as que faltam ("Liberação negada: … não tem a permissão …"); a liberação grava a auditoria `liberacao`
       com o motivo. Auditoria `criar`/`cancelar`/`liberacao` na entidade `vales`, localização "PDV › Vales"; os 4 dígitos
       nunca vão a log, auditoria, evento ou pacote de suporte.
     - **Resumo do turno e fechamento:** o vale avulso emitido na sessão entra em `total_vales_emitidos` do `Resumo`
       (`caixa.fechado`, resumo diário, comprovante) e o vale cancelado na mesma sessão sai da soma (o da troca também);
       a linha do comprovante passa a "Vales emitidos:" (era "Vales-troca emitidos:") e aparece também sem troca. O
       resgate entra na gaveta como a devolução de troca (`devolucao_troca`).
     - **A venda paga com o avulso que a nuvem ainda não tem** declara o vale como dependência do `venda.finalizada`
       (SYNC 8.5, como a troca do vale do F3-B47): o `vale.emitido` retido segura a venda.
     - **Recuperação:** a `ReidratacaoLocal` recria a linha local do vale do `vale.emitido` (`RecriarLinhasValeAsync`, a
       mesma da troca), cancela a linha do `vale.cancelado` e liga ao evento os movimentos dos três (a utilização e a
       saída da gaveta do `vale.utilizado`), sem duplicar.
     - **Tela** (`DialogoValesViewModel` e `DialogoValeAvulsoViewModel`, `VendaView`): o menu com `1` Emitir, `2`
       Resgatar e `3` Cancelar (só as disponíveis visíveis; a indisponível responde "Opção indisponível nesta versão.");
       o formulário em um passo (emitir: valor, cliente, motivo) ou em dois (o código, Enter; depois os dígitos e o valor,
       ou o motivo; Esc volta ao código). A liberação pede o PIN e volta ao formulário.
     - **Compatibilidade:** o caixa instalado (0.13.0, 0.14.0, 0.14.1) não conhece o F11 › C nem os tipos; nada entra no
       anúncio da nuvem (F3-B53).
     Testes: `ValeAvulsoTests` (Core: as permissões de cada operação, a emissão, o resgate e o cancelamento só da
     sessão); `ContratoValeTests` (as três fixtures compartilhadas do `FabricaEventosVale`, as dependências e a emissão de
     outra origem recusada; o operador no envelope do cancelamento liberado); `RecuperacaoTests` (os três eventos
     reidratados sem duplicar); `ValeAvulsoTelasTests` (a emissão impressa com "VALE-COMPRA", os dígitos só no papel e o
     motivo na auditoria; o resgate pelo espelho com o erro dos dígitos contando, a gaveta, o resumo e o `caixa.fechado`;
     o resgate online pela reserva, liberada só depois da confirmação, e a reserva sem resposta recusada pela chave e
     pelos dígitos, com a tentada solta; o avulso ainda subindo pelo espelho no 404, no resgate e no pagamento, com a
     venda dependente do vale, e "não encontrado" depois de recusado; o cancelado aqui recusado no pagamento online
     antes de a nuvem aplicar, e o já cancelado no ERP; o vale com reserva ativa na nuvem recusado na leitura e na
     gravação do cancelamento, sem movimento nem evento, e cancelado depois que a reserva sai; o limite da gaveta, a validade que virou desde a leitura e o
     resumo diário só com o avulso; o vale perdido cancelado e substituído pela tela, recusado no resgate, no
     cancelamento e no pagamento, e o do ERP fora do cancelamento; as permissões, a liberação, o "Liberação negada" e o
     operador no movimento e no envelope do cancelamento; antes do anúncio nada existe, e só com o `vale.emitido` só a
     emissão); `TrocaCaixaTelasTests` (o vale da troca cancelado na sessão fora da soma do resumo e do `caixa.fechado`;
     o crédito pendente da troca imediata recusado no resgate). Fora deste bloco: o cupom de troca e o crédito do casco em vale (F3-B49), as telas de
     vales e o alerta no ERP (F3-B50) e o anúncio (F3-B53).
135. **Cupom de troca, comprovante da troca e o crédito dos cascos em vale** (Fase 3, F3-B49; PDV 19.3, 16.11, 10.12;
     SYNC 9.26; D86 = F3-Q15 (A) e D95 = F3-Q24 (A), decididas pelo dono). Sem migração (local e Drizzle), sem pacote
     novo e **sem a `<Version>` subir**; uma chave nova lida pelo caixa (`pdv.imprime_cupom_troca`, booleana, padrão Não,
     com o rótulo "Imprime cupom de troca" na Central › Configurações).
     - **Crédito dos cascos em vale (F11 › V, destino `vale`):** com o caixa livre (sem venda aberta) e o
       `vasilhame.movimentado` v2 anunciado (`RecursoNuvem.ComodatoR4`; na demonstração, sempre), o F3 do diálogo dos
       vasilhames passa a girar entrada → baixa do comodato (com a chave ligada) → **crédito em vale** → entrada. O valor é
       a quantidade (inteira, 1 a 9.999) × o **preço atual do casco** (o de varejo ou o da promoção vigente,
       `MotorPreco.PrecoSemQuantidade`), arredondado a centavos (`CreditoCascos` no Core); o casco sem preço é recusado. O
       teto e a liberação são os da D38: sem `pdv.venda.desconto_total`, sempre o supervisor; com ela, só acima de
       `pdv.desconto_cascos_max_sem_supervisor` (padrão R$ 50,00 por operação; 0 = sem teto), e quem libera precisa ter a
       permissão. O cliente é opcional (obrigatório acima de `pdv.vale_exige_cliente_acima`, como no vale avulso) e vai
       ao vale e à devolução. **Um commit** grava a devolução (`movimentos_vasilhame` com destino `vale` e o `vale_id`), a
       linha local do vale (`vale_compra`, `origem_tipo = 'manual'`, sem origem, `criado_localmente`, saldo 0, versão 0,
       o código `VC…` da mesma sequência local do F3-B47, validade = hoje + `pdv.vale_compra_validade_dias`, os 4 dígitos
       com `pdv.vale_exige_conferencia`), a emissão (`movimentos_vale` com o id do evento), o
       `vasilhame.movimentado` **v2** com `vales` e `movimentos_vale` (`FabricaEventosCaixa.VasilhameMovimentado`, que
       confere o vale e a emissão contra a devolução) e a auditoria `criar` (+ `liberacao`) na entidade `vales`
       ("PDV › Vales"). O vale sai impresso pelo layout do F3-B47 com o título "VALE-COMPRA" (sem impressora, fica
       pendente para o F7, D226), entra no `total_vales_emitidos` do resumo (o fechamento conta os vales `manual` do
       terminal na sessão) e conta como "a caminho" (`ValesEmitidosNaoRefletidosAsync`) até a nuvem ter o evento: a venda
       paga com ele declara a dependência e o 404 da consulta online passa ao espelho, como o vale avulso. Sem o recurso
       (um caixa de verdade antes do F3-B53) o destino não existe na tela nem no serviço (`MensagemCascosEmValeIndisponivel`);
       com a venda aberta, o F11 › V continua descontando os cascos na venda (D38). A quantidade volta a 1 só quando o
       F3 chega ao vale; buscar o cliente (ou trocar o casco) depois de digitar a quantidade não mexe nela.
     - **Cupom de troca (D95):** só a pedido: **Ctrl+Shift+T** (`AcoesAtalho.CupomTrocaUltima`) imprime o da última venda
       paga desta sessão, e a Gestão de vendas (F12) ganha o botão e a tecla Ctrl+Shift+T para a venda escolhida (a
       cancelada não tem cupom). A pedido, segue a reimpressão (PDV 22.1): `pdv.documento.reimprimir` ou a liberação do
       supervisor (o pedido atendido fecha e o cupom sai), com a auditoria `reimpressao` (documento `cupom_troca`; "PDV ›
       Venda" ou "PDV › Gestão de vendas"; quem pediu, quem liberou e o motivo). Com
       `pdv.imprime_cupom_troca` ligada, sai sozinho depois do cupom da venda (o padrão é Não), sem auditoria. O portão é o mesmo do Ctrl+T (`RecursoNuvem.TrocaR4`, o `troca.registrada`): até o anúncio a tecla bipa com
       "Ação indisponível", o botão some, o serviço recusa (`MensagemTrocaIndisponivel`) e a chave não imprime nada. O
       layout (`LayoutCupomTroca.CupomTroca`, trabalho `cupom_troca` da fila) traz a loja, o número da venda e a data, os
       itens com a quantidade e a unidade **sem nenhum preço** (sem os cascos), o Code128 do `CT…`
       (`CodigoVale.MontarCupomTroca(loja, caixa, número)`, o mesmo que o Ctrl+T reconhece e acha a venda) e "Válido para
       troca até" = dia operacional da venda + `pdv.dias_validade_cupom_troca`.
     - **Comprovante da troca:** toda troca registrada imprime uma via (`LayoutCupomTroca.ComprovanteTroca`, trabalho
       `troca_comprovante`) com a venda de origem (ou "sem a venda", D224), os itens devolvidos com o valor, o total, o
       destino do crédito ("Vale-troca", "Dinheiro" ou "Troca imediata"), o código do vale (nunca os 4 dígitos, que só existem no vale), o cliente, o motivo, o operador
       e quem liberou. A falta de impressora vira aviso, sem desfazer a troca.
     - **Recuperação:** a `ReidratacaoLocal` recria do `vasilhame.movimentado` v2 a devolução, a linha local do vale e a
       emissão ligada ao evento, sem duplicar.
     - **Compatibilidade:** o caixa instalado (0.13.0, 0.14.0, 0.14.1) não conhece o destino nem as teclas; a v1 continua
       sendo o que o caixa envia sem o `ComodatoR4`, e nada entra no anúncio da nuvem (F3-B53).
     - **Não coberto na sessão:** o Code128 do `CT…` (20 caracteres) no módulo 2 passa da largura útil de uma bobina de
       58 mm (~384 pontos); na de 80 mm cabe. Fica no roteiro do primeiro caixa (impressora real de 58 mm, com a leitura
       pelo leitor do Ctrl+T), como o spooler e o Windows de verdade.
     Testes: `CreditoCascosTests` (Core: o valor, o teto e a permissão, a quantidade); `ContratosEventosTests` (a fixture
     compartilhada `vasilhame.movimentado.vale.payload.json` gerada pela fábrica, e as recusas do vale fora da
     devolução); `RecuperacaoTests` (a devolução em vale reidratada); `LayoutCupomTrocaTests` (o cupom e o comprovante em
     48 e 32 colunas, sem preço no cupom, o código conferido pelo `ConferirCupomTroca`); `CascosEmValeTelasTests` (o F11 ›
     V → F3 → vale de 6 cascos = R$ 15,00 com o evento v2, o vale impresso conferido pelo `ConferirVale`, a auditoria e o
     `total_vales_emitidos`; os 6 cascos digitados antes de buscar o cliente continuam 6 (R$ 15,00 e o `pessoa_id` no
     evento); 21 cascos acima do teto liberados pelo supervisor; o casco sem preço recusado sem gravar nada; sem o
     recurso ou com a venda aberta, nada; o Ctrl+Shift+T e a Gestão de vendas imprimindo o cupom que o Ctrl+T lê e acha
     a venda, com a auditoria `reimpressao` de cada localização; sem `pdv.documento.reimprimir`, o supervisor liberando
     antes de qualquer impressão, nas duas; o comprovante com o destino de cada resolução; a chave ligada imprimindo com
     a venda; antes do anúncio, a tecla bipando e nada impresso).
136. **Baixa interna no caixa (avaria e consumo na loja)** (Fase 3, F3-B52; PDV 16.14, 13.3, 21.2, 21.6; SYNC 9.7; D102,
     D232 a D237). Sem migração (local e Drizzle), sem pacote novo, sem chave nova e **sem a `<Version>` subir** (a R4 é do
     F3-B53). A forma `consumo_interno` ("Avarias", "Baixas de utilização em loja") é uma forma de pagamento com regras
     próprias (`FluxoPagamento.BaixaInterna`):
     - **Portão:** só com o `venda.finalizada` v3 anunciado (`RecursoNuvem.OndaR4`, o mesmo do vale;
       `FormaPagamentoInfo.BaixaInternaLiberada`), porque só a venda que nasce na v3 vira `BAIXA_INTERNA` no estoque da
       nuvem (F3-B51); sem ele, `Indisponivel`, como hoje. A trava de ativar a forma é no ERP (F3-B51, D237). A venda com a
       forma só sobe na v3 (`FabricaEventos` recusa a v1/v2; o `FinalizarAsync` força a v3 disponível ou recusa com
       `MensagemBaixaInternaSemV3`).
     - **No Core (`Venda.LancarBaixaInterna`):** sempre pelo **total**, sem mistura nos dois sentidos
       (`MensagemBaixaInternaMisturada`, conferida também na finalização), sem troco (`DaTroco` falso), sem gaveta, sem
       CPF nem cliente obrigatório. O **motivo** (3 a 255 sem as pontas, `ValidarMotivoBaixaInterna`) vai em
       `vendas.observacao` na mesma operação atômica (a `Observacao` entrou na foto do `Atomico`), e sai com o pagamento
       removido (Del). Recusas com o motivo na tela (`MotivoBaixaInternaRecusada`): desconto ou acréscimo **manual**
       ("Remova o desconto (ou o acréscimo) para lançar a baixa interna"), o preço do item **abaixado à mão**
       (`ReducaoPrecoManual` do Ctrl+F6 ou do preço digitado abaixo da tabela, que o Core já conta como desconto manual no
       teto: `MensagemBaixaInternaComPrecoReduzido`, "Volte o preço de tabela do item (Ctrl+F6)…"; revisão do bloco),
       casco emprestado, vazio trazido e crédito de casco; a promoção automática é aceita (só o `DescontoPromocao`, nunca o
       `DescontoItem`), o preço manual acima da tabela e o casco cobrado também (a nuvem dá a saída dele como
       `BAIXA_INTERNA`). O `LancarPagamento` comum recusa a forma (o motivo vai junto).
     - **Liberação:** `pdv.pagamento.consumo_interno` no `PermissoesParaLancar` (soma com a forma com senha; o supervisor
       precisa de todas). Liberada por faltar a permissão ao operador, vira a linha `consumo_interno` (da venda toda, item e
       % nulos; a ação passou de `ACOES_LIBERACAO_FASE3` para `ACOES_LIBERACAO_VENDA` no shared e entrou no
       `AcaoLiberacao`, conferidas pelo `eventos.conferencias.json`). Na forma de baixa com "exige supervisor" ou senha
       lançada por quem **tem** a permissão, a liberação é só da forma (o supervisor só precisou de
       `pdv.pagamento.forma_com_senha` e pode não ter a da baixa): a linha é `forma_pagamento`, como no pagamento comum
       (revisão do bloco). Nos dois casos, a auditoria `liberacao` do mesmo commit leva o **motivo da baixa** na descrição
       ("Baixa interna (Avarias) de R$ X liberada por Y: <motivo>") e no `depois` (`motivo_baixa`), ao lado do motivo que o
       supervisor digitou (o `motivo` da auditoria e da linha), como pede a PDV 16.14 item 4. Quem tem a permissão lança sem
       a linha e sem auditoria, mas informa o motivo, que fica em `vendas.observacao`. Nenhuma ação nova de auditoria.
     - **Tela:** a forma aparece na lista do F10 (com "(supervisor)" para quem não tem a permissão) e abre o diálogo da
       baixa (`DialogoBaixaInternaViewModel`: o valor de venda dos itens, o aviso da liberação, o campo do motivo; Enter
       lança e finaliza, Esc volta ao pagamento). **Vendedor e limite de valor:** com uma forma de baixa oferecida na loja
       (`BaixaInternaOferecidaAsync`), o `pdv.solicita_vendedor_finalizacao` sai do F10 e passa ao **primeiro pagamento que
       não seja a baixa** (`ConfereNoPrimeiroPagamentoAsync`), e o `ConferirLimiteValorAsync` passa a **todo pagamento que
       não seja a baixa** (`ConfereLimiteNoPagamentoAsync`), sempre antes da maquininha; a tela volta ao pagamento com
       "confirme o pagamento (Enter)", e o serviço confere o limite de novo no lançamento (defesa). O F10 e a tela de
       pagamento reaberta voltam a conferir o limite quando a venda já tem um pagamento que não é a baixa
       (`LimiteNoF10Async`): o Esc volta aos itens com o pagamento lançado, e sem isso o item incluído depois passaria do
       limite sem o supervisor (achado alto da revisão do bloco). A conferência repetida é idempotente pelo
       `LimiteValorLiberadoAte` (até o total já liberado, nada é pedido de novo). Sem a forma oferecida, nada muda.
     - **Comprovante:** `LayoutComprovanteVenda.GerarBaixaInterna` (1 via; "BAIXA INTERNA - NÃO É DOCUMENTO FISCAL" no
       topo e no rodapé, com hífen porque a página 860 não tem o travessão): a loja, a forma, o número, a data e a hora,
       o operador, quem liberou (`CabecalhoDocumento.LiberouBaixaInterna`: o supervisor do `autorizado_por_id` do próprio
       pagamento da baixa, ou "<operador> (com a permissão)"; nunca a linha de um pagamento apagado antes com Del, que fica
       na venda; também na reimpressão da baixa cancelada), o motivo e os itens com as quantidades, **sem preço, sem
       cliente/CPF, sem logotipo nem frase**.
     - **Fechamento e resumo:** a forma fica fora das `oferecidas` do `PrepararFechamentoAsync`, dos pagamentos do
       `ApurarAsync` e do `ApuracaoCaixa.Calcular` (as duas origens; não aparece nem com zero). O `ResumoDiario` ganha a
       linha "Baixa interna" (quantidade e valor de venda), fora do total, do ticket e das formas, e visível mesmo no
       fechamento cego (não compõe o esperado). A baixa **cancelada** sai também das canceladas do resumo diário (o
       `VendaResumo` leva os pagamentos estornados só para reconhecê-la: na cancelada não sobra aprovado), como o ERP a tira
       do `VENDA_CANCELADA` (F3-B52b). O `ResumoTurno` do `caixa.fechado` (e a leitura do fechamento) não muda de propósito:
       continua contando a baixa nas vendas e, cancelada, nas canceladas, e a nuvem concilia com "Baixas internas: N" no
       resumo da sessão (F3-B52b).
     - **Cancelamento:** `RegrasEstorno.Opcoes` dá só `credito_cancelado` ("Cancelar a baixa (nada sai da gaveta)"): sem
       movimento de caixa; a nuvem devolve a mercadoria pelo `ESTORNO_BAIXA_INTERNA` (F3-B51).
     - **Troca:** a venda de origem paga só com a forma é recusada (`RecusaTroca.BaixaInterna`: "Baixa interna não tem
       troca; para desfazer, cancele a baixa"), já na escolha da venda: a local pelos pagamentos, a da nuvem pelo campo
       novo `baixa_interna` da busca (README da API › decisão 277; a API anterior não o manda, e a venda segue comum).
     - **Compatibilidade:** o caixa instalado (0.13.0, 0.14.0, 0.14.1) esconde a forma (fora do `TiposDaFase`) e ignora o
       campo novo da busca; nada muda nele. Até o anúncio da v3 (F3-B53) nenhum caixa oferece a forma.
     - **Recuperação:** a venda reidratada da nuvem traz o `vendas.observacao` (a `ReidratacaoLocal` grava as colunas do
       payload), e o motivo volta com ela, com o `autorizado_por_id` do pagamento e a linha de liberação
       (`RecuperacaoTests.Baixa_interna_v3_reidratada_volta_com_o_motivo_e_quem_liberou`).
     Testes: `BaixaInternaTests` (Core: o portão, o total, a mistura nas duas ordens, cada recusa, o preço abaixado à mão
     recusado e o acima da tabela aceito, a promoção automática aceita, o motivo nas bordas e na remoção, a liberação
     `consumo_interno` e a `forma_pagamento`, o cancelamento sem gaveta, a troca recusada, o fechamento pelas duas origens,
     o resumo e a baixa cancelada fora das canceladas); `LayoutComprovanteTests` (o comprovante da baixa sem preço e sem
     CPF); `BaixaInternaTelasTests` (a "Avarias" pelo teclado com o supervisor e o motivo, a v3 com a observação e a linha
     `consumo_interno`, o motivo da baixa na auditoria da liberação, o comprovante e o fechamento sem a forma; o
     cancelamento sem movimento de caixa, a troca recusada e a baixa cancelada fora do resumo diário; o limite que sai do
     F10 para o pagamento comum e o Esc com um pagamento lançado que não o contorna; pelo teclado, com o vendedor na
     finalização ligado, a baixa sem vendedor e a venda comum com o vendedor e o limite na tela de pagamento; quem tem a
     permissão "(com a permissão)" mesmo com a linha de um pagamento apagado, e a forma com senha liberada por quem só tem
     `forma_com_senha` gravando `forma_pagamento`; sem a v3 anunciada, a forma escondida); `TrocaOnlineTelasTests` (a
     baixa de outro caixa achada na busca online recusada na escolha, e a API antiga sem o campo seguindo comum);
     `ContratosTests` (o `baixa_interna` ausente chega nulo); `RecuperacaoTests` (a baixa reidratada com o motivo).
     **Não coberto na sessão:** a impressão real do comprovante e o roteiro da Treino (F3-B53).

137. **A migração local que falha volta sozinha e a volta à versão anterior pelo Restaurar backup, sem o Velopack**
     (Fase 3, F3-B52c; PDV 32.5, 32.6; SYNC 22.2; D240). Sem migração (local e Drizzle), sem pacote novo, sem chave nova e
     **sem a `<Version>` subir** (a R4 é do F3-B53). A parte do PR-22 que a R4 não pode esperar (README da API › decisão
     279 traz a versão mínima, marcada na VPS):
     - **Migração que falha** (`InicializadorBanco`): com banco anterior e migração pendente, o caixa já fazia a cópia
       `antes-migracao` (pela API de backup online do SQLite); agora, se o `MigrateAsync` lança, ele fecha as conexões,
       devolve o banco pela própria cópia (`DevolverBancoDaCopia`: cópia num temporário `.voltando-*` na pasta do banco,
       `integrity_check` nele antes de qualquer troca, o `-wal` e o `-shm` do banco apagados, o temporário no lugar do
       `pdv.db`) e lança `MigracaoBancoFalhouException` (as migrações pendentes, a cópia e se a volta deu certo). O
       `ShellViewModel` mostra **"A atualização do caixa não deu certo"**: "Nada foi perdido: o banco do caixa voltou a
       ser o de antes da atualização. Instale de novo a versão anterior do GenesisPDV …", com o endereço das versões
       anteriores (os Releases do GitHub) e da página de download, e a pasta do log do dia, onde ficam a migração, o erro
       e a cópia. Abrir de novo a versão nova tenta outra vez, com outra cópia e a mesma volta. Nenhuma venda se perde: a
       falha é antes do login; a fila de envio volta inteira, e a saída não faz backup (o banco não passou pela
       inicialização neste processo). Se nem a volta der certo (disco cheio, arquivo preso), a mensagem manda chamar o
       suporte com o caminho da cópia. O banco novo (sem banco anterior) não tem cópia e segue o erro de sempre.
     - **Volta depois de atualizar bem** (`RestaurarBackupViewModel`; Central › 3 Impressora e gaveta › F9, ou a
       restauração automática): na cópia "antes de atualizar o banco", o **F2 "Voltar à versão anterior"** (o rodapé e
       uma linha na lista avisam, os dois acompanhando a linha escolhida pelas setas) faz a mesma conferência, a mesma liberação e a mesma restauração (a auditoria
       `restaurar` com "volta à versão anterior" e `volta_de_versao`), mas **fecha** o programa em vez de reabrir
       (`ShellViewModel.Encerrar`; reabrir esta versão migraria de novo). Com a fila de envio vazia, a confirmação é
       `VOLTAR`; com eventos ainda não enviados (ou o banco em uso ilegível), só com a confirmação do suporte:
       `VOLTAR <n> SUPORTE` (`VOLTAR SUPORTE` sem a contagem). As vendas já enviadas voltam da nuvem pela re-hidratação
       quando a versão anterior abrir (a restauração fica pendente para o handshake, SYNC 22.1/22.2); as não enviadas
       ficam na cópia `antes-restauracao`. O Enter comum na mesma cópia continua sendo a restauração que reabre. O
       caminho preferido continua sendo uma versão corrigida por cima; o roteiro está em
       `docs/implantacao/roteiro-volta-versao-pdv.md`, com a ordem: com a mínima marcada, o `implantar.sh pdv minima
       <X.Y.Z> --desfazer` antes de voltar um caixa (senão a reinstalação do instalador anterior não ativa).
     - **A cópia de antes da atualização fica até a migração seguinte** (`BackupLocal.AplicarRetencao`): a retenção da
       PDV 32.5 apagava o `antes-migracao` depois de 7 dias (ele quase nunca é o mais novo da semana, com o periódico e o
       do fechamento depois dele), e um defeito achado no décimo dia ficava sem volta. Agora o `antes-migracao` **mais
       novo** da pasta fica fora da retenção, como o `antes-restauracao` (sem ocupar o lugar do semanal da semana dele);
       o de uma migração antiga segue a regra comum assim que a seguinte grava outro. A volta é sempre para a versão de
       antes da última atualização; sem a cópia (apagada à mão), só a versão corrigida por cima.
     Testes: `VoltaMigracaoTests` (Data: a migração que falha de propósito na primeira pendente e no meio de duas, com o
     banco igual ao da cópia, a fila pendente, as migrações que a versão anterior conhece, a segunda abertura com a mesma
     volta e a migração normal depois de corrigido, com as pendentes calculadas pelo próprio EF (uma migração local nova
     depois da `TrocasVales` não quebra o teste); a troca do arquivo sem o `-wal` antigo; a cópia que não confere sem
     tocar no banco); `BackupLocalTests` (a cópia de antes da atualização guardada por 60 dias de backups periódicos, sem
     tomar o lugar do semanal, e apagada pela regra comum depois da atualização seguinte); `VoltaVersaoTelasTests` (App:
     a tela da atualização que falhou com o banco devolvido e a cópia; o texto da volta que também falhou, "chame o
     suporte" com o caminho da cópia, sem "Nada foi perdido"; o F2 só na cópia de antes da atualização, abaixo de um
     backup mais novo, com a linha do F2 e o texto do rodapé na tela acompanhando as setas; o `VOLTAR <n> SUPORTE` com
     evento pendente, o Esc que desfaz o modo da volta, o `VOLTAR` com a fila vazia, o programa fechado sem reabrir e a
     auditoria). **Não coberto na sessão:** a volta com o
     PDV da tag `pdv-v0.14.0` re-hidratando eventos v3 que ele não conhece (fica para o ensaio da R4, F3-B53: a matriz de
     compatibilidade roda os testes da própria tag, que não enviam v3), o `InicializadorBanco` com a própria volta
     falhando (o ramo `bancoDevolvido: false`: sem como fazer o `DevolverBancoDaCopia` falhar de propósito no meio do
     `InicializarAsync` sem mexer no código de produção; o texto da tela é coberto), e o Windows de verdade (o arquivo
     preso por outro processo na troca, a reinstalação do instalador anterior por cima).

138. **A release R4 (PDV 0.15.0): a versão, o ensaio, a atualização direta e o pre-release da Treino** (Fase 3, F3-B53;
     SYNC 17.5; PDV 32.6; D242, D282, D284; README da API › decisão 280, do ERP › decisão 126). Sem migração (local e
     Drizzle), sem pacote novo e sem chave nova: a `<Version>` sobe para **0.15.0** (`Directory.Build.props` e os
     exemplos do `GenesisPDV.iss` e do `gerar-instalador.ps1`), e a API desta árvore anuncia a onda R4 (o `venda.finalizada`
     `[1, 2, 3]`, o `vasilhame.movimentado` `[1, 2]` e os tipos novos na v1). Nada muda no código do caixa: as telas da
     onda já abriam pelo `RecursoNuvem.OndaR4` e pelos `RecursoDisponivel` de cada tipo.
     - **Atualização direta** (`AtualizacaoReleaseR4Tests`): o banco do 0.13.0 (que passa também pelas migrações da R3) e
       o do 0.14.x, cada um com a venda pendente na versão que ele grava (a v1 e a v2) e o último anúncio guardado, o
       `[1, 2]` da API desde a R3 (o caixa grava o anúncio como chega, e o 0.13.0 ligado à API da R3 também o tem), pela
       inicialização de verdade: a cópia "antes de atualizar o banco", as migrações da onda R4 (`PessoasLocais`,
       `CascosEmprestados`, `TrocasVales`) depois das da tag instalada e nessa ordem, as tabelas locais novas vazias, a
       venda pendente intacta (sobe igual, na versão dela) e o anúncio de antes guardado: até o primeiro handshake o caixa
       grava a v2 e abre a R3 (também o que veio do 0.13.0, com o espelho da R3 recém-migrado), e os recursos da R4 ficam
       fechados (decisão 96); com a v3 anunciada, abrem e a venda nova vai na v3.
     - **Ensaio** (`ReleaseR4E2ETests`, o sétimo caixa do `servidor.ts`): o handshake grava o anúncio da R4 (a v2
       continua); o "leve 3 pague 2" da lata cadastrado pelo ERP no próprio ensaio e descido no pull (o desconto da
       promoção no item), o cliente novo pelo F5 › Ins e 2
       cascos emprestados a ele, numa venda paga em dinheiro (a v3 e o `pessoa.criada_no_caixa` confirmados); a baixa do
       comodato no F11 › V com o caixa livre (o cliente novo devolve os 2 cascos e 1 a mais: a `baixa_comodato` na v2 e
       o excedente como `entrada` na v1, os dois confirmados, e o saldo da nuvem de volta a zero); a troca de
       1 lata por vale-troca (o vale de 4,00, o líquido da lata com a promoção, com os 4 dígitos lidos do vale impresso);
       a venda seguinte paga com esse vale (a reserva online) e o resto em dinheiro; a baixa interna "Avarias" de 1 lata,
       com o motivo, e o cancelamento dela pelo F12 com o gerente (só "Cancelar a baixa", nenhum estorno na gaveta); o
       crédito de 1 casco em vale-compra no F11 › V (o destino `vale` na v2, decisão 135). Na nuvem: o líquido do item, o
       cliente novo na venda, os 2 cascos no comodato dele e a baixa, a troca na venda de origem, o vale zerado, o
       pagamento em vale, a baixa marcada com o motivo e depois cancelada, o estoque da lata saindo e voltando, o vale dos
       cascos com o saldo inteiro e nenhum evento em erro. A trava da chave `pdv.vasilhame_comodato` não entra (o
       `servidor.ts` liga as chaves antes de existir terminal): a cobre a integração do F3-B12 (`parametros-pdv.test.ts`).
       A matriz de compatibilidade ganha a `pdv-v0.14.1`.
     - **Publicação e o pre-release da Treino** (D241; como fazer com a publicação automática: **D284**, padrão até a
       confirmação do dono): a D241 pede o release primeiro como pre-release, instalado só na Treino; desde a D282 o merge
       que sobe a `<Version>` cria o release já publicado pelo workflow "PDV release", que o vigia põe na página. O
       caminho aplicado: o merge do PR-27 liberado entre 17h e 22h (o vigia só publica o PDV depois da meia-noite, e o
       release leva de 20 a 40 minutos: um merge mais tarde o faria nascer já fora da janela), o dono marca o release
       automático como pre-release no site antes da meia-noite (se não der tempo, marca mesmo assim: marcar depois não
       tira a 0.15.0 da página na hora), espera o "ok" da implantação da API, instala na Treino pelo arquivo do release,
       roda o roteiro da R4 (`docs/implantacao/roteiro-release-r4.md`) e só então desmarca. Se a página receber a 0.15.0
       antes da marca, nada muda nas lojas (nenhum caixa se atualiza sozinho, e o dono instala a Treino
       primeiro); as formas de baixa interna e as chaves de promoções e comodato só ligam com todos os caixas na 0.15.0
       (as travas), e a mínima é marcada antes de ligar. No release de reserva pelo site (D120), o
       `preparar-release-manual.sh --pre-release` prepara os dois momentos e o `--conferir --pre-release` exige a marca e
       diz que a versão ainda não está na página (acima, em Release pelo site do GitHub); o `publicar-release.sh` recusa a
       opção na publicação pela sessão.
     - **Documentos:** as notas da versão (`docs/implantacao/notas-versao-pdv-0.15.0.md`, com "as formas de baixa
       interna só se ativam com todos os caixas na 0.15.0"), o roteiro manual numerado da R4 (instalação com venda
       pendente, promoção, cliente novo, comodato, troca e vale, a baixa interna e o cancelamento dela, o fechamento sem
       a forma, a volta de versão, com a tabela "coberto na sessão / no roteiro / não coberto") e a parte da R4 da lista
       única do que ligar (`docs/implantacao/checklist-ligar-fase3.md`, D271).
     Testes: `AtualizacaoReleaseR4Tests` (Data, 2), `ReleaseR4E2ETests` (E2E, com a API do `servidor.ts`),
     `EstadoE2ETests` (o exemplo com os 7 caixas e a chave `r4`), o `PontaAPontaTests` (a promoção e o vale semeados
     pelo nome e pelo caixa 00, porque o ensaio da R4 cria outros na mesma API) e o `ReleaseR3E2ETests` (a venda da
     R3 sobe na v3, a maior anunciada; o 0.14.x das tags continua na v2), o `testar-publicar-release.sh` (o roteiro com os dois
     momentos, a conferência do pre-release que exige a marca, a página sem a versão e a recusa na publicação pela
     sessão). **Não coberto na sessão:** o `dotnet test` no Windows do dono, o roteiro da Treino (a impressora, a gaveta,
     o leitor e o instalador de verdade) e a volta com o PDV da tag re-hidratando as vendas da v3 (só no roteiro, se
     precisar).
139. **A paridade do cálculo da venda com o shared** (Fase 3, F3-B54; PDV 10.2, 10.4, 10.5, 10.9.1, 10.9.2, 11.3,
     12.2–12.4; README da API › decisão 281). Sem mudança no caixa, sem migração e sem a `<Version>` subir (continua
     0.15.0): o `venda-calculo.ts` do shared, a conta da venda do ERP e da API, é conferido contra a regra do caixa nos
     mesmos vetores de `packages/shared/testes/precos/`, ligados ao `GenesisPDV.Core.Tests` como os da regra de preço.
     - **`PrecosVetoresTests`:** o `MotorPreco.Resolver` recebe a embalagem do vetor (o fardo; o preço dela comparado em 4
       casas, porque o candidato é `preço ÷ fator` sem arredondar) e, nos casos com a linha inteira, a própria `Venda`
       inclui o item (o fardo pelo `Fardo`, o digitado pelo `PrecoDigitado` com o Solicita preço, o Ctrl+F6 pelo
       `AlterarPrecoItem`) e confere quantidade, `preco_tabela`, unitário, `valor_bruto` e origem, também com o adicional
       de um complemento (`acrescimo_unitario`: no Ctrl+F6 o digitado já é o unitário inteiro e o adicional fica só no
       `preco_tabela`; no digitado da inclusão entra por cima) e com a promoção fora da vigência pelo `PromocaoFim`. Os
       preços manuais recusados (zero, negativo, mais de 2 casas, acima de R$ 999.999,99) saem do
       `RegrasPrecoManual.ValidarPreco` na inclusão ou no Ctrl+F6 com a mesma mensagem do vetor.
     - **`VendaCalculoVetoresTests`:** o `rateio.vetores.json` pelo `Rateio.Distribuir`, o `combo.vetores.json` pelo
       `RateioCombo.Distribuir` e pela `Venda.AdicionarCombo` (o kit com promocional fora da vigência pelo `PromocaoFim`
       passado), o `ficha.vetores.json` pela `Venda.ComponentesEstoque` do item e do complemento, e o
       `totais.vetores.json` por uma `Venda` montada na ordem do vetor (inclusões, preço manual, cancelamentos, descontos
       dos itens, desconto no total, acréscimo), com a medida do limite lida da `MedidaVenda` privada por reflexão (para
       não abrir a regra), o `desconto_item_pct`, a `reducao_preco_manual`, o `qtd_itens` e o `desconto_total_pct` (o
       `DescontoTotalPctDocumento`). Nos casos com `limite_operador_pct`, uma segunda `Venda` faz as mesmas operações com
       esse limite e confere o `cabe_no_limite` do vetor (todas `Aplicado`, sem liberação): é aí que a folga de meio
       centavo do shared é conferida contra o `AvaliarLimite` (a do `MedidaVenda` é a da reconferência, outra conta). Num
       caso recusado, as inclusões passam fora do `Record.Exception` e só a operação de desconto pode recusar, com o trecho
       da mensagem do vetor. O que o caixa não tem (o frete, o desconto do cliente pela pessoa, a etiqueta por valor montada
       à mão) é conferido pelo `Rateio` com as mesmas bases e a fórmula do `Recalcular`.
     Um caso que dá diferente aqui e no `venda-calculo.spec.ts` é o caixa e o ERP calculando diferente.
140. **O orçamento no caixa: importar pelo F9 e pelo `ORC` + número** (Fase 3, F3-B63; PDV 24.1; SYNC 9.19, 9.20, 16.2;
     D118, D258; README da API › decisões 289 e 292). Sem a `<Version>` subir (continua 0.15.0; a R5 é do F3-B65) e com o
     `orcamento.*` ainda `anunciada:false` na nuvem: tudo fica atrás do portão da onda.
     - **O portão:** `RecursoNuvem.OrcamentoR5 = ("orcamento.criado_no_caixa", 1)`, ao lado do `OndaR3` e do `TrocaR4`.
       O F9 (`pedidos_orcamentos`), o `ORC` + número no campo da venda e a pergunta do início só existem com ele anunciado
       **e** `pdv.orcamento_pdv` ligada na loja (`AcaoLigada`; sem os dois o F9 bipa com "Ação indisponível" e o `ORC…` vai
       para a pesquisa como antes). Importar pede `pdv.orcamento.importar` (constantes novas em `PermissoesPdv`; o perfil
       Operador já a tinha). A pergunta "Nº do orçamento" antes do primeiro item só aparece com
       `vendas.solicita_id_orcamento` **e** `pdv.orcamento_pdv` ligadas, o recurso e a permissão; o código lido que abriu a
       venda fica guardado e é processado depois (o Enter vazio e o Esc seguem sem orçamento; a escolha forçada do vendedor
       vem depois dela). As duas chaves entram no `RepositorioConfiguracoes` com o padrão desligado e no
       `CatalogoRotulosConfiguracao` (a aba 7 Parâmetros da Central mostra as duas).
     - **Importar** (`ServicoVenda.Orcamentos.cs`): o código (`321`, `00321`, `ORC00321`, sem diferença de caixa) acha no
       espelho o orçamento da loja (`ConsultasVendaLocal.OrcamentoAsync`, sem os excluídos; o convertido, o cancelado e o
       inativo recusam com o motivo). O mesmo orçamento não entra em duas vendas abertas deste caixa
       (`VendaAbertaComOrcamentoAsync`: "está na venda suspensa nº …: recupere-a ou cancele-a", ou "já está na venda nº …").
       O canal único da PDV 24.1, nesta ordem: o orçamento criado neste caixa com um `orcamento.*` ainda na fila
       (`OrcamentoComEventoPendenteAsync`) entra sem consultar a nuvem, com o aviso (ela ainda não o tem); senão, o
       `GET /sync/consultas/orcamentos/{codigo}` antes de reservar confere a situação na nuvem (excluído, convertido,
       cancelado, fora de aberto, inativo e a reserva de outro caixa recusam, mesmo com o espelho atrasado) e a versão: a
       da nuvem maior que a do espelho recusa com "foi alterado no ERP: aguarde a sincronização e importe de novo em
       alguns segundos" e chama a sincronização na hora (o preço e os itens do espelho estariam velhos). Depois, a reserva
       de 2 h, o `POST …/reservar` do F3-B60: o 409 `ORCAMENTO_INDISPONIVEL` vira a mensagem pelo `detalhes.motivo` ("em
       uso no caixa 3", convertido, cancelado, inativo, excluído) e é recusa de regra (fora do `Transitorio` do
       `ErroSyncException`, como as do vale). O `POST` sem resposta (o prazo estourou no meio) não basta para seguir
       offline: o `GET` de novo diz se a reserva pegou (a deste caixa importa sem o aviso; a de outro caixa, ou o orçamento
       que deixou de estar aberto, recusa); só sem nenhuma resposta o orçamento entra sem a reserva e com o aviso. Um
       efeito aceito: logo depois de este caixa reservar ou soltar (as duas sobem a versão na nuvem), uma nova importação
       antes do pull pode recusar pela versão até a sincronização que a recusa chama trazer a linha. O vencido vem da
       resposta (ou, offline, do `valido_ate` contra o dia da loja). Válido: cada item entra com o `DadosItemOrcamento` (o preço do orçamento,
       `origem_preco = 'orcamento'`, o desconto do item fora do limite do operador) e a venda guarda o vínculo
       (`VinculoOrcamento`) com a parcela do desconto no total. Vencido: os itens entram pelo cadastro, sem os descontos,
       com o aviso. Falhou depois da reserva: ela é solta. Como a conversão do ERP (`conversao.ts`), o cliente vem junto: a
       pessoa do orçamento, se está ativa no espelho (com o CPF/CNPJ dela na nota quando é válido), senão o nome do
       orçamento como `nome_nota` (até 60); as observações e as condições de pagamento vão para a observação da venda (até
       500). Só na venda ainda sem cliente, documento ou nome; o vendedor do orçamento não vem (o F7 continua valendo).
     - **O preço da linha mantida, igual ao do ERP** (`Venda.ValorDaLinhaMantida`, os vetores
       `packages/shared/testes/precos/linha-mantida.vetores.json` contra o `valorDaLinhaMantida` do shared): as linhas do
       orçamento somam na quantidade de referência das outras (o mix e a faixa do avulso do mesmo grupo), e o preço de
       cadastro de comparação é o do orçamento inteiro (as quantidades por produto e por grupo, sem os kits, como o
       `porProdutoOrcamento`/`porGrupoOrcamento` do `rascunho-erp.ts`), guardadas na linha. O mix reduzido (cancelar a
       outra cerveja do grupo) perde o preço de volume do orçamento: a diferença fica no `preco_tabela` e conta no limite
       do operador, como no ERP.
     - **Os "Cascos trazidos"** (PDV 10.12): depois da importação, cada retornável que entrou pergunta os cascos, um de
       cada vez na ordem do orçamento (`DialogoCascosViewModel` com o "depois"), antes do código guardado pela pergunta do
       início; no fim volta a mensagem da importação (o aviso não se perde).
     - **O que fica de fora da importação (simplificação deste bloco):** o item que pediria um diálogo na inclusão (combo,
       genérico ou "Solicita preço", balança, variação, lote, complemento obrigatório) e o produto que o caixa não tem ou
       não vende não entram; a tela diz quais, e o operador os inclui pela leitura normal. A parcela do desconto no total
       encolhe na proporção, como o item removido. O plano pedia abrir o diálogo normal com o preço do orçamento mantido:
       feito no F3-B74 (decisão 145: o complemento obrigatório, o lote, o peso, o combo e o preço abrem o diálogo; a
       variação, a balança por etiqueta e o produto que o caixa não tem ou não vende continuam de fora).
     - **A parcela do desconto do orçamento** é a terceira do desconto no total no Core (ao lado da do operador e do
       crédito dos cascos), fora do limite do operador como o desconto do item que veio dele; o F6 por cima passa a origem
       a `operador` e só a parte dele conta no limite; com mais de uma parcela o `desconto_total_pct` fica nulo; item
       removido e quantidade reduzida recalculam a parcela na proporção (D258). Persistida em duas **tabelas só locais**
       (migração EF `OrcamentosCaixa`, fora do `Esquema.g.cs`, nenhuma coluna nova em `vendas`):
       `vendas_orcamento_locais` (`venda_id`, `orcamento_id`, código, a parcela e a base) e
       `itens_venda_orcamento_locais` (o `item_orcamento_id` e o desconto do orçamento de cada linha), para a queda de
       energia e a suspensão reconstruírem as parcelas (a linha guarda também o `orcamento_id` e as quantidades do
       orçamento inteiro para o preço). O cancelamento parcial da linha (F4 com quantidade, a redução) mantém o vínculo no
       restante; o desconto do item que veio do orçamento não impede o parcial (só o do operador, `DescontoNoLimite`).
       Tirar o orçamento (F9 › Ctrl+Del) é um cancelamento de item (PDV 13.1): sem poder cancelar item sozinho (ou com
       `pdv.cancelar_item_exige_supervisor`), o supervisor com `pdv.venda.cancelar_item` libera; as linhas dele saem
       canceladas com o casco cobrado e o comodato delas, o desconto do operador que ficar não passa do limite, e o mesmo
       commit grava o `item_cancelado` de cada linha (e a `liberacao`). Só a linha do orçamento atual da venda leva o
       `item_orcamento_id` no `venda.finalizada` (a cancelada depois do Ctrl+Del sai sem ele).
     - **A conversão:** a finalização grava o `orcamento.convertido` v1 (`{orcamento_id, venda_id, convertido_em}`,
       agregado `orcamento`, dependência da venda) **logo depois** do `venda.finalizada`, no mesmo commit
       (`IRepositorioVendas.EncerrarAsync(…, seguintes)`), e marca o espelho local Convertido (sem a reserva). A venda leva
       o `orcamento_id` e o `item_orcamento_id` das linhas, e nas dependências o orçamento nunca entra como `orcamento`
       (README da API › decisão 289). Com a nuvem sem aceitar o tipo, a venda sobe sem ele (o aviso fica no log). O
       `GravadorOutbox` passou a procurar a sequência primeiro na linha já rastreada: dois eventos no mesmo commit num banco
       novo davam conflito na `SequenciaLocal`.
     - **A linha adiada:** a `alteracoes_adiadas` (F3-B46) guarda também a linha de `orcamentos` e de `itens_orcamento`
       que desce com um evento local daquele orçamento ainda pendente (`AplicadorPull.TabelasComAdiamento`), aplicada
       quando ele é confirmado ou descartado: o pull não desfaz a conversão local.
     - **Soltar a reserva:** cancelar a venda e tirar o orçamento chamam o `DELETE …/reservar` com melhor esforço (offline,
       ela vence sozinha em 2 h). A venda suspensa mantém a reserva até vencer.
     - **Não entregue neste bloco (fica para os seguintes do PR-29):** o "Salvar como orçamento" (`pdv.orcamento.criar`,
       o `orcamento.criado_no_caixa`, o encerramento sem venda e a impressão; feito no F3-B73, decisão 144), soltar a
       reserva ao esvaziar a venda, renovar a reserva ao recuperar a suspensa e os diálogos da importação acima (os três
       e os dois avisos do ERP abaixo, feitos no F3-B74, decisão 145). O F9 abre direto a importação. No ERP,
       com `vendas.solicita_id_orcamento` = Sim e o `pdv.orcamento_pdv` em vigor = Não, a pergunta não aparece e o ERP só
       diz isso na ajuda da chave (a lacuna fica registrada: o aviso dinâmico na tela, e o da tecla F9 ocupada com o botão
       para a tabela de atalhos, ficam para depois). `PermissoesPdv.OrcamentoCriar` fica declarada, ainda sem uso. (O
       "Salvar como orçamento" entrou no F3-B73: decisão 144.)
     - **Testes:** `OrcamentoVendaTests` (também o mix e a faixa com as linhas do orçamento, o mix reduzido no limite, o
       parcial com o vínculo, tirar com a retornável e o limite) e os vetores de totais com orçamento (Core); `OrcamentoVendaDadosTests` (as
       parcelas na queda de energia; a finalização com os dois eventos em ordem e o espelho Convertido);
       `OrcamentosPullTests` (a linha adiada); `ConsultasOnlineTests` e `ContratosTests` com a fixture compartilhada
       `orcamento.consulta.resposta.json`; `VendaCalculoVetoresTests` (a linha mantida igual à do shared);
       `OrcamentoCaixaTelasTests` (o `ORC` importa com a reserva e a finalização grava o convertido depois da venda, com o
       `item_orcamento_id`; F9 › número › Enter; a pergunta do início com os cascos da retornável antes do código lido; o
       vencido; a versão nova no ERP; a reserva de outro caixa pela consulta; o `POST` sem resposta que a consulta
       confirma; o evento pendente; o 409 de outro caixa; sem resposta; a trava da venda suspensa; o cliente e as
       observações; o Ctrl+Del com o `DELETE` e a venda sem o vínculo; o Ctrl+Del com a liberação e a auditoria; sem a
       chave o F9 bipa e o `ORC` vai para a pesquisa; o terminal real sem a onda e sem o `orcamento.convertido`; a pergunta
       só com as duas chaves; a leitura do código).

141. **A release R5 (PDV 0.16.0): a versão, o ensaio, a atualização direta com a venda suspensa e a volta da migração do
     orçamento** (Fase 3, F3-B65; SYNC 9.19, 9.20, 17.5; PDV 32.6; D268, D284, D286; README da API › decisão 293, do ERP ›
     decisão 133). Sem migração nova (a `OrcamentosCaixa` é do F3-B63), sem pacote novo e sem chave nova: a `<Version>`
     sobe para **0.16.0** (`Directory.Build.props` e os exemplos do `GenesisPDV.iss` e do `gerar-instalador.ps1`), e a API
     desta árvore anuncia os dois `orcamento.*` na v1. Nada muda no código do caixa: o `F9` e o ORC + número já abriam
     pelo `RecursoNuvem.OrcamentoR5` com `pdv.orcamento_pdv` em vigor.
     - **Atualização direta** (`AtualizacaoReleaseR5Tests`): o banco do 0.13.0 (`FaseDois`), do 0.14.x (`LogotipoLoja`) e
       do 0.15.0 (`TrocasVales`), cada um com a venda pendente na versão que ele grava (v1, v2, v3), o anúncio da R4
       guardado e, do 0.14.x em diante, uma **venda suspensa** (a `vendas_suspensas_locais` chegou na 0.14.0), pela
       inicialização de verdade: a cópia "antes de atualizar o banco", as migrações até a `OrcamentosCaixa` depois das da
       tag instalada, as duas tabelas locais do orçamento vazias, a venda pendente intacta (sobe igual, na versão dela), a
       suspensa lida pelo EF como antes e sem orçamento; com o anúncio da R4 guardado o recurso da R5 fica fechado (a venda
       nova continua na v3) e, com o da R5 gravado no `estado_conexao` do banco migrado, abre, lido pelo
       `RepositorioCaixa.RecursoDisponivelAsync` como o portão do `F9` lê (a chave da loja e a tecla ficam no
       `OrcamentoCaixaTelasTests` e no ensaio).
     - **Volta da migração do orçamento** (o caminho da decisão 137, ensaiado com uma falha de propósito): o banco do
       0.15.0 com uma `itens_venda_orcamento_locais` sabotada (a primeira tabela que a `OrcamentosCaixa` cria) faz a
       migração falhar; o caixa devolve o banco de antes (`MigracaoBancoFalhouException` com `BancoDevolvido` e a
       `OrcamentosCaixa` nas pendentes, a cópia `-antes-migracao.db`), com as migrações aplicadas iguais às da 0.15.0, a
       venda pendente e a suspensa intactas, sem a `vendas_orcamento_locais` e com o banco íntegro; tirada a sabotagem, a
       inicialização seguinte termina com tudo no lugar.
     - **Ensaio** (`ReleaseR5E2ETests`, o oitavo caixa do `servidor.ts`): o handshake abre o recurso da R5 (os dois
       `orcamento.*` v1 e o `venda.finalizada` v3); um orçamento criado pelo ERP no próprio ensaio (6 unidades, R$ 1,00 de
       desconto no total) desce no pull e entra pelo ORC + número (`ServicoVenda.CodigoOrcamento`) com o desconto no
       total e a reserva do caixa 08 no ERP; pago em dinheiro, o `venda.finalizada` v3 e o `orcamento.convertido` v1 ficam
       confirmados, nessa ordem, e o ERP mostra o orçamento convertido com a venda e sem reserva, e a venda com o
       orçamento e o mesmo total do caixa. Um segundo orçamento é escolhido na lista do `F9` (`DialogoOrcamentoViewModel`:
       a seta no campo do número até ele, que põe o ORC + número no campo, e o Enter, sem digitar) e a venda é cancelada: a reserva solta no ERP e o orçamento volta a aberto. O "Salvar como
       orçamento" não entra (fica para um bloco seguinte do F3-B63). O `PontaAPontaTests` confere no espelho do segundo
       terminal os quatro estados que a matriz exige (aberto, reservado, convertido e excluído), e o `EstadoE2ETests`, os
       oito caixas.
     - **Publicação e o pre-release da Treino** (D284, D286): o merge que sobe a `<Version>` cria o release `pdv-v0.16.0`
       pelo workflow "PDV release", que o dono marca como pre-release até o roteiro da Treino
       (`docs/implantacao/roteiro-release-r5.md`) ser aprovado. Pela D286 o merge pode sair de dia (nenhuma loja usa o
       Genesis): o vigia pode pôr a versão na página antes da marca, sem efeito no balcão. A mínima continua a da R4 (as
       duas chaves do orçamento só avisam).
     - **A lista do `F9` na sessão** (`OrcamentoCaixaTelasTests`): a seta no campo do número marca o primeiro aberto e
       põe o ORC + número no campo, e o Enter importa sem digitar (antes, só o número digitado tinha teste).
     - **A 0.16.0 sem o resto do F3-B63 (F3-Q49, D291; padrão até a confirmação do dono):** o F3-B63 ficou feito em
       parte (sem o "Salvar como orçamento", os diálogos de complemento, lote e balança na importação, soltar ao esvaziar
       e renovar ao recuperar a suspensa), e o merge publica a 0.16.0 (D282). Pela recomendação ★(A), a 0.16.0 sai como
       está e o resto vem numa 0.16.1; a outra opção é segurar a R5. A pergunta está no roteiro da R5 › Perguntas ao
       dono, nº 2, e o pedido de liberação do merge diz isso.
     - **A F3-Q33 volta ao dono** (D268): o roteiro do Velopack (F3-B8) não foi rodado até esta release; a pergunta, com
       as opções e a recomendada, está no roteiro da R5 › Perguntas ao dono. Até a resposta o protótipo
       (`instalador/velopack-spike`) fica no repositório sem uso, e os caixas seguem pelo instalador.
142. **A nuvem restaurada: a marca `ressincronizar` atendida no próprio caixa** (Fase 3, F3-B71; SYNC 6.3, 22.5;
     README da API › decisão 295; sem migração; sai na primeira release depois do bloco, a 0.16.1). Até aqui, o pull
     que via o teto da nuvem abaixo do cursor (o banco da nuvem voltou de um backup) gravava `ressincronizar = 1` e o
     ciclo **pulava o fluxo** até um comando do ERP; e mesmo com o cursor em 0 a linha local com `versao` maior que a
     da nuvem restaurada não era trocada (`excluded.versao > versao`). Agora o
     `AplicadorPull.AtenderRessincronizacaoAsync(fluxo)` atende a marca, numa transação do SQLite: `versao = 0` (desde a
     decisão 143, a marca `-cursor`, que guarda o cursor de antes para o evento confirmado continuar refletido) nas
     tabelas espelho do fluxo (as do `EsquemaNuvem` com o papel `Espelho`, a coluna conferida no `pragma table_info`),
     **fora** as linhas `criado_localmente = 1` e, nas tabelas **sem** linha adiada, as com evento pendente do próprio
     agregado (o mesmo `Pendente` do adiamento: pendente, enviando, erro temporário ou rejeitado que o ERP não
     descartou; o `not in` filtra os nulos, um nulo na lista anularia o `update` inteiro). Em `vales`, `orcamentos` e
     `itens_orcamento` (as tabelas com linha adiada, MD 4.4.12) a `versao` **zera mesmo com evento pendente**: o
     adiamento já segura a linha da nuvem até o evento subir, e a `versao` antiga (da nuvem de antes do backup, acima do
     teto restaurado) só atrapalharia: a linha da nuvem liberada depois seria recusada pelo `excluded.versao > versao`
     (o saldo com o desconto, ou o cancelamento do vale no ERP, não desceria até a nuvem passar daquele número), e o
     movimento do vale recém-confirmado, com a `versao_nuvem` baixa que a nuvem restaurada dá, passaria por refletido
     (`RepositorioVales.Refletido`: `versao` da linha maior que a do evento) sem estar no saldo do espelho, e o caixa
     mostraria o saldo sem o uso. Com a `versao` 0, o movimento conta até a linha da nuvem com ele chegar. As linhas
     adiadas das tabelas do fluxo são **descartadas** (a `versao` delas também é da nuvem de antes do backup e, no
     `AdiarAsync`, barraria a linha restaurada; o pull do cursor 0 manda a linha da nuvem de novo e o adiamento a segura
     outra vez). Depois, o cursor 0 com a marca e o erro limpos, e a ocorrência `NUVEM_RESTAURADA` (nível aviso, origem
     sync, com o fluxo, o cursor anterior, as linhas zeradas e as adiadas descartadas) no log local, com a dica da aba 5
     da Central. Nada do espelho é apagado: a linha que a nuvem não tem mais fica até a sombra (F3-B68). **Desde a 0.17.0** (decisão 149), depois da carga inicial a marca vai pela sombra, e este caminho fica para a carga inicial, a desativação e a falta de espaço no disco. **Onde é chamado:** no ciclo
     (`ServicoSincronizacaoHttp.CicloPullAsync`), na hora em que a página mostra o teto abaixo do cursor (marca, atende
     e baixa o fluxo do cursor 0 **no mesmo ciclo**, uma vez por fluxo e ciclo; se o teto continuasse abaixo, a marca
     ficaria para o próximo) e no começo do fluxo que já chega marcado (de um ciclo anterior, de uma versão que só
     marcava ou da carga inicial); na carga inicial (`CargaInicial`), a tentativa que detecta continua parando com o
     login bloqueado (o texto agora diz "Tente de novo: o caixa baixa tudo outra vez") e a seguinte atende a marca e
     recomeça o fluxo do zero. O comando `ressincronizar` do ERP continua como estava (cursor 0, a marca limpa). Com o
     `pos-restauracao` da API rodado logo depois da restauração, o teto fica acima do cursor e nada disso é preciso: o
     caixa recebe as linhas tocadas como qualquer alteração. Testes: `NuvemRestauradaTests` (o vale emitido no caixa
     preservado; o com movimento ainda não enviado, o com evento pendente do próprio vale e o livre zerados, e a adiada
     descartada; na marca, tabela sem adiamento, a com evento pendente do próprio agregado preservada e a com evento já
     confirmado zerada; o outro fluxo intacto, a ocorrência uma vez, sem a marca não faz nada; o orçamento convertido
     ainda não enviado e os itens zerados, a linha restaurada adiada até o evento subir e então vencendo; o vale com
     movimento pendente na versão 6000, a nuvem restaurada confirmando com a `versao_nuvem` 5001: o saldo estimado
     continua descontado antes e depois da linha da nuvem; o ciclo rodando com a nuvem voltando de um backup: a marca
     do ERP mudada depois do backup volta ao valor da nuvem, o cursor fica no teto restaurado, sem marca nem erro, com
     o pull do cursor antigo e o do cursor 0 no mesmo ciclo; e o fluxo que já chega marcado, como o da 0.16.0,
     atendido no começo do ciclo, com o primeiro pull já do cursor 0) e o
     `Nuvem_restaurada_com_teto_menor_que_o_cursor_nao_conclui_o_fluxo_e_grava_o_erro` da carga inicial, agora com a
     tentativa seguinte concluindo e liberando o login.
143. **A marca da ressincronização guarda o cursor de antes na `versao` (negativa), e o evento confirmado continua
     refletido** (Fase 3, F3-B71, revisão de segurança D63 do PR; corrige a decisão 142; sem migração). Com a
     `versao` 0 e o cursor 0 gravados juntos, o caixa perdia as duas provas de que um evento já confirmado estava no
     espelho (a `versao` da linha acima da `versao_nuvem` dele e o cursor do fluxo acima do `versao_nuvem_fim`), e a
     `eventos_saida` não é purgada: o vale de troca de 100,00 emitido aqui e usado em 30,00 depois do backup, que a
     nuvem restaurada não tem e não manda de novo, voltava a contar a emissão e o uso (estimado 140,00 em vez de
     70,00, aceito offline); e a venda confirmada de cada produto baixava de novo o saldo estimado (venda recusada por
     estoque com o bloqueio ligado). Agora o `AtenderRessincronizacaoAsync` grava, no lugar do 0, a **marca `-cursor`**
     (o cursor do fluxo na hora em que a nuvem restaurada foi percebida, negativo): `update … set versao = -$cursor
     where versao <> 0 and versao > -$cursor`, com as mesmas exceções de antes (a versão 0, o `criado_localmente`, e o
     pendente das tabelas sem adiamento); a marca maior (de uma ressincronização anterior com cursor maior) fica.
     Qualquer `versao` da nuvem passa da marca, então a nuvem continua vencendo quando manda a linha (o
     `excluded.versao > versao`, o adiamento e a adiada liberada, `adiada.Versao > vale.Versao`, não mudam). Enquanto a
     linha tem a marca, o evento confirmado com `versao_nuvem_fim` até aquele cursor está refletido nela
     (`ConsultasVendaLocal.RefletidoNaLinha`, usado no `RepositorioVales.Refletido`, no `SaldosEstimadosAsync` (venda,
     cancelamento e troca) e no `ComodatoEstimadoAsync`): a linha que a nuvem não mandou de novo continua com tudo o que
     o caixa tinha puxado. Quando a linha da nuvem restaurada chega, vale a regra de sempre (o uso que a nuvem perdeu
     volta a contar até a linha ou o cursor passarem dele). No saldo de estoque e no de comodato, a versão do produto é
     a maior entre as linhas dele (antes, o 0 de partida escondia a negativa), e a marca só vale com todas as linhas
     marcadas. Com o cursor 0 na hora (carga inicial do zero), a marca é 0, como antes. **Limite conhecido:** o evento
     que estava pendente na hora e que a nuvem restaurada confirma com a `versao_nuvem_fim` dela, abaixo do cursor da
     marca, passa por refletido na linha marcada até a linha da nuvem chegar (a adiada ou a do pull do zero, que vem no
     mesmo ciclo). Compatibilidade: só o SQLite do caixa; voltando à 0.16.0 com linhas marcadas, a regra antiga trata a
     negativa como a 0 (o comportamento da decisão 142). A ocorrência `NUVEM_RESTAURADA` continua com o campo
     `linhas_zeradas` (agora as linhas marcadas). Testes: `NuvemRestauradaTests` (a marca `-cursor` no lugar do 0, a
     maior que fica e a que acompanha o cursor maior; o vale emitido e usado aqui, já confirmado e perdido pela nuvem:
     70,00 antes e depois do pull do zero; o vale que a nuvem tem com o saldo de antes do uso: o uso volta a contar
     quando a linha dela chega) e `CancelamentoFinalizadaDadosTests.Venda_confirmada_continua_refletida_na_linha_marcada_pela_nuvem_restaurada`
     (a venda confirmada no espelho não baixa de novo com a linha marcada; com a marca de antes dela, baixa; com a linha
     da nuvem restaurada, a regra de sempre).
144. **"Salvar como orçamento" no F9: a venda vira orçamento, encerrada sem venda, e o número volta da nuvem** (Fase 3,
     F3-B73; PDV 24.2 e o critério nº 3 da 24.3; SYNC 9.19; D118 = F3-Q48, D253, D254; completa a decisão 140). Sem
     migração (nem Drizzle nem EF), sem evento novo (o `orcamento.criado_no_caixa` v1 já é aceito e anunciado pela nuvem
     desde a R5, F3-B60/F3-B65), sem chave, permissão ou pacote NuGet novos e sem versão nova (a `<Version>` sobe no
     F3-B75). A API não muda: só o servidor do e2e (`apps/api/test/e2e-pdv/servidor.ts`) ganhou os caixas 10 e 11.
     - **A tecla:** no F9 (a importação da decisão 140), com a venda aberta, com item e sem orçamento, o `Ctrl+S` abre o
       diálogo "Salvar como orçamento": o nome do cliente (obrigatório; vem o do cadastro do cliente da venda, senão o
       nome da nota), o telefone, o e-mail, a validade em dias (padrão 15, de 0 a 365, os limites do contrato) e a
       observação (vem a da venda), com os avisos do que se perde. O `Ctrl+P` imprime o orçamento escolhido na lista
       (qualquer orçamento aberto da loja, o do ERP também), só com `pdv.orcamento.criar` ou `pdv.orcamento.importar` no
       operador (o impresso leva o telefone do cliente e os preços negociados; sem as duas, "Sem a permissão de imprimir
       orçamento"), e a mensagem traz o número impresso. O portão é o do F9 (a chave `pdv.orcamento_pdv` e o recurso da onda R5) mais o `orcamento.criado_no_caixa` v1 aceito,
       a permissão `pdv.orcamento.criar` (já nos perfis padrão do operador, do supervisor e do encarregado) e **a internet**
       (D118): com `Situacao.Online` falso, "requer conexão" e a venda fica como estava (o terminal de demonstração, que
       não tem nuvem, também recusa). A sessão de caixa não pesa: a venda encerrada não sobe; o repositório só recusa a
       venda de uma sessão já fechada.
     - **O que não vira orçamento** (`OrcamentoDaVenda.Montar`, no Core, recusa com o motivo e o item, nesta ordem): a
       venda que veio de um orçamento importado (tira-se o orçamento antes), a que não está em andamento (em pagamento),
       com pagamento lançado, com **acréscimo** no total (o contrato do orçamento não tem acréscimo: o total é o bruto
       menos os descontos; a recusa é técnica, fora da lista do plano), o item com complemento, o de balança, o combo com
       componente trocado, e a venda vazia. O gelado vai dentro do preço unitário (com o aviso de que a marca "GELADO" se
       perde, D253), o desconto de promoção e o do operador no item vão no `desconto_item`, o desconto no total vai no
       `desconto_valor` (com `desconto_tipo` "valor"), lote e cascos não vão (com o aviso), o combo padrão vira uma linha
       só (o kit, pelo preço da linha, com a unidade do cadastro do produto kit no catálogo local; fora dele, "UN"), o cliente e o vendedor da venda vão no orçamento (o cliente criado neste caixa
       ainda a subir entra como dependência do evento, `DependenciaOutbox.Pessoa`). **O preço da linha** é o da venda
       quando `arred2(quantidade × preço)` dá o bruto dela; senão (o fardo rateado pelo fator, o gelado, o combo) é o
       `arred4(bruto / quantidade)` se ele cobre o bruto, e o teto em 4 casas quando o arredondamento cairia abaixo: o
       desconto do item nunca é negativo, e sem isso a linha (e o total) ficaria 1 centavo abaixo da tela (25 fardos de
       12 a R$ 47,95 = 300 latas, bruto 1198,75: 3,9958 dá 1198,74; 3,9959 dá 1198,77, com 0,02 no `desconto_item`).
     - **Um commit só** (`RepositorioVendas.EncerrarComoOrcamentoAsync`): a linha local do orçamento (`versao` 0,
       `criado_localmente`, `origem` "pdv", **o número pendente = `codigo` 0**, MD 4.2) com os itens, o evento no outbox,
       a auditoria `criar` (entidade `orcamentos`, localização "PDV › Orçamento"; a ação já existe no catálogo, então sobe
       para qualquer API) e o **encerramento sem venda**: a venda fica com o status em andamento e o `excluido_em`, sem
       `venda.cancelada` e sem nenhum evento dela, a linha da `vendas_orcamento_locais` diz em que orçamento ela virou (o
       código "ORC…" é gravado quando o número chega), a foto da tela e a marca de suspensa saem e o estado da operação
       fica sem venda atual; o número da venda fica sem uso (como o da decisão 110). Falhou no meio, nada fica e a tela
       volta ao gravado. Todas as consultas de venda aberta já filtravam o `excluido_em` (o fechamento, o resumo, o F12,
       a subida, a reidratação); faltavam duas, corrigidas: a trava do backup (`ServicoBackup`) e a consulta do pull que
       procura venda do cliente (`AplicadorPull`).
     - **O número:** depois do commit o caixa acorda a fila (SYNC 18) e confere o resultado do evento a cada 250 ms até
       `ServicoVenda.EsperaNumeroOrcamento` (**8 s**, propriedade, sem chave; os testes encurtam). O push grava o
       resultado cru da nuvem (`{orcamento_id, codigo, ...}`) e o `ConsultasVendaLocal.NumeroDoOrcamentoCriadoAsync` lê o
       `codigo` dele e o grava na linha local (só enquanto ela é a local, `versao` 0) e na `vendas_orcamento_locais`.
       Com o número, "Orçamento ORC… salvo" e a impressão; sem ele no prazo (a internet caiu, eventos na frente, a nuvem
       recusou: o evento aparece na Central como qualquer outro), "orçamento salvo, número pendente". Na espera, o
       diálogo mostra "Salvando o orçamento e esperando o número" e o Esc não o fecha (a venda já foi encerrada); o fim
       da espera só limpa a tela (o multiplicador, o diálogo) se o diálogo do salvar ainda é o aberto. A lista do F9
       mostra o pendente primeiro, como "Nº pendente", e resolve antes cada pendente pelo resultado do evento (o número
       que chegou depois do prazo entra na linha e na lista na hora, sem esperar o pull); o Enter não o importa e o
       `Ctrl+P` recusa com a mensagem enquanto o número não chega, e imprime o mesmo orçamento depois (D254: nunca um
       segundo orçamento). **O evento recusado** pela nuvem (o `erro` ou o `retido`, gravados `rejeitado` no caixa)
       deixa o orçamento como "Nº recusado" na lista, com o Enter e o `Ctrl+P` dizendo que a nuvem o recusou (o motivo
       na Central › Sincronização; o número só vem se o ERP o aplicar na fila de decisão); o **descartado** no ERP sai
       da lista (a nuvem nunca terá o orçamento). O `erro_temporario` continua pendente (a fila tenta de novo). A linha da nuvem que desce
       pelo `operacao` com o evento ainda pendente espera a confirmação (a linha adiada da decisão 140, que já cobria os
       eventos de `orcamento` do caixa) e então troca a local, com o número.
     - **A impressão:** o layout simples da térmica (`LayoutOrcamento`, Hardware: a loja, o "ORC…" com o Code128, a data e
       a validade, o cliente e o telefone, os itens, o subtotal, o desconto, o total, a observação, o operador e
       "Documento não fiscal"), pela fila de impressão (tipo `orcamento`, nome "Orçamento" na Central). **Lacuna
       conhecida:** o template `orcamento` da nuvem (F3-B55) desce para o espelho, mas o caixa não tem o renderizador do
       HTML; enquanto não tiver, imprime sempre o layout simples (o "sem template" do plano). **Padrão até a
       confirmação do dono** (F3-Q51 = D294, (A)): o layout simples no 0.16.1 e o bloco **F3-B76** depois (uma versão em
       texto do template na térmica); roadmap §16 (D294).
     - **Compatibilidade:** só o SQLite do caixa (nenhuma coluna nova: o pendente usa o `codigo` 0 da linha local). A
       nuvem aceita o evento desde a R5; o caixa abaixo da 0.16.1 só não tem a tecla. Voltando à 0.16.0 com um orçamento
       pendente, o evento sobe do mesmo jeito e a linha da nuvem troca a local.
     - **Testes:** `OrcamentoDaVendaTests` (Core: os itens, os descontos, o cliente e o vendedor, a promoção, o gelado, o
       combo padrão, o fardo rateado sem perder o centavo, o lote e o casco, a descrição longa e cada recusa, com o
       pagamento lançado e a volta aos itens); `ContratosEventosTests.Orcamento_salvo_no_caixa_da_a_fixture`
       (o payload igual à fixture do shared, a dependência do cliente local); `OrcamentoSalvoNoCaixaDadosTests` (Data: o
       commit único, a falha que não grava nada, a recusa fora do andamento, o número pelo resultado, o pendente primeiro
       na lista, o `codigo` do resultado, o erro temporário, o recusado e o descartado sem número e sem outro orçamento,
       um evento na frente da fila com "codigo" no resultado que não vira o número, a venda encerrada fora do resumo
       diário, do F12, do fechamento e da subida); `RecuperacaoTests.Venda_salva_como_orcamento_continua_encerrada_e_fora_da_subida_depois_da_reidratacao`
       (Sync: o banco restaurado com a venda encerrada, reidratado: a venda continua fora da tela e sem evento, e o do
       orçamento vai para depois dos da nuvem, pendente); `OrcamentosPullTests.Orcamento_salvo_no_caixa_com_o_evento_pendente_espera_a_confirmacao`
       (Sync: o `operacao` descendo o orçamento com o evento pendente); `OrcamentoSalvoCaixaTelasTests` (App: o `Ctrl+S`
       pelo teclado com o número no prazo e a impressão, a venda fora do fechamento; o timeout com o pendente na lista, o
       `Ctrl+P` recusado, sem as permissões de orçamento recusado, depois impresso com o número na mensagem e o F9
       reaberto com o número, um orçamento só; com o `caixa.aberto` na frente da fila e o push dublê de um evento por
       vez, o pendente e o número na lista no ciclo seguinte; o recusado como "Nº recusado" e o descartado fora da
       lista; o Esc sem efeito na espera e o fim que não mexe no multiplicador da venda seguinte; sem internet, sem a
       permissão, em pagamento e com o pagamento lançado de volta aos itens a venda fica; a venda salva não volta
       depois do reinício); e o e2e `OrcamentoSalvoE2ETests` (o critério nº 3 da PDV 24.3: no
       caixa 10 a venda vira orçamento, o número volta e sai impresso, o ERP o mostra com a origem "pdv"; no caixa 11 ele
       desce, entra pelo `ORC` + número com a reserva e, pago, converte).

145. **Os diálogos na importação do orçamento, a reserva ao esvaziar a venda e ao recuperar a suspensa** (Fase 3, F3-B74;
     PDV 24.1; D253: "complemento obrigatório, lote e peso abrem o diálogo normal, e só o preço é mantido"; completa as
     decisões 140 e 144; README da API › decisão 299, do ERP › decisão 134). Sem migração (nem EF nem Drizzle), sem evento,
     chave, permissão ou pacote NuGet novos e sem versão nova (a `<Version>` sobe no F3-B75). O evento da venda não muda:
     cada linha continua levando o `item_orcamento_id` (a linha do combo também, todas as do grupo).
     - **Quem pede diálogo** (`MontarImportacaoAsync`, na ordem do orçamento): o combo montável (o kit; o sem escolha entra
       direto, pelo mesmo caminho), o pesável (`balanca_tipo = 'peso'` com o recurso da onda), o produto com "Solicita
       Lote PDV", o com complementos que tem grupo obrigatório e, no orçamento **vencido**, o que pede o preço no caixa (o
       genérico e o "Solicita preço PDV"). O complemento só opcional, o preço do orçamento válido e o resto entram direto.
       O que pede o preço e também tem complemento obrigatório, no orçamento válido, abre só os complementos: o portão do
       preço é um só (`PedePrecoNaInclusao`, o da leitura e o da tela depois dos complementos), e o item do orçamento
       válido no diálogo não o abre (o Core recusa o preço digitado junto do preço do orçamento).
       Continuam de fora com o aviso de hoje: o produto com variação (o caixa ainda não vende variação, D44), o de balança
       que não é o pesável (o "por unidade" da etiqueta), o que não está no catálogo, o inativo e o não vendável.
     - **A ordem:** a primeira leva (os itens até o primeiro que pede diálogo) entra num commit só com o vínculo, como
       antes; dali em diante, um item por vez, na ordem do orçamento: o que entra direto, um commit; o que pede diálogo vai
       pelo mesmo caminho da leitura normal (`IncluirResolvidoAsync`, com a ordem de sempre: combo, peso, complementos,
       preço, lote) com o item do orçamento guardado no serviço (`_itemOrcamentoEmDialogo`, só o do produto do diálogo,
       só enquanto a linha dele não existe), e a tela abre o diálogo dele (`ImportacaoOrcamento`, o `SeguirImportacaoAsync`
       do serviço e da tela). As sequências seguem a ordem do orçamento, e o outbox também. A linha de status diz
       "Orçamento ORC…: <item> pede a escolha (Esc deixa o item de fora)"; a mensagem final da importação (com os avisos)
       e os "Cascos trazidos" das retornáveis vêm no fim, depois de todos os diálogos.
     - **Só o preço do orçamento fica:** o complemento escolhido na hora soma o adicional por cima do preço do orçamento
       (o preço do orçamento não tem complemento); o lote vai na linha com o preço dele; o peso digitado (com a permissão
       ou a liberação de sempre) ou o da balança multiplica o preço por quilo do orçamento, e o peso **acima** do do
       orçamento passa a ser a quantidade do orçamento na linha (o preço por quilo vale no peso todo; o desconto do item do
       orçamento e a parte dele na parcela ficam os do orçamento), o abaixo encolhe o desconto na proporção, como a
       quantidade reduzida. O **combo** entra pelo "Montar combo", com o `valor_total` do orçamento (que já tem o desconto
       do item dele) mais os acréscimos das trocas escolhidas na hora, rateado pelas posições; a quantidade de combos é a
       do orçamento (o Core recusa outra), e a parcela do desconto do orçamento conta o combo uma vez (as linhas do grupo
       têm todas o vínculo). O **genérico e o "Solicita preço"** no orçamento válido entram direto com o preço do orçamento
       (sem o diálogo, como a conversão do ERP faz), e a linha não passa da quantidade do orçamento (o cadastro não tem
       preço para o que passar: "inclua o que passar pela leitura normal"); a mesma trava vale para o produto de preço
       zero no cadastro sem as marcas (o critério da inclusão com a liberação do sem preço, `Venda.PedePreco(…, true)`),
       que também entra com o preço do orçamento válido e cujas unidades a mais sairiam a R$ 0,00; no vencido, o diálogo
       do preço abre, com o vínculo (a nuvem decide no `orcamento.convertido`).
     - **Cancelar um diálogo** (o Esc, inclusive o Esc no primeiro grupo dos complementos e na primeira posição do combo;
       a liberação negada ou cancelada, "liberação não concedida") deixa aquele item de fora com o aviso ("<item>: diálogo
       cancelado"), e os outros seguem. A recusa na inclusão (o estoque com o bloqueio, a regra do Core; a do item que
       entra direto depois do primeiro diálogo e a "a venda não tem mais o orçamento" também) deixa o item de fora com o
       motivo, sem o pedido de outra liberação por cima do diálogo do próximo (a do estoque diria
       "registre o item de novo", que ali não serve). A parcela do desconto do orçamento fica na proporção dos itens que
       entraram (a regra do Core do F3-B63). **Nenhum item entrou** (todos os diálogos cancelados): a venda sai do
       orçamento (`Venda.DesvincularOrcamentoSemItens`), a reserva é solta e a recusa diz por quê, como a importação sem
       item possível; o orçamento volta a importar.
     - **Esvaziar a venda solta a reserva:** o F4 no último item da venda (o caixa não tem um "Limpar venda": o F4 é o
       único jeito de esvaziá-la sem cancelá-la) tira o vínculo no Core (`CancelarItemInterno`, a venda continua com ele
       enquanto tiver algum item, o avulso também) e o serviço chama o mesmo `DELETE …/reservar` de melhor esforço do
       cancelamento (offline, a reserva vence sozinha em 2 h). O item incluído depois entra pelo cadastro, e o orçamento
       pode ser importado de novo.
     - **Recuperar a suspensa renova a reserva** (`RenovarReservaOrcamentoAsync`, o mesmo `ReservarNaNuvemAsync` da
       importação: a consulta e o `POST …/reservar`; o mesmo terminal renova a dele). Reservou, segue; sem resposta, o
       aviso do offline junto da mensagem "Venda recuperada"; recusou (outro caixa com a reserva, o orçamento alterado no
       ERP depois da importação, o que deixou de estar aberto na nuvem ou no espelho), a pergunta "Orçamento ORC… na
       venda recuperada" com o motivo: o S tira o orçamento (a regra do F4, com a liberação de quem cancela item; os itens
       dele saem cancelados, e a venda perde os preços e o desconto do orçamento) e o Esc segue com os preços que estão na
       venda (a nuvem decide no `orcamento.convertido`, como no offline). Nada muda na venda na renovação. O Del da lista
       (recuperar para cancelar) não renova. **"Alterado no ERP"** é conferido de dois jeitos, antes do `POST`: (1) o
       espelho contra o que a venda importou (`OrcamentoMudouDesdeAImportacao`): o desconto do total e a soma dos
       `valor_total` do vínculo e, em cada linha que veio do orçamento, a quantidade, o preço, o desconto e o valor do item
       (o que a `itens_venda_orcamento_locais` já guarda, sem migração). É o caso real: enquanto a reserva do caixa vale, o
       ERP recusa editar o orçamento, então a edição só acontece depois de ela vencer (2 h) ou de o ERP usar "Liberar
       reserva", e até a recuperação o pull já trouxe a versão nova ao espelho (a comparação de versões da importação não a
       veria). (2) A versão da nuvem acima da do espelho (a edição que o pull ainda não trouxe), **fora** quando a consulta
       mostra a reserva vigente deste caixa: ela segura o orçamento desde a importação ou a última renovação, e a versão a
       mais é a que a própria reserva subiu (sem isso, toda recuperação antes do pull, uns 30 s, recusava sem o ERP ter
       mexido). **Limitação que fica:** sem a reserva vigente (vencida ou liberada no ERP) e antes de o pull trazer a
       versão que a liberação subiu, a recuperação ainda pode perguntar sem alteração nos itens; o Esc segue com os
       preços.
     - **Compatibilidade:** só o caixa muda (nenhuma coluna nova; a tabela `itens_venda_orcamento_locais` já guarda o
       vínculo por linha); a nuvem já aceita o `item_orcamento_id` em todas as linhas do combo (sem restrição de unicidade).
       O caixa abaixo da 0.16.1 continua deixando de fora os itens que pediriam diálogo.
     - **Testes:** `OrcamentoVendaTests` (Core: o complemento com o adicional por cima do preço do orçamento, o lote, o
       pesável acima e abaixo do peso do orçamento, o genérico com o preço do orçamento até a quantidade dele e o vencido
       pelo diálogo, o combo com o valor do orçamento mais a troca e a parcela que o conta uma vez, a venda esvaziada pelo
       F4 que sai do orçamento e a com o avulso que fica, `DesvincularOrcamentoSemItens`); `OrcamentoDialogosTelasTests`
       (App, pelo teclado: o critério "Pronto" do bloco, um orçamento com complemento, lote e pesável importado com os
       preços do orçamento, um diálogo por vez, os cascos no fim e a finalização com as linhas na ordem, cada uma com o
       item do orçamento, e o `orcamento.convertido` logo depois; o Esc num diálogo com o item de fora, os outros seguindo
       e a parcela na proporção; o aviso dos itens de fora na mensagem; nenhum item com a venda fora do orçamento e o
       `DELETE` da reserva; o F4 no último item, online e offline; a suspensa recuperada que renova, sem internet com o
       aviso, e com a reserva recusada, o Esc que segue com os preços e o S que tira o orçamento; a recuperação com a
       reserva própria e a versão subida por ela, que renova sem pergunta, e a com o orçamento alterado no espelho, que
       pergunta; o genérico com complemento obrigatório no orçamento válido, só com os complementos; o genérico válido
       direto e o vencido pelo diálogo do preço; o combo sem escolha e o montável; o item direto recusado depois de um
       diálogo, com o aviso). Os achados da revisão do F3-B74 acrescentaram ao Core o produto de preço zero sem as marcas
       que não passa da quantidade do orçamento, o F4 no combo que esvazia a venda e o `DesvincularOrcamentoSemItens` com
       uma linha do orçamento viva.
146. **A PDV 0.16.1: a versão, a atualização direta com a suspensa que importou um orçamento e a publicação sem o
     pre-release** (Fase 3, F3-B75; PR-29b; SYNC 17.5; PDV 24.1 a 24.3, 32.6; D282, D291 (A), D295 (A); completa as
     decisões 141, 142, 144 e 145). Sem migração (nem EF nem Drizzle: conferido, a última migração local continua a
     `OrcamentosCaixa` da 0.16.0), sem evento, chave, permissão ou pacote novos e sem mudança na API: a `<Version>` sobe
     para **0.16.1** (`Directory.Build.props` e os exemplos do `GenesisPDV.iss` e do `gerar-instalador.ps1`). Nenhum tipo
     de evento a anunciar: o `orcamento.criado_no_caixa` que o "Salvar como orçamento" grava já é anunciado desde a R5
     (F3-B65), e o portão é o mesmo `RecursoNuvem.OrcamentoR5` do `F9`. Saem juntos o "Salvar como orçamento" (decisão
     144), os diálogos na importação e a reserva ao esvaziar e ao recuperar a suspensa (decisão 145) e **a parte do caixa
     do F3-B71** (decisões 142 e 143: a marca `ressincronizar = 1` atendida no próprio ciclo do pull), que está no código
     desde o PR #36 e não tinha saído em versão nenhuma: a 0.16.0 é de antes dele.
     - **Atualização direta** (`AtualizacaoPdv0161Tests`): o banco da 0.16.0 (`OrcamentosCaixa`) e o do 0.13.0 (`FaseDois`,
       o mais antigo em uso), cada um com a venda pendente na versão que ele grava (a v3 e a v1) e o anúncio da R5 guardado
       (a API no ar), pela inicialização de verdade. O da 0.16.0 abre **sem migração pendente e sem a cópia "antes de
       atualizar o banco"** (a cópia só acompanha uma migração; o caso afirma a lista vazia e a cópia ausente, então uma
       migração por engano na 0.16.1 o reprova, e uma versão seguinte com migração revê o teste), com uma **venda suspensa que importou um orçamento**: o
       orçamento 42 do ERP no espelho, reservado por este caixa, com o desconto no total e o desconto de um item, e a venda
       com o vínculo (`vendas_orcamento_locais`) e as duas linhas com o preço do orçamento
       (`itens_venda_orcamento_locais`), gravada pelo `RepositorioVendas` (a gravação da venda com orçamento é a da
       0.16.0: os F3-B73 e F3-B74 só acrescentaram a do orçamento salvo no caixa; vale enquanto o esquema dessas tabelas
       for o da `OrcamentosCaixa`, e uma migração que mude uma delas passa a preparação para SQL cru, como no
       `AtualizacaoReleaseR5Tests`). Depois da abertura, a suspensa está na
       lista com o mesmo total e volta com o orçamento (o vínculo, a parcela do desconto, as linhas com a origem
       "orçamento"), o que a renovação da reserva ao recuperá-la compara com o espelho (o desconto do total, a base e cada
       linha: a quantidade, o preço, o desconto e o valor) confere igual, e a importação do mesmo orçamento em outra venda
       do caixa continua barrada por ela (`VendaAbertaComOrcamentoAsync`, a suspensa). O do 0.13.0 recebe todas as
       migrações desde a dele, a `OrcamentosCaixa` por último, com a cópia e as duas tabelas do orçamento vazias (o 0.13.0
       não suspende venda: a `vendas_suspensas_locais` chegou na 0.14.0). Nos dois, a venda pendente sobe igual e o
       recurso da R5 abre pelo anúncio guardado, sem esperar o handshake; a venda nova continua na v3.
     - **A matriz de compatibilidade** ganha a `pdv-v0.16.0` (`tags-compatibilidade.txt`, a da R5, a última antes da
       0.16.1): o caixa da 0.16.0, com o roteiro dos testes da tag (inclusive o `ReleaseR5E2ETests` dela), continua
       vendendo e importando orçamento contra a API desta árvore.
     - **Publicação sem o pre-release** (D295 (A), padrão até a confirmação do dono; substitui, enquanto nenhuma loja usa
       o Genesis, a marca das D241 e D284 da decisão 141): o merge do PR-29b sobe a `<Version>` e o workflow "PDV release"
       (D282) cria o release `pdv-v0.16.1` já publicado; o vigia o põe na página de download, e ninguém marca pre-release
       (a sessão não consegue, D120, e o dono pediu para a sessão seguir sozinha). Sem loja usando o Genesis (D286) e sem
       caixa que se atualize sozinho, a versão na página não muda nada no balcão. O roteiro curto da 0.16.1 na Treino
       (`docs/implantacao/roteiro-pdv-0.16.1.md`) fica para quando a primeira loja entrar: aí voltam as D241 e D284
       (pre-release até o roteiro aprovado), e o roteiro roda antes de qualquer caixa que vende receber a 0.16.1.
     - **A mínima não muda** (a da R4, 0.15.0): nenhuma chave nova, e as duas do orçamento continuam só avisando (o caixa
       da 0.16.0 com elas ligadas importa o orçamento e só não tem o "Salvar como orçamento" e os diálogos).
     - **Documentos:** as notas da versão (`docs/implantacao/notas-versao-pdv-0.16.1.md`) e o roteiro curto
       (`docs/implantacao/roteiro-pdv-0.16.1.md`: o "Salvar como orçamento", os diálogos na importação, a reserva ao
       esvaziar e ao recuperar a suspensa, com a tabela "coberto na sessão / no roteiro / não coberto"); a R5 do
       `checklist-ligar-fase3.md` passa a dizer que o "Salvar como orçamento" vale da 0.16.1 em diante.
     Testes: `AtualizacaoPdv0161Tests` (Data, 2) e a matriz com a tag 0.16.0. **Não coberto na sessão:** o `dotnet test`
     no Windows do dono, a impressora térmica de verdade no orçamento salvo e o roteiro da Treino (adiado pela D295).
147. **A inclusão de item com 50 mil produtos, medida com o código do fim da Fase 3** (Fase 3, F3-B66; PDV 32.4; README
     da API › decisão 301; completa a medida da decisão 127). Sem mudança no aplicativo (nem migração, chave ou versão): o
     `PromocaoTelasTests` ganha a **medida** `Medida_F3_B66_inclusao_com_50_mil_produtos_e_200_promocoes_p95_abaixo_de_150_ms`,
     a mesma massa do F3-B36 (50 mil produtos, 200 promoções vigentes, metade atingindo todos), 10 inclusões de
     aquecimento fora da conta e 200 medidas do código digitado ao item gravado, na mesma venda (que cresce até 210 itens,
     o pior caso da conta da promoção; cancelar no meio pediria o supervisor). Cobra o **p95** abaixo de 150 ms (ou do
     `GENESISPDV_TETO_CONSULTA_MS`) e escreve a mediana, o p95 e o máximo na saída. Fica **fora do `dotnet test` comum**
     (pulada sem `GENESISPDV_MEDIR_INCLUSAO=1`): o p95 numa máquina dividida não é garantido, e o teste do F3-B36, que
     cobra a mediana, continua no `dotnet test`. Para rodar, sozinha:
     `GENESISPDV_MEDIR_INCLUSAO=1 dotnet test --project tests/GenesisPDV.App.Tests -c Release --filter-method "*Medida_F3_B66*"`.
     - **Na sessão** (30/12/2026, Linux headless, 4 CPUs, sem outra carga): **mediana 50,5 ms, p95 62,5 ms, máximo
       152,5 ms** (uma inclusão só passou dos 150 ms); o do F3-B36 na mesma rodada, mediana 55 ms e p95 79 ms. Dentro da
       meta da PDV 32.4. **Falta repetir no caixa da loja Treino** (com o Windows e o disco de lá), como a decisão 127.
148. **O orçamento salvo no caixa sai pelo template da loja, em texto da térmica** (Fase 3, F3-B76; PDV 24.2; ERP 9.6;
     F3-Q51 = D294, padrão (A) até a confirmação do dono, reconfirmado em 29/12/2026; README da API › decisão 303, do
     ERP › decisão 137). **Sem migração EF, chave, permissão, evento ou `<Version>` nova** (a versão sobe no F3-B68): o
     `orcamento_logado` já desce no espelho `templates_documentos` (fluxo `operacao`), e a impressão entra no caixa com a
     próxima versão; a API não muda para o caixa instalado.
     - **O texto vem do HTML do template** (`GenesisPDV.Core/Templates/TemplateTermico.cs`), pelo mesmo algoritmo do
       `packages/shared/src/templates-termico.ts` que a pré-visualização do ERP usa, conferido pelos mesmos vetores
       (`orcamento.termico.vetores.json`, `TemplateTermicoVetoresTests`): os blocos (título, texto, duas colunas,
       separador e a lista dos itens), o preenchimento das variáveis da ERP 9.6 com o catálogo e os sinônimos
       (`CatalogoTemplateOrcamento`), sem caractere de controle no valor, e os valores do orçamento
       (`ValoresTemplateOrcamento`: o cliente com o CPF/CNPJ mascarado, as datas, o vendedor, os itens com o código do
       produto e os totais, o desconto somando o dos itens e o do total, reais com o meio para cima). HTML malformado não
       lança. **O espaço das pontas é o do `trim` do JavaScript** (`EspacoDasPontas`, usado em todo corte de ponta da
       conversão, no `Canonico` das variáveis, no desconto do item e no `ConstrutorEscPos.Quebrar`), e não o `Trim` do
       .NET: os dois diferem no U+FEFF (o espaço invisível do texto colado, que o JavaScript corta e o .NET não; no CP860
       sairia "?") e no U+0085 (o contrário). Os vetores têm os dois caracteres no texto, sozinhos num parágrafo, na
       célula, no valor e dentro das chaves.
     - **O papel** (`LayoutOrcamento.ImprimirTemplate`): o título centralizado e em negrito, cada linha quebrada na
       palavra, as duas colunas com o valor à direita, cada item com o código e a descrição, "qtd un x preço" com o total
       e o desconto do item quando houver. **O fim é sempre o do caixa**, que o template não tira: o separador, o
       `Code128` do `ORC` + número (o campo da venda o lê para importar) e o "Documento não fiscal".
     - **Qual template** (`ConsultasVendaLocal.TemplateOrcamentoAsync`): o padrão, ativo e não excluído da loja, senão o
       de todas as lojas (a escolha do `GET /templates-documentos/padrao`). A empresa e a loja vêm do espelho formatadas
       como o `valoresBase` da API (`DadosTemplateOrcamentoAsync`: o endereço, o CNPJ, o telefone ou o celular), o
       documento do cliente do espelho `pessoas`, senão do cadastro rápido deste caixa.
     - **O layout simples continua** (`ServicoVenda.ConteudoOrcamentoAsync`) sem template no espelho, com o **padrão de
       fábrica** do seed (`TemplateTermico.ConteudoPadraoFabrica`, sem edição: não tem a data, a validade nem o
       telefone que o layout simples tem), com o template que não dá nenhuma linha e com qualquer falha na conversão
       (registrada no log): o orçamento nunca deixa de sair por causa do template.
     - **Fora:** o cabeçalho e o rodapé do cupom (`cupom_cabecalho`, `cupom_rodape`) não entram: são do cupom da venda,
       montado pelo layout do caixa perto da parte fiscal, e o orçamento não é cupom.
     - Testes: `TemplateTermicoVetoresTests` (Core: os vetores do shared, o catálogo, os formatos, o HTML malformado) e
       `OrcamentoSalvoCaixaTelasTests` (App: o salvar e o `Ctrl+P` com o template da loja no espelho, preferido ao de todas
       as lojas, sem o excluído, o que não é padrão e o `script`; e o layout simples sem template, com o de fábrica e com
       o que não dá linha).
149. **A ressincronização em sombra e a release R6 (PDV 0.17.0)** (Fase 3, F3-B68; SYNC 6.11, 17.4, 22.5; MD 4.4.12;
     PDV 32.6; D264; completa as decisões 43, 142 e 143). **Sem migração** (nem EF nem Drizzle: a última migração local
     continua a `OrcamentosCaixa` da 0.16.0; a `alteracoes_adiadas` é do F3-B46), sem chave, permissão, evento ou pacote
     novos e sem mudança no protocolo: a `<Version>` sobe para **0.17.0** (`Directory.Build.props` e os exemplos do
     `GenesisPDV.iss` e do `gerar-instalador.ps1`), e a 0.17.0 leva também o F3-B76 (decisão 148). É a primeira vez que a
     linha que saiu do filtro do pull **sem tombstone** sai do caixa.
     - **O pedido é a marca** `estado_sincronizacao.ressincronizar = 1`, durável (sobrevive ao caixa fechado e à queda no
       meio), pelos três gatilhos da SYNC 6.11: o comando `ressincronizar`/`ressincronizar_fluxo` do ERP
       (`ProcessadorComandos` agora **só marca**, sem mexer no cursor; o resultado passa de `{fluxos, cursor: 0}` para
       `{fluxos, sombra: true}`, e a nuvem não lê o resultado), o teto da nuvem abaixo do cursor (a nuvem restaurada; no
       lugar do caminho simples do F3-B71, decisão 142) e a migração local futura que precise de dados novos (17.4: ela
       só marca o fluxo). Antes da primeira carga concluída e na desativação (nada local a preservar, ou só subir), a
       marca continua pelo caminho simples do F3-B71 (`AplicadorPull.AtenderRessincronizacaoAsync`).
     - **O download** (`GenesisPDV.Sync/Pull/RessincronizacaoSombra.cs`): no ciclo do pull, o fluxo marcado baixa do
       cursor 0 para `pdv_ressinc.db`, ao lado do banco (as tabelas do fluxo, criadas do `sqlite_master` do banco
       principal, e a `sombra_controle` com o fluxo, o cursor, a assinatura do esquema e o início), pelo mesmo
       `AplicadorPull` em modo sombra (`AplicarNaSombraAsync`: o upsert por versão, a exclusão pelo tombstone e as colunas
       calculadas, sem os efeitos do espelho de verdade, como a reidratação, as imagens e a linha adiada). Páginas do
       tamanho da carga inicial e no máximo 200 por ciclo: o resto no ciclo seguinte, do cursor da sombra. **Uma sombra de
       cada vez**, na ordem dos fluxos; o pull normal do fluxo marcado fica parado enquanto ela baixa (a sombra é o pull
       dele), e os outros fluxos seguem. O outro fluxo marcado **espera a vez** (`DesfechoSombra.Aguardando`: o pull
       normal dele, do cursor de sempre, com a marca guardada) sem descartar a sombra em andamento; só a de um fluxo que
       não está mais marcado, ou de outro esquema (a assinatura das tabelas não confere), é descartada. Um
       `ressincronizar_fluxo` (ou `ressincronizar`) novo do fluxo da sombra em andamento a descarta
       (`ProcessadorComandos`): a migração da nuvem que o mandou pode ter mudado o filtro no meio, e a sombra recomeça do
       0. Retoma do ponto em que parou (o caixa fechado, a rede caída). O teto da nuvem abaixo do cursor da sombra (a
       nuvem restaurada no meio dela) recomeça a sombra do 0.
     - **Pausadas durante a sombra do fluxo:** o pull normal dele, a purga e a recarga da janela de 90 dias
       (`PurgaJanelas`, `RecarregarJanelaSeParadoAsync`) e a purga de pessoa sem relevância (fluxo `pessoas`); retomam
       no ciclo depois da troca.
     - **O espaço no disco:** antes de começar, `SombraRessincronizacao.EspacoNecessarioAsync` estima o tamanho das
       tabelas do fluxo e dos índices delas vezes dois (a sombra e a `__novo`; a `__velho` reaproveita as páginas da
       tabela de antes) mais 64 MB de folga, contra o livre no disco da pasta do banco. O tamanho vem das páginas da
       `dbstat`; o e_sqlite3 que o PDV leva **não compila a `dbstat`** (visto no teste), e então vem da soma dos bytes das
       linhas de cada tabela do fluxo, vezes um mais o número de índices dela, mais metade (por cima), nunca mais que o
       banco inteiro pelas páginas (`page_count × page_size`: o tamanho do arquivo não conta o que está no `-wal`). O que
       cresce fora do fluxo (as vendas, o log) não pesa. Sem espaço, e também com o disco cheio no meio do download ou
       da cópia para as `__novo` (`SQLITE_FULL`, em qualquer passo da `ExecutarAsync`), a sombra sai e o fluxo vai **pelo
       caminho de antes** (o da 0.16.1: a versão local na marca e o cursor 0, por cima do espelho), com a ocorrência
       `RESSINCRONIZACAO_SEM_ESPACO` ("Pouco espaço para baixar os cadastros", com o necessário e o livre): o caixa nunca
       para de vender por falta de disco, só o que saiu do filtro fica até uma ressincronização com espaço.
     - **A troca que falha no banco local** (uma falha que não é de disco cheio nem de cancelamento) sobe para o ciclo, que
       tenta de novo no seguinte; a sombra conta as falhas (`sombra_controle.falhas_troca`) e, na terceira
       (`RessincronizacaoSombra.LimiteFalhasTroca`), ou logo na que não pode dar certo (o DDL de um índice ou gatilho fora
       da forma que a troca reescreve, `InvalidOperationException`), a sombra sai e o fluxo vai pelo mesmo caminho de
       antes, com a ocorrência `RESSINCRONIZACAO_SEM_SOMBRA` ("Cadastros baixados por cima", `DesfechoSombra.Desistida`):
       nunca a cópia repetida em todo ciclo, nem os outros fluxos e o heartbeat parados por ela.
     - **A troca** (`GenesisPDV.Data/Manutencao/SombraRessincronizacao.cs`, `TrocarAsync`), pelos passos da SYNC 6.11:
       `ATTACH` da sombra; para cada tabela do fluxo, a `<tabela>__novo` com o mesmo `create table` e a cópia das
       colunas **não geradas** (a lista do `Esquema.g.cs`: `orcamentos.valido_ate` é calculada) em lotes de 5.000 linhas
       pelo `rowid`, cada lote numa transação curta, e depois os índices com o sufixo de geração (`_g<n>`) e os gatilhos.
       Na **transação curta** (com `legacy_alter_table = ON`, para as chaves de outras tabelas não seguirem a
       `__velho`): as **linhas preservadas** passam do espelho para a `__novo` (`insert or replace`: a do espelho vence a
       da sombra) e a versão da sombra delas vai para `alteracoes_adiadas`; a troca; o cursor do fluxo = o final da
       sombra, a marca e o erro limpos; a reconstrução da pesquisa F2 marcada; e a ocorrência `RESSINCRONIZACAO`
       ("Cadastros baixados de novo", com as linhas, as removidas, as preservadas, as adiadas e os tempos). Depois do
       commit, `DETACH`, as `__novo` que sobraram saem e o arquivo da sombra é apagado.
     - **A troca é híbrida** (medida, não da SYNC original): cada `ALTER TABLE … RENAME` faz o SQLite reler o esquema
       inteiro (~6 ms no banco do caixa, medido na sessão): as 25 tabelas do `catalogo`, duas renomeações cada, davam
       ~300 ms de trava. Então a tabela com até `LimiteRegravacao` (2.000) linhas **no espelho e na sombra** é
       **regravada** na transação (`delete` + `insert … select` da `__novo`, alguns milissegundos), e só a maior é
       **renomeada** (`<tabela>` → `<tabela>__velho`, `<tabela>__novo` → `<tabela>`). No catálogo de 50 mil produtos do teste,
       só os `produtos` renomeiam: **troca de 24 ms** (`SombraRessincronizacaoTests`, na sessão: a
       cópia 250 ms, em lotes, e a limpeza 69 ms), abaixo do `busy_timeout` e do teto de consulta. Uma venda finalizada
       no meio da cópia grava normalmente (cada lote solta a trava), e a que chega na transação espera o
       `busy_timeout` e grava em seguida.
     - **Linhas preservadas por regra, não por lista** (`GenesisPDV.Data/Repositorios/PendenciasLocais.cs`): em qualquer
       tabela do fluxo, `criado_localmente = 1` ou com evento local pendente do agregado (pendente, enviando, erro
       temporário ou rejeitado que o ERP não descartou; as mesmas regras da SYNC 6.10). Hoje isso alcança `vales`,
       `orcamentos` e `itens_orcamento` (os itens do orçamento seguem o orçamento). A versão mais nova da sombra fica
       adiada e entra quando o evento sobe (o caminho do F3-B46 e do F3-B63; `LinhaNuvemJson` grava a linha da sombra no
       formato da adiada, e o `LinhaNuvemJsonTests` confere a ida e a volta pelo `ConversorLinha` em toda coluna de todo
       tipo do `Esquema.g.cs`). Entre as linhas que **não voltaram** na sombra ficam também as seguras das purgas
       (`PendenciasLocais.PessoaEmCurso` e `ValeEmVendaEmCurso`, as mesmas da purga de pessoa e da purga da janela): a
       pessoa cliente de uma venda local aberta, suspensa ou em pagamento, ou com evento de venda dela a subir, com as
       filhas no fluxo `pessoas` (categorias, relevância), e o vale num pagamento de venda em curso; sem isso a venda
       aberta perderia o cliente ou o vale no meio. Os vales e orçamentos já confirmados, sem evento pendente, vêm da
       sombra como qualquer linha.
     - **A nuvem restaurada pela sombra** (o teto abaixo do cursor, ou o `ressincronizar` do `db:pos-restauracao`): a
       linha preservada com `versao` acima do cursor da sombra é da nuvem de antes do backup. Nas tabelas com adiamento,
       como no caminho do F3-B71 (decisão 143), ela ganha a marca `-cursor` (o cursor local de antes da troca), a versão
       da sombra vai para a `alteracoes_adiadas` **mesmo menor** que a dela, e as adiadas do fluxo acima do cursor da
       sombra (de antes do backup) saem na mesma transação (`ResultadoTroca.Marcadas`, na ocorrência). Sem isso, o
       movimento do vale confirmado depois com a `versao_nuvem` baixa da nuvem restaurada passaria por refletido na linha
       (a versão de antes é maior) sem estar no saldo, e a linha da nuvem com o desconto seria recusada pela versão: o
       vale ficaria com o saldo de antes do uso.
     - **Não tocadas:** as tabelas só locais (`pessoas_locais`, `vendas_suspensas_locais`, `itens_venda_gelados` e as
       outras fora dos fluxos), `eventos_saida`, os movimentos, as vendas e `sequencias_locais`: a troca só mexe nas
       tabelas do fluxo, e o teste compara o conteúdo de cada tabela fora dele antes e depois.
     - **A limpeza** (`LimparAsync`): as `__velho` saem só com o **caixa livre** (nenhuma venda `em_andamento` ou
       `em_pagamento`), logo depois da troca ou no fim de um ciclo seguinte (`LimparPendenteAsync`); depois, os índices
       voltam ao **nome do modelo EF** (os `_g<n>` são provisórios: uma migração EF futura acha o índice pelo nome). Uma
       segunda troca do mesmo fluxo antes da limpeza descarta as `__velho` que sobraram antes de começar.
     - **A queda em qualquer passo é segura:** antes do commit, o espelho de antes continua em uso (as `__novo` saem e a
       sombra recomeça ou retoma); depois, só restam a limpeza e o arquivo. Na abertura do caixa
       (`InicializadorBanco`, antes do backup e das migrações), `ArrumarNaAberturaAsync` tira as `__novo`, as `__velho`
       (ninguém vende ainda) e devolve os nomes dos índices; com migração pendente, a sombra sai primeiro (as tabelas dela
       são do esquema de antes) e recomeça do zero no primeiro ciclo. Uma falha nessa arrumação (o banco, o arquivo da
       sombra preso por outro programa, um DDL fora da forma) não impede o caixa de abrir: o ciclo tenta a limpeza de novo.
     - **A pesquisa F2** é refeita pela reconstrução de sempre (`IndiceBuscaProdutos`, lotes de 5.000), marcada na
       transação da troca; até lá a pesquisa segue em memória. Não existe `pessoas_busca`.
     - **Efeito conhecido, no caso da nuvem restaurada:** um vale confirmado que a nuvem perdeu (emitido depois do backup
       e já sem evento pendente) sai do espelho com a troca até o reenvio dos eventos confirmados com payload (SYNC 8.6)
       o recriar na nuvem e ele descer de novo; o saldo dele não se perde (está nos eventos). Com o caminho de antes ele
       ficava no espelho.
     - **A restrição do ERP no `tipos_estoque.vendavel` continua** (README da API › decisão 152; SYNC 6.7): os caixas da
       0.13.0 à 0.16.1 não têm a sombra, e a linha que sai do filtro fica no espelho deles.
     - **A release R6** (D264: própria, separada da R5): o ensaio `ReleaseR6E2ETests` (o PDV desta árvore × a API desta
       árvore, no **décimo terceiro caixa** do `servidor.ts`: uma venda em andamento, o `ressincronizar_fluxo` de
       `catalogo` pelo ERP, a sombra e a troca com a venda aberta, a mesma venda com mais um item paga e confirmada, sem
       evento em erro e sem a sombra no disco); a **matriz de compatibilidade** ganha a `pdv-v0.16.1`
       (`tags-compatibilidade.txt`, a última antes da 0.17.0; o mais antigo em uso, o 0.13.0, já está nela); a
       **atualização direta** (`AtualizacaoPdv0170Tests`: o banco da 0.16.1 abre sem migração e sem a cópia de antes, o
       do 0.13.0 recebe todas, cada um com a venda pendente na fila e o catálogo marcado pela versão anterior, e a
       primeira troca não toca a fila); e a **volta de versão** pelo caminho da R4 (F3-B52c): sem migração, não há
       backup a restaurar (o da Situação 2 do `roteiro-volta-versao-pdv.md` é de uma atualização mais antiga e perderia as
       vendas desde ela), e a 0.16.1 instalada por cima (o `InitializeSetup` do Inno pede o "Sim" à versão mais antiga) lê o banco com a troca por limpar e a sombra pela metade (o
       mesmo histórico de migrações; as `__velho`, os índices `_g<n>` e o `pdv_ressinc.db` ela não lê, e a marca ela
       atende pelo caminho simples); a 0.17.0 de volta arruma tudo na abertura. **A mínima não muda** (0.15.0): nada da
       0.17.0 muda preço ou dinheiro num caixa antigo. **Publicação** como a da 0.16.1 (D295 (A), padrão até a
       confirmação do dono): o merge do PR-30 sobe a `<Version>`, e o "PDV release" (D282) publica `pdv-v0.17.0`.
     - **Documentos:** `docs/implantacao/notas-versao-pdv-0.17.0.md`, o roteiro manual `docs/implantacao/roteiro-release-r6.md`
       (com a tabela "coberto na sessão / no roteiro / não coberto") e a R6 do `checklist-ligar-fase3.md` (nada a ligar).
     Testes: `SombraRessincronizacaoTests` (Data, 15: a troca que tira o que saiu do filtro com os índices de volta ao
     nome do modelo, a queda em cada passo antes e depois do commit, a venda gravada no meio da cópia e da troca, as
     tabelas fora do fluxo intactas, a regravação e a renomeação, o espaço estimado pelo fluxo, que não muda com o
     log crescendo, a limpeza que falha sem impedir a abertura e a troca com 50 mil produtos),
     `RessincronizacaoSombraTests` (Sync, 19: o "pronto" do plano, um `ressincronizar_fluxo` de `catalogo` com uma venda
     em andamento que ganha itens durante a cópia e na troca, sem perder venda nem dado local; o vale local e o com evento
     pendente preservados e a linha adiada aplicada depois; o orçamento com evento pendente com os itens e a adiada
     aplicada quando o evento sobe; a pessoa com venda em curso e o vale no pagamento dela preservados; a purga e a
     recarga pausadas; sem espaço; o disco cheio na cópia; a troca que falha três vezes e a que não pode dar certo; dois
     fluxos marcados na vez de cada um, também pelo ciclo com o `ressincronizar`; o pedido novo com a sombra em
     andamento; a sombra interrompida que retoma; a nuvem restaurada no meio e a pela sombra com o vale e o orçamento; a
     sombra órfã), `LinhaNuvemJsonTests` (Sync, 2), os de antes adaptados (`NuvemRestauradaTests` com e sem a sombra,
     `CicloOnlineTests`; as datas dos vales das fixtures relativas a hoje, `DatasVale`), `AtualizacaoPdv0170Tests`
     (Data, 3) e o `ReleaseR6E2ETests`. **Não coberto na sessão:** o `dotnet test` e a troca no Windows do dono (o disco
     e o antivírus de lá; o arquivo da sombra preso, que o Linux da sessão não simula) e o roteiro da Treino.
150. **O material de treinamento da Fase 3 e a lista do que ligar, fechada** (Fase 3, F3-B69; roadmap §14, trilha
     "Treinamento e suporte"; D271). Só documentação em `docs/implantacao/`, sem código, sem migração, sem chave e sem
     `<Version>` nova: três roteiros curtos, um por público, com as telas descritas em texto (o nome da janela, o
     caminho no menu do ERP, os botões e as teclas) e exemplos inventados — `treinamento-fase3-operador.md` (suspender,
     troca e vale, comodato, etiqueta, peso digitado, promoções no cupom, o orçamento do `F9` e a baixa interna, se a
     loja ligar), `treinamento-fase3-quem-libera.md` (a janela de liberação com o crachá e o PIN, a tabela das
     liberações novas por permissão e perfil padrão, a conferência do fechamento e a baixa interna) e
     `treinamento-fase3-escritorio.md` (a venda do ERP, o cancelamento e a devolução pelo ERP, os vales, os orçamentos e
     as promoções) — e o `checklist-ligar-fase3.md` conferido e fechado (a R3 em tabela, as permissões e os caminhos das
     telas conferidos com o ERP e o resumo da ordem inteira).
     - **A fonte** são as notas de cada versão (`notas-versao-pdv-0.14.0.md` a `notas-versao-pdv-0.17.0.md`): o
       material não repete o passo a passo da instalação (os roteiros das releases) e cada parte diz a versão mínima do
       caixa. Uma versão nova do caixa que mude o balcão atualiza as notas **e** a parte do material e da lista que ela
       muda, no mesmo bloco da release.
     - **Conferido com o código** (as permissões dos perfis padrão em `packages/shared/src/perfis-padrao.ts`, os rótulos
       e as abas das Configurações em `apps/erp-web/src/paginas/configuracoes/rotulos.ts`): a liberação do lote vencido
       é só do Gerente (o Supervisor de caixa e o Encarregado não têm `pdv.venda.vender_vencido`), o comodato pede
       `pdv.vasilhame.comodato` (do Operador em diante; a lista dizia "—"), a foto, o limite de suspensas e o limite de
       valor ficam na aba **Parâmetros** (não na PDV), e os perfis personalizados se editam em Cadastros › Perfis de
       acesso. As notas da 0.17.0 e o passo 8 do roteiro da R3 ganharam o caminho certo.
     - **A atualização sozinha dos caixas** (o PR-22, Velopack, pendente do roteiro do dono no caixa da Treino, D293)
       não entra: os três roteiros e a lista só dizem que ela vem depois. **Falta a revisão do dono** (o "Pronto" do
       bloco): cada roteiro termina com a lista do que ele confere.
151. **O teste com dois caixas e o fechamento da Fase 3** (Fase 3, F3-B70; MD 6.3, 6.4; SYNC 14.4; D268, D269, D270).
     Sem código do PDV, sem migração, sem chave e sem `<Version>` nova (fica a 0.17.0 da R6). O e2e
     `tests/GenesisPDV.E2E.Tests/DoisCaixasE2ETests.cs` roda **dois caixas de verdade** (a tela, o banco local e a fila)
     contra a API local do `apps/api/test/e2e-pdv/servidor.ts` e prova cada corrida **pelo valor no banco da empresa**,
     não só pela tela: o vale usado em dois caixas sem internet (saldo −2,50, as duas utilizações e o
     `VALE_SALDO_NEGATIVO` no Dashboard); a troca no caixa da loja 1 com o vale usado no caixa da loja 2 (o vale com
     saldo 0, o pagamento por vale e o estoque das duas lojas); o comodato de 2 cascos com a devolução em ordem inversa
     entre os caixas (−2 com o `VASILHAME_COMODATO_NEGATIVO` aberto, 0 com ele resolvido); o mesmo CPF em dois caixas
     sem internet e no ERP (uma pessoa viva, a do ERP, com os aliases `mesclada_cpf` e as duas vendas nela); o orçamento
     disputado (online, a reserva recusa o segundo caixa; sem internet, os dois convertem, o orçamento fica com a venda
     que chegou primeiro e o `ORCAMENTO_CONVERTIDO_DUAS_VEZES` vai para a outra); e a troca de uma venda cancelada no ERP
     (online, o caixa recusa; sem internet, a nuvem aplica com o `TROCA_DE_VENDA_CANCELADA`, o vale de 4,99 e sem dar de
     novo a entrada do produto).
     - **A conferência no banco** usa o `Npgsql` só no projeto do E2E (versionado no `packages.lock.json` dele), com a
       conexão local de teste que o servidor do e2e grava em `doisCaixas.conexaoBanco` (tirada do `DATABASE_URL` do servidor, com a senha de
       desenvolvimento do `infra/docker-compose.yml`; nada de produção). O servidor ganhou os caixas 14 a 18 e uma
       segunda loja da Treino (`Loja 2 - Bairro`, com o caixa 01, o estoque e o operador e o gerente nela), e cada
       cenário usa o seu par de caixas (19 caixas no total, abaixo dos 30 terminais do plano da empresa do e2e).
     - **A ordem inversa do comodato é a que acontece na loja**, sem saldo declarado nem atalho: o caixa A empresta 2
       online; o B puxa o espelho (2) e perde a internet; o cliente devolve 2 no A, online (0); o A perde a internet e
       empresta 2 de novo; o cliente devolve 2 no B, que estima pelo espelho antigo; o B volta primeiro (−2, o alerta
       aberto) e o A depois (0, o alerta resolvido sozinho na projeção).
     - **Dois caixas na mesma sessão sem tela:** o teclado vai à janela ativa, então cada caixa é ativado inteiro antes
       de o outro abrir, e cada passo de tela chama `Janela.Activate()` antes das teclas. O ERP só cancela a venda de uma
       sessão fechada (o dinheiro já saiu da gaveta), então o cenário da venda cancelada fecha o caixa A e abre a sessão
       seguinte antes de perder a internet.
     - **A venda do ERP nos relatórios** não é repetida aqui: os testes do F3-B57 (`apps/api/test/integracao/
       finalizar-venda-erp.test.ts`) a provam, e o roadmap só aponta para eles.
     - **O fechamento da fase** (roadmap › Fase 3 › Definição de pronto, item a item): demonstrado, com a prova, ou
       pendente, de quem e por quê. As pendências do Windows das releases R3 a R6 ficam numa tabela única
       (`docs/implantacao/pendencias-windows-fase3.md`, todas "pendente do dono" até ele anotar o resultado); o dia da
       loja piloto (PDV-2) tem roteiro e lista de entrada (`docs/implantacao/roteiro-dia-loja-piloto.md`), pendente do
       dono dizer a loja, a data e quem lança a NFC-e no Nuvem3. O item da atualização se dividiu (D268): a falha de
       migração fechou na R4 (F3-B52c); o canal beta e a atualização automática ficam pendentes do PR-22, e as releases
       seguem pelo instalador atual (decisões 93 e 94). O protótipo `instalador/velopack-spike/` fica: a F3-Q33 foi
       respondida (A) Velopack (D293) e não volta ao dono.
152. **A base dos juros da parcela no espelho e os contratos do crédito no caixa** (Fase 4, F4-B21; MD 3.5.5; SYNC 9.25;
     PDV 16.13; README da API › decisão 331; D313, padrão até a confirmação do dono):
     - **O espelho `parcelas_credito_pessoas`** ganha `InicioJuros` (data, nula), `JurosPagosPeriodo` e `MultaPaga`
       (escala 2, em centavos no SQLite), que a nuvem calcula das baixas (F4-B22) e o recebimento no caixa (F4-B28) lê
       para não cobrar de novo os juros e a multa da parcela que já teve baixa parcial. Migração EF `CreditoParcelas`
       (sem pacote NuGet novo; vai às lojas na R7, 0.18.0): as colunas com nulo e zeros, a versão local das parcelas a 0
       e o cursor do `pessoas` a 0, como a `LogotipoLoja` fez com a loja (o PDV anterior descartou as colunas
       desconhecidas, e a linha não ganha versão nova só por elas). Nada local é apagado e a venda segue.
     - **Os testes de atualização** das releases publicadas passam a esperar as migrações da árvore depois delas
       (`MigracoesDepoisDa0161` no `AtualizacaoPdv0161Tests`, `MigracoesDepoisDa0170` no `AtualizacaoPdv0170Tests`, com a
       cópia de antes), e o `MigracaoTrocasValesTests` e o `MigracaoLogotipoLojaTests` olham o cursor do `operacao` para
       mostrar que a migração deles não volta cursor (o `pessoas` volta sempre, pela `CreditoParcelas`; o
       `MigracaoLogotipoLojaTests` para na `LogotipoLoja` para conferir que ela mesma deixa o `pessoas` em paz).
     - **A `CreditoParcelas` tem teste próprio:** o `MigracaoCreditoParcelasTests` (sobre o banco do 0.17.0: a versão
       local da parcela a 0, os dados dela iguais, as colunas novas com nulo e zeros, só o `pessoas` de volta a 0) e, no
       `AplicadorPullTests`, o 0.17.0 que gravou a parcela na versão da nuvem sem as três colunas e o app novo que, depois
       da migração, grava a **mesma versão** com a base dos juros (sem o `update ... versao = 0` ela seria recusada).
     - **Os contratos** (só os contratos, sem fluxo no caixa ainda): a liberação `AcaoLiberacao.LimiteCredito`
       (`limite_credito`, conferida com o `eventos.conferencias.json`), as fixtures `crediario.recebido` e
       `crediario.recebimento_cancelado` com o `payload_sha256` no `ContratosEventosTests` (a fábrica do evento vem no
       F4-B28) e, no `CicloOnlineTests`, as ações da Fase 4 (`ACOES_AUDITORIA_FASE4`) espalhadas no catálogo da nuvem e
       fora do `CatalogosNuvem.AcoesAuditoria` (o caixa só as grava com o recurso da R7, F4-B29).
153. **A base local do crédito no caixa: as regras, a estimativa, as verificações e a senha do cliente** (Fase 4, F4-B26;
     SYNC 14.1, 14.2; MD 4.5; PDV 16.8, 16.9; sem migração, sem pacote NuGet novo; só a base, sem fluxo no balcão
     ainda: a forma a prazo continua `Indisponivel` até o F4-B27):
     - **As regras puras em `GenesisPDV.Core/Credito/`**, portadas do `@genesis/shared` (F4-B2) e conferidas pelos
       mesmos vetores (`packages/shared/testes/financeiro/{juros-multa,parcelas,recebimento,credito}.vetores.json`,
       ligados ao `GenesisPDV.Core.Tests` no build como os de preço; `VetoresFinanceiroTests`): `RegrasJurosMulta`
       (juros simples por dia e multa uma vez, com o `resumoBaixas` da D309 e o limite do que se paga), `ParcelasCredito`
       (a divisão com os centavos na primeira, a taxa da adquirente, as parcelas da conta e as da caderneta do caixa, com
       os erros `quantidade_invalida`/`data_invalida`/`intervalo_invalido`/`valor_insuficiente` do shared),
       `RecebimentoCrediario.Alocar` (FIFO por vencimento, número e id, ou a seleção; juros e multa antes do principal) e
       `AtrasoCredito` (o atraso estimado e o bloqueio **maior** que N). Tudo em `decimal` pelo `Arredondamento`; a data
       do calendário (`DatasCredito`) é a do dia, sem hora. A base dos juros de cada parcela (`InicioJuros`,
       `JurosPagosPeriodo`, `MultaPaga`) vem do espelho `parcelas_credito_pessoas` (decisão 152), nunca nulo e zero no
       lugar (`ConsultasCreditoLocal.ParcelasEmAbertoAsync`).
     - **A estimativa (`ConsultasCreditoLocal.EstimativaAsync`, MD 4.5, no molde do `ComodatoEstimadoAsync`):** o
       `saldo_aberto` da linha de `saldos_credito_pessoas` + os pagamentos a prazo deste caixa não refletidos − o
       principal dos `crediario.recebido` não refletidos; o disponível = `max(0, limite − em aberto)`. O "refletido" é o
       de sempre (`ConsultasVendaLocal.RefletidoNaLinha` com a versão da linha, ou o cursor do `pessoas` ≥ o marcador de
       fim), **nunca o `calculado_em`** (é do relógio da nuvem). Os pagamentos saem das tabelas locais
       (`pagamentos_venda.pessoa_id`, aprovados, da forma a prazo pela marca ou pelo `tipo_forma` gravado), não do
       payload (que só leva o `pessoa_id` a partir do F4-B27); a venda ainda aberta (em andamento, em pagamento ou
       suspensa) já ocupa o limite, como o vale (decisão 132); a cancelada conta como no comodato (pendente com o
       cancelamento: nada; refletida com o cancelamento pendente: sai do aberto; o evento descartado não conta). O
       `crediario.recebimento_cancelado` não refletido devolve o valor ao aberto. O grupo da pessoa é o do comodato (o
       id definitivo, a pessoa local incorporada e os aliases), e o limite é o da nuvem: `pessoas.limite_compras`, senão
       `financeiro.limite_credito_padrao`; a pessoa local ainda não confirmada usa o `pdv.limite_padrao_cliente_pdv`
       (D206). Padrão das três chaves sem valor: 0,00 (não compra a prazo).
     - **As verificações (`VerificadorCredito.Verificar`)** na ordem do plano (1 a 9: a forma, a pessoa, o funcionário,
       o bloqueio manual, o atraso, o limite, as parcelas, o online e a senha), cada falha com o código, a mensagem do
       balcão e a liberação que a supera. São liberáveis com `pdv.pagamento.exceder_limite_credito`
       (`PermissoesPdv.ExcederLimiteCredito`; a ação `limite_credito` do evento vem no F4-B27): o atraso, o limite
       insuficiente, o limite zero (PDV 16.8 item 3; a nuvem responde o 409 da reserva do mesmo jeito), o crédito de
       funcionário para o próprio operador (PDV 16.9, pelo `usuarios.pessoa_id`) e a senha exigida do cliente sem hash
       (o cadastro rápido também). As outras (a forma, a pessoa inativa, excluída ou sem CPF/CNPJ, o funcionário sem a
       categoria `funcionario`, o bloqueio manual, as parcelas fora da forma ou abaixo do mínimo, o "exige online" sem
       conexão e a senha pendente, errada ou bloqueada) param sem liberação; uma liberação cobre todas as liberáveis
       juntas. **O crédito próprio pede sempre outra pessoa** (`FalhaCredito.ExigeOutraPessoa`,
       `ResultadoVerificacaoCredito.PrecisaSupervisor`; SYNC 14.2, "Funcionário usa crédito para si"): a permissão do
       próprio operador não basta (o gerente que a tem no perfil não lança o fiado para si sozinho), e o F4-B27b pede o
       PIN de um supervisor que não é o operador e cujo `usuarios.pessoa_id` não é a pessoa da venda, como as liberações
       que o caixa sempre pede (o PIX manual com `pdv.pix_manual_exige_supervisor`); a mesma liberação cobre as outras.
       O `parcela_valor_minimo` só vale com mais de 1 parcela (o R$ 5,00 em 1 parcela passa), como o ERP
       (`rascunho-erp.ts`) e o cadastro, que só liga o mínimo com o parcelar. O atraso é o `maior_atraso_dias` + os dias
       do calendário desde o `calculado_em` **no fuso da empresa** (`empresa.fuso_horario` do espelho, na
       `EstimativaCredito.FusoEmpresa`; sem a linha, Brasília), o mesmo da nuvem (`credito-pessoas.ts` e
       `credito-online.ts`): numa loja de outro fuso, contar no da loja erraria um dia na hora entre as duas
       meias-noites. Só com `saldo_vencido > 0`.
     - **A senha do cliente (`SenhaClienteLocal`, no `GenesisPDV.Sync` porque usa o `VerificadorArgon2`)** confere o
       `pessoas.senha_hash` como o PIN do login: fora dos limites da SYNC 4.2 vale como sem hash (não verifica, não conta
       erro, aviso no log só com o id da pessoa); 5 erros numa janela de 30 min bloqueiam por 30 min no
       `bloqueios_senha_local` com o tipo cliente e o id definitivo; o acerto apaga a linha. Nada da senha nem do hash
       no log ou no outbox.
     - **As chaves do crédito** lidas pelo `ConsultasCreditoLocal.ConfiguracaoAsync` (loja, empresa, padrão):
       `financeiro.dias_bloqueio_atraso` (30), `financeiro.juros_mes_pct` e `financeiro.multa_pct` (0),
       `pdv.crediario_exige_online` e `pdv.crediario_exige_senha_cliente` (desligadas), `pdv.primeiro_vencimento_dias`
       (30) e os dois limites padrão acima. Todas já descem ao caixa, e a aba 7 Parâmetros da Central as mostra
       (`CatalogoRotulosConfiguracao`, com o tipo novo `Percentual`, "2,5%", que aceita o texto e o número legado como o
       `ObterDinheiroAsync` do caixa e a nuvem: o `2` da multa que a 0036 não reescreveu aparece como "2%", o valor que
       vale; as do financeiro são só da empresa, sem o "por loja"). O padrão das chaves fica só no
       `ConfiguracaoCredito.Padrao`.
     - **Fica para os blocos seguintes:** o `FluxoPagamento.APrazo`, a reserva online, o evento com a pessoa e as
       parcelas e o cancelamento (F4-B27), o diálogo, o endereço do boleto e o comprovante (F4-B27b), o recebimento de
       crediário (F4-B28) e o recurso `CrediarioR7` (F4-B29).
