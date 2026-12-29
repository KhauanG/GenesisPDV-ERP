#!/usr/bin/env bash
# Testes de unidade dos logs guardados do implantar.sh (`guardar_logs_api`, `limpar_logs`, `implantar.sh logs`;
# README de infra/producao › A API reiniciou sozinha), sem Docker: um `docker` dublê no PATH responde ao `inspect`, ao
# `logs` (com --since, --until e --tail sobre um log simulado) e ao `compose` do genesis-api. Cobre o que o teste
# local (testar-local.sh, com a stack de verdade) não alcança: a queda horas antes da troca (mais de 5.000 linhas
# depois dela: o trecho em volta do último reinício guarda a linha fatal), o stderr do container no arquivo (é onde
# sai o "JavaScript heap out of memory"), a retenção (20 arquivos, nada com mais de 30 dias), a falha do `docker logs`
# só avisando, a versão fora do padrão, o `logs` sem a trava e as quatro chamadas (implantar, voltar, a volta
# automática da implantação que não ficou saudável e o token-monitor), cada uma com o motivo no cabeçalho. E a saída
# do `implantar`, que vai para o log público do Actions (D60): sem log da API, lista de containers nem memória, com as
# instruções apontando o script da release nova (o link $PASTA/implantar.sh ainda é o da anterior, ou nem existe).
# E as travas do banco na VPS (banco-na-vps BV-B2; README › Banco e arquivos na VPS): a ordem do passo 1/4 (banco e
# arquivos no ar, a role `genesis` com a senha do DATABASE_URL decodificada e escapada, o bucket, o genesis_control),
# a troca da chave raiz do RustFS pela chave própria da API num genesis-servicos.env de antes do BV-B8, a recusa sem o
# genesis-servicos.env (a migração pendente), a do banco vazio (no `implantar` e no `tarefa`) e o
# GENESIS_BANCO_NOVO=1, a recusa da versão do tempo do Cloud SQL (no `implantar` e no `voltar`) e a falta de volta
# automática para ela.
# E a cópia fora da VPS (banco-na-vps BV-B5; README › Cópia fora da VPS): os comandos sem a trava, a recusa sem a
# configuração, e o `copia-externa configurar` num terminal de mentira (python3), que não grava nada quando a chave
# colada de volta não é a que apareceu ou o teste no Backblaze falha, nunca deixa a chave de abrir as cópias num
# arquivo nem na linha de comando, e recria só o genesis-backup.
#
#   bash infra/producao/teste/testar-implantar-logs.sh
# Precisa de bash, coreutils, findutils e python3 (o CI roda no ubuntu-latest).
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
IMPLANTAR=$AQUI/../implantar.sh
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-implantar-logs.XXXXXX")
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/pasta" "$T/docker"
export GENESIS_PASTA=$T/pasta
export DUBLE=$T/docker
LOGS=$T/pasta/logs

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# --- Dublê do docker ----------------------------------------------------------------------------------------------
# $DUBLE/existe: o container genesis-api existe; $DUBLE/imagem, $DUBLE/iniciado e $DUBLE/reinicios: o .Config.Image,
# o .State.StartedAt e o .RestartCount dele; $DUBLE/log: o log, uma linha por linha do container ("<1|2> <data>
# <texto>", 1 = stdout, 2 = stderr); $DUBLE/logs-falha: o `logs` sai com erro; $DUBLE/up-falha-<versão>: o
# `compose up` da versão não fica saudável; $DUBLE/banco-falha: o `compose up` do banco e dos arquivos (o passo 1/4)
# não fica saudável; $DUBLE/sem-controle: o genesis_control não existe no genesis-postgres; $DUBLE/role-existe: a role
# do DATABASE_URL já existe ('existe true'); $DUBLE/role-resposta: o que o psql responde no lugar ('existe false' ou
# algo inesperado); $DUBLE/sem-volume: os volumes externos não existem; $DUBLE/chave-no-bucket: o nome da chave da API
# do genesis-servicos.env no momento de cada `garantir-bucket` (uma linha por chamada); $DUBLE/chamadas: os argumentos de
# cada chamada; $DUBLE/sql: o SQL que chega ao psql do genesis-postgres pela entrada padrão. O `compose up` com o genesis-api recria o container na
# versão dele (log novo, sem reinícios), como o de verdade. O `compose logs`, o `compose ps` e o `stats` imprimem como
# os de verdade, para a conferência da saída do `implantar` pegar quem volte a chamá-los.
cat >"$T/bin/docker" <<'DUBLE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$DUBLE/chamadas"
case "$1" in
  inspect)
    [ -e "$DUBLE/existe" ] || exit 1
    [ "${2:-}" = -f ] || { echo '[{}]'; exit 0; }
    s=$3
    s=${s//'{{.Config.Image}}'/"$(cat "$DUBLE/imagem")"}
    s=${s//'{{.State.StartedAt}}'/"$(cat "$DUBLE/iniciado")"}
    s=${s//'{{.RestartCount}}'/"$(cat "$DUBLE/reinicios")"}
    s=${s//'{{.State.Running}}'/"$([ -e "$DUBLE/parado" ] && echo false || echo true)"}
    echo "$s"
    ;;
  logs)
    [ -e "$DUBLE/logs-falha" ] && { echo 'Error response from daemon: dead or marked for removal' >&2; exit 1; }
    shift
    desde='' ate='' cauda=''
    while [ $# -gt 0 ]; do
      case "$1" in
        --since) desde=$2; shift 2 ;;
        --until) ate=$2; shift 2 ;;
        --tail) cauda=$2; shift 2 ;;
        *) shift ;;
      esac
    done
    # --since/--until pela data até o segundo (AAAA-MM-DDTHH:MM:SS); --tail: as últimas do que sobrou.
    awk -v desde="${desde:0:19}" -v ate="${ate:0:19}" -v cauda="$cauda" '
      { t = substr($2, 1, 19) }
      (desde == "" || t >= desde) && (ate == "" || t <= ate) { n++; fd[n] = $1; l[n] = substr($0, 3) }
      END {
        i = (cauda == "" || n <= cauda + 0) ? 1 : n - cauda + 1
        for (; i <= n; i++) {
          if (fd[i] == 2) { print l[i] > "/dev/stderr"; fflush("/dev/stderr") } else { print l[i]; fflush() }
        }
      }' "$DUBLE/log"
    ;;
  stats) echo 'genesis-api  412MiB / 1GiB  3.10%' ;;
  image) exit 0 ;;
  # As ferramentas da cópia fora da VPS: o par da chave, a prova dela e o teste no bucket de fora.
  run)
    case " $* " in
      *' --entrypoint age-keygen '*) printf '# public key: age1%058d\nAGE-SECRET-KEY-1DUBLE\n' 0 | tr 0 q ;;
      *' conferir-chave '*) [ "$(cat)" = AGE-SECRET-KEY-1DUBLE ] ;;
      *' copia-externa testar '*) [ ! -e "$DUBLE/copia-falha" ] ;;
      *' copia-externa baixar '*)
        # A cópia do mês traz o dia 05.
        pasta=$(sed 's|.* -v \([^ ]*\):/saida .*|\1|' <<<"$*") dia=$(sed 's|.* baixar \([^ ]*\) .*|\1|' <<<"$*")
        [ "${#dia}" = 10 ] || dia+=-05
        mkdir -p "$pasta/$dia" && echo '{}' >"$pasta/$dia/manifesto.json"
        ;;
    esac
    ;;
  volume) [ ! -e "$DUBLE/sem-volume" ] ;;
  exec)
    case " $* " in *' genesis-postgres psql '*) ;; *) exit 0 ;; esac
    sql=$(cat)
    printf '%s\n' "$sql" >>"$DUBLE/sql"
    case "$sql" in
      *pg_database*) [ -e "$DUBLE/sem-controle" ] && echo 0 || echo 1 ;;
      *pg_roles*)
        if [ -e "$DUBLE/role-resposta" ]; then
          cat "$DUBLE/role-resposta"
        elif [ -e "$DUBLE/role-existe" ]; then
          echo 'existe true'
        else
          echo criada
        fi
        ;;
    esac
    ;;
  compose)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        --project-directory | -f) shift 2 ;;
        *) break ;;
      esac
    done
    # O nome da chave da API no genesis-servicos.env no momento do garantir-bucket (a troca da chave raiz vem antes
    # dele; só o nome, nunca o segredo).
    case " $* " in
      *' genesis-backup garantir-bucket ')
        sed -n 's/^ARMAZENAMENTO_CHAVE_ACESSO=//p' "$GENESIS_PASTA/segredos/genesis-servicos.env" >>"$DUBLE/chave-no-bucket"
        ;;
    esac
    case "$1" in
      logs) cut -c3- "$DUBLE/log"; exit 0 ;;
      ps) echo "genesis-api  $(cat "$DUBLE/imagem" 2>/dev/null)  Up 2 hours (healthy)"; exit 0 ;;
      up) ;;
      *) exit 0 ;;
    esac
    # O passo 1/4 sobe só o banco e os arquivos; o `subir` sobe tudo (o banco junto).
    case " $* " in *' genesis-api '*) ;; *' genesis-postgres '*) [ ! -e "$DUBLE/banco-falha" ]; exit ;; *) exit 0 ;; esac
    touch "$DUBLE/existe"
    echo "genesis-api:$GENESIS_VERSAO" >"$DUBLE/imagem"
    date -u +%Y-%m-%dT%H:%M:%S.000000000Z >"$DUBLE/iniciado"
    echo 0 >"$DUBLE/reinicios"
    echo "1 $(cat "$DUBLE/iniciado") {\"level\":30,\"context\":\"Processo\",\"msg\":\"API no ar\",\"versao\":\"$GENESIS_VERSAO\"}" >"$DUBLE/log"
    [ ! -e "$DUBLE/up-falha-$GENESIS_VERSAO" ]
    ;;
  *) exit 1 ;;
esac
DUBLE
chmod +x "$T/bin/docker"
export PATH=$T/bin:$PATH

implantar() { bash "$IMPLANTAR" "$@"; }
# A saída de uma implantação ($1: a descrição; $2: a saída) e as chamadas ao docker desde o último `: >chamadas` não
# podem levar ao log público do Actions o log da API, a lista de containers ou o uso de memória.
saida_sem_vazamento() {
  ! grep -q -e '"versao":' -e 'API no ar' -e 'heap out of memory' -e 'Up 2 hours' -e 'MiB' <<<"$2" ||
    falha "$1 pôs log da API, containers ou memória na saída: $2"
  ! grep -qE '^compose( .*)? (logs|ps)( |$)|^stats( |$)' "$DUBLE/chamadas" ||
    falha "$1 chamou compose logs/ps ou stats: $(grep -E '^compose( .*)? (logs|ps)( |$)|^stats( |$)' "$DUBLE/chamadas")"
}
guardados() { { find "$LOGS" -maxdepth 1 -name 'api-*.log' 2>/dev/null || true; } | sort; }
# Container no ar desde a volta da queda de 04/11 (18:05:43Z, um reinício pelo Docker), com o log curto de antes.
container_padrao() {
  touch "$DUBLE/existe"
  echo "genesis-api:$1" >"$DUBLE/imagem"
  echo 2026-11-04T18:05:43Z >"$DUBLE/iniciado"
  echo 1 >"$DUBLE/reinicios"
  cat >"$DUBLE/log" <<'LOG'
1 2026-11-04T18:05:40.000000000Z {"level":30,"msg":"Linha 900 de 1590"}
2 2026-11-04T18:05:42.000000000Z FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory
1 2026-11-04T18:05:44.000000000Z {"level":30,"context":"Processo","msg":"API no ar"}
LOG
}
# O único arquivo guardado de uma versão ($1), e o motivo do cabeçalho ($2).
guardado_de() {
  local f
  f=$(find "$LOGS" -maxdepth 1 -name "api-*-$1.log" 2>/dev/null || true)
  [ -n "$f" ] && [ "$(wc -l <<<"$f")" = 1 ] || falha "esperava um arquivo guardado de $1: $(guardados)"
  head -n 1 "$f" | grep -qF "antes de: $2" || falha "cabeçalho do log de $1 sem 'antes de: $2': $(head -n 1 "$f")"
}

# --- Sem container ------------------------------------------------------------------------------------------------
saida=$(implantar logs)
grep -q 'Container genesis-api: não existe' <<<"$saida" || falha "logs sem container: $saida"
grep -q '(nenhum ainda)' <<<"$saida" || falha "logs sem arquivos deveria dizer (nenhum ainda)"
[ ! -e "$T/pasta/.implantacao.lock" ] || falha "implantar.sh logs pegou a trava das implantações"
implantar logs guardar >/dev/null || falha "logs guardar sem container deveria passar"
[ -z "$(guardados)" ] || falha "logs guardar sem container gravou arquivo"
confere "sem o container: nada a guardar, e o logs não pega a trava"

# --- Guardar ------------------------------------------------------------------------------------------------------
container_padrao 3dc47b0d23bd
implantar logs guardar >/dev/null || falha "logs guardar"
f=$(guardados)
[ "$(wc -l <<<"$f")" = 1 ] || falha "esperava um arquivo guardado: $f"
[[ ${f##*/} =~ ^api-[0-9]{8}T[0-9]{6}Z-3dc47b0d23bd\.log$ ]] || falha "nome fora do padrão: ${f##*/}"
[ "$(stat -c %a "$f")" = 600 ] && [ "$(stat -c %a "$LOGS")" = 700 ] || falha "permissões: $(stat -c '%a %n' "$f" "$LOGS")"
head -n 1 "$f" | grep -q '^# genesis-api 3dc47b0d23bd (no ar desde 2026-11-04T18:05:43Z, reinícios=1); guardado em .* antes de: implantar.sh logs guardar$' ||
  falha "cabeçalho: $(head -n 1 "$f")"
grep -q 'JavaScript heap out of memory' "$f" || falha "o stderr do container não foi para o arquivo"
grep -q '"msg":"API no ar"' "$f" || falha "o stdout do container não foi para o arquivo"
grep -qx 'logs --timestamps --tail 5000 genesis-api' "$DUBLE/chamadas" || falha "docker logs sem --timestamps --tail 5000"
confere "logs guardar: stdout e stderr com data, cabeçalho com reinícios, 600 numa pasta 700"

saida=$(implantar logs)
grep -qxF "$(printf '  %6s  %s' "$(du -h "$f" | cut -f1)" "${f##*/}")" <<<"$saida" || falha "linha do arquivo fora do formato '  %6s  %s': $saida"
grep -q 'Container genesis-api: genesis-api:3dc47b0d23bd, no ar desde 2026-11-04T18:05:43Z, reinícios=1' <<<"$saida" ||
  falha "logs sem o estado do container: $saida"
grep -q "${f##*/}" <<<"$saida" || falha "logs não lista o arquivo guardado"
confere "implantar.sh logs: o container (reinícios) e os arquivos"

# --- A queda horas antes da troca (04/11: a queda às 18:05Z, a implantação no dia seguinte) -------------------------
rm -rf "$LOGS"
: >"$DUBLE/chamadas"
echo 2026-11-04T18:05:43.512345678Z >"$DUBLE/iniciado"
{
  echo '1 2026-11-04T17:20:00.000000000Z {"level":30,"msg":"fora do trecho"}'
  echo '1 2026-11-04T17:50:12.000000000Z {"level":40,"context":"Processo","msg":"heap do Node acima de 85 % do limite"}'
  echo '1 2026-11-04T18:05:40.000000000Z {"level":30,"msg":"Linha 900 de 1590"}'
  echo '2 2026-11-04T18:05:42.000000000Z FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory'
  echo '1 2026-11-04T18:05:44.000000000Z {"level":30,"context":"Processo","msg":"API no ar"}'
  # 6.000 linhas do healthcheck depois da volta (a cada 15 s: 25 h), mais que as 5.000 do fim do log.
  awk 'BEGIN {
    for (i = 1; i <= 6000; i++) {
      s = 18 * 3600 + 6 * 60 + 15 * i
      printf "1 2026-11-%02dT%02d:%02d:%02d.000000000Z {\"level\":30,\"req\":{\"url\":\"/saude\"},\"msg\":\"request completed\",\"n\":%d}\n",
        4 + int(s / 86400), int(s % 86400 / 3600), int(s % 3600 / 60), s % 60, i
    }
  }'
} >"$DUBLE/log"
implantar logs guardar >/dev/null || falha "logs guardar depois da queda"
f=$(guardados)
grep -qx 'logs --timestamps --since 2026-11-04T17:35:43Z --until 2026-11-04T18:07:43Z genesis-api' "$DUBLE/chamadas" ||
  falha "o trecho em volta do reinício deveria ir de 30 min antes a 2 min depois do StartedAt: $(grep '^logs' "$DUBLE/chamadas")"
grep -q 'FATAL ERROR: .*JavaScript heap out of memory' "$f" || falha "a linha fatal da queda não chegou ao arquivo"
grep -q 'heap do Node acima de 85 %' "$f" || falha "o aviso do heap de antes da queda não chegou ao arquivo"
grep -q '"msg":"API no ar"' "$f" || falha "o 'API no ar' da volta não chegou ao arquivo"
! grep -q 'fora do trecho' "$f" || falha "linha de antes do trecho (17:20) no arquivo"
grep -q '^# --- em volta do último reinício pelo Docker: de 2026-11-04T17:35:43Z a 2026-11-04T18:07:43Z' "$f" ||
  falha "sem o título do trecho do reinício"
[ "$(sed '1,/^# --- as últimas 5000 linhas ---$/d' "$f" | wc -l)" = 5000 ] || falha "o fim do log deveria ter 5000 linhas"
tail -n 1 "$f" | grep -q '"n":6000}' || falha "a última linha do log não está no arquivo"
! grep -q '"n":1000}' "$f" && grep -q '"n":1001}' "$f" || falha "o fim do log deveria começar na linha 1001 do healthcheck"
grep -n -E '"level":(50|60)|heap out of memory|FATAL ERROR|sinal SIG' "$f" | grep -q 'FATAL ERROR' ||
  falha "o grep do roteiro (implantar.sh logs) não acha a queda"
# Sem reinício pelo Docker (ou com o StartedAt fora do formato): só o fim do log.
for estado in '0 2026-11-04T18:05:43Z' '2 lixo'; do
  rm -rf "$LOGS"
  : >"$DUBLE/chamadas"
  echo "${estado%% *}" >"$DUBLE/reinicios"
  echo "${estado#* }" >"$DUBLE/iniciado"
  implantar logs guardar >/dev/null
  ! grep -q -- '--since' "$DUBLE/chamadas" && ! grep -q '^# --- ' "$(guardados)" ||
    falha "com '$estado' (reinícios, StartedAt) não deveria guardar o trecho do reinício"
done
head -n 1 "$(guardados)" | grep -q '(no ar desde ?, reinícios=2)' || falha "StartedAt fora do formato: $(head -n 1 "$(guardados)")"
container_padrao 3dc47b0d23bd
confere "queda horas antes da troca (6.000 linhas depois): o trecho de 30 min antes a 2 min depois do reinício guarda o aviso do heap, a linha fatal e a volta; sem reinício, só o fim"

# --- Versão fora do padrão e falha do docker logs -------------------------------------------------------------------
rm -rf "$LOGS"
echo 'sha256:0123abc; rm -rf /' >"$DUBLE/imagem"
implantar logs guardar >/dev/null
[[ $(guardados) =~ -desconhecida\.log$ ]] || falha "imagem fora do padrão deveria virar 'desconhecida': $(guardados)"
rm -rf "$LOGS"
echo genesis-api:abc >"$DUBLE/imagem"
touch "$DUBLE/logs-falha"
saida=$(implantar logs guardar 2>&1) || falha "falha do docker logs deveria só avisar"
grep -q 'ATENÇÃO: não foi possível guardar o log da API' <<<"$saida" || falha "falha do docker logs sem o aviso: $saida"
rm -f "$DUBLE/logs-falha"
confere "versão fora do padrão vira 'desconhecida'; falha do docker logs só avisa"

# --- Retenção -----------------------------------------------------------------------------------------------------
rm -rf "$LOGS"
mkdir -p "$LOGS"
for i in $(seq -w 1 24); do touch "$LOGS/api-202610${i}T120000Z-v$i.log"; done
# Dois com mais de 30 dias (pela data do arquivo), um deles entre os de nome mais recente.
touch -d '40 days ago' "$LOGS/api-20261001T120000Z-v01.log" "$LOGS/api-20261024T120000Z-v24.log"
implantar logs guardar >/dev/null
lista=$(guardados)
[ "$(wc -l <<<"$lista")" = 20 ] || falha "retenção deveria deixar 20 arquivos: $(wc -l <<<"$lista")"
! grep -q -e 'v01\.log' -e 'v24\.log' <<<"$lista" || falha "os com mais de 30 dias ficaram"
grep -q 'abc\.log$' <<<"$lista" || falha "o recém-guardado foi apagado"
grep -q 'v04\.log' <<<"$lista" && falha "os mais antigos além dos 20 deveriam sair: $lista"
grep -q 'v05\.log' <<<"$lista" || falha "o 20º mais recente deveria ficar: $lista"
confere "retenção: nada com mais de 30 dias e só os 20 mais recentes"

# --- Quem guarda: implantar, voltar, volta automática e token-monitor ----------------------------------------------
# A implantação de verdade com o dublê (migrações e `up` respondem 0; o `up` recria o container na versão nova).
rm -rf "$LOGS"
mkdir -p "$T/pasta/versoes" "$T/pasta/segredos"
# O compose de uma versão com o banco na VPS (o serviço genesis-postgres; banco-na-vps BV-B2).
compose_banco_local() {
  mkdir -p "$T/pasta/releases/$1"
  printf 'services:\n  genesis-postgres:\n    image: postgres\n  genesis-api:\n    image: genesis-api:%s\n' "$1" \
    >"$T/pasta/releases/$1/docker-compose.yml"
}
for v in v1 v2 v3; do compose_banco_local "$v"; done
echo v1 >"$T/pasta/versoes/atual"
: >"$T/pasta/.env"
echo 'JWT_SEGREDO=x' >"$T/pasta/segredos/genesis-app.env"
echo 'DATABASE_URL=postgres://genesis:x@genesis-postgres:5432/genesis_control' >"$T/pasta/segredos/genesis-servicos.env"
container_padrao v1
: >"$DUBLE/chamadas"
saida=$(implantar implantar v2 2>&1) || falha "implantar v2: $saida"
[ "$(cat "$T/pasta/versoes/atual")" = v2 ] || falha "implantar v2 não registrou a versão"
saida_sem_vazamento "implantar v2 (no ar)" "$saida"
guardado_de v1 'implantar v2'
[ "$(guardados | wc -l)" = 1 ] || falha "implantar v2 deveria guardar um arquivo: $(guardados)"
implantar voltar >/dev/null || falha "voltar"
guardado_de v2 'voltar de v2 para v1'
[ "$(guardados | wc -l)" = 2 ] || falha "voltar deveria guardar um arquivo: $(guardados)"
rm -rf "$LOGS"
touch "$DUBLE/up-falha-v3"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v3 2>&1) && falha "implantar v3 (sem ficar saudável) deveria falhar"
[ "$(cat "$T/pasta/versoes/atual")" = v1 ] || falha "a volta automática deveria deixar a v1 registrada"
saida_sem_vazamento "implantar v3 (volta automática)" "$saida"
# O link $PASTA/implantar.sh é o da v1 (que pode não ter o `logs`): a instrução é o script da v3, que sempre existe.
grep -qF "bash $T/pasta/releases/v3/implantar.sh logs" <<<"$saida" || falha "o erro da v3 deveria apontar o script da release nova: $saida"
grep -qF "$T/pasta/implantar.sh" <<<"$saida" && falha "o erro da v3 aponta o link da versão anterior: $saida"
guardado_de v1 'implantar v3'
guardado_de v3 'volta automática de v3 para v1'
grep -q '"versao":"v3"' "$(find "$LOGS" -name 'api-*-v3.log')" || falha "o log da v3 que não ficou saudável não foi guardado"
rm -rf "$LOGS"
implantar token-monitor --arquivo "$T/token" >/dev/null || falha "token-monitor --arquivo"
guardado_de v1 'token-monitor'
confere "implantar, voltar, a volta automática (o container que não ficou saudável) e o token-monitor guardam o log, com o motivo no cabeçalho"
confere "a saída do implantar (no ar e com volta automática) sem log da API, containers nem memória, e o erro aponta o script da release nova"

# --- Primeira instalação que não fica saudável (sem versão anterior) e banco e arquivos que não sobem ---
rm -rf "$LOGS" "$T/pasta/versoes"
mkdir -p "$T/pasta/versoes"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v3 2>&1) && falha "a primeira implantação (v3, sem ficar saudável) deveria falhar"
[ ! -e "$T/pasta/versoes/atual" ] || falha "a primeira implantação que falhou registrou a versão: $(cat "$T/pasta/versoes/atual")"
saida_sem_vazamento "a primeira implantação (v3)" "$saida"
grep -qF "bash $T/pasta/releases/v3/implantar.sh logs" <<<"$saida" || falha "a primeira implantação deveria apontar o script da release nova: $saida"
grep -q 'voltando para' <<<"$saida" && falha "sem versão anterior não há volta: $saida"
# O container de antes (o da v1 do teste anterior) e o da v3 que não ficou saudável.
f=$(find "$LOGS" -maxdepth 1 -name 'api-*-v3.log')
[ -n "$f" ] && [ "$(wc -l <<<"$f")" = 1 ] || falha "esperava o log da v3 que não ficou saudável: $(guardados)"
head -n 1 "$f" | grep -qF 'antes de: implantação de v3 que não ficou saudável em ' || falha "cabeçalho da primeira implantação: $(head -n 1 "$f")"
grep -q '"versao":"v3"' "$f" || falha "o log da v3 da primeira implantação não foi guardado"
rm -f "$DUBLE/up-falha-v3"
touch "$DUBLE/banco-falha"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v2 2>&1) && falha "implantar com o banco fora do ar deveria falhar"
grep -qF "ERRO: o banco e os arquivos na VPS não ficaram saudáveis" <<<"$saida" || falha "banco fora do ar sem a mensagem ERRO: $saida"
grep -qF "bash $T/pasta/releases/v2/implantar.sh estado" <<<"$saida" || falha "o erro do banco deveria apontar o script da release nova: $saida"
! grep -q 'migrar-' "$DUBLE/chamadas" || falha "com o banco fora do ar não deveria migrar"
[ ! -e "$T/pasta/versoes/atual" ] || falha "o banco fora do ar registrou a versão"
rm -f "$DUBLE/banco-falha"
confere "primeira instalação que não fica saudável: guarda o log com o motivo, não registra versão nem volta; banco fora do ar: ERRO sem migrar"

# --- Banco e arquivos na VPS: o passo 1/4 e as travas (banco-na-vps BV-B2) ------------------------------------------
# Daqui em diante a v1 está no ar (registrada) e as versões têm o banco na VPS, salvo a "nuvem" (do tempo do Cloud SQL).
rm -rf "$LOGS" "$T/pasta/versoes"
mkdir -p "$T/pasta/versoes"
echo v1 >"$T/pasta/versoes/atual"
container_padrao v1
mkdir -p "$T/pasta/releases/nuvem"
printf 'services:\n  genesis-cloudsql-proxy:\n    image: proxy\n  genesis-api:\n    image: genesis-api:nuvem\n' \
  >"$T/pasta/releases/nuvem/docker-compose.yml"
SERVICOS=$T/pasta/segredos/genesis-servicos.env
GOOGLE=$T/pasta/segredos/genesis-google.env
# Uma senha com o que a URL e o SQL precisam tratar: %2B (o "+" codificado), "+" literal, barra invertida, aspas simples
# (%27 e literal) e dois-pontos (%3A). Decodificada: a+b+c\d'e'f:g.
echo "DATABASE_URL=postgres://genesis:a%2Bb+c\\d%27e'f%3Ag@genesis-postgres:5432/genesis_control" >"$SERVICOS"
: >"$DUBLE/chamadas"
: >"$DUBLE/sql"
saida=$(implantar implantar v2 2>&1) || falha "implantar v2 com o banco na VPS: $saida"
[ "$(cat "$T/pasta/versoes/atual")" = v2 ] || falha "implantar v2 não registrou a versão"
# A ordem: banco e arquivos no ar, a role, o bucket, o genesis_control, as migrações e só então o resto.
ordem=$(grep -n -E '^compose .*up -d --wait --wait-timeout [0-9]+ genesis-postgres genesis-armazenamento$|^exec -i genesis-postgres psql |garantir-bucket$|migrar-controle|migrar-empresas|--remove-orphans genesis-postgres genesis-armazenamento genesis-api genesis-web genesis-backup$' \
  "$DUBLE/chamadas" | sed -E 's/^([0-9]+):(compose .* up -d --wait --wait-timeout [0-9]+ genesis-postgres genesis-armazenamento)$/\1:subir-banco/; s/^([0-9]+):exec .*/\1:psql/; s/^([0-9]+):.*garantir-bucket$/\1:bucket/; s/^([0-9]+):.*migrar-controle.*/\1:migrar-controle/; s/^([0-9]+):.*migrar-empresas.*/\1:migrar-empresas/; s/^([0-9]+):.*--remove-orphans.*/\1:subir-tudo/' |
  cut -d: -f2 | paste -sd' ')
[ "$ordem" = 'subir-banco psql bucket psql migrar-controle migrar-empresas subir-tudo' ] ||
  falha "ordem do implantar com o banco na VPS: $ordem"
grep -q -- 'run --rm --no-deps -T genesis-backup garantir-bucket$' "$DUBLE/chamadas" ||
  falha "o bucket deveria ser garantido num container avulso do backup (run --rm --no-deps -T): $(grep garantir-bucket "$DUBLE/chamadas")"
grep -qF "create role \"genesis\" login createdb createrole password 'a+b+c\\d''e''f:g';" "$DUBLE/sql" ||
  falha "a role deveria nascer com a senha decodificada e as aspas simples dobradas: $(grep 'create role' "$DUBLE/sql")"
grep -qx 'set log_min_error_statement = panic;' "$DUBLE/sql" || falha "o SQL da role deveria tirar o comando do log de erro do PostgreSQL"
! grep -q -e 'a+b+c' -e 'a%2Bb' <<<"$saida" || falha "a senha do banco apareceu na saída: $saida"
! grep -q -e 'a+b+c' -e 'a%2Bb' -e "e'f" "$DUBLE/chamadas" || falha "a senha do banco foi para a linha de comando do docker"
grep -q 'role genesis criada no genesis-postgres' <<<"$saida" || falha "sem o aviso da role criada: $saida"
saida_sem_vazamento "implantar v2 (banco na VPS)" "$saida"
touch "$DUBLE/role-existe"
: >"$DUBLE/sql"
saida=$(implantar implantar v3 2>&1) || falha "implantar v3 com a role já existente: $saida"
# Quem decide é o `\if` do próprio psql (conferido com o PostgreSQL de verdade no ensaio do BV-B2; o teste local é do
# BV-B6): aqui, a resposta e a forma do SQL — a contagem com o `\gset` na variável `criar`, o `\if :criar` e o create
# role só entre ele e o `\else` (fora dele, a role que já existe faria o psql dar erro em toda implantação).
grep -q 'role genesis já existia no genesis-postgres; mantida' <<<"$saida" || falha "a role que já existe: $saida"
grep -qxF "select count(*) = 0 as criar from pg_roles where rolname = 'genesis' \gset" "$DUBLE/sql" ||
  falha "o SQL da role sem a contagem com o \\gset em criar: $(cat "$DUBLE/sql")"
forma=$(awk '
  $0 == "\\if :criar" { print "if" }
  /^create role / { print "create" }
  $0 == "\\else" { print "else" }
  /^select .existe . \|\| / { print "existe" }
  $0 == "\\endif" { print "endif" }' "$DUBLE/sql" | paste -sd' ')
[ "$forma" = 'if create else existe endif' ] || falha "o create role deveria ficar só dentro do \\if :criar: $forma"
rm -f "$DUBLE/role-existe"
# A role que existe sem os atributos (ou com SUPERUSER): avisa e segue; uma resposta inesperada: recusa sem migrar.
echo 'existe false' >"$DUBLE/role-resposta"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v2 2>&1) || falha "implantar v2 com a role sem os atributos deveria seguir: $saida"
grep -q 'ATENÇÃO: a role genesis já existia no genesis-postgres sem LOGIN, CREATEDB ou CREATEROLE (ou com SUPERUSER)' <<<"$saida" ||
  falha "a role sem os atributos sem o aviso: $saida"
grep -q 'migrar-controle' "$DUBLE/chamadas" && [ "$(cat "$T/pasta/versoes/atual")" = v2 ] ||
  falha "a role sem os atributos deveria migrar e registrar a v2"
for resposta in 'algo inesperado' 'existe' 'existe true extra' ''; do
  printf '%s\n' "$resposta" >"$DUBLE/role-resposta"
  : >"$DUBLE/chamadas"
  saida=$(implantar implantar v3 2>&1) && falha "a resposta '$resposta' do psql deveria recusar"
  grep -qF "ERRO: resposta inesperada do genesis-postgres ao garantir a role genesis" <<<"$saida" ||
    falha "a resposta '$resposta' sem o ERRO: $saida"
  ! grep -q -e 'migrar-' -e 'remove-orphans' -e 'garantir-bucket' "$DUBLE/chamadas" ||
    falha "a resposta '$resposta': não deveria garantir o bucket, migrar nem trocar a versão"
  [ "$(cat "$T/pasta/versoes/atual")" = v2 ] || falha "a resposta '$resposta' mudou a versão"
done
rm -f "$DUBLE/role-resposta"
implantar implantar v3 >/dev/null 2>&1 || falha "implantar v3 de novo"
confere "passo 1/4: banco e arquivos no ar, a role genesis (senha com %2B, +, \\ e aspas, só pela entrada padrão; a que existe fica, pelo \\if :criar do psql; sem os atributos, avisa; resposta inesperada, recusa sem migrar), o bucket num container avulso e o genesis_control, antes das migrações"

# BV-B8: o genesis-servicos.env de antes, com a chave raiz do RustFS nas ARMAZENAMENTO_CHAVE_* (a VPS já implantada
# com o B2..B7): o passo 1/4 troca só essas duas linhas pela chave própria da API, antes do garantir-bucket (que cria o
# usuário com ela), sem o segredo na saída nem na linha de comando; de novo, nada muda.
RAIZ_SECRETA=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
printf 'RUSTFS_ACCESS_KEY=genesisraiz0011\nRUSTFS_SECRET_KEY=%s\n' "$RAIZ_SECRETA" >"$T/pasta/segredos/genesis-armazenamento.env"
URL_ANTES=$(sed -n 's/^DATABASE_URL=//p' "$SERVICOS")
printf '# comentário\nARMAZENAMENTO_BUCKET=genesis-arquivos\nARMAZENAMENTO_CHAVE_ACESSO=genesisraiz0011\nARMAZENAMENTO_CHAVE_SECRETA=%s\nARMAZENAMENTO_CAMINHO=true\n' \
  "$RAIZ_SECRETA" >>"$SERVICOS"
chmod 600 "$SERVICOS"
: >"$DUBLE/chamadas"
rm -f "$DUBLE/chave-no-bucket"
saida=$(implantar implantar v2 2>&1) || falha "implantar v2 com a chave raiz no genesis-servicos.env: $saida"
grep -qF "as ARMAZENAMENTO_CHAVE_* do $SERVICOS eram a chave raiz do RustFS: agora são a chave própria da API (genesis-api" <<<"$saida" ||
  falha "a chave raiz no genesis-servicos.env deveria virar a da API: $saida"
nova=$(sed -n 's/^ARMAZENAMENTO_CHAVE_SECRETA=//p' "$SERVICOS")
grep -qx 'ARMAZENAMENTO_CHAVE_ACESSO=genesis-api' "$SERVICOS" && [[ $nova =~ ^[0-9a-f]{64}$ ]] && [ "$nova" != "$RAIZ_SECRETA" ] ||
  falha "o genesis-servicos.env deveria ter a chave própria da API"
[ "$(sed -n 's/^DATABASE_URL=//p' "$SERVICOS")" = "$URL_ANTES" ] && grep -qx '# comentário' "$SERVICOS" &&
  grep -qx 'ARMAZENAMENTO_CAMINHO=true' "$SERVICOS" && [ "$(wc -l <"$SERVICOS")" = 6 ] ||
  falha "a troca da chave mudou outra linha do genesis-servicos.env"
[ "$(stat -c %a "$SERVICOS")" = 600 ] && [ ! -e "$SERVICOS.novo" ] || falha "o genesis-servicos.env reescrito sem 600 (ou sobrou o .novo)"
! grep -qF -e "$RAIZ_SECRETA" -e "$nova" <<<"$saida" || falha "um segredo do RustFS apareceu na saída"
! grep -qF -e "$RAIZ_SECRETA" -e "$nova" "$DUBLE/chamadas" || falha "um segredo do RustFS foi para a linha de comando do docker"
grep -q 'garantir-bucket$' "$DUBLE/chamadas" && grep -q 'migrar-controle' "$DUBLE/chamadas" || falha "a implantação não seguiu depois da troca"
# A troca vem antes do garantir-bucket: o arquivo que ele lê já tem a chave própria da API (com a raiz, o de verdade
# recusa e o passo 1/4 para).
[ "$(head -n 1 "$DUBLE/chave-no-bucket" 2>/dev/null)" = genesis-api ] ||
  falha "o garantir-bucket deveria rodar com a chave própria da API já no genesis-servicos.env (a troca antes dele), não com: $(head -n 1 "$DUBLE/chave-no-bucket" 2>/dev/null)"
antes=$(sha256sum "$SERVICOS")
saida=$(implantar implantar v3 2>&1) || falha "implantar v3 depois da troca: $saida"
[ "$(sha256sum "$SERVICOS")" = "$antes" ] && ! grep -q 'eram a chave raiz' <<<"$saida" || falha "a implantação seguinte trocou a chave da API de novo"
# A chave raiz com o nome do usuário da API (um genesis-armazenamento.env recriado à mão a partir do
# genesis-servicos.env de depois do BV-B8): recusa antes de subir o banco, sem trocar a chave (a troca deixaria o nome
# igual ao da raiz e geraria um segredo novo a cada implantação, e o garantir-bucket recusaria sempre).
printf 'RUSTFS_ACCESS_KEY=genesis-api\nRUSTFS_SECRET_KEY=%s\n' "$RAIZ_SECRETA" >"$T/pasta/segredos/genesis-armazenamento.env"
for vez in 1 2; do
  : >"$DUBLE/chamadas"
  saida=$(implantar implantar v2 2>&1) && falha "a chave raiz chamada genesis-api deveria recusar (vez $vez)"
  grep -qF "ERRO: a RUSTFS_ACCESS_KEY de $T/pasta/segredos/genesis-armazenamento.env é genesis-api, o nome do usuário próprio da API" <<<"$saida" &&
    ! grep -q 'eram a chave raiz' <<<"$saida" ||
    falha "a chave raiz chamada genesis-api (vez $vez) sem o motivo, ou com a troca: $saida"
  [ "$(sha256sum "$SERVICOS")" = "$antes" ] || falha "a chave raiz chamada genesis-api (vez $vez) mexeu no genesis-servicos.env"
  ! grep -q -E '^compose |^exec ' "$DUBLE/chamadas" || falha "a chave raiz chamada genesis-api (vez $vez) subiu algo: $(cat "$DUBLE/chamadas")"
  ! grep -qF -e "$RAIZ_SECRETA" -e "$nova" <<<"$saida" || falha "um segredo do RustFS apareceu na recusa"
done
[ "$(cat "$T/pasta/versoes/atual")" = v3 ] || falha "a recusa da chave raiz chamada genesis-api mudou a versão"
rm -f "$T/pasta/segredos/genesis-armazenamento.env"
unset RAIZ_SECRETA URL_ANTES nova antes vez
confere "passo 1/4 com o genesis-servicos.env de antes do BV-B8 (a chave raiz do RustFS): troca só as duas linhas pela chave própria da API (600, sem o segredo na saída nem no docker) antes do garantir-bucket (que já lê a chave da API); de novo, nada muda; a chave raiz chamada genesis-api: recusa antes de subir o banco, sem trocar nada, também na segunda vez"

# Sem o genesis-servicos.env: recusa antes de tudo, com o comando da migração (com o genesis-google.env) ou o do
# instalar.sh (sem ele).
mv "$SERVICOS" "$SERVICOS.guardado"
echo 'DATABASE_URL=postgres://genesis:x@genesis-cloudsql-proxy:5432/genesis_control' >"$GOOGLE"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v2 2>&1) && falha "sem o genesis-servicos.env a implantação deveria recusar"
grep -qF "migração do banco pendente" <<<"$saida" && grep -qF "bash $T/pasta/releases/v2/implantar.sh migrar-banco" <<<"$saida" ||
  falha "sem o genesis-servicos.env (com o genesis-google.env) deveria dizer a migração pendente e o comando: $saida"
! grep -q -E '^compose |^exec ' "$DUBLE/chamadas" || falha "a recusa da migração pendente mexeu em algo: $(cat "$DUBLE/chamadas")"
[ "$(cat "$T/pasta/versoes/atual")" = v3 ] || falha "a recusa da migração pendente mudou a versão"
rm -f "$GOOGLE"
saida=$(implantar implantar v2 2>&1) && falha "sem o genesis-servicos.env e sem o genesis-google.env deveria recusar"
grep -qF "bash $T/pasta/releases/v2/instalar.sh" <<<"$saida" || falha "sem os dois arquivos deveria mandar rodar o instalar.sh: $saida"
mv "$SERVICOS.guardado" "$SERVICOS"
touch "$DUBLE/sem-volume"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v2 2>&1) && falha "sem os volumes externos deveria recusar"
grep -qF "falta o volume genesis-postgres-dados" <<<"$saida" || falha "sem os volumes: $saida"
! grep -q '^compose ' "$DUBLE/chamadas" || falha "sem os volumes não deveria subir nada"
rm -f "$DUBLE/sem-volume"
confere "sem o genesis-servicos.env (migração pendente, ou o instalar.sh) e sem os volumes: recusa sem subir nada"

# Banco vazio: recusa sem migrar (no implantar e no tarefa); com GENESIS_BANCO_NOVO=1, implanta e roda.
touch "$DUBLE/sem-controle"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v2 2>&1) && falha "banco vazio: a implantação deveria recusar"
grep -qF "banco vazio: o genesis_control não existe no genesis-postgres" <<<"$saida" ||
  falha "banco vazio sem a mensagem: $saida"
grep -qF "GENESIS_BANCO_NOVO=1 bash $T/pasta/releases/v2/implantar.sh implantar" <<<"$saida" ||
  falha "banco vazio deveria dizer como implantar uma instalação nova: $saida"
! grep -q -e 'migrar-' -e 'remove-orphans' "$DUBLE/chamadas" || falha "banco vazio: não deveria migrar nem trocar a versão"
[ "$(cat "$T/pasta/versoes/atual")" = v3 ] || falha "banco vazio mudou a versão"
saida=$(implantar tarefa migrar-controle 2>&1) && falha "banco vazio: o tarefa deveria recusar"
grep -qF "banco vazio" <<<"$saida" || falha "tarefa com o banco vazio sem a mensagem: $saida"
! grep -q 'genesis-tarefa' "$DUBLE/chamadas" || falha "banco vazio: o tarefa rodou a tarefa"
: >"$DUBLE/chamadas"
saida=$(GENESIS_BANCO_NOVO=1 implantar implantar v2 2>&1) || falha "GENESIS_BANCO_NOVO=1 deveria implantar: $saida"
grep -q 'GENESIS_BANCO_NOVO=1: o genesis_control não existe' <<<"$saida" || falha "GENESIS_BANCO_NOVO=1 sem o aviso: $saida"
grep -q 'migrar-controle' "$DUBLE/chamadas" && [ "$(cat "$T/pasta/versoes/atual")" = v2 ] ||
  falha "GENESIS_BANCO_NOVO=1 deveria migrar e registrar a v2"
GENESIS_BANCO_NOVO=1 implantar tarefa particoes >/dev/null 2>&1 || falha "GENESIS_BANCO_NOVO=1: o tarefa deveria rodar"
grep -q 'genesis-tarefa node dist/cli/particoes.js' "$DUBLE/chamadas" || falha "GENESIS_BANCO_NOVO=1: o tarefa não rodou"
rm -f "$DUBLE/sem-controle"
implantar tarefa particoes >/dev/null 2>&1 || falha "com o genesis_control o tarefa deveria rodar"
confere "banco vazio: implantar e tarefa recusam sem migrar; GENESIS_BANCO_NOVO=1 implanta e roda a tarefa"

# O pos-restauracao (F3-B71) recusa com o container genesis-api rodando, sem chamar a tarefa; parado ou sem o
# container, roda. As outras tarefas não olham o container.
existia=$([ -e "$DUBLE/existe" ] && echo 1 || echo 0)
touch "$DUBLE/existe"
: >"$DUBLE/chamadas"
saida=$(implantar tarefa pos-restauracao --empresa 1001 2>&1) && falha "pos-restauracao com a API rodando deveria recusar"
grep -qF "o container genesis-api está rodando: pare a API antes (docker stop genesis-api)" <<<"$saida" ||
  falha "pos-restauracao com a API rodando sem a mensagem: $saida"
! grep -q 'genesis-tarefa' "$DUBLE/chamadas" || falha "pos-restauracao com a API rodando chamou a tarefa"
implantar tarefa particoes >/dev/null 2>&1 || falha "com a API rodando as outras tarefas deveriam rodar"
touch "$DUBLE/parado"
implantar tarefa pos-restauracao --empresa 1001 >/dev/null 2>&1 || falha "pos-restauracao com a API parada deveria rodar"
grep -q 'genesis-tarefa node dist/cli/pos-restauracao.js --empresa 1001' "$DUBLE/chamadas" || falha "pos-restauracao com a API parada não rodou"
rm -f "$DUBLE/parado" "$DUBLE/existe"
: >"$DUBLE/chamadas"
implantar tarefa pos-restauracao --empresa 1001 >/dev/null 2>&1 || falha "pos-restauracao sem o container deveria rodar"
grep -q 'genesis-tarefa node dist/cli/pos-restauracao.js' "$DUBLE/chamadas" || falha "pos-restauracao sem o container não rodou"
[ "$existia" = 0 ] || touch "$DUBLE/existe"
confere "pos-restauracao: recusa com o container genesis-api rodando sem chamar a tarefa; parado ou sem o container, roda"

# A versão do tempo do Cloud SQL: o implantar e o voltar recusam sem subir nada; e a falha de uma versão nova com a
# anterior do Cloud SQL não volta para ela.
: >"$DUBLE/chamadas"
saida=$(implantar implantar nuvem 2>&1) && falha "implantar uma versão do Cloud SQL deveria recusar"
grep -qF "a versão nuvem ainda usa o Cloud SQL" <<<"$saida" || falha "implantar nuvem sem a mensagem: $saida"
echo nuvem >"$T/pasta/versoes/anterior"
saida=$(implantar voltar 2>&1) && falha "voltar para uma versão do Cloud SQL deveria recusar"
grep -qF "a versão nuvem ainda usa o Cloud SQL" <<<"$saida" || falha "voltar para nuvem sem a mensagem: $saida"
! grep -q '^compose ' "$DUBLE/chamadas" || falha "a recusa da versão do Cloud SQL subiu algo: $(grep '^compose ' "$DUBLE/chamadas")"
[ "$(cat "$T/pasta/versoes/atual")" = v2 ] || falha "a recusa do voltar mudou a versão"
echo nuvem >"$T/pasta/versoes/atual"
touch "$DUBLE/up-falha-v3"
: >"$DUBLE/chamadas"
saida=$(implantar implantar v3 2>&1) && falha "a v3 que não fica saudável deveria falhar"
grep -qF "sem volta automática: a nuvem é do tempo do Cloud SQL" <<<"$saida" || falha "sem o aviso da volta impossível: $saida"
# Um `subir` só (o da v3): o da volta automática tiraria do ar o banco e os arquivos (o --remove-orphans).
[ "$(grep -c -- '--remove-orphans' "$DUBLE/chamadas")" = 1 ] || falha "a volta automática para a versão do Cloud SQL não deveria subir nada"
[ "$(cat "$T/pasta/versoes/atual")" = nuvem ] || falha "a falha da v3 mudou a versão registrada"
rm -f "$DUBLE/up-falha-v3"
confere "versão do tempo do Cloud SQL: implantar e voltar recusam sem subir nada; a nova que falha não volta para ela"

# --- Cópia fora da VPS (BV-B5) ---------------------------------------------------------------------------------------
COPIA=$T/pasta/segredos/genesis-copia-externa.env
cat >"$T/bin/id" <<'ID'
#!/usr/bin/env bash
if [ "${1:-}" = -u ]; then echo 0; else exec /usr/bin/id "$@"; fi
ID
printf '#!/usr/bin/env bash\n' >"$T/bin/chown"
# A pasta do baixar é do usuário do container (o chown acima é de mentira).
cat >"$T/bin/stat" <<'STAT'
#!/usr/bin/env bash
if [ "${1:-} ${2:-}" = '-c %u' ]; then echo 70; else exec /usr/bin/stat "$@"; fi
STAT
chmod +x "$T/bin/id" "$T/bin/chown" "$T/bin/stat"
echo v2 >"$T/pasta/versoes/atual"
# O configurar num terminal: "<pedaço da pergunta>=<resposta>"...; a tela em $TELA e a saída em $CODIGO.
configurar() {
  CODIGO=0
  TELA=$(IMPLANTAR=$IMPLANTAR python3 - "$@" <<'PY'
import os, pty, select, sys, time
perguntas = [a.split("=", 1) for a in sys.argv[1:]]
pid, fd = pty.fork()
if pid == 0:
    os.execvp("bash", ["bash", os.environ["IMPLANTAR"], "copia-externa", "configurar"])
tela, visto, fim = b"", 0, time.time() + 60
while time.time() < fim:
    if not select.select([fd], [], [], 1)[0]: continue
    try: pedaco = os.read(fd, 65536)
    except OSError: break
    if not pedaco: break
    tela += pedaco
    while perguntas and perguntas[0][0].encode() in tela[visto:]:
        visto = len(tela)
        os.write(fd, (perguntas.pop(0)[1] + "\n").encode())
else:
    os.kill(pid, 9)
sys.stdout.write(tela.decode("utf-8", "replace"))
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) if not perguntas else 99)
PY
  ) || CODIGO=$?
}
saida=$(implantar copia-externa estado 2>&1) && falha "copia-externa sem a configuração deveria falhar"
grep -qF 'copia-externa configurar' <<<"$saida" || falha "sem a configuração, faltou dizer o que fazer: $saida"
saida=$(implantar copia-externa configurar 2>&1 </dev/null) && falha "o configurar fora de um terminal deveria recusar"
grep -qF 'rode num terminal da VPS' <<<"$saida" || falha "o configurar fora do terminal sem o motivo: $saida"
implantar copia-externa outra >/dev/null 2>&1 && falha "subcomando desconhecido do copia-externa deveria falhar"
grep -q 'implantar.sh copia-externa <configurar' <<<"$(implantar 2>/dev/null || true)" || falha "a ajuda não mostra o copia-externa"
valores=('Endereço (=https://s3.exemplo.invalid' 'Bucket (=copia-de-teste' 'Identificação da chave=ID_DE_TESTE' 'Chave (COPIA=SEGREDO_DE_TESTE')
: >"$DUBLE/chamadas"
configurar "${valores[@]}" 'guardou no cofre=' 'Cole a chave=errada' 'Cole a chave=AGE-SECRET-KEY-1OUTRA' 'Cole a chave=errada'
[ "$CODIGO" = 1 ] && grep -q 'não é a que apareceu na tela' <<<"$TELA" || falha "a chave colada errada deveria parar ($CODIGO): $TELA"
touch "$DUBLE/copia-falha"
configurar "${valores[@]}" 'guardou no cofre=' 'Cole a chave=AGE-SECRET-KEY-1DUBLE'
[ "$CODIGO" = 1 ] && grep -q 'o teste falhou' <<<"$TELA" || falha "o teste que falha deveria parar ($CODIGO): $TELA"
rm "$DUBLE/copia-falha"
[ -z "$(find "$T/pasta/segredos" -name 'genesis-copia-externa*')" ] && ! grep -q '^compose ' "$DUBLE/chamadas" ||
  falha "o configurar que falha gravou ou recriou algo"
configurar "${valores[@]}" 'guardou no cofre=' 'Cole a chave=AGE-SECRET-KEY-1DUBLE'
[ "$CODIGO" = 0 ] || falha "o configurar certo saiu $CODIGO: $TELA"
! grep -q 'chave anterior do Backblaze' <<<"$TELA" || falha "a primeira configuração não tem chave anterior: $TELA"
[ "$(stat -c %a "$COPIA")" = 600 ] && grep -qx 'COPIA_EXTERNA_CHAVE_SECRETA=SEGREDO_DE_TESTE' "$COPIA" &&
  grep -qE '^COPIA_EXTERNA_DESTINATARIO=age1q{58}$' "$COPIA" || falha "configuração gravada errada: $(sed 's/SECRETA=.*/SECRETA=***/' "$COPIA")"
! grep -q SEGREDO_DE_TESTE <<<"$TELA" || falha "a chave do Backblaze apareceu na tela"
! grep -rq 'AGE-SECRET-KEY-1' "$T/pasta" "$DUBLE/chamadas" || falha "a chave de abrir as cópias ficou num arquivo ou na linha de comando"
! grep -q SEGREDO_DE_TESTE "$DUBLE/chamadas" || falha "a chave do Backblaze passou pela linha de comando"
grep -E '^compose ' "$DUBLE/chamadas" | grep -qv ' up -d --no-deps .*genesis-backup$' && falha "o configurar mexeu em mais que o genesis-backup"
grep -q '^exec genesis-backup genesis-backup copia-externa agora$' "$DUBLE/chamadas" || falha "sem a primeira cópia"
antes=$(sha256sum "$COPIA")
touch "$DUBLE/copia-falha"
configurar 'Endereço (=' 'Bucket (=' 'Identificação da chave=' 'Chave (COPIA=NOVA_DE_TESTE' 'Manter a mesma='
rm "$DUBLE/copia-falha"
[ "$CODIGO" = 1 ] && [ "$(sha256sum "$COPIA")" = "$antes" ] || falha "a troca que falha no teste deveria manter a configuração ($CODIGO)"
# A chave do Backblaze trocada: diz qual apagar no site; a de abrir trocada: diz que tudo vai de novo.
configurar 'Endereço (=' 'Bucket (=' 'Identificação da chave=ID_NOVO' 'Chave (COPIA=NOVA_DE_TESTE' 'Manter a mesma=n' 'guardou no cofre=' 'Cole a chave=AGE-SECRET-KEY-1DUBLE'
[ "$CODIGO" = 0 ] && grep -q 'chave anterior do Backblaze (ID_DE_TESTE) ainda vale: apague-a' <<<"$TELA" && grep -q 'vão de novo, com a chave nova' <<<"$TELA" ||
  falha "a troca das chaves sem o aviso ($CODIGO): $TELA"
# baixar: o comando de restaurar já com o dia (o pedido, ou o de dentro da cópia do mês).
mkdir -p "$T/de-fora/2026-11-02"
echo '{}' >"$T/de-fora/2026-11-02/manifesto.json"
for q in 2026-11-20 2026-11; do
  saida=$(echo AGE-SECRET-KEY-1DUBLE | implantar copia-externa baixar $q "$T/de-fora" --ate 2026-12-01 2>&1) || falha "baixar $q: $saida"
  grep -qE "restaurar 2026-11-(20|05) todos --pasta /resgate" <<<"$saida" && ! grep -q '<dia>' <<<"$saida" || falha "o comando de restaurar de $q sem o dia: $saida"
done
grep -q 'restaurar 2026-11-05 ' <<<"$saida" || falha "o dia da cópia do mês: $saida"
grep -q 'copia-externa baixar 2026-11 /saida --ate 2026-12-01$' "$DUBLE/chamadas" || falha "o --ate do baixar não chegou: $(tail -n 3 "$DUBLE/chamadas")"
implantar copia-externa baixar 2026-11-20 "$T/de-fora" --outra x >/dev/null 2>&1 </dev/null && falha "baixar com opção desconhecida deveria falhar"
# Uma implantação em andamento não segura o estado da cópia.
touch "$DUBLE/existe"
exec 8>"$T/pasta/.implantacao.lock"
flock -n 8
: >"$DUBLE/chamadas"
timeout 20 bash "$IMPLANTAR" copia-externa estado >/dev/null || falha "o copia-externa estado deveria rodar sem a trava"
grep -qx 'exec genesis-backup genesis-backup copia-externa estado' "$DUBLE/chamadas" || falha "o estado não chegou ao genesis-backup"
exec 8>&-
implantar copia-externa listar --ate 2026-12-01 >/dev/null && grep -qx 'exec genesis-backup genesis-backup copia-externa listar --ate 2026-12-01' "$DUBLE/chamadas" ||
  falha "o --ate do listar não chegou ao genesis-backup"
implantar copia-externa estado --ate 2026-12-01 >/dev/null 2>&1 && falha "estado com --ate deveria falhar"
confere "cópia fora da VPS: recusa sem configuração; configurar só grava com a chave conferida e o teste ok, sem segredo na tela, em arquivo ou na linha de comando; o estado não espera a trava; a chave trocada diz qual apagar; o baixar mostra o comando de restaurar com o dia"

# --- Uso ------------------------------------------------------------------------------------------------------------
implantar logs outra >/dev/null 2>&1 && falha "logs com subcomando desconhecido deveria falhar"
ajuda=$(implantar 2>/dev/null || true)
grep -q 'implantar.sh logs \[guardar\]' <<<"$ajuda" || falha "a ajuda não mostra o logs"
confere "uso: subcomando desconhecido recusado; a ajuda mostra o logs"

printf '\n\033[1;32mLogs do implantar.sh OK.\033[0m\n'
