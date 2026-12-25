#!/usr/bin/env bash
# Matriz de compatibilidade do PDV instalado com a API desta árvore (Fase 3, F3-B7; padrões da Fase 3 › "Os blocos do PDV
# que mudam a sincronização rodam a matriz de compatibilidade com o PDV mais antigo em uso"; README da API › decisões
# 226 e 263): para cada tag `pdv-vX.Y.Z`, extrai o PDV daquela versão (git archive, sem checkout nem worktree), sobe a
# API do e2e DESTA árvore (servidor.ts, que semeia também as linhas da Fase 3), roda o GenesisPDV.E2E.Tests DA TAG
# contra ela (ativação, carga inicial, venda, caixa, revogação, recuperação do backup) e, com a API ainda no ar, confere
# que algum terminal daquela versão informou os cursores do catalogo, do pessoas e do operacao além das linhas novas
# (conferir-compatibilidade.ts). No fim de cada tag derruba a API, que apaga os bancos que criou. Uso, da raiz:
#   apps/api/test/e2e-pdv/compatibilidade.sh [pdv-v0.13.0 pdv-v0.14.0 ...] [-- <opções do dotnet test>]
# Sem tags: as de tags-compatibilidade.txt, ao lado deste script (o mais antigo em uso e as publicadas desde ele; F3-B37A,
# D211). É o job `compatibilidade` do scripts/verificar-local.sh, obrigatório nos PRs que mudam apps/api ou
# packages/shared. Todas as tags são conferidas antes de subir a API: a que falta no clone falha (saída 2) com o
# comando para buscá-la, nunca é pulada. Precisa do PostgreSQL de DATABASE_URL, do pnpm e do dotnet do global.json.
# Local, fora do CI.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
porta="${E2E_PORTA_API:-3397}"
arquivo_tags="$raiz/apps/api/test/e2e-pdv/tags-compatibilidade.txt"
tags=()
while [[ $# -gt 0 && "$1" != "--" ]]; do tags+=("$1"); shift; done
[[ "${1:-}" == "--" ]] && shift
if ((${#tags[@]} == 0)); then
  [[ -f "$arquivo_tags" ]] || { echo "compatibilidade: sem a lista de tags $arquivo_tags" >&2; exit 2; }
  while IFS= read -r linha || [[ -n "$linha" ]]; do
    linha="${linha%%#*}"
    for tag in $linha; do tags+=("$tag"); done
  done <"$arquivo_tags"
  ((${#tags[@]})) || { echo "compatibilidade: nenhuma tag em $arquivo_tags" >&2; exit 2; }
fi

# Todas as tags antes de subir a API: uma inválida ou ausente no clone (o clone da sessão pode vir sem as tags) não pode
# deixar a matriz pela metade nem sair "pulada".
faltam=()
for tag in "${tags[@]}"; do
  if [[ ! "$tag" =~ ^pdv-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "compatibilidade: tag inválida: $tag (esperado pdv-vX.Y.Z)" >&2
    exit 2
  fi
  git -C "$raiz" rev-parse --verify --quiet "refs/tags/$tag^{commit}" >/dev/null || faltam+=("$tag")
done
if ((${#faltam[@]})); then
  echo "compatibilidade: falta(m) no clone a(s) tag(s) ${faltam[*]}; busque com:" >&2
  printf '  git fetch origin' >&2
  printf ' tag %s' "${faltam[@]}" >&2
  printf '\n' >&2
  exit 2
fi

pid=""
temporario=""
encerrar_api() {
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    kill -TERM "$pid" 2>/dev/null || true
    # A API apaga os bancos ao receber o SIGTERM: espera ela sair (até 30 s).
    for _ in $(seq 1 60); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  fi
  pid=""
}
limpar() {
  encerrar_api
  # `if` e não `&&`: o status da última instrução do trap de EXIT vira o status do script.
  if [[ -n "$temporario" ]]; then rm -rf "$temporario"; fi
}
trap limpar EXIT

resumo=()
falhou=0
for tag in "${tags[@]}"; do
  versao="${tag#pdv-v}"

  temporario="$(mktemp -d)"
  estado="$temporario/estado.json"
  log="$temporario/api.log"
  # O PDV da tag e o exemplo do estado que o projeto E2E dela copia para a saída (o mesmo arquivo desde o 0.10.0).
  git -C "$raiz" archive "$tag" apps/pdv apps/api/test/e2e-pdv/estado.exemplo.json .editorconfig | tar -x -C "$temporario"

  echo "compatibilidade: $tag — subindo a API desta árvore na porta $porta (log em $log)"
  E2E_ESTADO="$estado" E2E_PORTA_API="$porta" pnpm --dir "$raiz/apps/api" exec tsx test/e2e-pdv/servidor.ts >"$log" 2>&1 &
  pid=$!
  limite=$((SECONDS + 180))
  until [[ -f "$estado" ]]; do
    if ! kill -0 "$pid" 2>/dev/null || ((SECONDS > limite)); then
      echo "compatibilidade: a API do e2e não ficou pronta" >&2
      tail -n 50 "$log" >&2 || true
      exit 1
    fi
    sleep 0.5
  done

  status=0
  (
    cd "$temporario/apps/pdv"
    GENESIS_E2E_API="http://127.0.0.1:$porta/" GENESIS_E2E_ESTADO="$estado" GENESIS_E2E_EXIGIR=1 \
      dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --fail-skips on --minimum-expected-tests 5 "$@"
  ) || status=$?
  if [[ $status -eq 0 ]]; then
    pnpm --dir "$raiz/apps/api" exec tsx test/e2e-pdv/conferir-compatibilidade.ts "$estado" "$versao" || status=$?
  fi
  if [[ $status -ne 0 ]]; then
    echo "Últimas linhas do log da API:"
    tail -n 80 "$log" || true
    falhou=1
    resumo+=("$tag: FALHOU")
  else
    resumo+=("$tag: ok")
  fi
  encerrar_api
  rm -rf "$temporario"
  temporario=""
done

printf 'compatibilidade: %s\n' "${resumo[@]}"
exit $falhou
