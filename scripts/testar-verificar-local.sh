#!/usr/bin/env bash
# Testes de unidade do scripts/verificar-local.sh (OP-B1; D70), sem rodar nada de verdade: o script é copiado para uma
# raiz falsa (um repositório git num diretório temporário, com os arquivos que ele lê e dublês dos scripts que ele
# chama) e roda com dublês do pnpm, dotnet, docker, shellcheck, pg_isready, psql e wine no PATH. Cobre: a ordem dos
# jobs e dos passos e os comandos da CI (variáveis da integração, PostgreSQL 16 × 18, cwd do dotnet), a tabela final e
# o resumo.md, a saída ≠ 0 com um job forçado a falhar (e os outros jobs seguindo), o container do PostgreSQL 18
# removido sempre (sucesso, falha e SIGTERM no meio dos testes, ao grupo ou só ao script), a sobra de verificação
# morta (e a de outro usuário, viva), o dockerd subido antes do PostgreSQL 18 quando o Docker está fora do ar, o
# install nas integrações, o passo do Drizzle que gera migração, o build atrás do proxy (rede do host, build-args e as
# bases com o certificado), --so, --pular, opção ou job desconhecido, o --mudancas com a árvore de trabalho
# (inclusive arquivo não commitado), o job opcional pdv-instalador (pulado com o aviso quando falta o Wine) e o job
# compatibilidade (F3-B37A) com o compatibilidade.sh de verdade e uma lista de tags inventada (as tags da lista, na
# ordem, com a API e o dotnet dublês; escolhido pela saída e2e do --mudancas; reprovado, sem subir nada e com o `git
# fetch` na tela, quando falta uma tag no clone), com o ensaio do banco restaurado só na tag da matriz que está na lista
# dele (o .cs copiado, o controle subido só nela, o roteiro da tag sem a classe do ensaio, a conferência e o ensaio com
# o controle e sem as opções do `--`), o ensaio que falha (ou o roteiro da tag que falha, e aí o ensaio nem roda)
# reprovando a tag com a seguinte rodando, e a lista do ensaio conferida (a tag fora da matriz padrão, a fora do formato
# e a lista ausente saem com 2 sem subir a API; com tags na linha de comando, a de fora só não roda); do
# tags-compatibilidade.txt e do ensaio-restauracao/tags.txt de verdade, só o formato (ao menos uma tag, todas
# pdv-vX.Y.Z) e que a do ensaio está na da matriz, porque o conteúdo deles muda com as versões em uso nas lojas. As
# variáveis de configuração do script vêm sujas do ambiente de propósito: o job `scripts` da verificação de verdade
# roda este teste com o ambiente dela, e a cópia na raiz falsa não pode usá-las (com VERIFICACAO_LOCAL_LOGS, apagaria
# e reescreveria os logs reais).
#
#   bash scripts/testar-verificar-local.sh
# Precisa de bash, git, jq e coreutils.
set -euo pipefail

AQUI=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/genesis-verificar-local.XXXXXX")
trap 'rm -rf "$T"' EXIT
RAIZ=$T/raiz
BIN=$T/bin
export REGISTRO=$T/registro DUBLE=$T/duble
mkdir -p "$BIN" "$DUBLE" "$RAIZ/scripts"
# Ambiente de quem chamou (ex.: `VERIFICACAO_LOCAL_LOGS=/x scripts/verificar-local.sh`): nenhuma rodada daqui pode lê-lo.
export VERIFICACAO_LOCAL_LOGS=$T/logs-de-quem-chamou VERIFICAR_PG16_URL=postgres://outro:x@192.0.2.1:1/outro \
  VERIFICACAO_LOCAL_MUDANCAS_SH=$T/mudancas-de-quem-chamou.sh VERIFICAR_IMAGEM_PG18=imagem-de-quem-chamou:1 \
  NODE_EXTRA_CA_CERTS=$T/ca-de-quem-chamou.crt SSL_CERT_FILE=$T/ca-de-quem-chamou.crt
# As variáveis que o verificar-local.sh lê do ambiente (e o proxy da sessão): toda rodada as tira.
LIMPO=(-u HTTPS_PROXY -u https_proxy -u NO_PROXY -u no_proxy -u VERIFICAR_CA -u NODE_EXTRA_CA_CERTS -u SSL_CERT_FILE
  -u VERIFICACAO_LOCAL_LOGS -u VERIFICAR_PG16_URL -u VERIFICACAO_LOCAL_MUDANCAS_SH -u VERIFICAR_IMAGEM_PG18)

falha() {
  printf '\033[1;31mFALHOU: %s\033[0m\n' "$*" >&2
  [[ -f $T/saida ]] && sed 's/^/    | /' "$T/saida" >&2
  exit 1
}
confere() { printf '\033[1;32m✓\033[0m %s\n' "$*"; }

# --- Raiz falsa -------------------------------------------------------------------------------------------------------
cp "$AQUI/verificar-local.sh" "$RAIZ/scripts/"
mkdir -p "$RAIZ/apps/api/drizzle/empresa" "$RAIZ/apps/api/test/e2e-pdv" "$RAIZ/apps/pdv/instalador/linux-wine/teste" \
  "$RAIZ/apps/erp-web" "$RAIZ/infra/producao/backup" "$RAIZ/infra/producao/teste" "$RAIZ/.github/scripts"
echo 'select 1;' >"$RAIZ/apps/api/drizzle/empresa/0000_inicio.sql"
printf 'ARG IMAGEM_NODE=node:22-teste\nFROM ${IMAGEM_NODE}\n' >"$RAIZ/apps/api/Dockerfile"
printf 'ARG IMAGEM_NODE=node:22-teste\nFROM ${IMAGEM_NODE}\n' >"$RAIZ/apps/erp-web/Dockerfile"
printf 'ARG IMAGEM_ALPINE=alpine:teste\nFROM ${IMAGEM_ALPINE}\n' >"$RAIZ/infra/producao/backup/Dockerfile"
echo 'services: {}' >"$RAIZ/infra/producao/docker-compose.yml"
: >"$RAIZ/infra/producao/genesis.env.exemplo"
for s in infra/producao/backup/testar-genesis-backup.sh infra/producao/backup/testar-preparar-b2.sh infra/producao/teste/testar-implantar-logs.sh \
  infra/producao/teste/testar-implantar-pdv-minima.sh \
  infra/producao/teste/testar-instalar.sh infra/producao/teste/testar-migrar-banco.sh \
  infra/producao/teste/testar-implantar-sem-actions.sh infra/producao/teste/testar-vigia-implantacao.sh \
  infra/producao/teste/testar-dominios-download.sh scripts/testar-verificar-local.sh scripts/testar-acompanhar-implantacao.sh \
  .github/scripts/testar-versao-release-pdv.sh \
  apps/pdv/instalador/linux-wine/gerar-instalador.sh apps/pdv/instalador/linux-wine/testar-instalador.sh \
  apps/pdv/instalador/linux-wine/teste/testar-gerar-instalador.sh \
  apps/pdv/instalador/linux-wine/teste/testar-publicar-release.sh; do
  # Registra também os argumentos (o --imagem do testar-dominios-download.sh decide se a metade do nginx roda).
  printf '#!/usr/bin/env bash\necho "%s ${*:+$* }$(pwd)" >>"$REGISTRO"\n' "$s" >"$RAIZ/$s"
done
# A matriz de compatibilidade de verdade e os arquivos que ela extrai de cada tag. A lista de tags é do teste, com tags
# inventadas, comentário, linha vazia e tabulação: a de verdade muda com as versões em uso (pode ficar com uma tag só)
# e o teste não pode depender dela; o formato da de verdade é conferido à parte, logo abaixo.
cp "$AQUI/../apps/api/test/e2e-pdv/compatibilidade.sh" "$RAIZ/apps/api/test/e2e-pdv/"
printf '# lista do teste\npdv-v9.0.0 # o mais antigo (inventado)\n\n\tpdv-v9.1.0\npdv-v9.1.2\n' \
  >"$RAIZ/apps/api/test/e2e-pdv/tags-compatibilidade.txt"
# O ensaio do banco restaurado (F3-B71, F3-Q50): a lista do teste tem uma tag da matriz (a do meio: a seguinte roda
# depois dela), e o .cs é um dublê; o projeto E2E das tags inventadas só precisa existir para receber a cópia.
mkdir -p "$RAIZ/apps/api/test/e2e-pdv/ensaio-restauracao" "$RAIZ/apps/pdv/tests/GenesisPDV.E2E.Tests"
LISTA_ENSAIO=$RAIZ/apps/api/test/e2e-pdv/ensaio-restauracao/tags.txt
printf '# ensaio do teste\npdv-v9.1.0 # da matriz\n' >"$LISTA_ENSAIO"
echo '// dublê do ensaio' >"$RAIZ/apps/api/test/e2e-pdv/ensaio-restauracao/EnsaioRestauracaoTests.cs"
# O ensaio da migração (F3-B67) mora na mesma pasta e entra junto, numa terceira rodada do dotnet.
echo '// dublê do ensaio da migração' >"$RAIZ/apps/api/test/e2e-pdv/ensaio-restauracao/EnsaioMigracaoTests.cs"
echo '<Project />' >"$RAIZ/apps/pdv/tests/GenesisPDV.E2E.Tests/GenesisPDV.E2E.Tests.csproj"
# O DoisCaixasE2ETests (desde a 0.17.0): o compatibilidade.sh o roda antes do resto do roteiro da tag, sozinho.
echo '// dublê dos dois caixas' >"$RAIZ/apps/pdv/tests/GenesisPDV.E2E.Tests/DoisCaixasE2ETests.cs"
echo '{}' >"$RAIZ/apps/api/test/e2e-pdv/estado.exemplo.json"
echo 'root = true' >"$RAIZ/.editorconfig"
cat >"$RAIZ/apps/api/test/e2e-pdv/rodar.sh" <<'EOF'
#!/usr/bin/env bash
echo "rodar.sh $* DATABASE_URL=$DATABASE_URL E2E_LOG_API=$E2E_LOG_API RELATORIOS=$GENESIS_E2E_RELATORIOS" >>"$REGISTRO"
EOF
# mudancas.sh dublê: devolve o que está em $DUBLE/mudancas e registra a base e a ponta recebidas.
cat >"$RAIZ/.github/scripts/mudancas.sh" <<'EOF'
#!/usr/bin/env bash
echo "mudancas.sh $*" >>"$REGISTRO"
echo "Motivo: local"
cat "$DUBLE/mudancas"
EOF
chmod +x "$RAIZ"/scripts/*.sh "$RAIZ"/apps/api/test/e2e-pdv/*.sh "$RAIZ"/.github/scripts/*.sh \
  "$RAIZ"/apps/pdv/instalador/linux-wine/*.sh "$RAIZ"/apps/pdv/instalador/linux-wine/teste/*.sh
printf '.verificacao-local/\n' >"$RAIZ/.gitignore"
git -C "$RAIZ" init -q -b main
git -C "$RAIZ" add -A
git -C "$RAIZ" -c user.name=teste -c user.email=teste@exemplo.invalid commit -qm inicio
# As tags da lista, todas no commit inicial (o compatibilidade.sh extrai o apps/pdv de cada uma).
TAGS_COMPAT=(pdv-v9.0.0 pdv-v9.1.0 pdv-v9.1.2)
for tag in "${TAGS_COMPAT[@]}"; do git -C "$RAIZ" tag "$tag"; done
# A lista de verdade: ao menos uma tag (o compatibilidade.sh recusa a vazia) e todas no formato pdv-vX.Y.Z. Quantas e
# quais é decisão de quem a mantém (o mais antigo em uso e as publicadas desde ele), não deste teste.
mapfile -t TAGS_REAIS < <(sed 's/#.*//' "$AQUI/../apps/api/test/e2e-pdv/tags-compatibilidade.txt" | tr -s ' \t' '\n' | grep . || true)
((${#TAGS_REAIS[@]} >= 1)) || { echo 'apps/api/test/e2e-pdv/tags-compatibilidade.txt sem nenhuma tag' >&2; exit 1; }
for tag in "${TAGS_REAIS[@]}"; do
  [[ $tag =~ ^pdv-v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "tags-compatibilidade.txt: tag fora do formato pdv-vX.Y.Z: $tag" >&2; exit 1; }
done
# A lista do ensaio de verdade: ao menos uma tag, no formato, e todas na matriz de verdade (a que saiu da matriz tiraria
# o ensaio sem aviso; o compatibilidade.sh também recusa, mas só quando roda).
mapfile -t TAGS_ENSAIO_REAIS < <(sed 's/#.*//' "$AQUI/../apps/api/test/e2e-pdv/ensaio-restauracao/tags.txt" | tr -s ' \t' '\n' | grep . || true)
((${#TAGS_ENSAIO_REAIS[@]} >= 1)) || { echo 'apps/api/test/e2e-pdv/ensaio-restauracao/tags.txt sem nenhuma tag' >&2; exit 1; }
for tag in "${TAGS_ENSAIO_REAIS[@]}"; do
  [[ $tag =~ ^pdv-v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "ensaio-restauracao/tags.txt: tag fora do formato pdv-vX.Y.Z: $tag" >&2; exit 1; }
  [[ " ${TAGS_REAIS[*]} " == *" $tag "* ]] || { echo "ensaio-restauracao/tags.txt: $tag fora do tags-compatibilidade.txt" >&2; exit 1; }
done

# --- Dublês -----------------------------------------------------------------------------------------------------------
# pnpm: registra os argumentos, o DATABASE_URL e os tetos da trava. $DUBLE/falhar-pg18: a integração no PostgreSQL 18
# (porta 55432) falha; $DUBLE/travar-pg18: ela fica parada até ser morta (o teste manda SIGTERM; o PID do sleep vai
# em $DUBLE/travado); $DUBLE/drizzle-novo: o db:gerar:empresa cria uma migração (schema alterado sem migração). A API
# do e2e (servidor.ts) grava o estado pronto, registra a porta do controle do ensaio que recebeu e fica no ar até o
# compatibilidade.sh derrubá-la.
cat >"$BIN/pnpm" <<'EOF'
#!/usr/bin/env bash
echo "pnpm $* | DATABASE_URL=${DATABASE_URL:-} TETOS=${TETO_TRAVA_VERSAO_MS:-}/${TETO_TRAVA_CARGA_MS:-}" >>"$REGISTRO"
case "$*" in
  *test:integracao*)
    if [[ ${DATABASE_URL:-} == *:55432/* ]]; then
      [[ -e $DUBLE/falhar-pg18 ]] && { echo 'teste de integração falhou (dublê)'; exit 1; }
      if [[ -e $DUBLE/travar-pg18 ]]; then
        sleep 60 &
        echo $! >"$DUBLE/travado"
        wait $!
      fi
    fi
    ;;
  *db:gerar:empresa*) [[ -e $DUBLE/drizzle-novo ]] && echo 'create table x();' >apps/api/drizzle/empresa/0001_novo.sql ;;
  *test/e2e-pdv/servidor.ts*)
    echo "api do e2e | CONTROLE=${E2E_PORTA_CONTROLE-ausente}" >>"$REGISTRO"
    echo '{"nomeBanco":"genesis_emp_teste"}' >"$E2E_ESTADO"
    echo $$ >>"$DUBLE/apis"
    exec sleep 30
    ;;
esac
exit 0
EOF
# dotnet: registra os argumentos, o cwd e as variáveis do e2e. $DUBLE/falhar-ensaio: a rodada do ensaio do banco
# restaurado (`--filter-class`) falha; $DUBLE/falhar-ensaio-migracao: só a do ensaio da migração falha;
# $DUBLE/falhar-roteiro: o roteiro da tag com o ensaio falha; $DUBLE/falhar-dois-caixas: a rodada do
# DoisCaixasE2ETests, a primeira de cada tag, falha.
cat >"$BIN/dotnet" <<'EOF'
#!/usr/bin/env bash
ensaio=$([[ -f tests/GenesisPDV.E2E.Tests/EnsaioRestauracaoTests.cs ]] && echo sim || echo nao)
echo "dotnet $* | cwd=$(pwd) TETO=${GENESISPDV_TETO_CONSULTA_MS:-} E2E=${GENESIS_E2E_API:-} CONTROLE=${GENESIS_E2E_CONTROLE:-} ENSAIO=$ensaio" >>"$REGISTRO"
[[ -e $DUBLE/falhar-ensaio && " $* " == *' --filter-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests '* ]] &&
  { echo 'ensaio do banco restaurado falhou (dublê)'; exit 1; }
[[ -e $DUBLE/falhar-ensaio-migracao && " $* " == *' --filter-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests '* ]] &&
  { echo 'ensaio da migração falhou (dublê)'; exit 1; }
[[ -e $DUBLE/falhar-roteiro && " $* " == *' --filter-not-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests '* ]] &&
  { echo 'roteiro da tag falhou (dublê)'; exit 1; }
[[ -e $DUBLE/falhar-dois-caixas && " $* " == *' --filter-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests '* ]] &&
  { echo 'dois caixas falhou (dublê)'; exit 1; }
exit 0
EOF
# docker: info ok (com $DUBLE/docker-parado, só depois que o dublê do dockerd subiu), o run do PostgreSQL 18 publica a
# porta 55432, o compose devolve 2 serviços somando 2.048 MiB.
cat >"$BIN/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >>"$REGISTRO"
case "$1" in
  info) [[ ! -e $DUBLE/docker-parado || -e $DUBLE/dockerd-no-ar ]]; exit ;;
  exec | logs | rm) exit 0 ;;
  ps) [[ -e $DUBLE/sobra ]] && printf '%s\n' genesis-verificacao-pg18-999999999 \
    genesis-verificacao-pg18-999999998 genesis-verificacao-pg18-$PID_VIVO outro ;;
  run) echo 0123456789abcdef ;;
  port) echo '127.0.0.1:55432' ;;
  build) [[ " $* " == *' -q '* ]] && echo sha256:0000 ;;
  compose)
    [[ " $* " == *' --format json '* ]] &&
      echo '{"services":{"api":{"mem_limit":"1073741824"},"web":{"mem_limit":"1073741824"}}}'
    ;;
esac
exit 0
EOF
printf '#!/usr/bin/env bash\necho "shellcheck $*" >>"$REGISTRO"\n' >"$BIN/shellcheck"
printf '#!/usr/bin/env bash\nexit 0\n' >"$BIN/pg_isready"
# dockerd: registra a sessão em que subiu (campo 6 do /proc/<pid>/stat) e "fica no ar"; id -u: root (o script só sobe o dockerd como root); ps -p: vivo só o PID listado em
# $DUBLE/ps-vivos (o processo de outro usuário, que o kill -0 não alcança).
cat >"$BIN/dockerd" <<'EOF'
#!/usr/bin/env bash
echo "dockerd $* | sessao=$(awk '{print $6}' /proc/$$/stat 2>/dev/null)" >>"$REGISTRO"
touch "$DUBLE/dockerd-no-ar"
EOF
printf '#!/usr/bin/env bash\n[[ $* == -u ]] && { echo 0; exit 0; }\nexec %q "$@"\n' "$(command -v id)" >"$BIN/id"
printf '#!/usr/bin/env bash\n[[ $1 == -p ]] && grep -qx -- "$2" "$DUBLE/ps-vivos" 2>/dev/null\n' >"$BIN/ps"
printf '#!/usr/bin/env bash\necho "psql $*" >>"$REGISTRO"\n' >"$BIN/psql"
# wine --version: instalado, a não ser com $DUBLE/sem-wine (a sessão pode ter o Wine de verdade no PATH).
printf '#!/usr/bin/env bash\n[[ -e $DUBLE/sem-wine ]] && exit 127\necho wine-teste\n' >"$BIN/wine"
chmod +x "$BIN"/*

# Roda o script na raiz falsa, sem o proxy da sessão; a saída fica em $T/saida e o status em $STATUS.
rodar() {
  : >"$REGISTRO"
  STATUS=0
  env "${LIMPO[@]}" PATH="$BIN:$PATH" "$@" >"$T/saida" 2>&1 || STATUS=$?
}
VL="$RAIZ/scripts/verificar-local.sh"
LOGS=$RAIZ/.verificacao-local

linha() { { grep -nF -- "$1" "$REGISTRO" || true; } | head -n 1 | cut -d: -f1; }
em_ordem() {
  local anterior=0 n m
  for m in "$@"; do
    n=$(linha "$m")
    [[ -n $n ]] || falha "não chamou: $m"
    ((n > anterior)) || falha "fora de ordem: $m (linha $n do registro, depois da $anterior)"
    anterior=$n
  done
}
resultado() { grep -F "| $1 — " "$LOGS/resumo.md" | cut -d'|' -f3 | sed 's/^ //; s/ $//'; }

# 1. Tudo verde: ordem da CI, comandos e variáveis, tabela, saída 0, PostgreSQL 18 removido.
rodar "$VL"
[[ $STATUS == 0 ]] || falha "tudo verde saiu com $STATUS"
# A conferência do PostgreSQL 16 entra no banco postgres (o genesis_control pode não existir no servidor local).
em_ordem 'pnpm build' "psql postgres://genesis:genesis_dev@127.0.0.1:5432/postgres -tAc select 1" \
  'pnpm --filter api test:integracao | DATABASE_URL=postgres://genesis:genesis_dev@127.0.0.1:5432/'
em_ordem 'pnpm install --frozen-lockfile' 'pnpm format:check' 'pnpm lint' 'pnpm typecheck' \
  'pnpm --filter api db:gerar:controle' 'pnpm --filter api db:gerar:empresa' 'pnpm --filter api verificar:esquema-pdv' \
  'pnpm --filter @genesis/shared test' 'pnpm --filter api test:unit' 'pnpm --filter erp-web test' 'pnpm build' \
  'pnpm --filter api test:integracao | DATABASE_URL=postgres://genesis:genesis_dev@127.0.0.1:5432/genesis_control TETOS=100/250' \
  'docker info' 'docker run -d --rm --name genesis-verificacao-pg18-' \
  'pnpm --filter api test:integracao | DATABASE_URL=postgres://genesis:genesis_dev@127.0.0.1:55432/genesis_control TETOS=100/250' \
  'docker rm -f genesis-verificacao-pg18-' \
  'docker build -f apps/api/Dockerfile -t genesis-api:verificacao-local .' \
  'docker build -f apps/erp-web/Dockerfile -t genesis-web:verificacao-local .' \
  'docker build -f infra/producao/backup/Dockerfile -t genesis-backup:verificacao-local infra/producao/backup' \
  'shellcheck -x -S warning infra/producao/' "infra/producao/backup/testar-genesis-backup.sh $RAIZ" \
  "infra/producao/backup/testar-preparar-b2.sh $RAIZ" \
  "infra/producao/teste/testar-implantar-logs.sh $RAIZ" "infra/producao/teste/testar-implantar-pdv-minima.sh $RAIZ" \
  "infra/producao/teste/testar-instalar.sh $RAIZ" \
  "infra/producao/teste/testar-migrar-banco.sh $RAIZ" "infra/producao/teste/testar-implantar-sem-actions.sh $RAIZ" \
  "infra/producao/teste/testar-vigia-implantacao.sh $RAIZ" \
  'docker compose --project-directory . -f docker-compose.yml config -q' \
  "infra/producao/teste/testar-dominios-download.sh --imagem genesis-web:verificacao-local $RAIZ" \
  "dotnet restore GenesisPDV.slnx --locked-mode | cwd=$RAIZ/apps/pdv" \
  "dotnet build GenesisPDV.slnx --no-restore -c Release | cwd=$RAIZ/apps/pdv" \
  "dotnet test --solution GenesisPDV.slnx --no-build -c Release | cwd=$RAIZ/apps/pdv TETO=800" \
  "dotnet format GenesisPDV.slnx --verify-no-changes --no-restore | cwd=$RAIZ/apps/pdv" \
  "apps/pdv/instalador/linux-wine/gerar-instalador.sh $RAIZ" "apps/pdv/instalador/linux-wine/testar-instalador.sh $RAIZ" \
  'dotnet build tests/GenesisPDV.E2E.Tests --no-restore -c Release' \
  "rodar.sh -c Release --no-build DATABASE_URL=postgres://genesis:genesis_dev@127.0.0.1:5432/genesis_control E2E_LOG_API=$LOGS/e2e-sync/e2e-api.log" \
  "pnpm --dir $RAIZ/apps/api exec tsx test/e2e-pdv/servidor.ts | DATABASE_URL=postgres://genesis:genesis_dev@127.0.0.1:5432/genesis_control" \
  'dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --fail-skips on --minimum-expected-tests 5' \
  "test/e2e-pdv/conferir-compatibilidade.ts" \
  'shellcheck -x -S warning scripts/' "scripts/testar-verificar-local.sh $RAIZ" \
  "apps/pdv/instalador/linux-wine/teste/testar-gerar-instalador.sh $RAIZ" \
  "apps/pdv/instalador/linux-wine/teste/testar-publicar-release.sh $RAIZ" "scripts/testar-acompanhar-implantacao.sh $RAIZ" \
  ".github/scripts/testar-versao-release-pdv.sh $RAIZ"
grep -q '^shellcheck .*infra/producao/vigia/\*\.sh' "$REGISTRO" || falha 'o shellcheck do job imagens não cobre o vigia da implantação'
grep -q '^shellcheck .*scripts/.*apps/pdv/instalador/linux-wine/gerar-instalador\.sh.*linux-wine/teste/testar-publicar-release\.sh' "$REGISTRO" ||
  falha 'o shellcheck do job scripts não cobre os scripts do instalador pelo Wine'
grep -q -- '--network host' "$REGISTRO" && falha 'sem proxy, o build não deveria usar a rede do host'
for j in ts integracao-pg16 integracao-pg18 imagens pdv pdv-formatacao pdv-instalador e2e-sync compatibilidade scripts; do
  [[ $(resultado "$j") == ok ]] || falha "job $j: '$(resultado "$j")' em vez de ok"
  [[ -s $LOGS/$j.log ]] || falha "sem o log do job $j"
done
grep -q '| Job | Resultado | Tempo |' "$T/saida" || falha 'a tabela não saiu na tela'
grep -q 'tudo verde' "$T/saida" || falha 'sem a mensagem final de sucesso'
grep -q 'Não coberto aqui' "$LOGS/resumo.md" || falha 'o resumo não lista o que fica só no Windows'
grep -q 'sem o Wine' "$T/saida" "$LOGS/resumo.md" && falha 'com o Wine instalado, avisou que falta o Wine'
[[ -z $(git -C "$RAIZ" status --porcelain) ]] || falha 'a verificação deixou arquivos na árvore (compose, segredos?)'
grep -q 'dockerd' "$REGISTRO" && falha 'com o Docker no ar, subiu o dockerd'
grep -q 'de-quem-chamou\|192\.0\.2\.1' "$REGISTRO" "$T/saida" && falha 'usou a configuração do ambiente de quem chamou'
confere 'tudo verde: jobs e passos na ordem da CI, variáveis da integração, tabela, saída 0, árvore limpa'

# 1b. Cada integração sozinha (--so) roda o install da CI antes dos testes (recompila o dist do shared).
for j in integracao-pg16 integracao-pg18; do
  rodar "$VL" --so "$j"
  [[ $STATUS == 0 ]] || falha "--so $j saiu com $STATUS"
  em_ordem 'pnpm install --frozen-lockfile' 'pnpm --filter api test:integracao'
done
confere 'integrações sozinhas: pnpm install --frozen-lockfile antes dos testes, como no job da CI'

# 1c. Docker fora do ar: o integracao-pg18 sozinho sobe o dockerd antes do container (não depende do job imagens).
touch "$DUBLE/docker-parado"
rm -f "$DUBLE/dockerd-no-ar"
rodar "$VL" --so integracao-pg18
rm -f "$DUBLE/docker-parado" "$DUBLE/dockerd-no-ar"
[[ $STATUS == 0 && $(resultado integracao-pg18) == ok ]] || falha "Docker parado: saída $STATUS, '$(resultado integracao-pg18)'"
em_ordem 'docker info' 'dockerd' 'docker run -d --rm --name genesis-verificacao-pg18-'
# Numa sessão própria (setsid): o Ctrl+C ou o SIGTERM ao grupo da verificação não derrubam o daemon.
if [[ -r /proc/$$/stat ]]; then
  sessao_dockerd=$(sed -n 's/^dockerd .* | sessao=\([0-9]*\)$/\1/p' "$REGISTRO")
  [[ -n $sessao_dockerd && $sessao_dockerd != "$(awk '{print $6}' /proc/$$/stat)" ]] ||
    falha "o dockerd subiu na sessão da verificação ('$sessao_dockerd'), sem o setsid"
fi
confere 'Docker fora do ar: o integracao-pg18 sobe o dockerd (numa sessão própria) antes do PostgreSQL 18'

# 2. Um job forçado a falhar: tabela com FALHOU, os outros seguem, saída ≠ 0, PostgreSQL 18 removido.
touch "$DUBLE/falhar-pg18"
rodar "$VL"
rm -f "$DUBLE/falhar-pg18"
[[ $STATUS == 1 ]] || falha "com falha forçada saiu com $STATUS (esperado 1)"
[[ $(resultado integracao-pg18) == FALHOU ]] || falha "integracao-pg18: '$(resultado integracao-pg18)'"
for j in ts integracao-pg16 imagens pdv pdv-formatacao pdv-instalador e2e-sync compatibilidade scripts; do
  [[ $(resultado "$j") == ok ]] || falha "job $j depois da falha: '$(resultado "$j")'"
done
grep -q '| integracao-pg18 — .* | FALHOU |' "$T/saida" || falha 'a tabela da tela não mostra o FALHOU'
grep -q 'teste de integração falhou (dublê)' "$T/saida" || falha 'a tela não mostra o fim do log do job que falhou'
em_ordem 'docker run -d --rm --name genesis-verificacao-pg18-' 'docker rm -f genesis-verificacao-pg18-' \
  'docker build -f apps/api/Dockerfile'
confere 'falha forçada na integração do PostgreSQL 18: FALHOU na tabela, demais jobs ok, saída 1, container removido'

# 3. SIGTERM no meio da integração do PostgreSQL 18: o trap remove o container.
touch "$DUBLE/travar-pg18"
rm -f "$DUBLE/travado"
: >"$REGISTRO"
env "${LIMPO[@]}" PATH="$BIN:$PATH" setsid "$VL" --so integracao-pg18 >"$T/saida" 2>&1 &
pid=$!
for _ in $(seq 1 100); do [[ -e $DUBLE/travado ]] && break; sleep 0.1; done
[[ -e $DUBLE/travado ]] || falha 'a integração do PostgreSQL 18 não começou'
kill -TERM -- "-$pid"
STATUS=0
wait "$pid" || STATUS=$?
rm -f "$DUBLE/travar-pg18"
[[ $STATUS == 143 ]] || falha "SIGTERM saiu com $STATUS (esperado 143)"
grep -q '^docker rm -f genesis-verificacao-pg18-' "$REGISTRO" || falha 'o container do PostgreSQL 18 ficou para trás'
confere 'SIGTERM durante os testes: saída 143 e o container do PostgreSQL 18 removido pelo trap'

# 3b. SIGTERM só ao PID do script (`kill <pid>`, não ao grupo): o trap não espera o fim do passo; encerra a árvore
#     dele (o sleep do dublê) e remove o container na hora.
touch "$DUBLE/travar-pg18"
rm -f "$DUBLE/travado"
: >"$REGISTRO"
env "${LIMPO[@]}" PATH="$BIN:$PATH" "$VL" --so integracao-pg18 >"$T/saida" 2>&1 &
pid=$!
for _ in $(seq 1 100); do [[ -s $DUBLE/travado ]] && break; sleep 0.1; done
[[ -s $DUBLE/travado ]] || falha 'a integração do PostgreSQL 18 não começou'
neto=$(<"$DUBLE/travado")
kill -TERM "$pid"
for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
kill -0 "$pid" 2>/dev/null && falha 'com o SIGTERM só no script, ele esperou o fim do passo'
STATUS=0
wait "$pid" || STATUS=$?
rm -f "$DUBLE/travar-pg18"
[[ $STATUS == 143 ]] || falha "SIGTERM só no script saiu com $STATUS (esperado 143)"
grep -q '^docker rm -f genesis-verificacao-pg18-' "$REGISTRO" || falha 'o container do PostgreSQL 18 ficou para trás'
for _ in $(seq 1 50); do kill -0 "$neto" 2>/dev/null || break; sleep 0.1; done
if kill -0 "$neto" 2>/dev/null; then
  kill "$neto" 2>/dev/null || true
  falha 'o processo do passo (sleep do dublê) sobreviveu ao trap'
fi
confere 'SIGTERM só no script: sai na hora com 143, encerra a árvore do passo e remove o container'

# 3c. Sobra de uma verificação morta (PID que não existe mais) sai antes do container novo; a de um PID vivo, não,
#     nem a de um PID que o kill -0 não alcança mas existe (verificação viva de outro usuário: o ps -p a acha).
touch "$DUBLE/sobra"
export PID_VIVO=$$ # o deste teste, vivo durante a verificação
echo 999999998 >"$DUBLE/ps-vivos"
rodar "$VL" --so integracao-pg18
rm -f "$DUBLE/sobra" "$DUBLE/ps-vivos"
[[ $STATUS == 0 ]] || falha "com sobra de container saiu com $STATUS"
em_ordem 'docker rm -f genesis-verificacao-pg18-999999999' 'docker run -d --rm --name genesis-verificacao-pg18-'
grep -q '^docker rm -f genesis-verificacao-pg18-999999998' "$REGISTRO" && falha 'removeu o container de outro usuário vivo'
[[ $(grep -c '^docker rm -f ' "$REGISTRO") == 2 ]] || falha 'removeu container de verificação viva (ou não removeu o novo)'
confere 'sobra de verificação morta removida antes do PostgreSQL 18 novo; a de um PID vivo (inclusive de outro usuário) fica'

# 4. Schema Drizzle alterado sem migração: o job ts falha no passo e para ali.
touch "$DUBLE/drizzle-novo"
rodar "$VL" --so ts
rm -f "$DUBLE/drizzle-novo" "$RAIZ/apps/api/drizzle/empresa/0001_novo.sql"
[[ $STATUS == 1 && $(resultado ts) == FALHOU ]] || falha "drizzle: saída $STATUS, ts '$(resultado ts)'"
grep -q 'Schema Drizzle alterado sem migração' "$LOGS/ts.log" || falha 'o log do ts não explica a falha do Drizzle'
grep -q 'verificar:esquema-pdv' "$REGISTRO" && falha 'o ts seguiu depois do passo que falhou'
confere 'Drizzle: migração gerada na verificação reprova o ts (e o job para no passo)'

# 5. Atrás do proxy: rede do host, proxy nos build-args e as bases derivadas com o certificado.
echo 'certificado' >"$T/ca.crt"
: >"$REGISTRO"
STATUS=0
env "${LIMPO[@]}" PATH="$BIN:$PATH" HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=registro.exemplo VERIFICAR_CA="$T/ca.crt" \
  "$VL" --so imagens >"$T/saida" 2>&1 || STATUS=$?
[[ $STATUS == 0 ]] || falha "imagens atrás do proxy saiu com $STATUS"
em_ordem 'docker build -q --build-arg BASE=node:22-teste -t genesis-verificacao-base-node:local' \
  'docker build -q --build-arg BASE=alpine:teste -t genesis-verificacao-base-alpine:local' \
  'docker build --network host --build-arg HTTPS_PROXY=http://127.0.0.1:9 --build-arg https_proxy=http://127.0.0.1:9 --build-arg NO_PROXY=registro.exemplo --build-arg no_proxy=registro.exemplo --build-arg IMAGEM_NODE=genesis-verificacao-base-node:local -f apps/api/Dockerfile' \
  'docker build --network host --build-arg HTTPS_PROXY=http://127.0.0.1:9 --build-arg https_proxy=http://127.0.0.1:9 --build-arg NO_PROXY=registro.exemplo --build-arg no_proxy=registro.exemplo --build-arg IMAGEM_ALPINE=genesis-verificacao-base-alpine:local -f infra/producao/backup/Dockerfile'
confere 'proxy da sessão: --network host, proxy nos build-args e IMAGEM_NODE/IMAGEM_ALPINE com o certificado'

# 6. --so e --pular; opção e job desconhecidos saem com 2 sem rodar nada.
rodar "$VL" --so pdv-formatacao,scripts
[[ $STATUS == 0 && $(resultado pdv-formatacao) == ok && $(resultado scripts) == ok ]] || falha '--so não rodou os pedidos'
[[ $(resultado ts) == 'pulado (fora do --so)' ]] || falha "--so: ts '$(resultado ts)'"
grep -q '^pnpm' "$REGISTRO" && falha '--so pdv-formatacao,scripts chamou o pnpm'
rodar "$VL" --pular ts,imagens,e2e-sync,integracao-pg16,integracao-pg18
[[ $STATUS == 0 && $(resultado imagens) == 'pulado (--pular)' && $(resultado pdv) == ok ]] || falha '--pular'
grep -q '^docker' "$REGISTRO" && falha '--pular imagens,integracao-pg18 chamou o docker'
for args in '--so ts,inexistente' '--pular nada' '--desconhecida' '--so' '--mudancas'; do
  # shellcheck disable=SC2086 # os argumentos de propósito separados
  rodar "$VL" $args
  [[ $STATUS == 2 ]] || falha "'$args' saiu com $STATUS (esperado 2)"
  [[ -s $REGISTRO ]] && falha "'$args' rodou algum comando"
done
confere '--so e --pular; opção ou job desconhecido sai com 2 sem rodar nada'

# 7. --mudancas: o mudancas.sh recebe a base e um commit com a árvore de trabalho (o arquivo não commitado está nele);
#    só os jobs das saídas "true" rodam, o "scripts" roda sempre.
echo novo >"$RAIZ/nao-commitado.txt"
printf 'ts=false\npdv=true\nimagens=false\ne2e=false\n' >"$DUBLE/mudancas"
rodar "$VL" --mudancas HEAD
[[ $STATUS == 0 ]] || falha "--mudancas saiu com $STATUS"
read -r _ base ponta < <(grep '^mudancas.sh ' "$REGISTRO")
[[ $base == HEAD ]] || falha "--mudancas passou a base '$base'"
[[ $(git -C "$RAIZ" cat-file -t "$ponta") == commit ]] || falha "a ponta '$ponta' não é um commit"
[[ $(git -C "$RAIZ" show "$ponta:nao-commitado.txt") == novo ]] || falha 'a ponta não tem o arquivo não commitado'
[[ $(git -C "$RAIZ" rev-parse HEAD) == $(git -C "$RAIZ" rev-parse main) ]] || falha 'o --mudancas mexeu no HEAD'
[[ $(git -C "$RAIZ" status --porcelain) == '?? nao-commitado.txt' ]] || falha 'o --mudancas mexeu no índice'
for j in pdv pdv-formatacao pdv-instalador scripts; do
  [[ $(resultado "$j") == ok ]] || falha "--mudancas: $j '$(resultado "$j")'"
done
for j in ts integracao-pg16 integracao-pg18 imagens e2e-sync compatibilidade; do
  [[ $(resultado "$j") == 'pulado (sem mudanças)' ]] || falha "--mudancas: $j '$(resultado "$j")'"
done
rm -f "$RAIZ/nao-commitado.txt"
# Só a saída e2e (o que muda na API, nas migrações ou no shared a liga): o e2e-sync e a matriz de compatibilidade rodam.
printf 'ts=false\npdv=false\nimagens=false\ne2e=true\n' >"$DUBLE/mudancas"
rodar "$VL" --mudancas HEAD
[[ $STATUS == 0 ]] || falha "--mudancas só com o e2e saiu com $STATUS"
for j in e2e-sync compatibilidade scripts; do
  [[ $(resultado "$j") == ok ]] || falha "--mudancas e2e: $j '$(resultado "$j")'"
done
for j in ts integracao-pg16 integracao-pg18 imagens pdv pdv-formatacao pdv-instalador; do
  [[ $(resultado "$j") == 'pulado (sem mudanças)' ]] || falha "--mudancas e2e: $j '$(resultado "$j")'"
done
rodar "$VL" --mudancas nao-existe
[[ $STATUS == 2 ]] || falha "--mudancas com base inexistente saiu com $STATUS"
confere '--mudancas: árvore de trabalho num commit solto (sem mexer no HEAD nem no índice), jobs pela saída do mudancas.sh'

# 8. Sem o Wine: o pdv-instalador sai da rodada como pulado, com o aviso na tela e no resumo, e a rodada fica verde.
touch "$DUBLE/sem-wine"
rodar "$VL" --so pdv-instalador,scripts
rm -f "$DUBLE/sem-wine"
[[ $STATUS == 0 ]] || falha "sem o Wine saiu com $STATUS"
[[ $(resultado pdv-instalador) == 'pulado (sem o Wine)' ]] || falha "sem o Wine: pdv-instalador '$(resultado pdv-instalador)'"
grep -q 'aviso: pdv-instalador pulado: o Wine não está instalado' "$T/saida" || falha 'sem o aviso do Wine na tela'
grep -q 'o Wine não está instalado' "$LOGS/resumo.md" || falha 'sem o aviso do Wine no resumo'
grep -q '^apps/pdv/instalador/linux-wine/\(gerar\|testar\)-instalador\.sh ' "$REGISTRO" && falha 'sem o Wine, rodou o instalador'
[[ $(resultado scripts) == ok ]] || falha 'sem o Wine, o job scripts não rodou'
confere 'sem o Wine: pdv-instalador pulado com o aviso (tela e resumo), rodada verde'

# 9. Matriz de compatibilidade: cada tag da lista, na ordem, com a API desta árvore no PostgreSQL 16 e o e2e DA TAG
#    (extraído num diretório temporário), conferida pela versão; a API (o dublê) sai no fim de cada tag.
rm -f "$DUBLE/apis"
rodar "$VL" --so compatibilidade
[[ $STATUS == 0 && $(resultado compatibilidade) == ok ]] || falha "compatibilidade: saída $STATUS, '$(resultado compatibilidade)'"
[[ $(grep -c 'test/e2e-pdv/servidor.ts | DATABASE_URL=postgres://genesis:genesis_dev@127.0.0.1:5432/genesis_control' "$REGISTRO") == "${#TAGS_COMPAT[@]}" ]] ||
  falha 'a API do e2e não subiu uma vez por tag, no PostgreSQL 16'
[[ $(grep -c '^dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --fail-skips on --minimum-expected-tests 5 \(--filter-not-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests --filter-not-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests \)\?--filter-not-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests | cwd=.*/apps/pdv TETO= E2E=http://127.0.0.1:3397/ CONTROLE= ENSAIO=' "$REGISTRO") == "${#TAGS_COMPAT[@]}" ]] ||
  falha 'o e2e da tag não rodou uma vez por tag (no apps/pdv extraído, contra a API do e2e)'
# O DoisCaixasE2ETests da tag (o da 0.17.0 espera o preço semeado, que o PontaAPontaTests muda): uma rodada só dele
# por tag, contra a mesma API, antes do resto do roteiro daquela tag.
[[ $(grep -c '^dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --fail-skips on --minimum-expected-tests 1 --filter-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests | cwd=.*/apps/pdv TETO= E2E=http://127.0.0.1:3397/ CONTROLE= ENSAIO=' "$REGISTRO") == "${#TAGS_COMPAT[@]}" ]] ||
  falha 'o DoisCaixasE2ETests não rodou sozinho uma vez por tag'
ordem_dois=$(sed -n 's/^dotnet test .*--minimum-expected-tests 1 --filter-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests .*/dois/p; s/^dotnet test .*--minimum-expected-tests 5 .*/roteiro/p' "$REGISTRO" | tr '\n' ' ')
[[ $ordem_dois == "$(printf 'dois roteiro %.0s' "${TAGS_COMPAT[@]}")" ]] ||
  falha "o DoisCaixasE2ETests não rodou antes do roteiro de cada tag: $ordem_dois"
# O ensaio do banco restaurado só na tag da matriz que está na lista dele (9.1.0): o roteiro da tag sem a classe do
# ensaio, a conferência e, depois, só o ensaio, sem compilar de novo e com o controle na porta da API - 1 (a 3398 é a do
# ensaio do piloto), subido só nessa tag (nas outras, o servidor.ts recebe a variável vazia e não o liga).
[[ $(grep -c 'ENSAIO=sim$' "$REGISTRO") == 4 && $(grep -c '^dotnet .*EnsaioRestauracaoTests' "$REGISTRO") == 2 &&
  $(grep -c '^dotnet .*EnsaioMigracaoTests' "$REGISTRO") == 2 ]] ||
  falha 'os ensaios não entraram só na tag da lista deles (os .cs copiados e as quatro rodadas do dotnet)'
n_linha() { { grep -n -- "$1" "$REGISTRO" || true; } | head -n 1 | cut -d: -f1; }
ordem_ensaio=("$(n_linha '^dotnet test .* --minimum-expected-tests 5 --filter-not-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests --filter-not-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests --filter-not-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests |')"
  "$(n_linha 'conferir-compatibilidade\.ts [^ ]* 9\.1\.0 ')"
  "$(n_linha '^dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --no-build --fail-skips on --minimum-expected-tests 1 --filter-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests |')"
  "$(n_linha '^dotnet test --project tests/GenesisPDV.E2E.Tests -c Release --no-build --fail-skips on --minimum-expected-tests 1 --filter-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests |')"
  "$(n_linha 'conferir-compatibilidade\.ts [^ ]* 9\.1\.2 ')")
for i in 1 2 3 4; do
  [[ -n ${ordem_ensaio[i - 1]} && -n ${ordem_ensaio[i]} ]] && ((ordem_ensaio[i - 1] < ordem_ensaio[i])) ||
    falha "os ensaios fora da ordem (roteiro da tag, conferência, restauração, migração, a tag seguinte): ${ordem_ensaio[*]}"
done
grep -q '^dotnet .*--filter-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests | cwd=.*/apps/pdv TETO= E2E=http://127.0.0.1:3397/ CONTROLE=http://127.0.0.1:3396/ ENSAIO=sim$' "$REGISTRO" ||
  falha 'o ensaio do banco restaurado não recebeu a API e o controle do e2e'
grep -q '^dotnet .*--filter-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests | cwd=.*/apps/pdv TETO= E2E=http://127.0.0.1:3397/ CONTROLE=http://127.0.0.1:3396/ ENSAIO=sim$' "$REGISTRO" ||
  falha 'o ensaio da migração não recebeu a API e o controle do e2e'
[[ $(grep '^api do e2e | ' "$REGISTRO" | tr '\n' ' ') == 'api do e2e | CONTROLE= api do e2e | CONTROLE=3396 api do e2e | CONTROLE= ' ]] ||
  falha "o controle do ensaio não subiu só na tag do ensaio: $(grep '^api do e2e | ' "$REGISTRO" | tr '\n' ' ')"
grep -q 'compatibilidade: pdv-v9.1.0: ok, quitadas por_venda (com os ensaios do banco restaurado e da migração)' "$LOGS/compatibilidade.log" ||
  falha 'o resumo não diz que a tag rodou os ensaios do banco restaurado e da migração'
grep -q "^dotnet .* | cwd=$RAIZ/" "$REGISTRO" && falha 'a matriz rodou o PDV desta árvore, e não o da tag'
esperado=()
for tag in "${TAGS_COMPAT[@]}"; do esperado+=("conferir-compatibilidade.ts" "${tag#pdv-v}"); done
[[ $(sed -n 's/^pnpm .*conferir-compatibilidade\.ts [^ ]* \([0-9.]*\) .*/conferir-compatibilidade.ts \1/p' "$REGISTRO" | tr '\n' ' ') == "$(printf '%s %s ' "${esperado[@]}")" ]] ||
  falha "a conferência não seguiu as tags da lista (${TAGS_COMPAT[*]})"
while read -r api; do kill -0 "$api" 2>/dev/null && falha "a API do e2e (dublê, PID $api) ficou no ar"; done <"$DUBLE/apis"
grep -q "compatibilidade: ${TAGS_COMPAT[-1]}: ok" "$LOGS/compatibilidade.log" || falha 'o log do job não traz o resumo por tag'
# A consolidação das quitadas alterna pela posição na lista (F4-B16): por_sessao, por_venda, por_sessao.
grep -q 'compatibilidade: pdv-v9.0.0: ok, quitadas por_sessao$' "$LOGS/compatibilidade.log" &&
  grep -q 'compatibilidade: pdv-v9.1.2: ok, quitadas por_sessao$' "$LOGS/compatibilidade.log" ||
  falha 'o resumo não alterna a consolidação das quitadas pelas tags'
confere "compatibilidade: as tags do tags-compatibilidade.txt (${TAGS_COMPAT[*]}; a lista de verdade com ${#TAGS_REAIS[@]} tag(s) no formato), na ordem, contra a API desta árvore, e os ensaios do banco restaurado e da migração só na 9.1.0"

# 9b. Uma tag da lista ausente no clone: o job falha antes de subir a API, e a tela mostra o `git fetch` que a traz.
git -C "$RAIZ" tag -d "${TAGS_COMPAT[-1]}" >/dev/null
rodar "$VL" --so compatibilidade
git -C "$RAIZ" tag "${TAGS_COMPAT[-1]}"
[[ $STATUS == 1 && $(resultado compatibilidade) == FALHOU ]] || falha "tag ausente: saída $STATUS, '$(resultado compatibilidade)'"
grep -q "git fetch origin tag ${TAGS_COMPAT[-1]}\$" "$T/saida" || falha 'tag ausente: a tela não mostra o git fetch que a traz'
grep -q 'servidor.ts\|^dotnet\|conferir-compatibilidade' "$REGISTRO" && falha 'tag ausente: a matriz subiu a API ou rodou o PDV de alguma tag'
grep -q 'pulado' <<<"$(resultado compatibilidade)" && falha 'tag ausente saiu como pulado'
confere 'compatibilidade: tag ausente no clone reprova o job sem subir nada, com o git fetch na tela'

# 9c. O ensaio do banco restaurado que falha (ou sai pulado: o --fail-skips on o reprova igual) reprova a tag dele, com
#     o fim do log da API na tela; a tag seguinte roda, e nenhuma API fica no ar.
rm -f "$DUBLE/apis"
touch "$DUBLE/falhar-ensaio"
rodar "$VL" --so compatibilidade
rm -f "$DUBLE/falhar-ensaio"
[[ $STATUS == 1 && $(resultado compatibilidade) == FALHOU ]] || falha "ensaio que falha: saída $STATUS, '$(resultado compatibilidade)'"
grep -q 'compatibilidade: pdv-v9.1.0: FALHOU (quitadas por_venda)$' "$LOGS/compatibilidade.log" || falha 'ensaio que falha: o resumo não reprova a tag dele'
grep -q 'compatibilidade: pdv-v9.0.0: ok, quitadas por_sessao$' "$LOGS/compatibilidade.log" &&
  grep -q 'compatibilidade: pdv-v9.1.2: ok, quitadas por_sessao$' "$LOGS/compatibilidade.log" || falha 'ensaio que falha: as outras tags não saíram ok'
grep -q 'ensaio do banco restaurado falhou (dublê)' "$LOGS/compatibilidade.log" &&
  grep -q 'Últimas linhas do log da API' "$LOGS/compatibilidade.log" || falha 'ensaio que falha: sem a saída do teste e o fim do log da API'
grep -q 'conferir-compatibilidade\.ts [^ ]* 9\.1\.2 ' "$REGISTRO" || falha 'ensaio que falha: a tag seguinte não rodou'
grep -q -- '--filter-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests' "$REGISTRO" &&
  falha 'ensaio que falha: o ensaio da migração rodou depois do da restauração que falhou'
while read -r api; do kill -0 "$api" 2>/dev/null && falha "ensaio que falha: a API do e2e (dublê, PID $api) ficou no ar"; done <"$DUBLE/apis"
confere 'compatibilidade: o ensaio que falha reprova a tag dele (FALHOU, com o log da API), e a tag seguinte roda'

# 9c'. Só o ensaio da migração (F3-B67) que falha: a tag dele sai FALHOU depois do ensaio da restauração, e a tag
#      seguinte roda.
rm -f "$DUBLE/apis"
touch "$DUBLE/falhar-ensaio-migracao"
rodar "$VL" --so compatibilidade
rm -f "$DUBLE/falhar-ensaio-migracao"
[[ $STATUS == 1 && $(resultado compatibilidade) == FALHOU ]] || falha "ensaio da migração que falha: saída $STATUS, '$(resultado compatibilidade)'"
grep -q 'compatibilidade: pdv-v9.1.0: FALHOU (quitadas por_venda)$' "$LOGS/compatibilidade.log" || falha 'ensaio da migração que falha: o resumo não reprova a tag dele'
grep -q 'ensaio da migração falhou (dublê)' "$LOGS/compatibilidade.log" || falha 'ensaio da migração que falha: sem a saída do teste'
grep -q -- '--filter-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests' "$REGISTRO" ||
  falha 'ensaio da migração que falha: o da restauração não rodou antes'
grep -q 'conferir-compatibilidade\.ts [^ ]* 9\.1\.2 ' "$REGISTRO" || falha 'ensaio da migração que falha: a tag seguinte não rodou'
while read -r api; do kill -0 "$api" 2>/dev/null && falha "ensaio da migração que falha: a API do e2e (dublê, PID $api) ficou no ar"; done <"$DUBLE/apis"
confere 'compatibilidade: o ensaio da migração que falha reprova a tag dele, e a tag seguinte roda'

# 9d. O roteiro da tag do ensaio que falha: a tag sai FALHOU sem a conferência nem o ensaio (ele troca o banco de uma
#     API que já reprovou), e a tag seguinte roda.
touch "$DUBLE/falhar-roteiro"
rodar "$VL" --so compatibilidade
rm -f "$DUBLE/falhar-roteiro"
[[ $STATUS == 1 && $(resultado compatibilidade) == FALHOU ]] || falha "roteiro que falha: saída $STATUS, '$(resultado compatibilidade)'"
grep -q 'compatibilidade: pdv-v9.1.0: FALHOU (quitadas por_venda)$' "$LOGS/compatibilidade.log" || falha 'roteiro que falha: o resumo não reprova a tag'
grep -q -- '--filter-class GenesisPDV.E2E.Tests.Ensaio' "$REGISTRO" && falha 'roteiro que falha: o ensaio rodou mesmo assim'
grep -q 'conferir-compatibilidade\.ts [^ ]* 9\.1\.0 ' "$REGISTRO" && falha 'roteiro que falha: a conferência rodou mesmo assim'
grep -q 'conferir-compatibilidade\.ts [^ ]* 9\.1\.2 ' "$REGISTRO" || falha 'roteiro que falha: a tag seguinte não rodou'
confere 'compatibilidade: o roteiro da tag que falha a reprova sem rodar a conferência nem o ensaio'

# 9d'. A rodada do DoisCaixasE2ETests que falha reprova todas as tags (o dublê falha em cada uma) sem rodar o resto do
#      roteiro, a conferência nem o ensaio de nenhuma, e nenhuma API fica no ar.
rm -f "$DUBLE/apis"
touch "$DUBLE/falhar-dois-caixas"
rodar "$VL" --so compatibilidade
rm -f "$DUBLE/falhar-dois-caixas"
[[ $STATUS == 1 && $(resultado compatibilidade) == FALHOU ]] || falha "dois caixas que falha: saída $STATUS, '$(resultado compatibilidade)'"
grep -q 'compatibilidade: pdv-v9.0.0: FALHOU (quitadas por_sessao)$' "$LOGS/compatibilidade.log" &&
  grep -q 'compatibilidade: pdv-v9.1.2: FALHOU (quitadas por_sessao)$' "$LOGS/compatibilidade.log" ||
  falha 'dois caixas que falha: o resumo não reprova as tags'
grep -q 'dois caixas falhou (dublê)' "$LOGS/compatibilidade.log" || falha 'dois caixas que falha: sem a saída do teste'
grep -q -- '--minimum-expected-tests 5' "$REGISTRO" && falha 'dois caixas que falha: o resto do roteiro rodou mesmo assim'
grep -q 'conferir-compatibilidade\.ts\|--filter-class GenesisPDV.E2E.Tests.Ensaio' "$REGISTRO" &&
  falha 'dois caixas que falha: a conferência ou o ensaio rodou mesmo assim'
[[ $(grep -c -- '--filter-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests' "$REGISTRO") == "${#TAGS_COMPAT[@]}" ]] ||
  falha 'dois caixas que falha: as tags seguintes não rodaram'
while read -r api; do kill -0 "$api" 2>/dev/null && falha "dois caixas que falha: a API do e2e (dublê, PID $api) ficou no ar"; done <"$DUBLE/apis"
confere 'compatibilidade: o DoisCaixasE2ETests que falha reprova a tag sem rodar o resto do roteiro, e a tag seguinte roda'

# 9e. A lista do ensaio conferida, pelo compatibilidade.sh direto: com a matriz padrão, a tag do ensaio fora dela (saiu
#     da matriz, digitada errado) e a fora do formato saem com 2, sem subir a API; com tags na linha de comando, a de
#     fora só não roda. As opções do `--` vão só para o roteiro da tag, não para a rodada do ensaio. Sem a lista, 2.
CS="$RAIZ/apps/api/test/e2e-pdv/compatibilidade.sh"
printf 'pdv-v9.1.0\npdv-v8.0.0 # saiu da matriz\n' >"$LISTA_ENSAIO"
rodar "$CS"
[[ $STATUS == 2 ]] || falha "tag do ensaio fora da matriz padrão: saída $STATUS (esperado 2)"
grep -q 'a tag pdv-v8.0.0 do ensaio .* não está em .*tags-compatibilidade.txt' "$T/saida" || falha 'tag do ensaio fora da matriz: sem a explicação'
grep -q 'servidor.ts\|^dotnet' "$REGISTRO" && falha 'tag do ensaio fora da matriz: subiu a API ou rodou o PDV'
rodar "$CS" pdv-v9.0.0 pdv-v9.1.0 -- --opcao-do-roteiro
[[ $STATUS == 0 ]] || falha "tags na linha de comando com a do ensaio fora delas: saída $STATUS"
grep -q 'compatibilidade: pdv-v9.1.0: ok, quitadas por_venda (com os ensaios do banco restaurado e da migração)' "$T/saida" || falha 'tags na linha de comando: a 9.1.0 sem o ensaio'
# Com opções no `--` (repetir um teste), o roteiro roda inteiro, sem a rodada separada dos dois caixas.
grep -q -- '--filter-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests\|--filter-not-class GenesisPDV.E2E.Tests.DoisCaixasE2ETests' "$REGISTRO" &&
  falha 'com opções no --, o DoisCaixasE2ETests rodou separado'
[[ $(grep -c '^dotnet .*--filter-not-class GenesisPDV.E2E.Tests.EnsaioRestauracaoTests --filter-not-class GenesisPDV.E2E.Tests.EnsaioMigracaoTests --opcao-do-roteiro |' "$REGISTRO") == 1 ]] ||
  falha 'as opções do -- não foram para o roteiro da tag do ensaio'
grep -q '^dotnet .*--filter-class .*--opcao-do-roteiro' "$REGISTRO" && falha 'as opções do -- foram também para a rodada do ensaio'
printf 'pdv-v9.1.O\n' >"$LISTA_ENSAIO"
rodar "$CS" pdv-v9.1.0
[[ $STATUS == 2 ]] && grep -q 'tag inválida em .*tags.txt: pdv-v9.1.O' "$T/saida" || falha "tag do ensaio fora do formato: saída $STATUS"
grep -q 'servidor.ts\|^dotnet' "$REGISTRO" && falha 'tag do ensaio fora do formato: subiu a API ou rodou o PDV'
rm -f "$LISTA_ENSAIO"
rodar "$CS"
[[ $STATUS == 2 ]] && grep -q 'sem a lista do ensaio' "$T/saida" || falha "sem a lista do ensaio: saída $STATUS"
grep -q 'servidor.ts\|^dotnet' "$REGISTRO" && falha 'sem a lista do ensaio: subiu a API ou rodou o PDV'
printf '# ensaio do teste\npdv-v9.1.0 # da matriz\n' >"$LISTA_ENSAIO"
confere 'compatibilidade: a lista do ensaio conferida (fora da matriz padrão, fora do formato e ausente saem com 2) e as opções do -- só no roteiro'

[[ ! -e $VERIFICACAO_LOCAL_LOGS ]] || falha 'uma rodada escreveu na pasta de logs de quem chamou (VERIFICACAO_LOCAL_LOGS)'
confere 'nenhuma rodada usou VERIFICACAO_LOCAL_LOGS, VERIFICAR_PG16_URL, o mudancas.sh nem a imagem de quem chamou'

echo 'verificar-local.sh: todos os testes passaram'
