#!/usr/bin/env bash
# Genesis: preparação da VPS (Implantação do piloto, I1; banco e arquivos na VPS, banco-na-vps BV-B2). Idempotente:
# pode rodar quantas vezes quiser — a implantação roda antes de cada deploy. Nunca imprime segredos e nunca troca um
# segredo que já existe (trocar a CHAVE_MESTRA tornaria ilegível o que já foi cifrado com ela; trocar a senha do
# banco ou as chaves do armazenamento deixaria a API sem acesso aos dados).
#
#   sudo bash instalar.sh            # na VPS, a partir da pasta com os arquivos de infra/producao
#
# O que faz:
#   1. Confere os pré-requisitos: root, Docker com Compose v2.24+ (a forma longa do `env_file` do docker-compose.yml),
#      openssl, rede externa do Traefik.
#   2. Cria /opt/genesis/.env (interpolação do Compose) e /opt/genesis/genesis.env (configuração não secreta) a partir
#      dos modelos, se ainda não existirem.
#   3. Gera /opt/genesis/segredos/genesis-app.env (JWT_SEGREDO, JWT_SEGREDO_PLATAFORMA, CHAVE_MESTRA) com openssl,
#      se ainda não existir.
#   4. Banco e arquivos na VPS (README › Banco e arquivos na VPS): cria os volumes externos genesis-postgres-dados e
#      genesis-objetos, se faltarem; gera, se faltarem, genesis-postgres.env (POSTGRES_PASSWORD, o superusuário do
#      genesis-postgres) e genesis-armazenamento.env (RUSTFS_ACCESS_KEY e RUSTFS_SECRET_KEY, a chave raiz do
#      genesis-armazenamento, que só ele e o backup recebem); e o genesis-servicos.env (DATABASE_URL e ARMAZENAMENTO_*,
#      o que a API, a tarefa e o backup leem; as ARMAZENAMENTO_CHAVE_* são a chave própria da API, o usuário
#      genesis-api do RustFS, BV-B8): numa instalação nova (sem o genesis-google.env do tempo do Cloud SQL), gera com
#      uma senha nova do usuário `genesis` — mas não na execução que acabou de criar o .env a partir do modelo (o
#      endpoint público sai do ERP_DOMINIO dele: confira os domínios e rode de novo) e nunca com o volume do banco já
#      com um banco (a senha nova não seria a da role `genesis`: recusa e manda restaurar o arquivo do cofre); com o
#      genesis-google.env, só avisa que falta a migração do banco (`implantar.sh migrar-banco`, que gera o arquivo com
#      a senha de antes); se já existe, confere o endpoint público e, se as ARMAZENAMENTO_CHAVE_* ainda forem a chave
#      raiz (o arquivo de antes do BV-B8), troca só essas duas linhas por uma chave própria da API (o DATABASE_URL e o
#      resto ficam como estão; o garantir-bucket da implantação cria o usuário no RustFS).
#   5. Ajusta permissões: pasta de segredos 700; arquivos .env 600, root. Confere, sem mudar, a configuração da
#      cópia fora da VPS (genesis-copia-externa.env, opcional; README › Cópia fora da VPS).
#   6. Cria a pasta do instalador do PDV da página de download (/opt/genesis/download/pdv, root:101 750, arquivos 640:
#      o nginx do genesis-web, uid/gid 101, só lê; README › Página de download do PDV) e a do estado público do vigia
#      da implantação (/opt/genesis/download/implantacao, as mesmas permissões; README › Vigia da implantação).
# Variáveis (só para o teste local da stack, que também roda como root): GENESIS_PASTA (padrão /opt/genesis),
# REDE_PROXY (padrão: a do .env ou `proxy`).
set -euo pipefail
umask 077

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PASTA=${GENESIS_PASTA:-/opt/genesis}
SEGREDOS=$PASTA/segredos
APP_ENV=$SEGREDOS/genesis-app.env
POSTGRES_ENV=$SEGREDOS/genesis-postgres.env
ARMAZENAMENTO_ENV=$SEGREDOS/genesis-armazenamento.env
SERVICOS_ENV=$SEGREDOS/genesis-servicos.env
# A cópia fora da VPS (BV-B5; opcional, gravado pelo implantar.sh copia-externa configurar).
COPIA_ENV=$SEGREDOS/genesis-copia-externa.env
# O do tempo do Cloud SQL (gerado no Cloud Shell): nunca alterado por este script; a presença dele diz que a VPS
# tinha o banco no Cloud SQL e espera a migração (BV-B3).
GOOGLE_ENV=$SEGREDOS/genesis-google.env
# Volumes externos dos dados (docker-compose.yml › volumes) e o label que os identifica (não é o label do Compose:
# o Compose não cria, não adota e não apaga um volume externo).
VOLUMES_DADOS=(genesis-postgres-dados genesis-objetos)
LABEL_VOLUME=br.com.grupoicebeer.genesis.dados
# O que o genesis-servicos.env de uma instalação nova aponta (os nomes dos serviços na rede genesis-interna).
HOST_BANCO=genesis-postgres
ENDPOINT_ARMAZENAMENTO=http://genesis-armazenamento:9000
BUCKET_ARQUIVOS=genesis-arquivos
# O usuário da API no RustFS (BV-B8): o nome das ARMAZENAMENTO_CHAVE_ACESSO (a política genesis-api, que o
# genesis-backup garantir-bucket cria e vincula a ele).
USUARIO_API=genesis-api
GID_NGINX=101

passo() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
ok() { printf '\033[1;32mOK:\033[0m %s\n' "$*"; }
aviso() { printf '\033[1;33mATENÇÃO: %s\033[0m\n' "$*"; }
erro() {
  printf '\033[1;31mERRO: %s\033[0m\n' "$*" >&2
  exit 1
}

# Valor de uma chave num arquivo KEY=valor, sem imprimir.
valor() { sed -n "s/^$2=//p" "$1" | tail -n 1; }

# O volume do banco já tem um banco: o PG_VERSION de um cluster (o PGDATA da imagem 18 é <volume>/18/docker; a busca
# vai até 3 níveis para valer também para outro PGDATA). Volume novo, vazio ou ilegível: não.
volume_com_banco() {
  local ponto
  ponto=$(docker volume inspect -f '{{.Mountpoint}}' "$1" 2>/dev/null) || return 1
  [ -n "$ponto" ] && [ -d "$ponto" ] || return 1
  [ -n "$(find "$ponto" -maxdepth 3 -name PG_VERSION -type f -print -quit 2>/dev/null)" ]
}

# Grava a entrada padrão em $1 de uma vez (root 600, por rename: nunca um arquivo de segredo pela metade).
gravar_segredo() {
  local destino=$1
  cat >"$destino.novo"
  chmod 600 "$destino.novo"
  mv -f "$destino.novo" "$destino"
}

# BV-B8: até o BV-B8, o genesis-servicos.env dava à API (e à tarefa) a chave raiz do RustFS como ARMAZENAMENTO_CHAVE_*.
# Se ainda é assim, troca só essas duas linhas pela chave própria da API ($USUARIO_API e um segredo novo); todas as
# outras linhas (o DATABASE_URL, as marcas da migração, os comentários) ficam como estão. Linha a linha no bash, sem o
# segredo na linha de comando de nenhum processo. Sai com 0 se trocou, 1 se não era preciso. (O mesmo no implantar.sh;
# a chave raiz com o nome do usuário da API, que a troca não resolveria, já recusou no passo do genesis-armazenamento.env.)
separar_chave_api() {
  local raiz linha secreta conteudo=''
  raiz=$(valor "$ARMAZENAMENTO_ENV" RUSTFS_ACCESS_KEY)
  [ -n "$raiz" ] && [ "$(valor "$SERVICOS_ENV" ARMAZENAMENTO_CHAVE_ACESSO)" = "$raiz" ] || return 1
  secreta=$(openssl rand -hex 32)
  [ ${#secreta} -eq 64 ] || erro "não deu para gerar a chave da API (openssl rand)."
  while IFS= read -r linha || [ -n "$linha" ]; do
    case "$linha" in
      ARMAZENAMENTO_CHAVE_ACESSO=*) linha=ARMAZENAMENTO_CHAVE_ACESSO=$USUARIO_API ;;
      ARMAZENAMENTO_CHAVE_SECRETA=*) linha=ARMAZENAMENTO_CHAVE_SECRETA=$secreta ;;
    esac
    conteudo+=$linha$'\n'
  done <"$SERVICOS_ENV" || erro "não deu para ler o $SERVICOS_ENV."
  printf '%s' "$conteudo" | gravar_segredo "$SERVICOS_ENV"
  return 0
}

passo "1/6 Pré-requisitos"
if [ "$(id -u)" -ne 0 ]; then
  erro "rode como root (sudo bash $0): os segredos ficam em $SEGREDOS com dono root."
fi
command -v docker >/dev/null || erro "Docker não encontrado."
docker info >/dev/null 2>&1 || erro "o Docker não respondeu (o serviço está rodando?)."
docker compose version >/dev/null 2>&1 || erro "Docker Compose v2 (docker compose) não encontrado."
# A forma longa do env_file (`- path: ...`) do docker-compose.yml é do Compose 2.24.
versao_compose=$(docker compose version --short 2>/dev/null || true)
versao_compose=${versao_compose#v}
if [[ $versao_compose =~ ^([0-9]+)\.([0-9]+) ]]; then
  maior=${BASH_REMATCH[1]}
  menor=${BASH_REMATCH[2]}
  if [ "$maior" -lt 2 ] || { [ "$maior" -eq 2 ] && [ "$menor" -lt 24 ]; }; then
    erro "Docker Compose $versao_compose: o docker-compose.yml precisa do 2.24 ou mais novo (apt-get install -y docker-compose-plugin)."
  fi
else
  erro "não deu para ler a versão do Docker Compose (docker compose version --short)."
fi
command -v openssl >/dev/null || erro "openssl não encontrado (apt-get install -y openssl)."
# Sem versões nem nomes de container na saída: ela pode ir para um log (D60).
ok "Docker e Docker Compose v2.24+ respondendo"

REDE=${REDE_PROXY:-}
[ -z "$REDE" ] && [ -f "$PASTA/.env" ] && REDE=$(valor "$PASTA/.env" REDE_PROXY)
REDE=${REDE:-proxy}
docker network inspect "$REDE" >/dev/null 2>&1 ||
  erro "a rede Docker '$REDE' do Traefik não existe. Na VPS ela é criada pelo projeto icebeer; confira com: docker network ls"
ok "rede externa '$REDE' do Traefik"
if docker ps --format '{{.Image}}' | grep -q '^traefik'; then
  ok "Traefik rodando"
else
  aviso "nenhum container do Traefik rodando: a API e o ERP sobem, mas não ficam acessíveis pelos domínios."
fi

passo "2/6 Arquivos de configuração em $PASTA"
(
  umask 022
  mkdir -p "$PASTA/releases"
)
env_criado=
if [ -f "$PASTA/.env" ]; then
  ok ".env já existia; mantido"
else
  env_criado=1
  [ -f "$AQUI/compose.env.exemplo" ] || erro "modelo compose.env.exemplo não encontrado ao lado do instalar.sh."
  sed -e "s|^REDE_PROXY=.*|REDE_PROXY=$REDE|" \
    -e "s|^GENESIS_SEGREDOS=.*|GENESIS_SEGREDOS=$SEGREDOS|" \
    "$AQUI/compose.env.exemplo" >"$PASTA/.env"
  chmod 644 "$PASTA/.env"
  ok ".env criado (domínios do modelo e a rede do Traefik; confira em $PASTA/.env)"
fi
if [ -f "$PASTA/genesis.env" ]; then
  ok "genesis.env já existia; mantido"
else
  [ -f "$AQUI/genesis.env.exemplo" ] || erro "modelo genesis.env.exemplo não encontrado ao lado do instalar.sh."
  cp "$AQUI/genesis.env.exemplo" "$PASTA/genesis.env"
  chmod 644 "$PASTA/genesis.env"
  ok "genesis.env criado a partir do modelo (confira os domínios em CORS_ORIGENS e ERP_URL)"
fi

passo "3/6 Segredos da aplicação ($APP_ENV)"
mkdir -p "$SEGREDOS"
chmod 700 "$SEGREDOS"
if [ -s "$APP_ENV" ]; then
  for chave in JWT_SEGREDO JWT_SEGREDO_PLATAFORMA CHAVE_MESTRA; do
    [ -n "$(valor "$APP_ENV" "$chave")" ] || erro "falta $chave em $APP_ENV (o arquivo existe; corrija à mão, sem apagar a CHAVE_MESTRA)."
  done
  ok "já existia; mantido como está"
else
  {
    echo "# Gerado pelo instalar.sh em $(date -u +%Y-%m-%dT%H:%M:%SZ). Segredo: não copie para chat, e-mail ou repositório."
    echo "# NUNCA troque a CHAVE_MESTRA sem a rotação (CHAVES_MESTRAS_ANTERIORES, apps/api/README.md): o que já foi"
    echo "# cifrado com ela fica ilegível. Guarde uma cópia deste arquivo fora da VPS (cofre de senhas)."
    echo "JWT_SEGREDO=$(openssl rand -base64 48 | tr -d '\n')"
    echo "JWT_SEGREDO_PLATAFORMA=$(openssl rand -base64 48 | tr -d '\n')"
    echo "CHAVE_MESTRA=$(openssl rand -base64 32 | tr -d '\n')"
    echo "CHAVE_MESTRA_VERSAO=1"
    echo "# SMTP real (opcional por enquanto), quando existir:"
    echo "# SMTP_URL=smtps://usuario:senha@smtp.hostinger.com:465"
    echo "# MONITOR_TOKEN_SHA256 (hash do token do /api/saude/detalhada): gerado por implantar.sh token-monitor."
  } | gravar_segredo "$APP_ENV"
  ok "gerado (JWT_SEGREDO, JWT_SEGREDO_PLATAFORMA, CHAVE_MESTRA; valores não exibidos)"
fi

passo "4/6 Banco e arquivos na VPS (volumes e segredos)"
for volume in "${VOLUMES_DADOS[@]}"; do
  if docker volume inspect "$volume" >/dev/null 2>&1; then
    ok "volume $volume já existia; mantido"
  else
    docker volume create --label "$LABEL_VOLUME=$volume" "$volume" >/dev/null ||
      erro "não deu para criar o volume $volume (docker volume create)."
    ok "volume $volume criado (externo: o Compose não o apaga, nem com down -v)"
  fi
done

# Senhas e chaves só com [0-9a-f] (openssl rand -hex): vão sem escape na URL do banco e no formato KEY=valor do
# env_file do Compose.
if [ -s "$POSTGRES_ENV" ]; then
  [ -n "$(valor "$POSTGRES_ENV" POSTGRES_PASSWORD)" ] || erro "falta POSTGRES_PASSWORD em $POSTGRES_ENV (o arquivo existe; corrija à mão)."
  ok "genesis-postgres.env já existia; mantido"
else
  {
    echo "# Gerado pelo instalar.sh em $(date -u +%Y-%m-%dT%H:%M:%SZ). Senha do superusuário \`postgres\` do genesis-postgres."
    echo "# Só vale na criação do banco (o primeiro uso do volume genesis-postgres-dados); depois o superusuário é usado"
    echo "# só de dentro do container, pelo socket (README › Banco e arquivos na VPS). Segredo: não copie para chat."
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 32)"
  } | gravar_segredo "$POSTGRES_ENV"
  ok "genesis-postgres.env gerado (POSTGRES_PASSWORD; valor não exibido)"
fi
if [ -s "$ARMAZENAMENTO_ENV" ]; then
  for chave in RUSTFS_ACCESS_KEY RUSTFS_SECRET_KEY; do
    [ -n "$(valor "$ARMAZENAMENTO_ENV" "$chave")" ] || erro "falta $chave em $ARMAZENAMENTO_ENV (o arquivo existe; corrija à mão)."
  done
  # A chave raiz não pode ter o nome do usuário da API (BV-B8): um genesis-armazenamento.env recriado à mão a partir do
  # genesis-servicos.env de depois do BV-B8. A troca do separar_chave_api deixaria o nome igual ao da raiz (e um
  # segredo novo a cada execução) e o garantir-bucket da implantação recusaria sempre.
  [ "$(valor "$ARMAZENAMENTO_ENV" RUSTFS_ACCESS_KEY)" != "$USUARIO_API" ] ||
    erro "a RUSTFS_ACCESS_KEY de $ARMAZENAMENTO_ENV é $USUARIO_API, o nome do usuário próprio da API: a chave raiz do RustFS não pode ter esse nome (um genesis-armazenamento.env recriado a partir do genesis-servicos.env?). O genesis-servicos.env não foi mexido. Chame a sessão antes de mexer: o genesis-armazenamento.env certo volta do cofre de senhas, ou, com o volume genesis-objetos novo (vazio), um novo gerado por este instalar.sh (README › Backup › Restaurar, \"A VPS perdida\")."
  ok "genesis-armazenamento.env já existia; mantido"
else
  {
    echo "# Gerado pelo instalar.sh em $(date -u +%Y-%m-%dT%H:%M:%SZ). A chave raiz do genesis-armazenamento (RustFS): só"
    echo "# ele e o genesis-backup a recebem (a API tem a chave própria, as ARMAZENAMENTO_CHAVE_* do genesis-servicos.env)."
    echo "# Guarde uma cópia no cofre de senhas. Segredo: não copie para chat."
    echo "RUSTFS_ACCESS_KEY=genesis$(openssl rand -hex 8)"
    echo "RUSTFS_SECRET_KEY=$(openssl rand -hex 32)"
  } | gravar_segredo "$ARMAZENAMENTO_ENV"
  ok "genesis-armazenamento.env gerado (RUSTFS_ACCESS_KEY, RUSTFS_SECRET_KEY; valores não exibidos)"
fi

servicos_gerado=
migracao_pendente=
env_pendente=
if [ -s "$SERVICOS_ENV" ]; then
  for chave in DATABASE_URL ARMAZENAMENTO_ENDPOINT ARMAZENAMENTO_BUCKET ARMAZENAMENTO_CHAVE_ACESSO \
    ARMAZENAMENTO_CHAVE_SECRETA; do
    [ -n "$(valor "$SERVICOS_ENV" "$chave")" ] || erro "falta $chave em $SERVICOS_ENV (o arquivo existe; corrija à mão)."
  done
  case "$(valor "$SERVICOS_ENV" DATABASE_URL)" in
    postgres://*@"$HOST_BANCO":5432/genesis_control | postgres://*@"$HOST_BANCO":5432/genesis_control\?*) ;;
    *) aviso "DATABASE_URL de $SERVICOS_ENV não aponta para $HOST_BANCO:5432/genesis_control (o banco na VPS)." ;;
  esac
  [ "$(valor "$SERVICOS_ENV" ARMAZENAMENTO_ENDPOINT)" = "$ENDPOINT_ARMAZENAMENTO" ] ||
    aviso "ARMAZENAMENTO_ENDPOINT de $SERVICOS_ENV não é o $ENDPOINT_ARMAZENAMENTO (os arquivos na VPS)."
  # A API não pode ter a chave raiz do RustFS (BV-B8; comparadas sem imprimir): o arquivo de antes ganha a chave
  # própria dela, que o garantir-bucket da implantação cria no RustFS.
  if separar_chave_api; then
    ok "as ARMAZENAMENTO_CHAVE_* de $SERVICOS_ENV eram a chave raiz do RustFS: agora são a chave própria da API ($USUARIO_API; o DATABASE_URL e o resto do arquivo não mudaram). A próxima implantação cria o usuário no genesis-armazenamento; guarde a cópia nova do arquivo no cofre."
  elif [ "$(valor "$SERVICOS_ENV" ARMAZENAMENTO_CHAVE_SECRETA)" = "$(valor "$ARMAZENAMENTO_ENV" RUSTFS_SECRET_KEY)" ]; then
    erro "a ARMAZENAMENTO_CHAVE_SECRETA de $SERVICOS_ENV é a RUSTFS_SECRET_KEY de $ARMAZENAMENTO_ENV (a chave raiz): troque à mão a linha ARMAZENAMENTO_CHAVE_SECRETA por outra (openssl rand -hex 32), sem mexer no resto do arquivo."
  fi
  # O endpoint público (as URLs assinadas dos downloads do ERP) tem de ser o domínio do ERP do .env: quem trocou o
  # ERP_DOMINIO depois de gerar o arquivo fica sabendo (sem o valor na saída; só se a chave existe).
  publico=$(valor "$SERVICOS_ENV" ARMAZENAMENTO_ENDPOINT_PUBLICO)
  dominio=$(valor "$PASTA/.env" ERP_DOMINIO)
  if [ -n "$publico" ] && [ "$publico" != "https://$dominio" ]; then
    aviso "ARMAZENAMENTO_ENDPOINT_PUBLICO de $SERVICOS_ENV não é https://<ERP_DOMINIO de $PASTA/.env>: os downloads do ERP apontariam para outro domínio. Corrija à mão a linha ARMAZENAMENTO_ENDPOINT_PUBLICO (sem mexer no resto do arquivo)."
  fi
  unset publico dominio
  ok "genesis-servicos.env já existia; mantido (valores não exibidos)"
elif [ -e "$GOOGLE_ENV" ]; then
  migracao_pendente=1
  aviso "migração do banco pendente: esta VPS tinha o banco no Cloud SQL ($GOOGLE_ENV) e ainda não tem o $SERVICOS_ENV. A implantação recusa até a migração: bash $AQUI/implantar.sh migrar-banco <pasta das cópias do dia> (README › Banco e arquivos na VPS)."
elif volume_com_banco genesis-postgres-dados; then
  erro "o volume genesis-postgres-dados já tem um banco e falta o $SERVICOS_ENV: restaure o arquivo do cofre de senhas (a senha do DATABASE_URL tem de ser a da role genesis do banco e a que o controle guarda cifrada em servidores_banco). Gerar outro traria uma senha nova que o banco não conhece; nada foi gerado (README › Banco e arquivos na VPS)."
elif [ -n "$env_criado" ]; then
  # O endpoint público sai do ERP_DOMINIO do .env, que acabou de nascer do modelo (os domínios da produção da Ice
  # Beer): gerar agora gravaria esse domínio sem ninguém ter conferido. A implantação recusa até a próxima execução
  # (falta o genesis-servicos.env: rode o instalar.sh).
  env_pendente=1
  aviso "genesis-servicos.env ainda não gerado: o $PASTA/.env acabou de ser criado a partir do modelo. Confira os domínios nele (ERP_DOMINIO: o endpoint público dos downloads do ERP sai dele) e rode o instalar.sh de novo."
else
  dominio=$(valor "$PASTA/.env" ERP_DOMINIO)
  [[ $dominio =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]] ||
    erro "ERP_DOMINIO de $PASTA/.env vazio ou fora do formato de domínio: confira e rode de novo."
  secreta_api=$(openssl rand -hex 32)
  [ ${#secreta_api} -eq 64 ] || erro "não deu para gerar a chave da API (openssl rand)."
  {
    echo "# Gerado pelo instalar.sh em $(date -u +%Y-%m-%dT%H:%M:%SZ) (instalação nova). O banco e os arquivos na VPS: o"
    echo "# implantar.sh cria o usuário genesis com esta senha no genesis-postgres e o bucket no genesis-armazenamento."
    echo "# NUNCA troque a senha do DATABASE_URL à mão: o controle guarda a mesma, cifrada (servidores_banco). Segredo."
    echo "DATABASE_URL=postgres://genesis:$(openssl rand -hex 32)@$HOST_BANCO:5432/genesis_control"
    echo "ARMAZENAMENTO_ENDPOINT=$ENDPOINT_ARMAZENAMENTO"
    echo "ARMAZENAMENTO_REGIAO=us-east-1"
    echo "ARMAZENAMENTO_BUCKET=$BUCKET_ARQUIVOS"
    echo "# A chave própria da API no RustFS (não a raiz, que fica no genesis-armazenamento.env): o genesis-backup"
    echo "# garantir-bucket cria o usuário com a política $USUARIO_API (só os arquivos da API, nada de backups/)."
    echo "ARMAZENAMENTO_CHAVE_ACESSO=$USUARIO_API"
    echo "ARMAZENAMENTO_CHAVE_SECRETA=$secreta_api"
    echo "ARMAZENAMENTO_CAMINHO=true"
    echo "# Origem pública só para assinar as URLs de download do ERP: o nginx do ERP (genesis-web) leva"
    echo "# https://<ERP_DOMINIO>/$BUCKET_ARQUIVOS/... ao RustFS, só o GET/HEAD assinado (apps/erp-web/nginx/arquivos.conf)."
    echo "ARMAZENAMENTO_ENDPOINT_PUBLICO=https://$dominio"
  } | gravar_segredo "$SERVICOS_ENV"
  unset secreta_api
  servicos_gerado=1
  ok "genesis-servicos.env gerado (instalação nova: DATABASE_URL e ARMAZENAMENTO_*; valores não exibidos)"
fi

passo "5/6 Permissões"
chmod 700 "$SEGREDOS"
chown root:root "$SEGREDOS"
for f in "$SEGREDOS"/*.env; do
  [ -e "$f" ] || continue
  chown root:root "$f"
  chmod 600 "$f"
done
ok "$SEGREDOS 700; *.env 600, root"
# A cópia fora da VPS (banco-na-vps BV-B5) é opcional e quem grava o arquivo é o `implantar.sh copia-externa
# configurar`: aqui só se confere, sem imprimir valor e sem parar.
if [ -s "$COPIA_ENV" ]; then
  copia_falta=''
  for v in ENDPOINT BUCKET CHAVE_ID CHAVE_SECRETA DESTINATARIO; do
    [ -n "$(valor "$COPIA_ENV" "COPIA_EXTERNA_$v")" ] || copia_falta+=" COPIA_EXTERNA_$v"
  done
  if [ -n "$copia_falta" ]; then
    aviso "cópia fora da VPS parada: faltam$copia_falta em $COPIA_ENV. No terminal da VPS: $PASTA/implantar.sh copia-externa configurar (README › Cópia fora da VPS)."
  else
    ok "cópia fora da VPS configurada ($COPIA_ENV)"
  fi
else
  ok "cópia fora da VPS ainda não configurada: os backups ficam só nesta VPS até o implantar.sh copia-externa configurar (README › Cópia fora da VPS)"
fi

passo "6/6 Pastas da página de download ($PASTA/download/pdv e implantacao)"
umask 022
# download/ (root 755) guarda o pdv/, montado só leitura no genesis-web, e os temporários do `implantar.sh pdv
# publicar` (.recebendo.*, root 700, fora da montagem e no mesmo disco: a troca é um `mv`, nunca um arquivo pela
# metade). Rodar de novo devolve as permissões, sem apagar nada.
mkdir -p "$PASTA/download/pdv"
chown root:root "$PASTA/download"
chmod 755 "$PASTA/download"
chown -R root:"$GID_NGINX" "$PASTA/download/pdv"
chmod 750 "$PASTA/download/pdv"
find "$PASTA/download/pdv" -mindepth 1 -type f -exec chmod 640 {} +
if [ -s "$PASTA/download/pdv/atual.json" ]; then
  ok "instalador publicado: $(sed -n 's/^ *"arquivo": *"\([^"]*\)".*/\1/p' "$PASTA/download/pdv/atual.json")"
else
  ok "pasta pronta (ainda sem instalador: a Implantação publica o último GitHub Release do PDV)"
fi
# O estado.json do vigia da implantação (OP-B4), montado só leitura ao lado do pdv/; quem grava é o vigia, como root.
mkdir -p "$PASTA/download/implantacao"
chown -R root:"$GID_NGINX" "$PASTA/download/implantacao"
chmod 750 "$PASTA/download/implantacao"
find "$PASTA/download/implantacao" -mindepth 1 -type f -exec chmod 640 {} +

if ! grep -q '^MONITOR_TOKEN_SHA256=.' "$APP_ENV"; then
  aviso "sem token de monitoramento: o /api/saude/detalhada responde 401. Depois da implantação, no terminal da VPS: $PASTA/implantar.sh token-monitor (README › Monitoramento)."
fi

if [ -n "$env_pendente" ]; then
  printf '\n\033[1;33mVPS quase pronta para o Genesis.\033[0m Próximo passo: conferir os domínios em %s e rodar o instalar.sh de novo (gera o genesis-servicos.env).\n' "$PASTA/.env"
elif [ -n "$migracao_pendente" ]; then
  printf '\n\033[1;32mVPS pronta para o Genesis.\033[0m Próximo passo: a migração do banco (implantar.sh migrar-banco; README › Banco e arquivos na VPS).\n'
elif [ -n "$servicos_gerado" ]; then
  printf '\n\033[1;32mVPS pronta para o Genesis.\033[0m A primeira implantação de uma instalação nova cria o banco vazio só com GENESIS_BANCO_NOVO=1 (README › Banco e arquivos na VPS).\n'
else
  printf '\n\033[1;32mVPS pronta para o Genesis.\033[0m Próximo passo: implantar (README › Passo 5).\n'
fi
