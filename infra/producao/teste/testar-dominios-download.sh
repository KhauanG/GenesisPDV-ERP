#!/usr/bin/env bash
# Teste dos domínios da página de download do PDV (OP-B10, D281; README de infra/producao › Página de download do
# PDV): a mesma página em download.<domínio> e em downloadgenesis.<domínio>, sem tirar nada do ERP.
#
# 1. Compose de produção (sempre; precisa só do `docker compose`, sem subir nada): valida o docker-compose.yml sem a
#    variável DOWNLOAD_DOMINIO_ALTERNATIVO (o .env que já existe na VPS: vale o padrão
#    downloadgenesis.grupoicebeer.com.br), com ela vazia (o padrão), com ela num .env (o valor dela) e com o
#    compose.env.exemplo inteiro como .env, e com TRAEFIK_ENTRYPOINT e TRAEFIK_CERTRESOLVER diferentes dos padrões
#    (exportados e no .env); em todos, os dois routers do download (genesis-download e genesis-download-alternativo)
#    separados, com o serviço genesis-web e o entrypoint e o certresolver esperados e iguais nos dois (o alternativo
#    segue as mesmas variáveis do antigo), e o router antigo com o DOWNLOAD_DOMINIO de sempre.
# 2. Imagem do ERP (com --imagem): sobe o genesis-web como na produção (só leitura, sem capacidades, a pasta do
#    instalador e a do estado do vigia montadas só leitura, com arquivos de mentira) e pede ao nginx, pelo cabeçalho
#    Host: download. e downloadgenesis. recebem a página, o /pdv/atual.json, o instalador (attachment com o nome
#    certo), o estado.json e a CSP do download; downloadx., genesis., o do ERP e outros nomes parecidos continuam no
#    ERP (o index do SPA, sem a CSP do download, e o /pdv/atual.json caindo no index).
#
#   bash infra/producao/teste/testar-dominios-download.sh [--imagem genesis-web:<tag>]
#
# Roda no job `imagens` (CI e scripts/verificar-local.sh, com a imagem recém-montada). Nada de rede além do Docker
# local; o container e as pastas temporárias saem no fim, mesmo com falha.
set -euo pipefail

RAIZ=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
IMAGEM=
while (($#)); do
  case $1 in
    --imagem)
      IMAGEM=${2:?--imagem pede a imagem do genesis-web (ex.: genesis-web:verificacao-local)}
      shift 2
      ;;
    *)
      echo "opção desconhecida: $1" >&2
      exit 2
      ;;
  esac
done

T=$(mktemp -d)
CONTAINER=
limpar() {
  local codigo=$?
  [ -n "$CONTAINER" ] && docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$T"
  exit "$codigo"
}
trap limpar EXIT

falha() {
  echo "FALHOU: $*" >&2
  exit 1
}
confere() { echo "  ok: $*"; }

# --- 1. Compose de produção -------------------------------------------------------------------------------------------

echo "Compose de produção: os dois routers do download"
cp -r "$RAIZ/infra/producao/." "$T/producao/"
mkdir -p "$T/producao/segredos"
touch "$T/producao/segredos/genesis-servicos.env" "$T/producao/segredos/genesis-app.env" \
  "$T/producao/segredos/genesis-postgres.env" "$T/producao/segredos/genesis-armazenamento.env"
[ -e "$T/producao/genesis.env" ] || cp "$T/producao/genesis.env.exemplo" "$T/producao/genesis.env"
rm -f "$T/producao/.env"

# Os labels do genesis-web no compose resolvido (com o .env que estiver na pasta, se houver).
labels_web() {
  (
    cd "$T/producao"
    docker compose --project-directory . -f docker-compose.yml config --format json \
      --no-env-resolution --no-path-resolution | jq -c '.services["genesis-web"].labels'
  )
}

# descrição domínio-alternativo-esperado domínio-antigo-esperado [entrypoint certresolver esperados; padrão: os do
# compose, websecure e letsencrypt]. O entrypoint e o certresolver dos dois routers saem conferidos contra o esperado e
# também um contra o outro (o alternativo com os mesmos do router antigo, e não um valor fixo que só coincide com o
# padrão).
conferir_routers() {
  local labels rotulo valor antigo entrada=${4:-websecure} resolvedor=${5:-letsencrypt}
  labels=$(labels_web) || falha "$1: docker compose config recusou o compose de produção"
  for rotulo in genesis-download genesis-download-alternativo; do
    valor=$(jq -r --arg r "$rotulo" '.["traefik.http.routers.\($r).tls.certresolver"] // empty' <<<"$labels")
    [ "$valor" = "$resolvedor" ] || falha "$1: router $rotulo sem o certresolver $resolvedor (veio: '$valor')"
    valor=$(jq -r --arg r "$rotulo" '.["traefik.http.routers.\($r).entrypoints"] // empty' <<<"$labels")
    [ "$valor" = "$entrada" ] || falha "$1: router $rotulo fora do entrypoint $entrada (veio: '$valor')"
    valor=$(jq -r --arg r "$rotulo" '.["traefik.http.routers.\($r).service"] // empty' <<<"$labels")
    [ "$valor" = genesis-web ] || falha "$1: router $rotulo fora do serviço genesis-web (veio: '$valor')"
  done
  for rotulo in entrypoints tls.certresolver; do
    antigo=$(jq -r --arg c "$rotulo" '.["traefik.http.routers.genesis-download.\($c)"] // empty' <<<"$labels")
    valor=$(jq -r --arg c "$rotulo" '.["traefik.http.routers.genesis-download-alternativo.\($c)"] // empty' <<<"$labels")
    [ "$valor" = "$antigo" ] || falha "$1: $rotulo do router alternativo ('$valor') diferente do router antigo ('$antigo')"
  done
  valor=$(jq -r '.["traefik.http.routers.genesis-download-alternativo.rule"] // empty' <<<"$labels")
  [ "$valor" = "Host(\`$2\`)" ] || falha "$1: regra do router alternativo inesperada: '$valor' (esperado Host(\`$2\`))"
  valor=$(jq -r '.["traefik.http.routers.genesis-download.rule"] // empty' <<<"$labels")
  [ "$valor" = "Host(\`$3\`)" ] || falha "$1: o router antigo mudou: '$valor' (esperado Host(\`$3\`))"
  confere "$1: genesis-download em $3 e genesis-download-alternativo em $2, os dois no entrypoint $entrada e com o" \
    "certresolver $resolvedor"
}

(
  export GENESIS_VERSAO=ci ERP_DOMINIO=erp.exemplo.invalid API_DOMINIO=api.exemplo.invalid \
    DOWNLOAD_DOMINIO=download.exemplo.invalid GENESIS_SEGREDOS="$T/producao/segredos"
  unset DOWNLOAD_DOMINIO_ALTERNATIVO TRAEFIK_ENTRYPOINT TRAEFIK_CERTRESOLVER
  conferir_routers "sem a variável (o .env de hoje na VPS)" downloadgenesis.grupoicebeer.com.br download.exemplo.invalid
  DOWNLOAD_DOMINIO_ALTERNATIVO='' conferir_routers "com a variável vazia" downloadgenesis.grupoicebeer.com.br \
    download.exemplo.invalid
  # Uma VPS com outro entrypoint e outro resolvedor (exportados e no .env): os dois routers seguem as variáveis.
  TRAEFIK_ENTRYPOINT=entrada-teste TRAEFIK_CERTRESOLVER=resolvedor-teste conferir_routers \
    "com TRAEFIK_ENTRYPOINT e TRAEFIK_CERTRESOLVER exportados" downloadgenesis.grupoicebeer.com.br \
    download.exemplo.invalid entrada-teste resolvedor-teste
  printf 'TRAEFIK_ENTRYPOINT=entrada-env\nTRAEFIK_CERTRESOLVER=resolvedor-env\n' >"$T/producao/.env"
  conferir_routers "com TRAEFIK_ENTRYPOINT e TRAEFIK_CERTRESOLVER no .env" downloadgenesis.grupoicebeer.com.br \
    download.exemplo.invalid entrada-env resolvedor-env
  printf 'DOWNLOAD_DOMINIO_ALTERNATIVO=downloadgenesis.exemplo.invalid\n' >"$T/producao/.env"
  conferir_routers "com a variável no .env" downloadgenesis.exemplo.invalid download.exemplo.invalid
)

# O compose.env.exemplo inteiro como .env (o que o instalar.sh grava numa instalação nova), sem nada exportado.
(
  sed "s|^GENESIS_SEGREDOS=.*|GENESIS_SEGREDOS=$T/producao/segredos|; s|^GENESIS_VERSAO=.*|GENESIS_VERSAO=ci|" \
    "$T/producao/compose.env.exemplo" >"$T/producao/.env"
  unset GENESIS_VERSAO ERP_DOMINIO API_DOMINIO DOWNLOAD_DOMINIO DOWNLOAD_DOMINIO_ALTERNATIVO GENESIS_SEGREDOS \
    TRAEFIK_ENTRYPOINT TRAEFIK_CERTRESOLVER
  conferir_routers "com o compose.env.exemplo como .env" downloadgenesis.grupoicebeer.com.br \
    download.grupoicebeer.com.br
)

[ -n "$IMAGEM" ] || {
  echo "Sem --imagem: só o compose."
  exit 0
}

# --- 2. Imagem do ERP (nginx) -----------------------------------------------------------------------------------------

echo "Imagem $IMAGEM: os nomes que o nginx atende como download"
docker image inspect "$IMAGEM" >/dev/null 2>&1 || falha "imagem $IMAGEM não encontrada (monte antes)"

# Arquivos de mentira nas duas pastas montadas (na VPS, root:101 750/640; aqui legíveis por todos, para o uid 101).
mkdir -p "$T/download/pdv" "$T/download/implantacao"
head -c 2048 /dev/zero >"$T/download/pdv/GenesisPDV-Setup-0.0.1.exe"
sha=$(sha256sum "$T/download/pdv/GenesisPDV-Setup-0.0.1.exe" | cut -d' ' -f1)
printf '%s  GenesisPDV-Setup-0.0.1.exe\n' "$sha" >"$T/download/pdv/GenesisPDV-Setup-0.0.1.exe.sha256"
cat >"$T/download/pdv/atual.json" <<EOF
{
  "versao": "0.0.1",
  "arquivo": "GenesisPDV-Setup-0.0.1.exe",
  "tamanho_bytes": 2048,
  "sha256": "$sha",
  "publicado_em": "2026-12-25T12:00:00Z"
}
EOF
printf '{"pedido":"main","commit":"0123456789ab","resultado":"ok","inicio":"2026-12-25T12:00:00Z","fim":"2026-12-25T12:10:00Z"}\n' \
  >"$T/download/implantacao/estado.json"
chmod 755 "$T" "$T/download" "$T/download/pdv" "$T/download/implantacao"
chmod 644 "$T"/download/pdv/* "$T/download/implantacao/estado.json"

CONTAINER=genesis-teste-dominios-download-$$
docker run -d --name "$CONTAINER" --read-only --tmpfs /tmp:size=16m --cap-drop ALL \
  --security-opt no-new-privileges:true -p 127.0.0.1::8080 \
  -v "$T/download/pdv:/srv/download/pdv:ro" -v "$T/download/implantacao:/srv/download/implantacao:ro" \
  "$IMAGEM" >/dev/null
PORTA=$(docker port "$CONTAINER" 8080/tcp | sed -n 's/^127\.0\.0\.1:\([0-9]*\)$/\1/p' | head -n 1)
[ -n "$PORTA" ] || falha "o container não publicou a porta 8080"

pedir() { # host caminho [opções do curl...]
  local host=$1 caminho=$2
  shift 2
  curl -sS --noproxy '*' --max-time 10 -H "Host: $host" "$@" "http://127.0.0.1:$PORTA$caminho"
}
for _ in $(seq 1 60); do
  [ "$(pedir qualquer.invalid /saude-web -o /dev/null -w '%{http_code}' 2>/dev/null || true)" = 200 ] && break
  sleep 0.5
done
[ "$(pedir qualquer.invalid /saude-web -o /dev/null -w '%{http_code}')" = 200 ] ||
  falha "o nginx não respondeu em /saude-web em 30 s: $(docker logs "$CONTAINER" 2>&1 | tail -n 20)"

CSP_DOWNLOAD="content-security-policy: default-src 'none'; script-src 'self'"

conferir_download() { # host
  local host=$1 corpo cabecalhos
  corpo=$(pedir "$host" /)
  grep -q 'pagina.js' <<<"$corpo" || falha "$host: a página de download não veio em /"
  ! grep -q '<div id="root">' <<<"$corpo" || falha "$host: veio o ERP em vez da página de download"
  cabecalhos=$(pedir "$host" / -D - -o /dev/null)
  grep -qi "^$CSP_DOWNLOAD" <<<"$cabecalhos" || falha "$host: sem a CSP do download: $cabecalhos"
  grep -qi '^strict-transport-security' <<<"$cabecalhos" || falha "$host: sem os cabeçalhos de sempre (HSTS)"
  pedir "$host" /pdv/atual.json | jq -e '.versao == "0.0.1"' >/dev/null || falha "$host: /pdv/atual.json inesperado"
  cabecalhos=$(pedir "$host" /pdv/atual.json -D - -o /dev/null)
  grep -qi "^$CSP_DOWNLOAD" <<<"$cabecalhos" || falha "$host: /pdv/atual.json sem a CSP do download"
  cabecalhos=$(pedir "$host" /pdv/GenesisPDV-Setup-0.0.1.exe -D - -o "$T/baixado.exe")
  [ "$(sha256sum "$T/baixado.exe" | cut -d' ' -f1)" = "$sha" ] || falha "$host: instalador baixado diferente"
  grep -qi '^content-disposition: attachment; filename="GenesisPDV-Setup-0.0.1.exe"' <<<"$cabecalhos" ||
    falha "$host: instalador sem o attachment com o nome dele: $cabecalhos"
  pedir "$host" /pdv/GenesisPDV-Setup-0.0.1.exe.sha256 | grep -q "^$sha  GenesisPDV-Setup-0.0.1.exe$" ||
    falha "$host: .sha256 não servido"
  pedir "$host" /implantacao/estado.json | jq -e '.resultado == "ok"' >/dev/null ||
    falha "$host: /implantacao/estado.json não servido"
  [ "$(pedir "$host" /pdv/outro.txt -o /dev/null -w '%{http_code}')" = 404 ] ||
    falha "$host: nome fora do padrão em /pdv/ deveria ser 404"
  [ "$(pedir "$host" /vendas/consulta -o /dev/null -w '%{http_code}')" = 404 ] ||
    falha "$host: rota do ERP deveria ser 404 no download (sem o index do SPA)"
  confere "$host: a página, o atual.json, o instalador (attachment), o .sha256 e o estado.json, com a CSP do download"
}

conferir_erp() { # host
  local host=$1 corpo cabecalhos
  corpo=$(pedir "$host" /)
  grep -q '<div id="root">' <<<"$corpo" || falha "$host: deveria cair no ERP (o default_server)"
  cabecalhos=$(pedir "$host" / -D - -o /dev/null)
  ! grep -qi "^$CSP_DOWNLOAD" <<<"$cabecalhos" || falha "$host: o ERP veio com a CSP do download"
  corpo=$(pedir "$host" /pdv/atual.json)
  grep -q '<div id="root">' <<<"$corpo" || falha "$host: /pdv/atual.json deveria cair no index do ERP"
  confere "$host: no ERP (o index do SPA, sem a CSP do download)"
}

conferir_download download.exemplo.invalid
conferir_download downloadgenesis.exemplo.invalid
conferir_download downloadgenesis.grupoicebeer.com.br
conferir_download DownloadGenesis.Exemplo.Invalid
for host in downloadx.exemplo.invalid downloadgenesisx.exemplo.invalid genesis.exemplo.invalid erp.exemplo.invalid \
  meudownload.exemplo.invalid xdownloadgenesis.exemplo.invalid download genesis-download.exemplo.invalid; do
  conferir_erp "$host"
done
echo "Domínios do download: tudo certo."
