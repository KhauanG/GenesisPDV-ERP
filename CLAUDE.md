# GenesisPDV & ERP — guia para sessões do Claude Code

Sistema de frente de caixa (PDV) e ERP da **Ice Beer** (dono do produto: Khauan). Objetivo atual: **tudo funcional,
deixando a parte fiscal por último**. Este arquivo é lido automaticamente por qualquer sessão conectada ao repositório.
Leia também **`docs/andamento.md`** (o estado atual: o que está pronto, PRs e branches abertos, próximos passos).

## Como falar com o dono

- Sempre em **português do Brasil**, respostas detalhadas e com o passo a passo quando houver algo para ele fazer.
- O dono não é programador: explique o efeito na loja, não só o código. Termos técnicos com uma frase de explicação.
- Pergunta ao dono: liste as opções com a recomendada marcada, para ele responder "1A, 2B…". Registre a resposta em
  `docs/planos/decisoes-do-dono.md` e na tabela de decisões do `docs/roadmap.md` §16.
- Nunca peça para colar senha, token, chave ou dado de cartão no chat.

## Regras de trabalho (decisões do dono)

- **Ordem das fases:** 2 → 3 → 4 → 5 → 3F (NFC-e por último). **Nada fiscal** (emissão NFC-e/NF-e, SEFAZ, DF-e,
  certificado) até a fase fiscal. A NF-e de **fornecedor** por XML (entrada de mercadoria, sem SEFAZ) faz parte da Fase 2.
- **Cada bloco do plano:** implementar → revisar (3 lentes) → verificar os achados (tentar refutar) → corrigir → verificação
  final com todos os checks. Use o workflow `.claude/workflows/genesis-bloco.js` (ver abaixo).
- **Um commit por bloco verificado.** Não commite trabalho pela metade (o hook de parada vai pedir; recuse enquanto o bloco
  não passou na verificação final).
- **Antes de abrir cada PR** (D63, desde o PR-9): revisão de segurança do PR inteiro (skill `security-review`), com os
  achados confirmados corrigidos no próprio PR.
- **PR por fatia do plano** (ex.: PR-5 = F2-B18..B21). **Merge só com a liberação explícita do dono**, e nunca push direto
  na `main`.
- **Deploy em produção:** sem cota do Actions (D70), pelo `infra/producao/implantar-sem-actions.sh` na VPS. Desde a
  **D119 (25/11/2026)**, o **vigia da VPS implanta sozinho cada commit novo da `main`** (OP-B7): o merge que o dono
  libera vale também como "pode implantar", uma vez por commit, **fora das 17h à meia-noite** (horário de Brasília;
  um merge nesse horário entra depois da meia-noite), e o vigia publica na página de download o PDV do release novo.
  A sessão **não cria tag** (a rede dela recusa escrita em `git/refs`; não tente nem contorne). **Desde o OP-B11
  (D282, decidida pelo dono em 25/12/2026)** o release do PDV é do workflow "PDV release": o merge
  na `main` que sobe a `<Version>` do `apps/pdv/Directory.Build.props` publica sozinho (o token do workflow cria a tag
  e o release), e uma versão de um commit anterior da `main` o dono publica à mão (Run workflow com "commit"; README
  do PDV › Release automático pelo Actions e decisão 128); o vigia põe na página. A sessão não dispara nem religa o
  workflow. **De reserva** (o Actions não roda): o dono autorizou a
  sessão (24/11/2026) a **criar o GitHub Release do PDV** (OP-B3), mas sem escrita no GitHub (D120) quem cria é o dono
  pelo site: a sessão gera e confere o instalador, roda `apps/pdv/instalador/linux-wine/preparar-release-manual.sh
  X.Y.Z`, manda ao dono os dois arquivos e o `PASSO-A-PASSO.txt` da pasta e, depois que ele publica, confere com
  `preparar-release-manual.sh X.Y.Z --conferir` (README do PDV › Release pelo site do GitHub). Continua do dono: a
  liberação de cada merge na `main`, os pedidos manuais por tag (forçar ou voltar uma versão) e a atualização dos
  caixas nas lojas. **Depois de cada merge liberado pelo dono:** avise o dono de que o vigia vai implantar (e quando,
  se for dentro da janela), acompanhe com `scripts/acompanhar-implantacao.sh <commit do merge>` (em segundo plano:
  leva de 5 a 15 min, mais até 2 min para o vigia ver, ou até depois da meia-noite) e conte o resultado conferido
  pelas URLs públicas. O script confere a `origin/main`, diz a hora prevista quando está dentro da janela e
  acompanha `https://download.grupoicebeer.com.br/implantacao/estado.json` e o `no_ar_desde` do `/saude` da API até
  `ok`, `falhou` ou `recusado` do commit ou de um merge depois dele (o vigia implanta a ponta da `main`); sai com 0,
  1 ou 3 (tempo limite: a implantação ainda roda, a VPS está fora ou o vigia desligado). O motivo de uma falha fica só
  no log do vigia, que o dono vê na VPS: `bash /opt/genesis/vigia/instalar-vigia.sh --estado` (a cópia que o vigia
  mantém na versão instalada; antes da primeira implantação com o OP-B9, a `~/instalar-vigia.sh`). Um commit que
  falhou não roda de novo sozinho (o próximo merge, ou um pedido manual do dono), e o vigia não desfaz uma volta do
  dono. O
  `scripts/pedir-implantacao.sh` (OP-B4) ficou só avisando. Só depois de o dono reinstalar o vigia (README de
  `infra/producao` › Vigia da implantação); desde o OP-B9 (D121), essa reinstalação é a última à mão: depois de cada
  implantação `ok`, o vigia aplica sozinho a instalação do commit implantado (o programa, a unidade e o timer do
  systemd, conferidos antes, e a cópia do `instalar-vigia.sh` em `/opt/genesis/vigia`), e o dono só roda o comando
  de instalar de novo se o vigia parou ou foi desligado. Não crie tag `implantar*` nem apague as que existem. Não
  dispare workflows do GitHub sem necessidade (a fila e o log público pesam, mesmo sem cobrar minutos): nada de
  `workflow_dispatch` ou re-run "para ver".
- Nunca commitar: `.env`, `.db`, `bin/`, `obj/`, `dist/`, `publish/`, instaladores, `.pfx`, planilhas/dados reais, testes
  temporários. Sem identificador de modelo em commits, PRs ou código.
- O repositório é **público** (D60, 06/11/2026): tudo que entra fica visível para qualquer pessoa, inclusive o
  histórico e os logs do Actions. Nunca versionar dado real de cliente, funcionário, fornecedor, catálogo, planilha,
  XML de nota real, log de produção, IP ou credencial; fixtures e exemplos sempre inventados (CNPJ/CPF de teste,
  `<IP_DA_VPS>`, `<terminal_id>.<segredo>`). Os XMLs reais de fornecedores que o dono mandar **não** entram: ficam
  em `apps/api/test/fixtures/nfe/reais/` só na máquina de quem testa (está no `.gitignore`) e o teste com eles roda só
  localmente. Workflow não imprime saída da VPS (estado, logs, versões): isso se vê na própria VPS. A **única saída
  pública da VPS** é o `estado.json` do vigia da implantação (por decisão do dono, D70), com só
  `{pedido, commit, resultado, inicio, fim}`: nada de log, versão, estado da VPS ou mensagem de erro nele.
- O sistema "Hermes" é somente leitura.

## Mapa do repositório

- `apps/api` — API NestJS + Drizzle (Postgres; um banco por empresa `genesis_emp_<codigo>` e o `genesis_control`).
  Migrações em `apps/api/drizzle/empresa` e `drizzle/controle` (geradas com drizzle-kit: snapshot + journal; confira a
  numeração real). **Decisões técnicas numeradas** em `apps/api/README.md` (continue a numeração).
- `apps/erp-web` — ERP React + Mantine (vitest; Playwright em `e2e/`, fora do CI). Decisões em `apps/erp-web/README.md`.
- `packages/shared` — contratos zod e regras puras compartilhadas (API e ERP).
- `apps/pdv` — PDV C#/.NET 10 + Avalonia + EF Core SQLite, offline-first (outbox/sync). Decisões em `apps/pdv/README.md`.
  O PDV instalado nas lojas precisa continuar funcionando com a API nova (compatibilidade retroativa, `versoes_schema`).
- `infra/producao` — VPS Hostinger (docker compose + Traefik), o banco (PostgreSQL 18) e os arquivos (RustFS) em
  containers na própria VPS, backup. Ver o README da pasta.
- `docs/` — `roadmap.md` (fases e decisões §16), especificações: `arquitetura/modelo-de-dados.md` (MD),
  `arquitetura/sincronizacao.md` (SYNC), `erp/especificacao-erp.md` (ERP), `pdv/especificacao-pdv.md` (PDV);
  `planos/` (planos detalhados por bloco e as decisões do dono); `implantacao/` (roteiros do piloto e do inventário).

## Checks (rodar antes de qualquer commit)

```bash
pnpm install --frozen-lockfile && pnpm format:check && pnpm lint && pnpm typecheck
pnpm test                                   # shared, API (unitários + integração com Postgres local) e ERP
pnpm --filter api verificar:esquema-pdv     # Esquema.g.cs do PDV × schema Drizzle
pnpm build
```

PDV (rode **de dentro de `apps/pdv`**, onde está o `global.json`; da raiz o `dotnet test` falha com "testhost.dll"):

```bash
cd apps/pdv && dotnet restore GenesisPDV.slnx --locked-mode && dotnet build GenesisPDV.slnx -c Release && dotnet test --solution GenesisPDV.slnx -c Release
dotnet format GenesisPDV.slnx --verify-no-changes --no-restore   # com o SDK do global.json (10.0.100), igual à CI
```

**Sem cota do GitHub Actions (D70, 24/11/2026):** a verificação local completa é o portão antes de cada PR e de cada
merge na `main`, no lugar da CI: `scripts/verificar-local.sh` (ou `pnpm verificar:local`; `--so`, `--pular`,
`--mudancas <base>`) roda todos os jobs Linux da CI (inclusive a integração no PostgreSQL 16 e no 18, as imagens
Docker e o e2e) e a **matriz de compatibilidade** (job `compatibilidade`, D211, ~9 min: o PDV instalado nas lojas,
compilado das tags de `apps/api/test/e2e-pdv/tags-compatibilidade.txt`, vende contra a API da árvore; obrigatório em
todo PR que muda `apps/api` ou `packages/shared`, e a tag ausente no clone reprova o job com o `git fetch` que a
traz) e imprime a tabela job × resultado × tempo, que vai no corpo do PR. A rodada completa leva ~50 min ou mais,
mais que o tempo limite de um comando da sessão (cada integração sozinha já passa dele, ~10–13 min): rode o script
**inteiro, em segundo plano** (`run_in_background`), espere o aviso de fim e cole a tabela do
`.verificacao-local/resumo.md`. Cada rodada apaga os logs e o resumo da anterior, então `--so`/`--pular` servem para
repetir um job depois de uma correção, não para montar a tabela do PR em partes (a de uma rodada parcial mostra os
outros jobs como pulados). O instalador do PDV sai pelo Wine (OP-B3: job `pdv-instalador`; desde a D282 o release é do
workflow "PDV release", e o do site com a pasta do `apps/pdv/instalador/linux-wine/preparar-release-manual.sh` fica de
reserva, README do PDV › decisões 93, 94 e 128, D120);
o que só o Windows de verdade cobre (spooler, a permissão das pastas, o PDV instalado aberto e o AppMutex) fica **não
coberto**, com o roteiro do primeiro caixa. CONTRIBUTING.md › Sem o GitHub Actions.

- Postgres local: `pg_ctlcluster 16 main start` se não estiver no ar. dotnet: `export PATH=$HOME/.dotnet:$PATH DOTNET_ROOT=$HOME/.dotnet`.
- Testes sensíveis a tempo (`carga-terminais` p95, `Terminais.test.tsx`, heap do `recalcular-saldos`) podem falhar sob
  carga paralela: rode o arquivo sozinho antes de concluir que é defeito.
- Rode os testes em primeiro plano e espere o resultado.

## GitHub nas sessões na nuvem

- A API GraphQL é bloqueada: use REST pelo `gh api`. Criar PR:
  `jq -n --rawfile b corpo.md '{title:"…",head:"<branch>",base:"main",body:$b}' | gh api repos/KhauanG/GenesisPDV-ERP/pulls --input -`
- Merge (só com a liberação do dono): `PUT repos/KhauanG/GenesisPDV-ERP/pulls/<n>/merge` com `merge_method: "merge"`
  (PRs empilhados: nunca squash).
- **Sem cota do Actions (D70, 24/11/2026): a sessão não dispara nenhum workflow.** O `scripts/verificar-local.sh`
  completo, verde, substitui a CI antes de cada PR e de cada merge (a tabela no corpo do PR); os workflows ficam no
  repositório para quando a cota voltar. As regras abaixo valem para quando ela voltar. **Ressalva do OP-B11 (D282):**
  com o "PDV release" religado pelo dono, o push na `main` que muda o `apps/pdv/Directory.Build.props` roda esse
  workflow, que cria a tag e o release quando a `<Version>` sobe (o vigia põe a versão na página das lojas): um PR que
  sobe a `<Version>` também publica o PDV no merge, e o pedido de liberação ao dono tem de dizer isso. Os outros
  workflows continuam como estão.
- **Actions (decisões do dono, 05/11 e 06/11/2026):** com o repositório público (D60), os runners padrão do GitHub
  não cobram minutos. Continua valendo, porque é bom de qualquer jeito: a CI roda **só no push da `main`** (e à mão),
  não em PR — os checks do PR rodam localmente antes de abri-lo — e só os jobs do que mudou
  (`.github/scripts/mudancas.sh`). Junte merges e cancele a execução intermediária que sobrar rodando. As Actions de
  terceiros ficam **fixadas pelo SHA** com a versão em comentário (`uses: actions/checkout@<sha> # v7`); o Dependabot
  (`.github/dependabot.yml`) abre o PR mensal que as atualiza. `.github/CODEOWNERS` pede a revisão do dono em tudo.
- **PDV na CI só no Windows (decisão do dono, 05/11/2026):** as lojas usam só Windows. O job do PDV roda só no
  `windows-latest` (build, testes, impressora de teste, instalador e o teste dele); o `dotnet format` fica num job leve
  no Linux. Não há `.deb` nem CI Linux do PDV (os scripts de `apps/pdv/instalador/linux` ficam sem uso); no Linux da
  sessão o PDV continua compilando e os testes rodam normalmente (checks acima). README do PDV › decisão 80;
  CONTRIBUTING.md › CI.
- **Integração da API na CI só no PostgreSQL 18 (decidida pelo dono em 05/11/2026, seguindo a recomendação; roadmap
  §16, D59).** O job TypeScript roda os unitários, e a integração roda só no
  job do PostgreSQL 18; o 16 (o do `infra/docker-compose.yml`) fica no `pnpm test` local e no e2e. CONTRIBUTING.md › CI.

## Workflow de bloco

`.claude/workflows/genesis-bloco.js` implementa um bloco de um plano de `docs/planos/` com o processo completo. Exemplo:
`Workflow({name: "genesis-bloco", args: {plano: "docs/planos/fase2-plano.md", bloco: "F2-B20", branch: "funcionalidade/fase2-p5"}})`.
Com `enxuto: true` usa 1 lente de revisão (mais barato, menos rigoroso).

**Qual rigor usar (recomendação; vale até o dono decidir outra coisa):**
- **Completo (3 lentes, o padrão)** nos blocos de risco: motor de estoque e custo, dinheiro e arredondamento, sincronização
  e protocolo com o PDV, migrações de banco, permissões e segurança, importação de arquivos (XML, ZIP, planilha) e tudo
  que grava ou estorna documento.
- **Enxuto (`enxuto: true`)** nos blocos de tela simples, relatórios só de leitura, ajustes pequenos e documentação.
- Na dúvida, completo. Conversas e perguntas do dono se respondem direto, sem workflow.

## Ambiente das sessões na nuvem

O hook `.claude/hooks/session-start.sh` roda ao abrir a sessão: `pnpm install` (só quando o lock muda), o .NET SDK do
`apps/pdv/global.json` em `~/.dotnet`, o `dotnet restore` do PDV e o PostgreSQL local dos testes (papel `genesis`).
As permissões dos comandos de rotina estão em `.claude/settings.json`; merge, push na `main` e disparo de workflow
continuam pedindo confirmação.
