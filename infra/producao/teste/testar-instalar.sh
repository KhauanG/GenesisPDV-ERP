#!/usr/bin/env bash
# Testes de unidade do instalar.sh no que toca ao banco e aos arquivos na VPS (banco-na-vps BV-B2; README de
# infra/producao › Banco e arquivos na VPS), sem Docker e sem root: dublês de `docker`, `id` e `chown` no PATH. Cobre
# o genesis-servicos.env de uma instalação nova: não nasce na execução que acabou de criar o .env a partir do modelo
# (o ARMAZENAMENTO_ENDPOINT_PUBLICO sai do ERP_DOMINIO dele, ainda não conferido), nasce na seguinte com o domínio
# conferido e nunca é trocado depois (nem os outros segredos); o aviso quando o ERP_DOMINIO muda depois; a recusa de
# gerar outro quando o volume do banco já tem um banco (a senha nova não seria a da role `genesis`); o volume vazio,
# que é instalação nova; a VPS do tempo do Cloud SQL (só o aviso da migração); e nenhum segredo na saída. O ensaio com
# o Docker de verdade é o do BV-B2 (README › Decisões técnicas (banco na VPS)); o `testar-local.sh` é do BV-B6.
#
#   bash infra/producao/teste/testar-instalar.sh
# Precisa de bash, coreutils, findutils, sed e openssl (o CI roda no ubuntu-latest).
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
INSTALAR=$AQUI/../instalar.sh
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-instalar.XXXXXX")
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/docker"
export GENESIS_PASTA=$T/pasta
export DUBLE=$T/docker
export REDE_PROXY=proxy-teste
SEGREDOS=$GENESIS_PASTA/segredos
SERVICOS=$SEGREDOS/genesis-servicos.env

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# --- Dublês -------------------------------------------------------------------------------------------------------
# O docker responde ao que o instalar.sh pergunta: `info`, `compose version --short` (2.24.0), `network inspect`, `ps`
# (um Traefik no ar) e os volumes, cada um uma pasta em $DUBLE/volumes/<nome> (o .Mountpoint do driver local). Cada
# chamada vai para $DUBLE/chamadas. O `id -u` responde 0 (o instalar.sh exige root) e o `chown` só registra.
cat >"$T/bin/docker" <<'DUBLE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$DUBLE/chamadas"
case "$1" in
  info | network) exit 0 ;;
  compose) [ "$2" = version ] && { [ "${3:-}" = --short ] && echo 2.24.0 || echo 'Docker Compose version v2.24.0'; } ;;
  ps) echo 'traefik:v3' ;;
  volume)
    case "$2" in
      inspect)
        if [ "$3" = -f ]; then
          [ -d "$DUBLE/volumes/$5" ] && echo "$DUBLE/volumes/$5"
        else
          [ -d "$DUBLE/volumes/$3" ]
        fi
        ;;
      create) mkdir -p "$DUBLE/volumes/${*: -1}" ;;
      *) exit 1 ;;
    esac
    ;;
  *) exit 1 ;;
esac
DUBLE
cat >"$T/bin/id" <<'DUBLE'
#!/usr/bin/env bash
if [ "${1:-}" = -u ]; then echo 0; else exec /usr/bin/id "$@"; fi
DUBLE
cat >"$T/bin/chown" <<'DUBLE'
#!/usr/bin/env bash
printf 'chown %s\n' "$*" >>"$DUBLE/chamadas"
DUBLE
chmod +x "$T/bin"/*
export PATH=$T/bin:$PATH

# Roda o instalar.sh; a saída (stdout e stderr) em $SAIDA e o código em $CODIGO.
rodar() {
  : >"$DUBLE/chamadas"
  CODIGO=0
  SAIDA=$(bash "$INSTALAR" 2>&1) || CODIGO=$?
}
valor() { sed -n "s/^$2=//p" "$1" | tail -n 1; }
# Nenhum segredo dos arquivos gerados na saída do instalar.sh ($1: a descrição).
sem_segredo_na_saida() {
  local f chave v
  for f in "$SEGREDOS"/*.env; do
    [ -e "$f" ] || continue
    for chave in DATABASE_URL ARMAZENAMENTO_CHAVE_SECRETA POSTGRES_PASSWORD RUSTFS_SECRET_KEY CHAVE_MESTRA JWT_SEGREDO; do
      v=$(valor "$f" "$chave")
      [ -z "$v" ] || ! grep -qF -- "$v" <<<"$SAIDA" || falha "$1: o $chave de ${f##*/} apareceu na saída"
    done
  done
  v=$(valor "$SERVICOS" DATABASE_URL 2>/dev/null || true)
  v=${v#postgres://genesis:}
  v=${v%%@*}
  [ -z "$v" ] || ! grep -qF -- "$v" <<<"$SAIDA" || falha "$1: a senha do genesis apareceu na saída"
}
hashes() { sha256sum "$SEGREDOS"/*.env | sort; }

# --- Instalação nova: o .env criado nesta execução adia o genesis-servicos.env ---------------------------------------
rodar
[ "$CODIGO" = 0 ] || falha "primeira execução: saiu $CODIGO: $SAIDA"
[ -f "$GENESIS_PASTA/.env" ] || falha "primeira execução: não criou o .env"
grep -qx 'ERP_DOMINIO=erp.grupoicebeer.com.br' "$GENESIS_PASTA/.env" || falha "o .env deveria vir do modelo (o domínio da produção)"
[ ! -e "$SERVICOS" ] || falha "o genesis-servicos.env nasceu na execução que criou o .env a partir do modelo"
grep -qF "ATENÇÃO: genesis-servicos.env ainda não gerado: o $GENESIS_PASTA/.env acabou de ser criado a partir do modelo" <<<"$SAIDA" ||
  falha "primeira execução sem o aviso do .env novo: $SAIDA"
grep -qF "Próximo passo: conferir os domínios em $GENESIS_PASTA/.env e rodar o instalar.sh de novo" <<<"$SAIDA" ||
  falha "primeira execução sem o próximo passo: $SAIDA"
for f in genesis-app.env genesis-postgres.env genesis-armazenamento.env; do
  [ -s "$SEGREDOS/$f" ] || falha "primeira execução: falta $f"
done
[ -d "$DUBLE/volumes/genesis-postgres-dados" ] && [ -d "$DUBLE/volumes/genesis-objetos" ] ||
  falha "primeira execução: não criou os volumes"
grep -qx 'volume create --label br.com.grupoicebeer.genesis.dados=genesis-postgres-dados genesis-postgres-dados' "$DUBLE/chamadas" ||
  falha "o volume do banco sem o label: $(grep 'volume create' "$DUBLE/chamadas")"
sem_segredo_na_saida "primeira execução"
confere "instalação nova: o .env criado a partir do modelo adia o genesis-servicos.env (aviso e próximo passo); os outros segredos e os volumes nascem"

# O dono confere o domínio e roda de novo: o genesis-servicos.env nasce com o endpoint público do ERP_DOMINIO dele.
sed -i 's/^ERP_DOMINIO=.*/ERP_DOMINIO=erp.teste.invalid/' "$GENESIS_PASTA/.env"
antes=$(sha256sum "$SEGREDOS/genesis-app.env" "$SEGREDOS/genesis-postgres.env" "$SEGREDOS/genesis-armazenamento.env")
rodar
[ "$CODIGO" = 0 ] || falha "segunda execução: saiu $CODIGO: $SAIDA"
[ -s "$SERVICOS" ] || falha "segunda execução: o genesis-servicos.env não nasceu: $SAIDA"
[ "$(stat -c %a "$SERVICOS")" = 600 ] || falha "genesis-servicos.env sem 600"
[ "$(valor "$SERVICOS" ARMAZENAMENTO_ENDPOINT_PUBLICO)" = https://erp.teste.invalid ] ||
  falha "o endpoint público deveria ser o do ERP_DOMINIO conferido: $(valor "$SERVICOS" ARMAZENAMENTO_ENDPOINT_PUBLICO)"
[[ $(valor "$SERVICOS" DATABASE_URL) =~ ^postgres://genesis:[0-9a-f]{64}@genesis-postgres:5432/genesis_control$ ]] ||
  falha "DATABASE_URL fora do formato (valor não exibido)"
[ "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_ACESSO)" = "$(valor "$SEGREDOS/genesis-armazenamento.env" RUSTFS_ACCESS_KEY)" ] &&
  [ "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_SECRETA)" = "$(valor "$SEGREDOS/genesis-armazenamento.env" RUSTFS_SECRET_KEY)" ] ||
  falha "as chaves do bucket deveriam ser as do genesis-armazenamento.env"
[ "$(sha256sum "$SEGREDOS/genesis-app.env" "$SEGREDOS/genesis-postgres.env" "$SEGREDOS/genesis-armazenamento.env")" = "$antes" ] ||
  falha "a segunda execução trocou um segredo que já existia"
grep -q 'GENESIS_BANCO_NOVO=1' <<<"$SAIDA" || falha "segunda execução sem o próximo passo da instalação nova: $SAIDA"
sem_segredo_na_saida "segunda execução"
antes=$(hashes)
rodar
[ "$CODIGO" = 0 ] && [ "$(hashes)" = "$antes" ] || falha "a terceira execução trocou algum segredo: $SAIDA"
# O único aviso é o do token de monitoramento (o implantar.sh token-monitor gera depois da implantação).
! grep 'ATENÇÃO' <<<"$SAIDA" | grep -qv 'sem token de monitoramento' || falha "a terceira execução não deveria avisar nada: $SAIDA"
confere "na execução seguinte, o genesis-servicos.env nasce (600, senha hexadecimal, as chaves do RustFS, o endpoint público do domínio conferido); depois, nada muda e nada avisa"

# O ERP_DOMINIO trocado depois: avisa (sem os valores), sem mexer no arquivo.
sed -i 's/^ERP_DOMINIO=.*/ERP_DOMINIO=erp.outro.invalid/' "$GENESIS_PASTA/.env"
antes=$(hashes)
rodar
[ "$CODIGO" = 0 ] || falha "ERP_DOMINIO trocado: saiu $CODIGO: $SAIDA"
grep -qF "ATENÇÃO: ARMAZENAMENTO_ENDPOINT_PUBLICO de $SERVICOS não é https://<ERP_DOMINIO de $GENESIS_PASTA/.env>" <<<"$SAIDA" ||
  falha "ERP_DOMINIO trocado sem o aviso: $SAIDA"
! grep -q -e 'erp.teste.invalid' -e 'erp.outro.invalid' <<<"$SAIDA" || falha "o aviso do endpoint público mostrou os valores: $SAIDA"
[ "$(hashes)" = "$antes" ] || falha "o aviso do endpoint público mexeu num segredo"
sed -i 's/^ERP_DOMINIO=.*/ERP_DOMINIO=erp.teste.invalid/' "$GENESIS_PASTA/.env"
# Sem a chave (um arquivo de antes dela), não avisa.
sed -i '/^ARMAZENAMENTO_ENDPOINT_PUBLICO=/d' "$SERVICOS"
rodar
! grep -q 'ENDPOINT_PUBLICO' <<<"$SAIDA" || falha "sem a chave ARMAZENAMENTO_ENDPOINT_PUBLICO não deveria avisar: $SAIDA"
confere "o ERP_DOMINIO trocado depois de gerar o genesis-servicos.env: avisa sem os valores e sem mexer no arquivo (sem a chave, nada)"

# --- O genesis-servicos.env perdido numa VPS que já tem o banco: recusa, sem inventar outra senha ---------------------
mkdir -p "$DUBLE/volumes/genesis-postgres-dados/18/docker"
echo 18 >"$DUBLE/volumes/genesis-postgres-dados/18/docker/PG_VERSION"
rm -f "$SERVICOS"
rodar
[ "$CODIGO" != 0 ] || falha "o volume com um banco e sem o genesis-servicos.env deveria recusar: $SAIDA"
grep -qF "ERRO: o volume genesis-postgres-dados já tem um banco e falta o $SERVICOS: restaure o arquivo do cofre de senhas" <<<"$SAIDA" ||
  falha "o volume com um banco sem a mensagem: $SAIDA"
[ ! -e "$SERVICOS" ] && [ ! -e "$SERVICOS.novo" ] || falha "o volume com um banco: gerou outro genesis-servicos.env"
# O volume que existe, mas vazio (ou só com pastas, sem cluster): é instalação nova.
rm -rf "$DUBLE/volumes/genesis-postgres-dados"
mkdir -p "$DUBLE/volumes/genesis-postgres-dados/18"
rodar
[ "$CODIGO" = 0 ] && [ -s "$SERVICOS" ] || falha "o volume sem cluster deveria gerar o genesis-servicos.env: $SAIDA"
grep -q 'volume genesis-postgres-dados já existia; mantido' <<<"$SAIDA" || falha "o volume que existia: $SAIDA"
confere "sem o genesis-servicos.env: com o PG_VERSION no volume do banco, recusa (restaure do cofre) sem gerar nada; com o volume sem cluster, gera"

# --- VPS do tempo do Cloud SQL: só o aviso da migração (mesmo com o volume já com um banco, no meio dela) -------------
rm -f "$SERVICOS"
echo 'DATABASE_URL=postgres://genesis:x@genesis-cloudsql-proxy:5432/genesis_control' >"$SEGREDOS/genesis-google.env"
mkdir -p "$DUBLE/volumes/genesis-postgres-dados/18/docker"
echo 18 >"$DUBLE/volumes/genesis-postgres-dados/18/docker/PG_VERSION"
rodar
[ "$CODIGO" = 0 ] || falha "VPS do tempo do Cloud SQL: o instalar.sh não falha (o implantar.sh recusa com a mensagem da migração): $SAIDA"
grep -q 'ATENÇÃO: migração do banco pendente' <<<"$SAIDA" || falha "VPS do tempo do Cloud SQL sem o aviso da migração: $SAIDA"
[ ! -e "$SERVICOS" ] || falha "VPS do tempo do Cloud SQL: o genesis-servicos.env só nasce do migrar-banco"
# Com o .env também novo, o aviso é o da migração (o genesis-servicos.env não sai do instalar.sh nesse caso).
rm -f "$GENESIS_PASTA/.env"
rodar
[ "$CODIGO" = 0 ] && grep -q 'migração do banco pendente' <<<"$SAIDA" && ! grep -q 'ainda não gerado' <<<"$SAIDA" ||
  falha "VPS do tempo do Cloud SQL com o .env novo: deveria avisar só a migração: $SAIDA"
confere "VPS do tempo do Cloud SQL: só o aviso da migração, sem gerar o genesis-servicos.env"

printf '\n\033[1;32mtestar-instalar.sh OK.\033[0m\n'
