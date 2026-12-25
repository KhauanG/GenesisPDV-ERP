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
#   genesis-backup copia-externa <agora|estado|listar|testar|baixar <dia|mês> <pasta>|baixar-arquivos|ensaiar|conferir-chave>
#                                                # (listar, baixar e baixar-arquivos: [--ate AAAA-MM-DD] = como
#                                                # estava lá fora no fim desse dia, pelas versões anteriores)
#                                                # a cópia cifrada fora da VPS (BV-B5; na VPS, pelo implantar.sh)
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
# Cópia fora da VPS (banco-na-vps BV-B5; README › Cópia fora da VPS): com as COPIA_EXTERNA_* (o
# genesis-copia-externa.env, opcional), o agendador roda `copia-externa agora` depois de cada backup: os dias completos
# e os arquivos de emp/ que faltam vão, cifrados aqui com o `age`, para o bucket do Backblaze B2. O backup local nunca
# espera por ela nem falha por causa dela. Quem abre as cópias (baixar, baixar-arquivos, ensaiar) é a chave privada do
# dono, que vem pela entrada padrão e nunca é gravada.
#
# Variáveis: DATABASE_URL, ARMAZENAMENTO_ENDPOINT, ARMAZENAMENTO_REGIAO, ARMAZENAMENTO_BUCKET,
# ARMAZENAMENTO_CHAVE_ACESSO, ARMAZENAMENTO_CHAVE_SECRETA, ARMAZENAMENTO_CAMINHO (as de genesis-servicos.env);
# RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY (as de genesis-armazenamento.env, na VPS);
# BACKUP_HORARIO (padrão 04:30), BACKUP_RETENCAO_DIAS (14), BACKUP_PREFIXO (backups), TZ (America/Sao_Paulo);
# só no copiar-bucket, ORIGEM_ENDPOINT, ORIGEM_REGIAO, ORIGEM_BUCKET, ORIGEM_CHAVE_ACESSO, ORIGEM_CHAVE_SECRETA e
# ORIGEM_CAMINHO (com os mesmos padrões das ARMAZENAMENTO_*);
# COPIA_EXTERNA_ENDPOINT, COPIA_EXTERNA_REGIAO (sem ela, a do endereço do B2), COPIA_EXTERNA_BUCKET, COPIA_EXTERNA_CHAVE_ID,
# COPIA_EXTERNA_CHAVE_SECRETA e COPIA_EXTERNA_DESTINATARIO (a chave pública do age); só nos testes,
# COPIA_EXTERNA_PERMITIR_HTTP e COPIA_EXTERNA_API_B2;
# BACKUP_ESPERA_TRAVA (600): quanto o backup espera, em segundos, por outro comando que segura a trava;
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

# sql_do_dump BANCO COMANDO: um comando cujo texto veio de um dump, por `-c`: o psql não mistura metacomandos (`\!`) com SQL
# num `-c`, ao contrário da entrada padrão (D189; a segunda barreira, depois do conferir_criacao).
sql_do_dump() {
  psql --no-psqlrc -X -v ON_ERROR_STOP=1 -Atq -d "$(conexao "$1")" -c "$2"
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
  # A cópia fora da VPS nunca apaga nada lá (D185): nem por engano de quem mexer aqui depois.
  if [ "$metodo" = DELETE ] && [ -n "${EXTERNA_BASE:-}" ] && [ "$BASE" = "$EXTERNA_BASE" ]; then
    echo "genesis-backup: recusado: nada se apaga no bucket de fora da VPS" >&2
    return 1
  fi
  # O curl resolve os `.` e `..` do caminho (e não aceita o --path-as-is com a assinatura): a chave viraria outra.
  if [[ /$chave/ == */../* || /$chave/ == */./* ]]; then
    echo "genesis-backup: recusado: a chave '$chave' tem um trecho . ou .." >&2
    return 1
  fi
  local url=$BASE
  [ -n "$chave" ] && url="$url/$chave"
  [ -n "$consulta" ] && url="$url?$consulta"
  # O bucket de fora tem um teto menor em todo pedido, inclusive nas listagens: um Backblaze que aceita a conexão e não
  # responde não segura a rodada.
  local -a teto=(--max-time 3600)
  if [ -n "${EXTERNA_BASE:-}" ] && [ "$BASE" = "$EXTERNA_BASE" ]; then teto=("${EXTERNA_TETO_CURL[@]}"); fi
  curl -sS --fail-with-body --retry 3 --retry-delay 5 --connect-timeout 20 "${teto[@]}" -K "$CURL_CFG" \
    --aws-sigv4 "aws:amz:$REGIAO:s3" -X "$metodo" "$@" "$url"
}

enviar() { # arquivo chave tipo [sha256]
  local cabecalhos=(-H "Content-Type: $3")
  [ -n "${4:-}" ] && cabecalhos+=(-H "x-amz-meta-sha256: $4")
  s3 PUT "$2" '' -T "$1" "${cabecalhos[@]}" -o /dev/null
}

baixar() { s3 GET "$1" '' -o "$2"; }

# md5_base64 ARQUIVO: o Content-MD5 (base64 do MD5 binário).
md5_base64() {
  local md5
  md5=$(md5sum "$1" | cut -c1-32 | sed 's/../\\x&/g')
  # shellcheck disable=SC2059 # o formato é só a sequência de escapes \xHH do md5sum (hexadecimal).
  printf "$md5" | base64
}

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

# desfazer_entidades: o texto do XML com as entidades desfeitas (o &amp; por último).
desfazer_entidades() { sed -e 's/&lt;/</g' -e 's/&gt;/>/g' -e 's/&quot;/"/g' -e "s/&apos;/'/g" -e 's/&#34;/"/g' -e "s/&#39;/'/g" -e 's/&amp;/\&/g'; }

# listar_objetos PREFIXO: os objetos atuais sob o prefixo, um por linha, "tamanho<TAB>chave" (a chave por último: o
# `read` deixa nela o resto da linha), com paginação (ListObjectsV2, continuation-token; o GCS aceita pela API XML
# com a chave HMAC). A chave vem do XML com as entidades desfeitas (&amp; &lt; &gt; &quot; &apos;). Falha (código 1)
# com o motivo curto em $MOTIVO_BUCKET.
listar_objetos() {
  local prefixo=$1 token='' consulta codigo resposta=$TRABALHO/listagem.xml erro=$TMP_BACKUP/genesis-backup.erro-curl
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
      dentro && /^\/Contents>/ { printf "%s\t%s\n", tamanho, chave; dentro = 0 }' "$resposta" | desfazer_entidades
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
# chave<TAB>versão<TAB>atual (true/false)<TAB>tipo (Version/DeleteMarker)<TAB>tamanho (0 na marca)<TAB>data (LastModified)
# <TAB>ETag (sem as aspas; vazio na marca). Falha (código 1) com o motivo curto em $MOTIVO_BUCKET. Dois formatos:
# - GCS: o formato próprio do XML do GCS (`versions` sem valor; cada versão em <Version> com <Generation> e <IsLatest>;
#   página seguinte por marker + generation-marker a partir de NextMarker/NextGenerationMarker). O cabeçalho
#   x-goog-interop-list-objects-format (que pediria o formato do S3) NÃO pode ir: o GCS recusa x-goog junto da
#   assinatura x-amz do curl (400 ExcessHeaderValues, "Requests cannot specify both x-amz and x-goog headers"; achado
#   em produção em 04/11/2026). A <Generation> é o mesmo número que o DELETE recebe em `generation=`.
# - S3 (o teste local com MinIO): ListObjectVersions (`versions=`, <VersionId>, key-marker + version-id-marker).
# Num bucket sem versionamento, só as versões atuais (VersionId "null" no S3).
listar_versoes() { # prefixo
  local prefixo=$1 marcador_chave='' marcador_versao='' resposta consulta erro=$TMP_BACKUP/genesis-backup.erro-versoes
  MOTIVO_BUCKET=''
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
    resposta=$(s3 GET '' "$consulta" 2>"$erro") || {
      # O código HTTP vem na mensagem do curl; o corpo do erro, na saída.
      printf '%s' "$resposta" >"$erro.corpo"
      motivo_falha "$(sed -n 's/^curl: .*returned error: \([0-9]\{3\}\).*/\1/p' "$erro" | tail -n 1)" "$erro.corpo" "$erro"
      cat "$erro" >&2
      rm -f "$erro" "$erro.corpo"
      return 1
    }
    rm -f "$erro"
    awk 'BEGIN { RS = "<" }
      function valor(n) { v = substr($0, n); sub(/[ \t\r\n]+$/, "", v); gsub(/[\001-\037]/, "?", v); return v }
      /^(Version|DeleteMarker)>/ { tipo = substr($0, 1, index($0, ">") - 1); chave = ""; versao = ""; atual = ""; tamanho = 0; data = ""; etag = ""; next }
      tipo != "" && /^Key>/ { chave = valor(5) }
      tipo != "" && /^VersionId>/ { versao = valor(11) }
      tipo != "" && /^Generation>/ { versao = valor(12) }
      tipo != "" && /^IsLatest>/ { atual = valor(10) }
      tipo != "" && /^Size>/ { tamanho = valor(6) }
      tipo != "" && /^LastModified>/ { data = valor(14) }
      tipo != "" && /^ETag>/ { etag = valor(6); gsub(/&quot;|&#34;|"/, "", etag) }
      tipo != "" && /^\/(Version|DeleteMarker)>/ { printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\n", chave, versao, atual, tipo, tamanho, data, etag; tipo = "" }' \
      <<<"$resposta"
    grep -q '<IsTruncated>true</IsTruncated>' <<<"$resposta" || break
    if [ "$PARAMETRO_VERSAO" = generation ]; then
      marcador_chave=$(grep -o '<NextMarker>[^<]*</NextMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
      marcador_versao=$(grep -o '<NextGenerationMarker>[^<]*</NextGenerationMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
    else
      marcador_chave=$(grep -o '<NextKeyMarker>[^<]*</NextKeyMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
      marcador_versao=$(grep -o '<NextVersionIdMarker>[^<]*</NextVersionIdMarker>' <<<"$resposta" | sed 's/<[^>]*>//g' || true)
    fi
    [ -n "$marcador_chave" ] || {
      MOTIVO_BUCKET='a lista das versões veio truncada sem o marcador da página seguinte'
      return 1
    }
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
  while IFS=$'\t' read -r chave versao atual tipo _; do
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

# esperar_trava SEGUNDOS AVISO: a trava do container (o fd 8 já aberto), esperando até SEGUNDOS por quem a segura. O
# flock do Alpine (busybox) não tem espera com tempo.
esperar_trava() {
  local limite avisou=''
  limite=$(($(date +%s) + $1))
  until flock -n 8; do
    [ "$(date +%s)" -lt "$limite" ] || return 1
    [ -n "$avisou" ] || log "$2"
    avisou=1
    batimento
    sleep 2
  done
}

executar_backup() {
  exec 8>"$TRAVA"
  # Quem segura a trava costuma ser rápido (a cópia fora da VPS gravando o estado, um banco do ensaio): o backup do dia
  # não se perde por isso.
  esperar_trava "${BACKUP_ESPERA_TRAVA:-600}" "outro comando está usando a trava do backup; esperando ele terminar" ||
    erro "outro backup (ou restauração) em andamento neste container."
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
  local externa
  externa=$(copia_externa_do_estado)
  jq -n --argjson formato "$FORMATO_MANIFESTO" --arg dia "$dia" --arg inicio "$inicio" --arg fim "$fim" \
    --arg status "$status" --argjson total "$total" --argjson n "$(jq length <<<"$itens")" \
    --argjson falhas "$falhas" --argjson anterior "$anterior" --argjson externa "$externa" \
    '{formato: $formato, status: $status, dia: $dia, inicio: $inicio, fim: $fim, tamanho_bytes: $total,
      bancos: $n, falhas: ($falhas | length),
      erro: (if ($falhas | length) > 0 then ($falhas | map(.banco + ": " + .erro) | join("; ") | .[0:500]) else null end),
      ultimo_sucesso: (if $status == "ok" then {dia: $dia, fim: $fim, tamanho_bytes: $total} else $anterior end),
      copia_externa: $externa}' >"$estado"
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

# parar_rodada_externa SINAL: o sinal no grupo da rodada agendada (o bash dela e o curl que estiver rodando).
PID_EXTERNA=''
parar_rodada_externa() { [ -z "$PID_EXTERNA" ] || kill -s "$1" -- "-$PID_EXTERNA" 2>/dev/null || true; }

# rodada_externa LIMITE: a cópia fora da VPS como outro processo, num grupo dela, com um teto rígido: ela confere o
# LIMITE entre um arquivo e outro; o que passar dele mais EXTERNA_FOLGA (um pedido preso) é encerrado à força, para o
# backup das 04:30 nunca esperar por ela. O agendador bate o batimento enquanto isso.
rodada_externa() {
  local fim r=0
  fim=$(($(date +%s) + $1 + EXTERNA_FOLGA))
  set -m
  "$0" copia-externa agora --limite "$1" </dev/null &
  PID_EXTERNA=$!
  set +m
  while kill -0 "$PID_EXTERNA" 2>/dev/null; do
    batimento
    if [ "$(date +%s)" -ge "$fim" ]; then
      log "cópia fora da VPS: passou do teto de tempo (um pedido preso?) e foi encerrada; a próxima continua de onde parou"
      parar_rodada_externa TERM
      sleep 10 &
      wait $! || true
      parar_rodada_externa KILL
      break
    fi
    sleep 5 &
    wait $! || true
  done
  wait "$PID_EXTERNA" || r=$?
  PID_EXTERNA=''
  return "$r"
}

# limpar_sobras_externas: o que uma cópia ou um ensaio mortos à força deixaram: as pastas em /trabalho (com dumps
# abertos, no ensaio) e no tmpfs, e os bancos _ensaio no servidor. Só no começo do agendador: neste container recém-criado
# não há outro processo. Uma falha daqui não impede o agendador.
limpar_sobras_externas() {
  local b bancos
  rm -rf "$TRABALHO"/externa* "$TMP_BACKUP"/externa*
  bancos=$(sql postgres "select datname from pg_database where (datname like '%\_ensaio' and shobj_description(oid, 'pg_database') = '$MARCA_ENSAIO') or datname like '%\_ensaio\_\_rest' order by 1" 2>/dev/null) || {
    log "não deu para procurar sobras de um ensaio no servidor (o próximo ensaio as apaga)"
    return 0
  }
  for b in $bancos; do
    if sql postgres "drop database if exists \"$b\" with (force)"; then
      log "o banco $b, que sobrou de um ensaio interrompido, foi apagado"
    else
      log "ATENÇÃO: o banco $b, que sobrou de um ensaio interrompido, não foi apagado (backup psql postgres -c 'drop database $b')"
    fi
  done
}

agendar() {
  log "agendado todo dia às $HORARIO ($TZ); retenção de $RETENCAO dias; bucket $ARMAZENAMENTO_BUCKET/$PREFIXO/"
  trap 'parar_rodada_externa TERM; log "encerrado"; exit 0' TERM INT
  batimento
  local alvo restante limite proxima_externa=0
  limpar_sobras_externas
  situacao_externa
  case "$EXTERNA_SITUACAO" in
    configurada)
      log "cópia fora da VPS ligada (bucket $COPIA_EXTERNA_BUCKET): depois de cada backup e, se faltar algo, de hora em hora, fora das 17h à meia-noite"
      # O container que acabou de subir (uma implantação no meio de uma cópia) confere em uma hora o que ficou faltando.
      proxima_externa=$(($(date +%s) + EXTERNA_INTERVALO))
      ;;
    desligada) log "cópia fora da VPS desligada (sem o genesis-copia-externa.env)" ;;
    *) log "cópia fora da VPS: ATENÇÃO: não vai rodar: $MOTIVO_EXTERNA" ;;
  esac
  while :; do
    alvo=$(date -d "$(date +%F) $HORARIO" +%s)
    [ "$alvo" -gt "$(date +%s)" ] || alvo=$((alvo + 86400))
    log "próximo backup: $(date -d "@$alvo" '+%Y-%m-%d %H:%M %Z')"
    while restante=$((alvo - $(date +%s))) && [ "$restante" -gt 0 ]; do
      batimento
      if [ "$proxima_externa" -gt 0 ] && [ "$(date +%s)" -ge "$proxima_externa" ]; then
        limite=$(segundos_da_rodada "$alvo")
        if [ "$limite" -gt 0 ]; then
          if rodada_externa "$limite"; then
            proxima_externa=0
          else
            proxima_externa=$(($(date +%s) + EXTERNA_INTERVALO))
          fi
          continue
        fi
      fi
      sleep "$((restante < 60 ? restante : 60))" &
      wait $! || true
    done
    # Outro processo (o mesmo `genesis-backup agora` do manual): a trava (fd 8) é solta no fim, e o `set -e` vale
    # dentro do backup (numa função ou subshell chamada com `||` ou `if`, o bash desliga o `set -e` no corpo todo).
    "$0" agora || log "o backup das $HORARIO terminou com falha (código $?; detalhe nas linhas acima)"
    [ "$EXTERNA_SITUACAO" != configurada ] || proxima_externa=1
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
  # O S3 exige o Content-MD5 no PUT ?lifecycle.
  md5=$(md5_base64 "$corpo")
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

# ler_metadados CABEÇALHOS: o Content-Type (só se tiver a forma tipo/subtipo) em META_TIPO e o sha256 gravado por quem
# enviou (x-amz-meta-sha256, ou x-goog do Google) em META_SHA. Do último bloco (um redirecionamento deixaria dois).
ler_metadados() {
  local re_tipo='^[[:alnum:]][[:alnum:]!#$&^_.+-]*/[[:alnum:]][[:alnum:]!#$&^_.+-]*([[:space:]]*;[[:print:]]*)?$'
  META_TIPO=$(tr -d '\r' <"$1" | sed -n 's/^[Cc][Oo][Nn][Tt][Ee][Nn][Tt]-[Tt][Yy][Pp][Ee]: *//p' | tail -n 1)
  [[ $META_TIPO =~ $re_tipo ]] || META_TIPO=application/octet-stream
  META_SHA=$(tr -d '\r' <"$1" | sed -n -e 's/^[Xx]-[Aa][Mm][Zz]-[Mm][Ee][Tt][Aa]-[Ss][Hh][Aa]256: *//p' \
    -e 's/^[Xx]-[Gg][Oo][Oo][Gg]-[Mm][Ee][Tt][Aa]-[Ss][Hh][Aa]256: *//p' | tail -n 1)
  [[ $META_SHA =~ ^[0-9a-f]{64}$ ]] || META_SHA=''
}

# copiar_objeto CHAVE TAMANHO: baixa da origem para /trabalho/copia.tmp (conferindo o tamanho da listagem) e envia
# ao destino com o mesmo Content-Type (e o sha256 dos metadados, quando a origem tem). Falha com o motivo em
# $MOTIVO_BUCKET.
copiar_objeto() {
  local chave=$1 tamanho=$2 caminho codigo erro=$TMP_BACKUP/genesis-backup.erro-curl
  local tmp=$TRABALHO/copia.tmp resposta=$TRABALHO/copia.cabecalhos
  local -a extras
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
  ler_metadados "$resposta"
  extras=(-H "Content-Type: $META_TIPO")
  [ -z "$META_SHA" ] || extras+=(-H "x-amz-meta-sha256: $META_SHA")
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

# --- Cópia fora da VPS (banco-na-vps BV-B5, D181..D188) -------------------------------------------------------------

# O bucket de fora (COPIA_EXTERNA_*, o segredos/genesis-copia-externa.env; o Backblaze B2 pelo S3), tudo cifrado aqui
# com o `age` e a chave pública do dono (a privada nunca fica na VPS):
#   diarios/AAAA-MM-DD/<banco>.<conjunto>.dump.age e, por último, diarios/AAAA-MM-DD/manifesto.json.age (sem ele, o dia
#     não está completo). O <conjunto> vem do manifesto daqui e da chave pública: um dia refeito (`backup agora`) ou
#     recifrado (chave trocada) tem nomes novos, e só o manifesto, no fim, troca um pelo outro: uma recópia interrompida
#     nunca estraga a que já estava lá;
#   mensais/AAAA-MM/...            os mesmos arquivos, da primeira cópia do mês que saiu com a chave pública de agora;
#   arquivos/<impressão>/emp/...<nome>.age   os arquivos da API (menos os relatórios exportados), só os novos, numa pasta
#     por chave pública (a impressão dela): com outra chave, todos vão de novo;
#   conferencia/...                o arquivo pequeno do `testar`.
# Nenhum caminho apaga nada lá (o `s3` recusa um DELETE para esse bucket): quem apaga é o ciclo de vida do B2.
# O que já foi (e com que conteúdo) não se pergunta ao bucket de fora, que quem tiver a chave dele escreve: está no
# registro (REGISTRO_EXTERNO, no bucket da VPS; D189), conferido a cada rodada com a lista de todas as versões de lá.
EXTERNA_DIARIOS=diarios
EXTERNA_MENSAIS=mensais
EXTERNA_ARQUIVOS=arquivos
EXTERNA_CONFERENCIA=conferencia
ESTADO_EXTERNO=$PREFIXO/copia-externa.json
REGISTRO_EXTERNO=$PREFIXO/copia-externa-registro.tsv
# Por rodada, quantas cópias antigas baixa e compara com o registro: uma mensal e estes arquivos (rodízio, D189).
EXTERNA_RODIZIO_ARQUIVOS=20
# Aviso de espaço (D186): o B2 é grátis até 10 GB, contando as versões antigas e as ocultas.
EXTERNA_AVISO_BYTES=8000000000
# Aviso sem cópia nova há mais que isto (48 h), e o lembrete do ensaio (~3 meses, D187; bem menos que os 180 dias em que
# o que alguém ocultar ou trocar em mensais/ e arquivos/ ainda se recupera, D189).
EXTERNA_AVISO_SEGUNDOS=172800
EXTERNA_ENSAIO_SEGUNDOS=7948800
# Um pedido leva no pior caso 25 min (a última tentativa começa até os 10 min e dura até 15), abaixo dos 30 do `saude`;
# um que não anda (menos de 1 KB/s por 2 min) cai antes.
EXTERNA_TETO_CURL=(--max-time 900 --retry-max-time 600 --speed-limit 1024 --speed-time 120)
# A cópia agendada: de hora em hora até dar certo, no máximo 3 h por rodada, fora das 17h à meia-noite (D182).
EXTERNA_INTERVALO=3600
EXTERNA_RODADA=10800
# O que a rodada agendada pode passar do limite dela antes de ser encerrada (menos que os 15 min antes do backup).
EXTERNA_FOLGA=600
# Por quanto tempo o `estado` repete o aviso de cópias que sumiram lá fora (30 dias).
EXTERNA_ALERTA_SEGUNDOS=2592000
# A marca dos bancos do ensaio (D187): só os que a têm são apagados.
MARCA_ENSAIO='genesis-backup: ensaio da copia fora da VPS (banco temporario; pode apagar)'

# impressao CHAVE_PÚBLICA: 16 dígitos que dizem, lá fora, com qual chave pública uma cópia foi fechada.
impressao() { printf '%s' "$1" | sha256sum | cut -c1-16; }

# cabecalho ARQUIVO NOME: o valor de um cabeçalho HTTP guardado (o último, sem diferenciar maiúsculas).
cabecalho() {
  tr -d '\r' <"$1" | awk -v n="$2:" 'tolower(substr($0, 1, length(n))) == n { v = substr($0, length(n) + 1); sub(/^ */, "", v) } END { print v }'
}

# situacao_externa: EXTERNA_SITUACAO = desligada (nenhuma COPIA_EXTERNA_*), incompleta (o motivo em MOTIVO_EXTERNA, sem
# valor nenhum) ou configurada (e então as variáveis EXTERNA_* do bucket). A região sai do endpoint do B2 quando falta.
situacao_externa() {
  local v
  EXTERNA_SITUACAO=desligada MOTIVO_EXTERNA='' EXTERNA_BASE=''
  [ -n "${COPIA_EXTERNA_ENDPOINT:-}${COPIA_EXTERNA_BUCKET:-}${COPIA_EXTERNA_CHAVE_ID:-}${COPIA_EXTERNA_CHAVE_SECRETA:-}${COPIA_EXTERNA_DESTINATARIO:-}" ] ||
    return 0
  EXTERNA_SITUACAO=incompleta
  for v in COPIA_EXTERNA_ENDPOINT COPIA_EXTERNA_BUCKET COPIA_EXTERNA_CHAVE_ID COPIA_EXTERNA_CHAVE_SECRETA \
    COPIA_EXTERNA_DESTINATARIO; do
    [ -n "${!v:-}" ] || {
      MOTIVO_EXTERNA="falta a variável $v no genesis-copia-externa.env"
      return 0
    }
  done
  # Só https; o http é só do teste local (COPIA_EXTERNA_PERMITIR_HTTP=1, um S3 na rede dos containers).
  local re='^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$'
  [ "${COPIA_EXTERNA_PERMITIR_HTTP:-}" != 1 ] || re='^https?://[A-Za-z0-9.-]+(:[0-9]+)?/?$'
  if ! [[ $COPIA_EXTERNA_ENDPOINT =~ $re ]]; then
    MOTIVO_EXTERNA='COPIA_EXTERNA_ENDPOINT fora do formato https://s3.<região>.backblazeb2.com'
  elif ! [[ $COPIA_EXTERNA_BUCKET =~ ^[A-Za-z0-9][A-Za-z0-9.-]{1,61}[A-Za-z0-9]$ ]]; then
    MOTIVO_EXTERNA='COPIA_EXTERNA_BUCKET fora do formato de nome de bucket'
  elif ! [[ $COPIA_EXTERNA_CHAVE_ID =~ ^[A-Za-z0-9._-]+$ && $COPIA_EXTERNA_CHAVE_SECRETA =~ ^[A-Za-z0-9+/=_-]+$ ]]; then
    MOTIVO_EXTERNA='COPIA_EXTERNA_CHAVE_ID ou COPIA_EXTERNA_CHAVE_SECRETA com caracteres fora do esperado (espaço, aspas?)'
  elif ! [[ $COPIA_EXTERNA_DESTINATARIO =~ ^age1[0-9a-z]{58}$ ]]; then
    MOTIVO_EXTERNA='COPIA_EXTERNA_DESTINATARIO não é uma chave pública do age (age1...)'
  else
    EXTERNA_REGIAO=${COPIA_EXTERNA_REGIAO:-}
    [ -n "$EXTERNA_REGIAO" ] ||
      EXTERNA_REGIAO=$(sed -n 's|^https://s3\.\([a-z0-9-]*\)\.backblazeb2\.com/*$|\1|p' <<<"$COPIA_EXTERNA_ENDPOINT")
    if ! [[ $EXTERNA_REGIAO =~ ^[A-Za-z0-9-]+$ ]]; then
      MOTIVO_EXTERNA='falta a variável COPIA_EXTERNA_REGIAO no genesis-copia-externa.env (ou ela está fora do formato)'
    else
      EXTERNA_SITUACAO=configurada
      EXTERNA_ENDPOINT=${COPIA_EXTERNA_ENDPOINT%/}
      EXTERNA_BASE=$(url_do_bucket "$EXTERNA_ENDPOINT" "$COPIA_EXTERNA_BUCKET" true)
      IMPRESSAO=$(impressao "$COPIA_EXTERNA_DESTINATARIO")
    fi
  fi
}

exigir_externa() {
  situacao_externa
  case "$EXTERNA_SITUACAO" in
    configurada) ;;
    desligada) erro "a cópia fora da VPS não está configurada (na VPS: implantar.sh copia-externa configurar; README › Cópia fora da VPS)." ;;
    *) erro "a cópia fora da VPS está mal configurada: $MOTIVO_EXTERNA." ;;
  esac
}

# isolar_externa PASTA: esta execução com pastas próprias dentro de /trabalho e do tmpfs (os nomes fixos das listagens,
# das respostas do curl e das credenciais não colidem com os de um backup ao mesmo tempo, que também apaga os .dump
# soltos de /trabalho). A trava e o batimento continuam os do container. As pastas somem no fim, também com erro ou
# INT, TERM e HUP; o que um SIGKILL deixar em /trabalho/externa sai no começo da próxima (ou quando o container sobe).
isolar_externa() {
  umask 077
  # Estes dois são do container inteiro: o diário do registro (fica no volume, também se o processo morrer) e a trava.
  REGISTRO_DIARIO=$TRABALHO/registro-da-copia.diario
  TRAVA_DA_COPIA=$TMP_BACKUP/genesis-backup.trava-externa
  TRABALHO_EXTERNO=$TRABALHO/$1
  TMP_EXTERNO=$TMP_BACKUP/$1
  trap 'rm -rf "$TRABALHO_EXTERNO" "$TMP_EXTERNO"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  rm -rf "$TRABALHO_EXTERNO" "$TMP_EXTERNO"
  mkdir -p "$TRABALHO_EXTERNO" "$TMP_EXTERNO"
  TRABALHO=$TRABALHO_EXTERNO
  TMP_BACKUP=$TMP_EXTERNO
  CURL_CFG=$TMP_BACKUP/curl
  CURL_CFG_EXTERNA=$TMP_BACKUP/curl-externa
}

preparar_externa() {
  gravar_credencial "$COPIA_EXTERNA_CHAVE_ID" "$COPIA_EXTERNA_CHAVE_SECRETA" "$CURL_CFG_EXTERNA"
}

# na_externa COMANDO...: como o na_origem, com o bucket de fora.
na_externa() {
  local BASE=$EXTERNA_BASE REGIAO=$EXTERNA_REGIAO CURL_CFG=$CURL_CFG_EXTERNA ENDPOINT=$EXTERNA_ENDPOINT
  local PARAMETRO_VERSAO=versionId
  "$@"
}

# pedir_externo MÉTODO CHAVE SAÍDA [argumentos do curl...]: um pedido a um objeto de fora, com o corpo (ou, no HEAD, os
# cabeçalhos) no arquivo SAÍDA. Falha com o código HTTP em $CODIGO_BUCKET (000 = sem resposta) e o motivo em
# $MOTIVO_BUCKET. Com CONSULTA_EXTERNA, a consulta da URL (versionId=...). Um batimento antes e outro depois.
pedir_externo() {
  local metodo=$1 chave=$2 saida=$3 codigo erro=$TMP_BACKUP/genesis-backup.erro-curl
  shift 3
  MOTIVO_BUCKET=''
  batimento
  if codigo=$(na_externa s3 "$metodo" "$(uri_chave "$chave")" "${CONSULTA_EXTERNA:-}" "$@" \
    -o "$saida" -w '%{http_code}' 2>"$erro"); then
    CODIGO_BUCKET=$codigo
    rm -f "$erro"
    batimento
    return 0
  fi
  # Um 2xx que falhou é a transferência que caiu no meio.
  [[ ${codigo:-000} != 2?? ]] || codigo=000
  CODIGO_BUCKET=${codigo:-000}
  na_externa motivo_falha "$CODIGO_BUCKET" "$saida" "$erro"
  rm -f "$saida" "$erro"
  batimento
  return 1
}

# enviar_externo ARQUIVO CHAVE [cabeçalhos do curl...]: o PUT com o sha256 de verdade na assinatura (com -T, o curl
# assina UNSIGNED-PAYLOAD) e o Content-MD5 (um bucket com Object Lock o exige): o que chega diferente é recusado. A
# versão e o ETag que o bucket deu em $VERSAO_FORA e $ETAG_FORA. A tentativa vai para o registro antes do envio: um
# envio que chega lá sem a resposta voltar não parece coisa de outra pessoa.
enviar_externo() {
  local arquivo=$1 chave=$2 r=0 cab=$TRABALHO/envio.cab md5
  shift 2
  md5=$(md5sum "$arquivo" | cut -c1-32)
  VERSAO_FORA=- ETAG_FORA=$md5
  registrar T "$chave" "$md5"
  pedir_externo PUT "$chave" "$TRABALHO/envio.xml" -T "$arquivo" -D "$cab" \
    -H "x-amz-content-sha256: $(sha256sum "$arquivo" | cut -d' ' -f1)" -H "Content-MD5: $(md5_base64 "$arquivo")" "$@" || r=$?
  if [ "$r" = 0 ]; then
    versao_da_resposta "$cab"
    [ "$ETAG_FORA" = "$md5" ] || registrar T "$chave" "$ETAG_FORA" "$VERSAO_FORA"
    [ "${BYTES_FORA:-null}" = null ] || BYTES_FORA=$((BYTES_FORA + $(stat -c %s "$arquivo")))
  fi
  rm -f "$TRABALHO/envio.xml" "$cab"
  return "$r"
}

# versao_da_resposta CABEÇALHOS: o x-amz-version-id e o ETag de uma resposta em $VERSAO_FORA (`-` = não veio) e
# $ETAG_FORA (sem ele, fica o que estava).
versao_da_resposta() {
  local v
  v=$(cabecalho "$1" x-amz-version-id)
  VERSAO_FORA=-
  [[ ! $v =~ ^[[:graph:]]+$ ]] || [ "$v" = null ] || VERSAO_FORA=$v
  v=$(cabecalho "$1" etag | tr -d '"')
  [[ ! $v =~ ^[[:graph:]]+$ ]] || ETAG_FORA=$v
}

# falha_externa MENSAGEM: conta e registra uma falha da rodada (sem as chaves, se o servidor as repetiu). $CODIGO_BUCKET
# diz de quem foi: o código HTTP do bucket de fora, `vps` (o bucket daqui não respondeu) ou vazio (o conteúdo: um dump
# ou um arquivo estragado). Uma falha não para os outros; param a rodada, com o motivo em $PARADA: a chave recusada ou o
# limite de espaço (401, 403), o bucket que não existe e três falhas seguidas do serviço (rede, 429, 5xx, ou o bucket
# da VPS fora do ar). As de conteúdo não contam: elas se repetem em toda rodada e deixariam o resto para trás.
falha_externa() {
  local motivo
  motivo=$(sem_chaves "$1")
  case "$CODIGO_BUCKET" in
    401 | 403) motivo+=" (chave recusada ou limite do Backblaze: confira com implantar.sh copia-externa testar)" ;;
  esac
  FALHAS_EXTERNA=$((FALHAS_EXTERNA + 1))
  [ -n "$PRIMEIRO_MOTIVO" ] || PRIMEIRO_MOTIVO=$motivo
  log "cópia fora da VPS: FALHOU $motivo"
  case "$CODIGO_BUCKET" in
    401 | 403) PARADA=$motivo ;;
    000 | 429 | 5??) SEGUIDAS=$((SEGUIDAS + 1)) ;;
    vps)
      SEGUIDAS=$((SEGUIDAS + 1))
      # O bucket daqui no ar: eram aqueles objetos (o disco), não o serviço.
      if [ "$SEGUIDAS" -ge 3 ] && s3 HEAD '' '' -I --max-time 60 -o /dev/null >/dev/null 2>&1; then SEGUIDAS=0; fi
      ;;
  esac
  [[ $motivo != *NoSuchBucket* ]] || PARADA=$motivo
  [ "$SEGUIDAS" -lt 3 ] || PARADA=$motivo
}

# parar_externa: a rodada tem de parar (uma falha que se repetiria em tudo, ou o teto de tempo), entre um arquivo e outro.
parar_externa() {
  [ -z "$PARADA" ] || return 0
  [ -z "$LIMITE_EXTERNO" ] || [ "$(date +%s)" -lt "$LIMITE_EXTERNO" ] || {
    PARADA='o teto de tempo da rodada acabou; a próxima continua de onde parou'
    [ -n "$PRIMEIRO_MOTIVO" ] || PRIMEIRO_MOTIVO=$PARADA
    log "cópia fora da VPS: $PARADA"
    return 0
  }
  return 1
}

cifrar() { # arquivo saída
  age -r "$COPIA_EXTERNA_DESTINATARIO" -o "$2" "$1" 2>"$TMP_BACKUP/age.erro" || {
    MOTIVO_BUCKET="age: $(tail -n 1 "$TMP_BACKUP/age.erro" | cut -c1-200)"
    CODIGO_BUCKET=''
    rm -f "$2"
    return 1
  }
}

# tamanho_cifrado: "chave<TAB>tamanho cifrado" de cada "tamanho<TAB>chave" (o formato do listar_objetos) da entrada: um
# destinatário X25519 dá 184 bytes de cabeçalho mais 16 por bloco de 64 KiB (o arquivo vazio também tem um bloco).
tamanho_cifrado() {
  awk '{
    t = index($0, "\t"); n = substr($0, 1, t - 1) + 0; b = int((n + 65535) / 65536); if (b < 1) b = 1
    printf "%s\t%.0f\n", substr($0, t + 1), n + 184 + 16 * b
  }'
}

# arquivos_da_api: da listagem de emp/, fora os relatórios exportados (vencem em 7 dias e se refazem) e as "pastas".
arquivos_da_api() { awk '{ c = substr($0, index($0, "\t") + 1) } c !~ /^[^\/]+\/[^\/]+\/relatorios\// && c !~ /\/$/'; }

# chaves_seguras PREFIXO [versoes]: de "tamanho<TAB>chave" (as listagens; com `versoes`, "tamanho<TAB>versão<TAB>chave"), só
# as chaves no formato da API, emp/<código>/..., depois do PREFIXO e antes do .age (os dois tirados na saída), em
# "chave<TAB>tamanho[<TAB>versão]". Um trecho `.`, `..` ou vazio (ou um TAB) é recusado: quem tem a chave do Backblaze
# poderia, com ele, gravar fora de emp/ no baixar-arquivos.
chaves_seguras() {
  awk -v p="$1" -v a="$PREFIXO_API/" -v com_versao="${2:+1}" '{
    t = index($0, "\t"); tamanho = substr($0, 1, t - 1); c = substr($0, t + 1); v = ""
    if (com_versao) { t = index(c, "\t"); v = "\t" substr(c, 1, t - 1); c = substr(c, t + 1) }
    if (substr(c, 1, length(p)) != p || c !~ /\.age$/) next
    c = substr(c, length(p) + 1, length(c) - length(p) - 4)
    if (index(c, a) != 1 || substr(c, length(a) + 1) !~ /^[0-9]+\// || c ~ /(^|\/)(\.|\.\.)?(\/|$)/ || c ~ /\t/) next
    printf "%s\t%s%s\n", c, tamanho, v
  }'
}

# --- Cópia fora da VPS: o registro do que foi enviado (D189) ---------------------------------------------------------

# Uma linha por fato, com 8 campos separados por TAB (`-` = vazio): tipo, chave, ETag, versão, sha256 do cifrado, origem,
# tamanho e data (UTC). A primeira linha do arquivo guardado é `B<TAB>endereço/bucket`: o registro de outro bucket não vale.
# Tipos: T = ia ser enviado; E = enviado e em ordem; H = já estava lá quando o registro nasceu (não se confia nele, só não
# é novidade); C = conferido no rodízio; I = não conferiu no rodízio (não vale mais); A = já avisado. A origem de um dump é o
# sha256 dele aberto; a de um manifesto, <sha256 do manifesto da VPS>/<impressão>/<conjunto>/<número de bancos>.
# O registro fica no bucket da VPS (a chave do Backblaze não chega nele). O que muda durante a rodada vai também para o
# diário, no volume /trabalho: uma rodada morta no meio não esquece o que enviou.
REGISTRO=''

registrar() { # tipo chave [etag] [versão] [sha256] [origem] [tamanho]
  [ -n "$REGISTRO" ] || return 0
  # Já na tentativa: um envio que chega lá sem a resposta voltar (ou sem a conferência) também troca o que há lá fora.
  [ "$1" != T ] || printf '%s\n' "$2" >>"$ENVIADOS"
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "${3:--}" "${4:--}" "${5:--}" "${6:--}" "${7:-0}" "$(agora_utc)" |
    tee -a "$REGISTRO" >>"$REGISTRO_DIARIO"
}

# registrar_envio CHAVE SHA256_CIFRADO ORIGEM TAMANHO: o objeto que acabou de chegar em ordem (a versão do último
# enviar_externo ou versao_da_resposta). O que não é arquivo de empresa passa a valer já nesta rodada. $VALIDOS continua
# com o envio de antes: a chave já está em $ENVIADOS, e o rodízio desta rodada não a compara com o sha256 antigo.
registrar_envio() {
  registrar E "$1" "$ETAG_FORA" "$VERSAO_FORA" "$2" "$3" "$4"
  [[ $1 == "$EXTERNA_ARQUIVOS"/* ]] || printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "$(agora_utc)" >>"$VALIDOS.dumps"
}

# cruzar_registro LISTA REGISTRO VALIDOS ALERTAS: a lista de todas as versões de fora (do listar_versoes) contra o registro,
# os dois em ordem de chave (lidos juntos: só uma chave por vez na memória). Na saída, o registro sem o que já venceu.
# Em VALIDOS, "chave, sha256, origem, tamanho lá fora, última conferência, tamanho enviado" dos objetos cuja versão atual é
# a que esta VPS enviou.
# Em ALERTAS, "tipo, chave, versão" do que ela não fez:
#   trocada  = versão nova de uma chave que ela enviou (outro conteúdo, ou o mesmo regravado mais de 1 h depois);
#   oculta   = marca de exclusão antes do prazo do ciclo de vida (diarios/ 30 dias, mensais/ 365, com 1 de folga;
#              arquivos/ nunca);
#   estranha = objeto (ou marca) com um nome que ela nunca gravou, como um mês futuro;
#   sumiu    = o que ela enviou não está mais em versão nenhuma, sem ter vencido.
cruzar_registro() {
  LC_ALL=C awk -F'\t' -v OFS='\t' -v reg="$2" -v validos="$3" -v alertas="$4" -v agora="$(agora_utc)" \
    -v diarios="$EXTERNA_DIARIOS/" -v mensais="$EXTERNA_MENSAIS/" -v conferencia="$EXTERNA_CONFERENCIA/" '
    function seg(d,   a, m) {
      a = substr(d, 1, 4) + 0; m = substr(d, 6, 2) + 0
      if (m <= 2) { a--; m += 12 }
      return (365 * a + int(a / 4) - int(a / 100) + int(a / 400) + int((153 * (m - 3) + 2) / 5) + substr(d, 9, 2)) * 86400 \
        + substr(d, 12, 2) * 3600 + substr(d, 15, 2) * 60 + substr(d, 18, 2)
    }
    function prazo(c) { return index(c, diarios) == 1 ? 29 * 86400 : index(c, mensais) == 1 ? 364 * 86400 : -1 }
    function ler() {
      tem = ((getline linha <reg) > 0)
      if (tem) { split(linha, r, "\t"); chave_reg = r[2] "" }
    }
    # As linhas do registro da chave c.
    function grupo(c,   s) {
      nl = 0; ue = 0; uc = 0; ui = 0; nb = 0
      split("", tv); split("", te); split("", base)
      while (tem && chave_reg == c) {
        nl++; L[nl] = linha; LT[nl] = r[1]; LE[nl] = r[3]; LV[nl] = r[4]; s = seg(r[8]); LS[nl] = s
        if (r[1] == "E") { ue = nl; uc = 0; ui = 0; e_etag = r[3]; e_versao = r[4]; e_sha = r[5]; e_origem = r[6]; e_tamanho = r[7]; conferida = r[8] }
        if (r[1] == "C") { uc = nl; conferida = r[8] }
        if (r[1] == "I") ui = nl
        if (r[1] != "C" && r[1] != "I" && r[4] != "-") tv[r[4]] = 1
        if (r[1] ~ /^[ETH]$/) {
          base[++nb] = s
          if (r[3] != "-" && (!(r[3] in te) || s > te[r[3]])) te[r[3]] = s
        }
        ler()
      }
    }
    function avisar(tipo, c, v) { print tipo, c, v >alertas }
    # Fecha a chave c: a última enviada ainda existe? E o que fica no registro.
    function fechar(c,   i, p, fica) {
      p = prazo(c)
      if (ue && !ui && !(e_versao == "-" ? (e_etag in ha_etag) : (e_versao in ha)) && (p < 0 || seg(agora) - LS[ue] < p)) avisar("sumiu", c, "-")
      for (i = 1; i <= nl; i++) {
        if (LT[i] == "T") fica = (LE[i] in ha_etag) || seg(agora) - LS[i] < 172800
        else if (LT[i] == "C") fica = (i == uc)
        else if (LT[i] == "I") fica = (i == ui)
        else fica = LV[i] == "-" ? (LE[i] in ha_etag) : (LV[i] in ha)
        if (fica) print L[i]
      }
    }
    function limpar() { split("", ha); split("", ha_etag) }
    BEGIN { printf "" >validos; printf "" >alertas; ler() }
    index($1, conferencia) == 1 { next }
    {
      c = $1 ""
      if (!aberta || c != atual) {
        if (aberta) fechar(atual)
        limpar()
        while (tem && chave_reg < c) { k = chave_reg; grupo(k); fechar(k) }
        grupo(c); atual = c; aberta = 1
      }
      quando = seg($6)
      ha[$2] = 1
      if ($4 == "Version") ha_etag[$7] = 1
      if (!($2 in tv)) {
        if ($4 == "Version") {
          if (!($7 != "" && ($7 in te) && quando <= te[$7] + 3600)) avisar(nl ? "trocada" : "estranha", c, $2)
        } else {
          desde = -1
          for (i = 1; i <= nb; i++) if (base[i] <= quando + 300 && base[i] > desde) desde = base[i]
          if (desde >= 0 && prazo(c) >= 0 && quando - desde >= prazo(c)) print "H", c, "-", $2, "-", "-", 0, substr($6, 1, 19) "Z"
          else avisar(nl ? "oculta" : "estranha", c, $2)
        }
      }
      if ($3 == "true" && $4 == "Version" && ue && !ui && (e_versao == "-" ? $7 == e_etag : $2 == e_versao))
        print c, e_sha, e_origem, $5, conferida, e_tamanho >validos
    }
    END {
      if (aberta) fechar(atual)
      limpar()
      while (tem) { k = chave_reg; grupo(k); fechar(k) }
    }' "$1"
}

# abrir_registro: o registro desta VPS (o do bucket daqui mais o diário de uma rodada que parou no meio) conferido com a
# lista de todas as versões lá fora. Deixa o registro da rodada em $REGISTRO, o que vale em $VALIDOS (e o que não é
# arquivo de empresa em $VALIDOS.dumps), o que ninguém daqui fez em $ALERTAS_REGISTRO (já dito por alertar_sumico), a soma
# de todas as versões em $BYTES_FORA, e vazios o $ENVIADOS (as chaves que a rodada enviar ou tentar) e o $AVISADAS (as
# que ela avisar). Sem registro (a primeira rodada, a VPS refeita, outro bucket), o que já está lá entra como herdado: não
# vira aviso, mas também não vale, e vai de novo ($REGISTRO_NASCEU = 1). Falha com $MOTIVO_BUCKET e $CODIGO_BUCKET.
abrir_registro() {
  local lista=$TRABALHO/versoes.lst guardado=$TRABALHO/registro.guardado novo=$TRABALHO/registro.novo r=0 origem n tipo frase
  ALVO_REGISTRO=$EXTERNA_ENDPOINT/$COPIA_EXTERNA_BUCKET REGISTRO_NASCEU=''
  batimento
  if ! na_externa listar_versoes '' >"$lista.bruta" 2>/dev/null; then
    CODIGO_BUCKET=$(sed -n 's/^HTTP \([0-9]*\).*/\1/p' <<<"$MOTIVO_BUCKET")
    CODIGO_BUCKET=${CODIGO_BUCKET:-000}
    MOTIVO_BUCKET="a lista do que há lá fora: $MOTIVO_BUCKET"
    return 1
  fi
  # Daqui em diante, um passo que falhe (o disco cheio) para a rodada: um registro pela metade acusaria tudo.
  CODIGO_BUCKET='' MOTIVO_BUCKET='o registro das cópias não pôde ser montado em /trabalho (disco cheio?)'
  desfazer_entidades <"$lista.bruta" | LC_ALL=C sort -s -t $'\t' -k1,1 >"$lista" || return 1
  rm -f "$lista.bruta"
  baixar_objeto "$REGISTRO_EXTERNO" "$guardado" || r=$?
  if [ "$r" = 1 ]; then
    CODIGO_BUCKET=vps
    MOTIVO_BUCKET="o registro das cópias no bucket da VPS: $MOTIVO_BUCKET"
    return 1
  fi
  CODIGO_BUCKET='' MOTIVO_BUCKET='o registro das cópias não pôde ser montado em /trabalho (disco cheio?)'
  : >"$novo" || return 1
  n=0
  for origem in "$guardado" "$REGISTRO_DIARIO"; do
    [ -f "$origem" ] && [ "$(head -n 1 "$origem")" = "B"$'\t'"$ALVO_REGISTRO" ] || continue
    n=$((n + 1))
    # Uma linha cortada (o processo morreu gravando) não tem os 8 campos.
    awk -F'\t' 'NR > 1 && NF == 8' "$origem" >>"$novo" || return 1
  done
  if [ "$n" = 0 ]; then
    REGISTRO_NASCEU=1
    [ "$(jq -r '.registro // 0' <<<"$ESTADO_ANTES")" = 0 ] ||
      alertar_sumico "o registro do que foi enviado sumiu do bucket da VPS (tudo vai de novo)"
    awk -F'\t' -v OFS='\t' -v p="$EXTERNA_CONFERENCIA/" 'index($1, p) != 1 {
      print "H", $1, ($7 == "" ? "-" : $7), $2, "-", "-", $5, substr($6, 1, 19) "Z" }' "$lista" >"$novo" || return 1
    [ ! -s "$novo" ] || log "cópia fora da VPS: ATENÇÃO: já havia $(grep -c . "$novo") versão(ões) lá fora de antes do registro desta VPS: ela não as confere, e envia de novo o que tem aqui (normal numa VPS refeita)"
    { printf 'B\t%s\n' "$ALVO_REGISTRO" && cat "$novo"; } >"$REGISTRO_DIARIO.novo" &&
      mv -f "$REGISTRO_DIARIO.novo" "$REGISTRO_DIARIO" || return 1
  elif [ ! -f "$REGISTRO_DIARIO" ] || [ "$(head -n 1 "$REGISTRO_DIARIO")" != "B"$'\t'"$ALVO_REGISTRO" ]; then
    printf 'B\t%s\n' "$ALVO_REGISTRO" >"$REGISTRO_DIARIO" || return 1
  elif [ -n "$(tail -c 1 "$REGISTRO_DIARIO")" ]; then
    echo >>"$REGISTRO_DIARIO"
  fi
  LC_ALL=C sort -s -t $'\t' -k2,2 "$novo" >"$guardado" || return 1
  VALIDOS=$TRABALHO/validos.lst ALERTAS_REGISTRO=$TRABALHO/alertas.lst ENVIADOS=$TRABALHO/enviados.lst
  AVISADAS=$TRABALHO/avisadas.lst
  : >"$ENVIADOS" && : >"$AVISADAS" || return 1
  cruzar_registro "$lista" "$guardado" "$VALIDOS" "$ALERTAS_REGISTRO" >"$TRABALHO/registro.tsv" || return 1
  REGISTRO=$TRABALHO/registro.tsv
  awk -v p="$EXTERNA_ARQUIVOS/" 'index($0, p) != 1' "$VALIDOS" >"$VALIDOS.dumps" || return 1
  BYTES_FORA=$(awk -F'\t' '{ s += $5 } END { printf "%.0f\n", s }' "$lista")
  rm -f "$lista" "$guardado" "$novo"
  while IFS='|' read -r tipo frase; do
    n=$(awk -F'\t' -v t="$tipo" '$1 == t && !($2 in visto) { visto[$2] = 1; n++ } END { print n + 0 }' "$ALERTAS_REGISTRO")
    # Os nomes vêm do bucket de fora: só letras, números e ./_- chegam ao log e ao estado.
    [ "$n" = 0 ] || alertar_sumico "$n $frase ($(awk -F'\t' -v t="$tipo" '$1 == t && !($2 in visto) { visto[$2] = 1; if (++n <= 2) print substr($2, 1, 90) }' "$ALERTAS_REGISTRO" |
      LC_ALL=C tr -c 'A-Za-z0-9./_\n-' '?' | tr '\n' ' ' | sed 's/ $//')$([ "$n" -le 2 ] || echo ' ...'))"
  done <<'FIM'
trocada|cópia(s) trocada(s) lá fora
oculta|cópia(s) ocultada(s) lá fora antes do prazo
estranha|objeto(s) lá fora que esta VPS não gravou
sumiu|cópia(s) sumiram lá fora
FIM
}

# fechar_registro: o registro da rodada no bucket da VPS, com o que foi avisado marcado (o mesmo não vira falha toda hora).
# Só depois de o aviso estar no estado: se a rodada morrer antes, a próxima avisa.
fechar_registro() {
  local chave versao
  while IFS=$'\t' read -r _ chave versao; do
    [ "$versao" = - ] || registrar A "$chave" - "$versao"
  done <"$ALERTAS_REGISTRO"
  { printf 'B\t%s\n' "$ALVO_REGISTRO" && cat "$REGISTRO"; } >"$REGISTRO.envio"
  if enviar "$REGISTRO.envio" "$REGISTRO_EXTERNO" text/tab-separated-values; then
    rm -f "$REGISTRO_DIARIO"
  else
    log "cópia fora da VPS: ATENÇÃO: o registro das cópias não foi gravado no bucket da VPS (fica no diário; a próxima rodada o leva)"
  fi
  rm -f "$REGISTRO.envio"
}

# conjunto_valido PASTA [SHA256_DO_MANIFESTO]: diarios/<dia> ou mensais/<mês> está lá fora inteiro (o manifesto e todos os
# dumps dele), como esta VPS enviou, e fechado com a chave pública de agora (e, com o sha256, é o do manifesto de hoje).
conjunto_valido() {
  awk -F'\t' -v p="$1/" -v imp="$IMPRESSAO" -v sha="${2:-}" '
    index($1, p) == 1 { nome = substr($1, length(p) + 1); if (nome == "manifesto.json.age") origem = $3; else dump[nome] = 1 }
    END {
      if (split(origem, o, "/") != 4 || o[2] != imp || (sha != "" && o[1] != sha)) exit 1
      for (nome in dump) if (index(nome, "." o[3] ".dump.age")) n++
      exit (n + 0 == o[4] + 0 ? 0 : 1)
    }' "$VALIDOS.dumps"
}

# nome_de_fora CHAVE: o nome que veio do bucket de fora, só com letras, números e ./_- (o que chega ao log e ao estado).
nome_de_fora() {
  LC_ALL=C tr -c 'A-Za-z0-9./_-' '?' <<<"$1" | cut -c1-120 | sed 's/?$//'
}

# marcar_diferente CHAVE: o que está lá fora não é o que foi enviado: um I no registro (não vale mais, e vai de novo) e a
# chave em $AVISADAS. 1 = já marcada nesta rodada.
marcar_diferente() {
  ! grep -qxF -- "$1" "$AVISADAS" || return 1
  printf '%s\n' "$1" >>"$AVISADAS"
  registrar I "$1"
}

# avisar_diferente CHAVE: marcar_diferente e o aviso. O ja_fora de uma mensal e o rodízio podem chegar à mesma chave: o
# aviso sai uma vez só na rodada.
avisar_diferente() {
  marcar_diferente "$1" || return 0
  alertar_sumico "a cópia $(nome_de_fora "$1") lá fora não é mais a que foi enviada"
}

# avisar_mexidas: logo depois do abrir_registro, antes de qualquer envio. O que está lá fora com um tamanho diferente do
# enviado (pela lista de versões; sem o tamanho no registro, não conta) foi mexido no lugar, sem versão nova: cada um
# ganha o I e sai de $VALIDOS (vai de novo já nesta rodada, se ainda está na VPS). Tem de ser antes dos envios: o reenvio
# põe por cima um do tamanho certo, e a rodada seguinte não teria como saber. Uma rodada morta no meio (o TERM do teto
# da rodada, a implantação, um SIGKILL) já deixou o aviso no log e o I no diário; e o I que ficou no diário vira aviso de
# novo aqui, porque o daquela rodada não chegou ao estado (se chegou e só o registro não foi gravado, avisa duas vezes).
# Esse I vira só aviso, sem outro I: o abrir_registro já o juntou ao registro, e um I novo ficaria depois do E do
# reenvio que aquela rodada fez (a cópia boa deixaria de valer e iria de novo à toa). O tamanho vem primeiro: a chave
# que está nas duas listas foi mexida de novo depois daquele reenvio, e ganha o I novo.
# As diárias ficam de fora do tamanho: não passam pelo rodízio, e só o ja_fora as olha, quando o dia é copiado de novo
# (aí a que não confere vai de novo, sem aviso); uma diária mexida no lugar num dia que já está lá não é vista.
avisar_mexidas() {
  local mexidas=$TRABALHO/mexidas.lst chave n=0 primeira=''
  awk -F'\t' -v d="$EXTERNA_DIARIOS/" 'index($1, d) != 1 && $6 != "" && $6 != "-" && $6 != "0" && $4 != $6 { print $1 }' \
    "$VALIDOS" >"$mexidas.tamanho"
  awk -F'\t' 'NR > 1 && NF == 8 && $1 == "I" { print $2 }' "$REGISTRO_DIARIO" | LC_ALL=C sort -u >"$mexidas"
  while IFS= read -r chave; do
    marcar_diferente "$chave" || continue
    n=$((n + 1))
    primeira=${primeira:-$chave}
  done <"$mexidas.tamanho"
  while IFS= read -r chave; do
    ! grep -qxF -- "$chave" "$AVISADAS" || continue
    printf '%s\n' "$chave" >>"$AVISADAS"
    n=$((n + 1))
    primeira=${primeira:-$chave}
  done <"$mexidas"
  if [ -s "$mexidas.tamanho" ]; then
    awk -F'\t' -v m="$mexidas.tamanho" 'BEGIN { while ((getline c <m) > 0) fora[c] = 1 } !($1 in fora)' "$VALIDOS" >"$VALIDOS.novo" &&
      mv -f "$VALIDOS.novo" "$VALIDOS"
    awk -F'\t' -v m="$mexidas.tamanho" 'BEGIN { while ((getline c <m) > 0) fora[c] = 1 } !($1 in fora)' "$VALIDOS.dumps" >"$VALIDOS.novo" &&
      mv -f "$VALIDOS.novo" "$VALIDOS.dumps"
  fi
  rm -f "$mexidas" "$mexidas.tamanho" "$VALIDOS.novo"
  case "$n" in
    0) ;;
    1) alertar_sumico "a cópia $(nome_de_fora "$primeira") lá fora não é mais a que foi enviada" ;;
    *) alertar_sumico "$n cópias lá fora não são mais as que foram enviadas ($(nome_de_fora "$primeira") ...)" ;;
  esac
}

# conferir_rodizio: a cada rodada, uma cópia mensal e alguns arquivos (os conferidos há mais tempo) voltam e são comparados
# com o sha256 do registro: o que se estragou ou mudou no próprio bucket, sem versão nova, também aparece.
# O que esta rodada enviou ou tentou enviar (a troca da chave de abrir, um mês refeito) fica para a próxima: lá fora já
# está o novo, e $VALIDOS ainda diz o de antes. O que ela já avisou ($AVISADAS) também fica: não é avisado duas vezes.
conferir_rodizio() {
  local lista=$TRABALHO/rodizio.lst volta=$TRABALHO/volta.age antigas=$TRABALHO/antigas.lst chave sha n=0
  : >"$lista"
  # As listas vazias (a rodada comum) não podem esvaziar o rodízio: por isso o getline, e não o NR == FNR.
  awk -F'\t' -v enviados="$ENVIADOS" -v avisadas="$AVISADAS" 'BEGIN {
    while ((getline c <enviados) > 0) fora[c] = 1
    while ((getline c <avisadas) > 0) fora[c] = 1
  } !($1 in fora)' "$VALIDOS" >"$antigas"
  awk -F'\t' -v p="$EXTERNA_MENSAIS/" 'index($1, p) == 1' "$antigas" | LC_ALL=C sort -t $'\t' -k5,5 | awk 'NR == 1' >>"$lista"
  awk -F'\t' -v p="$EXTERNA_ARQUIVOS/" 'index($1, p) == 1' "$antigas" | LC_ALL=C sort -t $'\t' -k5,5 |
    awk -v n="$EXTERNA_RODIZIO_ARQUIVOS" 'NR <= n' >>"$lista"
  while IFS=$'\t' read -r -u 3 chave sha _; do
    ! parar_externa || break
    if pedir_externo GET "$chave" "$volta"; then
      if [ "$(sha256sum "$volta" | cut -d' ' -f1)" = "$sha" ]; then
        registrar C "$chave"
        n=$((n + 1))
        rm -f "$volta"
        continue
      fi
    elif [ "$CODIGO_BUCKET" != 404 ]; then
      falha_externa "conferência de $chave: $MOTIVO_BUCKET"
      continue
    fi
    rm -f "$volta"
    avisar_diferente "$chave"
  done 3<"$lista"
  rm -f "$lista" "$antigas"
  [ "$n" = 0 ] || log "cópia fora da VPS: $n cópia(s) antiga(s) baixada(s) e conferida(s) com o registro"
}

# conferir_de_volta CHAVE SHA256: baixa o objeto de fora e compara (D187).
conferir_de_volta() {
  local volta=$TRABALHO/volta.age sha
  pedir_externo GET "$1" "$volta" || return 1
  sha=$(sha256sum "$volta" | cut -d' ' -f1)
  rm -f "$volta"
  [ "$sha" = "$2" ] || {
    CODIGO_BUCKET=''
    MOTIVO_BUCKET="o arquivo que voltou de $1 não é o que foi (sha256 diferente)"
    return 1
  }
}

# trazer_dump DIA BANCO MANIFESTO: o dump do bucket daqui em $TRABALHO/banco.dump, conferido com o manifesto do dia.
trazer_dump() {
  local claro=$TRABALHO/banco.dump r=0
  baixar_objeto "$PREFIXO/$1/$2.dump" "$claro" || r=$?
  if [ "$r" != 0 ]; then
    CODIGO_BUCKET=''
    [ "$r" = 2 ] || CODIGO_BUCKET=vps
    MOTIVO_BUCKET="$2 no bucket da VPS: ${MOTIVO_BUCKET:-o dump não existe}"
    return 1
  fi
  [ "$(sha256sum "$claro" | cut -d' ' -f1)" != "$(jq -r --arg b "$2" 'first(.bancos[] | select(.banco == $b)) | .sha256' "$3")" ] || return 0
  rm -f "$claro"
  CODIGO_BUCKET=''
  MOTIVO_BUCKET="$2: o dump da VPS não confere com o manifesto do dia"
  return 1
}

# ja_fora CHAVE SHA256_DO_DUMP: o dump cifrado já chegou inteiro lá fora, numa rodada que parou no meio? Só o que o registro
# diz que esta VPS enviou, baixado e conferido com o sha256 dele; deixa o arquivo em $TRABALHO/volta.age e o sha256 em
# $SHA_FORA. 1 = não está (ou não confere: vai de novo, e numa mensal é aviso, uma vez por rodada, porque o reenviado não
# passa pelo rodízio dela); 2 = o bucket de fora falhou.
ja_fora() {
  local volta=$TRABALHO/volta.age
  SHA_FORA=$(awk -F'\t' -v c="$1" -v o="$2" '$1 == c { s = ($3 == o) ? $2 : "" } END { print s }' "$VALIDOS.dumps")
  [ -n "$SHA_FORA" ] || return 1
  if ! pedir_externo GET "$1" "$volta"; then
    [ "$CODIGO_BUCKET" = 404 ] || return 2
    return 1
  fi
  [ "$(sha256sum "$volta" | cut -d' ' -f1)" != "$SHA_FORA" ] || return 0
  rm -f "$volta"
  [[ $1 != "$EXTERNA_MENSAIS"/* ]] || avisar_diferente "$1"
  return 1
}

# copiar_dia DIA MANIFESTO SHA256_DO_MANIFESTO DESTINOS: os dumps de um dia do bucket daqui: todos conferidos com o manifesto
# antes do primeiro envio (um dump estragado não gasta espaço lá fora a cada tentativa) e então, um por vez: cifra, envia,
# baixa de volta e compara, para cada destino (mensais/<mês>, diarios/<dia>). O que uma tentativa anterior já deixou inteiro lá
# não vai de novo. O manifesto por último (o mensal antes do diário: se algo falha, o dia inteiro fica pendente).
# 1 = falhou (o motivo em $MOTIVO_BUCKET); 3 = o tempo da rodada acabou.
copiar_dia() {
  local dia=$1 manifesto=$2 sha_manifesto=$3 destinos=$4 bancos banco arquivo conjunto esperado sha tamanho destino
  local itens='{}' prontos r claro=$TRABALHO/banco.dump cifrado=$TRABALHO/banco.dump.age externo=$TRABALHO/manifesto-externo.json
  jq -e '(.bancos | type == "array" and length > 0) and all(.bancos[]; (.banco | type == "string") and (.banco | test("^[a-z_][a-z0-9_]{0,62}$")))' \
    "$manifesto" >/dev/null 2>&1 || {
    CODIGO_BUCKET='' MOTIVO_BUCKET='o manifesto do dia não tem a lista de bancos esperada'
    return 1
  }
  bancos=$(jq -r '.bancos[].banco' "$manifesto")
  for banco in $bancos; do
    ! parar_externa || return 3
    batimento
    trazer_dump "$dia" "$banco" "$manifesto" || return 1
    rm -f "$claro"
  done
  conjunto=$(printf '%s %s' "$sha_manifesto" "$COPIA_EXTERNA_DESTINATARIO" | sha256sum | cut -c1-12)
  for banco in $bancos; do
    ! parar_externa || return 3
    batimento
    arquivo=$banco.$conjunto.dump.age
    esperado=$(jq -r --arg b "$banco" 'first(.bancos[] | select(.banco == $b)) | .sha256' "$manifesto")
    # Os dois destinos levam o mesmo arquivo cifrado: se ele já está num, é ele que vai para o outro.
    sha='' prontos=' '
    for destino in $destinos; do
      r=0
      ja_fora "$destino/$arquivo" "$esperado" || r=$?
      [ "$r" != 2 ] || {
        MOTIVO_BUCKET="$destino/$banco: $MOTIVO_BUCKET"
        rm -f "$cifrado"
        return 1
      }
      [ "$r" = 0 ] || continue
      if [ -z "$sha" ]; then
        sha=$SHA_FORA
        mv -f "$TRABALHO/volta.age" "$cifrado"
      fi
      [ "$sha" != "$SHA_FORA" ] || prontos+="$destino "
    done
    rm -f "$TRABALHO/volta.age"
    if [ -z "$sha" ]; then
      trazer_dump "$dia" "$banco" "$manifesto" || return 1
      cifrar "$claro" "$cifrado" || {
        rm -f "$claro"
        return 1
      }
      rm -f "$claro"
      sha=$(sha256sum "$cifrado" | cut -d' ' -f1)
    fi
    tamanho=$(stat -c %s "$cifrado")
    for destino in $destinos; do
      [[ $prontos != *" $destino "* ]] || continue
      enviar_externo "$cifrado" "$destino/$arquivo" -H 'Content-Type: application/octet-stream' &&
        conferir_de_volta "$destino/$arquivo" "$sha" || {
        MOTIVO_BUCKET="$destino/$banco: $MOTIVO_BUCKET"
        rm -f "$cifrado"
        return 1
      }
      registrar_envio "$destino/$arquivo" "$sha" "$esperado" "$tamanho"
    done
    rm -f "$cifrado"
    itens=$(jq -c --arg b "$banco" --arg a "$arquivo" --arg s "$sha" --argjson t "$tamanho" \
      '.[$b] = {arquivo: $a, sha256: $s, tamanho_bytes: $t}' <<<"$itens")
  done
  jq --argjson cifrados "$itens" '. + {cifrados: $cifrados}' "$manifesto" >"$externo"
  cifrar "$externo" "$externo.age" || return 1
  rm -f "$externo"
  sha=$(sha256sum "$externo.age" | cut -d' ' -f1)
  for destino in $destinos; do
    enviar_externo "$externo.age" "$destino/manifesto.json.age" -H 'Content-Type: application/octet-stream' &&
      conferir_de_volta "$destino/manifesto.json.age" "$sha" || {
      MOTIVO_BUCKET="$destino/manifesto.json: $MOTIVO_BUCKET"
      rm -f "$externo.age"
      return 1
    }
    registrar_envio "$destino/manifesto.json.age" "$sha" "$sha_manifesto/$IMPRESSAO/$conjunto/$(jq length <<<"$itens")" "$(stat -c %s "$externo.age")"
  done
  rm -f "$externo.age"
  log "cópia fora da VPS: dia $dia copiado e conferido ($(jq length <<<"$itens") banco(s), em $destinos)"
}

# copiar_dias: os dias completos (manifesto ok) que ainda estão na VPS e faltam lá fora, cujo manifesto mudou depois da
# cópia, que foram fechados com outra chave pública ou que não estão lá como foram enviados (conjunto_valido), do mais recente para o mais antigo (o de hoje primeiro: um dia
# estragado não o segura). O mês que falta, ou não vale mais, vai com o dia mais recente dele. Deixa em DIAS_PENDENTES os que não foram e em DIA_FORA o mais recente que está lá.
copiar_dias() {
  local dias dia manifesto=$TRABALHO/manifesto.json sha r destinos
  DIAS_PENDENTES='' DIA_FORA='' DIAS_COPIADOS=0
  dias=$(listar_dias) || {
    CODIGO_BUCKET=''
    falha_externa 'a lista de dias do bucket da VPS não veio'
    PARADA=$PRIMEIRO_MOTIVO
    return 0
  }
  for dia in $dias; do
    r=0
    baixar_objeto "$PREFIXO/$dia/manifesto.json" "$manifesto" || r=$?
    # Sem manifesto (r=2) ou com falha: o dia não está completo na VPS, nada a copiar.
    [ "$r" != 2 ] || continue
    if [ "$r" != 0 ]; then
      DIAS_PENDENTES+=" $dia"
      CODIGO_BUCKET=vps
      falha_externa "dia $dia: o manifesto no bucket da VPS: $MOTIVO_BUCKET"
      continue
    fi
    jq -e '.status == "ok"' "$manifesto" >/dev/null 2>&1 || continue
    if parar_externa; then
      DIAS_PENDENTES+=" $dia"
      continue
    fi
    sha=$(sha256sum "$manifesto" | cut -d' ' -f1)
    destinos=''
    conjunto_valido "$EXTERNA_DIARIOS/$dia" "$sha" || destinos=$EXTERNA_DIARIOS/$dia
    conjunto_valido "$EXTERNA_MENSAIS/${dia%-*}" || destinos="$EXTERNA_MENSAIS/${dia%-*}${destinos:+ $destinos}"
    if [ -z "$destinos" ]; then
      DIA_FORA=${DIA_FORA:-$dia}
      continue
    fi
    r=0
    copiar_dia "$dia" "$manifesto" "$sha" "$destinos" || r=$?
    if [ "$r" = 0 ]; then
      DIA_FORA=${DIA_FORA:-$dia}
      DIAS_COPIADOS=$((DIAS_COPIADOS + 1))
      SEGUIDAS=0
    else
      DIAS_PENDENTES+=" $dia"
      # 3 = o tempo acabou no meio do dia (o parar_externa já registrou): o que já foi fica, e a próxima continua dali.
      [ "$r" = 3 ] || falha_externa "dia $dia: $MOTIVO_BUCKET"
    fi
  done
  rm -f "$manifesto" "$TRABALHO"/banco.dump* "$TRABALHO"/manifesto-externo.json* "$TRABALHO"/volta.*
}

# copiar_arquivo_externo CHAVE TAMANHO_CIFRADO: um arquivo de emp/ para arquivos/<impressão>/<chave>.age, com o Content-Type e o
# sha256 originais nos metadados (o baixar-arquivos os devolve). 2 = apagado na VPS depois da listagem.
copiar_arquivo_externo() {
  local chave=$1 previsto=$2 claro=$TRABALHO/arquivo cifrado=$TRABALHO/arquivo.age cab=$TRABALHO/arquivo.cab codigo r=0
  local erro=$TMP_BACKUP/genesis-backup.erro-curl
  local -a extras
  CODIGO_BUCKET=''
  if ! codigo=$(s3 GET "$(uri_chave "$chave")" '' -o "$claro" -D "$cab" -w '%{http_code}' 2>"$erro"); then
    if [ "$codigo" = 404 ]; then r=2; else r=1 CODIGO_BUCKET=vps; fi
    motivo_falha "$codigo" "$claro" "$erro"
    MOTIVO_BUCKET="no bucket da VPS: $MOTIVO_BUCKET"
    rm -f "$claro" "$cab" "$erro"
    return "$r"
  fi
  ler_metadados "$cab"
  extras=(-H "Content-Type: $META_TIPO")
  [ -z "$META_SHA" ] || extras+=(-H "x-amz-meta-sha256: $META_SHA")
  if [ -n "$META_SHA" ] && [ "$(sha256sum "$claro" | cut -d' ' -f1)" != "$META_SHA" ]; then
    MOTIVO_BUCKET='o arquivo da VPS não confere com o sha256 dele'
    r=1
  elif ! cifrar "$claro" "$cifrado"; then
    r=1
  elif [ "$(stat -c %s "$cifrado")" != "$previsto" ]; then
    MOTIVO_BUCKET="tamanho cifrado inesperado ($(stat -c %s "$cifrado") bytes, previsto $previsto)"
    r=1
  else
    enviar_externo "$cifrado" "$EXTERNA_ARQUIVOS/$IMPRESSAO/$chave.age" "${extras[@]}" || r=1
    [ "$r" != 0 ] || registrar_envio "$EXTERNA_ARQUIVOS/$IMPRESSAO/$chave.age" "$(sha256sum "$cifrado" | cut -d' ' -f1)" - "$previsto"
  fi
  rm -f "$claro" "$cifrado" "$cab" "$erro"
  return "$r"
}

# copiar_arquivos_externos: os arquivos de emp/ que não estão lá fora como esta VPS os enviou (pelo registro, com o tamanho
# de agora). As listas ficam em disco, em ordem, e o `comm` as compara. O que foi apagado na VPS continua lá fora. Um
# arquivo daqui não muda depois de gravado: muitos com outro tamanho é alguém mexendo na VPS (alertar_sumico).
copiar_arquivos_externos() {
  local daqui=$TRABALHO/daqui.lst fora=$TRABALHO/fora.lst faltam=$TRABALHO/faltam.lst chave previsto r total
  local estranhas trocados
  ARQUIVOS_COPIADOS=0 ARQUIVOS_PENDENTES=null
  if ! listar_objetos "$PREFIXO_API/" >"$daqui.bruta"; then
    CODIGO_BUCKET=''
    falha_externa "a lista dos arquivos da VPS: $MOTIVO_BUCKET"
    return 0
  fi
  arquivos_da_api <"$daqui.bruta" | sed 's/$/.age/' | chaves_seguras '' | awk -F'\t' '{ print $2 "\t" $1 }' >"$daqui.seguras"
  estranhas=$(($(arquivos_da_api <"$daqui.bruta" | grep -c . || true) - $(grep -c . "$daqui.seguras" || true)))
  [ "$estranhas" = 0 ] || log "cópia fora da VPS: ATENÇÃO: $estranhas arquivo(s) de $PREFIXO_API/ com nome fora do formato $PREFIXO_API/<código>/... não vão"
  tamanho_cifrado <"$daqui.seguras" | LC_ALL=C sort >"$daqui"
  awk -F'\t' '{ print $4 "\t" $1 }' "$VALIDOS" | chaves_seguras "$EXTERNA_ARQUIVOS/$IMPRESSAO/" | LC_ALL=C sort >"$fora"
  LC_ALL=C comm -23 "$daqui" "$fora" >"$faltam"
  cut -f1 "$faltam" >"$faltam.nomes"
  trocados=$(cut -f1 "$fora" | LC_ALL=C comm -12 "$faltam.nomes" - | grep -c . || true)
  [ "$trocados" -lt 20 ] || alertar_sumico "$trocados arquivo(s) das empresas mudaram de tamanho na VPS"
  rm -f "$daqui" "$fora" "$daqui.bruta" "$daqui.seguras" "$faltam.nomes"
  total=$(grep -c . "$faltam" || true)
  ARQUIVOS_PENDENTES=$total
  while IFS=$'\t' read -r -u 3 chave previsto; do
    ! parar_externa || break
    r=0
    copiar_arquivo_externo "$chave" "$previsto" || r=$?
    case "$r" in
      0)
        ARQUIVOS_COPIADOS=$((ARQUIVOS_COPIADOS + 1))
        ARQUIVOS_PENDENTES=$((ARQUIVOS_PENDENTES - 1))
        SEGUIDAS=0
        [ $((ARQUIVOS_COPIADOS % 200)) != 0 ] || log "cópia fora da VPS: $ARQUIVOS_COPIADOS de $total arquivo(s)"
        ;;
      2) ARQUIVOS_PENDENTES=$((ARQUIVOS_PENDENTES - 1)) ;;
      *) falha_externa "$chave: $MOTIVO_BUCKET" ;;
    esac
  done 3<"$faltam"
  rm -f "$faltam"
}

# alertar_sumico TEXTO: cópias que sumiram, mudaram ou apareceram lá fora sem o sistema mexer: a rodada sai como falha uma
# vez (o monitoramento avisa) e o `estado` repete o texto por 30 dias: o prazo das diárias para recuperar o de antes.
alertar_sumico() {
  ALERTA=${ALERTA:+$ALERTA; }$1
  [ -n "$PRIMEIRO_MOTIVO" ] || PRIMEIRO_MOTIVO="$1: alguém mexeu nas cópias? (README › Cópia fora da VPS › Se a VPS foi invadida)"
  log "cópia fora da VPS: ATENÇÃO: $1 (README › Cópia fora da VPS › Se a VPS foi invadida)"
}

# estado_externo_guardado ARQUIVO: o backups/copia-externa.json em ARQUIVO (ou, se ele não pôde ser lido agora, a parte
# copia_externa do estado.json). 2 = ainda não há (ou não é um JSON); 1 = nenhum dos dois pôde ser lido: quem chama não
# pode gravar por cima, ou o último sucesso e a data do ensaio se perderiam por um erro passageiro.
estado_externo_guardado() {
  local r=0
  baixar_objeto "$ESTADO_EXTERNO" "$1" || r=$?
  if [ "$r" = 1 ]; then
    baixar_objeto "$PREFIXO/estado.json" "$1" || return 1
    jq -ce '.copia_externa | select(type == "object" and has("formato"))' "$1" >"$1.parte" 2>/dev/null || {
      rm -f "$1" "$1.parte"
      return 1
    }
    mv -f "$1.parte" "$1"
    return 0
  fi
  [ "$r" = 0 ] && jq -e 'type == "object"' "$1" >/dev/null 2>&1 || return 2
}

# gravar_estado_externo NOVO: junta NOVO (JSON) ao backups/copia-externa.json do bucket da VPS e o repete no
# copia_externa do backups/estado.json (o único dos dois que a API pode ler, BV-B8). Com a trava do backup, que
# reescreve o estado.json (com o copia-externa.json dentro: se a trava não vier, o próximo backup o leva).
# O ultimo_sucesso.fim é a hora em que o dia mais recente chegou lá: só muda com um dia novo (48 h sem dia novo = aviso,
# também quando é o backup daqui que não anda), e muda também numa rodada com falha (um arquivo pendente não é um dia que
# não saiu). 1 = não foi gravado (dito no log).
gravar_estado_externo() {
  local novo=$1 arquivo=$TRABALHO/estado-externo.json r SEM_TRAVA='' gravado=0
  (
    esperar_trava "${EXTERNA_ESPERA_TRAVA:-300}" "cópia fora da VPS: o backup está em andamento; esperando para gravar o resultado" || {
      SEM_TRAVA=1
      log "cópia fora da VPS: o backup continua em andamento; o estado.json recebe o resultado no fim dele"
    }
    r=0
    estado_externo_guardado "$arquivo" || r=$?
    case "$r" in
      1) exit 1 ;;
      2) echo '{}' >"$arquivo" ;;
    esac
    jq -c --argjson novo "$novo" '. as $antes | . + $novo
      | if ($novo | has("status")) then
          .ultimo_sucesso = (if ($novo.dia // "") > ($antes.ultimo_sucesso.dia // "")
            then {dia: $novo.dia, fim: $novo.fim} else $antes.ultimo_sucesso // null end)
        else . end' "$arquivo" >"$arquivo.novo" || exit 1
    enviar "$arquivo.novo" "$ESTADO_EXTERNO" application/json || exit 1
    if [ -z "$SEM_TRAVA" ]; then
      r=0
      baixar_objeto "$PREFIXO/estado.json" "$arquivo" || r=$?
      # Sem estado.json (nenhum backup ainda), nada a completar.
      if [ "$r" = 0 ]; then
        jq --slurpfile externa "$arquivo.novo" '.copia_externa = $externa[0]' "$arquivo" >"$arquivo.junto" || exit 1
        enviar "$arquivo.junto" "$PREFIXO/estado.json" application/json || exit 1
      elif [ "$r" != 2 ]; then
        exit 1
      fi
    fi
  ) 8>"$TRAVA" || {
    log "cópia fora da VPS: ATENÇÃO: o resultado não foi gravado no bucket da VPS"
    gravado=1
  }
  rm -f "$arquivo" "$arquivo.novo" "$arquivo.junto"
  return "$gravado"
}

# copia_externa_do_estado: o que o executar_backup põe no copia_externa do estado.json (uma linha de JSON).
copia_externa_do_estado() {
  local arquivo=$TRABALHO/copia-externa-lida.json saida=null
  situacao_externa
  if [ "$EXTERNA_SITUACAO" = desligada ]; then
    echo '{"status":"desligada"}'
    return 0
  fi
  if estado_externo_guardado "$arquivo"; then
    saida=$(jq -c . "$arquivo" 2>/dev/null) || saida=null
  fi
  rm -f "$arquivo"
  if [ "$EXTERNA_SITUACAO" = incompleta ]; then
    saida=$(jq -c --arg m "$MOTIVO_EXTERNA" '(. // {}) + {status: "falhou", motivo: $m}' <<<"$saida")
  fi
  printf '%s\n' "$saida"
}

# sem_chaves TEXTO: o texto sem a chave do bucket de fora, se uma mensagem do servidor a repetir.
sem_chaves() {
  local t=$1
  t=${t//"$COPIA_EXTERNA_CHAVE_SECRETA"/<chave>}
  printf '%s' "${t//"$COPIA_EXTERNA_CHAVE_ID"/<ID_DA_CHAVE>}"
}

# copia_externa_agora [--limite SEGUNDOS]: uma rodada (os dias, depois os arquivos). 0 = tudo lá fora; 1 = falta algo.
copia_externa_agora() {
  local limite=''
  if [ "${1:-}" = --limite ] && [[ ${2:-} =~ ^[0-9]+$ ]]; then
    limite=$2
  elif [ $# -gt 0 ]; then
    erro "uso: genesis-backup copia-externa agora"
  fi
  exec 7>"$TMP_BACKUP/genesis-backup.trava-externa"
  flock -n 7 || erro "outra cópia fora da VPS em andamento neste container."
  exigir_externa
  isolar_externa externa
  preparar_bucket
  preparar_externa
  local inicio fim status=ok bytes motivo=null pendentes
  ALERTA='' BYTES_FORA=null
  # O resultado da rodada anterior (só do mesmo bucket): já havia um registro?
  ESTADO_ANTES='{}'
  if estado_externo_guardado "$TRABALHO/antes.json"; then
    ESTADO_ANTES=$(jq -c --arg b "$COPIA_EXTERNA_BUCKET" 'if .bucket == $b then . else {} end' "$TRABALHO/antes.json")
  fi
  LIMITE_EXTERNO=''
  [ -z "$limite" ] || LIMITE_EXTERNO=$(($(date +%s) + limite))
  FALHAS_EXTERNA=0 SEGUIDAS=0 PARADA='' PRIMEIRO_MOTIVO='' CODIGO_BUCKET=''
  ARQUIVOS_COPIADOS=0 ARQUIVOS_PENDENTES=null DIAS_PENDENTES='' DIA_FORA='' DIAS_COPIADOS=0
  inicio=$(agora_utc)
  log "cópia fora da VPS iniciada (bucket $COPIA_EXTERNA_BUCKET, $EXTERNA_ENDPOINT)"
  # Sem saber o que esta VPS já enviou (e o que há lá), nada vai: a próxima rodada tenta de novo.
  if abrir_registro; then
    avisar_mexidas
    copiar_dias
    if ! parar_externa; then copiar_arquivos_externos; fi
    if ! parar_externa; then conferir_rodizio; fi
  else
    falha_externa "$MOTIVO_BUCKET"
    PARADA=$PRIMEIRO_MOTIVO
  fi
  bytes=$BYTES_FORA
  if [ -z "$DIA_FORA$DIAS_PENDENTES$PRIMEIRO_MOTIVO" ]; then
    PRIMEIRO_MOTIVO='ainda não há um backup completo na VPS para copiar'
  fi
  [ -z "$PRIMEIRO_MOTIVO" ] || {
    status=falhou
    motivo=$(jq -nc --arg m "$(sem_chaves "$PRIMEIRO_MOTIVO" | cut -c1-300)" '$m')
  }
  fim=$(agora_utc)
  pendentes=$(jq -nc --arg d "$DIAS_PENDENTES" '$d | split(" ") | map(select(. != "")) | sort')
  if gravar_estado_externo "$(jq -nc --arg s "$status" --arg dia "$DIA_FORA" --arg i "$inicio" --arg f "$fim" --argjson m "$motivo" \
    --argjson p "$pendentes" --argjson a "$ARQUIVOS_PENDENTES" --argjson b "$bytes" --arg bucket "$COPIA_EXTERNA_BUCKET" \
    --argjson reg "$(if [ -n "$REGISTRO" ]; then awk 'END { print NR }' "$REGISTRO"; else echo 0; fi)" --arg alerta "$ALERTA" \
    '{formato: 1, bucket: $bucket, status: $s, dia: (if $dia == "" then null else $dia end), inicio: $i, fim: $f, motivo: $m,
      dias_pendentes: $p, arquivos_pendentes: $a} + (if $b == null then {} else {bytes_fora: $b} end)
      + (if $reg == 0 then {} else {registro: $reg} end)
      + (if $alerta == "" then {} else {alerta: {em: $f, texto: $alerta}} end)')"; then
    [ -z "$REGISTRO" ] || fechar_registro
  fi
  [ "$bytes" = null ] || [ "$bytes" -le "$EXTERNA_AVISO_BYTES" ] ||
    log "cópia fora da VPS: ATENÇÃO: $((bytes / 1000000)) MB guardados lá fora, com as versões antigas (o Backblaze é grátis até 10 GB; sem cartão, ele recusa o que passar disso)"
  if [ "$status" = ok ]; then
    log "cópia fora da VPS: ok (dia $DIA_FORA; agora: $DIAS_COPIADOS dia(s) e $ARQUIVOS_COPIADOS arquivo(s); $([ "$bytes" = null ] && echo 'espaço não medido' || echo "$((bytes / 1000000)) MB lá fora"))"
    return 0
  fi
  log "cópia fora da VPS FALHOU: $(jq -r . <<<"$motivo") (agora foram $DIAS_COPIADOS dia(s) e $ARQUIVOS_COPIADOS arquivo(s); dias pendentes:${DIAS_PENDENTES:- nenhum}; arquivos pendentes: ${ARQUIVOS_PENDENTES/null/não contados}). O backup da VPS não muda."
  return 1
}

# segundos_da_rodada HORA_BACKUP: quanto a cópia agendada pode rodar a partir de agora: até EXTERNA_RODADA, sem passar das
# 17h nem chegar a 15 min do próximo backup (HORA_BACKUP, em epoch). 0 = agora não (das 17h à meia-noite, ou em cima dele).
segundos_da_rodada() {
  local agora cinco resto=$EXTERNA_RODADA
  agora=$(date +%s)
  cinco=$(date -d "$(date +%F) 17:00" +%s)
  [ "$agora" -lt "$cinco" ] || {
    echo 0
    return 0
  }
  [ $((cinco - agora)) -ge "$resto" ] || resto=$((cinco - agora))
  [ $(($1 - 900 - agora)) -ge "$resto" ] || resto=$(($1 - 900 - agora))
  [ "$resto" -ge 60 ] || resto=0
  echo "$resto"
}

# --- Cópia fora da VPS: consultar, baixar e ensaiar -----------------------------------------------------------------

# frase_externa: as linhas do resumo da cópia, do JSON do copia_externa na entrada (`null` = nenhuma ainda).
frase_externa() {
  situacao_externa
  case "$EXTERNA_SITUACAO" in
    desligada)
      echo "cópia fora da VPS: desligada (implantar.sh copia-externa configurar; README › Cópia fora da VPS)"
      return 0
      ;;
    incompleta)
      echo "cópia fora da VPS: FALHOU: $MOTIVO_EXTERNA"
      return 0
      ;;
  esac
  jq -r --argjson agora "$(date +%s)" --argjson teto "$EXTERNA_AVISO_BYTES" --argjson velho "$EXTERNA_AVISO_SEGUNDOS" \
    --argjson ensaio "$EXTERNA_ENSAIO_SEGUNDOS" --argjson alerta "$EXTERNA_ALERTA_SEGUNDOS" '
    def idade(d): (d // null) | if . == null then null else (try ($agora - fromdateiso8601) catch null) end;
    if . == null or (.status // "desligada") == "desligada" then "cópia fora da VPS: configurada, ainda sem nenhuma rodada"
    else
      "cópia fora da VPS: " + (if .status == "ok" then "ok" else "FALHOU" end) + " em \(.fim // "?")"
      + (if .motivo then ": \(.motivo)" else "" end)
      + "\n  último dia lá fora: " + (if .ultimo_sucesso then "\(.ultimo_sucesso.dia) (chegou em \(.ultimo_sucesso.fim))" else "nenhum" end)
      + (if (.dias_pendentes // [] | length) > 0 then "; dias pendentes: \(.dias_pendentes | join(", "))" else "" end)
      + (if (.arquivos_pendentes // 0) > 0 then "; arquivos pendentes: \(.arquivos_pendentes)" else "" end)
      + (if .bytes_fora then "; \(.bytes_fora / 1000000 | floor) MB guardados" else "" end)
      + (if .ultimo_sucesso and idade(.ultimo_sucesso.fim) != null and idade(.ultimo_sucesso.fim) > $velho
          then "\n  ATENÇÃO: nenhum dia novo lá fora há mais de 48 h" else "" end)
      + (if .alerta and (idade(.alerta.em) // 0) < $alerta
          then "\n  ATENÇÃO: em \(.alerta.em[0:10]), \(.alerta.texto) (README › Cópia fora da VPS › Se a VPS foi invadida)" else "" end)
      + (if (.bytes_fora // 0) > $teto then "\n  ATENÇÃO: perto dos 10 GB grátis do Backblaze (README › Cópia fora da VPS)" else "" end)
      + (if .ultimo_ensaio == null then "\n  ensaio de restauração: ainda não feito (implantar.sh copia-externa ensaiar)"
         elif idade(.ultimo_ensaio.fim) != null and idade(.ultimo_ensaio.fim) > $ensaio
          then "\n  ensaio de restauração: o último foi em \(.ultimo_ensaio.fim[0:10]); já passou dos 3 meses, repita (implantar.sh copia-externa ensaiar)"
         else "\n  ensaio de restauração: \(.ultimo_ensaio.fim[0:10]), com a cópia do dia \(.ultimo_ensaio.dia)" end)
    end'
}

copia_externa_estado() {
  local arquivo=$TRABALHO/estado.json r=0
  baixar_objeto "$ESTADO_EXTERNO" "$arquivo" || r=$?
  [ "$r" != 1 ] || erro "o bucket da VPS não respondeu: $MOTIVO_BUCKET."
  [ "$r" = 0 ] || echo null >"$arquivo"
  frase_externa <"$arquivo"
}

# versoes_ate PREFIXO: os objetos de fora como estavam em $ATE_EXTERNO (UTC; vazio = agora): de cada chave, a versão mais
# nova até lá (o S3 lista as versões de uma chave da mais nova para a mais antiga), "tamanho<TAB>versão<TAB>chave". Uma marca de
# "oculto" não conta: o que alguém ocultou volta a aparecer, enquanto o prazo do bucket não o apaga.
versoes_ate() {
  local bruta=$TRABALHO/versoes-ate.bruta
  na_externa listar_versoes "$1" >"$bruta" || {
    MOTIVO_BUCKET='a lista das versões não veio'
    return 1
  }
  awk -F'\t' -v l="$ATE_EXTERNO" '$4 == "Version" && $1 != feita && (l == "" ? $3 == "true" : substr($6, 1, 19) <= l) { feita = $1; printf "%s\t%s\t%s\n", $5, $2, $1 }' \
    "$bruta" | desfazer_entidades
  rm -f "$bruta"
}

# listar_fora PREFIXO ARQUIVO: "tamanho<TAB>chave" do que está lá fora agora ou, com $ATE_EXTERNO, do que estava (e então
# as versões, no formato do versoes_ate, em ARQUIVO.versoes).
listar_fora() {
  if [ -z "$ATE_EXTERNO" ]; then
    na_externa listar_objetos "$1" >"$2" || return 1
    return 0
  fi
  versoes_ate "$1" >"$2.versoes" || return 1
  cut -f1,3- "$2.versoes" >"$2"
}

# ler_ate AAAA-MM-DD[THH:MM]: a hora de Brasília (só o dia = até o fim dele) em $ATE_EXTERNO, em UTC.
ler_ate() {
  local s
  [[ $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2})?$ ]] || erro "--ate inválido: '$1' (AAAA-MM-DD ou AAAA-MM-DDTHH:MM, horário de Brasília)."
  if [[ $1 == *T* ]]; then s="${1/T/ }:59"; else s="$1 23:59:59"; fi
  s=$(date -d "$s" +%s 2>/dev/null) || erro "--ate inválido: '$1'."
  ATE_EXTERNO=$(date -u -d "@$s" +%Y-%m-%dT%H:%M:%S)
}

# copia_externa_listar: os dias e os meses guardados lá fora.
copia_externa_listar() {
  local lista=$TRABALHO/lista prefixo rotulo
  for prefixo in "$EXTERNA_DIARIOS" "$EXTERNA_MENSAIS"; do
    listar_fora "$prefixo/" "$lista" || erro "o bucket de fora não respondeu ($(sem_chaves "$MOTIVO_BUCKET"))."
    if [ "$prefixo" = "$EXTERNA_DIARIOS" ]; then rotulo=diária; else rotulo=mensal; fi
    # Um dia refeito tem mais de um arquivo por banco (o nome do banco vai até o primeiro ponto).
    awk -v r="$rotulo" '{
      t = index($0, "\t"); split(substr($0, t + 1), p, "/"); d = p[2]; if (!(d in n)) { ordem[++m] = d; n[d] = 0 }
      b[d] += substr($0, 1, t - 1)
      if (p[3] == "manifesto.json.age") ok[d] = 1; else { sub(/\..*/, "", p[3]); if (!((d, p[3]) in visto)) n[d]++; visto[d, p[3]] = 1 }
    } END { for (i = m; i >= 1; i--) { d = ordem[i]
      printf "%s  %s  %d banco(s)  %.0f bytes%s\n", d, r, n[d], b[d], (d in ok) ? "" : "  (sem manifesto: cópia incompleta)" } }' "$lista"
  done
  rm -f "$lista" "$lista.versoes"
}

# ler_chave_privada: a chave de abrir as cópias, da primeira linha da entrada padrão (nunca de argumento, variável de
# ambiente ou arquivo). Fica só na memória deste processo.
ler_chave_privada() {
  CHAVE_PRIVADA=''
  IFS= read -r CHAVE_PRIVADA || [ -n "$CHAVE_PRIVADA" ] || erro "falta a chave de abrir as cópias (na entrada padrão)."
  CHAVE_PRIVADA=${CHAVE_PRIVADA//[[:space:]]/}
  [[ $CHAVE_PRIVADA =~ ^AGE-SECRET-KEY-1[0-9A-Z]{58}$ ]] ||
    erro "isto não é uma chave de abrir as cópias (ela começa com AGE-SECRET-KEY-1 e tem 74 caracteres)."
}

decifrar() { # cifrado saída
  printf '%s\n' "$CHAVE_PRIVADA" | age -d -i - -o "$2" "$1" 2>"$TMP_BACKUP/age.erro" && return 0
  rm -f "$2"
  if grep -q 'no identity matched' "$TMP_BACKUP/age.erro"; then
    MOTIVO_BUCKET='esta chave não abre esta cópia (é a de outro par?)'
  else
    MOTIVO_BUCKET="a cópia não abriu: $(grep '^age: ' "$TMP_BACKUP/age.erro" | head -n 1 | cut -c1-200)"
  fi
  return 1
}

# pedir_copia CHAVE SAÍDA: um objeto de fora: o de agora ou, com $ATE_EXTERNO, a versão daquele momento.
pedir_copia() {
  local versao=''
  if [ -n "$ATE_EXTERNO" ]; then
    versao=$(awk -F'\t' -v c="$1" '$3 == c { print $2; exit }' "$TRABALHO/copia.lst.versoes")
    [ -n "$versao" ] || {
      CODIGO_BUCKET=404 MOTIVO_BUCKET="NoSuchKey: $1 não existia até $ATE_EXTERNO (UTC)"
      return 1
    }
    versao="versionId=$(uri "$versao")"
  fi
  CONSULTA_EXTERNA=$versao pedir_externo GET "$1" "$2"
}

# baixar_copia ORIGEM PASTA: de diarios/<dia> ou mensais/<mês> para PASTA/<dia>/, decifrada, no formato do
# `restaurar --pasta`; o dia (o do manifesto) em DIA_BAIXADO. O manifesto por último; numa falha, nada fica na pasta.
baixar_copia() {
  local origem=$1 pasta=${2%/} manifesto=$TRABALHO/manifesto.json cifrado=$TRABALHO/baixado.age banco arquivo destino fora
  [ -z "$ATE_EXTERNO" ] || listar_fora "$origem/" "$TRABALHO/copia.lst" || erro "o bucket de fora não respondeu ($(sem_chaves "$MOTIVO_BUCKET"))."
  if ! pedir_copia "$origem/manifesto.json.age" "$cifrado"; then
    [[ $MOTIVO_BUCKET != *NoSuchKey* ]] || erro "não há cópia completa em $origem${ATE_EXTERNO:+ até $ATE_EXTERNO (UTC)} (implantar.sh copia-externa listar; se alguém a ocultou ou trocou, --ate AAAA-MM-DD pega a de antes)."
    erro "$origem: $(sem_chaves "$MOTIVO_BUCKET")."
  fi
  decifrar "$cifrado" "$manifesto" || erro "$MOTIVO_BUCKET. Nada foi baixado."
  jq -e '(.dia | type == "string") and (.bancos | type == "array" and length > 0) and (.cifrados | type == "object")
    and all(.bancos[]; (.banco | type == "string") and (.banco | test("^[a-z_][a-z0-9_]{0,62}$")))
    and (.cifrados as $c | all(.bancos[]; .banco as $b | $c[$b].arquivo | type == "string" and test("^" + $b + "\\.[0-9a-f]{12}\\.dump\\.age$")))' "$manifesto" >/dev/null 2>&1 ||
    erro "o manifesto de $origem não é um manifesto da cópia fora da VPS. Nada foi baixado."
  DIA_BAIXADO=$(jq -r .dia "$manifesto")
  [[ $DIA_BAIXADO =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && [[ ${origem#*/} == "$DIA_BAIXADO" || ${origem#*/} == "${DIA_BAIXADO%-*}" ]] ||
    erro "o manifesto de $origem é de outro dia ('${DIA_BAIXADO:0:20}'). Nada foi baixado."
  destino=$pasta/$DIA_BAIXADO
  [ ! -e "$destino" ] || erro "a pasta $destino já existe: apague-a ou escolha outra (nada foi baixado)."
  mkdir -p "$destino" || erro "não deu para criar $destino."
  for banco in $(jq -r '.bancos[].banco' "$manifesto"); do
    arquivo=$destino/$banco.dump
    fora=$(jq -r --arg b "$banco" '.cifrados[$b].arquivo' "$manifesto")
    log "baixando $origem/$fora"
    if ! pedir_copia "$origem/$fora" "$cifrado"; then
      :
    elif [ "$(sha256sum "$cifrado" | cut -d' ' -f1)" != "$(jq -r --arg b "$banco" '.cifrados[$b].sha256 // ""' "$manifesto")" ]; then
      MOTIVO_BUCKET='o arquivo cifrado não confere com o manifesto'
    elif ! decifrar "$cifrado" "$arquivo"; then
      :
    elif [ "$(sha256sum "$arquivo" | cut -d' ' -f1)" != "$(jq -r --arg b "$banco" 'first(.bancos[] | select(.banco == $b)) | .sha256' "$manifesto")" ]; then
      MOTIVO_BUCKET='o dump decifrado não confere com o manifesto'
    else
      rm -f "$cifrado"
      continue
    fi
    rm -rf "$destino" "$cifrado"
    erro "$banco: $(sem_chaves "$MOTIVO_BUCKET"). Nada ficou em $destino."
  done
  jq 'del(.cifrados)' "$manifesto" >"$destino/manifesto.json"
  rm -f "$manifesto" "$cifrado"
}

# origem_da_copia DIA_OU_MÊS: diarios/<dia> ou mensais/<mês>.
origem_da_copia() {
  if [[ $1 =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
    echo "$EXTERNA_DIARIOS/$1"
  elif [[ $1 =~ ^[0-9]{4}-[0-9]{2}$ ]]; then
    echo "$EXTERNA_MENSAIS/$1"
  else
    return 1
  fi
}

# escolher_arquivos PASTA/ VERSÕES DAQUI: o que o baixar-arquivos faz com cada arquivo de fora (D189): as versões de lá (do
# versoes_ate), os arquivos da VPS (do tamanho_cifrado) e o registro ($REGISTRO), juntos em ordem de chave (uma por vez na
# memória). Sai "tamanho<TAB>tipo:prova:versão<TAB>chave" (a versão vazia = a atual):
#   E = a versão atual é a última que esta VPS enviou; V = não é (trocada ou ocultada lá fora), e vem a que ela enviou;
#   O = outra, mais antiga, que ela também enviou (--ate); a prova destas três é o sha256 do cifrado no registro;
#   T = ela ia enviar e não anotou a resposta: a prova são os ETags anotados antes do envio;
#   H = já estava lá quando o registro nasceu (VPS refeita): sem prova, como o README avisa;
#   X = a versão não é desta VPS, e ela conhece o arquivo: não vem; N = ela nunca enviou esse nome: não vem;
#   P = já está na VPS (o que o registro prova só conta como presente com o mesmo tamanho).
escolher_arquivos() {
  {
    awk -F'\t' -v OFS='\t' -v p="$1" 'index($2, p) == 1 { print $2, "R", $1, $3, $4, $5, $7 }' "$REGISTRO"
    awk -F'\t' -v OFS='\t' -v p="$1" 'NF == 3 && index($3, p) == 1 { print $3, "F", $2, $1 }' "$2"
    awk -F'\t' -v OFS='\t' -v p="$1" 'NF == 2 { print p $1 ".age", "D", $2 }' "$3"
  } | LC_ALL=C sort -s -t $'\t' -k1,1 | LC_ALL=C awk -F'\t' -v OFS='\t' -v ate="$ATE_EXTERNO" '
    function fechar(   i, tipo, prova, v, tam, e) {
      if (ate == "") e = ne
      else for (i = 1; i <= ne; i++) if (tem_fora && (EV[i] == fora || EV[i] == "-")) e = i
      if (e) {
        tipo = e < ne ? "O" : ate != "" || (tem_fora && (EV[e] == fora || EV[e] == "-")) ? "E" : "V"
        prova = ES[e]; tam = ET[e]; v = EV[e] == "-" ? (ate == "" ? "" : fora) : EV[e]
        if (tem_daqui && daqui == tam) tipo = "P"
      } else if (tem_fora) {
        v = fora; tam = fora_tam; prova = "-"
        if (tem_daqui) tipo = "P"
        else if (fora in herdada) tipo = "H"
        else if (etags != "") { tipo = "T"; prova = etags }
        else tipo = conhecida ? "X" : "N"
      } else return
      print tam, tipo ":" prova ":" v, chave
    }
    NR == 1 || ($1 "") != chave {
      if (NR > 1) fechar()
      chave = $1 ""; ne = 0; tem_fora = 0; tem_daqui = 0; etags = ""; conhecida = 0; split("", herdada)
    }
    $2 == "D" { tem_daqui = 1; daqui = $3 }
    $2 == "F" { tem_fora = 1; fora = $3 ""; fora_tam = $4 }
    $2 == "R" && $3 == "E" { ne++; EV[ne] = $5 ""; ES[ne] = $6; ET[ne] = $7; conhecida = 1 }
    $2 == "R" && $3 == "H" { herdada[$5 ""] = 1; conhecida = 1 }
    $2 == "R" && $3 == "T" { conhecida = 1; if ($4 ~ /^[0-9a-f-]+$/ && $4 != "-") etags = etags (etags == "" ? "" : ",") $4 }
    END { if (NR > 0) fechar() }'
}

# copia_externa_baixar_arquivos: os arquivos de fora de volta ao bucket da VPS (pula os que já estão lá), com o
# Content-Type e o sha256 originais. Só os da pasta desta chave (a impressão da parte pública dela). Com o registro desta
# VPS, só o que ela enviou (escolher_arquivos), conferido com ele: o que alguém trocou lá fora não entra no lugar do bom,
# não ganha registro e continua sendo novidade para a próxima rodada, que avisa. Sem ele (VPS refeita), confia no que está
# lá. Um arquivo que não abre conta como falha e os outros seguem. O que voltou entra no registro (é o que esta VPS tem):
# numa VPS refeita, os arquivos não vão todos de novo.
copia_externa_baixar_arquivos() {
  local daqui=$TRABALHO/daqui.lst fora=$TRABALHO/fora.lst faltam=$TRABALHO/faltam.lst chave cifrado=$TRABALHO/arquivo.age
  local claro=$TRABALHO/arquivo cab=$TRABALHO/arquivo.cab total feitos=0 falhas=0 msg tamanho versao pasta outras estranhas
  local tipo prova sha r=0
  pasta=$(printf '%s\n' "$CHAVE_PRIVADA" | age-keygen -y 2>/dev/null) || erro "esta chave de abrir as cópias não é válida (faltou um pedaço ao copiar?)."
  pasta=$EXTERNA_ARQUIVOS/$(impressao "$pasta")/
  exec 7>"$TRAVA_DA_COPIA"
  flock -n 7 || erro "uma cópia fora da VPS está em andamento neste container: espere ela terminar (implantar.sh copia-externa estado) e rode de novo."
  ESTADO_ANTES='{}' ALERTA='' PRIMEIRO_MOTIVO=''
  estado_externo_guardado "$TRABALHO/antes.json" || r=$?
  [ "$r" != 1 ] || erro "o bucket da VPS não respondeu ($MOTIVO_BUCKET)."
  [ "$r" != 0 ] || ESTADO_ANTES=$(jq -c --arg b "$COPIA_EXTERNA_BUCKET" 'if .bucket == $b then . else {} end' "$TRABALHO/antes.json")
  abrir_registro || erro "$(sem_chaves "$MOTIVO_BUCKET")."
  if [ -n "$REGISTRO_NASCEU" ] && [ -n "$ALERTA" ]; then
    # Esta não é uma VPS refeita: a rodada precisa ver a falta do registro para avisar.
    rm -f "$REGISTRO_DIARIO"
    erro "o registro do que esta VPS enviou sumiu do bucket dela: sem ele não dá para saber quais arquivos lá fora são os dela. Nada foi gravado na VPS. Trate como invasão (README › Cópia fora da VPS › Se a VPS foi invadida)."
  fi
  versoes_ate "$EXTERNA_ARQUIVOS/" >"$fora.bruta" || erro "o bucket de fora não respondeu ($(sem_chaves "$MOTIVO_BUCKET"))."
  listar_objetos "$PREFIXO_API/" >"$daqui.bruta" || erro "o bucket da VPS não respondeu ($MOTIVO_BUCKET)."
  tamanho_cifrado <"$daqui.bruta" >"$daqui"
  escolher_arquivos "$pasta" "$fora.bruta" "$daqui" >"$fora.escolhidos" || erro "a lista dos arquivos não pôde ser montada em /trabalho (disco cheio?)."
  chaves_seguras "$pasta" versoes <"$fora.escolhidos" >"$fora" || erro "a lista dos arquivos não pôde ser montada em /trabalho (disco cheio?)."
  outras=$(cut -f3- "$fora.bruta" | awk -v p="$pasta" 'index($0, p) != 1 { n++ } END { print n + 0 }')
  if [ ! -s "$fora.escolhidos" ]; then
    [ "$outras" = 0 ] || erro "esta chave não abre nenhum arquivo lá fora: os $outras que há foram fechados com outra chave (use a que valia quando foram copiados). Nada foi gravado na VPS."
    log "não há arquivos lá fora"
    return 0
  fi
  estranhas=$(($(grep -c . "$fora.escolhidos" || true) - $(grep -c . "$fora" || true)))
  [ "$estranhas" = 0 ] || log "ATENÇÃO: $estranhas objeto(s) lá fora com nome fora do formato $PREFIXO_API/<código>/... foram ignorados (não foi esta cópia que os gravou)"
  estranhas=$(awk -F'\t' '$3 ~ /^V:/ { n++ } END { print n + 0 }' "$fora")
  [ "$estranhas" = 0 ] || log "ATENÇÃO: $estranhas arquivo(s) foram trocados ou ocultados lá fora: volta a versão que esta VPS enviou, não a que está lá agora"
  awk -F'\t' '$3 !~ /^[PN]:/' "$fora" >"$faltam"
  total=$(grep -c . "$faltam" || true)
  log "arquivos lá fora: $(grep -c . "$fora" || true); faltam na VPS: $total"
  while IFS=$'\t' read -r -u 3 chave tamanho versao; do
    tipo=${versao%%:*} versao=${versao#*:}
    prova=${versao%%:*} versao=${versao#*:}
    if [ "$tipo" = X ]; then
      MOTIVO_BUCKET="a versão que está lá fora não foi enviada por esta VPS (trocada?): não foi gravada. A de antes: --ate AAAA-MM-DD, com uma data anterior à troca"
    elif ! CONSULTA_EXTERNA=${versao:+versionId=$(uri "$versao")} pedir_externo GET "$pasta$chave.age" "$cifrado" -D "$cab"; then
      :
    else
      ETAG_FORA=-
      versao_da_resposta "$cab"
      [ "$VERSAO_FORA" != - ] || VERSAO_FORA=${versao:--}
      sha=$(sha256sum "$cifrado" | cut -d' ' -f1)
      if [[ $tipo == [EVO] ]] && [ "$sha" != "$prova" ]; then
        MOTIVO_BUCKET='o que está lá fora não é o que esta VPS enviou (o sha256 não é o do registro): não foi gravado'
      elif [ "$tipo" = T ] && [[ ",$prova," != *",$ETAG_FORA,"* ]]; then
        MOTIVO_BUCKET='o que está lá fora não é o que esta VPS ia enviar: não foi gravado'
      elif [ "$(stat -c %s "$cifrado")" != "$tamanho" ]; then
        MOTIVO_BUCKET='veio com outro tamanho'
      elif decifrar "$cifrado" "$claro"; then
        ler_metadados "$cab"
        if [ -n "$META_SHA" ] && [ "$(sha256sum "$claro" | cut -d' ' -f1)" != "$META_SHA" ]; then
          MOTIVO_BUCKET='não confere com o sha256 original'
        elif ! msg=$(enviar "$claro" "$(uri_chave "$chave")" "$META_TIPO" "$META_SHA" 2>&1); then
          MOTIVO_BUCKET="envio ao bucket da VPS: $(tr '\n' ' ' <<<"$msg" | cut -c1-200)"
        else
          if [[ $tipo == [EV] ]]; then
            registrar C "$pasta$chave.age"
          else
            registrar_envio "$pasta$chave.age" "$sha" - "$tamanho"
          fi
          feitos=$((feitos + 1))
          [ $((feitos % 200)) != 0 ] || log "$feitos de $total arquivo(s)"
          continue
        fi
      fi
    fi
    falhas=$((falhas + 1))
    log "FALHOU $chave: $(sem_chaves "$MOTIVO_BUCKET")"
  done 3<"$faltam"
  log "arquivos de volta na VPS: $feitos de $total; $falhas com falha (rodar de novo leva só o que falta)"
  [ "$outras" = 0 ] || log "lá fora há mais $outras arquivo(s) fechado(s) com outra chave: se faltar algum no ERP, rode de novo com a chave antiga"
  estranhas=$(awk -F'\t' '$3 ~ /^N:/ { n++ } END { print n + 0 }' "$fora")
  [ "$estranhas" = 0 ] || log "ATENÇÃO: $estranhas arquivo(s) lá fora que esta VPS nunca enviou foram ignorados e não estão na VPS (README › Cópia fora da VPS › Se a VPS foi invadida)"
  [ "$falhas" -eq 0 ]
}

# copia_externa_ensaiar: prova que a cópia de fora volta (D187) e que é a desta VPS (D189): baixa o dia mais recente, exige
# que ele seja o mesmo que está no bucket da VPS (o `age` não prova quem fechou), restaura cada banco ao lado, em
# <banco>_ensaio, conta as linhas das tabelas principais e apaga só os _ensaio que criou; depois abre a última cópia
# mensal e alguns arquivos das empresas.
ENSAIOS=()
apagar_ensaios() {
  local b
  for b in "${ENSAIOS[@]}"; do
    sql postgres "drop database if exists \"$b\" with (force)" ||
      log "ATENÇÃO: o banco $b do ensaio não foi apagado (backup psql postgres -c 'drop database $b')"
  done
  ENSAIOS=()
}
# igual_ao_da_vps PASTA_DO_DIA DIA: o manifesto baixado é o do backup do mesmo dia no bucket da VPS (os sha256 dos dumps já
# foram conferidos com ele)? 1 = não é; 2 = a VPS não tem mais esse dia.
igual_ao_da_vps() {
  local r=0 daqui=$TRABALHO/manifesto-da-vps.json
  baixar_objeto "$PREFIXO/$2/manifesto.json" "$daqui" || r=$?
  [ "$r" != 1 ] || erro "o bucket da VPS não respondeu ($MOTIVO_BUCKET)."
  [ "$r" = 0 ] || return 2
  [ "$(jq -cS . "$1/manifesto.json")" = "$(jq -cS . "$daqui" 2>/dev/null)" ]
}

# ensaiar_mensal MÊS: a última cópia mensal é a que esta VPS enviou (pelo registro: o dia dela pode ter saído do bucket daqui,
# ou ter sido refeito depois) e abre com a chave do dono.
ensaiar_mensal() {
  local mes=$1 banco pasta sha='' r=0 registro=$TRABALHO/registro.tsv chave=$EXTERNA_MENSAIS/$1/manifesto.json.age
  baixar_objeto "$REGISTRO_EXTERNO" "$registro" || r=$?
  [ "$r" != 1 ] || erro "o bucket da VPS não respondeu ($MOTIVO_BUCKET)."
  [ "$r" != 0 ] || sha=$(awk -F'\t' -v b="$EXTERNA_ENDPOINT/$COPIA_EXTERNA_BUCKET" -v c="$chave" '
    NR == 1 && $2 != b { exit } $1 == "E" && $2 == c { s = $5 } END { print s }' "$registro")
  if [ -n "$sha" ]; then
    pedir_externo GET "$chave" "$TRABALHO/mensal.age" || erro "o ensaio FALHOU: a cópia do mês $mes não veio ($(sem_chaves "$MOTIVO_BUCKET"))."
    [ "$(sha256sum "$TRABALHO/mensal.age" | cut -d' ' -f1)" = "$sha" ] ||
      erro "o ensaio FALHOU: a cópia mensal de $mes lá fora não é a que esta VPS enviou (README › Cópia fora da VPS › Se a VPS foi invadida)."
  else
    log "ensaio: ATENÇÃO: esta VPS não tem o registro da cópia de $mes (VPS refeita?): dá para ver que ela abre, não quem a gravou"
  fi
  log "ensaio: baixando e abrindo a cópia do mês $mes"
  baixar_copia "$EXTERNA_MENSAIS/$mes" "$TRABALHO"
  pasta=$TRABALHO/$DIA_BAIXADO
  for banco in $(jq -r '.bancos[].banco' "$pasta/manifesto.json"); do
    pg_restore -l "$pasta/$banco.dump" >/dev/null || erro "o ensaio FALHOU: o dump de $banco da cópia mensal de $mes não abre."
  done
  rm -rf "$pasta"
  log "ensaio: a cópia do mês $mes (dia $DIA_BAIXADO) abre"
}

# ensaiar_arquivos: até 5 arquivos das empresas, sorteados entre os que estão na VPS e lá fora, abrem com a chave do dono e
# são iguais aos da VPS.
ensaiar_arquivos() {
  local pasta daqui=$TRABALHO/daqui.lst fora=$TRABALHO/fora.lst amostra=$TRABALHO/amostra.lst chave n=0
  local cifrado=$TRABALHO/arquivo.age claro=$TRABALHO/arquivo original=$TRABALHO/arquivo.vps r
  pasta=$(printf '%s\n' "$CHAVE_PRIVADA" | age-keygen -y 2>/dev/null) || erro "esta chave de abrir as cópias não é válida."
  pasta=$EXTERNA_ARQUIVOS/$(impressao "$pasta")/
  listar_objetos "$PREFIXO_API/" >"$daqui.bruta" || erro "o bucket da VPS não respondeu ($MOTIVO_BUCKET)."
  arquivos_da_api <"$daqui.bruta" | sed 's/$/.age/' | chaves_seguras '' | cut -f1 | LC_ALL=C sort >"$daqui"
  if [ ! -s "$daqui" ]; then
    log "ensaio: a VPS não tem arquivos das empresas para conferir"
    return 0
  fi
  na_externa listar_objetos "$pasta" >"$fora.bruta" || erro "o bucket de fora não respondeu ($(sem_chaves "$MOTIVO_BUCKET"))."
  chaves_seguras "$pasta" <"$fora.bruta" | cut -f1 | LC_ALL=C sort >"$fora"
  LC_ALL=C comm -12 "$daqui" "$fora" | shuf -n 5 >"$amostra"
  [ -s "$amostra" ] || erro "o ensaio FALHOU: nenhum arquivo das empresas está lá fora fechado com esta chave (rode copia-externa agora e repita; se continuar, alguém mexeu na configuração ou nas cópias)."
  while IFS= read -r -u 3 chave; do
    pedir_externo GET "$pasta$chave.age" "$cifrado" || erro "o ensaio FALHOU: $chave não veio ($(sem_chaves "$MOTIVO_BUCKET"))."
    decifrar "$cifrado" "$claro" || erro "o ensaio FALHOU: $chave: $MOTIVO_BUCKET."
    r=0
    baixar_objeto "$(uri_chave "$chave")" "$original" || r=$?
    [ "$r" != 1 ] || erro "o bucket da VPS não respondeu ($MOTIVO_BUCKET)."
    # Apagado na VPS depois da lista: abriu, e é o que dá para dizer.
    [ "$r" = 2 ] || cmp -s "$claro" "$original" ||
      erro "o ensaio FALHOU: a cópia de $chave lá fora não é o arquivo da VPS (README › Cópia fora da VPS › Se a VPS foi invadida)."
    n=$((n + 1))
  done 3<"$amostra"
  rm -f "$cifrado" "$claro" "$original"
  log "ensaio: $n arquivo(s) das empresas abrem e são iguais aos da VPS"
}

copia_externa_ensaiar() {
  local hoje dia mes futuros banco ensaio tabela n linhas msg r=0
  hoje=$(date +%F)
  na_externa listar_objetos "$EXTERNA_DIARIOS/" >"$TRABALHO/lista" &&
    na_externa listar_objetos "$EXTERNA_MENSAIS/" >"$TRABALHO/lista-meses" || erro "o bucket de fora não respondeu ($(sem_chaves "$MOTIVO_BUCKET"))."
  # Uma data que ainda não chegou não é desta VPS: vira aviso e fica de fora da escolha (se parasse o ensaio, um objeto
  # forjado, que a trava não deixa apagar, tiraria do dono a prova dos 3 meses).
  sed -n "s|^[0-9]*\t$EXTERNA_DIARIOS/\([0-9]\{4\}-[0-9][0-9]-[0-9][0-9]\)/manifesto\.json\.age$|\1|p" "$TRABALHO/lista" | sort >"$TRABALHO/dias"
  sed -n "s|^[0-9]*\t$EXTERNA_MENSAIS/\([0-9]\{4\}-[0-9][0-9]\)/manifesto\.json\.age$|\1|p" "$TRABALHO/lista-meses" | sort >"$TRABALHO/meses"
  futuros=$({ awk -v h="$hoje" '($0 "") > (h "")' "$TRABALHO/dias" && awk -v h="${hoje%-*}" '($0 "") > (h "")' "$TRABALHO/meses"; } | awk 'NR <= 3' | tr '\n' ' ')
  [ -z "$futuros" ] || {
    futuros="há cópias lá fora de datas que ainda não chegaram (${futuros% }): não foi esta VPS que as gravou, e o ensaio não as usa. Alguém tem a chave da cópia (README › Cópia fora da VPS › Se a VPS foi invadida)"
    log "ensaio: ATENÇÃO: $futuros"
  }
  dia=$(awk -v h="$hoje" '($0 "") <= (h "") { d = $0 } END { print d }' "$TRABALHO/dias")
  [ -n "$dia" ] || erro "não há nenhuma cópia completa lá fora (implantar.sh copia-externa agora)."
  mes=$(awk -v h="${hoje%-*}" '($0 "") <= (h "") { m = $0 } END { print m }' "$TRABALHO/meses")
  [ -n "$mes" ] || erro "não há nenhuma cópia mensal completa lá fora (implantar.sh copia-externa agora)."
  log "ensaio: baixando e abrindo a cópia do dia $dia"
  baixar_copia "$EXTERNA_DIARIOS/$dia" "$TRABALHO"
  # Antes de qualquer coisa do dump chegar ao PostgreSQL.
  igual_ao_da_vps "$TRABALHO/$dia" "$dia" || r=$?
  [ "$r" != 2 ] || erro "o ensaio parou: a VPS não tem o backup do dia $dia para comparar, e a cópia sozinha não prova que é dela. Rode implantar.sh backup agora, depois copia-externa agora, e repita."
  [ "$r" = 0 ] || erro "o ensaio FALHOU: a cópia do dia $dia lá fora não é a do backup desta VPS. Se o backup foi refeito depois dela, rode copia-externa agora e repita; se continuar, alguém mexeu nas cópias (README › Cópia fora da VPS › Se a VPS foi invadida)."
  trap 'apagar_ensaios; rm -rf "$TRABALHO_EXTERNO" "$TMP_EXTERNO"' EXIT
  for banco in $(jq -r '.bancos[].banco' "$TRABALHO/$dia/manifesto.json"); do
    ensaio=${banco}_ensaio
    if existe_banco "$ensaio"; then
      [ "$(sql postgres "select shobj_description(oid, 'pg_database') from pg_database where datname = :'nome'" -v "nome=$ensaio")" = "$MARCA_ENSAIO" ] ||
        erro "o banco $ensaio já existe e não é de um ensaio: confira-o antes (nada foi apagado)."
      sql postgres "drop database \"$ensaio\"" || erro "não deu para apagar o $ensaio de um ensaio anterior."
    fi
    # Sem o "próximo passo" do restaurar, que é de uma restauração de verdade.
    # O banco já nasce com a marca do ensaio (RESTAURAR_COMENTARIO): morto à força a qualquer hora, o que sobra é apagado.
    ENSAIOS+=("$ensaio")
    RESTAURAR_COMENTARIO=$MARCA_ENSAIO "$0" restaurar "$dia" "$banco" --como "$ensaio" --pasta "$TRABALHO" 2>&1 | sed '/Próximo passo:/d' || erro "o ensaio FALHOU: $banco não foi restaurado (motivo acima)."
    # O controle tem de ter as empresas; a empresa, os usuários. As outras contagens são só para o dono olhar.
    if [ "$banco" = genesis_control ]; then linhas='empresas'; else linhas='usuarios produtos vendas'; fi
    msg=''
    for tabela in $linhas; do
      n=$(sql "$ensaio" "select count(*) from $tabela") || erro "o ensaio FALHOU: não deu para ler a tabela $tabela do $banco restaurado."
      [ -n "$msg" ] || [ "$n" -gt 0 ] || erro "o ensaio FALHOU: a tabela $tabela do $banco restaurado está vazia."
      msg+="${msg:+, }$tabela: $n"
    done
    log "ensaio: $banco restaurado da cópia de fora e aberto ($msg)"
    apagar_ensaios
  done
  rm -rf "${TRABALHO:?}/$dia"
  ensaiar_mensal "$mes"
  ensaiar_arquivos
  gravar_estado_externo "$(jq -nc --arg d "$dia" --arg f "$(agora_utc)" '{ultimo_ensaio: {dia: $d, fim: $f}}')" || true
  log "ENSAIO OK: a cópia do dia $dia, de fora da VPS, é a do backup dela, abre e restaura; a do mês $mes e os arquivos também abrem; os bancos do ensaio foram apagados. Repita em 3 meses (ponha no seu calendário)."
  # De novo no fim, junto do resultado: no meio do log ninguém vê.
  [ -z "$futuros" ] || log "ATENÇÃO: o ensaio passou, mas $futuros"
}

# conferir_chave_b2: num endpoint do Backblaze, o que a própria chave pode (b2_authorize_account, a API nativa): recusa
# a que vale para outro bucket (a mestra não tem bucket) ou só para um prefixo; avisa o que ela pode a mais (D185).
conferir_chave_b2() {
  local resposta=$TRABALHO/b2.json codigo demais api=${COPIA_EXTERNA_API_B2:-https://api.backblazeb2.com}
  [ -n "${COPIA_EXTERNA_API_B2:-}" ] || [[ $EXTERNA_ENDPOINT == *.backblazeb2.com ]] || return 0
  codigo=$(curl -sS --connect-timeout 20 --max-time 60 --retry 2 -K "$CURL_CFG_EXTERNA" -o "$resposta" -w '%{http_code}' \
    "$api/b2api/v4/b2_authorize_account" 2>/dev/null) || true
  if [ "$codigo" = 401 ]; then
    erro "o Backblaze não aceitou a chave (HTTP 401): confira a identificação e a chave, sem espaços."
  elif [ "$codigo" != 200 ] || ! jq -e '.apiInfo.storageApi.allowed.capabilities | type == "array"' "$resposta" >/dev/null 2>&1; then
    log "ATENÇÃO: não deu para consultar no Backblaze o que esta chave pode (HTTP ${codigo:-000}); confira no site se ela vale só para o bucket $COPIA_EXTERNA_BUCKET"
    return 0
  fi
  jq -e --arg b "$COPIA_EXTERNA_BUCKET" '.apiInfo.storageApi.allowed.buckets | type == "array" and length == 1 and .[0].name == $b' \
    "$resposta" >/dev/null ||
    erro "esta chave não é só do bucket $COPIA_EXTERNA_BUCKET (é a chave mestra, ou a de outro bucket?): ela não pode ficar na VPS. Crie a chave limitada com o preparar-b2.ps1 (README › Cópia fora da VPS)."
  jq -e '(.apiInfo.storageApi.allowed.namePrefix // "") == ""' "$resposta" >/dev/null ||
    erro "esta chave só alcança uma parte do bucket (tem um prefixo): crie outra, para o bucket inteiro."
  demais=$(jq -r '.apiInfo.storageApi.allowed.capabilities - ["listBuckets", "listAllBucketNames", "listFiles", "readFiles", "writeFiles",
    "readBucketRetentions", "readBuckets", "readBucketEncryption", "readFileRetentions", "readFileLegalHolds"] | join(", ")' "$resposta")
  rm -f "$resposta"
  if [ -n "$demais" ]; then
    log "ATENÇÃO: esta chave pode mais do que a cópia precisa ($demais): quem invadisse a VPS poderia usar isso contra as cópias. Prefira a chave do preparar-b2.ps1 (README › Cópia fora da VPS)"
  else
    log "a chave vale só para o bucket $COPIA_EXTERNA_BUCKET e não apaga versões"
  fi
}

# copia_externa_testar: um arquivo pequeno vai, volta e aparece na lista; e as duas proteções do bucket e da chave.
copia_externa_testar() {
  local claro=$TRABALHO/teste.txt chave
  conferir_chave_b2
  chave=$EXTERNA_CONFERENCIA/$(date -u +%Y%m%dT%H%M%SZ).txt.age
  printf 'Teste da cópia fora da VPS, %s\n' "$(agora_utc)" >"$claro"
  cifrar "$claro" "$claro.age" || erro "não deu para cifrar ($MOTIVO_BUCKET)."
  enviar_externo "$claro.age" "$chave" -H 'Content-Type: application/octet-stream' ||
    erro "não deu para enviar ao bucket de fora ($(sem_chaves "$MOTIVO_BUCKET"))."
  conferir_de_volta "$chave" "$(sha256sum "$claro.age" | cut -d' ' -f1)" ||
    erro "não deu para ler de volta do bucket de fora ($(sem_chaves "$MOTIVO_BUCKET"))."
  na_externa listar_objetos "$EXTERNA_CONFERENCIA/" >"$TRABALHO/lista" ||
    erro "não deu para listar o bucket de fora ($(sem_chaves "$MOTIVO_BUCKET"))."
  grep -qF "$(stat -c %s "$claro.age")"$'\t'"$chave" "$TRABALHO/lista" || erro "o arquivo de teste não aparece na lista do bucket de fora."
  # O registro (D189) reconhece as cópias pela versão que o envio devolve: ela tem de estar na lista das versões.
  na_externa listar_versoes "$chave" >"$TRABALHO/lista" 2>/dev/null || erro "não deu para listar as versões do bucket de fora ($(sem_chaves "$MOTIVO_BUCKET"))."
  awk -F'\t' -v v="$VERSAO_FORA" -v e="$ETAG_FORA" '(v != "-" && $2 == v) || (v == "-" && $7 == e) { ok = 1 } END { exit !ok }' "$TRABALHO/lista" ||
    erro "o bucket de fora não devolve, na lista das versões, a versão do arquivo que acabou de receber: sem isso a cópia não sabe o que é dela."
  local trava
  trava=$(na_externa s3 GET '' 'object-lock=' 2>/dev/null | tr -d '\n ') || trava=''
  if [[ $trava == *'<Mode>COMPLIANCE</Mode>'* && $trava =~ \<(Days|Years)\>[0-9]+ ]]; then
    log "o bucket de fora tem a trava (Object Lock) por padrão: nem com a chave se apaga uma cópia recente"
  else
    log "ATENÇÃO: não vi a trava padrão (Object Lock compliance) no bucket de fora: sem ela, quem tiver uma chave que apaga pode apagar as cópias (o preparar-b2.ps1 a liga; README › Cópia fora da VPS)"
  fi
  log "teste da cópia fora da VPS: ok (enviou, leu de volta e listou em $COPIA_EXTERNA_BUCKET)"
}

# copia_externa_conferir_chave: a chave privada da entrada padrão abre o que a pública (COPIA_EXTERNA_DESTINATARIO)
# cifra? Sem rede e sem bucket (o `configurar`, para provar que o dono guardou a chave certa).
copia_externa_conferir_chave() {
  local claro=$TRABALHO/prova
  [[ ${COPIA_EXTERNA_DESTINATARIO:-} =~ ^age1[0-9a-z]{58}$ ]] || erro "COPIA_EXTERNA_DESTINATARIO não é uma chave pública do age (age1...)."
  ler_chave_privada
  head -c 32 /dev/urandom >"$claro"
  cifrar "$claro" "$claro.age" || erro "não deu para cifrar ($MOTIVO_BUCKET)."
  decifrar "$claro.age" "$claro.volta" || erro "$MOTIVO_BUCKET."
  cmp -s "$claro" "$claro.volta" || erro "a chave não devolveu o que foi cifrado."
  log "a chave de abrir as cópias confere com a que fica na VPS"
}

USO_EXTERNA='genesis-backup copia-externa <agora|estado|listar|testar|baixar <AAAA-MM-DD|AAAA-MM> <pasta>|baixar-arquivos|ensaiar|conferir-chave> (listar, baixar e baixar-arquivos: [--ate AAAA-MM-DD])'
ATE_EXTERNO=''
copia_externa() {
  local sub=${1:-} origem
  shift || true
  ATE_EXTERNO=''
  case "$sub" in
    listar | baixar | baixar-arquivos)
      # O --ate é sempre o fim da linha.
      if [ $# -ge 2 ] && [ "${*: -2:1}" = --ate ]; then
        ler_ate "${*: -1}"
        set -- "${@:1:$#-2}"
      fi
      ;;
  esac
  case "$sub" in
    agora)
      exigir_bucket
      copia_externa_agora "$@"
      return
      ;;
    baixar)
      [ $# -eq 2 ] && origem=$(origem_da_copia "$1") || erro "uso: $USO_EXTERNA"
      [ -d "$2" ] && [ -w "$2" ] || erro "a pasta $2 não existe (ou não dá para gravar nela)."
      ;;
    estado | listar | testar | baixar-arquivos | ensaiar | conferir-chave) [ $# -eq 0 ] || erro "uso: $USO_EXTERNA" ;;
    *) erro "uso: $USO_EXTERNA" ;;
  esac
  # As consultas podem rodar durante uma cópia: cada uma com a pasta dela.
  isolar_externa "externa-$sub-$$"
  case "$sub" in
    conferir-chave)
      copia_externa_conferir_chave
      return
      ;;
    estado)
      exigir_bucket
      preparar_bucket
      copia_externa_estado
      return
      ;;
  esac
  exigir_externa
  preparar_externa
  case "$sub" in
    listar) copia_externa_listar ;;
    testar) copia_externa_testar ;;
    baixar)
      ler_chave_privada
      baixar_copia "$origem" "$2"
      log "OK: cópia de $1 baixada e aberta em $DIA_BAIXADO/ (pronta para o restaurar $DIA_BAIXADO todos --pasta)"
      ;;
    baixar-arquivos)
      exigir_bucket
      preparar_bucket
      ler_chave_privada
      copia_externa_baixar_arquivos
      ;;
    ensaiar)
      exigir DATABASE_URL
      exigir_bucket
      preparar_bucket
      preparar_banco
      ler_chave_privada
      copia_externa_ensaiar
      ;;
  esac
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
  local ajuste
  while IFS= read -r ajuste; do
    [ -z "$ajuste" ] || sql_do_dump "$destino" "$ajuste" || return 1
  done <<<"$ajustes"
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

# conferir_criacao BANCO CREATE AJUSTES: o CREATE DATABASE e os ALTER DATABASE ... SET tirados do dump, contra um formato
# fechado (D189): um dump forjado lá fora poderia trazer um metacomando do psql (`\!` roda um programa) ou outro comando
# depois de um `;`. Só valores simples entre aspas, sem barra invertida, e um `;` só, no fim.
conferir_criacao() {
  local ajuste valor="'[^'\\;[:cntrl:]]*'" re
  re="^CREATE DATABASE $1 WITH TEMPLATE = template0( (ENCODING|LOCALE|LC_COLLATE|LC_CTYPE|ICU_LOCALE|BUILTIN_LOCALE) = '[A-Za-z0-9_.@-]+'| LOCALE_PROVIDER = (icu|libc|builtin))*;\$"
  [[ $2 =~ $re ]] || erro "o CREATE DATABASE do dump de $1 está fora do formato esperado (dump forjado ou estragado?): $(cut -c1-200 <<<"${2@Q}"). Nada foi criado."
  re="^ALTER DATABASE $1 SET (\"[A-Za-z_][A-Za-z0-9_.]*\"|[A-Za-z_][A-Za-z0-9_.]*) TO $valor(, $valor)*;\$"
  while IFS= read -r ajuste; do
    [ -z "$ajuste" ] || [[ $ajuste =~ $re ]] ||
      erro "um ALTER DATABASE do dump de $1 está fora do formato esperado (dump forjado ou estragado?): $(cut -c1-200 <<<"${ajuste@Q}"). Nada foi criado."
  done <<<"$3"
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
  conferir_criacao "$original" "$criar" "$ajustes"
  criar=${criar/#"CREATE DATABASE $original "/"CREATE DATABASE $tmp "}
  ajustes=${ajustes//"ALTER DATABASE $original "/"ALTER DATABASE $tmp "}
  # Daqui em diante o temporário é desta chamada: um sinal (antes, durante ou depois do CREATE) o apaga.
  BANCO_TEMPORARIO=$tmp
  BANCO_DESTINO=$destino
  SINAIS_ANTES_RESTAURACAO=$(trap -p INT TERM HUP)
  trap 'interromper_restauracao 130 INT' INT
  trap 'interromper_restauracao 143 TERM' TERM
  trap 'interromper_restauracao 129 HUP' HUP
  # Os ajustes (ALTER DATABASE ... SET) ficam no banco, não no nome: valem depois do RENAME. A marca sai antes dele (ou
  # dá lugar à do ensaio, em RESTAURAR_COMENTARIO: o banco nunca aparece com o nome final sem ela).
  local comentario=null
  [ -z "${RESTAURAR_COMENTARIO:-}" ] || comentario="'${RESTAURAR_COMENTARIO//\'/\'\'}'"
  if ! sql_do_dump postgres "$criar" ||
    ! sql postgres "comment on database \"$tmp\" is '$MARCA_RESTAURACAO'" ||
    ! preencher_banco "$arquivo" "$tmp" "$ajustes" ||
    ! sql postgres "comment on database \"$tmp\" is $comentario" ||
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
  # Sem pipe: com a cópia desligada a frase não lê a entrada, e o jq sairia com SIGPIPE (o estado, com erro).
  frase_externa <<<"$(jq -c '.copia_externa // null' "$arquivo")"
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
  copia-externa) copia_externa "$@" ;;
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
