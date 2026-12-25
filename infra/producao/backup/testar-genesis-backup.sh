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
#     RustFS que recusa, a política que não pegou);
#   - banco-na-vps BV-B5 (a cópia fora da VPS, com um `age` dublê do mesmo tamanho cifrado e um terceiro bucket): os
#     dias e o mensal cifrados com o manifesto por último, só o que falta e o dia refeito, os arquivos de emp/ sem os
#     relatórios, nenhum DELETE lá fora, a queda do bucket de fora sem falha do backup, a chave recusada, o espaço, o
#     estado, o horário, a chave privada errada, o baixar, o baixar-arquivos, o ensaio e a configuração incompleta.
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
FALHAS_EXTERNAS=''
TRAVA_EXTERNA='<ObjectLockConfiguration><ObjectLockEnabled>Enabled</ObjectLockEnabled><Rule><DefaultRetention><Mode>COMPLIANCE</Mode><Days>30</Days></DefaultRetention></Rule></ObjectLockConfiguration>'
VERSOES_EXTRAS=''
# A data (UTC) que as versões gravadas no bucket de fora recebem, e a mensagem dos erros injetados.
DATA_EXTERNA=''
MENSAGEM_ERRO='Access denied (dublê).'
mkdir -p "$T/externa-datas" "$T/externa-metas"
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
  local metas='' id=''
  local sha='' md5='' rotulo='' fonte='' sha_corpo='' externa=''
  if [ "${CURL_CFG:-}" = "$CURL_CFG_API" ]; then
    s3_como_api "$@"
    return
  fi
  # A chave chega codificada na URL (uri_chave): o bucket guarda a decodificada; a chamada fica registrada como veio.
  chave=$(decodificar_url "$2")
  if [ -n "${ORIGEM_BASE:-}" ] && [ "$BASE" = "$ORIGEM_BASE" ]; then
    local B=$T/origem V=$T/origem-versoes FALHAS=$FALHAS_ORIGEM
    rotulo='ORIGEM '
  elif [ -n "${EXTERNA_BASE:-}" ] && [ "$BASE" = "$EXTERNA_BASE" ]; then
    local B=$T/externa V=$T/externa-versoes FALHAS=$FALHAS_EXTERNAS externa=1
    grep -q '^user = "id-de-teste:segredo-externo-de-teste"$' "$CURL_CFG" || falha "bucket de fora sem a chave dele: $(cat "$CURL_CFG")"
    [ "$metodo" != DELETE ] || falha "DELETE no bucket de fora: $chave"
    echo "EXTERNA $1 $2${3:+?$3}" >>"$T/chamadas"
  fi
  [ -n "${externa:-}" ] || echo "$rotulo$1 $2${3:+?$3}" >>"$T/chamadas"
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
        [[ $2 != x-amz-meta-* ]] || metas+=$2$'\r\n'
        [[ $2 != [Xx]-[Gg][Oo][Oo][Gg]-* ]] || falha "cabeçalho $2 junto da assinatura x-amz: o GCS recusa (ExcessHeaderValues)"
        case "$2" in
          'Content-Type: '*) tipo=${2#Content-Type: } ;;
          'x-amz-meta-sha256: '*) sha=${2#x-amz-meta-sha256: } ;;
          'x-amz-content-sha256: '*) sha_corpo=${2#x-amz-content-sha256: } ;;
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
      corpo="<?xml version='1.0' encoding='UTF-8'?><Error><Code>AccessDenied</Code><Message>$MENSAGEM_ERRO</Message></Error>"
  else
    case "$metodo:$chave" in
      HEAD:)
        [ ! -e "$T/sem-bucket" ] || [ -n "$rotulo" ] || codigo=404
        ;;
      HEAD:*)
        if [ -f "$B/$chave" ]; then
          # Os nomes com maiúsculas, como um S3 pode devolver.
          corpo=$(printf 'HTTP/1.1 200 OK\r\n' && sed 's/^x-amz-meta-/X-Amz-Meta-/' "$T/externa-metas/$(cat "$B/$chave.id")" 2>/dev/null)
        else
          codigo=404
        fi
        ;;
      GET:)
        if [ -n "$externa" ] && [ "$consulta" = object-lock= ]; then
          corpo=$TRAVA_EXTERNA
        else
          corpo=$(listagem "$consulta")
        fi
        ;;
      GET:*)
        if [ -n "$externa" ] && [ -n "$consulta" ]; then
          # Uma versão (a de agora ou uma antiga), com os metadados dela.
          id=${consulta#versionId=}
          if [ "$id" = "$(cat "$B/$chave.id" 2>/dev/null)" ]; then fonte=$B/$chave; else fonte=$V/$chave/$id; fi
          [ -f "$fonte" ] || falha "versão inexistente lá fora: $chave $consulta"
          [ -z "$despejo" ] || cp "$T/externa-metas/$id" "$despejo"
        elif [ -f "$B/$chave" ]; then
          # Para um arquivo, a cópia byte a byte (o dump tem NUL e pode terminar em quebra de linha).
          if [ "$saida" = - ]; then corpo=$(cat "$B/$chave"); else fonte=$B/$chave; fi
          if [ -n "$despejo" ]; then
            local prefixo_meta=''
            IFS=$'\t' read -r tipo sha prefixo_meta <"$B.meta/$chave" 2>/dev/null || tipo=application/octet-stream
            # Os metadados como o Google (x-goog-meta-*) ou um S3 (x-amz-meta-*) devolvem, com o \r\n do HTTP.
            [ -z "$sha" ] || sha="${prefixo_meta:-x-goog}-meta-sha256: $sha"$'\r\n'
            printf 'HTTP/1.1 200 OK\r\nContent-Type: %s\r\n%sContent-Length: %s\r\n\r\n' "$tipo" "$sha" \
              "$(stat -c %s "$B/$chave")" >"$despejo"
            [ -z "$externa" ] || cat "$T/externa-metas/$(cat "$B/$chave.id")" >>"$despejo"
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
        if [ -n "$externa" ]; then
          # O sha256 da assinatura e o Content-MD5 são obrigatórios lá fora, e conferidos com o corpo.
          [ "$sha_corpo" = "$(sha256sum "$envio" | cut -d' ' -f1)" ] || falha "envio para fora sem o sha256 do corpo: $chave"
          [ "$md5" = "$(md5_base64 "$envio")" ] || falha "envio para fora sem o Content-MD5: $chave"
        fi
        cp "$envio" "$B/$chave"
        nova_versao >"$B/$chave.id"
        printf '%s\t%s\n' "$tipo" "$sha" >"$B.meta/$chave"
        if [ -n "$externa" ]; then
          # A versão e o ETag de um S3 com versionamento, que o registro das cópias guarda (D189).
          id=$(cat "$B/$chave.id")
          printf '%s\r\n%setag: "%s"\r\nx-amz-version-id: %s\r\n' "content-type: $tipo" "$metas" "$(md5sum "$envio" | cut -c1-32)" "$id" >"$T/externa-metas/$id"
          [ -z "$despejo" ] || cp "$T/externa-metas/$id" "$despejo"
          printf '%s' "${DATA_EXTERNA:-$(command date -u +%Y-%m-%dT%H:%M:%S)}" >"$T/externa-datas/$(cat "$B/$chave.id")"
        fi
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
  [ "$codigo" -lt 400 ] || {
    echo "curl: (22) The requested URL returned error: $codigo" >&2
    return 22
  }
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
  if [ -n "${externa:-}" ] && [[ $consulta == *versions* ]]; then
    # O formato do S3 (o B2): <Version> com <VersionId> e <Size>; um DeleteMarker não tem <Size>. Sem paginação.
    printf '<ListVersionsResult><IsTruncated>false</IsTruncated>'
    # Por chave, da versão mais nova para a mais antiga; um objeto ocultado tem a marca (de $T/externa-marcas) na frente.
    local v atual arquivo
    {
      lista_versoes "$prefixo"
      [ ! -d "$T/externa-marcas" ] || (cd "$T/externa-marcas" && find . -type f | sed 's|^\./||') | while IFS= read -r v; do
        printf '%s\t%s\tmarca\n' "${v%/*}" "${v##*/}"
      done | awk -v p="$prefixo" 'index($0, p) == 1'
    } | LC_ALL=C sort -t $'\t' -k1,1 -k2,2nr | while IFS=$'\t' read -r k v atual; do
      if [ "$atual" = marca ]; then
        [ -f "$B/$k" ] && atual=false || atual=true
        printf '<DeleteMarker><Key>%s</Key><VersionId>%s</VersionId><IsLatest>%s</IsLatest><LastModified>%s.000Z</LastModified></DeleteMarker>' \
          "$(sed 's/&/\&amp;/g' <<<"$k")" "$v" "$atual" "$(cat "$T/externa-marcas/$k/$v")"
        continue
      fi
      if [ "$atual" = true ]; then arquivo=$B/$k; else arquivo=$V/$k/$v; fi
      printf '<Version><Key>%s</Key><VersionId>%s</VersionId><IsLatest>%s</IsLatest><LastModified>%s.000Z</LastModified><ETag>&quot;%s&quot;</ETag><Size>%s</Size></Version>' \
        "$(sed 's/&/\&amp;/g' <<<"$k")" "$v" "$atual" "$(cat "$T/externa-datas/$v")" \
        "$(sed -n 's/^etag: "\(.*\)".*/\1/p' "$T/externa-metas/$v")" "$(stat -c %s "$arquivo")"
    done
    printf '%s</ListVersionsResult>' "$VERSOES_EXTRAS"
    return 0
  fi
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
    "select shobj_description(oid, 'pg_database') from pg_database where datname = :'nome'") cat "$SERVIDOR/$nome/comentario" 2>/dev/null || true ;;
    'select datname from pg_database where (datname like '*"= '$MARCA_ENSAIO') or datname like '%\_ensaio\_\_rest' order by 1")
      for n in "$SERVIDOR"/*_ensaio "$SERVIDOR"/*_ensaio__rest; do
        [ -d "$n" ] || continue
        [[ $n == *__rest ]] || [ "$(cat "$n/comentario" 2>/dev/null)" = "$MARCA_ENSAIO" ] || continue
        basename "$n"
      done
      ;;
    'select count(*) from '*) echo "${LINHAS_TABELA:-3}" ;;
    'select name from pg_available_extensions order by 1') printf 'pg_trgm\nplpgsql\nunaccent\n' ;;
    *) falha "consulta inesperada no servidor dublê: $consulta" ;;
  esac
}

# O CREATE DATABASE e os ajustes que vêm do dump têm de chegar por aqui (psql -c, D189).
sql_do_dump() {
  printf '%s: %s\n' "$1" "$2" >>"$T/sql-do-dump"
  sql "$@"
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
grep -q '^último backup: ok' <<<"$(estado)" || falha "estado depois do backup"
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
grep -q '^último backup: falhou' <<<"$(estado)" || falha "estado não mostra a falha"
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
  $'backups/2026-11-04/genesis_control.dump\t1793808829420082\ttrue\tVersion\t105772\t2026-11-04T16:13:49.429Z\tf317d77cb9774d3ccea8240e9c8594e4' \
  $'backups/2026-11-04/genesis_emp_199322.dump\t1793808831725237\ttrue\tVersion\t1438858\t2026-11-04T16:13:51.730Z\t06a97cdb27382c50910a1423108eb670' \
  $'backups/2026-11-04/manifesto.json\t1793808832317601\ttrue\tVersion\t680\t2026-11-04T16:13:52.321Z\ta1803fe7d94c406ced833117215831e6' \
  $'backups/estado.json\t1793808700000001\tfalse\tVersion\t300\t2026-11-04T16:11:40.001Z\ta' \
  $'backups/estado.json\t1793808833000001\ttrue\tVersion\t310\t2026-11-04T16:13:53.000Z\tb' >"$T/versoes-esperadas"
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
  env --ignore-signal=INT DUBLES="$(declare -f falha sql sql_do_dump nome_entre_aspas sigint_ignorado pg_restore restaurar_pasta)" \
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

# --- O que vem do dump e vai ao psql (D189) --------------------------------------------------------------------------

conferir_formato() { (conferir_criacao "$@") >"$T/log" 2>&1; } # banco create ajustes
bom="CREATE DATABASE genesis_emp_1001 WITH TEMPLATE = template0 ENCODING = 'UTF8' LOCALE_PROVIDER = icu LOCALE = 'en_US.UTF8' ICU_LOCALE = 'pt-BR';"
for caso in "$bom" "CREATE DATABASE genesis_emp_1001 WITH TEMPLATE = template0 ENCODING = 'UTF8' LOCALE_PROVIDER = libc LOCALE = 'C.UTF-8';" \
  "CREATE DATABASE genesis_emp_1001 WITH TEMPLATE = template0 ENCODING = 'UTF8' LC_COLLATE = 'en_US.UTF8' LC_CTYPE = 'pt_BR.UTF-8';"; do
  conferir_formato genesis_emp_1001 "$caso" "ALTER DATABASE genesis_emp_1001 SET timezone TO 'America/Sao_Paulo';"$'\n'"ALTER DATABASE genesis_emp_1001 SET search_path TO '\"\$user\"', 'public';" ||
    falha "o CREATE DATABASE de verdade foi recusado: $caso $(cat "$T/log")"
done
for caso in "${bom%;} \\! touch /tmp/x" "${bom%;} \\! touch /tmp/x;" "$bom \\! id" "$bom drop database genesis_control;" \
  "${bom/pt-BR/pt\\-BR}" "${bom/genesis_emp_1001/genesis_control}" "${bom%;}" "${bom/template0/genesis_control}" "${bom%;} OWNER = x;"; do
  ! conferir_formato genesis_emp_1001 "$caso" '' || falha "CREATE DATABASE forjado aceito: $caso"
done
for caso in "SET timezone TO 'UTC'; \\! id" "SET timezone TO 'UTC' \\! id;" "SET timezone TO 'U\\TC';" "SET timezone TO 'UTC'; select 1;" 'SET timezone TO DEFAULT \g |id'; do
  ! conferir_formato genesis_emp_1001 "$bom" "ALTER DATABASE genesis_emp_1001 $caso" || falha "ALTER DATABASE forjado aceito: $caso"
done
# Pelo caminho inteiro: o dump forjado não cria nada nem manda nada ao servidor.
for forjado in "CREATE DATABASE genesis_control WITH TEMPLATE = template0 \\! touch $T/invadiu" "$(printf '%s\n%s' "${bom/genesis_emp_1001/genesis_control}" "ALTER DATABASE genesis_control SET timezone TO 'UTC' \\! touch $T/invadiu")"; do
  r=0
  : >"$T/sql"
  : >"$T/sql-do-dump"
  (
    pg_restore() { if [ "$1" = --create ]; then printf '%s\n' "$forjado" >"$4"; fi; }
    TRABALHO=$T/trabalho
    SERVIDOR=$T/servidor-forjado
    mkdir -p "$SERVIDOR"
    restaurar_banco "$T/x" genesis_control genesis_control
  ) >"$T/log" 2>&1 || r=$?
  [ "$r" = 1 ] && grep -q 'fora do formato esperado' "$T/log" && [ ! -s "$T/sql-do-dump" ] && ! grep -qi 'create database\|\\!' "$T/sql" ||
    falha "o dump forjado passou: $r $(cat "$T/log" "$T/sql")"
done
# A segunda barreira, com o psql dublê: o comando vai por -c (o psql não aceita metacomando junto de SQL nele), nada na entrada.
saida=$(bash -c 'source "$1"; conexao() { echo "dbname=$1"; }; psql() { printf "<%s>" "$@"; cat; }; sql_do_dump postgres "CREATE DATABASE x;" </dev/null' _ "$AQUI/genesis-backup.sh")
[[ $saida == *'<-d><dbname=postgres><-c><CREATE DATABASE x;>' ]] || falha "o comando do dump não foi por psql -c: $saida"
[ "$(declare -f restaurar_banco preencher_banco | grep -c 'sql_do_dump ')" = 2 ] ||
  falha "o CREATE DATABASE e os ajustes do dump têm de ir pelo sql_do_dump"
confere "restaurar: o CREATE DATABASE e os ajustes do dump só num formato fechado (um \\! do psql, outro comando, outro banco = recusado antes de criar qualquer coisa), e por psql -c"

# --- Cópia fora da VPS (BV-B5) ---------------------------------------------------------------------------------------

# O `age` dublê: 184 bytes de cabeçalho (com o destinatário) + o conteúdo + 16 por bloco de 64 KiB, o tamanho do age de
# verdade com um destinatário (conferido com o age 1.3 e um RustFS no testar-local.sh). Como nele, cifrar o mesmo
# conteúdo de novo dá outros bytes. A chave privada de teste abre só o que a pública dela fechou.
PUBLICA=age1$(printf 'q%.0s' $(seq 58))
PRIVADA=AGE-SECRET-KEY-1$(printf 'Q%.0s' $(seq 58))
OUTRA=AGE-SECRET-KEY-1$(printf 'P%.0s' $(seq 58))
PUBLICA2=age1$(printf 'p%.0s' $(seq 58))
age-keygen() { # -y: a pública da privada na entrada
  local chave
  [ "$*" = -y ] || falha "age-keygen inesperado: $*"
  IFS= read -r chave
  case "$chave" in
    "$PRIVADA") echo "$PUBLICA" ;;
    "$OUTRA") echo "$PUBLICA2" ;;
    *) return 1 ;;
  esac
}
age() {
  local n b chave
  if [ "$1" = -d ]; then # -d -i - -o SAÍDA CIFRADO
    IFS= read -r chave
    if ! head -c 7 "$6" | grep -q '^DUBLE '; then
      echo 'age: error: failed to read header: parsing age header: unexpected intro' >&2
      return 1
    elif ! head -c 184 "$6" | grep -q "^DUBLE $(age-keygen -y <<<"$chave") "; then
      echo 'age: error: no identity matched any of the recipients' >&2
      return 1
    fi
    n=$(($(stat -c %s "$6") - 184))
    b=$(((n + 65551) / 65552))
    tail -c +185 "$6" | head -c "$((n - 16 * b))" >"$5"
    return 0
  fi
  [ "$1" = -r ] && [ "$3" = -o ] || falha "age inesperado: $*"
  n=$(stat -c %s "$5")
  b=$(((n + 65535) / 65536))
  [ "$b" -ge 1 ] || b=1
  { printf '%-184s' "DUBLE $2 $(od -An -N8 -tx1 /dev/urandom | tr -d ' ')" && cat "$5" && head -c "$((16 * b))" /dev/zero; } >"$4"
}

export COPIA_EXTERNA_ENDPOINT=https://s3.us-east-005.backblazeb2.com COPIA_EXTERNA_BUCKET=copia-de-teste
export COPIA_EXTERNA_CHAVE_ID=id-de-teste COPIA_EXTERNA_CHAVE_SECRETA=segredo-externo-de-teste COPIA_EXTERNA_DESTINATARIO=$PUBLICA
IMP=$(impressao "$PUBLICA")
IMP2=$(impressao "$PUBLICA2")
for d in bucket bucket.meta versoes externa externa.meta externa-versoes externa-marcas servidor; do rm -rf "${T:?}/$d"; done
mkdir -p "$T/bucket" "$T/versoes" "$T/externa" "$T/externa-versoes" "$T/servidor"
preparar_bucket

rodar_externa() { # argumentos do copia-externa → código de saída; log em $T/log
  local r=0
  (copia_externa "$@") >"$T/log" 2>&1 || r=$?
  ! grep -q -e segredo-externo-de-teste -e id-de-teste -e "$PRIVADA" -e "$OUTRA" "$T/log" || falha "chave no log: $(cat "$T/log")"
  [ -z "$(find "$T/trabalho" "$T/tmp" -mindepth 1 -name 'externa*' ! -name '*trava*')" ] ||
    falha "sobrou temporário da cópia: $(find "$T/trabalho" "$T/tmp" -name 'externa*')"
  return "$r"
}
externo() { jq -c "$1" "$T/bucket/backups/copia-externa.json"; }
# apagar_fora PREFIXO: como se a VPS nunca tivesse enviado o que começa assim (sai do bucket de fora e do registro): o
# próximo `agora` envia de novo, sem aviso.
apagar_fora() {
  local r=$T/bucket/backups/copia-externa-registro.tsv
  rm -rf "${T:?}/externa/${1:?}"* "${T:?}/externa-versoes/${1:?}"* "${T:?}/externa-marcas/${1:?}"*
  [ ! -f "$r" ] || { awk -F'\t' -v p="$1" 'index($2, p) != 1' "$r" >"$T/registro" && cp "$T/registro" "$r"; }
}

situacao_externa
[ "$EXTERNA_SITUACAO $EXTERNA_REGIAO" = 'configurada us-east-005' ] || falha "situação: $EXTERNA_SITUACAO $EXTERNA_REGIAO $MOTIVO_EXTERNA"
r=0
(BASE=$EXTERNA_BASE bash -c "source '$AQUI/genesis-backup.sh'; BASE=x EXTERNA_BASE=x; s3 DELETE diarios/a versionId=1") >"$T/log" 2>&1 || r=$?
[ "$r" = 1 ] && grep -q 'recusado: nada se apaga no bucket de fora' "$T/log" || falha "o s3 deveria recusar o DELETE lá fora: $(cat "$T/log")"
for caso in 'COPIA_EXTERNA_CHAVE_SECRETA=|falta a variável COPIA_EXTERNA_CHAVE_SECRETA' \
  'COPIA_EXTERNA_ENDPOINT=http://s3.us-east-005.backblazeb2.com|COPIA_EXTERNA_ENDPOINT fora do formato' \
  'COPIA_EXTERNA_ENDPOINT=https://s3.exemplo.invalid|falta a variável COPIA_EXTERNA_REGIAO' \
  'COPIA_EXTERNA_DESTINATARIO=AGE-SECRET-KEY-1X|não é uma chave pública do age' \
  'COPIA_EXTERNA_CHAVE_SECRETA="com aspas"|caracteres fora do esperado'; do
  r=0
  (export "${caso%%|*}" && copia_externa agora) >"$T/log" 2>&1 || r=$?
  [ "$r" = 1 ] && grep -q 'está mal configurada' "$T/log" && grep -qF "${caso##*|}" "$T/log" ||
    falha "configuração ruim (${caso%%=*}): saída $r, $(cat "$T/log")"
done
confere "configuração: a região sai do endereço do B2; faltando algo, http, região desconhecida, chave privada no lugar da pública ou aspas = erro com o nome da variável, sem o valor; o s3 recusa DELETE no bucket de fora"

r=0
rodar_externa agora || r=$?
[ "$r" = 1 ] && grep -q 'ainda não há um backup completo na VPS' "$T/log" || falha "sem backup: $r $(cat "$T/log")"
rodar_backup || falha "backup: $(cat "$T/log")"
[ "$(estado_bucket '.copia_externa.status')" = '"falhou"' ] || falha "o estado.json sem o resultado anterior da cópia: $(estado_bucket .)"
# Um dia de ontem com manifesto ok, um dia com falha e um sem manifesto (os dois não vão).
ONTEM=$(date -d "$DIA -1 day" +%F)
mkdir -p "$T/copia-dia"
for a in genesis_control.dump genesis_emp_1001.dump manifesto.json; do cp "$T/bucket/backups/$DIA/$a" "$T/copia-dia/$a"; done
jq --arg d "$ONTEM" '.dia = $d' "$T/copia-dia/manifesto.json" >"$T/x"
enviar "$T/x" "backups/$ONTEM/manifesto.json" application/json
for b in genesis_control genesis_emp_1001; do enviar "$T/copia-dia/$b.dump" "backups/$ONTEM/$b.dump" application/octet-stream; done
echo '{"status":"falhou","dia":"2020-02-01","bancos":[]}' >"$T/x"
enviar "$T/x" backups/2020-02-01/manifesto.json application/json
enviar "$T/x" backups/2020-02-02/genesis_control.dump application/octet-stream
FOTO='emp/1001/fotos/2026/12/foto do balcão é+&.jpg'
SHA_FOTO=$(printf 'jpeg da foto' | sha256sum | cut -d' ' -f1)
por_objeto "$T/bucket" "$FOTO" 'jpeg da foto' image/jpeg "$SHA_FOTO" x-amz
head -c 65537 /dev/zero | tr '\0' z >"$T/x"
enviar "$T/x" emp/1001/xml/grande.xml application/xml
por_objeto "$T/bucket" emp/1001/vazio.bin ''
por_objeto "$T/bucket" emp/1001/relatorios/2026/12/r.xlsx 'planilha'
: >"$T/chamadas"
PAGINA_CHAVES=2 rodar_externa agora || falha "cópia: $(cat "$T/log")"
for k in "diarios/$DIA" "diarios/$ONTEM" "mensais/${DIA%-*}"; do
  [ "$(cd "$T/externa/$k" && find . -name '*.age' | sed 's/\.[0-9a-f]\{12\}\./.#./' | sort | paste -sd' ')" = \
    './genesis_control.#.dump.age ./genesis_emp_1001.#.dump.age ./manifesto.json.age' ] || falha "lá fora em $k: $(ls "$T/externa/$k")"
done
[ ! -e "$T/externa/diarios/2020-02-01" ] && [ ! -e "$T/externa/diarios/2020-02-02" ] || falha "um dia incompleto foi copiado"
[ ! -e "$T/externa/arquivos/$IMP/emp/1001/relatorios" ] || falha "os relatórios exportados não vão"
[ "$(find "$T/externa/arquivos" -name '*.age' | grep -c .)" = 3 ] || falha "arquivos lá fora: $(find "$T/externa/arquivos")"
[ "$(cut -f1,2 "$T/externa.meta/arquivos/$IMP/$FOTO.age")" = "image/jpeg"$'\t'"$SHA_FOTO" ] || falha "metadados da foto lá fora"
# O dia mais recente primeiro; o manifesto por último em cada destino, e o do mês antes do diário.
grep '^EXTERNA PUT ' "$T/chamadas" | grep "$DIA\|mensais/${DIA%-*}" | tail -n 2 | paste -sd' ' |
  grep -q "mensais/.*manifesto.json.age EXTERNA PUT diarios/$DIA/manifesto.json.age" &&
  grep '^EXTERNA PUT diarios/.*manifesto' "$T/chamadas" | paste -sd' ' | grep -q "/$DIA/.*/$ONTEM/" || falha "ordem dos envios: $(grep 'EXTERNA PUT' "$T/chamadas")"
[ "$(externo '[.status, .dia, .dias_pendentes, .arquivos_pendentes, .motivo, .ultimo_sucesso.dia]')" = "[\"ok\",\"$DIA\",[],0,null,\"$DIA\"]" ] || falha "estado da cópia: $(externo .)"
[ "$(externo .bytes_fora)" = "$(find "$T/externa" -name '*.age' ! -name '*.id' -printf '%s\n' | awk '{ s += $1 } END { print s }')" ] || falha "bytes lá fora: $(externo .bytes_fora)"
[ "$(estado_bucket '.copia_externa')" = "$(externo .)" ] || falha "o estado.json sem a cópia: $(estado_bucket .)"
[ "$(estado_bucket '.status')" = '"ok"' ] || falha "a cópia mexeu no status do backup"
confere "cópia: os dias completos (do mais recente), cifrados e conferidos, também o mensal, o manifesto por último; os arquivos com o Content-Type e o sha256, sem os relatórios; dia com falha ou sem manifesto não vai; resultado no copia-externa.json e no estado.json"

fim_antes=$(externo .ultimo_sucesso.fim)
: >"$T/chamadas"
rodar_externa agora || falha "segunda rodada: $(cat "$T/log")"
! grep -q '^EXTERNA PUT' "$T/chamadas" || falha "a segunda rodada enviou de novo: $(grep 'EXTERNA PUT' "$T/chamadas")"
[ "$(externo .ultimo_sucesso.fim)" = "$fim_antes" ] || falha "sem dia novo, o último sucesso não muda"
rm -f "$T/bucket/emp/1001/vazio.bin" "$T/bucket/emp/1001/vazio.bin.id"
rodar_backup || falha "backup de novo no dia: $(cat "$T/log")"
: >"$T/chamadas"
rodar_externa agora || falha "dia refeito: $(cat "$T/log")"
grep -q "^EXTERNA PUT diarios/$DIA/manifesto.json.age" "$T/chamadas" && ! grep -q "^EXTERNA PUT \(diarios/$ONTEM\|mensais\|arquivos\)" "$T/chamadas" ||
  falha "dia refeito: $(grep 'EXTERNA PUT' "$T/chamadas")"
[ -e "$T/externa/arquivos/$IMP/emp/1001/vazio.bin.age" ] || falha "o arquivo apagado na VPS sumiu lá fora"
confere "de novo: nada a enviar; o dia refeito (backup agora) vai outra vez, o mensal não; o arquivo apagado na VPS continua lá fora"

apagar_fora "diarios/$DIA"
r=0
FALHAS_EXTERNAS='HEAD|*|rede PUT|*|rede GET||rede' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ "$(externo '[.status, .ultimo_sucesso.dia]')" = "[\"falhou\",\"$DIA\"]" ] || falha "bucket de fora sem rede: $r $(externo .)"
externo .motivo | grep -q 'sem resposta de https://s3.us-east-005.backblazeb2.com' || falha "motivo: $(externo .motivo)"
rodar_backup || falha "o backup da VPS falhou por causa da cópia de fora: $(cat "$T/log")"
[ "$(estado_bucket '[.status, .copia_externa.status]')" = '["ok","falhou"]' ] || falha "estado com a cópia fora do ar: $(estado_bucket .)"
grep -q '^cópia fora da VPS: FALHOU' <<<"$(estado)" || falha "o estado não mostra a falha da cópia"
: >"$T/chamadas"
r=0
FALHAS_EXTERNAS='GET||403 HEAD|*|403 PUT|*|403' MENSAGEM_ERRO="The key 'id-de-teste' (segredo-externo-de-teste) is not valid" rodar_externa agora || r=$?
[ "$r" = 1 ] && [ "$(grep -c '^EXTERNA ' "$T/chamadas")" = 1 ] || falha "a chave recusada deveria parar no primeiro pedido: $(grep EXTERNA "$T/chamadas")"
externo .motivo | grep -q 'chave recusada ou limite do Backblaze' && ! grep -rq -e id-de-teste -e segredo-externo "$T/bucket/backups"/*.json ||
  falha "motivo do 403: $(externo .motivo)"
# Numa falha de um arquivo, com a mensagem do servidor repetindo a chave: também sem ela (o rodar_externa confere o log).
por_objeto "$T/bucket" emp/1001/novo-0.bin 000
r=0
FALHAS_EXTERNAS='PUT|arquivos/*|403' MENSAGEM_ERRO="Key id-de-teste: segredo-externo-de-teste" rodar_externa agora || r=$?
[ "$r" = 1 ] && grep -q 'FALHOU emp/1001/novo-0.bin: HTTP 403.*<ID_DA_CHAVE>' "$T/log" || falha "403 num arquivo: $r $(cat "$T/log")"
apagar_fora "diarios/$DIA"
por_objeto "$T/bucket" emp/1001/novo-a.bin aaa
por_objeto "$T/bucket" emp/1001/novo-b.bin bbb
r=0
FALHAS_EXTERNAS='PUT|arquivos/*/emp/1001/novo-a.bin.age|500' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ -e "$T/externa/arquivos/$IMP/emp/1001/novo-b.bin.age" ] && [ "$(externo .arquivos_pendentes)" = 1 ] ||
  falha "um arquivo com falha não deveria parar os outros: $r $(externo .)"
rodar_externa agora || falha "a rodada seguinte: $(cat "$T/log")"
[ "$(externo '[.status, .arquivos_pendentes]')" = '["ok",0]' ] && [ -e "$T/externa/diarios/$DIA/manifesto.json.age" ] || falha "depois da volta: $(externo .)"
confere "bucket de fora fora do ar: a cópia falha com o motivo, o backup da VPS segue ok, e a volta leva o que faltava; 401 e 403 param na hora, e a mensagem do servidor sai sem a chave; um arquivo com falha não para os outros"

VERSOES_EXTRAS='<DeleteMarker><Key>conferencia/x</Key><VersionId>m</VersionId><IsLatest>true</IsLatest></DeleteMarker><Version><Key>conferencia/velho</Key><VersionId>v0</VersionId><IsLatest>false</IsLatest><Size>9000000000</Size></Version>' \
  rodar_externa agora || falha "espaço: $(cat "$T/log")"
grep -q 'ATENÇÃO: 90[0-9][0-9] MB guardados lá fora' "$T/log" && grep -q 'perto dos 10 GB' <<<"$(estado)" || falha "aviso do espaço: $(cat "$T/log")"
jq '.copia_externa.ultimo_sucesso.fim = "2020-01-01T00:00:00Z"' "$T/bucket/backups/estado.json" >"$T/x"
enviar "$T/x" backups/estado.json application/json
grep -q 'nenhum dia novo lá fora há mais de 48 h' <<<"$(estado)" || falha "aviso das 48 h: $(estado)"
rodar_externa agora || falha "$(cat "$T/log")"
saida=$(
  unset COPIA_EXTERNA_ENDPOINT COPIA_EXTERNA_BUCKET COPIA_EXTERNA_CHAVE_ID COPIA_EXTERNA_CHAVE_SECRETA COPIA_EXTERNA_DESTINATARIO
  rodar_backup || exit 1
  estado_bucket .copia_externa
  estado | grep 'cópia fora'
)
grep -q '^{"status":"desligada"}$' <<<"$saida" && grep -q 'desligada (implantar.sh copia-externa configurar' <<<"$saida" || falha "desligada: $saida"
rodar_backup || falha "$(cat "$T/log")"
confere "estado: o aviso de espaço (todas as versões, acima de 8 GB), o de 48 h sem dia novo e a cópia desligada"

# A janela: até 3 h, sem começar das 17h à meia-noite nem passar das 17h ou dos 15 min antes do próximo backup.
(
  RELOGIO=
  date() {
    case "$*" in
      +%s) command date -d "$RELOGIO" +%s ;;
      +%F) command date -d "$RELOGIO" +%F ;;
      *) command date "$@" ;;
    esac
  }
  while IFS='|' read -r RELOGIO alvo esperado; do
    obtido=$(segundos_da_rodada "$(command date -d "$alvo" +%s)")
    [ "$obtido" = "$esperado" ] || falha "janela às $RELOGIO (próximo $alvo): $obtido, esperado $esperado"
  done <<'CASOS'
2026-12-24 04:40|2026-12-25 04:30|10800
2026-12-24 15:30|2026-12-25 04:30|5400
2026-12-24 16:59:30|2026-12-25 04:30|0
2026-12-24 17:00|2026-12-25 04:30|0
2026-12-24 23:59|2026-12-25 04:30|0
2026-12-25 00:10|2026-12-25 04:30|10800
2026-12-25 03:00|2026-12-25 04:30|4500
2026-12-25 04:20|2026-12-25 04:30|0
CASOS
) || exit 1
apagar_fora diarios
r=0
rodar_externa agora --limite 0 || r=$?
[ "$r" = 1 ] && ! [ -e "$T/externa/diarios" ] && externo .motivo | grep -q 'teto de tempo' || falha "teto de tempo: $r $(externo .)"
rodar_externa agora || falha "$(cat "$T/log")"
confere "horário: nada das 17h à meia-noite, no máximo 3 h, para antes das 17h e do próximo backup; o teto de tempo deixa pendente e a rodada seguinte termina"

mkdir -p "$T/baixada" "$T/baixada-errada"
r=0
rodar_externa baixar "$DIA" "$T/baixada-errada" <<<"$OUTRA" || r=$?
[ "$r" = 1 ] && grep -q 'esta chave não abre esta cópia' "$T/log" && [ -z "$(ls -A "$T/baixada-errada")" ] || falha "chave errada: $r $(cat "$T/log")"
r=0
rodar_externa baixar "$DIA" "$T/baixada-errada" <<<"$PUBLICA" || r=$?
[ "$r" = 1 ] && grep -q 'isto não é uma chave de abrir' "$T/log" || falha "chave pública no lugar da privada: $(cat "$T/log")"
r=0
rodar_externa baixar 2019-01-01 "$T/baixada-errada" <<<"$PRIVADA" || r=$?
[ "$r" = 1 ] && grep -q 'não há cópia completa em diarios/2019-01-01' "$T/log" || falha "dia inexistente: $(cat "$T/log")"
rodar_externa baixar "$DIA" "$T/baixada" <<<"$PRIVADA" || falha "baixar: $(cat "$T/log")"
for b in genesis_control genesis_emp_1001; do
  cmp -s "$T/baixada/$DIA/$b.dump" "$T/bucket/backups/$DIA/$b.dump" || falha "$b baixado difere"
done
jq -e 'has("cifrados") | not' "$T/baixada/$DIA/manifesto.json" >/dev/null || falha "manifesto baixado"
MES_DO_DIA=$(jq -r .dia <(age -d -i - -o /dev/stdout "$T/externa/mensais/${DIA%-*}/manifesto.json.age" <<<"$PRIVADA"))
mkdir -p "$T/baixada-mes"
rodar_externa baixar "${DIA%-*}" "$T/baixada-mes" <<<"$PRIVADA" || falha "baixar o mês: $(cat "$T/log")"
[ -s "$T/baixada-mes/$MES_DO_DIA/genesis_control.dump" ] || falha "a cópia mensal deveria sair na pasta do dia dela"
for a in "$T/externa/diarios/$DIA"/genesis_emp_1001.*.dump.age; do printf 'x' >>"$a"; done
mkdir -p "$T/baixada2"
r=0
rodar_externa baixar "$DIA" "$T/baixada2" <<<"$PRIVADA" || r=$?
[ "$r" = 1 ] && grep -q 'não confere com o manifesto' "$T/log" && [ ! -e "$T/baixada2/$DIA" ] || falha "cópia estragada: $r $(cat "$T/log")"
apagar_fora "diarios/$DIA"
rodar_externa agora || falha "$(cat "$T/log")"
confere "baixar: o dia ou o mês, aberto e conferido, no formato do restaurar --pasta; chave errada, dia inexistente e arquivo estragado = erro sem deixar nada na pasta"

rm -rf "${T:?}/bucket/emp" "${T:?}/bucket.meta/emp"
r=0
rodar_externa baixar-arquivos <<<"$OUTRA" || r=$?
[ "$r" = 1 ] && [ ! -e "$T/bucket/emp" ] && grep -q 'fechados com outra chave' "$T/log" || falha "baixar-arquivos com a chave errada: $r $(cat "$T/log")"
rodar_externa baixar-arquivos <<<"$PRIVADA" || falha "baixar-arquivos: $(cat "$T/log")"
[ "$(cat "$T/bucket/$FOTO")" = 'jpeg da foto' ] && [ "$(cut -f1,2 "$T/bucket.meta/$FOTO")" = "image/jpeg"$'\t'"$SHA_FOTO" ] ||
  falha "a foto de volta: $(cat "$T/bucket.meta/$FOTO")"
[ "$(stat -c %s "$T/bucket/emp/1001/xml/grande.xml")" = 65537 ] && [ -e "$T/bucket/emp/1001/vazio.bin" ] || falha "arquivos de volta"
: >"$T/chamadas"
rodar_externa baixar-arquivos <<<"$PRIVADA" || falha "$(cat "$T/log")"
! grep -q '^PUT ' "$T/chamadas" || falha "o que já está na VPS foi enviado de novo"
confere "baixar-arquivos: os arquivos de volta com o Content-Type e o sha256; de novo, nada; a chave errada não abre nenhum e diz isso"

# O ensaio chama o próprio script ("$0" restaurar): um dublê que cria o banco no servidor dublê.
cat >"$T/restaurar-duble" <<'FIM'
#!/usr/bin/env bash
[ "$1" = restaurar ] && [ "$4" = --como ] && [ "$6" = --pasta ] && [ -s "$7/$2/$3.dump" ] || exit 9
[ "$5" != "${FALHA_ENSAIO:-}" ] || { echo 'ERRO: dublê' >&2; exit 1; }
mkdir "$SERVIDOR/$5" && printf '%s' "$RESTAURAR_COMENTARIO" >"$SERVIDOR/$5/comentario" && echo "Próximo passo: x" >&2
FIM
chmod +x "$T/restaurar-duble"
export SERVIDOR
rodar_ensaio() { # → código de saída; log em $T/log
  local r=0
  (
    # `$0` não se troca com o script carregado por source: a chamada passa pelo dublê.
    eval "$(declare -f copia_externa_ensaiar | sed 's|"\$0" restaurar|"$T/restaurar-duble" restaurar|')"
    copia_externa ensaiar <<<"$PRIVADA"
  ) >"$T/log" 2>&1 || r=$?
  return "$r"
}
export T
rodar_ensaio || falha "ensaio: $(cat "$T/log")"
grep -q "ENSAIO OK: a cópia do dia $DIA" "$T/log" && [ -z "$(ls -A "$SERVIDOR")" ] || falha "ensaio: $(cat "$T/log"); $(ls "$SERVIDOR")"
[ "$(externo .ultimo_ensaio.dia)" = "\"$DIA\"" ] && [ "$(externo .status)" = '"ok"' ] || falha "a data do ensaio: $(externo .)"
rodar_externa agora || falha "$(cat "$T/log")"
[ "$(externo .ultimo_ensaio.dia)" = "\"$DIA\"" ] || falha "a rodada seguinte perdeu a data do ensaio"
mkdir -p "$SERVIDOR/genesis_control_ensaio"
r=0
rodar_ensaio || r=$?
[ "$r" = 1 ] && [ -d "$SERVIDOR/genesis_control_ensaio" ] && grep -q 'não é de um ensaio' "$T/log" || falha "banco _ensaio de outra origem: $r $(cat "$T/log")"
rm -rf "$SERVIDOR/genesis_control_ensaio"
r=0
LINHAS_TABELA=0 rodar_ensaio || r=$?
[ "$r" = 1 ] && grep -q 'está vazia' "$T/log" && [ -z "$(ls -A "$SERVIDOR")" ] || falha "ensaio com a tabela vazia: $r $(cat "$T/log"); $(ls "$SERVIDOR")"
r=0
FALHA_ENSAIO=genesis_emp_1001_ensaio rodar_ensaio || r=$?
[ "$r" = 1 ] && [ -z "$(ls -A "$SERVIDOR")" ] || falha "ensaio com a restauração falha: $r $(ls "$SERVIDOR")"
confere "ensaiar: restaura cada banco em <banco>_ensaio, confere as linhas, apaga só o que criou (também na falha), recusa um _ensaio de outra origem e guarda a data"
# O ensaio só restaura a cópia que é a do backup da VPS (D189): o `age` não diz quem fechou. $T/ensaiou = chegou a restaurar.
sed -i '2i touch "$T/ensaiou"' "$T/restaurar-duble"
recusou_ensaio() { # texto
  local r=0
  rm -f "$T/ensaiou"
  rodar_ensaio || r=$?
  [ "$r" = 1 ] && grep -q "$1" "$T/log" && [ -z "$(ls -A "$SERVIDOR")" ] || falha "o ensaio deveria recusar ($1): $r $(cat "$T/log")"
}
rm -rf "$T/guardado"
cp -a "$T/externa" "$T/guardado"
# Uma cópia inteira e bem fechada (a chave pública é pública), mas com outro dump, no dia de hoje.
rm -rf "$T/forja" && mkdir -p "$T/forja"
printf 'DUMP genesis_control\nforjado' >"$T/forja/c.dump"
cifrar "$T/forja/c.dump" "$T/externa/diarios/$DIA/genesis_control.0123456789ab.dump.age"
jq -n --arg d "$DIA" --arg s "$(sha256sum "$T/forja/c.dump" | cut -d' ' -f1)" \
  --arg c "$(sha256sum "$T/externa/diarios/$DIA/genesis_control.0123456789ab.dump.age" | cut -d' ' -f1)" \
  '{status: "ok", dia: $d, falhas: [], bancos: [{banco: "genesis_control", arquivo: "genesis_control.dump", sha256: $s}],
    cifrados: {genesis_control: {arquivo: "genesis_control.0123456789ab.dump.age", sha256: $c}}}' >"$T/forja/m.json"
cifrar "$T/forja/m.json" "$T/externa/diarios/$DIA/manifesto.json.age"
nova_versao >"$T/externa/diarios/$DIA/genesis_control.0123456789ab.dump.age.id"
recusou_ensaio "a cópia do dia $DIA lá fora não é a do backup desta VPS"
[ ! -e "$T/ensaiou" ] || falha "o dump forjado chegou à restauração"
# Um dia que a VPS não tem, e um que ainda não chegou.
rm -rf "$T/externa" && cp -a "$T/guardado" "$T/externa"
mv "$T/bucket/backups/$DIA" "$T/dia-guardado"
recusou_ensaio "a VPS não tem o backup do dia $DIA para comparar"
[ ! -e "$T/ensaiou" ] || falha "um dia que a VPS não tem chegou à restauração"
mv "$T/dia-guardado" "$T/bucket/backups/$DIA"
# Forjadas para o futuro, elas não travam o ensaio: ficam de fora da escolha, com o aviso no começo e junto do resultado.
cp -a "$T/externa/diarios/$DIA" "$T/externa/diarios/2099-01-01"
cp -a "$T/externa/mensais/${DIA%-*}" "$T/externa/mensais/2099-01"
rodar_ensaio && grep -q "ENSAIO OK: a cópia do dia $DIA,.*; a do mês ${DIA%-*} " "$T/log" &&
  tail -n 1 "$T/log" | grep -q 'ATENÇÃO: o ensaio passou, mas há cópias lá fora de datas que ainda não chegaram (2099-01-01 2099-01)' &&
  [ "$(grep -c 'datas que ainda não chegaram' "$T/log")" = 2 ] || falha "ensaio com datas futuras forjadas: $(cat "$T/log")"
rm -rf "$T/externa/diarios/2099-01-01" "$T/externa/mensais/2099-01"
# A mensal e os arquivos também são abertos (D189).
cp "$T/externa/diarios/$DIA/manifesto.json.age" "$T/externa/mensais/${DIA%-*}/manifesto.json.age"
recusou_ensaio "a cópia mensal de ${DIA%-*} lá fora não é a que esta VPS enviou"
rm -rf "$T/externa" && cp -a "$T/guardado" "$T/externa"
for a in "$T/bucket"/emp/1001/*.bin "$T/bucket"/emp/1001/xml/*.xml "$T/bucket/$FOTO"; do [ ! -f "$a" ] || printf 'outro' >"$a"; done
recusou_ensaio 'lá fora não é o arquivo da VPS'
rm -rf "$T/externa/arquivos"
recusou_ensaio 'nenhum arquivo das empresas está lá fora fechado com esta chave'
rm -rf "$T/externa" "$T/bucket/emp" && mv "$T/guardado" "$T/externa"
rodar_externa baixar-arquivos <<<"$PRIVADA" && rodar_ensaio || falha "ensaio depois das recusas: $(cat "$T/log")"
grep -q 'arquivo(s) das empresas abrem e são iguais aos da VPS' "$T/log" && grep -q "a cópia do mês ${DIA%-*} .* abre" "$T/log" || falha "ensaio: $(cat "$T/log")"
confere "ensaiar recusa antes de restaurar qualquer coisa: a cópia que não é a do backup da VPS (bem fechada, com outro dump) e o dia que a VPS não tem; as datas futuras forjadas viram aviso e não o travam; e confere a mensal e uma amostra dos arquivos"


# O testar com o que o Backblaze diz da chave (b2_authorize_account, dublê).
RESPOSTA_B2=''
curl() {
  local saida=''
  while [ $# -gt 0 ]; do
    [ "$1" != -o ] || saida=$2
    shift
  done
  printf '%s' "${RESPOSTA_B2#* }" >"$saida"
  printf '%s' "${RESPOSTA_B2%% *}"
}
b2() { jq -nc --argjson b "$1" --argjson c "$2" '{apiInfo: {storageApi: {allowed: {buckets: $b, capabilities: $c, namePrefix: null}}}}'; }
BUCKET_B2='[{"id":"1","name":"copia-de-teste"}]'
RESPOSTA_B2="200 $(b2 "$BUCKET_B2" '["listBuckets","listFiles","readFiles","writeFiles","readBucketRetentions"]')" rodar_externa testar || falha "testar: $(cat "$T/log")"
grep -q 'não apaga versões' "$T/log" && grep -q 'tem a trava (Object Lock)' "$T/log" && ! grep -q ATENÇÃO "$T/log" || falha "testar: $(cat "$T/log")"
RESPOSTA_B2="200 $(b2 "$BUCKET_B2" '["listFiles","readFiles","writeFiles","deleteFiles"]')" TRAVA_EXTERNA='<ObjectLockConfiguration/>' rodar_externa testar ||
  falha "testar com deleteFiles: $(cat "$T/log")"
grep -q 'pode mais do que a cópia precisa (deleteFiles)' "$T/log" && grep -q 'não vi a trava padrão' "$T/log" || falha "avisos do testar: $(cat "$T/log")"
for caso in "200 $(b2 null '["deleteFiles"]')|não é só do bucket" "200 $(b2 '[{"id":"2","name":"outro"}]' '["readFiles"]')|não é só do bucket" '401 {}|não aceitou a chave'; do
  r=0
  RESPOSTA_B2=${caso%|*} rodar_externa testar || r=$?
  [ "$r" = 1 ] && grep -q "${caso##*|}" "$T/log" || falha "testar com a chave ruim (${caso##*|}): $r $(cat "$T/log")"
done
unset -f curl
printf '%s\n' "$PRIVADA" | rodar_externa conferir-chave || falha "conferir-chave: $(cat "$T/log")"
r=0
printf '%s\n' "$OUTRA" | rodar_externa conferir-chave || r=$?
[ "$r" = 1 ] || falha "conferir-chave com a outra deveria falhar"
[ "$(find "$T/externa" -path '*conferencia*' -name '*.age' | grep -c .)" -ge 1 ] || falha "o testar não gravou em conferencia/"
confere "testar: vai, volta e lista; recusa a chave mestra, a de outro bucket e a recusada; avisa da chave que apaga e do bucket sem a trava; conferir-chave prova o par"
# --- Cópia fora da VPS: o que se repete, para no meio, troca de chave ou some ------------------------------------------

# Um bucket da VPS e um de fora vazios.
zerar_buckets() {
  local d
  for d in bucket bucket.meta versoes externa externa.meta externa-versoes externa-marcas; do rm -rf "${T:?}/$d"; done
  rm -f "$T/trabalho/registro-da-copia.diario"
  mkdir -p "$T/bucket" "$T/versoes" "$T/externa" "$T/externa-versoes"
  : >"$T/chamadas"
}
# por_dia DIA [estragado]: um dia completo na VPS (dois bancos); estragado = o segundo dump não confere com o manifesto.
por_dia() {
  local b itens='[]'
  for b in genesis_control genesis_emp_1001; do
    printf 'DUMP %s\n%s %s\n' "$b" "$1" "$RANDOM$RANDOM" >"$T/x"
    itens=$(jq -c --arg b "$b" --arg s "$(sha256sum "$T/x" | cut -d' ' -f1)" '. + [{banco: $b, arquivo: ($b + ".dump"), sha256: $s}]' <<<"$itens")
    enviar "$T/x" "backups/$1/$b.dump" application/octet-stream
  done
  [ -z "${2:-}" ] || echo lixo >>"$T/bucket/backups/$1/genesis_emp_1001.dump"
  jq -n --arg d "$1" --argjson b "$itens" '{status: "ok", dia: $d, bancos: $b, falhas: []}' >"$T/x"
  enviar "$T/x" "backups/$1/manifesto.json" application/json
}
puts_fora() { grep "^EXTERNA PUT $1" "$T/chamadas" | sed 's/^EXTERNA PUT //' || true; }
D1=2026-11-10 D2=2026-11-11 D3=2026-11-12 D4=2026-11-13

# Três dias e quatro arquivos estragados na VPS (uma falha que se repete em toda rodada) não seguram o resto.
zerar_buckets
for d in $D1 $D2 $D3; do por_dia "$d" estragado; done
por_dia $D4
for n in 1 2 3 4; do por_objeto "$T/bucket" "emp/1001/a$n.bin" "conteudo $n" image/png "$(printf 0%.0s $(seq 64))" x-amz; done
por_objeto "$T/bucket" emp/2002/z.bin bom
r=0
rodar_externa agora || r=$?
[ "$r" = 1 ] && [ -e "$T/externa/diarios/$D4/manifesto.json.age" ] && [ -e "$T/externa/arquivos/$IMP/emp/2002/z.bin.age" ] ||
  falha "o conteúdo estragado segurou o resto: $r $(cat "$T/log")"
[ "$(externo '[.status, .dia, .ultimo_sucesso.dia, .arquivos_pendentes, .dias_pendentes]')" = "[\"falhou\",\"$D4\",\"$D4\",4,[\"$D1\",\"$D2\",\"$D3\"]]" ] ||
  falha "estado com conteúdo estragado: $(externo .)"
[ -z "$(puts_fora "diarios/$D3")" ] || falha "um dia com um dump estragado enviou o outro banco: $(puts_fora diarios)"
# De novo: nada a enviar, em nenhuma das tentativas de hora em hora.
: >"$T/chamadas"
r=0
rodar_externa agora || r=$?
[ "$r" = 1 ] && [ -z "$(puts_fora .)" ] || falha "a nova tentativa reenviou: $(puts_fora .)"
confere "conteúdo estragado na VPS (3 dias e 4 arquivos seguidos): os outros vão, o dia novo primeiro e o último sucesso anda; o dia estragado não envia nada, nem de novo a cada tentativa"

# O bucket da VPS: quatro objetos que não se leem não param (ele responde); fora do ar, para na terceira.
for n in 1 2 3 4; do por_objeto "$T/bucket" "emp/1001/a$n.bin" "conteudo $n"; done
por_objeto "$T/bucket" emp/3003/fim.bin fim
r=0
FALHAS='GET|emp/1001/*|500' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ -e "$T/externa/arquivos/$IMP/emp/3003/fim.bin.age" ] || falha "objetos ilegíveis na VPS seguraram o resto: $(cat "$T/log")"
por_objeto "$T/bucket" emp/3003/mais.bin mais
r=0
FALHAS='GET|emp/*|500 HEAD||503' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ "$(grep -c 'cópia fora da VPS: FALHOU emp/' "$T/log")" = 3 ] || falha "o bucket da VPS fora do ar deveria parar na terceira: $(cat "$T/log")"
r=0
FALHAS_EXTERNAS='PUT|arquivos/*|503' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ "$(grep -c 'cópia fora da VPS: FALHOU emp/' "$T/log")" = 3 ] || falha "o bucket de fora com 503 deveria parar na terceira: $(cat "$T/log")"
confere "três falhas seguidas param a rodada só quando é o serviço (rede, 5xx, o bucket da VPS fora do ar), não um punhado de objetos"

# A falha no segundo banco: a nova tentativa não envia o primeiro de novo; e o mensal e o diário levam o mesmo arquivo.
zerar_buckets
por_dia $D4
r=0
FALHAS_EXTERNAS='PUT|diarios/*/genesis_emp_1001.*|500' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ ! -e "$T/externa/diarios/$D4/manifesto.json.age" ] && [ "$(puts_fora 'diarios.*genesis_control' | grep -c .)" = 1 ] || falha "segundo banco com falha: $r $(cat "$T/log")"
: >"$T/chamadas"
rodar_externa agora || falha "a retomada: $(cat "$T/log")"
[ "$(puts_fora . | sed 's/\.[0-9a-f]*\.dump/.#.dump/' | paste -sd' ')" = \
  "diarios/$D4/genesis_emp_1001.#.dump.age mensais/${D4%-*}/manifesto.json.age diarios/$D4/manifesto.json.age" ] || falha "a retomada enviou: $(puts_fora .)"
for a in "$T/externa/diarios/$D4"/genesis_*.dump.age; do cmp -s "$a" "$T/externa/mensais/${D4%-*}/${a##*/}" || falha "o mensal e o diário diferem: $a"; done
# O que ficou estragado lá fora numa tentativa (não confere com o próprio metadado) vai de novo.
apagar_fora "diarios/$D4/manifesto.json.age"
for a in "$T/externa/diarios/$D4"/genesis_control.*.age; do echo x >>"$a"; done
: >"$T/chamadas"
rodar_externa agora || falha "$(cat "$T/log")"
[ "$(puts_fora 'diarios.*dump' | grep -c .)" = 1 ] || falha "o estragado lá fora não foi trocado: $(puts_fora .)"
mkdir -p "$T/b1"
rodar_externa baixar $D4 "$T/b1" <<<"$PRIVADA" || falha "baixar depois da retomada: $(cat "$T/log")"
confere "falha no segundo banco: a tentativa seguinte aproveita o que já chegou inteiro (conferido de volta) e envia só o resto"

# Um dia refeito (backup agora) que para no meio não estraga a cópia que já estava lá.
cp "$T/bucket/backups/$D4/genesis_control.dump" "$T/controle-antes"
por_dia $D4
r=0
FALHAS_EXTERNAS='PUT|diarios/*/genesis_emp_1001.*|rede' rodar_externa agora || r=$?
[ "$r" = 1 ] || falha "a recópia deveria falhar"
mkdir -p "$T/b2" "$T/b3"
rodar_externa baixar $D4 "$T/b2" <<<"$PRIVADA" && cmp -s "$T/b2/$D4/genesis_control.dump" "$T/controle-antes" ||
  falha "a recópia interrompida estragou a cópia boa: $(cat "$T/log")"
rodar_externa agora || falha "$(cat "$T/log")"
rodar_externa baixar $D4 "$T/b3" <<<"$PRIVADA" && cmp -s "$T/b3/$D4/genesis_control.dump" "$T/bucket/backups/$D4/genesis_control.dump" ||
  falha "a recópia terminada: $(cat "$T/log")"
rodar_externa listar && grep -q "^$D4  diária  2 banco(s)" "$T/log" || falha "listar com o dia refeito: $(cat "$T/log")"
confere "recópia interrompida de um dia que já estava lá: o baixar ainda traz a cópia anterior, inteira; terminada, traz a nova"

# O tempo da rodada acaba no meio de um dia: o que foi fica, e não conta como falha do serviço.
por_dia $D3
(
  parar_externa() {
    [ "$(grep -c '^EXTERNA PUT' "$T/chamadas")" -ge 1 ] || return 1
    PARADA='o teto de tempo da rodada acabou' PRIMEIRO_MOTIVO=${PRIMEIRO_MOTIVO:-teto}
  }
  : >"$T/chamadas"
  rodar_externa agora && exit 1
  [ "$(puts_fora . | grep -c .)" = 1 ] && [ "$(externo '[.motivo, .dias_pendentes]')" = "[\"teto\",[\"$D3\"]]" ]
) || falha "tempo no meio do dia: $(puts_fora .) $(externo .)"
rodar_externa agora || falha "$(cat "$T/log")"
confere "o teto de tempo vale também entre um banco e outro do mesmo dia"

# Um dia novo com um arquivo pendente: o último sucesso anda (é dos dias). E o estado não se perde por um erro de leitura.
echo '{"status":"ok"}' >"$T/x"
enviar "$T/x" backups/estado.json application/json
jq -c '.ultimo_ensaio = {dia: "2026-11-01", fim: "2026-11-01T10:00:00Z"}' "$T/bucket/backups/copia-externa.json" >"$T/x"
enviar "$T/x" backups/copia-externa.json application/json
rodar_externa agora || falha "$(cat "$T/log")"
r=0
FALHAS='GET|backups/copia-externa.json|500' FALHAS_EXTERNAS='GET||500' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ "$(externo '[.status, .ultimo_sucesso.dia, .ultimo_ensaio.dia]')" = "[\"falhou\",\"$D4\",\"2026-11-01\"]" ] ||
  falha "o erro de leitura apagou o último sucesso ou o ensaio: $(externo .)"
antes=$(externo .)
FALHAS='GET|backups/copia-externa.json|500 GET|backups/estado.json|500' rodar_externa agora || true
[ "$(externo .)" = "$antes" ] && grep -q 'o resultado não foi gravado' "$T/log" || falha "sem ler nenhum estado, nada deveria ser gravado: $(externo .)"
FALHAS='GET|backups/copia-externa.json|500' rodar_backup || falha "$(cat "$T/log")"
[ "$(estado_bucket .copia_externa.ultimo_ensaio.dia)" = '"2026-11-01"' ] || falha "o backup perdeu o estado da cópia por um erro de leitura: $(estado_bucket .)"
confere "estado da cópia: um erro passageiro de leitura não apaga o último sucesso nem a data do ensaio"

# Trocar a chave de abrir: os dias da VPS, o mês e os arquivos vão de novo, com a nova; a antiga ainda abre o que era dela.
zerar_buckets
rm -rf "${T:?}/bucket/backups"
por_dia $D3
por_dia $D4
por_objeto "$T/bucket" emp/1001/apagado.bin antigo
por_objeto "$T/bucket" emp/1001/foto.jpg jpeg image/jpeg
rodar_externa agora || falha "$(cat "$T/log")"
rm -f "$T/bucket/emp/1001/apagado.bin"*
r=0
COPIA_EXTERNA_DESTINATARIO=$PUBLICA2 FALHAS_EXTERNAS='PUT|mensais/*/manifesto*|500' rodar_externa agora || r=$?
mkdir -p "$T/b4" "$T/b5" "$T/b6"
[ "$r" = 1 ] && rodar_externa baixar "${D4%-*}" "$T/b4" <<<"$PRIVADA" || falha "a troca pela metade estragou o mês antigo: $(cat "$T/log")"
COPIA_EXTERNA_DESTINATARIO=$PUBLICA2 rodar_externa agora || falha "rodada com a chave nova: $(cat "$T/log")"
rodar_externa baixar "${D4%-*}" "$T/b5" <<<"$OUTRA" && rodar_externa baixar $D3 "$T/b6" <<<"$OUTRA" || falha "com a chave nova: $(cat "$T/log")"
: >"$T/chamadas"
COPIA_EXTERNA_DESTINATARIO=$PUBLICA2 rodar_externa agora && [ -z "$(puts_fora .)" ] || falha "a chave nova não assentou: $(puts_fora .)"
# O primeiro arquivo da lista estragado (e um nome que sairia de emp/): os outros voltam, e nada é gravado fora de emp/.
rm -rf "${T:?}/bucket/emp"
por_externo() { # chave conteúdo
  printf '%s' "$2" >"$T/y"
  na_externa s3 PUT "$(uri_chave "$1")" '' -T "$T/y" -H "x-amz-content-sha256: $(sha256sum "$T/y" | cut -d' ' -f1)" -H "Content-MD5: $(md5_base64 "$T/y")" -o /dev/null
}
(
  situacao_externa
  CURL_CFG_EXTERNA=$T/cfg-externa
  preparar_externa
  por_externo "arquivos/$IMP2/emp/1001/a-lixo.bin.age" 'isto não é uma cópia'
)
# O dublê é um disco: um nome com `..` só entra pela listagem.
VERSOES_EXTRAS=$(printf '<Version><Key>arquivos/%s</Key><VersionId>1</VersionId><IsLatest>true</IsLatest><LastModified>2026-11-13T07:40:00.000Z</LastModified><ETag>x</ETag><Size>9</Size></Version>' \
  "$IMP2/emp/../backups/estado.json.age" "$IMP2/emp/1001//x.age" "$IMP2/outra/1001/x.age")
echo '{"status":"ok"}' >"$T/x"
enviar "$T/x" backups/estado.json application/json
# Com o registro desta VPS, o que ela nunca enviou nem é baixado.
rodar_externa baixar-arquivos <<<"$OUTRA" && grep -q '1 arquivo(s) lá fora que esta VPS nunca enviou foram ignorados' "$T/log" &&
  [ ! -e "$T/bucket/emp/1001/a-lixo.bin" ] && [ "$(cat "$T/bucket/emp/1001/foto.jpg")" = jpeg ] || falha "o que a VPS nunca enviou: $(cat "$T/log")"
# Numa VPS refeita (sem registro nem estado) ele é tentado, e não abre.
rm -rf "${T:?}/bucket/emp" "$T/bucket/backups"/copia-externa* "$T/trabalho/registro-da-copia.diario"
echo '{"status":"ok"}' >"$T/x"
enviar "$T/x" backups/estado.json application/json
estado_antes=$(sha256sum "$T/bucket/backups/estado.json")
: >"$T/chamadas"
r=0
rodar_externa baixar-arquivos <<<"$OUTRA" || r=$?
[ "$r" = 1 ] && [ "$(cat "$T/bucket/emp/1001/foto.jpg")" = jpeg ] && grep -q '1 de 2; 1 com falha' "$T/log" && grep -q 'FALHOU emp/1001/a-lixo.bin' "$T/log" ||
  falha "baixar-arquivos com o primeiro estragado: $r $(cat "$T/log")"
grep -q '3 objeto(s) lá fora com nome fora do formato' "$T/log" && [ "$(grep -c '^PUT ' "$T/chamadas")" = 1 ] &&
  [ "$(sha256sum "$T/bucket/backups/estado.json")" = "$estado_antes" ] || falha "nome que sai de emp/: $(cat "$T/log" "$T/chamadas")"
VERSOES_EXTRAS=''
grep -q 'mais 2 arquivo(s) fechado(s) com outra chave' "$T/log" || falha "faltou dizer dos fechados com a antiga: $(cat "$T/log")"
rodar_externa baixar-arquivos <<<"$PRIVADA" && [ "$(cat "$T/bucket/emp/1001/apagado.bin")" = antigo ] || falha "a chave antiga: $(cat "$T/log")"
confere "chave de abrir trocada: os dias, o mês e os arquivos vão de novo com a nova, e a troca pela metade não estraga o que havia; baixar-arquivos: um que não abre não para os outros, um nome fora de emp/<código>/ é recusado"

# Alguém ocultou o dia e trocou o mês e a foto lá fora: --ate traz o que havia; a rodada seguinte avisa.
zerar_buckets
por_dia $D4
for n in 1 2 3; do por_objeto "$T/bucket" "emp/1001/f$n.jpg" "foto $n" image/jpeg; done
jq -n --arg d $D4 '{status: "ok", dia: $d, inicio: ($d + "T07:30:00Z"), fim: ($d + "T07:31:00Z"), bancos: [], falhas: [], ultimo_sucesso: {dia: $d, fim: ($d + "T07:31:00Z")}}' >"$T/x"
enviar "$T/x" backups/estado.json application/json
DATA_EXTERNA=2026-11-13T07:40:00 rodar_externa agora || falha "$(cat "$T/log")"
ocultar() { # chave [data]: fica só como versão antiga, com a marca de exclusão na frente (b2_hide_file, DELETE sem versão)
  local id
  id=$(nova_versao)
  mkdir -p "$T/externa-marcas/$1"
  printf '%s' "${2:-$(command date -u +%Y-%m-%dT%H:%M:%S)}" >"$T/externa-marcas/$1/$id"
  mkdir -p "$T/externa-versoes/$1"
  mv "$T/externa/$1" "$T/externa-versoes/$1/$(cat "$T/externa/$1.id")"
  rm -f "$T/externa/$1.id"
}
(cd "$T/externa" && find "diarios/$D4" "mensais" -name '*.age') >"$T/ocultar"
while IFS= read -r k; do ocultar "$k"; done <"$T/ocultar"
ocultar "arquivos/$IMP/emp/1001/f1.jpg.age"
(
  situacao_externa
  CURL_CFG_EXTERNA=$T/cfg-externa
  preparar_externa
  DATA_EXTERNA=2026-11-20T10:00:00 por_externo "arquivos/$IMP/emp/1001/f2.jpg.age" lixo
)
mkdir -p "$T/b7"
r=0
rodar_externa baixar $D4 "$T/b7" <<<"$PRIVADA" || r=$?
[ "$r" = 1 ] && grep -q -- '--ate AAAA-MM-DD' "$T/log" || falha "dia ocultado: $(cat "$T/log")"
rodar_externa listar && ! grep -q "$D4" "$T/log" || falha "listar com tudo oculto: $(cat "$T/log")"
rodar_externa listar --ate 2026-11-13 && grep -q "^$D4  diária  2 banco(s)" "$T/log" && grep -q "^${D4%-*}  mensal  2 banco(s)" "$T/log" || falha "listar --ate: $(cat "$T/log")"
rodar_externa listar --ate 2026-11-12 && ! grep -q "$D4" "$T/log" || falha "listar --ate antes da cópia: $(cat "$T/log")"
rodar_externa baixar $D4 "$T/b7" --ate 2026-11-13T04:41 <<<"$PRIVADA" && cmp -s "$T/b7/$D4/genesis_control.dump" "$T/bucket/backups/$D4/genesis_control.dump" ||
  falha "baixar --ate: $(cat "$T/log")"
r=0
rodar_externa listar --ate ontem || r=$?
[ "$r" = 1 ] && grep -q -- '--ate inválido' "$T/log" || falha "--ate ruim: $(cat "$T/log")"
cp -a "$T/bucket/emp" "$T/emp-antes"
rm -rf "${T:?}/bucket/emp"
rodar_externa baixar-arquivos --ate 2026-11-13 <<<"$PRIVADA" || falha "baixar-arquivos --ate: $(cat "$T/log")"
for n in 1 2 3; do [ "$(cat "$T/bucket/emp/1001/f$n.jpg")" = "foto $n" ] || falha "f$n.jpg de antes: $(cat "$T/bucket/emp/1001/f$n.jpg")"; done
r=0
rodar_externa agora || r=$?
[ "$r" = 1 ] && externo .alerta.texto | grep -q '1 cópia(s) trocada(s) lá fora (arquivos/.*f2.jpg.age)' &&
  externo .alerta.texto | grep -q '7 cópia(s) ocultada(s) lá fora antes do prazo' || falha "o que mudou lá fora não virou aviso: $r $(externo .)"
# O que valia volta a valer: tudo o que ainda está na VPS foi enviado de novo na mesma rodada.
for k in "diarios/$D4/manifesto.json.age" "mensais/${D4%-*}/manifesto.json.age" "arquivos/$IMP/emp/1001/f1.jpg.age"; do
  [ -e "$T/externa/$k" ] || falha "$k não voltou: $(cat "$T/log")"
done
[ "$(head -c 6 "$T/externa/arquivos/$IMP/emp/1001/f2.jpg.age")" = 'DUBLE ' ] || falha "a foto trocada não voltou"
rodar_externa agora || falha "a rodada depois do aviso: $(cat "$T/log")"
grep -q 'ATENÇÃO: em .*1 cópia(s) trocada(s) lá fora.*Se a VPS foi invadida' <<<"$(estado)" || falha "o estado esqueceu o aviso: $(estado)"
confere "cópias ocultadas ou trocadas lá fora: listar, baixar e baixar-arquivos com --ate trazem as de antes; o que sumiu vira aviso (uma falha na rodada e 30 dias no estado)"

# O que uma chave da cópia roubada consegue: cada forma de mexer lá fora vira aviso, e o que ela gravou não é aceito como a
# cópia desta VPS (D189).
forjar() { # chave conteúdo [metadado do destinatário]: grava lá fora com a chave da cópia, sem passar pelo registro
  (
    situacao_externa
    CURL_CFG_EXTERNA=$T/cfg-externa
    preparar_externa
    printf '%s' "$2" >"$T/y"
    na_externa s3 PUT "$(uri_chave "$1")" '' -T "$T/y" -H "x-amz-content-sha256: $(sha256sum "$T/y" | cut -d' ' -f1)" -H "Content-MD5: $(md5_base64 "$T/y")" \
      -H "x-amz-meta-origem-sha256: 0" -H "x-amz-meta-destinatario: $IMP" -o /dev/null
  )
}
avisou() { # texto: a rodada falha uma vez com o aviso, e a seguinte assenta
  local r=0
  rodar_externa agora || r=$?
  [ "$r" = 1 ] && externo .alerta.texto | grep -q "$1" || falha "faltou o aviso '$1': $r $(externo .) $(cat "$T/log")"
  rodar_externa agora || falha "o aviso '$1' não assentou: $(cat "$T/log")"
}
zerar_buckets
M4=${D4%-*}
# O mês já ocupado por uma cópia forjada antes da primeira rodada, com os metadados certos: vai o de verdade.
forjar "mensais/$M4/manifesto.json.age" 'DUBLE forjado'
por_dia $D4
por_objeto "$T/bucket" emp/1001/f1.jpg 'foto 1' image/jpeg
rodar_externa agora || falha "$(cat "$T/log")"
grep -q 'já havia 1 versão(ões) lá fora de antes do registro' "$T/log" && [ -n "$(puts_fora "mensais/$M4/genesis_emp_1001")" ] &&
  mkdir -p "$T/b8" && rodar_externa baixar "$M4" "$T/b8" <<<"$PRIVADA" || falha "a mensal forjada foi aceita: $(cat "$T/log")"
# Trocado por cima com a VPS já em dia, com o mesmo metadado: a mensal vai de novo.
: >"$T/chamadas"
forjar "mensais/$M4/manifesto.json.age" 'DUBLE forjado de novo'
avisou "1 cópia(s) trocada(s) lá fora (mensais/$M4/manifesto.json.age)"
rm -rf "$T/b8" && mkdir -p "$T/b8" && rodar_externa baixar "$M4" "$T/b8" <<<"$PRIVADA" || falha "a mensal trocada não voltou: $(cat "$T/log")"
# Um dump da mensal ocultado (o manifesto fica): idem.
k=$(cd "$T/externa" && echo mensais/"$M4"/genesis_emp_1001.*.dump.age)
ocultar "$k"
avisou '1 cópia(s) ocultada(s) lá fora antes do prazo'
[ -e "$T/externa/$k" ] || falha "o dump ocultado da mensal não voltou"
# Um mês e um dia que ainda não chegaram, e um arquivo que a VPS nunca teve.
forjar mensais/2099-01/manifesto.json.age 'DUBLE futuro'
forjar diarios/2099-01-01/manifesto.json.age 'DUBLE futuro'
avisou '2 objeto(s) lá fora que esta VPS não gravou (diarios/2099-01-01/manifesto.json.age mensais/2099-01/manifesto.json.age)'
# Apagado de vez (só a chave mestra consegue).
rm -rf "$T/externa/arquivos/$IMP/emp/1001/f1.jpg.age"*
avisou '1 cópia(s) sumiram lá fora'
[ -e "$T/externa/arquivos/$IMP/emp/1001/f1.jpg.age" ] || falha "o arquivo que sumiu não voltou"
# O arquivo sumiu da VPS e alguém gravou outro por cima lá fora, bem cifrado (a chave pública é pública): o baixar-arquivos
# traz o que a VPS enviou, não o do invasor, e não apaga o aviso da rodada seguinte.
k=arquivos/$IMP/emp/1001/f1.jpg.age
trocar_bem_cifrado() { # chave
  (
    situacao_externa
    CURL_CFG_EXTERNA=$T/cfg-externa
    preparar_externa
    printf 'conteudo do invasor' >"$T/x"
    cifrar "$T/x" "$T/y2"
    na_externa s3 PUT "$(uri_chave "$1")" '' -T "$T/y2" -H "x-amz-content-sha256: $(sha256sum "$T/y2" | cut -d' ' -f1)" -H "Content-MD5: $(md5_base64 "$T/y2")" -o /dev/null
  )
}
trocar_bem_cifrado "$k"
rm -rf "${T:?}/bucket/emp" "${T:?}/bucket.meta/emp"
rodar_externa baixar-arquivos <<<"$PRIVADA" || falha "baixar-arquivos com a cópia trocada: $(cat "$T/log")"
[ "$(cat "$T/bucket/emp/1001/f1.jpg")" = 'foto 1' ] && grep -q '1 arquivo(s) foram trocados ou ocultados lá fora: volta a versão que esta VPS enviou' "$T/log" ||
  falha "o conteúdo do invasor entrou na VPS: $(cat "$T/bucket/emp/1001/f1.jpg") $(cat "$T/log")"
avisou "1 cópia(s) trocada(s) lá fora ($k)"
# Ocultado: idem, mesmo sem --ate.
ocultar "$k"
rm -rf "${T:?}/bucket/emp" "${T:?}/bucket.meta/emp"
rodar_externa baixar-arquivos <<<"$PRIVADA" && [ "$(cat "$T/bucket/emp/1001/f1.jpg")" = 'foto 1' ] || falha "baixar-arquivos com a cópia ocultada: $(cat "$T/log")"
avisou '1 cópia(s) ocultada(s) lá fora antes do prazo'
# O registro apagado do bucket da VPS: o baixar-arquivos não a toma por uma VPS refeita (nem esconde o aviso).
rm -f "$T/bucket/backups/copia-externa-registro.tsv"*
trocar_bem_cifrado "$k"
rm -rf "${T:?}/bucket/emp" "${T:?}/bucket.meta/emp"
r=0
rodar_externa baixar-arquivos <<<"$PRIVADA" || r=$?
[ "$r" = 1 ] && [ ! -e "$T/bucket/emp" ] && grep -q 'o registro do que esta VPS enviou sumiu' "$T/log" || falha "baixar-arquivos sem o registro: $r $(cat "$T/log")"
por_objeto "$T/bucket" emp/1001/f1.jpg 'foto 1' image/jpeg
# E a rodada: aviso, e tudo vai de novo.
avisou 'o registro do que foi enviado sumiu do bucket da VPS'
confere "o que uma chave roubada faz lá fora (trocar por cima, também a mensal com o metadado certo; ocultar um dump; gravar um dia ou mês futuro), o que sumiu e o registro apagado: aviso, e o que ainda está na VPS vai de novo; baixar-arquivos traz só o que a VPS enviou"

# Numa VPS refeita (sem registro), a primeira vez confia no que está lá; o que alguém trocar depois disso, não.
rm -rf "${T:?}/bucket/emp" "${T:?}/bucket.meta/emp" "$T/bucket/backups"/copia-externa* "$T/trabalho/registro-da-copia.diario"
r=0
FALHAS='PUT|emp/*|500' rodar_externa baixar-arquivos <<<"$PRIVADA" || r=$?
[ "$r" = 1 ] && [ ! -e "$T/bucket/emp/1001/f1.jpg" ] || falha "o envio à VPS deveria falhar: $r $(cat "$T/log")"
trocar_bem_cifrado "$k"
r=0
rodar_externa baixar-arquivos <<<"$PRIVADA" || r=$?
[ "$r" = 1 ] && [ ! -e "$T/bucket/emp/1001/f1.jpg" ] && grep -q 'FALHOU emp/1001/f1.jpg: a versão que está lá fora não foi enviada por esta VPS.*--ate' "$T/log" ||
  falha "a troca depois do registro novo: $r $(cat "$T/log")"
confere "baixar-arquivos numa VPS refeita: o que foi trocado depois que ela leu a lista de fora não é aceito, e o --ate é indicado"

# O que é normal não avisa: a repetição do curl (o mesmo conteúdo duas vezes) e o ciclo de vida do B2 (a diária com 30 dias).
zerar_buckets
por_dia $D4
r=0
(
  eval "s3_uma_vez() $(declare -f s3 | tail -n +2)"
  s3() {
    s3_uma_vez "$@" || return
    if [ "$1" = PUT ] && [ "$BASE" = "$EXTERNA_BASE" ]; then s3_uma_vez "$@" >/dev/null; fi
  }
  DATA_EXTERNA=$(command date -u -d '-40 days' +%Y-%m-%dT%H:%M:%S) rodar_externa agora
) || falha "envio repetido: $(cat "$T/log")"
awk -F'\t' -v OFS='\t' -v q="$(command date -u -d '-40 days' +%Y-%m-%dT%H:%M:%SZ)" 'NF == 8 { $8 = q } { print }' \
  "$T/bucket/backups/copia-externa-registro.tsv" >"$T/x"
cp "$T/x" "$T/bucket/backups/copia-externa-registro.tsv"
rodar_externa agora || falha "a versão repetida virou aviso: $(cat "$T/log")"
(cd "$T/externa" && find "diarios/$D4" -name '*.age') >"$T/ocultar"
while IFS= read -r k; do ocultar "$k" "$(command date -u -d '-10 days' +%Y-%m-%dT%H:%M:%S)"; done <"$T/ocultar"
rm -rf "$T/bucket/backups/$D4"
por_dia $D3
rodar_externa agora || falha "o ciclo de vida virou aviso: $(cat "$T/log")"
# Ocultada cedo demais, não.
(cd "$T/externa" && find "diarios/$D3" -name 'manifesto*.age') >"$T/ocultar"
while IFS= read -r k; do ocultar "$k"; done <"$T/ocultar"
avisou 'ocultada(s) lá fora antes do prazo'
confere "o que é normal não vira aviso: o envio repetido pelo curl e a diária que o ciclo de vida ocultou no prazo (antes dele, vira)"

# Mudado no lugar, sem versão nova (o disco do provedor, um provedor invadido): o rodízio baixa e compara.
por_objeto "$T/bucket" emp/1001/f1.jpg 'foto 1' image/jpeg
rodar_externa agora || falha "$(cat "$T/log")"
printf 'DUBLE outra coisa' | dd of="$T/externa/arquivos/$IMP/emp/1001/f1.jpg.age" conv=notrunc status=none
avisou "a cópia arquivos/$IMP/emp/1001/f1.jpg.age lá fora não é mais a que foi enviada"
[ "$(head -c 10 "$T/externa/arquivos/$IMP/emp/1001/f1.jpg.age")" = "DUBLE age1" ] || falha "o arquivo mudado não foi enviado de novo"
k=$(cd "$T/externa" && echo mensais/*/genesis_control.*.dump.age)
printf x >>"$T/externa/$k"
r=0
for n in 1 2 3; do rodar_externa agora || { r=$?; break; }; done
[ "$r" = 1 ] && externo .alerta.texto | grep -q "a cópia mensais/.*genesis_control.*não é mais a que foi enviada" || falha "a mensal mudada no lugar passou por 3 rodadas: $(externo .)"
confere "rodízio: uma cópia mensal e alguns arquivos voltam a cada rodada e são comparados com o registro; o que mudou no lugar vira aviso e vai de novo"

# O reenvio na mesma rodada do rodízio não é troca: o que está lá fora é o novo, e o registro lido no começo diz o de antes.
# A vez no rodízio é forçada pela data da última conferência no registro, para não depender do relógio.
vez_no_rodizio() { # chave: a conferida há mais tempo
  awk -F'\t' -v OFS='\t' -v c="$1" -v d="$(command date -u -d '-1 hour' +%Y-%m-%dT%H:%M:%SZ)" '$2 == c { $8 = d } { print }' \
    "$T/bucket/backups/copia-externa-registro.tsv" >"$T/registro"
  cp "$T/registro" "$T/bucket/backups/copia-externa-registro.tsv"
}
zerar_buckets
por_dia $D4
por_objeto "$T/bucket" emp/1001/f1.jpg 'foto 1' image/jpeg
rodar_externa agora || falha "$(cat "$T/log")"
k=mensais/${D4%-*}/manifesto.json.age
vez_no_rodizio "$k"
COPIA_EXTERNA_DESTINATARIO=$PUBLICA2 rodar_externa agora || falha "a troca da chave de abrir virou aviso de invasão: $(cat "$T/log")"
puts_fora mensais/ | grep -q "$k" || falha "a mensal não foi de novo com a chave nova: $(puts_fora .)"
rodar_externa agora || falha "a volta à chave de antes: $(cat "$T/log")"
# Um dump da mensal que falta: ela vai inteira outra vez, com outro manifesto.
apagar_fora "mensais/${D4%-*}/genesis_control"
vez_no_rodizio "$k"
rodar_externa agora || falha "a mensal refeita virou aviso de invasão: $(cat "$T/log")"
# Um arquivo que mudou de tamanho na VPS.
por_objeto "$T/bucket" emp/1001/f1.jpg 'foto 1 maior' image/jpeg
rodar_externa agora || falha "o arquivo com outro tamanho na VPS virou aviso de invasão: $(cat "$T/log")"
# E o reenviado volta ao rodízio na rodada seguinte: mudado no lugar, é aviso. Com outro tamanho lá fora, o aviso sai no
# começo da rodada, antes de ele ir de novo.
printf 'DUBLE lixo' | dd of="$T/externa/$k" conv=notrunc status=none
vez_no_rodizio "$k"
avisou "a cópia $k lá fora não é mais a que foi enviada"
printf 'DUBLE lixo' | dd of="$T/externa/arquivos/$IMP/emp/1001/f1.jpg.age" conv=notrunc status=none
avisou "a cópia arquivos/$IMP/emp/1001/f1.jpg.age lá fora não é mais a que foi enviada"
f=arquivos/$IMP/emp/1001/f1.jpg.age
printf x >>"$T/externa/$f"
avisou "a cópia $f lá fora não é mais a que foi enviada"
# O aviso do tamanho sai também se a rodada para antes do rodízio (o bom já foi por cima: a próxima não saberia).
printf x >>"$T/externa/$f"
for n in 1 2 3; do por_objeto "$T/bucket" "emp/1001/g$n.jpg" "foto g$n" image/jpeg; done
r=0
FALHAS_EXTERNAS='PUT|arquivos/*/g1.jpg.age|503 PUT|arquivos/*/g2.jpg.age|503 PUT|arquivos/*/g3.jpg.age|503' rodar_externa agora || r=$?
[ "$r" = 1 ] && [ "$(externo .arquivos_pendentes)" = 3 ] && grep -q "ATENÇÃO: a cópia $f lá fora não é mais a que foi enviada" "$T/log" ||
  falha "a rodada parada perdeu o aviso: $r $(cat "$T/log")"
rodar_externa agora || falha "depois da rodada parada: $(cat "$T/log")"
# Um dump da mensal mudado no lugar, com o mesmo tamanho, num mês que vai de novo na mesma rodada.
kd=$(cd "$T/externa" && echo "mensais/${D4%-*}"/genesis_control.*.dump.age)
apagar_fora "$k"
printf 'DUBLE lixo' | dd of="$T/externa/$kd" conv=notrunc status=none
vez_no_rodizio "mensais/${D4%-*}/$(cd "$T/externa/mensais/${D4%-*}" && echo genesis_emp_1001.*.dump.age)"
avisou "a cópia $kd lá fora não é mais a que foi enviada"
# O reenvio que chega lá sem a resposta voltar: a rodada falha por isso, e não por invasão.
apagar_fora "mensais/${D4%-*}/genesis_control"
vez_no_rodizio "$k"
r=0
(
  eval "s3_duble() $(declare -f s3 | tail -n +2)"
  s3() {
    if [ "$1 $2" = "PUT $k" ] && [ "$BASE" = "$EXTERNA_BASE" ]; then
      s3_duble "$@" >/dev/null
      printf 000
      return 28
    fi
    s3_duble "$@"
  }
  rodar_externa agora
) || r=$?
[ "$r" = 1 ] && grep -q "FALHOU dia $D4: " "$T/log" && ! grep -q 'Se a VPS foi invadida' "$T/log" || falha "o reenvio sem resposta virou aviso de invasão: $r $(cat "$T/log")"
rodar_externa agora || falha "depois do reenvio sem resposta: $(cat "$T/log")"
# A rodada morta por TERM (o teto da rodada, a implantação) no envio de outro arquivo, depois de reenviar (e registrar) o
# que mudou de tamanho lá fora: o aviso já saiu, no log e com o I no diário, e a rodada seguinte o leva ao estado sem
# outro I (que ficaria depois do E do reenvio, e a cópia boa iria de novo à toa).
printf x >>"$T/externa/$f"
por_objeto "$T/bucket" emp/1001/g4.jpg 'foto g4' image/jpeg
r=0
(
  eval "enviar_externo_duble() $(declare -f enviar_externo | tail -n +2)"
  enviar_externo() {
    [[ $2 != */g4.jpg.age ]] || kill -TERM "$BASHPID"
    enviar_externo_duble "$@"
  }
  rodar_externa agora
) || r=$?
[ "$r" = 143 ] && grep -q "ATENÇÃO: a cópia $f lá fora não é mais a que foi enviada" "$T/log" &&
  grep -qF "I"$'\t'"$f"$'\t' "$T/trabalho/registro-da-copia.diario" &&
  grep -qF "E"$'\t'"$f"$'\t' "$T/trabalho/registro-da-copia.diario" ||
  falha "a rodada morta perdeu o aviso do tamanho: $r $(cat "$T/log")"
antes=$(puts_fora "$f" | grep -c . || true)
avisou "a cópia $f lá fora não é mais a que foi enviada"
[ "$(puts_fora "$f" | grep -c . || true)" = "$antes" ] ||
  falha "a cópia boa reenviada pela rodada morta foi de novo: $antes $(puts_fora "$f" | grep -c .)"
# A mensal estragada lá fora (o mesmo tamanho), no mês que vai de novo, e o dump da VPS que falha depois do ja_fora: o
# rodízio chega à mesma chave, e o aviso (com o I) sai uma vez só.
kd=$(cd "$T/externa" && echo "mensais/${D4%-*}"/genesis_control.*.dump.age)
apagar_fora "$k"
printf 'DUBLE lixo' | dd of="$T/externa/$kd" conv=notrunc status=none
vez_no_rodizio "$kd"
antes=$(grep -cF "I"$'\t'"$kd"$'\t' "$T/bucket/backups/copia-externa-registro.tsv" || true)
rm -f "$T/trazidos"
r=0
(
  eval "trazer_dump_duble() $(declare -f trazer_dump | tail -n +2)"
  trazer_dump() {
    echo x >>"$T/trazidos"
    [ "$(grep -c . "$T/trazidos")" -le 2 ] || {
      CODIGO_BUCKET='' MOTIVO_BUCKET='falha de teste'
      return 1
    }
    trazer_dump_duble "$@"
  }
  rodar_externa agora
) || r=$?
[ "$r" = 1 ] && grep -q "FALHOU dia $D4: falha de teste" "$T/log" && [ "$(grep -c "ATENÇÃO: a cópia $kd lá fora não é mais a que foi enviada" "$T/log")" = 1 ] &&
  [ "$(grep -cF "I"$'\t'"$kd"$'\t' "$T/bucket/backups/copia-externa-registro.tsv")" = $((antes + 1)) ] ||
  falha "a mensal estragada foi avisada mais de uma vez: $r $(grep -cF "I"$'\t'"$kd"$'\t' "$T/bucket/backups/copia-externa-registro.tsv") $(cat "$T/log")"
rodar_externa agora || falha "depois da mensal estragada: $(cat "$T/log")"
confere "rodízio: o que foi reenviado na mesma rodada (chave de abrir trocada, mês refeito, arquivo com outro tamanho, envio sem resposta) não vira aviso de invasão, e o que mudou no lugar antes ou depois dele, vira; o tamanho mudado lá fora é avisado antes dos envios (também numa rodada morta por TERM), e nada é avisado duas vezes na rodada"

# O s3 de verdade (o curl dublê): o teto em todo pedido ao bucket de fora, também nas listagens; `.` e `..` na chave.
cat >"$T/s3-real.sh" <<'FIM'
source "$1"
curl() { printf '%s ' "$@"; echo; }
CURL_CFG=x REGIAO=r EXTERNA_BASE=https://fora BASE=https://fora
s3 GET '' list-type=2
BASE=https://daqui
s3 GET emp/x ''
s3 PUT emp/../backups/estado.json '' 2>/dev/null && echo 'aceitou ..'
s3 GET ./emp/x '' 2>/dev/null && echo 'aceitou .'
s3 GET emp/a..b '' >/dev/null && echo fim
FIM
saida=$(bash "$T/s3-real.sh" "$AQUI/genesis-backup.sh")
sed -n 1p <<<"$saida" | grep -q -- '--max-time 900 --retry-max-time 600 --speed-limit 1024 --speed-time 120 ' &&
  sed -n 2p <<<"$saida" | grep -q -- '--max-time 3600 ' && [ "$(sed 1,2d <<<"$saida")" = fim ] || falha "limites do s3: $saida"
confere "todo pedido ao bucket de fora (também as listagens) tem o teto de 15 min e cai se parar de andar; uma chave com . ou .. é recusada"

# As travas: duas cópias ao mesmo tempo; e o backup espera por quem segura a trava em vez de desistir.
exec 9>"$T/tmp/genesis-backup.trava-externa"
flock -n 9
r=0
(copia_externa agora) >"$T/log" 2>&1 || r=$?
[ "$r" = 1 ] && grep -q 'outra cópia fora da VPS em andamento' "$T/log" || falha "duas cópias: $r $(cat "$T/log")"
exec 9>&-
(flock 9 && command sleep 3) 9>"$T/tmp/genesis-backup.trava" &
for _ in $(seq 1 50); do ! flock -n "$T/tmp/genesis-backup.trava" true || { command sleep 0.05 && continue; }; break; done
rodar_backup && grep -q 'esperando ele terminar' "$T/log" || falha "o backup não esperou a trava: $(cat "$T/log")"
wait
(flock 9 && command sleep 5) 9>"$T/tmp/genesis-backup.trava" &
for _ in $(seq 1 50); do ! flock -n "$T/tmp/genesis-backup.trava" true || { command sleep 0.05 && continue; }; break; done
r=0
BACKUP_ESPERA_TRAVA=0 rodar_backup || r=$?
[ "$r" = 1 ] && grep -q 'outro backup (ou restauração) em andamento' "$T/log" || falha "a trava que não solta: $r $(cat "$T/log")"
wait
confere "travas: a segunda cópia recusa; o backup espera quem segura a trava e só desiste depois do prazo"

# TERM no meio de uma cópia (durante um envio): nada fica em /trabalho nem no tmpfs, e a trava solta.
apagar_fora "diarios/$D4"
r=0
(
  eval "s3_duble() $(declare -f s3 | tail -n +2)"
  s3() {
    if [ "$1" = PUT ] && [ "$BASE" = "$EXTERNA_BASE" ]; then kill -TERM "$PID_COPIA"; fi
    s3_duble "$@"
  }
  PID_COPIA=$BASHPID
  copia_externa agora
) >"$T/log" 2>&1 || r=$?
[ "$r" = 143 ] && [ -z "$(find "$T/trabalho" "$T/tmp" -name 'externa*')" ] || falha "TERM no meio: $r $(find "$T/trabalho" "$T/tmp"; cat "$T/log")"
rodar_externa agora || falha "depois do TERM: $(cat "$T/log")"
confere "TERM no meio de uma cópia: sai na hora, sem sobras, e a seguinte termina"

# O agendador: relógio, sleep e o próprio script ("$0") dublês. O dublê do script anota a hora e a chamada e responde
# o próximo código de $T/respostas (`preso` = não termina nem com TERM). Depois de $FIM chamadas o sleep encerra o agendador.
cat >"$T/script-duble" <<'FIM'
#!/usr/bin/env bash
printf '%s %s\n' "$(cat "$T/relogio")" "$*" >>"$T/agenda"
codigo=$(sed -n "$(grep -c . "$T/agenda")p" "$T/respostas")
if [ "$codigo" = preso ]; then
  trap '' TERM
  while :; do sleep 0.1; done
fi
exit "$codigo"
FIM
chmod +x "$T/script-duble"
rodar_agendador() { # HORA_DE_INÍCIO CHAMADAS → as chamadas em $T/agenda (minutos desde o começo), o log em $T/log
  command date -d "$1" +%s >"$T/relogio"
  : >"$T/agenda"
  local inicio
  inicio=$(cat "$T/relogio")
  (
    eval "$(declare -f agendar rodada_externa | sed 's|"\$0" |"$T/script-duble" |')"
    date() {
      case "$*" in
        +%s) cat "$T/relogio" ;;
        +%F) command date -d "@$(cat "$T/relogio")" +%F ;;
        *) command date "$@" ;;
      esac
    }
    sleep() {
      echo $(($(cat "$T/relogio") + $1)) >"$T/relogio.novo" && mv "$T/relogio.novo" "$T/relogio"
      command sleep 0.01
      [ "$(grep -c . "$T/agenda")" -lt "$FIM" ] || [ "$1" != 60 ] || kill -TERM "$PID_AGENDADOR"
    }
    FIM=$2 PID_AGENDADOR=$BASHPID
    agendar
  ) >"$T/log" 2>&1 || falha "agendador saiu $?: $(cat "$T/log")"
  awk -v i="$inicio" '{ m = int(($1 - i) / 60); $1 = m; sub(/--limite [0-9]+/, "--limite N"); print }' "$T/agenda" >"$T/agenda-minutos"
}
mkdir -p "$T/trabalho/externa" "$T/trabalho/externa-ensaiar-77/2026-11-13" "$T/tmp/externa-ensaiar-77"
mkdir -p "$SERVIDOR/genesis_emp_1001_ensaio" "$SERVIDOR/genesis_control_ensaio__rest" "$SERVIDOR/genesis_emp_7_ensaio" "$SERVIDOR/genesis_emp_1001"
printf '%s' "$MARCA_ENSAIO" >"$SERVIDOR/genesis_emp_1001_ensaio/comentario"
# Sobe às 04:00; 04:30 backup e cópia (falha); 05:30 de novo (ok); nada até o backup do outro dia, e a cópia dele.
printf '%s\n' 0 1 0 0 0 >"$T/respostas"
rodar_agendador '2026-12-24 04:00' 5
awk '{ d = $1 - m[NR]; $1 = "" } { print }' "$T/agenda-minutos" | paste -sd'|' |
  grep -qx ' agora| copia-externa agora --limite N| copia-externa agora --limite N| agora| copia-externa agora --limite N' || falha "sequência: $(cat "$T/agenda")"
mapfile -t minutos < <(cut -d' ' -f1 "$T/agenda-minutos")
[ "${minutos[0]}" = 30 ] && [ $((minutos[1] - minutos[0])) -le 1 ] && [ $((minutos[2] - minutos[1])) -ge 60 ] && [ $((minutos[2] - minutos[1])) -le 62 ] &&
  [ "${minutos[3]}" = 1470 ] && [ $((minutos[4] - minutos[3])) -le 1 ] || falha "horários: ${minutos[*]}"
[ "$(sed -n 2p "$T/agenda" | sed 's/.*--limite //')" = 10800 ] || falha "limite repassado: $(cat "$T/agenda")"
[ -z "$(find "$T/trabalho" "$T/tmp" -name 'externa*')" ] || falha "o agendador deixou as sobras: $(find "$T/trabalho" "$T/tmp" -name 'externa*')"
[ "$(cd "$SERVIDOR" && echo *)" = 'genesis_emp_1001 genesis_emp_7_ensaio' ] || falha "bancos depois da limpeza: $(ls "$SERVIDOR")"
rm -rf "${SERVIDOR:?}"/*
# Um backup que falha não tira a cópia (os dias de antes podem faltar lá).
printf '%s\n' 1 0 >"$T/respostas"
rodar_agendador '2026-12-24 04:29' 2
grep -q 'terminou com falha' "$T/log" && [ "$(cut -d' ' -f2- "$T/agenda-minutos" | paste -sd'|')" = 'agora|copia-externa agora --limite N' ] || falha "backup que falha: $(cat "$T/agenda" "$T/log")"
# O container que sobe às 02:20: a cópia das 03:20 fica presa; ela é encerrada e o backup sai às 04:30.
printf '%s\n' preso 0 0 >"$T/respostas"
rodar_agendador '2026-12-24 02:20' 3
[ "$(tr '\n' '|' <"$T/agenda-minutos")" = '60 copia-externa agora --limite N|130 agora|130 copia-externa agora --limite N|' ] && grep -q 'passou do teto de tempo' "$T/log" ||
  falha "a cópia presa segurou o backup: $(cat "$T/agenda-minutos" "$T/log")"
# Desligada: só os backups.
printf '%s\n' 0 0 >"$T/respostas"
(
  unset "${!COPIA_EXTERNA_@}"
  rodar_agendador '2026-12-24 04:00' 2
) || exit 1
[ "$(cut -d' ' -f2- "$T/agenda-minutos" | paste -sd'|')" = 'agora|agora' ] || falha "desligada: $(cat "$T/agenda-minutos")"
confere "agendador: a cópia depois de cada backup (também do que falhou), de novo uma hora depois da falha, com o limite; uma cópia presa é encerrada e o backup das 04:30 sai na hora; ao subir, limpa as pastas e os bancos _ensaio que sobraram (e só eles)"

# A restauração do ensaio: o banco já aparece com a marca dele, antes do nome final.
: >"$T/sql"
printf 'DUMP genesis_control\n' >"$T/x"
RESTAURAR_COMENTARIO=$MARCA_ENSAIO restaurar_banco "$T/x" genesis_control genesis_control_ensaio >"$T/log" 2>&1 || falha "restaurar com a marca: $(cat "$T/log")"
[ "$(cat "$SERVIDOR/genesis_control_ensaio/comentario")" = "$MARCA_ENSAIO" ] &&
  [ "$(grep -n 'ensaio da copia' "$T/sql" | head -n 1 | cut -d: -f1)" -lt "$(grep -n 'rename to' "$T/sql" | cut -d: -f1)" ] || falha "marca do ensaio: $(cat "$T/sql")"
rm -rf "${SERVIDOR:?}"/*
confere "o banco do ensaio nasce marcado: morto à força a qualquer hora, a limpeza o reconhece"
unset "${!COPIA_EXTERNA_@}"

printf '\n\033[1;32mgenesis-backup.sh: testes de unidade OK.\033[0m\n'
