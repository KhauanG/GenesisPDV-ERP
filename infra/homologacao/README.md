# Homologação e cargas no limite da produção (F3-B66)

Roteiros **opcionais** (D106 = A, D267: não seguram o PR) para o servidor da Oracle que o dono ofereceu como
homologação, e o das cargas do F3-B66 no limite da produção, que roda também na sessão. Nada aqui toca a produção:
nenhum segredo de produção, nenhum dado real (só a empresa de teste com CNPJ de teste) e nenhuma porta pública do
banco. README da API › decisão 301.

| Roteiro | Onde roda | O que faz |
|---|---|---|
| `carga-no-limite.sh [pull\|push\|push-candidatos\|todas] [-- opções]` | na sessão ou no servidor (Docker) | sobe um `postgres:18` com a memória e os parâmetros do `genesis-postgres` (512 MB, `shared_buffers` 128 MB, `effective_cache_size` 256 MB, `work_mem` 4 MB, `maintenance_work_mem` 64 MB, 100 conexões) só no `127.0.0.1`, roda as cargas `carga:pull-catalogo` e `carga:push-offline` (a última também com os índices candidatos do pull, `--com-candidatos`) e remove o container no fim, mesmo com falha ou Ctrl+C; os resultados ficam em `.verificacao-local/carga-*.json` |
| `montar-ambiente.sh <nome do ERP> <nome da API> [branch]` | no servidor da Oracle, com `sudo` | busca o branch em `/opt/genesis-homolog`, gera ali os segredos (`homolog.env` e `homolog-postgres.env`, 600, ignorados pelo Git), constrói as imagens da API e do ERP, sobe o PostgreSQL 18 no mesmo limite (sem porta publicada), roda as migrações, cria a empresa de teste uma vez (a senha provisória do administrador aparece só no terminal do servidor) e põe o ERP e a API no ar com TLS pelo Caddy (`docker-compose.yml` e `Caddyfile` desta pasta) |
| `rodar-homologacao.sh [branch]` | no servidor da Oracle | busca o branch numa pasta própria (`~/genesis-verificacao`), roda os jobs Linux da API e do ERP do `scripts/verificar-local.sh` (`ts`, `integracao-pg18`, `imagens`), as cargas no limite e o teste de dois caixas do F3-B70 (quando o branch o tiver) e imprime **só a tabela** de resultado, para colar no chat; os logs ficam no servidor (os dos passos em `~/genesis-verificacao/.verificacao-local/homologacao/`, os dos jobs em `~/genesis-verificacao/.verificacao-local/`). Antes de começar, confere o Docker com permissão para o usuário, o `shellcheck` e o `pnpm`, e para com o motivo se faltar algum |

## Passo a passo no servidor da Oracle (para o dono)

1. Aponte dois nomes novos (ex.: `homolog-erp.<domínio>` e `homolog-api.<domínio>`) para o IP público do servidor no
   DNS e libere as portas 80 e 443 na rede da Oracle (a lista de segurança da VCN e o firewall do Ubuntu).
2. No terminal do servidor (uma vez): `sudo apt-get install -y docker.io docker-compose-v2 git jq shellcheck` e
   `sudo usermod -aG docker $USER` (põe o seu usuário no grupo `docker`, para a verificação do passo 4 usar o Docker
   sem `sudo`). **Saia e entre de novo** no terminal do servidor para o grupo valer (confira com `docker info`, que
   tem de responder sem "permission denied").
3. Baixe o roteiro e rode: `sudo bash montar-ambiente.sh homolog-erp.<domínio> homolog-api.<domínio> claude/fase3-pr30`.
   No fim ele diz os dois endereços; a senha provisória da empresa de teste aparece uma vez, só ali (não cole no chat).
4. Para a verificação: instale o Node 22 e rode `sudo corepack enable` (uma vez; liga o `pnpm`), e depois, **sem**
   `sudo`, `bash rodar-homologacao.sh claude/fase3-pr30`. Copie e cole no chat **só a tabela** que ele imprime. Se
   ele parar antes com uma frase (falta o Docker, o `shellcheck` ou o `pnpm`), é o passo 2 ou este que faltou.

Para atualizar o ambiente para outro branch, rode o passo 3 de novo (os segredos e o banco ficam). Para começar do
zero: `cd /opt/genesis-homolog/infra/homologacao && sudo env ERP_DOMINIO=x API_DOMINIO=x docker compose down -v` (o
compose confere os dois nomes em qualquer comando, até no `down`; ali o valor não importa) e apague os dois `.env` da
pasta.
Diferenças da produção, de propósito: o banco entra com o usuário `genesis` como dono do cluster (na VPS ele não é
superusuário), sem RustFS (sem fotos, XMLs e exportações), sem backup e sem e-mail.
