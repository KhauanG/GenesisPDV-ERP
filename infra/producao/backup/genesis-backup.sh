#!/usr/bin/env bash
# genesis-backup: backup lógico diário dos bancos do Genesis para o bucket (Implantação do piloto, I1b; README de
# infra/producao › Backup). Roda no container `genesis-backup`, no servidor do DATABASE_URL (o genesis-postgres da
# VPS desde o banco-na-vps BV-B2; antes, o Cloud SQL pelo genesis-cloudsql-proxy: docs/planos/banco-na-vps-plano.md).
#
#   genesis-backup agendar                       # padrão do container: todo dia às BACKUP_HORARIO (Brasília)
#   genesis-backup agora                         # um backup já (o mesmo do agendado)
#   genesis-backup estado                        # resumo do backups/estado.json (último backup e último sucesso)
#   genesis-backup listar [AAAA-MM-DD]           # dias guardados no bucket, ou os arquivos de um dia
#   genesis-backup restaurar AAAA-MM-DD <banco|todos> [--como <nome_novo>] [--pasta <DIR>]
#                                                # baixa (ou lê de DIR/AAAA-MM-DD, sem copiar nem apagar nada da
#                                                # pasta), confere o sha256 e restaura no servidor do DATABASE_URL
#   genesis-backup psql <banco> [argumentos do psql...]
#                                                # psql no servidor do DATABASE_URL (conferir uma restauração)
#   genesis-backup garantir-bucket               # cria o bucket se faltar; fora do Google, liga o versionamento
#                                                # e as regras de ciclo de vida e, no RustFS da VPS, o usuário
#                                                # da API com a política genesis-api (idempotente)
#   genesis-backup copiar-bucket                 # copia os objetos atuais do bucket ORIGEM_* para o bucket de
#                                                # destino (pula o que já está lá com o mesmo tamanho)
#   genesis-backup saude                         # healthcheck do container
#
# Cada backup: pg_dump (formato custom, cliente do PostgreSQL 18) do genesis_control e de cada genesis_emp_*, um por
# vez, em /trabalho (volume, não tmpfs: o tmpfs contaria no limite de memória); envia para
# <bucket>/backups/AAAA-MM-DD/<banco>.dump (o S3 do genesis-armazenamento; antes, o do GCS com a chave HMAC), grava o
# manifesto.json do dia (tamanho e sha256 de cada arquivo) e o backups/estado.json (lido pelo /api/saude/detalhada).
# Retenção: depois de um backup sem falha, apaga (todas as versões) os dias que estão ao mesmo tempo fora dos
# BACKUP_RETENCAO_DIAS mais recentes guardados e fora dos últimos BACKUP_RETENCAO_DIAS dias do calendário (uma
# sequência de falhas nunca apaga o que sobrou de bom), e as versões não atuais de backups/ (o bucket do GCS tem
# versionamento: um DELETE ou uma sobrescrita sem a versão só deixa o objeto como versão antiga).
#
# Restaurar (banco-na-vps BV-B1): com --pasta, lê <DIR>/<AAAA-MM-DD>/manifesto.json e os .dump de lá (a pasta das
# cópias resgatadas, que pode ser só leitura), sem as ARMAZENAMENTO_*; confere o nome (só `<banco>.dump`, sem caminho)
# e o sha256 de TODOS os dumps pedidos antes de criar o primeiro banco. A restauração cria um banco TEMPORÁRIO
# (<destino>__rest, com o comentário MARCA_RESTAURACAO), restaura nele e só no fim o renomeia para o nome final
# (ALTER DATABASE ... RENAME, atômico): um banco com o nome final é sempre um banco restaurado por inteiro (o
# migrar-banco do BV-B3 pode pular os que já existem). Se um passo falhar, ou o processo receber INT, TERM ou HUP,
# ela para o pg_restore e apaga o temporário; o que sobrar de um processo morto à força (SIGKILL, VPS reiniciada) é
# apagado pela próxima restauração antes de começar (o sufixo __rest é reservado a ela). Banco de destino que já
# existe: recusa sem tocar em nada, com a saída SAIDA_BANCO_EXISTE (4); no `todos`, a mensagem lista os que faltam.
# copiar-bucket: lista o bucket de origem (ListObjectsV2 paginado), pula o objeto que já existe no destino com o
# mesmo tamanho (e o estado.json do backup, que é do destino), baixa um por vez para /trabalho/copia.tmp e envia com
# o mesmo Content-Type. Nunca escreve nem apaga nada na origem. Saída: 0 = tudo copiado ou já presente; 1 = algum
# objeto falhou (ou o destino); 3 = a origem não respondeu (nada copiado).
#
# Chaves do RustFS da VPS (banco-na-vps BV-B8): o container recebe também o genesis-armazenamento.env, e com
# RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY (a chave raiz) é com elas que fala com o bucket (o backup grava e apaga em
# backups/ e configura o bucket). As ARMAZENAMENTO_CHAVE_* do genesis-servicos.env são as da API: o garantir-bucket
# cria (ou acerta) com elas o usuário da API no RustFS, com a política genesis-api (os arquivos da API em emp/, só a
# leitura do backups/estado.json; negados o resto de backups/, as versões e as configurações do bucket), e confere
# a política com a chave da API. Sem as RUSTFS_* (o Google, os testes), as ARMAZENAMENTO_* servem para tudo.
#
# Variáveis: DATABASE_URL, ARMAZENAMENTO_ENDPOINT, ARMAZENAMENTO_REGIAO, ARMAZENAMENTO_BUCKET,
# ARMAZENAMENTO_CHAVE_ACESSO, ARMAZENAMENTO_CHAVE_SECRETA, ARMAZENAMENTO_CAMINHO (as de genesis-servicos.env);
# RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY (as de genesis-armazenamento.env, na VPS);
# BACKUP_HORARIO (padrão 04:30), BACKUP_RETENCAO_DIAS (14), BACKUP_PREFIXO (backups), TZ (America/Sao_Paulo);
# só no copiar-bucket, ORIGEM_ENDPOINT, ORIGEM_REGIAO, ORIGEM_BUCKET, ORIGEM_CHAVE_ACESSO, ORIGEM_CHAVE_SECRETA e
# ORIGEM_CAMINHO (com os mesmos padrões das ARMAZENAMENTO_*);
# BACKUP_TMP (/tmp) e BACKUP_TRABALHO (/trabalho) só mudam nos testes (testar-genesis-backup.sh).
# Nada aqui imprime segredo: a senha do banco vai para um PGPASSFILE e as chaves dos buckets para arquivos de
# configuração do curl, todos em /tmp (tmpfs) com permissão 600.
set -euo pipefail
umask 077

HORARIO=${BACKUP_HORARIO:-04:30}
RETENCAO=${BACKUP_RETENCAO_DIAS:-14}
PREFIXO=${BACKUP_PREFIXO:-backups}
TRABALHO=${BACKUP_TRABALHO:-/trabalho}
TMP_BACKUP=${BACKUP_TMP:-/tmp}
export TZ=${TZ:-America/Sao_Paulo}
BATIMENTO=$TMP_BACKUP/genesis-backup.batimento
TRAVA=$TMP_BACKUP/genesis-backup.trava
CURL_CFG=$TMP_BACKUP/genesis-backup.curl
CURL_CFG_ORIGEM=$TMP_BACKUP/genesis-backup.curl-origem
CURL_CFG_API=$TMP_BACKUP/genesis-backup.curl-api
export PGPASSFILE=$TMP_BACKUP/genesis-backup.pgpass
export PGCONNECT_TIMEOUT=15
FORMATO_MANIFESTO=1
# Banco temporário da restauração (restaurar_banco): <destino>__rest, com este comentário, até o RENAME do fim. O
# destino tem até 57 caracteres para o temporário caber nos 63 do PostgreSQL.
SUFIXO_RESTAURACAO=__rest
MARCA_RESTAURACAO='genesis-backup: restauracao em andamento (banco temporario; se ela nao terminou, apague este banco)'
# Saída do restaurar quando o banco de destino já existe (nada foi criado nem apagado): o migrar-banco a distingue
# de uma falha.
SAIDA_BANCO_EXISTE=4
# Saída do copiar-bucket quando a origem não responde (o migrar-banco avisa e segue sem os arquivos).
SAIDA_ORIGEM_FORA=3
# A política da API no RustFS (BV-B8; garantir_usuario_api) e o prefixo das chaves que a API grava (chaveArquivo e
# chaveXmlFiscal de apps/api/src/infra/armazenamento.ts: sempre emp/<código da empresa>/...).
POLITICA_API=genesis-api
PREFIXO_API=emp

agora_utc() { date -u +%Y-%m-%dT%H:%M:%SZ; }
log() { printf '%s genesis-backup: %s\n' "$(agora_utc)" "$*"; }
erro() { erro_saida 1 "$@"; }
erro_saida() { # código mensagem...
  local codigo=$1
  shift
  printf '%s genesis-backup: ERRO: %s\n' "$(agora_utc)" "$*" >&2
  exit "$codigo"
}
batimento() { : >"$BATIMENTO"; }

exigir() { # variáveis... (vazia = falta)
  local v
  for v in "$@"; do
    case "$v" in
      ORIGEM_*) [ -n "${!v:-}" ] || erro "falta a variável $v (o bucket de origem do copiar-bucket)." ;;
      *) [ -n "${!v:-}" ] || erro "falta a variável $v (segredos/genesis-servicos.env)." ;;
    esac
  done
}

exigir_bucket() {
  exigir ARMAZENAMENTO_ENDPOINT ARMAZENAMENTO_BUCKET ARMAZENAMENTO_CHAVE_ACESSO ARMAZENAMENTO_CHAVE_SECRETA
}

exigir_variaveis() {
  exigir DATABASE_URL
  exigir_bucket
  [[ $RETENCAO =~ ^[0-9]+$ ]] && [ "$RETENCAO" -ge 1 ] || erro "BACKUP_RETENCAO_DIAS inválido: '$RETENCAO'."
  [[ $HORARIO =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || erro "BACKUP_HORARIO inválido: '$HORARIO' (use HH:MM)."
}

# --- Banco --------------------------------------------------------------------------------------------------------

# Decodifica só as sequências %XX, como o pg-connection-string da API (decodeURIComponent da userinfo): `+` continua
# `+` (não é espaço fora de formulário) e a barra invertida é literal. Um `%` que não abre um %XX válido fica como está.
decodificar_url() {
  local resto=$1 saida='' byte
  while [[ $resto == *%* ]]; do
    saida+=${resto%%\%*}
    resto=${resto#*%}
    if [[ $resto =~ ^[0-9A-Fa-f]{2} ]]; then
      # shellcheck disable=SC2059 # o formato é só o escape \xHH (dois dígitos hexadecimais conferidos acima).
      printf -v byte "\\x${resto:0:2}"
      saida+=$byte
      resto=${resto:2}
    else
      saida+=%
    fi
  done
  printf '%s' "$saida$resto"
}

# Lê o DATABASE_URL (postgres://usuario:senha@host:porta/banco?sslmode=...) e grava a senha no PGPASSFILE; as
# conexões usam só host, porta e usuário (a senha nunca aparece na linha de comando).
preparar_banco() {
  local re='^postgres(ql)?://([^:@/]+)(:([^@]*))?@([^:/?]+)(:([0-9]+))?(/[^?]*)?(\?(.*))?$'
  [[ $DATABASE_URL =~ $re ]] || erro "DATABASE_URL fora do formato postgres://usuario:senha@host:porta/banco."
  PG_USUARIO=$(decodificar_url "${BASH_REMATCH[2]}")
  local senha
  senha=$(decodificar_url "${BASH_REMATCH[4]}")
  PG_HOST=${BASH_REMATCH[5]}
  PG_PORTA=${BASH_REMATCH[7]:-5432}
  PG_SSLMODE=$(printf '%s' "${BASH_REMATCH[10]}" | tr '&' '\n' | sed -n 's/^sslmode=//p' | tail -n 1)
  local esc=${senha//\\/\\\\}
  esc=${esc//:/\\:}
  printf '%s:%s:*:%s:%s\n' "$PG_HOST" "$PG_PORTA" "${PG_USUARIO//:/\\:}" "$esc" >"$PGPASSFILE"
}

conexao() { # banco
  # shellcheck disable=SC2016 # o `'$PG_SSLMODE'` está dentro de "${...:+...}" entre aspas duplas: expande.
  printf "host='%s' port='%s' user='%s' dbname='%s' application_name='genesis_backup'%s" \
    "$PG_HOST" "$PG_PORTA" "$PG_USUARIO" "$1" "${PG_SSLMODE:+ sslmode='$PG_SSLMODE'}"
}

# sql BANCO CONSULTA [-v nome=valor...]: pela entrada padrão (o `-c` do psql não interpola as variáveis `:'nome'`).
sql() {
  local banco=$1 consulta=$2
  shift 2
  psql --no-psqlrc -X -v ON_ERROR_STOP=1 -Atq -d "$(conexao "$banco")" "$@" <<<"$consulta"
}

# Bancos do Genesis no servidor: o controle primeiro, depois as empresas.
listar_bancos() {
  echo genesis_control
  sql postgres "select datname from pg_database where datname ~ '^genesis_emp_[0-9]+$' and not datistemplate order by length(datname), datname"
}

# --- Bucket (S3 do GCS, assinatura SigV4 do curl) ------------------------------------------------------------------

# gravar_credencial ACESSO SECRETA ARQUIVO: o `user` do curl (chave:segredo) num arquivo 600 lido pelo `-K`.
gravar_credencial() {
  local u=$1:$2
  u=${u//\\/\\\\}
  printf 'user = "%s"\n' "${u//\"/\\\"}" >"$3"
}

# url_do_bucket ENDPOINT BUCKET CAMINHO: a base das URLs. O padrão da API (`ARMAZENAMENTO_CAMINHO`) é o estilo caminho
# (endpoint/bucket/chave).
url_do_bucket() {
  local endpoint=${1%/}
  case "${3:-true}" in
    1 | true | sim | yes) printf '%s/%s' "$endpoint" "$2" ;;
    *) printf '%s://%s.%s' "${endpoint%%://*}" "$2" "${endpoint#*://}" ;;
  esac
}

# O endpoint é o do Google Cloud Storage (XML API)?
e_google() {
  case "$1" in
    *://storage.googleapis.com | *://*.storage.googleapis.com) return 0 ;;
    *) return 1 ;;
  esac
}

# A chave raiz do RustFS (BV-B8): com RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY (o genesis-armazenamento.env, só no
# container do backup), elas passam a ser as ARMAZENAMENTO_CHAVE_* deste processo, e as do genesis-servicos.env (a
# chave da API) ficam em API_CHAVE_ACESSO e API_CHAVE_SECRETA, só para o garantir-bucket criar o usuário da API.
usar_chave_raiz() {
  API_CHAVE_ACESSO=${ARMAZENAMENTO_CHAVE_ACESSO:-}
  API_CHAVE_SECRETA=${ARMAZENAMENTO_CHAVE_SECRETA:-}
  CHAVE_RAIZ=''
  if [ -n "${RUSTFS_ACCESS_KEY:-}" ] && [ -n "${RUSTFS_SECRET_KEY:-}" ]; then
    ARMAZENAMENTO_CHAVE_ACESSO=$RUSTFS_ACCESS_KEY
    ARMAZENAMENTO_CHAVE_SECRETA=$RUSTFS_SECRET_KEY
    CHAVE_RAIZ=1
  fi
}

preparar_bucket() {
  gravar_credencial "$ARMAZENAMENTO_CHAVE_ACESSO" "$ARMAZENAMENTO_CHAVE_SECRETA" "$CURL_CFG"
  ENDPOINT=${ARMAZENAMENTO_ENDPOINT%/}
  REGIAO=${ARMAZENAMENTO_REGIAO:-auto}
  BASE=$(url_do_bucket "$ENDPOINT" "$ARMAZENAMENTO_BUCKET" "${ARMAZENAMENTO_CAMINHO:-true}")
  # Apagar UMA versão: o XML do GCS documenta `generation` (o número da versão, que é o `VersionId` da listagem);
  # o S3 (o teste local) usa `versionId`.
  if e_google "$ENDPOINT"; then PARAMETRO_VERSAO=generation; else PARAMETRO_VERSAO=versionId; fi
}

# O bucket de onde o copiar-bucket lê (ORIGEM_*), com os mesmos padrões das ARMAZENAMENTO_*.
preparar_origem() {
  local v
  for v in ORIGEM_ENDPOINT ORIGEM_BUCKET ORIGEM_CHAVE_ACESSO ORIGEM_CHAVE_SECRETA; do
    [ -n "${!v:-}" ] || erro "falta a variável $v (o bucket de origem do copiar-bucket)."
  done
  gravar_credencial "$ORIGEM_CHAVE_ACESSO" "$ORIGEM_CHAVE_SECRETA" "$CURL_CFG_ORIGEM"
  ORIGEM_URL=${ORIGEM_ENDPOINT%/}
  ORIGEM_REGIAO_USADA=${ORIGEM_REGIAO:-auto}
  ORIGEM_BASE=$(url_do_bucket "$ORIGEM_URL" "$ORIGEM_BUCKET" "${ORIGEM_CAMINHO:-true}")
  [ "$ORIGEM_BASE" != "$BASE" ] || erro "a origem e o destino do copiar-bucket são o mesmo bucket ($BASE)."
}

# na_origem COMANDO...: roda o comando (s3, listar_objetos...) apontado para o bucket de origem (o escopo dinâmico do
# bash: as funções chamadas daqui veem estes `local`).
na_origem() {
  local BASE=$ORIGEM_BASE REGIAO=$ORIGEM_REGIAO_USADA CURL_CFG=$CURL_CFG_ORIGEM ENDPOINT=$ORIGEM_URL
  "$@"
}

uri() { jq -rn --arg v "$1" '$v|@uri'; }

# A chave de um objeto no caminho da URL: cada trecho entre barras codificado (espaço, acento, `+`, `&`...), as barras
# como estão. Com a barra codificada (%2F) a assinatura SigV4 do curl não confere com a do servidor (403
# SignatureDoesNotMatch no RustFS, ensaiado em 23/12/2026).
uri_chave() { jq -rn --arg v "$1" '$v | split("/") | map(@uri) | join("/")'; }

# s3 MÉTODO CHAVE [CONSULTA] [argumentos do curl...]: corpo da resposta na saída; falha (código ≠ 0) em HTTP ≥ 400.
s3() {
  local metodo=$1 chave=$2 consulta=${3:-}
  shift 3 || shift $#
  local url=$BASE
  [ -n "$chave" ] && url="$url/$chave"
  [ -n "$consulta" ] && url="$url?$consulta"
  curl -sS --fail-with-body --retry 3 --retry-delay 5 --connect-timeout 20 --max-time 3600 -K "$CURL_CFG" \
    --aws-sigv4 "aws:amz:$REGIAO:s3" -X "$metodo" "$@" "$url"
}

enviar() { # arquivo chave tipo [sha256]
  local cabecalhos=(-H "Content-Type: $3")
  [ -n "${4:-}" ] && cabecalhos+=(-H "x-amz-meta-sha256: $4")
  s3 PUT "$2" '' -T "$1" "${cabecalhos[@]}" -o /dev/null
}

baixar() { s3 GET "$1" '' -o "$2"; }

# motivo_falha CÓDIGO CORPO ERRO_CURL: o motivo curto de uma resposta com falha em $MOTIVO_BUCKET ("HTTP 403
# AccessDenied: ..." pelo XML do corpo, ou "sem resposta de <endpoint>: ..." pela mensagem do curl). Nunca a chave.
motivo_falha() {
  local codigo=$1 arquivo=$2 erro=$3 corpo=''
  [ -f "$arquivo" ] && corpo=$(tr '\n' ' ' <"$arquivo" | sed -n 's|.*<Code>\([^<]*\)</Code>.*<Message>\([^<]*\)</Message>.*|\1: \2|p')
  [ -n "$corpo" ] || [ ! -f "$arquivo" ] || corpo=$(tr '\n' ' ' <"$arquivo" | sed -n 's|.*<Code>\([^<]*\)</Code>.*|\1|p')
  case "$codigo" in
    '' | 000) MOTIVO_BUCKET="sem resposta de $ENDPOINT: $({ grep '^curl: (' "$erro" 2>/dev/null || true; } | tail -n 1 | sed 's/^curl: ([0-9]*) //' | cut -c1-200)" ;;
    *) MOTIVO_BUCKET="HTTP $codigo${corpo:+ $corpo}" ;;
  esac
  MOTIVO_BUCKET=$(printf '%s' "$MOTIVO_BUCKET" | cut -c1-300)
}

# baixar_objeto CHAVE ARQUIVO: 0 = baixou; 2 = o objeto não existe (NoSuchKey); 1 = bucket indisponível (chave HMAC
# sem permissão, rede, 5xx...), com o motivo curto em $MOTIVO_BUCKET. Nunca confunde "não existe" com "não consegui
# ler" (o `estado` e o último sucesso guardado dependem disso).
baixar_objeto() {
  local chave=$1 arquivo=$2 codigo erro=$TMP_BACKUP/genesis-backup.erro-curl
  MOTIVO_BUCKET=''
  if codigo=$(s3 GET "$chave" '' -o "$arquivo" -w '%{http_code}' 2>"$erro"); then
    rm -f "$erro"
    return 0
  fi
  if [ -f "$arquivo" ] && grep -q '<Code>NoSuchKey</Code>' "$arquivo"; then
    rm -f "$arquivo" "$erro"
    return 2
  fi
  motivo_falha "$codigo" "$arquivo" "$erro"
  rm -f "$arquivo" "$erro"
  return 1
}

# Chaves (ou prefixos comuns, com delimitador) sob um prefixo, com paginação (ListObjectsV2).
listar_chaves() { # prefixo [delimitador]
  local prefixo=$1 delimitador=${2:-} token='' resposta consulta
  while :; do
    consulta="list-type=2&prefix=$(uri "$prefixo")"
    [ -n "$delimitador" ] && consulta="delimiter=$(uri "$delimitador")&$consulta"
    [ -n "$token" ] && consulta="continuation-token=$(uri "$token")&$consulta"
    resposta=$(s3 GET '' "$consulta") || return 1
    if [ -n "$delimitador" ]; then
      grep -o '<CommonPrefixes><Prefix>[^<]*</Prefix>' <<<"$resposta" | sed 's/.*<Prefix>//; s/<\/Prefix>//' || true
    else
      grep -o '<Key>[^<]*</Key>' <<<"$resposta" | sed 's/<Key>//; s/<\/Key>//' || true
    fi
    grep -q '<IsTruncated>true</IsTruncated>' <<<"$resposta" || break
    token=$(grep -o '<NextContinuationToken>[^<]*</NextContinuationToken>' <<<"$resposta" | sed 's/<[^>]*>//g')
    [ -n "$token" ] || break
  done
}

# listar_objetos PREFIXO: os objetos atuais sob o prefixo, um por linha, "tamanho<TAB>chave" (a chave por último: o
# `read` deixa nela o resto da linha), com paginação (ListObjectsV2, continuation-token; o GCS aceita pela API XML
# com a chave HMAC). A chave vem do XML com as entidades desfeitas (&amp; &lt; &gt; &quot; &apos;). Falha (código 1)
# com o motivo curto em $MOTIVO_BUCKET.
listar_objetos() {
  local prefixo=$1 token='' consulta codigo resposta=$TRABALHO/listagem.xml erro=$TMP_BACKUP/genesis-backup.erro-curl
  local tamanho chave
  MOTIVO_BUCKET=''
  while :; do
    consulta="list-type=2&prefix=$(uri "$prefixo")"
    [ -n "$token" ] && consulta="continuation-token=$(uri "$token")&$consulta"
    if ! codigo=$(s3 GET '' "$consulta" -o "$resposta" -w '%{http_code}' 2>"$erro"); then
      motivo_falha "$codigo" "$resposta" "$erro"
      rm -f "$resposta" "$erro"
      return 1
    fi
    awk 'BEGIN { RS = "<" }
      /^Contents>/ { dentro = 1; chave = ""; tamanho = ""; next }
      dentro && /^Key>/ { chave = substr($0, 5) }
      dentro && /^Size>/ { tamanho = substr($0, 6); sub(/[ \t\r\n]+$/, "", tamanho) }
      dentro && /^\/Contents>/ { printf "%s\t%s\n", tamanho, chave; dentro = 0 }' "$resposta" |
      while IFS=$'\t' read -r tamanho chave; do
        chave=${chave//&lt;/<}
        chave=${chave//&gt;/>}
        chave=${chave//&quot;/\"}
        chave=${chave//&apos;/\'}
        # O `&` entre aspas: no bash 5.2+ (patsub_replacement) um `&` solto na troca vira o trecho encontrado.
        chave=${chave//&amp;/"&"}
        printf '%s\t%s\n' "$tamanho" "$chave"
      done
    grep -q '<IsTruncated>true</IsTruncated>' "$resposta" || break
    token=$(grep -o '<NextContinuationToken>[^<]*</NextContinuationToken>' "$resposta" | sed 's/<[^>]*>//g' || true)
    [ -n "$token" ] || {
      MOTIVO_BUCKET='a listagem veio truncada sem o NextContinuationToken'
      rm -f "$resposta" "$erro"
      return 1
    }
  done
  rm -f "$resposta" "$erro"
}

# Dias guardados (AAAA-MM-DD), do mais recente para o mais antigo.
listar_dias() {
  listar_chaves "$PREFIXO/" / | sed -n "s|^$PREFIXO/\([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\)/$|\1|p" | sort -r
}

# Todas as versões sob um prefixo (com paginação), uma por linha:
# chave<TAB>versão<TAB>atual (true/false)<TAB>tipo (Version/DeleteMarker). Dois formatos:
# - GCS: o formato próprio do XML do GCS (`versions` sem valor; cada versão em <Version> com <Generation> e <IsLatest>;
#   página seguinte por marker + generation-marker a partir de NextMarker/NextGenerationMarker). O cabeçalho
#   x-goog-interop-list-objects-format (que pediria o formato do S3) NÃO pode ir: o GCS recusa x-goog junto da
#   assinatura x-amz do curl (400 ExcessHeaderValues, "Requests cannot specify both x-amz and x-goog headers"; achado
#   em produção em 04/11/2026). A <Generation> é o mesmo número que o DELETE recebe em `generation=`.
# - S3 (o teste local com MinIO): ListObjectVersions (`versions=`, <VersionId>, key-marker + version-id-marker).
# Num bucket sem versionamento, só as versões atuais (VersionId "null" no S3).
listar_versoes() { # prefixo
  local prefixo=$1 marcador_chave='' marcador_versao='' resposta consulta
  while :; do
    if [ "$PARAMETRO_VERSAO" = generation ]; then
      consulta="versions&prefix=$(uri "$prefixo")"
      [ -z "$marcador_chave" ] || consulta="$consulta&marker=$(uri "$marcador_chave")"
      [ -z "$marcador_versao" ] || consulta="$consulta&generation-marker=$(uri "$marcador_versao")"
    else
      consulta="versions=&prefix=$(uri "$prefixo")"
      [ -z "$marcador_chave" ] || consulta="$consulta&key-marker=$(uri "$marcador_chave")"
      [ -z "$marcador_versao" ] || consulta="$consulta&version-id-marker=$(uri "$marcador_versao")"
    fi
    resposta=$(s3 GET '' "$consulta") || return 1
    awk 'BEGIN { RS = "<" }
      function valor(n) { v = substr($0, n); sub(/[ \t\r\n]+$/, "", v); return v }
      /^(Version|DeleteMarker)>/ { tipo = substr($0, 1, index($0, ">") - 1); chave = ""; versao = ""; atual = ""; next }
      tipo != "" && /^Key>/ { chave = valor(5) }
      tipo != "" && /^VersionId>/ { versao = valor(11) }
      tipo != "" && /^Generation>/ { versao = valor(12) }
      tipo != "" && /^IsLatest>/ { atual = valor(10) }
      tipo != "" && /^\/(Version|DeleteMarker)>/ { printf "%s\t%s\t%s\t%s\n", chave, versao, atual, tipo; tipo = "" }' \
      <<<"$resposta"
    grep -q '<IsTruncated>true</IsTruncated>' <<<"$resposta" || break
    if [ "$PARAMETRO_VERSAO" = generation ]; then
      marcador_chave=$(grep -o '<NextMarker>[^<]*</NextMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
      marcador_versao=$(grep -o '<NextGenerationMarker>[^<]*</NextGenerationMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
    else
      marcador_chave=$(grep -o '<NextKeyMarker>[^<]*</NextKeyMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
      marcador_versao=$(grep -o '<NextVersionIdMarker>[^<]*</NextVersionIdMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
    fi
    [ -n "$marcador_chave" ] || return 1
  done
}

apagar_versao() { # chave versão
  if [ -z "$2" ] || [ "$2" = null ]; then
    s3 DELETE "$1" '' -o /dev/null
  else
    s3 DELETE "$1" "$PARAMETRO_VERSAO=$(uri "$2")" -o /dev/null
  fi
}

# apagar_versoes PREFIXO todas|antigas: `todas` apaga cada versão de cada objeto (o dia sai do bucket de verdade, não
# vira versão antiga) e confere que não sobrou objeto atual; `antigas` só as versões não atuais (sobrescritas de
# `backup agora` no mesmo dia e do estado.json). Devolve 1 se algo não foi apagado (sem depender do `set -e`, que não
# vale dentro de função chamada com `||`).
apagar_versoes() {
  local prefixo=$1 modo=$2 versoes chave versao atual tipo falhas=0 sobra
  versoes=$(listar_versoes "$prefixo") || {
    log "FALHOU a listagem das versões de $prefixo"
    return 1
  }
  while IFS=$'\t' read -r chave versao atual tipo; do
    [ -n "$chave" ] || continue
    # Uma marca de exclusão atual (S3) esconde as versões antigas: só sai junto com o dia (`todas`).
    [ "$modo" = todas ] || { [ "$atual" = false ] && [ "$tipo" = Version ]; } || continue
    if ! apagar_versao "$chave" "$versao" 2>/dev/null; then
      log "FALHOU apagar $chave (versão $versao)"
      falhas=$((falhas + 1))
    fi
  done <<<"$versoes"
  if [ "$modo" = todas ]; then
    if ! sobra=$(listar_chaves "$prefixo"); then
      log "FALHOU a conferência de $prefixo depois de apagar"
      return 1
    fi
    [ -z "$sobra" ] || {
      log "FALHOU: $prefixo ainda tem $(grep -c . <<<"$sobra") objeto(s) depois de apagar"
      return 1
    }
  fi
  [ "$falhas" -eq 0 ]
}

# --- Backup -------------------------------------------------------------------------------------------------------

# Retenção: só depois de um backup sem falha; apaga os dias além dos $RETENCAO mais recentes E fora dos últimos
# $RETENCAO dias do calendário (as duas condições: falhas seguidas nunca reduzem o que sobra), com todas as versões, e
# depois as versões não atuais do que fica. Devolve 1 se alguma parte falhou (o dia que sobrou entra de novo amanhã).
aplicar_retencao() {
  local limite dias dia n=0 apagados=0 falhou=0
  limite=$(date -d "@$(($(date +%s) - (RETENCAO - 1) * 86400))" +%F)
  dias=$(listar_dias) || {
    log "FALHOU a retenção: a lista de dias do bucket não veio"
    return 1
  }
  for dia in $dias; do
    n=$((n + 1))
    [ "$n" -gt "$RETENCAO" ] || continue
    [[ $dia < $limite ]] || continue
    if apagar_versoes "$PREFIXO/$dia/" todas; then
      apagados=$((apagados + 1))
      log "retenção: dia $dia apagado do bucket (todas as versões)"
    else
      falhou=1
      log "FALHOU a retenção do dia $dia (continua no bucket; a próxima retenção tenta de novo)"
    fi
  done
  if ! apagar_versoes "$PREFIXO/" antigas; then
    falhou=1
    log "FALHOU apagar as versões antigas de $PREFIXO/"
  fi
  log "retenção: $((n - apagados)) dia(s) guardado(s) (mantém $RETENCAO; apagados agora: $apagados)"
  return "$falhou"
}

# Último sucesso a guardar no estado.json quando este backup falhar: o do estado.json anterior; se o bucket não deixou
# ler o estado (e não por ele não existir), o do manifesto ok mais recente, para não gravar "nenhum" por um erro de
# leitura passageiro.
ultimo_sucesso_anterior() {
  local arquivo=$TRABALHO/estado-anterior.json r=0 d
  baixar_objeto "$PREFIXO/estado.json" "$arquivo" || r=$?
  if [ "$r" = 0 ]; then
    jq -c '.ultimo_sucesso // null' "$arquivo" 2>/dev/null || echo null
    rm -f "$arquivo"
    return 0
  fi
  if [ "$r" = 2 ]; then
    echo null
    return 0
  fi
  log "ATENÇÃO: o estado.json anterior não pôde ser lido ($MOTIVO_BUCKET); último sucesso pelos manifestos" >&2
  for d in $(listar_dias 2>/dev/null || true); do
    if baixar_objeto "$PREFIXO/$d/manifesto.json" "$arquivo" &&
      jq -e '.status == "ok"' "$arquivo" >/dev/null 2>&1; then
      jq -c '{dia, fim, tamanho_bytes}' "$arquivo"
      rm -f "$arquivo"
      return 0
    fi
    rm -f "$arquivo"
  done
  echo null
}

executar_backup() {
  exec 8>"$TRAVA"
  flock -n 8 || erro "outro backup (ou restauração) em andamento neste container."
  local inicio dia prefixo bancos banco arquivo tamanho sha total=0 itens='[]' falhas='[]' msg
  inicio=$(agora_utc)
  dia=$(date +%F)
  prefixo="$PREFIXO/$dia"
  batimento
  log "backup do dia $dia iniciado ($(pg_dump --version))"
  mkdir -p "$TRABALHO"
  rm -f "$TRABALHO"/*.dump "$TRABALHO"/*.erro
  if ! bancos=$(listar_bancos 2>"$TRABALHO/listar.erro"); then
    falhas=$(jq -c --arg e "$(tail -n 3 "$TRABALHO/listar.erro" | tr '\n' ' ' | cut -c1-300)" \
      '. + [{banco: "(lista de bancos)", erro: $e}]' <<<"$falhas")
    bancos=''
  fi
  rm -f "$TRABALHO/listar.erro"
  for banco in $bancos; do
    batimento
    arquivo=$TRABALHO/$banco.dump
    if ! pg_dump --format=custom --compress=6 --no-password -d "$(conexao "$banco")" -f "$arquivo" \
      2>"$TRABALHO/$banco.erro"; then
      msg=$(tail -n 3 "$TRABALHO/$banco.erro" | tr '\n' ' ' | cut -c1-300)
      log "FALHOU $banco: pg_dump: $msg"
      falhas=$(jq -c --arg b "$banco" --arg e "pg_dump: $msg" '. + [{banco: $b, erro: $e}]' <<<"$falhas")
      rm -f "$arquivo" "$TRABALHO/$banco.erro"
      continue
    fi
    rm -f "$TRABALHO/$banco.erro"
    tamanho=$(stat -c %s "$arquivo")
    sha=$(sha256sum "$arquivo" | cut -d' ' -f1)
    batimento
    if ! msg=$(enviar "$arquivo" "$prefixo/$banco.dump" application/octet-stream "$sha" 2>&1); then
      msg=$(printf '%s' "$msg" | tr '\n' ' ' | cut -c1-300)
      log "FALHOU $banco: envio ao bucket: $msg"
      falhas=$(jq -c --arg b "$banco" --arg e "envio: $msg" '. + [{banco: $b, erro: $e}]' <<<"$falhas")
      rm -f "$arquivo"
      continue
    fi
    rm -f "$arquivo"
    total=$((total + tamanho))
    itens=$(jq -c --arg b "$banco" --argjson t "$tamanho" --arg s "$sha" \
      '. + [{banco: $b, arquivo: ($b + ".dump"), tamanho_bytes: $t, sha256: $s}]' <<<"$itens")
    log "ok $banco: $tamanho bytes, sha256 $sha"
  done
  [ "$(jq length <<<"$itens")" -gt 0 ] || [ "$(jq length <<<"$falhas")" -gt 0 ] ||
    falhas='[{"banco":"(nenhum)","erro":"nenhum banco encontrado"}]'
  local fim manifesto=$TRABALHO/manifesto.json estado=$TRABALHO/estado.json status anterior=null
  fim=$(agora_utc)
  status=ok
  [ "$(jq length <<<"$falhas")" -eq 0 ] || status=falhou
  jq -n --argjson formato "$FORMATO_MANIFESTO" --arg dia "$dia" --arg inicio "$inicio" --arg fim "$fim" \
    --arg status "$status" --arg pg "$(pg_dump --version)" --arg versao "${GENESIS_VERSAO:-desconhecida}" \
    --argjson bancos "$itens" --argjson falhas "$falhas" --argjson total "$total" \
    '{formato: $formato, dia: $dia, inicio: $inicio, fim: $fim, status: $status, pg_dump: $pg,
      versao_genesis: $versao, tamanho_bytes: $total, bancos: $bancos, falhas: $falhas}' >"$manifesto"
  # O manifesto vai ANTES do estado.json (quando algum arquivo foi: sem ele, o dia não aparece como restaurável), e o
  # estado sai com o status final: um manifesto que não subiu é falha do dia, não "ok" no painel.
  if [ "$(jq length <<<"$itens")" -gt 0 ]; then
    if ! msg=$(enviar "$manifesto" "$prefixo/manifesto.json" application/json 2>&1); then
      msg=$(printf '%s' "$msg" | tr '\n' ' ' | cut -c1-300)
      log "FALHOU o envio do manifesto do dia $dia: $msg"
      falhas=$(jq -c --arg e "envio do manifesto: $msg" '. + [{banco: "(manifesto)", erro: $e}]' <<<"$falhas")
      status=falhou
    fi
  fi
  [ "$status" = ok ] || anterior=$(ultimo_sucesso_anterior)
  jq -n --argjson formato "$FORMATO_MANIFESTO" --arg dia "$dia" --arg inicio "$inicio" --arg fim "$fim" \
    --arg status "$status" --argjson total "$total" --argjson n "$(jq length <<<"$itens")" \
    --argjson falhas "$falhas" --argjson anterior "$anterior" \
    '{formato: $formato, status: $status, dia: $dia, inicio: $inicio, fim: $fim, tamanho_bytes: $total,
      bancos: $n, falhas: ($falhas | length),
      erro: (if ($falhas | length) > 0 then ($falhas | map(.banco + ": " + .erro) | join("; ") | .[0:500]) else null end),
      ultimo_sucesso: (if $status == "ok" then {dia: $dia, fim: $fim, tamanho_bytes: $total} else $anterior end)}' >"$estado"
  enviar "$estado" "$PREFIXO/estado.json" application/json || log "FALHOU o envio do estado.json"
  rm -f "$manifesto" "$estado"
  if [ "$status" = ok ]; then
    aplicar_retencao || log "ATENÇÃO: a retenção falhou (o backup do dia está completo)"
    log "backup do dia $dia concluído: $(jq length <<<"$itens") banco(s), $total bytes"
    return 0
  fi
  log "backup do dia $dia FALHOU: $(jq -r 'map(.banco + ": " + .erro) | join("; ")' <<<"$falhas")"
  return 1
}

agendar() {
  log "agendado todo dia às $HORARIO ($TZ); retenção de $RETENCAO dias; bucket $ARMAZENAMENTO_BUCKET/$PREFIXO/"
  trap 'log "encerrado"; exit 0' TERM INT
  batimento
  local alvo restante
  while :; do
    alvo=$(date -d "$(date +%F) $HORARIO" +%s)
    [ "$alvo" -gt "$(date +%s)" ] || alvo=$((alvo + 86400))
    log "próximo backup: $(date -d "@$alvo" '+%Y-%m-%d %H:%M %Z')"
    while restante=$((alvo - $(date +%s))) && [ "$restante" -gt 0 ]; do
      batimento
      sleep "$((restante < 60 ? restante : 60))" &
      wait $! || true
    done
    # Outro processo (o mesmo `genesis-backup agora` do manual): a trava (fd 8) é solta no fim, e o `set -e` vale
    # dentro do backup (numa função ou subshell chamada com `||` ou `if`, o bash desliga o `set -e` no corpo todo).
    "$0" agora || log "o backup das $HORARIO terminou com falha (código $?; detalhe nas linhas acima)"
  done
}

# --- Bucket: criar e copiar (banco-na-vps BV-B1) -------------------------------------------------------------------

# Regras de ciclo de vida do bucket fora do Google (o RustFS da VPS), as do bucket do Google (README › Backup) menos a
# que vence os dumps atuais com 30 dias: na VPS o bucket é a única cópia até a cópia fora dela (BV-Q2), e a retenção
# do próprio backup já apaga os dias vencidos. Versões antigas: 90 dias no bucket, 1 dia em backups/; envio em partes
# abandonado: 1 dia (a exportação em tarefa envia em partes, README da API › decisão 177).
ciclo_de_vida() {
  printf '%s' '<LifecycleConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' \
    '<Rule><ID>versoes-antigas-90-dias</ID><Filter><Prefix></Prefix></Filter><Status>Enabled</Status>' \
    '<NoncurrentVersionExpiration><NoncurrentDays>90</NoncurrentDays></NoncurrentVersionExpiration>' \
    '<AbortIncompleteMultipartUpload><DaysAfterInitiation>1</DaysAfterInitiation></AbortIncompleteMultipartUpload></Rule>' \
    "<Rule><ID>backups-versoes-antigas-1-dia</ID><Filter><Prefix>$PREFIXO/</Prefix></Filter><Status>Enabled</Status>" \
    '<NoncurrentVersionExpiration><NoncurrentDays>1</NoncurrentDays></NoncurrentVersionExpiration></Rule>' \
    '</LifecycleConfiguration>'
}

# configurar_bucket CONSULTA ARQUIVO_CORPO [cabeçalhos do curl...]: PUT de configuração no bucket (`?versioning`,
# `?lifecycle`, ou a criação com CONSULTA vazia). O corpo vai por --data-binary (com -T o curl acrescenta o nome do
# arquivo a uma URL sem caminho, a do estilo virtual). Falha com o motivo em $MOTIVO_BUCKET.
configurar_bucket() {
  local consulta=$1 corpo=$2 codigo resposta=$TRABALHO/bucket-resposta.xml erro=$TMP_BACKUP/genesis-backup.erro-curl
  shift 2
  MOTIVO_BUCKET=''
  if codigo=$(s3 PUT '' "$consulta" --data-binary "@$corpo" -H 'Content-Type: application/xml' "$@" \
    -o "$resposta" -w '%{http_code}' 2>"$erro"); then
    rm -f "$resposta" "$erro"
    return 0
  fi
  motivo_falha "$codigo" "$resposta" "$erro"
  rm -f "$resposta" "$erro"
  return 1
}

# garantir-bucket: HEAD no bucket; 404 → cria (PUT). Fora do Google, liga o versionamento e aplica as regras de ciclo
# de vida (idempotentes: rodam a cada chamada). No Google, o bucket e as regras são do console (README › Backup).
# Um código diferente de 200/404 no HEAD (403 = a chave sem acesso) é erro com o código, nunca com a chave.
garantir_bucket() {
  local codigo erro=$TMP_BACKUP/genesis-backup.erro-curl corpo=$TRABALHO/bucket-corpo.xml md5
  mkdir -p "$TRABALHO"
  codigo=$(s3 HEAD '' '' -I -o /dev/null -w '%{http_code}' 2>"$erro") || true
  case "$codigo" in
    200) log "bucket $ARMAZENAMENTO_BUCKET já existe ($ENDPOINT)" ;;
    404)
      # Fora da us-east-1 (e do `auto` do Google e do RustFS), o S3 pede a região no corpo da criação.
      case "$REGIAO" in
        auto | us-east-1 | '') : >"$corpo" ;;
        *) printf '<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>%s</LocationConstraint></CreateBucketConfiguration>' "$REGIAO" >"$corpo" ;;
      esac
      configurar_bucket '' "$corpo" || {
        rm -f "$corpo" "$erro"
        erro "não deu para criar o bucket $ARMAZENAMENTO_BUCKET ($MOTIVO_BUCKET)."
      }
      log "bucket $ARMAZENAMENTO_BUCKET criado ($ENDPOINT)"
      ;;
    *)
      motivo_falha "$codigo" /dev/null "$erro"
      rm -f "$erro"
      erro "o bucket $ARMAZENAMENTO_BUCKET não respondeu como esperado ($MOTIVO_BUCKET; 403 = a chave não tem acesso a ele)."
      ;;
  esac
  rm -f "$erro"
  if e_google "$ENDPOINT"; then
    rm -f "$corpo"
    return 0
  fi
  printf '%s' '<VersioningConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Status>Enabled</Status></VersioningConfiguration>' >"$corpo"
  configurar_bucket versioning "$corpo" || {
    rm -f "$corpo"
    erro "o versionamento do bucket $ARMAZENAMENTO_BUCKET não foi ligado ($MOTIVO_BUCKET)."
  }
  log "versionamento ligado no bucket $ARMAZENAMENTO_BUCKET"
  ciclo_de_vida >"$corpo"
  # O S3 exige o Content-MD5 (base64 do MD5 binário) no PUT ?lifecycle.
  md5=$(md5sum "$corpo" | cut -c1-32 | sed 's/../\\x&/g')
  # shellcheck disable=SC2059 # o formato é só a sequência de escapes \xHH do md5sum (hexadecimal conferido).
  md5=$(printf "$md5" | base64)
  if configurar_bucket lifecycle "$corpo" -H "Content-MD5: $md5"; then
    log "regras de ciclo de vida aplicadas (versões antigas: 90 dias; em $PREFIXO/: 1 dia; envio em partes abandonado: 1 dia)"
  else
    log "ATENÇÃO: as regras de ciclo de vida não foram aceitas ($MOTIVO_BUCKET): as versões antigas fora de $PREFIXO/ ficam no disco até alguém apagar"
  fi
  rm -f "$corpo"
  garantir_usuario_api
}

# --- O usuário da API no RustFS (banco-na-vps BV-B8) ---------------------------------------------------------------

# A política genesis-api: a API lê, grava e apaga (e aborta o envio em partes) só os objetos dela (emp/...) e lê só o
# backups/estado.json (o /api/saude/detalhada mostra o último backup); nada de listar o bucket. As negações explícitas
# valem mesmo que alguém alargue as permissões depois: nada de gravar, apagar ou reter em backups/, nem apagar versões
# ou mexer no versionamento, no ciclo de vida, na política, no object lock e na replicação do bucket. Os nomes das
# ações são os que o RustFS 1.0.4 aceita (o s3:PutBucketLifecycle do MinIO; o PutLifecycleConfiguration ele recusa).
politica_api() {
  jq -cn --arg b "$ARMAZENAMENTO_BUCKET" --arg api "$PREFIXO_API" --arg p "$PREFIXO" '{
    Version: "2012-10-17",
    Statement: [
      {Sid: "ArquivosDaApi", Effect: "Allow",
       Action: ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
       Resource: ["arn:aws:s3:::\($b)/\($api)/*"]},
      {Sid: "EstadoDoBackup", Effect: "Allow", Action: ["s3:GetObject"],
       Resource: ["arn:aws:s3:::\($b)/\($p)/estado.json"]},
      {Sid: "NadaNosBackups", Effect: "Deny",
       Action: ["s3:PutObject", "s3:DeleteObject", "s3:DeleteObjectVersion", "s3:AbortMultipartUpload",
                "s3:PutObjectRetention", "s3:PutObjectLegalHold", "s3:BypassGovernanceRetention"],
       Resource: ["arn:aws:s3:::\($b)/\($p)/*"]},
      {Sid: "NadaNoBucket", Effect: "Deny",
       Action: ["s3:DeleteObjectVersion", "s3:PutBucketVersioning", "s3:PutBucketLifecycle", "s3:PutBucketPolicy",
                "s3:DeleteBucketPolicy", "s3:PutBucketObjectLockConfiguration", "s3:PutReplicationConfiguration",
                "s3:DeleteBucket"],
       Resource: ["arn:aws:s3:::\($b)", "arn:aws:s3:::\($b)/*"]}
    ]}'
}

# admin MÉTODO OPERAÇÃO_E_CONSULTA [argumentos do curl...]: a API de administração do RustFS (/rustfs/admin/v3/...,
# assinada com a chave raiz como um pedido S3; nesse caminho o corpo vai em JSON puro, sem a cifra do /minio/admin).
# Código HTTP na saída; falha (≠ 0) em HTTP ≥ 400 ou sem resposta, com o motivo curto em $MOTIVO_BUCKET (nunca a chave).
admin() {
  local metodo=$1 operacao=$2 codigo resposta=$TRABALHO/admin-resposta.xml erro=$TMP_BACKUP/genesis-backup.erro-curl
  shift 2
  MOTIVO_BUCKET=''
  if codigo=$(curl -sS --fail-with-body --retry 3 --retry-delay 5 --connect-timeout 20 --max-time 120 -K "$CURL_CFG" \
    --aws-sigv4 "aws:amz:$REGIAO:s3" -X "$metodo" "$@" -o "$resposta" -w '%{http_code}' \
    "$ENDPOINT/rustfs/admin/v3/$operacao" 2>"$erro"); then
    rm -f "$resposta" "$erro"
    return 0
  fi
  motivo_falha "$codigo" "$resposta" "$erro"
  rm -f "$resposta" "$erro"
  return 1
}

# codigo_como_api MÉTODO CHAVE [CONSULTA]: o código HTTP de um pedido ao bucket assinado com a chave da API (sem corpo).
codigo_como_api() {
  local CURL_CFG=$CURL_CFG_API codigo cabeca=()
  [ "$1" != HEAD ] || cabeca=(-I)
  codigo=$(s3 "$1" "$2" "${3:-}" "${cabeca[@]}" -o /dev/null -w '%{http_code}' 2>/dev/null) || true
  printf '%s' "${codigo:-000}"
}

# garantir_usuario_api: no RustFS da VPS (com a chave raiz), a política genesis-api, o usuário da API (o nome e o
# segredo das ARMAZENAMENTO_CHAVE_* do genesis-servicos.env; criado, ou com o segredo acertado, a cada chamada) e o
# vínculo dos dois; depois confere com a chave da API que a política vale (ler um objeto dela: 404, não 403; ler
# backups/ e o versionamento: 403). O segredo vai num arquivo 600 do tmpfs, nunca na linha de comando nem no log.
garantir_usuario_api() {
  local corpo=$TMP_BACKUP/genesis-backup.usuario-api.json acesso_uri codigo
  if [ -z "${CHAVE_RAIZ:-}" ]; then
    log "ATENÇÃO: sem a chave raiz do RustFS (RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY, do genesis-armazenamento.env), o usuário da API não foi conferido"
    return 0
  fi
  [ -n "$API_CHAVE_ACESSO" ] && [ -n "$API_CHAVE_SECRETA" ] ||
    erro "faltam as ARMAZENAMENTO_CHAVE_* (a chave da API) no genesis-servicos.env."
  [ "$API_CHAVE_ACESSO" != "$RUSTFS_ACCESS_KEY" ] && [ "$API_CHAVE_SECRETA" != "$RUSTFS_SECRET_KEY" ] ||
    erro "as ARMAZENAMENTO_CHAVE_* do genesis-servicos.env ainda são a chave raiz do RustFS (a do genesis-armazenamento.env): a API não pode tê-la. Rode o instalar.sh desta versão (ele dá à API uma chave própria, sem mexer no DATABASE_URL) e implante de novo."
  [[ $API_CHAVE_ACESSO =~ ^[A-Za-z0-9._-]{3,64}$ ]] ||
    erro "ARMAZENAMENTO_CHAVE_ACESSO do genesis-servicos.env fora do formato (3 a 64 letras, dígitos, ponto, hífen ou _)."
  [ "${#API_CHAVE_SECRETA}" -ge 8 ] || erro "ARMAZENAMENTO_CHAVE_SECRETA do genesis-servicos.env curta demais (o RustFS pede 8 ou mais)."
  [[ $ARMAZENAMENTO_BUCKET =~ ^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$ ]] ||
    erro "ARMAZENAMENTO_BUCKET fora do formato de nome de bucket: '$ARMAZENAMENTO_BUCKET'."
  mkdir -p "$TRABALHO"
  politica_api >"$corpo"
  admin PUT "add-canned-policy?name=$POLITICA_API" --data-binary "@$corpo" -H 'Content-Type: application/json' || {
    rm -f "$corpo"
    erro "o RustFS não aceitou a política $POLITICA_API ($MOTIVO_BUCKET)."
  }
  jq -cn --arg s "$API_CHAVE_SECRETA" '{secretKey: $s, status: "enabled"}' >"$corpo"
  acesso_uri=$(uri "$API_CHAVE_ACESSO")
  admin PUT "add-user?accessKey=$acesso_uri" --data-binary "@$corpo" -H 'Content-Type: application/json' || {
    rm -f "$corpo"
    erro "o RustFS não aceitou o usuário da API $API_CHAVE_ACESSO ($MOTIVO_BUCKET)."
  }
  rm -f "$corpo"
  admin PUT "set-user-or-group-policy?policyName=$POLITICA_API&userOrGroup=$acesso_uri&isGroup=false" ||
    erro "o RustFS não vinculou a política $POLITICA_API ao usuário $API_CHAVE_ACESSO ($MOTIVO_BUCKET)."
  # A conferência, com a chave da API: um objeto dela que não existe é 404 (a política deixa ler; 403 seria a chave
  # ou a política erradas); um objeto de backups/ (fora o estado.json) e o versionamento do bucket são 403.
  # A configuração do curl com a chave da API sai do tmpfs antes de qualquer erro.
  gravar_credencial "$API_CHAVE_ACESSO" "$API_CHAVE_SECRETA" "$CURL_CFG_API"
  codigo="$(codigo_como_api HEAD "$PREFIXO_API/.genesis-conferencia-da-politica") $(codigo_como_api HEAD "$PREFIXO/.genesis-conferencia-da-politica") $(codigo_como_api GET '' versioning)"
  rm -f "$CURL_CFG_API"
  [ "${codigo%% *}" = 404 ] ||
    erro "a chave da API não lê os arquivos dela no RustFS (HEAD em $PREFIXO_API/: HTTP ${codigo%% *}, esperado 404): confira as ARMAZENAMENTO_CHAVE_* do genesis-servicos.env."
  codigo=${codigo#* }
  [ "${codigo%% *}" = 403 ] ||
    erro "a política $POLITICA_API não está valendo: a chave da API chega a backups/ (HEAD: HTTP ${codigo%% *}, esperado 403)."
  [ "${codigo#* }" = 403 ] ||
    erro "a política $POLITICA_API não está valendo: a chave da API lê a configuração do bucket (GET ?versioning: HTTP ${codigo#* }, esperado 403)."
  log "usuário da API ($API_CHAVE_ACESSO) com a política $POLITICA_API: lê, grava e apaga só em $PREFIXO_API/, lê só o $PREFIXO/estado.json; sem acesso aos dumps, às versões e às configurações do bucket (a chave raiz fica só no backup)"
}

# copiar_objeto CHAVE TAMANHO: baixa da origem para /trabalho/copia.tmp (conferindo o tamanho da listagem) e envia
# ao destino com o mesmo Content-Type (e o sha256 dos metadados, quando a origem tem). Falha com o motivo em
# $MOTIVO_BUCKET.
copiar_objeto() {
  local chave=$1 tamanho=$2 caminho codigo tipo sha erro=$TMP_BACKUP/genesis-backup.erro-curl
  local tmp=$TRABALHO/copia.tmp resposta=$TRABALHO/copia.cabecalhos
  local -a extras
  local re_tipo='^[[:alnum:]][[:alnum:]!#$&^_.+-]*/[[:alnum:]][[:alnum:]!#$&^_.+-]*([[:space:]]*;[[:print:]]*)?$'
  MOTIVO_BUCKET=''
  caminho=$(uri_chave "$chave")
  rm -f "$tmp" "$resposta"
  if ! codigo=$(na_origem s3 GET "$caminho" '' -o "$tmp" -D "$resposta" -w '%{http_code}' 2>"$erro"); then
    na_origem motivo_falha "$codigo" "$tmp" "$erro"
    MOTIVO_BUCKET="origem: $MOTIVO_BUCKET"
    rm -f "$tmp" "$resposta" "$erro"
    return 1
  fi
  if [ "$(stat -c %s "$tmp")" != "$tamanho" ]; then
    MOTIVO_BUCKET="baixou $(stat -c %s "$tmp") bytes, a listagem dizia $tamanho"
    rm -f "$tmp" "$resposta" "$erro"
    return 1
  fi
  # Do último bloco de cabeçalhos (um redirecionamento deixaria dois), sem o \r do HTTP.
  tipo=$(tr -d '\r' <"$resposta" | sed -n 's/^[Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Tt][Yy][Pp][Ee]: *//p' | tail -n 1)
  [[ $tipo =~ $re_tipo ]] || tipo=application/octet-stream
  sha=$(tr -d '\r' <"$resposta" | sed -n -e 's/^[Xx]-[Aa][Mm][Zz]-[Mm][Ee][Tt][Aa]-[Ss][Hh][Aa]256: *//p' \
    -e 's/^[Xx]-[Gg][Oo][Oo][Gg]-[Mm][Ee][Tt][Aa]-[Ss][Hh][Aa]256: *//p' | tail -n 1)
  extras=(-H "Content-Type: $tipo")
  [[ ! $sha =~ ^[0-9a-f]{64}$ ]] || extras+=(-H "x-amz-meta-sha256: $sha")
  if ! codigo=$(s3 PUT "$caminho" '' -T "$tmp" "${extras[@]}" -o "$resposta" -w '%{http_code}' 2>"$erro"); then
    motivo_falha "$codigo" "$resposta" "$erro"
    MOTIVO_BUCKET="destino: $MOTIVO_BUCKET"
    rm -f "$tmp" "$resposta" "$erro"
    return 1
  fi
  rm -f "$tmp" "$resposta" "$erro"
}

# copiar-bucket: todos os objetos ATUAIS da origem (ORIGEM_*) para o destino (ARMAZENAMENTO_*). Só lê da origem.
copiar_bucket() {
  local lista_origem=$TRABALHO/copia-origem.lst lista_destino=$TRABALHO/copia-destino.lst
  local tamanho chave copiados=0 pulados=0 falhas=0 bytes=0
  local -A no_destino=()
  mkdir -p "$TRABALHO"
  rm -f "$TRABALHO/copia.tmp" "$TRABALHO/copia.cabecalhos"
  log "copiando os objetos de $ORIGEM_BASE para $BASE (a origem só é lida)"
  if ! na_origem listar_objetos '' >"$lista_origem"; then
    rm -f "$lista_origem"
    log "o bucket de origem não respondeu ($MOTIVO_BUCKET); nada foi copiado"
    exit "$SAIDA_ORIGEM_FORA"
  fi
  if ! listar_objetos '' >"$lista_destino"; then
    rm -f "$lista_origem" "$lista_destino"
    erro "o bucket de destino não respondeu ($MOTIVO_BUCKET); nada foi copiado (o garantir-bucket cria o bucket)."
  fi
  while IFS=$'\t' read -r tamanho chave; do
    [ -z "$chave" ] || no_destino[$chave]=$tamanho
  done <"$lista_destino"
  rm -f "$lista_destino"
  log "origem: $(grep -c . "$lista_origem" || true) objeto(s); destino: ${#no_destino[@]} objeto(s)"
  # A lista pelo descritor 3: nada dentro do laço (curl, jq) consome a entrada padrão dele.
  while IFS=$'\t' read -r -u 3 tamanho chave; do
    [ -n "$chave" ] || continue
    # O estado.json do backup descreve os backups do destino (o painel lê dele): o da origem é de outro servidor.
    # As "pastas" vazias (chave terminada em /) não são arquivos.
    if [ "$chave" = "$PREFIXO/estado.json" ] || [[ $chave == */ ]] ||
      { [ -n "${no_destino[$chave]+x}" ] && [ "${no_destino[$chave]}" = "$tamanho" ]; }; then
      pulados=$((pulados + 1))
      continue
    fi
    if copiar_objeto "$chave" "$tamanho"; then
      copiados=$((copiados + 1))
      bytes=$((bytes + tamanho))
    else
      falhas=$((falhas + 1))
      log "FALHOU $chave: $MOTIVO_BUCKET"
    fi
  done 3<"$lista_origem"
  rm -f "$lista_origem"
  log "cópia concluída: $copiados copiado(s) ($bytes bytes), $pulados pulado(s) (já no destino com o mesmo tamanho, pastas vazias e o estado.json do backup), $falhas com falha"
  [ "$falhas" -eq 0 ]
}

# --- Consulta e restauração ---------------------------------------------------------------------------------------

listar() {
  local dia=${1:-}
  if [ -z "$dia" ]; then
    local d dias r
    dias=$(listar_dias) || erro "bucket indisponível: a lista de dias de $PREFIXO/ não veio (detalhe acima)."
    for d in $dias; do
      r=0
      baixar_objeto "$PREFIXO/$d/manifesto.json" "$TRABALHO/m.json" || r=$?
      case "$r" in
        0) jq -r '"\(.dia)  \(.status)  \(.bancos | length) banco(s)  \(.tamanho_bytes) bytes  fim \(.fim)"' "$TRABALHO/m.json" ;;
        2) echo "$d  (sem manifesto: backup incompleto)" ;;
        *) echo "$d  (manifesto ilegível: $MOTIVO_BUCKET)" ;;
      esac
    done
    rm -f "$TRABALHO/m.json"
    return 0
  fi
  [[ $dia =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || erro "dia inválido: '$dia' (AAAA-MM-DD)."
  baixar "$PREFIXO/$dia/manifesto.json" "$TRABALHO/m.json" || erro "sem manifesto em $PREFIXO/$dia/."
  jq -r '.bancos[] | "\(.banco)  \(.tamanho_bytes) bytes  sha256 \(.sha256)"' "$TRABALHO/m.json"
  jq -r '.falhas[] | "FALHOU \(.banco): \(.erro)"' "$TRABALHO/m.json"
  rm -f "$TRABALHO/m.json"
}

existe_banco() { [ "$(sql postgres "select count(*) from pg_database where datname = :'nome'" -v "nome=$1")" = 1 ]; }

# filtrar_toc TOC DISPONIVEIS SAIDA PULADAS: copia a lista do `pg_restore -l` (TOC) sem as extensões que o servidor de
# destino não oferece (DISPONIVEIS: um nome de extensão por linha, do pg_available_extensions), sem o COMMENT delas e
# sem o SCHEMA de mesmo nome (o esquema que só existe para a extensão). Os nomes pulados vão para PULADAS. Caso real:
# o Cloud SQL cria a `google_vacuum_mgmt` (esquema e extensão de mesmo nome) em todo banco, o pg_dump a leva para o
# backup e o próprio Cloud SQL não deixa recriá-la ("Could not open extension control file"): sem o filtro, a
# restauração para no primeiro erro (--exit-on-error) e o backup não volta.
filtrar_toc() {
  : >"$4"
  awk -v puladas="$4" '
    FNR == NR { if ($0 != "") disponivel[$0] = 1; next }
    { linha[++n] = $0 }
    match($0, / EXTENSION - [^ ]+/) {
      nome = substr($0, RSTART + 13, RLENGTH - 13)
      if (!(nome in disponivel)) pular[nome] = 1
    }
    END {
      for (i = 1; i <= n; i++) {
        l = linha[i]; nome = ""
        if (l !~ /^[ \t]*;/) {
          if (match(l, / EXTENSION - [^ ]+/)) nome = substr(l, RSTART + 13, RLENGTH - 13)
          else if (match(l, / COMMENT - EXTENSION [^ ]+/)) nome = substr(l, RSTART + 21, RLENGTH - 21)
          else if (match(l, / SCHEMA - [^ ]+/)) nome = substr(l, RSTART + 10, RLENGTH - 10)
          else if (match(l, / COMMENT - SCHEMA [^ ]+/)) nome = substr(l, RSTART + 18, RLENGTH - 18)
        }
        if (nome != "" && (nome in pular)) continue
        print l
      }
      for (p in pular) print p > puladas
    }' "$2" "$1" >"$3"
}

# preencher_banco ARQUIVO DESTINO AJUSTES: o conteúdo do dump no banco recém-criado. Cada passo com `|| return 1`: a
# função é chamada com `||` (o `set -e` não vale aqui dentro).
preencher_banco() {
  local arquivo=$1 destino=$2 ajustes=$3
  [ -z "$ajustes" ] || sql "$destino" "$ajustes" || return 1
  # Só o que o servidor de destino consegue criar: as extensões do provedor que ele não oferece saem da lista
  # (filtrar_toc; ex.: google_vacuum_mgmt do Cloud SQL), com aviso. O resto restaura com --exit-on-error.
  local toc=$TRABALHO/restaurar.toc disponiveis=$TRABALHO/restaurar.extensoes lista=$TRABALHO/restaurar.lista
  local puladas=$TRABALHO/restaurar.puladas
  pg_restore -l "$arquivo" >"$toc" || return 1
  sql "$destino" "select name from pg_available_extensions order by 1" >"$disponiveis" || return 1
  filtrar_toc "$toc" "$disponiveis" "$lista" "$puladas" || return 1
  if [ -s "$puladas" ]; then
    log "ATENÇÃO: extensão(ões) do servidor de origem que o destino não oferece, fora da restauração: $(sort "$puladas" | tr '\n' ' ')"
  fi
  rm -f "$toc" "$disponiveis" "$puladas"
  # Em segundo plano com `wait`: um INT/TERM/HUP chega ao trap da restauração já (com o pg_restore em primeiro plano,
  # o bash só rodaria o trap quando ele terminasse, depois do prazo do `docker stop`), e o trap para este processo.
  local r=0
  pg_restore --no-owner --no-acl --exit-on-error --no-password -L "$lista" -d "$(conexao "$destino")" "$arquivo" &
  PID_PG_RESTORE=$!
  wait "$PID_PG_RESTORE" || r=$?
  PID_PG_RESTORE=''
  rm -f "$lista"
  return "$r"
}

# Restaura um arquivo do dia num banco NOVO (nunca por cima de um existente). O CREATE DATABASE sai do próprio dump
# (codificação, provedor e locale ICU do original); `--no-owner --no-acl`: o dono é o usuário do DATABASE_URL e os
# privilégios da role de runtime da empresa voltam com `implantar.sh tarefa migrar-empresas`.
# Tudo acontece no temporário <destino>__rest (marcado com a MARCA_RESTAURACAO); o nome final só aparece no RENAME do
# fim, que é atômico: se um passo falhar (ou chegar INT, TERM ou HUP: interromper_restauracao), o temporário é
# apagado e o destino nunca existiu. Um temporário que sobrou de um processo morto à força é apagado no começo da
# próxima chamada (com o DROP comum, que recusa se alguém estiver conectado nele: outra restauração em andamento).
PID_PG_RESTORE=''
BANCO_TEMPORARIO=''
BANCO_DESTINO=''
SINAIS_ANTES_RESTAURACAO=''
# restaurar_sinais: INT, TERM e HUP voltam a como estavam antes da restauração (o `trap -p` guardado em
# SINAIS_ANTES_RESTAURACAO), e não ao padrão com `trap -`. Num bash que começou com o sinal ignorado (um `&` de script
# não interativo ignora o SIGINT; o `nohup`, o HUP), o trap da restauração não pega (o sinal continua ignorado, como
# manda o POSIX), mas o `trap -` o põe no padrão (bash 5.2): depois do primeiro banco do `todos`, o próximo SIGINT
# mataria o processo sem trap nenhum, deixando o temporário e o pg_restore rodando (a próxima restauração recusaria
# o DROP enquanto ele estivesse conectado). Um sinal ignorado continua ignorado; o resto volta ao que era.
restaurar_sinais() {
  local s
  for s in INT TERM HUP; do
    [[ $'\n'$SINAIS_ANTES_RESTAURACAO$'\n' == *" SIG$s"$'\n'* ]] || trap - "$s"
  done
  eval "$SINAIS_ANTES_RESTAURACAO"
}
interromper_restauracao() { # código_de_saída sinal
  restaurar_sinais
  if [ -n "$PID_PG_RESTORE" ]; then
    kill -TERM "$PID_PG_RESTORE" 2>/dev/null || true
    wait "$PID_PG_RESTORE" 2>/dev/null || true
  fi
  # O sinal que chega durante o psql do RENAME (ou logo depois dele) só roda o trap quando o psql termina: aí o RENAME
  # já foi feito e o destino existe, completo (a marca saiu antes dele; ele não existia no começo e a trava impede
  # outra restauração ao mesmo tempo). Nada a apagar, e o log não pode dizer que o destino não foi criado.
  if [ -n "$BANCO_TEMPORARIO" ] && [ -n "$BANCO_DESTINO" ] && existe_banco "$BANCO_DESTINO"; then
    log "restauração interrompida ($2) logo depois do RENAME: o banco $BANCO_DESTINO já estava completo no servidor e fica (o temporário $BANCO_TEMPORARIO virou ele); no todos, os bancos depois dele não foram restaurados"
  # WITH (FORCE): a sessão do pg_restore parado pode ainda estar terminando no servidor; o banco é desta chamada.
  elif [ -n "$BANCO_TEMPORARIO" ] && sql postgres "drop database if exists \"$BANCO_TEMPORARIO\" with (force)"; then
    log "restauração interrompida ($2): o banco temporário $BANCO_TEMPORARIO foi apagado; o banco de destino não foi criado"
  elif [ -n "$BANCO_TEMPORARIO" ]; then
    log "restauração interrompida ($2): o banco temporário $BANCO_TEMPORARIO NÃO pôde ser apagado agora; a próxima restauração o apaga antes de começar"
  fi
  exit "$1"
}

restaurar_banco() { # arquivo banco_original banco_destino
  local arquivo=$1 original=$2 destino=$3 esquema=$TRABALHO/esquema.sql criar ajustes tmp
  [[ $destino =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || erro "nome de banco inválido: '$destino'."
  [ "${#destino}" -le $((63 - ${#SUFIXO_RESTAURACAO})) ] ||
    erro "nome de banco longo demais para a restauração: '$destino' (até $((63 - ${#SUFIXO_RESTAURACAO})) caracteres; o temporário $destino$SUFIXO_RESTAURACAO precisa caber nos 63 do PostgreSQL). Use --como <nome mais curto>."
  tmp=$destino$SUFIXO_RESTAURACAO
  if existe_banco "$destino"; then
    erro_saida "$SAIDA_BANCO_EXISTE" "o banco $destino já existe no servidor: a restauração nunca escreve por cima. Restaure com --como <outro_nome>, ou apague o banco antes (README › Backup › Restaurar)."
  fi
  if existe_banco "$tmp"; then
    sql postgres "drop database \"$tmp\"" ||
      erro "sobrou o banco temporário $tmp de uma restauração interrompida e ele não pôde ser apagado (outra restauração em andamento nele?). Confira e apague-o (backup psql postgres -c 'drop database $tmp') antes de tentar de novo."
    log "o banco temporário $tmp, que sobrou de uma restauração interrompida, foi apagado; a restauração recomeça do zero"
  fi
  # Cada passo com `|| return 1`: a função é chamada com `||` (o `set -e` não vale aqui dentro).
  pg_restore --create --schema-only -f "$esquema" "$arquivo" || return 1
  criar=$(grep -m 1 '^CREATE DATABASE ' "$esquema") || erro "o dump de $original não tem o CREATE DATABASE."
  ajustes=$(grep '^ALTER DATABASE .* SET ' "$esquema" || true)
  rm -f "$esquema"
  criar=${criar/#"CREATE DATABASE $original "/"CREATE DATABASE $tmp "}
  ajustes=${ajustes//"ALTER DATABASE $original "/"ALTER DATABASE $tmp "}
  # Daqui em diante o temporário é desta chamada: um sinal (antes, durante ou depois do CREATE) o apaga.
  BANCO_TEMPORARIO=$tmp
  BANCO_DESTINO=$destino
  SINAIS_ANTES_RESTAURACAO=$(trap -p INT TERM HUP)
  trap 'interromper_restauracao 130 INT' INT
  trap 'interromper_restauracao 143 TERM' TERM
  trap 'interromper_restauracao 129 HUP' HUP
  # Os ajustes (ALTER DATABASE ... SET) ficam no banco, não no nome: valem depois do RENAME. A marca sai antes dele.
  if ! sql postgres "$criar" ||
    ! sql postgres "comment on database \"$tmp\" is '$MARCA_RESTAURACAO'" ||
    ! preencher_banco "$arquivo" "$tmp" "$ajustes" ||
    ! sql postgres "comment on database \"$tmp\" is null" ||
    ! sql postgres "alter database \"$tmp\" rename to \"$destino\""; then
    if sql postgres "drop database if exists \"$tmp\" with (force)"; then
      log "restauração de $original falhou: o banco temporário $tmp foi apagado e $destino não foi criado (a próxima tentativa recomeça do zero)"
    else
      log "restauração de $original falhou e o banco temporário $tmp NÃO pôde ser apagado agora: a próxima restauração o apaga antes de começar ($destino não foi criado)"
    fi
    restaurar_sinais
    BANCO_TEMPORARIO='' BANCO_DESTINO=''
    return 1
  fi
  restaurar_sinais
  BANCO_TEMPORARIO='' BANCO_DESTINO=''
}

# conferir_pasta PASTA_DO_DIA MANIFESTO BANCOS: antes de criar qualquer banco, o arquivo de cada banco pedido tem de
# ser exatamente `<banco>.dump` (nada de caminho), existir na pasta e ter o sha256 do manifesto.
conferir_pasta() {
  local origem=$1 manifesto=$2 bancos=$3 banco arquivo sha esperado
  for banco in $bancos; do
    arquivo=$(jq -r --arg b "$banco" 'first(.bancos[] | select(.banco == $b)) | .arquivo // ""' "$manifesto")
    [[ $arquivo =~ ^[a-z0-9_]+\.dump$ ]] && [ "$arquivo" = "$banco.dump" ] ||
      erro "o manifesto aponta o arquivo '$arquivo' para o banco $banco: só '$banco.dump', sem caminho. Nada foi restaurado."
    [ -f "$origem/$arquivo" ] && [ -r "$origem/$arquivo" ] ||
      erro "falta o dump $origem/$arquivo (ou ele não pode ser lido). Nada foi restaurado."
    esperado=$(jq -r --arg b "$banco" 'first(.bancos[] | select(.banco == $b)) | .sha256 // ""' "$manifesto")
    sha=$(sha256sum "$origem/$arquivo" | cut -d' ' -f1)
    [ "$sha" = "$esperado" ] ||
      erro "sha256 de $banco não confere com o manifesto ($origem/$arquivo corrompido, ou de outro dia?). Nada foi restaurado."
  done
}

# a_partir_de BANCO LISTA...: o BANCO e os que vêm depois dele na lista (o que falhou no `todos` e os não tentados).
a_partir_de() {
  local alvo=$1 b achou=''
  shift
  for b in "$@"; do
    [ "$b" != "$alvo" ] || achou=1
    [ -z "$achou" ] || printf '%s ' "$b"
  done
}

# orientar_faltantes DIA PASTA BANCOS: no `todos`, os bancos que faltam e o comando para restaurar só eles (repetir o
# `todos` recusaria nos que já existem).
orientar_faltantes() {
  local dia=$1 pasta=$2 b
  log "falta(m): $3. Depois de corrigir a causa, restaure só esse(s) (implantar.sh backup restaurar ..., ou genesis-backup restaurar ...):"
  for b in $3; do
    log "  restaurar $dia $b${pasta:+ --pasta $pasta}"
  done
}

restaurar() {
  local uso_restaurar='uso: genesis-backup restaurar AAAA-MM-DD <banco|todos> [--como <nome_novo>] [--pasta <DIR>]'
  [ $# -ge 2 ] || erro "$uso_restaurar"
  local dia=$1 alvo=$2 como='' pasta=''
  shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      --como)
        como=${2:-}
        shift 2 || erro "--como precisa de um nome."
        ;;
      --pasta)
        pasta=${2:-}
        shift 2 || erro "--pasta precisa de uma pasta."
        [ -n "$pasta" ] || erro "--pasta precisa de uma pasta."
        ;;
      *) erro "argumento desconhecido: $1" ;;
    esac
  done
  [[ $dia =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && [ -n "$alvo" ] || erro "$uso_restaurar"
  [ "$alvo" = todos ] || [[ $alvo =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || erro "nome de banco inválido: '$alvo'."
  [ "$alvo" != todos ] || [ -z "$como" ] || erro "--como só com um banco."
  # Da pasta: nem as ARMAZENAMENTO_* nem o bucket (a migração para a VPS restaura antes de existir o bucket novo).
  if [ -z "$pasta" ]; then
    exigir_variaveis
    preparar_bucket
  fi
  exec 8>"$TRAVA"
  flock -n 8 || erro "outro backup (ou restauração) em andamento neste container."
  mkdir -p "$TRABALHO"
  local manifesto origem='' bancos banco arquivo sha esperado
  if [ -n "$pasta" ]; then
    # Só leitura: os .dump são lidos onde estão; nada é copiado, criado nem apagado na pasta.
    [ -d "$pasta" ] || erro "a pasta $pasta não existe (ou não é uma pasta)."
    origem=${pasta%/}/$dia
    [ -d "$origem" ] || erro "a pasta $pasta não tem o dia $dia (esperado $origem/manifesto.json e os .dump)."
    manifesto=$origem/manifesto.json
    [ -f "$manifesto" ] && [ -r "$manifesto" ] || erro "sem manifesto: $manifesto não existe (ou não pode ser lido)."
    jq -e 'type == "object" and (.bancos | type == "array")' "$manifesto" >/dev/null 2>&1 ||
      erro "o manifesto $manifesto não é um manifesto do genesis-backup (JSON com a lista bancos)."
    [ "$(jq -r '.dia // ""' "$manifesto")" = "$dia" ] ||
      erro "o manifesto $manifesto é do dia '$(jq -r '.dia // ""' "$manifesto" | cut -c1-20)', não de $dia."
  else
    manifesto=$TRABALHO/manifesto-restaurar.json
    baixar "$PREFIXO/$dia/manifesto.json" "$manifesto" || erro "sem manifesto em $PREFIXO/$dia/ (genesis-backup listar)."
  fi
  # Os nomes antes de tudo: viram nome de arquivo, de objeto e de banco (e a lista é separada por espaço).
  jq -e '(.bancos | type == "array") and all(.bancos[]; (.banco | type == "string") and (.banco | test("^[a-z_][a-z0-9_]{0,62}$")))' \
    "$manifesto" >/dev/null 2>&1 || erro "nome de banco inválido no manifesto de $dia (só letras minúsculas, dígitos e _)."
  if [ "$alvo" = todos ]; then
    bancos=$(jq -r '.bancos[].banco' "$manifesto")
  else
    jq -e --arg b "$alvo" '.bancos[] | select(.banco == $b)' "$manifesto" >/dev/null ||
      erro "o backup de $dia não tem o banco $alvo (genesis-backup listar $dia)."
    bancos=$alvo
  fi
  [ "$(jq length <<<"$(jq '.falhas // []' "$manifesto")")" -eq 0 ] ||
    log "ATENÇÃO: o backup de $dia teve falhas: $(jq -r '.falhas | map(.banco) | join(", ")' "$manifesto")"
  if [ -n "$pasta" ]; then
    conferir_pasta "$origem" "$manifesto" "$bancos"
    log "pasta $origem: $(wc -w <<<"$bancos") dump(s) conferido(s) (nome e sha256 iguais ao manifesto); são lidos dali mesmo"
  fi
  # Os destinos que já existem, antes de criar ou baixar qualquer coisa. Um banco com o nome final é um banco
  # restaurado por inteiro (restaurar_banco só cria o nome no fim): no `todos` repetido depois de uma falha, a
  # mensagem diz quais faltam e o comando de cada um.
  local existentes='' faltam=''
  for banco in $bancos; do
    if existe_banco "${como:-$banco}"; then existentes+=" ${como:-$banco}"; else faltam+=" $banco"; fi
  done
  if [ -n "$existentes" ]; then
    [ "$alvo" = todos ] || erro_saida "$SAIDA_BANCO_EXISTE" "o banco${existentes} já existe no servidor: a restauração nunca escreve por cima. Restaure com --como <outro_nome>, ou apague o banco antes (README › Backup › Restaurar)."
    [ -n "$faltam" ] || erro_saida "$SAIDA_BANCO_EXISTE" "todos os bancos do backup de $dia já existem no servidor (${existentes# }): nada a restaurar (a restauração nunca escreve por cima)."
    log "já existe(m) no servidor (restaurado(s) por inteiro; a restauração nunca escreve por cima):${existentes}"
    orientar_faltantes "$dia" "$pasta" "$faltam"
    erro_saida "$SAIDA_BANCO_EXISTE" "nada foi restaurado agora: rode só os bancos que faltam (acima)."
  fi
  local restaurados=''
  for banco in $bancos; do
    if [ -n "$pasta" ]; then
      arquivo=$origem/$banco.dump
    else
      arquivo=$TRABALHO/restaurar-$banco.dump
      esperado=$(jq -r --arg b "$banco" 'first(.bancos[] | select(.banco == $b)) | .sha256' "$manifesto")
      log "baixando $PREFIXO/$dia/$banco.dump"
      baixar "$PREFIXO/$dia/$banco.dump" "$arquivo"
      sha=$(sha256sum "$arquivo" | cut -d' ' -f1)
      if [ "$sha" != "$esperado" ]; then
        rm -f "$arquivo"
        erro "sha256 de $banco não confere com o manifesto (arquivo corrompido?)."
      fi
    fi
    log "restaurando $banco em ${como:-$banco} (servidor $PG_HOST:$PG_PORTA)"
    restaurar_banco "$arquivo" "$banco" "${como:-$banco}" || {
      [ -n "$pasta" ] || rm -f "$arquivo"
      if [ "$alvo" = todos ]; then
        log "já restaurado(s), ficam no servidor:${restaurados:- nenhum}"
        # shellcheck disable=SC2086 # a lista separada por espaço e linha (nomes conferidos acima).
        orientar_faltantes "$dia" "$pasta" "$(a_partir_de "$banco" $bancos)"
      fi
      erro "restauração de $banco falhou."
    }
    [ -n "$pasta" ] || rm -f "$arquivo"
    restaurados+=" $banco"
    log "ok ${como:-$banco}"
  done
  [ -n "$pasta" ] || rm -f "$manifesto"
  log "restauração concluída. Próximo passo: implantar.sh tarefa migrar-empresas (recria a role de runtime de cada empresa e os privilégios; README › Backup › Restaurar)."
}

# Resumo do backups/estado.json. "Nenhum backup registrado" só quando o objeto não existe (NoSuchKey); bucket sem
# acesso (chave HMAC sem permissão, rede, 5xx) é erro, com o motivo, e sai com código 1.
estado() {
  local arquivo=$TRABALHO/estado-consulta.json r=0
  mkdir -p "$TRABALHO"
  baixar_objeto "$PREFIXO/estado.json" "$arquivo" || r=$?
  case "$r" in
    0) ;;
    2)
      echo "nenhum backup registrado ainda ($PREFIXO/estado.json não existe no bucket)"
      return 0
      ;;
    *)
      echo "bucket indisponível: $MOTIVO_BUCKET (não deu para ler $PREFIXO/estado.json; os backups guardados não foram tocados)" >&2
      return 1
      ;;
  esac
  jq -r '"último backup: \(.status) em \(.fim) (dia \(.dia)), \(.bancos) banco(s), \(.tamanho_bytes) bytes" +
    (if .erro then "\n  falhas: \(.erro)" else "" end) +
    "\núltimo sucesso: " + (if .ultimo_sucesso then "\(.ultimo_sucesso.fim) (\(.ultimo_sucesso.tamanho_bytes) bytes)" else "nenhum" end)' \
    "$arquivo"
  rm -f "$arquivo"
}

# Saudável = o agendador está vivo. Um backup que falhou NÃO deixa o container unhealthy: o `up --wait` da implantação
# e da restauração travaria por causa de um backup antigo; a falha aparece no `estado`, no log e no painel.
saude() {
  [ -f "$BATIMENTO" ] || exit 1
  local idade=$(($(date +%s) - $(stat -c %Y "$BATIMENTO")))
  # Durante um backup o batimento vem a cada banco; um único pg_dump pode levar alguns minutos.
  [ "$idade" -lt 1800 ] || exit 1
}

# Carregado com `source` (testes: backup/testar-genesis-backup.sh): só as funções.
[[ ${BASH_SOURCE[0]} == "$0" ]] || return 0

acao=${1:-agendar}
shift || true
usar_chave_raiz
case "$acao" in
  saude) saude ;;
  agendar | agora | estado | listar | psql)
    exigir_variaveis
    preparar_banco
    preparar_bucket
    case "$acao" in
      agendar) agendar ;;
      agora) executar_backup ;;
      estado) estado ;;
      listar) listar "$@" ;;
      psql)
        [ $# -ge 1 ] || erro "uso: genesis-backup psql <banco> [argumentos do psql...]"
        banco=$1
        shift
        exec psql --no-psqlrc -X -d "$(conexao "$banco")" "$@"
        ;;
    esac
    ;;
  restaurar)
    # As variáveis e o bucket ficam com o próprio restaurar: com --pasta ele não usa o bucket.
    exigir DATABASE_URL
    preparar_banco
    restaurar "$@"
    ;;
  garantir-bucket | copiar-bucket)
    [ $# -eq 0 ] || erro "uso: genesis-backup $acao (sem argumentos; o bucket vem das variáveis)"
    exigir_bucket
    preparar_bucket
    if [ "$acao" = garantir-bucket ]; then
      garantir_bucket
    else
      preparar_origem
      copiar_bucket
    fi
    ;;
  *)
    sed -n '/^#   genesis-backup agendar/,/^#   genesis-backup saude/p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
