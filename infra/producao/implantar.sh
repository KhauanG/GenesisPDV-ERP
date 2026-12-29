#!/usr/bin/env bash
# Genesis: implantação, volta atrás, tarefas, backup, token de monitoramento e página de download do PDV na VPS
# (Implantação do piloto, I1 e I1b; README desta pasta).
#
#   implantar.sh implantar <versao>   # migra e sobe a versão (imagens genesis-api, genesis-web e genesis-backup
#                                     # :<versao> já carregadas; arquivos em /opt/genesis/releases/<versao>)
#                                     # (GENESIS_BANCO_NOVO=1: instalação nova, cria o banco vazio)
#   implantar.sh voltar               # volta para a versão anterior (sem desfazer migrações)
#   implantar.sh estado               # versões, containers e saúde
#   implantar.sh tarefa <comando> [argumentos...]
#                                     # comando da API na imagem atual: admin-criar, empresa-criar, migrar-controle,
#                                     # migrar-empresas, empresa-provisionamento, ncm-atualizar, particoes,
#                                     # referencias, pos-restauracao (com a API parada, depois de restaurar o
#                                     # banco de uma empresa: README › Restaurar)
#   implantar.sh backup <agora|estado|listar|restaurar|psql> [argumentos...]
#                                     # o genesis-backup do container em execução (README › Backup)
#   implantar.sh copia-externa <configurar|testar|agora|estado|listar|baixar <dia ou mês> <pasta>|baixar-arquivos|ensaiar>
#                                     # a cópia cifrada dos backups no Backblaze B2 (listar, baixar e
#                                     # baixar-arquivos: --ate AAAA-MM-DD = como estava lá fora nesse dia, se alguém
#                                     # ocultou ou trocou as cópias) (README › Cópia fora da VPS)
#   implantar.sh token-monitor [--arquivo <caminho>]
#                                     # gera (ou troca) o token do /api/saude/detalhada (README › Monitoramento)
#   implantar.sh pdv <atual|publicar <versao> <publicado_em>|retirar>
#                                     # instalador do PDV da página de download: o sha256 do publicado, publica o
#                                     # que chega em tar na entrada, ou tira todos (a página volta a dizer "ainda não
#                                     # foi publicado") (README › Página de download do PDV)
#   implantar.sh pdv minima [<X.Y.Z> [--forcar] | <X.Y.Z> --desfazer]
#                                     # versão mínima do PDV: marca a publicada na página (a ativação de um caixa
#                                     # abaixo dela é recusada), tira a marca, ou mostra a atual (README › Versão
#                                     # mínima do PDV)
#   implantar.sh logs [guardar]       # logs da API guardados antes de cada troca do container (e os reinícios do
#                                     # atual); `guardar` guarda agora (README › A API reiniciou sozinha)
#   implantar.sh migrar-banco <pasta das cópias do dia> [--sem-arquivos] [--recomecar-outro-dia]
#                [--manter-outros-servidores]
#                                     # a saída do Cloud SQL, de uma vez: restaura as cópias resgatadas no banco da
#                                     # VPS, copia os arquivos do bucket do Google e implanta esta versão; rodar de
#                                     # novo continua de onde parou, com as cópias do mesmo dia (README › Migração do
#                                     # Cloud SQL para a VPS)
#
# Ordem do `implantar`: banco e arquivos na VPS no ar (genesis-postgres e genesis-armazenamento, o usuário `genesis`,
# o bucket e as travas) → migração do controle → migração das empresas (canário, depois lotes) → nova API, novo ERP e
# novo backup (`up --wait`, healthchecks). As migrações seguem o padrão expandir/contrair: a API anterior continua
# funcionando com o schema novo, então uma falha antes da troca deixa a versão anterior no ar, e uma falha depois da
# troca volta sozinha para ela.
# Travas do banco na VPS (banco-na-vps BV-B2; README › Banco e arquivos na VPS): o `implantar` (e o `tarefa`) recusa,
# sem mudar nada, quando falta o segredos/genesis-servicos.env (a migração do Cloud SQL pendente) e quando o
# genesis_control não existe no genesis-postgres (banco vazio: a migração do controle criaria um controle novo, sem
# dados, e a API subiria "saudável"), salvo GENESIS_BANCO_NOVO=1 (instalação nova de verdade); o `implantar` e o
# `voltar` recusam a versão do tempo do Cloud SQL (o compose dela não tem o genesis-postgres).
# Migração do Cloud SQL (banco-na-vps BV-B3; README › Migração do Cloud SQL para a VPS): o `migrar-banco` gera o
# genesis-servicos.env a partir do genesis-google.env (a mesma senha; marcado na primeira linha, com o dia das cópias
# na segunda), restaura banco a banco as cópias da pasta do resgate, corrige o host em servidores_banco, copia os
# arquivos do bucket do Google e termina pelo fluxo do `implantar`, com a trava das implantações o tempo todo. Enquanto
# ele não termina (o genesis-servicos.env marcado e sem o versoes/migracao-banco), o `implantar` recusa: a migração
# pela metade (o controle restaurado, uma empresa não, ou o host ainda do proxy) subiria uma API "saudável" sem parte
# dos dados. No fim, a marca dá lugar à linha da migração concluída (a cópia do cofre já sai sem ela).
# Antes de recriar o genesis-api (implantar, voltar, volta automática, token-monitor), o log dele vai para $PASTA/logs
# (as últimas linhas e, se o Docker o reiniciou, o trecho em volta do último reinício): o `docker logs` some com o
# container (a causa do reinício de 04/11/2026 se perdeu assim).
# Variáveis (teste local da stack): GENESIS_PASTA (padrão /opt/genesis), GENESIS_COMPOSE_EXTRA (override do Compose),
# GENESIS_ESPERA_SEGUNDOS (padrão 240).
set -euo pipefail

PASTA=${GENESIS_PASTA:-/opt/genesis}
VERSOES=$PASTA/versoes
ESPERA=${GENESIS_ESPERA_SEGUNDOS:-240}
MANTER_RELEASES=5
# Página de download do PDV: download/pdv é montada só leitura no genesis-web (docker-compose.yml); os temporários
# ficam em download/.recebendo.* (fora da montagem, no mesmo disco: a troca é um rename).
DOWNLOAD=$PASTA/download
DOWNLOAD_PDV=$DOWNLOAD/pdv
GID_NGINX=101
# Logs da API guardados (guardar_logs_api): as últimas LOGS_LINHAS linhas por arquivo e, se o Docker reiniciou o
# container (RestartCount > 0), também o trecho de LOGS_QUEDA_ANTES_MIN minutos antes a LOGS_QUEDA_DEPOIS_MIN minutos
# depois do último reinício (até LOGS_LINHAS linhas); no máximo LOGS_MANTER arquivos e nenhum com mais de LOGS_DIAS dias.
LOGS=$PASTA/logs
LOGS_LINHAS=5000
LOGS_QUEDA_ANTES_MIN=30
LOGS_QUEDA_DEPOIS_MIN=2
LOGS_MANTER=20
LOGS_DIAS=30
# Banco e arquivos na VPS (banco-na-vps BV-B2): o segredo que a API, a tarefa e o backup leem (DATABASE_URL e
# ARMAZENAMENTO_*) e o do tempo do Cloud SQL (a presença dele, sem o primeiro, é a migração pendente).
SEGREDOS=$PASTA/segredos
SERVICOS_ENV=$SEGREDOS/genesis-servicos.env
GOOGLE_ENV=$SEGREDOS/genesis-google.env
POSTGRES_ENV=$SEGREDOS/genesis-postgres.env
ARMAZENAMENTO_ENV=$SEGREDOS/genesis-armazenamento.env
# A cópia fora da VPS (banco-na-vps BV-B5): opcional; sem ele, desligada.
COPIA_ENV=$SEGREDOS/genesis-copia-externa.env
VOLUMES_DADOS=(genesis-postgres-dados genesis-objetos)
# Migração do Cloud SQL (banco-na-vps BV-B3): a primeira linha do genesis-servicos.env que ela gera (rodar de novo
# continua com ele), a linha dele com o dia das cópias da primeira execução (a retomada recusa outro dia), a primeira
# linha que troca a marca no fim (o arquivo deixa de ser o da migração pela metade, mesmo sem o registro), o registro
# da migração concluída (depois dele o `implantar` volta ao normal e o `migrar-banco` recusa), a pasta de preparo das
# cópias (dentro de $PASTA, dono 70: o usuário do genesis-backup lê) e o que o genesis-servicos.env aponta (os nomes
# dos serviços na rede genesis-interna, os mesmos do instalar.sh).
MARCA_MIGRACAO='# genesis-servicos.env gerado pelo implantar.sh migrar-banco'
LINHA_DIA_COPIAS='# dia das cópias: '
MARCA_CONCLUIDA='# genesis-servicos.env da migração do Cloud SQL (implantar.sh migrar-banco), concluída em'
MIGRACAO_CONCLUIDA=$VERSOES/migracao-banco
PREPARO=$PASTA/.migrar-banco
UID_BACKUP=70
HOST_BANCO=genesis-postgres
ENDPOINT_ARMAZENAMENTO=http://genesis-armazenamento:9000
BUCKET_ARQUIVOS=genesis-arquivos
# O usuário da API no RustFS (BV-B8): as ARMAZENAMENTO_CHAVE_* do genesis-servicos.env são a chave dele (nunca a raiz,
# que fica no genesis-armazenamento.env, só do RustFS e do backup); o garantir-bucket o cria com a política genesis-api.
USUARIO_API=genesis-api
# Só o `migrar-banco` liga (o `implantar` do fim dele passa pela trava da migração pela metade); nunca do ambiente.
MIGRANDO=

passo() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok() { printf '\033[1;32mOK:\033[0m %s\n' "$*"; }
aviso() { printf '\033[1;33mATENÇÃO: %s\033[0m\n' "$*" >&2; }
erro() {
  printf '\033[1;31mERRO: %s\033[0m\n' "$*" >&2
  exit 1
}

ler_versao() { [ -s "$VERSOES/$1" ] && cat "$VERSOES/$1" || true; }

# docker compose da versão $1 (o docker-compose.yml da própria release; projeto e .env em $PASTA).
compose() {
  local versao=$1
  shift
  local arquivos=(-f "$PASTA/releases/$versao/docker-compose.yml")
  [ -n "${GENESIS_COMPOSE_EXTRA:-}" ] && arquivos+=(-f "$GENESIS_COMPOSE_EXTRA")
  GENESIS_VERSAO=$versao docker compose --project-directory "$PASTA" "${arquivos[@]}" "$@"
}

# Imagens de uma versão: as releases anteriores ao I1b não têm o genesis-backup (voltar para uma delas tira o backup
# do ar até a próxima implantação; README › Backup).
imagens_da_versao() {
  echo genesis-api genesis-web
  grep -q 'image: genesis-backup:' "$PASTA/releases/$1/docker-compose.yml" && echo genesis-backup || true
}

# A versão tem o banco na VPS (o serviço genesis-postgres no docker-compose.yml dela; banco-na-vps BV-B2).
tem_banco_local() { grep -qE '^ {2}genesis-postgres:' "$PASTA/releases/$1/docker-compose.yml"; }

servicos_da_versao() {
  if tem_banco_local "$1"; then
    echo genesis-postgres genesis-armazenamento genesis-api genesis-web genesis-backup
    return 0
  fi
  # A lista do tempo do Cloud SQL: só para mensagens (conferir_banco_local recusa subir essas versões).
  echo genesis-cloudsql-proxy genesis-api genesis-web
  grep -q 'image: genesis-backup:' "$PASTA/releases/$1/docker-compose.yml" && echo genesis-backup || true
}

# Recusa a versão do tempo do Cloud SQL ($1), no `implantar` e no `voltar`: subir o compose dela tiraria o banco e os
# arquivos da VPS do ar (o --remove-orphans do `subir`) e a API ficaria apontando para um proxy sem banco.
conferir_banco_local() {
  tem_banco_local "$1" ||
    erro "a versão $1 ainda usa o Cloud SQL, que não existe mais (o docker-compose.yml dela não tem o genesis-postgres); implante uma versão nova."
}

conferir_versao() {
  local versao=$1
  [[ $versao =~ ^[A-Za-z0-9._-]{1,64}$ ]] || erro "versão inválida: '$versao'."
  [ -f "$PASTA/releases/$versao/docker-compose.yml" ] ||
    erro "faltam os arquivos da versão $versao em $PASTA/releases/$versao (o workflow envia; à mão: README › Implantar sem o GitHub)."
  local img
  for img in $(imagens_da_versao "$versao"); do
    docker image inspect "$img:$versao" >/dev/null 2>&1 || erro "imagem $img:$versao não carregada (docker load)."
  done
}

# Grava a versão em produção: versoes/atual, versoes/anterior, o GENESIS_VERSAO do .env (para o `docker compose`
# manual em /opt/genesis) e os links docker-compose.yml e implantar.sh → release atual.
registrar() {
  local nova=$1 anterior=$2
  mkdir -p "$VERSOES"
  [ -n "$anterior" ] && [ "$anterior" != "$nova" ] && echo "$anterior" >"$VERSOES/anterior"
  echo "$nova" >"$VERSOES/atual"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $nova" >>"$VERSOES/historico"
  if grep -q '^GENESIS_VERSAO=' "$PASTA/.env"; then
    sed -i "s|^GENESIS_VERSAO=.*|GENESIS_VERSAO=$nova|" "$PASTA/.env"
  else
    echo "GENESIS_VERSAO=$nova" >>"$PASTA/.env"
  fi
  ln -sfn "releases/$nova/docker-compose.yml" "$PASTA/docker-compose.yml"
  ln -sfn "releases/$nova/implantar.sh" "$PASTA/implantar.sh"
}

# Sobe banco, arquivos, API, ERP e backup da versão e espera os healthchecks.
subir() {
  local versao=$1
  # shellcheck disable=SC2046 # lista de serviços de uma palavra cada
  compose "$versao" up -d --wait --wait-timeout "$ESPERA" --remove-orphans $(servicos_da_versao "$versao")
}

# Guarda o log do genesis-api em execução, com data e hora de cada linha (stdout e stderr: o "JavaScript heap out of
# memory" do V8 sai no stderr), em logs/api-<AAAAMMDDTHHMMSSZ>-<versão do container>.log, antes de o container ser
# recriado ($1: o motivo, na primeira linha do arquivo). As últimas LOGS_LINHAS linhas são só as horas antes da troca
# (o pino-http escreve uma linha por requisição, e o healthcheck sozinho dá ~5.760 por dia): quando o Docker já
# reiniciou o container (RestartCount > 0), vai antes delas o trecho em volta do último reinício (o StartedAt é a
# subida do processo novo, logo depois da queda), que guarda a queda mesmo com a troca horas ou dias depois. Sem o
# container, não faz nada; uma falha só avisa (não impede a troca de versão).
guardar_logs_api() {
  local motivo=$1 versao arquivo estado reinicios iniciado inicio desde='' ate=''
  docker inspect genesis-api >/dev/null 2>&1 || return 0
  versao=$(docker inspect -f '{{.Config.Image}}' genesis-api 2>/dev/null || true)
  versao=${versao#genesis-api:}
  [[ $versao =~ ^[A-Za-z0-9._-]{1,64}$ ]] || versao=desconhecida
  estado=$(docker inspect -f '{{.RestartCount}} {{.State.StartedAt}}' genesis-api 2>/dev/null || true)
  reinicios=${estado%% *}
  iniciado=${estado#* }
  [[ $reinicios =~ ^[0-9]+$ ]] || reinicios='?'
  [[ $iniciado =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]+)?Z$ ]] || iniciado='?'
  if [[ $reinicios =~ ^[1-9][0-9]*$ ]] && [ "$iniciado" != '?' ] && inicio=$(date -u -d "$iniciado" +%s 2>/dev/null); then
    desde=$(date -u -d "@$((inicio - LOGS_QUEDA_ANTES_MIN * 60))" +%Y-%m-%dT%H:%M:%SZ)
    ate=$(date -u -d "@$((inicio + LOGS_QUEDA_DEPOIS_MIN * 60))" +%Y-%m-%dT%H:%M:%SZ)
  fi
  arquivo=$LOGS/api-$(date -u +%Y%m%dT%H%M%SZ)-$versao.log
  # Os logs trazem ids e IPs das requisições: pasta 700 e arquivos 600, como os segredos.
  if (
    umask 077
    mkdir -p "$LOGS"
    chmod 700 "$LOGS"
    {
      echo "# genesis-api $versao (no ar desde $iniciado, reinícios=$reinicios); guardado em $(date -u +%Y-%m-%dT%H:%M:%SZ) antes de: $motivo"
      # Só o último reinício (o Docker não guarda o StartedAt dos anteriores); o json-file (10 MB × 5) tem de ainda
      # ter as linhas. Num pico de log, as LOGS_LINHAS do fim do trecho (a queda e a volta).
      if [ -n "$desde" ]; then
        echo "# --- em volta do último reinício pelo Docker: de $desde a $ate (até $LOGS_LINHAS linhas) ---"
        docker logs --timestamps --since "$desde" --until "$ate" genesis-api 2>&1 | tail -n "$LOGS_LINHAS"
        echo "# --- as últimas $LOGS_LINHAS linhas ---"
      fi
      docker logs --timestamps --tail "$LOGS_LINHAS" genesis-api 2>&1
    } >"$arquivo"
  ); then
    ok "log da API ($versao) guardado em $arquivo"
  else
    aviso "não foi possível guardar o log da API em $arquivo; seguindo sem ele."
  fi
  limpar_logs
}

# Retenção dos logs guardados: apaga os com mais de LOGS_DIAS dias e, dos que sobram, os mais antigos além de
# LOGS_MANTER (o nome começa pela data UTC: a ordem do glob é a cronológica).
limpar_logs() {
  [ -d "$LOGS" ] || return 0
  find "$LOGS" -maxdepth 1 -type f -name 'api-*.log' -mtime +"$LOGS_DIAS" -delete 2>/dev/null || true
  local arquivos=("$LOGS"/api-*.log) excesso
  [ -e "${arquivos[0]}" ] || return 0
  excesso=$((${#arquivos[@]} - LOGS_MANTER))
  if [ "$excesso" -gt 0 ]; then
    rm -f -- "${arquivos[@]:0:excesso}"
  fi
}

# `implantar.sh logs`: o container atual (desde quando está no ar e quantas vezes o Docker o reiniciou) e os logs
# guardados; `logs guardar` guarda agora (ex.: antes de um `docker compose up -d` à mão, que também recria a API).
logs() {
  case "${1:-}" in
    '') ;;
    guardar)
      guardar_logs_api "implantar.sh logs guardar"
      return 0
      ;;
    *) erro "uso: implantar.sh logs [guardar]" ;;
  esac
  local estado f n=0
  estado=$(docker inspect -f '{{.Config.Image}}, no ar desde {{.State.StartedAt}}, reinícios={{.RestartCount}}' genesis-api 2>/dev/null || true)
  echo "Container genesis-api: ${estado:-não existe}"
  echo "  (reinícios > 0 = o processo caiu e o Docker subiu de novo; o log do container atual: docker logs genesis-api --since 1h)"
  echo
  echo "Logs guardados em $LOGS (antes de cada troca do container; os $LOGS_MANTER últimos, até $LOGS_DIAS dias), do mais antigo ao mais recente:"
  for f in "$LOGS"/api-*.log; do
    [ -e "$f" ] || continue
    printf '  %6s  %s\n' "$(du -h "$f" | cut -f1)" "${f##*/}"
    n=$((n + 1))
  done
  [ "$n" -gt 0 ] || echo "  (nenhum ainda)"
  echo
  echo "Ler: less $LOGS/<arquivo>"
  echo "A queda: grep -n -E '\"level\":(50|60)|heap out of memory|FATAL ERROR|sinal SIG' $LOGS/<arquivo> | tail -n 40"
}

# Apaga imagens e releases que não são a atual nem a anterior (as releases guardam as últimas $MANTER_RELEASES).
limpar() {
  local atual anterior
  atual=$(ler_versao atual)
  anterior=$(ler_versao anterior)
  for img in genesis-api genesis-web genesis-backup; do
    docker image ls "$img" --format '{{.Tag}}' | while read -r tag; do
      [ "$tag" = "$atual" ] || [ "$tag" = "$anterior" ] || [ "$tag" = '<none>' ] || docker image rm "$img:$tag" >/dev/null || true
    done
  done
  # Nomes de versão são gerados pelo workflow (sem espaço nem quebra de linha): `ls -t` basta para ordenar.
  # shellcheck disable=SC2012
  ls -1t "$PASTA/releases" 2>/dev/null | tail -n +$((MANTER_RELEASES + 1)) | while read -r rel; do
    [ "$rel" = "$atual" ] || [ "$rel" = "$anterior" ] || rm -rf "${PASTA:?}/releases/$rel"
  done
  docker image prune -f >/dev/null || true
}

# --- Banco e arquivos na VPS (banco-na-vps BV-B2; README › Banco e arquivos na VPS) ---------------------------------

# Sem o genesis-servicos.env a implantação recusa antes de tudo ($1: o implantar.sh da release, para as instruções).
# Com o genesis-google.env do tempo do Cloud SQL, é a migração pendente (o vigia implanta o merge antes dela: a recusa
# é de propósito e nada muda); sem nenhum dos dois, falta rodar o instalar.sh, que gera o arquivo numa instalação nova
# (e recusa gerar outro se o volume do banco já tem um banco: aí o arquivo volta do cofre de senhas).
exigir_servicos() {
  local script=$1
  if [ -s "$SERVICOS_ENV" ]; then
    # O arquivo da migração que ainda não terminou: o controle pode estar restaurado e uma empresa não (ou o host de
    # servidores_banco ainda o do proxy); a migração do controle passaria e a API subiria sem parte dos dados.
    if [ -z "$MIGRANDO" ] && servicos_da_migracao && [ ! -s "$MIGRACAO_CONCLUIDA" ]; then
      erro "migração do banco pela metade: o $SERVICOS_ENV foi gerado pelo migrar-banco, que ainda não terminou. Nada foi mudado. Na VPS, rode de novo: bash $script migrar-banco <pasta das cópias do dia> (continua de onde parou; README › Migração do Cloud SQL para a VPS)."
    fi
    return 0
  fi
  if [ -e "$GOOGLE_ENV" ]; then
    erro "migração do banco pendente: falta $SERVICOS_ENV (esta VPS tinha o banco no Cloud SQL). Nada foi mudado. Na VPS: bash $script migrar-banco <pasta das cópias do dia> (README › Banco e arquivos na VPS)."
  fi
  erro "falta $SERVICOS_ENV: rode antes o instalar.sh desta versão (bash ${script%/*}/instalar.sh), que gera o arquivo numa instalação nova. Se esta VPS já tem o banco (o volume genesis-postgres-dados com dados), restaure o arquivo do cofre de senhas: um arquivo novo teria outra senha, que a role genesis não conhece. Nada foi mudado."
}

# psql do superusuário `postgres` dentro do genesis-postgres, pelo socket local (sem senha e sem rede): o SQL vem
# da entrada padrão, nunca da linha de comando (que o `ps` do host mostra). psql_banco: no banco $1.
psql_banco() {
  local banco=$1
  shift
  docker exec -i genesis-postgres psql -X -q -v ON_ERROR_STOP=1 -U postgres -d "$banco" "$@"
}
psql_postgres() { psql_banco postgres "$@"; }

# Decodifica só as sequências %XX da URL, como o pg-connection-string da API (decodeURIComponent da userinfo) e o
# decodificar_url do genesis-backup: `+` continua `+` e a barra invertida é literal; um `%` que não abre um %XX válido
# fica como está.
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

# Cria no genesis-postgres a role do DATABASE_URL de genesis-servicos.env (o `genesis`), com LOGIN, CREATEDB e
# CREATEROLE e sem SUPERUSER (como no Cloud SQL: ela cria os bancos e as roles das empresas) e a senha da URL,
# decodificada como a API decodifica. Se a role já existe, não mexe nela (só avisa se faltar um dos três atributos).
# A senha vai só no SQL pela entrada padrão (as aspas simples dobradas; a barra invertida é literal com o
# standard_conforming_strings), e o log_min_error_statement = panic da sessão impede que um erro leve o comando, com a
# senha, para o log do PostgreSQL.
garantir_usuario_genesis() {
  local url usuario senha resultado
  local re='^postgres(ql)?://([^:@/]+):([^@]*)@([^:/?]+)(:([0-9]+))?(/[^?]*)?(\?.*)?$'
  url=$(sed -n 's/^DATABASE_URL=//p' "$SERVICOS_ENV" | tail -n 1)
  [[ $url =~ $re ]] ||
    erro "DATABASE_URL de $SERVICOS_ENV fora do formato postgres://usuario:senha@genesis-postgres:5432/genesis_control (valor não exibido)."
  usuario=$(decodificar_url "${BASH_REMATCH[2]}")
  senha=$(decodificar_url "${BASH_REMATCH[3]}")
  [[ $usuario =~ ^[a-z_][a-z0-9_]{0,62}$ ]] || erro "o usuário do DATABASE_URL de $SERVICOS_ENV não é um nome simples de role (ex.: genesis)."
  [ "$usuario" != postgres ] || erro "o DATABASE_URL de $SERVICOS_ENV usa o superusuário postgres: a API entra com o genesis, sem SUPERUSER."
  [ -n "$senha" ] || erro "o DATABASE_URL de $SERVICOS_ENV não tem senha."
  resultado=$(
    {
      echo 'set log_min_error_statement = panic;'
      echo 'set log_statement = none;'
      echo "select count(*) = 0 as criar from pg_roles where rolname = '$usuario' \\gset"
      echo '\if :criar'
      printf "create role \"%s\" login createdb createrole password '%s';\n" "$usuario" "${senha//\'/\'\'}"
      echo '\echo criada'
      echo '\else'
      echo "select 'existe ' || (rolcanlogin and rolcreatedb and rolcreaterole and not rolsuper) from pg_roles where rolname = '$usuario';"
      echo '\endif'
    } | psql_postgres -At 2>&1
  ) || erro "não deu para garantir a role $usuario no genesis-postgres (nada foi migrado nem trocado)."
  case "$resultado" in
    criada) ok "role $usuario criada no genesis-postgres (LOGIN, CREATEDB, CREATEROLE; senha do DATABASE_URL)" ;;
    # A senha da role que já existe não é conferida aqui: se não for a do DATABASE_URL, a migração do controle falha
    # na autenticação (nada é escrito) e o arquivo certo é o do cofre de senhas.
    'existe true') ok "role $usuario já existia no genesis-postgres; mantida (com a senha de quando nasceu: se não for a do DATABASE_URL, a migração do controle recusa na autenticação)" ;;
    'existe false') aviso "a role $usuario já existia no genesis-postgres sem LOGIN, CREATEDB ou CREATEROLE (ou com SUPERUSER); mantida como está (README › Banco e arquivos na VPS)." ;;
    *) erro "resposta inesperada do genesis-postgres ao garantir a role $usuario (nada foi migrado nem trocado)." ;;
  esac
}

# Trava do banco vazio ($1: o implantar.sh da release, para as instruções): o genesis_control tem de existir no
# genesis-postgres, salvo GENESIS_BANCO_NOVO=1 (instalação nova de verdade). Sem ela, a migração do controle criaria
# um controle novo e vazio (num servidor esperando a restauração das cópias do Cloud SQL), depois disso o `restaurar`
# recusaria (nunca escreve por cima) e a API subiria "saudável" sem dados.
exigir_controle() {
  local script=$1 n
  n=$(echo "select count(*) from pg_database where datname = 'genesis_control';" | psql_postgres -At 2>/dev/null) ||
    erro "não deu para consultar o genesis-postgres (ele está no ar? bash $script estado). Nada foi migrado nem trocado."
  if [ "$n" = 1 ]; then
    ok "genesis_control presente no genesis-postgres"
  elif [ "${GENESIS_BANCO_NOVO:-}" = 1 ]; then
    aviso "GENESIS_BANCO_NOVO=1: o genesis_control não existe no genesis-postgres e a migração do controle vai criá-lo vazio (instalação nova)."
  else
    erro "banco vazio: o genesis_control não existe no genesis-postgres; a implantação recusa para não criar um controle novo, sem dados (nada foi migrado nem trocado). Saindo do Cloud SQL: bash $script migrar-banco <pasta das cópias do dia>. Instalação nova de verdade: GENESIS_BANCO_NOVO=1 bash $script implantar <versão> (README › Banco e arquivos na VPS)."
  fi
}

# Os volumes externos dos dados existem (o instalar.sh cria).
exigir_volumes() {
  local script=$1 volume
  for volume in "${VOLUMES_DADOS[@]}"; do
    docker volume inspect "$volume" >/dev/null 2>&1 ||
      erro "falta o volume $volume: rode antes o instalar.sh desta versão (bash ${script%/*}/instalar.sh). Nada foi mudado."
  done
}

# O genesis-servicos.env (com a chave própria da API: separar_chave_api) e os volumes externos, banco e arquivos no
# ar, a role `genesis`, o bucket e o usuário da API no RustFS (genesis-backup garantir-bucket, num container avulso da
# imagem da versão, com a chave raiz). O passo 1/4 da implantação e o passo 3 do migrar-banco (que ainda não tem o
# genesis_control: ele vem da restauração).
subir_banco_local() {
  local versao=$1 script=$2
  exigir_servicos "$script"
  if separar_chave_api; then
    ok "as ARMAZENAMENTO_CHAVE_* do $SERVICOS_ENV eram a chave raiz do RustFS: agora são a chave própria da API ($USUARIO_API; o DATABASE_URL e o resto do arquivo não mudaram). Guarde a cópia nova do arquivo no cofre."
  fi
  exigir_volumes "$script"
  compose "$versao" up -d --wait --wait-timeout "$ESPERA" genesis-postgres genesis-armazenamento ||
    erro "o banco e os arquivos na VPS não ficaram saudáveis em ${ESPERA}s (nada foi migrado nem trocado). Confira na VPS com bash $script estado."
  garantir_usuario_genesis
  compose "$versao" run --rm --no-deps -T genesis-backup garantir-bucket ||
    erro "não deu para garantir o bucket e o usuário da API no genesis-armazenamento (nada foi migrado nem trocado; a mensagem do genesis-backup está acima)."
}

# Passo 1/4 da implantação: subir_banco_local e a trava do banco vazio.
preparar_banco_local() {
  local versao=$1 script=$2
  subir_banco_local "$versao" "$script"
  exigir_controle "$script"
  ok "banco e arquivos na VPS no ar"
}

implantar() {
  local nova=${1:-}
  [ -n "$nova" ] || erro "uso: implantar.sh implantar <versao>"
  conferir_versao "$nova"
  conferir_banco_local "$nova"
  implantar_com_trava "$nova"
}

# O fluxo da implantação da versão $1 (já conferida com conferir_versao e conferir_banco_local). Quem chama já tem a
# trava das implantações (o flock do fim deste script, pego uma vez para qualquer ação): o `implantar` e o
# `migrar-banco` (BV-B3), que termina a migração por aqui sem soltar a trava no meio.
implantar_com_trava() {
  local nova=$1 atual
  atual=$(ler_versao atual)
  # As instruções das mensagens apontam o script da release nova: o link $PASTA/implantar.sh só muda no `registrar`
  # (até lá é o da versão anterior, que pode não ter o `logs`, e na primeira instalação nem existe).
  local script=$PASTA/releases/$nova/implantar.sh
  passo "Implantando $nova (em produção: ${atual:-nenhuma})"

  passo "1/4 Banco e arquivos na VPS"
  preparar_banco_local "$nova" "$script"

  passo "2/4 Migração do banco de controle"
  compose "$nova" run --rm -T genesis-tarefa node dist/cli/migrar-controle.js ||
    erro "migração do controle falhou; a versão ${atual:-anterior} continua no ar."

  passo "3/4 Migração dos bancos das empresas (canário, depois lotes)"
  compose "$nova" run --rm -T genesis-tarefa node dist/cli/migrar-empresas.js ||
    erro "migração de empresa falhou (as com falha ficam em manutenção 503 até a próxima execução); a versão ${atual:-anterior} continua no ar. Veja: implantar.sh tarefa migrar-empresas"

  passo "4/4 API, ERP e backup"
  guardar_logs_api "implantar $nova"
  # Quem chama é o GitHub Actions, cujo log é público (repositório público, D60): nada de log da API, lista de
  # containers ou uso de memória na saída. O log da API que não subiu fica guardado na VPS (logs/, 700/600) e o
  # estado se vê lá (o `logs` e o `estado` do $script).
  if ! subir "$nova"; then
    if [ -n "$atual" ] && [ "$atual" != "$nova" ] && tem_banco_local "$atual"; then
      aviso "a versão $nova não ficou saudável em ${ESPERA}s; voltando para $atual."
      guardar_logs_api "volta automática de $nova para $atual (a $nova não ficou saudável)"
      subir "$atual" || aviso "a versão $atual também não subiu: confira na VPS com bash $script estado."
    elif [ -n "$atual" ] && [ "$atual" != "$nova" ]; then
      # A anterior é do tempo do Cloud SQL: subir o compose dela tiraria o banco e os arquivos da VPS do ar.
      aviso "a versão $nova não ficou saudável em ${ESPERA}s; sem volta automática: a $atual é do tempo do Cloud SQL."
      guardar_logs_api "implantação de $nova que não ficou saudável em ${ESPERA}s (sem volta: a $atual usa o Cloud SQL)"
    else
      guardar_logs_api "implantação de $nova que não ficou saudável em ${ESPERA}s"
    fi
    erro "implantação de $nova falhou (não ficou saudável em ${ESPERA}s). O log da API ficou guardado na VPS, em $LOGS: no terminal dela, bash $script logs (lista os arquivos e como ler) e bash $script estado."
  fi
  registrar "$nova" "$atual"
  limpar
  ok "versão $nova no ar (anterior: ${atual:-nenhuma}). Containers, memória e backup: $PASTA/implantar.sh estado, na VPS."
}

voltar() {
  local atual anterior
  atual=$(ler_versao atual)
  anterior=$(ler_versao anterior)
  [ -n "$anterior" ] || erro "não há versão anterior registrada em $VERSOES/anterior."
  conferir_versao "$anterior"
  conferir_banco_local "$anterior"
  passo "Voltando de ${atual:-?} para $anterior (as migrações não são desfeitas: expandir/contrair)"
  guardar_logs_api "voltar de ${atual:-?} para $anterior"
  subir "$anterior" || erro "a versão $anterior não ficou saudável; confira com implantar.sh estado."
  registrar "$anterior" "$atual"
  ok "versão $anterior no ar (a $atual fica como anterior: implantar.sh voltar troca de novo)"
  estado_curto
}

estado_curto() {
  local atual
  atual=$(ler_versao atual)
  [ -n "$atual" ] || return 0
  compose "$atual" ps --format 'table {{.Name}}\t{{.Image}}\t{{.Status}}'
  docker stats --no-stream --format 'table {{.Name}}\t{{.MemUsage}}\t{{.CPUPerc}}' \
    genesis-api genesis-web genesis-postgres genesis-armazenamento genesis-backup 2>/dev/null || true
}

# Espaço dos volumes dos dados (o du da pasta do volume no host; estado) e o disco livre onde eles estão.
estado_volumes() {
  local volume ponto livre=''
  echo
  echo "Banco e arquivos na VPS (volumes externos):"
  for volume in "${VOLUMES_DADOS[@]}"; do
    ponto=$(docker volume inspect -f '{{.Mountpoint}}' "$volume" 2>/dev/null || true)
    if [ -n "$ponto" ] && [ -d "$ponto" ]; then
      printf '  %-24s %s\n' "$volume" "$(du -sh "$ponto" 2>/dev/null | cut -f1)"
      livre=$(df -h --output=avail "$ponto" 2>/dev/null | tail -n 1 | tr -d ' ')
    else
      printf '  %-24s %s\n' "$volume" "não existe (rode o instalar.sh)"
    fi
  done
  [ -z "$livre" ] || echo "  disco livre: $livre"
}

estado() {
  echo "Em produção: $(ler_versao atual)"
  echo "Anterior:    $(ler_versao anterior)"
  local atual
  atual=$(ler_versao atual)
  if [ ! -s "$SERVICOS_ENV" ]; then
    if [ -e "$GOOGLE_ENV" ]; then
      aviso "migração do banco pendente (falta $SERVICOS_ENV): as implantações recusam até o migrar-banco (README › Migração do Cloud SQL para a VPS)."
    else
      aviso "falta $SERVICOS_ENV: rode o instalar.sh (README › Banco e arquivos na VPS)."
    fi
  elif servicos_da_migracao && [ ! -s "$MIGRACAO_CONCLUIDA" ]; then
    aviso "migração do banco pela metade (o migrar-banco começou e não terminou): as implantações recusam até ele terminar; rode-o de novo (README › Migração do Cloud SQL para a VPS)."
  elif [ -s "$MIGRACAO_CONCLUIDA" ]; then
    echo "Migração do Cloud SQL: concluída em $(cut -d' ' -f1 "$MIGRACAO_CONCLUIDA")"
  fi
  estado_curto
  estado_volumes
  [ -n "$atual" ] || return 0
  echo
  echo "Backup (genesis-backup):"
  if docker inspect genesis-backup >/dev/null 2>&1; then
    docker exec genesis-backup genesis-backup estado 2>&1 | sed 's/^/  /' || true
  else
    aviso "o container genesis-backup não existe: sem backup diário (README › Backup)."
  fi
  local instalador
  instalador=$(campo_pdv arquivo)
  echo "Página de download: ${instalador:-sem instalador do PDV publicado} (README › Página de download do PDV)"
  grep -q '^MONITOR_TOKEN_SHA256=.' "$PASTA/segredos/genesis-app.env" 2>/dev/null ||
    echo "Monitoramento: sem token (o /api/saude/detalhada responde 401); gere com: $PASTA/implantar.sh token-monitor"
  echo
  echo "Saúde da API (de dentro do container):"
  docker exec genesis-api node -e \
    "fetch('http://127.0.0.1:3000/saude').then(async r=>{console.log(r.status, await r.text());process.exit(r.ok?0:1)},e=>{console.log(String(e));process.exit(1)})"
}

tarefa() {
  local comando=${1:-}
  [ -n "$comando" ] || erro "uso: implantar.sh tarefa <comando> [argumentos...]"
  shift
  [[ $comando =~ ^[a-z-]+$ ]] || erro "comando inválido: '$comando'."
  local atual
  atual=$(ler_versao atual)
  [ -n "$atual" ] || erro "nenhuma versão implantada ainda."
  # O pos-restauracao (F3-B71) só com a API parada: a conferência dele no banco (as conexões da role de runtime) não vê
  # a API ociosa, que fecha as conexões com a empresa em até 30 s; o container rodando é o sinal que não depende de
  # tráfego. Enquanto ele roda, a trava das implantações (o flock do fim) segura o vigia.
  if [ "$comando" = pos-restauracao ] && [ "$(docker inspect -f '{{.State.Running}}' genesis-api 2>/dev/null || true)" = true ]; then
    erro "o container genesis-api está rodando: pare a API antes (docker stop genesis-api) e rode de novo. Nada foi feito."
  fi
  # A trava do banco vazio também aqui (um `tarefa migrar-controle` criaria o controle vazio), salvo
  # GENESIS_BANCO_NOVO=1.
  [ "${GENESIS_BANCO_NOVO:-}" = 1 ] || exigir_controle "$PASTA/releases/$atual/implantar.sh"
  # Sem -T quando há terminal (o admin-criar pode ler a senha da entrada padrão com --senha-stdin).
  local tty=-T
  [ -t 0 ] && [ -t 1 ] && tty=
  compose "$atual" run --rm $tty genesis-tarefa node "dist/cli/$comando.js" "$@"
}

# Backup no container em execução (docker exec: o mesmo limite de 64 MB e a mesma trava do agendado).
backup() {
  local sub=${1:-}
  case "$sub" in
    agora | estado | listar | restaurar | psql) ;;
    *) erro "uso: implantar.sh backup <agora|estado|listar|restaurar|psql> [argumentos...] (README › Backup)" ;;
  esac
  docker inspect genesis-backup >/dev/null 2>&1 || erro "o container genesis-backup não está no ar (implantar.sh estado)."
  local tty=()
  [ -t 0 ] && [ -t 1 ] && tty=(-it)
  docker exec "${tty[@]}" genesis-backup genesis-backup "$@"
}

# Token de monitoramento do /api/saude/detalhada (I1b): 32 bytes aleatórios; só o SHA-256 vai para
# segredos/genesis-app.env (MONITOR_TOKEN_SHA256). O token aparece UMA vez, no terminal (ou num arquivo NOVO, criado
# com 600, com --arquivo); rodar de novo troca o token (o anterior para de valer quando a API é recriada, logo em
# seguida).
token_monitor() {
  local destino=''
  if [ "${1:-}" = --arquivo ]; then
    destino=${2:-}
    [ -n "$destino" ] || erro "uso: implantar.sh token-monitor [--arquivo <caminho>]"
  elif [ -n "${1:-}" ]; then
    erro "uso: implantar.sh token-monitor [--arquivo <caminho>]"
  fi
  [ -n "$destino" ] || [ -t 1 ] ||
    erro "rode num terminal (o token aparece uma vez na tela) ou use --arquivo <caminho>: nunca pelo workflow, que guarda o log."
  # O arquivo tem de ser novo: num arquivo que já existe o umask não muda a permissão (um 644 continuaria legível por
  # todos) e o `>` seguiria um link simbólico. Conferido antes de trocar o token (uma recusa não invalida o atual).
  if [ -n "$destino" ]; then
    if [ -e "$destino" ] || [ -L "$destino" ]; then
      erro "$destino já existe: o token só vai para um arquivo novo (apague o antigo ou escolha outro caminho; o token atual continua valendo)."
    fi
    [ -d "$(dirname "$destino")" ] || erro "a pasta de $destino não existe."
  fi
  local app=$PASTA/segredos/genesis-app.env atual token hash
  [ -s "$app" ] || erro "$app não existe (rode o instalar.sh antes)."
  atual=$(ler_versao atual)
  [ -n "$atual" ] || erro "nenhuma versão implantada ainda."
  token=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\n')
  hash=$(printf '%s' "$token" | sha256sum | cut -d' ' -f1)
  # O arquivo antes do hash: se ele não puder ser criado, nada muda.
  if [ -n "$destino" ]; then
    (
      umask 077
      set -o noclobber
      printf '%s\n' "$token" >"$destino"
    ) || erro "não foi possível criar $destino (o token atual continua valendo)."
    [ "$(stat -c %a "$destino")" = 600 ] || {
      rm -f "$destino"
      erro "$destino não ficou com 600; apagado (o token atual continua valendo)."
    }
  fi
  (
    umask 077
    grep -v -e '^MONITOR_TOKEN_SHA256=' -e '^# Token de monitoramento do /api/saude/detalhada' "$app" >"$app.novo" || true
    {
      echo "# Token de monitoramento do /api/saude/detalhada (só o hash; implantar.sh token-monitor, $(date -u +%Y-%m-%dT%H:%M:%SZ))."
      echo "MONITOR_TOKEN_SHA256=$hash"
    } >>"$app.novo"
    mv "$app.novo" "$app"
    chmod 600 "$app"
  )
  passo "Recriando a API com o token novo"
  guardar_logs_api "token-monitor"
  compose "$atual" up -d --wait --wait-timeout "$ESPERA" genesis-api
  if [ -n "$destino" ]; then
    ok "token gravado em $destino (arquivo novo, 600). Passe ao monitor e apague o arquivo."
  else
    echo
    echo "Token de monitoramento (aparece só agora; guarde no monitor, nunca no repositório):"
    echo
    echo "  $token"
    echo
    echo "Uso: curl -H 'Authorization: Bearer <token>' https://<api>/api/saude/detalhada"
  fi
}

# Campo do download/pdv/atual.json (gravado por pdv_publicar, um campo por linha; sem depender de jq na VPS).
campo_pdv() {
  [ -f "$DOWNLOAD_PDV/atual.json" ] || return 0
  sed -n "s/^ *\"$1\": *\"\{0,1\}\([^\",]*\)\"\{0,1\},\{0,1\}\$/\1/p" "$DOWNLOAD_PDV/atual.json" | head -n 1
}

# sha256 do instalador publicado, só se o atual.json e o arquivo conferem (o workflow compara com o do último GitHub
# Release para não enviar de novo o mesmo instalador). Nada publicado, ou algo fora do lugar: não imprime nada.
pdv_atual() {
  local arquivo sha
  arquivo=$(campo_pdv arquivo)
  sha=$(campo_pdv sha256)
  [[ $arquivo =~ ^GenesisPDV-Setup-[0-9]+\.[0-9]+\.[0-9]+\.exe$ ]] && [[ $sha =~ ^[0-9a-f]{64}$ ]] || return 0
  [ -f "$DOWNLOAD_PDV/$arquivo" ] && [ -f "$DOWNLOAD_PDV/$arquivo.sha256" ] || return 0
  [ "$(sha256sum "$DOWNLOAD_PDV/$arquivo" | cut -d' ' -f1)" = "$sha" ] || return 0
  echo "$sha"
}

# Publica o instalador do PDV que chega em tar na entrada padrão (GenesisPDV-Setup-<versao>.exe e o .sha256 dele,
# do GitHub Release, já conferidos pelo workflow): extrai numa pasta temporária, confere de novo o sha256 (o envio
# pode ter cortado o arquivo), acerta as permissões e só então troca, por rename, o instalador, o .sha256 e, por
# último, o atual.json que a página lê. Guarda o instalador publicado antes deste, se for de versão menor (quem abriu a
# página antes da troca ainda baixa), e apaga os outros: voltar para uma versão menor (release com defeito tirado do
# GitHub) apaga o instalador retirado.
# X.Y.Z do nome GenesisPDV-Setup-X.Y.Z.exe (vazio se o nome não segue o padrão).
versao_do_instalador() {
  local nome=${1##*/}
  [[ $nome =~ ^GenesisPDV-Setup-([0-9]+\.[0-9]+\.[0-9]+)\.exe$ ]] && echo "${BASH_REMATCH[1]}" || true
}

# $1 é uma versão X.Y.Z menor que $2.
versao_menor() {
  [ -n "$1" ] && [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | head -n 1)" = "$1" ]
}

PDV_TEMP=
pdv_publicar() {
  local versao=${1:-} publicado=${2:-}
  [[ $versao =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || erro "uso: implantar.sh pdv publicar <X.Y.Z> <AAAA-MM-DDTHH:MM:SSZ> < arquivos.tar"
  [[ $publicado =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
    erro "data de publicação inválida: '$publicado' (AAAA-MM-DDTHH:MM:SSZ, a do GitHub Release)."
  [ -d "$DOWNLOAD_PDV" ] || erro "$DOWNLOAD_PDV não existe: rode o instalar.sh desta versão antes."
  local exe="GenesisPDV-Setup-$versao.exe" esperado nome calculado tamanho anterior f
  # Sobras de um envio interrompido (o trap não roda num kill -9).
  find "$DOWNLOAD" -maxdepth 1 -name '.recebendo.*' -type d -mmin +60 -exec rm -rf {} + 2>/dev/null || true
  PDV_TEMP=$(mktemp -d "$DOWNLOAD/.recebendo.XXXXXX")
  trap 'rm -rf "$PDV_TEMP"' EXIT
  # Só os dois nomes esperados saem do tar (nada de caminho com / ou ..).
  tar -xf - -C "$PDV_TEMP" --no-same-owner --no-same-permissions -- "$exe" "$exe.sha256" ||
    erro "envio incompleto: o tar não trouxe $exe e $exe.sha256 inteiros; nada mudou na página."
  esperado=$(awk 'NR == 1 { print tolower($1) }' "$PDV_TEMP/$exe.sha256")
  nome=$(awk 'NR == 1 { sub(/^\*/, "", $2); print $2 }' "$PDV_TEMP/$exe.sha256")
  [[ $esperado =~ ^[0-9a-f]{64}$ ]] && [ "$nome" = "$exe" ] &&
    [ "$(awk 'END { print NR }' "$PDV_TEMP/$exe.sha256")" = 1 ] ||
    erro "$exe.sha256 fora do formato do sha256sum (uma linha, '<hash>  $exe'); nada mudou na página."
  calculado=$(sha256sum "$PDV_TEMP/$exe" | cut -d' ' -f1)
  [ "$calculado" = "$esperado" ] ||
    erro "o sha256 de $exe recebido ($calculado) não confere com o do .sha256 ($esperado); nada mudou na página."
  tamanho=$(stat -c %s "$PDV_TEMP/$exe")
  [ "$tamanho" -gt 0 ] || erro "$exe recebido está vazio; nada mudou na página."
  # Um campo por linha (campo_pdv lê assim); os valores já passaram pelas expressões acima, sem nada a escapar.
  printf '{\n  "versao": "%s",\n  "arquivo": "%s",\n  "tamanho_bytes": %s,\n  "sha256": "%s",\n  "publicado_em": "%s"\n}\n' \
    "$versao" "$exe" "$tamanho" "$esperado" "$publicado" >"$PDV_TEMP/atual.json"
  chown root:"$GID_NGINX" "$PDV_TEMP/$exe" "$PDV_TEMP/$exe.sha256" "$PDV_TEMP/atual.json"
  chmod 640 "$PDV_TEMP/$exe" "$PDV_TEMP/$exe.sha256" "$PDV_TEMP/atual.json"
  # Data de modificação = a da publicação (o tar traz a do download no runner): a retenção abaixo ordena por ela.
  touch "$PDV_TEMP/$exe"
  mv -f "$PDV_TEMP/$exe" "$DOWNLOAD_PDV/$exe"
  mv -f "$PDV_TEMP/$exe.sha256" "$DOWNLOAD_PDV/$exe.sha256"
  mv -f "$PDV_TEMP/atual.json" "$DOWNLOAD_PDV/atual.json"
  # O publicado antes deste é o mais recente dos outros de versão menor (republicar a mesma versão não apaga o
  # anterior; um de versão maior foi retirado do GitHub e sai da pasta).
  anterior=
  for f in "$DOWNLOAD_PDV"/GenesisPDV-Setup-*.exe; do
    [ -e "$f" ] && [ "${f##*/}" != "$exe" ] || continue
    versao_menor "$(versao_do_instalador "$f")" "$versao" || continue
    if [ -z "$anterior" ] || [ "$f" -nt "$DOWNLOAD_PDV/$anterior" ]; then
      anterior=${f##*/}
    fi
  done
  for f in "$DOWNLOAD_PDV"/GenesisPDV-Setup-*.exe; do
    [ -e "$f" ] || continue
    [ "${f##*/}" = "$exe" ] || [ "${f##*/}" = "$anterior" ] || rm -f "$f" "$f.sha256"
  done
  ok "página de download com o PDV $versao ($exe, $tamanho bytes, sha256 $esperado)${anterior:+; anterior guardado: $anterior}"
}

# Tira o instalador da página (nenhum GitHub Release do PDV publicado sobrou: o workflow chama quando a lista vem
# vazia, sem erro). Primeiro o atual.json (um rm: a página passa direto a dizer "ainda não foi publicado"), depois os
# instaladores e os .sha256. Sem nada publicado, não faz nada.
pdv_retirar() {
  local f retirados=0
  [ -d "$DOWNLOAD_PDV" ] || { ok "página de download sem instalador do PDV (nada a retirar)"; return 0; }
  rm -f "$DOWNLOAD_PDV/atual.json"
  for f in "$DOWNLOAD_PDV"/GenesisPDV-Setup-*.exe "$DOWNLOAD_PDV"/GenesisPDV-Setup-*.exe.sha256; do
    [ -e "$f" ] || continue
    rm -f "$f"
    retirados=$((retirados + 1))
  done
  if [ "$retirados" -gt 0 ]; then
    ok "página de download sem instalador do PDV ($retirados arquivo(s) retirado(s)): ela diz que ainda não foi publicado"
  else
    ok "página de download sem instalador do PDV (nada a retirar)"
  fi
}

# Versão mínima do PDV (F3-B52c; D239; README › Versão mínima do PDV): marca como mínima, em versoes_app_pdv do
# controle, a versão do instalador **publicado** na página de download (o arquivo, o tamanho e o sha256 conferidos
# pelo pdv_atual e pelo atual.json), pela tarefa `pdv-versao` da API (a mesma imagem e o mesmo segredo do `tarefa`).
# A tarefa recusa, sem mudar nada, enquanto houver terminal ativo abaixo dela em alguma empresa (mostra só a contagem),
# salvo --forcar. Com --desfazer, tira a marca da versão (não precisa estar publicada); sem argumentos, mostra a mínima
# em vigor. Depois da marca, o heartbeat avisa no login do caixa abaixo dela e a ativação dele é recusada (426).
USO_MINIMA='uso: implantar.sh pdv minima [<X.Y.Z> [--forcar] | <X.Y.Z> --desfazer] (README › Versão mínima do PDV)'
pdv_minima() {
  local versao='' forcar=0 desfazer=0 a
  for a in "$@"; do
    case "$a" in
      --forcar) forcar=1 ;;
      --desfazer) desfazer=1 ;;
      -*) erro "opção desconhecida: '$a'. $USO_MINIMA" ;;
      *)
        [ -z "$versao" ] || erro "uma versão só. $USO_MINIMA"
        versao=$a
        ;;
    esac
  done
  if [ -z "$versao" ]; then
    [ "$forcar" = 0 ] && [ "$desfazer" = 0 ] || erro "falta a versão. $USO_MINIMA"
    tarefa pdv-versao estado
    return
  fi
  [[ $versao =~ ^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$ ]] || erro "versão inválida: '$versao' (X.Y.Z). $USO_MINIMA"
  if [ "$desfazer" = 1 ]; then
    [ "$forcar" = 0 ] || erro "o --desfazer não leva --forcar. $USO_MINIMA"
    tarefa pdv-versao desfazer --versao "$versao"
    return
  fi
  local sha publicada arquivo tamanho publicado_em dominio extra=()
  # O pdv_atual só imprime o sha256 quando o atual.json, o instalador e o .sha256 conferem entre si.
  sha=$(pdv_atual)
  [ -n "$sha" ] ||
    erro "a página de download não tem um instalador do PDV publicado e conferido (implantar.sh pdv atual não deu o sha256): a mínima só marca a versão que as lojas baixam dali. Nada mudou."
  publicada=$(campo_pdv versao)
  [ "$publicada" = "$versao" ] ||
    erro "o PDV publicado na página de download é o ${publicada:-(nenhum)}, não o $versao: a mínima só marca a versão publicada (um caixa reinstalado baixa dali). Nada mudou."
  arquivo=$(campo_pdv arquivo)
  [ "$arquivo" = "GenesisPDV-Setup-$versao.exe" ] ||
    erro "o atual.json da página aponta $arquivo, não GenesisPDV-Setup-$versao.exe. Nada mudou."
  tamanho=$(stat -c %s "$DOWNLOAD_PDV/$arquivo")
  [ "$(campo_pdv tamanho_bytes)" = "$tamanho" ] ||
    erro "o tamanho de $arquivo ($tamanho bytes) não confere com o do atual.json ($(campo_pdv tamanho_bytes)). Nada mudou."
  publicado_em=$(campo_pdv publicado_em)
  [[ $publicado_em =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] ||
    erro "data de publicação fora do formato no atual.json: '$publicado_em'. Nada mudou."
  dominio=$(valor "$PASTA/.env" DOWNLOAD_DOMINIO 2>/dev/null || true)
  [[ $dominio =~ ^[A-Za-z0-9.-]+$ ]] ||
    erro "falta o DOWNLOAD_DOMINIO no $PASTA/.env (o endereço da página de download). Nada mudou."
  [ "$forcar" = 1 ] && extra=(--forcar)
  tarefa pdv-versao minima --versao "$versao" --url "https://$dominio/pdv/$arquivo" --sha256 "$sha" \
    --tamanho "$tamanho" --publicada-em "$publicado_em" "${extra[@]}"
}

pdv() {
  local sub=${1:-}
  shift || true
  case "$sub" in
    atual) pdv_atual ;;
    publicar) pdv_publicar "$@" ;;
    retirar) pdv_retirar ;;
    minima) pdv_minima "$@" ;;
    *) erro "uso: implantar.sh pdv <atual|publicar <versao> <publicado_em>|retirar|minima [<X.Y.Z> [--forcar|--desfazer]]> (README › Página de download do PDV)" ;;
  esac
}

# --- Migração do Cloud SQL para a VPS (banco-na-vps BV-B3; README › Migração do Cloud SQL para a VPS) ---------------

# Valor de uma chave num arquivo KEY=valor (a última linha), sem imprimir.
valor() { sed -n "s/^$2=//p" "$1" | tail -n 1; }

# Grava a entrada padrão em $1 de uma vez (root 600, por rename: nunca um arquivo de segredo pela metade).
gravar_segredo() {
  local destino=$1
  (
    umask 077
    cat >"$destino.novo" && chmod 600 "$destino.novo" && mv -f "$destino.novo" "$destino"
  )
}

# BV-B8: até o BV-B8, o genesis-servicos.env dava à API (e à tarefa) a chave raiz do RustFS como ARMAZENAMENTO_CHAVE_*
# (o do instalar.sh de uma instalação nova e o do migrar-banco, inclusive o de uma migração pela metade). Se ainda é
# assim, troca só essas duas linhas pela chave própria da API ($USUARIO_API e um segredo novo); todas as outras (o
# DATABASE_URL, as marcas da migração, os comentários) ficam como estão. Linha a linha no bash, sem o segredo na linha
# de comando de nenhum processo. Sai com 0 se trocou, 1 se não era preciso. (O mesmo no instalar.sh.) Uma chave raiz
# com o nome do usuário da API (um genesis-armazenamento.env recriado à mão a partir do genesis-servicos.env de depois
# do BV-B8) recusa antes: a troca deixaria o nome igual ao da raiz, trocaria o segredo a cada execução e o
# garantir-bucket recusaria sempre, sem saída.
separar_chave_api() {
  local raiz linha secreta conteudo=''
  raiz=$(valor "$ARMAZENAMENTO_ENV" RUSTFS_ACCESS_KEY 2>/dev/null) || return 1
  [ "$raiz" != "$USUARIO_API" ] ||
    erro "a RUSTFS_ACCESS_KEY de $ARMAZENAMENTO_ENV é $USUARIO_API, o nome do usuário próprio da API: a chave raiz do RustFS não pode ter esse nome (um genesis-armazenamento.env recriado a partir do genesis-servicos.env?). Nada foi mudado. Chame a sessão antes de mexer: o genesis-armazenamento.env certo volta do cofre de senhas, ou, com o volume genesis-objetos novo (vazio), um novo gerado pelo instalar.sh (README › Backup › Restaurar, \"A VPS perdida\")."
  [ -n "$raiz" ] && [ "$(valor "$SERVICOS_ENV" ARMAZENAMENTO_CHAVE_ACESSO)" = "$raiz" ] || return 1
  secreta=$(openssl rand -hex 32)
  [ ${#secreta} -eq 64 ] || erro "não deu para gerar a chave da API (openssl rand). Nada foi mudado."
  while IFS= read -r linha || [ -n "$linha" ]; do
    case "$linha" in
      ARMAZENAMENTO_CHAVE_ACESSO=*) linha=ARMAZENAMENTO_CHAVE_ACESSO=$USUARIO_API ;;
      ARMAZENAMENTO_CHAVE_SECRETA=*) linha=ARMAZENAMENTO_CHAVE_SECRETA=$secreta ;;
    esac
    conteudo+=$linha$'\n'
  done <"$SERVICOS_ENV" || erro "não deu para ler o $SERVICOS_ENV. Nada foi mudado."
  printf '%s' "$conteudo" | gravar_segredo "$SERVICOS_ENV"
  return 0
}

# O genesis-servicos.env foi gerado pelo migrar-banco (a marca na primeira linha).
servicos_da_migracao() {
  [ -s "$SERVICOS_ENV" ] && [ "$(head -c ${#MARCA_MIGRACAO} "$SERVICOS_ENV")" = "$MARCA_MIGRACAO" ]
}

# O dia das cópias gravado no genesis-servicos.env marcado (vazio se ele não diz).
dia_da_migracao() {
  sed -n "s/^$LINHA_DIA_COPIAS\([0-9]\{4\}-[0-9]\{2\}-[0-9]\{2\}\).*/\1/p" "$SERVICOS_ENV" | head -n 1
}

# Grava (ou troca) no genesis-servicos.env marcado a linha do dia das cópias (DIA), logo depois da marca; o resto fica
# como está. O conteúdo é lido inteiro antes de gravar (uma leitura que falha não vira um arquivo cortado).
gravar_dia_servicos() {
  local resto
  resto=$(tail -n +2 "$SERVICOS_ENV" | sed "/^$LINHA_DIA_COPIAS/d") || erro "não deu para ler o $SERVICOS_ENV."
  {
    head -n 1 "$SERVICOS_ENV"
    echo "$LINHA_DIA_COPIAS$DIA (uma execução seguinte do migrar-banco continua só com as cópias deste dia)"
    printf '%s\n' "$resto"
  } | gravar_segredo "$SERVICOS_ENV"
}

# No fim da migração: a marca da primeira linha dá lugar à da migração concluída; o resto fica como está. Assim o
# arquivo deixa de travar as implantações mesmo numa VPS sem o versoes/migracao-banco (refeita, com o arquivo do cofre).
desmarcar_servicos() {
  local resto
  resto=$(tail -n +2 "$SERVICOS_ENV") || erro "não deu para ler o $SERVICOS_ENV."
  {
    echo "$MARCA_CONCLUIDA $(date -u +%Y-%m-%dT%H:%M:%SZ), com as cópias de $DIA."
    printf '%s\n' "$resto"
  } | gravar_segredo "$SERVICOS_ENV"
}

# O volume do banco já tem um banco (o PG_VERSION de um cluster, até 3 níveis; o mesmo teste do instalar.sh).
volume_com_banco() {
  local ponto
  ponto=$(docker volume inspect -f '{{.Mountpoint}}' "$1" 2>/dev/null) || return 1
  [ -n "$ponto" ] && [ -d "$ponto" ] || return 1
  [ -n "$(find "$ponto" -maxdepth 3 -name PG_VERSION -type f -print -quit 2>/dev/null)" ]
}

# O banco $1 (nome conferido) existe no genesis-postgres.
banco_existe() {
  local n
  n=$(echo "select count(*) from pg_database where datname = '$1';" | psql_postgres -At) ||
    erro "não deu para consultar o genesis-postgres (ele está no ar?). Rode de novo o migrar-banco: ele continua de onde parou."
  [ "$n" = 1 ]
}

# A pasta do dia em DIA_DIR: a pasta dada, se tem o manifesto.json, ou, na pasta-mãe do resgate
# (/root/genesis-resgate/AAAA-MM-DD/...), a do dia $2 (o da primeira execução da migração, numa retomada) se ela tem o
# manifesto.json, senão a do dia mais recente com o manifesto.json (dizendo qual).
pasta_do_dia() {
  local pasta=$1 preferido=${2:-} d escolhida=''
  [ "$pasta" = / ] || pasta=${pasta%/}
  [ -d "$pasta" ] || erro "a pasta $1 não existe (ou não é uma pasta). Nada foi mudado."
  if [ -f "$pasta/manifesto.json" ]; then
    DIA_DIR=$pasta
    return 0
  fi
  if [ -n "$preferido" ] && [ -f "$pasta/$preferido/manifesto.json" ]; then
    DIA_DIR=$pasta/$preferido
    ok "pasta do resgate $pasta: usando a do dia $preferido (o da primeira execução desta migração)"
    return 0
  fi
  # O glob vem em ordem alfabética, que para AAAA-MM-DD é a cronológica: o último com manifesto é o mais recente.
  for d in "$pasta"/[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]; do
    [ -f "$d/manifesto.json" ] && escolhida=$d
  done
  [ -n "$escolhida" ] ||
    erro "sem manifesto: $pasta não tem o manifesto.json nem uma pasta AAAA-MM-DD com o manifesto.json dentro (o resgate: <pasta>/AAAA-MM-DD/manifesto.json e os .dump). Nada foi mudado."
  DIA_DIR=$escolhida
  ok "pasta do resgate $pasta: usando a do dia ${escolhida##*/} (a mais recente com o manifesto.json)"
}

# O manifesto ($1) lido pelo jq da imagem do backup da versão $2 (a VPS não depende de jq), sem rede e só leitura:
# uma linha por campo, separada por TAB (@tsv): "dia", "status", "falhas" (os bancos com falha, separados por espaço)
# e uma "banco" por banco (nome, arquivo, sha256, tamanho). Fora do formato: "invalido".
ler_manifesto() {
  # shellcheck disable=SC2016 # o filtro do jq, não do shell.
  docker run --rm -i --network none --read-only --cap-drop ALL --security-opt no-new-privileges:true \
    --entrypoint jq "genesis-backup:$2" -r '
    if type == "object" and (.bancos | type) == "array" and all(.bancos[]; type == "object") then
      (["dia", (.dia // "" | tostring)],
       ["status", (.status // "" | tostring)],
       ["falhas", ((.falhas // []) | if type == "array" then map(if type == "object" then (.banco // "?") else "?" end | tostring) | join(" ") else "?" end)],
       (.bancos[] | ["banco", (.banco // "" | tostring), (.arquivo // "" | tostring), (.sha256 // "" | tostring), (.tamanho_bytes // "" | tostring)]))
      | @tsv
    else "invalido" end' <"$1"
}

# Confere a pasta do dia (DIA_DIR) sem mudar nada: o manifesto do genesis-backup, sem falhas, com o genesis_control; o
# arquivo de cada banco exatamente `<banco>.dump` (sem caminho, nem link), presente e com o sha256 do manifesto
# (sha256sum do host). Deixa DIA (do manifesto), BANCOS_MIGRAR (o genesis_control primeiro, depois as empresas na ordem
# do manifesto) e TAMANHO_DUMPS.
conferir_resgate() {
  local versao=$1 linhas tipo a b c d nome status='' falhas='' controle='' calculado
  local -A vistos=()
  DIA=''
  BANCOS_MIGRAR=()
  TAMANHO_DUMPS=0
  [ -r "$DIA_DIR/manifesto.json" ] || erro "o manifesto $DIA_DIR/manifesto.json não pode ser lido. Nada foi mudado."
  linhas=$(ler_manifesto "$DIA_DIR/manifesto.json" "$versao") && [ "$linhas" != invalido ] ||
    erro "o $DIA_DIR/manifesto.json não é um manifesto do genesis-backup (JSON com a lista bancos). Nada foi mudado."
  while IFS=$'\t' read -r tipo a b c d; do
    case "$tipo" in
      dia) DIA=$a ;;
      status) status=$a ;;
      falhas) falhas=$a ;;
      banco)
        [[ $a =~ ^[a-z_][a-z0-9_]{0,56}$ ]] ||
          erro "nome de banco inválido no manifesto de $DIA_DIR (só letras minúsculas, dígitos e _, até 57). Nada foi mudado."
        [ -z "${vistos[$a]+x}" ] || erro "o banco $a aparece duas vezes no manifesto de $DIA_DIR. Nada foi mudado."
        vistos[$a]=1
        [ "$b" = "$a.dump" ] ||
          erro "o manifesto aponta o arquivo '$b' para o banco $a: só '$a.dump', sem caminho. Nada foi mudado."
        [[ $c =~ ^[0-9a-f]{64}$ ]] || erro "o manifesto não tem o sha256 do banco $a. Nada foi mudado."
        [ -f "$DIA_DIR/$b" ] && [ ! -L "$DIA_DIR/$b" ] && [ -r "$DIA_DIR/$b" ] ||
          erro "falta o dump $DIA_DIR/$b (ou ele não é um arquivo comum, ou não pode ser lido). Nada foi mudado."
        calculado=$(sha256sum "$DIA_DIR/$b" | cut -d' ' -f1)
        [ "$calculado" = "$c" ] ||
          erro "sha256 de $DIA_DIR/$b não confere com o manifesto (arquivo corrompido, cortado na cópia, ou de outro dia?). Nada foi mudado."
        TAMANHO_DUMPS=$((TAMANHO_DUMPS + $(stat -c %s "$DIA_DIR/$b")))
        if [ "$a" = genesis_control ]; then controle=1; else BANCOS_MIGRAR+=("$a"); fi
        ;;
      *) erro "resposta inesperada ao ler o manifesto de $DIA_DIR. Nada foi mudado." ;;
    esac
  done <<<"$linhas"
  [[ $DIA =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || erro "o manifesto de $DIA_DIR não diz o dia (AAAA-MM-DD). Nada foi mudado."
  nome=${DIA_DIR##*/}
  if [[ $nome =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && [ "$nome" != "$DIA" ]; then
    erro "a pasta $DIA_DIR é do dia $nome, mas o manifesto dela é de $DIA (cópias misturadas?). Nada foi mudado."
  fi
  # Um banco com falha no backup do dia não está na pasta: a migração das empresas falharia nele no fim (com o resto já
  # restaurado e a API fora do ar). Melhor saber agora, sem mudar nada, e escolher outro dia.
  [ "$status" = ok ] && [ -z "$falhas" ] ||
    erro "o backup de $DIA teve falhas (status '$status'${falhas:+; bancos: $falhas}): ele não traz todos os bancos. Use a pasta de outro dia do resgate. Nada foi mudado."
  [ -n "$controle" ] || erro "o backup de $DIA não tem o genesis_control. Nada foi mudado."
  BANCOS_MIGRAR=(genesis_control "${BANCOS_MIGRAR[@]}")
  ok "pasta $DIA_DIR (dia $DIA): ${#BANCOS_MIGRAR[@]} banco(s), $TAMANHO_DUMPS bytes, cada dump com o nome e o sha256 do manifesto"
}

# O DATABASE_URL do genesis-google.env, sem decodificar: deixa URL_USUARIO_SENHA (o `usuario:senha` como está escrito),
# URL_CONSULTA (os parâmetros menos o sslmode: o genesis-postgres fala sem TLS, só na rede interna) e HOST_ANTIGO (o
# do proxy, que a linha `padrao` de servidores_banco guarda). Nada é impresso.
ler_url_antiga() {
  local url par
  local re='^postgres(ql)?://(.+)@([A-Za-z0-9._-]+)(:([0-9]+))?(/[^?]*)?(\?(.*))?$'
  local -a pares
  url=$(valor "$GOOGLE_ENV" DATABASE_URL)
  [[ $url =~ $re ]] ||
    erro "DATABASE_URL de $GOOGLE_ENV fora do formato postgres://usuario:senha@host:porta/genesis_control (valor não exibido). Nada foi mudado."
  URL_USUARIO_SENHA=${BASH_REMATCH[2]}
  HOST_ANTIGO=${BASH_REMATCH[3]}
  [ "${BASH_REMATCH[6]}" = /genesis_control ] ||
    erro "o DATABASE_URL de $GOOGLE_ENV não aponta para o banco genesis_control (o das cópias). Nada foi mudado."
  [[ $URL_USUARIO_SENHA == ?*:?* ]] || erro "o DATABASE_URL de $GOOGLE_ENV não tem usuário e senha. Nada foi mudado."
  URL_CONSULTA=''
  IFS='&' read -r -a pares <<<"${BASH_REMATCH[8]}"
  for par in "${pares[@]}"; do
    case "$par" in
      '' | sslmode=*) ;;
      *) URL_CONSULTA+=${URL_CONSULTA:+&}$par ;;
    esac
  done
}

# Passo 2: o genesis-servicos.env a partir do genesis-google.env (que não muda), com a marca e o dia das cópias (DIA)
# nas primeiras linhas: o DATABASE_URL com o usuário, a senha e o banco como estão escritos e só o host trocado (a
# role nasce dessa senha e o controle guarda a mesma, cifrada), as ARMAZENAMENTO_* do RustFS (com a chave própria da
# API, $USUARIO_API e um segredo novo: o garantir-bucket do passo 3 cria o usuário; BV-B8) e o endpoint público dos
# downloads do ERP.
gerar_servicos_migracao() {
  local dominio secreta_api
  dominio=$(valor "$PASTA/.env" ERP_DOMINIO)
  secreta_api=$(openssl rand -hex 32)
  [ ${#secreta_api} -eq 64 ] || erro "não deu para gerar a chave da API (openssl rand). Nada foi mudado."
  {
    echo "$MARCA_MIGRACAO em $(date -u +%Y-%m-%dT%H:%M:%SZ), a partir do genesis-google.env (a saída do Cloud SQL)."
    echo "$LINHA_DIA_COPIAS$DIA (uma execução seguinte do migrar-banco continua só com as cópias deste dia)"
    echo "# A senha do DATABASE_URL é a de antes: o controle guarda a mesma, cifrada (servidores_banco). NUNCA troque à mão."
    echo "# Guarde uma cópia deste arquivo no cofre de senhas, ao lado do genesis-app.env. Segredo."
    echo "DATABASE_URL=postgres://$URL_USUARIO_SENHA@$HOST_BANCO:5432/genesis_control${URL_CONSULTA:+?$URL_CONSULTA}"
    echo "ARMAZENAMENTO_ENDPOINT=$ENDPOINT_ARMAZENAMENTO"
    echo "ARMAZENAMENTO_REGIAO=us-east-1"
    echo "ARMAZENAMENTO_BUCKET=$BUCKET_ARQUIVOS"
    echo "# A chave própria da API no RustFS (não a raiz, que fica no genesis-armazenamento.env): o genesis-backup"
    echo "# garantir-bucket cria o usuário com a política $USUARIO_API (só os arquivos da API, nada de backups/)."
    echo "ARMAZENAMENTO_CHAVE_ACESSO=$USUARIO_API"
    echo "ARMAZENAMENTO_CHAVE_SECRETA=$secreta_api"
    echo "ARMAZENAMENTO_CAMINHO=true"
    echo "# URL pública das URLs assinadas (downloads do ERP), pelo nginx do ERP em https://<ERP_DOMINIO>/$BUCKET_ARQUIVOS/ (BV-B4)."
    echo "ARMAZENAMENTO_ENDPOINT_PUBLICO=https://$dominio"
  } | gravar_segredo "$SERVICOS_ENV"
}

# A cópia do dia para a pasta de preparo ($PREPARO/<dia>/), que o container do backup monta só leitura: dono 70 (o
# usuário do genesis-backup), pastas 700 e arquivos 600 (a pasta do resgate é do root, 700/600, e fica como está).
preparar_copia() {
  local banco
  rm -rf "$PREPARO"
  (
    umask 077
    mkdir -p "$PREPARO/$DIA"
    cp -- "$DIA_DIR/manifesto.json" "$PREPARO/$DIA/manifesto.json"
    for banco in "${BANCOS_MIGRAR[@]}"; do
      cp -- "$DIA_DIR/$banco.dump" "$PREPARO/$DIA/$banco.dump"
    done
  ) || erro "não deu para copiar as cópias do dia para $PREPARO (disco cheio?). Rode de novo o migrar-banco depois de corrigir."
  chown -R "$UID_BACKUP:$UID_BACKUP" "$PREPARO" &&
    chmod 700 "$PREPARO" "$PREPARO/$DIA" &&
    chmod 600 "$PREPARO/$DIA"/* ||
    erro "não deu para acertar o dono e as permissões de $PREPARO."
}

# Passo 4: banco a banco, o genesis_control primeiro, pelo `genesis-backup restaurar <dia> <banco> --pasta` num
# container avulso da imagem da versão. O banco que já existe com o nome final foi restaurado por inteiro numa execução
# anterior (o restaurar só cria o nome final no RENAME do fim; um <banco>__rest que sobrou não conta e é apagado por
# ele): é pulado. A saída 4 do restaurar (o banco já existe, nada feito) também é pulo; qualquer outra para aqui.
restaurar_bancos() {
  local versao=$1 script=$2 pasta=$3 banco r
  RESTAURADOS=()
  PULADOS=()
  preparar_copia
  for banco in "${BANCOS_MIGRAR[@]}"; do
    if banco_existe "$banco"; then
      ok "$banco já existe no genesis-postgres (restaurado numa execução anterior): pulado"
      PULADOS+=("$banco")
      continue
    fi
    r=0
    compose "$versao" run --rm --no-deps -T -v "$PREPARO:/resgate:ro" genesis-backup restaurar "$DIA" "$banco" --pasta /resgate || r=$?
    case "$r" in
      0)
        ok "$banco restaurado"
        RESTAURADOS+=("$banco")
        ;;
      4)
        ok "$banco já existe no genesis-postgres (restaurado numa execução anterior): pulado"
        PULADOS+=("$banco")
        ;;
      *)
        local causa="a mensagem do genesis-backup está acima"
        # 137/143: o container morreu por SIGKILL (a memória do limite acabou, ou um kill) ou SIGTERM, sem a limpeza.
        case "$r" in
          137 | 143) causa="o container do restaurar foi encerrado à força (saída $r: a memória do limite acabou, ou foi parado); a última mensagem dele está acima" ;;
        esac
        erro "a restauração de $banco falhou (saída $r; $causa). Os bancos já restaurados ficam; se sobrou o banco temporário ${banco}__rest, a próxima execução o apaga antes de recomeçar. Corrija a causa e rode de novo o mesmo comando (bash $script migrar-banco $pasta): ele continua por $banco."
        ;;
    esac
  done
}

# Passo 5: a linha de servidores_banco que apontava para o proxy do Cloud SQL (a `padrao`, nascida do DATABASE_URL de
# antes) passa a apontar para o genesis-postgres; as roles das empresas e a migração delas usam esse host. Pelo
# superusuário, dentro do container. Rodar de novo não acha mais nada (0 linhas).
# Um servidor ativo que sobra com outro host (cadastrado à mão; a API só cria a `padrao`) para a migração aqui, antes
# dos arquivos e da implantação: no passo 7 a migração das empresas pararia nas empresas dele (o host não existe na
# VPS) e a migração ficaria pela metade a cada execução. Os comandos da mensagem falam direto com o genesis-postgres:
# nesse momento o genesis-backup está parado e o /opt/genesis/implantar.sh ainda é o da versão do Cloud SQL. Com
# --manter-outros-servidores (um servidor que é mesmo outro e que a VPS alcança), só avisa.
corrigir_host() {
  local manter=$1 n outros
  n=$(echo "with corrigidas as (update servidores_banco set host = '$HOST_BANCO', porta = 5432 where host = '$HOST_ANTIGO' and excluido_em is null returning 1) select count(*) from corrigidas;" |
    psql_banco genesis_control -At) || erro "não deu para corrigir o host em servidores_banco (rode de novo o migrar-banco)."
  ok "servidores_banco: $n linha(s) de $HOST_ANTIGO passaram para $HOST_BANCO:5432"
  outros=$(echo "select nome || ' (' || host || ':' || porta || ')' from servidores_banco where excluido_em is null and host <> '$HOST_BANCO' order by nome;" |
    psql_banco genesis_control -At) || erro "não deu para conferir os servidores de servidores_banco (rode de novo o migrar-banco)."
  [ -n "$outros" ] || return 0
  outros=$(paste -sd',' <<<"$outros" | sed 's/,/, /g')
  if [ -n "$manter" ]; then
    aviso "servidores_banco mantém servidor(es) ativo(s) fora do $HOST_BANCO (--manter-outros-servidores): $outros. As empresas deles continuam lá; a migração das empresas do passo 7 precisa alcançá-los da VPS, senão ela para."
    return 0
  fi
  erro "servidores_banco tem servidor(es) ativo(s) fora do $HOST_BANCO: $outros. A migração parou aqui, antes dos arquivos e da implantação: no passo 7 a migração das empresas pararia nas empresas deles (o host não existe na VPS) e ela ficaria pela metade a cada execução. Os bancos restaurados ficam. Para ver: echo \"select nome, host, porta from servidores_banco where excluido_em is null\" | docker exec -i genesis-postgres psql -U postgres -d genesis_control. Corrija o host (README › Migração do Cloud SQL para a VPS › Se parar no meio) e rode de novo o mesmo comando; se o servidor é mesmo outro e a VPS o alcança, rode-o com --manter-outros-servidores."
}

# Passo 6: os arquivos do bucket do Google para o genesis-armazenamento (genesis-backup copiar-bucket). As ORIGEM_*
# saem das ARMAZENAMENTO_* do genesis-google.env (o texto como está escrito, lido pelo mesmo leitor de env_file do
# Compose que o lia antes) num arquivo 600 que o `compose run --env-from-file` lê, nunca na linha de comando (que o
# `ps` mostra); no Compose sem essa opção, pelo ambiente do próprio `docker compose` (`-e NOME` sem o valor). A origem
# que não responde (saída 3) e o objeto que falhou (saída 1) só avisam: as fotos e os XMLs se enviam de novo pelo ERP.
ORIGEM_ENV=
SAIDA_COPIA=
copiar_arquivos() {
  local versao=$1 sem_arquivos=$2 chave v r=0 linha ajuda
  local -a nomes=()
  ARQUIVOS_RESUMO=''
  if [ -n "$sem_arquivos" ]; then
    ok "cópia dos arquivos pulada (--sem-arquivos)"
    ARQUIVOS_RESUMO='não copiados (--sem-arquivos)'
    return 0
  fi
  if [ ! -s "$GOOGLE_ENV" ]; then
    aviso "sem o $GOOGLE_ENV, os arquivos do bucket do Google ficam de fora: as fotos dos produtos e os XMLs antigos ficam para enviar de novo pelo ERP."
    ARQUIVOS_RESUMO='não copiados (sem o genesis-google.env)'
    return 0
  fi
  for chave in ENDPOINT BUCKET CHAVE_ACESSO CHAVE_SECRETA; do
    if [ -z "$(valor "$GOOGLE_ENV" "ARMAZENAMENTO_$chave")" ]; then
      aviso "falta ARMAZENAMENTO_$chave no $GOOGLE_ENV: os arquivos do bucket do Google ficam de fora (as fotos e os XMLs antigos se enviam de novo pelo ERP)."
      ARQUIVOS_RESUMO="não copiados (falta ARMAZENAMENTO_$chave no genesis-google.env)"
      return 0
    fi
  done
  ORIGEM_ENV=$(mktemp "$PASTA/.origem-copia.XXXXXX")
  SAIDA_COPIA=$(mktemp "$PASTA/.saida-copia.XXXXXX")
  chmod 600 "$ORIGEM_ENV" "$SAIDA_COPIA"
  for chave in ENDPOINT REGIAO BUCKET CHAVE_ACESSO CHAVE_SECRETA CAMINHO; do
    v=$(valor "$GOOGLE_ENV" "ARMAZENAMENTO_$chave")
    [ -z "$v" ] || printf 'ORIGEM_%s=%s\n' "$chave" "$v"
  done >"$ORIGEM_ENV"
  while IFS= read -r linha; do nomes+=(-e "${linha%%=*}"); done <"$ORIGEM_ENV"
  # A ajuda lida inteira antes do grep: com o pipefail, o `grep -q` que sai no primeiro achado mata o Compose com
  # SIGPIPE no meio da ajuda, e o pipe "falharia" mesmo com a opção.
  ajuda=$(compose "$versao" run --help 2>/dev/null) || ajuda=''
  if grep -q -- '--env-from-file' <<<"$ajuda"; then
    compose "$versao" run --rm --no-deps -T --env-from-file "$ORIGEM_ENV" genesis-backup copiar-bucket 2>&1 |
      tee "$SAIDA_COPIA" || r=${PIPESTATUS[0]}
  else
    (
      while IFS= read -r linha; do export "${linha%%=*}=${linha#*=}"; done <"$ORIGEM_ENV"
      compose "$versao" run --rm --no-deps -T "${nomes[@]}" genesis-backup copiar-bucket 2>&1 | tee "$SAIDA_COPIA"
    ) || r=$?
  fi
  rm -f "$ORIGEM_ENV"
  ARQUIVOS_RESUMO=$(sed -n 's/.*cópia concluída: //p' "$SAIDA_COPIA" | tail -n 1)
  rm -f "$SAIDA_COPIA"
  case "$r" in
    0) ok "arquivos do bucket do Google copiados para o genesis-armazenamento" ;;
    3)
      aviso "o bucket do Google não respondeu: as fotos dos produtos e os XMLs antigos ficam para enviar de novo pelo ERP (o resto da migração segue; se o Google voltar, a cópia se repete à mão: README › Migração do Cloud SQL para a VPS › Copiar os arquivos depois)."
      ARQUIVOS_RESUMO='não copiados (o bucket do Google não respondeu)'
      ;;
    *)
      aviso "a cópia dos arquivos terminou com falha (saída $r; o motivo de cada um está acima). O resto da migração segue; a cópia se repete depois, à mão, e pula o que já foi copiado (README › Migração do Cloud SQL para a VPS › Copiar os arquivos depois)."
      ;;
  esac
  [ -n "$ARQUIVOS_RESUMO" ] || ARQUIVOS_RESUMO='sem o resumo da cópia (veja as linhas acima)'
}

# Apaga a pasta de preparo e os temporários da cópia ao sair (sucesso ou falha: rodar de novo prepara outra vez).
limpar_migracao() {
  rm -rf "$PREPARO"
  [ -z "$ORIGEM_ENV" ] || rm -f "$ORIGEM_ENV"
  [ -z "$SAIDA_COPIA" ] || rm -f "$SAIDA_COPIA"
}

# `implantar.sh migrar-banco <pasta> [opções]`: a saída do Cloud SQL, com a trava das implantações o tempo todo (o
# flock do fim deste script). A versão é a da pasta deste script (/opt/genesis/releases/<versão>). Cada passo diz o
# que fez; uma falha para ali, e rodar de novo continua: o genesis-servicos.env marcado não é gerado outra vez, os
# bancos que já existem com o nome final são pulados e as cópias têm de ser do dia gravado nele na primeira execução
# (outro dia misturaria o controle e parte das empresas de um dia com as outras de outro); recomeçar de outro dia é o
# --recomecar-outro-dia, com os bancos já restaurados apagados antes (conferido no passo 4).
USO_MIGRAR='implantar.sh migrar-banco <pasta das cópias do dia> [--sem-arquivos] [--recomecar-outro-dia] [--manter-outros-servidores]'
migrar_banco() {
  local pasta='' sem_arquivos='' outro_dia='' manter_servidores='' arg dir versao script atual tamanhos
  local dia_gravado='' recomecar='' existentes
  for arg in "$@"; do
    case "$arg" in
      --sem-arquivos) sem_arquivos=1 ;;
      --recomecar-outro-dia) outro_dia=1 ;;
      --manter-outros-servidores) manter_servidores=1 ;;
      -*) erro "opção desconhecida: $arg (uso: $USO_MIGRAR)" ;;
      *)
        [ -z "$pasta" ] || erro "uso: $USO_MIGRAR"
        pasta=$arg
        ;;
    esac
  done
  [ -n "$pasta" ] || erro "uso: $USO_MIGRAR (ex.: /root/genesis-resgate/2026-12-03)"

  passo "migrar-banco 1/9 Conferências (nada muda)"
  [ "$(id -u)" -eq 0 ] || erro "rode como root (sudo): os segredos e a pasta do resgate são do root."
  dir=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")
  versao=${dir##*/}
  [ "$(readlink -f "$PASTA/releases/$versao" 2>/dev/null)" = "$dir" ] ||
    erro "rode o implantar.sh da pasta da versão nova: bash $PASTA/releases/<versão>/implantar.sh migrar-banco $pasta (este está em $dir)."
  script=$PASTA/releases/$versao/implantar.sh
  conferir_versao "$versao"
  conferir_banco_local "$versao"
  if [ -s "$MIGRACAO_CONCLUIDA" ]; then
    erro "a migração do Cloud SQL já foi concluída ($(cat "$MIGRACAO_CONCLUIDA")): nada a fazer. As implantações seguem pelo implantar (README › Migração do Cloud SQL para a VPS)."
  fi
  if servicos_da_migracao; then
    ok "o $SERVICOS_ENV é de uma execução anterior desta migração: continuando com ele (não é gerado de novo)"
    dia_gravado=$(dia_da_migracao)
  elif [ -s "$SERVICOS_ENV" ]; then
    erro "o $SERVICOS_ENV já existe e não foi gerado pelo migrar-banco: esta VPS já tem o banco na VPS (instalação nova, ou o arquivo do cofre). Nada a migrar; nada foi mudado."
  elif [ ! -s "$GOOGLE_ENV" ]; then
    erro "falta o $GOOGLE_ENV (o DATABASE_URL e o bucket do tempo do Cloud SQL): sem ele não há a senha de antes do usuário genesis. Nada foi mudado (numa instalação nova: o instalar.sh)."
  elif volume_com_banco genesis-postgres-dados; then
    erro "o volume genesis-postgres-dados já tem um banco e falta o $SERVICOS_ENV: restaure o arquivo do cofre de senhas antes (README › Banco e arquivos na VPS). Nada foi mudado."
  fi
  [ ! -e "$GOOGLE_ENV" ] || ler_url_antiga
  HOST_ANTIGO=${HOST_ANTIGO:-genesis-cloudsql-proxy}
  exigir_volumes "$script"
  [ -n "$(valor "$POSTGRES_ENV" POSTGRES_PASSWORD 2>/dev/null)" ] &&
    [ -n "$(valor "$ARMAZENAMENTO_ENV" RUSTFS_ACCESS_KEY 2>/dev/null)" ] &&
    [ -n "$(valor "$ARMAZENAMENTO_ENV" RUSTFS_SECRET_KEY 2>/dev/null)" ] ||
    erro "faltam o genesis-postgres.env ou o genesis-armazenamento.env: rode antes bash $PASTA/releases/$versao/instalar.sh (ele avisa a migração pendente e não muda o genesis-google.env). Nada foi mudado."
  if ! servicos_da_migracao; then
    [[ $(valor "$PASTA/.env" ERP_DOMINIO) =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] ||
      erro "ERP_DOMINIO de $PASTA/.env vazio ou fora do formato de domínio (o endpoint público dos downloads do ERP sai dele). Nada foi mudado."
  fi
  if [ -n "$outro_dia" ]; then pasta_do_dia "$pasta"; else pasta_do_dia "$pasta" "$dia_gravado"; fi
  conferir_resgate "$versao"
  # A retomada continua só com as cópias do dia da primeira execução: os bancos já restaurados são pulados sem olhar o
  # dia, então outro dia juntaria o controle (e parte das empresas) de um dia com as outras empresas de outro.
  if [ -n "$dia_gravado" ] && [ "$DIA" != "$dia_gravado" ]; then
    [ -n "$outro_dia" ] ||
      erro "esta migração começou com as cópias de $dia_gravado (gravado no $SERVICOS_ENV) e a pasta $DIA_DIR é de $DIA: continuar com outro dia juntaria o controle e parte das empresas de um dia com as outras empresas de outro. Nada foi mudado. Rode com a pasta daquele dia (bash $script migrar-banco <pasta do resgate>/$dia_gravado, ou a pasta-mãe, que a escolhe) ou, para recomeçar com as cópias de $DIA, veja o README › Migração do Cloud SQL para a VPS › Se parar no meio (--recomecar-outro-dia)."
    recomecar=1
    ok "recomeçando com as cópias de $DIA (a primeira execução usou as de $dia_gravado; --recomecar-outro-dia): o passo 4 confere que os bancos restaurados antes foram apagados"
  elif [ -n "$outro_dia" ]; then
    aviso "--recomecar-outro-dia não muda nada aqui: não há uma execução anterior desta migração com as cópias de outro dia."
  elif servicos_da_migracao && [ -z "$dia_gravado" ]; then
    aviso "o $SERVICOS_ENV não diz o dia das cópias da primeira execução: confira que $DIA é o mesmo dia (o passo 2 grava este)."
  fi
  ok "versão $versao, pasta $DIA_DIR e segredos conferidos"

  # Daqui em diante a migração muda a VPS: a pasta de preparo e os temporários saem no fim, com sucesso ou não.
  MIGRANDO=1
  trap limpar_migracao EXIT

  passo "migrar-banco 2/9 O genesis-servicos.env (a senha de antes, o host novo)"
  if servicos_da_migracao; then
    ok "já gerado numa execução anterior; mantido"
    if [ -z "$dia_gravado" ]; then
      gravar_dia_servicos
      ok "o dia das cópias ($DIA) gravado no $SERVICOS_ENV"
    fi
  else
    gerar_servicos_migracao
    ok "$SERVICOS_ENV gerado (o DATABASE_URL do genesis-google.env com o host $HOST_BANCO, as ARMAZENAMENTO_* do genesis-armazenamento com a chave própria da API e o endpoint público; valores não exibidos). O $GOOGLE_ENV não mudou."
  fi

  passo "migrar-banco 3/9 A API e o backup antigos fora; banco e arquivos na VPS no ar"
  guardar_logs_api "migrar-banco $versao (a API do tempo do Cloud SQL sai do ar)"
  for arg in genesis-api genesis-backup; do
    if docker inspect "$arg" >/dev/null 2>&1; then
      docker stop "$arg" >/dev/null || erro "não deu para parar o $arg."
      ok "$arg parado"
    fi
  done
  subir_banco_local "$versao" "$script"
  ok "genesis-postgres e genesis-armazenamento no ar, com a role e o bucket"

  passo "migrar-banco 4/9 Restauração das cópias de $DIA (o genesis_control primeiro)"
  if [ -n "$recomecar" ]; then
    existentes=$(echo "select datname from pg_database where datname = 'genesis_control' or datname ~ '^genesis_emp_[0-9]+\$' order by datname;" |
      psql_postgres -At) ||
      erro "não deu para consultar o genesis-postgres (ele está no ar?). Rode de novo o migrar-banco: ele continua de onde parou."
    [ -z "$existentes" ] ||
      erro "para recomeçar com as cópias de $DIA, os bancos restaurados com as de $dia_gravado têm de ser apagados antes: $(paste -sd' ' <<<"$existentes"). Nada foi restaurado (README › Migração do Cloud SQL para a VPS › Se parar no meio)."
    gravar_dia_servicos
    ok "nenhum banco da primeira execução no genesis-postgres; o $SERVICOS_ENV agora diz as cópias de $DIA"
  fi
  restaurar_bancos "$versao" "$script" "$pasta"

  passo "migrar-banco 5/9 O host do banco no controle (servidores_banco)"
  corrigir_host "$manter_servidores"

  passo "migrar-banco 6/9 Os arquivos (do bucket do Google para o genesis-armazenamento)"
  copiar_arquivos "$versao" "$sem_arquivos"

  passo "migrar-banco 7/9 A implantação da versão $versao (migrações, API, ERP e backup)"
  atual=$(ler_versao atual)
  implantar_com_trava "$versao"
  mkdir -p "$VERSOES"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) versão $versao, cópias de $DIA" >"$MIGRACAO_CONCLUIDA"
  # Depois do registro (uma parada entre os dois deixa o registro, que já basta): a marca sai do genesis-servicos.env,
  # e a cópia que vai para o cofre no fim já não traria a trava para uma VPS refeita.
  desmarcar_servicos
  ok "migração registrada em $MIGRACAO_CONCLUIDA e no $SERVICOS_ENV (sem a marca da migração pela metade): as implantações voltam ao normal"

  passo "migrar-banco 8/9 O primeiro backup na VPS"
  if docker exec genesis-backup genesis-backup agora; then
    ok "primeiro backup local feito"
  else
    aviso "o primeiro backup local falhou (o motivo está acima). A migração está feita; tente de novo: bash $script backup agora"
  fi
  docker exec genesis-backup genesis-backup estado 2>&1 | sed 's/^/  /' || true
  rm -rf "$PREPARO"

  passo "migrar-banco 9/9 Resumo"
  tamanhos=$(echo "select datname || '  ' || pg_size_pretty(pg_database_size(datname)) from pg_database where datname = 'genesis_control' or datname ~ '^genesis_emp_[0-9]+\$' order by datname = 'genesis_control' desc, length(datname), datname;" |
    psql_postgres -At 2>/dev/null) || tamanhos='(não deu para ler os tamanhos)'
  echo "Versão no ar: $versao (antes: ${atual:-nenhuma}). Cópias de $DIA, de $DIA_DIR."
  echo "Bancos no genesis-postgres:"
  sed 's/^/  /' <<<"$tamanhos"
  echo "  restaurados agora: ${RESTAURADOS[*]:-nenhum}; já estavam de uma execução anterior: ${PULADOS[*]:-nenhum}"
  echo "Arquivos: $ARQUIVOS_RESUMO"
  echo
  echo "Próximos passos (README › Migração do Cloud SQL para a VPS):"
  echo "  1. Entre no ERP e confira as empresas, os produtos e as vendas até $DIA; o que foi feito no ERP depois da"
  echo "     cópia (madrugada de $DIA) se perdeu. Em Terminais e Alertas, os caixas voltam a aparecer: eles reenviam"
  echo "     sozinhos as vendas guardadas."
  echo "  2. Guarde a pasta $pasta como está e baixe para o seu computador uma cópia dela e do $SERVICOS_ENV (cofre)."
  echo "  3. O estado público do vigia continua 'falhou' para este commit até o próximo merge (é o esperado)."
  [ -z "$atual" ] || echo "  4. A versão anterior ($atual) é do tempo do Cloud SQL: o voltar recusa voltar para ela."
}

# --- Cópia fora da VPS (banco-na-vps BV-B5; README › Cópia fora da VPS) ----------------------------------------------

# Os comandos rodam sem a trava das implantações (só leem, ou gravam no bucket de fora); o `configurar` a pega para
# recriar o genesis-backup.
USO_COPIA='implantar.sh copia-externa <configurar|testar|agora|estado|listar|baixar <AAAA-MM-DD|AAAA-MM> <pasta>|baixar-arquivos|ensaiar> (listar, baixar e baixar-arquivos: [--ate AAAA-MM-DD])'

# A versão das ferramentas: a implantada ou, na VPS refeita (ainda sem nenhuma), a da pasta deste script.
versao_da_copia() {
  local versao dir
  versao=$(ler_versao atual)
  if [ -z "$versao" ]; then
    dir=$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")
    versao=${dir##*/}
    [ "$(readlink -f "$PASTA/releases/$versao" 2>/dev/null)" = "$dir" ] ||
      erro "nenhuma versão implantada: rode o implantar.sh da pasta da versão (bash $PASTA/releases/<versão>/implantar.sh copia-externa ...)."
  fi
  docker run --rm --log-driver none --network none --entrypoint age "genesis-backup:$versao" --version >/dev/null 2>&1 ||
    erro "a imagem genesis-backup:$versao não está carregada, ou é de antes da cópia fora da VPS (BV-B5): implante a versão nova antes."
  echo "$versao"
}

# ferramenta_copia VERSÃO ARQUIVO_ENV [opções do docker run --] argumentos do genesis-backup...: um container à parte, com só
# a configuração da cópia (nem o banco nem o bucket da VPS), que serve antes de recriar o genesis-backup e na VPS
# refeita. Sem log no Docker. Na rede do Genesis, quando ela já existe (REDE_COPIA=none: sem rede nenhuma).
ferramenta_copia() {
  local versao=$1 arquivo=$2 rede=${REDE_COPIA:-bridge}
  local -a opcoes=()
  shift 2
  while [ "$1" != -- ]; do
    opcoes+=("$1")
    shift
  done
  shift
  if [ -z "${REDE_COPIA:-}" ] && docker network inspect genesis-interna >/dev/null 2>&1; then rede=genesis-interna; fi
  # O volume anônimo do /trabalho (os dumps passam por ele, em disco) sai com o --rm.
  docker run --rm -i --init --log-driver none --network "$rede" --memory 64m --memory-swap 64m --read-only \
    --tmpfs /tmp:size=8m -v /trabalho --cap-drop ALL --security-opt no-new-privileges:true --env-file "$arquivo" \
    "${opcoes[@]}" "genesis-backup:$versao" "$@"
}

# ler_chave_copia: a chave de abrir as cópias em CHAVE_COPIA: escondida no terminal, ou a primeira linha da entrada.
ler_chave_copia() {
  CHAVE_COPIA=''
  if [ -t 0 ]; then
    # Com -sp o eco é desligado antes da pergunta: uma colagem rápida não aparece.
    IFS= read -rsp 'Cole a chave de abrir as cópias (AGE-SECRET-KEY-..., do cofre; ela não aparece na tela) e tecle Enter: ' CHAVE_COPIA || true
    echo >&2
  else
    IFS= read -r CHAVE_COPIA || true
  fi
  CHAVE_COPIA=${CHAVE_COPIA//[[:space:]]/}
  [ -n "$CHAVE_COPIA" ] || erro "sem a chave de abrir as cópias."
}

# perguntar PERGUNTA ATUAL: a resposta em RESPOSTA; Enter mantém o valor de antes (quando há).
perguntar() {
  local atual=$2
  printf '%s%s: ' "$1" "${atual:+ [Enter mantém $atual]}"
  IFS= read -r RESPOSTA || erro "entrada encerrada. Nada foi mudado."
  RESPOSTA=${RESPOSTA//[[:space:]]/}
  RESPOSTA=${RESPOSTA:-$atual}
}

copia_configurar() {
  local versao novo=$COPIA_ENV.novo endpoint bucket chave_id secreta destinatario='' antigo='' id_antigo='' par privada='' i
  [ $# -eq 0 ] || erro "uso: implantar.sh copia-externa configurar"
  [ "$(id -u)" -eq 0 ] || erro "rode como root (sudo): os segredos são do root."
  [ -t 0 ] && [ -t 1 ] || erro "rode num terminal da VPS: a chave de abrir as cópias aparece uma vez na tela (nunca por um workflow ou script)."
  versao=$(versao_da_copia)
  [ -n "$(ler_versao atual)" ] || erro "nenhuma versão implantada ainda: implante antes de configurar a cópia."
  [ -d "$SEGREDOS" ] || erro "falta a pasta $SEGREDOS (rode o instalar.sh antes)."
  # Uma candidata: o arquivo de verdade só muda depois do teste.
  trap 'rm -f "$COPIA_ENV.novo" "$COPIA_ENV.novo.novo"' EXIT
  rm -f "$novo"

  passo "1/4 Os quatro valores do Backblaze (os que o preparar-b2.ps1 mostrou no seu computador)"
  if [ -s "$COPIA_ENV" ]; then
    antigo=1
    id_antigo=$(valor "$COPIA_ENV" COPIA_EXTERNA_CHAVE_ID)
  fi
  perguntar 'Endereço (COPIA_EXTERNA_ENDPOINT, https://s3.<região>.backblazeb2.com)' "${antigo:+$(valor "$COPIA_ENV" COPIA_EXTERNA_ENDPOINT)}"
  endpoint=${RESPOSTA%/}
  [[ $endpoint == *://* ]] || endpoint=https://$endpoint
  [[ $endpoint =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)?$ ]] || { [ "${COPIA_EXTERNA_PERMITIR_HTTP:-}" = 1 ] && [[ $endpoint =~ ^http://[A-Za-z0-9.-]+(:[0-9]+)?$ ]]; } ||
    erro "o endereço tem de ser https://s3.<região>.backblazeb2.com. Nada foi mudado."
  perguntar 'Bucket (COPIA_EXTERNA_BUCKET)' "${antigo:+$(valor "$COPIA_ENV" COPIA_EXTERNA_BUCKET)}"
  bucket=$RESPOSTA
  [[ $bucket =~ ^[A-Za-z0-9][A-Za-z0-9.-]{1,61}[A-Za-z0-9]$ ]] || erro "nome de bucket fora do formato. Nada foi mudado."
  perguntar 'Identificação da chave (COPIA_EXTERNA_CHAVE_ID)' "${antigo:+$(valor "$COPIA_ENV" COPIA_EXTERNA_CHAVE_ID)}"
  chave_id=$RESPOSTA
  [[ $chave_id =~ ^[A-Za-z0-9._-]+$ ]] || erro "identificação da chave fora do formato. Nada foi mudado."
  IFS= read -rsp "Chave (COPIA_EXTERNA_CHAVE_SECRETA; não aparece na tela${antigo:+; Enter mantém a de antes}): " secreta || erro "entrada encerrada. Nada foi mudado."
  echo
  secreta=${secreta//[[:space:]]/}
  [ -n "$secreta" ] || secreta=${antigo:+$(valor "$COPIA_ENV" COPIA_EXTERNA_CHAVE_SECRETA)}
  [[ $secreta =~ ^[A-Za-z0-9+/=_-]+$ ]] || erro "chave vazia ou fora do formato. Nada foi mudado."

  passo "2/4 A chave de abrir as cópias"
  [ -z "$antigo" ] || destinatario=$(valor "$COPIA_ENV" COPIA_EXTERNA_DESTINATARIO)
  if [ -n "$destinatario" ]; then
    printf 'Já existe uma chave de abrir as cópias. Manter a mesma? [S/n] '
    IFS= read -r RESPOSTA || erro "entrada encerrada. Nada foi mudado."
    case "$RESPOSTA" in
      [nN]*)
        destinatario=''
        aviso "as cópias que já estão lá fora continuam abrindo SÓ com a chave antiga: não a apague do cofre."
        aviso "os dias que ainda estão na VPS e todos os arquivos (fotos, XMLs, planilhas) vão de novo, com a chave nova: a primeira cópia demora como a primeira vez."
        ;;
      *) ok "a mesma chave (a que está no seu cofre continua valendo)" ;;
    esac
  fi
  if [ -z "$destinatario" ]; then
    # O par nasce num container sem rede e sem log; a privada só passa por esta tela, nunca por um arquivo.
    par=$(docker run --rm --log-driver none --network none --read-only --entrypoint age-keygen "genesis-backup:$versao" 2>/dev/null) ||
      erro "não deu para gerar a chave. Nada foi mudado."
    destinatario=$(sed -n 's/^# public key: \(age1[0-9a-z]*\)$/\1/p' <<<"$par")
    privada=$(grep '^AGE-SECRET-KEY-1' <<<"$par") || privada=''
    unset par
    [[ $destinatario =~ ^age1[0-9a-z]{58}$ ]] && [ -n "$privada" ] || erro "a chave gerada não veio no formato esperado. Nada foi mudado."
  fi
  gravar_segredo "$novo" <<ENV
# Cópia fora da VPS (implantar.sh copia-externa configurar, $(date -u +%Y-%m-%dT%H:%M:%SZ)). Só o genesis-backup recebe.
COPIA_EXTERNA_ENDPOINT=$endpoint
COPIA_EXTERNA_BUCKET=$bucket
COPIA_EXTERNA_CHAVE_ID=$chave_id
COPIA_EXTERNA_CHAVE_SECRETA=$secreta
# A chave PÚBLICA (só fecha as cópias). A que abre está só no cofre do dono.
COPIA_EXTERNA_DESTINATARIO=$destinatario
ENV
  # Só no teste local: um S3 por http e com a região à parte.
  if [ "${COPIA_EXTERNA_PERMITIR_HTTP:-}" = 1 ]; then
    { cat "$novo" && printf 'COPIA_EXTERNA_PERMITIR_HTTP=1\nCOPIA_EXTERNA_REGIAO=%s\n' "${COPIA_EXTERNA_REGIAO:-us-east-1}"; } | gravar_segredo "$novo.novo"
    mv -f "$novo.novo" "$novo"
  fi
  if [ -n "$privada" ]; then
    echo
    echo "Esta é a chave que ABRE as cópias. Ela aparece só agora e não fica na VPS. Sem ela, ninguém (nem a"
    echo "sessão, nem o Backblaze) abre as cópias. Copie a linha inteira para o cofre de senhas, com o nome"
    echo "\"Genesis: chave de abrir as cópias\", e guarde também uma impressa. Nunca a cole no chat."
    echo
    printf '  %s\n\n' "$privada"
    unset privada
    printf 'Já guardou no cofre? Enter para continuar (a tela será limpa) '
    IFS= read -r _ || erro "entrada encerrada. Nada foi mudado."
    printf '\033[H\033[2J\033[3J'
    echo "Agora a prova de que ela ficou guardada: copie-a DO COFRE."
    for i in 1 2 3; do
      ler_chave_copia
      if printf '%s\n' "$CHAVE_COPIA" | REDE_COPIA=none ferramenta_copia "$versao" "$novo" -- copia-externa conferir-chave; then
        i=certa
        break
      fi
      aviso "não confere (tentativa $i de 3): copie de novo a linha inteira, de AGE-SECRET-KEY-1 até o fim."
    done
    unset CHAVE_COPIA
    [ "$i" = certa ] || erro "a chave colada não é a que apareceu na tela. Nada foi mudado: rode o configurar de novo (ele gera outra; apague esta do cofre)."
  fi

  passo "3/4 Teste no Backblaze (um arquivo pequeno vai e volta)"
  ferramenta_copia "$versao" "$novo" -- copia-externa testar </dev/null ||
    erro "o teste falhou (motivo acima). Nada foi mudado na VPS; confira os quatro valores e rode de novo."
  # A troca e o container novo com a trava das implantações (uma implantação ao mesmo tempo recriaria o mesmo container).
  exec 9>"$PASTA/.implantacao.lock"
  flock -n 9 || erro "uma implantação está em andamento: espere ela terminar e rode o configurar de novo. Nada foi mudado."
  versao=$(ler_versao atual)
  mv -f "$novo" "$COPIA_ENV"
  compose "$versao" up -d --no-deps --wait --wait-timeout "$ESPERA" genesis-backup ||
    erro "a configuração foi gravada em $COPIA_ENV, mas o genesis-backup não ficou saudável (implantar.sh estado)."
  exec 9>&-
  # A chave anterior continua valendo no Backblaze até ser apagada lá (e pode ser a que vazou).
  [ -z "$id_antigo" ] || [ "$id_antigo" = "$chave_id" ] ||
    aviso "a chave anterior do Backblaze ($id_antigo) ainda vale: apague-a no site, em Application Keys (ela lê, oculta e sobrescreve as cópias)."
  docker exec genesis-backup sh -c '[ -n "${COPIA_EXTERNA_BUCKET:-}" ]' ||
    erro "o genesis-backup da versão $versao não recebeu a configuração (a versão é de antes do BV-B5?): implante a versão nova."
  ok "$COPIA_ENV gravado (root, 600) e o genesis-backup recriado com ele"

  passo "4/4 A primeira cópia (os dias guardados na VPS e os arquivos; pode levar alguns minutos)"
  if docker exec genesis-backup genesis-backup copia-externa agora; then
    ok "cópia fora da VPS funcionando: todo dia, depois do backup das 04:30"
  else
    aviso "a primeira cópia não terminou (motivo acima). O genesis-backup tenta de novo sozinho em até uma hora, fora das 17h à meia-noite; para tentar já: implantar.sh copia-externa agora"
  fi
  echo
  echo "Falta: guardar no cofre a cópia do $COPIA_ENV (com ela a VPS nova chega ao bucket) e fazer o"
  echo "ensaio de restauração: bash $PASTA/implantar.sh copia-externa ensaiar"
}

copia_baixar() {
  local quando=${1:-} pasta=${2:-} versao dia antes d
  [ $# -eq 2 ] || { [ $# -eq 4 ] && [ "$3" = --ate ]; } || quando=''
  [[ $quando =~ ^[0-9]{4}-[0-9]{2}(-[0-9]{2})?$ ]] || erro "uso: implantar.sh copia-externa baixar <AAAA-MM-DD|AAAA-MM> <pasta> [--ate AAAA-MM-DD]"
  [ "$(id -u)" -eq 0 ] || erro "rode como root (sudo): os segredos são do root."
  [[ $pasta == /* && $pasta != *:* ]] || erro "dê o caminho inteiro da pasta (ex.: /root/genesis-copias)."
  versao=$(versao_da_copia)
  # O usuário do container (uid 70) grava na pasta: só numa nova, vazia ou de uma chamada anterior.
  if [ -e "$pasta" ]; then
    [ -d "$pasta" ] && [ ! -L "$pasta" ] || erro "$pasta não é uma pasta."
    [ "$(stat -c %u "$pasta")" = "$UID_BACKUP" ] || [ -z "$(ls -A "$pasta")" ] ||
      erro "$pasta já existe e tem outras coisas: escolha uma pasta nova (ex.: $pasta/copia-de-fora)."
  else
    mkdir -m 700 "$pasta" || erro "não deu para criar $pasta."
  fi
  chown "$UID_BACKUP:$UID_BACKUP" "$pasta"
  chmod 700 "$pasta"
  ler_chave_copia
  antes=$(ls -A "$pasta")
  printf '%s\n' "$CHAVE_COPIA" | ferramenta_copia "$versao" "$COPIA_ENV" -v "$pasta:/saida" -- copia-externa baixar "$quando" /saida "${@:3}" ||
    erro "a cópia de $quando não foi baixada (motivo acima)."
  # O dia dentro da cópia do mês: a pasta que apareceu agora.
  dia=$quando
  if [[ $quando =~ ^[0-9]{4}-[0-9]{2}$ ]]; then
    dia=''
    for d in "$pasta/$quando"-[0-9][0-9]; do
      [ ! -s "$d/manifesto.json" ] || grep -qxF "${d##*/}" <<<"$antes" || dia=${d##*/}
    done
  fi
  [ -s "$pasta/$dia/manifesto.json" ] || erro "a cópia de $quando não apareceu em $pasta."
  ok "a cópia de $dia está em $pasta/$dia (o manifesto.json e um .dump por banco, já abertos: apague quando não precisar)"
  echo "Para restaurar (README › Backup › Restaurar › A VPS perdida):"
  echo "  cd $PASTA && GENESIS_VERSAO=$versao docker compose -f releases/$versao/docker-compose.yml --project-directory $PASTA \\"
  echo "    run --rm --no-deps -T -v $pasta:/resgate:ro genesis-backup restaurar $dia todos --pasta /resgate"
}

copia_externa() {
  local sub=${1:-}
  shift || true
  case "$sub" in
    configurar)
      copia_configurar "$@"
      return
      ;;
    baixar) ;;
    listar | baixar-arquivos) [ $# -eq 0 ] || { [ $# -eq 2 ] && [ "$1" = --ate ]; } || erro "uso: $USO_COPIA" ;;
    testar | agora | estado | ensaiar) [ $# -eq 0 ] || erro "uso: $USO_COPIA" ;;
    *) erro "uso: $USO_COPIA (README › Cópia fora da VPS)" ;;
  esac
  [ -s "$COPIA_ENV" ] || erro "a cópia fora da VPS não está configurada (falta $COPIA_ENV): bash $PASTA/implantar.sh copia-externa configurar (README › Cópia fora da VPS)."
  if [ "$sub" = baixar ]; then
    copia_baixar "$@"
    return
  fi
  # Na VPS refeita, antes da restauração, ainda não há genesis-backup: ver o que há lá fora não pode depender dele.
  if [ "$sub" = listar ] && ! docker inspect genesis-backup >/dev/null 2>&1; then
    local versao
    versao=$(versao_da_copia)
    ferramenta_copia "$versao" "$COPIA_ENV" -- copia-externa listar "$@" </dev/null
    return
  fi
  docker inspect genesis-backup >/dev/null 2>&1 || erro "o container genesis-backup não está no ar (implantar.sh estado)."
  case "$sub" in
    baixar-arquivos | ensaiar)
      ler_chave_copia
      printf '%s\n' "$CHAVE_COPIA" | docker exec -i genesis-backup genesis-backup copia-externa "$sub" "$@"
      ;;
    *) docker exec genesis-backup genesis-backup copia-externa "$sub" "$@" ;;
  esac
}

# `logs` só lê (ou guarda um arquivo novo): não espera a trava, para dar para olhar durante uma implantação.
if [ "${1:-}" = logs ]; then
  shift
  logs "$@"
  exit 0
fi
# A cópia fora da VPS também não (uma cópia ou um download pode levar horas); o `configurar` pega a trava na hora certa.
if [ "${1:-}" = copia-externa ]; then
  shift
  copia_externa "$@"
  exit 0
fi

# Uma implantação por vez.
mkdir -p "$PASTA"
exec 9>"$PASTA/.implantacao.lock"
flock -n 9 || erro "outra implantação está em andamento ($PASTA/.implantacao.lock)."

acao=${1:-}
shift || true
case "$acao" in
  implantar) implantar "$@" ;;
  voltar) voltar ;;
  estado) estado ;;
  tarefa) tarefa "$@" ;;
  backup) backup "$@" ;;
  token-monitor) token_monitor "$@" ;;
  pdv) pdv "$@" ;;
  migrar-banco) migrar_banco "$@" ;;
  *)
    sed -n '5,37p' "$0" | sed 's/^# \{0,1\}//'
    exit 2
    ;;
esac
