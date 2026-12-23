#!/usr/bin/env bash
# Testes de unidade do genesis-backup.sh (I1b; README de infra/producao › Backup), sem Docker, banco nem bucket: o
# script é carregado com `source` (só as funções) e o `s3`, o `pg_dump` e a lista de bancos viram dublês. O bucket
# dublê guarda versões como o GCS com versionamento (sobrescrita e DELETE sem versão viram versão antiga) e deixa
# injetar falhas por método e chave. Cobre o que o teste local (testar-local.sh, com um S3 de verdade) não alcança:
#   - a senha do DATABASE_URL decodificada como o pg-connection-string da API (`+` literal, só %XX, `\` literal);
#   - `estado` distinguindo "não existe" (NoSuchKey) de bucket indisponível (403, rede);
#   - manifesto que não sobe = dia com falha no estado.json (com o último sucesso anterior, também quando o estado
#     anterior não pôde ser lido);
#   - retenção apagando todas as versões dos dias vencidos e as versões antigas do resto, com paginação, e uma falha
#     de DELETE aparecendo como falha (não como "apagado");
#   - banco-na-vps BV-B1 (com um servidor PostgreSQL dublê: `sql` e `pg_restore`): restaurar de uma pasta só leitura
#     (sem o bucket, nome e sha256 conferidos antes de criar qualquer banco), a restauração num banco temporário que
#     só ganha o nome final no RENAME do fim (falha, INT/TERM/HUP e o temporário que sobrou de um processo morto),
#     o banco que já existe com a saída 4 e o `todos` repetido dizendo os que faltam, o `garantir-bucket` (criação,
#     com a região no corpo, versionamento, ciclo de vida, idempotente) e o `copiar-bucket` (paginação, chaves com
#     espaço e acento, Content-Type inválido, sha256 em x-amz ou x-goog, pastas vazias, pula o igual, a origem em 403
#     ou sem rede com a saída 3, nada escrito na origem);
#   - banco-na-vps BV-B8 (a API de administração do RustFS e a chave da API como dublês): a chave raiz das RUSTFS_*
#     no lugar das ARMAZENAMENTO_*, a política genesis-api (o que deixa e o que nega), o usuário com o segredo fora
#     da linha de comando e do log, a conferência com a chave da API e as recusas (a chave da API igual à raiz, o
#     RustFS que recusa, a política que não pegou).
#
#   bash infra/producao/backup/testar-genesis-backup.sh
# Precisa de bash, jq, awk, flock e coreutils (o CI roda no ubuntu-latest). Com o node e as dependências do
# repositório instaladas (pnpm install), confere também a senha contra o pg-connection-string de verdade.
set -euo pipefail

# Os casos de INT da restauração precisam do SIGINT no padrão. Um bash que começa com ele ignorado (este teste num `&`
# de script não interativo, como o passo do verificar-local) não deixa pôr trap nele (POSIX): o teste recomeça com o
# SIGINT no padrão. O caso do SIGINT ignorado desde o início tem teste próprio (restaurar_pasta_sigint_ignorado).
if [ -n "$(trap -p INT)" ]; then
  [ -z "${GENESIS_TESTE_SIGINT_PADRAO:-}" ] || {
    echo 'FALHOU: o SIGINT continua ignorado depois do env --default-signal=INT' >&2
    exit 1
  }
  GENESIS_TESTE_SIGINT_PADRAO=1 exec env --default-signal=INT bash "${BASH_SOURCE[0]}" "$@"
fi

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RAIZ=$(cd "$AQUI/../../.." && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-backup-unidade.XXXXXX")
# A pasta do resgate fica só leitura num teste: a permissão volta antes de apagar.
trap 'chmod -R u+w "$T" 2>/dev/null; rm -rf "$T"' EXIT
mkdir -p "$T/tmp" "$T/trabalho" "$T/bucket" "$T/versoes" "$T/origem" "$T/origem-versoes" "$T/servidor"
export BACKUP_TMP=$T/tmp BACKUP_TRABALHO=$T/trabalho
export DATABASE_URL='postgres://genesis:x@genesis-cloudsql-proxy:5432/genesis_control'
export ARMAZENAMENTO_ENDPOINT=https://storage.googleapis.com ARMAZENAMENTO_REGIAO=auto ARMAZENAMENTO_BUCKET=teste
export ARMAZENAMENTO_CHAVE_ACESSO=GOOGteste ARMAZENAMENTO_CHAVE_SECRETA=segredo-de-teste ARMAZENAMENTO_CAMINHO=true
export BACKUP_RETENCAO_DIAS=14

# shellcheck source-path=SCRIPTDIR source=genesis-backup.sh
source "$AQUI/genesis-backup.sh"

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# --- Dublês -------------------------------------------------------------------------------------------------------

# Dois buckets dublês: o de destino (B/V, o das ARMAZENAMENTO_*) e o de origem do copiar-bucket (quando o $BASE do
# s3 é o $ORIGEM_BASE), cada um com as versões antigas numa pasta ao lado e os metadados (Content-Type, sha256) em
# <bucket>.meta. $T/sem-bucket = o bucket de destino ainda não existe (HEAD 404 até o PUT que o cria).
B=$T/bucket
V=$T/versoes

# FALHAS (e FALHAS_ORIGEM, para o bucket de origem): "MÉTODO|padrão|código" separados por espaço. O padrão é um glob
# da chave (vazio = uma operação no bucket, sem chave, como a listagem) ou, começando com `?`, da consulta (`?` sozinho
# = sem consulta, como a criação do bucket; `?lifecycle`); o código é HTTP, ou `rede` para sem resposta.
FALHAS=''
FALHAS_ORIGEM=''
PAGINA_VERSOES=3
PAGINA_CHAVES=''
falha_injetada() { # método chave consulta → código na saída
  local f resto padrao
  for f in $FALHAS; do
    resto=${f#*|}
    padrao=${resto%|*}
    [ "${f%%|*}" = "$1" ] || continue
    # shellcheck disable=SC2053 # o padrão é um glob de propósito.
    if [[ $padrao == \?* ]]; then
      [[ "?$3" == $padrao ]] || continue
    elif [ -z "$padrao" ]; then
      [ -z "$2" ] || continue
    else
      [[ $2 == $padrao ]] || continue
    fi
    echo "${f##*|}"
    return 0
  done
  return 1
}

# Contador em arquivo: o s3 roda também dentro de $(...).
nova_versao() {
  local n
  n=$(($(cat "$T/seq" 2>/dev/null || echo 0) + 1))
  echo "$n" >"$T/seq"
  echo "$((1000000 + n))"
}

# Torna a versão atual de uma chave uma versão antiga (como o GCS faz na sobrescrita e no DELETE sem versão).
arquivar() {
  [ -f "$B/$1" ] || return 0
  mkdir -p "$V/$1"
  mv "$B/$1" "$V/$1/$(cat "$B/$1.id")"
  rm -f "${B:?}/${1:?}.id"
}

# Uma chave por linha (as chaves de teste têm espaço, nunca quebra de linha).
chaves_atuais() { (cd "$B" && find . -type f ! -name '*.id' | sed 's|^\./||' | LC_ALL=C sort); }

lista_versoes() { # prefixo → chave<TAB>id<TAB>atual, por chave e versão
  local k v
  {
    chaves_atuais | while IFS= read -r k; do printf '%s\t%s\ttrue\n' "$k" "$(cat "$B/$k.id")"; done
    (cd "$V" && find . -type f | sed 's|^\./||') | while IFS= read -r v; do
      printf '%s\t%s\tfalse\n' "${v%/*}" "${v##*/}"
    done
  } | awk -F'\t' -v p="$1" 'index($1, p) == 1' | LC_ALL=C sort
}

# Põe um objeto num bucket dublê sem passar pelo s3 (o conteúdo da origem do copiar-bucket). O prefixo do cabeçalho
# do sha256 no GET: x-goog (o Google, padrão) ou x-amz (uma origem S3, como o RustFS ou o B2).
por_objeto() { # raiz chave conteúdo [tipo] [sha256] [x-goog|x-amz]
  mkdir -p "$(dirname "$1/$2")" "$(dirname "$1.meta/$2")"
  printf '%s' "$3" >"$1/$2"
  nova_versao >"$1/$2.id"
  printf '%s\t%s\t%s\n' "${4:-application/octet-stream}" "${5:-}" "${6:-x-goog}" >"$1.meta/$2"
}

# Um pedido assinado com a chave da API (o CURL_CFG_API do garantir_usuario_api, BV-B8), como o RustFS com a política
# genesis-api responde: HEAD num objeto de emp/ que não existe = 404; qualquer outro = 403. API_CODIGOS troca a
# resposta: "MÉTODO|glob da chave|consulta|código" separados por espaço (a política que não pegou, a chave errada).
API_CODIGOS=''
s3_como_api() {
  local metodo=$1 chave=$2 consulta=${3:-} w='' codigo f resto
  shift 3 || shift $#
  while [ $# -gt 0 ]; do
    case "$1" in
      -w) w=$2 && shift 2 ;;
      *) shift ;;
    esac
  done
  grep -q '^user = "genesis-api:segredo-da-api-de-teste"$' "$CURL_CFG" || falha "pedido como a API sem a chave da API: $(cat "$CURL_CFG")"
  echo "API $metodo $chave${consulta:+?$consulta}" >>"$T/chamadas"
  case "$metodo:$chave" in
    HEAD:emp/*) codigo=404 ;;
    *) codigo=403 ;;
  esac
  for f in $API_CODIGOS; do
    resto=${f#*|}
    # shellcheck disable=SC2053 # o padrão é um glob de propósito.
    [ "${f%%|*}" = "$metodo" ] && [[ $chave == ${resto%%|*} ]] && [ "$(cut -d'|' -f3 <<<"$f")" = "$consulta" ] || continue
    codigo=${f##*|}
  done
  [ -z "$w" ] || printf '%s' "$codigo"
  [ "$codigo" -lt 400 ] || return 22
}

# A API de administração do RustFS (BV-B8): registra a operação e guarda o corpo em $T/admin-<operação>. ADMIN_FALHA
# ("operação|código") faz a operação falhar. O segredo da API nunca pode ir na linha de comando.
ADMIN_FALHA=''
admin() {
  local metodo=$1 operacao=$2 nome
  shift 2
  [[ "$operacao $*" != *segredo-da-api-de-teste* && "$operacao $*" != *segredo-raiz-de-teste* ]] ||
    falha "segredo na linha de comando da API de administração: $operacao $*"
  grep -q '^user = "raizteste:segredo-raiz-de-teste"$' "$CURL_CFG" || falha "administração sem a chave raiz: $(cat "$CURL_CFG")"
  echo "ADMIN $metodo $operacao" >>"$T/chamadas"
  nome=${operacao%%\?*}
  while [ $# -gt 0 ]; do
    case "$1" in
      --data-binary) cp "${2#@}" "$T/admin-$nome" && shift 2 ;;
      *) shift ;;
    esac
  done
  MOTIVO_BUCKET=''
  if [ -n "$ADMIN_FALHA" ] && [ "${ADMIN_FALHA%|*}" = "$nome" ]; then
    MOTIVO_BUCKET="HTTP ${ADMIN_FALHA#*|} InvalidArgument: recusado (dublê)"
    return 1
  fi
}

s3() {
  local metodo=$1 chave consulta=${3:-} saida=- envio='' w='' codigo=200 corpo='' f despejo='' dados='' tipo=''
  local sha='' md5='' rotulo='' fonte=''
  if [ "${CURL_CFG:-}" = "$CURL_CFG_API" ]; then
    s3_como_api "$@"
    return
  fi
  # A chave chega codificada na URL (uri_chave): o bucket guarda a decodificada; a chamada fica registrada como veio.
  chave=$(decodificar_url "$2")
  if [ -n "${ORIGEM_BASE:-}" ] && [ "$BASE" = "$ORIGEM_BASE" ]; then
    local B=$T/origem V=$T/origem-versoes FALHAS=$FALHAS_ORIGEM
    rotulo='ORIGEM '
  fi
  echo "$rotulo$1 $2${3:+?$3}" >>"$T/chamadas"
  shift 3 || shift $#
  while [ $# -gt 0 ]; do
    case "$1" in
      -o) saida=$2 && shift 2 ;;
      -T) envio=$2 && shift 2 ;;
      -w) w=$2 && shift 2 ;;
      -D) despejo=$2 && shift 2 ;;
      --data-binary) dados=$2 && shift 2 ;;
      -I) shift ;;
      -H)
        # O GCS recusa um cabeçalho x-goog junto da assinatura x-amz do curl (400 ExcessHeaderValues).
        [[ $2 != [Xx]-[Gg][Oo][Oo][Gg]-* ]] || falha "cabeçalho $2 junto da assinatura x-amz: o GCS recusa (ExcessHeaderValues)"
        case "$2" in
          'Content-Type: '*) tipo=${2#Content-Type: } ;;
          'x-amz-meta-sha256: '*) sha=${2#x-amz-meta-sha256: } ;;
          'Content-MD5: '*) md5=${2#Content-MD5: } ;;
        esac
        shift 2
        ;;
      *) shift ;;
    esac
  done
  if f=$(falha_injetada "$metodo" "$chave" "$consulta"); then
    if [ "$f" = rede ]; then
      [ -z "$w" ] || printf '000'
      echo 'curl: (6) Could not resolve host: storage.googleapis.com' >&2
      return 6
    fi
    codigo=$f
    [ "$metodo" = HEAD ] ||
      corpo="<?xml version='1.0' encoding='UTF-8'?><Error><Code>AccessDenied</Code><Message>Access denied (dublê).</Message></Error>"
  else
    case "$metodo:$chave" in
      HEAD:)
        [ ! -e "$T/sem-bucket" ] || [ -n "$rotulo" ] || codigo=404
        ;;
      GET:)
        corpo=$(listagem "$consulta")
        ;;
      GET:*)
        if [ -f "$B/$chave" ]; then
          # Para um arquivo, a cópia byte a byte (o dump tem NUL e pode terminar em quebra de linha).
          if [ "$saida" = - ]; then corpo=$(cat "$B/$chave"); else fonte=$B/$chave; fi
          if [ -n "$despejo" ]; then
            local prefixo_meta=''
            IFS=$'\t' read -r tipo sha prefixo_meta <"$B.meta/$chave" 2>/dev/null || tipo=application/octet-stream
            # Os metadados como o Google (x-goog-meta-*) ou um S3 (x-amz-meta-*) devolvem, com o \r\n do HTTP.
            [ -z "$sha" ] || sha="${prefixo_meta:-x-goog}-meta-sha256: $sha"$'\r\n'
            printf 'HTTP/1.1 200 OK\r\nContent-Type: %s\r\n%sContent-Length: %s\r\n\r\n' "$tipo" "$sha" \
              "$(stat -c %s "$B/$chave")" >"$despejo"
          fi
        else
          codigo=404
          corpo='<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>'
        fi
        ;;
      PUT:)
        # Configuração do bucket: a criação (sem consulta) e o `?versioning`/`?lifecycle` com o corpo por --data-binary.
        [ -z "$rotulo" ] || falha "PUT no bucket de origem: $consulta"
        case "$consulta" in
          '')
            rm -f "${T:?}/sem-bucket"
            cp "${dados#@}" "$T/config-criacao"
            ;;
          versioning | lifecycle)
            [ ! -e "$T/sem-bucket" ] || codigo=404
            cp "${dados#@}" "$T/config-$consulta"
            [ "$consulta" != lifecycle ] || printf '%s' "$md5" >"$T/config-lifecycle.md5"
            ;;
          *) falha "PUT no bucket com consulta inesperada: $consulta" ;;
        esac
        ;;
      PUT:*)
        [ -z "$rotulo" ] || falha "PUT no bucket de origem: $chave"
        arquivar "$chave"
        mkdir -p "$(dirname "$B/$chave")" "$(dirname "$B.meta/$chave")"
        cp "$envio" "$B/$chave"
        nova_versao >"$B/$chave.id"
        printf '%s\t%s\n' "$tipo" "$sha" >"$B.meta/$chave"
        ;;
      DELETE:*)
        [ -z "$rotulo" ] || falha "DELETE no bucket de origem: $chave"
        case "$consulta" in
          generation=*)
            if [ -f "$B/$chave.id" ] && [ "$(cat "$B/$chave.id")" = "${consulta#generation=}" ]; then
              rm -f "${B:?}/${chave:?}" "${B:?}/${chave:?}.id"
            else
              rm -f "${V:?}/${chave:?}/${consulta#generation=}"
            fi
            ;;
          '') arquivar "$chave" ;;
          *) falha "DELETE com consulta inesperada: $consulta" ;;
        esac
        codigo=204
        ;;
    esac
  fi
  if [ -n "$fonte" ]; then
    cp "$fonte" "$saida"
  elif [ "$saida" = - ]; then
    printf '%s' "$corpo"
  else
    printf '%s' "$corpo" >"$saida"
  fi
  [ -z "$w" ] || printf '%s' "$codigo"
  [ "$codigo" -lt 400 ] || return 22
}

parametro() { # consulta nome → valor decodificado
  tr '&' '\n' <<<"$1" | sed -n "s/^$2=//p" | head -n 1 | {
    read -r v || true
    decodificar_url "${v:-}"
  }
}

listagem() {
  local consulta=$1 prefixo delimitador k resto
  prefixo=$(parametro "$consulta" prefix)
  # Formato do S3 (versions=, VersionId): o GCS não o devolve sem o cabeçalho x-goog, que ele recusa com a assinatura.
  [[ $consulta != versions=* && $consulta != *'&versions='* ]] || falha "listagem de versões no formato do S3 num endpoint do GCS: $consulta"
  if [[ $consulta == versions || $consulta == versions\&* || $consulta == *'&versions' || $consulta == *'&versions&'* ]]; then
    # Formato próprio do GCS, como devolvido em produção (04/11/2026): <Version> com <Generation> e <IsLatest>,
    # NextMarker/NextGenerationMarker e a página seguinte por marker + generation-marker.
    local km gm linhas pagina ultima
    km=$(parametro "$consulta" marker)
    gm=$(parametro "$consulta" generation-marker)
    ! tr '&' '\n' <<<"$consulta" | grep -q -e '^key-marker=' -e '^version-id-marker=' || falha "paginação do S3 no GCS: $consulta"
    linhas=$(lista_versoes "$prefixo")
    if [ -n "$km" ]; then
      linhas=$(awk -F'\t' -v k="$km" -v v="$gm" 'achou { print } $1 == k && $2 == v { achou = 1 }' <<<"$linhas")
    fi
    pagina=$(head -n "$PAGINA_VERSOES" <<<"$linhas")
    printf "<?xml version='1.0' encoding='UTF-8'?><ListBucketResult xmlns='http://doc.s3.amazonaws.com/2006-03-01'>"
    printf '<Name>teste</Name><Prefix>%s</Prefix><Marker></Marker><GenerationMarker></GenerationMarker>' "$prefixo"
    if [ "$(grep -c . <<<"$linhas" || true)" -gt "$PAGINA_VERSOES" ]; then
      ultima=$(tail -n 1 <<<"$pagina")
      printf '<NextMarker>%s</NextMarker><NextGenerationMarker>%s</NextGenerationMarker><MaxKeys>1000</MaxKeys><IsTruncated>true</IsTruncated>' \
        "$(cut -f1 <<<"$ultima")" "$(cut -f2 <<<"$ultima")"
    else
      printf '<MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>'
    fi
    [ -z "$pagina" ] || awk -F'\t' '{ printf "<Version><Key>%s</Key><Generation>%s</Generation><MetaGeneration>1</MetaGeneration><IsLatest>%s</IsLatest><LastModified>2026-11-04T16:13:49.429Z</LastModified><DeletedTime></DeletedTime><ETag>\"x\"</ETag><Size>1</Size></Version>", $1, $2, $3 }' <<<"$pagina"
    printf '</ListBucketResult>'
    return 0
  fi
  delimitador=$(parametro "$consulta" delimiter)
  local linhas inicio=0 token total
  # As "pastas" (chave terminada em /, que o dublê não guarda como arquivo) vêm de <bucket>.pastas, com tamanho 0.
  linhas=$({ chaves_atuais && cat "$B.pastas" 2>/dev/null; } | awk -v p="$prefixo" 'index($0, p) == 1' | while IFS= read -r k; do
    resto=${k#"$prefixo"}
    if [ -n "$delimitador" ] && [[ $resto == *"$delimitador"* ]]; then
      echo "$prefixo${resto%%"$delimitador"*}$delimitador"
    else
      echo "K:$k"
    fi
  done | LC_ALL=C sort -u)
  # Paginação (só a listagem sem delimitador, com PAGINA_CHAVES): o token é a posição da próxima chave.
  token=$(parametro "$consulta" continuation-token)
  [ -z "$token" ] || inicio=${token#pos-}
  total=$(grep -c . <<<"$linhas" || true)
  if [ -n "$PAGINA_CHAVES" ] && [ -z "$delimitador" ]; then
    linhas=$(tail -n +"$((inicio + 1))" <<<"$linhas" | head -n "$PAGINA_CHAVES")
  fi
  if [ -n "$PAGINA_CHAVES" ] && [ -z "$delimitador" ] && [ "$((inicio + PAGINA_CHAVES))" -lt "$total" ]; then
    printf '<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>pos-%s</NextContinuationToken>' \
      "$((inicio + PAGINA_CHAVES))"
  else
    printf '<ListBucketResult><IsTruncated>false</IsTruncated>'
  fi
  [ -z "$linhas" ] || while IFS= read -r k; do
    case "$k" in
      K:*)
        k=${k#K:}
        printf '<Contents><Key>%s</Key><Size>%s</Size></Contents>' \
          "$(sed 's/&/\&amp;/g; s/</\&lt;/g; s/>/\&gt;/g' <<<"$k")" "$(if [ -f "$B/$k" ]; then stat -c %s "$B/$k"; else echo 0; fi)"
        ;;
      *) printf '<CommonPrefixes><Prefix>%s</Prefix></CommonPrefixes>' "$k" ;;
    esac
  done <<<"$linhas"
  printf '</ListBucketResult>'
}

BANCOS=$'genesis_control\ngenesis_emp_1001'
listar_bancos() { echo "$BANCOS"; }
pg_dump() {
  [ "$1" != --version ] || {
    echo 'pg_dump (PostgreSQL) 18.6'
    return 0
  }
  local destino='' banco=''
  while [ $# -gt 0 ]; do
    [ "$1" = -f ] && destino=$2
    [ "$1" = -d ] && banco=$(sed -n "s/.*dbname='\([^']*\)'.*/\1/p" <<<"$2")
    shift
  done
  # A primeira linha diz o banco (o pg_restore dublê tira dela o CREATE DATABASE); o resto é aleatório.
  { echo "DUMP $banco"; head -c 2048 /dev/urandom; } >"$destino"
}

# Servidor PostgreSQL dublê: um banco é uma pasta em $T/servidor (com o `comentario`, o `CREATE DATABASE` usado em
# `criacao`, os `ajustes` e o `conteudo` restaurado: o sha256 do dump). FALHA_PG_RESTORE=<banco> faz o pg_restore de
# dados falhar nele (deixando um conteúdo parcial); SINAL_PG_RESTORE=<banco>:<sinal>[+<sinal>...] faz o pg_restore
# mandar o(s) sinal(is), na ordem e com 0,2 s entre eles, ao processo da restauração ($PID_RESTAURACAO) no meio dos
# dados e seguir "restaurando" (até ser parado); com CONFERIR_SIGINT_IGNORADO=1, ele grava antes em
# $T/sigint-no-pg_restore se o SIGINT daquele processo estava ignorado;
# SINAL_RENAME=<banco>:<sinal> faz o RENAME para <banco> mandar o sinal ao mesmo processo logo depois de renomear (o
# trap roda com o RENAME feito, como com um sinal que chega durante o psql dele); FALHA_DROP=1 faz o DROP DATABASE falhar.
SERVIDOR=$T/servidor
FALHA_PG_RESTORE=''
SINAL_PG_RESTORE=''
SINAL_RENAME=''
CONFERIR_SIGINT_IGNORADO=''
FALHA_DROP=''
# sigint_ignorado PID: "ignorado" se o SIGINT do processo está ignorado (a máscara 0x2 do SigIgn de /proc). Até 50
# leituras: no `wait`, o bash troca o tratador do SIGINT por um instante antes de voltar ao de antes.
sigint_ignorado() {
  local mascara
  for _ in $(seq 50); do
    mascara=$(awk '/^SigIgn:/ { print $2 }' "/proc/$1/status")
    if ((16#$mascara & 2)); then
      echo ignorado
      return 0
    fi
    sleep 0.02
  done
  echo 'não ignorado'
}
nome_entre_aspas() { sed -n 's/^[^"]*"\([^"]*\)".*/\1/p' <<<"$1"; }
sql() {
  local banco=$1 consulta=$2 nome='' n
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      -v)
        [[ $2 != nome=* ]] || nome=${2#nome=}
        shift 2
        ;;
      *) shift ;;
    esac
  done
  printf '%s: %s\n' "$banco" "$consulta" >>"$T/sql"
  [ "$banco" = postgres ] || [ -d "$SERVIDOR/$banco" ] || {
    echo "psql: error: FATAL: database \"$banco\" does not exist" >&2
    return 2
  }
  case "$consulta" in
    "select count(*) from pg_database where datname = :'nome'") if [ -d "$SERVIDOR/$nome" ]; then echo 1; else echo 0; fi ;;
    'CREATE DATABASE '*)
      n=${consulta#CREATE DATABASE }
      n=${n%% *}
      [ ! -d "$SERVIDOR/$n" ] || {
        echo "ERROR:  database \"$n\" already exists" >&2
        return 3
      }
      mkdir -p "$SERVIDOR/$n"
      printf '%s\n' "$consulta" >"$SERVIDOR/$n/criacao"
      ;;
    'ALTER DATABASE '*) printf '%s\n' "$consulta" >"$SERVIDOR/$banco/ajustes" ;;
    'comment on database "'*' is null')
      n=$(nome_entre_aspas "$consulta")
      rm -f "${SERVIDOR:?}/${n:?}/comentario"
      ;;
    'comment on database "'*)
      n=${consulta#*" is '"}
      printf '%s' "${n%\'}" >"$SERVIDOR/$(nome_entre_aspas "$consulta")/comentario"
      ;;
    'alter database "'*'" rename to "'*'"')
      n=${consulta##*' rename to "'}
      n=${n%\"}
      [ ! -d "$SERVIDOR/$n" ] || {
        echo "ERROR:  database \"$n\" already exists" >&2
        return 3
      }
      mv "$SERVIDOR/$(nome_entre_aspas "$consulta")" "$SERVIDOR/$n"
      [ -z "${SINAL_RENAME:-}" ] || [ "$n" != "${SINAL_RENAME%%:*}" ] || kill -s "${SINAL_RENAME#*:}" "$PID_RESTAURACAO"
      ;;
    'drop database "'* | 'drop database if exists "'*)
      [ -z "$FALHA_DROP" ] || {
        echo 'psql: error: connection to server failed (dublê)' >&2
        return 2
      }
      n=$(nome_entre_aspas "$consulta")
      rm -rf "${SERVIDOR:?}/${n:?}"
      ;;
    'select name from pg_available_extensions order by 1') printf 'pg_trgm\nplpgsql\nunaccent\n' ;;
    *) falha "consulta inesperada no servidor dublê: $consulta" ;;
  esac
}

pg_restore() {
  local arquivo=${!#} destino='' sinais sinal i
  printf 'pg_restore %s\n' "$*" >>"$T/pg_restore"
  case "$1" in
    --create) # --create --schema-only -f ESQUEMA ARQUIVO
      local original
      original=$(head -n 1 "$arquivo" | sed -n 's/^DUMP //p')
      [ -n "$original" ] || {
        echo 'pg_restore: error: input file does not appear to be a valid archive' >&2
        return 1
      }
      printf "CREATE DATABASE %s WITH TEMPLATE = template0 ENCODING = 'UTF8' LOCALE_PROVIDER = icu LOCALE = 'en_US.UTF8' ICU_LOCALE = 'pt-BR';\nALTER DATABASE %s SET timezone TO 'America/Sao_Paulo';\n" \
        "$original" "$original" >"$4"
      ;;
    -l) printf ';\n; Selected TOC Entries:\n;\n230; 1259 16410 TABLE public tabela genesis\n' ;;
    --no-owner) # --no-owner --no-acl --exit-on-error --no-password -L LISTA -d CONEXÃO ARQUIVO
      while [ $# -gt 1 ]; do
        [ "$1" != -d ] || destino=$(sed -n "s/.*dbname='\([^']*\)'.*/\1/p" <<<"$2")
        shift
      done
      [ -d "$SERVIDOR/$destino" ] || return 1
      # O banco pedido no teste é o de destino: a restauração escreve no temporário <destino>__rest.
      if [ "${destino%"$SUFIXO_RESTAURACAO"}" = "${SINAL_PG_RESTORE%%:*}" ]; then
        echo parcial >"$SERVIDOR/$destino/conteudo"
        [ -z "$CONFERIR_SIGINT_IGNORADO" ] || sigint_ignorado "$PID_RESTAURACAO" >"$T/sigint-no-pg_restore"
        sinais=${SINAL_PG_RESTORE#*:}
        for sinal in ${sinais//+/ }; do
          kill -s "$sinal" "$PID_RESTAURACAO"
          [ "$sinal" = "${sinais##*+}" ] || sleep 0.2 8>&-
        done
        # Este processo (o "pg_restore") segura a trava (fd 8) como o de verdade, mas os filhos dele não: o trap mata
        # só ele, e um `sleep` (ou o `$(seq)`) que ficasse órfão com o fd 8 seguraria a trava por até 0,1 s, e o caso
        # seguinte, numa máquina carregada, sairia com "outro backup (ou restauração) em andamento".
        for ((i = 0; i < 100; i++)); do sleep 0.1 8>&-; done
        echo terminou >"$T/pg_restore-terminou"
        return 0
      fi
      if [ "${destino%"$SUFIXO_RESTAURACAO"}" = "$FALHA_PG_RESTORE" ]; then
        echo parcial >"$SERVIDOR/$destino/conteudo"
        echo 'pg_restore: error: could not execute query: ERROR:  out of shared memory (dublê)' >&2
        return 1
      fi
      sha256sum "$arquivo" | cut -d' ' -f1 >"$SERVIDOR/$destino/conteudo"
      ;;
    *) falha "pg_restore inesperado: $*" ;;
  esac
}

rodar_backup() { # → código de saída; log em $T/log
  local r=0
  (executar_backup) >"$T/log" 2>&1 || r=$?
  return "$r"
}
estado_bucket() { jq -c "$@" "$T/bucket/backups/estado.json"; }
versoes_antigas() { lista_versoes "${1:-backups/}" | awk -F'\t' '$3 == "false"' | grep -c . || true; }

preparar_bucket

# --- DATABASE_URL --------------------------------------------------------------------------------------------------

# O esperado é o do pg-connection-string (decodeURIComponent da userinfo), conferido com o node abaixo.
casos=(
  'ab+c%2Bd' 'ab+c+d'
  'a\b+c%2B%25d%3Ae%40f' 'a\b+c+%d:e@f'
  '%C3%A9%41' 'éA'
  '50%zz' '50%zz'
  '%25%2525' '%%25'
  'hex0123456789abcdef' 'hex0123456789abcdef'
)
for ((i = 0; i < ${#casos[@]}; i += 2)); do
  obtido=$(decodificar_url "${casos[i]}")
  [ "$obtido" = "${casos[i + 1]}" ] || falha "decodificar_url '${casos[i]}': veio '$obtido', esperado '${casos[i + 1]}'"
done
pcs=$(find "$RAIZ/node_modules/.pnpm" -maxdepth 3 -type d -path '*pg-connection-string@2*/node_modules/pg-connection-string' 2>/dev/null | head -n 1 || true)
if command -v node >/dev/null && [ -n "$pcs" ]; then
  for ((i = 0; i < ${#casos[@]}; i += 2)); do
    obtido=$(node -e 'process.stdout.write(require(process.argv[1]).parse(process.argv[2]).password)' "$pcs" \
      "postgres://genesis:${casos[i]}@h:5432/x")
    [ "$obtido" = "${casos[i + 1]}" ] || falha "pg-connection-string '${casos[i]}': veio '$obtido', esperado '${casos[i + 1]}'"
  done
  confere "senha do DATABASE_URL: decodificar_url igual ao pg-connection-string da API (${pcs##*/node_modules/.pnpm/})"
else
  confere "senha do DATABASE_URL: decodificar_url igual ao esperado do pg-connection-string (sem node_modules: sem a conferência ao vivo)"
fi
DATABASE_URL='postgres://us%2Ber:ab+c%2Bd%5C%3Ae\f@genesis-cloudsql-proxy:5432/genesis_control?sslmode=disable' preparar_banco
[ "$PG_USUARIO" = us+er ] || falha "usuário: '$PG_USUARIO'"
[ "$(cat "$PGPASSFILE")" = 'genesis-cloudsql-proxy:5432:*:us+er:ab+c+d\\\:e\\f' ] || falha "PGPASSFILE: $(cat "$PGPASSFILE")"
[ "$PG_SSLMODE" = disable ] || falha "sslmode: '$PG_SSLMODE'"
[ "$(stat -c %a "$PGPASSFILE")" = 600 ] || falha "PGPASSFILE sem 600"
confere "PGPASSFILE com '+' literal, %2B, '\\' e ':' escapados (600)"

# --- estado ---------------------------------------------------------------------------------------------------------

saida=$(estado 2>&1) || falha "estado sem estado.json deveria sair 0: $saida"
[ "$saida" = 'nenhum backup registrado ainda (backups/estado.json não existe no bucket)' ] || falha "estado ausente: $saida"
for f in 'GET|backups/estado.json|403' 'GET|backups/estado.json|503' 'GET|backups/estado.json|rede'; do
  r=0
  saida=$(FALHAS=$f estado 2>&1) || r=$?
  [ "$r" = 1 ] || falha "estado com $f deveria sair 1 (saiu $r): $saida"
  grep -q '^bucket indisponível: ' <<<"$saida" || falha "estado com $f: $saida"
  ! grep -q 'nenhum backup' <<<"$saida" || falha "estado com $f disse que não há backup"
done
saida=$(FALHAS='GET|backups/estado.json|403' estado 2>&1) || true
grep -q 'HTTP 403 AccessDenied: Access denied' <<<"$saida" || falha "estado 403 sem o motivo: $saida"
saida=$(FALHAS='GET|backups/estado.json|rede' estado 2>&1) || true
grep -q 'sem resposta de https://storage.googleapis.com: Could not resolve host' <<<"$saida" || falha "estado sem rede sem o motivo: $saida"
confere "estado: NoSuchKey = nenhum backup (saída 0); 403, 503 e sem rede = bucket indisponível com o motivo (saída 1)"

# --- Backup, manifesto e estado.json --------------------------------------------------------------------------------

DIA=$(date +%F)
rodar_backup || falha "backup: $(cat "$T/log")"
[ "$(estado_bucket '[.status, .bancos, (.ultimo_sucesso.dia)]')" = "[\"ok\",2,\"$DIA\"]" ] || falha "estado.json: $(estado_bucket .)"
[ -f "$T/bucket/backups/$DIA/manifesto.json" ] || falha "sem manifesto"
estado | grep -q '^último backup: ok' || falha "estado depois do backup"
# Manifesto antes do estado.json.
grep -n '^PUT ' "$T/chamadas" | grep -E 'manifesto.json|estado.json' | tail -n 2 | grep -q 'manifesto.json' &&
  [ "$(grep '^PUT ' "$T/chamadas" | tail -n 1)" = 'PUT backups/estado.json' ] || falha "ordem dos envios: $(grep '^PUT ' "$T/chamadas")"
sucesso_fim=$(estado_bucket '.ultimo_sucesso.fim')
confere "backup ok: manifesto enviado antes do estado.json; estado ok com o último sucesso de hoje"

rodar_backup || falha "segundo backup do dia: $(cat "$T/log")"
[ "$(versoes_antigas)" = 0 ] || falha "o segundo backup do dia deixou versões antigas: $(lista_versoes backups/)"
grep -q "apagados agora: 0" "$T/log" || falha "log da retenção: $(cat "$T/log")"
confere "backup agora repetido no mesmo dia: a sobrescrita não deixa versão antiga (dumps, manifesto e estado.json)"

sucesso_fim=$(estado_bucket '.ultimo_sucesso.fim')
manifesto_antes=$(sha256sum "$T/bucket/backups/$DIA/manifesto.json")
r=0
FALHAS='PUT|backups/*/manifesto.json|503' rodar_backup || r=$?
[ "$r" = 1 ] || falha "manifesto que não subiu deveria dar falha (saiu $r): $(cat "$T/log")"
[ "$(estado_bucket '.status')" = '"falhou"' ] || falha "estado.json com o manifesto falho: $(estado_bucket .)"
estado_bucket '.erro' | grep -q 'manifesto' || falha "estado.json sem o erro do manifesto: $(estado_bucket .)"
[ "$(estado_bucket '.ultimo_sucesso.fim')" = "$sucesso_fim" ] || falha "último sucesso perdido: $(estado_bucket .)"
[ "$(sha256sum "$T/bucket/backups/$DIA/manifesto.json")" = "$manifesto_antes" ] || falha "o manifesto do dia mudou"
grep -q 'FALHOU o envio do manifesto' "$T/log" || falha "log sem a falha do manifesto"
! grep -q 'retenção' "$T/log" || falha "retenção rodou num backup com falha"
estado | grep -q '^último backup: falhou' || falha "estado não mostra a falha"
confere "manifesto que não sobe: estado.json falhou (com o erro e o último sucesso anterior), sem retenção, saída 1"

r=0
FALHAS='PUT|backups/*/manifesto.json|503 GET|backups/estado.json|403' rodar_backup || r=$?
[ "$r" = 1 ] || falha "saída $r"
[ "$(estado_bucket '.ultimo_sucesso.dia')" = "\"$DIA\"" ] || falha "último sucesso pelos manifestos: $(estado_bucket .)"
grep -q 'ATENÇÃO: o estado.json anterior não pôde ser lido (HTTP 403' "$T/log" || falha "log sem o aviso do estado anterior: $(cat "$T/log")"
confere "estado anterior ilegível (403): o último sucesso vem do manifesto ok mais recente, não vira nenhum"

# --- Retenção --------------------------------------------------------------------------------------------------------

rodar_backup || falha "backup: $(cat "$T/log")"
for d in $(seq -w 1 15); do
  echo "dump $d" >"$T/x"
  for n in 1 2; do enviar "$T/x" "backups/2020-01-$d/genesis_control.dump" application/octet-stream; done
  enviar "$T/x" "backups/2020-01-$d/manifesto.json" application/json
done
[ "$(versoes_antigas backups/2020-01-01/)" = 1 ] || falha "preparo: versão antiga do dia falso"
: >"$T/chamadas"
rodar_backup || falha "backup com retenção: $(cat "$T/log")"
for d in 01 02; do
  [ -z "$(lista_versoes "backups/2020-01-$d/")" ] || falha "2020-01-$d ainda tem versões: $(lista_versoes "backups/2020-01-$d/")"
  grep -q "retenção: dia 2020-01-$d apagado do bucket (todas as versões)" "$T/log" || falha "log sem 2020-01-$d"
done
[ -f "$T/bucket/backups/2020-01-03/genesis_control.dump" ] || falha "2020-01-03 (14º dia mais recente) foi apagado"
[ "$(versoes_antigas)" = 0 ] || falha "sobraram versões antigas: $(lista_versoes backups/ | awk -F'\t' '$3 == "false"')"
grep -q 'apagados agora: 2' "$T/log" || falha "log da retenção: $(cat "$T/log")"
grep -q '^DELETE backups/2020-01-01/genesis_control.dump?generation=' "$T/chamadas" || falha "DELETE sem a geração (GCS)"
! grep -q '^DELETE [^?]*$' "$T/chamadas" || falha "DELETE sem versão (no GCS versionado só vira versão antiga)"
[ "$(grep -c '?versions&' "$T/chamadas")" -gt 3 ] || falha "a listagem de versões não paginou"
grep -q '&generation-marker=' "$T/chamadas" || falha "a paginação do GCS não usou generation-marker"
confere "retenção: dias vencidos saem com todas as versões (generation=, com paginação), o 14º dia fica, nenhuma versão antiga sobra"

echo "dump" >"$T/x"
for n in 1 2; do enviar "$T/x" backups/2020-01-03/genesis_control.dump application/octet-stream; done
for d in 01 02; do enviar "$T/x" "backups/2019-12-$d/genesis_control.dump" application/octet-stream; done
r=0
FALHAS='DELETE|backups/2019-12-01/*|500' rodar_backup || r=$?
[ "$r" = 0 ] || falha "o backup em si deu certo: saída $r ($(cat "$T/log"))"
grep -q 'FALHOU apagar backups/2019-12-01/genesis_control.dump' "$T/log" || falha "log sem o DELETE falho: $(cat "$T/log")"
grep -q 'FALHOU a retenção do dia 2019-12-01' "$T/log" || falha "log sem a falha do dia"
! grep -q 'dia 2019-12-01 apagado' "$T/log" || falha "o dia que não saiu foi registrado como apagado"
grep -q 'ATENÇÃO: a retenção falhou' "$T/log" || falha "sem o aviso da retenção"
[ -f "$T/bucket/backups/2019-12-01/genesis_control.dump" ] || falha "o dump do DELETE falho sumiu"
[ ! -f "$T/bucket/backups/2019-12-02/genesis_control.dump" ] || falha "2019-12-02 não saiu"
grep -q 'apagados agora: 1' "$T/log" || falha "contagem: $(grep retenção "$T/log")"
[ "$(versoes_antigas backups/2020-01-03/)" = 0 ] || falha "versão antiga de 2020-01-03 ficou"
confere "DELETE que falha: o dia continua e sai como FALHOU (não como apagado), o aviso da retenção aparece e o backup segue ok"

rm -rf "${T:?}/bucket"/* "${T:?}/versoes"/*
r=0
FALHAS='GET||503' aplicar_retencao >"$T/log" 2>&1 || r=$?
[ "$r" = 1 ] || falha "retenção sem a lista de dias deveria falhar (saiu $r)"
grep -q 'FALHOU a retenção: a lista de dias do bucket não veio' "$T/log" || falha "log: $(cat "$T/log")"
confere "retenção sem a lista de dias: falha explícita"

# A resposta real do GCS (04/11/2026, `?versions&prefix=backups/&max-keys=3`, numa linha só, nome do bucket trocado):
# a primeira página truncada e a segunda com uma versão antiga do estado.json.
(
  s3() {
    case "$3" in
      *generation-marker=1793808832317601*)
        printf '%s' "<?xml version='1.0' encoding='UTF-8'?><ListBucketResult xmlns='http://doc.s3.amazonaws.com/2006-03-01'><Name>teste</Name><Prefix>backups/</Prefix><Marker>backups/2026-11-04/manifesto.json</Marker><GenerationMarker>1793808832317601</GenerationMarker><MaxKeys>3</MaxKeys><IsTruncated>false</IsTruncated><Version><Key>backups/estado.json</Key><Generation>1793808700000001</Generation><MetaGeneration>1</MetaGeneration><IsLatest>false</IsLatest><LastModified>2026-11-04T16:11:40.001Z</LastModified><DeletedTime>2026-11-04T16:13:53.000Z</DeletedTime><ETag>\"a\"</ETag><Size>300</Size></Version><Version><Key>backups/estado.json</Key><Generation>1793808833000001</Generation><MetaGeneration>1</MetaGeneration><IsLatest>true</IsLatest><LastModified>2026-11-04T16:13:53.000Z</LastModified><DeletedTime></DeletedTime><ETag>\"b\"</ETag><Size>310</Size></Version></ListBucketResult>"
        ;;
      *)
        printf '%s' "<?xml version='1.0' encoding='UTF-8'?><ListBucketResult xmlns='http://doc.s3.amazonaws.com/2006-03-01'><Name>teste</Name><Prefix>backups/</Prefix><Marker></Marker><GenerationMarker></GenerationMarker><NextMarker>backups/2026-11-04/manifesto.json</NextMarker><NextGenerationMarker>1793808832317601</NextGenerationMarker><MaxKeys>3</MaxKeys><IsTruncated>true</IsTruncated><Version><Key>backups/2026-11-04/genesis_control.dump</Key><Generation>1793808829420082</Generation><MetaGeneration>1</MetaGeneration><IsLatest>true</IsLatest><LastModified>2026-11-04T16:13:49.429Z</LastModified><DeletedTime></DeletedTime><ETag>\"f317d77cb9774d3ccea8240e9c8594e4\"</ETag><Size>105772</Size></Version><Version><Key>backups/2026-11-04/genesis_emp_199322.dump</Key><Generation>1793808831725237</Generation><MetaGeneration>1</MetaGeneration><IsLatest>true</IsLatest><LastModified>2026-11-04T16:13:51.730Z</LastModified><DeletedTime></DeletedTime><ETag>\"06a97cdb27382c50910a1423108eb670\"</ETag><Size>1438858</Size></Version><Version><Key>backups/2026-11-04/manifesto.json</Key><Generation>1793808832317601</Generation><MetaGeneration>1</MetaGeneration><IsLatest>true</IsLatest><LastModified>2026-11-04T16:13:52.321Z</LastModified><DeletedTime></DeletedTime><ETag>\"a1803fe7d94c406ced833117215831e6\"</ETag><Size>680</Size></Version></ListBucketResult>"
        ;;
    esac
  }
  listar_versoes backups/ >"$T/versoes-gcs"
)
printf '%s\n' \
  $'backups/2026-11-04/genesis_control.dump\t1793808829420082\ttrue\tVersion' \
  $'backups/2026-11-04/genesis_emp_199322.dump\t1793808831725237\ttrue\tVersion' \
  $'backups/2026-11-04/manifesto.json\t1793808832317601\ttrue\tVersion' \
  $'backups/estado.json\t1793808700000001\tfalse\tVersion' \
  $'backups/estado.json\t1793808833000001\ttrue\tVersion' >"$T/versoes-esperadas"
cmp -s "$T/versoes-gcs" "$T/versoes-esperadas" || falha "listagem do GCS real: $(cat "$T/versoes-gcs")"
confere "listagem de versões no formato real do GCS (Generation, IsLatest, NextMarker/NextGenerationMarker, numa linha só), sem cabeçalho x-goog"

# --- Restauração: extensões do provedor que o destino não oferece ---------------------------------------------------

# A lista de um `pg_restore -l` de um banco do Cloud SQL (PostgreSQL 18): o provedor cria a google_vacuum_mgmt (esquema
# e extensão de mesmo nome) em todo banco, e o próprio Cloud SQL não deixa recriá-la na restauração.
cat >"$T/toc" <<'FIM'
;
; Archive created at 2026-11-04 16:13:49 UTC
;     dbname: genesis_control
;
; Selected TOC Entries:
;
8; 2615 16390 SCHEMA - google_vacuum_mgmt cloudsqladmin
9; 3079 16391 EXTENSION - google_vacuum_mgmt
3501; 0 0 COMMENT - EXTENSION google_vacuum_mgmt
2; 3079 16400 EXTENSION - pgcrypto
3502; 0 0 COMMENT - EXTENSION pgcrypto
230; 1259 16410 TABLE public empresas genesis
3490; 0 16410 TABLE DATA public empresas genesis
3300; 2606 16420 CONSTRAINT public empresas empresas_pkey genesis
FIM
printf 'pgcrypto\nplpgsql\n' >"$T/disponiveis"
filtrar_toc "$T/toc" "$T/disponiveis" "$T/lista" "$T/puladas"
! grep -q 'google_vacuum_mgmt' "$T/lista" || falha "google_vacuum_mgmt ficou na lista: $(grep google "$T/lista")"
for esperado in 'EXTENSION - pgcrypto' 'COMMENT - EXTENSION pgcrypto' 'TABLE public empresas' 'TABLE DATA public empresas' \
  'CONSTRAINT public empresas' '; Selected TOC Entries:'; do
  grep -qF "$esperado" "$T/lista" || falha "sumiu da lista: $esperado"
done
[ "$(cat "$T/puladas")" = google_vacuum_mgmt ] || falha "puladas: $(cat "$T/puladas")"
printf 'google_vacuum_mgmt\npgcrypto\nplpgsql\n' >"$T/disponiveis"
filtrar_toc "$T/toc" "$T/disponiveis" "$T/lista" "$T/puladas"
cmp -s "$T/toc" "$T/lista" || falha "com tudo disponível a lista deveria sair igual"
[ ! -s "$T/puladas" ] || falha "nada a pular, mas puladas: $(cat "$T/puladas")"
confere "restauração: extensão do provedor que o destino não oferece (google_vacuum_mgmt do Cloud SQL) sai da lista com o esquema e o COMMENT; o resto fica igual"

# --- Restaurar de uma pasta (banco-na-vps BV-B1) --------------------------------------------------------------------

# Um backup novo (o pg_dump dublê põe o nome do banco na primeira linha de cada dump) e o dia copiado do bucket para
# uma pasta, como o resgate que o dono baixou do Google.
rodar_backup || falha "backup para a restauração: $(cat "$T/log")"
# O dia do backup que acabou de rodar (o DIA lá de cima pode ser de ontem, se a meia-noite de Brasília passou no meio).
DIA=$(estado_bucket -r .dia)
mkdir -p "$T/resgate/$DIA"
for f in manifesto.json genesis_control.dump genesis_emp_1001.dump; do cp "$B/backups/$DIA/$f" "$T/resgate/$DIA/"; done

servidor_vazio() { rm -rf "${SERVIDOR:?}"/* "${T:?}/sql" "${T:?}/pg_restore"; }
bancos_no_servidor() { (cd "$SERVIDOR" && find . -mindepth 1 -maxdepth 1 -type d | sed 's|^\./||' | LC_ALL=C sort | tr '\n' ' '); }
# Tudo da pasta: nomes, tamanhos, permissões e sha256 (a restauração não pode criar, mudar nem apagar nada nela).
fotografar() { (cd "$1" && find . -printf '%p %s %m\n' | LC_ALL=C sort && find . -type f -exec sha256sum {} + | LC_ALL=C sort); }
# A restauração da pasta sem nenhuma variável do bucket e com um s3 que só registra que foi chamado.
restaurar_pasta() { # argumentos do restaurar → código de saída; log em $T/log
  local r=0
  rm -f "$T/s3-chamado"
  (
    # Para o SINAL_PG_RESTORE: o processo desta restauração (o $$ seria o do teste inteiro).
    PID_RESTAURACAO=$BASHPID
    unset ARMAZENAMENTO_ENDPOINT ARMAZENAMENTO_REGIAO ARMAZENAMENTO_BUCKET ARMAZENAMENTO_CHAVE_ACESSO \
      ARMAZENAMENTO_CHAVE_SECRETA ARMAZENAMENTO_CAMINHO
    s3() {
      echo "$*" >>"$T/s3-chamado"
      return 1
    }
    restaurar "$@"
  ) >"$T/log" 2>&1 || r=$?
  [ ! -e "$T/s3-chamado" ] || falha "restaurar --pasta chamou o bucket: $(cat "$T/s3-chamado")"
  return "$r"
}
sha_de() { sha256sum "$1" | cut -d' ' -f1; }

servidor_vazio
chmod -R a-w "$T/resgate"
foto_antes=$(fotografar "$T/resgate")
restaurar_pasta "$DIA" todos --pasta "$T/resgate" || falha "restaurar --pasta: $(cat "$T/log")"
[ "$(bancos_no_servidor)" = 'genesis_control genesis_emp_1001 ' ] || falha "bancos: $(bancos_no_servidor)"
for b in genesis_control genesis_emp_1001; do
  [ "$(cat "$SERVIDOR/$b/conteudo")" = "$(sha_de "$T/resgate/$DIA/$b.dump")" ] || falha "conteúdo de $b"
  [ ! -e "$SERVIDOR/$b/comentario" ] || falha "$b ficou com a marca: $(cat "$SERVIDOR/$b/comentario")"
  grep -qF "$T/resgate/$DIA/$b.dump" "$T/pg_restore" || falha "o pg_restore não leu $b da pasta: $(cat "$T/pg_restore")"
  grep -q "^CREATE DATABASE ${b}__rest WITH .*ICU_LOCALE = 'pt-BR'" "$SERVIDOR/$b/criacao" || falha "criação de $b"
  grep -q "^postgres: alter database \"${b}__rest\" rename to \"$b\"$" "$T/sql" || falha "sem o RENAME de $b: $(cat "$T/sql")"
done
[ "$(fotografar "$T/resgate")" = "$foto_antes" ] || falha "a pasta mudou: $(diff <(echo "$foto_antes") <(fotografar "$T/resgate"))"
grep -q "pasta $T/resgate/$DIA: 2 dump(s) conferido(s)" "$T/log" || falha "log: $(cat "$T/log")"
grep -q 'Próximo passo: implantar.sh tarefa migrar-empresas' "$T/log" || falha "sem o aviso do migrar-empresas"
[ -z "$(find "$T/trabalho" -name '*.dump' -o -name 'manifesto*')" ] || falha "sobrou arquivo em /trabalho: $(ls "$T/trabalho")"
confere "restaurar --pasta: sem as ARMAZENAMENTO_* nem o bucket, lê os dumps na pasta só leitura (nada criado, mudado ou apagado nela); cada banco restaurado no temporário <banco>__rest e renomeado no fim, sem a marca"

restaurar_pasta "$DIA" genesis_emp_1001 --como genesis_emp_1001_copia --pasta "$T/resgate/" ||
  falha "restaurar --pasta --como: $(cat "$T/log")"
grep -q '^CREATE DATABASE genesis_emp_1001_copia__rest WITH ' "$SERVIDOR/genesis_emp_1001_copia/criacao" || falha "criação do --como"
grep -q '^ALTER DATABASE genesis_emp_1001_copia__rest SET ' "$SERVIDOR/genesis_emp_1001_copia/ajustes" || falha "ajustes do --como"
[ ! -d "$SERVIDOR/genesis_emp_1001_copia__rest" ] || falha "sobrou o temporário do --como"
[ "$(cat "$SERVIDOR/genesis_emp_1001_copia/conteudo")" = "$(sha_de "$T/resgate/$DIA/genesis_emp_1001.dump")" ] || falha "conteúdo do --como"
confere "restaurar --pasta --como: o banco ao lado com o CREATE e os ajustes do original"

# Recusas: nada é criado no servidor. Cada caso: pasta, alvo, trecho esperado da mensagem.
recusa() { # descrição trecho argumentos...
  local descricao=$1 trecho=$2 r=0
  shift 2
  servidor_vazio
  restaurar_pasta "$@" || r=$?
  [ "$r" = 1 ] || falha "$descricao: deveria sair 1 (saiu $r): $(cat "$T/log")"
  grep -qF -e "$trecho" "$T/log" || falha "$descricao: sem '$trecho': $(cat "$T/log")"
  [ -z "$(bancos_no_servidor)" ] || falha "$descricao: criou $(bancos_no_servidor)"
}
copia_resgate() { # nome → pasta nova (gravável) com o dia do resgate
  rm -rf "${T:?}/${1:?}"
  mkdir -p "$T/$1"
  cp -r "$T/resgate/$DIA" "$T/$1/"
  chmod -R u+w "$T/$1"
}

copia_resgate sha-errado
printf 'x' >>"$T/sha-errado/$DIA/genesis_emp_1001.dump"
recusa 'sha256 errado' 'sha256 de genesis_emp_1001 não confere com o manifesto' "$DIA" todos --pasta "$T/sha-errado"
grep -q 'Nada foi restaurado' "$T/log" || falha "sha256 errado sem 'Nada foi restaurado'"
for arquivo in '../genesis_control.dump' 'sub/genesis_control.dump' '/etc/passwd' 'outro.dump' 'genesis_control.dump.gz' ''; do
  copia_resgate caminho
  jq --arg a "$arquivo" '(.bancos[] | select(.banco == "genesis_control") | .arquivo) = $a' "$T/resgate/$DIA/manifesto.json" \
    >"$T/caminho/$DIA/manifesto.json"
  recusa "arquivo '$arquivo' no manifesto" "só 'genesis_control.dump', sem caminho" "$DIA" todos --pasta "$T/caminho"
done
copia_resgate nome-ruim
jq '.bancos[0].banco = "genesis_control; drop"' "$T/resgate/$DIA/manifesto.json" >"$T/nome-ruim/$DIA/manifesto.json"
recusa 'nome de banco fora do formato' 'nome de banco inválido no manifesto' "$DIA" todos --pasta "$T/nome-ruim"
recusa 'pasta que não existe' "a pasta $T/nao-existe não existe" "$DIA" todos --pasta "$T/nao-existe"
recusa 'dia que não está na pasta' "não tem o dia 2020-01-01" 2020-01-01 todos --pasta "$T/resgate"
copia_resgate sem-manifesto
rm -f "${T:?}/sem-manifesto/$DIA/manifesto.json"
recusa 'sem manifesto' "sem manifesto: $T/sem-manifesto/$DIA/manifesto.json não existe" "$DIA" todos --pasta "$T/sem-manifesto"
copia_resgate manifesto-ruim
echo 'isto não é json' >"$T/manifesto-ruim/$DIA/manifesto.json"
recusa 'manifesto ilegível' 'não é um manifesto do genesis-backup' "$DIA" todos --pasta "$T/manifesto-ruim"
copia_resgate outro-dia
jq '.dia = "2020-01-01"' "$T/resgate/$DIA/manifesto.json" >"$T/outro-dia/$DIA/manifesto.json"
recusa 'manifesto de outro dia' "é do dia '2020-01-01', não de $DIA" "$DIA" todos --pasta "$T/outro-dia"
copia_resgate sem-dump
rm -f "${T:?}/sem-dump/$DIA/genesis_emp_1001.dump"
recusa 'dump que falta' "falta o dump $T/sem-dump/$DIA/genesis_emp_1001.dump" "$DIA" todos --pasta "$T/sem-dump"
recusa 'banco fora do manifesto' 'o backup de '"$DIA"' não tem o banco genesis_emp_9' "$DIA" genesis_emp_9 --pasta "$T/resgate"
recusa '--pasta sem valor' '--pasta precisa de uma pasta.' "$DIA" todos --pasta
recusa '--pasta vazio' '--pasta precisa de uma pasta.' "$DIA" todos --pasta ''
recusa 'destino longo demais para o temporário' 'longo demais para a restauração' \
  "$DIA" genesis_emp_1001 --como "genesis_emp_1001_$(printf 'x%.0s' {1..41})" --pasta "$T/resgate"
confere "restaurar --pasta recusa sem criar nenhum banco: sha256 errado (de qualquer dump pedido), arquivo com caminho ou fora de <banco>.dump, nome de banco ruim ou longo demais para o temporário, pasta, dia, manifesto ou dump ausentes, manifesto de outro dia"

# --- A restauração que falha ou é interrompida não deixa banco com o nome final -------------------------------------

servidor_vazio
r=0
FALHA_PG_RESTORE=genesis_emp_1001 restaurar_pasta "$DIA" todos --pasta "$T/resgate" || r=$?
[ "$r" = 1 ] || falha "pg_restore falho deveria sair 1 (saiu $r): $(cat "$T/log")"
[ "$(bancos_no_servidor)" = 'genesis_control ' ] || falha "bancos depois da falha: $(bancos_no_servidor)"
grep -q 'restauração de genesis_emp_1001 falhou: o banco temporário genesis_emp_1001__rest foi apagado e genesis_emp_1001 não foi criado' "$T/log" ||
  falha "log sem o temporário apagado: $(cat "$T/log")"
[ "$(grep -c '^postgres: drop database' "$T/sql")" = 1 ] &&
  grep -q '^postgres: drop database if exists "genesis_emp_1001__rest" with (force)$' "$T/sql" || falha "DROP: $(grep drop "$T/sql")"
grep -q "^postgres: comment on database \"genesis_emp_1001__rest\" is '$MARCA_RESTAURACAO'$" "$T/sql" || falha "sem a marca antes do pg_restore"
! grep -q 'rename to "genesis_emp_1001"' "$T/sql" || falha "renomeou o banco que falhou"
# No `todos`, o log diz o que ficou e o comando de cada banco que falta (repetir o `todos` recusaria).
grep -q 'já restaurado(s), ficam no servidor: genesis_control$' "$T/log" &&
  grep -q 'falta(m): genesis_emp_1001 \.' "$T/log" &&
  grep -qF "  restaurar $DIA genesis_emp_1001 --pasta $T/resgate" "$T/log" || falha "orientação do todos que falhou: $(cat "$T/log")"
# Repetir o mesmo `todos`: recusa (saída 4) antes de criar ou apagar qualquer coisa, apontando o que falta.
: >"$T/sql"
r=0
restaurar_pasta "$DIA" todos --pasta "$T/resgate" || r=$?
[ "$r" = "$SAIDA_BANCO_EXISTE" ] || falha "todos repetido deveria sair $SAIDA_BANCO_EXISTE (saiu $r): $(cat "$T/log")"
grep -q 'já existe(m) no servidor (restaurado(s) por inteiro.*: genesis_control$' "$T/log" &&
  grep -qF "  restaurar $DIA genesis_emp_1001 --pasta $T/resgate" "$T/log" &&
  ! grep -qF "  restaurar $DIA genesis_control" "$T/log" || falha "todos repetido sem a orientação: $(cat "$T/log")"
! grep -q -e 'drop database' -e 'CREATE DATABASE' -e 'comment on' -e 'rename' "$T/sql" || falha "o todos repetido mexeu no servidor: $(cat "$T/sql")"
[ "$(bancos_no_servidor)" = 'genesis_control ' ] || falha "bancos depois do todos repetido: $(bancos_no_servidor)"
restaurar_pasta "$DIA" genesis_emp_1001 --pasta "$T/resgate" || falha "segunda tentativa: $(cat "$T/log")"
[ "$(cat "$SERVIDOR/genesis_emp_1001/conteudo")" = "$(sha_de "$T/resgate/$DIA/genesis_emp_1001.dump")" ] || falha "conteúdo da segunda tentativa"
[ ! -e "$SERVIDOR/genesis_emp_1001/comentario" ] || falha "a segunda tentativa ficou com a marca"
r=0
restaurar_pasta "$DIA" todos --pasta "$T/resgate" || r=$?
[ "$r" = "$SAIDA_BANCO_EXISTE" ] && grep -q "todos os bancos do backup de $DIA já existem no servidor" "$T/log" ||
  falha "todos com tudo restaurado: saída $r, $(cat "$T/log")"
confere "pg_restore que falha: o temporário (e só ele) é apagado e o nome final nunca aparece, o já restaurado fica; o todos diz o que falta e o comando de cada um; repetir o todos sai com 4 sem tocar em nada; a segunda tentativa só do que falta funciona"

echo original >"$SERVIDOR/genesis_emp_1001/conteudo"
: >"$T/sql"
r=0
restaurar_pasta "$DIA" genesis_emp_1001 --pasta "$T/resgate" || r=$?
[ "$r" = "$SAIDA_BANCO_EXISTE" ] && grep -q 'o banco genesis_emp_1001 já existe no servidor: a restauração nunca escreve por cima' "$T/log" ||
  falha "banco existente: saída $r, $(cat "$T/log")"
[ "$(cat "$SERVIDOR/genesis_emp_1001/conteudo")" = original ] || falha "o banco existente foi tocado"
! grep -q -e 'drop database' -e 'CREATE DATABASE' -e 'comment on' -e 'rename' "$T/sql" || falha "mexeu no banco existente: $(cat "$T/sql")"
confere "banco que já existia: recusado antes de tudo com a saída $SAIDA_BANCO_EXISTE, nunca apagado, marcado nem renomeado"

# O DROP do temporário também falha: ele sobra marcado (o nome final não existe), e a próxima restauração o apaga.
servidor_vazio
r=0
FALHA_PG_RESTORE=genesis_emp_1001 FALHA_DROP=1 restaurar_pasta "$DIA" genesis_emp_1001 --pasta "$T/resgate" || r=$?
[ "$r" = 1 ] || falha "pg_restore e DROP falhos: saída $r"
grep -q 'temporário genesis_emp_1001__rest NÃO pôde ser apagado agora: a próxima restauração o apaga' "$T/log" ||
  falha "log sem o DROP falho: $(cat "$T/log")"
[ "$(bancos_no_servidor)" = 'genesis_emp_1001__rest ' ] || falha "bancos depois do DROP falho: $(bancos_no_servidor)"
[ "$(cat "$SERVIDOR/genesis_emp_1001__rest/comentario")" = "$MARCA_RESTAURACAO" ] || falha "o temporário que sobrou não tem a marca"
restaurar_pasta "$DIA" genesis_emp_1001 --pasta "$T/resgate" || falha "restauração depois do DROP falho: $(cat "$T/log")"
grep -q 'o banco temporário genesis_emp_1001__rest, que sobrou de uma restauração interrompida, foi apagado' "$T/log" ||
  falha "log sem o temporário velho apagado: $(cat "$T/log")"
grep -q '^postgres: drop database "genesis_emp_1001__rest"$' "$T/sql" || falha "o temporário velho não foi apagado com o DROP comum: $(grep drop "$T/sql")"
[ "$(bancos_no_servidor)" = 'genesis_emp_1001 ' ] && [ "$(cat "$SERVIDOR/genesis_emp_1001/conteudo")" = "$(sha_de "$T/resgate/$DIA/genesis_emp_1001.dump")" ] ||
  falha "depois do temporário velho: $(bancos_no_servidor)"
confere "DROP que também falha: sobra só o temporário marcado (nunca o nome final), e a restauração seguinte o apaga e recomeça"

# O processo morto à força (SIGKILL, VPS reiniciada) deixa o temporário: pela metade e marcado, ou vazio e sem marca
# (morto entre o CREATE e o COMMENT). Os dois são apagados pela próxima; se não der (alguém conectado), recusa.
for marcado in sim nao; do
  servidor_vazio
  mkdir -p "$SERVIDOR/genesis_emp_1001__rest"
  [ "$marcado" = nao ] || { printf '%s' "$MARCA_RESTAURACAO" >"$SERVIDOR/genesis_emp_1001__rest/comentario" && echo parcial >"$SERVIDOR/genesis_emp_1001__rest/conteudo"; }
  restaurar_pasta "$DIA" genesis_emp_1001 --pasta "$T/resgate" || falha "temporário velho ($marcado marcado): $(cat "$T/log")"
  [ "$(bancos_no_servidor)" = 'genesis_emp_1001 ' ] && [ "$(cat "$SERVIDOR/genesis_emp_1001/conteudo")" = "$(sha_de "$T/resgate/$DIA/genesis_emp_1001.dump")" ] ||
    falha "temporário velho ($marcado marcado): $(bancos_no_servidor)"
done
servidor_vazio
mkdir -p "$SERVIDOR/genesis_emp_1001__rest"
r=0
FALHA_DROP=1 restaurar_pasta "$DIA" genesis_emp_1001 --pasta "$T/resgate" || r=$?
[ "$r" = 1 ] && grep -q 'sobrou o banco temporário genesis_emp_1001__rest de uma restauração interrompida e ele não pôde ser apagado' "$T/log" ||
  falha "temporário velho que não sai: saída $r, $(cat "$T/log")"
[ "$(bancos_no_servidor)" = 'genesis_emp_1001__rest ' ] && ! grep -q 'CREATE DATABASE' "$T/sql" || falha "seguiu com o temporário velho: $(cat "$T/sql")"
confere "temporário que sobrou de um processo morto (marcado e pela metade, ou vazio sem marca): a próxima restauração apaga e recomeça; se não der, recusa sem criar nada"

# INT, TERM e HUP no meio do pg_restore (Ctrl+C, docker stop, sessão SSH caída): o trap para o pg_restore e apaga o
# temporário; o nome final não aparece.
for sinal in TERM INT HUP; do
  servidor_vazio
  rm -f "$T/pg_restore-terminou"
  r=0
  SINAL_PG_RESTORE=genesis_emp_1001:$sinal restaurar_pasta "$DIA" todos --pasta "$T/resgate" || r=$?
  case "$sinal" in TERM) esperado=143 ;; INT) esperado=130 ;; HUP) esperado=129 ;; esac
  [ "$r" = "$esperado" ] || falha "$sinal no pg_restore deveria sair $esperado (saiu $r): $(cat "$T/log")"
  grep -q "restauração interrompida ($sinal): o banco temporário genesis_emp_1001__rest foi apagado" "$T/log" ||
    falha "$sinal sem o log da interrupção: $(cat "$T/log")"
  grep -q '^postgres: drop database if exists "genesis_emp_1001__rest" with (force)$' "$T/sql" || falha "$sinal: DROP: $(grep drop "$T/sql")"
  [ "$(bancos_no_servidor)" = 'genesis_control ' ] || falha "$sinal: bancos: $(bancos_no_servidor)"
  [ ! -e "$T/pg_restore-terminou" ] || falha "$sinal: o pg_restore não foi parado"
done
confere "INT, TERM e HUP no meio do pg_restore: ele é parado, o temporário apagado (DROP WITH FORCE), o já restaurado fica e o nome final não aparece (saída 128 + sinal)"

# O sinal durante o psql do RENAME só roda o trap quando ele termina: o destino já existe, completo. O log não pode
# dizer que o temporário foi apagado e o destino não foi criado; o banco fica (e a saída é a do sinal).
servidor_vazio
r=0
SINAL_RENAME=genesis_emp_1001:TERM restaurar_pasta "$DIA" todos --pasta "$T/resgate" || r=$?
[ "$r" = 143 ] || falha "TERM no RENAME deveria sair 143 (saiu $r): $(cat "$T/log")"
grep -q 'restauração interrompida (TERM) logo depois do RENAME: o banco genesis_emp_1001 já estava completo no servidor e fica' "$T/log" &&
  ! grep -q 'o banco de destino não foi criado' "$T/log" || falha "TERM no RENAME: log: $(cat "$T/log")"
! grep -q 'drop database if exists "genesis_emp_1001__rest"' "$T/sql" || falha "TERM no RENAME: DROP sem motivo: $(grep drop "$T/sql")"
[ "$(bancos_no_servidor)" = 'genesis_control genesis_emp_1001 ' ] &&
  [ "$(cat "$SERVIDOR/genesis_emp_1001/conteudo")" = "$(sha_de "$T/resgate/$DIA/genesis_emp_1001.dump")" ] &&
  [ ! -e "$SERVIDOR/genesis_emp_1001/comentario" ] || falha "TERM no RENAME: bancos: $(bancos_no_servidor)"
confere "sinal durante o RENAME: o trap vê o destino já completo, não diz que ele não foi criado e não apaga nada (saída 128 + sinal)"

# A restauração num bash que começou com o SIGINT ignorado (num `&` de script não interativo): o trap do INT não pega
# e o SIGINT tem de continuar ignorado do primeiro banco ao último. Com o `trap -` no fim do genesis_control, o bash
# 5.2 o punha no padrão, e o SIGINT no genesis_emp_1001 matava a restauração sem trap (saída 130, sem log, o temporário
# e o pg_restore ficavam). No genesis_emp_1001, o SIGINT tem de estar ignorado (o /proc do processo); depois chegam um
# INT (ignorado) e um TERM (o trap): sai 143 e apaga o temporário.
restaurar_pasta_sigint_ignorado() { # argumentos do restaurar → código de saída; log em $T/log
  local r=0
  # Um processo novo (o ignorado desde o início não se reproduz num subshell): o script e os dublês de novo.
  env --ignore-signal=INT DUBLES="$(declare -f falha sql nome_entre_aspas sigint_ignorado pg_restore restaurar_pasta)" \
    T="$T" SERVIDOR="$SERVIDOR" SINAL_PG_RESTORE="$SINAL_PG_RESTORE" CONFERIR_SIGINT_IGNORADO=1 \
    bash -c 'set -euo pipefail
      source "$1"
      shift
      eval "$DUBLES"
      FALHA_PG_RESTORE="" FALHA_DROP=""
      [ -n "$(trap -p INT)" ] || falha "o SIGINT deveria começar ignorado neste processo"
      preparar_banco
      restaurar_pasta "$@"' _ "$AQUI/genesis-backup.sh" "$@" || r=$?
  return "$r"
}
servidor_vazio
rm -f "$T/pg_restore-terminou" "$T/sigint-no-pg_restore"
r=0
SINAL_PG_RESTORE=genesis_emp_1001:INT+TERM restaurar_pasta_sigint_ignorado "$DIA" todos --pasta "$T/resgate" || r=$?
[ "$(cat "$T/sigint-no-pg_restore" 2>/dev/null)" = ignorado ] ||
  falha "SIGINT ignorado desde o início: no genesis_emp_1001 (depois do genesis_control) ele deveria continuar ignorado: $(cat "$T/sigint-no-pg_restore" 2>/dev/null), saída $r, $(cat "$T/log")"
[ "$r" = 143 ] || falha "SIGINT ignorado desde o início: deveria sair 143 pelo TERM (saiu $r): $(cat "$T/log")"
grep -q 'restauração interrompida (TERM): o banco temporário genesis_emp_1001__rest foi apagado' "$T/log" ||
  falha "SIGINT ignorado desde o início: sem o log da interrupção: $(cat "$T/log")"
! grep -q 'restauração interrompida (INT)' "$T/log" || falha "SIGINT ignorado desde o início: o INT não deveria ter trap: $(cat "$T/log")"
[ "$(bancos_no_servidor)" = 'genesis_control ' ] || falha "SIGINT ignorado desde o início: bancos: $(bancos_no_servidor)"
[ ! -e "$T/pg_restore-terminou" ] || falha "SIGINT ignorado desde o início: o pg_restore não foi parado"
confere "restauração num bash que começou com o SIGINT ignorado: ele continua ignorado depois do primeiro banco (nada de trap - que o volte ao padrão); o TERM ainda para o pg_restore e apaga o temporário"

servidor_vazio
r=0
(restaurar "$DIA" todos) >"$T/log" 2>&1 || r=$?
[ "$r" = 0 ] || falha "restaurar do bucket: $(cat "$T/log")"
[ "$(bancos_no_servidor)" = 'genesis_control genesis_emp_1001 ' ] || falha "bancos do bucket: $(bancos_no_servidor)"
grep -q "baixando backups/$DIA/genesis_control.dump" "$T/log" || falha "log do bucket: $(cat "$T/log")"
[ -z "$(find "$T/trabalho" -name '*.dump' -o -name 'manifesto*')" ] || falha "sobrou arquivo em /trabalho: $(ls "$T/trabalho")"
confere "restaurar do bucket (sem --pasta) continua igual: baixa, confere e apaga os temporários"

# O script de verdade, sem nenhuma variável do bucket: com --pasta chega à conferência da pasta; sem, pede a variável.
r=0
saida=$(env -i PATH="$PATH" BACKUP_TMP="$T/tmp" BACKUP_TRABALHO="$T/trabalho" DATABASE_URL="$DATABASE_URL" \
  bash "$AQUI/genesis-backup.sh" restaurar "$DIA" todos --pasta "$T/nao-existe" 2>&1) || r=$?
[ "$r" = 1 ] && grep -q "a pasta $T/nao-existe não existe" <<<"$saida" || falha "script com --pasta: saída $r, $saida"
r=0
saida=$(env -i PATH="$PATH" BACKUP_TMP="$T/tmp" BACKUP_TRABALHO="$T/trabalho" DATABASE_URL="$DATABASE_URL" \
  bash "$AQUI/genesis-backup.sh" restaurar "$DIA" todos 2>&1) || r=$?
[ "$r" = 1 ] && grep -q 'falta a variável ARMAZENAMENTO_ENDPOINT' <<<"$saida" || falha "script sem --pasta: saída $r, $saida"
confere "genesis-backup restaurar: só o DATABASE_URL com --pasta; o bucket continua obrigatório sem ela"

# --- garantir-bucket --------------------------------------------------------------------------------------------------

rodar_garantir() { # → código de saída; log em $T/log
  local r=0
  (
    # shellcheck disable=SC2030 # de propósito: o endpoint do teste só vale dentro deste subshell.
    ARMAZENAMENTO_ENDPOINT=${ENDPOINT_TESTE:-http://genesis-armazenamento:9000}
    preparar_bucket
    garantir_bucket
  ) >"$T/log" 2>&1 || r=$?
  return "$r"
}
segredos_fora_do_log() { ! grep -qF -e segredo-de-teste -e segredo-da-origem "$T/log" || falha "segredo no log: $(cat "$T/log")"; }

: >"$T/chamadas"
touch "$T/sem-bucket"
rodar_garantir || falha "garantir-bucket: $(cat "$T/log")"
[ ! -e "$T/sem-bucket" ] || falha "o bucket não foi criado"
[ "$(cat "$T/chamadas")" = $'HEAD \nPUT \nPUT ?versioning\nPUT ?lifecycle' ] || falha "chamadas: $(cat "$T/chamadas")"
[ ! -s "$T/config-criacao" ] || falha "na região auto a criação vai sem corpo: $(cat "$T/config-criacao")"
grep -q '<Status>Enabled</Status>' "$T/config-versioning" || falha "versionamento: $(cat "$T/config-versioning")"
grep -q '<NoncurrentDays>90</NoncurrentDays>' "$T/config-lifecycle" &&
  grep -q '<Prefix>backups/</Prefix>.*<NoncurrentDays>1</NoncurrentDays>' "$T/config-lifecycle" &&
  grep -q '<DaysAfterInitiation>1</DaysAfterInitiation>' "$T/config-lifecycle" || falha "ciclo de vida: $(cat "$T/config-lifecycle")"
! grep -q '<Expiration>' "$T/config-lifecycle" || falha "o ciclo de vida não pode vencer os objetos atuais"
[ "$(base64 -d <"$T/config-lifecycle.md5" | od -An -tx1 | tr -d ' \n')" = "$(md5sum "$T/config-lifecycle" | cut -c1-32)" ] ||
  falha "Content-MD5 do ciclo de vida: $(cat "$T/config-lifecycle.md5")"
grep -q 'bucket teste criado' "$T/log" && grep -q 'versionamento ligado' "$T/log" || falha "log: $(cat "$T/log")"
segredos_fora_do_log
: >"$T/chamadas"
rodar_garantir || falha "garantir-bucket de novo: $(cat "$T/log")"
[ "$(cat "$T/chamadas")" = $'HEAD \nPUT ?versioning\nPUT ?lifecycle' ] || falha "chamadas da segunda vez: $(cat "$T/chamadas")"
grep -q 'bucket teste já existe' "$T/log" || falha "log da segunda vez: $(cat "$T/log")"
touch "$T/sem-bucket"
ARMAZENAMENTO_REGIAO=sa-east-1 rodar_garantir || falha "garantir-bucket em sa-east-1: $(cat "$T/log")"
[ "$(cat "$T/config-criacao")" = '<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>sa-east-1</LocationConstraint></CreateBucketConfiguration>' ] ||
  falha "criação fora da us-east-1 sem a LocationConstraint: $(cat "$T/config-criacao")"
confere "garantir-bucket: HEAD 404 → cria (sem corpo na região auto; com a LocationConstraint em sa-east-1); versionamento e ciclo de vida (Content-MD5 certo, sem vencer objeto atual); de novo: não recria e reaplica (idempotente)"

: >"$T/chamadas"
ENDPOINT_TESTE=https://storage.googleapis.com rodar_garantir || falha "garantir-bucket no Google: $(cat "$T/log")"
[ "$(cat "$T/chamadas")" = 'HEAD ' ] || falha "no Google, só o HEAD: $(cat "$T/chamadas")"
confere "garantir-bucket no Google: só confere que existe (versionamento e regras são do console)"

r=0
FALHAS='HEAD||403' rodar_garantir || r=$?
[ "$r" = 1 ] && grep -q 'não respondeu como esperado (HTTP 403; 403 = a chave não tem acesso a ele)' "$T/log" ||
  falha "HEAD 403: saída $r, $(cat "$T/log")"
segredos_fora_do_log
r=0
FALHAS='HEAD||rede' rodar_garantir || r=$?
[ "$r" = 1 ] && grep -q 'sem resposta de http://genesis-armazenamento:9000: Could not resolve host' "$T/log" ||
  falha "HEAD sem rede: saída $r, $(cat "$T/log")"
touch "$T/sem-bucket"
r=0
FALHAS='PUT|?|500' rodar_garantir || r=$?
[ "$r" = 1 ] && grep -q 'não deu para criar o bucket teste (HTTP 500 AccessDenied' "$T/log" || falha "criação falha: saída $r, $(cat "$T/log")"
rm -f "${T:?}/sem-bucket"
r=0
FALHAS='PUT|?versioning|403' rodar_garantir || r=$?
[ "$r" = 1 ] && grep -q 'o versionamento do bucket teste não foi ligado (HTTP 403' "$T/log" || falha "versionamento falho: saída $r, $(cat "$T/log")"
r=0
FALHAS='PUT|?lifecycle|501' rodar_garantir || r=$?
[ "$r" = 0 ] && grep -q 'ATENÇÃO: as regras de ciclo de vida não foram aceitas (HTTP 501' "$T/log" ||
  falha "ciclo de vida falho: saída $r, $(cat "$T/log")"
segredos_fora_do_log
confere "garantir-bucket: 403 e sem rede no HEAD, criação e versionamento falhos = erro com o motivo (sem a chave); ciclo de vida recusado = aviso"

# --- O usuário da API no RustFS (BV-B8) -------------------------------------------------------------------------------

# usar_chave_raiz: com as RUSTFS_*, a chave raiz vira a do bucket e a do genesis-servicos.env fica como a da API.
(
  ARMAZENAMENTO_CHAVE_ACESSO=genesis-api ARMAZENAMENTO_CHAVE_SECRETA=segredo-da-api-de-teste
  RUSTFS_ACCESS_KEY=raizteste RUSTFS_SECRET_KEY=segredo-raiz-de-teste
  usar_chave_raiz
  [ "$ARMAZENAMENTO_CHAVE_ACESSO:$ARMAZENAMENTO_CHAVE_SECRETA" = raizteste:segredo-raiz-de-teste ] &&
    [ "$API_CHAVE_ACESSO:$API_CHAVE_SECRETA" = genesis-api:segredo-da-api-de-teste ] && [ "$CHAVE_RAIZ" = 1 ] ||
    falha "usar_chave_raiz com as RUSTFS_*: $ARMAZENAMENTO_CHAVE_ACESSO $API_CHAVE_ACESSO ${CHAVE_RAIZ:-}"
  unset RUSTFS_ACCESS_KEY
  ARMAZENAMENTO_CHAVE_ACESSO=genesis-api ARMAZENAMENTO_CHAVE_SECRETA=segredo-da-api-de-teste
  usar_chave_raiz
  [ "$ARMAZENAMENTO_CHAVE_ACESSO" = genesis-api ] && [ -z "$CHAVE_RAIZ" ] || falha "usar_chave_raiz sem a RUSTFS_ACCESS_KEY: $ARMAZENAMENTO_CHAVE_ACESSO"
) || exit 1
confere "usar_chave_raiz: com RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY o bucket usa a chave raiz e a do genesis-servicos.env fica para o usuário da API; sem uma delas, nada muda"

rodar_garantir_raiz() { # → código de saída; log em $T/log
  local r=0
  (
    # shellcheck disable=SC2030,SC2031 # de propósito: as chaves do teste só valem dentro deste subshell.
    ARMAZENAMENTO_ENDPOINT=http://genesis-armazenamento:9000
    ARMAZENAMENTO_CHAVE_ACESSO=${API_ACESSO_TESTE-genesis-api}
    ARMAZENAMENTO_CHAVE_SECRETA=${API_SECRETA_TESTE-segredo-da-api-de-teste}
    RUSTFS_ACCESS_KEY=raizteste RUSTFS_SECRET_KEY=segredo-raiz-de-teste
    usar_chave_raiz
    preparar_bucket
    garantir_bucket
  ) >"$T/log" 2>&1 || r=$?
  return "$r"
}
sem_segredo_da_api() {
  segredos_fora_do_log
  ! grep -qF -e segredo-da-api-de-teste -e segredo-raiz-de-teste "$T/log" || falha "segredo no log: $(cat "$T/log")"
  [ ! -e "$T/tmp/genesis-backup.usuario-api.json" ] || falha "sobrou o corpo com o segredo da API no tmpfs"
}

: >"$T/chamadas"
rm -f "$T"/admin-*
rodar_garantir_raiz || falha "garantir-bucket com o usuário da API: $(cat "$T/log")"
[ "$(cat "$T/chamadas")" = "HEAD 
PUT ?versioning
PUT ?lifecycle
ADMIN PUT add-canned-policy?name=genesis-api
ADMIN PUT add-user?accessKey=genesis-api
ADMIN PUT set-user-or-group-policy?policyName=genesis-api&userOrGroup=genesis-api&isGroup=false
API HEAD emp/.genesis-conferencia-da-politica
API HEAD backups/.genesis-conferencia-da-politica
API GET ?versioning" ] || falha "chamadas do garantir-bucket com o usuário da API: $(cat "$T/chamadas")"
jq -e '.Version == "2012-10-17" and
  (.Statement | map(select(.Effect == "Allow")) | map(.Resource[]) | sort) == ["arn:aws:s3:::teste/backups/estado.json", "arn:aws:s3:::teste/emp/*"] and
  (.Statement[] | select(.Sid == "ArquivosDaApi") | .Action | sort) == ["s3:AbortMultipartUpload", "s3:DeleteObject", "s3:GetObject", "s3:PutObject"] and
  (.Statement[] | select(.Sid == "EstadoDoBackup") | .Action) == ["s3:GetObject"] and
  (.Statement[] | select(.Sid == "NadaNosBackups") | .Effect == "Deny" and .Resource == ["arn:aws:s3:::teste/backups/*"] and
    (.Action | index("s3:PutObject") and index("s3:DeleteObject") and index("s3:DeleteObjectVersion"))) and
  (.Statement[] | select(.Sid == "NadaNoBucket") | .Effect == "Deny" and .Resource == ["arn:aws:s3:::teste", "arn:aws:s3:::teste/*"] and
    (.Action | index("s3:PutBucketVersioning") and index("s3:PutBucketLifecycle") and index("s3:PutBucketPolicy") and index("s3:DeleteObjectVersion")))' \
  "$T/admin-add-canned-policy" >/dev/null || falha "política genesis-api: $(cat "$T/admin-add-canned-policy")"
! jq -e '[.Statement[] | select(.Effect == "Allow") | .Action[]] | index("s3:ListBucket") or index("s3:DeleteObjectVersion") or index("s3:*")' \
  "$T/admin-add-canned-policy" >/dev/null || falha "a política da API não pode listar o bucket nem apagar versões"
jq -e '. == {secretKey: "segredo-da-api-de-teste", status: "enabled"}' "$T/admin-add-user" >/dev/null ||
  falha "corpo do add-user: $(jq -c 'del(.secretKey)' "$T/admin-add-user")"
grep -q 'usuário da API (genesis-api) com a política genesis-api' "$T/log" || falha "log: $(cat "$T/log")"
[ ! -e "$T/tmp/genesis-backup.curl-api" ] || falha "sobrou a configuração do curl com a chave da API"
sem_segredo_da_api
: >"$T/chamadas"
rodar_garantir_raiz || falha "garantir-bucket com o usuário da API de novo: $(cat "$T/log")"
[ "$(grep -c '^ADMIN ' "$T/chamadas")" = 3 ] && [ "$(grep -c '^API ' "$T/chamadas")" = 3 ] ||
  falha "garantir-bucket de novo, com o usuário da API: $(cat "$T/chamadas")"
confere "garantir-bucket no RustFS com a chave raiz: política genesis-api (emp/* e só o backups/estado.json; negados backups/*, as versões, o versionamento, o ciclo de vida e a política do bucket), o usuário com o segredo do genesis-servicos.env (num arquivo, fora da linha de comando e do log), o vínculo e a conferência com a chave da API; de novo: o mesmo (idempotente)"

r=0
API_ACESSO_TESTE=raizteste rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'ainda são a chave raiz do RustFS' "$T/log" || falha "chave da API = raiz: saída $r, $(cat "$T/log")"
r=0
API_SECRETA_TESTE=segredo-raiz-de-teste rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'ainda são a chave raiz do RustFS' "$T/log" || falha "segredo da API = raiz: saída $r, $(cat "$T/log")"
r=0
API_ACESSO_TESTE='genesis api' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'ARMAZENAMENTO_CHAVE_ACESSO do genesis-servicos.env fora do formato' "$T/log" || falha "nome inválido: saída $r, $(cat "$T/log")"
r=0
API_SECRETA_TESTE='' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'faltam as ARMAZENAMENTO_CHAVE_\* (a chave da API)' "$T/log" || falha "sem o segredo da API: saída $r, $(cat "$T/log")"
: >"$T/chamadas"
r=0
ADMIN_FALHA='add-user|400' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'o RustFS não aceitou o usuário da API genesis-api (HTTP 400 InvalidArgument' "$T/log" ||
  falha "add-user recusado: saída $r, $(cat "$T/log")"
! grep -q '^API \|set-user-or-group-policy' "$T/chamadas" || falha "seguiu depois do add-user recusado: $(cat "$T/chamadas")"
sem_segredo_da_api
r=0
ADMIN_FALHA='add-canned-policy|500' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'o RustFS não aceitou a política genesis-api (HTTP 500' "$T/log" || falha "política recusada: saída $r, $(cat "$T/log")"
r=0
API_CODIGOS='HEAD|backups/*||404' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'a política genesis-api não está valendo: a chave da API chega a backups/ (HEAD: HTTP 404' "$T/log" ||
  falha "política sem efeito em backups/: saída $r, $(cat "$T/log")"
r=0
API_CODIGOS='GET||versioning|200' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'lê a configuração do bucket (GET ?versioning: HTTP 200' "$T/log" || falha "versionamento legível: saída $r, $(cat "$T/log")"
r=0
API_CODIGOS='HEAD|emp/*||403' rodar_garantir_raiz || r=$?
[ "$r" = 1 ] && grep -q 'a chave da API não lê os arquivos dela no RustFS (HEAD em emp/: HTTP 403' "$T/log" ||
  falha "chave da API errada: saída $r, $(cat "$T/log")"
[ ! -e "$T/tmp/genesis-backup.curl-api" ] || falha "a conferência que falhou deixou a configuração do curl com a chave da API"
sem_segredo_da_api
confere "garantir-bucket com o usuário da API: a chave da API igual à raiz (nome ou segredo), fora do formato ou ausente, a política ou o usuário recusados pelo RustFS e a conferência que falha (a chave da API chega a backups/ ou ao versionamento, ou não lê emp/) = erro com o motivo, sem segredo no log"

# --- copiar-bucket --------------------------------------------------------------------------------------------------

# Origem "do Google" (com a chave HMAC própria) e destino no RustFS; o destino começa com um estado.json próprio, um
# objeto igual ao da origem e um com tamanho diferente.
rm -rf "${T:?}/bucket" "${T:?}/bucket.meta" "${T:?}/versoes" "${T:?}/origem" "${T:?}/origem.meta"
mkdir -p "$T/bucket" "$T/versoes" "$T/origem"
FOTO='emp/1001/fotos/2026/11/foto do balcão é+&.jpg'
por_objeto "$T/origem" "$FOTO" 'jpeg da foto' image/jpeg "$(printf 'jpeg da foto' | sha256sum | cut -d' ' -f1)"
por_objeto "$T/origem" emp/1001/xml/abc.xml '<nfe/>' application/xml
por_objeto "$T/origem" emp/1001/xml/igual.xml '<igual/>' application/xml
por_objeto "$T/origem" emp/1001/xml/mudou.xml '<mudou de tamanho/>' application/xml
por_objeto "$T/origem" emp/1001/exportacoes/relatorio.xlsx 'planilha' \
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
por_objeto "$T/origem" emp/1001/vazio.bin ''
por_objeto "$T/origem" backups/2026-12-03/genesis_control.dump 'DUMP genesis_control'
por_objeto "$T/origem" backups/estado.json '{"status":"ok","de":"origem"}' application/json
# Uma origem S3 (RustFS, B2) devolve o sha256 em x-amz-meta-sha256; um Content-Type inválido vira octet-stream; a
# "pasta" vazia (chave terminada em /) é pulada sem GET nem PUT.
SHA_S3=$(printf 'objeto do s3' | sha256sum | cut -d' ' -f1)
por_objeto "$T/origem" emp/1001/s3/objeto.bin 'objeto do s3' application/pdf "$SHA_S3" x-amz
por_objeto "$T/origem" emp/1001/tipo-ruim.txt 'tipo ruim' 'texto sem barra'
echo emp/1001/pasta-vazia/ >"$T/origem.pastas"
por_objeto "$T/bucket" backups/estado.json '{"status":"ok","de":"destino, mais novo"}' application/json
por_objeto "$T/bucket" emp/1001/xml/igual.xml '<igual/>' application/xml
por_objeto "$T/bucket" emp/1001/xml/mudou.xml '<antigo/>' application/xml
foto_origem=$(fotografar "$T/origem")

rodar_copia() { # → código de saída; log em $T/log
  local r=0
  (
    # shellcheck disable=SC2031 # de propósito: o destino do teste só vale dentro deste subshell.
    export ARMAZENAMENTO_ENDPOINT=http://genesis-armazenamento:9000 ARMAZENAMENTO_REGIAO=us-east-1
    export ORIGEM_ENDPOINT=${ORIGEM_ENDPOINT_TESTE-https://storage.googleapis.com} ORIGEM_BUCKET=${ORIGEM_BUCKET_TESTE-bucket-antigo}
    export ORIGEM_CHAVE_ACESSO=GOOGorigem ORIGEM_CHAVE_SECRETA=segredo-da-origem
    preparar_bucket
    preparar_origem
    copiar_bucket
  ) >"$T/log" 2>&1 || r=$?
  return "$r"
}

: >"$T/chamadas"
PAGINA_CHAVES=3 rodar_copia || falha "copiar-bucket: $(cat "$T/log")"
for k in "$FOTO" emp/1001/xml/abc.xml emp/1001/xml/mudou.xml emp/1001/exportacoes/relatorio.xlsx emp/1001/vazio.bin \
  backups/2026-12-03/genesis_control.dump emp/1001/xml/igual.xml; do
  cmp -s "$T/origem/$k" "$T/bucket/$k" || falha "destino sem a cópia de '$k'"
done
[ "$(cat "$T/bucket.meta/emp/1001/s3/objeto.bin")" = "application/pdf"$'\t'"$SHA_S3" ] ||
  falha "sha256 vindo de x-amz-meta-sha256: $(cat "$T/bucket.meta/emp/1001/s3/objeto.bin")"
[ "$(cut -f1 "$T/bucket.meta/emp/1001/tipo-ruim.txt")" = application/octet-stream ] ||
  falha "Content-Type inválido: $(cat "$T/bucket.meta/emp/1001/tipo-ruim.txt")"
! grep -q 'pasta-vazia' "$T/chamadas" || falha "a pasta vazia foi baixada ou enviada: $(grep pasta-vazia "$T/chamadas")"
[ "$(cat "$T/bucket/backups/estado.json")" = '{"status":"ok","de":"destino, mais novo"}' ] || falha "o estado.json do destino foi trocado"
[ "$(cut -f1 "$T/bucket.meta/$FOTO")" = image/jpeg ] && [ "$(cut -f2 "$T/bucket.meta/$FOTO")" = "$(cut -f2 "$T/origem.meta/$FOTO")" ] ||
  falha "metadados da foto: $(cat "$T/bucket.meta/$FOTO")"
[ "$(cut -f1 "$T/bucket.meta/emp/1001/exportacoes/relatorio.xlsx")" = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ] ||
  falha "Content-Type da planilha: $(cat "$T/bucket.meta/emp/1001/exportacoes/relatorio.xlsx")"
grep -q '^PUT emp/1001/fotos/2026/11/foto%20do%20balc%C3%A3o%20%C3%A9%2B%26.jpg$' "$T/chamadas" ||
  falha "a chave não foi codificada por trecho: $(grep fotos "$T/chamadas")"
! grep -q '^PUT emp/1001/xml/igual.xml' "$T/chamadas" || falha "o objeto igual foi enviado de novo"
! grep '^ORIGEM ' "$T/chamadas" | grep -qv '^ORIGEM GET ' || falha "escreveu na origem: $(grep '^ORIGEM ' "$T/chamadas")"
[ "$(grep -c '^ORIGEM GET ?.*continuation-token=pos-' "$T/chamadas")" -ge 2 ] || falha "a listagem da origem não paginou"
[ "$(fotografar "$T/origem")" = "$foto_origem" ] || falha "a origem mudou"
grep -q 'cópia concluída: 8 copiado(s) (86 bytes), 3 pulado(s)' "$T/log" && grep -q ', 0 com falha' "$T/log" ||
  falha "resumo: $(grep 'cópia' "$T/log")"
[ ! -e "$T/trabalho/copia.tmp" ] && [ -z "$(find "$T/trabalho" -name 'copia*')" ] || falha "sobrou temporário: $(ls "$T/trabalho")"
segredos_fora_do_log
: >"$T/chamadas"
rodar_copia || falha "copiar-bucket de novo: $(cat "$T/log")"
grep -q 'cópia concluída: 0 copiado(s) (0 bytes), 11 pulado(s)' "$T/log" || falha "segunda cópia: $(grep 'cópia' "$T/log")"
! grep -q '^PUT ' "$T/chamadas" || falha "a segunda cópia enviou: $(grep '^PUT ' "$T/chamadas")"
confere "copiar-bucket: lista a origem paginada, copia com o Content-Type (o inválido vira octet-stream) e o sha256 (de x-goog ou x-amz; chave com espaço, acento, + e & codificada por trecho), pula o igual, a pasta vazia e o estado.json, troca o de tamanho diferente, nunca escreve na origem; de novo: nada a copiar"

for f in 'GET||403' 'GET||404' 'GET||rede'; do
  : >"$T/chamadas"
  r=0
  FALHAS_ORIGEM=$f rodar_copia || r=$?
  [ "$r" = 3 ] || falha "origem com $f deveria sair 3 (saiu $r): $(cat "$T/log")"
  grep -q 'o bucket de origem não respondeu (' "$T/log" && grep -q 'nada foi copiado' "$T/log" || falha "origem com $f: $(cat "$T/log")"
  ! grep -q '^PUT ' "$T/chamadas" || falha "origem com $f e algo enviado"
done
FALHAS_ORIGEM='GET||403' rodar_copia || true
grep -q 'o bucket de origem não respondeu (HTTP 403 AccessDenied' "$T/log" || falha "origem 403 sem o motivo: $(cat "$T/log")"
FALHAS_ORIGEM='GET||rede' rodar_copia || true
grep -q 'o bucket de origem não respondeu (sem resposta de https://storage.googleapis.com' "$T/log" || falha "origem sem rede: $(cat "$T/log")"
segredos_fora_do_log
confere "copiar-bucket: a origem em 403, 404 ou sem rede sai com 3 e o motivo, sem copiar nada"

rm -rf "${T:?}/bucket" "${T:?}/bucket.meta"
mkdir -p "$T/bucket"
r=0
FALHAS_ORIGEM='GET|emp/1001/xml/*|500' FALHAS='PUT|emp/1001/vazio.bin|507' rodar_copia || r=$?
[ "$r" = 1 ] || falha "objetos com falha deveriam sair 1 (saiu $r): $(cat "$T/log")"
grep -q 'FALHOU emp/1001/xml/abc.xml: origem: HTTP 500' "$T/log" && grep -q 'FALHOU emp/1001/vazio.bin: destino: HTTP 507' "$T/log" ||
  falha "log das falhas: $(cat "$T/log")"
grep -q ', 4 com falha' "$T/log" || falha "contagem das falhas: $(grep 'cópia' "$T/log")"
cmp -s "$T/origem/$FOTO" "$T/bucket/$FOTO" || falha "um objeto com falha impediu os outros"
[ ! -e "$T/trabalho/copia.tmp" ] || falha "sobrou o copia.tmp de um objeto com falha"
r=0
FALHAS='GET||403' rodar_copia || r=$?
[ "$r" = 1 ] && grep -q 'o bucket de destino não respondeu (HTTP 403' "$T/log" || falha "destino 403: saída $r, $(cat "$T/log")"
r=0
ORIGEM_ENDPOINT_TESTE=http://genesis-armazenamento:9000/ ORIGEM_BUCKET_TESTE=teste rodar_copia || r=$?
[ "$r" = 1 ] && grep -q 'a origem e o destino do copiar-bucket são o mesmo bucket' "$T/log" || falha "mesmo bucket: saída $r, $(cat "$T/log")"
r=0
ORIGEM_BUCKET_TESTE='' rodar_copia || r=$?
[ "$r" = 1 ] && grep -q 'falta a variável ORIGEM_BUCKET' "$T/log" || falha "sem ORIGEM_BUCKET: saída $r, $(cat "$T/log")"
segredos_fora_do_log
r=0
saida=$(bash "$AQUI/genesis-backup.sh" copiar-bucket a-mais 2>&1) || r=$?
[ "$r" = 1 ] && grep -q 'uso: genesis-backup copiar-bucket (sem argumentos' <<<"$saida" || falha "copiar-bucket com argumento: $r, $saida"
confere "copiar-bucket: objeto que falha (na origem ou no destino) conta como falha e não para os outros (saída 1); destino fora, origem = destino e variável ausente = erro"

printf '\n\033[1;32mgenesis-backup.sh: testes de unidade OK.\033[0m\n'
