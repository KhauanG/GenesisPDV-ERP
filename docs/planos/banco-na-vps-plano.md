# Banco e arquivos na VPS — plano (BV-B1 a BV-B8)

> **Versão 1 (23/12/2026).** Montada a partir de um levantamento só de leitura de `infra/producao` (o backup, o
> implantar, o instalar, o vigia, o teste local, a CI e a verificação local) e do código da API que liga as empresas ao
> servidor do banco (`servidores_banco`, roles de runtime, migrações), mais ensaios nesta sessão: a imagem
> `postgres:18.7-alpine3.25` sobe como o usuário 70, com o disco só leitura e sem nenhuma capacidade (`cap_drop: ALL`),
> com ~60 MB em repouso, e aceita o `CREATE DATABASE` do jeito do Cloud SQL (`LOCALE 'en_US.UTF8'` + ICU `pt-BR`,
> ordenação certa: Ábaco, acao, ação, Zé, zebra); o `rustfs/rustfs:1.0.4` sobe só leitura e sem capacidades (com um
> tmpfs em `/logs`), com ~73 MB em repouso, e responde `200` em `/health/live`. Base: `origin/main` em `0380acb` (o merge
> do PR-21) mais o branch `claude/blissful-cray-cvroui` (o PR-REL, [#23](https://github.com/KhauanG/GenesisPDV-ERP/pull/23),
> ainda não juntado).
>
> **Origem:** o Cloud SQL (instância de teste grátis) foi suspenso por volta de 03/12/2026 e a API está fora do ar desde
> então (o `/saude` responde 404 do Traefik; o ERP abre e não funciona; os caixas vendem sem internet e guardam as
> vendas para reenviar). Em 23/12/2026 o dono escolheu a **opção A** ("Vamos de A"): sair do Cloud SQL e levar o banco
> para a VPS da Hostinger, num **container separado** dos outros projetos que rodam lá ("Sera um container novo pra
> isso? … Para separar do restante dos projetos"), restaurando as cópias diárias de 03/12, sem custo novo. O backup
> passa a ser nosso. Registrado como **D161**.
>
> **Numeração provisória, conferir no merge:**
> - migrações: **nenhuma** (o esquema não muda; a correção do host em `servidores_banco` é um `update` da rotina de
>   migração, não uma migração Drizzle);
> - decisões técnicas: API a partir da **253** (a última é a 252); infra no README de `infra/producao` (seção nova
>   "Decisões técnicas (banco na VPS)");
> - decisões do dono: **D161** (a opção A, já decidida) e **D162 a D165** para as respostas das BV-Q1..Q4, na ordem;
> - PR: os commits entram no PR-REL ([#23](https://github.com/KhauanG/GenesisPDV-ERP/pull/23)) enquanto a BV-Q3 não
>   tiver outra resposta (o branch é o mesmo e o merge já liberado do REL passa a pedir um novo "ok" do dono).

**Restrições.**
- Não ativar nada pago no Google Cloud, não alterar nem apagar a instância ou o bucket (pedido do dono pelo canal).
- Repositório público (D60): nenhum IP, id de projeto do Google, código de empresa, senha ou saída da VPS entra no
  repositório. Exemplos com `<IP_DA_VPS>`, `genesis_emp_<codigo>`.
- Nada fiscal. Nada muda no caixa (PDV): nenhum evento, tabela ou `Esquema.g.cs` novo.
- **Nenhuma implantação pode criar um banco vazio por cima da restauração** (a trava do BV-B2): o vigia implanta sozinho
  cada merge da `main`, e o `migrar-controle` cria o `genesis_control` do zero num servidor vazio; depois disso o
  `restaurar` recusa (nunca escreve por cima) e a API subiria "saudável" sem dados.

**Verificação (D70).** Cada bloco passa pelo `genesis-bloco` (rigor completo: infra, dados e segurança). Os blocos de
infra rodam o `shellcheck` (instalado na sessão), os testes com dublês de `infra/producao` e o `compose config`; o
BV-B6 roda o teste local da stack inteira (em segundo plano, como root, com o Docker da sessão). O
`scripts/verificar-local.sh` completo e a revisão de segurança (D63) ficam para o fechamento do PR.

## Estado atual (o que existe e o que muda)

| Peça | Hoje | Depois |
|---|---|---|
| Banco | Cloud SQL (PG 18) pelo `genesis-cloudsql-proxy` (chave de conta de serviço, `CLOUDSQL_INSTANCIA`) | `genesis-postgres` (PG 18.7, alpine) na rede interna, sem porta publicada, dados no volume externo `genesis-postgres-dados` |
| Arquivos e backups | Bucket do GCS por chave HMAC (`segredos/genesis-google.env`) | `genesis-armazenamento` (RustFS 1.0.4, o S3 do dev e do teste local), volume externo `genesis-objetos`, bucket `genesis-arquivos` |
| Segredos | `genesis-google.env` (DATABASE_URL + ARMAZENAMENTO_* + CLOUDSQL_INSTANCIA), `gcp-conta-servico.json` | `genesis-servicos.env` (DATABASE_URL + ARMAZENAMENTO_*), `genesis-postgres.env` (senha do superusuário), `genesis-armazenamento.env` (chaves do RustFS). O `genesis-google.env` antigo fica como estava (registro e origem da cópia dos arquivos) |
| Restaurar | Só do bucket | Também de uma pasta local (`--pasta`), lida só para leitura |
| Downloads grandes do ERP (resultado de tarefa: exportações, relatórios em Excel) | URL assinada do GCS (pública) | URL assinada com o endpoint público `https://<ERP_DOMINIO>/genesis-arquivos/…`, levada ao RustFS pelo nginx do ERP só no GET/HEAD de um objeto com assinatura (BV-B4) |
| Memória (limites somados, com a tarefa) | 2560 MiB (D13: 1984 + 128 + 192 + 64 + 192) | 3136 MiB (1984 + 128 + **512** + **256** + 64 + 192): BV-Q4 |

Fatos que o plano usa (com fonte):
- `servidores_banco` guarda host, porta, usuário e a senha **cifrada com a CHAVE_MESTRA** do servidor; a linha `padrao`
  nasce do DATABASE_URL e nunca é atualizada sozinha (`apps/api/src/database/servidores.ts:105-127`). Depois da
  restauração ela aponta para `genesis-cloudsql-proxy`: a rotina corrige o host. O usuário `genesis` precisa da
  **mesma senha** de antes (a cifrada no controle) e da mesma `CHAVE_MESTRA` (`segredos/genesis-app.env`, que fica).
- As roles `genesis_emp_<codigo>_app` voltam com o `migrar-empresas` (senha já guardada em
  `empresas.senha_banco_cifrada`; `roles-empresa.ts:199-220`). O `genesis` precisa de LOGIN, CREATEDB e CREATEROLE,
  **sem SUPERUSER** (como no Cloud SQL), e é ele quem cria as roles (no PG 16+ o `alter role` exige ADMIN OPTION).
- As extensões do app (`pg_trgm`, `unaccent`, `btree_gist`) são "trusted"; a `google_vacuum_mgmt` dos dumps do Cloud
  SQL sai da restauração pelo `filtrar_toc` que já existe.
- O teto de conexões da API (10 do controle + 4 do pg-boss + 5 por empresa) fica bem abaixo de `max_connections=100`
  com uma ou duas empresas.
- O caixa já sabe lidar com a nuvem "voltando no tempo" (SYNC 6.3, 8.6, 22.5): os eventos confirmados depois do dump
  são reenviados sozinhos (o caixa guarda o conteúdo por 90 dias), o cursor maior que o da nuvem marca o fluxo para
  ressincronizar, e a numeração das vendas usa o maior número já visto (`greatest`). O que se perde é **o que foi
  feito no ERP** entre o dump (03/12, 04:30) e a suspensão. **Correção (F3-B71, 29/12/2026):** o reenvio das vendas
  funciona, mas o cadastro **não** se acertava sozinho: o fluxo marcado ficava parado até um comando do ERP, e o que o
  ERP mudasse depois da volta ganhava versão abaixo do cursor do caixa e não descia. Depois de restaurar o banco de uma
  empresa roda o `implantar.sh tarefa pos-restauracao --empresa <codigo>` (com a API parada; `infra/producao/README.md`
  › Restaurar), e o caixa desde a 0.16.1 atende a marca sozinho. A migração desta seção, já concluída, recebe o
  roteiro de uma vez só no PR do F3-B71.

## Fora do escopo

- Cópia diária **fora da VPS** (BV-Q2): fora do PR #23; é o BV-B5, no PR seguinte (a escolhida,
  Backblaze B2, é S3 compatível e cabe no `s3()` do backup). Até lá o backup vai para o RustFS da própria VPS e o
  roteiro manda o dono baixar uma cópia de vez em quando.
- PITR (arquivamento contínuo do WAL), réplica, alta disponibilidade, painel de monitoramento do PostgreSQL.
- Troca de versão maior do PostgreSQL (19+) no futuro (o README registra o caminho: dump e restauração).
- Apagar a instância ou o bucket do Google, ou mexer no faturamento (do dono, quando quiser).
- O vigia não muda (o `estado.json` mostra "falhou" no merge que chega antes da migração; ver BV-B3).

## Perguntas ao dono (mandadas em 23/12/2026)

**Respondidas em 23/12/2026:** "Se isso for o recomendado, tem meu OK" — as quatro na **(A)** (D162..D165). A cópia
fora da VPS (D163, Backblaze B2) continua no PR seguinte (BV-B5).

- **BV-Q1 → D162. Fotos, XMLs e exportações:** **(A, recomendada)** também para a VPS, num segundo container separado
  (RustFS), com a cópia do que está no Google se o Google ainda deixar ler; (B) deixar no Google (exige pagar).
- **BV-Q2 → D163. Cópia diária fora da VPS:** **(A, recomendada)** Backblaze B2 (grátis até 10 GB, sem cartão; o dono
  cria a conta e grava a chave direto na VPS); (B) o Google Drive dele; (C) só a VPS mais o backup semanal da Hostinger.
- **BV-Q3 → D164. Onde entra o código:** **(A, recomendada)** no PR-REL (#23), o mesmo branch; (B) num PR separado
  (precisa da permissão para um branch novo).
- **BV-Q4 → D165. Memória:** **(A, recomendada)** o teto do Genesis passa de 2,5 GB para ~3,1 GB (o banco ganha 512 MB e
  o armazenamento 256 MB; sai o proxy de 192 MB), com um **swap** de 2 GB na VPS (o dono confere com `free -h` e cria
  se não houver, roteiro no README; a de produção já tem 8 GB); (B) manter 2,5 GB tirando 576 MB da API (o heap de
  1,5 GB cai para ~1 GB: risco nas exportações grandes).

## Padrões aplicados sem pergunta (registrar no README de `infra/producao` e no roadmap §16)

1. Nomes: `genesis-postgres` e `genesis-armazenamento` (serviço = container), volumes **externos** `genesis-postgres-dados`
   e `genesis-objetos` (criados pelo `instalar.sh`; um `docker compose down -v` não os apaga), bucket `genesis-arquivos`.
2. PostgreSQL: `postgres:18.7-alpine3.25` (versão fixada), `user: 70:70`, `read_only`, `cap_drop: [ALL]`,
   `no-new-privileges`, tmpfs em `/var/run/postgresql` e `/tmp`, `shm_size: 128m`, `stop_grace_period: 60s`;
   `max_connections=100`, `shared_buffers=128MB`, `effective_cache_size=256MB`, `work_mem=4MB`,
   `maintenance_work_mem=64MB`, `password_encryption=scram-sha-256`; healthcheck `pg_isready`. Sem porta publicada.
3. RustFS: `rustfs/rustfs:1.0.4`, `read_only`, `cap_drop: [ALL]`, tmpfs em `/logs` e `/tmp`, console desligado,
   healthcheck `curl -fsS http://127.0.0.1:9000/health/live`, 256 MB; nas redes `interna` e `arquivos` (esta só com o
   `genesis-web`, `internal`), **fora da `proxy`** e sem labels do Traefik (retrabalho do BV-B4, padrão 4).
4. Rota pública das URLs assinadas: `erp.<domínio>/genesis-arquivos/…`, que o Traefik já manda ao `genesis-web` (o
   router do ERP); o nginx dele (`apps/erp-web/nginx/arquivos.conf`) leva ao RustFS, pela rede `arquivos`, só o GET e
   o HEAD de **um objeto** (nunca a raiz do bucket), com `X-Amz-Signature` não vazia e só os parâmetros de uma URL de
   download (nada de `list-type`, `versioning`, `versionId`, `acl`, `uploads`...), sem os cabeçalhos do cliente salvo
   o `Host`, o `Range` e as condicionais; o resto, 405 ou 404 sem chegar ao RustFS. Cabeçalhos de segurança do ERP,
   CSP `default-src 'none'; sandbox` e `Cache-Control: private, no-store`. A API assina com
   `ARMAZENAMENTO_ENDPOINT_PUBLICO=https://<ERP_DOMINIO>` e fala com o RustFS pelo endpoint interno. (A primeira
   versão do BV-B4 punha o RustFS na rede `proxy` com uma regra do Traefik; a revisão a trocou por esta: na `proxy`,
   dividida com os outros projetos da VPS, a API S3 inteira ficava ao alcance de qualquer container dela.)
5. A rede `interna` continua sem `internal: true` (a API sai para CEP e SMTP; a cópia fora da VPS do PR seguinte).
6. Uma implantação recusa (sai com 1, nada muda) quando: falta o `genesis-servicos.env` (migração pendente); o
   `genesis_control` não existe no `genesis-postgres` (banco vazio), salvo `GENESIS_BANCO_NOVO=1` (instalação nova de
   verdade); a versão pedida (implantar ou voltar) é do tempo do Cloud SQL (o compose dela não tem `genesis-postgres`).
7. O superusuário `postgres` só é usado de dentro do container (`docker exec -i genesis-postgres psql -U postgres`, pelo
   socket local, SQL pela entrada padrão: nenhuma senha na linha de comando); a API, as tarefas e o backup usam só o
   `genesis`.

## O que a sessão não testa (D70) e como cobrir

| Não coberto aqui | Como cobrir |
|---|---|
| Os dumps reais de 03/12 (o tamanho, o `CREATE DATABASE` exato, as extensões do Cloud SQL) | A própria rotina de migração na VPS confere o sha256 de cada dump antes e a restauração para no primeiro erro; o filtro da `google_vacuum_mgmt` já é testado com fixture |
| O bucket do Google com o faturamento suspenso (se ainda deixa ler) | O passo de resgate que o dono roda (mandado em 23/12) e o `copiar-bucket` (BV-B1), que avisa e segue sem os arquivos |
| O Traefik e o Docker da VPS (versões exatas) | O teste local usa Traefik v3.7.10 e Compose v5; o `instalar.sh` confere o Compose v2.24+ (forma longa do `env_file`) |
| O caixa de verdade reenviando depois da volta | O protocolo já testado (e2e de sincronização com a nuvem restaurada) cobre o reenvio das vendas; o cadastro só volta a descer com o `pos-restauracao` do F3-B71 (correção de 29/12/2026: esta linha prometia demais). O roteiro manda o dono olhar Terminais e Alertas no ERP |

## PRs

Um só PR (BV-Q3), com o PR-REL, para os blocos BV-B1..B4 e B6..B8; o BV-B5 vai num PR próprio (D180). Fechamento do PR (sessão principal, depois do BV-B7): revisão de segurança D63 do PR
inteiro, `scripts/verificar-local.sh` completo em segundo plano (a tabela no corpo do PR), corpo do PR atualizado com a
mudança de infra e o roteiro, e um novo pedido de "ok" ao dono para o merge (o "1A" de 04/12 era só para o REL).

**Depois do merge** (o roteiro do BV-B7, para o dono):
1. O vigia monta a versão nova e a implantação **recusa de propósito** ("migração do banco pendente"): o `estado.json`
   fica "falhou" para esse commit, nada muda na VPS.
2. O dono roda na VPS `bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco /root/genesis-resgate` (a
   pasta-mãe: o BV-B3 usa o dia mais recente com o manifesto, 03/12, faz tudo e termina com a versão nova no ar e o
   primeiro backup local); o roteiro completo, com o que ele vê em cada passo e o que fazer se der errado, está no
   README de `infra/producao` › Migração do Cloud SQL para a VPS (BV-B7).
3. A sessão confere pelas URLs públicas (`/saude` da API) e o dono confere o login no ERP, Terminais e Alertas.

## Blocos

### BV-B1 — genesis-backup: restaurar de uma pasta, desfazer a restauração pela metade, criar o bucket, copiar de outro bucket

**Estado:** feito e verificado em 23/12/2026, commitado em `ed896f5` (testes do backup e `shellcheck` verdes; ensaio
real com PostgreSQL 18.7 e RustFS 1.0.4; decisões no README de `infra/producao` › Decisões técnicas (banco na VPS)).
Na revisão, o item 2 ficou mais forte que o pedido: a restauração acontece num temporário `<destino>__rest` e o nome
final só aparece no `RENAME` do fim, então **um banco com o nome final é sempre um banco restaurado por inteiro**
(inclusive depois de Ctrl+C, `docker stop`, sessão caída ou processo morto à força); o banco que já existe sai com o
código 4, e o `todos` que falha diz os bancos que faltam e o comando de cada um.

**Objetivo.** O backup aprende o que a migração precisa, sem mudar o que já faz.

**Arquivos.** `infra/producao/backup/genesis-backup.sh`, `infra/producao/backup/testar-genesis-backup.sh` (e o
Dockerfile só se faltar ferramenta).

**O que fazer.**
1. `restaurar AAAA-MM-DD <banco|todos> [--como <nome>] [--pasta <DIR>]`: com `--pasta`, lê
   `<DIR>/<AAAA-MM-DD>/manifesto.json` e os `.dump` de lá **sem copiar nem apagar** (a pasta pode ser só leitura);
   não exige as `ARMAZENAMENTO_*` nem roda o `preparar_bucket`; o `arquivo` de cada banco no manifesto tem de casar
   com `^[a-z0-9_]+\.dump$` e com `<banco>.dump` (nada de caminho); o sha256 de cada dump é conferido antes de
   restaurar; o resto (trava, `restaurar_banco`, aviso final do `migrar-empresas`) igual. O dia continua no formato
   `AAAA-MM-DD`. Mensagens claras para pasta, manifesto ou dump ausentes.
2. `restaurar_banco`: se falhar **depois** de criar o banco de destino (o `CREATE DATABASE` desta chamada), apaga esse
   banco (`drop database` do que acabou de criar, e só dele), avisa e sai com erro, para uma nova tentativa poder
   recomeçar. Um banco que já existia nunca é tocado (a recusa de hoje continua antes de tudo). *Como ficou:* tudo
   num temporário `<destino>__rest`, renomeado no fim (atômico); falha ou INT/TERM/HUP apagam o temporário; o que
   sobrar de um processo morto à força é apagado pela próxima chamada; o destino que já existe sai com o código 4.
3. `garantir-bucket`: `HEAD` no bucket; `404` → `PUT` (cria); depois liga o versionamento (`PUT ?versioning`) quando o
   endpoint não é o do Google. Idempotente; erro claro com o código HTTP (sem imprimir chave).
4. `copiar-bucket`: copia todos os objetos **atuais** de um bucket de origem (variáveis `ORIGEM_ENDPOINT`,
   `ORIGEM_REGIAO`, `ORIGEM_BUCKET`, `ORIGEM_CHAVE_ACESSO`, `ORIGEM_CHAVE_SECRETA`, `ORIGEM_CAMINHO`, com os mesmos
   padrões das `ARMAZENAMENTO_*`) para o bucket de destino (as `ARMAZENAMENTO_*`): lista com `ListObjectsV2` paginado
   (`continuation-token`; o GCS aceita pela API XML com a HMAC), pula o objeto que já existe no destino com o mesmo
   tamanho, baixa para `/trabalho/copia.tmp`, envia e apaga o temporário; no fim, quantos copiados, pulados e com
   falha; a origem que não responde (403/404/rede) sai com código próprio e a mensagem "o bucket de origem não
   respondeu (HTTP …)". A chave do objeto vai codificada na URL (os nomes têm `/` e podem ter espaço). Nunca apaga
   nada na origem.
5. A ajuda (`uso`) e o cabeçalho do script descrevem as três novidades.

**Testes** (`testar-genesis-backup.sh`, com os dublês e o PostgreSQL que ele já usa): restaurar de pasta (sucesso, sha256
errado, arquivo com caminho no manifesto, pasta só leitura não perde nada); a restauração que falha no `pg_restore`
apaga o banco criado e uma segunda tentativa funciona; `garantir-bucket` cria e é idempotente; `copiar-bucket` copia,
pula o igual e trata a origem em 403.

**Pronto quando** os testes do backup e o `shellcheck` estão verdes e o README de `infra/producao` (Backup › Restaurar)
descreve o `--pasta`.

### BV-B2 — Compose, instalar e implantar: o banco e os arquivos na VPS, com as travas

**Estado:** feito e verificado em 23/12/2026, commitado em `1147bee` (testes de `infra/producao` com os dublês,
`shellcheck` e `compose config` de verdade verdes, soma 3136 MiB; ensaio real com o Docker da sessão: `instalar.sh`
duas vezes, o passo 1/4 do `implantar` com PostgreSQL 18.7 e RustFS 1.0.4 — volumes externos com o dono 70 e 10001 no
primeiro uso, a role `genesis` com a senha difícil, o bucket, o banco vazio recusado e o `GENESIS_BANCO_NOVO=1`;
decisões no README de `infra/producao` › Decisões técnicas (banco na VPS) › BV-B2). O genesis-armazenamento fica só
na rede interna (a rota pública é do BV-B4); o fluxo da implantação ficou no
`implantar_com_trava`, que o `migrar-banco` (BV-B3) chama com a trava na mão; o `testar-local.sh` e o
`docker-compose.teste.yml` ficam para o BV-B6. Na revisão: a recusa da versão do tempo do Cloud SQL também no
`implantar-sem-actions.sh` (o pedido por tag de um commit antigo roda o `instalar.sh` e o `implantar.sh` dele, sem a
trava), o `genesis-servicos.env` adiado na execução que criou o `.env` a partir do modelo, o aviso do
`ARMAZENAMENTO_ENDPOINT_PUBLICO` diferente do `ERP_DOMINIO`, a recusa de gerar outro com o volume do banco já com um
banco (restaure do cofre) e o `testar-instalar.sh` novo.

**Objetivo.** A stack de produção passa a ter `genesis-postgres` e `genesis-armazenamento` no lugar do proxy e do
bucket, sem que uma implantação consiga criar banco vazio.

**Arquivos.** `infra/producao/docker-compose.yml`, `instalar.sh`, `implantar.sh`, `compose.env.exemplo`,
`genesis.env.exemplo`, `infra/producao/teste/testar-implantar-logs.sh` (o dublê do compose), `.github/workflows/ci.yml`
e `scripts/verificar-local.sh` (o `compose config` de produção: arquivos de segredo vazios novos e o teto 3136).

**Compose.**
- Sai o `genesis-cloudsql-proxy`. Entram `genesis-postgres` e `genesis-armazenamento` como nos padrões 2 a 4
  (`env_file` de cada um: `genesis-postgres.env` e `genesis-armazenamento.env`; `restart: unless-stopped`; logs
  `x-logs`; `traefik.enable: 'false'` no banco).
- `x-env-api` e o `genesis-backup` passam a ler `genesis-servicos.env` no lugar do `genesis-google.env`.
- `genesis-api`, `genesis-tarefa` e `genesis-backup`: `depends_on` do `genesis-postgres` (healthy); a API e o backup
  também do `genesis-armazenamento` (healthy).
- Volumes externos `genesis-postgres-dados` (em `/var/lib/postgresql`, o PGDATA da imagem 18 é
  `/var/lib/postgresql/18/docker`) e `genesis-objetos` (em `/data`).
- O cabeçalho explica a nova soma (3136 MiB) e a BV-Q4.

**instalar.sh.**
- Sai a exigência do `gcp-conta-servico.json`, do uid 65532 e do `CLOUDSQL_INSTANCIA`; confere o Compose v2.24+.
- Cria os dois volumes externos se faltarem (`docker volume create`, com o label do projeto).
- Gera, só se faltarem, `genesis-postgres.env` (`POSTGRES_PASSWORD`) e `genesis-armazenamento.env`
  (`RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY`), com `openssl rand`, root 600; nunca troca um que existe.
- `genesis-servicos.env`: se falta **e não há** `genesis-google.env` (instalação nova), gera com o `DATABASE_URL`
  `postgres://genesis:<senha nova>@genesis-postgres:5432/genesis_control`, as `ARMAZENAMENTO_*` do RustFS
  (`http://genesis-armazenamento:9000`, `us-east-1`, `genesis-arquivos`, caminho) e o
  `ARMAZENAMENTO_ENDPOINT_PUBLICO=https://<ERP_DOMINIO do .env>`; se falta **e há** `genesis-google.env`, só avisa
  "migração do banco pendente: `implantar.sh migrar-banco <pasta>`" (não falha); se existe, confere as chaves e avisa
  se o host não é `genesis-postgres`.
- Permissões (pasta 700, arquivos 600) como hoje; o `.env` novo sem `CLOUDSQL_INSTANCIA`.

**implantar.sh.**
- `servicos_da_versao`: com `genesis-postgres` no compose da versão, `genesis-postgres genesis-armazenamento
  genesis-api genesis-web genesis-backup`; sem, a lista antiga (só para mensagens).
- `conferir_banco_local <versão>`: recusa a versão do tempo do Cloud SQL (o compose sem `genesis-postgres`) no
  `implantar` e no `voltar` ("a versão X ainda usa o Cloud SQL, que não existe mais; implante uma versão nova").
- Passo **1/4 "Banco e arquivos na VPS"**: exige o `genesis-servicos.env` (senão "migração do banco pendente" com o
  comando exato); `up -d --wait genesis-postgres genesis-armazenamento`; `garantir_usuario_genesis` (cria a role
  `genesis` LOGIN CREATEDB CREATEROLE com a senha do `DATABASE_URL`, decodificada como o `decodificar_url` do backup,
  aspas simples dobradas, SQL pela entrada padrão do `docker exec -i genesis-postgres psql -U postgres`; se a role já
  existe, não mexe); o bucket com `compose run --rm --no-deps -T genesis-backup garantir-bucket`; e
  `exigir_controle` (o `genesis_control` tem de existir, salvo `GENESIS_BANCO_NOVO=1`).
- `tarefa`: chama `exigir_controle` antes (salvo `GENESIS_BANCO_NOVO=1`).
- `estado`: sai a conferência da chave do proxy; o `docker stats` lista os containers novos; mostra o espaço dos dois
  volumes.
- O fluxo interno da implantação fica numa função que o `migrar-banco` (BV-B3) chama **já com a trava na mão** (sem
  pegar a trava de novo).

**Testes.** O dublê do `testar-implantar-logs.sh` reconhece o passo 1/4 novo; um caso do banco vazio recusado e do
`GENESIS_BANCO_NOVO=1`; um caso do `voltar` recusado para a versão do Cloud SQL; `compose config` de produção e a soma
≤ 3136 na CI e na verificação local; `shellcheck`.

**Pronto quando** os testes de `infra/producao` (os dublês), o `shellcheck` e o `compose config` estão verdes e o
README de `infra/producao` descreve o banco local, os segredos novos e as travas.

### BV-B3 — `implantar.sh migrar-banco`: a mudança do Cloud SQL para a VPS, de uma vez

**Estado:** feito e verificado em 23/12/2026, commitado em `c1dc7ef` (`testar-migrar-banco.sh` novo, no CI e na
verificação local, com os outros testes de `infra/producao` e o `shellcheck` verdes; ensaio real com o Docker da
sessão — PostgreSQL 18.7, RustFS 1.0.4 e o `genesis-backup` da versão: a parada na restauração com um dump cortado,
a retomada, a troca do host, a cópia de uma foto, a implantação, o primeiro backup e a recusa depois de concluída;
decisões no README de `infra/producao` › Decisões técnicas (banco na VPS) › BV-B3, e o passo a passo do dono em
"Migração do Cloud SQL para a VPS"). Além do plano: a trava `migração do banco pela metade` (o `implantar` e o
vigia recusam enquanto o `genesis-servicos.env` é o marcado e falta o `versoes/migracao-banco`, gravado
quando a implantação do passo 7 termina), a recusa do backup do dia com falhas e da pasta de um dia com o manifesto
de outro, a pasta-mãe do resgate (o dia mais recente com manifesto) e o host antigo lido do `DATABASE_URL` do
`genesis-google.env`. Depois da revisão: o dia das cópias gravado no `genesis-servicos.env` marcado (a retomada
recusa outro dia, que misturaria o controle e parte das empresas de um dia com as outras de outro; recomeçar de outro
dia é o `--recomecar-outro-dia`, com os bancos já restaurados apagados antes), a marca trocada pela da migração
concluída no fim (o arquivo do cofre não trava uma VPS refeita), um servidor ativo com outro host em
`servidores_banco` que para a migração no passo 5 (antes dos arquivos e da implantação; `--manter-outros-servidores`
para um servidor que é mesmo outro) e a mensagem da restauração que falhou sem afirmar o estado do `<banco>__rest`.
O teste com a API de verdade é o do BV-B6; a rota pública dos downloads, a do BV-B4.

**Objetivo.** Um comando só, para o dono rodar na VPS depois do merge, que leva a produção do Cloud SQL para o banco
local a partir da pasta das cópias resgatadas, e pode ser rodado de novo se parar no meio.

**Uso.** `bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco <pasta do dia> [--sem-arquivos]` (a versão é a
da pasta do próprio script; a pasta do dia tem o `manifesto.json` e os `.dump`). Feito, com mais duas opções:
`--recomecar-outro-dia` e `--manter-outros-servidores` (README de `infra/producao` › Migração do Cloud SQL para a VPS).

**Passos** (com a trava da implantação o tempo todo; cada passo diz o que fez):
1. Conferências sem mudar nada: root; a versão com os arquivos e as imagens (`conferir_versao`, `conferir_banco_local`);
   a pasta, o manifesto (lido pelo `jq` da imagem do backup, a VPS não depende de `jq`), o sha256 de cada dump
   (`sha256sum` do host); o `genesis-google.env` antigo presente, ou um `genesis-servicos.env` criado por uma execução
   anterior desta rotina (marcado na primeira linha) para continuar.
2. Gera o `genesis-servicos.env` (root 600, por rename) a partir do antigo: o `DATABASE_URL` com o usuário, a senha e o
   banco **como estão escritos** (sem decodificar e codificar de novo) e só o host trocado de `genesis-cloudsql-proxy`
   para `genesis-postgres` (o `sslmode` sai); as `ARMAZENAMENTO_*` do RustFS e o endpoint público. O
   `genesis-google.env` **não é alterado** (fica como registro e como origem da cópia dos arquivos).
3. Para a API e o backup antigos (`docker stop`; a API já estava sem banco), sobe `genesis-postgres` e
   `genesis-armazenamento`, garante o usuário `genesis` e o bucket (as mesmas funções do BV-B2).
4. Restaura banco a banco, o `genesis_control` primeiro: copia o dia para uma pasta de preparo dentro de
   `/opt/genesis` (dono 70, 700/600, para o usuário do backup ler) e roda o `restaurar <dia> <banco> --pasta` num
   container avulso da imagem do backup (`compose run --rm --no-deps -T -v <preparo>:/resgate:ro genesis-backup`);
   banco que já existe com o nome final é pulado com aviso ("restaurado numa execução anterior"): o BV-B1 só cria o
   nome final no `RENAME` do fim da restauração (até ali tudo acontece no temporário `<banco>__rest`), então um banco
   com o nome final é um banco restaurado por inteiro, mesmo depois de Ctrl+C, queda do SSH ou container parado no
   meio. Não pular pelo `__rest`: o temporário que sobrou de uma execução morta é apagado pelo próprio `restaurar` (se
   não der, ele recusa com a explicação e a migração para ali). A existência pode vir da consulta ao `pg_database` ou
   do código de saída 4 do `restaurar` (banco que já existe, nada feito), diferente da falha (1).
5. Corrige o host: `update servidores_banco set host = 'genesis-postgres', porta = 5432 where host =
   'genesis-cloudsql-proxy' and excluido_em is null` (pelo superusuário, dentro do container), e mostra quantas linhas.
6. Arquivos (sem `--sem-arquivos`): `copiar-bucket` do bucket do Google (as `ORIGEM_*` vindas do `genesis-google.env`,
   passadas por arquivo, nunca na linha de comando) para o RustFS. Se o Google não responder, avisa ("as fotos dos
   produtos e os XMLs antigos ficam para enviar de novo pelo ERP") e segue.
7. Implanta a versão pelo fluxo normal (o mesmo do `implantar`, já com a trava): migrações do controle e das empresas
   (recriam as roles de runtime), API, ERP e backup no ar, versão registrada.
8. Primeiro backup local (`genesis-backup agora`) e o `estado` do backup; apaga a pasta de preparo.
9. Resumo para o dono: o que foi restaurado (bancos e tamanhos), quantos arquivos copiados, e os próximos passos
   (entrar no ERP, conferir Terminais e Alertas, os caixas reenviam sozinhos; guardar a pasta de resgate e a cópia no
   computador; o `estado.json` do vigia continua "falhou" para este commit até o próximo merge).

**Testes.** Os dublês do implantar cobrem a ordem dos passos, a retomada (rodar de novo depois de parar no passo 4) e as
recusas (pasta sem manifesto, sha256 errado, sem `genesis-google.env` e sem `genesis-servicos.env`); na retomada,
um `<banco>__rest` deixado pela execução parada não conta como restaurado (o banco é restaurado de novo). O teste de
verdade, com PostgreSQL e RustFS, é o do BV-B6.

**Pronto quando** os testes, o `shellcheck` e a seção nova do README ("Migração do Cloud SQL para a VPS") estão prontos.

### BV-B4 — API: o endpoint público das URLs assinadas e a rota pelo nginx do ERP

**Estado:** feito e verificado em 23/12/2026, com o retrabalho da revisão, commitado em `e226974`. A rota pública
passou do Traefik para o nginx do ERP (padrão 4): a primeira versão punha o `genesis-armazenamento` na rede `proxy`
com uma regra do Traefik, e a revisão confirmou que ali a API S3 inteira do RustFS ficava ao alcance de qualquer
container dessa rede (os outros projetos da VPS), protegida só pelas chaves. Agora o RustFS fica fora da `proxy` e
sem labels, numa rede `arquivos` (`internal`) só com o `genesis-web`, e o nginx dele leva ao RustFS só o GET/HEAD
assinado de um objeto (`apps/erp-web/nginx/arquivos.conf`). Testes unitários da API, typecheck, lint, `format:check`,
os testes e o build do ERP e o `compose config` de produção verdes, soma 3136 MiB; ensaio real na sessão com a imagem
do ERP construída, Traefik v3.7.10 e RustFS 1.0.4 nas redes como no compose (URL assinada pelo `ArmazenamentoObjetos`
de verdade): GET assinado 200 com o conteúdo e o `Content-Disposition`, HEAD assinado 200, Range 206, 40 MiB sem
arquivo temporário; POST, PUT, DELETE, OPTIONS, sem assinatura, assinatura vazia, raiz do bucket, `list-type`,
`versioning`, `acl`, `versionId`, `uploads`, `tagging`, caminho com `..`, `//` ou codificado recusados sem chegar ao
RustFS; assinatura errada 403 do RustFS; um container só na `proxy` não alcança o RustFS; o ERP igual; o nginx sobe
e responde `/saude-web` com o RustFS fora (o download, 503). Decisões no README da API (253) e no de
`infra/producao` › Decisões técnicas (banco na VPS) › BV-B4. Além do pedido: a variável aceita só a origem e exige o
estilo caminho; um teste da API lê os mapas do nginx (`genesis.conf`) e confere que as URLs assinadas passam por
eles e que as recusas do ensaio continuam recusadas (um parâmetro novo do SDK ou um nome tirado do mapa quebram o
teste antes dos downloads na VPS); os logs do nginx nessa rota não guardam a consulta (a assinatura: o link vale até
7 dias), o de acesso só com o caminho e o de erro em `crit`.

**Objetivo.** O download do resultado de uma tarefa (exportações, relatórios em Excel, relatório de erros da
importação) continua funcionando com o armazenamento dentro da VPS.

**Arquivos.** `apps/api/src/config/configuracao.ts` (variável opcional `ARMAZENAMENTO_ENDPOINT_PUBLICO`, URL),
`apps/api/src/infra/armazenamento.ts` (um segundo `S3Client` só para assinar, com o endpoint público, quando a variável
existe; o upload direto, se usado, também), teste unitário da assinatura (o host da URL é o público e o caminho é
`/<bucket>/<chave>`), README da API (decisão 253), e a rota pública (padrão 4; no retrabalho, o nginx do ERP e a rede
`arquivos` no compose, em vez dos labels do Traefik no `genesis-armazenamento`).

**Pronto quando** os testes da API (unitários) e o typecheck estão verdes; o BV-B6 confere o download de ponta a ponta
pelo Traefik de teste e o nginx do ERP.

### BV-B5 — Cópia diária fora da VPS (Backblaze B2)

**Estado:** planejado em 24/12/2026 (D163 = (A) Backblaze B2; as escolhas abaixo são as D181..D189, D273 e D274, padrão aplicado pela
recomendação com o aval do dono, D180). **Feito, verificado, commitado** em 24/12/2026 (achados da revisão corrigidos),
com os desvios abaixo. PR próprio, branch `claude/bv-b5-copia-fora-vps`, rigor
completo (dados, segredos e infra). Sem migração, sem nada no ERP ou no caixa.

**Objetivo.** Se a VPS se perder inteira (disco, conta invadida, erro de operação), a loja volta com os dados da madrugada:
todo dia, depois do backup local, uma cópia **cifrada na VPS** dos bancos e dos arquivos vai para um bucket privado do
Backblaze B2, com uma chave que não apaga nada lá. O backup local não muda e nunca falha por causa da cópia de fora.

**O que já existe e é reaproveitado (não duplicar).** No `genesis-backup.sh`: `s3()` com SigV4, `gravar_credencial`,
`url_do_bucket`, `na_origem` (o jeito de apontar as mesmas funções para outro bucket), `listar_objetos`,
`listar_versoes`, `motivo_falha`, `uri_chave`, o manifesto com o sha256 de cada dump, o `restaurar --pasta` (que já
restaura de uma pasta com o formato do dia) e a trava. O `copiar-bucket` **não** serve como está: não cifra, copia tudo
(inclusive `backups/` e os relatórios vencidos), compara o tamanho sem a cifra e guarda a lista inteira na memória.

**Fatos conferidos em 24/12/2026.**
- A imagem do backup (Alpine 3.24: bash, curl, jq, cliente do PostgreSQL, tzdata) não tem `age` nem o comando `openssl`.
  O `age` 1.3.2 está no repositório `community` do Alpine 3.24 (binário de ~5 MB, mais o `age-keygen`, ~3 MB). Ensaiado nesta sessão
  com o binário desse pacote: ~13 MB de memória ao cifrar e ~14 MB ao decifrar, igual para 1 byte e para 300 MB
  (cabe nos 64 MiB do container); lê a chave privada pela entrada padrão (`-i -`); com um destinatário X25519 o
  tamanho cifrado é previsível: `n + 184 + 16 × max(1, teto(n / 65536))`.
- Documentação do B2: grátis até 10 GB, depois US$ 0,005 por GB por mês; as chamadas S3 usadas aqui são grátis e o
  download é grátis até 3× o guardado; o cadastro diz não pedir cartão. A capacidade `deleteFiles` é separada da
  `writeFiles`, mas quem tem `writeFiles` pode **ocultar** um arquivo (o `DELETE` sem versão), e o ciclo de vida apaga
  o oculto depois do prazo. A tela do site só oferece "Read and Write", "Read Only" e "Write Only", sem dizer se
  incluem apagar; a API nativa (`b2_create_key`) deixa escolher as capacidades uma a uma. A chave mestra não funciona
  no S3. O ciclo de vida é por prefixo (`daysFromUploadingToHiding`, `daysFromHidingToDeleting`) e não apaga um
  arquivo ainda preso pelo Object Lock.
- **Só a conta real confirma** (item 8): o `Content-MD5` no `PUT` de um bucket com Object Lock (relatos dizem que o B2
  o exige; mandamos sempre), a listagem com a chave restrita e a criação de um bucket privado sem cartão.

**Decisões (padrão aplicado, D180).**

| D | Ponto | Escolha |
|---|---|---|
| **D181** | O que copiar | Os dumps do dia com o manifesto **e** os arquivos de `emp/` (fotos, XMLs de fornecedor, planilhas), só os novos a cada dia. Ficam fora `emp/<codigo>/relatorios/` (exportações, vencem em 7 dias e se refazem) e os segredos de `/opt/genesis/segredos` (continuam no cofre do dono) |
| **D182** | Quando | Todo dia, logo depois do backup das 04:30; se falhar, de novo a cada hora, sem começar das 17h à meia-noite. Os dias que ficaram para trás e ainda estão na VPS (14) vão na próxima vez |
| **D183** | Quanto tempo lá fora | 30 dias de cópias diárias e 12 meses de cópias mensais (a primeira de cada mês), apagadas pelo **ciclo de vida do B2**, com mais 30 dias ocultas antes de sumir (180 nas mensais e nos arquivos; eram 90 até a D189). Os arquivos de `emp/` ficam sem prazo |
| **D184** | Cifra | Na VPS, antes de sair, com `age` e um par de chaves: a VPS guarda só a **pública** (cifra e não abre); a **privada** fica só no cofre do dono, com uma segunda cópia impressa. Sem ela, ninguém abre a cópia, nem nós |
| **D185** | Chave do B2 | Presa a um bucket, com `listBuckets`, `listAllBucketNames`, `listFiles`, `readFiles`, `writeFiles`, `readBucketRetentions`; **sem `deleteFiles`** nem poder sobre as regras do bucket. Segunda barreira: Object Lock *compliance* de 30 dias por padrão no bucket |
| **D186** | B2 fora do ar ou não configurado | O backup local continua `ok` e a implantação não para; a cópia tenta de novo e avisa: log, `implantar.sh estado` e `ultimo_backup.copia_externa` no `/api/saude/detalhada` (regra do Hermes: avisar com `status` `falhou` ou o último sucesso com mais de 48 h). Aviso também acima de 8 GB guardados |
| **D187** | Conferência | Todo dia, baixar de volta os dumps cifrados e comparar o sha256; ao configurar e a cada **3 meses**, o dono roda o ensaio que baixa, decifra e restaura em bancos de teste, apagados no fim |
| **D188** | O que o dono faz | Uma vez, ~20 minutos: criar a conta, colar **um** comando no PowerShell do computador dele (cria o bucket, as regras e a chave limitada) e rodar `copia-externa configurar` na VPS. Nenhuma chave passa pelo chat, e a chave mestra nunca vai para a VPS |
| **D189** | A chave da cópia roubada (revisão de segurança D63) | A VPS guarda o registro do que enviou e o confere todo dia com o que está lá: o que foi trocado, ocultado ou forjado vira aviso, não conta como cópia e vai de novo; 180 dias de recuperação nas mensais e nos arquivos (o dobro do intervalo do ensaio); o `ensaiar` só restaura a cópia igual à da VPS e abre também a mensal e uma amostra dos arquivos; o que vem do dump só vai ao `psql` num formato fechado |
| **D273** | O `baixar-arquivos` com a cópia trocada lá fora (revisão da D189) | Com registro, só a versão que a VPS enviou, conferida com o sha256 dele, também se foi trocada ou ocultada; o que não é dela não entra nem ganha registro (a rodada seguinte ainda avisa). Sem registro (VPS refeita), o que está lá; se o registro sumiu, recusa |
| **D274** | Cópias forjadas com data futura no `ensaiar` (revisão da D189) | Avisa, no log e junto do resultado, e ensaia com o dia e o mês de verdade; no roteiro da invasão, as regras de prazo voltam sem depender do ensaio verde |

**Arquivos.** `infra/producao/backup/Dockerfile` (`age`), `backup/genesis-backup.sh`, `backup/testar-genesis-backup.sh`,
`backup/preparar-b2.ps1` (novo) e o teste dele, `docker-compose.yml`, `instalar.sh`, `implantar.sh`,
`teste/testar-instalar.sh`, `teste/testar-implantar-logs.sh`, `teste/testar-local.sh`, `README.md`;
`apps/api/src/saude/saude-detalhada.ts` com o teste dele; `docs/andamento.md`, este plano e o roadmap.

**O que fazer.**
1. **Segredo e compose.** Arquivo novo `segredos/genesis-copia-externa.env` (root, 600), só no `env_file` do
   `genesis-backup` e com `required: false`: sem ele tudo funciona e a cópia fica `desligada`. Variáveis:
   `COPIA_EXTERNA_ENDPOINT`, `COPIA_EXTERNA_REGIAO`, `COPIA_EXTERNA_BUCKET`, `COPIA_EXTERNA_CHAVE_ID`,
   `COPIA_EXTERNA_CHAVE_SECRETA`, `COPIA_EXTERNA_DESTINATARIO` (a chave pública `age1...`). O arquivo pela metade é
   erro de configuração (`falhou`, com o nome da variável que falta), não `desligada`. Endpoint só `https` (o teste
   local tem uma saída explícita). O `instalar.sh` confere dono e permissões e não gera nada. Limites de memória
   intocados: 64 MiB no backup, 3136 MiB no total (D165).
2. **Formato no bucket.** `diarios/AAAA-MM-DD/<banco>.dump.age` e, **por último**, `diarios/AAAA-MM-DD/manifesto.json.age`
   (sem o manifesto, o dia não está completo); `mensais/AAAA-MM/` igual, com os mesmos arquivos cifrados do primeiro
   dia completo do mês; `arquivos/emp/...<nome>.age`. O manifesto de fora é o do dia mais o sha256 e o tamanho de cada
   `.age`. Os nomes ficam visíveis ao Backblaze (código da empresa, nome do banco, datas e o hash do XML): aceito e
   escrito no README; o conteúdo, não.
3. **`genesis-backup copia-externa agora`.** Trava própria (o backup local nunca espera por ela) e pasta própria em
   `/trabalho/externa` (o `executar_backup` apaga os `.dump` soltos de `/trabalho`).
   - **Bancos:** para cada dia local com manifesto `ok` que falta lá fora, ou cujo manifesto mudou depois da cópia (um
     `backup agora` repetido): baixa do RustFS, confere o sha256, cifra, envia, baixa de volta e compara o sha256. Um
     arquivo por vez; o temporário some também em erro e sinal.
   - **Arquivos:** lista `emp/` e `arquivos/` para arquivos ordenados em disco e compara com `comm` (nada de lista
     inteira na memória); envia o que falta ou está com o tamanho cifrado diferente do previsto. O que foi apagado na
     VPS **não** é apagado lá fora.
   - **Envio:** `x-amz-content-sha256` com o hash real (com `-T` o curl não assina o conteúdo) e `Content-MD5`. Tempo
     limite por arquivo abaixo dos 30 min do `saude`, com batimento a cada um. Uma falha num arquivo não para os
     outros; chave recusada, bucket inexistente ou limite de espaço param a rodada com o motivo.
   - **Sem apagar:** nenhum caminho do código manda `DELETE` para o B2, e um teste garante isso.
4. **Agendador.** Depois do backup do dia, chama a cópia como outro processo; com pendência ou falha, tenta a cada hora
   fora das 17h à meia-noite. A rodada tem um teto de tempo e para entre um arquivo e outro para não atrasar o backup
   das 04:30; a seguinte continua de onde parou (vale para a primeira, que leva todos os arquivos). O `backup agora` à
   mão e o `migrar-banco` não esperam pela cópia.
5. **Estado e aviso.** A cópia grava `backups/copia-externa.json` no bucket local (`status` ok, falhou ou desligada, dia,
   fim, último sucesso, dias pendentes, bytes lá fora, motivo curto sem chave) e o repete em `copia_externa` do
   `backups/estado.json`; o `executar_backup`, que reescreve o `estado.json`, passa a incluí-lo. As duas escritas usam
   a trava do backup, com espera curta. Assim a política `genesis-api` (BV-B8) não muda: a API continua lendo só o
   `estado.json`. A API devolve o campo novo `ultimo_backup.copia_externa` (`status`, `data`, `ultimo_sucesso_em`), nulo
   quando não existe, e o `ultimo_backup.status` continua sendo só o do backup local. O tamanho lá fora soma **todas**
   as versões (`listar_versoes`), porque as ocultas contam nos 10 GB.
6. **Comandos na VPS** (`implantar.sh copia-externa ...`):
   - `configurar`: pergunta os quatro valores (a chave sem aparecer na tela); gera o par do `age` e mostra a chave
     privada **uma vez**; pede que o dono a cole de volta, do cofre, e só segue se ela abrir um texto cifrado com a
     pública (prova de que foi guardada); roda o `testar`; grava o segredo, recria só o `genesis-backup` e dispara a
     primeira cópia. A chave privada nunca vai para disco, log ou linha de comando. Rodar de novo troca a chave do B2
     e, se o dono pedir, a da cifra (as cópias antigas continuam pedindo a antiga: guardar as duas).
   - `testar`: envia, lê de volta, compara e lista um objeto pequeno em `conferencia/`. Num endpoint do Backblaze,
     consulta também o `b2_authorize_account` com a própria chave: **recusa** a chave que vale para mais de um bucket
     e **avisa** quando ela tem `deleteFiles` ou quando o bucket não tem o Object Lock padrão.
   - `agora`, `estado` e `listar`.
   - `baixar <AAAA-MM-DD|AAAA-MM> <pasta>`: pede a chave privada sem mostrar, passa-a ao `age` pela entrada padrão,
     confere os sha256 e deixa a pasta no formato do `restaurar --pasta`. O dia da pasta de uma cópia mensal é o do
     manifesto.
   - `baixar-arquivos`: devolve os objetos de `arquivos/` ao RustFS (pula os que já estão lá). Os metadados originais
     (`Content-Type` e sha256) vão no envio e voltam aqui.
   - `ensaiar`: baixa o último dia, restaura cada banco com `--como <banco>_ensaio`, confere que abre e que há linhas
     nas tabelas principais, apaga só os `_ensaio` que criou e anota a data; o `estado` lembra depois de 3 meses.
7. **`preparar-b2.ps1`** (no computador do dono, sem instalar nada): pergunta a chave mestra com `Read-Host -AsSecureString`
   e o nome do bucket; pela API nativa v4, cria o bucket `allPrivate` com o Object Lock e as regras (`diarios/` oculta em
   30 e apaga 30 depois; `mensais/`, 365 e 180; `arquivos/`, só apaga 180 dias depois de oculto; `conferencia/`, 1 e 1),
   define a retenção padrão *compliance* de 30 dias (`b2_update_bucket`) e cria a chave da D185. Mostra só os quatro
   valores que a VPS pede. Rodar de novo com o bucket existente confere as regras e cria só outra chave. Não grava nada
   em disco. O caminho pelo site fica no README como plano B, com o aviso de que essa chave talvez apague (o Object
   Lock segura os últimos 30 dias).
8. **README** de `infra/producao`: a seção "Cópia fora da VPS" (como funciona, a tabela "Se der errado", o ensaio dos 3
   meses, o custo), o roteiro abaixo, o cofre com dois itens novos (o `genesis-copia-externa.env` e a chave privada do
   `age`), "A VPS perdida" reescrita com esta cópia (segredos do cofre → `instalar.sh` → `baixar` → `restaurar --pasta`
   → `baixar-arquivos` → implantar), "Baixar uma cópia para fora da VPS" como reserva, a Pendência fechada, o Hermes e
   as decisões técnicas. A segurança do Backup hoje diz que os dumps não são cifrados: continua valendo **na VPS**.

**Passo a passo do dono (rascunho para o README).** Faz-se uma vez, depois do merge e com a versão nova no ar.
1. Em `backblaze.com`, crie a conta do **B2 Cloud Storage** com um e-mail da empresa e ligue a verificação em duas
   etapas. A região é escolhida no cadastro e não muda depois. Guarde a senha no cofre.
2. No site, em **Application Keys**, gere a chave mestra (*Master Application Key*). Ela aparece uma vez só: deixe a
   página aberta. Nunca a cole no chat, em e-mail nem na VPS.
3. No Windows, abra o **PowerShell** e cole o comando do README. Ele pede a chave mestra e um nome para o bucket
   (invente um único, só com letras minúsculas, números e hífen). No fim, mostra quatro valores: endereço, bucket,
   identificação da chave (`<ID_DA_CHAVE>`) e chave.
4. No terminal da VPS, rode `bash /opt/genesis/implantar.sh copia-externa configurar` e cole os quatro valores.
5. Ele mostra a **chave de abrir as cópias** (começa com `AGE-SECRET-KEY-`). Guarde-a no cofre e imprima uma via para
   um lugar seguro fora da loja. Cole-a de volta quando pedir. **Quem perder essa chave não abre as cópias.**
6. Espere `cópia fora da VPS: ok` e copie o `genesis-copia-externa.env` para o cofre. A primeira cópia pode demorar por
   causa das fotos; as próximas levam só o que mudou.
7. Rode `bash /opt/genesis/implantar.sh copia-externa ensaiar` e repita a cada 3 meses. Se algo falhar, mande à sessão
   as linhas do `ERRO:`, nunca as chaves.

**Testes.**
- `testar-genesis-backup.sh` (dublês e PostgreSQL): `desligada` sem o arquivo; arquivo pela metade; dia novo, repetido
  sem reenviar, refeito no mesmo dia e atrasado; o manifesto por último; a mensal uma vez por mês; o sha256 que volta
  errado deixa o dia pendente; os 403, 404, 5xx e sem rede não mudam o `status` do backup local; `emp/` só com os novos,
  sem `relatorios/`; o tamanho previsto do `age` nos limites do bloco (0, 1, 65536 e 65537 bytes); nomes com espaço e
  acento; o `copia_externa` sobrevive a um backup local; a janela das 17h; nenhum `DELETE` para fora; nenhuma chave na
  saída nem na linha de comando; `baixar` com a chave errada não deixa arquivo pela metade.
- `testar-instalar.sh` e `testar-implantar-logs.sh`: permissões, compose com e sem o segredo, `configurar` que não grava
  nada se a chave colada de volta não abre ou o `testar` falha, `estado`.
- `testar-local.sh`: um segundo RustFS no papel do B2, com um usuário sem apagar versões e um bucket com Object Lock:
  configurar, copiar, derrubar o "B2" (backup local `ok`, aviso) e religar; depois **a VPS perdida** de ponta a ponta
  (volumes vazios, só os segredos e a cópia de fora): contagens iguais, login no ERP e uma foto aberta. O pico de
  memória do `genesis-backup` dentro dos 64 MiB e a soma do compose em 3136 MiB.
- API: o campo novo presente, ausente (estado antigo) e inválido. `preparar-b2.ps1`: contra um servidor de mentira se
  o `pwsh` puder ser instalado na sessão; senão, só revisão, declarado como não coberto.

**Não coberto aqui:** o B2 de verdade e o PowerShell do Windows do dono. Cobrem o `testar` do `configurar`, a primeira cópia
e o `ensaiar`, que o dono roda no mesmo dia; até o `ensaiar` passar, a cópia baixada à mão continua valendo.

**Pronto quando** os testes acima, o `testar-local.sh` e o `scripts/verificar-local.sh` estão verdes, a VPS perdida volta só
com o cofre e a cópia de fora no ensaio local, a VPS sem o segredo implanta e faz o backup como hoje, e a revisão de
segurança do PR (D63) não deixa achado aberto. **Em produção**, a pendência só fecha com o `ensaiar` do dono verde.

**Riscos.**

| Risco | Como o bloco trata |
|---|---|
| O dono perde a chave de abrir as cópias | O `configurar` exige colá-la de volta; via impressa; o ensaio dos 3 meses a usa de novo. Perdida: gera-se outro par, e as cópias novas voltam a valer (as antigas não) |
| Invasor na VPS com a chave do B2 | Não apaga versões, mas oculta e sobrescreve: o que havia fica recuperável 30 dias (diárias) ou 180 (mensais e arquivos), com `--ate`; o README tem o roteiro (revogar a chave, parar os prazos, recuperar de antes da invasão, par novo), e a rodada avisa quando algo some, é trocado ou aparece (D189). Um dia forjado abre com a chave do dono: por isso a data de antes. Não lê nada sem a chave privada. Pode encher o bucket: o limite de gasto fica no site (README) |
| Passar dos 10 GB grátis | Aviso em 8 GB; sem cartão, o B2 recusa o envio e a cópia avisa `falhou` |
| Object Lock *compliance* não se desfaz | Só 30 dias; nada além disso fica preso |
| Dados pessoais lá fora depois de anonimizados | Os dumps somem em até ~18 meses; tudo cifrado; escrito no README |

**Como ficou (24/12/2026).** Como descrito, com estas diferenças:
- O `configurar` grava uma candidata (`genesis-copia-externa.env.novo`) e só a troca pela de verdade depois da prova da
  chave e do `testar`; recusa rodar fora de um terminal.
- O `baixar` (e o `listar`, sem o `genesis-backup` no ar) roda num container à parte, só com a configuração da cópia: na
  VPS refeita ainda não há banco nem `genesis-backup`.
- "A VPS perdida" ficou nesta ordem: segredos do cofre → `instalar.sh` → implantar (sobe o banco e para em `banco vazio`)
  → `baixar` → `restaurar --pasta` → implantar → `baixar-arquivos` (este precisa do bucket e do `genesis-backup` no ar).
- O sha256 e o `Content-Type` do original vão abertos nos metadados do objeto (para o `baixar-arquivos`).
- **Depois da revisão (24/12/2026):** os arquivos vão para `arquivos/<impressão da chave pública>/emp/...` e os dumps para
  `<banco>.<conjunto>.dump.age` (o nome no manifesto de fora), para a troca da chave de abrir reenviar tudo e uma recópia
  interrompida não estragar a anterior; retomada dentro do dia; o dia mais novo primeiro; só falha de serviço para a
  rodada; teto rígido na rodada agendada; `--ate` no `listar`, `baixar` e `baixar-arquivos`; aviso do que sumiu lá
  fora; o `preparar-b2.ps1` e o `configurar` tratam a chave anterior do Backblaze; roteiro "Se a VPS foi invadida".
- **Depois da revisão de segurança D63 do PR (25/12/2026, D189),** cinco achados corrigidos: (1) a troca silenciosa de um objeto
  por cima não aparecia (só a contagem de nomes era conferida): agora há o registro local de versões e sha256, a
  comparação com todas as versões de fora e o rodízio que baixa e confere; (2) o que era ocultado nas mensais e nos
  arquivos sumia em 90 dias, menos que o intervalo do ensaio (92): 180, com o lembrete no calendário do dono e o ensaio
  abrindo também a mensal e uma amostra dos arquivos; (3) a mensal era aceita só pelo metadado, que a chave da cópia
  escreve: agora só pelo registro, com todos os dumps; (4) o `ensaiar` restaurava o dia de data mais alta, forjado ou
  não: agora só o que é igual ao backup da VPS, nunca uma data futura (ignorada com aviso, D274); (5) um `\!` no `CREATE DATABASE` ou no `ALTER
  DATABASE` do dump virava comando no container: formato fechado e `psql -c`. **Risco aceito:** o SQL de dentro de um dump
  forjado ainda roda no banco num `restaurar --pasta` à mão (o README manda usar uma data de antes da invasão).
- **Depois da revisão dessa correção (25/12/2026, D273 e D274),** dois problemas corrigidos: o `baixar-arquivos` baixava a versão
  atual de fora sem olhar o registro, punha o arquivo do invasor na VPS e o registrava como bom (o aviso sumia); e um
  objeto com data futura parava o `ensaiar`, que por sua vez era a condição para religar os prazos depois de uma invasão.
- O `ultimo_sucesso` só anda com um dia novo lá fora, para o aviso de 48 h também pegar um backup parado.
- O `preparar-b2.ps1` foi testado com o PowerShell 7.6 contra uma API de mentira (`testar-preparar-b2.sh`, no CI e no
  `verificar-local.sh`; sem o `pwsh`, só confere o formato). O 5.1 do Windows continua não coberto.
As decisões técnicas estão no README de `infra/producao` › Decisões técnicas (banco na VPS) › BV-B5.

### BV-B6 — Teste local da stack: a produção nova e o ensaio da migração

**Objetivo.** Provar, com PostgreSQL, RustFS e Traefik de verdade nesta sessão, a instalação nova, as travas e a
migração do Cloud SQL.

**Arquivos.** `infra/producao/teste/testar-local.sh`, `docker-compose.teste.yml` (fica só o Traefik de teste e os
dados do banco e do RustFS em tmpfs, para o teste não depender de volumes externos com os nomes de produção),
`initdb/` (sai, ou fica só o que o teste precisar).

**O que conferir.**
1. `instalar.sh` duas vezes (os segredos novos gerados uma vez, permissões, volumes); `compose config` sem override.
2. Banco vazio: `implantar` recusa sem `GENESIS_BANCO_NOVO=1`; com ele, implanta; CLIs, Traefik, login, backup,
   retenção e detalhada como hoje (com os números novos de memória).
3. Download por URL assinada pelo Traefik de teste e o nginx do ERP (GET 200; POST, PUT e GET sem assinatura recusados).
4. **Ensaio da migração:** com dados (2 empresas), a linha `padrao` de `servidores_banco` com o host
   `genesis-cloudsql-proxy` (como no Cloud SQL), `backup agora`, os arquivos do dia copiados do bucket para uma pasta
   do host (como o resgate), um segundo bucket no RustFS fazendo o papel do Google (com uma "foto"), um
   `genesis-google.env` à moda antiga (mesma senha do `genesis`, host do proxy), o banco esvaziado e o
   `genesis-servicos.env` removido; então o `migrar-banco <pasta>`: retrato (contagens e colação) igual ao de antes,
   host corrigido, a "foto" copiada, login no ERP, backup novo. E a retomada: uma segunda execução depois de parar no
   meio.
5. `voltar` recusado para uma versão do tempo do Cloud SQL; `voltar` entre duas versões novas funcionando.
6. Memória: os picos de `genesis-postgres` e `genesis-armazenamento` dentro dos limites; a soma do compose = 3136.

**Pronto quando** o `testar-local.sh` roda verde do começo ao fim nesta sessão (em segundo plano) e o README
(Teste local da stack) está atualizado.

**Estado:** feito e verificado em 23/12/2026, commitado em `b8a5711`. O `testar-local.sh` simula duas VPS, uma depois da
outra: a instalação nova (o compose de produção sem mudança e o `docker-compose.teste.yml` só com o Traefik de
teste) e o ensaio da migração (a release do commit `0380acb`, tirada do git, com o `docker-compose.teste-cloudsql.yml`:
o "Cloud SQL de mentira" no lugar do proxy e um RustFS no papel do Google; o `initdb/` fica para ele). Desvio do
plano: os dados ficam nos **volumes externos de produção** que o `instalar.sh` cria, não em tmpfs (o tmpfs conta na
memória do container e obrigaria a passar dos 512/256 MiB no teste, tirando o sentido do item 6); em troca o script
recusa rodar numa máquina com esses volumes ou com os containers `genesis-*` e só apaga os que criou (escolha técnica
do teste, não pergunta ao dono: não muda nada na loja nem na VPS). A "foto" do item 4 é o relatório de uma importação de clientes pelo ERP (o arquivo de uma
tarefa, gravado pela API no "Google"); a parada no meio é a do passo 5 (um segundo servidor em `servidores_banco`); o
"banco esvaziado" é o "Cloud SQL" parado. Sem sincronização do PDV (o teste não simula um caixa). Rodou verde do
começo ao fim nesta sessão, com `--sem-actions` (46 conferências); os picos e os números ficaram no README de
`infra/producao` › Decisões técnicas (banco na VPS) › BV-B6. Nenhum defeito achado na API, no ERP nem nos scripts da
VPS.

### BV-B7 — Documentação e roteiro do dono

**Arquivos.** `infra/producao/README.md` (o título e o diagrama; "Passo 1" novo, sem Cloud Shell; seções "Banco e
arquivos na VPS", "Migração do Cloud SQL para a VPS" com o passo a passo do dono, Backup/Restaurar atualizados, swap,
"Decisões técnicas (banco na VPS)", Pendências), `docs/andamento.md`, `docs/roadmap.md` (§16: D161..D165; a D13 com a
mudança), `docs/planos/decisoes-do-dono.md` (D161, D162..D165 como padrão aplicado até a resposta), `CLAUDE.md` (o mapa
de `infra/producao`) e este plano (estado dos blocos).

**Pronto quando** os textos não citam mais o Cloud SQL como banco em uso (só como histórico) e o roteiro tem todos os
comandos que o dono roda, na ordem, com o que ele deve ver em cada passo.

**Estado:** feito e verificado em 23/12/2026, commitado em `e681b3b`. README de `infra/producao`: o título, a introdução e
o desenho com o banco e os arquivos na VPS; o Passo 1 sem o Cloud Shell (o que o `instalar.sh` gera e como conferir); a
seção da migração reescrita como o roteiro de produção (o vigia e o `falhou` esperado, a versão pelo log do vigia, as
conferências com `free -h` no lugar de criar swap, o comando com a pasta-mãe `/root/genesis-resgate`, a tabela dos 9
passos com as mensagens reais, o que conferir depois, o reinício da VPS numa hora calma, as cópias fora da VPS e a
tabela "Se der errado"); Backup e Restaurar sem o Google como banco em uso, com a subseção nova "Baixar uma cópia para
fora da VPS" (ensaiada na sessão com a imagem do backup e o RustFS); Pendências; "Decisões técnicas (banco na VPS) ›
BV-B7". O comentário do `genesis-servicos.env` gerado pelo `migrar-banco` passa a citar o nginx do ERP. O
`armazenamento.spec.ts` já lia a allowlist do nginx do próprio arquivo: nada a mudar. Achados da revisão corrigidos:
o `genesis-armazenamento.env` entra no cofre (Passo 1, passo 7, "A VPS perdida", com o jeito de recriá-lo das
`ARMAZENAMENTO_CHAVE_*`) e a sequência da VPS refeita fica a real (sem as chaves iguais, a parada é no `garantir-bucket`,
não no `banco vazio`); o `grep` do passo 1 procura `ERRO: migração do banco pendente` (o aviso `ATENÇÃO:` do
`instalar.sh` vem antes no mesmo log) e a introdução diz que as conferências do vigia foram conferidas só contra o
código; a cópia fora da VPS separa o bucket fora do ar (saída 1) do dia que não existe (saída 2); Restaurar › Tudo
renomeia o banco estragado para `_antigo` em vez de apagá-lo antes; e o Passo 1 explica o `gcp-conta-servico.json`
antigo com `root 65532 640`.

### BV-B8 — Correções da revisão de segurança do PR inteiro (D63)

**Origem.** A revisão D63 do PR #23 (23/12/2026, revisores por área com verificação adversarial e crítico de
cobertura) confirmou dois achados, os dois introduzidos por este PR:
1. **(média) A API tem a chave raiz do RustFS.** O `instalar.sh` (o `genesis-servicos.env` da instalação nova) e o
   `gerar_servicos_migracao` do `implantar.sh` copiam `RUSTFS_ACCESS_KEY`/`RUSTFS_SECRET_KEY` para as
   `ARMAZENAMENTO_CHAVE_*`, que o compose entrega à `genesis-api`, à tarefa e ao backup. Quem executar código na API
   (o container exposto à internet e à rede `proxy` dos outros projetos) apaga de vez cada versão em `backups/`,
   desliga o versionamento e troca o ciclo de vida. No tempo do Google, o soft delete de 7 dias do GCS segurava os
   dumps contra a chave HMAC da API; aqui nada substitui essa rede até o BV-B5.
2. **(baixa) O log do RustFS enche e cega.** A rota pública faz chegar ao RustFS pedidos com assinatura inventada (o
   nginx só exige `X-Amz-Signature` não vazio); cada recusa grava ~1 KB em `/logs/rustfs.log`, um tmpfs de 16 MB sem
   rotação: em menos de um minuto o log para de gravar até o reinício, e os 16 MB contam na memória do container. O
   README manda olhar o `docker logs genesis-armazenamento`, onde esse log não aparece.

**O que fazer.**
1. **Chaves separadas.** A API e a tarefa passam a usar um usuário próprio do RustFS, sem poder sobre `backups/` nem
   sobre o bucket: só `GetObject`/`PutObject`/`DeleteObject` (e o `ListBucket` só se a API de fato listar; confira no
   código) nos objetos de `genesis-arquivos` fora de `backups/`; negados `backups/*`, `DeleteObjectVersion`,
   `PutBucketVersioning`, `PutBucketLifecycle(Configuration)`, `PutBucketPolicy` e afins. A chave raiz fica só no
   `genesis-armazenamento.env` (RustFS) e no backup (que grava `backups/`, faz a retenção e o `garantir-bucket`); o
   backup não está na rede `proxy`. Confira na prática o que o RustFS 1.0.4 oferece (a API de administração compatível
   com a do MinIO: usuário, política e vínculo, assinada com SigV4 pelo `curl --aws-sigv4` que o `genesis-backup.sh`
   já usa) e ensaie com a imagem real que a política nega o que deve negar e deixa o que a API precisa (upload da
   importação, download pela URL assinada pelo nginx do ERP, as exportações da tarefa, apagar o arquivo de uma tarefa).
   Criação idempotente (o `garantir-bucket`, ou um subcomando novo do backup chamado no passo 1/4 do `implantar` e no
   `migrar-banco`), segredo da API gerado pelo `instalar.sh` sem nunca sair na tela; o compose dá ao backup a chave
   raiz e à API e à tarefa a chave do usuário (sem mudar o nome das variáveis que a API lê). Cuide da VPS que já fez a
   migração com a chave raiz no `genesis-servicos.env` (hoje nenhuma, mas o `instalar.sh`/`implantar` têm de migrar
   esse arquivo sozinhos, sem trocar a senha do banco), da instalação nova, da retomada do `migrar-banco` e da VPS
   refeita (o cofre e o "A VPS perdida" do README, que hoje recria o `genesis-armazenamento.env` a partir das
   `ARMAZENAMENTO_CHAVE_*`: deixa de valer). Se o RustFS 1.0.4 não tiver como separar, a segunda opção é o object lock
   em modo compliance em `backups/` (que nem a raiz apaga antes do prazo); se nenhuma das duas existir, pare e
   registre como pergunta ao dono, com o risco aceito explícito no README até o BV-B5.
2. **Log do RustFS.** Mandar o log para o stdout (onde vale a rotação json-file do compose) ou limitar o total abaixo
   do tmpfs pelas variáveis `RUSTFS_OBS_LOG_*` conferidas na imagem 1.0.4; opcional um `limit_req` por IP na rota
   `/genesis-arquivos/` do nginx do ERP (sem atrapalhar o download normal nem o Range). Corrigir o README e o comentário
   do `arquivos.conf` que mandam olhar o `docker logs genesis-armazenamento`.
3. Testes: os dublês (`testar-instalar.sh`, `testar-migrar-banco.sh`, `testar-genesis-backup.sh`,
   `testar-implantar-logs.sh`) e o `testar-local.sh` (instalação nova e ensaio da migração) conferindo que a API não
   apaga nem lê `backups/`, não muda o versionamento e que o download, o upload e a exportação continuam; o teto de
   memória continua 3136 MiB. README (Banco e arquivos na VPS, Backup, cofre, A VPS perdida, Decisões técnicas › BV-B8),
   plano, andamento.

**Pronto quando** a chave que a API recebe não apaga, não lê e não altera `backups/` nem as configurações do bucket
(ensaiado com o RustFS real), o log do RustFS não cega com pedidos forjados, e todos os testes de `infra/producao`, o
`testar-local.sh` e os checks do CLAUDE.md passam.

**Estado:** feito e verificado em 23/12/2026, aguardando o commit. **Opção 1** (usuário com política): ensaiada com o
RustFS 1.0.4 real (a API de administração em `/rustfs/admin/v3`, assinada com SigV4, corpo em JSON simples), então o
object lock não foi preciso. O `genesis-backup garantir-bucket` (com a chave raiz, que o backup recebe pelo
`genesis-armazenamento.env` no `env_file` dele; o script troca as `ARMAZENAMENTO_CHAVE_*` pelas `RUSTFS_*` no começo,
`usar_chave_raiz`) grava a política `genesis-api` (`Get`/`Put`/`DeleteObject` e `AbortMultipartUpload` em `emp/*`, o
`GetObject` só do `backups/estado.json` para o `/api/saude/detalhada`; `Deny` em `backups/*` e nas configurações do
bucket; sem `ListBucket`, que a API não usa), cria o usuário `genesis-api` com o segredo do `genesis-servicos.env`
(fora da linha de comando e do log), vincula e confere com a chave da API (404 em `emp/`, 403 em `backups/` e no
`?versioning`; senão a implantação para antes de migrar). O `instalar.sh` e o `migrar-banco` geram a chave da API
(`genesis-api` + `openssl rand -hex 32`); um `genesis-servicos.env` com a chave raiz (instalação ou migração de antes,
inclusive a retomada) tem só as duas linhas trocadas pelo `instalar.sh` e pelo passo 1/4 (também o passo 3 do
`migrar-banco`), sem mexer no `DATABASE_URL`. O log do RustFS vai para o stdout (`RUSTFS_OBS_LOG_DIRECTORY` vazio,
girado pelo json-file 10m × 5) e o tmpfs `/logs` saiu; sem `limit_req` (atrás do Traefik sem `real_ip`, seria um
limite global). README: Banco e arquivos na VPS (as chaves), Backup, o cofre, a cópia fora da VPS (`usar_chave_raiz`),
"A VPS perdida" (sem recriar o `genesis-armazenamento.env` das `ARMAZENAMENTO_CHAVE_*`), o Teste local e "Decisões
técnicas (banco na VPS) › BV-B8"; o comentário do `arquivos.conf`. Testes: os quatro com dublês e o `testar-local.sh`
(a chave da API na instalação nova e depois da migração; o log no stdout). Nenhuma mudança na API, no ERP (só o
comentário do nginx), no PDV ou no teto de 3136 MiB.

## Riscos

| Risco | Como o plano trata |
|---|---|
| O vigia implanta o merge antes da migração e cria um banco vazio | A trava do BV-B2 (sem `genesis-servicos.env` ou sem `genesis_control`, recusa) |
| A rotina para no meio | Rodar de novo continua (o `genesis-servicos.env` marcado, bancos já restaurados pulados; o BV-B1 só dá o nome final ao banco restaurado por inteiro, e o temporário `<banco>__rest` de uma restauração interrompida é apagado por ela mesma: na falha e no INT/TERM/HUP na hora, num processo morto à força na próxima chamada) |
| A senha do `genesis` diferente da cifrada no controle | O `genesis-servicos.env` copia a URL como está escrita e a role nasce dela |
| Memória da VPS (8 GB, pico de 6,8 GB na última semana) | Limites por container (BV-Q4), swap recomendado, o PostgreSQL pequeno (o banco tem poucos MB) |
| Um `down -v` ou um `voltar` antigo leva o banco | Volumes externos e a recusa do `voltar` para a versão do Cloud SQL |
| Tudo numa VPS só | O PR seguinte (cópia fora, BV-Q2); até lá, o roteiro manda baixar uma cópia de vez em quando |
| A rota pública do RustFS | Pelo nginx do ERP: só GET/HEAD, só um objeto do bucket, só com assinatura e os parâmetros de download; o RustFS fora da rede `proxy` (numa rede só com o ERP) e recusa sem chave; sem console |

## Decisões e documentos que este plano atualiza

D13 (a infra de produção), D70 (sem Actions: o roteiro é manual na VPS), D119 (o vigia: a recusa proposital do primeiro
merge), D161..D165 (novas), D180..D274 (BV-B5). `infra/producao/README.md`, `apps/api/README.md` (253), `docs/andamento.md`,
`docs/roadmap.md`, `docs/planos/decisoes-do-dono.md`, `CLAUDE.md`.
