#!/usr/bin/env bash
# Testes de unidade do `implantar.sh pdv minima` (F3-B52c; D239; README de infra/producao › Versão mínima do PDV), sem
# Docker: um `docker` dublê no PATH responde ao psql do genesis-postgres (a trava do banco vazio do `tarefa`) e guarda
# a chamada da tarefa `pdv-versao` da API (o `compose run genesis-tarefa`). Cobre: a mínima só da versão publicada na
# página de download (o arquivo, o tamanho e o sha256 conferidos; o endereço pelo DOWNLOAD_DOMINIO do .env), a recusa
# de outra versão, da página sem instalador ou com o instalador trocado, da versão fora do formato e das opções
# misturadas, sempre sem chamar a tarefa; o --forcar e o --desfazer passados adiante; o `minima` sem argumentos (o
# estado); e a saída da tarefa (a recusa dela com terminal abaixo) devolvida com o código de erro.
#
#   bash infra/producao/teste/testar-implantar-pdv-minima.sh
# Precisa de bash e coreutils.
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
IMPLANTAR=$AQUI/../implantar.sh
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-pdv-minima.XXXXXX")
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/pasta" "$T/docker"
export GENESIS_PASTA=$T/pasta
export DUBLE=$T/docker
PASTA=$T/pasta

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# --- Dublê do docker ----------------------------------------------------------------------------------------------
# $DUBLE/chamadas: os argumentos de cada chamada; $DUBLE/tarefa: só os da tarefa (o que vem depois de genesis-tarefa);
# $DUBLE/tarefa-falha: a tarefa sai com 1 e a mensagem da recusa da API.
cat >"$T/bin/docker" <<'DUBLE'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$DUBLE/chamadas"
case "$1" in
  exec)
    # psql do genesis-postgres: o genesis_control existe.
    cat >/dev/null
    echo 1
    ;;
  compose)
    args=" $* "
    case "$args" in
      *' genesis-tarefa '*)
        printf '%s\n' "${args#* genesis-tarefa }" >>"$DUBLE/tarefa"
        if [ -e "$DUBLE/tarefa-falha" ]; then
          echo 'Erro: 2 terminal(is) ativo(s) abaixo do PDV 0.15.0 em alguma empresa: ...; nada mudou' >&2
          exit 1
        fi
        echo 'PDV marcado como versão mínima: 0.15.0'
        ;;
    esac
    ;;
  *) ;;
esac
DUBLE
chmod +x "$T/bin/docker"
export PATH="$T/bin:$PATH"

# --- A VPS de mentira: uma versão implantada, o .env e a página de download com o 0.15.0 ----------------------------
mkdir -p "$PASTA/versoes" "$PASTA/releases/v1" "$PASTA/download/pdv"
echo v1 >"$PASTA/versoes/atual"
echo 'services: {}' >"$PASTA/releases/v1/docker-compose.yml"
printf 'GENESIS_VERSAO=v1\nDOWNLOAD_DOMINIO=download.exemplo.invalid\n' >"$PASTA/.env"

publicar() {
  local versao=$1 exe="GenesisPDV-Setup-$1.exe" sha tamanho
  rm -f "$PASTA/download/pdv/"*
  printf 'instalador de mentira %s\n' "$versao" >"$PASTA/download/pdv/$exe"
  sha=$(sha256sum "$PASTA/download/pdv/$exe" | cut -d' ' -f1)
  tamanho=$(stat -c %s "$PASTA/download/pdv/$exe")
  printf '%s  %s\n' "$sha" "$exe" >"$PASTA/download/pdv/$exe.sha256"
  # O formato que o pdv_publicar grava (um campo por linha).
  printf '{\n  "versao": "%s",\n  "arquivo": "%s",\n  "tamanho_bytes": %s,\n  "sha256": "%s",\n  "publicado_em": "%s"\n}\n' \
    "$versao" "$exe" "$tamanho" "$sha" '2026-12-27T10:00:00Z' >"$PASTA/download/pdv/atual.json"
  echo "$sha $tamanho"
}

limpar() { rm -f "$DUBLE/chamadas" "$DUBLE/tarefa" "$DUBLE/tarefa-falha"; }
implantar() { bash "$IMPLANTAR" "$@"; }

# Recusa sem chamar a tarefa: $1 = descrição, $2 = trecho esperado na mensagem, o resto = argumentos do `pdv minima`.
recusa() {
  local desc=$1 trecho=$2 saida
  shift 2
  limpar
  saida=$(implantar pdv minima "$@" 2>&1) && falha "$desc: deveria recusar"
  grep -qF -- "$trecho" <<<"$saida" || falha "$desc: sem '$trecho' na mensagem: $saida"
  [ ! -e "$DUBLE/tarefa" ] || falha "$desc: chamou a tarefa ($(cat "$DUBLE/tarefa"))"
}

read -r SHA TAMANHO < <(publicar 0.15.0)

# --- A marca da versão publicada --------------------------------------------------------------------------------------
limpar
saida=$(implantar pdv minima 0.15.0 2>&1) || falha "a versão publicada deveria passar: $saida"
esperado="node dist/cli/pdv-versao.js minima --versao 0.15.0 --url https://download.exemplo.invalid/pdv/GenesisPDV-Setup-0.15.0.exe --sha256 $SHA --tamanho $TAMANHO --publicada-em 2026-12-27T10:00:00Z"
[ "$(sed 's/ *$//' "$DUBLE/tarefa")" = "$esperado" ] || falha "tarefa chamada com: $(cat "$DUBLE/tarefa") (esperado: $esperado)"
grep -qF 'genesis_control presente' <<<"$saida" || falha "o tarefa deveria passar pela trava do banco vazio: $saida"
grep -qF 'PDV marcado como versão mínima: 0.15.0' <<<"$saida" || falha "sem a saída da tarefa: $saida"
confere "marca a versão publicada: o endereço pelo DOWNLOAD_DOMINIO, o tamanho e o sha256 do instalador da página"

limpar
implantar pdv minima 0.15.0 --forcar >/dev/null 2>&1 || falha "--forcar deveria passar"
grep -q -- ' --forcar *$' "$DUBLE/tarefa" || falha "--forcar não chegou à tarefa: $(cat "$DUBLE/tarefa")"
limpar
implantar pdv minima --forcar 0.15.0 >/dev/null 2>&1 || falha "--forcar antes da versão deveria passar"
grep -q -- ' --forcar *$' "$DUBLE/tarefa" || falha "--forcar antes da versão não chegou à tarefa"
confere "o --forcar vai adiante (antes ou depois da versão)"

# A recusa da tarefa (terminal ativo abaixo) volta com erro e com a mensagem dela.
limpar
touch "$DUBLE/tarefa-falha"
saida=$(implantar pdv minima 0.15.0 2>&1) && falha "a recusa da tarefa deveria sair com erro"
grep -qF '2 terminal(is) ativo(s) abaixo do PDV 0.15.0' <<<"$saida" || falha "sem a mensagem da tarefa: $saida"
confere "a recusa da tarefa (terminal abaixo, sem --forcar) sai com erro e a mensagem dela"

# --- Recusas sem chamar a tarefa --------------------------------------------------------------------------------------
recusa "outra versão que a publicada" 'o PDV publicado na página de download é o 0.15.0, não o 0.14.1' 0.14.1
recusa "versão fora do formato" "versão inválida: '0.15'" 0.15
recusa "versão com sufixo" "versão inválida: '0.15.0-beta'" 0.15.0-beta
recusa "duas versões" 'uma versão só' 0.15.0 0.15.1
recusa "opção desconhecida" "opção desconhecida: '--agora'" 0.15.0 --agora
recusa "--desfazer com --forcar" 'o --desfazer não leva --forcar' 0.15.0 --desfazer --forcar
recusa "--forcar sem versão" 'falta a versão' --forcar
confere "recusa outra versão, a fora do formato e as opções misturadas, sem chamar a tarefa"

# O instalador trocado depois da publicação (o sha256 não confere com o .sha256): a página não está conferida.
printf 'trocado\n' >>"$PASTA/download/pdv/GenesisPDV-Setup-0.15.0.exe"
recusa "instalador trocado" 'não tem um instalador do PDV publicado e conferido' 0.15.0
read -r SHA TAMANHO < <(publicar 0.15.0)
# O atual.json com o tamanho errado.
sed -i 's/"tamanho_bytes": [0-9]*/"tamanho_bytes": 1/' "$PASTA/download/pdv/atual.json"
recusa "tamanho divergente" 'não confere com o do atual.json' 0.15.0
read -r SHA TAMANHO < <(publicar 0.15.0)
# Sem o DOWNLOAD_DOMINIO no .env.
cp "$PASTA/.env" "$T/env"
grep -v '^DOWNLOAD_DOMINIO=' "$T/env" >"$PASTA/.env"
recusa "sem DOWNLOAD_DOMINIO" 'falta o DOWNLOAD_DOMINIO' 0.15.0
cp "$T/env" "$PASTA/.env"
# Nada publicado.
rm -f "$PASTA/download/pdv/"*
recusa "página sem instalador" 'não tem um instalador do PDV publicado e conferido' 0.15.0
read -r SHA TAMANHO < <(publicar 0.15.0)
confere "recusa a página sem instalador, o instalador trocado, o tamanho divergente e a falta do DOWNLOAD_DOMINIO"

# --- Desfazer e estado --------------------------------------------------------------------------------------------------
limpar
# O --desfazer não precisa da versão publicada (a volta para uma versão anterior pode já ter trocado a página).
publicar 0.14.1 >/dev/null
implantar pdv minima 0.15.0 --desfazer >/dev/null 2>&1 || falha "--desfazer deveria passar"
[ "$(sed 's/ *$//' "$DUBLE/tarefa")" = 'node dist/cli/pdv-versao.js desfazer --versao 0.15.0' ] ||
  falha "--desfazer chamou: $(cat "$DUBLE/tarefa")"
limpar
implantar pdv minima >/dev/null 2>&1 || falha "o estado deveria passar"
[ "$(sed 's/ *$//' "$DUBLE/tarefa")" = 'node dist/cli/pdv-versao.js estado' ] || falha "o estado chamou: $(cat "$DUBLE/tarefa")"
confere "o --desfazer (sem conferir a página) e o estado vão para a tarefa"

# A ajuda do script lista o comando novo.
saida=$(implantar 2>&1) || true
grep -qF 'implantar.sh pdv minima' <<<"$saida" || falha "a ajuda não lista o pdv minima: $saida"
grep -qF 'Cloud SQL para a VPS)' <<<"$saida" || falha "a ajuda perdeu o fim: $saida"
confere "a ajuda do implantar.sh lista o pdv minima inteira"

echo
echo "implantar.sh pdv minima: todos os testes passaram."
