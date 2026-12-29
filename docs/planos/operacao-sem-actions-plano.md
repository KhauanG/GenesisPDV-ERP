# Operação sem o GitHub Actions — plano (OP-B1 a OP-B6)

Pedido do dono (24/11/2026): "minha cota de Actions acabou, continue o projeto, usando sandbox para testes, para não
precisarmos dos actions". Decisão **D70** (roadmap §16; `docs/planos/decisoes-do-dono.md`).

## Estado atual

- A CI (`.github/workflows/ci.yml`) roda no push da `main` e à mão: jobs `ts`, `integracao-pg18`, `imagens`
  (imagens Docker, shellcheck, testes do backup e dos logs do `implantar.sh`, compose de produção), `pdv`
  (`windows-latest`: build, impressora de teste, testes, instalador e o teste dele), `pdv-formatacao` e `e2e-sync`.
- A implantação (`.github/workflows/implantacao.yml`) monta as 3 imagens no runner, manda por SSH
  (`docker save | ssh docker load`), copia os arquivos da versão para `/opt/genesis/releases/<versão>`, roda o
  `instalar.sh` e o `implantar.sh implantar <versão>`, publica o instalador do PDV do último GitHub Release e confere as
  URLs públicas. O release do PDV (`pdv-release.yml`) monta o instalador no `windows-latest` (Inno Setup) e cria o
  GitHub Release `pdv-vX.Y.Z`.
- Sem cota de Actions, nenhum desses três roda. As sessões do Claude Code têm Docker (o `dockerd` sobe na sessão),
  PostgreSQL 16 local, o .NET SDK e o `shellcheck`; o PostgreSQL 18 vem da imagem `postgres:18-alpine`.

## Fora do escopo

- Mudar a arquitetura de produção (VPS, Traefik, Cloud SQL) ou a ordem das fases.
- Disparar ou apagar workflows do GitHub; os arquivos de `.github/workflows` continuam valendo para quando a cota
  voltar (nada é removido).
- Qualquer credencial na sessão: a sessão nunca recebe a chave SSH da VPS nem segredo de produção.

## Perguntas ao dono

- **D70-Q1 = (A) e D70-Q2 = (A) — respondidas (24/11/2026), com autonomia para a sessão:** "Eu autorizo você a fazer
  as duas coisas de forma autonoma, usar o VPS para os comandos de terminal e tambem tudo relacionado ao release no
  GitHub" (`docs/planos/decisoes-do-dono.md`). A sessão não alcança a VPS por SSH (só HTTPS sai da sessão) e não
  recebe credencial da produção: por isso o OP-B4 (a VPS busca o pedido no repositório público, nunca o contrário).
  O merge na `main` continua só com a liberação do dono; a sessão só pede a implantação de commit que já está nela.

## Blocos

### OP-B1 — Verificação local completa (substitui a CI)

- **Objetivo:** um comando, `scripts/verificar-local.sh` (e `pnpm verificar:local`), que reproduz **todos os jobs
  da CI que rodam em Linux**, na ordem e com os mesmos comandos do `ci.yml` (leia o `ci.yml` e o
  `.github/scripts/mudancas.sh`), e imprime uma tabela final job × resultado × tempo, com saída ≠ 0 se algum falhar.
  - `ts`: install frozen, format, lint, typecheck, schemas Drizzle × migrações versionadas, `verificar:esquema-pdv`,
    testes unitários (shared, API, ERP) e build.
  - integração da API no **PostgreSQL 16** (o local) **e no 18** (container `postgres:18-alpine` numa porta livre,
    derrubado no fim, mesmo com falha), com as mesmas variáveis do job `integracao-pg18`.
  - `imagens`: build das 3 imagens Docker (sem push), shellcheck dos scripts de produção, testes do backup e dos
    logs do `implantar.sh`, validação do compose de produção (inclusive o teto somado de 2,5 GB).
  - PDV no Linux: `dotnet restore --locked-mode`, build Release, testes (os que exigem Windows ficam pulados, como
    hoje no Linux) e `dotnet format --verify-no-changes`, de dentro de `apps/pdv`.
  - `e2e-sync`: API local + PDV headless (`apps/api/test/e2e-pdv/rodar.sh`).
  - Opções: `--so <job,...>`, `--pular <job,...>`, `--mudancas <base>` (usa o `mudancas.sh` para rodar só o que mudou,
    como a CI). Sobe o `dockerd` e o PostgreSQL 16 local se não estiverem no ar (como o hook da sessão). Logs de cada
    job em `.verificacao-local/` (no `.gitignore`).
- **Documentação:** `CONTRIBUTING.md` › CI e `CLAUDE.md` (Checks e "GitHub nas sessões na nuvem"): enquanto não houver
  cota (D70), o `verificar-local.sh` completo é o portão antes de cada PR e antes de cada merge na `main`, e o
  resultado (tabela) vai no corpo do PR. O que só o Windows cobre (testes do spooler/impressora reais, instalador e
  o teste dele) fica registrado como **não coberto** até o OP-B3.
- **Pronto:** o script roda inteiro na sessão, verde, na `main` atual; um teste do próprio script com um job forçado a
  falhar mostra a tabela e a saída ≠ 0; o PostgreSQL 18 sai sempre (trap).

### OP-B2 — Implantação pela VPS, sem o Actions

- **Objetivo:** `infra/producao/implantar-sem-actions.sh <commit-da-main>` — o dono roda como root no terminal da VPS
  (um comando, passo a passo no README da produção). Ele reproduz o `implantacao.yml`, com as mesmas conferências:
  1. o commit tem o formato aceito pelo workflow (12 a 40 hexadecimais) e é **ancestral da `origin/main`** do
     repositório público `https://github.com/KhauanG/GenesisPDV-ERP` (clone ou fetch num diretório próprio,
     `/opt/genesis/fonte`, root 700, sem token);
  2. a versão é o commit de 12 caracteres, igual ao workflow;
  3. monta as 3 imagens com os mesmos Dockerfiles e tags (`genesis-api:<versão>`, `genesis-web:<versão>`,
     `genesis-backup:<versão>`), com `nice`/`ionice` e aviso de que leva alguns minutos e usa CPU da VPS;
  4. copia `docker-compose.yml`, `implantar.sh`, `instalar.sh`, `compose.env.exemplo` e `genesis.env.exemplo` para
     `/opt/genesis/releases/<versão>` (chmod +x nos .sh);
  5. roda `instalar.sh` e `implantar.sh implantar <versão>` (que já faz proxy do Cloud SQL, migrações, troca de versão,
     saúde e a volta automática);
  6. opcional `--publicar-pdv`: baixa do GitHub Release mais recente `pdv-v*` (API pública) o instalador e o `.sha256`,
     confere e chama `implantar.sh pdv publicar` exatamente como o workflow (mesmo formato do sha256);
  7. confere as URLs públicas como o passo "Conferência pelas URLs públicas" do workflow e imprime o resumo (sem
     imprimir segredo nem estado sensível).
  - Recusa se não for root, se o commit não for da `main`, se faltar espaço em disco (limiar documentado) ou se já
    houver outra implantação rodando (a trava do `implantar.sh`). `--simular` mostra o que faria sem montar nem
    trocar nada. Limpa imagens antigas do Genesis além das N mais recentes (as que o `implantar.sh voltar` precisa
    continuam).
- **Teste na sessão:** `shellcheck`; teste de unidade com `docker`, `git`, `curl` e o `implantar.sh` falsos
  (formato do commit, ancestralidade, ordem das etapas, `--simular`, `--publicar-pdv` com sha256 certo e errado); e
  um ensaio de ponta a ponta no Docker da sessão com o `testar-local.sh` (raiz `/opt/genesis` falsa num diretório
  temporário, sem tocar produção).
- **Documentação:** `infra/producao/README.md` › nova seção "Implantar sem o GitHub Actions (D70)", com o passo a passo
  para o dono (abrir o terminal da VPS, colar o comando, o que esperar, como voltar com `implantar.sh voltar`).
- **Pronto:** testes acima verdes; o README tem o roteiro; nada muda no `implantacao.yml`.

### OP-B3 — Instalador do PDV sem o runner Windows, e o release pela sessão (D70-Q2 = A)

- **Objetivo:** `apps/pdv/instalador/linux-wine/gerar-instalador.sh [--versao X.Y.Z]` monta, no Linux da sessão, o
  mesmo instalador que o `pdv-release.yml` monta no Windows (leia o workflow, o `gerar-instalador.ps1` e o
  `GenesisPDV.iss`): `dotnet publish` `win-x64` com as mesmas opções (autocontido, `PDV_URL_API` padrão igual), e o
  `GenesisPDV.iss` compilado pelo Inno Setup **6 (versão fixada, a mesma do script do Windows)** no Wine (`wine64`
  do apt; o instalador do Inno baixado de `files.jrsoftware.org` com o **sha256 fixado no script e conferido** antes de
  rodar, num prefixo do Wine próprio e descartável). Saída: `GenesisPDV-Setup-X.Y.Z.exe` e o `.exe.sha256` no mesmo
  formato do release (confira no `pdv-release.yml` e no `implantar.sh pdv publicar`). Sem assinatura (o release atual
  já sai sem certificado: confira com `osslsigncode verify` no `pdv-v0.13.0` publicado; se ele estiver assinado,
  pare e registre como não coberto). Nada vai para o repositório além dos scripts (saída em pasta ignorada).
- **Teste na sessão:** um teste confere o instalador gerado sem instalar: é um PE do Windows, a versão do arquivo é a
  pedida, a lista de arquivos dentro dele (extraída com `innoextract` do apt) bate com a da publicação `win-x64` e com
  a do instalador `pdv-v0.13.0` publicado (só as diferenças esperadas de versão), e o sha256 confere. O "instala, abre,
  reinstala e desinstala" (`testar-instalador.ps1`) continua só no Windows: registrado como **não coberto**, com o
  roteiro manual de conferência no primeiro caixa (README do PDV).
- **Release pela sessão:** `apps/pdv/instalador/linux-wine/publicar-release.sh X.Y.Z` cria, pela API REST do GitHub
  (`gh api`), a tag `pdv-vX.Y.Z` num commit **da `main`** (recusa se não for ancestral da `origin/main`, se a versão
  não for a do `apps/pdv/Directory.Build.props` desse commit ou se o release já tiver arquivos, como o workflow) e o
  release com o `.exe` e o `.exe.sha256` (upload em `uploads.github.com`), com as mesmas notas do workflow. Teste com o
  `gh` falso (a ordem das chamadas e as recusas); nenhum release de verdade no teste.
- **Documentação:** README do PDV (decisão nova, "Instalar na loja" com o caminho sem o Actions), `CONTRIBUTING.md`,
  e o `verificar-local.sh` ganha o job opcional `pdv-instalador` (fora da rodada padrão se o Wine não estiver
  instalado, com o aviso).
- **Pronto:** o instalador da versão atual (0.13.0) gerado na sessão passa no teste acima; os testes do
  `publicar-release.sh` verdes; nenhum release criado por este bloco.

#### OP-B3 ampliado — o pacote do Velopack sem o runner Windows (F3-B8, 26/11/2026)

Spike do F3-B8 (`docs/planos/fase3-plano.md` › F3-B8; README do PDV › decisão 100). O que vale para o PR-22, se o
roteiro do Windows do dono passar:

- **Empacotar no Linux da sessão (critério (a), comprovado):** `vpk "[win]" pack -r win-x64 …` do **vpk 1.2.161**
  (a versão estável mais nova com mais de duas semanas; o `contentHash` do pacote no nuget.org fixado no script e
  conferido a cada instalação, numa pasta própria, nunca global) monta, a partir da publicação `win-x64` do
  `dotnet publish`, o `-full.nupkg`, o `-delta.nupkg` contra o anterior que achar na pasta de releases, o
  `releases.<canal>.json` (o feed, com SHA1 **e** SHA256), o `-Setup.exe` (o `setup.exe` do Velopack com o pacote
  completo anexado em zip) e o `-Portable.zip`. **Sem Wine** para empacotar: só o `zstd` do apt (o vpk monta os deltas
  com ele no Linux). O Wine fica só para o ensaio. Os binários do Velopack (`Update.exe`, `setup.exe`, o stub) saem
  **sem Authenticode**, como o instalador atual (`osslsigncode verify`: "No signature found").
- **O Setup.exe da pasta de releases é sempre o da última versão empacotada:** o de cada versão se guarda logo depois do
  `pack` dela (o script do spike guarda o da 1.0.0 para o roteiro; o primeiro ensaio instalou a 1.0.2 por isso).
- **A assinatura (logística da D70, F3-B33):** o manifesto (`manifesto.<canal>.json`) é gerado na sessão junto com o
  pacote, e o dono o assina no PC dele com o OpenSSH que já vem no Windows 10/11 —
  `ssh-keygen -Y sign -f <chave> -n genesispdv-atualizacao manifesto.<canal>.json` — gerando o `.sig` ao lado; a chave
  (Ed25519, com senha) só existe no PC dele, e a parte pública entra no build do PDV. A sessão nunca vê a chave: ela
  confere o `.sig` com a chave pública (`ssh-keygen -Y verify`) antes de o dono publicar. O feed, os pacotes, o
  manifesto e o `.sig` vão juntos para `download.<domínio>/pdv/<canal>/` pelo comando do OP-B2 (F3-B31/B33).
- **A mínima permitida do manifesto nunca é a versão publicada:** fica igual ou abaixo da versão anterior em uso nos
  caixas (o caixa a grava como piso antes de baixar, e a volta abaixo do piso é proibida: com a mínima igual à versão
  nova, uma migração que falha deixa o caixa sem a volta automática). É um valor separado do `versao_minima` do
  heartbeat (o que força a atualização com carência); o comando de publicação do F3-B31 recebe os dois e recusa a
  mínima permitida igual ou acima da versão publicada (README do PDV › decisão 100).
- **Os scripts do spike** (protótipo descartável, `apps/pdv/instalador/velopack-spike/`, fora do `GenesisPDV.slnx` e de
  qualquer build do PDV; saem no F3-B33): `gerar-pacotes-teste.sh` (as três versões do protótipo, as pastas de feed boas
  e adulteradas, assinadas com uma chave **de teste** gerada na hora, a conferência do conteúdo e o
  `velopack-spike-roteiro.zip` com o `ROTEIRO.txt`, em `apps/pdv/publish/velopack-spike/`, ignorada) e
  `ensaiar-no-wine.sh` (o roteiro inteiro no Wine, com cada resultado conferido; `--com-inno` instala antes o
  GenesisPDV pelo instalador atual e confere a convivência).
- **Não coberto na sessão** (o roteiro do Windows do dono, `apps/pdv/instalador/velopack-spike/ROTEIRO-WINDOWS.txt`):
  o SmartScreen do Setup.exe baixado, o Smart App Control (F3-Q35 b), a janela de progresso e a reabertura do
  `Update.exe` no Windows de verdade, o caixa com a conta comum (sem administrador), a ACL do `%ProgramData%` e o
  Windows 10 22H2.

### OP-B4 — Vigia da implantação na VPS (a sessão pede, a VPS busca)

- **Por quê:** o dono autorizou a sessão a implantar (D70), mas a sessão não abre conexão com a VPS e não deve ter
  credencial dela. O vigia inverte o sentido: a **VPS** consulta o repositório **público** (só leitura, sem token) e
  implanta o que a `main` pedir. Ninguém de fora do repositório consegue pedir: criar tag exige permissão de escrita
  nele (as mesmas pessoas que já podem juntar na `main`).
- **Pedido:** uma tag no repositório público com o nome `implantar/<AAAAMMDD-HHMMSS>` (implantar) ou
  `implantar-pdv/<AAAAMMDD-HHMMSS>` (implantar e publicar o PDV do último release, o `--publicar-pdv`), apontando para
  um commit **ancestral da `origin/main`** (o `implantar-sem-actions.sh` já recusa o resto). Pedidos antigos não
  rodam: na instalação, o vigia marca as tags que já existem como vistas; depois, roda só o pedido mais novo ainda não
  visto e marca os anteriores como pulados. Pedido de um commit mais velho que o atual é permitido (é a "volta").
- **Peças (em `infra/producao/vigia/`):** `vigia-implantacao.sh` (uma rodada: `git ls-remote --tags` do repositório
  público, escolhe o pedido, chama `implantar-sem-actions.sh [--publicar-pdv] <commit>` com a trava de sempre, grava o
  estado em `/opt/genesis/vigia/` root 700); `genesis-vigia.service` + `genesis-vigia.timer` do systemd (a cada 2
  minutos, `Nice`/`IOSchedulingClass=idle`, sem rede além do HTTPS de saída que a VPS já tem); `instalar-vigia.sh`
  idempotente (instala/atualiza as unidades, marca as tags existentes como vistas, liga o timer) e
  `--desligar`/`--estado`. Depois de cada implantação que deu certo, o vigia se atualiza com a versão dele do commit
  implantado (só se o arquivo mudou, conferido pelo sha256; uma falha aqui não desfaz a implantação).
- **Resultado visível para a sessão:** o único dado novo público é `https://<DOWNLOAD_DOMINIO>/implantacao/estado.json`
  com **só** `{pedido, commit (12), resultado: recebido|em_andamento|ok|falhou|recusado, inicio, fim}` — o nome da
  tag e o commit já são públicos no repositório; nada de log, versão de software, estado da VPS ou mensagem de erro
  (isso fica no log do vigia na VPS, que o dono vê com `instalar-vigia.sh --estado`). Sirva pelo mesmo caminho do
  `pdv/atual.json` (descubra como o `implantar.sh pdv publicar` grava a página de download e use o mesmo volume).
  Registre no CLAUDE.md que este arquivo é a única saída pública da VPS, por decisão do dono (D70).
- **Lado da sessão:** `scripts/pedir-implantacao.sh <commit> [--publicar-pdv]` confere que o commit está na
  `origin/main`, cria a tag pela API REST (`gh api repos/<repo>/git/refs`), e acompanha o `estado.json` e o
  `/saude` (o `no_ar_desde` muda) até `ok`/`falhou`/`recusado` ou o tempo limite, imprimindo o resultado. Teste com
  `gh` e `curl` falsos.
- **Teste na sessão:** shellcheck; teste de unidade do vigia com `git`, `implantar-sem-actions.sh` e `systemctl`
  falsos (escolha do pedido, pedidos antigos ignorados, trava ocupada = tenta na próxima rodada, recusa de commit fora
  da `main`, `implantar-pdv/` passa o `--publicar-pdv`, estado.json só com os campos permitidos, autoatualização);
  `systemd-analyze verify` nas unidades.
- **Documentação:** README da produção › "Vigia da implantação" com o passo a passo do dono para instalar (um
  comando no terminal da VPS, o que esperar, como desligar e como ver o log); README da API (decisão nova);
  CLAUDE.md (como a sessão pede a implantação e confere o resultado).
- **Pronto:** testes verdes; o passo a passo no README; nada roda na produção até o dono instalar.

### OP-B5 — Memória do container de tarefa

- **Por quê:** no ensaio do OP-B2 (`testar-local.sh --sem-actions`), o `implantar.sh tarefa empresa-criar` passou dos
  128 MB do `genesis-tarefa` (o kernel registrou "Memory cgroup out of memory"; pico de ~114 MiB numa tarefa que o
  README dava como 82 MiB). Em produção, o "criar empresa" (ou uma migração maior) pode falhar por falta de memória.
- **Objetivo:** medir o pico de cada comando da tarefa (`migrar-controle`, migrações de empresa, `empresa-criar`,
  `admin-criar`, as referências) com a imagem de produção, separar o que é da sessão (o certificado extra do proxy nas
  imagens base) do que é da aplicação, e escolher: reduzir o pico (o que carrega memória à toa) e/ou redistribuir os
  limites **sem passar do teto de 2,5 GB somados** da decisão do dono de 03/11/2026 (ex.: tarefa 192 MB e API
  1984 MB, o heap de 1,5 GB da API continua cabendo). O CI e o teste local já conferem a soma.
- **Teste:** o `testar-local.sh` passa inteiro, sem ajuste, com o limite final; o pico medido fica registrado no
  comentário do compose e no README da produção.
- **Pronto:** ensaio `testar-local.sh --sem-actions` verde no repositório como está.

### OP-B6 — `--acompanhar` sem perder o fim da saída (correção da CI da `main`)

- **Por quê:** na CI da `main` depois do merge do PR-16 (25/11/2026), o passo "Implantação sem o Actions (testes de
  unidade)" falhou no cenário "Fora do terminal": o `--acompanhar` mostrou a implantação até a etapa 6 e saiu sem o
  resumo ("Versão: … no ar."), embora a implantação tenha terminado. Na sessão o teste passa (6 rodadas seguidas). O
  `--acompanhar` e o `desacoplar` dependem do `tail -f --pid`, que pode encerrar sem ler o que foi escrito no log
  pouco antes de o processo da implantação sair (corrida entre a última escrita e a conferência do pid). O código de
  saída já vinha certo (o `wait`); só a saída mostrada no terminal ficava cortada.
- **Objetivo:** trocar o `tail -f --pid` por um acompanhamento que **sempre** mostra o log inteiro: confere se o
  processo ainda vive **antes** de ler o que falta, e lê uma última vez depois de ele sair (inclusive o processo filho
  já terminado e ainda não recolhido pelo bash — zumbi — conta como terminado). Vale para o `desacoplar` e para o
  `--acompanhar`; o Ctrl+C continua só parando de mostrar. Procure o mesmo padrão no `vigia-implantacao.sh` e nos
  outros scripts de `infra/producao` e `scripts/`.
- **Teste:** um teste que reproduz a corrida de forma determinística (o processo escreve as últimas linhas e sai logo
  em seguida, repetido muitas vezes, ou com um dublê de `kill`/`tail` que force a ordem ruim) e falha com o código
  antigo; o cenário "Fora do terminal" continua verde; shellcheck.
- **Pronto:** testes verdes; o README da produção e a decisão 215 do README da API atualizados.

### OP-B7 — Vigia: implantar cada commit novo da `main` (D119 = A)

- **Por quê:** em 25/11/2026 a sessão não conseguiu criar a tag `implantar/…` (a rede da sessão recusa escrita no
  caminho `git/refs` da API do GitHub; criar e juntar PR funcionam). O dono decidiu (D119 = A): o merge que ele libera
  vale também como "pode implantar".
- **Regras do vigia (`infra/producao/vigia/vigia-implantacao.sh`):**
  - a cada rodada, `git fetch` só da `main` do repositório público (como hoje); se a ponta da `main` é um commit que o
    vigia **ainda não tratou**, ele o implanta com o `implantar-sem-actions.sh <commit>`. **Uma vez por commit**: um
    commit que falhou, foi recusado ou foi implantado não roda de novo sozinho (o próximo merge, sim). Isso também
    impede que o vigia desfaça uma volta feita pelo dono (`implantar.sh voltar`): a ponta da `main` já foi tratada.
  - **janela:** não começa implantação automática entre **17:00 e 23:59** no horário de Brasília
    (`TZ=America/Sao_Paulo`); configurável num arquivo do vigia (root 600, padrão `17-24`), com o formato conferido.
    Uma implantação que já começou não é interrompida.
  - **instalação:** se a versão no ar (o `versoes/atual` do `implantar.sh`) já é a ponta da `main`, marca a ponta como
    tratada; senão, deixa pendente e a implanta na próxima rodada dentro da janela (é o caso logo depois do merge deste
    bloco: o dono reinstala o vigia e a `main` nova entra no ar sozinha).
  - **PDV:** quando o release `pdv-vX.Y.Z` publicado mais novo (não rascunho, não pré-release; a mesma regra do
    `--publicar-pdv` de hoje) tem sha256 diferente do que a página de download serve, publica-o — junto com a
    implantação, se houver uma, ou sozinho, **sem** remontar nem trocar a versão (crie no `implantar-sem-actions.sh`
    uma opção só para isso, com as mesmas conferências do `--publicar-pdv`, ou chame o `implantar.sh pdv publicar` da
    versão atual com o download e o sha256 conferidos como hoje). Um release com arquivo inválido não é tentado de novo
    a cada rodada (fica registrado no log e no estado).
  - **tag de pedido do dono:** continua aceita como hoje (pedido manual: forçar ou voltar uma versão), roda na hora
    (fora da janela também) e tem prioridade sobre o automático da mesma rodada.
  - o `estado.json` continua só com `{pedido, commit, resultado, inicio, fim}`; no automático, `pedido` = `main` (ou
    `pdv` na publicação só do PDV). Nada de log, versão de software ou erro nele.
  - a autoatualização do vigia continua (depois de um `ok`, com o script do commit implantado).
- **Lado da sessão:** `scripts/pedir-implantacao.sh` vira só acompanhamento (o nome pode mudar para
  `scripts/acompanhar-implantacao.sh`; deixe o antigo avisando): dado um commit da `main`, espera o `estado.json`
  mostrar esse commit com `ok`/`falhou`/`recusado` (e o `no_ar_desde` do `/saude` mudar), imprime a hora prevista
  quando estiver dentro da janela, e nunca cria tag. Atualize o CLAUDE.md (Regras de trabalho › Deploy em produção):
  depois de cada merge liberado pelo dono, a sessão avisa o dono, acompanha e conta o resultado.
- **Teste:** os do vigia e do acompanhamento com dublês (git real num repositório local; `date`/`TZ` controlados):
  ponta nova implantada uma vez só; falha não repete; volta do dono não é desfeita; janela (16:59 roda, 17:00 e 23:59
  esperam, 00:00 roda); instalação com a versão no ar igual ou diferente da ponta; PDV novo publicado sozinho, sem
  rebuild; release inválido não repete; tag manual com prioridade e fora da janela; `estado.json` só com os campos
  permitidos; shellcheck; `systemd-analyze verify`.
- **Documentação:** README da produção › Vigia da implantação (o que o dono faz: reinstalar uma vez depois do merge;
  como desligar; como forçar ou voltar com a tag pelo site do GitHub), README da API (decisão nova), CLAUDE.md.
- **Pronto:** testes verdes; nada roda na produção até o dono reinstalar o vigia.

### OP-B8 — Release do PDV pelo site do GitHub (D120)

- **Objetivo:** documentar e preparar o caminho do próximo release (PDV 0.14.0) sem a sessão escrever no GitHub:
  `apps/pdv/instalador/linux-wine/preparar-release-manual.sh X.Y.Z` (ou uma opção do `publicar-release.sh`) faz as
  mesmas conferências de antes de publicar (commit da `main`, versão do `Directory.Build.props`, árvore limpa, o
  `.conferido` e o sha256) e deixa numa pasta os dois arquivos a anexar e o texto das notas do release; o README do
  PDV ganha o passo a passo do dono (desligar o workflow "PDV release" na aba Actions — D71 —, Releases › Draft a new
  release, a tag `pdv-vX.Y.Z` nova na `main` no commit indicado, anexar os dois arquivos, publicar) e o que a sessão
  confere depois (a API pública de releases e, depois do vigia, o `pdv/atual.json`). O `publicar-release.sh` continua
  para quando a sessão tiver escrita no GitHub (aviso claro quando a escrita é recusada pela rede da sessão).
- **Teste:** com dublês, as recusas do preparo (fora da `main`, versão errada, sem conferência) e o conteúdo da pasta.
- **Pronto:** teste verde; o roteiro no README do PDV; CONTRIBUTING.md e CLAUDE.md apontam para ele.

### OP-B9 — O vigia se atualiza por inteiro a cada implantação (D121)

- **Objetivo:** depois da reinstalação do dono no PR-16b, nenhuma mudança do vigia volta a pedir comando na VPS.
  Hoje, depois de uma implantação "ok", o vigia só troca o próprio `vigia-implantacao.sh` pelo do commit implantado;
  a unidade e o timer do systemd (`genesis-vigia.service`, `genesis-vigia.timer`) e o resto do que o
  `instalar-vigia.sh` prepara (a cópia do `implantar-sem-actions.sh`, a janela, a pasta pública do estado) só mudam
  quando o dono reinstala. Passa a ser assim: depois do "ok", o vigia roda a atualização do commit implantado (por
  exemplo, `instalar-vigia.sh --autoatualizar` daquele commit, fora do terminal, sem a etapa que dá os pedidos
  antigos por vistos e sem mexer nos tratados nem na janela que existe), que troca só o que mudou, por rename, e faz o
  `daemon-reload`. Regras: a unidade e o timer novos só entram depois de conferidos (`systemd-analyze verify` e o
  formato esperado); se a conferência ou a troca falhar, fica tudo como estava (a implantação continua "ok", o motivo
  vai só para o `vigia.log`, nada no `estado.json`) e o vigia continua rodando no agendamento antigo; a rodada em
  andamento termina com os arquivos antigos; um commit anterior ao OP-B9 (uma volta do dono) mantém o comportamento
  de hoje (só o programa do vigia, como antes) e não desfaz a instalação; o timer não pode ficar desligado nem
  duplicado depois da troca. O `instalar-vigia.sh` à mão continua valendo (primeira instalação, `--estado`,
  `--desligar`).
- **Teste:** com dublês (o systemd e o git locais, como no `testar-vigia-implantacao.sh`): a unidade ou o timer que
  mudam no commit implantado são trocados e recarregados; os iguais não mexem em nada; a unidade inválida é recusada
  e a antiga fica; uma volta a um commit sem o `--autoatualizar` não quebra; o `--desligar` do dono é respeitado (o
  vigia desligado continua desligado); nada vai ao `estado.json`.
- **Pronto:** testes verdes; README de `infra/producao` › Vigia da implantação (a reinstalação do PR-16b é a última
  feita à mão; quando ainda é preciso o comando: só se o vigia parou ou foi desligado), README da API › decisões,
  CLAUDE.md; nada muda na API, no ERP, no PDV nem nas migrações.

### OP-B10 — A página de download do PDV também em `downloadgenesis.grupoicebeer.com.br` (D281)

- **Pedido do dono (25/12/2026):** "Hospede essa versão do pdv e as próximas em downloadgenesis.grupoicebeer.com.br".
  O registro A `downloadgenesis` no DNS da Hostinger, apontando para a mesma VPS, é criado fora do repositório (pelo
  dono ou pela sessão do canal, sem mexer nos outros registros).
- **Objetivo:** a mesma página de download (a página, `/pdv/atual.json`, o instalador em `/pdv/` e o
  `/implantacao/estado.json`) responde, com certificado próprio do Let's Encrypt, em `downloadgenesis.<domínio>`, sem
  tirar o `download.<domínio>` (D281: os dois ficam; o antigo continua sendo o do `estado.json`, do
  `implantar-sem-actions.sh`, do `acompanhar-implantacao.sh` e das conferências do release; o novo é o que se passa às
  lojas). Nenhum comando novo na VPS: o `.env` que existe lá não muda, e o endereço novo sai de um padrão no
  `docker-compose.yml` (variável opcional, por exemplo `DOWNLOAD_DOMINIO_ALTERNATIVO`, com o padrão
  `downloadgenesis.grupoicebeer.com.br`, documentada no `compose.env.exemplo`).
- **Como:**
  - Traefik: um **router próprio** para o endereço novo (por exemplo `genesis-download-alternativo`), com o mesmo
    entrypoint, o mesmo certresolver e o mesmo serviço `genesis-web`, e não um `Host(a) || Host(b)` no router que existe:
    assim o certificado do endereço novo é pedido à parte, e um DNS ainda sem propagar ou uma falha do Let's Encrypt no
    novo não mexe no certificado nem na renovação do `download.` (os labels dos dois routers no mesmo container).
  - nginx (`apps/erp-web/nginx/genesis.conf`): o `server` do download passa a atender os dois nomes (hoje
    `server_name ~^download\.;`, que não casa com `downloadgenesis.`; por exemplo `~^download(genesis)?\.`), com os
    mesmos cabeçalhos e a mesma CSP; qualquer outro host continua caindo no ERP (o `default_server`). Nada do ERP muda.
  - A página (`nginx/download/`) não pode ter o endereço antigo fixo (conferir `index.html` e `pagina.js`: os links
    são relativos).
- **Fora do escopo:** tirar o `download.`; mudar o que o vigia publica ou de onde (continua o último GitHub Release
  `pdv-vX.Y.Z`, D120: a sessão não escreve no GitHub, então cada versão nova do PDV continua dependendo de o dono criar o
  release pelo site); mexer no DNS pelo repositório.
- **Teste:** onde o roteamento por host já é testado (o teste da imagem do ERP/nginx no job `imagens`, o
  `infra/producao/teste/testar-local.sh` com o Traefik local e o compose de produção, e o que o
  `scripts/verificar-local.sh` roda): o host `downloadgenesis.<domínio de teste>` recebe a página de download, o
  `/pdv/atual.json` e os cabeçalhos do download (a CSP do download, não a do ERP); `download.` continua igual; um host
  qualquer (`downloadx.`, `genesis.`, o do ERP) continua no ERP; o compose de produção valida (`docker compose config`)
  com e sem a variável nova no `.env`, e os dois routers têm o certresolver.
- **Pronto:** testes verdes; README de `infra/producao` (o desenho dos domínios, a tabela das variáveis, a conferência
  do DNS com `getent hosts`, a Página de download do PDV: os dois endereços e qual passar às lojas), README do PDV
  (Instalar na loja: o endereço novo; as conferências da sessão continuam no antigo), `docs/arquitetura/visao-geral.md`
  (domínios), README da API › decisões (se o `estado.json` for citado), D281 em `docs/planos/decisoes-do-dono.md` e no
  `docs/roadmap.md` §16, `docs/andamento.md`; nada muda na API, no banco, no PDV nem nas migrações.

### OP-B11 — Publicação automática do PDV pelo workflow "PDV release" (D282, decidida pelo dono em 25/12/2026)

Pedido do dono (25/12/2026): "Automatize a publicação do Pdv nas paginas. Procure uma forma". O que se viu pela API do
GitHub (só leitura) no mesmo dia: o Actions **roda** de novo (a CI completa, com o job `windows-latest` do PDV, rodou e
passou em cada merge de 25/12; desde 25/11 as execuções rodam de fato, e as poucas falhas foram de teste, não de cota);
os releases 0.10.0 a 0.13.0 foram criados pelo próprio `pdv-release.yml` (autor `github-actions[bot]`), só o 0.14.0 à
mão (D120); o ruleset de hoje protege só a `main`; e o vigia (OP-B7, D119) já publica sozinho, nos dois endereços da
página (OP-B10), o release de tag `pdv-v*` mais alta, fora da janela das 17h à meia-noite. O único passo manual que
sobra é criar o GitHub Release, e quem o cria passa a ser o próprio workflow, com o token dele (a sessão continua sem
escrever no GitHub e não contorna a recusa da rede dela).

- **Objetivo:** o `pdv-release.yml` publica sozinho cada versão nova do PDV que entra na `main`, e à mão publica uma
  versão de um commit anterior da `main` (o caso da 0.14.1, do `d593ffe`, porque a ponta da `main` já tem código do
  PDV posterior com o mesmo número). Concretamente:
  - **Gatilho novo:** `push` na `main` com `paths: apps/pdv/Directory.Build.props`. Publica só quando a `<Version>`
    desse commit é diferente da do commit anterior (`github.event.before`; o primeiro push ou um `before` zerado ou
    ausente do clone conta como "mudou" só se a versão ainda não tem release) **e** é maior que a do release `pdv-v*`
    publicado mais alto (comparação semântica X.Y.Z; menor ou igual → nada publica, com aviso no resumo, sem falhar);
    se a tag ou o release `pdv-vX.Y.Z` já existem → nada publica (aviso, sem falhar). Push que não muda a versão (só
    outra linha do arquivo) → nada roda além do job leve que decide.
  - **À mão (`workflow_dispatch`)**, entrada nova `commit` (opcional, 40 hex): o commit a publicar, que tem de estar
    na `main` (ancestral de `origin/main`) e ter no `Directory.Build.props` a mesma `<Version>` do release (a
    informada ou, vazia, a dele). Só rodando na `main`, como hoje. Vazia, vale o commit da execução (como hoje). A
    versão à mão também só sobe (maior que a do release mais alto), a não ser com "substituir" (o mesmo commit da tag,
    como hoje; a tag ou o release dessa versão tem de existir, senão não há o que refazer).
  - **Concorrência por commit no push** (achado da revisão): num grupo só, o GitHub cancela as execuções pendentes mais
    antigas, e o push cancelado que subiu a versão nunca mais publicaria (o seguinte compara com o `before` e vê a
    versão igual). O grupo é por commit no push e por ref à mão; a execução de push que falhou se refaz pelo Re-run ou
    à mão com o `commit` do merge.
  - **O commit vai a todos os jobs:** o job do Windows faz o checkout do commit decidido (não do `GITHUB_SHA`), e o job
    do release cria a tag nesse commit (`--target`) e compara a tag que já existe com ele.
  - **A decisão sai do YAML para um script testável:** `.github/scripts/versao-release-pdv.sh` (bash, sem
    dependências além de `git`, `sed`, `sort -V` e do `gh` para listar os releases e as tags, com um dublê nos testes)
    recebe o evento, a ref, o SHA, o `before`, as entradas e escreve no `GITHUB_OUTPUT` `versao`, `publicar`,
    `commit`, `executar` (o job do Windows só roda com `executar=true`: no push que não publica, nada mais roda) e o
    motivo; o YAML só chama o script.
  - **Proteções que ficam:** o ambiente `release-pdv` (os segredos do certificado só no job do Windows de uma
    publicação), um release com arquivos nunca é sobrescrito sem "substituir", a tag que já existe tem de apontar
    para o commit, só commit da `main`, permissões mínimas por job, Actions fixadas pelo SHA. O token do workflow cria
    a tag; tags e releases criados pelo `GITHUB_TOKEN` não disparam outro workflow (o `push: tags` não roda de novo).
  - **Resumo e notas:** o resumo do release passa a dizer que o vigia publica sozinho na página (os dois endereços),
    fora da janela, em até uns 15 minutos, e onde conferir (`/pdv/atual.json`).
  - **O que não muda:** o portão continua a verificação local completa e a liberação do dono antes de cada merge (o
    release sai depois do merge, que só acontece com elas); o caminho manual (OP-B8, `preparar-release-manual.sh`) e o
    instalador pelo Wine (OP-B3, job `pdv-instalador`) continuam para quando o Actions não rodar; o `publicar-release.sh`
    continua recusando criar tag com o workflow ligado (D70-Q3), e a sessão não cria tag.
- **Teste:** `.github/scripts/testar-versao-release-pdv.sh` (no job `scripts` do `scripts/verificar-local.sh`, e no
  job leve da CI onde os scripts da CI já são testados, se houver): um repositório git temporário com commits que
  mudam e não mudam a `<Version>`, e um dublê do `gh` com a lista de releases e tags. Casos: push que sobe a versão
  publica no commit do push; push que não muda a versão não roda; versão menor ou igual à do release mais alto não
  publica; tag ou release que já existem não publicam; `before` zerado ou ausente; à mão sem `commit` (como hoje), com
  `commit` da `main` e versão igual (publica nesse commit), com `commit` fora da `main` (erro), com `commit` cuja
  `<Version>` difere da informada (erro), com `commit` malformado (erro), à mão fora da `main` com publicar (erro), sem
  publicar (só artefatos, como hoje); a tag `pdv-v*` (o gatilho antigo) continua igual; o `gh` que falha ao listar
  releases é erro (não publica às cegas). O YAML: `python3 -c 'import yaml…'` carrega o arquivo, e o teste confere
  que os jobs `windows` e `release` usam o `commit` da saída (checkout e `--target`) e que o `environment` continua
  condicionado ao `publicar`; `actionlint`, se estiver instalado na sessão (senão, a ausência fica registrada).
- **Pronto:** testes verdes; README do PDV (decisão nova, continuando a numeração: o release automático, o que o dono
  faz para religar o workflow e para publicar uma versão de um commit anterior, pelo celular; as decisões 93, 94 e o
  roteiro do release pelo site ficam como o caminho de reserva), CONTRIBUTING.md (Sem o GitHub Actions: o release do
  PDV volta a ser pelo Actions), CLAUDE.md (o parágrafo do deploy e do release: o workflow publica, o vigia põe na
  página; o manual fica de reserva), D282 em `docs/planos/decisoes-do-dono.md` e no `docs/roadmap.md` §16 como
  **pendente do "sim" do dono** (com a pergunta e a recomendação), `docs/andamento.md`; nada muda na API, no ERP, no
  PDV, no banco nem na VPS. **Nada é disparado nem religado no GitHub neste bloco.**

### OP-B12 — Pouco disco: o implantar limpa antes de recusar (29/12/2026)

Pergunta do dono (29/12/2026, pela outra sessão): o disco da VPS em 81% de uso, se o vigia limpa sozinho. Hoje o
`implantar-sem-actions.sh` limpa no fim de cada implantação (`limpar_imagens`: as imagens antigas do Genesis além das
`GENESIS_MANTER_IMAGENS` mais recentes, nunca a atual nem a anterior, e o cache do build com mais de uma semana; o
`limpar` do `implantar.sh` deixa a atual e a anterior). O furo: o `conferir_requisitos` recusa antes de tudo quando o
espaço livre está abaixo de `GENESIS_ESPACO_MINIMO_GB` (padrão 5), e aí a limpeza do fim nunca roda. O vigia falha
commit após commit até alguém limpar à mão no terminal.

- **Objetivo:** com pouco espaço, o script tenta liberar antes de recusar, e só recusa se continuar abaixo do mínimo.
  - A **limpeza de emergência** roda uma vez por execução, só depois de o script ter a trava dele e com a trava do
    `implantar.sh` livre (não remove imagem nem cache de um build ou de uma implantação em andamento). Ela faz o
    `limpar_imagens` de sempre, o `docker image prune -f` (as imagens sem nome, sobras de build) e o
    `docker builder prune -f` sem o filtro de uma semana (o cache inteiro do build: o próximo build fica mais lento,
    mas não falha). Não toca em volume, container, imagem de terceiros em uso, banco, backup nem arquivos do RustFS.
  - Depois mede de novo cada disco; abaixo do mínimo ainda, recusa como hoje, com a mensagem dizendo quanto a limpeza
    liberou e o que conferir (`docker system df`, os backups locais, os logs).
  - Vale também no `--so-pdv` (o mínimo dele), e no `--simular` só diz o que faria.
  - O log da implantação (o que o dono vê pelo `instalar-vigia.sh --estado`) registra a limpeza e o espaço antes e
    depois; o `estado.json` público continua só com `{pedido, commit, resultado, inicio, fim}`.
- **Teste:** no `infra/producao/teste/testar-implantar-sem-actions.sh`, com o dublê do `df` e do `docker`: abaixo do
  mínimo e a limpeza libera (segue a implantação, a limpeza roda uma vez, na ordem: trava, limpeza, nova medida);
  abaixo do mínimo e a limpeza não basta (recusa com a mensagem nova, sem implantar); a trava do `implantar.sh` presa
  (não limpa e recusa como hoje); acima do mínimo (nada muda, nenhuma limpeza extra no início); `--simular`; o
  `--so-pdv`. `shellcheck` limpo.
- **Pronto:** testes verdes; README de `infra/producao` (a limpeza de emergência no vigia e no implantar sem o
  Actions) e `docs/andamento.md`. Nada muda na API, no ERP, no PDV ou no banco. Entra na VPS na primeira implantação
  depois do merge (o vigia se atualiza sozinho, OP-B9).
