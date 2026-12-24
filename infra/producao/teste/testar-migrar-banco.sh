#!/usr/bin/env bash
# Testes de unidade do `implantar.sh migrar-banco` (a saída do Cloud SQL para o banco e os arquivos na VPS,
# banco-na-vps BV-B3; README de infra/producao › Migração do Cloud SQL para a VPS), sem Docker e sem root: dublês de
# `docker`, `id` e `chown` no PATH. O dublê do Docker guarda o estado de um genesis-postgres de mentira (os bancos e a
# role em $DUBLE), restaura pela pasta de preparo montada no `compose run` (conferindo que as cópias estão lá, 600),
# responde ao `jq` da imagem do backup com o jq do host e registra cada chamada. Cobre:
# - as recusas do passo 1, sem mudar nada (não root, o script fora da pasta da release, sem pasta, pasta sem manifesto,
#   sha256 errado, `arquivo` com caminho, backup com falhas, sem o genesis_control, a pasta de um dia com o manifesto
#   de outro, a versão do tempo do Cloud SQL, sem o genesis-google.env e sem o genesis-servicos.env, o
#   genesis-servicos.env de outra origem, o volume do banco já com um banco, os segredos do instalar.sh ausentes);
# - a pasta-mãe do resgate (o dia mais recente com manifesto, dito na saída) e a pasta do dia;
# - o genesis-servicos.env gerado do genesis-google.env (o usuário, a senha e o banco como estão escritos, o host
#   trocado, o sslmode fora e os outros parâmetros mantidos, as ARMAZENAMENTO_* do RustFS com a chave própria da API e
#   não a raiz (BV-B8), o endpoint público, a marca na primeira linha, 600) e o genesis-google.env intacto;
# - a retomada de uma migração começada antes do BV-B8 (o genesis-servicos.env com a chave raiz do RustFS): troca só as
#   duas linhas das chaves pela chave própria da API, sem o segredo na saída;
# - a ordem dos passos (a API e o backup antigos parados, banco e arquivos no ar, a role com a senha de antes, o bucket,
#   o genesis_control primeiro, o host de servidores_banco no genesis_control, a cópia dos arquivos, as migrações, a
#   troca, o primeiro backup) e a pasta de preparo apagada;
# - a falha no meio (a restauração de uma empresa): o `implantar` recusa a migração pela metade (o MIGRANDO do ambiente
#   não fura a trava) e a segunda execução continua: o genesis-servicos.env igual, os bancos prontos pulados, o
#   <banco>__rest deixado pela execução parada não conta como restaurado;
# - as ORIGEM_* da cópia por arquivo 600 (`--env-from-file`) ou, no Compose sem a opção, pelo ambiente (`-e NOME`),
#   nunca na linha de comando; a origem que não responde (saída 3) e o objeto que falhou (saída 1) só avisam, nos dois
#   caminhos; o --sem-arquivos não copia;
# - o dia das cópias anotado no genesis-servicos.env: a retomada com a pasta de outro dia recusa sem mudar nada, a
#   pasta-mãe continua pelo dia anotado (mesmo com um mais novo) e o --recomecar-outro-dia recusa enquanto existir um
#   banco da primeira execução e, sem eles, restaura tudo do outro dia;
# - a restauração que falha (também morta à força, saída 137) sem afirmar que o <banco>__rest foi apagado;
# - o host antigo de servidores_banco lido do DATABASE_URL (um host diferente do padrão); outro servidor ativo fora do
#   genesis-postgres para no passo 5 a cada execução, com um comando que funciona nesse momento, e o
#   --manter-outros-servidores só avisa;
# - a migração concluída: rodar de novo recusa, o `implantar` volta ao normal e a marca do genesis-servicos.env dá
#   lugar à da migração concluída (sem o versoes/migracao-banco, como numa VPS refeita, nada trava);
# - nenhuma senha ou chave na saída nem nas chamadas ao Docker.
# O ensaio com o PostgreSQL e o RustFS de verdade está no README (Decisões técnicas (banco na VPS) › BV-B3); o teste de
# ponta a ponta com a API é o do BV-B6 (testar-local.sh).
#
#   bash infra/producao/teste/testar-migrar-banco.sh
# Precisa de bash, coreutils, findutils, sed e jq (o CI roda no ubuntu-latest).
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
IMPLANTAR=$AQUI/../implantar.sh
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-migrar-banco.XXXXXX")
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin"
export GENESIS_PASTA=$T/pasta
export DUBLE=$T/docker
export GENESIS_ESPERA_SEGUNDOS=5
P=$GENESIS_PASTA
SEGREDOS=$P/segredos
SERVICOS=$SEGREDOS/genesis-servicos.env
GOOGLE=$SEGREDOS/genesis-google.env
RESGATE=$T/resgate

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# --- Dublês -------------------------------------------------------------------------------------------------------
# docker: cada chamada em $DUBLE/chamadas. Containers: $DUBLE/c-<nome> (o `inspect` diz se existe; o `stop` apaga).
# Bancos do genesis-postgres: $DUBLE/bancos/<nome>; a role: $DUBLE/role; o SQL que chega ao psql em $DUBLE/sql (com o
# `-d` de cada um em $DUBLE/sql-bancos). Volumes: pastas em $DUBLE/volumes/<nome> ($DUBLE/sem-volume: nenhum existe).
# `compose run ... restaurar <dia> <banco> --pasta /resgate`: confere a pasta montada (-v <preparo>:/resgate:ro) e
# registra em $DUBLE/restauracoes; o banco que existe sai com 4; $DUBLE/restaurar-falha-<banco>: falha com a saída
# escrita nele (1 se vazio), e sobra o <banco>__rest, como uma execução parada. Os servidores ativos fora do
# genesis-postgres (a consulta do passo 5): as linhas de $DUBLE/outros-servidores (nenhum, sem ele). `copiar-bucket`: guarda as ORIGEM_* recebidas (do --env-from-file ou do
# ambiente) em $DUBLE/origem-recebida, a permissão do arquivo em $DUBLE/origem-modo e sai com $DUBLE/copia-saida (0).
# `garantir-bucket`: o nome da chave da API do genesis-servicos.env naquele momento, uma linha por chamada, em
# $DUBLE/chave-no-bucket (a migração o chama no passo 3 e de novo na implantação do fim: o teste confere a primeira).
# `run --help` mostra o --env-from-file, salvo $DUBLE/sem-env-from-file. `docker run ... genesis-backup:<v> <filtro>`
# (o jq da imagem do backup): o jq do host.
cat >"$T/bin/docker" <<'DUBLE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$DUBLE/chamadas"
case "$1" in
  inspect)
    [ -e "$DUBLE/c-${*: -1}" ] || exit 1
    [ "${2:-}" = -f ] || { echo '[{}]'; exit 0; }
    s=$3
    s=${s//'{{.Config.Image}}'/genesis-api:v1}
    s=${s//'{{.State.StartedAt}}'/2026-12-01T00:00:00Z}
    s=${s//'{{.RestartCount}}'/0}
    echo "$s"
    ;;
  stop) rm -f "$DUBLE/c-$2" ;;
  logs) echo '{"level":30,"msg":"API sem banco"}' ;;
  image) exit 0 ;;
  stats) echo 'genesis-api  12MiB / 1GiB  0.10%' ;;
  volume)
    [ ! -e "$DUBLE/sem-volume" ] || exit 1
    if [ "$3" = -f ]; then
      [ -d "$DUBLE/volumes/$5" ] && echo "$DUBLE/volumes/$5"
    else
      [ -d "$DUBLE/volumes/$3" ]
    fi
    ;;
  run)
    shift
    while [ $# -gt 0 ]; do
      case "$1" in
        genesis-backup:*) shift; break ;;
        *) shift ;;
      esac
    done
    exec jq "$@"
    ;;
  exec)
    case " $* " in
      *' genesis-postgres psql '*)
        sql=$(cat)
        printf '%s\n' "$sql" >>"$DUBLE/sql"
        printf '%s\n' "$*" | sed -n 's/.* -d \([a-z_]*\).*/\1/p' >>"$DUBLE/sql-bancos"
        case "$sql" in
          *'update servidores_banco'*)
            if [ -e "$DUBLE/host-corrigido" ]; then echo 0; else touch "$DUBLE/host-corrigido"; echo 1; fi
            ;;
          *"host <> 'genesis-postgres'"*) [ ! -e "$DUBLE/outros-servidores" ] || cat "$DUBLE/outros-servidores" ;;
          *pg_size_pretty*) for f in "$DUBLE/bancos"/*; do [ -e "$f" ] && echo "${f##*/}  8 MB"; done ;;
          *'select datname from pg_database'*)
            for f in "$DUBLE/bancos"/*; do
              if [ -e "$f" ] && [[ $f != *__rest ]]; then echo "${f##*/}"; fi
            done
            ;;
          *'from pg_database where datname = '*)
            n=$(sed -n "s/.*datname = '\([^']*\)'.*/\1/p" <<<"$sql")
            [ -e "$DUBLE/bancos/$n" ] && echo 1 || echo 0
            ;;
          *pg_roles*)
            if [ -e "$DUBLE/role" ]; then echo 'existe true'; else touch "$DUBLE/role"; echo criada; fi
            ;;
        esac
        ;;
      *' genesis-backup genesis-backup agora '*) echo 'backup do dia concluído' ;;
      *' genesis-backup genesis-backup estado '*) echo 'último backup: ok' ;;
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
    case "$1" in
      up)
        case " $* " in
          *' genesis-api '*) touch "$DUBLE/c-genesis-api" "$DUBLE/c-genesis-backup" ;;
          *) touch "$DUBLE/c-genesis-postgres" ;;
        esac
        ;;
      run)
        if [ "$2" = --help ]; then
          [ -e "$DUBLE/sem-env-from-file" ] || echo '      --env-from-file stringArray   Set environment variables from file'
          echo '  -e, --env stringArray             Set environment variables'
          exit 0
        fi
        case " $* " in
          *' genesis-backup restaurar '*)
            args=("$@")
            preparo='' dia='' banco=''
            for i in "${!args[@]}"; do
              [ "${args[$i]}" = -v ] && preparo=${args[$((i + 1))]%%:/resgate:ro}
              [ "${args[$i]}" = restaurar ] && dia=${args[$((i + 1))]} && banco=${args[$((i + 2))]}
            done
            [ -f "$preparo/$dia/manifesto.json" ] && [ "$(stat -c %a "$preparo/$dia/$banco.dump")" = 600 ] ||
              { echo "dublê: a pasta de preparo não tem $dia/$banco.dump (600)" >&2; exit 1; }
            echo "$banco" >>"$DUBLE/restauracoes"
            [ ! -e "$DUBLE/bancos/$banco" ] || exit 4
            if [ -e "$DUBLE/restaurar-falha-$banco" ]; then
              touch "$DUBLE/bancos/${banco}__rest"
              echo "genesis-backup: ERRO: restauração de $banco falhou." >&2
              c=$(cat "$DUBLE/restaurar-falha-$banco")
              exit "${c:-1}"
            fi
            rm -f "$DUBLE/bancos/${banco}__rest"
            touch "$DUBLE/bancos/$banco"
            echo "genesis-backup: ok $banco"
            ;;
          *' genesis-backup copiar-bucket '*)
            args=("$@")
            arquivo=''
            for i in "${!args[@]}"; do
              [ "${args[$i]}" = --env-from-file ] && arquivo=${args[$((i + 1))]}
            done
            if [ -n "$arquivo" ]; then
              cp "$arquivo" "$DUBLE/origem-recebida"
              stat -c %a "$arquivo" >"$DUBLE/origem-modo"
            else
              env | grep '^ORIGEM_' | sort >"$DUBLE/origem-recebida"
            fi
            echo 'genesis-backup: cópia concluída: 3 copiado(s) (300 bytes), 1 pulado(s) (já no destino com o mesmo tamanho, pastas vazias e o estado.json do backup), 0 com falha'
            exit "$(cat "$DUBLE/copia-saida" 2>/dev/null || echo 0)"
            ;;
          # O nome da chave da API no genesis-servicos.env no momento do garantir-bucket (a troca da chave raiz vem
          # antes dele; só o nome, nunca o segredo).
          *' genesis-backup garantir-bucket ')
            sed -n 's/^ARMAZENAMENTO_CHAVE_ACESSO=//p' "$GENESIS_PASTA/segredos/genesis-servicos.env" >>"$DUBLE/chave-no-bucket"
            ;;
        esac
        ;;
    esac
    exit 0
    ;;
  *) exit 1 ;;
esac
DUBLE
cat >"$T/bin/id" <<'DUBLE'
#!/usr/bin/env bash
if [ "${1:-}" = -u ]; then
  if [ -e "$DUBLE/nao-root" ]; then echo 1000; else echo 0; fi
else
  exec /usr/bin/id "$@"
fi
DUBLE
cat >"$T/bin/chown" <<'DUBLE'
#!/usr/bin/env bash
printf 'chown %s\n' "$*" >>"$DUBLE/chamadas"
DUBLE
chmod +x "$T/bin"/*
export PATH=$T/bin:$PATH

# --- Cenário ------------------------------------------------------------------------------------------------------
# A senha do genesis com o que a URL precisa preservar como está escrita: %2B, +, barra invertida, aspas simples (%27
# e literal) e %3A. Decodificada (o que a role recebe): s+n+h\a'x'y:z.
SENHA_URL="s%2Bn+h\\a%27x'y%3Az"
SECRETA_GOOGLE='SegredoHmac/Teste+1'
ACESSO_GOOGLE=GOOGTESTEACESSO
SECRETA_RUSTFS=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef

# Um dia do resgate em $RESGATE/<dia>/ (root 700/600, como a pasta real): o genesis_control e duas empresas, com o
# manifesto do genesis-backup ($2: um filtro do jq aplicado ao manifesto, para estragá-lo).
criar_dia() {
  local dia=$1 ajuste=${2:-.} d=$RESGATE/$1 b itens='[]'
  mkdir -p "$d"
  for b in genesis_control genesis_emp_1001 genesis_emp_1002; do
    printf 'PGDMP %s %s\n' "$b" "$dia" >"$d/$b.dump"
    itens=$(jq -c --arg b "$b" --arg s "$(sha256sum "$d/$b.dump" | cut -d' ' -f1)" --argjson t "$(stat -c %s "$d/$b.dump")" \
      '. + [{banco: $b, arquivo: ($b + ".dump"), tamanho_bytes: $t, sha256: $s}]' <<<"$itens")
  done
  jq -n --arg dia "$dia" --argjson bancos "$itens" \
    '{formato: 1, dia: $dia, inicio: ($dia + "T07:30:00Z"), fim: ($dia + "T07:31:00Z"), status: "ok", bancos: $bancos, falhas: []}' |
    jq "$ajuste" >"$d/manifesto.json"
  chmod 700 "$d"
  chmod 600 "$d"/*
}

# A VPS do tempo do Cloud SQL depois do merge: a v1 (Cloud SQL) no ar, a v2 (banco na VPS) com as imagens e os arquivos
# (o implantar.sh deste repositório), o instalar.sh novo já rodado (volumes, genesis-postgres.env e
# genesis-armazenamento.env) e o genesis-google.env de antes. O resgate com dois dias.
preparar_vps() {
  rm -rf "$P" "$DUBLE" "$RESGATE"
  mkdir -p "$DUBLE/bancos" "$DUBLE/volumes/genesis-postgres-dados" "$DUBLE/volumes/genesis-objetos" \
    "$P/versoes" "$SEGREDOS" "$P/releases/v1" "$P/releases/v2"
  printf 'services:\n  genesis-cloudsql-proxy:\n    image: proxy\n  genesis-api:\n    image: genesis-api:v1\n' \
    >"$P/releases/v1/docker-compose.yml"
  printf 'services:\n  genesis-postgres:\n    image: postgres\n  genesis-api:\n    image: genesis-api:v2\n  genesis-backup:\n    image: genesis-backup:v2\n' \
    >"$P/releases/v2/docker-compose.yml"
  cp "$IMPLANTAR" "$P/releases/v2/implantar.sh"
  cp "$IMPLANTAR" "$P/releases/v1/implantar.sh"
  echo v1 >"$P/versoes/atual"
  printf 'ERP_DOMINIO=erp.exemplo.com.br\nAPI_DOMINIO=api.exemplo.com.br\nGENESIS_VERSAO=v1\n' >"$P/.env"
  echo 'CHAVE_MESTRA=x' >"$SEGREDOS/genesis-app.env"
  echo 'POSTGRES_PASSWORD=fedcba9876543210' >"$SEGREDOS/genesis-postgres.env"
  printf 'RUSTFS_ACCESS_KEY=genesis0011223344556677\nRUSTFS_SECRET_KEY=%s\n' "$SECRETA_RUSTFS" >"$SEGREDOS/genesis-armazenamento.env"
  {
    echo 'CLOUDSQL_INSTANCIA=projeto-teste:regiao:instancia'
    echo "DATABASE_URL=postgres://genesis:$SENHA_URL@genesis-cloudsql-proxy:5432/genesis_control?sslmode=disable&application_name=genesis"
    echo 'ARMAZENAMENTO_ENDPOINT=https://storage.googleapis.com'
    echo 'ARMAZENAMENTO_REGIAO=southamerica-east1'
    echo 'ARMAZENAMENTO_BUCKET=bucket-do-google-teste'
    echo "ARMAZENAMENTO_CHAVE_ACESSO=$ACESSO_GOOGLE"
    echo "ARMAZENAMENTO_CHAVE_SECRETA=$SECRETA_GOOGLE"
    echo 'ARMAZENAMENTO_CAMINHO=true'
  } >"$GOOGLE"
  chmod 600 "$SEGREDOS"/*
  touch "$DUBLE/c-genesis-api" "$DUBLE/c-genesis-backup"
  criar_dia 2026-12-02
  criar_dia 2026-12-03
  chmod 700 "$RESGATE"
}

# Roda um implantar.sh ($1: o script; o resto: os argumentos); saída em $SAIDA e o código em $CODIGO.
rodar() {
  local script=$1
  shift
  : >"$DUBLE/chamadas"
  CODIGO=0
  SAIDA=$(bash "$script" "$@" 2>&1) || CODIGO=$?
}
migrar() { rodar "$P/releases/v2/implantar.sh" migrar-banco "$@"; }
# Nenhuma senha ou chave na saída nem nas chamadas ao Docker ($1: a descrição).
sem_segredo() {
  local s
  for s in "$SENHA_URL" 's%2Bn' "s+n+h" "$SECRETA_GOOGLE" "$ACESSO_GOOGLE" "$SECRETA_RUSTFS" fedcba9876543210 \
    $(sed -n 's/^ARMAZENAMENTO_CHAVE_SECRETA=//p' "$SERVICOS" 2>/dev/null); do
    ! grep -qF -- "$s" <<<"$SAIDA" || falha "$1: um segredo apareceu na saída: $SAIDA"
    ! grep -qF -- "$s" "$DUBLE/chamadas" || falha "$1: um segredo foi para a linha de comando do Docker: $(grep -F -- "$s" "$DUBLE/chamadas")"
  done
}
# Uma recusa do passo 1 ($1: a descrição; $2: o trecho da mensagem): saída 1, "Nada foi mudado" (ou o uso), nenhum
# container parado, nada subido nem restaurado, o genesis-servicos.env não gerado.
recusa() {
  [ "$CODIGO" = 1 ] || falha "$1: esperava a saída 1, veio $CODIGO: $SAIDA"
  grep -qF -- "$2" <<<"$SAIDA" || falha "$1: sem a mensagem '$2': $SAIDA"
  ! grep -qE '^(stop|compose .* (up|run --rm))' "$DUBLE/chamadas" || falha "$1: mexeu em algo: $(cat "$DUBLE/chamadas")"
  [ ! -e "$SERVICOS" ] || falha "$1: gerou o genesis-servicos.env"
  [ "$(cat "$P/versoes/atual")" = v1 ] || falha "$1: mudou a versão"
  sem_segredo "$1"
}
sha() { sha256sum "$1" | cut -d' ' -f1; }

# --- Recusas do passo 1 (nada muda) ---------------------------------------------------------------------------------
preparar_vps
SHA_GOOGLE=$(sha "$GOOGLE")
migrar
recusa "sem a pasta" "uso: implantar.sh migrar-banco <pasta das cópias do dia>"
touch "$DUBLE/nao-root"
migrar "$RESGATE"
recusa "não root" "rode como root"
rm -f "$DUBLE/nao-root"
rodar "$IMPLANTAR" migrar-banco "$RESGATE"
recusa "o script fora da pasta da release" "rode o implantar.sh da pasta da versão nova: bash $P/releases/<versão>/implantar.sh migrar-banco"
rodar "$P/releases/v1/implantar.sh" migrar-banco "$RESGATE"
recusa "a versão do tempo do Cloud SQL" "a versão v1 ainda usa o Cloud SQL"
migrar "$T/nao-existe"
recusa "pasta inexistente" "a pasta $T/nao-existe não existe"
mkdir -p "$T/vazia/2026-12-01"
migrar "$T/vazia"
recusa "pasta sem manifesto" "sem manifesto: $T/vazia não tem o manifesto.json nem uma pasta AAAA-MM-DD"
# Cada estrago num dia novo, mais recente que os outros (a pasta-mãe escolhe ele) ou passado direto.
criar_dia 2026-12-04
printf 'PGDMP outro\n' >"$RESGATE/2026-12-04/genesis_emp_1001.dump"
migrar "$RESGATE"
recusa "sha256 errado (pela pasta-mãe)" "sha256 de $RESGATE/2026-12-04/genesis_emp_1001.dump não confere com o manifesto"
grep -qF "usando a do dia 2026-12-04 (a mais recente com o manifesto.json)" <<<"$SAIDA" ||
  falha "a pasta-mãe deveria dizer o dia escolhido: $SAIDA"
rm -rf "$RESGATE/2026-12-04"
criar_dia 2026-12-04 '.bancos[1].arquivo = "../genesis_emp_1001.dump"'
migrar "$RESGATE/2026-12-04"
recusa "arquivo com caminho" "o manifesto aponta o arquivo '../genesis_emp_1001.dump' para o banco genesis_emp_1001"
rm -rf "$RESGATE/2026-12-04"
criar_dia 2026-12-04 '.status = "falhou" | .falhas = [{banco: "genesis_emp_1003", erro: "pg_dump: x"}]'
migrar "$RESGATE/2026-12-04"
recusa "backup com falhas" "o backup de 2026-12-04 teve falhas (status 'falhou'; bancos: genesis_emp_1003)"
rm -rf "$RESGATE/2026-12-04"
criar_dia 2026-12-04 '.bancos |= map(select(.banco != "genesis_control"))'
migrar "$RESGATE/2026-12-04"
recusa "sem o genesis_control" "o backup de 2026-12-04 não tem o genesis_control"
rm -rf "$RESGATE/2026-12-04"
criar_dia 2026-12-04 '.dia = "2026-12-01"'
migrar "$RESGATE/2026-12-04"
recusa "o manifesto de outro dia" "a pasta $RESGATE/2026-12-04 é do dia 2026-12-04, mas o manifesto dela é de 2026-12-01"
rm -rf "$RESGATE/2026-12-04"
echo '{"bancos": "x"}' >"$T/vazia/manifesto.json"
migrar "$T/vazia"
recusa "manifesto fora do formato" "não é um manifesto do genesis-backup"
mv "$GOOGLE" "$GOOGLE.guardado"
migrar "$RESGATE"
recusa "sem o genesis-google.env e sem o genesis-servicos.env" "falta o $GOOGLE"
mv "$GOOGLE.guardado" "$GOOGLE"
echo 'DATABASE_URL=postgres://genesis:x@genesis-postgres:5432/genesis_control' >"$SERVICOS"
migrar "$RESGATE"
grep -qF "o $SERVICOS já existe e não foi gerado pelo migrar-banco" <<<"$SAIDA" && [ "$CODIGO" = 1 ] ||
  falha "o genesis-servicos.env de outra origem deveria recusar: $SAIDA"
! grep -qE '^(stop|compose .* (up|run --rm))' "$DUBLE/chamadas" || falha "o genesis-servicos.env de outra origem mexeu em algo"
rm -f "$SERVICOS"
mkdir -p "$DUBLE/volumes/genesis-postgres-dados/18/docker"
touch "$DUBLE/volumes/genesis-postgres-dados/18/docker/PG_VERSION"
migrar "$RESGATE"
recusa "o volume do banco já com um banco" "o volume genesis-postgres-dados já tem um banco e falta o $SERVICOS"
rm -rf "$DUBLE/volumes/genesis-postgres-dados/18"
mv "$SEGREDOS/genesis-armazenamento.env" "$T/armazenamento.guardado"
migrar "$RESGATE"
recusa "sem o genesis-armazenamento.env" "faltam o genesis-postgres.env ou o genesis-armazenamento.env: rode antes bash $P/releases/v2/instalar.sh"
mv "$T/armazenamento.guardado" "$SEGREDOS/genesis-armazenamento.env"
touch "$DUBLE/sem-volume"
migrar "$RESGATE"
recusa "sem os volumes" "falta o volume genesis-postgres-dados"
rm -f "$DUBLE/sem-volume"
[ "$(sha "$GOOGLE")" = "$SHA_GOOGLE" ] || falha "as recusas mudaram o genesis-google.env"
[ -z "$(ls -A "$DUBLE/bancos")" ] && [ ! -e "$P/.migrar-banco" ] || falha "as recusas criaram banco ou a pasta de preparo"
confere "recusas do passo 1 sem mudar nada: sem pasta, não root, fora da release, versão do Cloud SQL, pasta ou manifesto ruins (sha256, caminho, falhas, sem o controle, outro dia, formato), sem os segredos, o genesis-servicos.env de outra origem, o volume com um banco, sem os volumes"

# --- A falha no meio (a restauração de uma empresa) ------------------------------------------------------------------
touch "$DUBLE/restaurar-falha-genesis_emp_1002"
migrar "$RESGATE"
[ "$CODIGO" = 1 ] || falha "a restauração que falha deveria parar a migração (saída 1): $SAIDA"
grep -qF "usando a do dia 2026-12-03 (a mais recente com o manifesto.json)" <<<"$SAIDA" || falha "a pasta-mãe sem o dia escolhido: $SAIDA"
grep -qF "a restauração de genesis_emp_1002 falhou (saída 1; a mensagem do genesis-backup está acima)" <<<"$SAIDA" &&
  grep -qF "rode de novo o mesmo comando (bash $P/releases/v2/implantar.sh migrar-banco $RESGATE): ele continua por genesis_emp_1002" <<<"$SAIDA" ||
  falha "a falha da restauração sem a instrução de rodar de novo: $SAIDA"
# O __rest pode ter sobrado (aqui sobra): a mensagem não afirma que ele foi apagado.
grep -qF "se sobrou o banco temporário genesis_emp_1002__rest, a próxima execução o apaga antes de recomeçar" <<<"$SAIDA" &&
  ! grep -qF "foi apagado" <<<"$SAIDA" || falha "a falha da restauração não deveria afirmar o estado do __rest: $SAIDA"
sem_segredo "a migração que parou no meio"
# O genesis-servicos.env: a marca, o DATABASE_URL de antes com o host novo (sem o sslmode, com o outro parâmetro), o
# RustFS e o endpoint público.
[ -s "$SERVICOS" ] && [ "$(stat -c %a "$SERVICOS")" = 600 ] || falha "o genesis-servicos.env não foi gerado com 600"
head -n 1 "$SERVICOS" | grep -q '^# genesis-servicos.env gerado pelo implantar.sh migrar-banco em ' ||
  falha "o genesis-servicos.env sem a marca na primeira linha: $(head -n 1 "$SERVICOS")"
sed -n 2p "$SERVICOS" | grep -q '^# dia das cópias: 2026-12-03 ' ||
  falha "o genesis-servicos.env sem o dia das cópias na segunda linha: $(sed -n 2p "$SERVICOS")"
esperado="postgres://genesis:$SENHA_URL@genesis-postgres:5432/genesis_control?application_name=genesis"
[ "$(sed -n 's/^DATABASE_URL=//p' "$SERVICOS")" = "$esperado" ] ||
  falha "o DATABASE_URL deveria ser o de antes (como escrito) com o host genesis-postgres e sem o sslmode: $(sed -n 's/^DATABASE_URL=//p' "$SERVICOS")"
for linha in ARMAZENAMENTO_ENDPOINT=http://genesis-armazenamento:9000 ARMAZENAMENTO_REGIAO=us-east-1 \
  ARMAZENAMENTO_BUCKET=genesis-arquivos ARMAZENAMENTO_CHAVE_ACESSO=genesis-api ARMAZENAMENTO_CAMINHO=true \
  ARMAZENAMENTO_ENDPOINT_PUBLICO=https://erp.exemplo.com.br; do
  grep -qxF "$linha" "$SERVICOS" || falha "o genesis-servicos.env sem '${linha%%=*}' certo"
done
# BV-B8: a chave própria da API (um segredo novo), nunca a chave raiz do RustFS.
SECRETA_API=$(sed -n 's/^ARMAZENAMENTO_CHAVE_SECRETA=//p' "$SERVICOS")
[[ $SECRETA_API =~ ^[0-9a-f]{64}$ ]] && [ "$SECRETA_API" != "$SECRETA_RUSTFS" ] ||
  falha "o genesis-servicos.env deveria ter a chave própria da API, não a raiz do RustFS"
! grep -q genesis0011223344556677 "$SERVICOS" || falha "o genesis-servicos.env levou a chave raiz do RustFS"
! grep -q -e CLOUDSQL -e googleapis "$SERVICOS" || falha "o genesis-servicos.env levou algo do Google"
[ "$(sha "$GOOGLE")" = "$SHA_GOOGLE" ] || falha "a migração mudou o genesis-google.env"
SHA_SERVICOS=$(sha "$SERVICOS")
RESTO_SERVICOS=$(tail -n +2 "$SERVICOS")
# A ordem até a falha, e a role com a senha decodificada.
ordem=$(grep -E '^stop |^compose .*up -d --wait --wait-timeout [0-9]+ genesis-postgres genesis-armazenamento$|^exec -i genesis-postgres psql |garantir-bucket$| restaurar 2026-12-03 ' \
  "$DUBLE/chamadas" | sed -E 's/^stop (.*)/parar:\1/; s/^compose .* up .*/subir-banco/; s/^exec .*/psql/; s/.*garantir-bucket$/bucket/; s/.* restaurar 2026-12-03 ([a-z0-9_]+) .*/restaurar:\1/' |
  awk '$0 != "psql" || anterior != "psql" { print } { anterior = $0 }' | paste -sd' ')
[ "$ordem" = 'parar:genesis-api parar:genesis-backup subir-banco psql bucket psql restaurar:genesis_control psql restaurar:genesis_emp_1001 psql restaurar:genesis_emp_1002' ] ||
  falha "ordem até a falha: $ordem"
grep -q -- "run --rm --no-deps -T -v $P/.migrar-banco:/resgate:ro genesis-backup restaurar 2026-12-03 genesis_control --pasta /resgate$" "$DUBLE/chamadas" ||
  falha "a restauração deveria montar a pasta de preparo só leitura num container avulso: $(grep restaurar "$DUBLE/chamadas")"
grep -qx "chown -R 70:70 $P/.migrar-banco" "$DUBLE/chamadas" || falha "a pasta de preparo deveria ser do usuário 70"
grep -qF "create role \"genesis\" login createdb createrole password 's+n+h\\a''x''y:z';" "$DUBLE/sql" ||
  falha "a role deveria nascer com a senha de antes, decodificada: $(grep 'create role' "$DUBLE/sql")"
! grep -q -e migrar-controle -e copiar-bucket -e 'update servidores_banco' "$DUBLE/chamadas" "$DUBLE/sql" ||
  falha "depois da falha não deveria seguir (host, cópia, migrações)"
[ ! -e "$P/.migrar-banco" ] || falha "a pasta de preparo ficou depois da falha"
[ -e "$DUBLE/bancos/genesis_control" ] && [ -e "$DUBLE/bancos/genesis_emp_1001" ] && [ -e "$DUBLE/bancos/genesis_emp_1002__rest" ] ||
  falha "o estado do banco depois da falha: $(ls "$DUBLE/bancos")"
[ "$(cat "$P/versoes/atual")" = v1 ] && [ ! -e "$P/versoes/migracao-banco" ] || falha "a falha registrou versão ou migração"
confere "falha no meio: o genesis-servicos.env (a marca, a URL de antes com o host novo, sem o sslmode, o RustFS com a chave própria da API, o endpoint público, 600) e o genesis-google.env intacto; a API e o backup antigos parados, banco no ar, a role com a senha de antes, o bucket, o controle primeiro; para na empresa que falhou, com a instrução"

# O `implantar` recusa a migração pela metade (o MIGRANDO do ambiente não fura a trava) e o `estado` avisa.
rodar "$P/releases/v2/implantar.sh" implantar v2
grep -qF "migração do banco pela metade" <<<"$SAIDA" && [ "$CODIGO" = 1 ] ||
  falha "o implantar com a migração pela metade deveria recusar: $SAIDA"
! grep -qE '^compose ' "$DUBLE/chamadas" || falha "a recusa da migração pela metade subiu algo"
CODIGO=0
SAIDA=$(MIGRANDO=1 bash "$P/releases/v2/implantar.sh" implantar v2 2>&1) || CODIGO=$?
grep -qF "migração do banco pela metade" <<<"$SAIDA" && [ "$CODIGO" = 1 ] || falha "o MIGRANDO=1 do ambiente furou a trava: $SAIDA"
rodar "$P/releases/v2/implantar.sh" estado
grep -qF "migração do banco pela metade" <<<"$SAIDA" || falha "o estado deveria avisar a migração pela metade: $SAIDA"
confere "a migração pela metade: o implantar recusa sem subir nada (nem com MIGRANDO=1 no ambiente) e o estado avisa"

# A retomada com as cópias de outro dia recusa sem mudar nada: os bancos prontos (de 03/12) seriam pulados e as outras
# empresas viriam de 02/12.
rm -f "$DUBLE/restaurar-falha-genesis_emp_1002"
recusa_retomada() {
  [ "$CODIGO" = 1 ] || falha "$1: esperava a saída 1, veio $CODIGO: $SAIDA"
  grep -qF -- "$2" <<<"$SAIDA" || falha "$1: sem a mensagem '$2': $SAIDA"
  ! grep -qE '^(stop|compose .* (up|run --rm))' "$DUBLE/chamadas" || falha "$1: mexeu em algo: $(cat "$DUBLE/chamadas")"
  [ "$(sha "$SERVICOS")" = "$SHA_SERVICOS" ] || falha "$1: mudou o genesis-servicos.env"
  [ "$(cat "$P/versoes/atual")" = v1 ] && [ ! -e "$P/versoes/migracao-banco" ] || falha "$1: mudou a versão ou registrou a migração"
  sem_segredo "$1"
}
migrar "$RESGATE/2026-12-02"
recusa_retomada "a retomada com a pasta de outro dia" "esta migração começou com as cópias de 2026-12-03 (gravado no $SERVICOS) e a pasta $RESGATE/2026-12-02 é de 2026-12-02"
grep -qF "Nada foi mudado. Rode com a pasta daquele dia (bash $P/releases/v2/implantar.sh migrar-banco <pasta do resgate>/2026-12-03" <<<"$SAIDA" ||
  falha "a recusa do outro dia sem o comando certo: $SAIDA"
# Um dia mais novo aparece na pasta-mãe: ela continua pelo dia da primeira execução (a segunda execução, abaixo).
criar_dia 2026-12-04
confere "a retomada com as cópias de outro dia recusa sem mudar nada, com o dia gravado no genesis-servicos.env"

# --- A segunda execução continua ------------------------------------------------------------------------------------
# Pela pasta-mãe (com o dia 2026-12-04 mais novo) e com a cópia dos arquivos que termina com falha (saída 1) no caminho
# do --env-from-file (o da VPS). E como uma migração começada pela versão de antes do BV-B8, que gravou no
# genesis-servicos.env a chave raiz do RustFS: a retomada (passo 3) troca só essas duas linhas pela chave própria da API.
sed -i -e 's/^ARMAZENAMENTO_CHAVE_ACESSO=.*/ARMAZENAMENTO_CHAVE_ACESSO=genesis0011223344556677/' \
  -e "s/^ARMAZENAMENTO_CHAVE_SECRETA=.*/ARMAZENAMENTO_CHAVE_SECRETA=$SECRETA_RUSTFS/" "$SERVICOS"
RESTO_SEM_CHAVES=$(tail -n +2 "$SERVICOS" | grep -v '^ARMAZENAMENTO_CHAVE_')
: >"$DUBLE/sql"
: >"$DUBLE/sql-bancos"
: >"$DUBLE/restauracoes"
echo 1 >"$DUBLE/copia-saida"
rm -f "$DUBLE/chave-no-bucket"
migrar "$RESGATE"
[ "$CODIGO" = 0 ] || falha "a segunda execução deveria terminar: $SAIDA"
sem_segredo "a segunda execução"
grep -qF "o $SERVICOS é de uma execução anterior desta migração: continuando com ele" <<<"$SAIDA" ||
  falha "a segunda execução deveria continuar com o genesis-servicos.env: $SAIDA"
grep -qF "pasta do resgate $RESGATE: usando a do dia 2026-12-03 (o da primeira execução desta migração)" <<<"$SAIDA" ||
  falha "a pasta-mãe deveria continuar pelo dia da primeira execução, não pelo mais novo: $SAIDA"
! grep -q ' restaurar 2026-12-04 ' "$DUBLE/chamadas" || falha "a segunda execução usou as cópias do dia mais novo"
[ "$(tail -n +2 "$SERVICOS" | grep -v '^ARMAZENAMENTO_CHAVE_')" = "$RESTO_SEM_CHAVES" ] &&
  [ "$(tail -n +2 "$SERVICOS" | grep -v '^ARMAZENAMENTO_CHAVE_')" = "$(grep -v '^ARMAZENAMENTO_CHAVE_' <<<"$RESTO_SERVICOS")" ] ||
  falha "a segunda execução mudou o genesis-servicos.env além da primeira linha e das chaves da API"
grep -qF "as ARMAZENAMENTO_CHAVE_* do $SERVICOS eram a chave raiz do RustFS: agora são a chave própria da API (genesis-api" <<<"$SAIDA" ||
  falha "a retomada de uma migração de antes do BV-B8 deveria trocar a chave raiz pela da API: $SAIDA"
SECRETA_API2=$(sed -n 's/^ARMAZENAMENTO_CHAVE_SECRETA=//p' "$SERVICOS")
grep -qx 'ARMAZENAMENTO_CHAVE_ACESSO=genesis-api' "$SERVICOS" && [[ $SECRETA_API2 =~ ^[0-9a-f]{64}$ ]] &&
  [ "$SECRETA_API2" != "$SECRETA_RUSTFS" ] && [ "$(grep -c '^ARMAZENAMENTO_CHAVE_' "$SERVICOS")" = 2 ] ||
  falha "a retomada deveria deixar a chave própria da API no genesis-servicos.env"
! grep -qF -e "$SECRETA_API" -e "$SECRETA_API2" <<<"$SAIDA" || falha "o segredo da API apareceu na saída"
# A troca vem antes do bucket (o garantir-bucket cria o usuário da API com o segredo novo): o arquivo que ele lê já
# tem a chave própria da API, não a raiz.
grep -q 'garantir-bucket$' "$DUBLE/chamadas" && [ "$(head -n 1 "$DUBLE/chave-no-bucket" 2>/dev/null)" = genesis-api ] ||
  falha "a segunda execução deveria garantir o bucket com a chave própria da API já no genesis-servicos.env (a troca antes do garantir-bucket), não com: $(head -n 1 "$DUBLE/chave-no-bucket" 2>/dev/null)"
# No fim, a marca dá lugar à linha da migração concluída (a cópia do cofre não traz a trava para uma VPS refeita).
head -n 1 "$SERVICOS" | grep -q '^# genesis-servicos.env da migração do Cloud SQL (implantar.sh migrar-banco), concluída em .*, com as cópias de 2026-12-03\.$' ||
  falha "o genesis-servicos.env deveria trocar a marca pela migração concluída: $(head -n 1 "$SERVICOS")"
[ "$(stat -c %a "$SERVICOS")" = 600 ] && [ ! -e "$SERVICOS.novo" ] || falha "o genesis-servicos.env reescrito sem 600 (ou sobrou o .novo)"
grep -qF "a cópia dos arquivos terminou com falha (saída 1; o motivo de cada um está acima). O resto da migração segue" <<<"$SAIDA" ||
  falha "a cópia com a saída 1 (pelo --env-from-file) deveria só avisar: $SAIDA"
for b in genesis_control genesis_emp_1001; do
  grep -qF "$b já existe no genesis-postgres (restaurado numa execução anterior): pulado" <<<"$SAIDA" ||
    falha "a segunda execução deveria pular $b: $SAIDA"
done
[ "$(paste -sd' ' "$DUBLE/restauracoes")" = genesis_emp_1002 ] ||
  falha "só a genesis_emp_1002 (o __rest não conta) deveria ser restaurada: $(paste -sd' ' "$DUBLE/restauracoes")"
[ -e "$DUBLE/bancos/genesis_emp_1002" ] && [ ! -e "$DUBLE/bancos/genesis_emp_1002__rest" ] || falha "a genesis_emp_1002 não ficou restaurada"
# A ordem do resto: a empresa, o host no controle, a cópia, as migrações, a troca e o primeiro backup.
ordem=$(grep -E ' restaurar 2026-12-03 |copiar-bucket$|migrar-controle|migrar-empresas|--remove-orphans genesis-postgres genesis-armazenamento genesis-api genesis-web genesis-backup$|genesis-backup genesis-backup agora$|^exec -i genesis-postgres psql .* -d genesis_control ' \
  "$DUBLE/chamadas" | sed -E 's/.* restaurar 2026-12-03 ([a-z0-9_]+) .*/restaurar:\1/; s/.*copiar-bucket$/copiar/; s/.*migrar-controle.*/migrar-controle/; s/.*migrar-empresas.*/migrar-empresas/; s/.*--remove-orphans.*/subir-tudo/; s/.*genesis-backup agora$/backup/; s/^exec .*/psql-controle/' |
  awk '$0 != "psql-controle" || anterior != "psql-controle" { print } { anterior = $0 }' | paste -sd' ')
[ "$ordem" = 'restaurar:genesis_emp_1002 psql-controle copiar migrar-controle migrar-empresas subir-tudo backup' ] ||
  falha "ordem da segunda execução: $ordem"
grep -qF "with corrigidas as (update servidores_banco set host = 'genesis-postgres', porta = 5432 where host = 'genesis-cloudsql-proxy' and excluido_em is null returning 1) select count(*) from corrigidas;" "$DUBLE/sql" ||
  falha "a correção do host em servidores_banco: $(grep servidores_banco "$DUBLE/sql")"
grep -qF "servidores_banco: 1 linha(s) de genesis-cloudsql-proxy passaram para genesis-postgres:5432" <<<"$SAIDA" ||
  falha "a correção do host sem a contagem: $SAIDA"
# As ORIGEM_* por arquivo 600, o texto do genesis-google.env como está escrito; o arquivo apagado depois.
grep -q -- "run --rm --no-deps -T --env-from-file $P/.origem-copia\.[A-Za-z0-9]* genesis-backup copiar-bucket$" "$DUBLE/chamadas" ||
  falha "a cópia deveria ler as ORIGEM_* de um arquivo (--env-from-file): $(grep copiar-bucket "$DUBLE/chamadas")"
[ "$(cat "$DUBLE/origem-modo")" = 600 ] || falha "o arquivo das ORIGEM_* deveria ser 600: $(cat "$DUBLE/origem-modo")"
diff <(printf '%s\n' ORIGEM_ENDPOINT=https://storage.googleapis.com ORIGEM_REGIAO=southamerica-east1 \
  ORIGEM_BUCKET=bucket-do-google-teste "ORIGEM_CHAVE_ACESSO=$ACESSO_GOOGLE" "ORIGEM_CHAVE_SECRETA=$SECRETA_GOOGLE" \
  ORIGEM_CAMINHO=true) "$DUBLE/origem-recebida" >/dev/null || falha "as ORIGEM_* recebidas: $(cat "$DUBLE/origem-recebida")"
[ -z "$(find "$P" -maxdepth 1 -name '.origem-copia.*' -o -maxdepth 1 -name '.saida-copia.*')" ] ||
  falha "os temporários da cópia ficaram: $(ls -A "$P")"
[ "$(cat "$P/versoes/atual")" = v2 ] && [ "$(cat "$P/versoes/anterior")" = v1 ] || falha "a versão v2 não foi registrada"
grep -q ' versão v2, cópias de 2026-12-03$' "$P/versoes/migracao-banco" || falha "a migração não foi registrada: $(cat "$P/versoes/migracao-banco" 2>/dev/null)"
[ ! -e "$P/.migrar-banco" ] || falha "a pasta de preparo ficou depois da migração"
grep -qF "Arquivos: 3 copiado(s) (300 bytes), 1 pulado(s)" <<<"$SAIDA" || falha "o resumo sem a cópia dos arquivos: $SAIDA"
grep -qF "restaurados agora: genesis_emp_1002; já estavam de uma execução anterior: genesis_control genesis_emp_1001" <<<"$SAIDA" ||
  falha "o resumo sem os bancos: $SAIDA"
grep -qF "genesis_emp_1001  8 MB" <<<"$SAIDA" || falha "o resumo sem os tamanhos: $SAIDA"
grep -qF "último backup: ok" <<<"$SAIDA" || falha "sem o estado do backup no fim: $SAIDA"
confere "a segunda execução continua: o mesmo genesis-servicos.env (a chave raiz de uma migração de antes do BV-B8 trocada pela da API, só essas duas linhas), os bancos prontos pulados (o __rest não conta), o host do controle, a cópia com as ORIGEM_* por arquivo 600 (apagado depois), as migrações, a troca, o registro, o primeiro backup e o resumo"

# --- Concluída ------------------------------------------------------------------------------------------------------
migrar "$RESGATE"
grep -qF "a migração do Cloud SQL já foi concluída" <<<"$SAIDA" && [ "$CODIGO" = 1 ] ||
  falha "rodar de novo depois de concluída deveria recusar: $SAIDA"
! grep -qE '^(stop|compose .* (up|run --rm))' "$DUBLE/chamadas" || falha "a recusa da migração concluída mexeu em algo"
rodar "$P/releases/v2/implantar.sh" implantar v2
[ "$CODIGO" = 0 ] || falha "depois da migração o implantar deveria voltar ao normal: $SAIDA"
rodar "$P/releases/v2/implantar.sh" estado
grep -qF "Migração do Cloud SQL: concluída em " <<<"$SAIDA" || falha "o estado deveria dizer a migração concluída: $SAIDA"
# Uma VPS refeita, com o genesis-servicos.env do cofre (o do fim da migração) e sem o versoes/migracao-banco: nada trava.
rm -f "$P/versoes/migracao-banco"
rodar "$P/releases/v2/implantar.sh" implantar v2
[ "$CODIGO" = 0 ] || falha "sem o versoes/migracao-banco, o genesis-servicos.env do fim da migração não deveria travar: $SAIDA"
rodar "$P/releases/v2/implantar.sh" estado
! grep -qF "pela metade" <<<"$SAIDA" || falha "o estado não deveria avisar a migração pela metade: $SAIDA"
migrar "$RESGATE"
grep -qF "o $SERVICOS já existe e não foi gerado pelo migrar-banco" <<<"$SAIDA" && [ "$CODIGO" = 1 ] ||
  falha "o migrar-banco numa VPS refeita deveria recusar (nada a migrar): $SAIDA"
confere "a migração concluída: rodar de novo recusa sem mexer em nada; o implantar volta ao normal e o estado diz quando; sem o versoes/migracao-banco (VPS refeita, o genesis-servicos.env do cofre) nada trava"

# --- A pasta do dia, --sem-arquivos e outro host no DATABASE_URL ------------------------------------------------------
# O host antigo de servidores_banco sai do DATABASE_URL do genesis-google.env (não do padrão genesis-cloudsql-proxy).
preparar_vps
sed -i 's/@genesis-cloudsql-proxy:5432/@cloudsql-proxy-teste:5432/' "$GOOGLE"
migrar "$RESGATE/2026-12-02" --sem-arquivos
[ "$CODIGO" = 0 ] || falha "a migração pela pasta do dia com --sem-arquivos: $SAIDA"
! grep -qF "usando a do dia" <<<"$SAIDA" || falha "a pasta do dia não deveria escolher outro"
[ "$(paste -sd' ' "$DUBLE/restauracoes")" = 'genesis_control genesis_emp_1001 genesis_emp_1002' ] ||
  falha "a restauração pela pasta do dia: $(paste -sd' ' "$DUBLE/restauracoes")"
grep -q ' restaurar 2026-12-02 genesis_control ' "$DUBLE/chamadas" || falha "deveria restaurar o dia 2026-12-02"
! grep -q copiar-bucket "$DUBLE/chamadas" || falha "o --sem-arquivos copiou os arquivos"
grep -qF "Arquivos: não copiados (--sem-arquivos)" <<<"$SAIDA" || falha "o resumo sem o --sem-arquivos: $SAIDA"
grep -qF "update servidores_banco set host = 'genesis-postgres', porta = 5432 where host = 'cloudsql-proxy-teste' and excluido_em is null" "$DUBLE/sql" ||
  falha "o host antigo deveria vir do DATABASE_URL: $(grep servidores_banco "$DUBLE/sql")"
grep -qF "servidores_banco: 1 linha(s) de cloudsql-proxy-teste passaram para genesis-postgres:5432" <<<"$SAIDA" ||
  falha "a correção do host sem o host do DATABASE_URL: $SAIDA"
grep -q '^DATABASE_URL=postgres://genesis:.*@genesis-postgres:5432/genesis_control' "$SERVICOS" || falha "o DATABASE_URL novo sem o host genesis-postgres"
sem_segredo "a pasta do dia com --sem-arquivos"
confere "a pasta do dia direto, o --sem-arquivos (nada copiado, dito no resumo) e o host antigo lido do DATABASE_URL"

# --- Compose sem o --env-from-file e a origem que não responde ---------------------------------------------------------
preparar_vps
touch "$DUBLE/sem-env-from-file"
echo 3 >"$DUBLE/copia-saida"
migrar "$RESGATE"
[ "$CODIGO" = 0 ] || falha "a origem que não responde deveria só avisar: $SAIDA"
grep -qF "o bucket do Google não respondeu: as fotos dos produtos e os XMLs antigos ficam para enviar de novo pelo ERP" <<<"$SAIDA" ||
  falha "sem o aviso da origem fora: $SAIDA"
grep -qF "Arquivos: não copiados (o bucket do Google não respondeu)" <<<"$SAIDA" || falha "o resumo sem a origem fora: $SAIDA"
grep -q -- 'run --rm --no-deps -T -e ORIGEM_ENDPOINT -e ORIGEM_REGIAO -e ORIGEM_BUCKET -e ORIGEM_CHAVE_ACESSO -e ORIGEM_CHAVE_SECRETA -e ORIGEM_CAMINHO genesis-backup copiar-bucket$' "$DUBLE/chamadas" ||
  falha "sem o --env-from-file, as ORIGEM_* deveriam ir pelo nome (-e NOME): $(grep copiar-bucket "$DUBLE/chamadas")"
diff <(printf '%s\n' ORIGEM_BUCKET=bucket-do-google-teste ORIGEM_CAMINHO=true "ORIGEM_CHAVE_ACESSO=$ACESSO_GOOGLE" \
  "ORIGEM_CHAVE_SECRETA=$SECRETA_GOOGLE" ORIGEM_ENDPOINT=https://storage.googleapis.com ORIGEM_REGIAO=southamerica-east1) \
  "$DUBLE/origem-recebida" >/dev/null || falha "as ORIGEM_* pelo ambiente: $(cat "$DUBLE/origem-recebida")"
sem_segredo "o Compose sem o --env-from-file"
[ "$(cat "$P/versoes/atual")" = v2 ] && [ -s "$P/versoes/migracao-banco" ] || falha "a migração com a origem fora não terminou"
confere "o Compose sem o --env-from-file: as ORIGEM_* pelo ambiente (-e NOME), nunca na linha de comando; a origem que não responde só avisa e a migração termina"

# --- Outro servidor ativo em servidores_banco; a origem que não responde pelo --env-from-file -------------------------
preparar_vps
echo 'extra (10.0.0.9:5432)' >"$DUBLE/outros-servidores"
echo 3 >"$DUBLE/copia-saida"
for vez in primeira segunda; do
  migrar "$RESGATE"
  [ "$CODIGO" = 1 ] || falha "outro servidor ativo ($vez vez) deveria parar no passo 5: $SAIDA"
  grep -qF "servidores_banco tem servidor(es) ativo(s) fora do genesis-postgres: extra (10.0.0.9:5432). A migração parou aqui, antes dos arquivos e da implantação" <<<"$SAIDA" ||
    falha "a recusa do outro servidor ($vez vez) sem o servidor: $SAIDA"
  grep -qF "echo \"select nome, host, porta from servidores_banco where excluido_em is null\" | docker exec -i genesis-postgres psql -U postgres -d genesis_control" <<<"$SAIDA" ||
    falha "a recusa do outro servidor sem o comando que funciona com o genesis-backup parado: $SAIDA"
  ! grep -qF 'implantar.sh backup psql' <<<"$SAIDA" || falha "a recusa do outro servidor manda usar o backup (parado nesse momento)"
  ! grep -q -e copiar-bucket -e migrar-controle -e migrar-empresas "$DUBLE/chamadas" || falha "a recusa do outro servidor seguiu adiante"
  [ "$(cat "$P/versoes/atual")" = v1 ] && [ ! -e "$P/versoes/migracao-banco" ] || falha "a recusa do outro servidor registrou versão ou migração"
done
migrar "$RESGATE" --manter-outros-servidores
[ "$CODIGO" = 0 ] || falha "com --manter-outros-servidores a migração deveria terminar: $SAIDA"
grep -qF "servidores_banco mantém servidor(es) ativo(s) fora do genesis-postgres (--manter-outros-servidores): extra (10.0.0.9:5432)" <<<"$SAIDA" ||
  falha "o --manter-outros-servidores sem o aviso: $SAIDA"
grep -q -- "run --rm --no-deps -T --env-from-file $P/.origem-copia\.[A-Za-z0-9]* genesis-backup copiar-bucket$" "$DUBLE/chamadas" ||
  falha "a cópia deveria ir pelo --env-from-file: $(grep copiar-bucket "$DUBLE/chamadas")"
grep -qF "o bucket do Google não respondeu: as fotos dos produtos e os XMLs antigos ficam para enviar de novo pelo ERP" <<<"$SAIDA" ||
  falha "a saída 3 pelo --env-from-file sem o aviso da origem fora: $SAIDA"
grep -qF "Arquivos: não copiados (o bucket do Google não respondeu)" <<<"$SAIDA" || falha "o resumo sem a origem fora (--env-from-file): $SAIDA"
[ "$(cat "$P/versoes/atual")" = v2 ] && [ -s "$P/versoes/migracao-banco" ] || falha "a migração com --manter-outros-servidores não terminou"
sem_segredo "outro servidor ativo"
confere "outro servidor ativo em servidores_banco: para no passo 5 (antes dos arquivos e da implantação) a cada execução, com um comando que funciona nesse momento; --manter-outros-servidores só avisa; a origem que não responde pelo --env-from-file só avisa"

# --- Recomeçar de outro dia; o restaurar morto à força ----------------------------------------------------------------
preparar_vps
echo 137 >"$DUBLE/restaurar-falha-genesis_emp_1001"
migrar "$RESGATE/2026-12-03"
[ "$CODIGO" = 1 ] || falha "o restaurar morto à força deveria parar a migração: $SAIDA"
grep -qF "a restauração de genesis_emp_1001 falhou (saída 137; o container do restaurar foi encerrado à força" <<<"$SAIDA" &&
  grep -qF "se sobrou o banco temporário genesis_emp_1001__rest, a próxima execução o apaga antes de recomeçar" <<<"$SAIDA" ||
  falha "o restaurar morto à força sem a mensagem certa: $SAIDA"
rm -f "$DUBLE/restaurar-falha-genesis_emp_1001"
: >"$DUBLE/restauracoes"
migrar "$RESGATE/2026-12-02" --recomecar-outro-dia
[ "$CODIGO" = 1 ] || falha "recomeçar com o banco da primeira execução no genesis-postgres deveria recusar: $SAIDA"
grep -qF "para recomeçar com as cópias de 2026-12-02, os bancos restaurados com as de 2026-12-03 têm de ser apagados antes: genesis_control. Nada foi restaurado" <<<"$SAIDA" ||
  falha "a recusa do recomeço sem os bancos a apagar: $SAIDA"
[ ! -s "$DUBLE/restauracoes" ] || falha "a recusa do recomeço restaurou algo: $(cat "$DUBLE/restauracoes")"
sed -n 2p "$SERVICOS" | grep -q '^# dia das cópias: 2026-12-03 ' || falha "a recusa do recomeço mudou o dia gravado: $(sed -n 2p "$SERVICOS")"
# O dono apaga o banco da primeira execução (o __rest da empresa que morreu fica: o restaurar o apaga).
rm -f "$DUBLE/bancos/genesis_control"
migrar "$RESGATE/2026-12-02" --recomecar-outro-dia
[ "$CODIGO" = 0 ] || falha "o recomeço de outro dia deveria terminar: $SAIDA"
grep -qF "recomeçando com as cópias de 2026-12-02 (a primeira execução usou as de 2026-12-03; --recomecar-outro-dia)" <<<"$SAIDA" ||
  falha "o recomeço sem dizer os dias: $SAIDA"
[ "$(paste -sd' ' "$DUBLE/restauracoes")" = 'genesis_control genesis_emp_1001 genesis_emp_1002' ] &&
  ! grep -q ' restaurar 2026-12-03 ' "$DUBLE/chamadas" || falha "o recomeço deveria restaurar tudo de 2026-12-02: $(grep restaurar "$DUBLE/chamadas")"
grep -q ' versão v2, cópias de 2026-12-02$' "$P/versoes/migracao-banco" || falha "o registro do recomeço: $(cat "$P/versoes/migracao-banco")"
head -n 1 "$SERVICOS" | grep -q 'concluída em .*, com as cópias de 2026-12-02\.$' && sed -n 2p "$SERVICOS" | grep -q '^# dia das cópias: 2026-12-02 ' ||
  falha "o genesis-servicos.env do recomeço: $(head -n 2 "$SERVICOS")"
sem_segredo "o recomeço de outro dia"
confere "o restaurar morto à força (saída 137) não afirma o __rest apagado; --recomecar-outro-dia recusa com os bancos da primeira execução e, sem eles, recomeça tudo do outro dia"

printf '\n\033[1;32mtestar-migrar-banco.sh OK.\033[0m\n'
