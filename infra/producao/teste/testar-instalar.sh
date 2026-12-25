#!/usr/bin/env bash
# Testes de unidade do instalar.sh no que toca ao banco e aos arquivos na VPS (banco-na-vps BV-B2; README de
# infra/producao › Banco e arquivos na VPS), sem Docker e sem root: dublês de `docker`, `id` e `chown` no PATH. Cobre
# o genesis-servicos.env de uma instalação nova: não nasce na execução que acabou de criar o .env a partir do modelo
# (o ARMAZENAMENTO_ENDPOINT_PUBLICO sai do ERP_DOMINIO dele, ainda não conferido), nasce na seguinte com o domínio
# conferido e nunca é trocado depois (nem os outros segredos); o aviso quando o ERP_DOMINIO muda depois; a recusa de
# gerar outro quando o volume do banco já tem um banco (a senha nova não seria a da role `genesis`); o volume vazio,
# que é instalação nova; a VPS do tempo do Cloud SQL (só o aviso da migração); a chave própria da API no RustFS e a
# troca da chave raiz num genesis-servicos.env de antes do BV-B8 (só as duas linhas); e nenhum segredo na saída. O ensaio com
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
# BV-B8: a chave própria da API (o usuário genesis-api), nunca a chave raiz do RustFS.
[ "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_ACESSO)" = genesis-api ] &&
  [[ $(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_SECRETA) =~ ^[0-9a-f]{64}$ ]] &&
  [ "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_SECRETA)" != "$(valor "$SEGREDOS/genesis-armazenamento.env" RUSTFS_SECRET_KEY)" ] &&
  [ "$(valor "$SEGREDOS/genesis-armazenamento.env" RUSTFS_ACCESS_KEY)" != genesis-api ] ||
  falha "as chaves do bucket deveriam ser a chave própria da API (genesis-api), não a raiz do genesis-armazenamento.env"
[ "$(sha256sum "$SEGREDOS/genesis-app.env" "$SEGREDOS/genesis-postgres.env" "$SEGREDOS/genesis-armazenamento.env")" = "$antes" ] ||
  falha "a segunda execução trocou um segredo que já existia"
grep -q 'GENESIS_BANCO_NOVO=1' <<<"$SAIDA" || falha "segunda execução sem o próximo passo da instalação nova: $SAIDA"
sem_segredo_na_saida "segunda execução"
antes=$(hashes)
rodar
[ "$CODIGO" = 0 ] && [ "$(hashes)" = "$antes" ] || falha "a terceira execução trocou algum segredo: $SAIDA"
# O único aviso é o do token de monitoramento (o implantar.sh token-monitor gera depois da implantação).
! grep 'ATENÇÃO' <<<"$SAIDA" | grep -qv 'sem token de monitoramento' || falha "a terceira execução não deveria avisar nada: $SAIDA"
confere "na execução seguinte, o genesis-servicos.env nasce (600, senha hexadecimal, a chave própria da API no RustFS e não a raiz, o endpoint público do domínio conferido); depois, nada muda e nada avisa"

# --- BV-B5: a cópia fora da VPS é opcional: sem ela só uma linha; pela metade avisa o que falta; nunca muda o arquivo ---
grep -q 'cópia fora da VPS ainda não configurada' <<<"$SAIDA" || falha "sem a linha da cópia fora da VPS: $SAIDA"
copia=$SEGREDOS/genesis-copia-externa.env
printf 'COPIA_EXTERNA_%s\n' ENDPOINT=https://s3.exemplo.invalid BUCKET=b CHAVE_ID=i CHAVE_SECRETA=segredo-da-copia >"$copia"
chmod 644 "$copia"
antes=$(sha256sum "$copia")
rodar
[ "$CODIGO" = 0 ] && grep -q 'ATENÇÃO: cópia fora da VPS parada: faltam COPIA_EXTERNA_DESTINATARIO em' <<<"$SAIDA" ||
  falha "configuração pela metade deveria só avisar ($CODIGO): $SAIDA"
[ "$(sha256sum "$copia")" = "$antes" ] && [ "$(stat -c %a "$copia")" = 600 ] || falha "o instalar.sh mudou o $copia ou deixou sem 600"
echo COPIA_EXTERNA_DESTINATARIO=age1teste >>"$copia"
rodar
[ "$CODIGO" = 0 ] && grep -q 'cópia fora da VPS configurada' <<<"$SAIDA" || falha "configuração completa: $SAIDA"
! grep -q segredo-da-copia <<<"$SAIDA" || falha "a chave da cópia apareceu na saída"
rm "$copia"
confere "cópia fora da VPS: opcional; pela metade avisa o que falta sem parar; 600, nunca alterada nem impressa"

# --- BV-B8: o genesis-servicos.env de antes, com a chave raiz do RustFS, ganha a chave própria da API -----------------
# Só as duas linhas das chaves mudam: o DATABASE_URL, as outras linhas e os comentários ficam como estão.
cp "$SERVICOS" "$T/servicos-novo"
raiz_acesso=$(valor "$SEGREDOS/genesis-armazenamento.env" RUSTFS_ACCESS_KEY)
raiz_secreta=$(valor "$SEGREDOS/genesis-armazenamento.env" RUSTFS_SECRET_KEY)
sed -i -e "s/^ARMAZENAMENTO_CHAVE_ACESSO=.*/ARMAZENAMENTO_CHAVE_ACESSO=$raiz_acesso/" \
  -e "s/^ARMAZENAMENTO_CHAVE_SECRETA=.*/ARMAZENAMENTO_CHAVE_SECRETA=$raiz_secreta/" "$SERVICOS"
printf 'GENESIS_LINHA_SEM_FIM_DE_LINHA=1' >>"$SERVICOS"
grep -v '^ARMAZENAMENTO_CHAVE_' "$SERVICOS" >"$T/servicos-sem-chaves"
antes_outros=$(sha256sum "$SEGREDOS/genesis-app.env" "$SEGREDOS/genesis-postgres.env" "$SEGREDOS/genesis-armazenamento.env")
rodar
[ "$CODIGO" = 0 ] || falha "servicos.env com a chave raiz: saiu $CODIGO: $SAIDA"
grep -qF "as ARMAZENAMENTO_CHAVE_* de $SERVICOS eram a chave raiz do RustFS: agora são a chave própria da API (genesis-api" <<<"$SAIDA" ||
  falha "servicos.env com a chave raiz: sem o aviso da troca: $SAIDA"
[ "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_ACESSO)" = genesis-api ] &&
  [[ $(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_SECRETA) =~ ^[0-9a-f]{64}$ ]] &&
  [ "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_SECRETA)" != "$raiz_secreta" ] ||
  falha "servicos.env com a chave raiz: as chaves não viraram as da API"
diff -q <(grep -v '^ARMAZENAMENTO_CHAVE_' "$SERVICOS") <(sed '$a\' "$T/servicos-sem-chaves") >/dev/null ||
  falha "servicos.env com a chave raiz: mudou outra linha além das duas chaves: $(diff <(grep -v '^ARMAZENAMENTO_CHAVE_' "$SERVICOS") "$T/servicos-sem-chaves" | sed 's/=.*/=…/')"
[ "$(grep -c '^ARMAZENAMENTO_CHAVE_' "$SERVICOS")" = 2 ] || falha "servicos.env com a chave raiz: as linhas das chaves duplicaram ou sumiram"
[ "$(stat -c %a "$SERVICOS")" = 600 ] && [ ! -e "$SERVICOS.novo" ] || falha "servicos.env com a chave raiz: sem 600 ou sobrou o .novo"
[ "$(sha256sum "$SEGREDOS/genesis-app.env" "$SEGREDOS/genesis-postgres.env" "$SEGREDOS/genesis-armazenamento.env")" = "$antes_outros" ] ||
  falha "servicos.env com a chave raiz: mexeu em outro segredo"
! grep -qF -- "$raiz_secreta" <<<"$SAIDA" || falha "servicos.env com a chave raiz: a chave raiz apareceu na saída"
sem_segredo_na_saida "troca da chave raiz"
antes=$(hashes)
rodar
[ "$CODIGO" = 0 ] && [ "$(hashes)" = "$antes" ] && ! grep -q 'eram a chave raiz' <<<"$SAIDA" ||
  falha "a execução seguinte trocou a chave da API de novo: $SAIDA"
# Só o segredo igual ao da raiz (o nome trocado à mão): recusa, sem mexer em nada.
sed -i "s/^ARMAZENAMENTO_CHAVE_SECRETA=.*/ARMAZENAMENTO_CHAVE_SECRETA=$raiz_secreta/" "$SERVICOS"
antes=$(hashes)
rodar
[ "$CODIGO" != 0 ] && grep -qF "a ARMAZENAMENTO_CHAVE_SECRETA de $SERVICOS é a RUSTFS_SECRET_KEY de" <<<"$SAIDA" && [ "$(hashes)" = "$antes" ] ||
  falha "o segredo da API igual ao da raiz deveria recusar sem mexer: $CODIGO $SAIDA"
! grep -qF -- "$raiz_secreta" <<<"$SAIDA" || falha "a recusa mostrou a chave raiz"
cp "$T/servicos-novo" "$SERVICOS"
chmod 600 "$SERVICOS"
# A chave raiz com o nome do usuário da API (um genesis-armazenamento.env recriado à mão a partir do
# genesis-servicos.env de depois do BV-B8): recusa com o motivo, sem trocar a chave (a troca deixaria o nome igual ao
# da raiz e geraria um segredo novo a cada execução, sem saída) e sem mexer em nada.
cp "$SEGREDOS/genesis-armazenamento.env" "$T/armazenamento-guardado"
printf 'RUSTFS_ACCESS_KEY=genesis-api\nRUSTFS_SECRET_KEY=%s\n' "$(valor "$SERVICOS" ARMAZENAMENTO_CHAVE_SECRETA)" \
  >"$SEGREDOS/genesis-armazenamento.env"
chmod 600 "$SEGREDOS/genesis-armazenamento.env"
for vez in 1 2; do
  antes=$(hashes)
  rodar
  [ "$CODIGO" != 0 ] && grep -qF "a RUSTFS_ACCESS_KEY de $SEGREDOS/genesis-armazenamento.env é genesis-api, o nome do usuário próprio da API" <<<"$SAIDA" &&
    [ "$(hashes)" = "$antes" ] && ! grep -q 'eram a chave raiz' <<<"$SAIDA" ||
    falha "a chave raiz chamada genesis-api (execução $vez) deveria recusar sem trocar a chave da API nem mexer em nada: $CODIGO $SAIDA"
  sem_segredo_na_saida "a chave raiz chamada genesis-api (execução $vez)"
done
cp "$T/armazenamento-guardado" "$SEGREDOS/genesis-armazenamento.env"
chmod 600 "$SEGREDOS/genesis-armazenamento.env"
unset raiz_acesso raiz_secreta antes_outros vez
confere "genesis-servicos.env de antes do BV-B8 (as ARMAZENAMENTO_CHAVE_* = a chave raiz): troca só as duas linhas pela chave própria da API (genesis-api, segredo novo de 64 hex; o DATABASE_URL e o resto iguais, 600, sem segredo na saída) e, de novo, nada muda; só o segredo igual ao da raiz: recusa sem mexer; a chave raiz chamada genesis-api: recusa sem trocar nada, também na segunda vez"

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
