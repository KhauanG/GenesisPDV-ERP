#!/usr/bin/env bash
# As cargas do F3-B66 no limite da produção (D161, D165; README da API › decisão 301): sobe um container postgres:18
# com a memória e os parâmetros do genesis-postgres (infra/producao/docker-compose.yml) numa porta livre só do
# 127.0.0.1, roda as cargas com o DATABASE_URL dele e remove o container no fim, mesmo com falha ou Ctrl+C.
#
# Uso (da raiz do repositório): infra/homologacao/carga-no-limite.sh [pull|push|push-candidatos|todas] [-- opções]
#   pull             pnpm --filter api carga:pull-catalogo
#   push             pnpm --filter api carga:push-offline
#   push-candidatos  a mesma, com os índices candidatos do pull criados antes (o custo deles na gravação)
#   todas            as três, nessa ordem (o padrão)
# As opções depois de "--" vão para cada carga. Os resultados ficam em .verificacao-local/carga-<nome>.json.
# Variáveis: CARGA_IMAGEM_PG (padrão postgres:18-alpine; a produção usa postgres:18.7-alpine3.25).
set -euo pipefail

RAIZ=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)
IMAGEM=${CARGA_IMAGEM_PG:-postgres:18-alpine}
NOME="genesis-carga-pg18-$$"
QUAIS=${1:-todas}
[[ $# -gt 0 ]] && shift
[[ ${1:-} == -- ]] && shift
OPCOES=("$@")

remover() { docker rm -f "$NOME" >/dev/null 2>&1 || true; }
trap remover EXIT
trap 'exit 130' INT TERM

# A memória e os parâmetros do genesis-postgres (sem latência injetada: a API e o banco na mesma máquina).
docker run -d --rm --name "$NOME" --memory=512m --memory-swap=512m --shm-size=128m \
  -e POSTGRES_USER=genesis -e POSTGRES_PASSWORD=genesis_dev -e POSTGRES_DB=genesis_control \
  -p 127.0.0.1::5432 "$IMAGEM" \
  -c max_connections=100 -c shared_buffers=128MB -c effective_cache_size=256MB \
  -c work_mem=4MB -c maintenance_work_mem=64MB >/dev/null

for _ in $(seq 1 60); do
  docker exec "$NOME" pg_isready -h 127.0.0.1 -U genesis >/dev/null 2>&1 && break
  sleep 1
done
docker exec "$NOME" pg_isready -h 127.0.0.1 -U genesis >/dev/null
# Pela rede do Docker, como a API fala com o banco na VPS; a porta publicada passa pelo docker-proxy, que soma
# ~0,05 ms a cada consulta (~50 por venda). Sem rota até a rede do Docker (Docker Desktop), fica a porta.
IP=$(docker inspect "$NOME" -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}')
if [ -n "$IP" ] && timeout 2 bash -c "exec 3<>/dev/tcp/$IP/5432" 2>/dev/null; then
  export DATABASE_URL="postgres://genesis:genesis_dev@${IP}:5432/genesis_control"
else
  PORTA=$(docker port "$NOME" 5432/tcp | head -n1 | sed 's/.*://')
  export DATABASE_URL="postgres://genesis:genesis_dev@127.0.0.1:${PORTA}/genesis_control"
fi
mkdir -p "$RAIZ/.verificacao-local"

rodar() {
  local nome=$1 script=$2
  shift 2
  echo "== carga $nome (PostgreSQL $(docker exec "$NOME" postgres --version | awk '{print $3}'), 512 MB)"
  (cd "$RAIZ" && pnpm --silent --filter api "$script" "$@" "--saida=$RAIZ/.verificacao-local/carga-$nome.json")
}

case $QUAIS in
  pull) rodar pull carga:pull-catalogo "${OPCOES[@]}" ;;
  push) rodar push carga:push-offline "${OPCOES[@]}" ;;
  push-candidatos) rodar push-candidatos carga:push-offline --com-candidatos "${OPCOES[@]}" ;;
  todas)
    rodar pull carga:pull-catalogo "${OPCOES[@]}"
    rodar push carga:push-offline "${OPCOES[@]}"
    rodar push-candidatos carga:push-offline --com-candidatos "${OPCOES[@]}"
    ;;
  *)
    echo "uso: $0 [pull|push|push-candidatos|todas] [-- opções]" >&2
    exit 2
    ;;
esac
