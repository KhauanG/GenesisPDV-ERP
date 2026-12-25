#!/usr/bin/env bash
# Decide o que o workflow "PDV release" (.github/workflows/pdv-release.yml) faz nesta execução (OP-B11, D282; README do
# PDV › decisão 128): qual versão, de qual commit, se publica o GitHub Release pdv-vX.Y.Z e se o job do Windows roda.
# Só bash, git, sed, sort -V e o gh (já no runner; a API REST pelo `gh api`, com o --jq embutido dele), sem ação de
# terceiros. O YAML só chama este script; os testes ficam no testar-versao-release-pdv.sh, ao lado.
#
# Entrada (variáveis de ambiente, como o Actions passa):
#   EVENTO             push ou workflow_dispatch (github.event_name)
#   GITHUB_REF         refs/heads/main, outro branch ou refs/tags/pdv-vX.Y.Z
#   GITHUB_SHA         o commit da execução
#   ANTES              github.event.before (push na main; zerado ou vazio no primeiro push)
#   VERSAO_INFORMADA   à mão: a versão X.Y.Z (vazia = a do apps/pdv/Directory.Build.props do commit)
#   COMMIT_INFORMADO   à mão: o commit a publicar, 40 hexadecimais (vazio = o GITHUB_SHA)
#   PUBLICAR           à mão: true para criar o release (e a tag)
#   SUBSTITUIR         à mão: true para refazer os arquivos de um release que já existe (o job do release confere)
#   GITHUB_REPOSITORY  dono/repositório, para listar os releases e as tags (gh api, com o GH_TOKEN)
#   VERSAO_RELEASE_MAIN a ref da main no clone (padrão origin/main; o checkout com fetch-depth 0 a traz)
# Saída no $GITHUB_OUTPUT (sem ele, na saída padrão): versao, commit (40 hex), publicar e executar (true/false; o job do
# Windows só roda com executar=true, o do release só com publicar=true) e motivo (uma linha); o resumo no
# $GITHUB_STEP_SUMMARY. Erro (saída 1, com ::error::): o que foi pedido e não pode ser feito; nada roda depois.
#
# Os três caminhos:
# - Tag pdv-vX.Y.Z (o push da tag ou a execução à mão "Use workflow from" a tag): como antes do OP-B11. A versão é a da
#   tag, sempre publica, no commit da tag, que tem de estar na main (o job do release confere a tag e o release).
# - Push na main que mexeu no Directory.Build.props (o gatilho novo): publica só se a <Version> do commit é diferente
#   da do `before` e maior (X.Y.Z, sort -V) que a do release pdv-v* publicado mais alto (sem rascunho nem pre-release,
#   como o vigia escolhe), e se nem a tag nem um release pdv-vX.Y.Z existem. `before` zerado, vazio ou fora do clone
#   conta como "mudou" (o resto das conferências decide). Versão igual: nada roda, sem chamar a API. Menor, igual à
#   publicada ou já existente: nada roda, com aviso no resumo, sem falhar (o push não pediu nada). Por depender do
#   `before`, cada push tem a execução dele (o grupo de concurrency do YAML é por commit: nenhuma fica cancelada na
#   fila), e a execução que falhou se refaz pelo Re-run (o mesmo before) ou à mão com o "commit" do merge.
# - À mão (workflow_dispatch): como antes, com o COMMIT_INFORMADO a mais (só um commit da main, com a <Version> igual à
#   informada; vazia, vale a dele). Publicar só rodando na main, só commit da main e só versão maior que a do release
#   mais alto, a não ser com "substituir" (refazer o mesmo commit da tag: a tag ou o release pdv-vX.Y.Z tem de existir,
#   e o job do release recusa outro commit).
# Na dúvida, não publica: falha do gh ao listar os releases ou as tags é erro (nunca publica às cegas).
#
# Os rascunhos de release não aparecem para o token só de leitura deste job; o job do release, com escrita, os encontra
# e para (o rascunho é conferido à mão: README do PDV › decisão 128).
set -euo pipefail

cd "$(git rev-parse --show-toplevel)" || exit 2

PROPS=apps/pdv/Directory.Build.props
PREFIXO=pdv-v
MAIN=${VERSAO_RELEASE_MAIN:-origin/main}
ZEROS=0000000000000000000000000000000000000000
SAIDA=${GITHUB_OUTPUT:-/dev/stdout}
RESUMO=${GITHUB_STEP_SUMMARY:-/dev/null}

EVENTO=${EVENTO:-${GITHUB_EVENT_NAME:-}}
REF=${GITHUB_REF:-}
SHA=${GITHUB_SHA:-}
ANTES=${ANTES:-}
VERSAO_INFORMADA=${VERSAO_INFORMADA:-}
COMMIT_INFORMADO=${COMMIT_INFORMADO:-}
PUBLICAR=${PUBLICAR:-false}
SUBSTITUIR=${SUBSTITUIR:-false}

versao=''
commit=''
publicar=false
executar=false
motivo=''
maior_publicada=''

resumo() {
  {
    echo "### Release do PDV: o que esta execução faz"
    echo
    echo "- Evento: \`$EVENTO\` em \`$REF\`"
    [ -z "$versao" ] || echo "- Versão: \`$versao\`"
    [ -z "$commit" ] || echo "- Commit: \`$commit\`"
    [ -z "$maior_publicada" ] || echo "- Release publicado mais alto: \`$PREFIXO$maior_publicada\`"
    echo "- Publica: **$publicar**; instalador do Windows: **$executar**"
    echo "- Motivo: $motivo"
  } >>"$RESUMO"
}

erro() {
  echo "::error::$*"
  motivo="erro: $*"
  publicar=false
  executar=false
  resumo
  exit 1
}

aviso() { echo "::warning::$*"; }

# Entrada digitada nas mensagens só com letras, dígitos, ponto e hífen (uma quebra de linha viraria comando do Actions).
limpo() { printf '%s' "${1//[^0-9A-Za-z.-]/?}"; }

valida_versao() {
  [[ $1 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || erro "versão inválida '$(limpo "$1")' ($2; o formato é X.Y.Z)"
}

# A <Version> do Directory.Build.props no commit (vazia se o arquivo ou a linha não existem lá).
versao_no_commit() {
  { git show "$1:$PROPS" 2>/dev/null || true; } | sed -n '/<Version>.*<\/Version>/{s:.*<Version>\(.*\)</Version>.*:\1:p;q;}'
}

# $1 > $2 em X.Y.Z (sort -V); $2 vazio = nenhum release, qualquer versão é maior.
maior_que() {
  [ -z "$2" ] && return 0
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
}

na_main() { git merge-base --is-ancestor "$1" "$MAIN" 2>/dev/null; }

# Lê da API os releases (tag, rascunho, pre-release) e as tags pdv-v*; falha do gh = erro. Preenche maior_publicada e
# as listas usadas por ja_existe.
releases=''
tags=''
ler_github() {
  : "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY vazio}"
  releases=$(gh api --paginate --jq '.[] | [.tag_name, (.draft | tostring), (.prerelease | tostring)] | @tsv' \
    "repos/$GITHUB_REPOSITORY/releases?per_page=100") ||
    erro "não consegui listar os releases do $GITHUB_REPOSITORY (gh api): sem a lista, nada é publicado"
  tags=$(gh api --paginate --jq '.[].ref' "repos/$GITHUB_REPOSITORY/git/matching-refs/tags/$PREFIXO") ||
    erro "não consegui listar as tags $PREFIXO* do $GITHUB_REPOSITORY (gh api): sem a lista, nada é publicado"
  local tag rascunho pre
  maior_publicada=$(
    while IFS=$'\t' read -r tag rascunho pre; do
      [ "$rascunho" = false ] && [ "$pre" = false ] || continue
      if [[ $tag =~ ^pdv-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then echo "${tag#"$PREFIXO"}"; fi
    done <<<"$releases" | sort -V | tail -n 1
  )
}

# A tag ou um release pdv-vX.Y.Z já existem (o release de qualquer jeito: publicado, pre-release ou rascunho visível).
ja_existe() {
  local alvo="$PREFIXO$1" linha
  while IFS= read -r linha; do
    [ "$linha" = "refs/tags/$alvo" ] && return 0
  done <<<"$tags"
  while IFS=$'\t' read -r linha _; do
    [ "$linha" = "$alvo" ] && return 0
  done <<<"$releases"
  return 1
}

escrever() {
  {
    echo "versao=$versao"
    echo "commit=$commit"
    echo "publicar=$publicar"
    echo "executar=$executar"
    echo "motivo=$motivo"
  } >>"$SAIDA"
  resumo
  echo "versao=$versao commit=$commit publicar=$publicar executar=$executar: $motivo"
}

[[ $SHA =~ ^[0-9a-f]{40}$ ]] || erro "GITHUB_SHA inválido '$SHA'"

# --- Tag pdv-vX.Y.Z: o caminho de antes do OP-B11, sem mudança -------------------------------------------------------
if [[ $REF == refs/tags/* ]]; then
  [ -z "$COMMIT_INFORMADO" ] || erro "\"commit\" só rodando na main (esta execução é da tag ${REF#refs/tags/})"
  tag=${REF#refs/tags/}
  [[ $tag == "$PREFIXO"* ]] || erro "tag fora do padrão $PREFIXO*: $tag"
  versao=${tag#"$PREFIXO"}
  valida_versao "$versao" "tag $tag"
  commit=$SHA
  props=$(versao_no_commit "$commit")
  [ "$versao" = "$props" ] ||
    aviso "versão $versao diferente da <Version> $props do $PROPS (a do release vale)"
  # Uma tag pdv-v* posta num commit de branch não vira release oficial.
  na_main "$commit" || erro "o commit $commit não está na main: o release oficial sai só de commit da main"
  publicar=true
  executar=true
  motivo="tag $tag: publica no commit dela (como antes do OP-B11)"
  escrever
  exit 0
fi

case "$EVENTO" in
  # --- Push na main com o Directory.Build.props mudado: o gatilho automático ----------------------------------------
  push)
    commit=$SHA
    if [ "$REF" != refs/heads/main ]; then
      motivo="push em $REF, fora da main: nada a publicar"
      escrever
      exit 0
    fi
    versao=$(versao_no_commit "$commit")
    valida_versao "$versao" "<Version> do $PROPS no commit $commit"
    if [ -n "$ANTES" ] && [ "$ANTES" != "$ZEROS" ] && git cat-file -e "$ANTES^{commit}" 2>/dev/null; then
      anterior=$(versao_no_commit "$ANTES")
      if [ "$anterior" = "$versao" ]; then
        motivo="a <Version> continua $versao no $PROPS (o push não mudou a versão): nada a publicar"
        escrever
        exit 0
      fi
      origem_mudanca="a <Version> foi de ${anterior:-(nenhuma)} para $versao"
    else
      origem_mudanca="sem o commit anterior no clone (before '${ANTES:-vazio}'): vale se a versão $versao ainda não tem release"
    fi
    na_main "$commit" || erro "o commit $commit do push não está na $MAIN"
    ler_github
    if ja_existe "$versao"; then
      motivo="$origem_mudanca, mas a tag ou o release $PREFIXO$versao já existe: nada a publicar"
      aviso "$motivo"
    elif ! maior_que "$versao" "$maior_publicada"; then
      motivo="$origem_mudanca, mas não é maior que a do release publicado mais alto ($PREFIXO$maior_publicada): nada a publicar (versão só sobe)"
      aviso "$motivo"
    else
      publicar=true
      executar=true
      motivo="$origem_mudanca: publica $PREFIXO$versao no commit do push"
    fi
    escrever
    exit 0
    ;;

  # --- À mão --------------------------------------------------------------------------------------------------------
  workflow_dispatch)
    if [ -n "$COMMIT_INFORMADO" ]; then
      [[ $COMMIT_INFORMADO =~ ^[0-9a-f]{40}$ ]] ||
        erro "commit '$(limpo "$COMMIT_INFORMADO")' fora do formato: os 40 caracteres hexadecimais minúsculos do commit (o SHA inteiro)"
      git cat-file -e "$COMMIT_INFORMADO^{commit}" 2>/dev/null ||
        erro "o commit $COMMIT_INFORMADO não existe no repositório"
      na_main "$COMMIT_INFORMADO" ||
        erro "o commit $COMMIT_INFORMADO não está na main: o release oficial sai só de commit da main"
      commit=$COMMIT_INFORMADO
    else
      commit=$SHA
    fi
    props=$(versao_no_commit "$commit")
    versao=${VERSAO_INFORMADA:-$props}
    valida_versao "$versao" "a informada ou a <Version> do $PROPS"
    if [ "$versao" != "$props" ]; then
      [ -z "$COMMIT_INFORMADO" ] ||
        erro "o commit $commit tem a <Version> ${props:-(nenhuma)} no $PROPS, e a versão informada é $versao: o release de um commit escolhido tem de ter a versão dele"
      aviso "versão $versao diferente da <Version> $props do $PROPS (a do release vale)"
    fi
    executar=true
    if [ "$PUBLICAR" = true ]; then
      [ "$REF" = refs/heads/main ] ||
        erro "publicar só rodando na main (esta execução é de $REF); sem publicar, os artefatos saem normalmente"
      na_main "$commit" || erro "o commit $commit não está na main: o release oficial sai só de commit da main"
      ler_github
      if ! maior_que "$versao" "$maior_publicada"; then
        [ "$SUBSTITUIR" = true ] ||
          erro "a versão $versao não é maior que a do release publicado mais alto ($PREFIXO$maior_publicada): suba a versão, ou marque \"substituir\" para refazer os arquivos do mesmo commit da tag"
        # "substituir" refaz um release que existe; sem a tag nem o release, o job do release não teria tag para
        # conferir o commit e criaria um release novo de versão menor (furando o "versão só sobe").
        ja_existe "$versao" ||
          erro "\"substituir\" marcado, mas nem a tag nem um release $PREFIXO$versao existem: não há o que refazer, e a versão $versao não é maior que a do release publicado mais alto ($PREFIXO$maior_publicada): suba a versão"
        aviso "\"substituir\" marcado: a versão $versao não é maior que a do release publicado mais alto ($PREFIXO$maior_publicada); o job do release só aceita o mesmo commit da tag"
      fi
      publicar=true
      motivo="à mão: publica $PREFIXO$versao no commit $commit"
    else
      motivo="à mão, sem publicar: só os artefatos de $versao do commit $commit"
    fi
    escrever
    exit 0
    ;;

  *) erro "evento '$EVENTO' sem caminho no release do PDV (push na main, tag $PREFIXO* ou à mão)" ;;
esac
