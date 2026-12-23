#!/bin/sh
# Teste local da stack, o "Cloud SQL de mentira" do ensaio da migração (docker-compose.teste-cloudsql.yml): cria o
# usuário `genesis` com os privilégios do Cloud SQL (cloudsqlsuperuser: CREATEDB e CREATEROLE, sem SUPERUSER). O
# genesis_control NÃO é criado aqui: a migração do controle da versão antiga cria, como em produção.
set -eu
psql -v ON_ERROR_STOP=1 -v senha="$GENESIS_SENHA_TESTE" --username "$POSTGRES_USER" --dbname postgres <<'SQL'
create role genesis login createdb createrole password :'senha';
SQL
