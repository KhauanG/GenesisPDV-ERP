#!/usr/bin/env bash
# Roda a verificação da homologação no servidor da Oracle (D106 = A, opcional pela D267; F3-B66; README desta pasta):
# busca o branch numa pasta própria, roda os checks da API e do ERP (os jobs Linux do verificar-local.sh, menos os do
# PDV, que pedem o .NET), as cargas do F3-B66 no limite da produção (carga-no-limite.sh) e o teste de dois caixas do
# F3-B70 quando o branch o tiver, e imprime **só a tabela** de resultado para o dono colar no chat: nada de log, IP,
# versão do servidor ou segredo (os logs ficam em <pasta>/.verificacao-local/homologacao, no servidor; os dos jobs, em
# <pasta>/.verificacao-local).
#
# Uso: bash rodar-homologacao.sh [branch]   (padrão claude/fase3-pr30; pede o Docker no ar e com permissão para este
# usuário (grupo docker), git, jq, shellcheck e o Node 22 com o corepack ligado; README desta pasta, passos 2 e 4)
# Variável: GENESIS_HOMOLOG_VERIFICACAO (padrão ~/genesis-verificacao).
set -uo pipefail

BRANCH=${1:-claude/fase3-pr30}
DIR=${GENESIS_HOMOLOG_VERIFICACAO:-$HOME/genesis-verificacao}
REPO=https://github.com/KhauanG/GenesisPDV-ERP.git

for programa in docker git jq shellcheck node corepack; do
  command -v "$programa" >/dev/null || { echo "falta o $programa (README desta pasta, passos 2 e 4)" >&2; exit 1; }
done
# Sem permissão no Docker, os jobs integracao-pg18 e imagens e as cargas falhariam só no log (o verificar-local.sh só
# sobe o dockerd como root): para aqui, com o motivo.
docker info >/dev/null 2>&1 || {
  echo "o Docker não responde para o usuário $(id -un): rode 'sudo usermod -aG docker $(id -un)', saia e entre de novo" \
    "na sessão (ou rode este roteiro com sudo); se o serviço estiver parado, 'sudo systemctl start docker'" >&2
  exit 1
}
if [[ -d $DIR/.git ]]; then
  git -C "$DIR" fetch -q --depth 1 origin "$BRANCH" && git -C "$DIR" checkout -q -B verificacao FETCH_HEAD || exit 1
else
  git clone -q --depth 1 --branch "$BRANCH" "$REPO" "$DIR" || exit 1
fi
cd "$DIR" || exit 1
corepack enable >/dev/null 2>&1 || true
command -v pnpm >/dev/null || {
  echo "falta o pnpm: rode uma vez 'sudo corepack enable' (o Node instalado pelo apt grava em /usr/bin)" >&2
  exit 1
}
# Numa subpasta: o verificar-local.sh do passo checks apaga os *.log de .verificacao-local no começo (o rm não entra em
# subpasta), e levaria junto o log das dependências e o dele próprio, ainda aberto.
LOGS=.verificacao-local/homologacao
mkdir -p "$LOGS"
LINHAS=()

# Um passo: o nome, o comando; a linha da tabela com o resultado e o tempo (o log fica no servidor).
passo() {
  local nome=$1 inicio=$SECONDS resultado
  shift
  if "$@" >"$LOGS/homologacao-${nome// /-}.log" 2>&1; then resultado=passou; else resultado=falhou; fi
  LINHAS+=("| $nome | $resultado | $(((SECONDS - inicio) / 60)) min $(((SECONDS - inicio) % 60)) s |")
}

passo dependencias pnpm install --frozen-lockfile
passo checks scripts/verificar-local.sh --so ts,integracao-pg18,imagens
passo cargas infra/homologacao/carga-no-limite.sh todas
if [[ -x apps/api/test/e2e-pdv/dois-caixas.sh ]]; then
  passo "dois caixas (F3-B70)" apps/api/test/e2e-pdv/dois-caixas.sh
else
  LINHAS+=("| dois caixas (F3-B70) | ainda não está neste branch | — |")
fi

echo "Homologação do commit $(git rev-parse --short HEAD) ($BRANCH)"
echo
echo "| passo | resultado | tempo |"
echo "|---|---|---|"
printf '%s\n' "${LINHAS[@]}"
# Os números das cargas (só os que comparam com o README da API › decisão 301).
for nome in pull push push-candidatos; do
  arquivo=.verificacao-local/carga-$nome.json
  [[ -f $arquivo ]] || continue
  if [[ $nome == pull ]]; then
    jq -r '"| carga pull | catálogo inicial \(.cargaInicial.catalogo.totalMs) ms em \(.cargaInicial.catalogo.paginas) páginas; troca de \(.trocaPreco.pull.linhas) preços \(.trocaPreco.pull.totalMs) ms |"' "$arquivo"
  else
    jq -r --arg n "$nome" '"| carga \($n) | \(.eventosFila) eventos em \(.filaMs / 1000 | floor) s; lote p95 \(.loteOfflineMs.p95) ms; espera na 7300001 p95 \(.esperaTrava.push.p95) ms |"' "$arquivo"
  fi
done
