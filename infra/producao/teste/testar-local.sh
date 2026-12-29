#!/usr/bin/env bash
# Teste local da stack de produção (Implantação do piloto, I1 e I1b; banco e arquivos na VPS, banco-na-vps BV-B6;
# README de infra/producao › Teste local da stack). Duas VPS simuladas, uma depois da outra, cada uma numa pasta
# temporária, passando pelos mesmos scripts da VPS (instalar.sh e implantar.sh):
#
# 1. Instalação nova: o docker-compose.yml de produção SEM mudança (o banco no genesis-postgres e os arquivos no
#    genesis-armazenamento, com os limites de memória e os volumes externos de produção), mais o override
#    docker-compose.teste.yml (só um Traefik v3 local). O instalar.sh (os segredos novos gerados uma vez, permissões,
#    volumes), o `compose config`, a trava do banco vazio (o implantar recusa sem GENESIS_BANCO_NOVO=1), a implantação,
#    os CLIs no container de tarefa (admin e empresas), pelo Traefik com os domínios de produção (/saude, o ERP, a
#    página de download e a publicação do instalador do PDV, o estado do vigia, o /sync roteado, o login com o cookie
#    Secure), o download do relatório de uma importação pela URL assinada (Traefik → nginx do ERP → RustFS) e as
#    recusas da rota, o backup (agora, listar, estado, a retenção no bucket versionado, a chave errada), a chave
#    própria da API no RustFS (BV-B8: emp/ e o backups/estado.json, nada dos dumps, das versões nem do bucket), o token de
#    monitoramento e o /api/saude/detalhada, o ensaio de desastre (os bancos apagados, `restaurar todos` do bucket,
#    contagens de linhas e colação iguais às de antes), a memória (a soma do compose de produção = 3136 MiB, os picos
#    da tarefa com 4 empresas, o banco e os arquivos sem estourar os limites) e uma segunda versão seguida de `voltar`.
#    No fim, a cópia fora da VPS (BV-B5): um segundo RustFS no papel do Backblaze B2 (Object Lock compliance de 30 dias
#    e uma chave que não apaga versões), o `copia-externa configurar` num terminal de mentira (python3), a cópia, o B2
#    fora do ar e a volta, o ensaiar, o pico de memória e a VPS perdida de ponta a ponta (containers, volumes, versões
#    e segredos apagados; os segredos do "cofre", o B2 e a chave privada trazem os bancos e os arquivos de volta).
# 2. Ensaio da migração do Cloud SQL (BV-B3): a VPS do tempo do Cloud SQL (a release do commit TESTE_COMMIT_CLOUDSQL,
#    tirada do git: o compose com o genesis-cloudsql-proxy, o implantar.sh, o instalar.sh e a imagem do backup de
#    então, mais o override docker-compose.teste-cloudsql.yml: um PostgreSQL 18 no lugar do proxy, o "Cloud SQL de
#    mentira", e um RustFS no papel do bucket do Google) com dados criados pela própria API (duas empresas e uma
#    importação de clientes, com a planilha e o relatório no "Google"), o backup do dia pelo genesis-backup antigo, a
#    pasta do dia baixada para uma pasta de resgate (root, 700/600), o Cloud SQL suspenso e a release nova: o
#    instalar.sh avisa a migração pendente, o implantar recusa ("migração do banco pendente") sem mudar nada, o
#    `implantar.sh migrar-banco <pasta>` para no passo 5 (um servidor a mais em servidores_banco), com os bancos
#    restaurados iguais aos de antes (contagens e colação), o implantar recusa ("pela metade"), a retomada termina, e
#    a conferência: a API no ar lendo o banco restaurado (login nas duas empresas, a lista de clientes, a detalhada),
#    servidores_banco no genesis-postgres, os órfãos fora, o relatório copiado do "Google" baixado pela URL assinada, o
#    backup novo no RustFS da VPS, a chave própria da API (BV-B8), o `voltar` para a versão do Cloud SQL recusado e o
#    migrar-banco concluído recusado.
#
# Como root (sudo), como o instalar.sh na VPS. Recusa rodar numa máquina com o Genesis instalado (os volumes
# genesis-postgres-dados e genesis-objetos, ou os containers genesis-*): os nomes dos containers, das redes e dos
# volumes são os de produção.
#
#   sudo infra/producao/teste/testar-local.sh [--sem-build] [--manter] [--sem-actions] [--so-nova | --so-migracao]
#     --sem-build    usa as imagens genesis-api, genesis-web e genesis-backup :teste-local já existentes
#     --manter       não derruba a stack no fim (para olhar; derrube depois com os comandos que o script imprime)
#     --sem-actions  na instalação nova, também o ensaio de ponta a ponta do implantar-sem-actions.sh (D70, OP-B2):
#                    uma main local com o commit atual (HEAD) no lugar do repositório público, o build das 3 imagens
#                    pelo script, a troca de versão pelo implantar.sh, as URLs públicas pelo Traefik local e o `voltar`
#     --so-nova      só a instalação nova; --so-migracao: só o ensaio da migração
# Variáveis: TESTE_IMAGEM_NODE e TESTE_IMAGEM_ALPINE (imagens base do build, ex.: com a CA de um proxy
#            corporativo), TESTE_BUILD_OPCOES (opções extras do `docker build`, ex.:
#            "--network host --build-arg https_proxy=http://127.0.0.1:3128" para o `apk add` do backup atrás de um
#            proxy), TESTE_PORTA_HTTPS (padrão 18443), TESTE_COMMIT_CLOUDSQL (a versão do tempo do Cloud SQL; padrão:
#            o merge do PR-21, a versão em produção quando o Cloud SQL foi suspenso).
# Senhas geradas na hora e nunca impressas (nem os links assinados: só o caminho, sem a consulta); no fim, containers,
# redes, volumes, imagens de teste e a pasta são removidos.
set -euo pipefail

RAIZ=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
PRODUCAO=$RAIZ/infra/producao
TESTE=$PRODUCAO/teste
VERSAO_A=teste-local
VERSAO_B=teste-local-b
VERSAO_CLOUDSQL=teste-cloudsql
REDE=genesis-teste-proxy
PROJETO=genesis-teste
OVERRIDE_NOVA=$TESTE/docker-compose.teste.yml
OVERRIDE_CLOUDSQL=$TESTE/docker-compose.teste-cloudsql.yml
COMMIT_CLOUDSQL=${TESTE_COMMIT_CLOUDSQL:-0380acb404427bf6e810735cb22f7a61c814cd8a}
# As imagens da versão nova guardadas fora dos repositórios genesis-*: a limpeza das implantações (o `limpar` do
# implantar.sh) tira as tags que não são a versão atual nem a anterior, e a versão do tempo do Cloud SQL é implantada
# antes de a nova "chegar" à VPS.
GUARDA=genesis-teste-guarda
VOLUMES_DADOS=(genesis-postgres-dados genesis-objetos)
export TESTE_PORTA_HTTPS=${TESTE_PORTA_HTTPS:-18443}
BUILD=1
MANTER=0
SEM_ACTIONS=0
PARTES='nova migracao'
VERSAO_C=
for arg in "$@"; do
  case "$arg" in
    --sem-build) BUILD=0 ;;
    --manter) MANTER=1 ;;
    --sem-actions) SEM_ACTIONS=1 ;;
    --so-nova) PARTES=nova ;;
    --so-migracao) PARTES=migracao ;;
    *)
      echo "uso: $0 [--sem-build] [--manter] [--sem-actions] [--so-nova | --so-migracao]" >&2
      exit 2
      ;;
  esac
done

passo() { printf '\n\033[1;35m### %s\033[0m\n' "$*"; }
falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
parte() { [[ " $PARTES " == *" $1 "* ]]; }

[ "$(id -u)" -eq 0 ] || falha "rode como root (sudo $0): o instalar.sh exige root (os segredos são do root, 600)."
for programa in docker openssl curl jq git sha256sum python3; do
  command -v "$programa" >/dev/null || falha "falta o $programa na máquina."
done
# Os nomes são os de produção: nunca numa máquina com o Genesis de verdade (a limpeza apagaria os volumes dele).
for volume in "${VOLUMES_DADOS[@]}"; do
  ! docker volume inspect "$volume" >/dev/null 2>&1 ||
    falha "o volume $volume já existe: este teste usa os nomes de produção e não roda numa máquina com o Genesis instalado (se sobrou de uma execução interrompida deste teste: docker volume rm $volume)."
done
for c in genesis-postgres genesis-armazenamento genesis-api genesis-web genesis-backup genesis-cloudsql-proxy; do
  ! docker inspect "$c" >/dev/null 2>&1 ||
    falha "o container $c já existe: este teste usa os nomes de produção e não roda numa máquina com o Genesis no ar (se sobrou de uma execução interrompida deste teste: docker rm -f $c)."
done
if parte migracao; then
  git -C "$RAIZ" cat-file -e "$COMMIT_CLOUDSQL^{commit}" 2>/dev/null ||
    falha "o commit $COMMIT_CLOUDSQL (a versão do tempo do Cloud SQL, TESTE_COMMIT_CLOUDSQL) não está neste clone: git fetch origin main."
  git -C "$RAIZ" show "$COMMIT_CLOUDSQL:infra/producao/docker-compose.yml" | grep -qE '^ {2}genesis-cloudsql-proxy:' ||
    falha "o docker-compose.yml do commit $COMMIT_CLOUDSQL não tem o genesis-cloudsql-proxy (não é uma versão do tempo do Cloud SQL)."
fi
# Daqui em diante os volumes de produção que existirem foram criados por este teste (a limpeza os apaga).
VOLUMES_DO_TESTE=1

T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-teste-stack.XXXXXX")
chmod 755 "$T"
export COMPOSE_PROJECT_NAME=$PROJETO
# Só o override do tempo do Cloud SQL usa estas (o "Cloud SQL de mentira" e o "Google").
export TESTE_INITDB=$TESTE/initdb
TESTE_SENHA_POSTGRES=$(openssl rand -hex 16)
# A senha do `genesis` do tempo do Cloud SQL tem `+`, `+` codificado (%2B) e `\` no DATABASE_URL, como uma senha em
# base64: a API (o pg-connection-string, só decodeURIComponent), o backup (decodificar_url) e o implantar.sh da
# versão nova (garantir_usuario_genesis, que cria a role no genesis-postgres com a senha do DATABASE_URL copiado como
# está escrito) têm de chegar à mesma senha, senão um deles não autentica. No banco ela é <hex>+x+y\z; no
# DATABASE_URL, <hex>+x%2By\z.
SENHA_GENESIS_HEX=$(openssl rand -hex 12)
TESTE_SENHA_GENESIS="$SENHA_GENESIS_HEX+x+y\z"
SENHA_GENESIS_URL="$SENHA_GENESIS_HEX+x%2By\z"
TESTE_SENHA_GOOGLE=$(openssl rand -hex 16)
export TESTE_SENHA_POSTGRES TESTE_SENHA_GENESIS TESTE_SENHA_GOOGLE

# A VPS simulada da vez (P) e o override do Compose dela; o implantar.sh lê as duas variáveis.
P=
usar_vps() {
  P=$1
  export GENESIS_PASTA=$P
  export GENESIS_COMPOSE_EXTRA=$2
}

# docker compose da versão $1 da VPS simulada (o docker-compose.yml da release e o override da vez).
compose_v() {
  local versao=$1
  shift
  GENESIS_VERSAO=$versao docker compose --project-directory "$P" -f "$P/releases/$versao/docker-compose.yml" \
    -f "$GENESIS_COMPOSE_EXTRA" "$@"
}
# implantar.sh da release $1 da VPS simulada.
impl() {
  local versao=$1
  shift
  bash "$P/releases/$versao/implantar.sh" "$@"
}

# Tira do ar tudo o que o projeto de teste subiu: containers (com os volumes anônimos), o volume de trabalho do backup,
# os volumes de produção criados pelo teste e as redes do compose. Sem o `compose down`: as duas VPS têm compose e
# override diferentes, e os containers têm os nomes de produção.
derrubar() {
  local ids
  ids=$(docker ps -aq --filter "label=com.docker.compose.project=$PROJETO")
  # shellcheck disable=SC2086 # um id por palavra
  [ -z "$ids" ] || docker rm -f -v $ids >/dev/null 2>&1 || true
  docker volume rm genesis-backup-trabalho >/dev/null 2>&1 || true
  if [ "${VOLUMES_DO_TESTE:-0}" = 1 ]; then
    docker volume rm "${VOLUMES_DADOS[@]}" >/dev/null 2>&1 || true
  fi
  docker network rm genesis-interna genesis-web-arquivos >/dev/null 2>&1 || true
}
B2=genesis-teste-b2

limpar() {
  local codigo=$?
  if [ "$MANTER" = 1 ]; then
    echo
    echo "Stack mantida em ${P:-$T}. Para derrubar (containers, volumes, redes e a pasta):"
    echo "  docker rm -f -v $B2 \$(docker ps -aq --filter label=com.docker.compose.project=$PROJETO)"
    echo "  docker volume rm genesis-backup-trabalho ${VOLUMES_DADOS[*]}"
    echo "  docker network rm genesis-interna genesis-web-arquivos $REDE; rm -rf $T"
    exit $codigo
  fi
  passo "Limpeza"
  docker rm -f -v "$B2" >/dev/null 2>&1 || true
  derrubar
  docker network rm "$REDE" >/dev/null 2>&1 || true
  local img v
  for img in genesis-api genesis-web genesis-backup; do
    if [ "$BUILD" = 0 ]; then
      # Com --sem-build as imagens :teste-local são do usuário e ficam: o limpar do implantar.sh da versão do Cloud
      # SQL tira essa tag (não é a atual nem a anterior), e a guarda pode ser a última tag delas. Devolvida antes de
      # apagar a guarda, senão uma falha no ensaio da migração apagaria as imagens.
      docker image inspect "$img:$VERSAO_A" >/dev/null 2>&1 ||
        docker tag "$GUARDA:${img#genesis-}" "$img:$VERSAO_A" >/dev/null 2>&1 || true
    else
      docker image rm "$img:$VERSAO_A" >/dev/null 2>&1 || true
    fi
    for v in "$VERSAO_B" "$VERSAO_CLOUDSQL" ${VERSAO_C:+"$VERSAO_C"}; do
      docker image rm "$img:$v" >/dev/null 2>&1 || true
    done
  done
  docker image rm "$GUARDA:api" "$GUARDA:web" "$GUARDA:backup" >/dev/null 2>&1 || true
  rm -rf "$T"
  echo "containers, redes, volumes, imagens de teste e $T removidos"
  exit $codigo
}
trap limpar EXIT

args=()
# Opções extras em palavras separadas por espaço (sem aspas dentro).
# shellcheck disable=SC2206
[ -n "${TESTE_BUILD_OPCOES:-}" ] && args+=($TESTE_BUILD_OPCOES)
args_node=("${args[@]}")
[ -n "${TESTE_IMAGEM_NODE:-}" ] && args_node+=(--build-arg "IMAGEM_NODE=$TESTE_IMAGEM_NODE")
args_alpine=("${args[@]}")
[ -n "${TESTE_IMAGEM_ALPINE:-}" ] && args_alpine+=(--build-arg "IMAGEM_ALPINE=$TESTE_IMAGEM_ALPINE")
if [ "$BUILD" = 1 ]; then
  passo "Build das imagens"
  docker build -q -f "$RAIZ/apps/api/Dockerfile" --build-arg VERSAO=$VERSAO_A "${args_node[@]}" -t "genesis-api:$VERSAO_A" "$RAIZ"
  docker build -q -f "$RAIZ/apps/erp-web/Dockerfile" --build-arg VERSAO=$VERSAO_A "${args_node[@]}" -t "genesis-web:$VERSAO_A" "$RAIZ"
  docker build -q -f "$PRODUCAO/backup/Dockerfile" --build-arg VERSAO=$VERSAO_A "${args_alpine[@]}" -t "genesis-backup:$VERSAO_A" "$PRODUCAO/backup"
fi
for img in genesis-api genesis-web genesis-backup; do
  docker image inspect "$img:$VERSAO_A" >/dev/null 2>&1 || falha "falta a imagem $img:$VERSAO_A (rode sem --sem-build)."
  docker tag "$img:$VERSAO_A" "$GUARDA:${img#genesis-}"
done
docker network inspect "$REDE" >/dev/null 2>&1 || docker network create "$REDE" >/dev/null

# --- Ajudantes ------------------------------------------------------------------------------------------------------

dominio() { sed -n "s/^$1=//p" "$P/.env"; }
ler_dominios() {
  ERP=$(dominio ERP_DOMINIO)
  API=$(dominio API_DOMINIO)
  DOWNLOAD=$(dominio DOWNLOAD_DOMINIO)
  # O segundo endereço da página (D281, OP-B10): o do .env, ou o padrão do docker-compose.yml sem a linha.
  DOWNLOAD_ALT=$(dominio DOWNLOAD_DOMINIO_ALTERNATIVO)
  DOWNLOAD_ALT=${DOWNLOAD_ALT:-downloadgenesis.grupoicebeer.com.br}
}
req() {
  local host=$1
  shift
  curl -sS -k --noproxy '*' --max-time 30 --resolve "$host:$TESTE_PORTA_HTTPS:127.0.0.1" "$@"
}
url() { echo "https://$1:$TESTE_PORTA_HTTPS$2"; }
# Uma URL pública inteira (porta 443 do domínio de produção) levada ao Traefik local.
publico() { curl -sS -k --noproxy '*' --max-time 60 --connect-to "::127.0.0.1:$TESTE_PORTA_HTTPS" "$@"; }
esperar_api() {
  # O Traefik leva alguns segundos para ler os labels.
  for _ in $(seq 1 60); do
    [ "$(req "$API" -o /dev/null -w '%{http_code}' "$(url "$API" /saude)" 2>/dev/null || true)" = 200 ] && return 0
    timeout 1 tail -f /dev/null || true
  done
  falha "a API não respondeu 200 em /saude pelo Traefik em 60 s"
}
# psql do superusuário `postgres` no container $1, banco $2 (pelo socket, como o implantar.sh).
pg_em() {
  local c=$1 b=$2
  shift 2
  docker exec -i "$c" psql -X -U postgres -d "$b" -v ON_ERROR_STOP=1 -Atq "$@"
}
GERADOR="select string_agg(format('select %L, count(*) from %I.%I', n.nspname || '.' || c.relname, n.nspname, c.relname), ' union all ' order by n.nspname, c.relname) || ';' from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'"
retrato() { # container banco: contagem de linhas de todas as tabelas + codificação e locale do banco
  pg_em "$1" "$2" -c "$GERADOR" | pg_em "$1" "$2" | sort
  pg_em "$1" postgres -c "select datname, pg_encoding_to_char(encoding), datlocprovider, datlocale, datcollate from pg_database where datname = '$2'"
}
login() { # codigo senha → a resposta do login pela origem do ERP (os cabeçalhos em $P/cabecalhos)
  req "$ERP" -D "$P/cabecalhos" -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg c "$1" --arg s "$2" '{codigoEmpresa: $c, login: "admin", senha: $s}')" "$(url "$ERP" /api/auth/login)"
}
token_de() { # resposta do login → token de acesso
  jq -er '.tokenAcesso' <<<"$1" 2>/dev/null || falha "login no ERP sem token: $(head -c 300 <<<"$1")"
}
trocar_senha() { # token senha_atual senha_nova → token novo
  local r
  r=$(req "$ERP" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' \
    -d "$(jq -nc --arg a "$2" --arg n "$3" '{senhaAtual: $a, novaSenha: $n}')" "$(url "$ERP" /api/auth/trocar-senha)")
  jq -e '.usuario.senhaProvisoria == false' <<<"$r" >/dev/null || falha "trocar-senha: $(head -c 300 <<<"$r")"
  token_de "$r"
}
api_get() { req "$ERP" -H "Authorization: Bearer $1" "$(url "$ERP" "$2")"; }
# Importação de clientes pela origem do ERP com uma linha com aviso (o CPF inválido): a tarefa grava o relatório da
# importação como arquivo no bucket (o download do resultado de uma tarefa, ERP 3.6). Devolve o id da tarefa.
importar_clientes() { # token
  local previa arquivo r
  printf 'Nome;CPF/CNPJ\nCliente Teste Stack Um;\nCliente Teste Stack Dois;\nCliente Documento Invalido;111.111.111-11\n' >"$P/clientes.csv"
  previa=$(req "$ERP" -H "Authorization: Bearer $1" -F "arquivo=@$P/clientes.csv;type=text/csv" \
    "$(url "$ERP" /api/importacoes/clientes/previa)")
  arquivo=$(jq -er '.arquivoId' <<<"$previa" 2>/dev/null) || falha "prévia da importação: $(head -c 300 <<<"$previa")"
  r=$(req "$ERP" -H "Authorization: Bearer $1" -H 'Content-Type: application/json' -d "{\"arquivoId\":\"$arquivo\"}" \
    "$(url "$ERP" /api/importacoes/clientes/confirmar)")
  jq -er '.tarefaId' <<<"$r" 2>/dev/null || falha "confirmar a importação: $(head -c 300 <<<"$r")"
}
esperar_tarefa() { # token tarefa → a tarefa concluída (GET /api/tarefas/:id)
  local r s
  for _ in $(seq 1 90); do
    r=$(api_get "$1" "/api/tarefas/$2")
    s=$(jq -r '.status // empty' <<<"$r" 2>/dev/null || true)
    case "$s" in
      concluida)
        jq -c . <<<"$r"
        return 0
        ;;
      falhou | cancelada) falha "a tarefa $2 terminou $s: $(jq -c '{erro, mensagem}' <<<"$r")" ;;
    esac
    timeout 1 tail -f /dev/null || true
  done
  falha "a tarefa $2 não concluiu em 90 s: $(head -c 300 <<<"$r")"
}
# As funções do genesis-backup no próprio container (source = só as funções), para olhar e mexer no bucket, com a
# chave raiz do RustFS (usar_chave_raiz, como o próprio genesis-backup: a da API não lista nem mexe em backups/).
bib() { docker exec -i genesis-backup bash -c "source /usr/local/bin/genesis-backup && usar_chave_raiz && preparar_bucket && $1"; }

# BV-B8: a API e a tarefa entram no RustFS com a chave própria (o usuário genesis-api, as ARMAZENAMENTO_CHAVE_* do
# genesis-servicos.env), nunca com a raiz (só no genesis-armazenamento e no genesis-backup). Com a chave da API (pelas
# funções do genesis-backup no container dele, sem o usar_chave_raiz): grava, lê e apaga em emp/ e lê o
# backups/estado.json (o /api/saude/detalhada); não lê, não grava nem apaga os dumps de backups/ (nem uma versão), não
# lista o bucket e não lê nem muda o versionamento, o ciclo de vida e a política. $1: o dia do backup no bucket.
conferir_chave_api() {
  local dia=$1 c
  docker exec genesis-api sh -c '[ "$ARMAZENAMENTO_CHAVE_ACESSO" = genesis-api ] && [ -z "${RUSTFS_ACCESS_KEY:-}${RUSTFS_SECRET_KEY:-}" ]' ||
    falha "a API deveria entrar no RustFS com a chave genesis-api e sem as RUSTFS_*"
  docker exec genesis-armazenamento sh -c '[ "$RUSTFS_ACCESS_KEY" != genesis-api ]' || falha "a chave raiz do RustFS não pode ser a da API"
  docker exec genesis-backup sh -c '[ -n "$RUSTFS_ACCESS_KEY" ] && [ "$RUSTFS_ACCESS_KEY" != "$ARMAZENAMENTO_CHAVE_ACESSO" ] &&
    [ "$RUSTFS_SECRET_KEY" != "$ARMAZENAMENTO_CHAVE_SECRETA" ]' || falha "o backup deveria ter a chave raiz (RUSTFS_*) e a da API, diferentes"
  local versao
  # A versão atual do estado.json, lida com a chave raiz (a da API não lista as versões).
  versao=$(bib 'listar_versoes backups/estado.json' | awk -F'\t' '$1 == "backups/estado.json" && $3 == "true" { print $2; exit }')
  [ -n "$versao" ] || falha "sem a versão do backups/estado.json para a conferência da chave da API"
  # shellcheck disable=SC2016 # expande dentro do container.
  c=$(docker exec -i -e DIA="$dia" -e V="$versao" genesis-backup bash -c '
    source /usr/local/bin/genesis-backup && preparar_bucket || exit 1
    k() { local m=$1 ch=$2 q=${3:-} r; shift 3 || shift $#; r=$(s3 "$m" "$ch" "$q" -o /dev/null -w "%{http_code}" "$@" 2>/dev/null) || true; printf "%s" "${r:-000}"; }
    printf x >/tmp/api-teste
    printf "%s " "$(k PUT emp/0/bv8/teste "" -T /tmp/api-teste)" "$(k GET emp/0/bv8/teste)" "$(k DELETE emp/0/bv8/teste)" \
      "$(k GET backups/estado.json)" \
      "$(k GET "backups/$DIA/genesis_control.dump")" "$(k PUT "backups/$DIA/genesis_control.dump" "" -T /tmp/api-teste)" \
      "$(k DELETE "backups/$DIA/genesis_control.dump")" "$(k DELETE backups/estado.json)" \
      "$(k GET "" list-type=2)" "$(k GET "" versions)" "$(k GET "" versioning)" \
      "$(k PUT "" versioning --data-binary "<VersioningConfiguration xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\"><Status>Suspended</Status></VersioningConfiguration>")" \
      "$(k DELETE "" policy)" "$(k PUT x.txt "" -T /tmp/api-teste)" "$(k DELETE backups/estado.json "versionId=$V")"
    rm -f /tmp/api-teste') || falha "conferência da chave da API: $c"
  # A ordem: emp/ (PUT 200, GET 200, DELETE 204), estado.json 200, os dumps (GET, PUT, DELETE) 403, estado.json
  # DELETE 403, listar 403, versões 403, versionamento (GET, PUT) 403, a política 403, fora de emp/ 403 e a versão 403.
  [[ $c =~ ^200\ 200\ 204\ 200(\ 403){11}\ $ ]] ||
    falha "a chave da API (genesis-api) no RustFS: $c (esperado: 200 200 204 200 e o resto 403)"
  bib 's3 GET "" versioning= | grep -q "<Status>Enabled</Status>"' || falha "o versionamento mudou depois da conferência da chave da API"
  grep -q genesis_control.dump <<<"$(bib "listar_chaves backups/$dia/")" || falha "o dump do dia sumiu depois da conferência da chave da API"
  grep -qF "$versao" <<<"$(bib 'listar_versoes backups/estado.json')" || falha "a versão do estado.json sumiu depois da conferência da chave da API"
  confere "a API entra no RustFS com a chave própria (genesis-api, sem as RUSTFS_*): grava, lê e apaga em emp/ e lê o backups/estado.json; não lê, grava nem apaga os dumps de backups/ (nem uma versão do estado.json), não lista o bucket nem as versões, não lê nem muda o versionamento, não apaga a política, não grava fora de emp/ (403); o versionamento e o dump intactos"
}

# O link assinado do relatório da tarefa ($2), pela API (GET /api/tarefas/:id), baixado pelo domínio público do ERP:
# Traefik → nginx do genesis-web → RustFS (rede arquivos). Confere o conteúdo com o sha256 gravado pela API (arquivos
# no banco $4 do container $3) e as recusas da rota (método, sem a consulta, sem a assinatura). O link nunca é
# impresso (ele baixa o arquivo sem login enquanto não vence): só o caminho.
conferir_download() { # token tarefa container banco
  local item link codigo esperado
  item=$(esperar_tarefa "$1" "$2")
  link=$(jq -r '.download // empty' <<<"$item")
  [ -n "$link" ] || falha "a tarefa $2 concluída sem o link de download: $(jq -c '{resultado, downloadExpirado}' <<<"$item")"
  [[ $link == "https://$ERP/genesis-arquivos/"*'?'*X-Amz-Signature=* ]] ||
    falha "o link assinado não sai pelo domínio do ERP (https://$ERP/genesis-arquivos/...): ${link%%\?*}"
  codigo=$(publico -D "$P/download.cab" -o "$P/relatorio.xlsx" -w '%{http_code}' "$link")
  [ "$codigo" = 200 ] || falha "download do relatório pelo link assinado: HTTP $codigo (${link%%\?*})"
  esperado=$(pg_em "$3" "$4" -c "select a.sha256 from tarefas t join arquivos a on a.id = t.arquivo_id where t.id = '$2'")
  [ "$(sha256sum "$P/relatorio.xlsx" | cut -d' ' -f1)" = "$esperado" ] ||
    falha "o relatório baixado não tem o sha256 que a API gravou ($(stat -c %s "$P/relatorio.xlsx") bytes)"
  grep -qi '^content-disposition: attachment' "$P/download.cab" || falha "download sem Content-Disposition attachment"
  grep -qi "^content-security-policy: default-src 'none'; sandbox" "$P/download.cab" || falha "download sem a CSP sandbox"
  grep -qi '^cache-control: private, no-store' "$P/download.cab" || falha "download sem Cache-Control private, no-store"
  ! grep -qi '^x-amz-request-id\|^x-request-id' "$P/download.cab" || falha "download com os cabeçalhos internos do RustFS"
  for metodo in POST PUT DELETE; do
    codigo=$(publico -o /dev/null -w '%{http_code}' -X "$metodo" "$link")
    [ "$codigo" = 405 ] || falha "$metodo no link assinado: HTTP $codigo (esperado 405, sem chegar ao RustFS)"
  done
  codigo=$(publico -o /dev/null -w '%{http_code}' "${link%%\?*}")
  [ "$codigo" = 404 ] || falha "GET sem a consulta (sem assinatura): HTTP $codigo (esperado 404)"
  codigo=$(publico -o /dev/null -w '%{http_code}' "$(sed 's/X-Amz-Signature=[0-9a-f]*/X-Amz-Signature=/' <<<"$link")")
  [ "$codigo" = 404 ] || falha "GET com a assinatura vazia: HTTP $codigo (esperado 404)"
  codigo=$(publico -o /dev/null -w '%{http_code}' "https://$ERP/genesis-arquivos/?list-type=2")
  [ "$codigo" = 404 ] || falha "listar o bucket pela rota pública: HTTP $codigo (esperado 404)"
}
# A memória do banco e dos arquivos com os limites de produção (512 e 256 MiB): sem OOM, sem reinício. Falha só o
# OOM (OOMKilled, reinício, oom_kill do cgroup): quando a memória que o kernel não devolve chega ao limite, é o OOM
# do cgroup que dispara. O pico do cgroup (o que o kernel compara com o limite) conta o cache de arquivos do disco e
# a memória compartilhada do PostgreSQL (shared_buffers) e chega ao limite sem ser falha (o kernel devolve o cache):
# sai só como informação, com a memória própria dos processos, que é a da hora da leitura (depois de tudo), não um
# pico. Lido do cgroup v2 (memory.peak, anon do memory.stat, memory.events) ou do v1 (max_usage_in_bytes, total_rss
# do memory.stat, failcnt e oom_control), o que a máquina tiver.
LER_CGROUP_MEMORIA='d=/sys/fs/cgroup
if [ -f $d/memory.peak ]; then
  p=$(cat $d/memory.peak); a=$(sed -n "s/^anon //p" $d/memory.stat)
  v=$(sed -n "s/^max //p" $d/memory.events); k=$(sed -n "s/^oom_kill //p" $d/memory.events)
else
  d=$d/memory
  p=$(cat $d/memory.max_usage_in_bytes); a=$(sed -n "s/^total_rss //p" $d/memory.stat)
  v=$(cat $d/memory.failcnt); k=$(sed -n "s/^oom_kill //p" $d/memory.oom_control)
fi
echo "$p ${a:-x} ${v:-x} ${k:-0}"'
conferir_memoria_dados() {
  local c limite estado pico anon vezes_max oom_kill
  for c in genesis-postgres genesis-armazenamento; do
    limite=$(docker inspect -f '{{.HostConfig.Memory}}' "$c")
    estado=$(docker inspect -f '{{.State.OOMKilled}} {{.RestartCount}}' "$c")
    read -r pico anon vezes_max oom_kill < <(docker exec "$c" sh -c "$LER_CGROUP_MEMORIA")
    [[ $pico =~ ^[0-9]+$ ]] && [[ $anon =~ ^[0-9]+$ ]] || falha "$c: não deu para ler a memória do cgroup ($pico $anon)"
    [ "$estado" = 'false 0' ] && [ "$oom_kill" = 0 ] ||
      falha "$c: OOMKilled/reinícios '$estado', oom_kill $oom_kill (limite $((limite / 1048576)) MiB)"
    printf '  %-24s pico %4d MiB de %4d MiB com o cache (no limite: %s), memória dos processos agora %3d MiB; sem OOM nem reinício\n' \
      "$c" $((pico / 1048576)) $((limite / 1048576)) "$vezes_max" $((anon / 1048576))
  done
}
copiar_release() { # destino
  mkdir -p "$1"
  cp "$PRODUCAO"/{docker-compose.yml,implantar.sh,instalar.sh,compose.env.exemplo,genesis.env.exemplo} "$1/"
}

# --- 1. Instalação nova ---------------------------------------------------------------------------------------------

testar_instalacao_nova() {
  usar_vps "$T/nova" "$OVERRIDE_NOVA"
  passo "Instalação nova: VPS simulada em $P"
  mkdir -p "$P"
  for v in $VERSAO_A $VERSAO_B; do copiar_release "$P/releases/$v"; done

  passo "instalar.sh (três vezes: a primeira cria o .env e pede para conferir os domínios, a segunda gera o genesis-servicos.env, a terceira não troca nada)"
  local saida segredos hashes
  saida=$(REDE_PROXY=$REDE bash "$P/releases/$VERSAO_A/instalar.sh")
  grep -q 'genesis-servicos.env ainda não gerado' <<<"$saida" || falha "a primeira execução deveria adiar o genesis-servicos.env: $saida"
  [ ! -e "$P/segredos/genesis-servicos.env" ] || falha "a primeira execução (o .env recém-criado) gerou o genesis-servicos.env"
  REDE_PROXY=$REDE bash "$P/releases/$VERSAO_A/instalar.sh" >/dev/null
  segredos=(genesis-app.env genesis-postgres.env genesis-armazenamento.env genesis-servicos.env)
  hashes=$(cd "$P/segredos" && sha256sum "${segredos[@]}") || falha "faltam segredos depois do instalar.sh: $(ls "$P/segredos")"
  REDE_PROXY=$REDE bash "$P/releases/$VERSAO_A/instalar.sh" >/dev/null
  [ "$(cd "$P/segredos" && sha256sum "${segredos[@]}")" = "$hashes" ] || falha "o instalar.sh trocou um segredo na terceira execução"
  [ "$(stat -c %a:%U "$P/segredos")" = 700:root ] || falha "pasta de segredos sem 700 root"
  for f in "${segredos[@]}"; do
    [ "$(stat -c %a:%U "$P/segredos/$f")" = 600:root ] || falha "$f sem 600 root"
  done
  grep -q '^DATABASE_URL=postgres://genesis:[0-9a-f]\{64\}@genesis-postgres:5432/genesis_control$' "$P/segredos/genesis-servicos.env" ||
    falha "DATABASE_URL do genesis-servicos.env fora do esperado (valor não exibido)"
  grep -q "^ARMAZENAMENTO_ENDPOINT_PUBLICO=https://$(dominio ERP_DOMINIO)$" "$P/segredos/genesis-servicos.env" ||
    falha "ARMAZENAMENTO_ENDPOINT_PUBLICO não é o domínio do ERP"
  for v in "${VOLUMES_DADOS[@]}"; do
    [ "$(docker volume inspect -f "{{index .Labels \"br.com.grupoicebeer.genesis.dados\"}}" "$v")" = "$v" ] ||
      falha "volume $v sem o label do instalar.sh"
  done
  [ "$(stat -c %a:%U:%g "$P/download/pdv")" = 750:root:101 ] || falha "pasta download/pdv sem root:101 750 (o nginx, uid 101, só lê)"
  [ "$(stat -c %a:%U:%g "$P/download/implantacao")" = 750:root:101 ] ||
    falha "pasta download/implantacao sem root:101 750 (o estado.json do vigia; o nginx só lê)"
  ! grep -q 'CLOUDSQL' "$P/.env" || falha ".env com o Cloud SQL"
  confere "segredos novos gerados uma vez (app, postgres, armazenamento, serviços), 700/600 root, volumes externos com o label, pastas da página de download"
  ler_dominios

  passo "docker compose config (produção sem override)"
  GENESIS_VERSAO=$VERSAO_A docker compose --project-directory "$P" -f "$P/releases/$VERSAO_A/docker-compose.yml" config -q
  confere "compose de produção válido"

  passo "Banco vazio: o implantar recusa sem GENESIS_BANCO_NOVO=1"
  local r=0
  saida=$(impl $VERSAO_A implantar $VERSAO_A 2>&1) || r=$?
  [ "$r" != 0 ] && grep -q 'banco vazio: o genesis_control não existe' <<<"$saida" ||
    falha "o implantar num banco vazio deveria recusar (saiu $r): $(tail -n 5 <<<"$saida")"
  [ ! -e "$P/versoes/atual" ] && ! docker inspect genesis-api >/dev/null 2>&1 ||
    falha "a recusa do banco vazio registrou versão ou subiu a API"
  [ "$(pg_em genesis-postgres postgres -c "select count(*) from pg_database where datname like 'genesis%'")" = 0 ] ||
    falha "a recusa do banco vazio criou um banco"
  confere "recusa (\"banco vazio\"): nenhuma versão registrada, nenhum banco criado, a API não subiu"

  passo "implantar.sh implantar $VERSAO_A (GENESIS_BANCO_NOVO=1: instalação nova)"
  GENESIS_BANCO_NOVO=1 impl $VERSAO_A implantar $VERSAO_A
  compose_v $VERSAO_A up -d traefik-teste >/dev/null
  [ "$(docker inspect -f '{{.State.Health.Status}}' genesis-backup)" = healthy ] || falha "genesis-backup sem healthy"
  docker inspect -f '{{range .Mounts}}{{.Name}} {{end}}' genesis-postgres | grep -qw genesis-postgres-dados ||
    falha "genesis-postgres sem o volume externo genesis-postgres-dados"
  docker inspect -f '{{range .Mounts}}{{.Name}} {{end}}' genesis-armazenamento | grep -qw genesis-objetos ||
    falha "genesis-armazenamento sem o volume externo genesis-objetos"
  [ "$(docker exec genesis-postgres stat -c %u /var/lib/postgresql/18/docker)" = 70 ] || falha "PGDATA sem o dono 70"
  [ "$(docker exec genesis-armazenamento stat -c %u /data)" = 10001 ] || falha "/data do RustFS sem o dono 10001"
  # BV-B8: o log do RustFS no stdout (girado pelo json-file), nada em /logs (sem o tmpfs que pedidos forjados enchiam).
  grep -q 'logs outputs to stdout' <<<"$(docker logs genesis-armazenamento 2>&1)" ||
    falha "o RustFS deveria mandar o log para o stdout (RUSTFS_OBS_LOG_DIRECTORY vazio)"
  ! docker inspect -f '{{json .HostConfig.Tmpfs}}' genesis-armazenamento | grep -q '"/logs"' || falha "o RustFS ainda com o tmpfs /logs"
  [ "$(docker inspect -f '{{.HostConfig.LogConfig.Type}} {{index .HostConfig.LogConfig.Config "max-size"}} {{index .HostConfig.LogConfig.Config "max-file"}}' genesis-armazenamento)" = 'json-file 10m 5' ] ||
    falha "o log do RustFS sem a rotação do json-file (10m × 5)"
  [ "$(pg_em genesis-postgres postgres -c "select rolcanlogin and rolcreatedb and rolcreaterole and not rolsuper from pg_roles where rolname = 'genesis'")" = t ] ||
    falha "a role genesis sem LOGIN, CREATEDB e CREATEROLE (ou com SUPERUSER)"
  confere "banco e arquivos nos volumes externos (donos 70 e 10001 copiados da imagem no primeiro uso), o log do RustFS no stdout com a rotação do json-file (sem /logs), role genesis sem SUPERUSER, genesis-backup no ar (healthy)"

  passo "CLIs no container de tarefa"
  local senha_admin saida_empresa codigo senha_empresa
  senha_admin=$(openssl rand -hex 12)
  printf '%s\n' "$senha_admin" | impl $VERSAO_A tarefa admin-criar \
    --email admin.teste@genesis.invalid --nome 'Admin Teste' --senha-stdin | grep -v -i 'segredo\|otpauth'
  saida_empresa=$(impl $VERSAO_A tarefa empresa-criar --razao-social 'Empresa Teste Implantacao Ltda' --cnpj 11222333000181)
  echo "$saida_empresa" | grep -v -i senha
  codigo=$(echo "$saida_empresa" | sed -n 's/^Empresa criada: código \([0-9]*\).*/\1/p')
  senha_empresa=$(echo "$saida_empresa" | sed -n 's/^Senha provisória.*: \(.*\)$/\1/p')
  [ -n "$codigo" ] && [ -n "$senha_empresa" ] || falha "empresa-criar não devolveu código e senha provisória"
  impl $VERSAO_A tarefa migrar-empresas || falha "migrar-empresas com a empresa criada"
  [ "$(pg_em genesis-postgres genesis_control -c "select string_agg(distinct host, ',') from servidores_banco where excluido_em is null")" = genesis-postgres ] ||
    falha "servidores_banco não aponta para o genesis-postgres"
  confere "admin da plataforma e empresa $codigo criados (servidores_banco no genesis-postgres); migrar-empresas de novo sem falha"

  passo "Pelo Traefik (https://127.0.0.1:$TESTE_PORTA_HTTPS com os domínios de produção)"
  esperar_api
  req "$API" "$(url "$API" /saude)" | grep -q '"status":"ok"' || falha "api: /saude"
  req "$API" "$(url "$API" /saude)" | grep -q '"ambiente":"producao"' || falha "api: ambiente diferente de producao"
  confere "$API/saude: ok, ambiente producao"
  req "$ERP" "$(url "$ERP" /saude)" | grep -q '"banco_controle":"ok"' || falha "erp: /saude não foi para a API"
  confere "$ERP/saude vai para a API"
  req "$ERP" "$(url "$ERP" /)" | grep -q '<title>GenesisPDV · ERP</title>' || falha "erp: index"
  req "$ERP" "$(url "$ERP" /vendas/consulta)" | grep -q '<div id="root">' || falha "erp: rota do SPA sem index.html"
  req "$ERP" -D - -o /dev/null "$(url "$ERP" /)" | grep -qi '^strict-transport-security' || falha "erp: sem HSTS"
  confere "$ERP: SPA servido (rotas caem no index.html), com HSTS"
  # Pela variável, não por pipe: o `grep -q` sai no primeiro achado e o curl morreria de SIGPIPE (pipefail).
  grep -q 'instalador do caixa ainda não foi publicado' <<<"$(req "$DOWNLOAD" "$(url "$DOWNLOAD" /)")" || falha "download"
  req "$DOWNLOAD" -D - -o /dev/null "$(url "$DOWNLOAD" /)" | grep -qi "^content-security-policy: default-src 'none'" ||
    falha "download: sem a CSP"
  [ "$(req "$DOWNLOAD" -o /dev/null -w '%{http_code}' "$(url "$DOWNLOAD" /pdv/atual.json)")" = 404 ] ||
    falha "download: /pdv/atual.json deveria ser 404 sem instalador publicado"
  confere "$DOWNLOAD: página com CSP; sem instalador publicado, /pdv/atual.json 404 (a página diz que não foi publicado)"
  # O segundo endereço (D281, OP-B10): router próprio no Traefik, o mesmo server do nginx.
  grep -q 'instalador do caixa ainda não foi publicado' <<<"$(req "$DOWNLOAD_ALT" "$(url "$DOWNLOAD_ALT" /)")" ||
    falha "$DOWNLOAD_ALT: a página de download não veio"
  req "$DOWNLOAD_ALT" -D - -o /dev/null "$(url "$DOWNLOAD_ALT" /)" | grep -qi "^content-security-policy: default-src 'none'" ||
    falha "$DOWNLOAD_ALT: sem a CSP do download"
  [ "$(req "$DOWNLOAD_ALT" -o /dev/null -w '%{http_code}' "$(url "$DOWNLOAD_ALT" /pdv/atual.json)")" = 404 ] ||
    falha "$DOWNLOAD_ALT: /pdv/atual.json deveria ser 404 sem instalador publicado"
  confere "$DOWNLOAD_ALT: a mesma página de download, com a CSP do download"

  testar_pagina_download

  local sync resposta
  sync=$(req "$API" -o /dev/null -w '%{http_code} %{content_type}' "$(url "$API" /sync/estado)")
  [[ $sync =~ ^4[0-9][0-9]\ application/json ]] || falha "api: /sync/estado sem credenciais deveria ser recusado pela API (veio: $sync)"
  [ "$(req "$ERP" -o /dev/null -w '%{http_code}' "$(url "$ERP" /sync/estado)")" = 200 ] || falha "erp: /sync não deveria ir para a API"
  confere "/sync/* só no domínio da API"
  resposta=$(login "$codigo" "$senha_empresa")
  echo "$resposta" | grep -q '"senhaProvisoria":true' || falha "login no ERP: $(echo "$resposta" | head -c 300)"
  grep -i '^set-cookie:' "$P/cabecalhos" | grep -i 'secure' | grep -qi 'samesite=strict' || falha "cookie de refresh sem Secure/SameSite=Strict"
  confere "login no ERP pela origem do ERP (senha provisória), cookie Secure + SameSite=Strict"

  passo "Download pela URL assinada: relatório de uma importação, Traefik → nginx do ERP → RustFS"
  local token tarefa senha_nova
  senha_nova="Nova$(openssl rand -hex 8)1"
  token=$(trocar_senha "$(token_de "$resposta")" "$senha_empresa" "$senha_nova")
  tarefa=$(importar_clientes "$token")
  conferir_download "$token" "$tarefa" genesis-postgres "genesis_emp_$codigo"
  confere "importação de clientes (planilha e relatório gravados pela API no RustFS); o link assinado sai por https://$ERP/genesis-arquivos/ e baixa o relatório (sha256 da API, attachment, CSP sandbox, no-store, sem os cabeçalhos do RustFS); POST, PUT e DELETE 405; sem a consulta, com a assinatura vazia e a lista do bucket 404"

  passo "Backup lógico (I1b): genesis-backup agora, listar e estado, no bucket genesis-arquivos do RustFS da VPS"
  bkp() { impl $VERSAO_A backup "$@"; }
  bkp agora || falha "backup agora"
  local dia pico_backup
  dia=$(docker exec genesis-backup date +%F)
  grep -q "^$dia  ok  2 banco(s)" <<<"$(bkp listar)" || falha "backup listar sem o dia $dia com 2 bancos: $(bkp listar)"
  grep -q "^genesis_emp_$codigo " <<<"$(bkp listar "$dia")" || falha "o dia $dia não tem o genesis_emp_$codigo"
  saida=$(bkp estado)
  grep -q '^último backup: ok' <<<"$saida" || falha "backup estado: $saida"
  pico_backup=$(docker exec genesis-backup sh -c 'cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes')
  [ "$pico_backup" -lt $((64 * 1048576)) ] || falha "pico do backup $((pico_backup / 1048576)) MiB (limite 64 MiB)"
  docker inspect -f '{{.Config.User}}' genesis-backup | grep -qx postgres || falha "backup não roda como postgres"
  confere "backup do dia $dia no bucket (genesis_control + genesis_emp_$codigo), pico $((pico_backup / 1048576)) MiB (limite 64 MiB), usuário postgres"
  # As funções do script no próprio container (bib, acima), para olhar e mexer no bucket.
  antigas() { bib "listar_versoes ${1:-backups/}" | awk -F'\t' '$3 != "true"' | grep -c . || true; }
  bib 's3 GET "" versioning= | grep -q "<Status>Enabled</Status>"' || falha "o bucket genesis-arquivos sem versionamento (garantir-bucket)"
  bkp agora >/dev/null || falha "segundo backup agora no mesmo dia"
  [ "$(antigas)" = 0 ] || falha "o segundo backup do dia deixou versões antigas: $(bib 'listar_versoes backups/')"
  confere "bucket versionado (garantir-bucket); backup agora de novo no mesmo dia: nenhuma versão antiga fica"
  # Retenção: 15 dias antigos falsos (cada um com uma versão antiga) + hoje = 16; ficam os 14 mais recentes.
  # shellcheck disable=SC2016 # expande dentro do container.
  bib 'printf x >/tmp/x; for d in $(seq -w 1 15); do for _ in 1 2; do enviar /tmp/x backups/2020-01-$d/genesis_control.dump application/octet-stream; done; done'
  [ "$(antigas backups/2020-01-01/)" = 1 ] || falha "preparo da retenção: sem versão antiga no dia falso"
  bkp agora >"$P/retencao.log" || falha "backup com retenção: $(cat "$P/retencao.log")"
  for d in 01 02; do
    [ -z "$(bib "listar_versoes backups/2020-01-$d/")" ] || falha "2020-01-$d ficou no bucket (alguma versão): $(bib "listar_versoes backups/2020-01-$d/")"
  done
  [ -n "$(bib 'listar_chaves backups/2020-01-03/')" ] || falha "2020-01-03 (o 14º mais recente) foi apagado"
  [ "$(antigas)" = 0 ] || falha "versões antigas depois da retenção: $(bib 'listar_versoes backups/' | awk -F'\t' '$3 != "true"')"
  grep -q 'apagados agora: 2' "$P/retencao.log" || falha "log da retenção: $(grep retenção "$P/retencao.log")"
  # shellcheck disable=SC2016 # expande dentro do container.
  bib 'for d in $(seq -w 3 15); do apagar_versoes backups/2020-01-$d/ todas; done'
  [ "$(bkp listar | grep -c .)" = 1 ] || falha "dias falsos sobraram: $(bkp listar)"
  confere "retenção no bucket versionado: os dias vencidos saem com todas as versões, o 14º mais recente fica, nenhuma versão antiga sobra"
  r=0
  # O backup entra no bucket com a chave raiz (as RUSTFS_* do genesis-armazenamento.env, BV-B8): é ela que vai errada.
  saida=$(docker exec -e RUSTFS_SECRET_KEY=errada genesis-backup genesis-backup estado 2>&1) || r=$?
  if [ "$r" = 0 ] || ! grep -q '^bucket indisponível: HTTP 403' <<<"$saida" || grep -q 'nenhum backup' <<<"$saida"; then
    falha "estado com a chave errada deveria dizer bucket indisponível (saiu $r): $saida"
  fi
  confere "backup estado com a chave errada: bucket indisponível (HTTP 403), não \"nenhum backup registrado\""

  conferir_chave_api "$dia"

  testar_monitoramento "$VERSAO_A"

  passo "Ensaio de desastre: os bancos apagados, a restauração do bucket e o ERP de volta"
  local empresa_banco=genesis_emp_$codigo
  # API parada: nada muda entre o backup e o retrato.
  docker stop genesis-api >/dev/null
  bkp agora >/dev/null || falha "backup com a API parada"
  retrato genesis-postgres genesis_control >"$P/antes-controle"
  retrato genesis-postgres "$empresa_banco" >"$P/antes-empresa"
  [ "$(grep -c . "$P/antes-empresa")" -gt 50 ] || falha "retrato da empresa pequeno demais"
  for b in "$empresa_banco" genesis_control; do
    printf 'drop database "%s" with (force);\n' "$b" | pg_em genesis-postgres postgres
  done
  [ "$(pg_em genesis-postgres postgres -c "select count(*) from pg_database where datname like 'genesis%'")" = 0 ] || falha "sobrou banco genesis*"
  bkp restaurar "$dia" todos || falha "restaurar todos"
  retrato genesis-postgres genesis_control >"$P/depois-controle"
  retrato genesis-postgres "$empresa_banco" >"$P/depois-empresa"
  diff -u "$P/antes-controle" "$P/depois-controle" || falha "genesis_control restaurado difere do original"
  diff -u "$P/antes-empresa" "$P/depois-empresa" || falha "$empresa_banco restaurado difere do original"
  bkp restaurar "$dia" "$empresa_banco" >/dev/null 2>&1 && falha "restaurar por cima de um banco existente deveria recusar"
  bkp restaurar "$dia" "$empresa_banco" --como "${empresa_banco}_copia" >/dev/null || falha "restaurar --como"
  # Conferida pelo `backup psql` (o mesmo que o README manda usar no ensaio da VPS).
  [ "$(bkp psql "${empresa_banco}_copia" -Atc 'select count(*) from usuarios')" = "$(pg_em genesis-postgres "$empresa_banco" -c 'select count(*) from usuarios')" ] ||
    falha "cópia restaurada com --como difere"
  bkp psql postgres -qc "drop database ${empresa_banco}_copia" >/dev/null || falha "backup psql: drop database da cópia"
  impl $VERSAO_A tarefa migrar-empresas >/dev/null || falha "migrar-empresas depois da restauração"
  # O pos-restauracao (F3-B71) com a API ainda parada, como no README › Restaurar: salta a seq_versao, toca as linhas
  # dos fluxos e pede ressincronizar; repetir é seguro (a segunda rodada só avança o caixa 00 de cada loja, com a folga
  # de novo: venda e vale de cada um).
  impl $VERSAO_A tarefa pos-restauracao --empresa "$codigo" >"$P/pos-restauracao.log" 2>&1 ||
    falha "pos-restauracao depois da restauração: $(tail -c 600 "$P/pos-restauracao.log")"
  grep -q "^$codigo: seq_versao " "$P/pos-restauracao.log" || falha "pos-restauracao sem o salto da seq_versao: $(head -c 600 "$P/pos-restauracao.log")"
  grep -q "linha(s) tocada(s)" "$P/pos-restauracao.log" || falha "pos-restauracao sem o toque: $(head -c 600 "$P/pos-restauracao.log")"
  impl $VERSAO_A tarefa pos-restauracao --empresa "$codigo" >"$P/pos-restauracao-2.log" 2>&1 ||
    falha "pos-restauracao repetido: $(tail -c 600 "$P/pos-restauracao-2.log")"
  numeracoes_00=$(bkp psql "$empresa_banco" -Atc 'select 2 * count(*) from caixas where sistema and excluido_em is null')
  grep -q "^$codigo: $numeracoes_00 numeração(ões) de venda/vale avançada(s)" "$P/pos-restauracao-2.log" || falha "pos-restauracao repetido avançou outra numeração além do caixa 00: $(head -c 600 "$P/pos-restauracao-2.log")"
  compose_v $VERSAO_A up -d --wait --wait-timeout 120 genesis-api >/dev/null || falha "API não voltou depois da restauração"
  esperar_api
  resposta=$(login "$codigo" "$senha_nova")
  jq -e '.usuario.senhaProvisoria == false' <<<"$resposta" >/dev/null || falha "login no ERP depois da restauração: $(head -c 300 <<<"$resposta")"
  confere "bancos apagados → restaurar todos do bucket: contagens de linhas e colação iguais às de antes; por cima recusa; --como restaura ao lado; migrar-empresas recria a role de runtime; pos-restauracao salta, toca e repete avançando só o caixa 00; o ERP entra"

  passo "Limites de memória (BV-Q4 → D165: 3136 MiB somados)"
  local total=0 m c soma limite_tarefa maior
  for c in genesis-api genesis-web genesis-postgres genesis-armazenamento genesis-backup; do
    m=$(docker inspect -f '{{.HostConfig.Memory}}' "$c")
    printf '  %-24s %5d MiB\n' "$c" $((m / 1048576))
    total=$((total + m))
  done
  [ $((total / 1048576)) = 2944 ] || falha "API + ERP + banco + arquivos + backup no ar deveriam somar 2944 MiB"
  confere "no ar: API 1984 + ERP 128 + banco 512 + arquivos 256 + backup 64 = 2944 MiB (os limites do compose de produção, sem override)"
  # O compose de produção sem override, com o perfil da tarefa: ela roda com a API no ar (migrações da implantação,
  # implantar.sh tarefa), então a soma de todos os limites tem de caber nos 3136 MiB.
  soma=$(GENESIS_VERSAO=$VERSAO_A docker compose --project-directory "$P" -f "$P/releases/$VERSAO_A/docker-compose.yml" \
    --profile tarefa config --format json | jq '[.services[].mem_limit | tonumber] | add / 1048576')
  [ "$soma" = 3136 ] || falha "limites do compose de produção, com a tarefa, somam $soma MiB (esperado 3136)"
  confere "compose de produção: API 1984 + ERP 128 + banco 512 + arquivos 256 + backup 64 + tarefa 192 = $soma MiB"
  # OP-B5: a tarefa sem o HEALTHCHECK da imagem da API e o pico de cada comando no limite de produção (192 MiB), com 4
  # empresas: o lote padrão das migrações (MIGRACAO_LOTE) migra 4 em paralelo, o pior caso do migrar-empresas e do
  # referencias. Estourar o limite é SIGKILL (saída 137) e falha aqui. O pico é o do cgroup, com o cache de arquivos.
  compose_v $VERSAO_A --profile tarefa config --format json | jq -e '.services["genesis-tarefa"].healthcheck.disable == true' >/dev/null ||
    falha "o genesis-tarefa deveria desligar o healthcheck da imagem"
  limite_tarefa=$(compose_v $VERSAO_A --profile tarefa config --format json | jq '.services["genesis-tarefa"].mem_limit | tonumber')
  pico_tarefa() {
    compose_v $VERSAO_A run --rm -T --entrypoint sh genesis-tarefa -c \
      '"$@" >/dev/null || exit 1; cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes' \
      sh node "dist/cli/$1.js" "${@:2}"
  }
  local picos=()
  medir_tarefa() {
    local rotulo=$1 pico
    shift
    pico=$(pico_tarefa "$@") || falha "$rotulo no container de tarefa (limite de $((limite_tarefa / 1048576)) MiB)"
    picos+=("$pico")
    printf '  %-34s %4d MiB (%d %% do limite)\n' "$rotulo" $((pico / 1048576)) $((pico * 100 / limite_tarefa))
  }
  medir_tarefa migrar-controle migrar-controle
  for n in 2 3 4; do
    medir_tarefa "empresa-criar (empresa $n de 4)" empresa-criar --razao-social "Empresa Teste Memoria $n Ltda" --cnpj 11222333000181
  done
  medir_tarefa "migrar-empresas (4 empresas)" migrar-empresas
  medir_tarefa "referencias (4 empresas)" referencias
  medir_tarefa particoes particoes
  maior=$(printf '%s\n' "${picos[@]}" | sort -n | tail -n 1)
  confere "tarefa sem healthcheck; maior pico $((maior / 1048576)) MiB de $((limite_tarefa / 1048576)) MiB (migrar-controle, empresa-criar, migrar-empresas, referencias e particoes)"
  conferir_memoria_dados
  confere "banco e arquivos dentro dos limites de produção depois da implantação, das migrações de 4 empresas, dos backups e da restauração"
  docker inspect -f '{{.Config.User}}' genesis-api | grep -qx node || falha "API não roda como node"
  docker inspect -f '{{.Config.User}}' genesis-web | grep -qx 101 || falha "ERP não roda como 101"
  docker inspect -f '{{.Config.User}}' genesis-postgres | grep -qx 70:70 || falha "banco não roda como 70:70"
  confere "API, ERP e banco sem root"

  passo "Nova versão ($VERSAO_B) e volta atrás"
  for img in genesis-api genesis-web genesis-backup; do docker tag "$img:$VERSAO_A" "$img:$VERSAO_B"; done
  impl $VERSAO_B implantar $VERSAO_B >/dev/null
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_B" ] && [ "$(cat "$P/versoes/anterior")" = "$VERSAO_A" ] || falha "registro de versões"
  impl $VERSAO_B voltar >/dev/null
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_A" ] && [ "$(cat "$P/versoes/anterior")" = "$VERSAO_B" ] || falha "voltar"
  grep -q "^GENESIS_VERSAO=$VERSAO_A$" "$P/.env" || falha ".env sem a versão atual"
  esperar_api
  confere "implantar $VERSAO_B → voltar para $VERSAO_A (duas versões com o banco na VPS), API respondendo"
  # Logs guardados antes de recriar a API: o implantar de B guarda o do container de A, o voltar o de B (com a linha
  # "API no ar" do main.ts), pasta 700 e arquivos 600; o `logs` lista sem a trava. Conferidos pelo motivo do cabeçalho:
  # o token-monitor também guardou dois de A, e um deles passaria por este.
  local par v motivo f
  for par in "$VERSAO_A|implantar $VERSAO_B" "$VERSAO_B|voltar de $VERSAO_B para $VERSAO_A"; do
    v=${par%%|*}
    motivo=${par#*|}
    f=$(logs_guardados "$v" "$motivo")
    [ -n "$f" ] && [ "$(wc -l <<<"$f")" = 1 ] && [ "$(stat -c %a "$f")" = 600 ] ||
      falha "log da API $v antes de '$motivo' não guardado (ou mais de um, ou sem 600): $(ls -l "$P/logs" 2>&1)"
    grep -q '"msg":"API no ar"' "$f" || falha "log guardado de $v sem a linha 'API no ar'"
  done
  [ "$(stat -c %a "$P/logs")" = 700 ] || falha "pasta dos logs sem 700"
  # A saída guardada antes do grep: com o pipefail, o `grep -q` que sai na primeira linha mataria o implantar.sh com
  # SIGPIPE nas linhas que ele ainda escreve depois.
  saida=$(bash "$P/implantar.sh" logs)
  grep -q "api-.*-$VERSAO_B.log" <<<"$saida" || falha "implantar.sh logs não lista o log de $VERSAO_B"
  confere "logs da API guardados antes de cada troca (implantar.sh logs)"
  saida=$(bash "$P/implantar.sh" estado 2>&1)
  grep -q 'genesis-postgres-dados' <<<"$saida" && grep -q 'último backup: ok' <<<"$saida" ||
    falha "implantar.sh estado sem os volumes ou o backup: $(head -c 600 <<<"$saida")"
  confere "implantar.sh estado mostra os volumes do banco e dos arquivos e o backup"

  if [ "$SEM_ACTIONS" = 1 ]; then
    testar_sem_actions
  fi
  testar_copia_externa "$codigo" "$senha_nova"
}

# Logs da API guardados de uma versão ($1) com o motivo ($2) na primeira linha (implantar.sh › guardar_logs_api).
logs_guardados() {
  local f
  for f in "$P/logs"/api-*-"$1".log; do
    [ -e "$f" ] || continue
    if head -n 1 "$f" | grep -qF "antes de: $2"; then echo "$f"; fi
  done
}

testar_pagina_download() {
  passo "Página de download do PDV (implantar.sh pdv publicar, com instaladores de mentira)"
  mkdir -p "$P/pdv-teste"
  # Publica a versão $1 com um "instalador" de 3 MiB aleatórios e o .sha256 no formato do gerar-instalador.ps1.
  publicar_pdv() {
    local exe="GenesisPDV-Setup-$1.exe"
    head -c 3145728 /dev/urandom >"$P/pdv-teste/$exe"
    (cd "$P/pdv-teste" && sha256sum "$exe" >"$exe.sha256")
    tar -C "$P/pdv-teste" -cf - "$exe" "$exe.sha256" | impl $VERSAO_A pdv publicar "$1" 2026-11-04T12:00:00Z
  }
  local sha1 atual cabecalhos pagina caminho
  publicar_pdv 0.0.1 >/dev/null
  sha1=$(cut -d' ' -f1 "$P/pdv-teste/GenesisPDV-Setup-0.0.1.exe.sha256")
  atual=$(req "$DOWNLOAD" "$(url "$DOWNLOAD" /pdv/atual.json)")
  grep -q '"versao": "0.0.1"' <<<"$atual" && grep -q "\"sha256\": \"$sha1\"" <<<"$atual" &&
    grep -q '"tamanho_bytes": 3145728' <<<"$atual" || falha "download: atual.json inesperado: $atual"
  cabecalhos=$(req "$DOWNLOAD" -D - -o "$P/pdv-teste/baixado.exe" "$(url "$DOWNLOAD" /pdv/GenesisPDV-Setup-0.0.1.exe)")
  [ "$(sha256sum "$P/pdv-teste/baixado.exe" | cut -d' ' -f1)" = "$sha1" ] || falha "download: instalador baixado diferente"
  grep -qi '^content-disposition: attachment; filename="GenesisPDV-Setup-0.0.1.exe"' <<<"$cabecalhos" ||
    falha "download: instalador sem Content-Disposition attachment"
  req "$DOWNLOAD" "$(url "$DOWNLOAD" /pdv/GenesisPDV-Setup-0.0.1.exe.sha256)" | grep -q "^$sha1  GenesisPDV-Setup-0.0.1.exe$" ||
    falha "download: .sha256 não servido"
  [ "$(impl $VERSAO_A pdv atual)" = "$sha1" ] || falha "implantar.sh pdv atual sem o sha256 publicado"
  [ "$(stat -c %a:%g "$P/download/pdv/atual.json")" = 640:101 ] || falha "atual.json sem 640 e grupo 101"
  confere "instalador 0.0.1 publicado: atual.json, download inteiro (attachment) e .sha256; pdv atual devolve o sha256"
  # O mesmo instalador pelo segundo endereço (D281, OP-B10).
  req "$DOWNLOAD_ALT" "$(url "$DOWNLOAD_ALT" /pdv/atual.json)" | grep -q "\"sha256\": \"$sha1\"" ||
    falha "$DOWNLOAD_ALT: atual.json sem o instalador publicado"
  cabecalhos=$(req "$DOWNLOAD_ALT" -D - -o "$P/pdv-teste/baixado-alt.exe" "$(url "$DOWNLOAD_ALT" /pdv/GenesisPDV-Setup-0.0.1.exe)")
  [ "$(sha256sum "$P/pdv-teste/baixado-alt.exe" | cut -d' ' -f1)" = "$sha1" ] || falha "$DOWNLOAD_ALT: instalador baixado diferente"
  grep -qi '^content-disposition: attachment; filename="GenesisPDV-Setup-0.0.1.exe"' <<<"$cabecalhos" ||
    falha "$DOWNLOAD_ALT: instalador sem Content-Disposition attachment"
  confere "$DOWNLOAD_ALT: o mesmo atual.json e o mesmo instalador (attachment)"
  # Um .sha256 que não confere é recusado e a página continua na versão publicada.
  cp "$P/pdv-teste/GenesisPDV-Setup-0.0.1.exe" "$P/pdv-teste/GenesisPDV-Setup-0.0.9.exe"
  echo "$(printf '0%.0s' $(seq 1 64))  GenesisPDV-Setup-0.0.9.exe" >"$P/pdv-teste/GenesisPDV-Setup-0.0.9.exe.sha256"
  if tar -C "$P/pdv-teste" -cf - GenesisPDV-Setup-0.0.9.exe GenesisPDV-Setup-0.0.9.exe.sha256 |
    impl $VERSAO_A pdv publicar 0.0.9 2026-11-04T12:00:00Z 2>/dev/null; then
    falha "pdv publicar aceitou um sha256 que não confere"
  fi
  req "$DOWNLOAD" "$(url "$DOWNLOAD" /pdv/atual.json)" | grep -q '"versao": "0.0.1"' || falha "download: a recusa mexeu no atual.json"
  [ ! -e "$P/download/pdv/GenesisPDV-Setup-0.0.9.exe" ] || falha "pdv publicar deixou o instalador recusado na pasta"
  [ -z "$(find "$P/download" -maxdepth 1 -name '.recebendo.*')" ] || falha "pdv publicar deixou temporários"
  confere "sha256 que não confere: recusado, página intacta, sem temporários"
  # Uma versão nova guarda a anterior; a seguinte apaga a mais velha.
  publicar_pdv 0.0.2 >/dev/null
  publicar_pdv 0.0.3 >/dev/null
  req "$DOWNLOAD" "$(url "$DOWNLOAD" /pdv/atual.json)" | grep -q '"versao": "0.0.3"' || falha "download: atual.json sem a 0.0.3"
  [ -f "$P/download/pdv/GenesisPDV-Setup-0.0.2.exe" ] && [ ! -e "$P/download/pdv/GenesisPDV-Setup-0.0.1.exe" ] &&
    [ ! -e "$P/download/pdv/GenesisPDV-Setup-0.0.1.exe.sha256" ] || falha "download: retenção (atual e anterior) errada"
  [ "$(req "$DOWNLOAD" -o /dev/null -w '%{http_code}' "$(url "$DOWNLOAD" /pdv/outro.txt)")" = 404 ] ||
    falha "download: nome fora do padrão em /pdv/ deveria ser 404"
  confere "versões novas: guarda a anterior, apaga as mais velhas; outros nomes em /pdv/ são 404"
  # .sha256 com mais de uma linha é recusado (o formato do gerar-instalador.ps1 é uma linha só).
  cp "$P/pdv-teste/GenesisPDV-Setup-0.0.3.exe" "$P/pdv-teste/GenesisPDV-Setup-0.0.8.exe"
  (cd "$P/pdv-teste" && sha256sum GenesisPDV-Setup-0.0.8.exe GenesisPDV-Setup-0.0.3.exe >GenesisPDV-Setup-0.0.8.exe.sha256)
  if tar -C "$P/pdv-teste" -cf - GenesisPDV-Setup-0.0.8.exe GenesisPDV-Setup-0.0.8.exe.sha256 |
    impl $VERSAO_A pdv publicar 0.0.8 2026-11-04T12:00:00Z 2>/dev/null; then
    falha "pdv publicar aceitou um .sha256 com duas linhas"
  fi
  # Voltar para uma versão menor (a 0.0.3 tirada do GitHub): a 0.0.3 sai da pasta, não fica como anterior.
  publicar_pdv 0.0.2 >/dev/null
  req "$DOWNLOAD" "$(url "$DOWNLOAD" /pdv/atual.json)" | grep -q '"versao": "0.0.2"' || falha "download: atual.json sem a 0.0.2"
  [ ! -e "$P/download/pdv/GenesisPDV-Setup-0.0.3.exe" ] || falha "download: o instalador retirado (0.0.3) ficou na pasta"
  # Nenhum release publicado: pdv retirar esvazia a página (atual.json 404), e de novo não faz nada.
  impl $VERSAO_A pdv retirar >/dev/null
  [ "$(req "$DOWNLOAD" -o /dev/null -w '%{http_code}' "$(url "$DOWNLOAD" /pdv/atual.json)")" = 404 ] ||
    falha "download: /pdv/atual.json deveria ser 404 depois do pdv retirar"
  [ -z "$(find "$P/download/pdv" -name 'GenesisPDV-Setup-*')" ] || falha "pdv retirar deixou instaladores"
  [ -z "$(impl $VERSAO_A pdv atual)" ] || falha "pdv atual depois do retirar deveria vir vazio"
  impl $VERSAO_A pdv retirar >/dev/null || falha "pdv retirar sem nada publicado deveria passar"
  # A página guardada antes do grep: o `grep -q` acha o pagina.js já no comentário do começo e sai, e o curl, ainda
  # escrevendo, morreria de SIGPIPE (com o pipefail, a falha seria do curl, não da página).
  pagina=$(req "$DOWNLOAD" "$(url "$DOWNLOAD" /)")
  grep -q 'pagina.js' <<<"$pagina" || falha "download: página fora do ar depois do retirar"
  confere ".sha256 de duas linhas recusado; versão menor apaga a retirada; pdv retirar volta a página para \"não publicado\""
  # Estado público do vigia da implantação (OP-B4): 404 sem pedido atendido; o estado.json gravado como o vigia grava
  # (root:101 640), servido como JSON sem cache; qualquer outro nome em /implantacao é 404.
  [ "$(req "$DOWNLOAD" -o /dev/null -w '%{http_code}' "$(url "$DOWNLOAD" /implantacao/estado.json)")" = 404 ] ||
    falha "download: /implantacao/estado.json deveria ser 404 sem pedido atendido"
  printf '{\n  "pedido": "implantar/20261124-100000",\n  "commit": "1a2b3c4d5e6f",\n  "resultado": "ok",\n  "inicio": "2026-11-24T10:00:00Z",\n  "fim": "2026-11-24T10:09:00Z"\n}\n' \
    >"$P/download/implantacao/estado.json"
  chgrp 101 "$P/download/implantacao/estado.json"
  chmod 640 "$P/download/implantacao/estado.json"
  touch "$P/download/implantacao/.estado.temporario"
  cabecalhos=$(req "$DOWNLOAD" -D - -o "$P/estado-baixado.json" "$(url "$DOWNLOAD" /implantacao/estado.json)")
  grep -q '"resultado": "ok"' "$P/estado-baixado.json" || falha "download: estado.json não servido: $(cat "$P/estado-baixado.json")"
  grep -qi '^content-type: application/json' <<<"$cabecalhos" && grep -qi '^cache-control: no-cache' <<<"$cabecalhos" ||
    falha "download: estado.json sem application/json e no-cache: $cabecalhos"
  for caminho in /implantacao/.estado.temporario /implantacao/ /implantacao; do
    [ "$(req "$DOWNLOAD" -o /dev/null -w '%{http_code}' "$(url "$DOWNLOAD" "$caminho")")" = 404 ] ||
      falha "download: $caminho deveria ser 404"
  done
  req "$DOWNLOAD_ALT" "$(url "$DOWNLOAD_ALT" /implantacao/estado.json)" | grep -q '"resultado": "ok"' ||
    falha "$DOWNLOAD_ALT: estado.json não servido"
  rm -f "$P/download/implantacao/estado.json" "$P/download/implantacao/.estado.temporario"
  confere "estado do vigia: /implantacao/estado.json 404 sem pedido, servido como JSON sem cache; outros nomes em /implantacao são 404"
}

# Token de monitoramento e /api/saude/detalhada (I1b) na versão $1 da VPS simulada.
testar_monitoramento() {
  local versao=$1 hash_antes destino saude token_antigo
  passo "Token de monitoramento e /api/saude/detalhada (I1b)"
  [ "$(req "$API" -o /dev/null -w '%{http_code}' "$(url "$API" /api/saude/detalhada)")" = 401 ] || falha "detalhada sem token deveria ser 401"
  impl "$versao" token-monitor >/dev/null 2>&1 && falha "token-monitor sem terminal e sem --arquivo deveria recusar"
  # Destino que já existe (644) ou link simbólico: recusa antes de trocar o token.
  : >"$P/token-existente"
  chmod 644 "$P/token-existente"
  ln -s "$P/token-alvo" "$P/token-link"
  hash_antes=$(grep '^MONITOR_TOKEN_SHA256=' "$P/segredos/genesis-app.env" || true)
  for destino in "$P/token-existente" "$P/token-link"; do
    impl "$versao" token-monitor --arquivo "$destino" >/dev/null 2>&1 &&
      falha "token-monitor --arquivo $destino (já existe) deveria recusar"
  done
  [ ! -s "$P/token-existente" ] && [ ! -e "$P/token-alvo" ] || falha "o token foi gravado num destino recusado"
  [ "$(grep '^MONITOR_TOKEN_SHA256=' "$P/segredos/genesis-app.env" || true)" = "$hash_antes" ] || falha "uma recusa trocou o hash do token"
  rm -f "$P/token-existente" "$P/token-link"
  impl "$versao" token-monitor --arquivo "$P/token-monitor" >/dev/null || falha "token-monitor --arquivo"
  [ "$(stat -c %a "$P/token-monitor")" = 600 ] || falha "arquivo do token sem 600"
  grep -q '^MONITOR_TOKEN_SHA256=[0-9a-f]\{64\}$' "$P/segredos/genesis-app.env" || falha "genesis-app.env sem o hash do token"
  ! grep -qF "$(cat "$P/token-monitor")" "$P/segredos/genesis-app.env" || falha "o token (e não só o hash) foi para o genesis-app.env"
  for _ in $(seq 1 30); do
    [ "$(req "$API" -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $(cat "$P/token-monitor")" "$(url "$API" /api/saude/detalhada)" || true)" = 200 ] && break
    timeout 1 tail -f /dev/null || true
  done
  saude=$(detalhada "$API")
  jq -e --arg v "$versao" '.status == "ok" and .banco.status == "ok" and .api.ambiente == "producao" and .api.versao == $v' <<<"$saude" >/dev/null ||
    falha "detalhada: $(head -c 400 <<<"$saude")"
  jq -e '.ultimo_backup.status == "ok" and (.ultimo_backup.tamanho_bytes > 0) and .ultimo_backup.ultimo_sucesso_em != null' <<<"$saude" >/dev/null ||
    falha "detalhada sem o último backup: $(jq -c .ultimo_backup <<<"$saude")"
  jq -e '.memoria.limite_bytes == 2080374784 and .memoria.usada_bytes > 0 and .terminais == [] and .eventos_fila_decisao == 0' <<<"$saude" >/dev/null ||
    falha "detalhada: memória/terminais: $(jq -c '{memoria, terminais, eventos_fila_decisao}' <<<"$saude")"
  # Memória do processo (apps/api/README.md, decisão 166): o teto do heap do V8 vem do --max-old-space-size=1536.
  jq -e '.processo.heap_limite_mb >= 1536 and .processo.heap_usado_mb > 0 and .processo.rss_mb > 0 and .processo.no_ar_segundos >= 0' <<<"$saude" >/dev/null ||
    falha "detalhada: processo: $(jq -c .processo <<<"$saude")"
  detalhada "$ERP" | jq -e '.status == "ok"' >/dev/null || falha "detalhada pelo domínio do ERP"
  token_antigo=$(cat "$P/token-monitor")
  rm -f "$P/token-monitor"
  impl "$versao" token-monitor --arquivo "$P/token-monitor" >/dev/null || falha "troca do token"
  [ "$(req "$API" -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $token_antigo" "$(url "$API" /api/saude/detalhada)")" = 401 ] ||
    falha "o token antigo continua valendo depois da troca"
  detalhada "$API" | jq -e '.status == "ok"' >/dev/null || falha "o token novo não vale"
  [ "$(grep -c '^MONITOR_TOKEN_SHA256=' "$P/segredos/genesis-app.env")" = 1 ] || falha "mais de um MONITOR_TOKEN_SHA256 no genesis-app.env"
  # Cada token-monitor recria a API e guarda antes o log dela (decisão 166): dois arquivos com o motivo no cabeçalho.
  [ "$(logs_guardados "$versao" token-monitor | wc -l)" = 2 ] ||
    falha "o token-monitor deveria guardar o log da API antes de recriá-la (um por troca): $(ls -l "$P/logs" 2>&1)"
  confere "401 sem token; --arquivo só num arquivo novo (já existente ou link: recusa sem trocar o token); token só como hash no genesis-app.env; 200 nos dois domínios com o banco, o último backup, a memória do container (1984 MiB) e a troca do token"
}
detalhada() { req "$1" -H "Authorization: Bearer $(cat "$P/token-monitor")" "$(url "$1" /api/saude/detalhada)"; }

testar_sem_actions() {
  passo "Implantação sem o Actions (implantar-sem-actions.sh, D70): main local, build pelo script, troca e volta"
  # O repositório público vira um clone local com a main no commit atual (HEAD); o que não foi commitado não entra
  # (o script implanta commit, como o workflow).
  local origem=$T/origem.git commit opcoes_build img
  git clone --quiet --bare "$RAIZ" "$origem"
  commit=$(git -C "$RAIZ" rev-parse HEAD)
  git -C "$origem" update-ref refs/heads/main "$commit"
  VERSAO_C=$(git -C "$origem" rev-parse --short=12 "$commit")
  # As URLs públicas (os domínios de produção do .env, porta 443) chegam ao Traefik local.
  mkdir -p "$T/bin-sem-actions"
  printf '#!/usr/bin/env bash\nexec %q -k --noproxy "*" --connect-to "::127.0.0.1:%s" "$@"\n' \
    "$(command -v curl)" "$TESTE_PORTA_HTTPS" >"$T/bin-sem-actions/curl"
  chmod +x "$T/bin-sem-actions/curl"
  opcoes_build=${TESTE_BUILD_OPCOES:-}
  [ -z "${TESTE_IMAGEM_NODE:-}" ] || opcoes_build+=" --build-arg IMAGEM_NODE=$TESTE_IMAGEM_NODE"
  [ -z "${TESTE_IMAGEM_ALPINE:-}" ] || opcoes_build+=" --build-arg IMAGEM_ALPINE=$TESTE_IMAGEM_ALPINE"
  sem_actions() {
    PATH=$T/bin-sem-actions:$PATH GENESIS_REPOSITORIO=$origem GENESIS_BUILD_OPCOES=$opcoes_build \
      bash "$PRODUCAO/implantar-sem-actions.sh" "$@"
  }
  sem_actions --simular "$commit" >"$P/sem-actions-simular.log" 2>&1 ||
    falha "implantar-sem-actions.sh --simular: $(tail -n 20 "$P/sem-actions-simular.log")"
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_A" ] && [ ! -e "$P/releases/$VERSAO_C" ] &&
    ! docker image inspect "genesis-api:$VERSAO_C" >/dev/null 2>&1 || falha "--simular mudou a versão, criou a release ou montou imagem"
  confere "--simular: commit $VERSAO_C conferido na main, nada montado nem trocado"
  sem_actions "$VERSAO_C" || falha "implantar-sem-actions.sh $VERSAO_C"
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_C" ] && [ "$(cat "$P/versoes/anterior")" = "$VERSAO_A" ] ||
    falha "versões depois do implantar-sem-actions.sh: atual $(cat "$P/versoes/atual"), anterior $(cat "$P/versoes/anterior")"
  for img in genesis-api genesis-web genesis-backup; do
    docker image inspect "$img:$VERSAO_C" >/dev/null || falha "imagem $img:$VERSAO_C não montada"
  done
  # A implantação rodou fora do terminal (setsid), com a saída no log da pasta.
  grep -q "Versão: $VERSAO_C no ar." "$P/logs/implantar-sem-actions.log" || falha "log da implantação sem o Actions sem o resumo"
  [ "$(stat -c %a "$P/fonte")" = 700 ] || falha "fonte sem 700"
  [ -x "$P/releases/$VERSAO_C/implantar.sh" ] && [ -x "$P/releases/$VERSAO_C/instalar.sh" ] || falha "releases/$VERSAO_C sem os .sh executáveis"
  detalhada "$API" | jq -e --arg v "$VERSAO_C" '.status == "ok" and .api.versao == $v' >/dev/null ||
    falha "a API no ar não é a $VERSAO_C: $(detalhada "$API" | head -c 300)"
  bash "$P/implantar.sh" voltar >/dev/null || falha "voltar depois do implantar-sem-actions.sh"
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_A" ] || falha "voltar não devolveu a $VERSAO_A"
  confere "implantar-sem-actions.sh $VERSAO_C: imagens montadas pelo script, troca pelo implantar.sh, URLs públicas pelo Traefik, API $VERSAO_C no ar e o voltar para $VERSAO_A"
}

# O `copia-externa configurar` num terminal de mentira: responde às perguntas pelo texto delas, lê da tela a chave de
# abrir as cópias e a cola de volta quando ela é pedida. A saída (a tela inteira) vai para o arquivo $1 e a chave para
# $2. A primeira colagem vai errada de propósito.
configurar_no_terminal() { # tela chave endpoint bucket id segredo
  python3 - "$P/releases/$VERSAO_A/implantar.sh" "$@" <<'PY'
import os, pty, re, sys, select, time
script, tela, arquivo_chave, endpoint, bucket, chave_id, segredo = sys.argv[1:]
pid, fd = pty.fork()
if pid == 0:
    os.execvp("bash", ["bash", script, "copia-externa", "configurar"])
respostas = [("COPIA_EXTERNA_ENDPOINT", endpoint), ("COPIA_EXTERNA_BUCKET", bucket), ("COPIA_EXTERNA_CHAVE_ID", chave_id),
             ("COPIA_EXTERNA_CHAVE_SECRETA", segredo), ("Já guardou no cofre", ""), ("Cole a chave de abrir", "errada"),
             ("Cole a chave de abrir", None)]
tudo, visto, privada, fim = b"", 0, "", time.time() + 300
while time.time() < fim:
    if select.select([fd], [], [], 1)[0]:
        try:
            pedaco = os.read(fd, 65536)
        except OSError:
            break
        if not pedaco:
            break
        tudo += pedaco
    if not privada:
        achada = re.search(rb"AGE-SECRET-KEY-1[0-9A-Z]{58}", tudo)
        if achada:
            privada = achada.group().decode()
            with open(arquivo_chave, "w") as f:
                f.write(privada + "\n")
    if respostas:
        texto = tudo[visto:].decode("utf-8", "ignore")
        # A pergunta termina em ": " ou ") " (o cursor esperando).
        if respostas[0][0] in texto and re.search(r"(: |\) )$", texto):
            resposta = respostas.pop(0)[1]
            visto = len(tudo)
            os.write(fd, ((privada if resposta is None else resposta) + "\n").encode())
with open(tela, "wb") as f:
    f.write(tudo)
_, estado = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(estado))
PY
}

# O segundo RustFS, no papel do B2: a chave raiz dele só cria o bucket (Object Lock compliance, 30 dias) e o usuário da
# cópia, com o que a chave do preparar-b2.ps1 pode (listar, ler, também as versões antigas, gravar e ler a trava do
# bucket; nada de apagar).
b2_como_raiz() { # comandos (com as funções do genesis-backup, no B2)
  docker run --rm -i --network genesis-interna --entrypoint bash -e ARMAZENAMENTO_ENDPOINT="http://$B2:9000" -e ARMAZENAMENTO_REGIAO=us-east-005 \
    -e ARMAZENAMENTO_BUCKET=copia-teste -e ARMAZENAMENTO_CHAVE_ACESSO="$B2_RAIZ" -e ARMAZENAMENTO_CHAVE_SECRETA="$B2_SEGREDO" \
    -e DATABASE_URL=postgres://x:x@x/x -e B2_ID="${1:-}" -e B2_CHAVE="${2:-}" "genesis-backup:$VERSAO_A" \
    -c 'source /usr/local/bin/genesis-backup && preparar_bucket && source /dev/stdin'
}
subir_b2() { # id e segredo da chave da cópia
  docker run -d --name "$B2" --network genesis-interna -e RUSTFS_ACCESS_KEY="$B2_RAIZ" -e RUSTFS_SECRET_KEY="$B2_SEGREDO" \
    -e RUSTFS_VOLUMES=/data -e RUSTFS_ADDRESS=0.0.0.0:9000 -e RUSTFS_CONSOLE_ENABLE=false \
    "$(sed -n 's/^ *image: \(rustfs.rustfs:.*\)$/\1/p' "$PRODUCAO/docker-compose.yml" | head -n 1)" >/dev/null
  for _ in $(seq 1 30); do
    docker run --rm --network genesis-interna --entrypoint curl "genesis-backup:$VERSAO_A" -s -o /dev/null "http://$B2:9000/" && break
    timeout 1 tail -f /dev/null || true
  done
  b2_como_raiz "$1" "$2" <<'FIM'
s3 PUT '' '' -H 'x-amz-bucket-object-lock-enabled: true' -o /dev/null || exit 1
echo '<ObjectLockConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>COMPLIANCE</Mode><Days>30</Days></DefaultRetention></Rule></ObjectLockConfiguration>' >/tmp/trava
s3 PUT '' 'object-lock=' --data-binary @/tmp/trava -H "Content-MD5: $(md5_base64 /tmp/trava)" -o /dev/null || exit 1
echo '{"Version":"2012-10-17","Statement":[
  {"Effect":"Allow","Action":["s3:ListBucket","s3:ListBucketVersions","s3:GetBucketObjectLockConfiguration"],"Resource":["arn:aws:s3:::copia-teste"]},
  {"Effect":"Allow","Action":["s3:GetObject","s3:GetObjectVersion","s3:PutObject"],"Resource":["arn:aws:s3:::copia-teste/*"]}]}' >/tmp/politica
jq -cn --arg s "$B2_CHAVE" '{secretKey: $s, status: "enabled"}' >/tmp/usuario
admin PUT 'add-canned-policy?name=copia' --data-binary @/tmp/politica -H 'Content-Type: application/json' &&
  admin PUT "add-user?accessKey=$B2_ID" --data-binary @/tmp/usuario -H 'Content-Type: application/json' &&
  admin PUT "set-user-or-group-policy?policyName=copia&userOrGroup=$B2_ID&isGroup=false" || { echo "$MOTIVO_BUCKET" >&2; exit 1; }
FIM
}

# esperar_detalhada FILTRO MENSAGEM: até o /api/saude/detalhada atender ao filtro do jq (o ultimo_backup tem cache de 60 s).
esperar_detalhada() {
  local fim=$((SECONDS + 90)) corpo
  until corpo=$(detalhada "$API") && jq -e "$1" <<<"$corpo" >/dev/null; do
    [ "$SECONDS" -lt "$fim" ] || falha "$2: $(jq -c .ultimo_backup <<<"$corpo")"
    timeout 3 tail -f /dev/null || true
  done
}
testar_copia_externa() { # código da empresa, senha do admin
  local codigo=$1 senha=$2 id=chave-da-copia segredo versao=$VERSAO_A saida r pico dia ids f empresa_banco=genesis_emp_$1
  local env_copia=$P/segredos/genesis-copia-externa.env chave=$P/chave-privada
  passo "Cópia fora da VPS (BV-B5): um segundo RustFS no papel do Backblaze B2, com Object Lock e uma chave que não apaga"
  [ "$(cat "$P/versoes/atual")" = "$versao" ] || falha "a cópia fora da VPS espera a versão $versao no ar"
  ext() { impl "$versao" copia-externa "$@"; }
  B2_RAIZ=raizb2 B2_SEGREDO=$(openssl rand -hex 16) segredo=$(openssl rand -hex 16)
  subir_b2 "$id" "$segredo" || falha "o B2 de mentira não subiu"
  ext testar >/dev/null 2>&1 && falha "copia-externa sem configurar deveria recusar"
  ext configurar </dev/null >/dev/null 2>&1 && falha "configurar sem terminal deveria recusar"
  saida=$(impl "$versao" estado 2>&1)
  grep -q 'cópia fora da VPS: desligada' <<<"$saida" || falha "o estado deveria dizer que a cópia está desligada"
  export COPIA_EXTERNA_PERMITIR_HTTP=1 COPIA_EXTERNA_REGIAO=us-east-005
  configurar_no_terminal "$P/tela-errada" "$P/chave-errada" "http://$B2:9000" copia-teste "$id" chave-errada &&
    falha "configurar com a chave do B2 errada deveria falhar"
  [ ! -e "$env_copia" ] && [ ! -e "$env_copia.novo" ] || falha "o configurar que falhou deixou arquivo em segredos/"
  configurar_no_terminal "$P/tela" "$chave" "http://$B2:9000" copia-teste "$id" "$segredo" ||
    falha "configurar: $(sed 's/AGE-SECRET-KEY-1[0-9A-Z]*/<chave>/g' "$P/tela" | tail -n 30)"
  unset COPIA_EXTERNA_PERMITIR_HTTP COPIA_EXTERNA_REGIAO
  grep -q 'não confere (tentativa 1 de 3)' "$P/tela" && grep -q 'cópia fora da VPS funcionando' "$P/tela" || falha "tela do configurar: $(tail -n 20 "$P/tela")"
  ! grep -q "$segredo" "$P/tela" || falha "a chave do B2 apareceu na tela"
  [ "$(grep -o 'AGE-SECRET-KEY-1[0-9A-Z]\{58\}' "$P/tela" | wc -l)" = 1 ] || falha "a chave de abrir deveria aparecer uma vez só"
  [ "$(stat -c %a:%U "$env_copia")" = 600:root ] || falha "genesis-copia-externa.env sem 600 root"
  ! grep -rqF "$(cat "$chave")" "$P/segredos" "$P/logs" || falha "a chave de abrir ficou na VPS"
  for f in genesis-api genesis-web genesis-armazenamento genesis-postgres; do
    ! docker inspect -f '{{json .Config.Env}}' "$f" | grep -q COPIA_EXTERNA || falha "$f recebeu a chave do B2"
  done
  saida=$(REDE_PROXY=$REDE bash "$P/releases/$versao/instalar.sh")
  grep -q 'cópia fora da VPS configurada' <<<"$saida" || falha "o instalar.sh não viu a cópia configurada"
  confere "configurar: recusa sem terminal; com a chave do B2 errada nada muda; a chave de abrir aparece uma vez, é provada (a colagem errada é recusada) e não fica na VPS; só o genesis-backup recebe a do B2; a primeira cópia feita"

  dia=$(docker exec genesis-backup date +%F)
  saida=$(ext listar)
  grep -q "^$dia  diária  [1-9]" <<<"$saida" && grep -q "^${dia%-*}  mensal" <<<"$saida" || falha "listar: $saida"
  esperar_detalhada '.ultimo_backup.status == "ok" and .ultimo_backup.copia_externa.status == "ok" and .ultimo_backup.copia_externa.ultimo_sucesso_em != null' \
    "detalhada sem a cópia de fora"
  # Com a chave da cópia: lá fora nada se apaga nem se destrava; e nada vai aberto.
  # shellcheck disable=SC2016 # expande dentro do container.
  docker exec genesis-backup bash -c 'source /usr/local/bin/genesis-backup && situacao_externa && TMP_BACKUP=/tmp && CURL_CFG_EXTERNA=/tmp/curl-teste && preparar_externa || exit 1
    k=$(na_externa listar_chaves diarios/ | grep control | head -n 1)
    guarda=$EXTERNA_BASE; EXTERNA_BASE=""; BASE=$guarda REGIAO=$EXTERNA_REGIAO CURL_CFG=$CURL_CFG_EXTERNA
    v=$(PARAMETRO_VERSAO=versionId ENDPOINT=$EXTERNA_ENDPOINT listar_versoes "$k" | cut -f2 | head -n 1)
    s3 DELETE "$k" "versionId=$v" >/dev/null 2>&1 && exit 3
    s3 GET "$k" "" -o /tmp/x && head -c 21 /tmp/x | grep -q "^age-encryption.org/v1" || exit 4
    rm -f /tmp/x /tmp/curl-teste' || falha "a chave da cópia apagou uma versão, ou o objeto não está cifrado (saiu $?)"
  # E nem a chave raiz do B2 apaga (a trava).
  b2_como_raiz <<'FIM' || falha "a chave raiz apagou uma versão travada"
k=$(listar_chaves diarios/ | head -n 1) && v=$(listar_versoes "$k" | cut -f2 | head -n 1) || exit 1
! s3 DELETE "$k" "versionId=$v" >/dev/null 2>&1 && s3 GET "$k" '' -o /dev/null
FIM
  confere "lá fora: o dia e o mês cifrados (age), a detalhada mostra a cópia; a chave da cópia não apaga nenhuma versão, e a trava segura até a chave raiz"

  # Alguém ocultou o dia e trocou a mensal por cima lá fora (a trava não barra uma marca de exclusão nem uma versão nova):
  # o --ate traz a versão de antes, e a rodada seguinte avisa (falha uma vez) e põe os dois de volta sem enviar os dumps
  # de novo (o que já está lá se reaproveita).
  b2_como_raiz <<<"s3 DELETE 'diarios/$dia/manifesto.json.age' '' >/dev/null && echo forjado >/tmp/forjado &&
    s3 PUT 'mensais/${dia%-*}/manifesto.json.age' '' -T /tmp/forjado -H \"Content-MD5: \$(md5_base64 /tmp/forjado)\" >/dev/null; r=\$?; rm -f /tmp/forjado; exit \$r" ||
    falha "ocultar o manifesto do dia e trocar o da mensal"
  ext baixar "$dia" "$P/oculta" <"$chave" >/dev/null 2>&1 && falha "baixar um dia ocultado sem o --ate deveria falhar"
  saida=$(ext listar --ate "$(date -d "$dia +1 day" +%F)")
  grep -q "^$dia  diária  [1-9]" <<<"$saida" && ! grep -q incompleta <<<"$saida" || falha "listar --ate: $saida"
  ext baixar "$dia" "$P/oculta" --ate "$(date -d "$dia +1 day" +%F)" <"$chave" || falha "baixar --ate"
  [ -s "$P/oculta/$dia/genesis_control.dump" ] || falha "baixar --ate sem os dumps"
  rm -rf "${P:?}/oculta"
  ext agora >"$P/fora.log" 2>&1 && falha "o que mudou lá fora deveria virar aviso: $(cat "$P/fora.log")"
  grep -q '1 cópia(s) ocultada(s) lá fora antes do prazo (diarios/' "$P/fora.log" && grep -q '1 cópia(s) trocada(s) lá fora (mensais/' "$P/fora.log" ||
    falha "o aviso do que mudou lá fora: $(cat "$P/fora.log")"
  ext agora >"$P/fora.log" 2>&1 || falha "a rodada depois do aviso: $(cat "$P/fora.log")"
  ext listar | grep "^$dia  diária" | grep -qv incompleta || falha "o dia ocultado não voltou"
  ext baixar "${dia%-*}" "$P/oculta" <"$chave" >/dev/null || falha "a mensal trocada não voltou"
  rm -rf "${P:?}/oculta"
  confere "um dia ocultado e a mensal trocada lá fora: listar e baixar com --ate trazem o de antes; a rodada seguinte avisa e põe os dois de volta"

  docker stop "$B2" >/dev/null
  impl "$versao" backup agora >/dev/null || falha "o backup da VPS falhou com o B2 fora do ar"
  ext agora >"$P/fora.log" 2>&1 && falha "a cópia com o B2 fora do ar deveria falhar"
  esperar_detalhada '.ultimo_backup.status == "ok" and .ultimo_backup.copia_externa.status == "falhou"' "detalhada com o B2 fora"
  [ "$(docker inspect -f '{{.State.Health.Status}}' genesis-backup)" = healthy ] || falha "o B2 fora do ar derrubou a saúde do backup"
  docker start "$B2" >/dev/null
  for _ in $(seq 1 30); do
    ext testar >/dev/null 2>&1 && break
    timeout 1 tail -f /dev/null || true
  done
  ext agora || falha "a cópia depois da volta do B2"
  ext ensaiar <"$P/chave-errada" >/dev/null 2>&1 && falha "ensaiar com a chave de outro par deveria falhar"
  ext ensaiar <"$chave" || falha "ensaiar"
  [ "$(pg_em genesis-postgres postgres -c "select count(*) from pg_database where datname like '%\_ensaio'")" = 0 ] || falha "sobrou banco do ensaio"
  saida=$(ext estado)
  grep -q 'ensaio de restauração: 20' <<<"$saida" || falha "o estado sem a data do ensaio: $saida"
  pico=$(docker exec genesis-backup sh -c 'cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes')
  [ "$(docker inspect -f '{{.State.OOMKilled}} {{.RestartCount}}' genesis-backup)" = 'false 0' ] || falha "o genesis-backup estourou a memória"
  confere "B2 fora do ar: o backup da VPS segue ok e saudável, a cópia aparece como falha e a volta leva o que faltava; ensaiar restaura a cópia de fora ao lado e apaga; pico do container $((pico / 1048576)) MiB de 64 MiB (com o cache), sem OOM"

  passo "A VPS perdida: containers, volumes, versões e segredos fora; de volta só com o cofre, o B2 e a chave de abrir"
  docker stop genesis-api >/dev/null
  impl "$versao" backup agora >/dev/null && ext agora >/dev/null || falha "a última cópia antes do desastre"
  retrato genesis-postgres genesis_control >"$P/antes-controle"
  retrato genesis-postgres "$empresa_banco" >"$P/antes-empresa"
  # O cofre do dono: os segredos que o README manda guardar (a chave raiz do RustFS e a do superusuário nascem de novo).
  mkdir -m 700 "$T/cofre"
  cp "$P"/segredos/{genesis-app.env,genesis-servicos.env,genesis-copia-externa.env} "$T/cofre/"
  docker network disconnect genesis-interna "$B2"
  derrubar
  rm -rf "${P:?}/segredos" "${P:?}/versoes"
  mkdir -m 700 "$P/segredos"
  cp "$T"/cofre/*.env "$P/segredos/"
  REDE_PROXY=$REDE bash "$P/releases/$versao/instalar.sh" >/dev/null || falha "instalar.sh na VPS refeita"
  r=0
  saida=$(impl "$versao" implantar "$versao" 2>&1) || r=$?
  [ "$r" != 0 ] && grep -q 'banco vazio' <<<"$saida" || falha "o implantar na VPS refeita deveria parar em banco vazio: $(tail -n 5 <<<"$saida")"
  docker network connect genesis-interna "$B2"
  # Sem o genesis-backup no ar (o implantar parou em banco vazio), o listar também serve.
  ! docker inspect genesis-backup >/dev/null 2>&1 || docker rm -f genesis-backup >/dev/null
  saida=$(ext listar)
  grep -q "^$dia  diária  [1-9]" <<<"$saida" || falha "listar na VPS refeita: $saida"
  ext baixar "$dia" "$P/de-fora" <"$P/chave-errada" >/dev/null 2>&1 && falha "baixar com a chave de outro par deveria falhar"
  [ -z "$(ls -A "$P/de-fora")" ] || falha "o baixar que falhou deixou arquivos"
  # A cópia do mês (o dia fica dentro dela), e o comando que o baixar imprime, colado como veio.
  ext baixar "${dia%-*}" "$P/do-mes" <"$chave" >"$P/baixar.log" || falha "baixar a cópia do mês na VPS refeita"
  grep -qE 'genesis-backup restaurar [0-9]{4}-[0-9]{2}-[0-9]{2} todos --pasta /resgate$' "$P/baixar.log" || falha "o comando do baixar do mês: $(cat "$P/baixar.log")"
  rm -rf "${P:?}/do-mes"
  ext baixar "$dia" "$P/de-fora" <"$chave" >"$P/baixar.log" || falha "baixar na VPS refeita"
  sed -n '/^  cd /,$p' "$P/baixar.log" >"$P/restaurar.sh"
  grep -q "restaurar $dia todos" "$P/restaurar.sh" || falha "o baixar não mostrou o comando de restaurar: $(cat "$P/baixar.log")"
  bash "$P/restaurar.sh" </dev/null || falha "restaurar da cópia de fora com o comando impresso"
  retrato genesis-postgres genesis_control | diff -u "$P/antes-controle" - || falha "genesis_control da cópia de fora difere"
  retrato genesis-postgres "$empresa_banco" | diff -u "$P/antes-empresa" - || falha "$empresa_banco da cópia de fora difere"
  impl "$versao" implantar "$versao" >/dev/null || falha "implantar depois da restauração"
  ext baixar-arquivos <"$chave" || falha "baixar-arquivos"
  compose_v "$versao" up -d traefik-teste >/dev/null
  esperar_api
  saida=$(login "$codigo" "$senha")
  # O relatório da importação não volta (os exportados em relatorios/ vencem e se refazem); a planilha importada, sim.
  jq -e '.usuario.senhaProvisoria == false' <<<"$saida" >/dev/null || falha "login na VPS refeita: $(head -c 300 <<<"$saida")"
  ids=$(pg_em genesis-postgres "$empresa_banco" -c "select chave_armazenamento || ' ' || sha256 from arquivos where chave_armazenamento not like 'emp/%/relatorios/%'")
  [ -n "$ids" ] || falha "sem arquivos da empresa para conferir"
  while read -r f r; do
    [ "$(bib "s3 GET '$f' | sha256sum" </dev/null | cut -d' ' -f1)" = "$r" ] || falha "o arquivo $f não voltou igual"
  done <<<"$ids"
  # O último passo do roteiro: um backup novo na VPS e a cópia dele lá fora (o bucket da VPS nasceu vazio).
  impl "$versao" backup agora >/dev/null || falha "backup agora na VPS refeita"
  ext agora || falha "copia-externa agora na VPS refeita"
  esperar_detalhada '.ultimo_backup.status == "ok" and .ultimo_backup.copia_externa.status == "ok" and .ultimo_backup.copia_externa.ultimo_sucesso_em != null' \
    "detalhada da VPS refeita"
  confere "VPS refeita: os segredos do cofre, a cópia do B2 aberta com a chave do dono, os bancos iguais aos de antes (linhas e colação), os arquivos da API iguais (sha256), o login no ERP, e o backup e a cópia de fora de volta"
}

# --- 2. Ensaio da migração do Cloud SQL -----------------------------------------------------------------------------

testar_migracao() {
  usar_vps "$T/migracao" "$OVERRIDE_CLOUDSQL"
  passo "Ensaio da migração: a VPS do tempo do Cloud SQL em $P (release do commit ${COMMIT_CLOUDSQL:0:12})"
  mkdir -p "$P/releases/$VERSAO_CLOUDSQL" "$T/fonte-cloudsql" "$P/segredos"
  chmod 700 "$P/segredos"
  git -C "$RAIZ" archive "$COMMIT_CLOUDSQL" infra/producao | tar -x -C "$T/fonte-cloudsql"
  cp "$T/fonte-cloudsql/infra/producao"/{docker-compose.yml,implantar.sh,instalar.sh,compose.env.exemplo,genesis.env.exemplo} \
    "$P/releases/$VERSAO_CLOUDSQL/"
  # O backup daquele tempo (o que gerou as cópias do resgate de verdade); a API e o ERP são os da versão nova (o
  # esquema do banco não muda neste plano: o que muda entre as versões é o compose, os scripts e o backup).
  docker build -q -f "$T/fonte-cloudsql/infra/producao/backup/Dockerfile" --build-arg VERSAO=$VERSAO_CLOUDSQL \
    "${args_alpine[@]}" -t "genesis-backup:$VERSAO_CLOUDSQL" "$T/fonte-cloudsql/infra/producao/backup" >/dev/null
  docker tag "$GUARDA:api" "genesis-api:$VERSAO_CLOUDSQL"
  docker tag "$GUARDA:web" "genesis-web:$VERSAO_CLOUDSQL"
  # Os segredos do Google (gerados pelo Cloud Shell na VPS real) com valores de teste: o banco é o "Cloud SQL de
  # mentira" pelo nome do proxy, e o bucket, o RustFS no papel do Google.
  cat >"$P/segredos/genesis-google.env" <<EOF
CLOUDSQL_INSTANCIA=projeto-teste:southamerica-east1:genesis-teste
DATABASE_URL=postgres://genesis:$SENHA_GENESIS_URL@genesis-cloudsql-proxy:5432/genesis_control
ARMAZENAMENTO_ENDPOINT=http://genesis-google-teste:9000
ARMAZENAMENTO_REGIAO=us-east-1
ARMAZENAMENTO_BUCKET=genesis-google-teste
ARMAZENAMENTO_CHAVE_ACESSO=googleteste
ARMAZENAMENTO_CHAVE_SECRETA=$TESTE_SENHA_GOOGLE
ARMAZENAMENTO_CAMINHO=true
EOF
  echo '{"type": "service_account", "observacao": "arquivo de teste, sem chave"}' >"$P/segredos/gcp-conta-servico.json"
  REDE_PROXY=$REDE bash "$P/releases/$VERSAO_CLOUDSQL/instalar.sh" >/dev/null
  ler_dominios
  compose_v $VERSAO_CLOUDSQL up -d genesis-google-teste >/dev/null 2>&1 || falha "o \"Google\" (RustFS de teste) não subiu"
  # O bucket já existe no Google; aqui, criado pelo garantir-bucket da versão nova (com versionamento, como o do GCS).
  local ok_bucket=
  for _ in $(seq 1 30); do
    if docker run --rm --network genesis-interna --env-file "$P/segredos/genesis-google.env" "$GUARDA:backup" \
      garantir-bucket >/dev/null 2>&1; then
      ok_bucket=1
      break
    fi
    timeout 1 tail -f /dev/null || true
  done
  [ -n "$ok_bucket" ] || falha "o bucket do \"Google\" não foi criado"
  confere "versão do Cloud SQL ($VERSAO_CLOUDSQL: compose, scripts e backup do commit ${COMMIT_CLOUDSQL:0:12}), instalar.sh daquele tempo, o \"Google\" com o bucket"

  passo "A versão do Cloud SQL no ar, com dados criados pela API"
  impl $VERSAO_CLOUDSQL implantar $VERSAO_CLOUDSQL >/dev/null
  compose_v $VERSAO_CLOUDSQL up -d traefik-teste >/dev/null
  docker inspect genesis-cloudsql-proxy >/dev/null || falha "sem o genesis-cloudsql-proxy (o Cloud SQL de mentira)"
  local senha_admin saida codigo1 codigo2 senha1 senha2 senha1_nova resposta token tarefa nome1 nome2
  senha_admin=$(openssl rand -hex 12)
  printf '%s\n' "$senha_admin" | impl $VERSAO_CLOUDSQL tarefa admin-criar \
    --email admin.teste@genesis.invalid --nome 'Admin Teste' --senha-stdin >/dev/null
  saida=$(impl $VERSAO_CLOUDSQL tarefa empresa-criar --razao-social 'Empresa Migracao Um Ltda' --cnpj 11222333000181)
  codigo1=$(sed -n 's/^Empresa criada: código \([0-9]*\).*/\1/p' <<<"$saida")
  senha1=$(sed -n 's/^Senha provisória.*: \(.*\)$/\1/p' <<<"$saida")
  saida=$(impl $VERSAO_CLOUDSQL tarefa empresa-criar --razao-social 'Empresa Migracao Dois Ltda' --cnpj 11222333000181)
  codigo2=$(sed -n 's/^Empresa criada: código \([0-9]*\).*/\1/p' <<<"$saida")
  senha2=$(sed -n 's/^Senha provisória.*: \(.*\)$/\1/p' <<<"$saida")
  [ -n "$codigo1" ] && [ -n "$senha1" ] && [ -n "$codigo2" ] && [ -n "$senha2" ] || falha "empresa-criar não devolveu códigos e senhas"
  impl $VERSAO_CLOUDSQL tarefa migrar-empresas >/dev/null || falha "migrar-empresas na versão do Cloud SQL"
  esperar_api
  resposta=$(login "$codigo1" "$senha1")
  nome1=$(jq -r '.empresa.nome' <<<"$resposta")
  senha1_nova="Nova$(openssl rand -hex 8)1"
  token=$(trocar_senha "$(token_de "$resposta")" "$senha1" "$senha1_nova")
  tarefa=$(importar_clientes "$token")
  esperar_tarefa "$token" "$tarefa" | jq -e '.download != null' >/dev/null || falha "a importação no tempo do Cloud SQL sem o relatório"
  resposta=$(login "$codigo2" "$senha2")
  nome2=$(jq -r '.empresa.nome' <<<"$resposta")
  [ -n "$nome1" ] && [ "$nome1" != null ] && [ -n "$nome2" ] && [ "$nome2" != null ] || falha "login sem o nome da empresa"
  [ "$(pg_em genesis-cloudsql-proxy genesis_control -c "select string_agg(distinct host, ',') from servidores_banco where excluido_em is null")" = genesis-cloudsql-proxy ] ||
    falha "a linha padrao de servidores_banco deveria apontar para o genesis-cloudsql-proxy (como no Cloud SQL)"
  # Um segundo servidor ativo com outro host (cadastrado à mão): o migrar-banco para no passo 5, com os bancos já
  # restaurados (é a parada no meio que o ensaio usa para conferir os bancos e a retomada).
  pg_em genesis-cloudsql-proxy genesis_control -c "insert into servidores_banco (nome, host, porta, usuario, senha_cifrada, aceita_novas_empresas, versao) select 'outro-teste', 'outro-servidor-teste', 5432, usuario, senha_cifrada, false, 0 from servidores_banco where nome = 'padrao' and excluido_em is null"
  confere "empresas $codigo1 e $codigo2 criadas, migradas e com login; importação de clientes na $codigo1 (a planilha e o relatório no \"Google\"); servidores_banco com o host do proxy e um segundo servidor"

  passo "O backup do dia pelo genesis-backup do tempo do Cloud SQL e o resgate para uma pasta local"
  # API parada: nada muda entre o backup e o retrato.
  docker stop genesis-api >/dev/null
  impl $VERSAO_CLOUDSQL backup agora >/dev/null || falha "backup agora da versão do Cloud SQL"
  local dia resgate b
  dia=$(docker exec genesis-backup date +%F)
  grep -q "^$dia  ok  3 banco(s)" <<<"$(impl $VERSAO_CLOUDSQL backup listar)" ||
    falha "backup do Cloud SQL sem o dia $dia com 3 bancos: $(impl $VERSAO_CLOUDSQL backup listar)"
  for b in genesis_control "genesis_emp_$codigo1" "genesis_emp_$codigo2"; do
    retrato genesis-cloudsql-proxy "$b" >"$P/antes-$b"
  done
  [ "$(grep -c . "$P/antes-genesis_emp_$codigo1")" -gt 50 ] || falha "retrato da empresa pequeno demais"
  # O resgate (o passo que o dono roda): a pasta do dia do bucket baixada para /root/genesis-resgate/<dia>, do root,
  # pastas 700 e arquivos 600. Aqui, pela imagem do backup da versão nova (as funções do S3 dela).
  # As pastas nascem 700 (o $T é 755): a do dia é do usuário da imagem do backup (postgres, uid 70) só enquanto ele
  # baixa, e ninguém mais entra nela (nada de pasta aberta para todos, onde outro usuário plantaria um link ou um
  # dump que o migrar-banco restauraria como superusuário).
  resgate=$P/resgate
  install -d -m 700 -o root -g root "$resgate"
  install -d -m 700 -o 70 -g 70 "$resgate/$dia"
  # shellcheck disable=SC2016 # expande dentro do container.
  docker run --rm --network genesis-interna --env-file "$P/segredos/genesis-google.env" -v "$resgate/$dia:/saida" \
    -e DIA="$dia" --entrypoint bash "$GUARDA:backup" -c '
      source /usr/local/bin/genesis-backup && preparar_bucket || exit 1
      for k in $(listar_chaves "backups/$DIA/"); do baixar "$k" "/saida/${k##*/}" || exit 1; done' ||
    falha "o resgate da pasta do dia $dia do \"Google\""
  chown -R root:root "$resgate"
  chmod 700 "$resgate" "$resgate/$dia"
  # find -type f, não um glob: o chmod seguiria um link simbólico até o arquivo de destino.
  find "$resgate/$dia" -maxdepth 1 -type f -exec chmod 600 {} +
  [ -f "$resgate/$dia/manifesto.json" ] && [ -f "$resgate/$dia/genesis_control.dump" ] &&
    [ -f "$resgate/$dia/genesis_emp_$codigo1.dump" ] || falha "a pasta do resgate sem o manifesto ou os dumps: $(ls "$resgate/$dia")"
  # O Cloud SQL suspenso: o servidor de antes fica fora do ar (a migração não pode depender dele).
  docker stop genesis-cloudsql-proxy >/dev/null
  confere "backup do dia $dia (3 bancos) no \"Google\" pelo backup antigo; a pasta do dia em $resgate/$dia (root, 700/600); o Cloud SQL fora do ar"

  passo "A versão nova chega à VPS: instalar.sh avisa a migração pendente"
  for img in api web backup; do docker tag "$GUARDA:$img" "genesis-$img:$VERSAO_A"; done
  copiar_release "$P/releases/$VERSAO_A"
  local hash_google
  hash_google=$(sha256sum "$P/segredos/genesis-google.env")
  saida=$(REDE_PROXY=$REDE bash "$P/releases/$VERSAO_A/instalar.sh")
  grep -q 'migração do banco pendente' <<<"$saida" || falha "o instalar.sh da versão nova deveria avisar a migração pendente: $saida"
  [ ! -e "$P/segredos/genesis-servicos.env" ] || falha "o instalar.sh gerou o genesis-servicos.env numa VPS do Cloud SQL"
  [ "$(sha256sum "$P/segredos/genesis-google.env")" = "$hash_google" ] || falha "o instalar.sh mudou o genesis-google.env"
  [ -s "$P/segredos/genesis-postgres.env" ] && [ -s "$P/segredos/genesis-armazenamento.env" ] || falha "faltam os segredos do banco e dos arquivos"
  for v in "${VOLUMES_DADOS[@]}"; do docker volume inspect "$v" >/dev/null || falha "o instalar.sh não criou o volume $v"; done
  confere "instalar.sh: volumes e segredos do banco e dos arquivos criados, migração pendente avisada, sem genesis-servicos.env, genesis-google.env intacto"

  usar_vps "$P" "$OVERRIDE_NOVA"
  passo "Trava: sem migrar, o implantar da versão nova recusa (\"migração do banco pendente\") sem mudar nada"
  local r estado_api
  estado_api=$(docker inspect -f '{{.Config.Image}} {{.State.Status}}' genesis-api)
  for banco_novo in '' 1; do
    r=0
    saida=$(GENESIS_BANCO_NOVO=$banco_novo impl $VERSAO_A implantar $VERSAO_A 2>&1) || r=$?
    [ "$r" != 0 ] && grep -q 'migração do banco pendente' <<<"$saida" ||
      falha "o implantar (GENESIS_BANCO_NOVO='$banco_novo') antes da migração deveria recusar (saiu $r): $(tail -n 5 <<<"$saida")"
  done
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_CLOUDSQL" ] && [ ! -e "$P/segredos/genesis-servicos.env" ] &&
    ! docker inspect genesis-postgres >/dev/null 2>&1 &&
    [ "$(docker inspect -f '{{.Config.Image}} {{.State.Status}}' genesis-api)" = "$estado_api" ] ||
    falha "a recusa mudou a VPS (versão, genesis-servicos.env, genesis-postgres ou a API)"
  confere "recusa, também com GENESIS_BANCO_NOVO=1: a versão continua $VERSAO_CLOUDSQL, sem genesis-servicos.env, sem genesis-postgres, a API como estava"

  passo "migrar-banco (1ª execução): para no passo 5 com os bancos restaurados"
  r=0
  impl $VERSAO_A migrar-banco "$resgate" >"$P/migrar-1.log" 2>&1 || r=$?
  [ "$r" = 1 ] && grep -q 'servidor(es) ativo(s) fora do genesis-postgres: outro-teste' "$P/migrar-1.log" ||
    falha "a 1ª execução deveria parar no passo 5 (saiu $r): $(tail -n 15 "$P/migrar-1.log")"
  grep -q "usando a do dia $dia" "$P/migrar-1.log" || falha "a pasta-mãe do resgate não escolheu o dia $dia"
  head -n 1 "$P/segredos/genesis-servicos.env" | grep -q '^# genesis-servicos.env gerado pelo implantar.sh migrar-banco' ||
    falha "o genesis-servicos.env sem a marca da migração"
  [ "$(stat -c %a:%U "$P/segredos/genesis-servicos.env")" = 600:root ] || falha "genesis-servicos.env sem 600 root"
  grep -qxF "DATABASE_URL=postgres://genesis:$SENHA_GENESIS_URL@genesis-postgres:5432/genesis_control" "$P/segredos/genesis-servicos.env" ||
    falha "o DATABASE_URL do genesis-servicos.env não é o do genesis-google.env com o host trocado (valor não exibido)"
  for b in genesis_control "genesis_emp_$codigo1" "genesis_emp_$codigo2"; do
    retrato genesis-postgres "$b" >"$P/depois-$b"
    diff -u "$P/antes-$b" "$P/depois-$b" || falha "$b restaurado no genesis-postgres difere do que estava no Cloud SQL"
  done
  r=0
  saida=$(impl $VERSAO_A implantar $VERSAO_A 2>&1) || r=$?
  [ "$r" != 0 ] && grep -q 'migração do banco pela metade' <<<"$saida" ||
    falha "o implantar com a migração pela metade deveria recusar (saiu $r): $(tail -n 5 <<<"$saida")"
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_CLOUDSQL" ] || falha "a recusa da migração pela metade mudou a versão"
  confere "pasta-mãe → dia $dia; genesis-servicos.env marcado (a senha de antes, o host novo; 600); os 3 bancos no genesis-postgres com as contagens e a colação do Cloud SQL; parada no passo 5 (outro servidor); o implantar recusa (\"pela metade\")"

  passo "migrar-banco (2ª execução, a retomada) depois de corrigir o servidor, como o README manda"
  echo "update servidores_banco set host = 'genesis-postgres', porta = 5432 where nome = 'outro-teste' and excluido_em is null" |
    docker exec -i genesis-postgres psql -X -q -U postgres -d genesis_control
  impl $VERSAO_A migrar-banco "$resgate" >"$P/migrar-2.log" 2>&1 ||
    falha "a retomada do migrar-banco falhou: $(tail -n 25 "$P/migrar-2.log")"
  grep -q 'restaurados agora: nenhum; já estavam de uma execução anterior: genesis_control' "$P/migrar-2.log" ||
    falha "a retomada deveria pular os 3 bancos: $(grep -A3 'Bancos no genesis-postgres' "$P/migrar-2.log")"
  grep -q 'servidores_banco: 0 linha(s)' "$P/migrar-2.log" || falha "a retomada deveria achar 0 linhas do host antigo"
  grep -qE 'cópia concluída: [1-9][0-9]* copiado' "$P/migrar-2.log" || falha "a cópia do \"Google\" sem objetos copiados: $(grep 'cópia' "$P/migrar-2.log")"
  grep -q 'primeiro backup local feito' "$P/migrar-2.log" || falha "sem o primeiro backup local"
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_A" ] && [ "$(cat "$P/versoes/anterior")" = "$VERSAO_CLOUDSQL" ] &&
    [ -s "$P/versoes/migracao-banco" ] || falha "registro da migração e das versões"
  head -n 1 "$P/segredos/genesis-servicos.env" | grep -q '^# genesis-servicos.env da migração do Cloud SQL (implantar.sh migrar-banco), concluída em' ||
    falha "a marca do genesis-servicos.env não virou a da migração concluída"
  [ ! -e "$P/.migrar-banco" ] || falha "a pasta de preparo das cópias ficou"
  [ "$(stat -c %a:%U "$resgate/$dia")" = 700:root ] || falha "a migração mexeu na pasta do resgate"
  for c in genesis-cloudsql-proxy genesis-google-teste; do
    ! docker inspect "$c" >/dev/null 2>&1 || falha "o $c (órfão da versão do Cloud SQL) ficou"
  done
  confere "retomada: os 3 bancos pulados, 0 linhas do host antigo, os arquivos do \"Google\" copiados, a versão $VERSAO_A implantada, a migração registrada (marca trocada), o preparo apagado, o resgate intacto, os órfãos (proxy e \"Google\") fora"

  passo "Conferência: a API no ar com o banco restaurado"
  esperar_api
  [ "$(pg_em genesis-postgres genesis_control -c "select string_agg(distinct host, ',') from servidores_banco where excluido_em is null")" = genesis-postgres ] ||
    falha "servidores_banco não aponta só para o genesis-postgres"
  resposta=$(login "$codigo1" "$senha1_nova")
  jq -e --arg n "$nome1" '.empresa.nome == $n and .usuario.senhaProvisoria == false' <<<"$resposta" >/dev/null ||
    falha "login na empresa $codigo1 depois da migração: $(head -c 300 <<<"$resposta")"
  token=$(token_de "$resposta")
  resposta=$(login "$codigo2" "$senha2")
  jq -e --arg n "$nome2" '.empresa.nome == $n and .usuario.senhaProvisoria == true' <<<"$resposta" >/dev/null ||
    falha "login na empresa $codigo2 depois da migração: $(head -c 300 <<<"$resposta")"
  resposta=$(api_get "$token" '/api/pessoas?nome=Cliente%20Teste%20Stack')
  jq -e '.total == 2' <<<"$resposta" >/dev/null || falha "a lista de clientes da empresa $codigo1: $(head -c 300 <<<"$resposta")"
  confere "servidores_banco só no genesis-postgres; login nas duas empresas (a empresa certa, a senha trocada no tempo do Cloud SQL vale); a lista de clientes importados antes da migração"
  conferir_download "$token" "$tarefa" genesis-postgres "genesis_emp_$codigo1"
  confere "o relatório da importação feita no tempo do Cloud SQL, copiado do \"Google\", baixado pelo link assinado com o domínio do ERP (Traefik → nginx → RustFS), com o sha256 da API; as recusas da rota"
  local bkp_saida
  bkp_saida=$(impl $VERSAO_A backup listar)
  grep -q "^$dia  ok  3 banco(s)" <<<"$bkp_saida" || falha "o backup novo sem o dia $dia com 3 bancos: $bkp_saida"
  bkp_saida=$(impl $VERSAO_A backup estado)
  grep -q '^último backup: ok' <<<"$bkp_saida" || falha "backup estado: $bkp_saida"
  grep -q '^ARMAZENAMENTO_ENDPOINT=http://genesis-armazenamento:9000$' "$P/segredos/genesis-servicos.env" ||
    falha "o backup não aponta para o RustFS da VPS"
  confere "backup novo (3 bancos) no RustFS da VPS (genesis-armazenamento)"
  # O genesis-servicos.env do migrar-banco: a chave própria da API, criada no RustFS pelo garantir-bucket do passo 3.
  conferir_chave_api "$dia"
  testar_monitoramento "$VERSAO_A"

  passo "Depois da migração: voltar para a versão do Cloud SQL e migrar de novo recusam"
  r=0
  saida=$(impl $VERSAO_A voltar 2>&1) || r=$?
  [ "$r" != 0 ] && grep -q "a versão $VERSAO_CLOUDSQL ainda usa o Cloud SQL" <<<"$saida" ||
    falha "o voltar para a versão do Cloud SQL deveria recusar (saiu $r): $(tail -n 5 <<<"$saida")"
  [ "$(cat "$P/versoes/atual")" = "$VERSAO_A" ] || falha "a recusa do voltar mudou a versão"
  esperar_api
  r=0
  saida=$(impl $VERSAO_A migrar-banco "$resgate" 2>&1) || r=$?
  [ "$r" != 0 ] && grep -q 'já foi concluída' <<<"$saida" || falha "o migrar-banco depois de concluído deveria recusar (saiu $r)"
  confere "voltar recusado (\"ainda usa o Cloud SQL\"), a API no ar; migrar-banco de novo recusado (\"já foi concluída\")"
  conferir_memoria_dados
  confere "banco e arquivos dentro dos limites de produção depois da migração"
}

parte nova && testar_instalacao_nova
if parte migracao; then
  if parte nova; then
    passo "Entre as duas VPS simuladas: tudo da instalação nova fora"
    derrubar
  fi
  testar_migracao
fi

printf '\n\033[1;32mStack de produção OK localmente (%s).\033[0m\n' "$PARTES"
