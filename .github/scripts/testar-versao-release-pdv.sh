#!/usr/bin/env bash
# Testes de unidade do versao-release-pdv.sh (OP-B11, D282; README do PDV › decisão 128), sem tocar no GitHub: o script
# roda num repositório git temporário (a main com a <Version> 0.13.0, 0.14.0, 0.14.1, uma mudança de outra linha do
# Directory.Build.props, 0.15.0, 0.14.9 e 0.14.10; um branch fora da main com 0.16.0 e outro com a versão malformada) e
# com um dublê do
# `gh` no PATH, que responde a lista de releases e de tags pdv-v* de arquivos JSON (aplicando o --jq pelo jq, como o gh)
# e registra as chamadas. Cobre o push na main (a versão que sobe publica no commit do push; a que não muda não roda nem
# chama a API; menor, igual ou já com tag, release, rascunho visível; o pre-release não conta como publicado; o before
# zerado, vazio ou fora do clone; fora da main; a versão malformada; o gh que falha; a ordem por versão, X.Y.Z, que
# difere da alfabética: 0.14.10 > 0.14.9), a execução à mão (sem "commit",
# como antes; com "commit" da main, com e sem a versão informada; o commit fora da main, malformado, inexistente ou com
# outra <Version>; a entrada com quebra de linha, que não vira comando do Actions; publicar fora da main; sem publicar;
# a versão que não sobe, com e sem "substituir", que exige a tag ou o release; a 0.14.10 depois da 0.14.9; o gh que
# falha),
# a tag pdv-v* (o gatilho antigo, sem chamar a API), o evento desconhecido e o GITHUB_SHA inválido. E o YAML do
# pdv-release.yml (python3 + PyYAML): os gatilhos, o grupo de concurrency por commit no push, a entrada "commit", o job
# que decide chamando o script, o job do
# Windows só com executar=true, com o checkout do commit decidido e o ambiente dos segredos só ao publicar, o job do
# release com o --target e a conferência da tag no commit decidido, as permissões e as Actions fixadas pelo SHA; o
# actionlint, se estiver instalado (senão, a ausência fica na saída).
#
#   bash .github/scripts/testar-versao-release-pdv.sh
# Precisa de bash, git, jq e python3 com PyYAML.
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
RAIZ=$(cd "$AQUI/../.." && pwd)
SCRIPT=$AQUI/versao-release-pdv.sh
YAML=$RAIZ/.github/workflows/pdv-release.yml
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-versao-release.XXXXXX")
trap 'rm -rf "$T"' EXIT
export REGISTRO=$T/registro DUBLE=$T/duble
BIN=$T/bin
mkdir -p "$BIN" "$DUBLE"

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  [[ -f $T/log ]] && sed 's/^/    | /' "$T/log" >&2
  [[ -f $T/saida ]] && sed 's/^/    saída| /' "$T/saida" >&2
  [[ -f $REGISTRO ]] && sed 's/^/    registro| /' "$REGISTRO" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
git_t() { git -c user.name=teste -c user.email=teste@exemplo.invalid -c init.defaultBranch=main "$@"; }

# --- Repositório falso ------------------------------------------------------------------------------------------------
R=$T/repo
mkdir -p "$R/apps/pdv"
git_t init -q "$R"
props() {
  printf '<Project>\n  <PropertyGroup>\n    <!-- %s -->\n    <Version>%s</Version>\n  </PropertyGroup>\n</Project>\n' \
    "${2:-versão única}" "$1" >"$R/apps/pdv/Directory.Build.props"
  git_t -C "$R" add -A
  git_t -C "$R" commit -qm "versão $1 ${2:-}"
  git -C "$R" rev-parse HEAD
}
C_013=$(props 0.13.0)
C_014=$(props 0.14.0)
C_0141=$(props 0.14.1)
C_OUTRA=$(props 0.14.1 'outra linha mudou')
C_015=$(props 0.15.0)
# Versões em que a ordem alfabética e a por versão divergem ("0.14.10" < "0.14.9" como texto): pegam um sort sem -V.
C_0149=$(props 0.14.9)
C_01410=$(props 0.14.10)
git_t -C "$R" checkout -qb outro
C_FORA=$(props 0.16.0)
git_t -C "$R" checkout -qb ruim main
C_RUIM=$(props 1.0)
git_t -C "$R" checkout -q main
git -C "$R" update-ref refs/remotes/origin/main "$C_01410"
: "$C_013"
NAO_EXISTE=1234567890abcdef1234567890abcdef12345678
ZEROS=0000000000000000000000000000000000000000

# --- Dublê do gh --------------------------------------------------------------------------------------------------------
# gh api [--paginate] --jq <expr> <url>: os releases de $DUBLE/releases.json e as tags de $DUBLE/tags.json, com a
# expressão aplicada pelo jq -r (o --jq do gh devolve as strings cruas). $DUBLE/falhar-releases e $DUBLE/falhar-tags:
# a chamada falha como a API fora do ar.
cat >"$BIN/gh" <<'EOF'
#!/usr/bin/env bash
echo "gh $*" >>"$REGISTRO"
[[ $1 == api ]] || { echo "dublê: só gh api" >&2; exit 2; }
shift
expr='.' url=''
while (($#)); do
  case "$1" in
    --paginate) shift ;;
    --jq) expr=$2; shift 2 ;;
    *) url=$1; shift ;;
  esac
done
case "$url" in
  repos/dono-teste/repo-teste/releases?per_page=100)
    [[ -e $DUBLE/falhar-releases ]] && { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    jq -r "$expr" "$DUBLE/releases.json" ;;
  repos/dono-teste/repo-teste/git/matching-refs/tags/pdv-v)
    [[ -e $DUBLE/falhar-tags ]] && { echo 'gh: Server Error (HTTP 500)' >&2; exit 1; }
    jq -r "$expr" "$DUBLE/tags.json" ;;
  *) echo "dublê do gh: chamada inesperada: $url" >&2; exit 3 ;;
esac
EOF
chmod +x "$BIN/gh"

# Estado do GitHub: releases "tag:publicado|pre|rascunho" e as tags que existem (sem release também).
github() {
  local releases=() tags=() r
  rm -f "$DUBLE"/*
  for r in $1; do
    case ${r#*:} in
      publicado) releases+=("{\"tag_name\": \"${r%%:*}\", \"draft\": false, \"prerelease\": false}") ;;
      pre) releases+=("{\"tag_name\": \"${r%%:*}\", \"draft\": false, \"prerelease\": true}") ;;
      rascunho) releases+=("{\"tag_name\": \"${r%%:*}\", \"draft\": true, \"prerelease\": false}") ;;
    esac
  done
  for r in ${2:-}; do tags+=("{\"ref\": \"refs/tags/$r\", \"object\": {\"type\": \"commit\"}}"); done
  local IFS=,
  echo "[${releases[*]}]" >"$DUBLE/releases.json"
  echo "[${tags[*]}]" >"$DUBLE/tags.json"
}
padrao() { github 'pdv-v0.13.0:publicado pdv-v0.14.0:publicado' 'pdv-v0.13.0 pdv-v0.14.0'; }

# rodar VAR=valor...: o script dentro do repositório falso, só com as variáveis dadas (e as do Actions de teste).
rodar() {
  : >"$REGISTRO"
  rm -f "$T/saida" "$T/resumo"
  STATUS=0
  (cd "$R" && env -i PATH="$BIN:$PATH" HOME="$T" REGISTRO="$REGISTRO" DUBLE="$DUBLE" GITHUB_REPOSITORY=dono-teste/repo-teste GITHUB_OUTPUT="$T/saida" \
    GITHUB_STEP_SUMMARY="$T/resumo" "$@" bash "$SCRIPT") >"$T/log" 2>&1 || STATUS=$?
}
saida() { [[ -f $T/saida ]] && sed -n "s/^$1=//p" "$T/saida" || true; }
espera() {
  local chave=$1 valor=$2
  [[ $(saida "$chave") == "$valor" ]] || falha "$CASO: $chave='$(saida "$chave")', esperado '$valor'"
}
espera_ok() { ((STATUS == 0)) || falha "$CASO: saiu com $STATUS"; }
espera_erro() {
  ((STATUS == 1)) || falha "$CASO: saiu com $STATUS, esperado 1"
  grep -q '::error::' "$T/log" || falha "$CASO: sem ::error::"
  [[ $(saida publicar) != true ]] || falha "$CASO: erro com publicar=true"
  grep -qF -- "$1" "$T/log" || falha "$CASO: a mensagem não diz '$1'"
}
sem_gh() { [[ ! -s $REGISTRO ]] || falha "$CASO: chamou o gh sem precisar"; }
com_gh() { grep -q 'releases?per_page=100' "$REGISTRO" || falha "$CASO: não leu os releases"; }
avisou() { grep -qF -- "::warning::" "$T/log" && grep -qF -- "$1" "$T/log" || falha "$CASO: sem o aviso '$1'"; }
publica() {
  espera_ok
  espera publicar true
  espera executar true
  espera commit "$1"
  espera versao "$2"
  [[ $(wc -l <"$T/saida") -eq 5 ]] || falha "$CASO: a saída não tem as 5 linhas (motivo em mais de uma?)"
  grep -q 'Publica: \*\*true\*\*' "$T/resumo" || falha "$CASO: o resumo não diz que publica"
}
nao_roda() {
  espera_ok
  espera publicar false
  espera executar false
  grep -q 'Publica: \*\*false\*\*' "$T/resumo" || falha "$CASO: o resumo não diz que não publica"
}
PUSH=(EVENTO=push GITHUB_REF=refs/heads/main)
MAO=(EVENTO=workflow_dispatch GITHUB_REF=refs/heads/main)

# --- Push na main -------------------------------------------------------------------------------------------------------
padrao
CASO='push que sobe a versão'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
publica "$C_0141" 0.14.1
com_gh
grep -q 'foi de 0.14.0 para 0.14.1' "$T/saida" || falha "$CASO: o motivo não diz a mudança"
confere "$CASO publica no commit do push"

CASO='push que muda outra linha do Directory.Build.props'
rodar "${PUSH[@]}" GITHUB_SHA="$C_OUTRA" ANTES="$C_0141"
nao_roda
sem_gh
grep -q 'continua 0.14.1' "$T/saida" || falha "$CASO: o motivo não diz que a versão não mudou"
confere "$CASO não roda nada nem chama a API"

github 'pdv-v0.14.0:publicado pdv-v0.15.0:publicado' 'pdv-v0.14.0 pdv-v0.15.0'
CASO='push com versão menor que a do release mais alto'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
nao_roda
avisou 'não é maior que a do release publicado mais alto (pdv-v0.15.0)'
confere "$CASO não publica (aviso, sem falhar)"

github 'pdv-v0.14.0:publicado pdv-v0.14.1:publicado' 'pdv-v0.14.0 pdv-v0.14.1'
CASO='push com versão igual à do release mais alto'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
nao_roda
avisou 'pdv-v0.14.1 já existe'
confere "$CASO não publica"

github 'pdv-v0.14.0:publicado' 'pdv-v0.14.0 pdv-v0.14.1'
CASO='push com a tag já criada (sem release)'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
nao_roda
avisou 'pdv-v0.14.1 já existe'
confere "$CASO não publica"

github 'pdv-v0.14.0:publicado pdv-v0.14.1:rascunho' 'pdv-v0.14.0'
CASO='push com um rascunho do release (sem tag)'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
nao_roda
avisou 'pdv-v0.14.1 já existe'
confere "$CASO não publica"

github 'pdv-v0.14.0:publicado pdv-v0.16.0:pre' 'pdv-v0.14.0 pdv-v0.16.0'
CASO='push com um pre-release mais alto'
rodar "${PUSH[@]}" GITHUB_SHA="$C_015" ANTES="$C_OUTRA"
publica "$C_015" 0.15.0
confere "$CASO publica (o pre-release não conta como publicado, como no vigia)"

padrao
CASO='push com before zerado'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$ZEROS"
publica "$C_0141" 0.14.1
grep -q 'sem o commit anterior' "$T/saida" || falha "$CASO: o motivo não diz o before"
CASO='push com before vazio'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141"
publica "$C_0141" 0.14.1
CASO='push com before fora do clone'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$NAO_EXISTE"
publica "$C_0141" 0.14.1
github 'pdv-v0.14.0:publicado pdv-v0.14.1:publicado' 'pdv-v0.14.0 pdv-v0.14.1'
CASO='push com before zerado e a versão já publicada'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$ZEROS"
nao_roda
avisou 'já existe'
confere "push com before zerado, vazio ou fora do clone: vale se a versão ainda não tem release"

padrao
CASO='push fora da main'
rodar EVENTO=push GITHUB_REF=refs/heads/outro GITHUB_SHA="$C_FORA" ANTES="$C_015"
nao_roda
sem_gh
confere "$CASO não roda"

CASO='push com a <Version> malformada'
rodar "${PUSH[@]}" GITHUB_SHA="$C_RUIM" ANTES="$C_015"
espera_erro "versão inválida '1.0'"
confere "$CASO é erro"

CASO='push com o gh falhando nos releases'
touch "$DUBLE/falhar-releases"
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
espera_erro 'não consegui listar os releases'
padrao
touch "$DUBLE/falhar-tags"
CASO='push com o gh falhando nas tags'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
espera_erro 'não consegui listar as tags'
confere "push com o gh que falha ao listar: erro (nunca publica às cegas)"

github 'pdv-v0.14.0:publicado pdv-v0.14.9:publicado' 'pdv-v0.14.0 pdv-v0.14.9'
CASO='push da 0.14.10 com a 0.14.9 publicada'
rodar "${PUSH[@]}" GITHUB_SHA="$C_01410" ANTES="$C_0149"
publica "$C_01410" 0.14.10
grep -q 'Release publicado mais alto: `pdv-v0.14.9`' "$T/resumo" || falha "$CASO: o resumo não diz a pdv-v0.14.9"
github 'pdv-v0.14.9:publicado pdv-v0.14.10:publicado pdv-v0.14.0:publicado' 'pdv-v0.14.0 pdv-v0.14.9 pdv-v0.14.10'
CASO='push da 0.14.1 com a 0.14.9 e a 0.14.10 publicadas'
rodar "${PUSH[@]}" GITHUB_SHA="$C_0141" ANTES="$C_014"
nao_roda
avisou 'não é maior que a do release publicado mais alto (pdv-v0.14.10)'
grep -q 'Release publicado mais alto: `pdv-v0.14.10`' "$T/resumo" || falha "$CASO: o resumo não diz a pdv-v0.14.10"
confere "push: a ordem é por versão X.Y.Z (sort -V), não alfabética (0.14.10 > 0.14.9)"

# --- À mão ------------------------------------------------------------------------------------------------------------
padrao
CASO='à mão sem commit, publicando'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true
publica "$C_015" 0.15.0
confere "$CASO: o commit da execução, como antes"

CASO='à mão com commit da main e a versão igual'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0141" VERSAO_INFORMADA=0.14.1
publica "$C_0141" 0.14.1
CASO='à mão com commit da main e a versão vazia'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0141"
publica "$C_0141" 0.14.1
confere "à mão com commit anterior da main: publica nesse commit, com a versão dele"

CASO='à mão com commit fora da main'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_FORA"
espera_erro "não está na main"
CASO='à mão com commit fora da main, sem publicar'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" COMMIT_INFORMADO="$C_FORA"
espera_erro "não está na main"
confere "à mão com commit fora da main: erro"

CASO='à mão com commit de outra <Version>'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0141" VERSAO_INFORMADA=0.14.2
espera_erro 'tem a <Version> 0.14.1'
confere "$CASO: erro"

for ruim in "${C_0141:0:12}" "${C_0141^^}" "$C_0141 " "x$C_0141" "$NAO_EXISTE"; do
  CASO="à mão com commit malformado ou inexistente '$ruim'"
  rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$ruim"
  if [[ $ruim == "$NAO_EXISTE" ]]; then espera_erro 'não existe no repositório'; else espera_erro 'fora do formato'; fi
done
confere "à mão com commit malformado (curto, maiúsculo, com espaço, com lixo) ou inexistente: erro"

CASO='à mão com quebra de linha no commit'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO=$'abc\n::warning::injetado'
espera_erro 'fora do formato'
grep -q '^::warning::injetado' "$T/log" && falha "$CASO: a entrada virou comando do Actions"
CASO='à mão com quebra de linha na versão'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true VERSAO_INFORMADA=$'1.2.3\n::warning::injetado'
espera_erro 'versão inválida'
grep -q '^::warning::injetado' "$T/log" && falha "$CASO: a entrada virou comando do Actions"
confere "à mão: a entrada com quebra de linha não vira comando do Actions na mensagem"

CASO='à mão fora da main, publicando'
rodar EVENTO=workflow_dispatch GITHUB_REF=refs/heads/outro GITHUB_SHA="$C_FORA" PUBLICAR=true
espera_erro 'publicar só rodando na main'
CASO='à mão fora da main, sem publicar'
rodar EVENTO=workflow_dispatch GITHUB_REF=refs/heads/outro GITHUB_SHA="$C_FORA" PUBLICAR=false
espera_ok
espera publicar false
espera executar true
espera commit "$C_FORA"
espera versao 0.16.0
sem_gh
confere "à mão fora da main: publicar é erro; sem publicar, só os artefatos (como antes)"

CASO='à mão com a versão que não sobe'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_014"
espera_erro 'não é maior que a do release publicado mais alto (pdv-v0.14.0)'
CASO='à mão com a versão que não sobe e "substituir"'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_014" SUBSTITUIR=true
publica "$C_014" 0.14.0
avisou '"substituir" marcado'
github 'pdv-v0.14.0:publicado pdv-v0.15.0:publicado' 'pdv-v0.14.0 pdv-v0.15.0'
CASO='à mão com "substituir" numa versão menor sem tag nem release'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0141" SUBSTITUIR=true
espera_erro 'nem a tag nem um release pdv-v0.14.1 existem'
github 'pdv-v0.14.0:publicado pdv-v0.15.0:publicado' 'pdv-v0.14.0 pdv-v0.14.1 pdv-v0.15.0'
CASO='à mão com "substituir" numa versão menor só com a tag'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0141" SUBSTITUIR=true
publica "$C_0141" 0.14.1
github 'pdv-v0.14.0:publicado pdv-v0.15.0:publicado pdv-v0.14.1:pre' 'pdv-v0.14.0 pdv-v0.15.0'
CASO='à mão com "substituir" numa versão menor só com o release (pre-release)'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0141" SUBSTITUIR=true
publica "$C_0141" 0.14.1
padrao
confere "à mão a versão só sobe, a não ser com \"substituir\" numa versão com tag ou release (o job do release confere o commit da tag)"

github 'pdv-v0.14.0:publicado pdv-v0.14.9:publicado' 'pdv-v0.14.0 pdv-v0.14.9'
CASO='à mão com a 0.14.10 e a 0.14.9 publicada'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_01410"
publica "$C_01410" 0.14.10
CASO='à mão com a 0.14.9 e a 0.14.10 publicada'
github 'pdv-v0.14.0:publicado pdv-v0.14.10:publicado' 'pdv-v0.14.0 pdv-v0.14.10'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true COMMIT_INFORMADO="$C_0149"
espera_erro 'não é maior que a do release publicado mais alto (pdv-v0.14.10)'
padrao
confere "à mão: a ordem é por versão X.Y.Z (sort -V), não alfabética"

CASO='à mão com a versão informada diferente, sem commit'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true VERSAO_INFORMADA=0.15.1
publica "$C_015" 0.15.1
avisou 'diferente da <Version> 0.15.0'
CASO='à mão com a versão informada malformada'
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true VERSAO_INFORMADA=1.2
espera_erro "versão inválida '1.2'"
confere "à mão sem commit, com a versão informada: aviso como antes; malformada é erro"

CASO='à mão publicando com o gh falhando'
touch "$DUBLE/falhar-releases"
rodar "${MAO[@]}" GITHUB_SHA="$C_015" PUBLICAR=true
espera_erro 'não consegui listar os releases'
padrao
confere "$CASO: erro"

# --- Tag pdv-v* (o gatilho antigo) --------------------------------------------------------------------------------------
CASO='push da tag'
rodar EVENTO=push GITHUB_REF=refs/tags/pdv-v0.14.1 GITHUB_SHA="$C_0141"
publica "$C_0141" 0.14.1
sem_gh
CASO='push da tag com a versão diferente da <Version>'
rodar EVENTO=push GITHUB_REF=refs/tags/pdv-v0.14.2 GITHUB_SHA="$C_0141"
publica "$C_0141" 0.14.2
avisou 'diferente da <Version> 0.14.1'
CASO='execução à mão da tag (substituir)'
rodar EVENTO=workflow_dispatch GITHUB_REF=refs/tags/pdv-v0.14.1 GITHUB_SHA="$C_0141" PUBLICAR=false SUBSTITUIR=true
publica "$C_0141" 0.14.1
CASO='tag num commit fora da main'
rodar EVENTO=push GITHUB_REF=refs/tags/pdv-v0.16.0 GITHUB_SHA="$C_FORA"
espera_erro 'não está na main'
CASO='tag malformada'
rodar EVENTO=push GITHUB_REF=refs/tags/pdv-v1.2 GITHUB_SHA="$C_0141"
espera_erro "versão inválida '1.2'"
CASO='tag com commit informado'
rodar EVENTO=workflow_dispatch GITHUB_REF=refs/tags/pdv-v0.14.1 GITHUB_SHA="$C_0141" COMMIT_INFORMADO="$C_0141"
espera_erro 'só rodando na main'
confere "a tag pdv-v* continua igual: publica no commit dela, que tem de estar na main, sem a conferência nova"

CASO='evento desconhecido'
rodar EVENTO=schedule GITHUB_REF=refs/heads/main GITHUB_SHA="$C_015"
espera_erro 'sem caminho'
CASO='GITHUB_SHA inválido'
rodar "${PUSH[@]}" GITHUB_SHA=abc ANTES="$C_014"
espera_erro 'GITHUB_SHA inválido'
confere "evento desconhecido e GITHUB_SHA inválido: erro"

# --- O YAML do workflow ---------------------------------------------------------------------------------------------
python3 - "$YAML" <<'EOF' || falha 'o pdv-release.yml não passou na conferência acima'
import re, sys, yaml

d = yaml.safe_load(open(sys.argv[1], encoding="utf-8"))
on = d.get("on", d.get(True))  # o PyYAML lê a chave "on" como booleano
erros = []
def exige(cond, msg):
    if not cond:
        erros.append(msg)

push = on["push"]
exige(push.get("branches") == ["main"], "push: branches [main]")
exige(push.get("tags") == ["pdv-v*"], "push: tags ['pdv-v*'] (o gatilho antigo)")
exige(push.get("paths") == ["apps/pdv/Directory.Build.props"], "push: paths só o Directory.Build.props")
entradas = on["workflow_dispatch"]["inputs"]
exige(set(entradas) == {"versao", "commit", "publicar", "substituir"}, "entradas versao, commit, publicar, substituir")
exige(entradas["commit"].get("required") is False and entradas["commit"].get("default") == "", "commit opcional, vazio")
exige(d["permissions"] == {"contents": "read"}, "permissões do workflow: só contents: read")
# Um grupo por commit no push: num grupo só, o GitHub cancela as pendentes mais antigas, e o push cancelado que subiu a
# versão nunca mais publicaria (o seguinte compara com o before e vê a versão igual).
conc = d.get("concurrency", {})
grupo = str(conc.get("group", ""))
exige(conc.get("cancel-in-progress") is False, "concurrency sem cancelar a que roda")
exige("github.event_name == 'push'" in grupo and "github.sha" in grupo and "github.ref" in grupo,
      "concurrency: um grupo por commit (github.sha) no push, por ref à mão")

jobs = d["jobs"]
versao = jobs["versao"]
exige(set(versao["outputs"]) == {"versao", "commit", "publicar", "executar"}, "saídas do job versao")
passos = [p for p in versao["steps"] if p.get("run")]
exige(len(passos) == 1 and passos[0]["run"].strip() == ".github/scripts/versao-release-pdv.sh", "o job versao só chama o script")
exige("permissions" not in versao, "o job versao sem permissão a mais")
checkout = versao["steps"][0]
exige(checkout["with"].get("fetch-depth") == 0, "o job versao com o histórico inteiro")

win = jobs["windows"]
exige(win.get("if") == "needs.versao.outputs.executar == 'true'", "o job do Windows só com executar=true")
amb = win.get("environment", "")
exige("needs.versao.outputs.publicar == 'true'" in amb and "release-pdv" in amb, "o ambiente release-pdv só ao publicar")
co = [p for p in win["steps"] if str(p.get("uses", "")).startswith("actions/checkout@")]
exige(len(co) == 1 and co[0].get("with", {}).get("ref") == "${{ needs.versao.outputs.commit }}", "o checkout do Windows no commit decidido")

rel = jobs["release"]
exige(rel.get("if") == "needs.versao.outputs.publicar == 'true'", "o job do release só com publicar=true")
exige(rel.get("permissions") == {"contents": "write", "actions": "read"}, "permissões do job do release")
cria = [p for p in rel["steps"] if "gh release create" in p.get("run", "")]
exige(len(cria) == 1, "um passo cria o release")
if cria:
    run = cria[0]["run"]
    exige(cria[0]["env"].get("COMMIT") == "${{ needs.versao.outputs.commit }}", "o passo do release recebe o commit decidido")
    exige('--target "$COMMIT"' in run, "o release criado no commit decidido (--target)")
    exige('[ "$commit_tag" != "$COMMIT" ]' in run, "a tag que já existe comparada com o commit decidido")
    exige("GITHUB_SHA" not in run, "o passo do release não usa o GITHUB_SHA")
    exige("isDraft" in run, "o rascunho para o job do release")

for nome, job in jobs.items():
    for p in job["steps"]:
        uses = p.get("uses")
        if uses:
            exige(re.fullmatch(r"[\w.-]+/[\w./-]+@[0-9a-f]{40}", uses) is not None, f"{nome}: Action fixada pelo SHA ({uses})")

for e in erros:
    print("pdv-release.yml:", e)
sys.exit(1 if erros else 0)
EOF
confere "o pdv-release.yml: gatilhos, entrada commit, jobs com o commit decidido, ambiente só ao publicar, permissões e SHAs"

if command -v actionlint >/dev/null; then
  actionlint "$YAML" || falha 'actionlint recusou o pdv-release.yml'
  confere 'actionlint sem apontamentos no pdv-release.yml'
else
  echo "actionlint ausente nesta máquina: conferência pulada (o YAML foi conferido pelo PyYAML acima)"
fi

echo 'testar-versao-release-pdv: tudo certo'
