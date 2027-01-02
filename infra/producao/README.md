# Produção: VPS da Hostinger, com o banco e os arquivos na própria VPS (Implantação do piloto, I1, I1b e banco-na-vps)

O Genesis do piloto roda na VPS KVM 2 da Hostinger (Campinas, Ubuntu 24.04), ao lado do projeto `icebeer` (n8n,
Evolution, painel...), atrás do **Traefik v3 que já existe lá**. Desde o banco-na-vps (D161, 23/12/2026), o banco é
um **PostgreSQL 18 num container só do Genesis** (`genesis-postgres`) e os arquivos (fotos, XMLs, exportações e os
backups) ficam num **RustFS**, um armazenamento S3 também num container próprio (`genesis-armazenamento`), os dois na
rede interna do Genesis, sem porta aberta, com os dados em volumes Docker que nenhum comando de implantação apaga
([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)). Até então o banco era o Google Cloud SQL, que foi suspenso por
volta de 03/12/2026 (o fim do teste grátis): a saída de lá é a [Migração do Cloud SQL para a
VPS](#migração-do-cloud-sql-para-a-vps), feita uma vez. Sem cota do GitHub Actions (D70), cada commit da `main` é
implantado pelo **vigia da VPS** ([Vigia da implantação](#vigia-da-implantação-d70-op-b4-e-op-b7)), que monta as
imagens na própria VPS ([Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)). Um container de backup
faz o `pg_dump` diário de todos os bancos para o armazenamento da VPS ([Backup](#backup-i1b)) e a API tem um painel
para o monitoramento, protegido por token ([Monitoramento](#monitoramento-hermes-i1b)). A página de download oferece
o instalador do PDV do último GitHub Release em dois endereços, `download.<domínio>` e, desde a D281 (25/12/2026),
`downloadgenesis.<domínio>`, o que se passa às lojas ([Página de download do PDV](#página-de-download-do-pdv)).

```
Internet ──443──▶ Traefik v3 (rede "proxy")
                   ├─ erp.grupoicebeer.com.br/api/*, /saude ─▶ genesis-api :3000 ┐ rede genesis-interna (sem porta no host)
                   ├─ api.grupoicebeer.com.br ──────────────▶ genesis-api :3000  ├─▶ genesis-postgres :5432
                   │                                                             │     (volume genesis-postgres-dados)
                   │                                                             └─▶ genesis-armazenamento :9000
                   │                                                                   (volume genesis-objetos)     ▲
                   ├─ erp.grupoicebeer.com.br (resto) ───────▶ genesis-web :8080 ───────────────────────────────────┘
                   ├─ download.grupoicebeer.com.br ─────────▶ genesis-web :8080   /genesis-arquivos/: só o GET/HEAD
                   └─ downloadgenesis.grupoicebeer.com.br ──▶ genesis-web :8080     assinado de um objeto, pela rede
                      (a mesma página de download, D281)                            genesis-web-arquivos (BV-B4)
genesis-backup (04:30): pg_dump do genesis-postgres ──▶ genesis-armazenamento, bucket genesis-arquivos/backups/AAAA-MM-DD/
```

| Container | Imagem | Memória (teto) | Observação |
|---|---|---|---|
| `genesis-api` | `genesis-api:<versão>` (apps/api/Dockerfile) | 1984 MB (heap do Node 1,5 GB) | Usuário `node`, sistema de arquivos só leitura, healthcheck em `/saude` |
| `genesis-web` | `genesis-web:<versão>` (apps/erp-web/Dockerfile) | 128 MB | nginx sem root (uid 101), ERP estático e a página de download (o instalador do PDV vem de uma pasta do host, só leitura); leva ao `genesis-armazenamento` só o download por URL assinada (`/genesis-arquivos/`, BV-B4). Redes `proxy` e `genesis-web-arquivos`, fora da interna (não alcança o banco) |
| `genesis-postgres` | `postgres:18.7-alpine3.25` | 512 MB | Banco na VPS (banco-na-vps BV-B2, D161): usuário `postgres` (70), sistema de arquivos só leitura, sem capacidades, só na rede interna, dados no volume externo `genesis-postgres-dados`; healthcheck `pg_isready` ([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)) |
| `genesis-armazenamento` | `rustfs/rustfs:1.0.4` | 256 MB | Arquivos na VPS (S3 do RustFS, D162): usuário `rustfs` (10001), só leitura, sem capacidades, console desligado, dados no volume externo `genesis-objetos`, bucket `genesis-arquivos`; healthcheck `/health/live`; fora da rede `proxy` e sem labels do Traefik: o navegador só chega nele pelo nginx do `genesis-web` (`erp.<domínio>/genesis-arquivos/…`, só o GET/HEAD assinado de um objeto), pela rede `genesis-web-arquivos`, só dos dois (BV-B4) |
| `genesis-backup` | `genesis-backup:<versão>` (backup/Dockerfile) | 64 MB | Usuário `postgres` (70), clientes do PostgreSQL 18; `pg_dump` diário às 04:30 para o bucket |
| `genesis-tarefa` | a mesma da API | 192 MB (heap do Node 128 MB), só enquanto roda | Migrações na implantação e comandos (`admin-criar`, `empresa-criar`...); sem o healthcheck da imagem |

Soma dos limites: **3136 MiB** (decisão do dono, 03/11/2026: limite somado dos containers; e BV-Q4 → D165, 23/12/2026,
com o banco e os arquivos na VPS), contando a tarefa — ela roda com a API no ar (na implantação, a versão anterior
continua no ar durante as migrações): 1984 + 128 + 512 + 256 + 64 + 192 = 3136 MiB (o CI e a verificação local
conferem). Até o banco na VPS eram **2,5 GB** (2560 MiB), com o proxy do Cloud SQL (192 MB), que saiu; o banco ganhou
512 MB e os arquivos 256 MB. No I1 o proxy tinha 256 MB; no I1b ele cedeu 64 MB ao backup ([Decisões técnicas
(I1b)](#decisões-técnicas-i1b)). A API tinha 2 GB; no OP-B5 ela cedeu 64 MB à tarefa, que passava dos 128 MB ao migrar 4
empresas ([Decisões técnicas (memória da tarefa, OP-B5)](#decisões-técnicas-memória-da-tarefa-op-b5-24112026)). Sem swap
além do limite: se um container estourar, ele reinicia (`restart: unless-stopped`; a tarefa só falha) em vez de deixar a
VPS lenta. O swap da VPS (D165 pede ao menos 2 GB; a de produção já tem 8 GB) é a folga do sistema, não dos containers.
Nenhuma porta é publicada no host e nada do projeto `icebeer` é tocado; o Genesis só entra na rede `proxy` e se anuncia
ao Traefik por labels.

## Arquivos desta pasta

| Arquivo | Para quê |
|---|---|
| `docker-compose.yml` | Projeto Compose `genesis` (os seis serviços acima, labels do Traefik, limites, logs com rotação, os volumes externos dos dados) |
| `compose.env.exemplo` | Modelo do `/opt/genesis/.env`: domínios (com o segundo endereço da página de download, `DOWNLOAD_DOMINIO_ALTERNATIVO`, opcional: D281), rede do Traefik, pasta dos segredos, horário do backup, versão em produção |
| `genesis.env.exemplo` | Modelo do `/opt/genesis/genesis.env`: configuração **não secreta** da API (AMBIENTE, TRUST_PROXY, CORS...) |
| `instalar.sh` | Preparação da VPS, idempotente: confere pré-requisitos, cria os volumes dos dados, gera os segredos (aplicação, banco e arquivos), acerta permissões |
| `implantar.sh` | `implantar <versão>`, `voltar`, `estado`, `tarefa <comando>`, `backup <...>`, `copia-externa <...>`, `token-monitor`, `pdv <atual\|publicar\|retirar>`, `logs [guardar]` |
| `implantar-sem-actions.sh` | Implantação pela própria VPS, sem o GitHub Actions (D70): baixa o commit da `main`, monta as imagens na VPS e roda o `instalar.sh` e o `implantar.sh` ([Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)) |
| `vigia/` | Vigia da implantação (D70, OP-B4 e OP-B7): `vigia-implantacao.sh` (uma rodada: a tag de pedido do dono, a ponta nova da `main` fora da janela ou o release novo do PDV → `implantar-sem-actions.sh`), `genesis-vigia.service` + `genesis-vigia.timer` (a cada 2 minutos) e `instalar-vigia.sh` (instalar, `--estado`, `--desligar` e o `--autoatualizar` que o vigia roda depois de cada `ok`, OP-B9; uma cópia dele fica em `/opt/genesis/vigia`) ([Vigia da implantação](#vigia-da-implantação-d70-op-b4-e-op-b7)) |
| `backup/` | Imagem do `genesis-backup` (`Dockerfile`), o script `genesis-backup.sh` (agendar, agora, estado, listar, restaurar, copia-externa) e os testes de unidade dele (`testar-genesis-backup.sh`, sem Docker; rodam no CI); e o `preparar-b2.ps1`, que o dono roda uma vez no computador dele para criar o bucket e a chave limitada no Backblaze ([Cópia fora da VPS](#cópia-fora-da-vps)), com o teste dele (`testar-preparar-b2.sh`) |
| `teste/` | Teste local da stack (`testar-local.sh`: a instalação nova com o compose de produção e um Traefik local, `docker-compose.teste.yml`, e o ensaio da migração do Cloud SQL com a versão daquele tempo, `docker-compose.teste-cloudsql.yml`; com `--sem-actions`, também o ensaio do `implantar-sem-actions.sh`) e os testes de unidade dos logs guardados pelo `implantar.sh` (`testar-implantar-logs.sh`), do `implantar.sh pdv minima` (`testar-implantar-pdv-minima.sh`, F3-B52c), do `genesis-servicos.env` do `instalar.sh` (`testar-instalar.sh`), do `implantar.sh migrar-banco` (`testar-migrar-banco.sh`), do `implantar-sem-actions.sh` (`testar-implantar-sem-actions.sh`) e do vigia da implantação (`testar-vigia-implantacao.sh`), sem Docker; e o dos domínios da página de download (`testar-dominios-download.sh`: os dois routers no compose, com e sem a variável nova, e os nomes que o nginx da imagem do ERP atende como download; OP-B10), com o Docker; rodam no CI e no `scripts/verificar-local.sh` |

Na VPS fica assim (o `instalar.sh`, o `implantar.sh` e o vigia criam tudo; os dois arquivos do Google são do tempo do
Cloud SQL e ficam só como registro):

```
/opt/genesis/
  .env                     # interpolação do Compose (compose.env.exemplo)
  genesis.env              # configuração não secreta da API (genesis.env.exemplo)
  docker-compose.yml  ->   releases/<versão atual>/docker-compose.yml
  implantar.sh        ->   releases/<versão atual>/implantar.sh
  releases/<versão>/       # arquivos desta pasta, um por versão (guarda as 5 últimas)
  fonte/                   # root 700: clone do repositório público, só do implantar-sem-actions.sh (D70)
  vigia/                   # root 700: o vigia da implantação (OP-B4 e OP-B7): vigia-implantacao.sh, a cópia do
                           # implantar-sem-actions.sh, repo.git (clone parcial da main), vistos, main-tratados,
                           # pdv-tratados, janela (600), vigia.log e ultima-implantacao.log
  versoes/atual, anterior, historico
  versoes/migracao-banco   # o registro do fim da migração do Cloud SQL (gravado pelo implantar.sh migrar-banco ao
                           # terminar; não apague): sem ele e com o genesis-servicos.env ainda marcado (a migração
                           # pela metade), toda implantação recusa
  .migrar-banco/           # dono 70, 700: a pasta de preparo das cópias do migrar-banco (some no fim)
  .origem-copia.*          # 600: as ORIGEM_* e a saída da cópia dos arquivos do migrar-banco (somem no fim)
  .saida-copia.*
  logs/                    # root 700: api-<AAAAMMDDTHHMMSSZ>-<versão>.log (600), o log da API guardado antes de
                           # cada troca do container: o trecho em volta do último reinício pelo Docker (se houve)
                           # e as últimas 5.000 linhas (20 arquivos no máximo, até 30 dias)
  download/                # root 755 (instalar.sh)
    pdv/                     # instalador do PDV da página de download, root:101 750, arquivos 640; montada só
                             # leitura no genesis-web (/srv/download/pdv): atual.json, GenesisPDV-Setup-X.Y.Z.exe
                             # e o .sha256 (o atual e o anterior)
    implantacao/             # root:101 750: estado.json do vigia (640), montada só leitura no genesis-web
                             # (/srv/download/implantacao): a única saída pública da VPS (D70)
    .recebendo.*/            # temporários do `implantar.sh pdv publicar` (root 700; somem no fim)
  segredos/                # root, 700; todos os arquivos 600 (instalar.sh)
    genesis-servicos.env     # DATABASE_URL e ARMAZENAMENTO_* (o banco e os arquivos na VPS): a API, a tarefa e o
                             # backup (instalar.sh numa instalação nova; implantar.sh migrar-banco na saída do
                             # Cloud SQL: a marca na primeira linha e o dia das cópias na segunda enquanto ela não
                             # termina; no fim, a primeira linha diz "concluída em")
    genesis-postgres.env     # POSTGRES_PASSWORD, o superusuário do genesis-postgres (instalar.sh)
    genesis-armazenamento.env  # RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY, a chave raiz do genesis-armazenamento:
                             # só ele e o genesis-backup a recebem (instalar.sh; a API tem a chave própria, BV-B8)
    genesis-app.env          # JWT_SEGREDO, JWT_SEGREDO_PLATAFORMA, CHAVE_MESTRA (instalar.sh) e o
                             # MONITOR_TOKEN_SHA256 (implantar.sh token-monitor)
    genesis-copia-externa.env  # opcional: COPIA_EXTERNA_*, a chave limitada do Backblaze e a chave PÚBLICA das
                             # cópias; só o genesis-backup a recebe (implantar.sh copia-externa configurar, BV-B5)
    genesis-google.env       # do tempo do Cloud SQL (gerado no Cloud Shell): fica como registro e como origem da
    gcp-conta-servico.json   # cópia dos arquivos do bucket do Google; nenhum container os lê mais
```

E três volumes Docker: `genesis-backup-trabalho`, onde o backup escreve cada dump antes de enviar (apagado depois do
envio), e os **externos** `genesis-postgres-dados` (o banco) e `genesis-objetos` (os arquivos e os backups, no bucket
`genesis-arquivos`), criados pelo `instalar.sh` ([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)).

---

## Passo a passo do dono

### Passo 1. Segredos e volumes na VPS (o `instalar.sh`, sem Cloud Shell)

Nada para colar: o `instalar.sh` de cada versão (o vigia roda o da versão nova antes de cada implantação; à mão,
`bash /opt/genesis/releases/<versão>/instalar.sh`) prepara tudo na própria VPS e pode rodar quantas vezes quiser. Ele
gera só o que falta e **nunca troca um segredo que já existe** (uma senha trocada deixaria a API sem os dados):

- `genesis-app.env` (JWT e `CHAVE_MESTRA`, a chave que cifra no banco as senhas das roles das empresas);
- `genesis-postgres.env` (a senha do superusuário do `genesis-postgres`) e `genesis-armazenamento.env` (as chaves do
  `genesis-armazenamento`);
- os volumes externos `genesis-postgres-dados` (o banco) e `genesis-objetos` (os arquivos e os backups);
- o `genesis-servicos.env` (o endereço e a senha do banco para a API, a tarefa e o backup, e as chaves do
  armazenamento) **só numa instalação nova**. Nesta VPS, que vem do Cloud SQL, quem o gera é a [Migração do Cloud SQL
  para a VPS](#migração-do-cloud-sql-para-a-vps), com a mesma senha de antes; até lá o `instalar.sh` só avisa
  `migração do banco pendente`.

Para conferir (não mostra nenhum segredo), no terminal da VPS:

```bash
ls -l /opt/genesis/segredos
grep -o '^[A-Z_]*=' /opt/genesis/segredos/genesis-servicos.env
docker volume ls --filter label=br.com.grupoicebeer.genesis.dados
```

O certo é ver `genesis-app.env`, `genesis-postgres.env`, `genesis-armazenamento.env` e `genesis-servicos.env`, todos
`-rw------- root root` (nesta VPS também o `genesis-google.env` do tempo do Cloud SQL, que nenhum container lê mais e
fica só como registro). O `gcp-conta-servico.json` dessa época aparece como `-rw-r----- root 65532`, a permissão que o
`instalar.sh` antigo dava para o `genesis-cloudsql-proxy` ler a chave: é o esperado (o `instalar.sh` de agora só acerta
os `*.env`, e nenhum container lê mais esse arquivo), não precisa mexer. As 8 chaves `DATABASE_URL=`, `ARMAZENAMENTO_ENDPOINT=`,
`ARMAZENAMENTO_REGIAO=`, `ARMAZENAMENTO_BUCKET=`, `ARMAZENAMENTO_CHAVE_ACESSO=`, `ARMAZENAMENTO_CHAVE_SECRETA=`,
`ARMAZENAMENTO_CAMINHO=` e `ARMAZENAMENTO_ENDPOINT_PUBLICO=`; e os dois volumes, `genesis-objetos` e
`genesis-postgres-dados`. Antes da migração, o `grep` responde `No such file or directory` (o arquivo ainda não
existe): é o esperado.

**Guarde no cofre de senhas, fora da VPS,** o `genesis-app.env`, o `genesis-servicos.env` e o
`genesis-armazenamento.env` (sem a `CHAVE_MESTRA` e a senha do `DATABASE_URL`, um backup não volta a funcionar numa VPS
nova; sem a chave raiz do `genesis-armazenamento.env`, ninguém administra o RustFS que já tem os arquivos): `cat` de
cada um no seu terminal e copie para o cofre; nunca cole em chat nem e-mail. Desde o BV-B8 as
`ARMAZENAMENTO_CHAVE_*` do `genesis-servicos.env` são a chave própria da API (`genesis-api`), diferente da raiz; numa
VPS de antes dele, a primeira implantação troca essas duas linhas (e avisa): guarde de novo a cópia do
`genesis-servicos.env` no cofre depois dela. **Nunca** troque à mão a senha do `DATABASE_URL` nem apague um desses arquivos:
o `instalar.sh` recusa gerar outro `genesis-servicos.env` com o banco já com dados, e o arquivo certo volta do cofre
([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)).

> **Histórico (Cloud SQL, 03/11 a 03/12/2026).** Até o banco na VPS, o `configurar-genesis.sh` rodado no Cloud Shell
> do Google criava a instância do Cloud SQL, a conta de serviço, o bucket e o usuário `genesis`, e imprimia um bloco
> que gravava o `genesis-google.env` e o `gcp-conta-servico.json` na VPS (o `genesis-cloudsql-proxy` lia a chave). A
> instância de teste grátis recusou os backups automáticos e foi suspensa por volta de 03/12/2026 (D161). Os dois
> arquivos continuam na VPS: o `genesis-google.env` é de onde a migração tira a senha do `genesis` e o acesso ao bucket
> do Google para copiar os arquivos. Nada mais no Google é usado; a instância e o bucket ficam como estão.

### Passo 2. Chave SSH de implantação (na VPS)

O GitHub Actions entra na VPS com uma chave **só dele**. No terminal da VPS (como root), cole:

```bash
ssh-keygen -t ed25519 -N '' -C genesis-github-actions -f /root/genesis_deploy
mkdir -p /root/.ssh && chmod 700 /root/.ssh
echo "no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-pty $(cat /root/genesis_deploy.pub)" >> /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
echo '----- VPS_CHAVE_SSH (copie as linhas BEGIN..END, inclusive) -----'
cat /root/genesis_deploy
echo '----- VPS_KNOWN_HOSTS (copie as linhas abaixo) -----'
IP_DA_VPS=203.0.113.10   # troque pelo IP da VPS (o mesmo do secret VPS_HOST; está no painel da Hostinger)
for f in /etc/ssh/ssh_host_*_key.pub; do echo "$IP_DA_VPS $(cut -d' ' -f1,2 "$f")"; done
```

Copie a chave privada para o secret `VPS_CHAVE_SSH` e as linhas de host para `VPS_KNOWN_HOSTS` (Passo 3). As linhas
ficam no formato `IP tipo chave` mesmo se o SSH estiver em outra porta (`VPS_PORTA`): o workflow procura a chave de
host pelo IP puro (`HostKeyAlias`), sem o `[IP]:porta`. **Depois de gravar os secrets**, apague a chave privada da
VPS:

```bash
rm -f /root/genesis_deploy /root/genesis_deploy.pub
```

A chave entra como root porque os segredos são do root e o Docker já equivale a root; ela não abre terminal
interativo nem túnel (`no-pty`, `no-port-forwarding`). Para revogar: apagar a linha `genesis-github-actions` de
`/root/.ssh/authorized_keys`.

#### Proteger o SSH da VPS

A VPS é achada pelo DNS dos domínios públicos, e robôs tentam entrar por senha o tempo todo; com o código público,
convém fechar a porta. Uma vez, no terminal da VPS como administrador, deixe o SSH aceitar só chave (a do GitHub
Actions e a sua):

1. **Confira antes que você entra por chave** (`ssh <usuario>@<IP_DA_VPS>` do seu computador entra sem pedir a senha
   da VPS). Se ainda pedir, cadastre a sua chave primeiro; senão você fica trancado do lado de fora. Deixe esse
   terminal aberto até o fim, para desfazer se algo der errado.
2. **Só chave, sem senha** (o root continua entrando, mas só com chave, como o deploy faz):

   ```bash
   printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' \
     > /etc/ssh/sshd_config.d/10-genesis.conf
   sshd -t && systemctl reload ssh
   ```

   O `sshd -t` confere o arquivo antes de recarregar (sem saída = certo). Num **segundo** terminal, entre de novo por
   chave para confirmar; só então feche o primeiro.
3. **Firewall da Hostinger** (hPanel › VPS › Segurança › Firewall): uma regra *aceitar* TCP para as portas **22**
   (ou a do `VPS_PORTA`), **80** e **443**, e *descartar* o resto; ative o firewall na VPS. Antes, veja com
   `ss -tlnp` se algum serviço do projeto `icebeer` escuta em outra porta aberta para fora: se escutar, libere-a
   também ou ele para.
4. **fail2ban** (bloqueia por um tempo o IP que erra a entrada várias vezes; no Ubuntu já vem com a regra do SSH):

   ```bash
   apt-get update && apt-get install -y fail2ban && systemctl enable --now fail2ban
   fail2ban-client status sshd
   ```

   O último comando mostra a regra `sshd` ativa e quantos IPs estão bloqueados.

### Passo 3. GitHub: environment `producao` e secrets

No repositório: **Settings › Environments › New environment** → `producao`.

- **Deployment branches and tags**: *Selected branches* → `main` (o workflow só recebe os secrets disparado na
  main). Essa regra olha só o branch do disparo; o commit em si é conferido pelo workflow: ele só implanta commit que
  está no histórico da `main`, mesmo informado à mão no campo **“Commit a implantar”** (um commit de branch não
  mergeado ou de PR é recusado antes do build).
- **Required reviewers** (opcional): marque você mesmo para cada implantação esperar sua aprovação.
- **Environment secrets** (ficam só para este environment):

| Secret | Valor |
|---|---|
| `VPS_HOST` | `<IP_DA_VPS>` |
| `VPS_USUARIO` | `<usuario>`: o administrador da VPS em cujo `authorized_keys` a chave do Passo 2 entrou (o Passo 2 usa o do root, ver o fim dele) |
| `VPS_CHAVE_SSH` | a chave privada do Passo 2 (de `-----BEGIN OPENSSH PRIVATE KEY-----` até `-----END ...-----`) |
| `VPS_KNOWN_HOSTS` | as linhas `<IP_DA_VPS> ssh-ed25519 ...` do Passo 2 (o mesmo formato com qualquer porta) |
| `VPS_PORTA` | opcional; só se o SSH não for na 22 |

- **Environment variables** (opcionais):

| Variável | Valor | Efeito |
|---|---|---|
| `GENESIS_API_URL` / `GENESIS_ERP_URL` | padrão `https://api.grupoicebeer.com.br` / `https://erp.grupoicebeer.com.br` | URLs da conferência pública no fim |
| `GENESIS_DOWNLOAD_URL` | padrão `https://download.grupoicebeer.com.br` | URL da página de download na conferência pública |

- **Variável do repositório** (opcional; em **Settings › Secrets and variables › Actions › Variables › Repository
  variables**, **não** no environment):

| Variável | Valor | Efeito |
|---|---|---|
| `IMPLANTACAO_AUTOMATICA` | `true` | Implanta sozinho depois de cada CI verde de push na `main` (sem ela, só manual) |

  Ela precisa ser do repositório porque o workflow decide se o job roda antes de entrar no environment, e nesse
  momento só enxerga as variáveis do repositório e da organização: criada no environment `producao`, a implantação
  automática nunca dispararia (o job aparece como *skipped*, sem erro).

Com o GitHub CLI, o mesmo (no seu computador, na pasta do repositório; cole o valor quando pedir). As duas primeiras
linhas criam o environment já com a regra "só `main`" (sem corpo, o `PUT` cria o environment aberto a qualquer
branch, e um `workflow_dispatch` de outro branch receberia a `VPS_CHAVE_SSH`):

```bash
gh api -X PUT repos/{owner}/{repo}/environments/producao --input - <<<'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}'
gh api -X POST repos/{owner}/{repo}/environments/producao/deployment-branch-policies -f name=main -f type=branch
gh api repos/{owner}/{repo}/environments/producao/deployment-branch-policies --jq '.branch_policies[].name'   # confira: só main
gh secret set VPS_HOST --env producao              # cole o IP da VPS e tecle Ctrl+D
gh secret set VPS_USUARIO --env producao           # cole o usuário administrador da VPS e tecle Ctrl+D
gh secret set VPS_CHAVE_SSH --env producao          # cole a chave privada e tecle Ctrl+D
gh secret set VPS_KNOWN_HOSTS --env producao        # cole as linhas de host e tecle Ctrl+D
gh variable set IMPLANTACAO_AUTOMATICA --body true   # opcional; do repositório, sem --env
```

Nada novo no GitHub para o I1b nem para o banco na VPS: o backup e o painel do monitoramento não usam secret do
GitHub (o backup usa o `genesis-servicos.env` da VPS; o token do monitoramento é gerado na própria VPS, no Passo 8).

### Passo 4. DNS (já feito, 03/11/2026)

No painel do domínio `grupoicebeer.com.br`, registros **A** para o IP da VPS (TTL 300): os três primeiros criados em
03/11/2026; o `downloadgenesis` (D281, 25/12/2026: o segundo endereço da página de download, o que se passa às lojas)
criado no painel da Hostinger fora do repositório, pelo dono ou pela sessão do canal, sem mexer nos outros:

| Nome | Tipo | Valor |
|---|---|---|
| `erp` | A | `<IP_DA_VPS>` |
| `api` | A | `<IP_DA_VPS>` |
| `download` | A | `<IP_DA_VPS>` |
| `downloadgenesis` | A | `<IP_DA_VPS>` |

Para conferir: `getent hosts erp.grupoicebeer.com.br api.grupoicebeer.com.br download.grupoicebeer.com.br
downloadgenesis.grupoicebeer.com.br` (os quatro com `<IP_DA_VPS>`). O Traefik pede o certificado ao Let's Encrypt assim
que o router de cada domínio entra no ar (alguns segundos); o do `downloadgenesis` é pedido à parte (router próprio): com o
DNS dele ainda sem propagar, só ele falha (o Traefik tenta de novo depois), e o `download.` e a renovação dele não
mudam. Com o DNS no ar, deixe **“Conferir a API e o ERP pelos domínios públicos” marcado** (o padrão) em toda
implantação: é a conferência de ponta a ponta (DNS, certificado, Traefik e `/saude`). Desmarcar só faz sentido se o
DNS for refeito.

### Passo 5. Primeira implantação

> **Hoje (D70, sem cota do Actions):** quem implanta cada commit da `main` é o vigia da VPS, pelo
> `implantar-sem-actions.sh`, com as mesmas etapas abaixo montando as imagens na própria VPS
> ([Vigia da implantação](#vigia-da-implantação-d70-op-b4-e-op-b7)). Numa **instalação nova** (sem dado nenhum a
> restaurar), a primeira implantação recusa com `banco vazio` de propósito: rode-a uma vez à mão com
> `GENESIS_BANCO_NOVO=1 bash /opt/genesis/releases/<versão>/implantar.sh implantar <versão>`, que cria o
> `genesis_control` vazio ([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)). Nesta VPS (que vem do Cloud SQL), a
> primeira implantação com o banco na VPS é a [Migração do Cloud SQL para a VPS](#migração-do-cloud-sql-para-a-vps).

Depois do merge na `main`: **Actions › Implantação › Run workflow** (branch `main`, campo “Commit a implantar”
vazio, conferência pública marcada). O workflow:

1. builda as imagens `genesis-api:<commit>`, `genesis-web:<commit>` e `genesis-backup:<commit>` (cache do GitHub);
2. envia para a VPS com `docker save | ssh docker load` (sem registry e sem credencial de registry na VPS);
3. copia os arquivos desta pasta para `/opt/genesis/releases/<commit>`;
4. roda o `instalar.sh` (na primeira vez gera `genesis-app.env` e os arquivos `.env` e `genesis.env`; nas
   seguintes só confere);
5. roda o `implantar.sh implantar <commit>`: sobe o banco e os arquivos na VPS (`genesis-postgres` e
   `genesis-armazenamento`; até o banco na VPS, o proxy do Cloud SQL), migra o `genesis_control` e os bancos das
   empresas (canário primeiro) num container de tarefa e só então troca API, ERP e backup
   (`up --wait`, healthchecks). Se a nova versão não ficar saudável, volta sozinho para a anterior;
6. publica na página de download o instalador do último GitHub Release do PDV, se mudou
   ([Página de download do PDV](#página-de-download-do-pdv); sem release, só um aviso);
7. confere `https://api.../saude`, `https://erp.../saude`, o ERP pela internet, que
   `https://api.../api/saude/detalhada` sem token responde 401 e a página de download (com o `atual.json` da versão
   do PDV, quando há release).

Guarde uma cópia do `/opt/genesis/segredos/genesis-app.env` num cofre de senhas fora da VPS (sem a `CHAVE_MESTRA`,
o que foi cifrado no banco fica ilegível), ao lado do `genesis-servicos.env` e do `genesis-armazenamento.env` (os três
do Passo 1) e, quando ligar a [Cópia fora da VPS](#cópia-fora-da-vps), do `genesis-copia-externa.env`:

```bash
cat /opt/genesis/segredos/genesis-app.env   # copie para o cofre; não cole em chat nem e-mail
```

### Passo 6. Primeiro admin da plataforma e a empresa

Na VPS (a senha gerada e o segredo do 2FA aparecem **uma vez**, só no seu terminal):

```bash
/opt/genesis/implantar.sh tarefa admin-criar --email voce@grupoicebeer.com.br --nome 'Seu Nome'
```

Cadastre o 2FA no autenticador com o `otpauth://` impresso e entre em `https://erp.grupoicebeer.com.br/plataforma`.
A empresa pode ser criada pelo painel ou pela linha de comando (a senha provisória do `admin` da empresa aparece uma
vez; a troca é obrigatória no primeiro login):

```bash
/opt/genesis/implantar.sh tarefa empresa-criar --razao-social 'ICE BEER ...' --cnpj 00000000000000 --email-responsavel voce@grupoicebeer.com.br
```

### Passo 7. Primeiro backup e ensaio de restauração (I1b; antes de entrar dado real)

Depois da primeira implantação com o I1b, na VPS:

```bash
/opt/genesis/implantar.sh backup agora      # o mesmo backup das 04:30, agora (segundos, com bancos pequenos)
/opt/genesis/implantar.sh backup estado     # "último backup: ok em ..."
/opt/genesis/implantar.sh backup listar     # um dia por linha: AAAA-MM-DD  ok  N banco(s)  bytes  fim
```

`backup estado` responde "bucket indisponível: HTTP 403 ..." (e não "nenhum backup registrado") quando as chaves do
`genesis-servicos.env` não entram no `genesis-armazenamento` (o `instalar.sh` avisa quando elas não são as do
`genesis-armazenamento.env`). O bucket, o versionamento e as regras de ciclo de vida de `backups/` são da própria
implantação (o `garantir-bucket` do passo 1/4): nada para fazer à mão. (No tempo do Cloud SQL, o bucket era o do
Google, com a chave HMAC e as regras aplicadas no Cloud Shell.)

Ensaio de restauração **sem tocar nos bancos de produção** (restaura uma cópia do controle ao lado, confere e apaga):

```bash
D=$(docker exec genesis-backup date +%F)
/opt/genesis/implantar.sh backup restaurar $D genesis_control --como genesis_control_ensaio
/opt/genesis/implantar.sh backup psql genesis_control_ensaio -Atc 'select count(*) from empresas'
/opt/genesis/implantar.sh backup psql postgres -c 'drop database genesis_control_ensaio'
```

O número de empresas tem de ser o mesmo do painel. Repita uma vez por mês, com uma empresa
(`genesis_emp_<código> --como genesis_emp_<código>_ensaio`). O `backup psql <banco>` abre o `psql` no servidor do
banco pelo container do backup, com o usuário `genesis` (sem digitar senha).

### Passo 8. Token do monitoramento (Hermes)

No **terminal da VPS** (o token aparece uma vez, só ali; nunca rode isto pelo GitHub Actions):

```bash
/opt/genesis/implantar.sh token-monitor
```

Sem terminal (ex.: para colar noutra ferramenta), `token-monitor --arquivo /root/hermes-token.txt` grava o token num
arquivo **novo** com permissão 600; o comando recusa um caminho que já existe ou que é link simbólico (num arquivo
existente a permissão antiga ficaria) e, recusado, não troca o token. Apague o arquivo depois de usar.

Copie o token para a configuração do Hermes e teste de qualquer lugar:

```bash
curl -s -H "Authorization: Bearer COLE_O_TOKEN" https://api.grupoicebeer.com.br/api/saude/detalhada
```

Formato da resposta e regras sugeridas de alerta em [Monitoramento](#monitoramento-hermes-i1b).

---

## Implantar sem o GitHub Actions (D70)

Desde 24/11/2026 a cota do GitHub Actions acabou (decisão do dono **D70**) e o workflow **Implantação** não roda. Até
a cota voltar (ou até o dono decidir outra coisa: pergunta **D70-Q1**, a opção (A) é o padrão até a confirmação), a
implantação é **um comando colado no terminal da VPS**: o `implantar-sem-actions.sh` faz na própria VPS o que o
workflow fazia no GitHub, com as mesmas conferências, e roda os mesmos `instalar.sh` e `implantar.sh`. Nada muda no
`implantacao.yml`: quando a cota voltar, o workflow continua valendo.

**Antes:** o que vai para a produção é um commit da `main` (o PR já juntado, com a verificação local verde). Anote o
hash do commit (no GitHub, na lista de commits da `main`: os 7 primeiros caracteres bastam) ou deixe sem commit para
implantar o último da `main`. Prefira um horário **fora do movimento das lojas**: as imagens são montadas na própria
VPS, o que leva alguns minutos e usa a CPU e o disco dela (a versão em produção continua no ar durante a montagem).

**Passo a passo:**

1. Abra o terminal da VPS: **Hostinger › VPS › Terminal** (o navegador abre um terminal já como `root`).
2. Cole o comando, trocando `COMMIT` pelo hash anotado (ou apagando-o, para o último da `main`):

   ```bash
   curl -fsSL https://raw.githubusercontent.com/KhauanG/GenesisPDV-ERP/main/infra/producao/implantar-sem-actions.sh -o ~/implantar-sem-actions.sh && bash ~/implantar-sem-actions.sh --publicar-pdv COMMIT
   ```

   O primeiro trecho baixa o script da `main` do repositório público; o segundo roda. O `--publicar-pdv` faz o que o
   campo `publicar_pdv` do workflow fazia: atualiza a página de download com o último GitHub Release do PDV (tire-o
   para implantar sem mexer na página). Para só conferir, sem montar nem trocar nada, troque `--publicar-pdv` por
   `--simular`.
3. Espere o fim (de 5 a 15 minutos; a primeira vez demora mais, porque baixa o repositório e as imagens base). O
   script mostra cada etapa com `==>` e termina com o resumo. **Se puder, não feche a aba até o resumo**, mas, se
   ela fechar, a conexão cair ou o notebook dormir, a implantação **continua sozinha na VPS**: depois das
   conferências ela roda fora do terminal (o terminal só mostra o andamento; o Ctrl+C também só para de mostrar).
   Para ver de novo, abra o terminal da VPS e rode
   `bash ~/implantar-sem-actions.sh --acompanhar`: mostra a implantação em andamento até o fim ou, se ela já
   terminou, a saída inteira da última, com o resumo. A saída de cada implantação fica em
   `/opt/genesis/logs/implantar-sem-actions-<data>.log` (as 10 últimas). Resumo:

   ```
   ### Implantação sem o Actions: 1a2b3c4d5e6f (7 min 40 s)
   Versão: 1a2b3c4d5e6f no ar.
   Página de download: PDV 0.13.0 (já publicado).
   Estado da VPS (containers, memória, backup): bash /opt/genesis/implantar.sh estado
   Voltar para a versão anterior, se precisar: /opt/genesis/implantar.sh voltar
   Saída completa desta implantação: /opt/genesis/logs/implantar-sem-actions-20261124T220000Z-4242.log
   ```

4. Confira o ERP no navegador (`https://erp.grupoicebeer.com.br`). Se algo estiver errado depois de no ar, **volte
   para a versão anterior** com `/opt/genesis/implantar.sh voltar` (segundos; as migrações não são desfeitas, como
   sempre) e avise para a correção.

**O que o script faz, na ordem do workflow** (`bash ~/implantar-sem-actions.sh --ajuda` lista as opções):

| Etapa | O que faz |
|---|---|
| Conferências | Recusa se não for `root`, se o commit não tiver o formato do workflow (7 a 40 caracteres hexadecimais) ou se outra implantação estiver rodando (a trava do `implantar.sh` ou outra execução deste script); com menos de **5 GB livres** no disco do Docker ou do `/opt/genesis` (`GENESIS_ESPACO_MINIMO_GB`), faz antes a **limpeza de emergência** (OP-B12: as imagens antigas do Genesis, as imagens sem nome e o cache inteiro do build) e só recusa se continuar abaixo do mínimo |
| 1. Commit | Clona (na primeira vez) ou atualiza o repositório público em `/opt/genesis/fonte` (root, 700; sem token: o repositório é público) e confere que o commit está no histórico da `main` (commit de outro branch ou de PR é recusado) e, numa VPS com o banco na VPS, que o `docker-compose.yml` dele tem o `genesis-postgres` (o commit do tempo do Cloud SQL é recusado: [Banco e arquivos na VPS](#banco-e-arquivos-na-vps) › Travas) |
| 2. Versão | O commit em 12 caracteres, como no workflow: a tag das imagens e o nome da release |
| 3. Imagens | `genesis-api`, `genesis-web` e `genesis-backup` `:<versão>`, com os mesmos Dockerfiles do workflow, montadas na VPS (no lugar do `docker save \| ssh docker load`), com `nice`/`ionice` |
| 4. Arquivos | `docker-compose.yml`, `implantar.sh`, `instalar.sh` e os dois modelos do commit em `/opt/genesis/releases/<versão>` |
| 5. PDV (com `--publicar-pdv`) | Antes da troca: o instalador do GitHub Release `pdv-vX.Y.Z` publicado de versão mais alta e o `.sha256`, baixados e conferidos (sha256 errado ou `.sha256` fora do formato param aqui, com a produção intacta; GitHub fora do ar é só um aviso) |
| 6. Implantação | `instalar.sh` e `implantar.sh implantar <versão>`: o mesmo de sempre (proxy do banco, migrações, troca, saúde e a volta automática se a nova não ficar saudável) |
| 7. Página (com `--publicar-pdv`) | `implantar.sh pdv publicar` (ou `pdv retirar`, sem release publicado), como o workflow |
| Só o PDV (`--so-pdv`, OP-B7) | Sem commit: as conferências de sempre, a versão no ar (com a release e a imagem do backup dela) e as etapas 5 e 7 com as regras do `--publicar-pdv`, sem montar imagem nem trocar a versão; sem release publicado, a página fica como está; pede só o espaço do instalador (1 GB, `GENESIS_ESPACO_MINIMO_PDV_GB`, com a mesma limpeza de emergência abaixo dele), não o do build; o GitHub fora do ar, o release incompleto e, com `--tag=pdv-vX.Y.Z` (o vigia passa a tag que viu), o release dessa tag ainda não publicado saem com 69, o arquivo inválido com 65 e as outras falhas com 1 (o vigia usa) |
| 8. URLs públicas | A API, o ERP, o painel do monitoramento (401 sem token) e a página de download pelos domínios do `/opt/genesis/.env` (`--sem-conferir-url` pula) |
| Limpeza | Imagens do Genesis além das 3 mais recentes de cada (nunca a atual nem a anterior, as do `voltar`) e o cache do build com mais de uma semana |

**Pouco disco (OP-B12):** se o espaço livre estiver abaixo do mínimo, o script não recusa logo: com as duas travas
(nenhum build nem implantação em andamento), faz uma vez a **limpeza de emergência** — a limpeza de sempre, mais as
imagens sem nome (sobras de build) e o cache inteiro do build (a próxima montagem fica mais lenta, não falha) —,
mede o disco de novo e segue se bastou. Nunca mexe em volume, container, banco, backup nem nos arquivos do RustFS. A
saída (e o `ultima-implantacao.log` do vigia, que o `instalar-vigia.sh --estado` aponta) diz o espaço antes e
depois e quanto foi liberado. Se ainda faltar, recusa com `ERRO: só N GB livres em ... mesmo depois da limpeza de
emergência`, e aí é conferir à mão o que ocupa o disco: `docker system df` (imagens, containers e volumes),
`bash /opt/genesis/implantar.sh estado` (os backups no armazenamento da VPS e o disco livre) e os logs
(`journalctl --disk-usage`, `/opt/genesis/logs`). O vigia, que antes falhava commit após commit até alguém limpar
no terminal, passa a se resolver sozinho no caso comum (imagens e cache acumulados).

**Se der errado:** a mensagem `ERRO:` diz em que etapa parou e o que fazer (se a aba fechou antes, o
`--acompanhar` mostra a saída com o erro e o resumo). Até a etapa 5 nada mudou na produção.
Na etapa 6 vale o de sempre: falha antes da troca (migração, trava) deixa a versão anterior no ar; a nova sem saúde
volta sozinha para a anterior, com o log da API guardado (`bash /opt/genesis/releases/<versão>/implantar.sh logs`).
Rodar de novo o mesmo comando é seguro (o `instalar.sh` é idempotente e a montagem reaproveita o cache).

**Testado sem a VPS:** `infra/producao/teste/testar-implantar-sem-actions.sh` (dublês, sem Docker nem rede; roda no
`scripts/verificar-local.sh`) e o ensaio de ponta a ponta `sudo infra/producao/teste/testar-local.sh --sem-actions`
([Teste local da stack](#teste-local-da-stack)). Decisões em
[Decisões técnicas (implantação sem o Actions)](#decisões-técnicas-implantação-sem-o-actions-d70-24112026).

## Vigia da implantação (D70, OP-B4 e OP-B7)

O dono autorizou a sessão do Claude Code a **implantar sozinha um commit que já está na `main`** (D70, 24/11/2026),
mas a sessão não abre conexão com a VPS e não recebe credencial nenhuma dela. O **vigia** inverte o sentido: a
própria VPS, a cada 2 minutos, olha o repositório **público** (só leitura, sem token) e roda o mesmo
`implantar-sem-actions.sh` da seção acima. Desde a **D119** (25/11/2026), **cada merge que o dono libera na `main`
vale também como "pode implantar"**: o vigia implanta sozinho cada commit novo da `main`. O merge na `main` continua
só com a liberação do dono; o vigia só implanta o que já entrou nela.

**O que o vigia faz, uma coisa por rodada, nesta ordem:**

1. **Pedido manual do dono** (forçar ou voltar uma versão): uma tag `implantar/<AAAAMMDD-HHMMSS>` (implantar) ou
   `implantar-pdv/<AAAAMMDD-HHMMSS>` (implantar e publicar o PDV do último release, o `--publicar-pdv`) num commit da
   `main`. Roda **na hora, a qualquer hora** (também entre as 17h e a meia-noite) e tem prioridade sobre o resto. Commit
   de outro branch é **recusado** sem rodar nada; roda só o pedido **mais novo** ainda não visto (os anteriores ficam
   como pulados); os que já existiam quando o vigia foi instalado nunca rodam; um commit mais velho que o do ar é
   permitido (é a "volta").
2. **A `main`:** quando a ponta da `main` (o último merge) é um commit que o vigia **ainda não tratou**, ele o
   implanta. **Uma vez por commit:** implantado, com falha ou recusado, o mesmo commit não roda de novo sozinho (o
   próximo merge, sim). Por isso o vigia **não desfaz uma volta** feita pelo dono com `implantar.sh voltar`: a ponta já
   foi tratada. A ponta que já é a versão no ar fica tratada sem implantar, e o commit de um pedido manual também.
3. **O PDV:** quando aparece um release novo do PDV (a tag `pdv-vX.Y.Z` de versão mais alta muda), o vigia publica
   na página de download o release `pdv-vX.Y.Z` **publicado** mais novo (rascunho e pre-release não contam), se o
   instalador for diferente (sha256) do que a página serve, **sem remontar nem trocar a versão no ar**
   (`implantar-sem-actions.sh --so-pdv --tag=<tag>`, com as mesmas conferências do `--publicar-pdv`). Um release com
   arquivo inválido não é tentado de novo (o log diz). A tag que aparece antes de o release dela ser publicado (o
   `publicar-release.sh` e o workflow criam a tag, depois o rascunho, enviam o instalador e só então publicam; ou um
   pre-release que vira release depois), o GitHub fora do ar e as falhas passageiras (o Docker, o espaço, a página que
   não respondeu) tentam de novo a cada 15 minutos, sem mexer no `estado.json`, até dar certo: um release deixado como
   pre-release com a tag mais alta fica nisso (uma linha no log) até sair um release publicado de versão igual ou
   maior. Sem release publicado, a página fica como está (só o `--publicar-pdv` de uma implantação manual retira o
   instalador). **Para o vigia tentar de novo uma tag que ficou `falhou`** (o release refeito com "substituir", na
   mesma tag): apague a linha dela em `/opt/genesis/vigia/pdv-tratados` (ex.: `sed -i '/^pdv-v0.14.0 /d'
   /opt/genesis/vigia/pdv-tratados`; vale na próxima rodada fora da janela) ou publique na hora com `bash
   ~/implantar-sem-actions.sh --so-pdv`.

**Pouco disco (OP-B12):** a implantação que o vigia chama (1, 2 e 3) faz antes, sozinha, a **limpeza de emergência**
quando o espaço livre está abaixo do mínimo (o parágrafo "Pouco disco" de
[Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)): no caso comum (imagens e cache do build
acumulados) não é preciso limpar no terminal. **Se a limpeza não bastar,** o commit da `main` fica `falhou` (código
1; o motivo, com o espaço antes e depois e o que conferir, no `/opt/genesis/vigia/ultima-implantacao.log`) e, como
toda falha, só roda de novo no próximo merge ou num pedido manual (1), depois de liberar espaço como aquele parágrafo
diz. A publicação do PDV (3) tenta de novo a cada 15 minutos, e cada tentativa refaz a limpeza (também o cache
inteiro do build) antes de medir de novo. Com outra implantação pegando a trava no meio, a limpeza não roda e o vigia
tenta de novo na próxima rodada (o código 75, sem marcar o commit).

**Horário (a janela):** nada automático (2 e 3) **começa entre as 17:00 e a meia-noite**, no horário de Brasília: o
movimento das lojas. Um merge feito nesse horário é implantado logo depois da meia-noite. Uma implantação que já
começou não é interrompida. A janela fica em `/opt/genesis/vigia/janela` (padrão `17-24`; horas cheias
`<início>-<fim>`, o fim antes do início passa pela meia-noite, ex.: `22-6`; ou `nenhuma` para implantar a qualquer
hora). Para trocar, no terminal da VPS: `echo 18-24 > /opt/genesis/vigia/janela` (vale na próxima rodada; um valor
fora do formato vale como o padrão, com uma linha no log).

**Instalar ou reinstalar (no terminal da VPS; a reinstalação depois do merge do PR-16b, com o OP-B7, é a última
feita à mão: desde o OP-B9 o vigia se atualiza por inteiro sozinho, abaixo):**

1. Abra o terminal da VPS: **Hostinger › VPS › Terminal** (já entra como `root`).
2. Cole o comando:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/KhauanG/GenesisPDV-ERP/main/infra/producao/vigia/instalar-vigia.sh -o ~/instalar-vigia.sh && bash ~/instalar-vigia.sh
   ```

3. O que esperar: sete etapas com `==>` (menos de um minuto) e, no fim, `Vigia da implantação instalado.` O
   script baixa a `main` do repositório público para `/opt/genesis/vigia/repo.git`, instala o vigia, o
   `implantar-sem-actions.sh` e uma cópia do próprio `instalar-vigia.sh` em `/opt/genesis/vigia`, as duas unidades do systemd (`genesis-vigia.service` e
   `genesis-vigia.timer`), marca os pedidos por tag antigos como vistos, cria a janela com o padrão (se ainda não
   existe), confere a ponta da `main` e liga o timer. **Nada é implantado durante a instalação.** A etapa 5 diz o que
   vem depois: se a ponta da `main` já é a versão no ar, nada a fazer; senão (o caso logo depois do merge do OP-B7),
   o vigia a implanta **sozinho na primeira rodada fora da janela** (1 a 2 minutos depois, ou depois da meia-noite).
   Rodar o mesmo comando de novo atualiza o vigia para a versão da `main` (sem perder o que já foi visto e tratado).
   A unidade e o timer da `main` só entram conferidos (o formato e o `systemd-analyze verify`); fora disso, o comando
   para sem trocar nada.
4. A página pública do resultado (`https://download.grupoicebeer.com.br/implantacao/estado.json`) responde depois da
   primeira implantação pelo vigia; até lá, 404.

**O vigia se atualiza sozinho, por inteiro (OP-B9; D121, 25/11/2026).** Depois de cada implantação `ok`, o vigia
aplica a instalação do commit que acabou de subir: o próprio programa (`vigia-implantacao.sh`), a cópia do
`implantar-sem-actions.sh` (a da `main`), a cópia do `instalar-vigia.sh` em `/opt/genesis/vigia` (a do `--estado` e
do `--desligar`, abaixo) e as duas unidades do systemd (`genesis-vigia.service` e `genesis-vigia.timer`), só o que
mudou, com o `daemon-reload`; o timer que mudou é reiniciado (se estava ligado). A unidade e o timer novos só entram
conferidos (o formato esperado e o `systemd-analyze verify` sem erro nem aviso); se a conferência ou a troca falhar
(mesmo com o disco cheio no meio: tudo é preparado antes, e a troca e a volta são só renames), **fica tudo como
estava** (o vigia continua rodando no agendamento de antes, a implantação continua `ok` e o motivo vai só ao
`vigia.log`; a próxima implantação `ok` tenta a dela). Ela não liga o timer: **o vigia desligado pelo dono continua
desligado**, também se o `--desligar` cair no meio da troca; não mexe nos pedidos vistos, nos commits tratados nem na
janela que existe. **Na transição, nada a fazer:** o vigia do OP-B7 (o da reinstalação depois do PR-16b) troca só o
programa quando implanta o primeiro commit com o OP-B9, e a rodada seguinte (2 minutos depois), já com o vigia novo,
aplica o resto. **O comando de instalar à mão só volta a ser preciso** se o vigia parou (o timer desligado com o
`--desligar`, que só o comando de instalar religa) ou se a pasta `/opt/genesis/vigia` (ou a lista `vistos`) se
perdeu. O que a última instalação aplicou aparece no `--estado` da cópia em `/opt/genesis/vigia` (abaixo), na linha
"Instalação do vigia aplicada por último": o commit e o resultado, que é um destes:

- `ok`: aplicada;
- `recusado`: a unidade ou o timer do commit não passaram na conferência (ficam os de antes; a próxima implantação
  `ok` tenta a dela);
- `falhou`: a troca falhou e foi desfeita, tudo como antes (a próxima implantação `ok` tenta a dela);
- `pendente`: um arquivo não veio do GitHub, ou a troca falhou e não voltou por inteiro: tenta de novo a cada rodada;
- `sem-autoatualizar`: o commit no ar é anterior ao OP-B9 (uma volta do dono): só o programa do vigia, como antes;
- `sem-commit`: a versão no ar não está na `main` (um commit implantado pelo terminal fora dela): fica a instalação
  atual, sem nova tentativa até a próxima implantação `ok`; não é preciso reinstalar;
- `instalacao`: a do comando de instalar à mão.

**Ver o que o vigia fez:** `bash /opt/genesis/vigia/instalar-vigia.sh --estado` mostra o timer (ligado ou não), a janela, a versão no
ar, os últimos commits da `main` tratados e as últimas publicações do PDV, a instalação do vigia aplicada por último,
a última rodada, o estado público e as 20 últimas linhas do log (`/opt/genesis/vigia/vigia.log`: recebido, em andamento, ok, falhou, recusado, pulado, a espera
da janela com a hora prevista). A saída completa da última chamada fica em `/opt/genesis/vigia/ultima-implantacao.log`,
e a da implantação em andamento (ou a última, com o resumo) aparece com
`bash /opt/genesis/vigia/implantar-sem-actions.sh --acompanhar`. Use a cópia em `/opt/genesis/vigia`, que o vigia
mantém na versão da instalação aplicada: a `~/instalar-vigia.sh` é a que o comando de instalar baixou e fica na versão
daquele dia (até a primeira implantação de um commit com o OP-B9 pelo vigia, a cópia em `/opt/genesis/vigia` ainda não
existe: use a de `~`).

**Desligar:** `bash /opt/genesis/vigia/instalar-vigia.sh --desligar` desliga o timer: nada novo é implantado, e uma implantação que já
estava em andamento termina normalmente (o comando nunca a interrompe). Para religar, o comando de instalar de novo:
a ponta da `main` que ainda não foi tratada é implantada na primeira rodada fora da janela; os pedidos **por tag**
feitos enquanto o vigia esteve desligado **não** rodam, e um pedido por tag que estava esperando (como `recebido`)
fica `recusado` no `estado.json`, com o fim (o motivo vai ao log do vigia). O mesmo vale se a pasta
`/opt/genesis/vigia` (ou só a lista `vistos`) se perder, mesmo com o timer ligado: o vigia para de implantar e pede o
comando de instalar, que marca todas as tags existentes como vistas.

**Forçar ou voltar uma versão pelo site do GitHub (pedido manual do dono).** O jeito mais rápido de voltar continua
sendo o `/opt/genesis/implantar.sh voltar` no terminal da VPS (segundos). Para implantar um commit da `main` pelo site:

1. No GitHub, **Releases › Draft a new release**.
2. Em **Choose a tag**, escreva o nome novo `implantar/AAAAMMDD-HHMMSS` com a data e a hora de agora em UTC (Brasília
   + 3 h; ex.: `implantar/20261126-140500`) e escolha **Create new tag on publish**. Em **Target**, escolha o commit da
   `main` (a lista **Recent commits**; para o último, deixe `main`).
3. Título qualquer (ex.: "pedido de implantação"), marque **Set as a pre-release** (para não aparecer como release
   do PDV) e **Publish release**. O vigia vê a tag em até 2 minutos e implanta na hora, mesmo entre as 17h e a
   meia-noite.
4. Depois do resultado, apague o release (**Delete**), deixando a tag: o vigia não precisa dele, e a tag fica como
   registro. Com `implantar-pdv/` no lugar de `implantar/`, a implantação também publica o PDV do último release.

**Como a sessão acompanha** (`scripts/acompanhar-implantacao.sh <commit>`, CLAUDE.md): depois de cada merge liberado
pelo dono, a sessão avisa o dono, confere que o commit está na `origin/main`, diz se está dentro da janela (a hora
prevista do começo) e acompanha o `estado.json` e o `/saude` da API (o `no_ar_desde` muda quando a versão nova sobe)
até `ok`, `falhou` ou `recusado` do commit ou de um commit da `main` que o inclui (sai com 0 no `ok`, 1 no `falhou` ou
`recusado` e 3 no tempo limite de 1 hora depois do fim da janela, quando o commit chega dentro dela: começando dentro
dela, ou vendo o `recebido` do vigia já dentro dela; sem resultado, a implantação ainda roda, a VPS está
fora ou o vigia está desligado, e o dono confere com `--estado`). A sessão **não cria tag** (a rede dela recusa escrita
no GitHub fora dos PRs); o `scripts/pedir-implantacao.sh` do OP-B4 ficou só avisando e passando ao acompanhamento.
O `estado.json` tem **só** `{pedido, commit (12 caracteres), resultado, inicio, fim}`: o `pedido` é o nome da tag,
`main` (o automático) ou `pdv` (a publicação só do PDV, com o commit da versão no ar, escrita só quando a página
mudou ou a publicação falhou); o nome da tag e o commit já são públicos no repositório; nenhum log, versão de
software, estado da VPS ou mensagem de erro sai da VPS (isso fica no `vigia.log`, que só o dono vê). É a **única
saída pública da VPS**, por decisão do dono (D70).

**Limites:** voltar **por tag** para um commit anterior ao OP-B4 (24/11/2026) implanta, mas o `genesis-web` dele não
serve o `estado.json` (404 depois da troca): o resultado só o dono vê com `--estado`. Voltar por tag para um commit
anterior ao OP-B7 troca o vigia pelo daquele commit (a autoatualização usa o vigia do commit implantado), que não
implanta a `main` sozinho: depois, rode de novo o comando de instalar (ele traz o vigia da `main`, sem desfazer a
volta: a ponta já foi tratada). Voltar por tag para um commit do OP-B7 ou do OP-B8 (anterior ao OP-B9) troca só o
programa do vigia, como antes (a unidade e o timer instalados ficam); o próximo merge implantado traz de volta a
instalação completa.

**Se der errado:** um `falhou` deixa a VPS como o `implantar-sem-actions.sh` deixaria (a mensagem `ERRO:` diz em que
etapa parou; antes da troca, a versão anterior continua no ar; a nova sem saúde volta sozinha). Se a VPS reiniciar no
meio de uma implantação, ela fica como `falhou` na rodada seguinte (confira com `bash /opt/genesis/implantar.sh
estado`). Com outra implantação em andamento (o dono pelo terminal, por exemplo), o vigia espera, como `recebido`, e
roda na rodada seguinte à que ela terminar; se ela implantou a mesma ponta da `main` que o vigia esperava, ele não
implanta de novo e o `estado.json` fica `ok` (a ponta está no ar). Para tentar de novo um commit da `main` que falhou: o próximo merge, ou um
pedido manual (acima).

**O "Conferir" do financeiro perto de uma implantação** (Configurações › Financeiro do ERP; README da API › decisão
328): a conferência lê a empresa inteira numa transação só leitura e segura as tabelas lidas até terminar, e a
migração das empresas roda com a API anterior no ar e espera no máximo 10 s por uma trava. A conferência **cede**
sozinha (para, sem gravar nada, quando vê a migração esperando), mas uma leitura única dela mais longa que os 10 s
(numa empresa com muitos anos de financeiro) ainda pode fazer a migração falhar. Por isso, **não peça o Conferir
logo depois de liberar um merge** que o vigia vai implantar; se a implantação falhar com `lock_not_available` na
migração de uma empresa, o próximo merge (ou um pedido manual) a refaz.

**Testado sem a VPS:** `infra/producao/teste/testar-vigia-implantacao.sh` (dublês de `id`, `systemctl` e `date`, o
`git` de verdade sobre um repositório local com as tags e os merges, um `implantar-sem-actions.sh` falso; o
`systemd-analyze verify` das unidades; a autoatualização completa do OP-B9 e a transição com o vigia do OP-B7 de
verdade), o `--so-pdv` no `testar-implantar-sem-actions.sh` e
`scripts/testar-acompanhar-implantacao.sh` (`curl` e `date` falsos); a rota do `estado.json` no `testar-local.sh`.
Decisões em [Decisões técnicas (vigia da implantação)](#decisões-técnicas-vigia-da-implantação-op-b4-24112026),
[Decisões técnicas (implantação automática da main)](#decisões-técnicas-implantação-automática-da-main-op-b7-25112026) e
[Decisões técnicas (o vigia se atualiza por inteiro)](#decisões-técnicas-o-vigia-se-atualiza-por-inteiro-op-b9-25112026).

---

## Operação no dia a dia (na VPS)

| Para | Comando |
|---|---|
| Ver versões, containers, memória e a saúde | `/opt/genesis/implantar.sh estado` |
| Logs da API (JSON) | `docker logs genesis-api --tail 200` (`-f` para acompanhar; `--since 1h` para a última hora) |
| Logs da API de containers anteriores (guardados antes de cada implantação/volta) e os reinícios do atual | `/opt/genesis/implantar.sh logs` (`logs guardar` guarda agora, antes de recriar a API à mão) |
| Logs do banco / dos arquivos / do ERP | `docker logs genesis-postgres --tail 100` / `docker logs genesis-armazenamento --tail 100` / `docker logs genesis-web --tail 100` |
| Voltar para a versão anterior | `/opt/genesis/implantar.sh voltar` (de novo = volta para a que estava) |
| Mudar a configuração (`genesis.env`, `segredos/genesis-app.env`) | editar, `/opt/genesis/implantar.sh logs guardar` e `cd /opt/genesis && docker compose up -d` (recria a API: sem o `guardar`, o log dela some) |
| Reiniciar a API | `docker restart genesis-api` |
| Migrar as empresas de novo (ex.: depois de uma falha) | `/opt/genesis/implantar.sh tarefa migrar-empresas` |
| Diagnóstico da Fase 3 (migração 0029, F3-B1; README da API › decisão 220) | Sozinho, na implantação que aplica a 0029: o passo das migrações das empresas conta, só lendo, os pagamentos com vale, as vendas com orçamento e os itens com promoção já gravados (deve dar zero). Diferente de zero, sai uma linha `aviso: 0029_fase3_vales_trocas: diagnóstico da Fase 3: …` no log da implantação na VPS (não para nada; as contagens ficam também na auditoria da plataforma): mande ao suporte antes da R4 |
| Comandos da API | `/opt/genesis/implantar.sh tarefa <comando> [--argumentos]` (`admin-criar`, `empresa-criar`, `empresa-provisionamento`, `migrar-controle`, `migrar-empresas`, `ncm-atualizar`, `particoes`, `recalcular-credito`, `recalcular-saldos`, `referencias`, `reprocessar-financeiro`) |
| Conferir e reconstruir o crédito do cliente que desce aos caixas (o saldo, o vencido, o atraso e a base dos juros e da multa das parcelas; sem `--corrigir` só confere e não grava nada: "idêntico" com código 0 é o esperado, "divergentes" sai com código 2) | `/opt/genesis/implantar.sh tarefa recalcular-credito --todas` e, se divergir, `/opt/genesis/implantar.sh tarefa recalcular-credito --todas --corrigir` e a conferência de novo (`--empresas <código>` para uma só). **Uma vez, depois da implantação do PR-36 (F4-B22)**: `--todas --corrigir` e depois `--todas` (preenche a base dos juros das parcelas que já tinham baixa parcial; README da API › decisão 332) |
| Conferir o saldo de estoque pelo razão (sem `--corrigir` não altera saldo nem movimento, só resolve o alerta de saldo divergente quando dá "idêntico"; "idêntico" é o esperado) | `/opt/genesis/implantar.sh tarefa recalcular-saldos --empresa=<código>` (README da API › decisão 147; `docs/implantacao/checklist-fechamento-fase2.md`, passo 7) |
| Atualizar a tabela NCM (simular antes) | `/opt/genesis/implantar.sh tarefa ncm-atualizar --simular` e, depois, sem o `--simular` ([Tabela NCM](#tabela-ncm-atualização-pela-plataforma-f2-b46)) |
| Uso de memória (e a folga do sistema) | `docker stats --no-stream genesis-api genesis-web genesis-postgres genesis-armazenamento genesis-backup` / `free -h` |
| Backup: último, dias guardados, um backup agora | `/opt/genesis/implantar.sh backup estado` / `backup listar` / `backup agora` |
| Logs do backup | `docker logs genesis-backup --tail 100` (uma linha por banco; `FALHOU` quando algo deu errado) |
| Restaurar (um banco ao lado, ou tudo depois de perder os bancos) | [Backup › Restaurar](#restaurar) |
| Gerar ou trocar o token do monitoramento | `/opt/genesis/implantar.sh token-monitor` (o anterior para de valer na hora) |
| Ver o vigia da implantação (timer, janela, último pedido, commits tratados, instalação aplicada, log) ou desligá-lo | `bash /opt/genesis/vigia/instalar-vigia.sh --estado` / `bash /opt/genesis/vigia/instalar-vigia.sh --desligar` ([Vigia da implantação](#vigia-da-implantação-d70-op-b4-e-op-b7)) |
| Ver o instalador do PDV publicado na página de download | `cat /opt/genesis/download/pdv/atual.json` (ou a linha "Página de download" do `implantar.sh estado`) |

**A API reiniciou sozinha** (ex.: 04/11/2026, 18:05:42Z, no meio de uma importação). Primeiro a causa, depois o
efeito nas tarefas. Desde a decisão 166 do `apps/api/README.md`, a API escreve no log, antes de sair, o motivo de
toda saída que passa pelo JavaScript, e o `implantar.sh` guarda o log do container antes de recriá-lo. O que olhar,
nesta ordem:

1. **Reiniciou mesmo?** `implantar.sh logs` mostra desde quando o container está no ar e o `RestartCount`
   (reinícios > 0 = o processo caiu e o Docker subiu de novo, sem implantação). No monitoramento, o
   `processo.no_ar_segundos` do `/api/saude/detalhada` volta para perto de zero (e `api.no_ar_desde` muda) com a
   mesma `api.versao`.
2. **O log do container atual** (o reinício pelo `restart: unless-stopped` mantém o mesmo container, então o log de
   antes da queda continua lá; troque `1h` pelo tempo desde a queda). As linhas do processo têm
   `"context":"Processo"`:

   ```bash
   docker logs genesis-api --since 1h --timestamps 2>&1 |
     grep -E '"level":(50|60)|heap out of memory|FATAL ERROR|sinal SIG|API no ar' | tail -n 40
   ```

   - `"level":60` com `"origem":"uncaughtException"` ou `"unhandledRejection"` e o `err.stack`: a causa é o erro
     ali (mande a linha inteira para o desenvolvimento);
   - `FATAL ERROR: Reached heap limit … JavaScript heap out of memory` (do V8, no stderr; saída 134): o heap de
     1,5 GB acabou. Antes dele costuma haver o aviso `heap do Node acima de 85 % do limite` (`"level":40`), com a hora
     em que o heap começou a encher;
   - `sinal SIGTERM recebido`: alguém parou o container (`docker stop`/`restart`, implantação);
   - nenhuma das três, só um `API no ar` novo: o processo morreu sem passar pelo JavaScript (SIGKILL: veja o kernel
     abaixo).
3. **O container foi recriado** (implantação, `voltar`, troca do token) depois da queda: o log dele está em
   `/opt/genesis/logs/` — `implantar.sh logs` lista os arquivos (`api-<data UTC>-<versão>.log`, os 20 últimos, até
   30 dias); procure com o mesmo `grep` no arquivo de antes da troca. A primeira linha diz desde quando o container
   estava no ar e quantas vezes o Docker o reiniciou; com reinícios > 0, o arquivo começa pelo trecho
   `em volta do último reinício pelo Docker` (de 30 min antes a 2 min depois da subida do processo novo, ou seja, a
   queda e a volta), mesmo que a troca tenha vindo horas ou dias depois; depois vêm as últimas 5.000 linhas (só as
   horas antes da troca). Só o último reinício tem o trecho; dos anteriores, o `RestartCount` diz só quantos foram.
4. **A memória agora**: `processo` do `/api/saude/detalhada` (heap usado, reservado e o teto do V8, RSS, em MiB) e
   `memoria` (o container, como no `docker stats`).
5. **O kernel**, para o SIGKILL do OOM (o container passou do limite: 1984 MiB desde o OP-B5; 2 GB até ele). O `docker inspect` não guarda o motivo de um
   reinício feito pelo `restart: unless-stopped`: ao subir de novo, o Docker zera `State.ExitCode` e
   `State.OOMKilled`; o que fica é o `RestartCount` (e o `StartedAt`). O `journalctl` lê `--since` no fuso da VPS,
   então ponha `UTC` no horário:

```bash
docker inspect genesis-api --format '{{.State.StartedAt}} reinícios={{.RestartCount}}'   # reinícios > 0: o container caiu e voltou
journalctl -k --since '2026-11-04 17:50 UTC' --until '2026-11-04 18:10 UTC' | grep -i -E 'oom|killed process'   # OOM do kernel/cgroup (mem_limit 1984m)
journalctl -u docker -u containerd --since '2026-11-04 17:50 UTC' --until '2026-11-04 18:10 UTC' | grep -i -E 'oom|exit|die|restart'   # saída do container, com o código
docker logs genesis-api --since '2026-11-04T17:50:00Z' --until '2026-11-04T18:06:00Z' 2>&1 | tail -n 100
```

Linha `oom-kill`/`Killed process … (node)` no `journalctl -k` (saída 137, SIGKILL) = o container passou do limite;
saída 134 com `JavaScript heap out of memory` no log = o heap do Node (1,5 GB) acabou antes; saída 1 com a linha
`"level":60` = erro do código. O `docker events` não serve para o passado (o daemon só guarda os últimos eventos em
memória, e os healthchecks os renovam o tempo todo): use-o para acompanhar a próxima queda ao vivo,
`docker events --filter container=genesis-api --filter event=oom --filter event=die` (o `die` traz o `exitCode`).
**O 04/11/2026**: a VPS não reiniciou (ligada desde 23/10/2026 17:29) e o `dmesg -T` não tem nenhum
`Killed process`/`Out of memory`. Isso é **indício, não confirmação**, de que não foi o OOM do cgroup (2 GiB): o
buffer do `dmesg` é circular e, em 13 dias no ar, pode ter perdido o começo; e o `journalctl -k` foi rodado com
`--since "2026-11-04 17:30"` **sem `UTC`**, que é lido no fuso da VPS (não conferido): em `America/Sao_Paulo` a
janela seria 20:30–21:30Z e não cobriria as 18:05Z. Os 4,8 GiB do `free -h` são o `available` de **05/11**, depois
da implantação que recriou o container (o `free` era 281 MiB): não dizem nada da memória às 18:05Z, e o OOM do
cgroup dispara no `mem_limit` do container, seja qual for a memória da máquina. Para fechar (pedido ao dono):

```bash
timedatectl | grep -i 'time zone'
journalctl -k --since '2026-11-04 17:30 UTC' --until '2026-11-04 18:30 UTC' --no-pager | grep -i -E 'oom|killed process|out of memory'
dmesg -T | head -n 1   # até onde o buffer do kernel volta (se for depois de 04/11, o dmesg vazio não prova nada)
```

O log se perdeu na implantação de 05/11 (antes da decisão 166), então a causa ficou **sem determinar** (OOM do
cgroup, erro do código ou heap; a importação de planilha foi conferida e não acumula memória por linha). A próxima
queda fica registrada.
As tarefas que estavam rodando (importação…) viram `falhou` sozinhas em até ~5 min, com a mensagem de interrompida
(apps/api/README.md › decisão 150). Para terminar a importação, o usuário importa a mesma planilha de novo e confere a
prévia antes de confirmar: o que já entrou deve vir "Sem alteração" (ou "Atualizar" só no estoque); linha que já
entrou e vier "Criar" (produto sem código, código interno nem EAN; cliente sem CPF/CNPJ) seria cadastrada de novo e
sai da planilha.

**Volta atrás (rollback).** A VPS guarda as imagens e os arquivos da versão atual e da anterior. `implantar.sh voltar`
sobe API e ERP da anterior **sem desfazer migrações**: as migrações seguem o padrão expandir/contrair (a API
anterior funciona com o schema novo; apps/api/README.md › Migrações). Para voltar a uma versão mais antiga que a
anterior, rode o workflow manualmente na `main` informando a versão no campo **“Commit a implantar”**: serve o hash
de 12 caracteres que aparece em `implantar.sh estado`, em `/opt/genesis/versoes/historico` e na tag das imagens, ou
o hash completo. O commit tem de estar na `main` (o workflow recusa outro). O build sai daquele commit; as migrações
já aplicadas continuam, pelo mesmo motivo (sem a cota do Actions, D70: `bash ~/implantar-sem-actions.sh <hash>`
na VPS, [Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)). Uma falha de migração de empresa deixa só aquela empresa em manutenção (503) e a versão anterior no ar; o
`implantar.sh` para antes de trocar a API.

**Implantar sem o GitHub** (emergência, de um computador com Docker e o repositório; sem a cota do Actions, o
caminho normal é o da própria VPS, [Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)):

```bash
V=$(git rev-parse --short=12 HEAD)
docker build -f apps/api/Dockerfile --build-arg VERSAO=$V -t genesis-api:$V .
docker build -f apps/erp-web/Dockerfile --build-arg VERSAO=$V -t genesis-web:$V .
docker build -f infra/producao/backup/Dockerfile --build-arg VERSAO=$V -t genesis-backup:$V infra/producao/backup
VPS=usuario@203.0.113.10   # troque por <usuario>@<IP_DA_VPS> (os mesmos do VPS_USUARIO e do VPS_HOST)
docker save genesis-api:$V genesis-web:$V genesis-backup:$V | gzip -1 | ssh "$VPS" 'gunzip | docker load'
tar -C infra/producao -czf - docker-compose.yml implantar.sh instalar.sh compose.env.exemplo genesis.env.exemplo |
  ssh "$VPS" "mkdir -p /opt/genesis/releases/$V && tar -xzf - -C /opt/genesis/releases/$V"
ssh "$VPS" "bash /opt/genesis/releases/$V/instalar.sh && bash /opt/genesis/releases/$V/implantar.sh implantar $V"
```

Assim a página de download fica como está. Para publicar nela um release do PDV à mão (com o `gh` logado na sua
conta; X.Y.Z e a data de publicação do release):

```bash
VPS=usuario@203.0.113.10   # troque por <usuario>@<IP_DA_VPS>, como acima
P=0.9.0; gh release download pdv-v$P -p "GenesisPDV-Setup-$P.exe*" -D /tmp/pdv && (cd /tmp/pdv && sha256sum -c GenesisPDV-Setup-$P.exe.sha256)
D=$(gh release view pdv-v$P --json publishedAt --jq .publishedAt)
tar -C /tmp/pdv -cf - GenesisPDV-Setup-$P.exe GenesisPDV-Setup-$P.exe.sha256 |
  ssh "$VPS" "bash /opt/genesis/implantar.sh pdv publicar $P $D"
```

### Tabela NCM (atualização pela plataforma, F2-B46)

A tabela NCM é a lista oficial de códigos de mercadoria que o cadastro de produtos usa (o "BuscaNcm", o relatório
**NCMs inválidos**). Ela muda algumas vezes por ano, por resolução do Gecex; quando um NCM é encerrado, o produto que o
usa passa a aparecer no relatório NCMs inválidos para alguém trocar o NCM antes da fase fiscal. Nada aqui emite nota.
A atualização é um comando que **você** roda na VPS quando quiser (sugestão: uma vez por mês, ou quando o contador
avisar de uma resolução nova). Ele baixa a tabela do Portal Único Siscomex, confere se o arquivo está no formato de
sempre (se o formato mudou, **para sem mudar nada** e diz o motivo), e aplica em cada empresa, uma de cada vez, cada
uma inteira ou nada (README da API › decisão 193).

1. **Simular primeiro** (mostra o que mudaria, sem gravar nada):

   ```bash
   /opt/genesis/implantar.sh tarefa ncm-atualizar --simular
   ```

   A primeira linha diz a data da tabela e quantos NCMs ela tem. Depois, uma linha por empresa: quantos NCMs entram,
   quantos mudam de descrição, quantos são encerrados e quais produtos ficam com NCM inválido.

2. **Aplicar**, se a simulação fez sentido:

   ```bash
   /opt/genesis/implantar.sh tarefa ncm-atualizar
   ```

   Se algum NCM mudou, os caixas daquela empresa recebem o aviso de baixar a tabela de novo (acontece sozinho, em
   segundo plano, sem parar a venda). Os produtos listados aparecem no ERP em Relatórios › NCMs inválidos como "fora de
   vigência": dá para corrigir de 50 em 50 pelo "Definir NCM".

3. **Se o servidor não conseguir baixar do Siscomex** (mensagem "não foi possível baixar a tabela"): baixe no seu
   computador o JSON em
   `https://portalunico.siscomex.gov.br/classif/api/publico/nomenclatura/download/json?perfil=PUBLICO`, copie para a
   VPS (ex.: `scp Tabela_NCM_Vigente_*.json <usuario>@<IP_DA_VPS>:/tmp/ncm.json`) e rode com o arquivo:

   ```bash
   /opt/genesis/implantar.sh tarefa ncm-atualizar --simular --arquivo - < /tmp/ncm.json
   /opt/genesis/implantar.sh tarefa ncm-atualizar --arquivo - < /tmp/ncm.json && rm /tmp/ncm.json
   ```

- **"encerraria N dos 10516 NCMs"**: o arquivo tiraria mais de 20% da tabela. Quase sempre é um download pela metade:
  baixe de novo. Numa revisão grande da Nomenclatura (a próxima do Sistema Harmonizado é a de 2027), confira a
  simulação e rode com `--permitir-encerramento-em-massa`.
- **Empresa "ignorada"**: estava migrando naquele momento (rode de novo depois) ou a tabela é mais antiga que a que ela
  já tem. **Empresa "falhou"**: ficou exatamente como estava; mande a mensagem para a próxima sessão de
  desenvolvimento. A saída é 1 só quando alguma empresa **falhou** ou o arquivo foi recusado; a empresa **ignorada** sai
  com 0 (não é erro), então olhe a linha de cada empresa e, se foi a migração, rode o comando de novo.
- **"--empresas recusado"**: algum código do `--empresas` não é número (uma letra no lugar de um dígito, um `;`, a
  vírgula sobrando). Nada foi feito, em nenhuma empresa: corrija e rode de novo (ex.: `--empresas 100001,100002`).
- O endereço do Siscomex fica em `SISCOMEX_NCM_URL` (`genesis.env`; o padrão é o oficial acima). Se o portal mudar o
  endereço, troque ali; o comando não segue redirecionamento de propósito.
- As migrações das próximas implantações **não desfazem** a tabela aplicada. Uma empresa criada depois recebe a tabela
  que veio no sistema e a mais nova na próxima vez que você rodar o comando.

## Página de download do PDV

Os PCs das lojas (Windows 10 e 11) baixam o instalador por um endereço fixo e simples, sem procurar o arquivo certo
no GitHub (a página nasceu quando o repositório era privado e o GitHub pedia login; continua com o repositório público,
D60). `https://download.grupoicebeer.com.br` serve o instalador do **GitHub Release `pdv-vX.Y.Z` mais novo
publicado** (rascunho e *pre-release* não contam), com a versão, o tamanho, o sha256 e as instruções curtas de
instalação na loja (os avisos do navegador e do SmartScreen para um instalador sem assinatura, o administrador que o
Windows pede e a ativação pelo código gerado no ERP). Sem release publicado, a página diz que o instalador ainda não
foi publicado.

**Dois endereços, a mesma página (D281, 25/12/2026).** Pedido do dono: "Hospede essa versão do pdv e as próximas em
downloadgenesis.grupoicebeer.com.br". A página, o `/pdv/atual.json`, o instalador em `/pdv/` e o
`/implantacao/estado.json` respondem igual nos dois:

| Endereço | Variável no `/opt/genesis/.env` | Para quem |
|---|---|---|
| `https://downloadgenesis.grupoicebeer.com.br` | `DOWNLOAD_DOMINIO_ALTERNATIVO` (opcional: sem a linha, ou com ela vazia, vale `downloadgenesis.grupoicebeer.com.br`, o padrão do `docker-compose.yml`) | **O que se passa às lojas** (README do PDV › Instalar na loja) |
| `https://download.grupoicebeer.com.br` | `DOWNLOAD_DOMINIO` (obrigatória) | Continua no ar para quem já tem o link, e é o das conferências: o `estado.json` do vigia que a sessão acompanha (`scripts/acompanhar-implantacao.sh`), a conferência pública do `implantar-sem-actions.sh` e a do release (`preparar-release-manual.sh --conferir`) |

Nenhum comando novo na VPS: o `.env` que já existe lá não tem a linha e fica como está; o endereço novo entra na
primeira implantação de um commit com o OP-B10 (o vigia recria o `genesis-web` com os labels novos). Só falta o
registro A do `downloadgenesis` no DNS ([Passo 4](#passo-4-dns-já-feito-03112026)). Cada versão nova do PDV continua
vindo do GitHub Release `pdv-vX.Y.Z`, criado pelo workflow "PDV release" desde o OP-B11 (D282; de reserva, pelo dono
pelo site, D120): os dois endereços mostram sempre a mesma.

**Como funciona.**

- A página (`apps/erp-web/nginx/download/`: `index.html`, `estilo.css` e `pagina.js`) vai na imagem do `genesis-web`.
  O `pagina.js` lê `/pdv/atual.json` e mostra o botão; `/pdv/atual.json` com 404 = "ainda não foi publicado".
- O instalador **não** entra na imagem: fica em `/opt/genesis/download/pdv`, montada só leitura no `genesis-web` em
  `/srv/download/pdv` (`docker-compose.yml`; caminho relativo ao `/opt/genesis`). O `instalar.sh` cria a pasta com
  `root:101` 750 e os arquivos 640: o nginx (uid/gid 101) só lê; só o root grava. O nginx só serve, em `/pdv/`, o
  `atual.json`, `GenesisPDV-Setup-X.Y.Z.exe` (sempre como download, `Content-Disposition: attachment`, com `Range`
  para retomar) e o `.sha256` em texto; qualquer outro nome é 404. A página tem CSP fechada
  (`cabecalhos-download.conf`: nada inline, só a própria origem) além dos cabeçalhos de sempre.
- Os dois endereços (D281): no Traefik, um router para cada um (`genesis-download` e `genesis-download-alternativo`),
  com o mesmo entrypoint, o mesmo certresolver e o mesmo serviço `genesis-web`; no nginx, o mesmo `server` atende
  `download.` e `downloadgenesis.` (`server_name ~^download(?:genesis)?\.`), e qualquer outro nome cai no ERP. Os
  links da página são relativos (`/estilo.css`, `/pagina.js`, `/pdv/atual.json`): nada nela aponta para um dos dois.
- O `atual.json` (gravado pelo `implantar.sh`, um campo por linha):

  ```json
  {
    "versao": "0.9.0",
    "arquivo": "GenesisPDV-Setup-0.9.0.exe",
    "tamanho_bytes": 73400320,
    "sha256": "<64 caracteres hexadecimais>",
    "publicado_em": "2026-11-04T15:20:00Z"
  }
  ```

- Quem publica é o workflow **Implantação**, em cada execução (manual ou automática):
  1. **Instalador do PDV (último GitHub Release)**, no runner, antes do `instalar.sh` e da troca de versão: lista os
     releases com o `GITHUB_TOKEN` do próprio workflow (`contents: read`; **nenhum segredo novo**), escolhe o
     `pdv-vX.Y.Z` publicado de **versão mais alta** e baixa o `.sha256` (uma linha só, o hash e o nome
     `GenesisPDV-Setup-X.Y.Z.exe`: o mesmo formato que a VPS exige). Se a VPS já serve esse instalador
     (`implantar.sh pdv atual` devolve o mesmo sha256, conferido no arquivo), não baixa nem envia nada. Senão, baixa
     o `GenesisPDV-Setup-X.Y.Z.exe` e compara o sha256 calculado dele com o do `.sha256`: **`.sha256` fora do
     formato ou sha256 diferente para a implantação aqui**, com a produção intacta. O GitHub sem responder (listar,
     ler o release ou baixar o `.sha256` ou o `.exe`: 5xx, tempo esgotado, conexão cortada) ou o release sem um dos
     dois arquivos: só um aviso (`::warning::`) e a implantação segue com a página como está (rode a Implantação de
     novo depois). **Nenhum** release `pdv-vX.Y.Z` publicado (a lista veio, vazia): aviso, e o passo 2 tira o
     instalador da página (`implantar.sh pdv retirar`).
  2. **Página de download (publica o instalador do PDV)**, depois da troca de versão: `tar | ssh implantar.sh pdv
     publicar X.Y.Z <publicado_em>`. Na VPS, o script extrai só os dois nomes esperados numa pasta temporária
     (`download/.recebendo.*`, no mesmo disco e fora da montagem), **confere o sha256 de novo** (o envio pode ter
     cortado), acerta dono e permissões e troca por `mv` (rename): o instalador, o `.sha256` e, por último, o
     `atual.json`. A página nunca serve um arquivo pela metade nem aponta para um que ainda não chegou. Guarda o
     instalador anterior, se for de versão menor (quem abriu a página antes da troca ainda baixa), e apaga os outros
     (inclusive um de versão maior, retirado do GitHub). Sem release publicado, `implantar.sh pdv retirar`: apaga
     primeiro o `atual.json` (a página passa a dizer "ainda não foi publicado") e depois os instaladores e os
     `.sha256`; sem nada publicado, não faz nada.
  3. A **conferência pública** abre a página, o `atual.json` (com a versão) e o primeiro byte do instalador (depois
     de um `retirar`, confere que o `atual.json` dá 404).
  4. O **resumo** da execução diz o que aconteceu com a página pelo resultado do passo 2 (publicado, retirado, já
     publicado, ou "não mexida" quando a implantação parou antes ou o envio falhou: aí é rodar de novo).
- **Implantar sem mexer na página**: Run workflow com **“publicar_pdv”** desmarcado (útil se o release estiver com
  problema e o ERP precisar sair mesmo assim).

**Publicar uma versão nova do PDV.**

Desde o OP-B11 (D282; README do PDV › Release automático pelo Actions e decisão 128), o passo 1 é sozinho: o merge na
`main` que sobe a `<Version>` do PDV dispara o "PDV release", que cria o release; e o passo 2 o vigia faz sozinho (abaixo).

1. **Actions › PDV release › Run workflow** na `main` com **publicar** marcado (ou a tag `pdv-vX.Y.Z` num commit da
   `main`, ou o merge que sobe a versão): gera, testa e publica o GitHub Release com o instalador e o `.sha256`
   (README do PDV › Instalar na loja e decisão 62). O resumo da execução diz que o vigia publica na página.
2. **O vigia da VPS publica sozinho:** vê o release novo e o põe nos dois endereços da página, fora das 17h à
   meia-noite (horário de Brasília), em até uns 15 minutos; dentro da janela, depois da meia-noite
   ([Vigia da implantação](#vigia-da-implantação-d70-op-b4-e-op-b7)). Não precisa disparar nada no GitHub. Para não
   esperar, à mão, no terminal da VPS: `bash ~/implantar-sem-actions.sh --so-pdv` (abaixo).
3. Confira `https://download.grupoicebeer.com.br` (versão e sha256; o `https://downloadgenesis.grupoicebeer.com.br`,
   o das lojas, mostra a mesma) ou, na VPS, `cat /opt/genesis/download/pdv/atual.json`.

Sem o Actions (D70; desde a D282, só de reserva), o passo 1 é da sessão do Claude Code (`apps/pdv/instalador/linux-wine/gerar-instalador.sh`,
`testar-instalador.sh`: README do PDV › decisão 93; desde a D120, o release o dono cria pelo site do GitHub com a pasta
do `preparar-release-manual.sh X.Y.Z`, README do PDV › Release pelo site do GitHub e decisão 94), e o passo 2 o vigia
faz sozinho: vê o release novo e publica na página, sem trocar a versão no ar (`implantar-sem-actions.sh --so-pdv`,
fora da janela das 17h à meia-noite; [Vigia da implantação](#vigia-da-implantação-d70-op-b4-e-op-b7)). À mão, no terminal da VPS: `bash
~/implantar-sem-actions.sh --so-pdv` (ou uma implantação com `--publicar-pdv`,
[Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)).

**Tirar uma versão da página** (ex.: saiu com defeito): no GitHub, edite o release e marque **“Set as a
pre-release”** (ou apague o release) e rode a Implantação (com **“publicar_pdv”** marcado): a página volta para o
release publicado de versão mais alta que sobrou, e o instalador retirado sai da pasta (a versão maior não fica como
"anterior"). Se **não sobrou nenhum** release `pdv-vX.Y.Z` publicado (hoje, só com a `pdv-v0.9.0`), a mesma
Implantação tira o instalador e a página volta a dizer que ainda não foi publicado. Sem esperar uma implantação, na
VPS:

```bash
/opt/genesis/implantar.sh pdv retirar   # apaga o atual.json e os instaladores; a página diz "ainda não foi publicado"
```

(Uma implantação seguinte com release publicado põe o instalador de volta; tire o release do GitHub antes.) Atenção:
o PDV não aceita voltar de versão num caixa que já instalou a nova (README do PDV › Atualizar); o normal é publicar uma
correção com versão maior.

**Decisões.**

- **Versão mais alta, não "o último criado"**: em geral é o mesmo release; escolher pela versão garante que a página
  nunca ofereça um instalador mais velho que um já publicado (um release antigo refeito, por exemplo), que o PDV
  recusaria por cima da versão nova.
- **Lista vazia retira; falha do GitHub não**: só uma resposta bem-sucedida sem nenhum `pdv-vX.Y.Z` publicado tira o
  instalador da página (o dono tirou o último release). Erro ao listar, ler ou baixar (5xx, tempo esgotado, conexão
  cortada) nunca mexe na página nem reprova a implantação; só o `.sha256` fora do formato ou um sha256 que não confere
  reprovam, antes da troca de versão.
- **Publicação na implantação, não no PDV release**: o PDV release não tem (nem deve ter) a chave SSH da VPS, e o
  environment `producao` continua o único com acesso à VPS. Custo: a página só muda na próxima implantação.
- **Sem jq na VPS**: o `implantar.sh` escreve e lê o `atual.json` com `printf`/`sed` (valores já validados por
  expressões: versão `X.Y.Z`, sha256 hexadecimal, tamanho numérico, data ISO).
- **`voltar` não mexe na página**: o instalador publicado continua. Voltar para uma versão anterior a esta mudança
  (sem a montagem) deixa a página dizendo "ainda não foi publicado" até a próxima implantação.
- **Memória**: nada muda nos limites (o `genesis-web` continua com 128 MB; o nginx só serve o arquivo do disco).
- **Dois endereços, um router para cada** (D281; [Decisões técnicas (a página de download em dois
  endereços)](#decisões-técnicas-a-página-de-download-em-dois-endereços-op-b10-25122026)).

## Versão mínima do PDV

(F3-B52c; D239; README da API › decisão 279.) Marca a versão do PDV abaixo da qual um caixa **não ativa mais** (a
ativação recebe 426 e o PDV diz "atualize") e o caixa já instalado abaixo dela **avisa no login** (continua vendendo).
É o que segura um caixa reinstalado com um instalador antigo depois que um recurso com trava foi ligado (promoções,
comodato, a forma de baixa interna). Fica no banco do controle (`versoes_app_pdv`, Windows, canal estável), sem tabela
nova; a tela 19.5 de versões é do PR-22.

Quando: **depois** que todos os caixas estiverem na versão nova (ERP › Terminais, coluna Versão) e **antes** de ligar os
recursos (roteiro da release, F3-B53). Na VPS, como root:

```bash
/opt/genesis/implantar.sh pdv minima 0.15.0            # marca a versão publicada na página de download
/opt/genesis/implantar.sh pdv minima                   # mostra a mínima em vigor
/opt/genesis/implantar.sh pdv minima 0.15.0 --desfazer # tira a marca (antes de voltar um caixa à versão anterior)
```

- **Só a versão publicada:** o comando lê o `download/pdv/atual.json` e confere o instalador, o `.sha256` e o tamanho
  (o mesmo `pdv atual`); outra versão, a página sem instalador ou com o arquivo trocado é recusada sem mudar nada. O
  endereço gravado é o da página (`https://<DOWNLOAD_DOMINIO>/pdv/GenesisPDV-Setup-X.Y.Z.exe`, do `.env`).
- **Caixa ativo abaixo:** a tarefa recusa, mostrando só a contagem ("N terminal(is) ativo(s) abaixo do PDV X.Y.Z em
  alguma empresa"), sem mudar nada. Confira no ERP › Terminais quais são (o caixa desligado há tempos também conta:
  revogue o que não volta). `--forcar` marca assim mesmo (o caixa antigo continua vendendo, só não reativa).
- **Desfazer:** tira a marca da versão; vale a mínima marcada antes, se houver. Não precisa da versão publicada. Sem
  nenhuma marcada, a nuvem manda aos caixas a mínima neutra `0.0.0` (o caixa instalado só troca a mínima guardada por
  uma não nula): o aviso de atualizar some do login no próximo contato do caixa, também no que já o tinha guardado.
- **Por dentro:** roda a tarefa `pdv-versao` da imagem da API em produção (a mesma do `tarefa`, com a trava do banco
  vazio), e cada marca vai para a auditoria da plataforma (`pdv_versao_minima_marcada`/`_desfeita`). Testes sem Docker:
  `bash infra/producao/teste/testar-implantar-pdv-minima.sh`.

## Banco e arquivos na VPS

Desde o banco-na-vps (D161, plano `docs/planos/banco-na-vps-plano.md`), o banco e os arquivos ficam na própria VPS,
em dois containers só do Genesis, separados dos outros projetos, na rede interna `genesis-interna` (nenhuma porta
publicada no host) e **fora** da rede `proxy` do Traefik (a que os outros projetos da VPS dividem). O
`genesis-postgres` fica só nela; o `genesis-armazenamento` também está na rede `genesis-web-arquivos` (`internal`, sem
saída para a internet), só com o `genesis-web`, para a rota pública das URLs assinadas (abaixo;
[BV-B4](#bv-b4--o-endpoint-público-das-urls-assinadas-e-a-rota-pelo-nginx-do-erp-23122026)):

- **`genesis-postgres`** (PostgreSQL 18.7): o `genesis_control` e os `genesis_emp_<codigo>`. Os dados ficam no volume
  Docker **externo** `genesis-postgres-dados`. A API, as tarefas e o backup entram com o usuário `genesis` (LOGIN,
  CREATEDB e CREATEROLE, **sem** SUPERUSER, como era no Cloud SQL), cuja senha está no `DATABASE_URL` do
  `genesis-servicos.env`. O superusuário `postgres` só é usado de dentro do container, pelo socket:
  `docker exec -i genesis-postgres psql -U postgres` (sem senha na linha de comando).
- **`genesis-armazenamento`** (RustFS 1.0.4, um S3 como o do Google): fotos dos produtos, XMLs de fornecedor,
  exportações e os backups, no bucket `genesis-arquivos` (com versionamento: um arquivo trocado ou apagado por engano
  fica como versão antiga por 90 dias). Os dados ficam no volume externo `genesis-objetos`. Console desligado. A API,
  as tarefas e o backup falam com ele pela rede interna (`http://genesis-armazenamento:9000`), **cada um com a sua
  chave** (BV-B8, abaixo): a API e as tarefas com o usuário `genesis-api`, o backup com a chave raiz. O log dele vai
  para o `docker logs genesis-armazenamento` (girado pelo Docker: 10 MB × 5). O navegador só chega
  nele pela **rota pública das URLs assinadas** (BV-B4): o download do resultado de uma tarefa no ERP (exportações,
  relatórios em Excel, o relatório de erros da importação) é um link
  `https://<ERP_DOMINIO>/genesis-arquivos/<chave>?X-Amz-…&X-Amz-Signature=…`, que vale até 7 dias (nunca além da
  retenção do arquivo) e que a API assina com o `ARMAZENAMENTO_ENDPOINT_PUBLICO` do `genesis-servicos.env`. Os logs
  do nginx não guardam a consulta (a assinatura). O Traefik manda esse caminho ao `genesis-web`, como o
  resto do domínio do ERP, e o nginx dele (`apps/erp-web/nginx/arquivos.conf`) leva ao RustFS só o **GET e o HEAD de
  um objeto com assinatura** na consulta: outro método responde `405`; sem assinatura, a raiz do bucket (a listagem),
  um sub-recurso (`?versioning`, `?acl`, `?versionId=`, `?uploads`, `?list-type=2`...) ou um caminho estranho (`..`,
  `//`, codificado) respondem `404`, e nenhum desses chega ao RustFS. O RustFS confere a assinatura (feita com o host
  público, que o Traefik e o nginx repassam igual) e recusa a errada ou vencida (`403`). As respostas levam os
  cabeçalhos de segurança do ERP, uma CSP que não deixa nada rodar (`default-src 'none'; sandbox`) e
  `Cache-Control: private, no-store`; com o RustFS fora do ar, o download responde `503` e o ERP continua no ar.
  **Conferir** depois de uma implantação: gere uma exportação no ERP e baixe; um `curl -sI
  https://<ERP_DOMINIO>/genesis-arquivos/x` (sem assinatura) responde `404` do nginx (com a CSP `sandbox`), sem
  chegar ao RustFS.

**Volumes externos.** O `instalar.sh` cria os dois volumes se faltarem (`docker volume create`, com o label
`br.com.grupoicebeer.genesis.dados`). O Compose nunca os cria nem apaga: um `docker compose down -v` não leva os
dados, e sem os volumes o `up` falha em vez de subir um banco vazio. **Nunca** rode `docker volume rm` neles nem
`docker volume prune -a` na VPS. No primeiro uso o Docker copia para o volume vazio o dono da pasta da imagem (o
usuário 70 do PostgreSQL, o 10001 do RustFS), e por isso os containers rodam sem root e sem nenhuma capacidade.

**Segredos novos** (em `/opt/genesis/segredos`, root, 600; o `instalar.sh` gera só o que falta e nunca troca um que
existe):

| Arquivo | O que tem | Quem lê |
|---|---|---|
| `genesis-servicos.env` | `DATABASE_URL` (`postgres://genesis:<senha>@genesis-postgres:5432/genesis_control`) e `ARMAZENAMENTO_*` (o RustFS: `http://genesis-armazenamento:9000`, `us-east-1`, `genesis-arquivos`, a **chave própria da API** — `ARMAZENAMENTO_CHAVE_ACESSO=genesis-api` e um segredo de 64 caracteres —, estilo caminho) e o `ARMAZENAMENTO_ENDPOINT_PUBLICO` (`https://<ERP_DOMINIO>`) | API, tarefa e backup |
| `genesis-postgres.env` | `POSTGRES_PASSWORD` (o superusuário; só vale na criação do banco, no primeiro uso do volume) | `genesis-postgres` |
| `genesis-armazenamento.env` | `RUSTFS_ACCESS_KEY` e `RUSTFS_SECRET_KEY` (a **chave raiz** do RustFS: pode tudo, inclusive apagar os backups e desligar o versionamento) | `genesis-armazenamento` e `genesis-backup` (nunca a API nem a tarefa) |

**As chaves do RustFS (BV-B8).** A API e as tarefas entram com o usuário `genesis-api`, que só pode ler, gravar e
apagar os arquivos dela (tudo em `emp/<código da empresa>/...`) e ler o `backups/estado.json` (o "último backup" do
`/api/saude/detalhada`). Ela **não** lê, grava nem apaga os dumps de `backups/`, não apaga versões antigas, não lista
o bucket e não lê nem muda o versionamento, o ciclo de vida ou a política (o RustFS responde `403`). Assim, quem
tomasse a API (ou lesse o ambiente dela) não chegaria aos backups nem desligaria o versionamento. Quem cria o usuário
e a política `genesis-api` é o `genesis-backup garantir-bucket`, com a chave raiz, em **toda** implantação (no passo
1/4, abaixo): ele grava a política, cria o usuário com o segredo do `genesis-servicos.env` (ou troca o segredo, se o
arquivo mudou) e confere com a chave da API que ela lê `emp/` e leva `403` em `backups/` e no versionamento; se não,
a implantação para antes de migrar. O segredo da API nunca aparece na saída nem na linha de comando de um processo.
Numa VPS de antes do BV-B8, com a chave raiz também nas `ARMAZENAMENTO_CHAVE_*`, o `instalar.sh` e o passo 1/4 da
implantação trocam **só essas duas linhas** pela chave própria da API (o `DATABASE_URL` e o resto do arquivo não
mudam) e avisam: guarde a cópia nova do `genesis-servicos.env` no cofre.

O `genesis-servicos.env` nasce de dois jeitos: numa **instalação nova** (sem o `genesis-google.env`), o
`instalar.sh` gera com uma senha nova do `genesis`; na **saída do Cloud SQL**, o `implantar.sh migrar-banco` (BV-B3)
gera a partir do `genesis-google.env`, com a **mesma senha** de antes (o controle guarda a senha cifrada em
`servidores_banco`) e o host trocado para `genesis-postgres`. Na instalação nova, a execução que acabou de criar o
`/opt/genesis/.env` a partir do modelo **não** gera o arquivo (o `ARMAZENAMENTO_ENDPOINT_PUBLICO` sai do `ERP_DOMINIO`
desse `.env`, que vem com o domínio da produção da Ice Beer): ela avisa, e o arquivo nasce quando o `instalar.sh` roda
de novo, depois de conferidos os domínios. E o `instalar.sh` **recusa** gerar um arquivo novo quando o volume
`genesis-postgres-dados` já tem um banco (o `PG_VERSION` de um cluster): a senha nova não seria a da role `genesis`
nem a que o controle guarda; o arquivo certo volta do cofre de senhas. Se ele existe, o `instalar.sh` confere as
chaves e avisa se o banco não é o `genesis-postgres`, se o endpoint não é o do RustFS ou se o
`ARMAZENAMENTO_ENDPOINT_PUBLICO` não é `https://<ERP_DOMINIO do .env>` (o domínio trocado depois: corrija só essa
linha à mão); se as `ARMAZENAMENTO_CHAVE_*` ainda são a chave raiz, troca as duas pela chave própria da API (acima), e
recusa se só o segredo for igual ao da raiz (troque à mão a linha `ARMAZENAMENTO_CHAVE_SECRETA` por outra, `openssl
rand -hex 32`). Nunca troque a senha do `DATABASE_URL` à mão. O `genesis-google.env` e o
`gcp-conta-servico.json` do tempo do Cloud SQL ficam como estavam: nenhum container os lê.

**O passo 1/4 da implantação** ("Banco e arquivos na VPS"): confere o `genesis-servicos.env` (e, se ele ainda tem a
chave raiz do RustFS, troca pela chave própria da API, BV-B8) e os volumes, sobe
`genesis-postgres` e `genesis-armazenamento` e espera ficarem saudáveis, cria a role do `DATABASE_URL` (o `genesis`)
se ela não existe (uma que já existe não é tocada), garante o bucket (`genesis-backup garantir-bucket`, num container
avulso da imagem da versão, com a chave raiz: cria o bucket, liga o versionamento e as regras de ciclo de vida e
garante o usuário `genesis-api` com a política dele, conferida com a chave da API) e confere que o
`genesis_control` existe. Só então vêm as migrações, a troca de API, ERP e backup, como antes.

**Travas** (a implantação recusa com saída 1 e **nada muda**; o vigia publica `falhou` para esse commit):

| Quando | Mensagem | O que fazer |
|---|---|---|
| Falta o `genesis-servicos.env` e existe o `genesis-google.env` | `migração do banco pendente` | A migração do Cloud SQL: `bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco <pasta das cópias do dia>` ([Migração do Cloud SQL para a VPS](#migração-do-cloud-sql-para-a-vps)). É o que acontece de propósito no primeiro merge com o banco na VPS: o vigia implanta e recusa |
| Falta o `genesis-servicos.env` e não existe o `genesis-google.env` | `rode antes o instalar.sh desta versão` | `bash /opt/genesis/releases/<versão>/instalar.sh` numa instalação nova (se ele acabou de criar o `.env`, confira os domínios e rode de novo). Se a VPS já tem o banco, o `instalar.sh` recusa (`o volume genesis-postgres-dados já tem um banco`): restaure o `genesis-servicos.env` do cofre de senhas |
| O `genesis-servicos.env` é o do `migrar-banco` e a migração não terminou (falta o `/opt/genesis/versoes/migracao-banco`) | `migração do banco pela metade` | Rodar de novo o mesmo `migrar-banco`: continua de onde parou ([Migração do Cloud SQL para a VPS](#migração-do-cloud-sql-para-a-vps)). **Numa VPS refeita** (ou com a pasta `versoes` perdida) com um `genesis-servicos.env` do cofre ainda marcado (uma cópia guardada antes do fim da migração; a do fim já sai sem a marca): se a migração terminou de verdade (o ERP abria com todas as empresas), recrie o registro, `mkdir -p /opt/genesis/versoes && echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) registro refeito à mão" > /opt/genesis/versoes/migracao-banco`, e implante de novo |
| O `genesis_control` não existe no `genesis-postgres` | `banco vazio` | Saindo do Cloud SQL: o `migrar-banco`. Instalação nova de verdade (nenhum dado a restaurar): `GENESIS_BANCO_NOVO=1 bash /opt/genesis/releases/<versão>/implantar.sh implantar <versão>` |
| A versão pedida no `implantar` ou no `voltar` é do tempo do Cloud SQL (o compose dela não tem o `genesis-postgres`) | `a versão X ainda usa o Cloud SQL` | Implantar uma versão nova. O `voltar` logo depois da migração cai aqui (a anterior é a do Cloud SQL) |
| O commit pedido ao `implantar-sem-actions.sh` (o pedido por tag `implantar/...` do vigia, ou à mão) é do tempo do Cloud SQL, numa VPS que já tem o banco na VPS (o `genesis-servicos.env` ou o volume `genesis-postgres-dados`) | `a versão X ainda usa o Cloud SQL` (na etapa 1, antes de montar as imagens) | Pedir um commit com o banco na VPS. A trava fica no `implantar-sem-actions.sh` (sempre a cópia da `main`) porque a etapa 6 roda o `instalar.sh` e o `implantar.sh` **do commit pedido**, e os de antes do banco na VPS não têm a recusa |

O `tarefa` também recusa com o banco vazio (um `tarefa migrar-controle` criaria o controle vazio), salvo
`GENESIS_BANCO_NOVO=1`. Sem essas travas, o vigia, que implanta sozinho cada merge da `main`, subiria o banco vazio e
a migração do controle criaria um `genesis_control` novo e sem dados por cima da restauração que faltava; depois
disso o `restaurar` recusaria (nunca escreve por cima) e a API subiria "saudável" sem nada. Uma implantação nova que
não fica saudável não volta sozinha para uma anterior do tempo do Cloud SQL (subir o compose dela tiraria o banco e os
arquivos do ar).

**Conferir** (no terminal da VPS): `bash /opt/genesis/implantar.sh estado` mostra os containers (com
`genesis-postgres` e `genesis-armazenamento`), a memória, o espaço dos dois volumes e o disco livre, e avisa se a
migração está pendente. Um `psql` no banco: `bash /opt/genesis/implantar.sh backup psql genesis_control` (como o
`genesis`) ou, como superusuário, `docker exec -it genesis-postgres psql -U postgres`.

**Swap (D165).** O teto somado dos containers subiu para 3136 MiB; a recomendação do dono (BV-Q4) inclui um swap
na VPS, como folga do sistema (não dos containers: cada um continua preso ao próprio limite). **A VPS de produção já
tem 8 GB de swap** (conferido pelo dono em dezembro de 2026): não precisa criar nada. Para conferir, `free -h` (a linha
`Swap:` com o total maior que zero). Só numa VPS refeita, se a linha mostrar `0B`, crie 2 GB:

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab   # continua depois de reiniciar a VPS
free -h                                           # Swap: 2.0Gi
```

## Migração do Cloud SQL para a VPS

Uma vez só, na saída do Cloud SQL (banco-na-vps BV-B3): `implantar.sh migrar-banco` leva a produção para o
`genesis-postgres` e o `genesis-armazenamento` a partir da **pasta das cópias resgatadas** do bucket do Google e
termina com a versão nova no ar e o primeiro backup local feito. Pode ser rodado de novo se parar no meio: continua de
onde parou. Todos os comandos abaixo foram conferidos contra os scripts desta pasta. O `migrar-banco` (com a mesma
pasta-mãe do resgate, a parada no meio e a retomada), o `estado`, o `implantar` e o `voltar` são ensaiados de ponta a
ponta pelo [Teste local da stack](#teste-local-da-stack); as conferências do passo 1 no vigia (o `--estado` e o `grep`
do log da implantação) não, porque o teste local não roda o vigia nem o `implantar-sem-actions.sh`: essas foram
conferidas só contra o código.

**O que já está pronto na VPS** (feito pelo dono em dezembro de 2026): as cópias diárias de 24/11 a 03/12/2026
baixadas do bucket do Google para `/root/genesis-resgate/<AAAA-MM-DD>/` (em cada dia, o `manifesto.json`, o
`genesis_control.dump` e um `genesis_emp_<codigo>.dump` por empresa), com dono root; e 8 GB de swap (não precisa criar,
[Banco e arquivos na VPS › Swap](#banco-e-arquivos-na-vps)).

**Antes do comando** (acontece sozinho, depois que o dono libera o merge): o merge com o banco na VPS chega à `main`;
o vigia monta a versão nova (de 5 a 15 minutos; um merge entre as 17h e a meia-noite, horário de Brasília, só depois
da meia-noite), roda o `instalar.sh` dela (cria os volumes, o `genesis-postgres.env` e o `genesis-armazenamento.env` e
avisa "migração do banco pendente") e o `implantar` recusa **de propósito** com `migração do banco pendente`. O
`estado.json` público fica `falhou` para esse commit: é o esperado, e o vigia não tenta de novo sozinho. Nada mudou na
VPS além disso; a API continua como estava (sem banco). A sessão acompanha e avisa o dono quando aparecer o `falhou`.

### Passo a passo do dono (no terminal da VPS, como root)

1. **Confirme que o vigia terminou e descubra a versão nova.** A versão são os 12 primeiros caracteres do commit do
   merge (a sessão manda). Na VPS:

   ```bash
   bash /opt/genesis/vigia/instalar-vigia.sh --estado
   grep 'ERRO: migração do banco pendente' /opt/genesis/vigia/ultima-implantacao.log
   ls -t /opt/genesis/releases | head -n 1
   ```

   O certo: no `--estado`, em "Últimos commits da main tratados", o commit do merge com `falhou`, e nenhuma linha
   `implantação em andamento`; o `grep` mostra uma linha `ERRO: migração do banco pendente: falta ... Nada foi mudado.
   Na VPS: bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco <pasta das cópias do dia> (README › Banco e
   arquivos na VPS).`, com o comando já com o caminho certo da versão no meio (antes do `(README › ...)` do fim); o
   `ls` mostra a mesma `<versão>` (a pasta mais nova). No log também há, mais acima, uma linha amarela `ATENÇÃO:
   migração do banco pendente: esta VPS tinha o banco no Cloud SQL ...`: é o `instalar.sh` da versão nova, que roda
   antes do `implantar` e avisa a mesma coisa (com o mesmo caminho); o `grep` acima pega só a linha `ERRO:` do
   `implantar`. Se o `--estado` ainda mostra o commit como `recebido`
   ou `implantação em andamento`, ou o `grep` não acha nada, espere alguns minutos (ou até depois da meia-noite) e
   confira de novo. **Use sempre o `implantar.sh` da pasta da versão nova:** o `/opt/genesis/implantar.sh` ainda é o da
   versão do Cloud SQL e não conhece o `migrar-banco` (só mostra a ajuda).

2. **Confira as cópias e a VPS** (nada muda):

   ```bash
   ls /root/genesis-resgate
   ls -l /root/genesis-resgate/2026-12-03
   free -h
   df -h /
   ```

   O certo: as pastas `2026-11-24` a `2026-12-03`; na de 03/12, o `manifesto.json`, o `genesis_control.dump` e um
   `genesis_emp_<codigo>.dump` por empresa, com dono `root`; `Swap:` com 8,0 GiB (`8.0Gi`); e alguns GB livres em `/`
   (os dumps têm poucos MB; a rotina copia o dia para uma pasta de preparo e o apaga no fim).

3. **Rode a migração**, com a pasta-mãe do resgate (a forma recomendada):

   ```bash
   bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco /root/genesis-resgate
   ```

   Com a pasta-mãe, o passo 1 escolhe sozinho o dia mais recente que tem o `manifesto.json` (03/12) e diz qual
   (`OK: pasta do resgate /root/genesis-resgate: usando a do dia 2026-12-03 (a mais recente com o manifesto.json)`); numa
   execução seguinte (a retomada), escolhe o dia anotado na primeira, mesmo que apareça um mais novo. A pasta de um dia
   (`/root/genesis-resgate/2026-12-03`) também vale: use-a só se o passo 1 recusar o dia mais recente com
   `o backup de 2026-12-03 teve falhas ... Use a pasta de outro dia do resgate. Nada foi mudado.` (aí, a do dia anterior:
   `/root/genesis-resgate/2026-12-02`). Leva alguns minutos (restaurar os bancos, copiar as fotos e os XMLs, montar a
   versão). **Não feche o terminal**; se a conexão cair, entre de novo e rode o mesmo comando (veja "Se parar no meio").

4. **O que aparece.** Cada passo começa com uma linha azul `==> migrar-banco N/9 ...` e termina com linhas `OK:`; um
   `ATENÇÃO:` (amarelo) é aviso e a rotina segue; um `ERRO:` (vermelho) para ali e diz o que fazer (tabela "Se der
   errado", abaixo). As linhas com data e `genesis-backup:` são do container do backup.

   | Passo | O que faz | O que você vê (as mensagens dos scripts) |
   |---|---|---|
   | 1/9 Conferências (nada muda) | Root, a versão (os arquivos e as imagens), os segredos e os volumes do `instalar.sh`, o `genesis-google.env`, a pasta (o manifesto lido pela imagem do backup, o nome e o sha256 de cada dump, o backup do dia sem falhas e com o `genesis_control`) | `OK: pasta do resgate /root/genesis-resgate: usando a do dia 2026-12-03 ...`, `OK: pasta /root/genesis-resgate/2026-12-03 (dia 2026-12-03): N banco(s), X bytes, cada dump com o nome e o sha256 do manifesto` e `OK: versão <versão>, pasta ... e segredos conferidos` |
   | 2/9 O `genesis-servicos.env` | Gera o arquivo a partir do `genesis-google.env`: a **mesma senha** de antes, o host `genesis-postgres`, o armazenamento da VPS e o endereço público dos downloads (`https://<ERP_DOMINIO>`), com o dia das cópias anotado. O `genesis-google.env` não muda | `OK: /opt/genesis/segredos/genesis-servicos.env gerado (... valores não exibidos). O ... genesis-google.env não mudou.` Numa retomada: `OK: já gerado numa execução anterior; mantido` |
   | 3/9 A API e o backup antigos fora | Guarda o log da API antiga, para a API e o backup antigos e sobe o banco e o armazenamento da VPS (as linhas do Docker `Container genesis-postgres ... Healthy`), com o usuário `genesis` e o bucket `genesis-arquivos` | `OK: log da API (...) guardado em /opt/genesis/logs/...`, `OK: genesis-api parado`, `OK: genesis-backup parado`, `OK: role genesis criada no genesis-postgres (...)`, `genesis-backup: bucket genesis-arquivos criado`, `versionamento ligado`, `regras de ciclo de vida aplicadas`, `usuário da API (genesis-api) com a política genesis-api: ...` e `OK: genesis-postgres e genesis-armazenamento no ar, com a role e o bucket` |
   | 4/9 Restauração | Banco a banco, o `genesis_control` primeiro, das cópias do dia | Para cada banco, as linhas do `genesis-backup` (o sha256 conferido, a restauração) e `OK: <banco> restaurado`. Numa retomada, `OK: <banco> já existe no genesis-postgres (restaurado numa execução anterior): pulado`. **Ignore** o "Próximo passo: implantar.sh tarefa migrar-empresas" que o `genesis-backup` imprime: o passo 7 faz isso |
   | 5/9 O host do banco | No controle, a linha que apontava para o proxy do Cloud SQL passa a apontar para o `genesis-postgres` | `OK: servidores_banco: 1 linha(s) de genesis-cloudsql-proxy passaram para genesis-postgres:5432` (numa retomada, `0 linha(s)`). Se sobrar outro servidor ativo, para aqui (tabela abaixo) |
   | 6/9 Os arquivos | Copia as fotos dos produtos, os XMLs e as exportações do bucket do Google para o armazenamento da VPS (a origem só é lida; o que já está lá com o mesmo tamanho é pulado) | `genesis-backup: cópia concluída: N copiado(s) (X bytes), M pulado(s), K com falha` e `OK: arquivos do bucket do Google copiados para o genesis-armazenamento`. Com o Google fora: `ATENÇÃO: o bucket do Google não respondeu: ...` e segue (as fotos e os XMLs antigos ficam para "Copiar os arquivos depois") |
   | 7/9 A implantação | A implantação normal da versão: as migrações do controle e das empresas (recriam as roles de cada empresa), a API, o ERP e o backup novos no ar; o container do proxy do Cloud SQL sai; grava o fim da migração | `==> Implantando <versão> (em produção: <versão antiga>)`, os passos `1/4` a `4/4` de sempre (com `OK: genesis_control presente no genesis-postgres`), `OK: versão <versão> no ar (anterior: <versão antiga>)` e `OK: migração registrada em /opt/genesis/versoes/migracao-banco ... as implantações voltam ao normal` |
   | 8/9 O primeiro backup | O backup do dia no armazenamento da VPS | as linhas do `genesis-backup` (uma por banco), `OK: primeiro backup local feito` e `último backup: ok em ...` |
   | 9/9 Resumo | O que ficou no ar | `Versão no ar: <versão> (antes: <versão antiga>). Cópias de 2026-12-03, de /root/genesis-resgate/2026-12-03.`, os bancos com o tamanho, `restaurados agora: ...; já estavam de uma execução anterior: ...`, `Arquivos: N copiado(s) ...` e os próximos passos |

5. **Depois, confira** (a sessão confere também pelas URLs públicas e conta o resultado):
   - `curl -s https://api.grupoicebeer.com.br/saude` responde com `"status":"ok"` (antes da migração, um erro: o 503
     da API sem o banco ou o 404 do Traefik).
   - Entre no ERP: as empresas, os produtos e as vendas até o dia das cópias. **O que foi feito no ERP depois da cópia
     (a madrugada de 03/12, 04:30) se perdeu** e precisa ser refeito.
   - Em **Terminais** e **Alertas**, os caixas voltam a aparecer: eles guardaram as vendas e reenviam sozinhos (nenhuma
     venda do caixa se perde). Pode levar alguns minutos por caixa.
   - Gere uma exportação no ERP (um relatório em Excel) e baixe: o link sai por
     `https://erp.grupoicebeer.com.br/genesis-arquivos/...` ([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)).
   - `bash /opt/genesis/implantar.sh estado` (agora o link já é o da versão nova):
     `Migração do Cloud SQL: concluída em ...`, os containers (com `genesis-postgres` e `genesis-armazenamento`, sem
     o `genesis-cloudsql-proxy`), o espaço dos dois volumes, `último backup: ok em ...` e a saúde da API `200`.
   - O `estado.json` do vigia continua `falhou` para o commit do merge até o próximo merge (é o esperado: a
     implantação foi feita pelo `migrar-banco`). O próximo merge implanta sozinho, como antes.
   - O `voltar` logo depois recusa (`a versão X ainda usa o Cloud SQL`): a anterior é a do tempo do Cloud SQL.

6. **Reinicie a VPS numa hora calma**, no mesmo dia ou no seguinte (o Ubuntu avisa `System restart required` ao
   entrar, pelas atualizações do sistema). Escolha um horário sem movimento no ERP e longe do backup das 04:30, e
   confira antes que o vigia não está implantando (`bash /opt/genesis/vigia/instalar-vigia.sh --estado`, sem
   `implantação em andamento`). Os caixas continuam vendendo sem internet enquanto isso.

   ```bash
   reboot
   ```

   Espere 2 a 3 minutos, entre de novo e confira: `bash /opt/genesis/implantar.sh estado` (todos os containers no ar,
   `healthy`; o Docker sobe sozinho os do Genesis, `restart: unless-stopped`) e o `curl` do `/saude` acima. Se a API
   não voltar em 5 minutos, mande à sessão a saída do `estado`.

7. **Guarde as cópias fora da VPS:** a pasta `/root/genesis-resgate` fica como está (não apague) e vale baixar uma
   cópia dela para o seu computador (do PowerShell, se você entra na VPS como root:
   `scp -r root@<IP_DA_VPS>:/root/genesis-resgate .`); e o `/opt/genesis/segredos/genesis-servicos.env` e o
   `/opt/genesis/segredos/genesis-armazenamento.env` vão para o cofre de senhas, ao lado do `genesis-app.env` (`cat`
   no terminal da VPS e copie; nunca cole em chat nem e-mail). Os três voltam juntos numa VPS refeita
   ([Backup › Restaurar](#restaurar), "A VPS perdida").
   Depois, ligue a cópia diária fora da VPS ([Cópia fora da VPS](#cópia-fora-da-vps)); até ela passar no ensaio,
   baixe de vez em quando uma cópia do backup
   ([Backup › Baixar uma cópia para fora da VPS](#baixar-uma-cópia-para-fora-da-vps)).

### Se der errado

Nenhuma mensagem dos scripts mostra senha ou chave. Para pedir ajuda, copie as linhas do passo em que parou (da linha
`==> migrar-banco N/9` até o `ERRO:`) e mande à sessão do Claude Code; nunca o conteúdo dos arquivos de
`/opt/genesis/segredos`. Enquanto a migração não termina, a API fica fora do ar (como já estava) e os caixas continuam
vendendo sem internet; nada se perde esperando.

| Mensagem (`ERRO:` ou `ATENÇÃO:`) | O que significa | O que fazer |
|---|---|---|
| `outra implantação está em andamento (/opt/genesis/.implantacao.lock)` | O vigia está implantando (ou outra janela do terminal roda a migração) | Espere (`bash /opt/genesis/vigia/instalar-vigia.sh --estado`) e rode de novo |
| `rode o implantar.sh da pasta da versão nova` (ou só a ajuda do `implantar.sh`, sem `migrar-banco`) | Rodou o `/opt/genesis/implantar.sh`, que ainda é o da versão antiga | Use `bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco ...` (passo 1) |
| `faltam os arquivos da versão`, `imagem genesis-...:<versão> não carregada`, `falta o volume ...` ou `faltam o genesis-postgres.env ou o genesis-armazenamento.env` | O vigia ainda não terminou de montar a versão (ou a `<versão>` está errada) | Espere o vigia (passo 1). Se ele terminou e o erro continua: `bash /opt/genesis/releases/<versão>/instalar.sh` e rode de novo |
| `o backup de 2026-12-03 teve falhas ... Use a pasta de outro dia do resgate` | O backup daquele dia não tem todos os bancos | Rode com a pasta do dia anterior: `.../implantar.sh migrar-banco /root/genesis-resgate/2026-12-02` |
| `sha256 de ... não confere com o manifesto` ou `falta o dump ...` | Um dump cortado ou faltando na pasta | Na primeira execução, use a pasta de outro dia; se já começou, chame a sessão (as cópias são as mesmas do bucket) |
| `esta migração começou com as cópias de AAAA-MM-DD` | Rodou de novo com a pasta de outro dia | Rode com a pasta-mãe (`/root/genesis-resgate`), que escolhe o dia certo (veja "Sempre as cópias do mesmo dia") |
| `a restauração de <banco> falhou (saída N; ...)` | O `genesis-backup` parou naquele banco (a linha dele, acima, diz o motivo) | Rode de novo o mesmo comando: continua por esse banco. Se falhar de novo igual, chame a sessão |
| `sobrou o banco temporário <banco>__rest ... (outra restauração em andamento nele?)` | A restauração da execução cuja conexão caiu ainda roda no Docker | Espere alguns minutos (`docker ps` mostra um container `genesis-genesis-backup-run-...` enquanto ela roda) e rode de novo |
| `servidores_banco tem servidor(es) ativo(s) fora do genesis-postgres` | Há outro servidor de banco cadastrado (passo 5) | Veja "Outro servidor ativo em `servidores_banco`", abaixo |
| `migração do controle falhou` ou `migração de empresa falhou` (passo 7) | Uma migração do banco não passou | Rode de novo (pula os bancos, refaz a implantação). Se repetir, chame a sessão com as linhas do passo 7 |
| `implantação de <versão> falhou (não ficou saudável em 240s)` | A API nova não subiu | Rode de novo; se repetir, chame a sessão com a saída de `bash /opt/genesis/releases/<versão>/implantar.sh logs` |
| `ATENÇÃO: o bucket do Google não respondeu` ou `a cópia dos arquivos terminou com falha` (passo 6) | Fotos e XMLs antigos não vieram (ou parte deles) | Nada na hora: a rotina segue. Depois, "Copiar os arquivos depois" |
| `ATENÇÃO: o primeiro backup local falhou` (passo 8) | A migração está feita; só o backup não | `bash /opt/genesis/implantar.sh backup agora` (e `backup estado`) |
| `a migração do Cloud SQL já foi concluída` | Já terminou numa execução anterior | Nada a fazer: confira o passo 5 |

O estado da migração, a qualquer momento: `bash /opt/genesis/releases/<versão>/implantar.sh estado` diz
`migração do banco pendente` (não começou), `migração do banco pela metade` (começou e não terminou: rode de novo) ou
`Migração do Cloud SQL: concluída em ...`.

**Se parar no meio** (um `ERRO:`, a conexão caiu, Ctrl+C): corrija a causa que a mensagem diz e rode **o mesmo
comando** de novo. Ele não gera outro `genesis-servicos.env` (o da execução anterior tem uma marca na primeira linha),
pula os bancos que já estão restaurados por inteiro ("restaurado numa execução anterior": um banco só ganha o nome
final no último instante da restauração, então um banco com o nome final está completo) e refaz o resto. Uma
restauração que parou pode deixar o banco temporário `<banco>__rest`: a execução seguinte o apaga antes de recomeçar
aquele banco. Enquanto a migração não termina, o `implantar` (e o vigia) recusam com `migração do banco pela
metade`, para ninguém implantar por cima de uma restauração incompleta. Depois que ela termina, rodar o
`migrar-banco` de novo só diz que já foi concluída.

- **Sempre as cópias do mesmo dia.** A primeira execução anota o dia das cópias no `genesis-servicos.env`. Rodar de
  novo com a pasta de outro dia recusa sem mudar nada (`esta migração começou com as cópias de AAAA-MM-DD`): os bancos
  já restaurados ficariam do primeiro dia e os outros viriam do segundo, com o controle (usuários, empresas) de um dia
  e parte das empresas de outro. Com a pasta-mãe `/root/genesis-resgate`, ele escolhe sozinho o dia anotado, mesmo
  que exista um mais novo.
- **Recomeçar com as cópias de outro dia** (só se as do primeiro dia não servem, por exemplo um dump que passa no
  sha256 e não restaura): os bancos restaurados com o primeiro dia têm de ser apagados antes. A API está fora do ar
  durante toda a migração, então nada foi gravado neles; as cópias originais continuam na pasta do resgate. Para ver
  quais existem e apagar cada um:

  ```bash
  echo "select datname from pg_database where datname like 'genesis%' order by 1" | docker exec -i genesis-postgres psql -U postgres -At
  echo 'drop database "genesis_control" with (force)' | docker exec -i genesis-postgres psql -U postgres   # um por banco
  bash /opt/genesis/releases/<versão>/implantar.sh migrar-banco /root/genesis-resgate/<outro dia> --recomecar-outro-dia
  ```

  Com a opção, o passo 4 confere que não sobrou o `genesis_control` nem um `genesis_emp_*` (se sobrou, recusa e diz
  quais, sem restaurar nada) e só então anota o dia novo e restaura tudo dele. Um `<banco>__rest` que sobrou não
  precisa ser apagado à mão.
- **Outro servidor ativo em `servidores_banco`** (`servidores_banco tem servidor(es) ativo(s) fora do
  genesis-postgres`): o passo 5 troca o host só das linhas que apontavam para o host do `DATABASE_URL` antigo
  (normalmente `genesis-cloudsql-proxy`). Se sobrar outra linha ativa (um servidor cadastrado à mão, ou a linha
  `padrao` com outro host), a migração para ali, antes dos arquivos e da implantação: no passo 7 a migração das
  empresas pararia nas empresas desse servidor (o host não existe na VPS) e ela ficaria pela metade a cada execução.
  Neste momento o `genesis-backup` está parado e o `/opt/genesis/implantar.sh` ainda é o da versão do Cloud SQL, então
  fale direto com o `genesis-postgres`:

  ```bash
  echo "select nome, host, porta from servidores_banco where excluido_em is null" | docker exec -i genesis-postgres psql -U postgres -d genesis_control
  # se as empresas dele estão nas cópias (os genesis_emp_<codigo>.dump da pasta), aponte-o para o banco da VPS:
  echo "update servidores_banco set host = 'genesis-postgres', porta = 5432 where nome = '<nome>' and excluido_em is null" | docker exec -i genesis-postgres psql -U postgres -d genesis_control
  ```

  e rode o mesmo comando de novo. Se o servidor é mesmo outro (outro PostgreSQL, alcançável da VPS) e deve continuar
  assim, rode com `--manter-outros-servidores`: aí o passo 5 só avisa.

**`--sem-arquivos`**: pula a cópia dos arquivos (o passo 6). Use se o bucket do Google não responde e você não quer
esperar; sem ele, a migração tenta, avisa se o Google não responder e segue do mesmo jeito.

**Recusas do passo 1** (nada muda): a pasta sem o `manifesto.json` (nem numa subpasta `AAAA-MM-DD`), um dump com o
sha256 diferente do manifesto (cortado na cópia ou de outro dia), um nome de arquivo com caminho, o backup do dia com
falhas (use a pasta de outro dia), sem o `genesis_control`, a pasta de um dia com o manifesto de outro, numa execução
seguinte a pasta de um dia diferente do anotado na primeira (veja "Sempre as cópias do mesmo dia"), sem o
`genesis-google.env`, um `genesis-servicos.env` que não veio do `migrar-banco` (a VPS já está no banco local), o
volume do banco já com um banco e sem o `genesis-servicos.env` (restaure o arquivo do cofre), sem os segredos do
`instalar.sh` (rode o `instalar.sh` da versão), o script rodado de fora da pasta da versão ou a versão do tempo do
Cloud SQL.

### Copiar os arquivos depois

Se o passo 6 avisou (o Google não respondeu, ou algum arquivo falhou) e o bucket do Google voltar a responder, a
cópia se repete à mão; ela pula o que já está no destino com o mesmo tamanho. As `ORIGEM_*` vão por um arquivo 600,
nunca na linha de comando:

```bash
cd /opt/genesis
(umask 077; sed -n 's/^ARMAZENAMENTO_/ORIGEM_/p' segredos/genesis-google.env > /root/origem-copia.env)
docker compose run --rm --no-deps -T --env-from-file /root/origem-copia.env genesis-backup copiar-bucket
rm -f /root/origem-copia.env
```

## Backup (I1b)

O container `genesis-backup` faz um **backup lógico diário** de todos os bancos e guarda no bucket `genesis-arquivos`
do `genesis-armazenamento` (o S3 da própria VPS), separado dos arquivos da aplicação pelo prefixo `backups/`. Desde
o BV-B8 o backup entra com a **chave raiz** do RustFS (as `RUSTFS_*` do `genesis-armazenamento.env`, que o Compose
passa só a ele e ao próprio RustFS), e a API com a chave dela, que **não** lê, grava nem apaga nada em `backups/`
além de ler o `backups/estado.json` ([Banco e arquivos na VPS](#banco-e-arquivos-na-vps)): uma API comprometida não
apaga os backups nem desliga o versionamento. É a cópia dos dados que temos (o PostgreSQL da VPS não tem outra), e sozinha
ela fica **na mesma VPS**; a cópia diária cifrada fora dela, no Backblaze B2, é a [Cópia fora da VPS](#cópia-fora-da-vps)
(banco-na-vps BV-B5), que você liga uma vez. Até ligá-la,
[baixe uma cópia de vez em quando](#baixar-uma-cópia-para-fora-da-vps). Até o banco na VPS, o banco era o Cloud SQL
(a instância de teste grátis recusou os backups automáticos) e o bucket era o do Google Cloud Storage, com a chave HMAC
do `genesis-google.env`.

**Como funciona.** Todo dia às **04:30 de Brasília** (`BACKUP_HORARIO` no `/opt/genesis/.env`; fora do pico), o
container:

1. lista os bancos no servidor (o `genesis_control` e todo `genesis_emp_<código>`);
2. faz o `pg_dump --format=custom` de cada um, um por vez, no `genesis-postgres`, com o cliente do PostgreSQL 18 (a
   mesma versão do servidor), num volume em disco (`genesis-backup-trabalho`);
3. envia cada arquivo para `backups/AAAA-MM-DD/<banco>.dump` (com o sha256 nos metadados) e apaga o local;
4. grava `backups/AAAA-MM-DD/manifesto.json` (tamanho e sha256 de cada arquivo, falhas, versão do `pg_dump`) e
   `backups/estado.json` (último backup e último sucesso: é o que o painel do monitoramento mostra);
5. se tudo deu certo, aplica a retenção: apaga os dias que estão **ao mesmo tempo** fora dos 14 mais recentes
   guardados e fora dos últimos 14 dias do calendário (`BACKUP_RETENCAO_DIAS`). Um backup que falhou nunca apaga nada,
   e uma semana de falhas não apaga os dias bons que restaram. O bucket tem **versionamento** (ligado pelo
   `garantir-bucket` de cada implantação, com as versões antigas guardadas 90 dias): um `DELETE` comum ou uma
   sobrescrita só transformaria o dump em versão antiga, então a retenção apaga **cada versão** dos dias vencidos e
   também as versões antigas que sobraram em `backups/` (de um `backup agora` repetido e do `estado.json`). Um
   `DELETE` que falha aparece no log como `FALHOU` (o dia continua no bucket e entra na retenção do dia seguinte).

Cada linha do log (`docker logs genesis-backup`) diz o banco, o tamanho e o sha256, ou `FALHOU` com o motivo. Uma
falha num banco não impede os outros; o dia fica com `status: falhou` no manifesto e no `estado.json`. O manifesto
sobe antes do `estado.json`: se ele não subir, o dia é falha (sem manifesto, ele não é restaurável) e o painel mostra
`falhou`. Rodar `backup agora` no mesmo dia substitui os arquivos do dia (a versão anterior sai na retenção desse
backup).

**Quanto tempo os dumps ficam guardados, de verdade.** Os 14 dias da retenção; se a retenção falhar ou o container
parar, as regras de ciclo de vida que o `garantir-bucket` aplica no bucket (versões antigas em `backups/` saem com 1
dia, as outras com 90, e o envio em partes abandonado com 1 dia) limitam o que sobra. Os dumps ficam no volume
`genesis-objetos`, no disco da VPS: o `implantar.sh estado` mostra quanto ele ocupa e o disco livre. (No bucket do
Google eram até ~21 dias, com o *soft delete* de 7 dias dele.)

**O que olhar.** `implantar.sh estado` mostra o último backup e o último sucesso, e o `docker logs genesis-backup` o
detalhe. O container só fica `unhealthy` no `docker ps` se o agendador parar (um backup com falha não muda a saúde:
travaria o `up --wait` da implantação). O Hermes vê o resultado em `ultimo_backup` do `/api/saude/detalhada`; a regra
é: **avisar se `status` não for `ok` ou se `data` tiver mais de 26 h** (a da cópia fora da VPS está em
[Monitoramento](#monitoramento-hermes-i1b)).

**Segurança.** O bucket fica no `genesis-armazenamento`, que não tem porta aberta nem está na rede `proxy`: só a API,
a tarefa e o backup (pela rede interna) e o nginx do ERP (só o GET assinado de um objeto) chegam nele, e a URL
assinada que a API gera nunca aponta para `backups/`. **Na VPS**, os dumps **não** têm uma cifra nossa por cima (quem
entra na VPS como root já lê o banco) e ficam na mesma máquina que ele: protegem contra erro, banco apagado e
corrupção, **não** contra a perda da VPS. Contra ela existe a [Cópia fora da VPS](#cópia-fora-da-vps), que sai daqui
já cifrada.
Quem lê o bucket lê os dados de todas as empresas: as chaves ficam só na VPS (`segredos/`, root 600).

**Bucket do Google (histórico).** No tempo do Cloud SQL, as regras de ciclo de vida do bucket do Google foram
aplicadas pelo dono no Cloud Shell em 10/11/2026 (as versões antigas em 90 dias, as de `backups/` no dia seguinte, os
dumps atuais com mais de 30 dias e o envio em partes abandonado). O bucket continua no Google como estava (nada é
apagado nem alterado: D161); a migração só lê dele.

### Cópia fora da VPS

Se a VPS se perder inteira (disco, conta invadida, erro de operação), a loja volta com os dados da madrugada: todo dia,
depois do backup das 04:30, uma cópia **cifrada na VPS** dos bancos e dos arquivos vai para um bucket privado do
**Backblaze B2** (D163, D180..D274; banco-na-vps BV-B5). Enquanto você não a liga, tudo funciona como antes e o
`implantar.sh estado` diz `cópia fora da VPS: desligada`.

**O que vai e por quanto tempo.**

| No bucket | O que é | Prazo |
|---|---|---|
| `diarios/AAAA-MM-DD/` | Os bancos do dia (`<banco>.<conjunto>.dump.age`; o conjunto muda se o dia for refeito) e, por último, o `manifesto.json.age` (sem ele, o dia não está completo) | 30 dias, mais 30 ocultos |
| `mensais/AAAA-MM/` | A primeira cópia de cada mês (e outra, se você trocar a chave de abrir) | 12 meses, mais 180 dias ocultos |
| `arquivos/<impressão>/emp/...` | Os arquivos das empresas (fotos, XMLs de fornecedor, planilhas), só os novos a cada dia. A `<impressão>` (16 letras e números) diz com qual chave foram fechados: com uma chave nova, todos vão de novo | sem prazo (180 dias depois de ocultos ou trocados) |
| `conferencia/` | O arquivo pequeno do `testar` | 1 dia, mais 1 oculto (a trava segura os 30) |

Ficam de fora os relatórios exportados (`emp/<código>/relatorios/`, vencem em 7 dias e se refazem) e os segredos de
`/opt/genesis/segredos` (continuam no seu cofre). Um arquivo apagado no ERP não é apagado lá fora.

**As duas chaves, e por que são duas.**

- A **chave do Backblaze** (na VPS, em `segredos/genesis-copia-externa.env`) só alcança esse bucket e **não apaga**. Mas
  quem invadir a VPS e a pegar pode **ocultar** as cópias ou gravar outras por cima: a versão de antes continua no
  Backblaze por um prazo, 30 dias nas diárias e 180 nas mensais e nos arquivos, contados de quando foi ocultada. É esse o tempo
  para agir ([Se a VPS foi invadida](#se-a-vps-foi-invadida)). A VPS confere todo dia se o que está lá é o que ela enviou e
  avisa; mas quem invade a VPS pode calar o aviso dela, e por isso o ensaio dos 3 meses fica no **seu** calendário. A trava do bucket (Object Lock) garante que nem a
  chave mestra apaga uma versão com menos de 30 dias.
- A **chave de abrir as cópias** (começa com `AGE-SECRET-KEY-1`) fica **só com você**: a VPS tem apenas a parte
  pública, que fecha e não abre. **Quem perder essa chave não abre as cópias, nem nós.** Por isso ela vai para o cofre e
  para uma via impressa.

O Backblaze vê os nomes (o código da empresa, o nome do banco, as datas, o tamanho, o tipo e o hash de cada arquivo),
nunca o conteúdo. Dados de um cliente anonimizado no ERP continuam, cifrados, nas cópias antigas até elas vencerem (até
~18 meses).

#### Ligar a cópia (uma vez, uns 20 minutos)

Depois do merge do BV-B5 e com a versão nova no ar. Nenhuma chave passa pelo chat.

1. **A conta.** Em `backblaze.com`, crie a conta do **B2 Cloud Storage** com um e-mail da empresa. A região é escolhida
   no cadastro e **não muda depois**. Ligue a verificação em duas etapas (em *My Settings*) e guarde a senha no cofre.
2. **A chave mestra.** No site, em **Application Keys**, clique em **Generate New Master Application Key**. Aparecem o
   `keyID` e a `applicationKey`, esta uma vez só: deixe a página aberta. Nunca a cole no chat, em e-mail nem na VPS.
3. **O bucket e a chave limitada.** No Windows, abra o **PowerShell** e cole:

   ```powershell
   irm https://raw.githubusercontent.com/KhauanG/GenesisPDV-ERP/main/infra/producao/backup/preparar-b2.ps1 | iex
   ```

   Ele pergunta o `keyID` e a `applicationKey` da chave mestra (que não aparece ao colar) e um nome para o bucket:
   invente um que ninguém tenha, só com letras minúsculas, números e hífen. No fim mostra **quatro valores**: endereço,
   bucket, identificação da chave (`<ID_DA_CHAVE>`) e chave. Deixe a janela aberta até o passo 6.
4. **Na VPS**, como root, rode e cole os quatro valores, um por vez:

   ```bash
   bash /opt/genesis/implantar.sh copia-externa configurar
   ```

5. Ele mostra a **chave de abrir as cópias** uma vez. Guarde-a no cofre com o nome "Genesis: chave de abrir as cópias" e
   **imprima uma via** para um lugar seguro fora da loja. Ele limpa a tela e pede a chave de volta: copie-a **do
   cofre** (é a prova de que ficou guardada; ela não aparece ao colar). Só depois disso, e de um teste no Backblaze, a
   configuração é gravada.
6. Espere `cópia fora da VPS funcionando`. A primeira cópia demora mais, por causa das fotos; se a janela cair, ela
   continua sozinha na hora seguinte. Copie para o cofre o arquivo da configuração (`cat
   /opt/genesis/segredos/genesis-copia-externa.env` no terminal; nunca em chat) e feche o PowerShell.
7. **O ensaio** (baixa a última cópia, confere que ela é a do backup desta VPS, abre com a sua chave, restaura ao lado em
   bancos `_ensaio` e os apaga; depois abre a última cópia mensal e alguns arquivos das empresas; não mexe nos dados da
   loja):

   ```bash
   bash /opt/genesis/implantar.sh copia-externa ensaiar
   ```

   Na primeira vez, prove também o `--ate` (o que recupera cópias ocultadas), trocando `<hoje>` pela data (AAAA-MM-DD),
   e apague a pasta (são os bancos abertos):

   ```bash
   bash /opt/genesis/implantar.sh copia-externa baixar <hoje> /root/prova-ate --ate <hoje> && rm -rf /root/prova-ate
   ```

   Repita a cada **3 meses** e ponha isso **no seu calendário** (o do celular serve), agora, com repetição: o `implantar.sh
   estado` também lembra, mas só para quem olha, e uma VPS invadida pode não lembrar. O prazo importa: o que alguém trocar
   nas mensais e nos arquivos se recupera por 180 dias. **Só com este ensaio verde a cópia está valendo**; até lá
   continue [baixando uma à mão](#baixar-uma-cópia-para-fora-da-vps). Se algo falhar, mande à sessão as linhas do
   `ERRO:`, nunca as chaves.

**Custo.** Grátis até 10 GB; depois, US$ 0,005 por GB por mês (conferido em 24/12/2026). O sistema avisa ao passar de
8 GB, contando as versões ocultas. No site, em **Caps & Alerts**, dá para pôr um limite de gasto; sem cartão, o B2
recusa o envio acima do grátis e a cópia aparece como falha.

**Sem o PowerShell (plano B, pelo site).** Crie o bucket **Private** com *Object Lock* ligado e a retenção padrão
*Compliance* de 30 dias; em *Lifecycle Settings*, regras por prefixo: `diarios/` (oculta em 30, apaga 30 depois),
`mensais/` (365 e 180), `arquivos/` (só apaga 180 depois de oculto) e `conferencia/` (1 e 1); e uma *Application Key*
**Read and Write** presa a esse bucket. Essa chave talvez possa apagar (o site não deixa escolher): o `configurar`
avisa, e a trava segura os últimos 30 dias.

#### Os comandos

`bash /opt/genesis/implantar.sh copia-externa ...` (não param nem atrasam uma implantação):

| Comando | O que faz |
|---|---|
| `configurar` | Pergunta os quatro valores e a chave de abrir, testa e grava. De novo: troca a chave do Backblaze (Enter mantém cada valor) e, se você pedir, a de abrir (as cópias de antes continuam pedindo a antiga: guarde as duas). Com a chave do Backblaze trocada, ele diz qual apagar no site: a anterior vale até você apagá-la |
| `testar` | Envia um arquivo pequeno, lê de volta e lista; confere se a chave é só desse bucket e avisa se ela apaga ou se falta a trava |
| `agora` | Faz a cópia já (o que falta; o que já foi não vai de novo) |
| `estado` / `listar` | A última cópia, o espaço usado e o último ensaio / os dias e meses que estão lá |
| `ensaiar` | O ensaio dos 3 meses: o último dia restaurado ao lado, a última mensal e alguns arquivos abertos. Recusa uma cópia que não é a do backup desta VPS; as de datas futuras (forjadas) ele ignora e avisa |
| `baixar <AAAA-MM-DD\|AAAA-MM> <pasta>` | Baixa e abre um dia ou um mês numa pasta nova, no formato do `restaurar --pasta` |
| `baixar-arquivos` | Devolve ao armazenamento da VPS os arquivos que faltam nele (os fechados com a chave que você colar), na versão que esta VPS enviou, mesmo que alguém a tenha trocado ou ocultado lá fora. Um que não abre ou não confere conta como falha e os outros seguem. Numa VPS refeita não há com o que comparar: vem o que está lá (depois de uma invasão, use o `--ate`) |
| `--ate AAAA-MM-DD` no fim do `listar`, do `baixar` e do `baixar-arquivos` | As cópias como estavam lá fora no fim desse dia (ou `AAAA-MM-DDTHH:MM`, horário de Brasília), mesmo que alguém as tenha ocultado ou trocado depois |

Quando a cópia falha, o backup da VPS continua `ok` e a implantação não para: ela tenta de novo a cada hora, sem
começar das 17h à meia-noite, e leva também os dias que ficaram para trás e ainda estão na VPS (14), do mais novo para o
mais velho. O que já chegou inteiro não vai de novo, e o backup das 04:30 nunca espera por ela: uma cópia que passa do
tempo é encerrada e continua depois.

#### Se der errado

| O que aparece | O que é | O que fazer |
|---|---|---|
| `chave recusada ou limite do Backblaze` (HTTP 401 ou 403) | A chave foi apagada ou trocada no site, ou passou do grátis sem cartão | Veja o espaço e o *Caps & Alerts* no site; para outra chave, rode o `preparar-b2.ps1` com o **mesmo** bucket e o `configurar` de novo |
| `esta chave não é só do bucket` | Foi colada a chave mestra | Use os quatro valores que o `preparar-b2.ps1` mostrou; a mestra nunca vai para a VPS |
| `sem resposta de ...` | Internet da VPS ou Backblaze fora do ar | Nada: ela tenta de novo sozinha. Mais de um dia: `copia-externa testar` e mande o `ERRO:` |
| `falta a variável ... no genesis-copia-externa.env` | O arquivo ficou pela metade | `copia-externa configurar` de novo |
| `nenhum dia novo lá fora há mais de 48 h` | A última que deu certo está velha | `copia-externa agora` e olhe o motivo |
| `perto dos 10 GB grátis do Backblaze` (a partir de 8 GB) | Perto do limite grátis | Ponha um cartão com limite de gasto, ou fale com a sessão |
| `cópia(s) trocada(s)`, `ocultada(s)`, `sumiram`, `objeto(s) lá fora que esta VPS não gravou`, `não é mais a que foi enviada` ou `não são mais as que foram enviadas` (também quando só o tamanho mudou lá fora; a rodada falha uma vez; o `estado` repete por 30 dias) | Alguém mexeu nas cópias lá no Backblaze: o sistema nunca apaga nem troca nada sem saber. O que ainda está na VPS já foi enviado de novo | Se não foi você, trate como invasão: [Se a VPS foi invadida](#se-a-vps-foi-invadida) |
| `o registro do que foi enviado sumiu do bucket da VPS` | Alguém apagou, na VPS, a lista do que ela enviou; tudo vai de novo | Se não foi você, trate como invasão |
| `há cópias lá fora de datas que ainda não chegaram` (o ensaio continua, com o dia e o mês de verdade) | Alguém gravou lá uma cópia com data futura, para se passar pela mais nova. O ensaio não a usa e nada dela foi restaurado | Se não foi você, trate como invasão. Não precisa apagá-la (a trava nem deixa, por 30 dias): as regras de prazo do bucket a ocultam e depois a apagam sozinhas |
| `FALHOU emp/...: a versão que está lá fora não foi enviada por esta VPS` ou `não é o que esta VPS enviou`, no `baixar-arquivos` | O arquivo foi trocado lá fora; o trocado não entrou na VPS | Repita com `--ate` e uma data anterior à troca, e trate como invasão |
| `arquivo(s) lá fora que esta VPS nunca enviou foram ignorados`, no `baixar-arquivos` | Alguém gravou arquivos com nomes que a VPS não conhece; não entraram nela | Trate como invasão. Se faltar algum arquivo no ERP, fale com a sessão |
| `o registro do que esta VPS enviou sumiu do bucket dela`, no `baixar-arquivos` | Sem essa lista não dá para saber quais arquivos lá fora são os da VPS. Nada foi gravado | Trate como invasão |
| `o ensaio FALHOU: ... não é a do backup desta VPS`, `não é a que esta VPS enviou` ou `não é o arquivo da VPS` | A cópia de fora não é a que a VPS mandou. Nada dela foi restaurado, e nenhum banco ficou | Se o backup do dia foi refeito há pouco, rode `copia-externa agora` e repita. Se continuar, trate como invasão |
| `o ensaio parou: a VPS não tem o backup do dia ...` | Não há com o que comparar (VPS refeita há pouco, por exemplo) | `implantar.sh backup agora`, depois `copia-externa agora`, e repita |
| `o CREATE DATABASE do dump ... fora do formato esperado` | O arquivo do banco não foi feito pelo `pg_dump` desta instalação: estragado ou forjado. Nada foi criado | Não insista nessa cópia: use outra data e mande a linha à sessão |
| `esta chave não abre esta cópia` ou `esta chave não abre nenhum arquivo lá fora` | Colou outra chave, ou a cópia é de antes de trocá-la | Use a que valia na data da cópia |
| Perdi a chave de abrir | As cópias já feitas não abrem mais | `copia-externa configurar`, responda `n` em "Manter a mesma?": nasce outra. A cópia seguinte (o próprio `configurar` já começa uma) envia de novo, com a chave nova, os dias que ainda estão na VPS (até 14), a cópia do mês e **todos** os arquivos: demora como a primeira vez. Só os meses anteriores ficam perdidos. Rode o `ensaiar` no mesmo dia. Os arquivos fechados com a chave perdida continuam ocupando espaço: apague a pasta antiga de `arquivos/` no site quando o `ensaiar` passar |

#### Se a VPS foi invadida

Vale também se a chave do Backblaze vazou. **O prazo conta**: o que foi ocultado ou trocado some do Backblaze em 30 dias
(diárias) ou 180 (mensais e arquivos). Chame a sessão e faça, nesta ordem, do **seu computador** (não da VPS):

1. **Corte o acesso.** Rode o `preparar-b2.ps1` com o **mesmo** bucket: ele cria outra chave, mostra as `genesis-vps-*` que
   ainda valem e pergunta se apaga: responda `s`. (Pelo site: **Application Keys**, *Delete Key* em cada
   `genesis-vps-*`.) Guarde os valores novos no cofre. Troque também a senha da conta, se ela passou pela VPS.
2. **Pare o relógio.** No site, em **Buckets** › *Lifecycle Settings* do bucket, escolha **Keep all versions** (sem regra
   nenhuma). Assim nada do que foi ocultado é apagado enquanto você recupera. Só faça isto depois do passo 1: o
   `preparar-b2.ps1` recusa um bucket com regras diferentes.
3. **Escolha uma data de antes da invasão** e recupere numa VPS **nova**, pelo roteiro de
   [A VPS perdida](#restaurar), com `--ate <data>` no `listar`, no `baixar` e no `baixar-arquivos`. Não use uma cópia
   feita depois da invasão, mesmo que abra: a cifra esconde o conteúdo, mas **não prova quem fechou** (a VPS invadida
   tem a chave que fecha, e um dia forjado abre com a sua chave). Nem o `baixar` nem o `restaurar --pasta` têm com o que
   comparar numa VPS nova: a data de antes é a sua garantia, porque o que está dentro de um dump forjado roda no banco.
4. **Chave de abrir nova.** Na VPS nova, no ar, rode o `configurar` com os valores do passo 1 e responda `n` em "Manter a
   mesma?": as cópias feitas daqui em diante só abrem com ela, e uma forjada com a chave antiga não se mistura.
   Guarde a antiga também (as cópias de antes da invasão pedem ela).
5. **Religue os prazos.** Com a VPS nova recuperada, faça `backup agora`, `copia-externa agora` e o `ensaiar`, e ponha de
   volta no site as quatro regras do plano B acima. As cópias que o invasor gravou com data futura não travam o
   `ensaiar` (ele só avisa) e somem com as regras: ocultadas 30 dias (`diarios/`) ou 365 (`mensais/`) depois de
   gravadas. Se quiser tirá-las da vista antes, no site, em **Browse Files**, use *Hide* no `manifesto.json.age` de cada
   data futura (só esconde; a trava não deixa apagar nos primeiros 30 dias). Se o `ensaiar` falhar por outro motivo,
   mande a mensagem à sessão, mas não deixe o bucket sem regras por causa dele: depois de recuperado o que você
   precisava, sem elas ele só cresce.

### Baixar uma cópia para fora da VPS

A reserva da [Cópia fora da VPS](#cópia-fora-da-vps), que vale enquanto ela não estiver ligada **e** com o ensaio
verde: uma vez por semana (ou antes de mexer na VPS) baixe o backup do dia para uma
pasta do root e de lá para o seu computador. No terminal da VPS, como root:

```bash
D=$(docker exec genesis-backup date +%F)
install -d -m 700 /root/genesis-copias && install -d -m 700 -o 70 -g 70 /root/genesis-copias/$D
cd /opt/genesis && docker compose run --rm --no-deps -T -v /root/genesis-copias/$D:/saida -e DIA=$D \
  --entrypoint bash genesis-backup -c 'source /usr/local/bin/genesis-backup && usar_chave_raiz && preparar_bucket || exit 1
  chaves=$(listar_chaves "backups/$DIA/") || { echo "ERRO: o bucket não respondeu (mensagem acima)." >&2; exit 1; }
  [ -n "$chaves" ] || { echo "ERRO: o dia $DIA não está no bucket." >&2; exit 2; }
  for k in $chaves; do baixar "$k" "/saida/${k##*/}" || exit 1; done && echo "OK: dia $DIA baixado."'
chown -R root:root /root/genesis-copias/$D && ls -l /root/genesis-copias/$D
```

O certo: a linha `OK: dia <dia> baixado.` e a pasta com o `manifesto.json` e um `.dump` por banco (o mesmo formato do
resgate, que o `restaurar --pasta` lê). O `usar_chave_raiz` faz o comando ler com a chave raiz do RustFS, como o
próprio backup (desde o BV-B8 a chave do `genesis-servicos.env` é a da API, que não lê `backups/`). O `D` é o dia de hoje: antes das 04:30, troque pelo de ontem
(`bash /opt/genesis/implantar.sh backup listar` mostra os dias guardados). Os dois jeitos de dar errado são diferentes:

- `ERRO: o dia <dia> não está no bucket.` (a pasta fica vazia): o dia escolhido não tem backup; escolha outro pela
  lista do `backup listar`.
- `ERRO: o bucket não respondeu (mensagem acima).`, com uma linha `curl: ...` logo antes (por exemplo, sem conexão ou
  `403`): o `genesis-armazenamento` está fora do ar ou as chaves não batem, e **nenhum** backup está sendo lido. Não
  troque de dia: confira `bash /opt/genesis/implantar.sh estado` e mande à sessão a mensagem (nunca o conteúdo dos
  arquivos de `/opt/genesis/segredos`).

Num erro no meio do download (`ERRO`/`curl` sem o `OK:` no fim), a pasta pode ter só parte dos arquivos: apague-a
(`rm -rf /root/genesis-copias/<dia>`) e rode de novo. Depois, do PowerShell do seu
computador (se você entra como root): `scp -r root@<IP_DA_VPS>:/root/genesis-copias/<dia> .`, e guarde junto com os
segredos do cofre (os dumps têm os dados de todas as empresas: não deixe numa pasta compartilhada). Apague as pastas
antigas de `/root/genesis-copias` de vez em quando (`rm -rf /root/genesis-copias/<dia>`).

### Restaurar

A restauração **nunca escreve por cima** de um banco que existe: ela cria o banco (com a mesma codificação e a
colação ICU `pt-BR` do original, lidas do próprio dump), confere o sha256 do arquivo com o manifesto e restaura com
`pg_restore --no-owner --no-acl`. Os privilégios da role de runtime de cada empresa voltam com o `migrar-empresas`.
As extensões do provedor que o servidor de destino não oferece ficam de fora, com um aviso no log: o Cloud SQL cria
a `google_vacuum_mgmt` (esquema e extensão) em todo banco, o `pg_dump` a leva para o backup e o próprio Cloud SQL não
deixa recriá-la ("Could not open extension control file"); sem esse filtro a restauração parava no primeiro erro
(achado no primeiro ensaio de restauração, 04/11/2026). **O banco com o nome pedido só aparece quando a restauração
terminou:** ela restaura num banco temporário `<nome>__rest` (com um comentário de "restauração em andamento") e, no
fim, o renomeia de uma vez. Se ela falha no meio, ou é interrompida (Ctrl+C, `docker stop`, sessão SSH caída), para
o `pg_restore`, apaga o temporário e diz isso no log; se o processo for morto à força (VPS reiniciada) ou o `drop`
falhar, o temporário que sobrou é apagado pela próxima restauração antes de começar (o sufixo `__rest` é reservado a
ela). Um banco que já existia nunca é tocado: a restauração recusa e sai com o código 4. Para tentar de novo, corrija
a causa e **peça só o que faltou**: com um banco, o mesmo comando; com `todos`, os que já terminaram ficam no servidor
e repetir o `todos` é recusado neles, então o log da falha lista os bancos que faltam e o comando de cada um
(`backup restaurar <dia> <banco> [--pasta ...]`).
É preciso o `segredos/genesis-app.env` original: a `CHAVE_MESTRA` decifra a senha das roles das empresas guardada no
`genesis_control` (por isso a cópia dele no cofre de senhas, Passo 5).

**Uma empresa voltando a ontem** (ex.: alguém apagou dados): restaure ao lado, confira e só então troque.

```bash
/opt/genesis/implantar.sh backup listar                              # escolha o dia
/opt/genesis/implantar.sh backup restaurar 2026-11-10 genesis_emp_1001 --como genesis_emp_1001_restauro
# conferir os dados em genesis_emp_1001_restauro; para trocar (com a empresa sem uso, ex.: de madrugada):
docker stop genesis-api
/opt/genesis/implantar.sh backup psql postgres \
  -c 'alter database genesis_emp_1001 rename to genesis_emp_1001_antigo' \
  -c 'alter database genesis_emp_1001_restauro rename to genesis_emp_1001'
/opt/genesis/implantar.sh tarefa migrar-empresas                     # privilégios da role da empresa no banco novo
/opt/genesis/implantar.sh tarefa pos-restauracao --empresa 1001      # os caixas voltam a receber o ERP (abaixo)
docker start genesis-api
```

Apague o `_antigo` só depois de conferido:
`implantar.sh backup psql postgres -c 'drop database genesis_emp_1001_antigo'`.

**O `pos-restauracao`, depois de restaurar o banco de uma empresa** (F3-B71; README da API › decisões 295 e 296). O banco
voltou no tempo, os caixas não: cada um guarda até onde já recebeu da nuvem (o cursor) e só pede o que vem depois. Sem
o comando, o que o ERP mudar depois da restauração ganha um número de versão abaixo do que o caixa já viu e **não desce**
(o preço novo não chega ao caixa), e a numeração das vendas e dos vales pode repetir um número já usado. Com a API
**parada** (`docker stop genesis-api` antes: com o container `genesis-api` rodando, o `implantar.sh` recusa e não faz
nada; e o comando confere, antes de começar e antes de cada passo, que a API não está conectada ao banco da empresa,
saindo com o código 1 se estiver; essa segunda conferência sozinha não bastaria, porque a API ligada sem movimento fica
sem conexão com o banco), ele: (1) salta a sequência de versões da empresa um bilhão acima da maior entre a restaurada,
a que as execuções anteriores do comando deixaram (anotada no banco de controle, que a restauração só da empresa não
volta: restaurar o mesmo backup da empresa de novo continua seguro **só enquanto o `genesis_control` não é
restaurado**; no roteiro "Tudo" e na VPS perdida, as marcas de depois do backup se perdem, veja lá) e o cursor que os caixas ativos informaram (um cursor absurdo,
acima da sequência mais o salto, é ignorado e contado na saída; se o salto passaria do maior número seguro, recusa sem
mudar nada: chame a sessão); (2) "toca" todas as linhas
que descem aos caixas, em lotes de 500, sem mudar o conteúdo (só a versão; dos vales e do status das vendas, só os dos
últimos 90 dias, a janela do caixa); (3) acerta a numeração de cada caixa no maior entre o valor restaurado, os números
das vendas e dos vales gravados e o último que o caixa informou (os dois dentro da margem da numeração; o heartbeat e o
envio seguintes completam); no caixa 00 de cada loja (o dos vales e das vendas do ERP, que nenhum caixa informa), mais
uma folga de 10.000 números acima do maior conhecido (o do banco e o que as execuções anteriores anotaram), para o ERP
não repetir o número de um vale ou de uma venda que emitiu depois do backup e o cliente tem no papel; (4) pede
`ressincronizar` a cada caixa ativo ou em desativação. Pode rodar de novo (o resultado é o mesmo, fora o caixa 00, que
ganha a folga de novo a cada execução: uma lacuna de números, nunca um número repetido) e só imprime contagens. Depois, os caixas reenviam sozinhos as vendas e os eventos que a nuvem não tem (eventos
idempotentes) e baixam o cadastro inteiro de novo, com a nuvem vencendo; o caixa do 0.13.0 em diante aceita as
versões novas sem atualização. **Limite conhecido:** um cadastro criado no ERP **depois** do backup não existe mais na
nuvem, mas continua no caixa até a sombra do catálogo (F3-B68): nesse intervalo, recriar o produto no ERP deixa dois no
caixa com o mesmo código (chame a sessão antes de recriar). Sem o comando (uma restauração feita antes dele), o caixa
desde a 0.16.1 percebe a nuvem restaurada (o teto abaixo do cursor) e baixa o fluxo do zero sozinho, com a nuvem
vencendo e o que ainda não subiu preservado (o vale e o orçamento com mudança ainda por subir esperam o envio e então
recebem a linha da nuvem); o de antes para o fluxo até o `ressincronizar` (README do PDV › decisão
142), e o `pos-restauracao` rodado depois resolve os dois.

**Tudo (os bancos perdidos ou estragados no `genesis-postgres`).** Com a API parada, restaure todos do backup de um
dia e recrie as roles das empresas. **Se o `genesis_control` está bom** (só os bancos das empresas estragados), não o
restaure: restaure só cada empresa (`backup restaurar <dia> genesis_emp_<codigo>`, depois de renomear a estragada para
`_antigo`, como abaixo). O `genesis_control` restaurado volta sem as anotações das execuções do `pos-restauracao` de
depois do backup dele, e o comando, sem elas, pode deixar o preço novo sem descer para os caixas e repetir o número de
um vale ou de uma venda do ERP: **com o `genesis_control` restaurado e um `pos-restauracao` rodado depois do backup
escolhido** (uma restauração anterior), chame a sessão antes do `pos-restauracao`, para ela copiar do
`genesis_control_antigo` as linhas de `auditoria_plataforma` com `acao = 'pos_restauracao'`. A restauração nunca escreve por cima: um banco estragado que ainda existe é recusado
(saída 4). **Não o apague antes:** renomeie-o para `_antigo` (como superusuário, com a API parada), para que o nome
fique livre e o banco estragado continue no servidor caso a restauração falhe (um sha256 que não confere, o
armazenamento sem acesso, o dia com falha naquele banco); hoje o backup fica no mesmo disco da VPS e não há outra
cópia além da baixada à mão. Um banco que sumiu de vez não precisa de nada.

```bash
docker stop genesis-api
/opt/genesis/implantar.sh backup listar                                 # escolha o dia
# um por banco estragado que ainda existe (o genesis_control e cada genesis_emp_<codigo>):
echo 'alter database "genesis_emp_1001" rename to "genesis_emp_1001_antigo"' | docker exec -i genesis-postgres psql -U postgres
/opt/genesis/implantar.sh backup restaurar 2026-12-24 todos             # genesis_control e todas as empresas
/opt/genesis/implantar.sh tarefa migrar-empresas                        # recria a role de runtime de cada empresa
# um por empresa (os códigos: implantar.sh backup psql genesis_control -c 'select codigo from empresas where excluido_em is null'):
/opt/genesis/implantar.sh tarefa pos-restauracao --empresa 1001          # o pos-restauracao (acima)
cd /opt/genesis && docker compose up -d --wait
```

Confira o ERP (login, as empresas, os últimos lançamentos) e só então apague cada `_antigo`, como superusuário:
`echo 'drop database "genesis_emp_1001_antigo"' | docker exec -i genesis-postgres psql -U postgres`. Se a restauração
falhar, os `_antigo` continuam lá: chame a sessão antes de apagar qualquer coisa (para voltar um deles, com a API
parada e o banco restaurado pela metade fora do caminho, o mesmo `alter database ... rename` ao contrário). Se o
`rename` responder `is being accessed by other users`, alguém ainda está conectado ao banco: confira que a
`genesis-api` está parada (`bash /opt/genesis/implantar.sh estado`) e que não há backup nem tarefa rodando, e tente de
novo. Perde-se o que foi feito no ERP desde o backup da madrugada; as vendas dos caixas sobem de novo. Este
roteiro inteiro (os bancos apagados no `genesis-postgres` → `restaurar todos` do bucket → contagens de linhas e colação
iguais às de antes → `migrar-empresas` → `pos-restauracao` → login no ERP) roda a cada `testar-local.sh` (o ensaio de desastre, [Teste local
da stack](#teste-local-da-stack)); a restauração num servidor vazio (o `genesis-postgres` recém-criado, só com a role
`genesis`) é coberta pelo ensaio da migração, que restaura nele as cópias do "Cloud SQL".

**A VPS perdida** (o disco ou os volumes `genesis-postgres-dados` e `genesis-objetos`): chame a sessão antes. Este
roteiro é ensaiado de ponta a ponta com a cópia fora da VPS no `testar-local.sh` (contra um RustFS no papel do
Backblaze). Precisa do **cofre** (`genesis-app.env`, `genesis-servicos.env`, `genesis-armazenamento.env` e
`genesis-copia-externa.env`) e da **chave de abrir as cópias**. Na VPS nova, como root:

1. Ponha os arquivos do cofre em `/opt/genesis/segredos` (root, 600) **antes** do `instalar.sh`, que então não gera
   outros. Se a VPS foi **invadida** (e não só perdida), faça antes os passos 1 e 2 de
   [Se a VPS foi invadida](#se-a-vps-foi-invadida), troque no `genesis-copia-externa.env` as linhas
   `COPIA_EXTERNA_CHAVE_ID` e `COPIA_EXTERNA_CHAVE_SECRETA` pelas da chave nova e use `--ate <data de antes da
   invasão>` nos passos 3 e 6. Deixe na VPS a versão (as imagens e a pasta `releases/<versão>`) e rode o `instalar.sh` dela, conferindo o
   `/opt/genesis/.env` ([Implantar sem o GitHub Actions](#implantar-sem-o-github-actions-d70)).
2. A primeira implantação sobe o banco e o armazenamento, cria a role `genesis`, o bucket e o usuário da API e **para com
   `banco vazio`**: é o esperado.
3. Baixe e abra a última cópia (um dia, ou um mês `AAAA-MM`); cole a chave quando pedir. Se `/opt/genesis/implantar.sh`
   ainda não existir, use o da pasta da versão:

   ```bash
   cd /opt/genesis && bash releases/<versão>/implantar.sh copia-externa listar   # os dias e meses que estão lá
   bash releases/<versão>/implantar.sh copia-externa baixar 2026-12-24 /root/genesis-de-fora
   ```

4. Restaure os bancos com o comando que o `baixar` mostra no fim, já com o dia certo: copie e cole as duas linhas (é o
   `restaurar <dia> todos --pasta /resgate`, abaixo).
5. Implante de novo a mesma versão: agora ela encontra os bancos e termina. Logo depois, pare a API, rode o
   `pos-restauracao` de cada empresa (como no roteiro de cima; se ele já tinha rodado depois do dia da cópia, o
   `genesis_control` dela não tem a anotação: chame a sessão antes) e suba a API de novo:
   `docker stop genesis-api`, `bash /opt/genesis/implantar.sh tarefa pos-restauracao --empresa <codigo>` e
   `docker start genesis-api`.
6. Devolva os arquivos das empresas: `bash /opt/genesis/implantar.sh copia-externa baixar-arquivos`.
7. Confira o ERP (login, os últimos lançamentos, uma foto), apague a `/root/genesis-de-fora` (são os bancos **abertos**)
   e faça um backup e uma cópia novos, nesta ordem (o armazenamento da VPS nova nasceu sem nenhum backup, e a cópia de
   fora só leva o que está nele):

   ```bash
   bash /opt/genesis/implantar.sh backup agora
   bash /opt/genesis/implantar.sh copia-externa agora
   ```

   Perde-se o que foi feito no ERP desde a madrugada da cópia; as vendas dos caixas
   sobem de novo.

Sem a cópia do Backblaze, o mesmo caminho serve com a última
[cópia baixada à mão](#baixar-uma-cópia-para-fora-da-vps) no lugar do passo 3; os arquivos das empresas não voltam.
Sem o `genesis-copia-externa.env` no cofre mas com a chave de abrir, crie outra chave limitada do Backblaze
(`preparar-b2.ps1` com o mesmo bucket; ele oferece apagar a anterior) e chame a sessão para montar o arquivo.

O `genesis-armazenamento.env` (a chave raiz do RustFS) volta junto quando existe no cofre. Com o volume
`genesis-objetos` **novo** (vazio), ele também pode faltar: o `instalar.sh` gera uma chave raiz nova, o RustFS nasce
com ela, e a primeira implantação cria o bucket e o usuário `genesis-api` com o segredo do `genesis-servicos.env` do
cofre (o `garantir-bucket`, desde o BV-B8; a API não usa a chave raiz). **Não** recrie o `genesis-armazenamento.env`
a partir das `ARMAZENAMENTO_CHAVE_*` do `genesis-servicos.env`, como este roteiro mandava até o BV-B8: a chave raiz
seria a da API, e o `garantir-bucket` recusa (`as ARMAZENAMENTO_CHAVE_* ... ainda são a chave raiz do RustFS`). Se o
volume `genesis-objetos` sobreviveu e só o `genesis-armazenamento.env` se perdeu, chame a sessão antes de gerar outro
(o RustFS desse volume foi criado com a chave antiga).

**De uma pasta (`--pasta`, banco-na-vps BV-B1).** Quando o bucket não responde (o Google com o faturamento suspenso),
a restauração lê as cópias baixadas antes numa pasta, no formato do bucket: `<pasta>/<AAAA-MM-DD>/manifesto.json` e
os `<banco>.dump` ao lado. Com `--pasta` o bucket não é usado (nem as `ARMAZENAMENTO_*`): a pasta é lida no lugar,
pode ser só leitura e nada nela é copiado, mudado ou apagado. Antes de criar o primeiro banco, a restauração confere
**todos** os dumps pedidos: o `arquivo` de cada banco no manifesto tem de ser exatamente `<banco>.dump` (sem caminho),
o arquivo tem de existir e o sha256 tem de ser o do manifesto; qualquer diferença para tudo com "Nada foi restaurado."
A pasta precisa estar montada no container do backup e legível pelo usuário dele (uid 70); o `implantar.sh
migrar-banco` (BV-B3) prepara a do resgate. À mão:
`cd /opt/genesis && docker compose run --rm -v <pasta>:/resgate:ro genesis-backup restaurar <dia> todos --pasta /resgate`.

```bash
# a pasta /resgate com 2026-12-03/manifesto.json, genesis_control.dump e genesis_emp_<codigo>.dump
genesis-backup restaurar 2026-12-03 todos --pasta /resgate
genesis-backup restaurar 2026-12-03 genesis_emp_1001 --como genesis_emp_1001_restauro --pasta /resgate
```

### Criar o bucket e copiar de outro bucket (banco-na-vps BV-B1)

- **`genesis-backup garantir-bucket`**: confere o bucket das `ARMAZENAMENTO_*` (`HEAD`) e o cria se faltar. Fora do
  Google (o armazenamento S3 da VPS), liga o versionamento e aplica as regras de ciclo de vida: versões antigas saem
  com 90 dias (1 dia em `backups/`) e o envio em partes abandonado com 1 dia, as do bucket do Google menos a que vence
  os dumps atuais com 30 dias (a retenção de 14 dias do próprio backup já apaga os dias vencidos). Pode rodar sempre:
  o que já está certo fica como está. No Google, só confere (o bucket e as regras são do console). A chave sem acesso
  ao bucket sai como erro com o código (`HTTP 403`), nunca com a chave; o ciclo de vida recusado é só um aviso.
- **`genesis-backup copiar-bucket`**: copia os objetos **atuais** de um bucket de origem (as variáveis `ORIGEM_ENDPOINT`,
  `ORIGEM_REGIAO`, `ORIGEM_BUCKET`, `ORIGEM_CHAVE_ACESSO`, `ORIGEM_CHAVE_SECRETA` e `ORIGEM_CAMINHO`, com os padrões
  das `ARMAZENAMENTO_*`) para o bucket das `ARMAZENAMENTO_*`, um por vez por `/trabalho/copia.tmp`, com o mesmo
  `Content-Type` e o sha256 dos metadados. Pula o objeto que já está no destino com o mesmo tamanho (rodar de novo
  continua de onde parou) e o `backups/estado.json` (o do destino é o que vale). Nunca escreve nem apaga nada na
  origem. Termina com "cópia concluída: N copiado(s) (X bytes), M pulado(s), K com falha" e sai com **0** (tudo
  copiado ou já lá), **1** (algum objeto falhou, ou o destino) ou **3** ("o bucket de origem não respondeu (HTTP …)":
  403, 404 ou sem rede; nada copiado). O `implantar.sh migrar-banco` (BV-B3) usa o 3 para avisar e seguir sem os
  arquivos.

## Monitoramento (Hermes, I1b)

O dono usa o **Hermes** (assistente no Telegram) para acompanhar a operação, **só leitura**: ele não tem acesso ao
Docker, à VPS nem ao banco; consulta duas URLs.

| URL | Autenticação | Para quê |
|---|---|---|
| `GET https://api.grupoicebeer.com.br/saude` | nenhuma | Está no ar? 200 com `"status":"ok"`; **503** sem o banco |
| `GET https://api.grupoicebeer.com.br/api/saude/detalhada` | `Authorization: Bearer <token>` | O painel abaixo (também em `https://erp.grupoicebeer.com.br/api/saude/detalhada`) |

**Token.** Gerado na VPS por `implantar.sh token-monitor` (Passo 8): 32 bytes aleatórios, mostrados uma vez; a VPS
guarda só o SHA-256 (`MONITOR_TOKEN_SHA256` em `segredos/genesis-app.env`) e a API compara em tempo constante. Rodar
de novo **troca** o token (a API é recriada e o anterior para de valer na hora). Para **revogar** sem um novo: apague
a linha `MONITOR_TOKEN_SHA256=` do `genesis-app.env` e rode `cd /opt/genesis && docker compose up -d genesis-api`. O
token só abre esta rota: não serve como sessão do ERP, do painel da plataforma nem do PDV, e a sessão do ERP não abre
esta rota.

**Respostas.**

| Código | Quando | Corpo |
|---|---|---|
| 200 | Token certo | O JSON abaixo (sempre 200 com o token: o `status` do corpo diz se algo está degradado) |
| 401 | Sem token, token errado ou nenhum token configurado | `{"codigo":"NAO_AUTENTICADO","mensagem":"Token de monitoramento ausente ou inválido."}` |
| 429 | Mais de 30 consultas por minuto do mesmo IP (as erradas também contam; `MONITOR_LIMITE_POR_MINUTO`) | `{"codigo":"LIMITE_TAXA",...}` com `Retry-After: 60` |

Consultar a cada 1 a 5 minutos é o esperado. **Formato exato** (exemplo):

```json
{
  "status": "ok",
  "gerado_em": "2026-11-10T12:00:00.000Z",
  "api": { "versao": "3dc47b0d23bd", "ambiente": "producao", "no_ar_desde": "2026-11-10T09:12:44.120Z" },
  "banco": { "status": "ok", "latencia_ms": 2.4 },
  "terminais": [
    { "empresa": 1001, "loja": { "codigo": 1, "nome": "Loja 1 - Centro" }, "caixa": 1,
      "status": "online", "ultima_sincronizacao": "2026-11-10T11:59:41.002Z" },
    { "empresa": 1001, "loja": { "codigo": 2, "nome": "Loja 2 - Bairro" }, "caixa": 1,
      "status": "offline", "ultima_sincronizacao": "2026-11-10T10:31:07.554Z" }
  ],
  "eventos_fila_decisao": 0,
  "tarefas_atrasadas": 0,
  "empresas_sem_resposta": 0,
  "ultimo_backup": { "status": "ok", "data": "2026-11-10T07:31:10Z", "tamanho_bytes": 1843200,
                     "ultimo_sucesso_em": "2026-11-10T07:31:10Z",
                     "copia_externa": { "status": "ok", "data": "2026-11-10T07:34:02Z",
                                        "ultimo_sucesso_em": "2026-11-10T07:33:58Z" } },
  "memoria": { "usada_bytes": 412090368, "limite_bytes": 2080374784 },
  "processo": { "no_ar_segundos": 10036, "heap_usado_mb": 182.4, "heap_total_mb": 214.1, "heap_limite_mb": 1584,
                "rss_mb": 356.7 }
}
```

| Campo | Significado |
|---|---|
| `status` | `ok`, ou `degradado` se o banco, a consulta dos terminais ou a das tarefas falhou (ou alguma empresa não respondeu) |
| `gerado_em` | Hora da resposta (UTC, ISO 8601) |
| `api.versao` / `api.ambiente` / `api.no_ar_desde` | Commit em produção (12 caracteres), `producao`, e desde quando este processo da API está no ar (reinício = data nova) |
| `banco.status` / `banco.latencia_ms` | `ok`/`erro` e o tempo de um `select 1` no `genesis_control`, em ms (`null` com erro) |
| `terminais[]` | Um por caixa ativo, em ativação, desativando, ou revogado nos últimos 7 dias. `empresa` = código da empresa; `loja` = `{codigo, nome}` (`null` se a empresa não respondeu); `caixa` = número do caixa; `status` = `online` (contato nos últimos 2 min), `offline` (sem contato recente) ou `desativado` (desativando/revogado); `ultima_sincronizacao` = último heartbeat, pull ou push (`null` = nunca) |
| `eventos_fila_decisao` | Eventos dos caixas em `erro`/`retido` esperando decisão no ERP (PDVs/Terminais › fila de decisão); `null` se não deu para consultar |
| `tarefas_atrasadas` | Tarefas em segundo plano (pg-boss) que deviam ter começado há mais de 5 min; `null` se não deu para consultar |
| `empresas_sem_resposta` | Empresas cujo banco não respondeu (em manutenção ou fora do ar) |
| `ultimo_backup.status` | `ok`, `falhou`, `ausente` (nunca houve backup) ou `indisponivel` (o bucket não respondeu) |
| `ultimo_backup.data` / `tamanho_bytes` / `ultimo_sucesso_em` | Fim do último backup (UTC), o tamanho somado dos arquivos e o fim do último backup sem falha |
| `ultimo_backup.copia_externa` | A [cópia fora da VPS](#cópia-fora-da-vps) (BV-B5), à parte do `status` do backup: `status` = `ok`, `falhou` ou `desligada` (ainda não configurada); `data` = fim da última rodada; `ultimo_sucesso_em` = quando o dia mais recente chegou lá fora. `null` = o estado ainda não fala dela. O motivo de uma falha fica só no `implantar.sh estado` |
| `memoria.usada_bytes` / `limite_bytes` | Memória do container da API (como no `docker stats`) e o limite (1984 MiB; 2 GiB até o OP-B5) |
| `processo.no_ar_segundos` | Há quantos segundos este processo da API está no ar (volta para perto de zero a cada reinício) |
| `processo.heap_usado_mb` / `heap_total_mb` / `heap_limite_mb` | Heap do Node (V8) em MiB: o usado, o reservado e o teto (`--max-old-space-size=1536` mais o espaço novo); passar do teto derruba a API com `JavaScript heap out of memory` |
| `processo.rss_mb` | Memória do processo no sistema (heap, buffers, código), em MiB |

Nada pessoal (nomes de pessoas, CPF/CNPJ, e-mails, descrição dos caixas, nome das máquinas, IPs), nenhum valor de
venda e nenhum segredo aparecem na resposta (teste de integração `apps/api/test/integracao/saude-detalhada.test.ts`).

**Regras sugeridas para o Hermes avisar:**

| Situação | Regra |
|---|---|
| API fora do ar | `/saude` sem resposta ou diferente de 200 em 2 consultas seguidas |
| Algo degradado | `status` = `degradado`, `banco.status` = `erro`, ou `banco.latencia_ms` > 200 por 10 min |
| Caixa sem internet | terminal `offline` há mais de 15 min (pela `ultima_sincronizacao`) em horário de loja aberta |
| Fila de decisão | `eventos_fila_decisao` > 0 (alguém precisa decidir no ERP) |
| Fila parada | `tarefas_atrasadas` > 0 por 10 min |
| Backup | `ultimo_backup.status` diferente de `ok`, ou `ultimo_backup.data` com mais de 26 h |
| Cópia fora da VPS | `ultimo_backup.copia_externa.status` = `falhou`, ou `ultimo_backup.copia_externa.ultimo_sucesso_em` com mais de 48 h (com `desligada` ou `null`, nada a avisar) |
| Memória | `memoria.usada_bytes` acima de 85 % de `limite_bytes` por 10 min |
| Reinício | `api.no_ar_desde` mudou sem implantação (`api.versao` igual), ou `processo.no_ar_segundos` voltou para menos de 300 com a mesma `api.versao` (olhar: README › Operação › A API reiniciou sozinha) |
| Heap do Node | `processo.heap_usado_mb` acima de 85 % de `processo.heap_limite_mb` em 2 consultas seguidas |

## Teste local da stack

`infra/producao/teste/testar-local.sh` simula duas VPS, uma depois da outra, cada uma numa pasta temporária, e passa
pelos mesmos scripts da VPS (`instalar.sh` e `implantar.sh`). Desde o banco-na-vps BV-B6, a topologia é a nova: o
banco no `genesis-postgres` e os arquivos no `genesis-armazenamento`, sem o `genesis-cloudsql-proxy`.

**1. Instalação nova.** O `docker-compose.yml` de produção **sem mudança** (os limites de memória e os volumes
externos `genesis-postgres-dados` e `genesis-objetos` de produção, criados pelo `instalar.sh`), mais o override
`teste/docker-compose.teste.yml`, que só acrescenta um **Traefik v3** local (versão fixada) na porta
`127.0.0.1:18443`, lendo os mesmos labels. Confere:

- o `instalar.sh` três vezes: a primeira cria o `.env` e adia o `genesis-servicos.env` (os domínios a conferir), a
  segunda o gera, a terceira não troca nenhum segredo; pastas e segredos 700/600 do root, os volumes com o label do
  `instalar.sh`, o `DATABASE_URL` no `genesis-postgres` e o endpoint público no domínio do ERP; o `docker compose
  config` de produção sem override;
- a trava do banco vazio: sem `GENESIS_BANCO_NOVO=1` o `implantar` recusa ("banco vazio") sem registrar versão, criar
  banco ou subir a API; com ele, implanta (migrações no container de tarefa, `up --wait`); os donos dos dados nos
  volumes (70 e 10001, copiados da imagem no primeiro uso) e a role `genesis` sem SUPERUSER;
- `admin-criar`, `empresa-criar` e `migrar-empresas` no container de tarefa, com `servidores_banco` no
  `genesis-postgres`;
- pelo Traefik com os domínios de produção: `/saude` nos domínios da API e do ERP, o ERP (rotas do SPA caem no
  `index.html`, HSTS), a página de download (CSP, `/pdv/atual.json` 404 sem instalador; `implantar.sh pdv publicar`
  com instaladores de mentira: download inteiro com `attachment`, `.sha256`, recusa de sha256 errado sem tocar na
  página nem deixar temporário, a retenção da atual e da anterior, `pdv retirar`), a mesma página, o mesmo
  instalador e o mesmo `estado.json` no segundo endereço (`downloadgenesis.`, D281), o `estado.json` do vigia,
  `/sync/*` só no domínio da API, o login no ERP pela origem do ERP com o cookie `Secure` + `SameSite=Strict`;
- o **download pela URL assinada** (BV-B4): uma importação de clientes pelo ERP (a planilha e o relatório gravados
  pela API no RustFS), o link da tarefa saindo por `https://<ERP_DOMINIO>/genesis-arquivos/...` e baixado pelo
  Traefik → nginx do ERP → RustFS, com o sha256 que a API gravou, `attachment`, a CSP `sandbox`, `no-store` e sem os
  cabeçalhos internos do RustFS; POST, PUT e DELETE recusados (405), e o GET sem a consulta, com a assinatura vazia e
  a lista do bucket recusados (404). O link nunca é impresso (só o caminho);
- o backup (I1b) no bucket `genesis-arquivos` do RustFS da VPS: `agora`, `listar` e `estado`, o pico dentro dos
  64 MiB, o versionamento ligado pelo `garantir-bucket`, a retenção no bucket versionado (os dias vencidos saem com
  todas as versões) e a chave errada (bucket indisponível, HTTP 403);
- a **chave própria da API** no RustFS (BV-B8): a API com a `genesis-api` e sem as `RUSTFS_*`, o backup com as duas e
  diferentes; com a chave da API, `emp/` grava, lê e apaga e o `backups/estado.json` é lido, e os dumps (ler, gravar,
  apagar), uma versão do `estado.json`, a listagem, as versões, o versionamento (ler e suspender), a política e uma
  chave fora de `emp/` levam 403 (o versionamento e o dump conferidos intactos depois, com a chave raiz); e o log do
  RustFS no stdout com a rotação do json-file, sem o tmpfs `/logs`;
- a **cópia fora da VPS** (BV-B5), por último: um segundo RustFS no papel do Backblaze B2 (Object Lock de 30 dias, um
  usuário que não apaga versões); o `configurar` num terminal de mentira (a chave errada não muda nada), a chave que não
  apaga, o "B2" fora do ar com o backup local `ok`, o `ensaiar`, e **a VPS perdida** de ponta a ponta: containers,
  volumes, versões e segredos fora, de volta só com o cofre, a cópia e a chave de abrir (bancos e arquivos iguais, login);
- o `token-monitor` (recusas, só o hash no `genesis-app.env`, a troca invalida o anterior) e o
  `/api/saude/detalhada` (401 sem token, 200 nos dois domínios com o banco, o último backup e a memória de 1984 MiB);
- o **ensaio de desastre**: API parada, backup, os bancos apagados, `restaurar todos` do bucket, contagens de linhas
  de todas as tabelas e a colação iguais às de antes, a recusa por cima, `--como` ao lado, `migrar-empresas` e o
  login no ERP;
- a memória (BV-Q4 → D165): no ar, API 1984 + ERP 128 + banco 512 + arquivos 256 + backup 64 = 2944 MiB; a soma do
  compose de produção com a tarefa = **3136 MiB**; a tarefa sem o healthcheck da imagem e o pico de cada comando
  dela no limite de 192 MiB com 4 empresas (OP-B5); e o pico do `genesis-postgres` e do `genesis-armazenamento`
  (o `memory.peak` do cgroup v2 ou o `memory.max_usage_in_bytes` do v1, com o cache, só informativo) dentro dos 512
  e 256 MiB, sem OOM nem reinício (a falha é o OOM);
- os usuários sem root, uma segunda versão seguida de `voltar` (os logs da API guardados antes de cada troca) e o
  `implantar.sh estado` com os volumes e o backup.

**2. Ensaio da migração do Cloud SQL** (BV-B3, de ponta a ponta com a API de verdade). A VPS do tempo do Cloud SQL é
a release de um commit daquele tempo, tirada do git (`TESTE_COMMIT_CLOUDSQL`; padrão: o merge do PR-21, a versão em
produção quando o Cloud SQL foi suspenso): o `docker-compose.yml` com o `genesis-cloudsql-proxy`, o `instalar.sh`, o
`implantar.sh` e a imagem do `genesis-backup` de então (a API e o ERP são os da versão nova: o esquema do banco não
muda neste plano). O override `teste/docker-compose.teste-cloudsql.yml` põe um **PostgreSQL 18** no lugar do proxy (o
"Cloud SQL de mentira", com o usuário `genesis` sem SUPERUSER, como o `cloudsqlsuperuser`, e os dados num tmpfs), um
**RustFS no papel do bucket do Google** (`genesis-google-teste`) e o mesmo Traefik. O `genesis-google.env` é o do
Cloud Shell, com valores de teste (a senha do `genesis` com `+`, `%2B` e `\`, como uma senha em base64). Confere:

- a versão do Cloud SQL no ar, com dados criados pela própria API: duas empresas e uma importação de clientes na
  primeira (a planilha e o relatório no "Google"); a linha `padrao` de `servidores_banco` com o host
  `genesis-cloudsql-proxy`, e um segundo servidor ativo cadastrado à mão (para a parada no passo 5);
- o backup do dia pelo `genesis-backup` antigo (3 bancos), com a API parada; a pasta do dia baixada do "Google" para
  uma pasta de resgate (root, pastas 700 e arquivos 600, como o `/root/genesis-resgate/<dia>` do README); o "Cloud
  SQL" fora do ar (a suspensão);
- a release nova chega: o `instalar.sh` cria os volumes e os segredos do banco e dos arquivos, avisa a migração
  pendente, não gera o `genesis-servicos.env` e não muda o `genesis-google.env`; o `implantar` recusa ("migração do
  banco pendente"), também com `GENESIS_BANCO_NOVO=1`, sem mudar a versão, a API nem subir o `genesis-postgres`;
- o `implantar.sh migrar-banco <pasta-mãe do resgate>` (1ª execução): escolhe o dia, gera o `genesis-servicos.env`
  marcado (a senha de antes, o host novo, 600), restaura os 3 bancos no `genesis-postgres` com as contagens de linhas
  e a colação iguais às do "Cloud SQL" e para no passo 5 (o segundo servidor); o `implantar` recusa ("pela metade");
- a retomada (2ª execução, depois de corrigir o servidor como o README manda): os bancos pulados, os arquivos
  copiados do "Google", a implantação, o registro (`versoes/migracao-banco`, a marca trocada), o preparo apagado, o
  resgate intacto e os órfãos (`genesis-cloudsql-proxy` e o "Google") fora;
- depois: `servidores_banco` só no `genesis-postgres`, o login nas duas empresas (a empresa certa; a senha trocada no
  tempo do Cloud SQL vale), a lista de clientes importados antes da migração, o relatório daquela importação, copiado
  do "Google", baixado pela URL assinada (Traefik → nginx → RustFS) com o sha256 da API, o backup novo no RustFS da
  VPS, a chave própria da API (a mesma conferência da instalação nova, BV-B8), o `token-monitor` e a detalhada, o `voltar` para a versão do Cloud SQL recusado ("ainda usa o Cloud SQL") e o
  `migrar-banco` de novo recusado ("já foi concluída"); os picos do banco e dos arquivos dentro dos limites.

A sincronização com o PDV não entra no ensaio (o teste local não simula um caixa; ela é coberta pelo e2e do PDV e
pelo roteiro do primeiro caixa). No fim remove containers, redes, volumes (os de produção só se o teste os criou),
imagens de teste e a pasta.

Os nomes dos containers, das redes e dos volumes são os de produção: o script **recusa rodar** numa máquina com os
volumes `genesis-postgres-dados` ou `genesis-objetos`, ou com os containers `genesis-*`, e diz como apagar as sobras
de uma execução interrompida. Roda **como root** (`sudo`), como na VPS: o `instalar.sh` exige root. Estar no grupo
`docker` não basta; o script recusa logo no começo, antes do build.

```bash
sudo infra/producao/teste/testar-local.sh                 # builda as imagens genesis-*:teste-local
sudo infra/producao/teste/testar-local.sh --manter        # deixa a stack no ar para olhar
sudo infra/producao/teste/testar-local.sh --sem-actions   # e o ensaio do implantar-sem-actions.sh (D70)
sudo infra/producao/teste/testar-local.sh --so-nova       # só a instalação nova (ou --so-migracao: só o ensaio)
```

Com `--sem-actions`, na instalação nova, depois da volta atrás, o `implantar-sem-actions.sh` implanta o commit atual
(`HEAD`, numa `main` local no lugar do repositório público; o que não foi commitado não entra): `--simular` primeiro
(nada muda), depois o build das 3 imagens pelo script, a troca pelo `implantar.sh` (as migrações de verdade), as URLs
públicas pelo Traefik local (os domínios de produção levados a `127.0.0.1`), a API no ar com a versão do commit
(`/api/saude/detalhada`) e o `voltar` para a `teste-local`. As opções de build (`TESTE_BUILD_OPCOES` e as imagens
base) valem também para ele e para a imagem do backup do tempo do Cloud SQL.

Precisa de `docker`, `openssl`, `curl`, `jq` e `git` (o ensaio da migração tira a versão do Cloud SQL do histórico) na máquina. Atrás de um proxy corporativo com CA própria, passe imagens
base que confiem nela e, se o build só sai pelo proxy, as opções do `docker build`:

```bash
sudo TESTE_IMAGEM_NODE=<node com a CA> TESTE_IMAGEM_ALPINE=<alpine:3.24 com a CA> \
  TESTE_BUILD_OPCOES="--network host --build-arg https_proxy=http://127.0.0.1:3128" infra/producao/teste/testar-local.sh
```

## Decisões técnicas (I1)

- **Imagens transferidas por `docker save | ssh docker load`**, sem registry: a VPS não guarda credencial de
  registry e o GitHub não precisa publicar imagem. Custo: cada deploy envia as camadas inteiras (~125 MB
  comprimidos com `gzip -1`, medidos no teste local: API ~88 MiB, ERP ~22 e, desde o I1b, backup ~12). Se ficar
  lento, o caminho é o GHCR com um token só de leitura na VPS.
- **Uma imagem da API para tudo**: a mesma roda a API (`node dist/main.js`) e as tarefas (`node dist/cli/*.js`,
  os CLIs compilados), sem `tsx` nem dependências de desenvolvimento (`pnpm deploy --prod` com o
  `@genesis/shared` copiado). Os dados das referências nacionais e o SQL das migrações vão junto.
- **Migrações antes da troca, num container de tarefa** (`genesis-tarefa`, perfil `tarefa`): controle, depois
  empresas (canário e lotes). Falha → para e a versão anterior continua; nova versão sem saúde em 240 s → volta
  sozinha para a anterior.
- **Tarefa dentro do teto de 2,5 GB**: ela roda com a API no ar, então conta no limite somado da decisão do dono.
  No I1, 128 MB (heap do Node 96 MB), com o pico de 82 MiB medido no `referencias`; desde o OP-B5, **192 MB (heap
  128 MB)**, com os 64 MB tirados da API, e sem o healthcheck da imagem
  ([Decisões técnicas (memória da tarefa, OP-B5)](#decisões-técnicas-memória-da-tarefa-op-b5-24112026)). Um estouro
  derruba só a tarefa (a implantação para antes da troca e a versão anterior continua). O `genesis-backup` do I1b (64 MB) coube tirando
  64 MB do proxy do Cloud SQL ([Decisões técnicas (I1b)](#decisões-técnicas-i1b)).
- **Commit da implantação sempre da `main`**: o checkout traz o histórico inteiro, o workflow resolve o hash curto
  (o `actions/checkout` só aceita SHA completo em `ref`) e exige `git merge-base --is-ancestor <commit> origin/main`.
  A regra de branch do environment só olha o branch do disparo.
- **Chave de host do SSH por `HostKeyAlias`**: o `known_hosts` é procurado pelo `VPS_HOST` puro com qualquer
  `VPS_PORTA`, sem depender de o ssh tentar de novo sem o `[IP]:porta` (o OpenSSH atual tenta), e com
  `StrictHostKeyChecking yes` (chave diferente → recusa).
- **ERP na mesma origem da API**: o Traefik manda `erp.<domínio>/api/*` e `/saude` para a API (prioridade 100) e o
  resto para o nginx. O cookie de refresh (`SameSite=Strict`, caminho `/api/auth`) funciona sem CORS, como no Vite
  em desenvolvimento; nenhuma URL de API no build do ERP. `/sync/*` (PDV) só no domínio da API.
- **`TRUST_PROXY=1`**: o único proxy à frente da API é o Traefik, que reescreve o `X-Forwarded-For` de quem não é
  confiável. Ressalva: qualquer container na rede `proxy` (projeto icebeer) também fala direto com a API.
- **Proxy do Cloud SQL na variante `-alpine`** (tem `wget` para o healthcheck) com a chave da conta de serviço em
  `root:65532 640` (o proxy roda como 65532); a instância vem por `CSQL_PROXY_INSTANCE_CONNECTION_NAME`.
- **Rede `genesis-interna` sem `internal: true`**: o proxy precisa sair para o Google e a API para o GCS, a
  consulta de CEP e o SMTP. Nenhuma porta publicada no host.
- **Containers endurecidos**: sistema de arquivos só leitura (`tmpfs` em `/tmp`), `cap_drop: ALL`,
  `no-new-privileges`, usuários sem root, logs `json-file` com 10 MB × 5 arquivos por container.
- **Implantação automática desligada por padrão** (`IMPLANTACAO_AUTOMATICA`): sem os secrets, um merge na main não
  quebra nada. O `workflow_run` só aceita CI verde de **push** deste repositório (um PR de fork com um branch
  chamado `main` também dispara `workflow_run`).
- **PostgreSQL 18** (Cloud SQL): a suíte de integração passou no 18; duas correções saíram daí — a consulta de
  teste em `pg_database.daticulocale` (virou `datlocale` no 17) e o `alter role` da role de runtime, que citava
  `NOSUPERUSER`/`NOREPLICATION`/`NOBYPASSRLS` e é recusado no PostgreSQL 16+ para quem não é superusuário (o caso
  do `genesis` no Cloud SQL; apps/api/README.md, decisão da implantação). O CI roda a integração também no 18.
- **CI por caminhos (04/11/2026, cota de minutos do GitHub Free esgotada)**: o `ci.yml` só roda cada job pesado
  quando muda algo que ele confere (tabela em CONTRIBUTING.md › CI: o que roda quando). O job "Imagens Docker" roda
  quando muda o contexto do build (raiz menos o `.dockerignore`: `apps/api`, `apps/erp-web`, `packages`, os arquivos
  do pnpm na raiz) ou `infra/producao`; o shellcheck, os testes do backup e o compose de produção vão junto. Job
  pulado conta como sucesso, então o `workflow_run` desta implantação continua disparando depois do CI verde de
  push na `main`. Para não implantar commit sem CI, o push na `main` compara contra o último commit da `main` com CI
  verde de push (normalmente o anterior; se o dele falhou ou foi cancelado pelo `concurrency`, o último verde),
  nunca só contra o `before`. Disparo manual verde não conta como base: ele pode ter rodado um job só. A implantação em si continua buildando as três imagens sempre: um commit só de documentação
  implantado à mão sai igual ao anterior, com a nova versão no nome.

## Decisões técnicas (I1b)

- **Backup num container próprio, com os clientes do PostgreSQL 18** (`alpine:3.24` + `postgresql18-client`, `bash`,
  `curl`, `jq` e `tzdata`; usuário `postgres` (70), 64 MB): o `pg_dump` precisa ser da versão do servidor ou mais novo; a imagem da API (Node) não
  tem o cliente, e um cron no host da VPS ficaria fora do projeto `genesis` (e do teto de memória). O agendamento é um
  laço do próprio script (o `crond` exige root), com batimento a cada minuto para o healthcheck.
- **Envio ao GCS pelo `curl --aws-sigv4`** com a mesma chave HMAC da API (S3 interoperável do GCS): sem `aws-cli`
  (Python, pesado para 64 MB) nem credencial nova. As credenciais vão para arquivos 600 em `/tmp` (tmpfs; o `curl`
  lê a chave de um `-K`, o `pg_dump` a senha de um `PGPASSFILE`): nunca aparecem na linha de comando nem no log.
- **Dumps em disco, não em tmpfs**: o tmpfs conta no limite de memória do container; o volume
  `genesis-backup-trabalho` guarda um dump por vez, apagado depois do envio.
- **Formato custom, um arquivo por banco**: restaurar uma empresa não mexe nas outras (VG 11.2). O `CREATE DATABASE`
  sai do próprio dump (codificação e colação ICU `pt-BR` do original), o que permite criar o banco com outro nome
  (`--como`) ao lado do original. `--no-owner --no-acl`: os privilégios da role de runtime de cada empresa voltam com
  o `migrar-empresas` (`garantirRoleAplicacao`, que já roda depois de toda migração).
- **Estado no bucket (`backups/estado.json`), não numa tabela do controle**: o backup que falhou porque o banco caiu
  ainda registra a falha, e a API lê o objeto para o painel. O `backups_empresas` (painel da plataforma) fica para o
  backup por empresa com retenção contratual (ERP 19.10).
- **Retenção que não apaga com falhas**: só depois de um backup sem falha, e só o que está fora dos 14 dias mais
  recentes guardados **e** fora dos últimos 14 dias do calendário.
- **Retenção num bucket versionado**: o `DELETE` do S3 do GCS sem versão só deixa o objeto como versão antiga (e as
  versões antigas do bucket ficam 90 dias). A retenção lista as versões no formato próprio do XML do GCS
  (`?versions`, cada versão com `<Generation>` e `<IsLatest>`, página seguinte por `marker` + `generation-marker`;
  no S3 do teste local, `ListObjectVersions` com `VersionId`), apaga cada uma com `?generation=` (o parâmetro
  documentado do XML do GCS; no S3, `versionId`) e confere que o dia sumiu. O cabeçalho
  `x-goog-interop-list-objects-format` (que pediria o formato do S3) não pode ir: o GCS recusa cabeçalho `x-goog`
  junto da assinatura `x-amz` do curl (400 `ExcessHeaderValues`, achado em produção em 04/11/2026, quando a retenção
  falhava todo dia com "FALHOU a listagem das versões de backups/"). As regras de ciclo de vida de `backups/` (obrigatórias, [Backup](#backup-i1b)) cobrem o container parado.
  Sobra o *soft delete* do bucket (7 dias no padrão): os dumps ficam até ~21 dias, não 14.
- **Falhas tratadas sem depender do `set -e`**: dentro de uma função chamada com `||` ou `if`, o bash desliga o
  `set -e`; a retenção, a restauração e as listagens conferem cada passo, e o agendador roda o backup em outro
  processo (`genesis-backup agora`), onde o `set -e` vale. O `estado` só diz "nenhum backup registrado" quando o
  `estado.json` não existe (NoSuchKey); 403, rede ou 5xx saem como "bucket indisponível", com o motivo (código 1).
- **Senha do `DATABASE_URL` decodificada como na API**: só as sequências `%XX` (o `pg-connection-string` usa
  `decodeURIComponent`): `+` continua `+` e a barra invertida é literal. O teste local usa uma senha com `+`, `%2B` e
  `\`; o `testar-genesis-backup.sh` confere a decodificação contra o `pg-connection-string` de verdade.
- **Imagem do backup em Alpine com só o cliente do PostgreSQL 18** (`postgresql18-client`, ~12 MiB comprimidos, contra
  ~114 MiB da `postgres:18-alpine` inteira, que trazia servidor, JIT e um `VOLUME` que deixava volume anônimo órfão):
  o deploy envia todas as camadas a cada vez. O `ARG VERSAO` vem depois do `apk add`, que assim fica no cache do CI.
- **Proxy do Cloud SQL de 256 para 192 MB**: o pico medido do proxy de verdade (`testar-local.sh`, sem o Google:
  subida e conexões recusadas) ficou entre 12 e 35 MiB nas medições locais (11 MiB em repouso); o processo é Go e só
  repassa conexões. Os 64 MB liberados são do backup, e a soma continua 2560 MiB. O pico real em produção aparece no
  `implantar.sh estado`.
- **Painel com token próprio, só o hash no ambiente** (`MONITOR_TOKEN_SHA256`): o token não é sessão nem JWT, não
  expira sozinho e não abre outra rota; o `genesis-app.env` vazado não entrega o token. Limite por IP contando as
  tentativas erradas. Detalhes na decisão 201 de `apps/api/README.md`.
- **Token gerado só no terminal da VPS** (`implantar.sh token-monitor` recusa sem terminal, a não ser com
  `--arquivo`): o workflow roda o `instalar.sh` e o `implantar.sh` por SSH e guarda o log, então o token nunca passa
  por ele.
- **Voltar para uma versão anterior ao I1b** (`implantar.sh voltar`): o compose dela não tem o `genesis-backup`, então
  o `up --remove-orphans` tira o backup do ar até a próxima implantação (o `implantar.sh` só exige a imagem do backup
  das versões que a usam).

## Decisões técnicas (diagnóstico de queda da API, 05/11/2026)

- **Log guardado pelo `implantar.sh`, não um driver de log novo**: o `json-file` (10 MB × 5) já guarda o log entre
  os reinícios do mesmo container; ele só some quando o container é recriado, e quem recria é o `implantar.sh`
  (`implantar`, `voltar`, a volta automática, `token-monitor`). Guardar ali, antes do `up`, cobre o caso sem mudar o
  driver (journald ou um coletor somariam memória e configuração na VPS, que é dividida com o `icebeer`). O
  `docker compose up -d` à mão também recria: por isso o `logs guardar`.
- **O trecho em volta do último reinício, além das últimas 5.000 linhas**: o fim do log é a hora antes da
  **troca**, não da queda. O pino-http escreve uma linha por requisição (o healthcheck sozinho, a cada 15 s, dá
  ~5.760 por dia; com o sync dos PDVs, o ERP e o Hermes, as 5.000 linhas cobrem de 3 a 20 horas), e a troca pode vir
  dias depois da queda (a de 04/11 só foi recriada em 05/11). Com `RestartCount > 0`, o `State.StartedAt` é a subida
  do processo que o Docker pôs de volta, logo depois da queda: o `docker logs --since <StartedAt − 30 min> --until
  <StartedAt + 2 min>` pega o aviso do heap, a linha fatal (`"level":60` ou o `FATAL ERROR` do V8) e o `API no ar` da
  volta, enquanto o `json-file` (10 MB × 5) ainda tiver essas linhas. Até 5.000 linhas também (num pico de log, o
  fim do trecho, onde estão a queda e a volta). Não o `json-file` inteiro comprimido: até 50 MB lidos a cada troca
  para guardar sobretudo healthchecks, e o roteiro só precisa da queda. Só o último reinício: o Docker não guarda o
  `StartedAt` dos anteriores.
- **20 arquivos, 30 dias**: o arquivo fica em poucos MB; 20 arquivos cobrem semanas de implantações diárias e o teto
  de 30 dias não deixa log com IP e ids parado na VPS.
- **`logs` sem a trava das implantações**: é só leitura (ou um arquivo novo), e dá para olhar durante uma
  implantação travada.
- Detalhes na decisão 166 de `apps/api/README.md`.

## Decisões técnicas (repositório público, D60, 06/11/2026)

- **Nada da VPS no log do Actions**: com o repositório público, o log de cada workflow e o resumo da Implantação
  ficam visíveis para qualquer pessoa. Se a versão nova não fica saudável no passo 4, o `implantar.sh` não despeja mais
  `compose ps` nem as 80 últimas linhas do log da API: guarda o log com o `guardar_logs_api` (na volta automática ou,
  sem versão anterior, logo em seguida) e a mensagem de erro aponta o `logs` e o `estado` do script da **release
  nova** (`bash /opt/genesis/releases/<versão>/implantar.sh logs`): o link `/opt/genesis/implantar.sh` só passa para
  a versão nova no `registrar`, depois da troca; até lá é o da anterior (a `757752e` não tem o `logs`) e, na primeira
  instalação, nem existe. O passo 1/4 (proxy do Cloud SQL) também sai com `ERRO` (antes saía calado pelo `set -e`).
  O resumo, no caso de falha, não presume a etapa (pode ter sido o SSH, a trava, o proxy, uma migração ou a saúde):
  remete à mensagem `ERRO` do passo, que diz o que fazer, e cita o script da release nova. O teste
  `testar-implantar-logs.sh` confere que a saída do `implantar` (no ar, com volta automática e na primeira instalação
  que falha) não leva log da API, containers nem memória e que nenhum `compose logs`/`ps` ou `stats` é chamado.
  No fim de uma implantação boa sai só a versão (o `estado_curto`, com containers e memória, continua no `estado` e
  no `voltar`, que se rodam na VPS). O `instalar.sh` não mostra mais as versões do Docker e do Compose, o nome e a
  imagem do container do Traefik nem a instância do Cloud SQL; o workflow só confere o acesso SSH (sem `docker
  version`) e o resumo tem a versão, o resultado da implantação e a página de download. A saída das migrações (código
  das empresas e nome das migrações) continua: não é dado pessoal nem segredo, e é o que diz qual empresa falhou.
- **Marcadores no lugar dos dados da VPS**: `<IP_DA_VPS>` e `<usuario>` neste README; nos blocos de comando, uma
  variável com um IP de documentação (`203.0.113.10`, da faixa reservada para exemplos) a trocar, para o comando não
  rodar pela metade com um `<` que o shell lê como redirecionamento. O Traefik aparece só como "Traefik v3"; o teste
  local fixa a imagem dele para ser reprodutível.

## Decisões técnicas (implantação sem o Actions, D70, 24/11/2026)

- **As imagens são montadas na própria VPS.** Sem o runner, não há onde montar e de onde enviar (`docker save | ssh
  docker load`); a VPS já tem o Docker com o Buildx, e o código vem do repositório público (sem token, sem segredo
  novo, sem registry). Custo: alguns minutos de CPU e disco da VPS a cada implantação; por isso o aviso e a
  recomendação de um horário fora do movimento. A montagem roda sob `nice -n 19` e `ionice -c 3` (o pedido do
  plano), mas o trabalho pesado dos passos `RUN` é feito pelo BuildKit dentro do daemon do Docker, que não herda a
  prioridade do comando: o `nice` vale para o cliente e o envio do contexto. Uma prioridade de verdade pediria um
  construtor separado (`docker buildx create --driver docker-container` com limite de CPU e memória), com a imagem do
  BuildKit baixada na VPS e o cache noutro lugar; fica para se a montagem atrapalhar as lojas. A versão em produção
  continua no ar até a troca, e os limites de memória dos containers do Genesis não mudam.
- **Mesmas conferências do workflow.** Commit com 7 a 40 hexadecimais (o `[0-9a-f]{7,40}` do workflow; o plano dizia
  12 a 40, mas o objetivo era "o formato aceito pelo workflow", e o GitHub mostra os 7 primeiros), ancestral da
  `origin/main` (só o branch `main` é buscado: um commit de outro branch pelo hash curto não é encontrado; pelo
  completo, o clone parcial o busca sob demanda e a ancestralidade recusa), versão em 12 caracteres, os mesmos Dockerfiles, tags e `VERSAO`, os mesmos 5 arquivos na release
  e o mesmo `instalar.sh`/`implantar.sh`. Sem commit, o último da `main` (como o disparo manual sem o campo).
- **A fonte em `/opt/genesis/fonte`, root 700**, um clone parcial só da `main` e sem tags (`--single-branch --no-tags
  --filter=blob:none`: o histórico inteiro da `main` para a ancestralidade, os arquivos só do commit implantado; nenhuma
  tag que um hash curto pudesse casar), sem credencial (`credential.helper` vazio e
  `GIT_TERMINAL_PROMPT=0`: um repositório que deixasse de ser público falharia em vez de pedir senha), com o endereço
  do `origin` reposto a cada execução e o `checkout --force` + `clean -ffdx` antes do build (nada de sobra no
  contexto).
- **Duas travas.** O `implantar.sh` segura a dele (`.implantacao.lock`) só enquanto roda; o build vem antes, então o
  script confere que ela está livre no começo (não segura: o `implantar.sh` a pega na etapa 6) e segura a sua
  (`.implantar-sem-actions.lock`) do começo ao fim, para duas execuções não montarem e trocarem ao mesmo tempo.
- **Fora do terminal.** O terminal da Hostinger é uma aba do navegador; no workflow, o `implantar.sh` rodava por um
  SSH a partir de um runner estável. Fechar a aba, cair a conexão ou o notebook dormir mandaria SIGHUP ao script no
  meio do `implantar.sh implantar` (as migrações ou a troca pela metade, sem a volta automática, sem a versão
  registrada e sem o resumo para o dono saber). Por isso, depois das conferências (que respondem na hora, no
  terminal), o script se roda de novo numa sessão própria (`setsid`: sem terminal, o SIGHUP e o Ctrl+C não chegam),
  com a entrada em `/dev/null`, uma cópia de si mesmo (o comando do README baixa de novo por cima do
  `~/implantar-sem-actions.sh`, e o bash lê o script aos poucos) e a trava herdada; a saída vai para
  `logs/implantar-sem-actions-<data>.log` (pasta 700, arquivo 600, os 10 últimos; o link
  `logs/implantar-sem-actions.log` é o da última) e o terminal só a mostra, saindo com o código dela.
  `--acompanhar` volta a mostrar. Nem `trap '' HUP` sozinho (a escrita no terminal que caiu falharia e o `set -e`
  pararia o script do mesmo jeito), nem `systemd-run` (a saída iria para o journal). O `--simular` roda no terminal.
- **A saída mostrada até a última linha (OP-B6).** O terminal (e o `--acompanhar`) mostrava o log com o
  `tail -f --pid`, que podia sair sem ler o que a implantação escreveu pouco antes de terminar: na CI da `main` de
  25/11/2026, o `--acompanhar` parou na etapa 6, sem o resumo, embora a implantação tivesse terminado (o código de
  saída vinha certo; só a tela ficava cortada, e a mesma saída cortada ia para o `ultima-implantacao.log` do vigia).
  O `tail --pid` também seguia para sempre um processo zumbi (o que terminou e ainda não foi recolhido pelo pai,
  como o órfão num container sem um init que recolha). No lugar dele, o script lê o log por um descritor aberto uma
  vez e, a cada 0,2 s, **confere se o processo vive antes de ler o que falta**; a última leitura é feita com o
  processo já terminado (o zumbi conta como terminado), então tudo o que ele escreveu antes de sair aparece. O
  Ctrl+C continua só parando de mostrar; a saída que não aceita mais escrita (o terminal que caiu) também.
- **Espaço mínimo de 5 GB** (`GENESIS_ESPACO_MINIMO_GB`) no disco do Docker e no do `/opt/genesis`: as 3 imagens
  somam ~700 MB, e o cache do build (dependências do pnpm, as camadas intermediárias) passa de 2 GB na primeira
  montagem; com folga para os logs e o backup. Medido com `df` antes do commit, já com as travas (OP-B12: abaixo do
  mínimo, a limpeza de emergência antes de recusar; Decisões técnicas (pouco disco, OP-B12)).
- **jq sem instalar na VPS.** O `--publicar-pdv` lê a API pública do GitHub (sem token: 60 consultas por hora bastam)
  com o `jq` da imagem `genesis-backup` que acabou de ser montada (`docker run --network none`), mantendo a decisão
  "sem jq na VPS" da página de download. O download do release vai só por `https` (`--proto =https`, também nos
  redirecionamentos). Mesmas regras do workflow: versão mais alta publicada, `.sha256` de uma linha, hash calculado
  do arquivo, falha do GitHub = aviso, lista vazia = `retirar`.
- **URLs públicas pelos domínios do `/opt/genesis/.env`** (o que o Traefik serve; o padrão do workflow se faltar;
  `GENESIS_API_URL`/`GENESIS_ERP_URL`/`GENESIS_DOWNLOAD_URL` como as variáveis do environment), com as mesmas 20
  tentativas de 6 s e as mesmas conferências.
- **Limpeza:** depois de uma implantação boa, o `limpar` do `implantar.sh` já deixa só a atual e a anterior; o script
  cobre a que falhou (ficam as 3 imagens mais recentes de cada nome, `GENESIS_MANTER_IMAGENS`, nunca a atual nem a
  anterior) e o cache do build com mais de uma semana (`docker builder prune --filter until=168h`: o da semana fica,
  para a próxima montagem ser rápida).
- **O script vem da `main`** (raw.githubusercontent.com), não do commit implantado: é o mesmo nível de confiança do
  código que vai para a produção, e um commit antigo é implantado com as regras de hoje. Voltar para a versão
  anterior continua sendo o `implantar.sh voltar` (as imagens dela ficam); um commit anterior ao I1b (sem o
  Dockerfile do backup) é recusado.
- **Só para os testes:** `GENESIS_PASTA`, `GENESIS_REPOSITORIO` (um clone local), `GENESIS_BUILD_OPCOES` (o proxy de
  uma sessão), `GENESIS_CONFERIR_TENTATIVAS`/`GENESIS_CONFERIR_INTERVALO`. O teste de unidade usa dublês de `docker`,
  `curl`, `df`, `id`, `nice` e `ionice` e o `git` de verdade; o ensaio de ponta a ponta é o `testar-local.sh
  --sem-actions`. Decisão 215 do `apps/api/README.md`.

## Decisões técnicas (pouco disco, OP-B12, 29/12/2026)

Pergunta do dono (29/12/2026): o disco da VPS em 81% de uso, se o vigia limpa sozinho. Limpava só no fim de cada
implantação (`limpar_imagens` e o `limpar` do `implantar.sh`), e a conferência do espaço recusava antes de tudo: com
menos de 5 GB livres, a limpeza do fim nunca rodava e o vigia falhava commit após commit.

- **Limpar antes de recusar, uma vez.** Abaixo do mínimo (`GENESIS_ESPACO_MINIMO_GB`, ou o
  `GENESIS_ESPACO_MINIMO_PDV_GB` do `--so-pdv`), o `conferir_espaco` faz a limpeza de emergência e mede cada disco
  de novo; só recusa (código 1, como antes) se algum continuar abaixo, com o que liberou e o que conferir. Uma vez
  por execução: a execução desacoplada (fora do terminal) não confere o espaço de novo.
- **Só com as travas.** O espaço passou a ser conferido depois de pegar a trava deste script (nenhum build em
  andamento) e de conferir a do `implantar.sh`, e a limpeza **segura** a do `implantar.sh` enquanto roda (solta
  antes da etapa 6, que a pega de novo): nenhuma implantação, troca de versão ou `voltar` corre junto. Com a trava
  do `implantar.sh` presa, não limpa e recusa com o `75` de sempre (o vigia tenta de novo na próxima rodada, em vez
  de dar o commit por falho), também se ela for pega entre a conferência e a limpeza. Acima do mínimo, nada muda
  (só a ordem das mensagens de OK: as travas antes do espaço).
- **O que a limpeza remove:** o `limpar_imagens` de sempre (as imagens do Genesis além das 3 mais recentes de cada,
  nunca a atual nem a anterior), o `docker image prune -f` (as imagens sem nome, sem o `-a`: nunca uma imagem com
  nome nem uma usada por container) e o `docker builder prune -f` sem o filtro de uma semana (o cache inteiro do
  build). Não remove volume, container, imagem de terceiros com nome, banco, backup nem os arquivos do RustFS: o que
  ocupa o disco por outros motivos (os backups, os logs) fica para o dono conferir, e a mensagem diz onde. Um
  `docker system prune -a` ou apagar imagens com nome de terceiros podia levar uma imagem que o compose sobe de novo
  (o PostgreSQL, o RustFS, o Traefik) e deixar a volta sem o que precisa.
- **O registro:** a saída diz o espaço de cada disco antes e depois (em GB com uma casa) e quanto foi liberado (o
  maior ganho entre os discos, que costumam ser o mesmo); vai para o `ultima-implantacao.log` do vigia (a saída da
  chamada inteira, inclusive o que roda antes de desacoplar). O `estado.json` público continua só com
  `{pedido, commit, resultado, inicio, fim}`.
- **`--simular`:** diz a limpeza que faria (as imagens que removeria, o `image prune` e o `builder prune`), avisa que
  nada foi removido e segue a simulação sem recusar (não dá para saber, sem limpar, se bastaria).
- **Testes** (`teste/testar-implantar-sem-actions.sh`, com os dublês do `df` e do `docker`, que registra as duas
  travas presas na hora do `image prune` e passa a responder o espaço depois da limpeza): a limpeza que libera
  (segue, uma vez, as travas presas, a ordem trava → limpeza → nova medida → commit, a trava do `implantar.sh` livre
  de novo quando o dublê dele a tenta na etapa 6, como o de verdade, e a limpeza do fim continua com o filtro de uma
  semana), a que não basta (recusa 1 com a mensagem nova, sem implantar), a trava do `implantar.sh` presa antes da
  conferência e a pega entre ela e a limpeza (o dublê do `df`, que só roda no `conferir_espaco`, a prende; nada
  limpo, 75), acima do mínimo (nenhuma limpeza no começo), os mínimos com o zero à esquerda (`08`, `09`: lidos em
  decimal, não em octal), `--simular` e o `--so-pdv` (libera e segue; não basta e recusa antes do GitHub). Decisão
  300 do `apps/api/README.md`.

## Decisões técnicas (vigia da implantação, OP-B4, 24/11/2026)

- **A VPS busca, a sessão nunca conecta.** A sessão só sai por HTTPS e não deve ter a chave SSH nem segredo da
  produção (plano OP › Fora do escopo). O pedido é uma tag do repositório público (escrita = as mesmas pessoas que
  juntam na `main`); a VPS lê com `git ls-remote --tags` sem credencial (`credential.helper` vazio,
  `GIT_TERMINAL_PROMPT=0`, limite de 5 min por comando). Nenhum workflow dispara com essas tags (o `ci.yml` só no
  push da `main`; o `pdv-release.yml` nas `pdv-v*`, à mão e no push da `main` que muda o
  `apps/pdv/Directory.Build.props`).
- **Escolha do pedido.** Nome exato `implantar/` ou `implantar-pdv/` + `AAAAMMDD-HHMMSS` (UTC; outro nome não é
  pedido), a data e hora do nome ordena; a tag anotada vale pelo commit dela (`^{}`). Roda só o mais novo não visto;
  os anteriores ficam "pulado" quando ele começa. A lista `vistos` (uma linha por pedido, só acrescentada) é criada
  pelo `instalar-vigia.sh`, que marca as tags existentes como vistas na primeira instalação, depois de um
  `--desligar` (pedido feito com o vigia desligado não roda de surpresa) e sempre que a lista não existia, mesmo com
  o timer ligado (a pasta do vigia apagada ou restaurada sem ela); numa reinstalação com o timer ligado e a lista no
  lugar, os pendentes continuam valendo. Sem a lista, o vigia não implanta nada: senão, toda tag antiga pareceria
  nova (as tags não são apagadas depois de atendidas). Um pedido que esperava a trava (`recebido`) e fica como visto
  na reinstalação passa a `recusado` no `estado.json`, com o fim, para a sessão não esperar para sempre.
- **Volta para antes do OP-B4.** O vigia implanta, mas o `genesis-web` daquele commit não tem a rota nem a
  montagem do `estado.json` (404 depois da troca). Até o OP-B7, o `pedir-implantacao.sh` conferia as duas no commit
  (`git show` do `genesis.conf` e do `docker-compose.yml`) antes de criar a tag e recusava sem `--sem-estado`; desde
  o OP-B7 a sessão não cria tag, e essa volta (só por pedido manual do dono) se confere com `--estado`.
- **Recusa antes de chamar.** O vigia confere o commit num clone parcial próprio (`vigia/repo.git`, bare, só a
  `main`, sem tags e sem os arquivos) e dá "recusado" ao que não descende da `main`, sem chamar o script (que também
  recusaria). Rede fora: a rodada sai com 0 e tenta na seguinte (uma linha no log, não uma a cada 2 minutos).
- **Trava ocupada = próxima rodada.** O vigia confere livres as travas do `implantar-sem-actions.sh` e do
  `implantar.sh` antes de começar, e o `implantar-sem-actions.sh` passou a sair com **75** (EX_TEMPFAIL) quando a
  recusa é pela trava (as outras falhas continuam com 1): se outra implantação pegar a trava no mesmo instante, o
  pedido volta a "recebido", sem virar falha. O vigia tem a própria trava (uma rodada por vez).
- **O `implantar-sem-actions.sh` da `main` de agora**, copiado para `vigia/` antes de cada chamada (só se mudou),
  pela mesma regra da implantação sem o Actions ("um commit antigo é implantado com as regras de hoje"). A chamada é
  a de sempre (fora do terminal, log em `logs/`), com a entrada em `/dev/null` e a saída em
  `vigia/ultima-implantacao.log`.
- **Autoatualização** depois de cada `ok`: o `vigia-implantacao.sh` do commit implantado, só se o sha256 mudou, e
  só se for um script bash válido; gravado por rename (a rodada em andamento continua lendo o arquivo antigo). Numa
  volta a um commit antigo, vale o vigia daquele commit (o que está no ar; a próxima implantação da `main` traz o de
  hoje); commit sem o vigia (anterior ao OP-B4) mantém o atual. Falhar aqui não desfaz a implantação. As unidades do
  systemd só mudam pelo `instalar-vigia.sh`.
- **systemd:** `genesis-vigia.service` `Type=oneshot` com `Nice=10`, `IOSchedulingClass=idle`, `HOME=/root` e
  `TimeoutStartSec=3h`; `KillMode=process`: parar o serviço (ou o limite) encerra o vigia, nunca a implantação que
  ele chamou (o `implantar.sh` pela metade é o pior caso); a rodada seguinte espera ela terminar e dá o pedido como
  "falhou" (interrompida), com a versão no ar no log. `genesis-vigia.timer`: 1 minuto depois de ligado ou do boot e
  2 minutos depois do fim de cada rodada (`OnUnitInactiveSec`), então uma rodada que implanta nunca tem outra por
  cima. Nada escuta porta: só o HTTPS de saída que a VPS já tem.
- **Saída pública:** `download/implantacao/estado.json` (root:101 640, pasta 750, criada pelo `instalar.sh` e pelo
  vigia), montada só leitura no `genesis-web` ao lado do `pdv/` e servida em `/implantacao/estado.json`
  (`application/json`, `no-cache`; qualquer outro nome em `/implantacao` é 404, como no `/pdv`), gravada por arquivo
  novo + rename. Campos fixos, valores validados por expressão antes de escrever (sem jq na VPS). `inicio` = quando o
  vigia recebeu o pedido; `fim` = `null` até o resultado.
- **Testes:** os da seção acima; o `testar-local.sh` confere a rota e as permissões da pasta. Decisão 217 do
  `apps/api/README.md`.

## Decisões técnicas (memória da tarefa, OP-B5, 24/11/2026)

- **O que estourou.** No ensaio do OP-B2, o `empresa-criar` passou dos 128 MB do `genesis-tarefa` ("Memory cgroup
  out of memory"). Medido de novo, comando por comando: a imagem da API montada como em produção, o PostgreSQL 18,
  cada comando sozinho num container com folga (512 MiB) e depois no limite final. O número que importa é o pico do
  cgroup (`memory.peak` no cgroup v2 da VPS, `memory.max_usage_in_bytes` no v1 da sessão: o que o kernel compara com
  o limite, com o cache de arquivos); o anônimo e o heap do V8 foram medidos à parte.

  | Comando | Pico do cgroup | Heap do V8 usado |
  |---|---|---|
  | `migrar-controle` | 92–100 MiB | 60 MB |
  | `particoes` | 92–98 MiB | 60 MB |
  | `admin-criar` | 110–121 MiB | 59 MB (mais os 19 MiB do argon2, fora do heap) |
  | `empresa-criar` | 112–120 MiB | 71–76 MB (o argon2 da senha provisória, as migrações e as referências) |
  | `migrar-empresas`, 1 empresa | 117 MiB | 72 MB |
  | `migrar-empresas` e `referencias`, 4 ou mais empresas (4, 10, 11 e 31) | 124–138 MiB | 81–88 MB |

  O pico para de subir a partir de 4 empresas: o lote padrão (`MIGRACAO_LOTE` = 4) migra 4 bancos em paralelo. Com
  os 128 MB de antes, **o `migrar-empresas` da implantação estouraria assim que houvesse 4 empresas**, e o
  `empresa-criar` passava perto (o OOM do ensaio).
- **O que era da sessão e o que é da aplicação.** A suspeita do plano era o certificado do proxy da sessão nas imagens
  base (`NODE_EXTRA_CA_CERTS` com 123 certificados): a mesma pasta `/app` sobre a base com o certificado e sobre a
  `node` pura dá o mesmo pico (diferença dentro do ruído, ~2 MiB). Os 10 a 15 MiB a mais que apareciam vinham do
  **`HEALTHCHECK` da imagem da API**, que o container de tarefa herdava: o Docker o roda a cada 5 s no período inicial
  (40 s) e a cada 15 s depois, e cada verificação é um `node` a mais (~40 MB de RSS) dentro do mesmo limite, pedindo
  um `/saude` que ninguém serve. Isso vale em produção também. Da aplicação: só carregar o grafo de serviços da API
  (`criarServicos`, com Nest, AWS SDK, exceljs, pg-boss e os schemas do `@genesis/shared`) custa ~85 MiB do cgroup
  (~55 MB de heap) antes de qualquer trabalho; o lote de 4 migrações em paralelo soma ~40 MiB; o argon2, 19 MiB nos
  comandos que geram hash.
- **A escolha: tirar o que era à toa e redistribuir, sem passar do teto.** O `genesis-tarefa` desliga o healthcheck
  (`healthcheck: disable: true`) e fica com **192 MB e heap de 128 MB** (dois terços do container); a **API cede
  64 MB e fica com 1984 MB**, com o heap de 1,5 GB sem mudança (sobram 448 MB fora do heap, eram 512; o pico de heap
  medido na massa de carga de 4 milhões de movimentos foi de 348 MB, decisão 176 do README da API). Soma: 1984 + 128
  + 192 + 64 + 192 = 2560 MiB, o teto da decisão do dono de 03/11/2026, que não muda (por isso sem pergunta nova). No
  limite final, o maior pico medido foi 137 MiB de 192 (71 %), com o heap em 88 de 128 MB.
- **A transição (aceita como transitória).** O `implantar.sh implantar` roda o `migrar-controle` e o `migrar-empresas`
  com o compose da versão **nova** (a tarefa de 192 MB), e a `genesis-api` da versão em produção só é recriada no
  passo 4/4, depois das migrações. Na **primeira implantação com o OP-B5**, a API ainda está com o limite antigo de
  2048 MB enquanto as migrações rodam: por alguns minutos, os limites somados ficam em 2048 + 128 + 192 + 64 + 192 =
  **2624 MiB**, 64 MiB acima do teto da D13. É só limite (não uso: a API usa bem menos que o limite), a VPS tem 8 GB, e
  a partir da troca do passo 4/4 a soma volta a 2560 MiB; a mesma janela se repete na implantação seguinte a um
  `voltar` para uma versão anterior ao OP-B5. Não vale um passo a mais no `implantar.sh` (recriar a API antiga com
  1984 MB antes de migrar seria um reinício a mais da API em produção) por alguns minutos de folga de limite.
- **`voltar` para uma versão anterior ao OP-B5.** O `voltar` sobe a versão anterior com o compose dela, e o
  `implantar.sh tarefa` usa o compose da versão em produção: depois de voltar para uma release anterior ao OP-B5, a
  API volta a 2048 MB e a tarefa a **128 MB, heap de 96 MB e o healthcheck herdado**. Com 4 empresas ou mais, um
  `implantar.sh tarefa migrar-empresas` (ou `referencias`) estoura de novo, e o `empresa-criar` passa perto (o OOM
  do ensaio do OP-B2). Nesse caso, implante de novo uma versão com o OP-B5 antes de rodar esses comandos à mão; a
  migração da implantação seguinte já usa a tarefa nova.
- **Fora, de propósito.** Um grafo de serviços enxuto para os CLIs (cada comando importando só o que usa) tiraria
  ~35 MB de heap e ~50 MiB do pico, mas mexe no grafo que a API e os testes usam; fica para se a tarefa voltar a
  apertar. Baixar o lote das migrações na tarefa cortaria parte dos ~40 MiB, mas alonga a implantação com muitas
  empresas. O `recalcular-saldos` de uma empresa do tamanho da massa de carga (heap de 348 MB) não foi medido na
  tarefa e não caberia no heap dela.
- **Teste.** O `testar-local.sh` confere o healthcheck desligado e mede o pico de cada comando no limite de produção
  com 4 empresas (`migrar-controle`, três `empresa-criar`, `migrar-empresas`, `referencias` e `particoes`); um
  estouro é SIGKILL e falha o teste. O PostgreSQL do override passou de 512 para 1536 MiB: os dados ficam num tmpfs,
  que conta na memória do container, e com as 4 empresas e a cópia do ensaio de restauração os 512 MiB derrubavam o
  PostgreSQL de teste. Ensaio `testar-local.sh --sem-actions` em 24/11/2026: verde (picos de 92 a 134 MiB). Decisão
  216 do `apps/api/README.md`.

## Decisões técnicas (implantação automática da main, OP-B7, 25/11/2026)

- **Por quê.** A rede da sessão recusa escrita no caminho `git/refs` da API do GitHub (criar e juntar PR funcionam):
  a sessão não cria a tag de pedido do OP-B4. O dono decidiu (D119 = A) que o merge que ele libera vale também como
  "pode implantar". O vigia continua só lendo o repositório público.
- **Uma coisa por rodada, nesta prioridade:** o pedido manual por tag (na hora, fora da janela também), a ponta da
  `main` e o PDV. A leitura é um `git ls-remote --heads --tags` (a ponta da `main` sai dele, sem fetch a cada 2
  minutos); o `fetch` do clone parcial só roda quando há o que implantar (a ancestralidade e a cópia do
  `implantar-sem-actions.sh` da `main`).
- **Uma vez por commit.** `vigia/main-tratados` (só acrescentada, uma linha por commit: o commit, o resultado e
  quando) guarda cada ponta tratada: `ok`, `falhou`, `recusado` (a `main` reescrita entre o `ls-remote` e o `fetch`),
  `ja-no-ar` e `no-ar-na-instalacao` (a ponta já era a versão no ar) e o commit de um pedido manual. A ponta que já é a
  versão no ar (`versoes/atual`) fica tratada sem implantar: cobre a instalação, a autoatualização do vigia (o vigia
  novo não tem a lista e não implanta de novo o que acabou de subir) e a implantação feita pelo dono no terminal (se
  o `estado.json` mostrava o `recebido` dela, ele termina como `ok`, e o acompanhamento da sessão não fica sem
  resultado). Só a
  ponta conta: um merge que nunca foi a ponta numa rodada (dois merges seguidos) entra junto com o seguinte.
- **A volta do dono fica.** O `implantar.sh voltar` muda o `versoes/atual` para a anterior, mas a ponta já está na
  lista: o vigia não a implanta de novo. A falha também não repete sozinha (o próximo merge ou um pedido manual).
- **Janela no horário de Brasília**, `TZ=America/Sao_Paulo` (sem o tzdata, `<-03>3`: o Brasil não tem horário de
  verão desde 2019), em horas cheias. O arquivo `vigia/janela` (root 600) tem `17-24` (o padrão da D119) ou outra
  janela no mesmo formato, inclusive passando pela meia-noite, ou `nenhuma`; fora do formato vale o padrão, com uma
  linha no log (mais seguro implantar fora do pico que parar de implantar). Na janela, o `estado.json` mostra
  `recebido` e o log, uma vez, a hora prevista. A publicação só do PDV também espera a janela (nada automático no
  horário das lojas, mesmo sem reiniciar nada); o pedido manual não.
- **PDV pela tag `pdv-vX.Y.Z`.** O `ls-remote` já traz as tags: a de versão mais alta (`sort -V`) e o commit dela são
  a chave (`vigia/pdv-tratados`); quando a chave muda, o `implantar-sem-actions.sh --so-pdv` faz as conferências do
  `--publicar-pdv` (o release publicado mais novo, o sha256 do `.sha256` e do arquivo baixado, o que a página já
  serve). Assim a API do GitHub (60 consultas por hora sem token) só é lida quando há tag nova, não a cada 2 minutos.
  Uma tag por vez, passada ao `--so-pdv` (`--tag=<tag>`): sem ela, a tag que nasce antes do release (o
  `publicar-release.sh` e o workflow) achava o release anterior, que a página já servia, e ficava tratada como "nada
  a publicar" para sempre. Os códigos: `0` = tratada (publicada ou nada a publicar), `65` = arquivo inválido (tratada
  como `falhou`, não repete: o único definitivo), `69` = o GitHub sem responder, o release incompleto ou o da tag
  ainda não publicado, e qualquer outro (o `1`: o Docker, o espaço, a imagem, a página que não respondeu) = tenta de
  novo 15 minutos depois (só para a mesma tag), sem marcar a tag nem escrever no `estado.json`; `75` = trava (a
  próxima rodada). O `--so-pdv` não pede os 5 GB do build, só 1 GB para o instalador. A espera guarda o sha256 que a
  página servia e o inicio da primeira tentativa: a publicação que trocou a página e falhou na conferência da URL
  sai `ok` na tentativa seguinte, e o `inicio` do `estado.json` é o desta tag (o `pdv` com a mesma versão no ar
  casava com a publicação de outro dia).
- **O `--so-pdv` nunca retira o instalador** (sem release publicado, a página fica): retirar sozinho por um rascunho ou
  um pre-release seria pior que deixar o que está. Ele usa a versão no ar (a release dela para o `implantar.sh pdv
  publicar` e a imagem do backup para o `jq`) e confere pela URL só a página de download.
- **`estado.json` do PDV só quando muda algo.** `pedido` = `pdv` e `commit` = a versão no ar, escrito quando a página
  passou a servir outro sha256 (`ok`) ou o release tem arquivo inválido (`falhou`); o "nada a publicar" (o caso de
  toda instalação) e as esperas não apagam o resultado da última implantação. A sessão lê um `pdv` de um commit que inclui o dela como "está no ar".
- **A sessão só acompanha.** `scripts/acompanhar-implantacao.sh` confere a `origin/main`, avisa a janela (a padrão;
  a da VPS só o dono vê) e espera o `estado.json` de um commit que inclui o dela (o vigia implanta a ponta); o
  `pedir-implantacao.sh` ficou como aviso. Nenhum dos dois chama o `gh`.
- **Interrompida.** A implantação automática interrompida (a VPS reiniciou) fica `falhou` e tratada, como o pedido
  manual; a publicação só do PDV interrompida tenta de novo (troca só arquivos da página, por rename).
- **Testes:** `testar-vigia-implantacao.sh` (os cenários do OP-B4 com a versão no ar igual à ponta e, à parte, os do
  OP-B7: a ponta implantada uma vez, a falha que não repete, a volta do dono, 16:59/17:00/23:59/00:00, a janela 22-6 e
  fora do formato, a instalação com a versão no ar igual e diferente, o PDV publicado sozinho, o nada a publicar, a
  tag antes do release publicado, a falha passageira, o inválido, a tag manual com prioridade e dentro da janela, a
  `main` antes do PDV, a interrompida e a ponta implantada pelo terminal), o
  `--so-pdv` no `testar-implantar-sem-actions.sh` e o `scripts/testar-acompanhar-implantacao.sh`. Decisão 218 do
  `apps/api/README.md`. Nada roda na produção até o dono reinstalar o vigia.

## Decisões técnicas (o vigia se atualiza por inteiro, OP-B9, 25/11/2026)

- **Por quê.** A sessão não tem SSH (D121): a rede dela fecha a porta 22 e não há onde guardar a chave com segurança.
  Até o OP-B8, depois de um `ok` o vigia só trocava o próprio `vigia-implantacao.sh`; a unidade, o timer e o resto
  do que o `instalar-vigia.sh` prepara só mudavam quando o dono reinstalava. Agora a reinstalação depois do PR-16b é a
  última feita à mão.
- **A cópia do instalador em `/opt/genesis/vigia`.** A `~/instalar-vigia.sh` é a que o comando de instalar baixou e
  nada a atualiza; por isso a instalação (à mão e a autoatualização) deixa uma cópia do `instalar-vigia.sh` em
  `/opt/genesis/vigia` (700), sempre a da instalação aplicada, e o README e o CLAUDE.md mandam usar essa no
  `--estado` e no `--desligar`.
- **Quem instala é o instalador do commit implantado.** Depois do `ok`, o vigia lê do clone parcial o
  `instalar-vigia.sh` daquele commit e o roda com `--autoatualizar <commit>` (fora do terminal, `timeout` de 15
  minutos). O instalador do próprio commit sabe o que aquela versão precisa (uma etapa nova da instalação vem com
  ela). A linha `# genesis-vigia-autoatualizar: 1` diz ao vigia que ele aceita o `--autoatualizar`; sem ela (um
  commit anterior ao OP-B9: uma volta do dono), o vigia faz como antes, só o programa do vigia, e não desfaz a
  instalação. A trava do vigia passa ao instalador pelo descritor 9 (`GENESIS_VIGIA_TRAVA=herdada`): nenhuma rodada
  começa no meio da troca. A cópia do `implantar-sem-actions.sh` vem da `main` (a mesma regra do vigia: o script de
  implantar é o da `main`, não o do commit).
- **Tudo conferido antes de trocar qualquer coisa.** Os cinco arquivos são lidos primeiro (os scripts com o
  `#!/usr/bin/env bash` e o `bash -n`); a unidade e o timer passam pelo formato esperado (o serviço `oneshot` que roda
  `/opt/genesis/vigia/vigia-implantacao.sh` com `KillMode=process`; o timer `Unit=genesis-vigia.service`, com
  `OnUnitInactiveSec=` e `WantedBy=timers.target`: os mesmos nomes, nunca um segundo timer) e pelo
  `systemd-analyze verify`, que recusa com erro **ou aviso** sobre eles (ele sai com 0 numa chave desconhecida ou num
  valor que não entende: o systemd ignoraria a linha). A instalação à mão passou a fazer a mesma conferência.
- **Só o que mudou (sha256), por rename, unidades primeiro.** Antes da primeira troca, ao lado de cada destino ficam
  prontas a cópia nova e uma ligação (hard link) com o arquivo de antes: a troca e a volta são só renames, que não
  pedem espaço em disco (o disco que enche no meio não deixa a instalação pela metade). As novas unidades entram por
  rename, o `daemon-reload` roda, o timer que mudou leva um `try-restart` (que só mexe no timer ligado: o desligado
  pelo dono continua desligado; nunca `enable` nem `start`) e o timer que estava ligado tem de continuar ligado; se
  ele parou e não está mais habilitado, o dono o desligou no meio (o `--desligar` não espera a trava): não é falha e
  ele continua desligado. Depois, os scripts por rename: a rodada em andamento continua lendo o arquivo antigo (o
  bash lê o script aos poucos). Qualquer falha, nas unidades ou nos scripts, põe todos os arquivos de antes de volta
  (rename, `daemon-reload` e o timer religado só se tinha caído e continua habilitado): fica tudo como estava
  (`falhou`, código 1). Se nem a volta se completa (70), o registro fica `pendente` e a rodada seguinte refaz a
  instalação inteira. O que falta das etapas 5 e 6 (a janela com o
  padrão, as listas dos tratados, a pasta pública) é criado; o que existe não muda; a etapa 4 (os pedidos antigos por
  vistos) não roda.
- **O resultado fica em `vigia/instalacao`** (root 600: o commit, `ok`/`recusado`/`falhou`/`pendente`/
  `sem-autoatualizar`/`sem-commit`/`instalacao`, quando e o sha256 do vigia instalado depois) e o motivo só no
  `vigia.log`; nada vai ao `estado.json`. `recusado` e `falhou` não repetem (a próxima implantação `ok` tenta a dela);
  `pendente` (o arquivo não veio do repositório público, a rede, ou a volta que não se completou) tenta de novo a
  cada rodada, com uma linha no log, refeita como depois do `ok` que a deixou (numa volta a um commit anterior ao
  OP-B9, troca o programa, como a volta teria feito); `sem-commit` (a versão no ar não está na `main` do clone, mesmo
  depois de buscá-la: um commit implantado pelo terminal fora dela) deixa a instalação atual, sem nova tentativa até
  a próxima implantação `ok`.
- **A transição sem comando do dono.** O vigia do OP-B7 instalado, ao implantar o primeiro commit com o OP-B9, troca
  só o programa (a regra dele). No começo de cada rodada, o vigia novo confere a instalação: se o `vigia/instalacao`
  não existe ou o sha256 dele não é o do vigia instalado (outro vigia o trocou), aplica a instalação do commit no ar
  (o `versoes/atual`, resolvido no clone e conferido na `main`). Uma volta do dono pelo terminal (`implantar.sh
  voltar`) não troca o vigia, então não dispara nada; e o vigia novo nunca se troca sozinho, nessa conferência, por um
  de um commit anterior ao OP-B9 (`sem-autoatualizar`). Sem o `instalar-vigia.sh` do commit (a rede), a conferência
  não grava nada (não se sabe se o commit tem o `--autoatualizar`): a rodada seguinte decide de novo, com uma linha
  no log só.
- **Testes:** `testar-vigia-implantacao.sh` (a unidade e o timer que mudam, trocados e recarregados; só o service
  mudado, sem o `try-restart` do timer; os iguais, sem nada regravado; o timer fora do formato e a unidade com aviso
  do `systemd-analyze`, recusados, ficando as antigas, também na instalação à mão; o `daemon-reload` e o
  `try-restart` que falham e o timer que não fica ligado, desfeitos; o rename de um script que falha depois das
  unidades (o disco cheio), desfeito por inteiro, e a volta que também falha, `pendente` e refeita; o vigia desligado
  que continua desligado, também com o `--desligar` no meio da troca; a volta a um commit sem o `--autoatualizar`, o
  merge seguinte pelo vigia antigo e a rodada que compara o sha256 do registro; o arquivo que não veio, também numa
  volta a um commit anterior ao OP-B9; a conferência com o commit no ar anterior ao OP-B9 (`sem-autoatualizar`, sem
  trocar o vigia) e com a versão no ar fora da `main` (`sem-commit`); a cópia do `instalar-vigia.sh` em
  `/opt/genesis/vigia`; a transição com o vigia do OP-B7 de verdade, o do `e539ed0`, quando o histórico o tem; nada
  no `estado.json`). Decisão
  219 do `apps/api/README.md`. Vale na VPS a partir da primeira implantação de um commit com o OP-B9 pelo vigia.

## Decisões técnicas (a página de download em dois endereços, OP-B10, 25/12/2026)

Plano `docs/planos/operacao-sem-actions-plano.md` › OP-B10; D281 (`docs/planos/decisoes-do-dono.md`), com as
palavras do dono: "Hospede essa versão do pdv e as próximas em downloadgenesis.grupoicebeer.com.br". Aplicado pela
recomendação do plano (o pedido não disse mais nada): os dois endereços ficam; o antigo continua nas conferências e
no `estado.json`; o novo é o das lojas; cada versão nova do PDV continua vindo do GitHub Release criado pelo dono
(D120).

- **Um router próprio, não `Host(a) || Host(b)`.** O label novo (`genesis-download-alternativo`) usa o mesmo
  entrypoint, o mesmo certresolver e o mesmo serviço do `genesis-download`, no mesmo container. Com uma regra só para
  os dois nomes, o Traefik pediria um certificado só com os dois: o `downloadgenesis` ainda sem DNS (ou uma falha do
  Let's Encrypt nele) poderia travar a emissão e a renovação do certificado do `download.`, que é o das conferências
  e o do `estado.json`. Com dois routers, cada um tem o seu.
- **Sem comando novo na VPS.** O endereço sai de `${DOWNLOAD_DOMINIO_ALTERNATIVO:-downloadgenesis.grupoicebeer.com.br}`
  no `docker-compose.yml`: o `.env` de produção, que o `instalar.sh` não sobrescreve, continua valendo sem a linha, e
  a primeira implantação pelo vigia já põe o endereço no ar. O `compose.env.exemplo` traz a linha, para a instalação
  nova e para quem precisar trocar o nome (com o `:-`, a linha vazia também dá o padrão: não há como desligar o
  segundo endereço pelo `.env`; o Traefik pede o certificado dele assim que o router sobe).
- **nginx: o mesmo `server`, um nome a mais.** `server_name ~^download(?:genesis)?\.` (antes `~^download\.`, que não
  casava com `downloadgenesis.`): os mesmos `location`, cabeçalhos e CSP; grupo sem captura, para o `$1` do
  `Content-Disposition` do instalador continuar o do `location`. `downloadx.`, `meudownload.`, `genesis.`, o do ERP ou
  um nome sem ponto continuam no `default_server` do ERP. Nada do ERP muda.
- **As conferências continuam no `download.`** (o `implantar-sem-actions.sh`, o `scripts/acompanhar-implantacao.sh`,
  o `preparar-release-manual.sh --conferir` e o `estado.json`): é o endereço com o certificado que já existe e o que
  o vigia e a sessão sabem acompanhar; mudar seria trocar o que já funciona sem ganho.
- **Testes:** `teste/testar-dominios-download.sh` (job `imagens` do CI e do `scripts/verificar-local.sh`): o compose
  de produção sem a variável, com ela vazia, com ela num `.env` e com o `compose.env.exemplo` como `.env`, sempre com
  os dois routers separados, com o certresolver, o entrypoint e o serviço, e o router antigo igual; e, na imagem do
  ERP montada, `download.` e `downloadgenesis.` (também em maiúsculas) com a página, o `atual.json`, o instalador
  (`attachment` com o nome certo), o `.sha256`, o `estado.json` e a CSP do download, e oito nomes parecidos no ERP. O
  `testar-local.sh` confere o segundo endereço pelo Traefik local (a página, o instalador publicado e o
  `estado.json`). Decisão 263 do `apps/api/README.md`. Sem migração; API, banco e PDV sem mudança.

## Decisões técnicas (banco na VPS)

Plano `docs/planos/banco-na-vps-plano.md` (D161: o banco e os arquivos saem do Cloud SQL e do bucket do Google, que
ficaram com o faturamento suspenso, para containers na VPS).

### BV-B1 — o backup aprende o que a migração precisa (23/12/2026)

- **`restaurar --pasta` não toca no bucket.** Sem as `ARMAZENAMENTO_*` e sem o `preparar_bucket`: na migração o
  bucket do Google pode estar fora, e o destino novo ainda não existe. A pasta é lida no lugar (sem cópia em
  `/trabalho`: os dumps de 03/12 já estão no disco da VPS) e pode ser montada só leitura; nada nela é apagado, nem o
  manifesto (no modo bucket o manifesto baixado é um temporário).
- **Tudo conferido antes do primeiro `CREATE DATABASE`.** O manifesto tem de ser um objeto com a lista `bancos`, do dia
  pedido (`.dia`); cada nome de banco no formato `^[a-z_][a-z0-9_]{0,62}$`; o `arquivo` de cada banco pedido igual a
  `<banco>.dump` (casando com `^[a-z0-9_]+\.dump$`: um manifesto adulterado não aponta para fora da pasta); o arquivo
  presente e legível; o sha256 igual ao do manifesto. Um dump corrompido no meio da lista não deixa metade dos bancos
  restaurados.
- **O nome final só aparece no fim (banco com o nome final = restaurado por inteiro).** A restauração cria
  `<destino>__rest` (com o comentário `MARCA_RESTAURACAO`, para quem o vir no `\l+`), faz os ajustes e o `pg_restore`
  nele, tira a marca e só então `ALTER DATABASE <destino>__rest RENAME TO <destino>`, que é atômico. Por isso a
  migração do BV-B3 pode pular, sem conferir mais nada, os bancos que já existem com o nome final. Uma marca no banco
  final não bastaria: o processo pode morrer entre o `CREATE DATABASE` e o `COMMENT` (dois comandos; o `CREATE
  DATABASE` não roda em transação), e sobraria um banco vazio, sem marca, com o nome final. O destino tem até 57
  caracteres (o temporário cabe nos 63 do PostgreSQL).
- **Falha e interrupção apagam o temporário.** Se um passo falha, ou chega INT, TERM ou HUP (Ctrl+C, o SIGTERM que o
  tini repassa no `docker stop` ou no `compose run` encerrado, a sessão caída), a restauração para o `pg_restore` e
  apaga o temporário com `drop database ... with (force)` (a sessão do `pg_restore` parado pode ainda estar terminando
  no servidor; o banco é desta chamada). O `pg_restore` roda em segundo plano com `wait`: em primeiro plano, o bash só
  rodaria o trap quando ele terminasse, depois do prazo do `docker stop` (e aí viria o SIGKILL). O que sobrar de um
  processo morto à força (SIGKILL, VPS reiniciada, ou o `drop` que também falhou) é apagado pela restauração seguinte
  antes de começar, com o `drop` comum, que recusa se alguém estiver conectado nele (o `pg_restore` órfão de um
  SIGKILL, ou outra restauração): aí a restauração recusa e explica. Ensaiado com o PostgreSQL 16 da sessão (TERM, INT,
  HUP e KILL no meio de um `pg_restore` de 1,5 milhão de linhas, também com uma role sem superusuário, só `CREATEDB`).
  Depois de cada banco, INT, TERM e HUP voltam a como estavam antes (o `trap -p` guardado), e não ao padrão: num bash
  que começou com o SIGINT ignorado (um `&` de script não interativo, como o passo do `verificar-local.sh`), o trap do
  INT não pega (POSIX), mas o `trap -` o punha no padrão (bash 5.2), e no `todos` um SIGINT no segundo banco matava a
  restauração sem trap (o temporário e o `pg_restore` ficavam). No container (o `compose run` do migrar-banco, o
  `docker exec` do `implantar.sh backup restaurar`) o processo é criado pelo Docker e não herda o SIGINT ignorado de
  quem chamou. O teste de unidade cobre os dois jeitos e, recebendo o SIGINT ignorado, recomeça com ele no padrão
  (`env --default-signal=INT`) para os casos do trap. Com o SIGINT ignorado, um Ctrl+C no grupo inteiro ainda para o
  `pg_restore` (ele põe o próprio tratador): a restauração sai pela falha (saída 1, o temporário apagado), não pela
  interrupção. Um sinal que chega durante o psql do RENAME só roda o trap quando ele termina, com o destino já criado
  e completo: o trap confere isso, não apaga nada e diz que o banco ficou (saída 128 + sinal).
- **Banco que já existe: saída 4, e o `todos` diz o que falta.** O destino que existe é recusado antes de criar ou
  baixar qualquer coisa, sem tocar nele, com a saída `SAIDA_BANCO_EXISTE` (4), diferente da falha (1). No `todos`, os
  bancos já restaurados ficam no servidor (de propósito); o log da falha e a recusa de um `todos` repetido listam os
  que faltam e o comando de cada um. Pular sozinho os bancos que existem no `todos` mudaria a regra de nunca tocar num
  banco existente sem o dono pedir; fica para o migrar-banco do BV-B3, que pula por banco.
- **`garantir-bucket`: versionamento e ciclo de vida só fora do Google.** No GCS o bucket e as regras são do console
  (o `configurar-genesis.sh` e a seção Backup), feitos uma vez pelo dono. No S3 da VPS
  o versionamento é o que guarda a versão anterior de um arquivo trocado, e o ciclo de vida é o do Google menos a regra
  que vence os dumps atuais com 30 dias: na VPS o bucket é a única cópia até a cópia diária fora dela ser ligada (D163, BV-B5), e a
  retenção do backup já cuida dos dias. O versionamento recusado é erro (é a proteção contra o arquivo trocado ou apagado
  por engano, e as regras de versão antiga dependem dele); o ciclo de vida recusado é aviso (o bucket funciona, as versões antigas só ocupam disco). O `PUT ?lifecycle` leva o
  `Content-MD5` (o S3 exige); a configuração vai por `--data-binary` (o `-T` do curl anexa o nome do arquivo à URL sem
  caminho do estilo virtual). A criação leva a `LocationConstraint` fora da `us-east-1`/`auto`.
- **`copiar-bucket`: ListObjectsV2 paginado, chave codificada por trecho.** A listagem usa o `continuation-token` (o
  GCS aceita pela API XML com a HMAC) e desfaz as entidades XML da chave (`&amp;` por último; no bash 5.2 o `&` da troca
  vai entre aspas, por causa do `patsub_replacement`). Na URL, cada trecho entre barras é codificado e as barras ficam:
  com a barra como `%2F`, a assinatura SigV4 do curl não confere com a do RustFS (403 `SignatureDoesNotMatch`, achado
  no ensaio de 23/12/2026). O objeto vai por um arquivo comum (com `-T /dev/null` o curl manda em partes e o RustFS
  responde 411, também do ensaio), com o `Content-Type` da origem (conferido; o inválido vira
  `application/octet-stream`) e o sha256 dos metadados (`x-amz-meta-sha256` ou `x-goog-meta-sha256`), que a API usa
  para conferir o arquivo. "Igual" é a mesma chave com o mesmo tamanho: o ETag não serve entre provedores (envio em
  partes) e baixar para comparar seria copiar de novo. O `backups/estado.json` não é copiado: o do destino é o do
  backup que roda ali.
- **Código de saída 3 para a origem fora.** 403, 404 ou rede na listagem da origem: nada foi copiado e quem chama (o
  `migrar-banco`, BV-B3) sabe que é a origem, não o destino, e pode seguir sem os arquivos com um aviso. Um objeto que
  falha não para os outros (sai 1 no fim, com a contagem); o destino que não responde é erro comum (1). A origem e o
  destino iguais são recusados antes de tudo.
- **As chaves das duas pontas ficam em arquivos 600 do `curl -K`** em `/tmp` (tmpfs), como a do bucket de sempre;
  nenhuma mensagem leva chave (os testes conferem que os segredos não aparecem no log).
- **Testes:** `testar-genesis-backup.sh` (dublês do `s3`, do `psql`, do `pg_restore` e do `pg_dump`, sem Docker):
  restaurar de pasta só leitura (nada criado, mudado ou apagado nela; cada banco no temporário e renomeado no fim, sem
  a marca), o `--como`, as recusas sem criar nenhum banco (sha256 errado, `arquivo` com caminho ou com outro nome,
  nome de banco ruim ou longo demais para o temporário, pasta, dia, manifesto ou dump ausentes, manifesto de outro
  dia), o `pg_restore` que falha (o temporário apagado, o nome final nunca aparece, o já restaurado fica, o `todos`
  diz o que falta, repeti-lo sai com 4 sem tocar em nada, a segunda tentativa funciona), o banco que já existia (saída
  4, nunca tocado), o `drop` que também falha (sobra só o temporário, apagado pela seguinte), o temporário deixado por
  um processo morto (marcado e pela metade, ou vazio sem marca; o que não sai é recusado), TERM, INT e HUP no meio do
  `pg_restore` (parado, temporário apagado, saída 128 + sinal), o modo bucket igual; `garantir-bucket` (cria, com a
  `LocationConstraint` fora da `us-east-1`/`auto`, idempotente, o `Content-MD5` certo, o Google só com o `HEAD`, 403,
  rede, criação, versionamento e ciclo de vida recusados); `copiar-bucket` (paginado, chave com espaço, acento, `+` e
  `&`, metadados com o sha256 em `x-goog-` ou `x-amz-meta-sha256`, o `Content-Type` inválido como
  `application/octet-stream`, a pasta vazia pulada sem GET nem PUT, pula o igual e o `estado.json`, nada escrito na
  origem, segunda rodada sem cópia, origem em 403/404/rede com saída 3, objeto que falha na origem ou no destino com
  saída 1). O dia da restauração nos testes é o do backup que acabou de rodar (o teste não quebra se passar a
  meia-noite de Brasília no meio). **Ensaio real** (23/12/2026, na
  sessão): PostgreSQL 18.7 e RustFS 1.0.4 em containers, com a imagem do backup: `garantir-bucket` duas vezes, backup,
  `restaurar --pasta` de uma montagem `:ro` sem as `ARMAZENAMENTO_*` (colação `pt-BR` conferida), o dump truncado
  (banco apagado, segunda tentativa certa), o banco marcado recusado (na versão anterior à do temporário; a do
  temporário foi ensaiada com o PostgreSQL 16 da sessão, acima), e `copiar-bucket` de 1006 objetos (mais de uma
  página, chaves com espaço, acento, `+` e `&`, um objeto de 0 byte) em ~41 s, a segunda rodada sem cópia, e a origem
  sem bucket, com a chave errada e sem DNS saindo com 3.

### BV-B2 — o banco e os arquivos na VPS, com as travas (23/12/2026)

- **Dois containers, os mesmos padrões dos outros.** `genesis-postgres` (`postgres:18.7-alpine3.25`, `user: 70:70`)
  e `genesis-armazenamento` (`rustfs/rustfs:1.0.4`, o usuário 10001 da imagem), os dois `read_only`, `cap_drop:
  [ALL]`, `no-new-privileges`, logs com rotação, `restart: unless-stopped`, `traefik.enable: 'false'` e só na rede
  interna. O PostgreSQL tem tmpfs em `/var/run/postgresql` e `/tmp`, `shm_size: 128m`, `stop_grace_period: 60s` (o
  checkpoint antes de sair; o padrão de 10 s pode virar SIGKILL e recuperação na subida) e os ajustes do plano
  (`max_connections=100`, `shared_buffers=128MB`, `effective_cache_size=256MB`, `work_mem=4MB`,
  `maintenance_work_mem=64MB`, `password_encryption=scram-sha-256`) pela linha de comando, sem arquivo de
  configuração montado. O RustFS escreve o log em `/logs` (`RUSTFS_OBS_LOG_DIRECTORY` da imagem, nível `warn`; 2,7 KB
  na subida): tmpfs de 16 MB, que conta no limite; o stdout dele só diz que subiu. (O BV-B8 trocou isso: o log vai
  para o stdout, sem o tmpfs `/logs`; ver BV-B8.)
- **O healthcheck do banco é pela rede** (`pg_isready -h 127.0.0.1`), não pelo socket: na primeira subida, o
  entrypoint da imagem cria o cluster com um servidor temporário só no socket, e o socket diria "pronto" antes da
  hora (o `up --wait` seguiria e a role falharia). `start_period` de 60 s com `start_interval` de 2 s.
- **Volumes externos, com o dono certo sem root.** O `instalar.sh` cria `genesis-postgres-dados` e `genesis-objetos`
  com `docker volume create` e um label próprio (`br.com.grupoicebeer.genesis.dados`, não o
  `com.docker.compose.project`: o Compose não adota nem apaga volume externo, e o label dele confundiria quem filtra
  por projeto). O volume do banco vai em `/var/lib/postgresql` (o `VOLUME` da imagem 18; o PGDATA é
  `/var/lib/postgresql/18/docker`): no primeiro uso o Docker copia para o volume vazio o dono e o modo da pasta da
  imagem (70, 1777; o do RustFS, 10001, 750), então nenhum `chown` nem container com root é preciso. Conferido no
  ensaio: o PGDATA nasceu 70:70 700 e o `/data` 10001:10001 750; o `down -v` não apagou nenhum dos dois.
- **Senhas e chaves só em hexadecimal** (`openssl rand -hex`): vão sem escape no `DATABASE_URL` e no formato
  `KEY=valor` do `env_file` do Compose (que trata aspas e `#` de um jeito próprio). A chave de acesso do RustFS é
  `genesis<16 hex>` e a secreta, 64 hex. Gravadas por rename (`.novo` e `mv`), 600, root: nunca um arquivo de
  segredo pela metade.
- **`genesis-servicos.env` só nasce do `instalar.sh` numa instalação nova** (sem o `genesis-google.env`). Com o
  `genesis-google.env` e sem o `genesis-servicos.env`, o `instalar.sh` só avisa (não falha: o vigia roda o
  `instalar.sh` antes do `implantar.sh`, e a recusa tem de vir com a mensagem da migração); quem gera, com a senha de
  antes, é o `migrar-banco` (BV-B3). O `ARMAZENAMENTO_ENDPOINT_PUBLICO` já vai no arquivo da instalação nova (a API o
  ignora até o BV-B4: o zod da configuração descarta variável desconhecida).
- **A role `genesis` nasce da senha do `DATABASE_URL`, decodificada como a API decodifica** (só os `%XX`, como o
  `decodificar_url` do backup: `+` é `+` e a barra invertida é literal), com as aspas simples dobradas, num SQL que
  vai pela entrada padrão do `docker exec -i genesis-postgres psql -U postgres` (nada na linha de comando, que o `ps`
  do host mostra). A sessão liga `log_min_error_statement = panic`: um erro no `create role` não leva o comando, com a
  senha, para o log do PostgreSQL. Quem decide criar é o `\if` do próprio psql (a role que já existe não é tocada; o
  `implantar.sh` só avisa se ela não tiver LOGIN, CREATEDB e CREATEROLE ou tiver SUPERUSER). O usuário da URL tem de
  ser um nome simples e não pode ser o `postgres`. Conferido no ensaio com a senha `p%2Bq+r\s%27t'u%3Av` na URL: a role
  nasceu com LOGIN, CREATEDB e CREATEROLE, o login pela rede com a senha decodificada entrou, o com a senha errada
  não, e o log do PostgreSQL não tinha a senha.
- **A ordem do passo 1/4:** o `genesis-servicos.env` e os volumes antes de tudo (sem eles, nada sobe); `up -d --wait`
  só do banco e dos arquivos; a role; o bucket (`compose run --rm --no-deps -T genesis-backup garantir-bucket`: a
  imagem da versão nova, sem subir o backup antigo nem o novo); e o `genesis_control` por último, a trava que mais
  importa, antes de qualquer migração. Subir o banco e criar a role e o bucket numa implantação que depois recusa não
  cria banco nenhum, e o `migrar-banco` faz o mesmo antes de restaurar.
- **`GENESIS_BANCO_NOVO=1` é por execução**, nunca gravado em arquivo: a instalação nova de verdade passa por ele uma
  vez (o `implantar` com o aviso, depois o `tarefa` se precisar); dali em diante o `genesis_control` existe e a trava
  nunca mais pesa.
- **A versão do tempo do Cloud SQL é a que não tem `genesis-postgres` no compose** (`^  genesis-postgres:`), conferida
  no `implantar` e no `voltar` antes de qualquer `up` (o `--remove-orphans` do `subir` tiraria o banco e os arquivos do
  ar e a API apontaria para um proxy sem banco). Pelo mesmo motivo a volta automática de uma implantação que não
  ficou saudável não acontece quando a anterior é dessa época (avisa e para).
- **A mesma trava no `implantar-sem-actions.sh`, para o pedido por tag de um commit antigo.** O vigia (e o comando à
  mão) roda a cópia da `main` do `implantar-sem-actions.sh`, mas a etapa 6 roda o `instalar.sh` e o `implantar.sh` do
  commit pedido: num commit de antes do BV-B2 eles não têm a recusa, o `instalar.sh` antigo passaria (o
  `genesis-google.env` e a chave continuam na VPS) e o `implantar.sh` antigo migraria no Cloud SQL e subiria o compose
  antigo, tirando o banco e os arquivos da VPS do ar (se o Cloud SQL voltasse a responder, a produção subiria
  "saudável" com os dados velhos). Por isso o `implantar-sem-actions.sh` lê o `docker-compose.yml` do commit (`git
  show`, lido inteiro antes do `grep`: com o `pipefail`, um `git show | grep -q` poderia falhar pelo SIGPIPE) e
  recusa, na etapa 1 (antes de montar as imagens; no `--simular` também), o commit sem o `genesis-postgres` quando a
  VPS já tem o banco na VPS: o `genesis-servicos.env` **ou** o volume `genesis-postgres-dados` (que o `instalar.sh`
  novo cria mesmo com a migração pendente; numa VPS assim, voltar ao Cloud SQL suspenso também não serve). Numa VPS
  sem nenhum dos dois (antes do primeiro `instalar.sh` novo), o commit antigo continua passando, como antes.
- **O `genesis-servicos.env` de uma instalação nova não nasce na execução que criou o `.env`** a partir do modelo:
  o `ARMAZENAMENTO_ENDPOINT_PUBLICO` sai do `ERP_DOMINIO` desse `.env`, que vem com o domínio da produção da Ice Beer,
  e uma VPS de teste ou homologação ficaria com as URLs assinadas apontando para a produção, sem aviso. A execução
  avisa e termina com o próximo passo (conferir os domínios e rodar de novo; a implantação recusa até lá pela falta
  do arquivo). E o arquivo que existe é conferido contra o `.env`: o `ARMAZENAMENTO_ENDPOINT_PUBLICO` diferente de
  `https://<ERP_DOMINIO>` avisa (sem os valores, sem mexer no arquivo; sem a chave, não avisa).
- **Um banco no volume sem o `genesis-servicos.env`: o `instalar.sh` recusa em vez de inventar uma senha.** Sem o
  arquivo e sem o `genesis-google.env`, ele confere o volume `genesis-postgres-dados` (o `.Mountpoint` do driver
  local) e, se acha o `PG_VERSION` de um cluster (até 3 níveis: o PGDATA da imagem 18 é `18/docker`), para com a
  mensagem de restaurar o arquivo do cofre: um arquivo novo teria uma senha que a role `genesis` e o
  `servidores_banco` do controle não conhecem, e a implantação seguinte diria "role mantida" e só falharia na
  autenticação da migração do controle, com a causa escondida. O volume vazio (ou só com pastas) é instalação nova.
  A mensagem do `implantar.sh` sem o arquivo diz o mesmo, e a da role que já existe diz que a senha não é conferida
  ali (a migração do controle recusa na autenticação, sem escrever nada).
- **O fluxo da implantação ficou no `implantar_com_trava`**, separado do `implantar` (que só confere a versão e
  chama). A trava (`flock` do `.implantacao.lock`) é pega uma vez, no fim do script, para qualquer ação: o
  `migrar-banco` do BV-B3 termina pelo `implantar_com_trava` sem soltar a trava no meio.
- **`estado`:** sai a conferência da chave do proxy (65532); o `docker stats` lista os containers novos; o espaço dos
  dois volumes vem do `du` da pasta do volume no host (o driver `local`), mais o disco livre; avisa a migração
  pendente.
- **Memória:** 512 MB para o banco (no ensaio, ~78 MiB logo depois de subir) e 256 MB para o RustFS (~87 MiB logo
  depois de subir; ~73 MB em repouso no ensaio do plano); soma com a tarefa 3136 MiB, conferida no CI e no
  `compose_producao` do `scripts/verificar-local.sh` (com os quatro arquivos de segredo vazios).
- **Testes:** `testar-implantar-logs.sh` (o dublê do Docker responde ao `volume inspect` e ao `exec ... psql` do
  `genesis-postgres`, guardando o SQL): a ordem do passo 1/4 até as migrações, a senha com `%2B`, `+`, barra
  invertida, aspas e `%3A` decodificada e escapada no SQL e nunca na saída nem na linha de comando do Docker, a role
  que já existe, a recusa sem o `genesis-servicos.env` (com o comando da migração, ou o do `instalar.sh`) e sem os
  volumes, sem subir nada; o banco vazio recusado no `implantar` e no `tarefa`, sem migrar, e o `GENESIS_BANCO_NOVO=1`;
  a versão do tempo do Cloud SQL recusada no `implantar` e no `voltar`, sem subir nada, e a falta de volta automática
  para ela; a forma do SQL da role (a contagem com o `\gset`, o `\if :criar` e o `create role` só dentro dele), a
  role sem os atributos (avisa e segue) e a resposta inesperada do `psql` (recusa sem garantir o bucket nem migrar);
  os cenários de antes (logs guardados, volta automática, saída sem dados da VPS) com as versões novas.
  `testar-instalar.sh` (dublês de `docker`, `id` e `chown`; no CI e na verificação local): o `genesis-servicos.env`
  adiado na execução que criou o `.env`, gerado na seguinte com o domínio conferido e nunca trocado depois, o aviso
  do endpoint público com o domínio trocado, a recusa com o `PG_VERSION` no volume, o volume sem cluster e a VPS do
  tempo do Cloud SQL, sem segredo na saída. `testar-implantar-sem-actions.sh`: o commit sem o `genesis-postgres`
  recusado antes de montar (com o `genesis-servicos.env` ou o volume; no `--simular` também), o com ele implantado.
  **Ensaio real** (23/12/2026, na sessão, com o Docker 29 e o Compose 5.8.1): o `instalar.sh` duas vezes numa pasta
  temporária (os segredos iguais na segunda, 700/600, os volumes com o label), o `implantar` de verdade até o passo
  1/4 com o banco vazio (recusado, com os dois containers saudáveis, a role e o bucket com versionamento e ciclo de
  vida), o mesmo com `GENESIS_BANCO_NOVO=1` (passou ao passo 2/4) e com o `genesis_control` criado (a role mantida, o
  bucket "já existe"), o `estado` com os volumes, e o `instalar.sh` numa VPS do tempo do Cloud SQL (só o aviso da
  migração pendente). O `testar-local.sh` (a stack inteira) é do BV-B6.

### BV-B3 — `implantar.sh migrar-banco`: a saída do Cloud SQL de uma vez (23/12/2026)

- **Uma ação do `implantar.sh`, com a trava o tempo todo.** O `migrar-banco` roda sob o `flock` do fim do script (o
  mesmo das implantações) e termina pelo `implantar_com_trava` do BV-B2, sem soltar a trava no meio: o vigia que
  acorde durante a migração encontra a trava ocupada. A versão é a da pasta do próprio script
  (`readlink -f` do `BASH_SOURCE` tem de ser `/opt/genesis/releases/<versão>`): rodar o link `/opt/genesis/implantar.sh`
  (que ainda aponta para a versão do Cloud SQL) ou uma cópia de fora recusa com o comando certo.
- **Nada muda antes do fim do passo 1.** Root, `conferir_versao` e `conferir_banco_local` (arquivos, imagens e o
  `genesis-postgres` no compose), a migração já concluída, o `genesis-servicos.env` (marcado: continua; sem marca:
  recusa), o `genesis-google.env`, o volume do banco já com um cluster sem o `genesis-servicos.env` (o mesmo teste do
  `instalar.sh`), o `DATABASE_URL` antigo (`postgres://usuario:senha@host[:porta]/genesis_control`), os volumes, os
  segredos do `instalar.sh` e o `ERP_DOMINIO` só então; e a pasta inteira. Só depois disso alguma coisa para, sobe ou
  é gravada.
- **A pasta: a do dia ou a mãe.** A pasta com o `manifesto.json` é a do dia; sem ele, as subpastas `AAAA-MM-DD` com o
  manifesto e a mais recente delas (a ordem do glob é a cronológica), dita na saída. O manifesto é lido pelo `jq` da
  **imagem do backup da versão** (`docker run --rm -i --network none --read-only --cap-drop ALL
  --security-opt no-new-privileges:true --entrypoint jq`, o arquivo pela entrada padrão; a VPS não depende de `jq`)
  e sai em linhas `@tsv`. Cada banco: nome `^[a-z_][a-z0-9_]{0,56}$` (o `<banco>__rest` cabe nos 63 do PostgreSQL),
  sem repetir, `arquivo` exatamente `<banco>.dump`, sha256 em hexadecimal, arquivo comum (não link) e o `sha256sum`
  do host igual. O dia do manifesto tem de ser o nome da pasta (quando ela tem esse formato), o `status` `ok` sem
  `falhas` e o `genesis_control` presente. **O backup do dia com falha recusa**: o banco que faltou só apareceria
  no fim, na migração das empresas, com a API já fora do ar e o resto restaurado; melhor escolher outro dia antes de
  mudar algo.
- **O `genesis-servicos.env` marcado.** A primeira linha é `# genesis-servicos.env gerado pelo implantar.sh
  migrar-banco em <data>`: é como a execução seguinte sabe que pode continuar com ele (e o `instalar.sh` o aceita
  como qualquer outro: as mesmas chaves). O `DATABASE_URL` leva o `usuario:senha` **como está escrito** no
  `genesis-google.env` (sem decodificar nem codificar de novo: a role nasce da mesma decodificação que a API faz, e o
  controle guarda a mesma senha cifrada), o banco `genesis_control`, o host `genesis-postgres:5432` e os parâmetros
  de antes menos o `sslmode` (o `genesis-postgres` fala sem TLS, só na rede interna). As `ARMAZENAMENTO_*` são as do
  RustFS com as chaves do `genesis-armazenamento.env`, e o `ARMAZENAMENTO_ENDPOINT_PUBLICO` é `https://<ERP_DOMINIO>`
  (a API passa a usá-lo no BV-B4). Gravado por rename, root 600 (o `gravar_segredo` encadeia a escrita, o `chmod` e
  o `mv` com `&&`: uma escrita que falha não troca o arquivo). O `genesis-google.env` nunca é escrito. A segunda
  linha, `# dia das cópias: AAAA-MM-DD`, é o dia da primeira execução (veja a retomada abaixo).
- **`versoes/migracao-banco` é o fim da migração.** Gravado logo depois de o `implantar_com_trava` terminar bem (antes
  do primeiro backup, que pode falhar sem desfazer nada). Enquanto o `genesis-servicos.env` é o marcado e esse
  arquivo não existe, o `exigir_servicos` do `implantar` (e o vigia, que chama o `implantar`) recusa com `migração
  do banco pela metade`: um `implantar` normal subiria a API sobre um banco com metade das empresas, e uma migração das
  empresas criaria as que faltam vazias. A variável interna `MIGRANDO` (zerada no começo do script, não vem do
  ambiente) libera só o `implantar_com_trava` chamado pelo próprio `migrar-banco`. Com o arquivo, o `migrar-banco`
  recusa ("já foi concluída") e o `estado` diz quando foi. **Logo depois do registro, a marca sai do
  `genesis-servicos.env`**: a primeira linha passa a `# genesis-servicos.env da migração do Cloud SQL (implantar.sh
  migrar-banco), concluída em <data>, com as cópias de <dia>.` (o resto do arquivo fica igual, lido inteiro antes de
  gravar). A trava dependia de um arquivo que só existe naquela VPS (`versoes/migracao-banco`) e de uma marca que ia
  para o cofre; numa VPS refeita com o arquivo do cofre, o `implantar` recusaria para sempre. Agora a cópia que o
  resumo manda guardar já sai sem a marca; para uma cópia guardada antes do fim, a tabela de Travas diz como recriar o
  registro. A ordem (registro, depois a marca) deixa uma parada entre os dois no estado já liberado.
- **Retomada pelo nome final.** O `restaurar` do BV-B1 só cria o nome final no `RENAME` do fim; o banco que existe
  com esse nome foi restaurado por inteiro, e é pulado (pela consulta ao `pg_database` ou pela saída 4 do
  `restaurar`). O `<banco>__rest` de uma execução morta não conta: o próprio `restaurar` o apaga e recomeça. Qualquer
  outra saída para a migração com o comando para rodar de novo e a saída do `restaurar`; a mensagem não afirma o
  estado do `__rest` (ele sobra quando o container morre por SIGKILL, como no limite de memória de 64 MB, ou quando o
  `genesis-backup` não consegue apagá-lo): diz que um que tenha sobrado é apagado pela execução seguinte, e nas saídas
  137 e 143 que o container foi encerrado à força. O `genesis_control` vai primeiro (é o que o resto confere), depois
  as empresas na ordem do manifesto.
- **A retomada só com as cópias do mesmo dia.** Os bancos prontos são pulados pelo nome, sem olhar de que dia vieram;
  uma retomada com outra pasta (o README oferece a pasta-mãe, e um dump que passa no sha256 e não restaura empurra
  para outro dia) juntaria o controle e parte das empresas de um dia com as outras empresas de outro, sem aviso. O dia
  da primeira execução vai na segunda linha do `genesis-servicos.env` marcado (o arquivo que já diz "migração em
  andamento"; gravado com ele, no passo 2); na retomada, o passo 1 recusa outro dia sem mudar nada, e a pasta-mãe
  escolhe o dia anotado antes do mais recente. Recomeçar de outro dia é explícito: `--recomecar-outro-dia` passa no
  passo 1, e o passo 4 (com o banco no ar) recusa enquanto existir o `genesis_control` ou um `genesis_emp_*` (o dono
  os apaga antes, README › Se parar no meio; nada foi gravado neles, a API está fora durante a migração) e só então
  troca o dia anotado. Um `genesis-servicos.env` marcado sem a linha (editado à mão) só avisa, e o passo 2 a grava.
- **A pasta de preparo.** A pasta do resgate é do root, 700/600, e o container do backup roda como 70: a do dia é
  copiada para `/opt/genesis/.migrar-banco/<dia>/` (umask 077, depois `chown -R 70:70`, 700/600), montada só leitura
  num container avulso da imagem da versão (`compose run --rm --no-deps -T -v <preparo>:/resgate:ro genesis-backup
  restaurar <dia> <banco> --pasta /resgate`) e apagada no fim por um `trap EXIT` (sucesso ou falha: a execução
  seguinte prepara de novo). A pasta do resgate fica intacta.
- **O host do controle: o do `DATABASE_URL` antigo.** `update servidores_banco set host = 'genesis-postgres', porta
  = 5432 where host = '<host antigo>' and excluido_em is null` (a linha `padrao` nasceu do `DATABASE_URL`; o host sai
  da URL do `genesis-google.env`, normalmente `genesis-cloudsql-proxy`), pelo superusuário dentro do container, com a
  contagem; o gatilho `fn_versao_local` cuida de `versao` e `atualizado_em` (conferido no esquema de verdade do
  controle, as migrações 0000 a 0002 num PostgreSQL local: a linha ativa trocou e ganhou versão nova, a excluída
  ficou). Rodar de novo acha 0 linhas. **Um servidor ativo que sobra com outro host para a migração no passo 5**,
  antes dos arquivos e da implantação, com o nome, o host e a porta de cada um: no passo 7 o `migrar-empresas` falharia
  nas empresas dele (sai com 1), o `implantar_com_trava` pararia sem gravar o `versoes/migracao-banco`, e cada nova
  execução repetiria a falha (o `update` já não acha nada). A mensagem traz um comando que funciona nesse momento
  (`docker exec -i genesis-postgres psql -U postgres -d genesis_control`, o SQL pela entrada padrão): o
  `genesis-backup` foi parado no passo 3 (o `docker inspect` do `backup` passaria e o `docker exec` falharia) e o
  `/opt/genesis/implantar.sh` ainda é o link da versão do Cloud SQL até o passo 7. `--manter-outros-servidores`, para
  um servidor que é mesmo outro e que a VPS alcança, troca a recusa por um aviso. Só acontece com um servidor
  cadastrado à mão (a API só cria a `padrao`, no `garantirPadrao`).
- **As `ORIGEM_*` da cópia por arquivo, nunca na linha de comando.** Saem das `ARMAZENAMENTO_*` do
  `genesis-google.env` (o texto como está escrito, lido depois pelo mesmo leitor de `env_file` do Compose que o lia
  antes) para um `mktemp` 600 em `/opt/genesis`, lido pelo `compose run --env-from-file` (conferido no `run --help`;
  existe no Compose da VPS; a ajuda é lida inteira antes do `grep`, porque com o `pipefail` o `grep -q` que sai no
  primeiro achado mata o Compose com SIGPIPE e o pipe "falharia" mesmo com a opção) e apagado logo depois (e no
  `trap`). No Compose sem a opção, pelo ambiente de um subshell
  (`-e NOME` sem o valor: o Compose pega do ambiente dele). A saída 3 (a origem não respondeu) e a 1 (algum objeto
  falhou) só avisam: as fotos e os XMLs se enviam de novo pelo ERP, e a cópia se repete à mão depois (README ›
  Copiar os arquivos depois). O resumo vem da linha "cópia concluída" do `copiar-bucket`.
- **A API e o backup antigos param antes de subir o banco** (o log da API antiga guardado antes, como em toda troca);
  o `up` do banco e do armazenamento, a role e o bucket são as funções do passo 1/4 do BV-B2 (`subir_banco_local`,
  separado do `preparar_banco_local`, que confere o `genesis_control` depois).
- **Testes:** `testar-migrar-banco.sh` (dublês de `docker`, `id` e `chown`; o dublê guarda os bancos de um
  `genesis-postgres` de mentira, confere a pasta de preparo montada, responde ao `jq` da imagem do backup com o `jq`
  do host e registra o que a cópia recebeu): as recusas do passo 1 sem mudar nada (sem pasta, não root, fora da
  release, a versão do Cloud SQL, pasta sem manifesto, sha256 errado pela pasta-mãe, `arquivo` com caminho, backup
  com falhas, sem o controle, a pasta de um dia com o manifesto de outro, manifesto fora do formato, sem o
  `genesis-google.env`, o `genesis-servicos.env` de outra origem, o volume com um cluster, sem o
  `genesis-armazenamento.env`, sem os volumes); a falha na restauração de uma empresa (o `genesis-servicos.env` com a
  marca, a URL de antes com a senha difícil como estava escrita, o host novo, sem o `sslmode` e com o outro parâmetro,
  600; o `genesis-google.env` intacto; a ordem até ali; a role com a senha decodificada; a pasta de preparo apagada;
  o `implantar` e o `estado` com a migração pela metade, inclusive com `MIGRANDO=1` no ambiente); a segunda execução
  (pela pasta-mãe com um dia mais novo: continua pelo dia anotado; o resto do `genesis-servicos.env` igual, os
  bancos prontos pulados, o `__rest` restaurado de novo, o host, a cópia com as `ORIGEM_*` por arquivo 600 e a saída 1
  só avisando, as migrações, a troca, o registro, a marca trocada pela da migração concluída, o primeiro backup, o
  resumo); entre as duas, a retomada com a pasta de outro dia (recusa sem mudar nada); a migração concluída (recusa;
  o `implantar` volta ao normal; sem o `versoes/migracao-banco`, como numa VPS refeita com o arquivo do cofre, nada
  trava e o `migrar-banco` recusa); a pasta do dia com `--sem-arquivos` e outro host no `DATABASE_URL` (o `update` e
  a mensagem com ele, não com o padrão); o Compose sem o `--env-from-file` com a origem fora (as `ORIGEM_*` pelo
  ambiente); outro servidor ativo em `servidores_banco` (para no passo 5 a cada execução, sem copiar nem implantar,
  com o comando do `genesis-postgres`; com `--manter-outros-servidores` só avisa, e a origem fora pelo
  `--env-from-file` só avisa); e o recomeço de outro dia (o `restaurar` morto com a saída 137 e a mensagem sem afirmar
  o `__rest`; `--recomecar-outro-dia` recusa com o `genesis_control` da primeira execução e, sem ele, restaura tudo
  do outro dia e o anota). Em todos, nenhuma senha ou chave na saída nem nas chamadas ao
  Docker. **Ensaio real** (23/12/2026, na sessão, Docker 29 e Compose 5.8.1, com o `genesis-backup` da versão
  montado e uma API de mentira): um "Cloud SQL" num PostgreSQL 18.7 à parte (o `genesis_control` com
  `servidores_banco`, duas empresas com `pg_trgm`, índice GIN e nomes acentuados, bancos com o ICU `pt-BR`), os dumps
  do `pg_dump` num resgate `AAAA-MM-DD` com o manifesto, um "bucket do Google" no próprio RustFS com uma foto de nome
  acentuado e o `backups/estado.json`. Com um dump cortado (e o sha256 do manifesto refeito para passar o passo 1),
  a migração restaurou o controle e a primeira empresa e parou na segunda com a mensagem de rodar de novo, sem sobrar
  `__rest`; o `implantar` recusou com a migração pela metade. Com o dump certo, a segunda execução pulou os dois
  bancos prontos, restaurou o que faltava, trocou o host só da linha ativa (a excluída ficou), copiou a foto (o
  `estado.json` pulado), implantou, registrou e fez o primeiro backup no RustFS. Conferido depois: a ordem do ICU nos
  nomes, as extensões, a role `genesis` sem SUPERUSER, a foto com o `Content-Type` e a pasta de preparo e os
  temporários apagados; a terceira execução recusou ("já foi concluída"). O ensaio com a API de verdade e a stack
  inteira é o do BV-B6.

### BV-B4 — o endpoint público das URLs assinadas e a rota pelo nginx do ERP (23/12/2026)

- **A API fala por dentro e assina por fora.** O `ARMAZENAMENTO_ENDPOINT` continua o interno
  (`http://genesis-armazenamento:9000`); o `ARMAZENAMENTO_ENDPOINT_PUBLICO=https://<ERP_DOMINIO>` (que o `instalar.sh`
  já grava desde o BV-B2) só entra num segundo cliente do S3 que **assina** as URLs (o `getSignedUrl` não faz pedido
  nenhum). A assinatura SigV4 cobre o host: assinar com o interno e trocar o host depois invalidaria a URL, e expor o
  interno não funcionaria de fora. Sem a variável, tudo igual a antes (decisão 253 do README da API).
- **No domínio do ERP, não num subdomínio novo.** `erp.<domínio>/genesis-arquivos/…` não pede DNS nem certificado
  novos (o do ERP serve) e é a mesma origem do ERP. O caminho é o do bucket no estilo caminho (`/<bucket>/<chave>`),
  então o nome `genesis-arquivos` não pode ser usado pelo ERP como rota (não é).
- **Retrabalho da revisão: o RustFS fora da rede `proxy`.** A primeira versão deste bloco punha o
  `genesis-armazenamento` na rede `proxy` com uma regra do Traefik (só GET/HEAD no caminho do bucket, com a
  assinatura na consulta). A revisão confirmou o problema: a `proxy` é externa e dividida com os
  outros projetos da VPS (as stacks icebeer e n8n), o Docker não filtra porta entre containers da mesma rede, e
  qualquer container dela falaria direto com `http://genesis-armazenamento:9000`, com a API S3 inteira (gravar,
  apagar, listar, versões, a administração), protegida só pelas chaves; e o RustFS é software novo, com histórico de
  falhas de autenticação. Por defesa em profundidade, o RustFS voltou a ficar fora da `proxy` e sem labels do Traefik
  (`traefik.enable: 'false'`), e a rota pública passou para o nginx do `genesis-web`, que já recebe todo o domínio do
  ERP (o Traefik não mudou: o router do ERP leva `/genesis-arquivos/` como o resto).
- **A rede `genesis-web-arquivos`** (`arquivos` no compose): só o `genesis-web` e o `genesis-armazenamento`,
  `internal: true` (sem saída para a internet). O `genesis-web` **não** entra na `interna` (não alcança o banco); o
  RustFS fica na `interna` (API, tarefa e backup) e na `arquivos`. O que fica exposto a quem está na `proxy` é o nginx
  do ERP, que só serve arquivos estáticos e, nesta rota, só deixa passar o download.
- **A rota** (`apps/erp-web/nginx/arquivos.conf`, incluída no server do ERP; os mapas no `genesis.conf`):
  `location ^~ /genesis-arquivos/`, que olha o pedido **cru** (`$request_uri` e `$args`, o que segue para o RustFS),
  não o caminho já normalizado:
  - só **GET e HEAD** (o resto `405`, sem chegar ao RustFS);
  - só **um objeto**: `/genesis-arquivos/<chave>`, nunca a raiz do bucket, e nada de segmento começando com ponto,
    `..`, `//`, nem ponto, barra, barra invertida ou NUL codificados (as chaves são todas da API); sem a barra
    (`/genesis-arquivos`), `404` em vez do redirecionamento do nginx;
  - só os **parâmetros de uma URL de download** do SDK da API: os `X-Amz-*` da assinatura (`Algorithm`,
    `Content-Sha256`, `Credential`, `Date`, `Expires`, `Signature`, `SignedHeaders`), o `x-id` e o
    `response-content-disposition`/`-type`, com `X-Amz-Signature` não vazia. Uma lista do que passa, não do que se
    barra: `list-type`, `versioning`, `versions`, `versionId`, `uploads`, `uploadId`, `partNumber`, `acl`, `tagging`,
    `policy`, `lifecycle`, `attributes` ou um nome sem `=` ficam de fora sem precisar de nome a nome, e um nome
    codificado (`%76ersioning`) também. Um teste da API (`armazenamento.spec.ts`) lê os mapas do `genesis.conf`, os
    aplica como o nginx (a primeira expressão que casa, senão o `default`) às URLs assinadas pelo
    `ArmazenamentoObjetos` (com e sem o nome do arquivo, chave acentuada, a foto `.pdv_256.webp`) e confere que todas
    passam, e que as recusas do ensaio (a raiz, `list-type`, `versioning` com e sem `=`, `%76ersioning`, `versionId`,
    `acl`, `uploads`, sem assinatura ou com ela vazia, `/./`, `..`, segmento oculto, `%2e`, `%2F`, `%5c`, `\`, `%00`
    e `//`) continuam recusadas: um parâmetro novo do SDK ou um nome tirado do mapa quebram o teste antes de quebrar
    os downloads na VPS;
  - **cabeçalhos do cliente**: só o `Host` (igual; a assinatura cobre o host, e o Traefik repassa o público do ERP),
    o `Range` e as condicionais (`If-*`) seguem, e nenhum corpo. O `Authorization`, os `x-amz-*`, os `X-Forwarded-*` e
    os `x-rustfs-*` que o RustFS lê do pedido (`x-rustfs-include-deleted`, por exemplo) ficam no nginx;
  - o RustFS é **procurado na hora do pedido** (o DNS do Docker, `127.0.0.11`, resposta guardada por 10 s, e o
    `proxy_pass` com variável): o nginx sobe e serve o ERP sem ele (o e2e e o teste local sobem o ERP sozinho) e, com
    ele fora, o download responde `503` em texto com `Retry-After`, em vez da página do 502;
  - **downloads grandes** sem arquivo temporário (`proxy_max_temp_file_size 0`, buffers de 8 × 16 KB em memória: o
    container é só leitura, com `/tmp` de 16 MB, e o limite de 128 MB) e sem o gzip do ERP (mudaria o tamanho e o
    `Range`); sem nenhum byte por 2 min, a conexão cai (o mesmo `ARMAZENAMENTO_INATIVIDADE_MS` da API);
  - **cabeçalhos da resposta**: os de segurança do ERP (`cabecalhos.conf`), a CSP `default-src 'none'; sandbox` (o
    arquivo sai da origem do ERP: um HTML ou SVG aberto no navegador não vira script dessa origem; os downloads da API
    já vêm com `Content-Disposition: attachment`, que a assinatura protege) e `Cache-Control: private, no-store`
    (`cabecalhos-arquivos.conf`); os internos do RustFS somem (`X-Request-Id`, `X-Amz-Request-Id`,
    `X-Amz-Version-Id`, `X-Amz-Meta-Sha256`, `X-Rustfs-Readiness-Pending`..., e o `Server`, que o nginx já não
    repassa).
- **Logs sem a assinatura**: a URL assinada inteira é um link que baixa o arquivo sem login enquanto não vence (até
  7 dias), e o formato `main` da imagem do nginx (o `$request`) a deixaria no `docker logs genesis-web`. Nesta rota o
  log de acesso usa o formato `genesis_arquivos` (`genesis.conf`: o método e o caminho já normalizado, `$uri`, sem a
  consulta) e o de erro fica em `crit` (toda linha de erro do nginx traz o pedido inteiro, com a consulta, por
  exemplo com o RustFS fora); o RustFS fora se vê pelo `503` e pelo `docker logs genesis-armazenamento`. Conferido
  num nginx da mesma imagem: GET assinado, recusas `404`/`405` e o `503` sem o RustFS gravam só o caminho, e nenhuma
  linha de erro. O Traefik da VPS é do projeto icebeer, não deste compose: se o log de acesso dele estiver ligado, ele
  grava a mesma URL (o pedido com a consulta); deixe-o desligado ou sem a consulta (`accesslog.fields.names`,
  `RequestPath: drop`) antes de usar os downloads na VPS.
- **O Traefik na frente também limpa**: ele normaliza o caminho antes de repassar (`..`, `%2e%2e` e `//` chegam ao
  nginx já resolvidos), e as travas de caminho do nginx valem para quem chega direto nele pela rede `proxy`.
- **O upload direto pelo navegador não passa** (a rota só aceita GET e HEAD): a API não usa o `urlUpload` hoje (os
  envios vão pela API, `POST /api/arquivos`); se um dia usar, precisa de outra rota.
- **Memória**: nada muda (o RustFS continua com 256 MB e o `genesis-web` com 128 MB; no ensaio, o nginx ficou em
  ~5 MiB depois de servir 40 MiB); a soma continua 3136 MiB.
- **Ensaio real** (23/12/2026, na sessão, depois do retrabalho): a imagem do ERP construída pelo
  `apps/erp-web/Dockerfile`, o Traefik v3.7.10 e o RustFS 1.0.4 em redes de teste como as do compose (o Traefik e o
  ERP numa `proxy`; o ERP e o RustFS numa `arquivos` `internal`; o RustFS também numa `interna`), os dois só leitura,
  sem capacidades e com os limites de memória do compose, o objeto gravado pela API pelo endpoint interno e as URLs
  assinadas pelo `ArmazenamentoObjetos` de verdade com o host público. Os pedidos que chegam ao RustFS contados no log
  dele. Pelo Traefik: GET assinado `200` com o conteúdo, o `Content-Disposition`, os cabeçalhos de segurança, a CSP e
  o `Cache-Control`, sem os cabeçalhos internos; HEAD assinado para HEAD `200`; HEAD com a URL do GET, `403` do RustFS
  (o método entra na assinatura); `Range` `206`; um GET assinado com `Authorization`, `X-Forwarded-Host` e
  `x-rustfs-include-deleted` inventados, `200` (descartados); 40 MiB baixados inteiros, sem arquivo temporário; um
  HTML sem `Content-Disposition` com a CSP `sandbox`; assinatura com um caractere trocado, `403
  SignatureDoesNotMatch` do RustFS. Recusados **sem chegar ao RustFS**: POST, PUT (com a URL de upload assinada),
  DELETE e OPTIONS (`405`); sem assinatura, sem o `X-Amz-Signature`, com ele vazio, a raiz do bucket, a raiz com
  `?list-type=2`, e o objeto com `list-type`, `versioning`, `acl`, `versionId`, `uploads`, `tagging`, `attributes`,
  `%76ersioning` e `%2F` no caminho (`404`); `/genesis-arquivos` sem a barra (`404`). Direto no nginx, de um container
  na `proxy` (sem o Traefik): `/../`, `/./`, `%2e%2e`, `//`, `%5c` e `/x/../genesis-arquivos/…` recusados (`404`, sem
  chegar ao RustFS); o Host de outro domínio, `403` do RustFS. O container avulso só na `proxy` **não alcança** o
  RustFS: o nome não resolve e os dois IPs dele (na `interna` e na `arquivos`) não respondem. O ERP igual: `/` e as
  rotas do SPA com o `index.html` sem cache, `/assets/*` com o cache de 1 ano, `/saude-web` `200`. Com o RustFS
  parado, o download `503` com `Retry-After` (logo depois e depois dos 10 s do DNS); o nginx recriado sem o RustFS
  sobe saudável e serve o ERP; o RustFS de volta é achado sem reiniciar o nginx. Tudo apagado no fim. O download de
  ponta a ponta pelo ERP é do teste local (BV-B6).

### BV-B6 — o teste local da stack com a topologia nova e o ensaio da migração (23/12/2026)

- **Duas VPS simuladas no mesmo script**, uma depois da outra, cada uma na sua pasta: a instalação nova (o compose de
  produção sem mudança e o Traefik de teste) e o ensaio da migração (a versão do tempo do Cloud SQL e depois a nova).
  `--so-nova` e `--so-migracao` rodam só uma. Entre as duas, tudo da primeira sai (containers, volumes, redes), e as
  duas usam os nomes de produção.
- **Os volumes externos de produção, não tmpfs** (o plano previa tmpfs no override): um tmpfs conta na memória do
  container, e o banco e os arquivos teriam de passar dos 512 e 256 MiB de produção no teste (era assim com o "Cloud
  SQL de mentira", com 1536 MiB), o que tiraria o sentido da conferência dos picos; e os volumes de verdade testam o
  `instalar.sh` criando-os (com o label) e a cópia dos donos da imagem no primeiro uso (70 e 10001). Em troca, o
  script **recusa rodar** numa máquina com os volumes `genesis-postgres-dados` ou `genesis-objetos`, ou com os
  containers `genesis-*`, e só apaga no fim os volumes que ele criou. É uma escolha técnica do teste (não muda nada
  na loja nem na VPS), não uma pergunta ao dono.
- **A versão do tempo do Cloud SQL sai do git** (`TESTE_COMMIT_CLOUDSQL`, padrão o merge do PR-21, `0380acb`, a versão
  em produção quando o Cloud SQL foi suspenso): o compose com o proxy, o `instalar.sh`, o `implantar.sh` e a imagem do
  `genesis-backup` daquele commit (o backup antigo gera as cópias do resgate de verdade: o formato do manifesto e dos
  dumps que o `migrar-banco` lê é o dele). A API e o ERP são as imagens da versão nova, com a tag da antiga: o esquema
  do banco não muda neste plano. As imagens novas ficam guardadas com outro nome (`genesis-teste-guarda:*`) enquanto
  a versão antiga está no ar, porque a limpeza das implantações (o `limpar` do `implantar.sh`) tira as tags que não
  são a atual nem a anterior. Com `--sem-build` as imagens `teste-local` são de quem roda e ficam: a limpeza do
  teste devolve essa tag a partir da guarda antes de apagá-la, mesmo quando o teste falha no meio do ensaio.
- **A pasta do resgate** nasce 700 (a do dia é do `postgres` da imagem do backup, uid 70, só enquanto ele baixa) e
  termina do root, com os arquivos em 600 por `find -type f` (o `chmod` com um glob seguiria um link simbólico):
  nenhuma pasta aberta para todos, onde outro usuário da máquina plantaria um link ou um dump que o `migrar-banco`
  restauraria como superusuário.
- **Os dados do ensaio vêm da API**: duas empresas pelo `empresa-criar` da versão antiga, a troca da senha
  provisória e uma importação de clientes pelo ERP (a planilha e o relatório gravados pela API no "Google": o arquivo
  de uma tarefa, que depois da migração se baixa pela URL assinada). A importação faz o papel da "foto" do plano: o
  caminho é o mesmo (o objeto gravado pela API, copiado pelo `copiar-bucket` e servido pela rota do nginx). O link do
  download da instalação nova também é o de uma importação: as exportações só viram tarefa acima de milhares de
  linhas.
- **A parada no meio do `migrar-banco` é a do passo 5** (um segundo servidor ativo em `servidores_banco`, cadastrado
  à mão no "Cloud SQL"): é a parada em que os bancos já estão restaurados, então o ensaio confere o retrato
  (contagens e colação) igual ao de antes e o `implantar` recusando "pela metade" antes da retomada, que é a do
  README (o host corrigido e o mesmo comando de novo). O "banco esvaziado" do plano é o "Cloud SQL" parado (a
  suspensão): a migração não pode depender dele.
- **A memória do banco e dos arquivos**: o pico do cgroup conta o cache de arquivos e a memória compartilhada do
  PostgreSQL (o `shared_buffers`), e chega ao limite sem que isso seja falha (o kernel devolve o cache). O teste falha
  só com o OOM (OOMKilled, reinício, o `oom_kill` do cgroup): quando a memória que o kernel não devolve chega ao
  limite, é o OOM do cgroup que dispara. O pico (`memory.peak` no cgroup v2, `memory.max_usage_in_bytes` no v1, o
  desta sessão) e a memória própria dos processos (o `anon` do `memory.stat` no v2, o `total_rss` no v1) saem só
  como informação: a memória dos processos é a da hora da leitura, depois de tudo, não um pico.
- **Fora:** a sincronização com o PDV (o teste local não simula um caixa; fica com o e2e do PDV e o roteiro do
  primeiro caixa), o bloco do Cloud Shell e o pico do Cloud SQL Auth Proxy (o proxy saiu da produção nova).
- **Resultado (23/12/2026, nesta sessão, como root, com o Docker 29 e o Compose 5.8):** verde do começo ao fim,
  com `--sem-actions` (46 conferências, cerca de 5 minutos com as imagens já montadas), e tudo apagado no fim. Na
  instalação nova: a tarefa com o maior pico de 143 MiB de 192 (o `referencias` com 4 empresas), o backup com 13 MiB
  de 64; o banco com o pico de 512 MiB de 512 contando o cache e a memória compartilhada (a memória própria dos
  processos na leitura do fim, 14 MiB), os arquivos com 254 de 256 (130 dos processos), sem OOM nem reinício. No ensaio: os 3 bancos
  restaurados com as contagens de todas as tabelas e a colação iguais às do "Cloud SQL", a retomada pulando os 3, o
  relatório copiado do "Google" baixado pela URL assinada com o sha256 da API, o backup novo no RustFS da VPS; o banco
  com o pico de 276 MiB e os arquivos com 120, sem OOM. Nenhum defeito achado na API, no ERP nem nos scripts da VPS;
  os acertos foram do próprio teste (a resposta de `GET /api/tarefas/:id` é a tarefa, não uma lista; a comparação do
  `DATABASE_URL` com `\` na senha como texto fixo, `grep -F`; a memória lida também do cgroup v1).

### BV-B7 — a documentação e o roteiro do dono (23/12/2026)

- **O roteiro da migração vale ao pé da letra em produção.** Cada comando foi conferido contra o código (o
  `migrar-banco`, o `estado` e o `implantar` do `implantar.sh`, o `instalar.sh`, o `genesis-backup.sh`, o
  `implantar-sem-actions.sh` e o vigia) e contra o que o `testar-local.sh` (BV-B6) exercita; as mensagens citadas na
  tabela dos 9 passos e na "Se der errado" são as dos scripts. O teste local não roda o vigia nem o
  `implantar-sem-actions.sh`: as conferências do passo 1 (o `--estado` e o `grep` do log da implantação) estão
  conferidas só contra o código, e a introdução do roteiro diz isso. O que não sai de um script (o `free -h`, o `df -h`, o
  `reboot`, o `scp`) está dito como conferência do dono.
- **A pasta-mãe `/root/genesis-resgate` é a forma recomendada** (e não a pasta do dia): é a que o ensaio da migração
  usa, escolhe sozinha o dia mais recente com o manifesto e, numa retomada, o dia anotado na primeira execução, então
  o dono repete o mesmo comando sem pensar no dia. A pasta de um dia fica para quando o backup do dia mais recente
  teve falhas (o passo 1 recusa antes de mudar qualquer coisa).
- **A versão vem do próprio log do vigia.** O `implantar` recusado escreve na saída da implantação (guardada pelo
  vigia em `ultima-implantacao.log`) o comando com o caminho certo da release; o roteiro manda o dono lê-lo com um
  `grep` e confirma com o `ls -t` das releases, em vez de digitar 12 caracteres de commit. O `grep` procura
  `ERRO: migração do banco pendente` (o `erro()` do `implantar.sh` escreve `ERRO: ` colado à mensagem) e não só a
  frase: o `implantar-sem-actions.sh` roda antes, na etapa 6, o `instalar.sh` da versão, que imprime no mesmo log a
  linha `ATENÇÃO: migração do banco pendente: ...` (com o mesmo caminho), e um `grep -m1` da frase pegaria o aviso em
  vez do erro que o roteiro descreve. As duas linhas terminam em `(README › Banco e arquivos na VPS).`, com o comando
  no meio. O `/opt/genesis/implantar.sh`
  continua o da versão antiga até o passo 7 (ele não conhece o `migrar-banco`); o roteiro só o usa depois.
- **O swap não se cria na VPS de produção:** ela já tem 8 GB (conferido pelo dono em dezembro de 2026), acima dos 2 GB
  da D165; o roteiro só confere com `free -h`, e o comando de criar fica para uma VPS refeita. O reinício pedido pelo
  Ubuntu (`System restart required`) vai depois da migração, numa hora calma e longe do backup das 04:30, com o vigia
  parado; os containers do Genesis voltam sozinhos (`restart: unless-stopped`).
- **A cópia fora da VPS, até o BV-B5, era à mão** (hoje é a reserva da cópia diária; Backup › Baixar uma cópia para fora da VPS): o comando roda o
  `genesis-backup` da versão com as funções do próprio script (`preparar_bucket`, `listar_chaves`, `baixar`, e desde o
  BV-B8 o `usar_chave_raiz`, as mesmas
  que o teste local usa para o resgate) e grava na pasta montada com o dono 70 (o usuário do container, sem root), que
  volta para root no fim; o resultado tem o formato que o `restaurar --pasta` lê. Ensaiado na sessão com a imagem do
  backup e o RustFS 1.0.4 (o manifesto e o dump baixados iguais, a pasta 700). Nenhum segredo aparece na linha de
  comando: as chaves vêm do `env_file` do compose. A lista de chaves é guardada numa variável com `|| exit 1` antes do
  laço, e não usada direto no `for k in $(...)`: o bash não aplica o `set -e` a uma substituição de comando na lista de
  palavras do `for`, e o bucket fora do ar (ou um `403`) virava uma pasta vazia com saída 0, igual a um dia que não
  existe. Agora são três saídas distintas: `OK: dia <dia> baixado.` (0), `ERRO: o bucket não respondeu` (1, depois da
  linha do `curl`) e `ERRO: o dia <dia> não está no bucket.` (2). Conferido na sessão com o `genesis-backup.sh` de
  verdade e o `s3` trocado por dublês (sem conexão, a listagem vazia, o download certo e a falha no meio).
- **Os três segredos que não se regeneram vão para o cofre:** o `genesis-app.env`, o `genesis-servicos.env` e o
  `genesis-armazenamento.env` (Passo 1, passo 7 da migração, Restaurar › A VPS perdida). O `instalar.sh` gera o
  `genesis-armazenamento.env` antes de olhar o `genesis-servicos.env` e, com este já presente, só avisa quando as
  chaves não batem; numa VPS refeita sem ele, o RustFS novo nasceria com chaves que o `genesis-servicos.env` do cofre
  não tem e a implantação pararia no `garantir-bucket`, antes da recusa `banco vazio`. Sem a cópia, o README mostra
  como recriá-lo a partir das `ARMAZENAMENTO_CHAVE_*` (sem imprimir os valores; o BV-B8 tirou isso: a chave da API não
  é mais a raiz, e com o volume `genesis-objetos` novo uma chave raiz nova serve). O `genesis-postgres.env` não precisa
  de cofre: a senha do superusuário só vale na criação do volume, e a role `genesis` nasce da senha do `DATABASE_URL`.
- **Restaurar › Tudo renomeia, não apaga:** o banco estragado que ainda existe vai para `<nome>_antigo` (`alter
  database ... rename` como superusuário, com a API parada) antes do `restaurar todos`, e só é apagado depois de
  conferido o ERP, como na troca de uma empresa ("Uma empresa voltando a ontem"). Pelo bucket, o sha256 de cada dump
  é conferido banco a banco dentro do laço (a conferência prévia de todos só existe com `--pasta`), então um dump ruim
  ou o armazenamento sem acesso aparecem só depois; com o `drop` antes, o banco estragado (talvez recuperável em parte)
  se perdia sem outra cópia, já que o backup ficava só no mesmo disco até o BV-B5.
- **O `armazenamento.spec.ts` da API fica como está:** ele já lê os blocos `map` da allowlist do
  `apps/erp-web/nginx/genesis.conf` e a rota do `arquivos.conf` (o `if ($genesis_arquivos_aceito = 0)`, as `location`
  e os logs) direto dos arquivos, sem cópia; uma mudança na allowlist do nginx quebra o teste da API. Nada a mudar.

### BV-B8 — as correções da revisão de segurança do PR (D63) (23/12/2026)

- **A API não recebe mais a chave raiz do RustFS (achado médio).** Até aqui o `instalar.sh` e o `migrar-banco`
  copiavam as `RUSTFS_*` para as `ARMAZENAMENTO_CHAVE_*` do `genesis-servicos.env`, e a API e a tarefa tinham a chave
  que pode tudo: apagar os dumps e as versões de `backups/`, desligar o versionamento, trocar o ciclo de vida e a
  política. Uma falha na API (ou o ambiente dela lido) levaria os backups junto. Agora são duas chaves: a raiz fica no
  `genesis-armazenamento.env`, que o Compose passa só ao `genesis-armazenamento` e ao `genesis-backup` (o `env_file`
  dele ganhou o arquivo; o script troca as `ARMAZENAMENTO_CHAVE_*` pelas `RUSTFS_*` no começo de cada comando,
  `usar_chave_raiz`); a API e a tarefa entram com o usuário **`genesis-api`** do RustFS (nome fixo, segredo
  `openssl rand -hex 32` gerado pelo `instalar.sh` ou pelo `migrar-banco`, nunca impresso).
- **A política `genesis-api`** (gravada pelo `garantir-bucket` a cada implantação, `add-canned-policy`): permite
  `GetObject`, `PutObject`, `DeleteObject` e `AbortMultipartUpload` em `genesis-arquivos/emp/*` (toda chave que a
  API grava sai de `chaveArquivo`, `chaveVariante` e `chaveXmlFiscal`, todas em `emp/<código>/...`; o envio em partes
  do relatório grande usa as mesmas ações) e só o `GetObject` do `backups/estado.json` (o `/api/saude/detalhada` lê o
  "último backup" dele: a única leitura fora de `emp/`, e só desse arquivo, sem dado de empresa). Nega explicitamente
  (`Deny`, que vence qualquer `Allow`) a escrita, o apagar, o apagar versão, a retenção, o *legal hold* e o
  `BypassGovernanceRetention` em `backups/*`, e no bucket o `DeleteObjectVersion`, o `PutBucketVersioning`, o
  `PutBucketLifecycle`, a política (`Put`/`DeleteBucketPolicy`), o object lock, a replicação e o `DeleteBucket`. Sem
  `ListBucket`: a API nunca lista (o `garantirBucket` da API só roda no desenvolvimento e nos testes). Os nomes das
  ações são os que o RustFS 1.0.4 aceita (o `s3:PutLifecycleConfiguration` da AWS é recusado como "invalid action"; o
  certo nele é `s3:PutBucketLifecycle`).
- **Opção 1 (usuário com política) e não a 2 (object lock):** a política funcionou no RustFS 1.0.4, ensaiada na
  sessão num container da mesma imagem com a API de administração (`/rustfs/admin/v3/add-canned-policy`, `add-user`,
  `set-user-or-group-policy`, assinadas com SigV4 como um pedido S3, corpo em JSON simples). Com a chave da API:
  `PUT`/`GET`/`HEAD` em `emp/` 200, o envio em partes (criar, parte, abortar) 200/200/204, o `GET` do `estado.json`
  200 e o de uma chave que não existe 404; `403 AccessDenied` no `GET`/`PUT`/`DELETE` dos dumps, no `PUT`/`DELETE` do
  `estado.json`, no `DELETE` com `versionId`, na listagem (`list-type=2` e `?versions`), no `GET`/`PUT ?versioning`
  (`Enabled` e `Suspended`), no `PUT ?lifecycle`, no `PUT ?policy`, no `DELETE` do bucket, em criar outro bucket, no
  `ListBuckets`, em gravar fora de `emp/`, nas tags, na retenção, no `CopyObject` a partir de `backups/` e nas APIs de
  administração (listar usuários, gravar política, vincular `consoleAdmin`, criar conta de serviço). A URL assinada
  com a chave da API (pelo SDK da API) baixa de `emp/` e leva 403 nos dumps. O `add-user` com outro segredo troca o
  segredo (o antigo passa a `SignatureDoesNotMatch`) e mantém o vínculo da política; o `add-user` recusa o nome da
  chave raiz (400). O object lock ficou de fora: exigiria recriar o bucket (só se liga na criação) e não impediria a
  API de desligar o versionamento.
- **O `garantir-bucket` cria e confere o usuário a cada implantação** (passo 1/4 e passo 3 do `migrar-banco`, num
  container avulso do backup, com a chave raiz): a política, o usuário (o corpo com o segredo num arquivo 600 no tmpfs
  do container, apagado logo depois; nunca na linha de comando nem no log) e o vínculo; depois, com a chave da API, o
  `HEAD` de um objeto inexistente em `emp/` tem de dar 404, o de `backups/` 403 e o `GET ?versioning` 403. Qualquer
  diferença (o RustFS que recusa a política, a chave da API que chega a `backups/`) para a implantação antes de
  migrar, com o motivo. É idempotente e segue o `genesis-servicos.env`: um segredo novo nele vira o segredo do usuário
  na implantação seguinte. Recusa também uma chave da API igual à raiz (no nome ou no segredo) ou fora do formato.
  Sem as `RUSTFS_*` (o bucket do Google, o `garantir-bucket` do ensaio da migração), só avisa e não cria usuário.
- **A VPS de antes do BV-B8 se acerta sozinha** (o `genesis-servicos.env` com a chave raiz, de uma instalação nova ou
  de um `migrar-banco` começado antes, inclusive pela metade): o `instalar.sh` e o passo 1/4 (`subir_banco_local`, o
  mesmo do passo 3 do `migrar-banco`) comparam as `ARMAZENAMENTO_CHAVE_ACESSO` com a `RUSTFS_ACCESS_KEY` e, se iguais,
  reescrevem **só essas duas linhas** (linha a linha no bash, sem o segredo na linha de comando; 600, por rename),
  antes do `garantir-bucket`. O `DATABASE_URL`, as marcas da migração e o dia das cópias ficam como estão, então a
  retomada do `migrar-banco` continua reconhecendo o arquivo. O `instalar.sh` recusa o caso torto (só o segredo igual
  ao da raiz). A cópia do cofre deve ser trocada depois (os avisos dizem isso). O `voltar` para uma versão entre o
  BV-B2 e o BV-B7 não existe em produção (é tudo o mesmo PR, ainda sem merge), então nenhuma versão antiga vai ler o
  arquivo novo.
- **A VPS perdida:** o roteiro que recriava o `genesis-armazenamento.env` a partir das `ARMAZENAMENTO_CHAVE_*` saiu
  (faria da chave da API a raiz, e o `garantir-bucket` recusa). Com o volume `genesis-objetos` novo, uma chave raiz
  nova (o `instalar.sh` gera) serve: o usuário da API nasce na primeira implantação, com o segredo do
  `genesis-servicos.env` do cofre. Quem seguir o roteiro antigo (impresso ou numa cópia) fica com a
  `RUSTFS_ACCESS_KEY=genesis-api`: o `instalar.sh` (no passo do `genesis-armazenamento.env`) e o `separar_chave_api`
  do `implantar.sh` (antes de subir o banco) recusam uma chave raiz com o nome do usuário da API, com o motivo e o
  caminho (o arquivo do cofre, ou um novo do `instalar.sh` com o volume `genesis-objetos` vazio), sem mexer no
  `genesis-servicos.env`. Sem essa recusa a troca entrava num ciclo sem saída: o nome continuava igual ao da raiz, um
  segredo novo a cada execução (a cópia do cofre sempre velha), o aviso "agora são a chave própria da API" falso e o
  `garantir-bucket` recusando sempre.
- **O log do RustFS vai para o stdout (achado baixo).** Pedidos com assinatura inventada pela rota pública
  (`/genesis-arquivos/...?X-Amz-Signature=...`, que o nginx deixa passar e o RustFS recusa) escreviam ~775 bytes cada
  no arquivo de log em `/logs`, um tmpfs de 16 MB sem rotação: em menos de um minuto ele enchia e o RustFS parava de
  registrar até reiniciar. Com `RUSTFS_OBS_LOG_DIRECTORY` vazio (o entrypoint da imagem e o `rustfs_obs` tratam o
  vazio como não configurado: "logs outputs to stdout"), o log vai para o stdout, que o `docker logs
  genesis-armazenamento` mostra e o json-file do `x-logs` gira (10 MB × 5, em disco, fora da memória do container); o
  tmpfs `/logs` saiu. Ensaiado com a imagem 1.0.4 e a raiz só leitura: 300 pedidos forjados somaram ~232 KB ao
  `docker logs`, nada em `/logs`, 88 MiB de memória (limite 256). O que sobra: uma enxurrada pode empurrar para fora
  da rotação os logs mais antigos (50 MB), mas o log nunca para. O teto somado dos limites continua 3136 MiB.
- **Sem `limit_req` no nginx:** o `genesis-web` fica atrás do Traefik sem `real_ip`, então o `$remote_addr` é o do
  Traefik e um limite "por IP" valeria para todos os usuários: um atacante derrubaria os downloads legítimos. Fica
  anotado no `apps/erp-web/nginx/arquivos.conf`.
- **Testes:** os dublês do `testar-genesis-backup.sh` (a API de administração e a chave da API como dublês: a
  política, o corpo do usuário, a ordem, a idempotência e as recusas, sem segredo no log), do `testar-instalar.sh` (a
  chave da API numa instalação nova e a troca das duas linhas), do `testar-migrar-banco.sh` (o arquivo gerado com a
  chave da API e a retomada de uma migração de antes do BV-B8) e do `testar-implantar-logs.sh` (a troca no passo 1/4).
  A ordem troca → `garantir-bucket` é conferida pelo que o dublê do `docker` lê: ele guarda o nome da
  `ARMAZENAMENTO_CHAVE_ACESSO` do `genesis-servicos.env` no momento do `garantir-bucket`, e os dois testes exigem
  `genesis-api` (com a troca depois dele, o de verdade recusaria a chave raiz e o passo pararia). A chave raiz
  chamada `genesis-api` recusa, duas vezes seguidas, sem trocar nada (`testar-instalar.sh` e
  `testar-implantar-logs.sh`).
  O `testar-local.sh` confere na stack de verdade, na instalação nova e depois da migração, que a API tem a
  `genesis-api` e não as `RUSTFS_*`, grava, lê e apaga em `emp/`, lê o `estado.json` e leva 403 nos dumps, numa versão
  do `estado.json`, na listagem, no versionamento, na política e fora de `emp/` (o versionamento e o dump intactos
  depois); o download pela URL assinada, a importação e a exportação continuam nos passos de antes; e o log do RustFS
  no stdout com a rotação, sem `/logs`.

### BV-B5 — a cópia diária fora da VPS, no Backblaze B2 (24/12/2026)

- **Só o `genesis-backup` ganhou algo:** o `age` na imagem e o `genesis-copia-externa.env`, opcional
  (`required: false`; só nele, nunca na API). Sem container novo: 64 MiB no backup e 3136 MiB no total (D165) como
  antes. Nada em memória cresce com o número de arquivos: as listas vão para disco (`sort`, `comm`) e cada arquivo é
  cifrado em fluxo, um por vez, em `/trabalho/externa` (o `executar_backup` apaga os `.dump` soltos de `/trabalho`).
- **O backup local não depende dela:** outro processo, outra trava. O `estado.json` ganha `copia_externa` (gravado com a
  trava do backup, com espera curta), e o `executar_backup` o preserva ao reescrever o arquivo. A API continua lendo só
  esse objeto (a política `genesis-api` do BV-B8 não muda) e devolve só o status e as datas.
- **Cifra com `age` e destinatário X25519**, e não uma senha na VPS: quem invade a VPS cifra e não abre. O tamanho cifrado é
  previsível (`n + 184 + 16 × max(1, teto(n / 65536))`): é por ele que a rodada sabe, só pela lista, que um arquivo já
  está lá inteiro.
- **O dia está completo só com o manifesto**, que vai por último, e o sha256 do manifesto daqui e a impressão da chave
  pública vão no metadado: um `backup agora` repetido (ou a chave trocada) faz o dia ir de novo. Os dumps levam no nome
  um `<conjunto>` (12 dígitos do sha256 do manifesto com a chave pública) e o manifesto diz os nomes: uma recópia que
  para no meio não toca nos arquivos da cópia que já estava lá.
  Cada dump cifrado é baixado de volta e o sha256
  comparado (D187). O envio leva o `x-amz-content-sha256` de verdade e o `Content-MD5` (o B2 o pede com Object Lock).
- **Retomada:** antes do primeiro envio, todos os dumps do dia são conferidos com o manifesto. Um dump que já está lá é
  baixado e conferido com o registro (D189) e não vai de novo; o mesmo arquivo cifrado serve ao
  diário e ao mensal. O `age` cifra diferente a cada vez: por isso se reaproveita o de lá em vez de comparar.
- **Os arquivos ficam numa pasta por chave pública** (`arquivos/<impressão>/`), e a rodada compara só com a da chave
  atual: a troca da chave reenvia tudo. O nome e o tamanho não diriam com qual chave um arquivo foi fechado.
- **O que para uma rodada:** chave recusada, bucket inexistente e três falhas seguidas do **serviço** (rede, 429, 5xx, ou o
  bucket da VPS, conferido com um `HEAD`). Um dump ou arquivo estragado conta como falha e os outros seguem; o dia mais
  novo vai primeiro.
- **O tempo:** todo pedido ao bucket de fora tem teto de 15 min e cai se andar menos de 1 KB/s por 2 min. A rodada
  agendada confere o limite entre um banco e outro e entre arquivos; se passar dele mais 10 min, o agendador encerra o
  grupo de processos dela. O `executar_backup` espera até 10 min por quem segura a trava antes de desistir.
- **Restos de um processo morto à força:** o agendador, ao subir, apaga `/trabalho/externa*` (com dumps abertos, num
  ensaio) e os bancos `_ensaio`. O banco do ensaio já ganha a marca antes do nome final, então só se apaga o que é dele.
- **Versões anteriores (`--ate`):** `listar_versoes` com a data, e o `GET` com `versionId`.
- **O registro do que foi enviado (D189; revisão de segurança D63, 25/12/2026).** Quem tem a chave do bucket de fora grava o
  objeto e os metadados que quiser: nada do que está lá diz o que a VPS já enviou. Isso fica em
  `backups/copia-externa-registro.tsv`, no bucket da VPS (a chave do Backblaze não chega nele, nem a política `genesis-api`),
  com a chave, a versão, o ETag e o sha256 do cifrado de cada envio, e num diário no volume `/trabalho`, para uma rodada
  morta no meio. Cada rodada começa pela lista de **todas** as versões lá fora e a compara em disco: versão que a VPS não
  gravou, marca de exclusão antes do prazo do ciclo de vida, dia ou mês que ela não fez (também os futuros) e o que sumiu
  viram aviso (a rodada sai `falhou` uma vez e o `estado` repete 30 dias). Só conta como copiado o objeto cuja versão atual
  é a da VPS; o resto vai de novo se ainda estiver nela. A repetição do `curl` (o mesmo conteúdo até 1 h depois) não avisa.
  O mês é conferido inteiro (o manifesto e todos os dumps), e não mais pelo metadado.
- **Rodízio (D189):** a cada rodada, a mensal conferida há mais tempo e 20 arquivos voltam e o sha256 é comparado com o
  registro: pega o que mudou no lugar, sem versão nova. É tráfego de saída, dentro do grátis do B2 (3× o guardado por mês).
  O que a rodada **enviou ou tentou enviar** (a chave de abrir trocada, um mês refeito, um arquivo com outro tamanho na
  VPS, um envio sem resposta) só entra no rodízio da seguinte: a lista da rodada é lida no começo e ainda tem o sha256 do
  envio anterior, e comparar com ele acusava de invasão a própria cópia recém-enviada. Para a troca de verdade não passar
  calada nesse reenvio: o que está lá fora com um tamanho diferente do enviado (pela lista de versões; fora as diárias, que
  não passam pelo rodízio: só são conferidas quando o dia vai de novo, e aí a que não confere é reenviada sem aviso) vira
  aviso no começo da rodada, antes de qualquer envio, e vai de novo já nela. Uma rodada morta no meio (o TERM do teto, a
  implantação) já deixou o aviso no log e a marca no diário do registro, e a seguinte repete o aviso para ele chegar ao
  `estado`, sem marcar de novo (a cópia boa que aquela rodada já reenviou continua valendo). O dump de uma mensal que não
  confere na hora de refazer o mês também avisa. Nenhum objeto é avisado duas vezes na mesma rodada (o que ela já avisou
  sai do rodízio dela).
- **Sem registro** (a primeira rodada numa VPS refeita, ou outro bucket), o que já está lá entra como herdado: uma linha
  `ATENÇÃO` no log, sem falha, mas também sem confiança (os dias da VPS e o mês vão de novo). O `baixar-arquivos` registra
  o que devolveu, para as fotos não irem todas outra vez. Se já havia registro e ele sumiu, é aviso (e o
  `baixar-arquivos` recusa, sem criar outro no lugar, que esconderia o aviso da rodada seguinte).
- **O `baixar-arquivos` com o registro (D273):** `escolher_arquivos` junta o registro, as versões de fora e os arquivos da
  VPS. De um arquivo que a VPS enviou, vem a versão registrada (pelo `versionId`), conferida com o sha256 do registro, também
  quando a atual é outra ou está oculta. O que já estava lá quando o registro nasceu (VPS refeita) vem sem essa prova, mas
  só na versão vista naquela hora. Uma versão que não é da VPS conta como falha, e um nome que ela nunca enviou é ignorado
  com `ATENÇÃO`; nenhum dos dois ganha registro, e a rodada seguinte ainda avisa. O `--ate` segue a mesma regra.
- **O `ensaiar` compara antes de restaurar (D189, D274):** datas futuras ficam de fora da escolha, com aviso no log e
  junto do resultado (se recusassem, um objeto forjado que a trava não deixa apagar pararia o ensaio por meses); o manifesto do dia tem de ser igual ao do bucket da
  VPS, e um dia que ela não tem para (sem opção de forçar: `backup agora` e `copia-externa agora` resolvem). A mensal é
  conferida pelo registro, porque o dia dela pode já ter saído da VPS ou sido refeito.
- **O que vem do dump e vai ao `psql` (D189):** o `CREATE DATABASE` e os `ALTER DATABASE ... SET` têm de caber num formato
  fechado (o nome do próprio banco, valores simples entre aspas, um `;` só, sem barra invertida) e vão por `psql -c`, que não
  aceita metacomando junto de SQL. Antes, um `\!` num dump forjado rodava um programa no container do backup, que tem a
  chave raiz do RustFS. **Risco que fica:** o resto do SQL de um dump forjado ainda roda no banco como `genesis` no
  `restaurar --pasta` de uma cópia baixada à mão; fechá-lo pede uma assinatura com um segredo fora da VPS.
- **O `baixar-arquivos` só aceita `emp/<código>/...`** sem `.`, `..` ou trecho vazio, e o `s3()` recusa uma chave com
  `.` ou `..` (o `curl` a resolveria para outro caminho): quem
  tem a chave do bucket não escolhe onde ele grava na VPS.
- **`backups/copia-externa.json` ilegível por um instante** não vira "não existe": usa-se a parte guardada no `estado.json` ou
  não se grava, para o último sucesso e a data do ensaio não se perderem.
- **Nada apaga lá fora:** o `s3()` recusa um `DELETE` para o endereço do bucket de fora, com teste. Quem apaga é o ciclo de
  vida do B2. O sha256 e o `Content-Type` do original vão nos metadados, abertos (o nome do arquivo já traz um
  identificador), e voltam no `baixar-arquivos`.
- **A chave de abrir** nasce num container sem rede e sem log, aparece uma vez no terminal e volta colada, para provar que
  foi guardada. Nunca vai para arquivo, log, variável de ambiente nem linha de comando. O `configurar` grava uma candidata
  (`.novo`) e só a troca pela de verdade depois da prova e do `testar`. Recusa rodar fora de um terminal.
- **`baixar` roda num container à parte**, só com a configuração da cópia (e o `listar` também, sem o `genesis-backup`):
  serve na VPS refeita, sem banco nem bucket.
  `ensaiar` e `baixar-arquivos` precisam deles e rodam no `genesis-backup`.
- **O `testar` recusa a chave mestra** e a de outro bucket (`b2_authorize_account`), e avisa quando a chave apaga ou o
  bucket não tem a trava.
- **`ultimo_sucesso` só anda com um dia novo lá fora,** e anda também numa rodada em que um arquivo falhou: uma rodada `ok` sem nada a copiar não esconde um backup parado; é
  isso que o aviso de 48 h mede.
- **`preparar-b2.ps1`:** só ASCII e sem recursos do PowerShell 7 (o do Windows é o 5.1); não grava nada em disco. Com um
  bucket que já existe, confere, cria outra chave e oferece apagar as `genesis-vps-*` anteriores dele; regras diferentes param (não corrige um bucket que não criou).
- **Conferido na sessão** com o RustFS 1.0.4 no papel do B2 (Object Lock *compliance* de 30 dias e um usuário sem
  apagar): `testar-local.sh` com a cópia configurada num terminal de mentira, o "B2" fora do ar e de volta, o ensaio e
  a VPS perdida (volumes, versões e segredos fora; os bancos iguais em linhas e colação, os arquivos iguais pelo sha256
  e o login no ERP). O `preparar-b2.ps1` rodou no PowerShell 7.6 contra uma API de mentira.
- **Só a conta de verdade confirma:** o `Content-MD5` com Object Lock, a listagem com a chave restrita, o formato da
  retenção padrão no `b2_update_bucket`, o bucket privado sem cartão, e o PowerShell 5.1 do Windows. Cobrem isso o
  `testar` (dentro do `configurar`), a primeira cópia e o `ensaiar`. A leitura de uma versão pelo número com a chave
  restrita (`--ate`) só um `baixar <dia> <pasta> --ate <hoje>` de verdade confirma: rode um depois do primeiro `ensaiar`.

## Pendências

- **Ligar a cópia do backup fora da VPS** (banco-na-vps BV-B5, pronta no código): falta o dono criar a conta no
  Backblaze, rodar o `preparar-b2.ps1` e o `copia-externa configurar` ([Ligar a cópia](#ligar-a-cópia-uma-vez-uns-20-minutos)).
  A pendência só fecha com o `copia-externa ensaiar` verde em produção; até lá, a cópia baixada à mão e a pasta
  `/root/genesis-resgate`.
- Teste **mensal automatizado** de restauração em produção (hoje: o ensaio manual do Passo 7 e o roteiro completo no
  teste local) e o registro por empresa em `backups_empresas` para o painel da plataforma (ERP 19.3, 19.10).
- Instalador do PDV **assinado** (certificado de assinatura de código, decisão 62 do README do PDV): enquanto não
  houver, a página de download explica o aviso do SmartScreen.
- SMTP real (e-mail da Hostinger): sem ele, os e-mails (ex.: “esqueci a senha”) falham na fila e o resto funciona.
- `Content-Security-Policy` do ERP: fica para depois de conferida com o ERP de verdade no navegador (Mantine usa
  estilos inline; a URL assinada do armazenamento sai da mesma origem do ERP, `/genesis-arquivos/`, servida pelo
  nginx do `genesis-web` com CSP própria, `default-src 'none'; sandbox`, e não pede exceção na do ERP; a miniatura do
  `<UploadArquivo>` é uma imagem `data:`, então `img-src 'self' data:`, README do ERP › decisão 77).
- ~~Converter a instância de teste grátis do Cloud SQL em paga~~: substituída pelo banco na VPS (D161, 23/12/2026); a
  instância e o bucket do Google ficam como estão, sem uso, e a migração só lê o bucket.
- Apagar os arquivos com `retencao_ate` vencida (exportações, 7 dias; relatório da importação, 30): hoje ninguém os
  apaga. O sistema já não os oferece (o `GET /tarefas` não assina link além da retenção e mostra o arquivo como
  expirado), mas o objeto continua no bucket, ocupando espaço (agora o disco da VPS: o `implantar.sh estado` mostra o
  volume `genesis-objetos`). (A regra `AbortIncompleteMultipartUpload` vem do `garantir-bucket`: [Backup](#backup-i1b).)
- Configurar o Hermes com as regras de [Monitoramento](#monitoramento-hermes-i1b) (fora deste repositório) e, se
  quiser um segundo olhar independente, um monitor externo simples do `/saude` (VG 13).
