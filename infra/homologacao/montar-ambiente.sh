#!/usr/bin/env bash
# Monta (ou atualiza) a homologação no servidor da Oracle (D106 = A, opcional pela D267; F3-B66; README desta pasta):
# a API, o ERP e o PostgreSQL 18 no limite do genesis-postgres da produção, com TLS pelo Caddy nos dois nomes dados e
# dados inventados (uma empresa de teste, CNPJ de teste). O banco não publica porta; os segredos são gerados aqui, no
# servidor (homolog.env e homolog-postgres.env, 600), e nunca são os da produção nem passam pelo chat.
#
# Uso (o dono cola no terminal do servidor, com sudo):
#   sudo bash montar-ambiente.sh <nome do ERP> <nome da API> [branch]
#   ex.: sudo bash montar-ambiente.sh homolog-erp.<domínio> homolog-api.<domínio> claude/fase3-pr30
# Pede o Docker com o compose e o git; os dois nomes já apontando (DNS) para o IP público do servidor e as portas 80
# e 443 abertas (o Let's Encrypt confere por elas). Variável: GENESIS_HOMOLOG_DIR (padrão /opt/genesis-homolog).
set -euo pipefail

ERP_DOMINIO=${1:?informe o nome do ERP (ex.: homolog-erp.<domínio>)}
API_DOMINIO=${2:?informe o nome da API (ex.: homolog-api.<domínio>)}
BRANCH=${3:-main}
DIR=${GENESIS_HOMOLOG_DIR:-/opt/genesis-homolog}
REPO=https://github.com/KhauanG/GenesisPDV-ERP.git

for programa in docker git openssl; do
  command -v "$programa" >/dev/null || { echo "falta o $programa (ex.: apt-get install -y docker.io docker-compose-v2 git)" >&2; exit 1; }
done
docker compose version >/dev/null 2>&1 || { echo "falta o docker compose (apt-get install -y docker-compose-v2)" >&2; exit 1; }

# O código: o branch pedido, do zero ou atualizando o que já está aqui.
if [[ -d $DIR/.git ]]; then
  git -C "$DIR" fetch --depth 1 origin "$BRANCH"
  git -C "$DIR" checkout -q -B homologacao FETCH_HEAD
else
  git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$DIR"
fi
cd "$DIR/infra/homologacao"

# Os segredos, gerados uma vez (umask 077: só o root lê). Trocar = apagar os dois arquivos e o volume do banco.
umask 077
if [[ ! -f homolog.env ]]; then
  senha=$(openssl rand -hex 24)
  printf 'POSTGRES_PASSWORD=%s\n' "$senha" >homolog-postgres.env
  {
    printf 'DATABASE_URL=postgres://genesis:%s@postgres:5432/genesis_control\n' "$senha"
    printf 'JWT_SEGREDO=%s\n' "$(openssl rand -hex 32)"
    printf 'JWT_SEGREDO_PLATAFORMA=%s\n' "$(openssl rand -hex 32)"
    printf 'CHAVE_MESTRA=%s\n' "$(openssl rand -base64 32)"
  } >homolog.env
fi
umask 022
export ERP_DOMINIO API_DOMINIO

# As imagens do branch, construídas aqui (o servidor é ARM; as da produção não vêm para cá).
versao=$(git -C "$DIR" rev-parse --short HEAD)
docker build -q --build-arg "VERSAO=$versao" -f "$DIR/apps/api/Dockerfile" -t genesis-api:homolog "$DIR" >/dev/null
docker build -q --build-arg "VERSAO=$versao" -f "$DIR/apps/erp-web/Dockerfile" -t genesis-web:homolog "$DIR" >/dev/null

docker compose up -d --wait postgres
docker compose run --rm -T api node dist/cli/migrar-controle.js >/dev/null
docker compose run --rm -T api node dist/cli/migrar-empresas.js >/dev/null
# A empresa de teste (dados inventados), só na primeira vez: a senha provisória sai só aqui, no terminal do servidor.
if ! docker compose exec -T postgres psql -U genesis -d genesis_control -Atc "select 1 from empresas limit 1" | grep -q 1; then
  docker compose run --rm -T api node dist/cli/empresa-criar.js --razao-social "EMPRESA DE HOMOLOGACAO LTDA" \
    --nome-fantasia "Homologação" --cnpj 11222333000181
fi
docker compose up -d --wait api web caddy
echo "Homologação no ar: https://$ERP_DOMINIO (ERP) e https://$API_DOMINIO (API), commit $versao."
