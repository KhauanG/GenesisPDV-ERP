#!/usr/bin/env bash
# Matriz de compatibilidade do PDV instalado com a API desta árvore (Fase 3, F3-B7; padrões da Fase 3 › "Os blocos do PDV
# que mudam a sincronização rodam a matriz de compatibilidade com o PDV mais antigo em uso"; README da API › decisões
# 226 e 264): para cada tag `pdv-vX.Y.Z`, extrai o PDV daquela versão (git archive, sem checkout nem worktree), sobe a
# API do e2e DESTA árvore (servidor.ts, que semeia também as linhas da Fase 3), roda o GenesisPDV.E2E.Tests DA TAG
# contra ela (ativação, carga inicial, venda, caixa, revogação, recuperação do backup) e, com a API ainda no ar, confere
# que algum terminal daquela versão informou os cursores do catalogo, do pessoas e do operacao além das linhas novas
# (conferir-compatibilidade.ts). Nas tags de ensaio-restauracao/tags.txt (F3-B71, F3-Q50 = D292; README da API › decisão
# 297), roda em seguida, contra a mesma API, o ensaio do banco restaurado: o EnsaioRestauracaoTests.cs desta árvore,
# copiado para o projeto E2E da tag extraída, pede ao controle do servidor (E2E_PORTA_CONTROLE, a porta da API - 1,
# 3396 com o padrão: nenhum outro script do e2e a usa; só nessas tags, nas outras o controle não sobe) o backup, a
# restauração e o db:pos-restauracao com a API parada e confere no SQLite do caixa da tag que o preço do ERP chega; e,
# depois dele, o ensaio da ressincronização publicada pela migração (F3-B67; README da API › decisão 302): o
# EnsaioMigracaoTests.cs, da mesma pasta, pede ao mesmo controle as migrações de teste dos casos (a) e (b) da SYNC 17.6
# e confere o valor no SQLite. As duas rodadas são separadas (uma classe por vez: as duas não rodam em paralelo). No
# fim de cada tag derruba a API, que apaga os bancos que criou. A consolidação das quitadas do financeiro alterna pelas
# tags (`E2E_CONSOLIDACAO`: `por_sessao` e `por_venda`, F4-B16; README da API › decisão 324). Uso, da raiz:
#   apps/api/test/e2e-pdv/compatibilidade.sh [pdv-v0.13.0 pdv-v0.14.0 ...] [-- <opções do dotnet test>]
# Sem tags: as de tags-compatibilidade.txt, ao lado deste script (o mais antigo em uso e as publicadas desde ele; F3-B37A,
# D211); aí toda tag do ensaio-restauracao/tags.txt tem de estar nela (a que saiu da matriz, ou a digitada errado,
# falha com saída 2: a cobertura do ensaio não some calada). Com tags na linha de comando, a do ensaio fora delas só
# não roda. As opções depois do `--` valem só para o roteiro da tag, não para a rodada do ensaio (que tem filtro e
# contagem próprios). É o job `compatibilidade` do scripts/verificar-local.sh, obrigatório nos PRs que mudam apps/api
# ou packages/shared. Todas as tags são conferidas antes de subir a API: a que falta no clone falha (saída 2) com o
# comando para buscá-la, nunca é pulada. Precisa do PostgreSQL de DATABASE_URL, do pnpm e do dotnet do global.json.
# Local, fora do CI.
set -euo pipefail

raiz="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
porta="${E2E_PORTA_API:-3397}"
porta_controle="$((porta - 1))"
arquivo_tags="$raiz/apps/api/test/e2e-pdv/tags-compatibilidade.txt"
pasta_ensaio="$raiz/apps/api/test/e2e-pdv/ensaio-restauracao"
classe_ensaio="GenesisPDV.E2E.Tests.EnsaioRestauracaoTests"
classe_ensaio_migracao="GenesisPDV.E2E.Tests.EnsaioMigracaoTests"
classe_dois_caixas="GenesisPDV.E2E.Tests.DoisCaixasE2ETests"
tags=()
while [[ $# -gt 0 && "$1" != "--" ]]; do tags+=("$1"); shift; done
[[ "${1:-}" == "--" ]] && shift
matriz_padrao=0
if ((${#tags[@]} == 0)); then
  matriz_padrao=1
  [[ -f "$arquivo_tags" ]] || { echo "compatibilidade: sem a lista de tags $arquivo_tags" >&2; exit 2; }
  while IFS= read -r linha || [[ -n "$linha" ]]; do
    linha="${linha%%#*}"
    for tag in $linha; do tags+=("$tag"); done
  done <"$arquivo_tags"
  ((${#tags[@]})) || { echo "compatibilidade: nenhuma tag em $arquivo_tags" >&2; exit 2; }
fi

# As tags do ensaio do banco restaurado (só rodam as que estão também na matriz desta execução). Com a matriz padrão,
# todas têm de estar nela: a tag que saiu do tags-compatibilidade.txt (ou digitada errado) não pode tirar o ensaio da
# matriz sem ninguém ver.
tags_ensaio=" "
[[ -f "$pasta_ensaio/tags.txt" ]] || { echo "compatibilidade: sem a lista do ensaio $pasta_ensaio/tags.txt" >&2; exit 2; }
while IFS= read -r linha || [[ -n "$linha" ]]; do
  linha="${linha%%#*}"
  for tag in $linha; do
    if [[ ! "$tag" =~ ^pdv-v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      echo "compatibilidade: tag inválida em $pasta_ensaio/tags.txt: $tag (esperado pdv-vX.Y.Z)" >&2
      exit 2
    fi
    if ((matriz_padrao)) && [[ " ${tags[*]} " != *" $tag "* ]]; then
      echo "compatibilidade: a tag $tag do ensaio ($pasta_ensaio/tags.txt) não está em $arquivo_tags;" \
        "tire-a da lista do ensaio (ou volte-a para a matriz)" >&2
      exit 2
    fi
    tags_ensaio+="$tag "
  done
done <"$pasta_ensaio/tags.txt"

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
indice=0
for tag in "${tags[@]}"; do
  versao="${tag#pdv-v}"
  # A consolidação das quitadas alterna pelas tags (F4-B16): a primeira, a terceira… com `por_sessao` (o padrão do
  # produto, a conta da sessão no fechamento) e as outras com `por_venda`; o `conferir-compatibilidade.ts` lê a da
  # empresa do e2e. A tag sozinha na linha de comando roda com `por_sessao`.
  consolidacao="por_sessao"
  if ((indice % 2)); then consolidacao="por_venda"; fi
  indice=$((indice + 1))

  temporario="$(mktemp -d)"
  estado="$temporario/estado.json"
  log="$temporario/api.log"
  # O PDV da tag e o exemplo do estado que o projeto E2E dela copia para a saída (o mesmo arquivo desde o 0.10.0).
  git -C "$raiz" archive "$tag" apps/pdv apps/api/test/e2e-pdv/estado.exemplo.json .editorconfig | tar -x -C "$temporario"
  ensaio=0
  filtro=()
  # O controle do ensaio só sobe na tag que roda o ensaio (vazio: o servidor.ts não o liga).
  controle_da_tag=""
  if [[ "$tags_ensaio" == *" $tag "* ]]; then
    # O ensaio desta árvore entra no projeto E2E da tag; o roteiro da tag roda sem ele (o ensaio troca o banco).
    ensaio=1
    destino="$temporario/apps/pdv/tests/GenesisPDV.E2E.Tests"
    [[ -d "$destino" ]] || { echo "compatibilidade: $tag sem o projeto $destino para o ensaio" >&2; exit 1; }
    cp "$pasta_ensaio"/*.cs "$destino/"
    filtro=(--filter-not-class "$classe_ensaio" --filter-not-class "$classe_ensaio_migracao")
    controle_da_tag="$porta_controle"
  fi
  # O DoisCaixasE2ETests da tag (desde a 0.17.0, F3-B70) roda antes do resto do roteiro, sozinho, contra a mesma API:
  # o da 0.17.0 espera o preço semeado do produto (4,99), que o PontaAPontaTests muda para 5,49, e o xUnit v3 sorteia a
  # ordem das classes (a correção 10f52d2 chegou à árvore, não à tag já publicada). Com opções no `--` (repetir um
  # teste), o roteiro roda inteiro como antes.
  dois_caixas=0
  if (($# == 0)) && [[ -f "$temporario/apps/pdv/tests/GenesisPDV.E2E.Tests/DoisCaixasE2ETests.cs" ]]; then
    dois_caixas=1
    filtro+=(--filter-not-class "$classe_dois_caixas")
  fi

  echo "compatibilidade: $tag — subindo a API desta árvore na porta $porta, quitadas $consolidacao (log em $log)"
  E2E_ESTADO="$estado" E2E_PORTA_API="$porta" E2E_PORTA_CONTROLE="$controle_da_tag" E2E_CONSOLIDACAO="$consolidacao" \
    pnpm --dir "$raiz/apps/api" exec tsx test/e2e-pdv/servidor.ts >"$log" 2>&1 &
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
  if ((dois_caixas)); then
    echo "compatibilidade: $tag — DoisCaixasE2ETests antes do roteiro (o preço semeado do produto)"
    (
      cd "$temporario/apps/pdv"
      GENESIS_E2E_API="http://127.0.0.1:$porta/" GENESIS_E2E_ESTADO="$estado" GENESIS_E2E_EXIGIR=1 \
        dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --fail-skips on --minimum-expected-tests 1 \
        --filter-class "$classe_dois_caixas"
    ) || status=$?
  fi
  if [[ $status -eq 0 ]]; then
    (
      cd "$temporario/apps/pdv"
      GENESIS_E2E_API="http://127.0.0.1:$porta/" GENESIS_E2E_ESTADO="$estado" GENESIS_E2E_EXIGIR=1 \
        dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --fail-skips on --minimum-expected-tests 5 \
        "${filtro[@]}" "$@"
    ) || status=$?
  fi
  if [[ $status -eq 0 ]]; then
    pnpm --dir "$raiz/apps/api" exec tsx test/e2e-pdv/conferir-compatibilidade.ts "$estado" "$versao" || status=$?
  fi
  # Depois da conferência (o ensaio volta o banco a um backup e os cursores do roteiro da tag com ele). Sem as opções
  # do `--`: um filtro para repetir um teste do roteiro da tag se somaria ao do ensaio, contra o banco restaurado.
  if [[ $status -eq 0 && $ensaio -eq 1 ]]; then
    echo "compatibilidade: $tag — ensaio do banco restaurado (controle na porta $porta_controle)"
    (
      cd "$temporario/apps/pdv"
      GENESIS_E2E_API="http://127.0.0.1:$porta/" GENESIS_E2E_ESTADO="$estado" GENESIS_E2E_EXIGIR=1 \
        GENESIS_E2E_CONTROLE="http://127.0.0.1:$porta_controle/" \
        dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --no-build --fail-skips on \
        --minimum-expected-tests 1 --filter-class "$classe_ensaio"
    ) || status=$?
  fi
  # O ensaio da migração (F3-B67), depois do da restauração, no caixa 12 e com o próprio journal de teste.
  if [[ $status -eq 0 && $ensaio -eq 1 ]]; then
    echo "compatibilidade: $tag — ensaio da ressincronização publicada pela migração"
    (
      cd "$temporario/apps/pdv"
      GENESIS_E2E_API="http://127.0.0.1:$porta/" GENESIS_E2E_ESTADO="$estado" GENESIS_E2E_EXIGIR=1 \
        GENESIS_E2E_CONTROLE="http://127.0.0.1:$porta_controle/" \
        dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --no-build --fail-skips on \
        --minimum-expected-tests 1 --filter-class "$classe_ensaio_migracao"
    ) || status=$?
  fi
  if [[ $status -ne 0 ]]; then
    echo "Últimas linhas do log da API:"
    tail -n 80 "$log" || true
    falhou=1
    resumo+=("$tag: FALHOU (quitadas $consolidacao)")
  else
    sufixo=""
    if ((ensaio)); then sufixo=" (com os ensaios do banco restaurado e da migração)"; fi
    resumo+=("$tag: ok, quitadas $consolidacao$sufixo")
  fi
  encerrar_api
  rm -rf "$temporario"
  temporario=""
done

printf 'compatibilidade: %s\n' "${resumo[@]}"
exit $falhou
