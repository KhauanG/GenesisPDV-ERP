# ERP web – GenesisPDV & ERP

Aplicação web do ERP (React + Vite + TypeScript + Mantine, ADR-10) e o **painel da plataforma** em `/plataforma`
(mesmo build, sessão e token próprios, ERP 19.1). Entrega da **Fase 0** do roadmap: base de navegação, login e os
componentes genéricos usados por todas as telas das fases seguintes.

## O que tem aqui

| Área | Onde | Referência |
|---|---|---|
| Login (código da empresa + usuário + senha, "lembrar código"), troca obrigatória da senha provisória, trocar senha, sair | `src/paginas/Login.tsx`, `TrocarSenha.tsx`, `Sair.tsx` | ERP 4.1, 4.2, 4.4 |
| Sessão: token de acesso **só em memória**, refresh pelo cookie `httpOnly` (renovação 1 min antes de vencer e num 401, uma só por vez e serializada entre abas com Web Locks), 401 → login com `?voltar=`, 403 `TROCA_SENHA_OBRIGATORIA` → troca de senha, "Sair" propagado às outras abas (BroadcastChannel) | `src/api/http.ts`, `src/auth/sessao.tsx`, `src/auth/RotaProtegida.tsx` | ERP 4.1 |
| Layout: cabeçalho (empresa, ambiente, loja de contexto, tema claro/escuro, menu do usuário), menu lateral recolhível com a árvore completa do ERP 5.4, trilha, versão | `src/layout/Layout.tsx`, `src/menu.ts` | ERP 5.1, 5.2, 5.4 |
| Menu por permissão: item sem a permissão de acesso some; grupo vazio some; rota digitada sem permissão mostra "Sem permissão"; telas ainda não entregues mostram "Em construção · Fase N" | `src/menu.ts`, `src/rotas.tsx`, `src/paginas/EmConstrucao.tsx` | ERP 2.2, 5.1 |
| `<Listagem>`: filtros, página, tamanho e ordenação na URL; ordenação no servidor (asc → desc → padrão); 20/25/35/50/Todos (aviso acima de 5.000) lembrado no `localStorage`; Primeiro/Ant./Próx./Último; clique na 1ª coluna ou na linha (Ctrl+clique = nova aba; ↑↓ e Enter pelo teclado); Novo só com `<recurso>.criar`; **Exportar** Excel (.xlsx) ou CSV pela API (`GET /api/<recurso>/exportar?formato=&<filtros>&ordenar=`, ERP 1.8) com `<recurso>.exportar` ou `relatorios.exportar`; vazio, carregando (esqueleto, mantém a página anterior) e erro com "Tentar novamente"; cartões abaixo de 768 px; filtros `loja` pré-preenchidos com a loja de contexto | `src/componentes/listagem/Listagem.tsx` | ERP 3.1 |
| `<FormularioEntidade>`: cabeçalho (título, Cód., situação, última alteração e autor), abas ou acordeão com marcador de erro, Salvar (Ctrl+S), Voltar (Esc, restaura os filtros da listagem), Novo, Excluir com confirmação, **Histórico** (gaveta com a trilha de `GET /api/auditoria`), aviso de 409 "alterado por outro usuário" com Recarregar, confirmação ao sair com alterações não salvas, somente leitura sem permissão | `src/componentes/FormularioEntidade.tsx` | ERP 3.2, 1.4, 1.7 |
| `<GradeItens>`: linhas editáveis (texto, número, dinheiro, seleção, leitura ou editor próprio); **F9**/"Inserir item" cria a linha e foca a 1ª coluna; Enter avança e, na última coluna, vai para a próxima linha (criando-a); ↑↓ mudam de linha; Delete na alça da linha (ou Ctrl+Delete num campo) remove, confirmando se houver dados; rodapé com itens, soma das quantidades e total; linha com erro em vermelho com a dica (`errosDaGrade` bloqueia o gravar); colar várias linhas do Excel | `src/componentes/grade` | ERP 3.3 |
| Seletores: `<SeletorLoja>` (lojas permitidas e ativas, "Todas" onde a tela permite; usado na loja de contexto do cabeçalho) e `<SeletorUsuario>` (busca no servidor por nome, login ou código a partir de 2 caracteres; valor vindo da URL resolvido pelo id) | `src/componentes/seletores` | ERP 3.4 |
| Casca de `<Relatorio>`: filtros no topo com **Filtrar** (na URL, o link reabre gerado), cards de resumo, gráfico opcional, tabela com totais; Exportar Excel (API), PDF e Imprimir com cabeçalho de impressão (empresa, filtros usados, data/hora, usuário) | `src/componentes/relatorio` | ERP 3.5 |
| Usuários: listagem (filtros Nome/código, Situação, Perfil, Loja; colunas Cód., Nome, Login, Perfil, Último acesso, Ativo) e formulário (Dados Gerais com lojas e estoques permitidos, limite de desconto, flags, RG, salário com `usuarios.ver_dados_rh`, endereço; PIN do PDV; Redefinir senha e Desbloquear; abas Menus do sistema e Permissões Gerais com ajustes individuais em três estados) | `src/paginas/usuarios` | ERP 11.1, 11.2 |
| Cadastros da Fase 1: **Empresa**; **Lojas** (assistente da primeira configuração, abas Dados Gerais, Fiscal, Caixas e Parâmetros por loja); **Locais de estoque** (CD como `deposito`); **Perfis de acesso** (Menus do sistema, Permissões Gerais, Duplicar); **Formas de pagamento** (todas as flags do MVP, senha de liberação, lojas em que vale e "exige supervisor", decisão 40); **Configurações** › Geral, Parâmetros e PDV com a tabela de atalhos; **Pessoas** (endereços, telefones, e-mails, categorias, CPF/CNPJ, busca de CEP, exportar); **Marcas** (Mesclar); **Categorias** em árvore | `src/paginas/{empresa,lojas,estoques,perfis,formas-pagamento,configuracoes,pessoas,marcas,categorias}` | ERP 7.1–7.2, 8.4, 8.7, 9.1, 9.3.1, 9.9, 10.1–10.3, 11.3, 13.2 |
| **Produtos**: listagem (filtros Nome, Cód., Cód. interno, Cód. barras, NCM, Marca, Categoria, Ativos, Local, Tipo, Situação de cadastro; custo só com `produtos.ver_custo`; Exportar) e formulário em acordeão (Cabeçalho com EAN principal, "Gerar código interno", NCM com busca, custo ⇄ markup ⇄ preço e margem; preços complementares; embalagens e códigos adicionais com fator e preço; Combo com posições, alternativas com acréscimo e resumo de custo/margem/desconto; Ficha técnica com perda e "Usar como preço de custo"; outras informações com vasilhame e as flags do PDV; categorias; preço por quantidade por loja e grupo de preço; lojas; estoque/combos montáveis; balança; tributação), Duplicar; **Grupos de preço por quantidade** com Simular; **Restrições de horário de venda** | `src/paginas/produtos`, `src/componentes/seletores/SeletorProduto.tsx`, `src/componentes/campos/BuscaNcm.tsx`, `src/api/produtos.ts` | ERP 8.1, 8.2, 8.9, 8.10 |
| Peças dos cadastros: `useCadastro` (carrega, grava com versão, erros por campo, exclui), `<CamposEndereco>` (CEP com busca, UF e cidade do IBGE), `<EditorPermissoes>` (perfil 2 estados, usuário 3 estados) e `<CamposConfiguracoes>` (empresa ou loja com Herdar/Personalizar) | `src/componentes/cadastro.ts`, `src/componentes/campos`, `src/componentes/EditorPermissoes.tsx`, `src/paginas/configuracoes/CamposConfiguracoes.tsx` | ERP 3.2, 9.0, 10.3.9, 11.2 |
| Painel da plataforma: login com TOTP, empresas (listar, filtrar, criar com a senha provisória do admin exibida uma vez, detalhe com migrações, suspender com motivo, reativar, tentar novamente o provisionamento) | `src/plataforma` | ERP 19.1–19.4 |
| Painel › **Migrações**: versão do código × versão de cada empresa (pendentes, erro, última execução), filtros Atrasadas/Com erro, **Aplicar em todas** (canário primeiro; "parar no primeiro erro"), **Aplicar** e **Simular** por empresa (pendentes e SQL), log das execuções | `src/plataforma/Migracoes.tsx` | ERP 19.7 |
| Painel › **Planos**: limites padrão (lojas, terminais, usuários), módulos, valor mensal e situação | `src/plataforma/Planos.tsx` | ERP 19.8 |
| **Acerto de Estoque**: listagem (Estoque, Tipo de ajuste, Situação, Período; Nº, Data, Responsável, Motivo com a origem, Estoque, Tipo, Qtd. itens, Valor de custo com `produtos.ver_custo`, Situação) e formulário (estoque da loja de contexto, tipo de estoque, Entrada/Saída/Definir, data/hora da contagem, motivo com sugestões, responsável, grade com F9, saldo atual, diferença do Definir, custo da Entrada, preço e totais), **Salvar** (rascunho), **Efetivar**, **Estornar** (motivo), Excluir rascunho, Histórico | `src/paginas/estoques/Acertos.tsx` | ERP 13.5 |
| **Saldos de estoque**: consulta por estoque × tipo (Nome/código, Estoque, Tipo, Situação do saldo, Produtos, Sem movimento), Est. mínimo/atual destacados, custo médio e custo total com `produtos.ver_custo`, venda total, totais no rodapé | `src/paginas/estoques/Saldos.tsx` | ERP 8.2.11, 16.4 (simples) |
| **Importação** de produtos (`/produtos/importacao`) e clientes (`/pessoas/importacao`): loja, planilha .xlsx/.csv, opções do 8.6, Baixar modelo, **Pré-visualizar** (resumo com Criar/Atualizar/Sem alteração/Inativar/Ignorar, inconsistências por tipo, colunas reconhecidas/ignoradas com o motivo, linhas filtráveis por erro/inconsistência e por ação, coluna **O que muda** com "Preço de venda: 4,49 → 4,99"), **Confirmar** → progresso da tarefa → resultado com o acerto gerado e o relatório de inconsistências | `src/paginas/importacao/Importacao.tsx` | ERP 8.6, 23.14 |
| **Dashboard** (casca): Mês/Ano + Loja + Filtrar; cards Pessoas, Produtos (sem preço · NCM inválido), Vendas no mês, Contas a receber/pagar (com `dashboard.ver_financeiro`); vendas do dia e do mês por loja; PDVs; estoque abaixo do mínimo; **Alertas críticos** (com `terminais.ver`) e **Caixas abertos há muito tempo** (com `fechamentos_caixa.ver`), só com algo a resolver (decisão 42) | `src/paginas/Dashboard.tsx` | ERP 6, 14.9 |
| **PDVs / Terminais** (`/cadastros/pdvs`): contadores Online/Offline/Sem contato, faixa de bloqueio com Liberar ativações, alertas de terminais, códigos pendentes (Cancelar), filtros e as 9 colunas, atualização a cada 30 s; Gerar código; detalhe com blocos, histórico, Revogar (3 modos), Substituir, Ressincronizar, Mensagem, Renomear, troca de hardware (mostra horário, IP e SO da primeira chamada da outra máquina e confirma só o id exibido; 409 recarrega) e a aba Eventos com erro (fila de decisão: reprocessar, aplicar com novo número, descartar, reprocessar todos com o código; decisão 39); bloco **Saúde do computador** com disco livre, banco do caixa e fila de impressão do último heartbeat (Central do PDV G15, README do PDV › decisão 77) | `src/paginas/terminais` | ERP 12 |

## Rodar localmente (API + ERP web), passo a passo

Pré-requisitos: Node 22.13+, pnpm 10 e um PostgreSQL 16 com uma role que possa criar bancos (o
`infra/docker-compose.yml` sobe um com `genesis`/`genesis_dev` e o banco `genesis_control`).

```bash
# 1. Dependências (na raiz do monorepo). O postinstall já compila o @genesis/shared; ao editar
#    packages/shared/src, deixe `pnpm dev:shared` rodando para recompilar.
pnpm install

# 2. Banco local (ou use um PostgreSQL 16 já instalado)
docker compose -f infra/docker-compose.yml up -d

# 3. Banco de controle: migrações + plano "padrao" + servidor de banco padrão
pnpm --filter api db:migrate:controle

# 4. Administrador da plataforma (mostra a senha e o segredo TOTP uma única vez; cadastre o otpauth:// no
#    autenticador do celular – Google Authenticator, Authy, 1Password…)
pnpm --filter api admin:criar --email voce@genesis.dev --nome "Seu Nome" --papel superadmin

# 5. API em http://localhost:3000 (deixe rodando num terminal)
pnpm --filter api dev

# 6. ERP web em http://localhost:5173 (outro terminal). O Vite encaminha /api e /saude para a API
cp apps/erp-web/.env.example apps/erp-web/.env.local   # opcional: os padrões já servem
pnpm --filter erp-web dev
```

Depois:

1. Abra <http://localhost:5173/plataforma/login>, entre com o e-mail, a senha e o código do autenticador.
2. **Nova empresa** → preencha razão social e CNPJ (ex.: `11.222.333/0001-81`) → Salvar. Anote o **código** e a
   **senha provisória** do `admin` (aparece uma única vez). Pela linha de comando dá no mesmo:
   `pnpm --filter api empresa:criar --razao-social "Ice Beer Ltda" --cnpj 11222333000181`.
3. Abra <http://localhost:5173/login>, informe o código da empresa, `admin` e a senha provisória; o sistema pede a
   nova senha e abre o Início. Cadastre usuários em **Cadastros › Usuários**.

Variáveis (`.env.example`): `VITE_API_PROXY` (destino do proxy, padrão `http://localhost:3000`), `VITE_PORTA`
(padrão 5173 — a API aceita CORS dessa origem por padrão) e `VITE_AMBIENTE` (selo no cabeçalho; vazio ou
`producao` esconde). Em produção o ERP é servido no mesmo domínio da API (o cookie de refresh é `SameSite=Strict`
e restrito a `/api/auth`), por isso não há URL de API no código: tudo é relativo a `/api`.

## Comandos (`pnpm --filter erp-web <comando>`)

| Comando | O que faz |
|---|---|
| `dev` | Servidor de desenvolvimento com recarga (proxy para a API) |
| `build` | Verificação de tipos + build de produção em `dist/` (bibliotecas em arquivos separados: `react`, `mantine`, `vendor`) |
| `preview` | Serve o `dist/` em <http://localhost:4173> com o mesmo proxy |
| `typecheck` | `tsc` do app (navegador) e do `vite.config.ts` (Node) |
| `test` | Vitest + Testing Library (jsdom) |
| `test:e2e` | Playwright de ponta a ponta contra a API e o PostgreSQL locais (fora do CI por enquanto; ver "Testes") |

Na raiz: `pnpm lint`, `pnpm format`, `pnpm typecheck`, `pnpm test`, `pnpm build`.

## Produção (Implantação do piloto, I1)

`apps/erp-web/Dockerfile` (contexto = raiz do repositório) gera o build do Vite e o serve num nginx sem root
(`nginxinc/nginx-unprivileged`, porta 8080; configuração em `nginx/`): rotas do React Router caem no `index.html`
(sem cache), `/assets/*` com cache de 1 ano (nomes com hash), cabeçalhos de segurança (HSTS, `nosniff`,
`X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) e `/saude-web` para o healthcheck. O mesmo nginx atende
`download.<domínio>` e `downloadgenesis.<domínio>`, o endereço que se passa às lojas (D281, OP-B10;
`server_name ~^download(?:genesis)?\.`, e qualquer outro nome cai no ERP; apps/api/README.md › decisão 263 e
infra/producao/README.md › Página de download do PDV), com a página em `nginx/download/` (CSP própria; o
instalador do PDV vem de uma pasta do host montada em `/srv/download/pdv`, publicada pela implantação:
infra/producao/README.md › Página de download do PDV;
ao lado, em `/implantacao/estado.json`, o resultado do último pedido ao vigia da implantação, de outra pasta do host
montada em `/srv/download/implantacao`: infra/producao/README.md › Vigia da implantação). Leva também ao RustFS da VPS
(`genesis-armazenamento`, pela rede `genesis-web-arquivos`, só dos dois) o download por URL assinada de
`/genesis-arquivos/<chave>` (`nginx/arquivos.conf`, banco-na-vps BV-B4): só GET e HEAD de um objeto, com a assinatura
e só os parâmetros de download; o resto responde 405 ou 404 sem chegar ao RustFS, e com ele fora o download responde
503 (o nginx o procura na hora do pedido e sobe sem ele). Os logs dessa rota não guardam a consulta (a assinatura):
o de acesso no formato `genesis_arquivos` (só o caminho), o de erro em `crit`. Os mapas do `genesis.conf` são lidos e
aplicados às URLs assinadas pelo teste `apps/api/src/infra/armazenamento.spec.ts` (infra/producao/README.md ›
Decisões técnicas (banco na VPS) › BV-B4). **A API fica na mesma origem**:
o Traefik da VPS manda `erp.<domínio>/api/*` e `/saude` direto para a API, como o proxy do Vite em desenvolvimento —
o build não leva URL de API e o cookie de refresh (`SameSite=Strict`) funciona sem CORS. `VITE_AMBIENTE` (faixa de
ambiente) é argumento de build, vazio em produção. Passo a passo em `infra/producao/README.md`.

## Testes

`src/**/*.test.ts(x)`, com a API simulada (`fetch` falso em `src/teste/utilidades.tsx`) e o roteador em memória:

- `componentes/listagem/Listagem.test.tsx`: carga inicial com os filtros padrão; filtros na URL (Enter = Pesquisar,
  Limpar mantém a ordenação); URL compartilhada abre a mesma pesquisa; ordenação asc → desc → padrão; paginação e
  tamanho 20/25/35/50/Todos lembrado; clique na 1ª coluna/linha; Novo e Exportar por permissão; vazio e erro com
  "Tentar novamente".
- `paginas/Login.test.tsx`: sem sessão → `/login`; login lembra o código, usa o token só em memória e mostra o menu
  só com o permitido; erro genérico; validação antes da API; senha provisória obriga a troca e volta à rota pedida;
  sessão restaurada pelo cookie; Sair; rota sem permissão e tela "Em construção".
- `api/http.test.ts`: 401 → um único refresh para chamadas simultâneas e repetição com o token novo; refresh
  recusado → sessão expirada; 403 `TROCA_SENHA_OBRIGATORIA`; rotas de sessão sem refresh; falha de rede; download de
  arquivo com o nome do `Content-Disposition` (inclusive `filename*`).
- `componentes/listagem/Listagem.test.tsx` (exportar): baixa com os filtros e a ordenação atuais, sem paginação;
  sem função de exportação ou sem permissão não há botão; erro da API vira aviso.
- `componentes/grade/GradeItens.test.tsx`: F9 e Enter (inclusive criar a próxima linha), ↑↓, "Inserir item",
  Delete na alça (vazia direto, com dados confirma) e Ctrl+Delete, erro por linha e `errosDaGrade`, `mostrarErros`,
  colar do Excel, rodapé e `lerDecimal`.
- `componentes/seletores/Seletores.test.tsx`: lojas permitidas e ativas, "Todas" = `null`, inativa gravada visível;
  busca de usuário a partir de 2 caracteres com os parâmetros enviados, valor resolvido pelo id sem pesquisa extra.
- `componentes/relatorio/Relatorio.test.tsx`: só gera depois do Filtrar, filtros na URL, link já gerado, cards,
  tabela e totais, cabeçalho de impressão, Excel/PDF/Imprimir e permissão `relatorios.exportar`.
- `paginas/pessoas/Pessoas.test.tsx`: validação na tela sem chamar a API, busca de CEP que preenche o endereço e a
  cidade, corpo enviado com endereço/telefone/e-mail no formato da API, 409 de CPF com o link para o cadastro
  existente, limite de compras bloqueado sem `pessoas.editar_credito`.
- `paginas/lojas/Lojas.test.tsx`: assistente cria o estoque homônimo (`estoqueId` nulo + nome do estoque); CD com tipo
  Depósito/CD desliga o PDV e usa o estoque `deposito` existente; somente leitura sem `lojas.criar`.
- `componentes/EditorPermissoes.test.tsx`: divisão do catálogo em menus × gerais; perfil (desmarcar "Ver" desmarca as
  demais ações); usuário com os três estados; busca.
- `paginas/configuracoes/Configuracoes.test.tsx`: grava só as chaves alteradas, 🏬 de sobreposição, Herdar/Personalizar
  na loja, conversão para o catálogo; atalhos com tecla repetida/inválida não chegam à API.
- `paginas/produtos/Produtos.test.tsx`: corpo da API (EAN principal + adicionais, lojas só com dados, combo com
  alternativas) e erros da API/zod de volta aos campos; Duplicar sem EAN/código interno/ids; DV do EAN e preço
  validados na tela sem chamar a API; Calcular pelo markup e markup/margem recalculados ao digitar o preço; EAN
  duplicado com "avisar" (confirmação e regravação com `confirmarEanDuplicado`); combo com resumo (custo, soma,
  desconto, margem/markup e faixa com as trocas), custo somente leitura e combos montáveis no bloco Estoque;
  listagem sem a coluna de custo sem `produtos.ver_custo`; Simular do grupo (6 + 6 latas = preço do mix).
- `paginas/estoques/Acertos.test.tsx`: novo acerto com o estoque e o tipo padrão, produto pela busca, saldo atual e
  custo total na tela e o corpo da API; quantidade zero na Entrada barrada na grade sem chamar a API; rascunho
  "Definir" com a diferença e Efetivar com a versão (vira somente leitura com Estornar); Estornar pede o motivo;
  listagem com a origem e sem custo sem `produtos.ver_custo`; saldos com totais e filtros padrão.
- `paginas/importacao/Importacao.test.tsx`: loja e opções → prévia em multipart (sem `Content-Type` manual), resumo e
  inconsistências, filtro das linhas e por ação, "O que muda" e "Sem alteração", Confirmar com as opções e
  acompanhamento da tarefa até o resultado (acerto e relatório); filtro inicial "Todas" quando `ignorar` não tem erro
  (Excluir sem produto) e ação escolhida tirando o filtro "Com erro"; clientes sem loja e erro da API; dashboard com cards, vendas por loja, PDVs, estoque baixo e Filtrar.
- `paginas/terminais/Terminais.test.tsx`: "há N min" e rótulo Loja · Caixa; aviso da faixa reservada na substituição;
  listagem com contadores, badges (pendências, hardware, versão abaixo da mínima), alerta da D20 com link para a aba,
  códigos pendentes (Cancelar) e Liberar ativações; filtros na API; modal de código com o primeiro caixa livre e o
  código exibido uma vez; revogar imediato só com o nº do caixa digitado; a saúde do computador (G15: disco nos limites
  de 1 GB e 200 MB, fila "não impressos" em âmbar, o que fazer embaixo do campo nas duas faixas, heartbeat de mais de
  24 h com selos cinza e "Dado antigo", sem os campos e no revogado sem cor).
- `paginas/implantacao/Prontidao.test.tsx` (implantação I5): o resumo (pronta ou quantos faltam, ok/avisos/faltas),
  os grupos como regiões, a situação e o "Resolver" com o link de cada item (sem link fora do ERP), "Só o que falta
  resolver", a troca de loja e o erro da API; em `paginas/lojas/Lojas.test.tsx`, a chave e o nome do recebedor PIX no
  corpo da loja (nulos no CD) e os três campos travados sem `lojas.editar_pix`.
- `plataforma/Plataforma.test.tsx`: situação das migrações, filtro na URL e na API, aplicar em uma (com confirmação)
  e em todas ("parar no primeiro erro"), simular com SQL, somente leitura sem ações; planos.

**Ponta a ponta (Playwright, `e2e/`)**: `pnpm --filter erp-web test:e2e` percorre painel (login com TOTP) → nova
empresa (senha provisória exibida uma vez) → Migrações e Planos → login no ERP com troca obrigatória da senha →
cadastro de usuário (senha gerada) → Exportar CSV → suspender (o login no ERP é recusado com o motivo) → reativar (o
login volta). O `playwright.config.ts` sobe a API (`e2e/servidor-api.ts`: banco de controle descartável
`genesis_e2e_<aleatório>`, faixa de códigos de empresa livre entre 700000 e 799999 e um superadmin com senha e
segredo TOTP conhecidos) e o build de produção pelo `vite preview` (portas 3100 e 5174, `E2E_PORTA_API` e
`E2E_PORTA_WEB` mudam), e no fim remove os bancos e as roles criados (`e2e/limpeza.ts`). Precisa do PostgreSQL de
`DATABASE_URL` (padrão: o local) e, uma vez, do navegador: `pnpm --filter erp-web exec playwright install chromium`.
`e2e/fluxo-fase1a.spec.ts` percorre a Fase 1A: empresa nova → primeiro acesso → assistente da loja para o CD
(Depósito/CD com o estoque "CD - Estoque Ice Beer") e a "Loja 1 - Ice Beer Hermes" (estoque homônimo) → produto com
fardo (DUN-14 × 12), atacado, grupo de preço "CERVEJA 600ML" (mix) e casco pelo formulário → "COMBO DE WHISKY 1L" com
três posições e o Monster como alternativa do Red Bull → acerto de Entrada (rascunho → efetivado) → saldos → combos
montáveis (Loja 1 = 6, CD = 0) → importação de um CSV no formato do Nuvem3 (prévia, tarefa e relatório) → dashboard;
salva as telas em `E2E_TELAS` (padrão `test-results/telas-fase1a`). O `e2e/servidor-api.ts` sobe um S3 em memória
(o dos testes da API) e liga a fila para a tarefa da importação. Ainda não roda no CI (precisa de navegador e ~1,5 min);
entra lá quando a homologação existir.

## Versões escolhidas

| Pacote | Versão | Observação |
|---|---|---|
| React / React DOM | 19.3.1 | |
| Mantine (`core`, `hooks`, `form`, `dates`, `notifications`, `modals`) | 9.7.4 | `@mantine/form` valida com os mesmos schemas `zod` do `@genesis/shared` |
| React Router | 8.5.1 | modo "data router" (`createBrowserRouter`), necessário para o `useBlocker` (alterações não salvas) |
| TanStack Query / Table | 5.105.0 / 9.3.1 | Table v9 (`useTable` + `tableFeatures({ rowSortingFeature })`, ordenação manual vinda da URL) |
| Vite / Vitest / `@vitejs/plugin-react` | 8.3.5 / 5.0.5 / 6.1.2 | |
| TypeScript | **6.0.3** (não a 7) | mesmo motivo da API: o typescript-eslint ainda exige `< 6.1` |
| jsdom | **29.1.1** (não a 30) | o jsdom 30 exige Node ≥ 22.22.2; o ambiente local tem 22.22.0. Voltar à 30 quando o Node mínimo subir |
| Testing Library (`react`, `dom`, `user-event`, `jest-dom`) | 16.3.3 / 10.4.2 / 14.6.8 / 7.0.1 | |
| `eslint-plugin-react-hooks` | 7.1.1 | configuração `recommended-latest` (inclui as regras do React Compiler) |
| `uqr` | 0.1.3 | o QR code do PIX nas contas a pagar (F4-B9, decisão 142): MIT, sem dependências, desenhado em SVG no navegador |
| `@tabler/icons-react`, `dayjs` | 3.50.0, 1.11.23 | |
| `@playwright/test` | 1.64.1 | só o `test:e2e` (Chromium headless) |

## Decisões de implementação

Divergências e lacunas (precedência ADR > MD > SYNC > ERP/PDV) e escolhas técnicas:

1. **Token de acesso só em memória**; a sessão sobrevive ao F5 porque o app chama `POST /api/auth/refresh` ao abrir
   (cookie `httpOnly`). O refresh é rotativo com detecção de reuso na API, então duas abas renovando ao mesmo tempo
   derrubariam a sessão: a renovação passa por uma trava entre abas (`navigator.locks`) e por uma promessa única
   dentro da aba.
2. **Lojas permitidas exigidas só quando a empresa já tem lojas**: o ERP 11.2 pede "ao menos uma", mas na Fase 0 a
   empresa nasce sem lojas (a primeira vem no assistente da Fase 1, MD 7.13) e o admin precisa cadastrar a equipe.
3. **Usuários – regras da API** (ERP 11.2, 2.1): só Master marca/desmarca Master e só Master altera ou exclui outro
   Master (evita que um gerente troque o login de um Master); o último Master ativo não pode ser desmarcado,
   desativado nem excluído; ninguém altera o próprio perfil, lojas, limite de desconto ou flag Master, nem se exclui;
   quem não é Master só atribui perfil cujas permissões ele tem e só concede/retira lojas que ele enxerga (as demais
   lojas do usuário são preservadas). Mudança de perfil, Master ou lojas incrementa `permissoes_versao` e gera
   auditoria `permissoes_alteradas` além do `editar`.
4. **Toda senha definida por outra pessoa é provisória** (ERP 4.1): na criação, a senha digitada ou a gerada
   automaticamente obriga a troca no primeiro acesso; a gerada é exibida uma vez.
5. **Promoções** usa `produtos.ver` no menu: `promocoes.ver` (ERP 5.4) ainda não está no catálogo de permissões
   (promoções são da PDV-2). Restrições de horário e Grupos de preço usam as permissões próprias
   (`restricoes_horario.*`, `grupos_preco.*`), que entraram no catálogo com o cadastro de produtos.
6. **Fase de cada tela "Em construção"**: tirada do roadmap (Fase 1 para as telas de [P1] e as partes de [P2]/[P3]
   listadas lá; Download de XML na Fase 3F; Integrações na Fase 7; demais pela etiqueta [P2]…[P6]).
7. **Ordenação de uma coluna por vez**: a API aceita só `ordenar=campo:dir` (`packages/shared/paginacao.ts`); o
   Shift+clique para a segunda coluna (ERP 3.1) fica para quando a API aceitar listas.
8. **Esc no formulário** volta à listagem só quando não há modal/lista suspensa aberta (o Mantine mantém as listas
   de opções montadas, por isso a verificação é pelo `aria-expanded` do campo).
9. **Datas** exibidas no fuso `America/Sao_Paulo` até existir o fuso por loja/empresa no front (ERP 1.5).
10. **Esqueci minha senha**: enquanto `POST /auth/esqueci-senha` e o e-mail transacional não existem, o link mostra
    "Peça a um administrador da sua empresa para redefinir sua senha" (a resposta prevista no ERP 4.3 para quem não
    tem e-mail).

11. **Exportar** é síncrono (a API gera e devolve o arquivo; até 50.000 linhas). O ERP 3.1 manda gerar em segundo
    plano acima de 5.000 (3.6): isso entra junto com o ícone de Tarefas no cabeçalho. A listagem só mostra o botão
    quando a tela informa a função de exportação (`ConfigListagem.exportar`), além da permissão.
12. **PDF dos relatórios** usa o layout de impressão do navegador ("Salvar como PDF"), com o cabeçalho da empresa, os
    filtros, a data/hora e o usuário (classes `so-impressao`/`nao-imprimir` em `estilos.css`). O PDF gerado na API
    vem com os templates de impressão (ERP 3.7). A casca só gera depois do **Filtrar** (ou com `gerado=1` na URL),
    porque relatórios podem ser pesados; `gerarAoAbrir` liga a geração imediata nos leves.
13. **`<GradeItens>`**: números ficam como o texto digitado (vírgula decimal) até a API (ERP 1.5); o rodapé soma com
    `lerDecimal` só para exibição. "Delete remove a linha selecionada" (ERP 3.3) vale na alça da linha (nº da linha,
    focável) e como Ctrl+Delete num campo: Delete puro dentro de um campo continua apagando caracteres. O campo
    Produto (busca incremental, leitor de código de barras, variação) entra com o cadastro de produtos (Fase 1) como
    `editor` da coluna.
14. **Seletores na Fase 0**: `<SeletorLoja>` e `<SeletorUsuario>`; Pessoa, Produto, Estoque, `<ArvoreSelecao>`,
    `<BuscaNcm>` e `<UploadArquivo>` dependem de cadastros da Fase 1/2. `<SeletorUsuario>` consulta `GET /usuarios`,
    então exige `usuarios.ver` (as telas que o usarem para quem não tem essa permissão vão precisar de uma rota de
    consulta resumida). As lojas vêm de `/auth/eu`, que passou a trazer `ativa`.
15. **Painel › Planos** é só consulta (a API tem só `GET /planos`); criar/editar planos e "mudar o plano copia os
    limites" (ERP 19.8) entram com a edição de empresa. **Migrações**: "Aplicar" espera a execução terminar (sem
    progresso em tempo real) e o log é o resumo de cada execução gravado em `auditoria_plataforma`.
16. **E2E sobre o build de produção** (`vite preview`): no `vite dev`, a otimização de dependências na primeira
    visita a uma tela recarrega a página no meio do teste.

17. **Formulários de cadastro com `useCadastro`**: o hook concentra o ciclo do ERP 3.2 (carregar → `form.setValues`/
    `resetDirty`, gravar com `versao`, `campos` da API e do `zod` no formulário com foco na aba do erro, 409 para o
    `<FormularioEntidade>`, excluir). Novo registro grava e troca a URL para `/:id`. A validação na tela usa os mesmos
    schemas do `@genesis/shared` que a API.
18. **Selects de cidade** guardam o código IBGE como texto (valor do `<Select>` do Mantine) e viram número na gravação;
    a lista vem de `GET /referencias/municipios?uf=` (cache sem expiração na sessão). A busca de CEP é opcional: sem
    internet (404 da API) a tela avisa e segue com o endereço digitado.
19. **Configurações**: só as abas Geral, Parâmetros (9.3.1) e PDV (9.9, com o bloco Avançado e os atalhos) nesta fase;
    os rótulos ficam em `paginas/configuracoes/rotulos.ts` e tipo/padrão vêm do catálogo compartilhado. Cada bloco tem
    o próprio Gravar e manda só as chaves alteradas; a loja usa o mesmo componente com Herdar/Personalizar (Lojas ›
    Parâmetros). Chaves de módulos futuros (comandas, delivery, taxa de serviço) aparecem marcadas "módulo futuro".
20. **Permissões na tela** (ERP 11.2): "Menus do sistema" = ações `ver/criar/editar/excluir/exportar` de recursos do
    ERP; "Permissões Gerais" = as demais e as do PDV, por grupo. No usuário os ajustes têm Gravar próprio (rota
    `PUT /usuarios/:id/permissoes`, com a versão do usuário), separado do Salvar dos Dados Gerais. "Marcar Ver do grupo
    marca todos os itens" ainda não foi feito (o clique é por item).
21. **Lojas**: criar loja é o assistente (estoque homônimo ou existente); depois de gravar, `/auth/eu` é relido para a
    loja aparecer nos seletores (`recarregarEu` na sessão). A aba Fiscal tem só as colunas da loja (o certificado, o
    CSC e o TEF entram com a fase fiscal) e Anexos espera o `<UploadArquivo>`.
22. **Categorias**: a árvore é uma lista recolhível com menu ⋮ (Configurar, Adicionar subcategoria, Excluir) e painel
    lateral; "mover" é o campo Categoria pai do painel (a API tem `POST /categorias/:id/mover`); arrastar e soltar fica
    para a árvore completa da Fase 2.
23. **`document.fonts`** é simulado no `teste/setup.ts`: o `<Textarea autosize>` do Mantine 9 ouve esse evento e o
    jsdom não o implementa.

24. **Acordeão do `<FormularioEntidade>`** (ERP 8.2): o primeiro bloco fica sempre aberto, os demais abrem sob demanda
    e mostram um resumo quando fechados; bloco com erro de validação fica aberto enquanto o erro existir. O Mantine
    desmonta o conteúdo do bloco fechado (os valores ficam no `useForm`). O modo acordeão passou a respeitar o
    somente leitura (`fieldset disabled`).
25. **Formulário de produto**: decimais digitados como texto (vírgula) e enviados como string; o EAN principal é um
    campo do Cabeçalho e vira a linha `principal` de `codigosBarras`; posições do combo e insumos da ficha técnica são
    listas separadas no formulário (`componentes` na API). `useCadastro` ganhou `mapearErros` para levar
    `codigosBarras.N`/`componentes.N` de volta aos campos. As grades do produto (códigos, faixas, posições,
    alternativas, lojas) são linhas de formulário, não o `<GradeItens>`: F9 e Alt+↑/↓ não foram ligados (a posição
    sobe pelo botão ↑). Os produtos escolhidos ficam no formulário (`ProdutoOpcao`) para o resumo do combo ser
    calculado na tela com `resumoCombo` de `@genesis/shared` (mesma conta da API).
26. **Confirmações**: EAN duplicado com `geral.ean_duplicado = 'avisar'` (409 com `confirmar`) abre "Gravar mesmo
    assim?" e reenvia com `confirmarEanDuplicado`; combo com margem negativa pede confirmação ao gravar; desligar
    "Permite troca" com alternativas pede confirmação e as remove; produto de outro grupo de preço pede para mover.
27. **Lojas do produto**: uma linha por loja ativa permitida; só vão à API as linhas com algum dado (ou que já
    existiam). **Duplicar** abre `/produtos/:id/duplicar` como produto novo com os dados copiados (decisão 73 da API).
28. **Simular** do grupo de preço usa `simularGrupoPreco` de `@genesis/shared` (porta da regra do `MotorPreco` do
    PDV) com "Usa Produto Preço Volume" ligado e a loja escolhida para as faixas, o preço da loja, a promoção vigente
    e as faixas próprias de cada membro (`precosMembros` do detalhe, decisão 101 da API). Onde a chave está desligada
    (`GET /produtos/preco-volume`) o bloco "Preço por quantidade", o grupo e o resultado do Simular mostram o aviso
    amarelo com o link para Configurações › Parâmetros.

29. **Acerto na tela**: a grade é o `<GradeItens>` com o `<SeletorProduto>` como editor (só tipos com saldo próprio:
    combo/kit, serviço e produzido ficam fora); o saldo atual e o custo médio vêm de `GET /saldos-estoque/itens` para os produtos
    da grade (no efetivado, o saldo e o custo gravados no item). Totais pela mesma conta da API (`valoresItemAcerto`/
    `totaisAcerto` de `@genesis/shared`; Definir valoriza a diferença). Efetivar exige o rascunho salvo (botão
    desabilitado com alterações pendentes); efetivado/estornado vira somente leitura com o aviso próprio
    (`avisoSomenteLeitura` no `<FormularioEntidade>`). O responsável usa o `<SeletorUsuario>` só com `usuarios.ver`
    (sem ela, é quem grava); a listagem tem o filtro **Responsável** (primeiro do ERP 13.5, também só com
    `usuarios.ver`). "Importar contagem" (coletor), "Imprimir" (folha de contagem cega) e o "Ajustar" rápido
    do produto ficam para a Fase 2.
30. **Saldos de estoque** entrou no menu Estoque (`/estoque/saldos`, `estoque_saldos.ver`) como a consulta simples da
    Fase 1; o relatório Estoque Atual (16.4, Relatórios) continua "Em construção · Fase 2". A `<Listagem>` ganhou o
    filtro `data` e o `rodape` (totais da página carregada vindos da API).
31. **Importação**: uma tela para produtos e clientes (escolha por botões quando o usuário tem as duas permissões);
    `/pessoas/importacao` entrou no menu Pessoas (o ERP 8.6 põe os dois botões na tela de Produtos, mas quem só tem
    `pessoas.importar` não veria o menu). O upload usa `apiErp.enviar` (multipart, com a mesma renovação de sessão);
    a tarefa é acompanhada por `GET /tarefas/:id` a cada 1 s até concluir; o relatório é o link assinado da tarefa.
    Mudar loja, arquivo ou opção descarta a prévia (a confirmação usa as mesmas opções da prévia).
32. **Dashboard**: os filtros só valem no **Filtrar** (ERP 6); o mês é um `<CampoMes>` ("Outubro/2026"); os gráficos do ERP 6
    ficam para a Fase 5 (com vendas zeradas não informam nada) e os cards financeiros aparecem zerados com
    `dashboard.ver_financeiro` até a Fase 4.
33. **Itens "parcial" do roadmap (Fase 1 › ERP – cadastros base)** e fase de destino: aba **Anexos** da loja
    (logotipo/foto) e os anexos de marca/categoria esperam o `<UploadArquivo>` → **Fase 2**, com as imagens do produto
    (decisão 21); **produto com variações** não é criado pela importação (a grade fica no formulário) → importação
    completa da **Fase 2**; o combo entra pela coluna "Composição" (decisão 95 da API); **Tipo de Estoque** (ERP 13.6):
    `/estoque/tipos` era a listagem somente leitura (Nome, Uso, Vendável, Padrão, Ativo); a edição veio na Fase 2
    (decisão 49);
    **ficha técnica**: o bloco do produto (insumos, perda, custo calculado pelo custo médio dos insumos ou, sem ele, pelo
    custo do cadastro) está pronto, a baixa dos insumos na venda é da aplicação da venda desta mesma fase e depende da
    confirmação da **D17** (roadmap seção 16). As políticas de acesso que a tela precisa respeitar (importação,
    `negar`, lojas restritas) estão nas decisões 85–92 da API.
34. **Datas em pt-BR**: nada de `<input type="datetime-local|month|date">` (seguem o idioma do navegador:
    "mm/dd/yyyy", "October 2026"). `componentes/campos/CamposData.tsx` tem o `<CampoDataHora>` (`DateTimePicker`,
    "DD/MM/AAAA HH:mm", valor `AAAA-MM-DDTHH:mm` do formulário) e o `<CampoMes>` (`MonthPickerInput`, "Outubro/2026",
    valor `AAAA-MM`), com o `DatesProvider` pt-br do `App`; a data específica da restrição de horário usa `DateInput`.
35. **Acordeão do produto**: `AbaFormulario.fixo` mantém o bloco sempre aberto e sem seta, recalculado a cada
    renderização (o Cabeçalho e o "Combo (kit)" no tipo Combo — trocar o tipo abre o bloco). Os blocos fechados têm
    resumo (Combo "3 posição(ões) · custo · margem", Categorias com o caminho da principal, Outras informações, Preço
    por quantidade, Lojas, Balança, Tributação "NCM · CFOP · CST"). Campos calculados do Cabeçalho (custo e markup do
    combo, custo médio, margem) usam `variant="filled"`; no combo "Permite fração" fica desligado (a validação
    compartilhada recusa combo fracionado). "Gerar código de barras interno" (prefixo 2) preenche o campo de código de
    barras.
36. **Combo na tela** (ERP 8.2.17): posições com "Custo × qtd"/"Preço × qtd" (tooltip com a conta); alternativas com
    o preço de venda (peso do rateio), a diferença de custo × qtd e ↑/↓ que grava a `ordem` do diálogo do PDV;
    desconto do combo com o percentual ou, quando o combo custa mais que os itens avulsos, "Acréscimo sobre os itens
    avulsos" em laranja. Os avisos dos componentes (`avisosCombo` da API) ficam num só alerta recolhível com link para
    cada produto; os fiscais só se destacam com loja ativa que emite documento (`eu.lojas[].tipoEmissao`), senão viram
    uma nota discreta. Embalagens e códigos adicionais têm cabeçalho de colunas, sugerem a unidade FD/CX com fator > 1
    e mostram o preço unitário equivalente (R$ 108,00 ÷ 12 = R$ 9,00). As contas usam o decimal do `@genesis/shared`.
37. **Lojas › CD (depósito)**: sem campos de cupom e de menu digital (frase do rodapé, chave e "Usa menu digital"
    somem e vão vazios/desligados); "Fantasia" perde a dica "impresso no cupom".
38. **PDVs / Terminais** (ERP 12; `src/paginas/terminais`). Listagem (`/cadastros/pdvs`) com contadores por
    conexão, faixa "Ativações temporariamente bloqueadas" com **Liberar ativações**, alertas abertos de terminais
    (D20 e força bruta: ainda não há tela de alertas), códigos pendentes com Cancelar, filtros na URL (loja de
    contexto como padrão, situação, conexão, versão) e as 9 colunas da 12.2; detalhe (`/cadastros/pdvs/:id`) com os
    blocos da 12.4, histórico (auditoria + comandos) e as ações conforme a permissão: Revogar nos três modos
    (`<DialogoRevogar>`: imediato e perdido pedem o nº do caixa; a notificação do perdido diz quantos PINs e senhas
    foram anulados), Substituir (abre o `<ModalGerarCodigo>` travado no caixa, com o aviso da faixa reservada pelo
    salto de +1000 quando não houve confirmação), Ressincronizar (todos ou um fluxo), Enviar mensagem, Renomear e,
    com hardware alterado, Confirmar troca / Não reconheço. Terminal já revogado por outro motivo mantém só
    "Perdido/roubado" › "Terminal perdido/roubado" (`aceitaMarcarPerdido` do shared: o furto descoberto depois). O
    modal de gerar código lista os caixas por `GET /terminais/caixas-livres` (basta `terminais.ativar`, sem
    `lojas.ver`; o erro da consulta aparece no campo), inclusive o de um terminal em desativação, com aviso. A faixa
    de bloqueio substitui o alerta `ATIVACAO_FORCA_BRUTA` na listagem. Listagem, códigos e detalhe se atualizam a
    cada 30 s (`refetchInterval`). O status de conexão vem calculado da API com o `statusConexao` de
    `@genesis/shared` (mesmos limiares). A aba **Eventos com erro** (payload só com
    `terminais.gerenciar`); o retido mostra qual evento o segura ("Aguardando o evento nº 1 (tipo)", ERP 12.5); as
    ações da fila entraram na 1C (decisão 39). `renderizarComSessao` (testes) aceita o caminho da rota para telas com
    `useParams`. Fora desta versão: QR code do código (não há
    biblioteca de QR no ERP), "Novo caixa" e série NFC-e no modal (o caixa novo é cadastrado em Lojas › Caixas; série
    nova é fiscal, 3F), Renovar token, Solicitar logs, Código de recuperação e a aba Perdas prováveis. O cliente HTTP
    ganhou `patch`. O bloco **Saúde do computador** (disco livre, banco do caixa e fila de impressão do último
    heartbeat, com as cores do Painel de saúde do PDV e o que fazer escrito embaixo) chegou com a Central do PDV,
    bloco G15 (README do PDV › decisão 77; os limites em `nivelDiscoLivre`/`nivelFilaImpressao` do shared).
39. **Fila de decisão** (ERP 12.5; SYNC 11.4; Fase 1C, C8; `src/paginas/terminais/FilaDecisao.tsx`). A aba
    **Eventos com erro** carrega só quando aberta, paginada (`TAMANHO_PAGINA_FILA` = 50, `Pagination` do Mantine) e
    filtrável por situação e código; a coluna Agregado mostra o `resumo` da API ("Venda L01-C02-000123 · R$ 71,58 · 4
    itens"), também sem `terminais.gerenciar`. Com `terminais.gerenciar`, cada linha tem o menu **Ações**: Reprocessar
    e Aplicar com novo número (este só com `aceitaNovoNumero` do shared) pedem confirmação (`modals`) e mostram o
    desfecho numa notificação (`mensagemReprocessamento`: o evento e os dependentes reaplicados; o que continua com
    erro ou retido fica na tela até fechar); Descartar abre o `<DialogoDescartar>` com a justificativa (mínimo de
    `JUSTIFICATIVA_DESCARTE_MIN`) e, quando a API manda `confirmacaoDescarte`, o campo "Digite … para confirmar" (o
    botão só habilita com os dois; a API confere de novo); Ver payload. **Reprocessar todos com o código** lista os
    códigos de erro do terminal com a quantidade e cria a tarefa (ícone Tarefas). O menu da linha usa
    `hideDetached={false}`: dentro da tabela, o Floating UI dava a linha como fora da tela no jsdom e escondia o menu.
    Cada ação invalida `['terminais']` (detalhe, contador e fila) também no erro: o 409 do descarte ("já foi
    resolvido") fecha o diálogo e a lista volta sem a linha velha. Se a ação (ou o push, ou o lote) esvazia a página
    atual, a tela volta para a última página que ainda tem eventos, em vez de dizer que a fila está vazia; a
    paginação aparece também enquanto a página atual passa de 1. Os alertas da fila (`EVENTO_DESCARTADO` um a um,
    `EVENTO_COM_ERRO` somado por terminal) aparecem no detalhe e na listagem com "Ver eventos com erro"; o
    descartado tem **Ciente** (com `terminais.gerenciar`, a mesma janela "O que foi verificado" do token anterior).
    O "Ciente" continua só aqui no detalhe do terminal: o painel do Dashboard (C14, decisão 42) conta o alerta e leva
    a este detalhe; o "Ciente" no próprio painel é da Fase 5. O link para a venda espera a consulta de vendas (C12).
40. **Formas de pagamento por loja** (ERP 10.2; Fase 1C, C8b; dono, O9a/D25 e O23; README da API › decisão 136).
    O campo **Lojas** do formulário virou `MultiSelect` (vazio = todas as lojas, inclusive as novas; a forma só aparece
    no caixa das lojas escolhidas) e a listagem ganhou a coluna **Lojas** ("Todas" ou os nomes, `rotuloLojas`). Na aba
    Uso no PDV entrou **Exige liberação do supervisor no PDV**, e "Permite troco" virou **Dá troco**, desligado e
    bloqueado quando a integração não é "Nenhuma" ou o tipo é cartão ou PIX (`podeDarTroco`; trocar o tipo ou a
    integração para um desses desliga a flag), a mesma regra do zod e do CHECK. A forma que vale também numa loja que o
    usuário não tem (`detalhe.lojaIds` fora de `eu.lojas`, sem `todasLojas`) abre só leitura, com o aviso "esta forma
    também vale em loja a que você não tem acesso" — a API responderia 403 ao gravar —, e essa loja aparece no campo
    como **Loja sem acesso** em vez do id cru na pílula. A loja excluída não aparece: a exclusão da loja exclui os
    vínculos dela (README da API › decisão 136). Testes em `src/paginas/formas-pagamento/FormasPagamento.test.tsx` (a
    forma da Hermes e da Treino só leitura para o gerente da Hermes; a só da Hermes, editável).

41. **Consultas de vendas e caixa e dashboard real** (ERP 6, 14.9, 15.2–15.4; Fase 1C, C12; dono, O3/D12 e O10/D39;
    README da API › decisão 137; `src/paginas/vendas`). **Vendas** (`/vendas`, `/vendas/:id/:aba`), **Reforço de
    caixa** (`/vendas/reforcos`), **Sangria** (`/vendas/sangrias`) e **Fechamento de caixa**
    (`/financeiro/fechamentos-caixa`) saíram do "Em construção" (`pronto` no menu; `consulta()` em `rotas.tsx` dá à
    listagem e ao detalhe a mesma permissão de ver). As listagens usam o `<Listagem>` com o rodapé dos totais; as
    datas são o **dia operacional** (padrão "hoje" pelo corte de 05:00 da empresa, `diaOperacionalHoje`, D7); os
    filtros de operador e forma só aparecem com `usuarios.ver` e `formas_pagamento.ver` (as opções vêm dessas APIs);
    o filtro **Loja de treino** (sem / com / só ela; padrão sem) só aparece quando a empresa tem loja de treino
    (`eu.lojas[].treino`), e a loja de treino leva a marca "treino" nas tabelas e "(treino)" no `<SeletorLoja>`. O
    `<Listagem>` ganhou o filtro `oculto` (vem só pela URL, vai à API e sai com Limpar): o link "Ver as vendas da
    sessão" do fechamento abre `/vendas?sessaoCaixaId=…&dataInicial=&dataFinal=` (datas vazias explícitas: a sessão
    esquecida aberta tem vendas de mais de um dia). Enquanto o filtro oculto vale (continua em cada Pesquisar), a
    listagem mostra acima da grade um aviso (`rotuloOculto`) com **Remover**: sem ele, quem trocava as datas para ver o
    dia da loja inteira ficava preso a um caixa sem saber por quê. O detalhe da venda tem as abas Dados gerais, Financeiro (lucro só
    com `vendas.ver_lucro`), Documento fiscal (vazio até a 1D) e Histórico; o do movimento mostra o cancelamento feito
    no PDV e liga à sessão; o do fechamento mostra calculado × informado × diferença por forma (só aqui, O3), o cálculo
    do dinheiro refeito na nuvem com o aviso quando difere do calculado do PDV (evento da sessão ainda por chegar), os
    movimentos e as vendas; a sessão fechada pela nuvem mostra o alerta "o fechamento ainda não chegou" só enquanto
    não há fechamento (depois de o `caixa.fechado` tardio chegar, a situação é Fechada e fica uma nota). O `<Historico>` do `FormularioEntidade` passou a ser exportado para essas telas. No
    **Dashboard**, o card Vendas no mês ganhou o link Listagem (`/vendas` do mês, só as finalizadas, mesma loja), a
    tabela por loja marca a loja de treino e a caixa **Incluir loja de treino** manda `treino=incluir` (o link leva o
    mesmo). O mês começa vazio e a API escolhe o do dia operacional da empresa (D7; o campo mostra o que ela devolveu):
    antes do corte, no dia 1, o card continua no mês anterior junto com a coluna "hoje". No cadastro da loja entrou o
    switch **Loja de treino** (só não fiscal: o zod recusa com NFC-e/SAT). Fora: Exportar, Imprimir comprovante
    (templates, ERP 3.7), conferência do fechamento (Fase 3; quebra/sobra na Fase 4), Nova venda/cancelar/devolução
    (Fase 3) e os gráficos (Fase 5). Testes em `src/paginas/vendas/Vendas.test.tsx` (dia operacional, padrões e sessão
    da URL na listagem com o aviso e o Remover, venda cancelada e Financeiro, fechamento com a diferença e o aviso de
    divergência, sessão fechada pela nuvem antes e depois do fechamento tardio, Dashboard com a loja de treino e o mês
    da API) e `MovimentosCaixa.test.tsx` (Sangria: cancelada marcada, rodapé e o tipo de fechamento no filtro; detalhe
    com o cancelamento e o link da sessão só com `fechamentos_caixa.ver`; Fechamento de caixa: dia operacional padrão e
    "Somente com diferença").
42. **Painéis de alertas críticos e de caixas abertos no Dashboard** (ERP 6, 14.9; Fase 1C, C14; dono, O11 — padrão
    aplicado, roadmap D40; README da API › decisão 139; `src/paginas/Dashboard.tsx`). **Alertas críticos (N)** (com
    `terminais.ver`): os selos por tipo com o nome em português (`NOMES_ALERTA`: evento descartado, evento com erro,
    evento divergente, terminal desativado com eventos, token anterior reutilizado, tentativas de ativação) e os 10
    mais recentes, cada título com o link ao detalhe do terminal (`/cadastros/pdvs/:id`), onde se reprocessa, descarta
    ou dá "Ciente"; o de força bruta na ativação, sem terminal, leva à listagem (`/cadastros/pdvs`), onde fica o
    "Liberar ativações". A API só manda os tipos que têm essa tela, então nenhum selo sai com o código cru nem linha
    sem destino. **Caixas abertos há muito tempo** (com `fechamentos_caixa.ver`): loja · caixa com o link ao fechamento
    da sessão (`/financeiro/fechamentos-caixa/:id`), o operador e há quantas horas está aberto. Os dois só aparecem com
    algo a resolver. O **`EVENTO_DIVERGENTE`** (o mesmo evento recebido com outro conteúdo, SYNC 8.4) ganhou no detalhe
    do terminal só o **Ciente** (sem "Ver eventos com erro": ele não passa pela fila), com o exemplo "caixa conferido com
    o suporte", e na listagem o link "Ver o terminal". Testes em `src/paginas/importacao/Importacao.test.tsx` (os dois
    painéis, os nomes dos tipos e os links, inclusive o da força bruta) e `src/paginas/terminais/Terminais.test.tsx`
    (o "Ciente" do divergente).
43. **Alertas de lacuna de eventos no detalhe do terminal** (SYNC 8.6; Fase 1C, C15; README da API › decisão 140).
    O `LACUNA_DECLARADA` (crítico: o caixa declarou perdidos os eventos de uma faixa, com a liberação de um supervisor
    com `pdv.config.fiscal`) e o `LACUNA_RECUPERADA` (aviso: os eventos reais voltaram e substituíram os placeholders)
    aparecem no detalhe e na listagem do terminal com só o **Ciente** (`terminais.gerenciar`; sem "Ver eventos com
    erro": não passam pela fila), com o exemplo do que conferir. O declarado fecha sozinho quando todos os eventos da
    faixa voltam; entra também no painel de alertas críticos do Dashboard ("Lacuna de eventos declarada" em
    `NOMES_ALERTA`). Teste em `src/paginas/terminais/Terminais.test.tsx` (o "Ciente" da lacuna).
44. **Relógio dos terminais: coluna, campo e alertas** (SYNC 12.4, 21.2, 21.3; ERP 12.2, 12.4; Fase 1C, C16; README da
    API › decisão 141). A listagem ganhou a coluna **Relógio** e o bloco Sincronização do detalhe troca o "Atraso do
    relógio" em segundos pelo mesmo componente (`DesvioRelogio` em `rotulos.tsx`): o desvio do último heartbeat até
    2 min só com o valor ("30 s"); acima, um selo âmbar e, acima de 5 min, vermelho, com o sentido ("6 min adiantado";
    desvio = servidor − local, positivo é o computador atrasado) e a dica por extenso; o selo "hora não confirmada"
    quando o caixa não tem amostra confiável desde que o computador ligou (`relogioConfiavel = false`); "—" sem amostra
    e no revogado. Os limites são os de `nivelDesvioRelogio` (`shared`), os mesmos do alerta, e o texto da duração é o
    `duracaoLegivel` do `shared`, o mesmo do título do alerta (a partir de 48 h em dias: "3 dias atrasado" nos dois).
    O selo leva `data-nivel` (`normal`/`aviso`/`critico`). Alertas: o
    `RELOGIO_SUSPEITO` (a hora de um evento não bate com a da nuvem) tem o **Ciente** (`terminais.gerenciar`, com o
    exemplo "data, hora e fuso do computador acertados"); o `RELOGIO_DESVIO` não tem botão (fecha sozinho com o
    relógio acertado) e, crítico, entra no painel do Dashboard ("Relógio do computador errado"). Na listagem os dois
    levam a "Ver o terminal" (não à fila de eventos). O alerta `info` (a regressão que o caixa marcou) sai em azul
    (`corDoAlerta`); a API já as manda somadas por terminal ("voltou N vezes") e o "Ciente" dessa linha fecha todas.
    Testes em `src/paginas/terminais/Terminais.test.tsx` (o `<DesvioRelogio>` sozinho em cada faixa — normal sem selo,
    âmbar acima de 2 min, vermelho acima de 5 min, conferindo o `data-nivel` e a cor que o Mantine grava no selo, e os
    dias a partir de 48 h; a coluna com o nível crítico, o sentido, o "hora não confirmada" e o valor normal; no detalhe,
    o "Ciente" só no suspeito, o desvio crítico e a resolução enviada).

45. **Implantação › Prontidão da loja** (implantação do piloto, I5; README da API › decisão 143). Item novo no grupo
    Cadastros do menu, "Implantação › Prontidão da loja" (`/cadastros/implantacao/prontidao`), com `configuracoes.ver`
    (o gerente e o administrador já têm): só leitura, o seletor de loja (da URL, do contexto do cabeçalho ou a primeira
    ativa permitida), o resumo em faixa verde ("pronta para vender") ou vermelha ("faltam N itens"), com os contadores
    ok/avisos/faltas e a hora da conferência, e os grupos da API (Empresa, Loja e caixas, Usuários e liberações,
    Formas de pagamento, Catálogo, PDVs / Terminais, Operação da nuvem) com o ícone da situação (vermelho, âmbar,
    verde), a mensagem e o link da tela que resolve ("Resolver"; "Abrir" no ok; nenhum quando a solução está fora do
    ERP, como o backup da VPS). Dentro do grupo, falta antes de aviso antes de ok; "Só o que falta resolver" (na URL,
    `pendencias=1`) esconde os ok; "Conferir de novo" refaz a consulta (sem atualização automática: a tela é
    conferida de propósito no D-1 e no dia D, `docs/implantacao/roteiro-piloto.md`). No cadastro da loja (aba Dados,
    fora do CD), o bloco **PIX do recebedor (QR no caixa)**: chave, nome (até 25) e cidade (até 15) — o que a regra
    `formas.pix` pede. Os três campos só ficam editáveis com `lojas.editar_pix` (README da API › decisão 144; só o
    Administrador no seed): sem ela, ficam travados com a explicação e o resto da loja segue editável com `lojas.editar`.
    Sem `terminais.ver`, a Prontidão mostra o grupo PDVs / Terminais com um aviso só, sem o estado dos caixas.

46. **Tipos sem suporte no produto** (Fase 2, F2-B1; README da API › decisão 145; roadmap D43, **decidida pelo
    dono: complementos sim, variações não**). O select "Tipo" do formulário lista só os tipos de `GET /produtos/tipos-habilitados`
    (`useTiposProdutoHabilitados`; sem resposta da API vale o padrão do catálogo, com os dois tipos travados, nunca a
    lista inteira; guardada por 5 min, mas gravar uma dessas chaves em Configurações invalida a lista na hora): na criação e na cópia (Duplicar) não aparecem "Com variações" nem "Com complementos" enquanto as
    chaves `produtos.*_habilitados` estiverem desligadas; na edição aparece também o tipo gravado, e o tipo travado
    vindo da cópia de um legado mostra o motivo no próprio campo. O legado abre com o aviso "Tipo sem suporte nesta
    versão": no "Com variações", trocar para Simples antes da atualização do PDV que recusa produto com variações
    (F2-B34) — o select fica liberado mesmo com movimento, porque o legado sem grade troca como Simples (a API recusa
    se houver variação ativa); no "Com complementos", que o caixa continua vendendo sem os complementos (PDV 10.2).
    A listagem ganhou "Situação de cadastro = Tipo sem suporte" (vem de `SITUACOES_CADASTRO_PRODUTO`). As duas
    chaves aparecem em Configurações › Geral › Produtos como "módulo futuro", com a ajuda do que ligar cada uma faz.
    Testes em `Produtos.test.tsx` (o select da criação sem os dois tipos; o legado com o tipo gravado, o aviso e a
    troca liberada com movimento).

47. **Estoques permitidos no usuário e nos seletores** (Fase 2, F2-B5; README da API › decisão 149; roadmap D45,
    **decidida pelo dono em 05/11/2026, confirmada em bloco**). Os seletores de estoque (Acertos, Saldos, Lojas, Usuários) leem
    `GET /estoques`, que já devolve só os estoques permitidos (Master e `estoques.todos`, todos): nenhuma tela filtra
    por conta própria. No formulário do usuário, o campo passou de "Estoques adicionais permitidos" para **Estoques
    permitidos** (a lista inteira do que o usuário vê e movimenta, inclusive o CD; some para o Master), com a contagem
    dos estoques que o editor não vê e que continuam liberados. Como liberar a loja não libera mais o estoque dela, ao
    **marcar uma loja** o estoque dela entra na lista (se o editor o vê), e o gerente pode tirá-lo; desmarcar a loja
    não mexe nos estoques. Teste em `usuarios/FormularioUsuario.test.tsx` (só os estoques que a API devolve; a loja
    marcada traz o estoque dela e a loja sem estoque visível não traz nada).
    O campo do usuário busca **ativos e inativos** (`situacao=todos`): o inativo que o usuário já tem aparece como
    "Nome (inativo)" e fica na lista (pode ser tirado), e o inativo que ele não tem não é oferecido; ao mexer no campo,
    os ids que não são opção continuam no formulário. Assim a contagem "a que você não tem acesso" vale só para o que a
    API não devolve ao editor, e gravar sem tocar no estoque inativo não o retira do usuário (antes o seletor só via os
    ativos, e a primeira mudança no campo o apagava em silêncio). Os testes do mesmo arquivo cobrem a edição (inativo,
    contagem, PUT com o oculto e o inativo) e o Master sem o campo; `estoques/Acertos.test.tsx` cobre o seletor do
    acerto (sem o estoque da loja de contexto, o padrão cai no primeiro permitido) e os filtros de Acertos e Saldos.
48. **Lote no acerto e a chave da saída sem lote** (Fase 2, F2-B6; README da API › decisão 151; roadmap D48, **decidida
    (dono, 05/11/2026): mantém o padrão**, a venda sem lote baixa por FEFO). A tela de acertos ainda não escolhe lote (o bloco Validade/lotes do produto é do
    F2-B17), mas o item gravado com lote (pela API) aparece com "Lote <código>" abaixo do produto e o `loteId` volta no
    salvar enquanto o produto da linha for o do lote: editar o rascunho não tira o lote do item (trocar o produto da
    linha tira). Configurações › Geral › Estoque ganhou **"Saída sem lote de produto com lote"**
    (`estoque.lote_baixa_sem_informar`): "Baixar dos lotes, o que vence primeiro (FEFO)" (padrão) ou "Não baixar o saldo
    por lote". Teste em `estoques/Acertos.test.tsx` (o rascunho com item de lote mostra o lote e o PUT o devolve).
49. **Tipo de Estoque editável** (Fase 2, F2-B7; ERP 13.6; README da API › decisão 152; roadmap D55, **decidida pelo
    dono em 05/11/2026**). `/estoque/tipos` virou cadastro (`cadastro('/estoque/tipos', 'tipos_estoque', …)`): a
    listagem continua a tabela inteira (o mesmo `GET /tipos-estoque` dos seletores, poucos registros, sem paginação),
    com o nome como link e **Novo tipo** para quem tem `tipos_estoque.criar`, e o formulário `/estoque/tipos/:id` usa o
    `useCadastro` (versão, 409, Histórico). A coluna **Uso** passou a sair da **chave de sistema** e não do nome (a chave
    derivada do nome procurava `'avariado'`, que nunca casava com o `'avaria'` do seed, e quebraria com o tipo
    renomeado); os tipos da empresa mostram "—". De onde o caixa vende **não** vem da chave: o tipo marcado como padrão
    (qualquer que seja) ganha "as vendas do caixa baixam deste tipo" no Uso, e o Disponível é só "o padrão de fábrica".
    As travas da API aparecem como chaves desabilitadas: o tipo padrão não se desmarca (só marcando "Padrão" em outro),
    e marcar "Padrão" liga e trava "Vendável" e "Ativo" (desmarcá-lo antes de salvar devolve os dois valores de antes);
    o "Vendável" do Disponível e do Vasilhame vazio não muda, o Vasilhame vazio não se inativa e **nunca é o padrão** (o
    "Padrão" fica desabilitado nele: padrão é sempre vendável, e a API recusaria com o erro num campo travado); as
    mesmas regras (`errosRegraTipoEstoque`) são conferidas antes do PUT, com o erro no campo; **Excluir** só aparece no
    tipo da empresa que não é o padrão (a API recusa o já usado). Antes de salvar, a tela **avisa**: marcar outro padrão
    ("as vendas futuras do caixa e os documentos sem tipo passam a baixar deste tipo, e \"Disponível\" deixa de ser o
    padrão") e mudar o "Vendável" ("o saldo deste tipo passa a descer para o caixa" / "deixa de descer, só com saldo
    zero"), as duas com os PDVs de todas as lojas ressincronizando o estoque; depois de salvar, a notificação diz
    quantos PDVs foram avisados (`terminaisRessincronizados`). Tipo novo nasce **não vendável**. A gravação e a
    exclusão (`aoExcluir` do `useCadastro`) invalidam também a lista dos seletores (`['opcoes', 'tipos-estoque']`) do
    acerto e dos saldos, e o padrão gravado invalida o detalhe em cache dos outros tipos (o anterior perdeu a marca e
    mudou de versão: sem isso, voltar a ele mostrava o padrão velho e salvar dava 409). Teste em
    `estoques/TiposEstoque.test.tsx`.
50. **"Mudar tipo" no acerto** (Fase 2, F2-B8; ERP 13.5, 13.6; README da API › decisão 153). O tipo de ajuste ganhou a
    quarta opção, **Mudar tipo**: o seletor do tipo vira **Tipo de origem** e aparece o **Tipo de destino** (obrigatório,
    sem a origem nas opções), a coluna do saldo vira "Saldo na origem" e o custo e os totais são os da Saída (o custo
    médio da origem). Com origem vendável e destino não vendável, um aviso diz que a quantidade sai do saldo que os PDVs
    vendem. O destino só vai à API na mudança de tipo (trocar o tipo de ajuste esconde o campo e não o manda), e o
    contrato recusa a falta dele antes do POST. Os seletores de tipo passaram a manter na lista o tipo gravado mesmo
    inativo (o acerto antigo mostra o nome dele). O cabeçalho fecha cada linha em 12 colunas: a primeira (estoque, tipo
    e tipo de ajuste) não muda com o tipo de ajuste, então o controle não sai do lugar ao escolher "Mudar tipo", e o
    destino abre a segunda linha, com a data, o motivo e o responsável estreitados para caber. Testes em `estoques/Acertos.test.tsx` (o destino exigido, o aviso, o
    corpo com origem e destino, e a Entrada sem o destino).
51. **Importar contagem, folha de contagem e lote na grade do acerto** (Fase 2, F2-B9; ERP 13.5; README da API ›
    decisão 154). No "Definir" em rascunho já salvo, **Importar contagem** abre o modal do arquivo do coletor ou da
    planilha (CSV/TXT, `código;quantidade`), com "Produto que já está no rascunho: Somar / Substituir" (padrão Somar) e
    "Zerar os não contados" (desligada): **Ver prévia** manda o arquivo sem gravar e mostra os totais, os avisos (a
    divisão acima de 5.000 itens, o que foi somado), a tabela "Não entram no rascunho" (ambíguo com os produtos, não
    encontrado, combo, variação e linha inválida, com as linhas do arquivo) e a dos itens (os códigos lidos com o
    fator do fardo, o lido em unidades, o que o rascunho tinha e o contado que fica; com divisão, ou com o produto que
    já estava noutro rascunho da mesma contagem, a coluna "Rascunho": "Este", "Novo N" ou o Nº do outro, onde a soma é
    gravada); os avisos trazem também o cabeçalho ignorado, o `1.000` lido como decimal (pode ser milhar) e os
    produtos com leitura recusada que o "Zerar" não zera. **Gravar no rascunho** manda o mesmo arquivo com a versão do
    acerto, recarrega o formulário e, na divisão ou com outro rascunho alterado, avisa os números (a notificação fica
    até ser fechada). Mudar o arquivo ou uma opção descarta a prévia. As
    tabelas desenham até 200 linhas (a gravação leva o arquivo inteiro). **Imprimir** (com o estoque escolhido, em
    qualquer situação) abre o modal da folha: cega (padrão) ou com o saldo, ordem por localização ou nome, marca e
    categoria; "Abrir para imprimir" abre `/estoque/folha-contagem` numa aba nova (`estoque_acertos.ver`), que chama a
    impressão do navegador assim que os dados chegam, com a coluna "Contado" em branco e a linha de assinatura; o
    cabeçalho e o menu não saem no papel. A grade ganhou a coluna **Lote** na Entrada, na Saída e na mudança de tipo,
    quando algum produto da grade tem lote no estoque (ou a linha já tem): o lote do produto com validade e saldo, ou
    "Sem lote" ("Sem lote (FEFO)" na saída); fora do "Definir" o mesmo produto pode vir em mais de uma linha (um lote em
    cada), e os itens gravados passaram a ser casados pelo id do item. Testes em `estoques/Acertos.test.tsx` (a prévia,
    com o produto somado no outro rascunho Nº 9, os campos do multipart e a gravação com a versão; o botão só no "Definir" em rascunho e a folha aberta com as
    opções; a folha cega sem a coluna de saldo e a com saldo, e a impressão chamada; o lote escolhido indo no PUT).
52. **Aba "Compensações" no acerto** (Fase 2, F2-B10; ERP 13.1.5 regra 4; README da API › decisão 155;
    `estoques/CompensacoesAcerto.tsx`). O acerto efetivado ou estornado ganhou a aba **Compensações** (com o número
    no rótulo; no rascunho não aparece): sem nenhuma, um texto explica quando elas surgem; com elas, duas tabelas, os
    movimentos anulados por este acerto e os deste acerto anulados por outro "Definir" (com o link para ele). Cada linha
    tem a hora do fato, o produto e o lote, a quantidade compensada, o custo (só com "Ver custo"), o movimento
    compensado com o documento (link para a venda com `vendas.ver`, e para o acerto), o terminal (link para o PDV com
    `terminais.ver`, e o nº do evento; "ERP" no fato do ERP), quando a nuvem o recebeu, o relógio e a situação
    ("Valendo" ou "Estornada", com a data, o acerto e o motivo na dica; quando outro "Definir" compensou o fato de novo
    no estorno, "Compensado de novo pelo Acerto Nº 5", com o link, porque o movimento continua anulado e o texto da aba
    diz isso). O relógio suspeito pinta a linha de laranja,
    mostra o selo "Suspeito" com os motivos e o desvio na dica, põe um aviso no topo da aba e o **marcador laranja na
    própria aba** (`comAviso` do `<FormularioEntidade>`, novo: a aba que pede atenção sem ser erro; o `comErro` continua
    vermelho e prevalece); a regressão marcada pelo caixa é o selo cinza "Corrigido", sem destaque, e o desvio grande
    com a hora confiável é "Confiável" com o desvio na dica ("a hora do fato já foi corrigida por ele"; a API só conta
    o desvio sem a hora confiável). Acima de 5.000, a aba avisa que mostra as primeiras. Testes em
    `estoques/Acertos.test.tsx` (a aba com o marcador, o aviso, os links, o custo, a linha suspeita com a dica, a
    recebida estornada; o aviso "Mostrando as primeiras 2 de 6.000", o "Corrigido" e o desvio corrigido sem destacar a
    linha nem a aba, a estornada com o link para a substituta; sem compensações, sem "Ver custo" e sem os links; o
    rascunho sem a aba).
53. **Hora da contagem e CD na importação; aba "Conferência" no acerto** (Fase 2, F2-B11; README da API › decisão
    156; roadmap D46 e **D47, decidida pelo dono em 05/11/2026 (ajustável)**; `importacao/Importacao.tsx`,
    `estoques/ConferenciaAcerto.tsx`). Na **Importação** de produtos, "Atualizar estoque" abre dois campos: **Estoque
    que recebe a contagem** (os estoques permitidos; vazio = o da loja; o sem loja aparece como "(sem loja)") e
    **Data/hora da contagem** (obrigatória, sem padrão: a hora da exportação do Nuvem3 ou da contagem, com os atalhos
    "Agora", "Hoje, 07:00 (antes de abrir)" e "Ontem, 23:00 (depois de fechar)" no calendário). Com um estoque
    escolhido a **Loja** fica opcional (a descrição avisa: só para o preço da loja e o estoque mínimo); sem a hora, o
    "Pré-visualizar" fica desabilitado. Mudar o estoque ou a hora descarta a prévia. O resultado lista todos os acertos
    gerados (acima de 5.000 produtos, mais de um) e lembra a aba "Conferência". O **acerto "Definir"** com itens
    gravados (rascunho ou efetivado; o estornado não) ganhou a aba **Conferência**: o veredito ("Conferido" verde ou
    "Fora da tolerância" vermelho), os totais a custo (contado, sistema, a diferença com sinal e a soma dos módulos,
    só com "Ver custo"), a diferença total em % com o limite e quantos itens passam do limite por item; a tabela com o
    contado, o sistema na hora da contagem (com o compensado das vendas tardias, quando há), a diferença, o %, o custo
    e a diferença a custo, com os itens fora em vermelho e primeiro; no rascunho, o aviso de estimativa. Os campos
    **Tolerância total (%)** e **Tolerância por item (%)** (vazios = o configurado, mostrado no placeholder) e
    **Recalcular** trocam os limites só na consulta. Para isso o `<FormularioEntidade>` ganhou a aba **`consulta`**,
    que fica fora do `fieldset` desabilitado do documento somente leitura (os campos da consulta funcionam no acerto
    efetivado). As tolerâncias estão em **Configurações › Geral › Estoque** ("Conferência: tolerância total/por
    item"). O `simularApi` dos testes passou a guardar o `FormData` do multipart em `corpo`. Testes em
    `estoques/Acertos.test.tsx` (o veredito, os totais, o item fora destacado com o compensado, os limites da consulta
    na query e o "Conferido"; o rascunho estimativa sem custo; a Entrada e o estornado sem a aba) e
    `importacao/Importacao.test.tsx` (a hora obrigatória pelo atalho, indo na confirmação; o CD sem loja, com o estoque
    e a hora no multipart e os dois acertos no resultado).
54. **Formulário do produto: categorias em árvore, relacionados e "Ajustar"** (Fase 2, F2-B12; ERP 8.2.7, 8.2.8,
    8.2.11; README da API › decisão 157; `produtos/BlocosProduto.tsx`). **Categorias**: no lugar do MultiSelect, a
    árvore (`montarArvoreCategorias`) com checkboxes, a **estrela** da principal ao lado de cada marcada e a busca
    (abre o caminho até o resultado). A primeira marcada vira a principal; desmarcar a principal passa a estrela à
    próxima marcada (como o MultiSelect fazia). Abre expandida até as marcadas; o resto, recolhido. **Nova
    categoria** (com `categorias.editar`) abre o modal com o nome e a categoria pai (até a profundidade máxima) e cria
    pelo `POST /categorias` da tela de categorias; a nova já vem marcada, com o caminho aberto. **Produtos
    relacionados** (bloco novo, depois de Categorias): Inserir (o `<SeletorProduto>` sem o próprio produto, o tipo
    Sugestão/Substituto/Acessório e "Criar relação inversa"), a grade com o tipo editável por linha, "Nos dois
    sentidos" quando o outro já aponta para este **com o tipo gravado** (`tipoGravado` da linha: trocar o tipo é
    excluir e incluir na API, e a inversa do tipo antigo não vale para o novo, então a linha volta a oferecer o
    checkbox "Criar relação inversa") e Remover; o mesmo produto com o mesmo tipo não entra duas vezes. A inversa
    altera o outro produto: sem `produtos.editar` o checkbox não aparece (a linha diz "Só neste sentido") e a API
    recusa. O erro da lista inteira (o teto de 50) aparece acima da grade, e o da inversa recusada (o outro produto
    já tem 50), no checkbox da linha. O formulário manda sempre a lista inteira (`paraCorpo`); o Duplicar
    copia os relacionados só neste sentido. **Estoque**: o botão **Ajustar** (com `estoque_acertos.criar`, no produto
    gravado) abre o modal com o estoque (os permitidos e ativos; padrão: o do primeiro saldo **que está nas opções**,
    pois os saldos trazem também o estoque inativo, ou o único), o tipo de estoque (padrão: o Disponível), o **saldo
    atual** do estoque × tipo, a **nova quantidade**, o motivo (as sugestões do acerto) e a **hora da contagem**
    (padrão: agora). O modal fica montado no bloco: a hora é renovada a cada abertura e, se o usuário não mexer nela,
    o POST vai **sem** `dataContagem` e a API usa o instante da requisição (a hora da tela, cortada no minuto ou da
    abertura, descontaria da contagem as vendas feitas até o clique). Valida pelo `ajusteEstoqueProdutoSchema` antes de chamar a API;
    o sucesso avisa "Acerto Nº N efetivado: +X na contagem" e recarrega os saldos do bloco. No produzido, no serviço,
    no "Com variações" e no produto sem controle de estoque (o tipo gravado), o bloco diz por que não há ajuste, sem
    o botão; no combo continua só a tabela dos montáveis. Testes em `produtos/BlocosProduto.test.tsx` (2 categorias
    com a principal pela estrela no PUT, a estrela que passa à próxima, a "Nova categoria" criada e marcada; o
    relacionado nos dois sentidos, a inserção com a inversa, a remoção e a lista no PUT, o repetido recusado, a troca
    de tipo que tira o selo e manda a inversa, sem `produtos.editar` sem o checkbox, os erros da lista e da inversa;
    o Ajustar com o POST sem `dataContagem` e o saldo recarregado, a hora da abertura com o relógio avançado entre a
    montagem, o fechamento e a reabertura, o estoque padrão fora do inativo, a validação sem chamar a API, o
    produzido e o usuário sem a permissão sem o botão).
55. **Bloco Fornecedores no produto, `<SeletorPessoa>` e cadastro rápido de fornecedor** (Fase 2, F2-B13; ERP 3.4,
    8.2.14, 13.3; README da API › decisão 158; `produtos/BlocosProduto.tsx` › `BlocoFornecedores`,
    `componentes/seletores/SeletorPessoa.tsx`, `componentes/CadastroRapidoFornecedor.tsx`). **Bloco** (depois de
    Produtos relacionados) só com `geral.produto_usa_fornecedores` ligada, lida em `useUsaFornecedores` da mesma
    consulta dos tipos habilitados (`GET /produtos/tipos-habilitados` › `usaFornecedores`; Configurações a invalida ao
    gravar a chave). **Escondido, o corpo não leva `fornecedores`** (`paraCorpo(v, { comFornecedores })`) e a API mantém
    os vínculos: desligar a chave não apaga o que a NF-e aprendeu. Inserir (o `<SeletorPessoa categoria="fornecedor">`;
    o primeiro vínculo nasce principal) e a grade com código no fornecedor, EAN, unidade de compra, fator, o **custo do
    fornecedor** (só com `produtos.ver_custo`, na unidade do produto; D49), o último custo e a última compra (só
    leitura, vêm da compra), o principal (marcar um desmarca os outros) e Remover. O fornecedor da linha mostra o selo
    "inativo" ou, quando a pessoa foi excluída depois do vínculo, "excluído" (`excluida` do `PessoaOpcao`; a linha
    continua gravável e volta inteira no PUT, README da API › decisão 158). **Usar como preço de custo** (o ícone R$ ao
    lado do custo, fora do combo, cujo custo é calculado) preenche o preço de custo do Cabeçalho e recalcula o markup
    com o preço atual, como o Cabeçalho faz ao mudar o preço; a gravação é a de sempre (com o histórico de preços). O
    **409** do código já ligado a outro produto cai no campo da linha ("Já ligado ao produto N - nome") e, com
    `produtos.editar`, a linha oferece **Mover o vínculo para este produto**, que marca `moverVinculo` (a linha avisa
    "Sai do outro produto ao gravar"; editar o código desfaz). O Duplicar copia o fornecedor, a unidade, o fator e o
    custo, **sem** o código e o EAN do fornecedor (o mesmo código na cópia seria o 409), um vínculo por fornecedor (sem
    o código, CX 12 e CX 24 do mesmo fornecedor seriam o mesmo; fica o principal, que vem antes) e sem o histórico de
    compra. **`<SeletorPessoa>`** (ERP 3.4): busca a partir de 2 caracteres no `GET /pessoas` (até 20 ativas, filtradas
    pela categoria), pelo nome/apelido/código ou, quando o termo tem cara de documento, pelo CPF/CNPJ sem a máscara; sem
    `pessoas.ver` avisa na lista. Com a categoria Fornecedor e `pessoas.criar_fornecedor`, `pessoas.criar` ou
    `pessoas.editar`, o **"+"** abre o
    **cadastro rápido** (o documento digitado na busca já vem no campo): CNPJ ou CPF, nome, fantasia, IE, telefone e o
    endereço opcional (o `<CamposEndereco>`; a UF só entra com ele), validado pelo `cadastroRapidoFornecedorSchema`
    antes da API; a resposta avisa se cadastrou, se a pessoa já existia e passou a ser fornecedora, ou se já era
    fornecedora, e já escolhe a pessoa no seletor. O perfil Estoquista do seed vê o "+" desde a decisão do dono de
    05/11/2026 (ganhou `pessoas.criar_fornecedor`, o cadastro rápido, README da API › decisão 165, e depois também
    `pessoas.criar`, o cadastro completo de pessoas, decisão 168). Testes em `produtos/Fornecedores.test.tsx` (escondido sem a chave e o PUT sem a lista; o vínculo
    X com "CX24-ABC" e fator 24, o principal único e a lista inteira no PUT; o 409 na linha (com os `detalhes` no
    formato real, `DetalhesConflitoFornecedor`) e o "Mover o vínculo" no segundo PUT; o fornecedor excluído com o selo e
    a linha inteira no PUT; o custo levado ao preço de custo com o markup; sem `produtos.ver_custo` sem as colunas de
    custo; o "+" com a validação local, o POST e a pessoa escolhida; só com `pessoas.criar_fornecedor` com o "+", sem
    nenhuma das três sem o "+"; o Duplicar com um
    vínculo por fornecedor e o corpo sem a lista com o bloco escondido).
56. **Recebimento manual: telas, cadastro rápido de produto e espelho** (Fase 2, F2-B16; ERP 13.3, 3.3, 3.7; README da
    API › decisões 159–161; `paginas/estoques/Recebimentos.tsx` (listagem e formulário), `recebimentoItens.ts` (as
    contas e regras da grade, sem React), `RecebimentosEspelho.tsx`, `componentes/CadastroRapidoProduto.tsx`; menu
    "Recebimento manual de produtos" pronto). **Listagem** `/estoque/recebimentos` com os filtros da ERP 13.3
    (Fornecedor — a lista dos fornecedores, com `pessoas.ver` —, Id, Cód. remessa, Estoque, período e "Movimentado?") e
    as colunas Fornecedor (o link), Data, Cód. remessa, Movimentado?, Id, Estoque e Total. **Formulário**
    `/estoque/recebimentos/:id`: Fornecedor (`<SeletorPessoa categoria="fornecedor">` com o "+" do cadastro rápido,
    decisão 55), Loja (a de contexto ou a primeira permitida que não é de treino), Estoque de destino (o vinculado à
    loja; troca junto com a loja enquanto não for escolhido à parte — a nota em nome de uma loja pode entrar no CD, D6),
    Tipo de estoque (o padrão), Data (hoje; a API confere no fuso da loja), Cód. remessa, Frete, Outras despesas,
    Desconto, "Tem prazo de validade" e Observações; "Gerar financeiro?" **escondido** até a Fase 4. Os **dados de
    compra** da grade (`GET /recebimentos/dados-produtos`, decisão 161 da API) são lidos em blocos de 100 produtos
    (`dadosCompraEmBlocos`; o recebimento aceita 990 itens e o contrato, 200 ids por consulta) e juntados; os anteriores
    ficam na tela enquanto a consulta com o produto novo responde (`keepPreviousData`), e o Salvar e o "Salvar e
    movimentar" esperam os novos (o botão fica carregando): sem eles, a base do markup, o lote obrigatório e o preço da
    loja cairiam no padrão sem aviso. Se a consulta falhar, um aviso com "Tentar de novo" aparece no topo e o
    recebimento não é gravado. **Grade**
    (`<GradeItens>`): Produto ou código de barras (o `<SeletorProduto>` só com os tipos com saldo próprio; agora
    devolve também o **termo digitado**: o código lido que é de uma **embalagem de compra** do produto — o fardo, pelo
    `GET /recebimentos/dados-produtos` — preenche a Embalagem e o Fator; o EAN lido põe a quantidade 1, ERP 3.3),
    Embalagem (a unidade do produto ou as embalagens de compra), Fator (o da embalagem, só leitura; digitável sem ela,
    a caixa sem EAN), Quant., No estoque (quantidade × fator), Preço compra, Total, **Rateio** (frete + outras −
    desconto) e **Custo final** — as mesmas contas do shared que a movimentação grava (`contasEntradaRecebimentoTexto`),
    então a tela mostra o R$ 5,10 do critério antes de movimentar —, **Markup % ⇄ Preço venda** (o preço proposto
    começa no preço atual **na loja do recebimento** — o próprio da loja, quando ela tem, ou o geral, como o movimentar
    compara o "só da loja" —; vale o último digitado: o markup refaz o preço e acompanha o custo final, o preço refaz o
    markup; a base é a de `produtos.custo_base_margem`, decisão 161, e a nota abaixo da grade diz qual), **Atualizar
    preço** (geral, só da loja ou não; o "Salvar" e o "Salvar e movimentar" **perguntam uma vez** para os itens com o
    preço diferente do atual na loja ainda sem resposta, e cada linha pode ser trocada depois; na loja com preço
    próprio, a pergunta avisa que o preço geral não vale nela. O "não" gravado **fica** ao reabrir — inclusive o dos
    itens com o preço igual, que vão como "não" —: só editar o preço ou o markup da linha a volta a "sem resposta" e
    à pergunta, então reabrir não pergunta de novo sobre o já respondido nem sobre o preço do produto mudado depois; quem
    não pode gravar o rascunho, só movimentar, nunca recebe a pergunta nem regrava) e Lote, Validade e Fabricação
    (`dd/mm/aaaa`) quando o
    cabeçalho pede validade, o produto pede lote no PDV ou já tem lote cadastrado. A linha fica vermelha com o erro
    (local ou da API, casado pela posição entre as linhas preenchidas; as vazias não vão no corpo). **"Cadastrar novo
    produto"** (com `produtos.criar`) abre o modal reutilizável `CadastroRapidoProduto`: nome, EAN, unidade (UN), NCM
    pelo `<BuscaNcm>`, marca, categoria e preço de venda, gravado pelo `POST /produtos` como um Simples com controle de
    estoque e a tributação vazia (nada fiscal na Fase 2), o EAN repetido confirmado conforme `geral.ean_duplicado`; o
    produto entra na primeira linha sem produto. O modal aceita valores iniciais (`inicial`: nome, EAN, unidade, NCM,
    custo e preço) para a vinculação da NF-e (F2-B19). **Ações** por situação e permissão: Salvar (rascunho, com
    `recebimentos.criar`/`editar`), Excluir (rascunho), **Salvar e movimentar** (`recebimentos.movimentar`; confirma,
    grava o rascunho só se for novo ou alterado — nunca sem `recebimentos.editar`: quem só movimenta movimenta o que
    está gravado — e movimenta; no novo, a tela passa a ser a do rascunho gravado **antes** do movimentar, para o
    movimentar recusado (sem "Produtos: Alterar preço", lote, conflito, rede) não deixar a tela em "novo" e a nova
    tentativa gravar um segundo rascunho com os mesmos itens; a **pergunta do preço de custo** (D49) volta como 422 e
    abre o modal com cada produto, o preço de custo atual e o desta compra — Sim/Não repete o movimentar com a
    resposta), **Estornar** (movimentado, `recebimentos.estornar`, com o motivo obrigatório num modal que avisa que o
    preço não volta) e **Imprimir**: o **espelho** `/estoque/recebimentos/:id/espelho` em aba nova, pela impressão do
    navegador (o padrão "Impressão" do plano da Fase 2; sem o motor de PDF da ERP 3.7), com o cabeçalho, os itens
    (embalagem, quantidade no estoque, preço de compra, rateio, custo final, preço de venda e lote) e os totais. O
    aviso de **remessa repetida** aparece no topo com o link para os outros recebimentos e numa notificação ao gravar.
    Testes em `estoques/Recebimentos.test.tsx` (as contas da grade e o R$ 5,10; lote e validade obrigatórios; o novo
    com o código do fardo preenchendo embalagem, fator e quantidade, o rateio e o custo final na linha, o markup que
    refaz o preço, a pergunta do preço e o corpo do POST; "Salvar e movimentar" sem regravar o que não mudou, com a
    pergunta do preço de custo e a resposta no segundo movimentar; o "não" gravado com o preço diferente do atual, sem
    pergunta nem PUT, e a pergunta de volta ao editar o preço; só `recebimentos.movimentar`, sem pergunta nem PUT; o novo
    com o movimentar recusado (403) que passa à tela do rascunho gravado e não cria outro; a loja com preço próprio na
    proposta e no aviso da pergunta; a falha dos dados de compra com o aviso e sem gravar; a consulta em blocos, o preço
    atual na loja e o "não" que volta a "sem resposta"; os botões do movimentado, a remessa repetida e o
    estorno com motivo; sem `recebimentos.movimentar` nem `produtos.criar`, sem os botões; o cadastro rápido de produto
    pondo o produto na grade, com o corpo de `corpoProdutoRapido` do shared; a listagem; o espelho) e o e2e curto
    `e2e/fluxo-recebimento.spec.ts` (o recebimento de
    fardo de ponta a ponta, com o produto novo no formulário, a movimentação, o espelho e o saldo).
57. **Bloco Validade do produto: lotes e o saldo de cada lote** (Fase 2, F2-B17; ERP 8.2.12; README da API › decisão
    162; D57 do roadmap; `produtos/BlocosProduto.tsx` › `BlocoValidade`, `valores.ts` › `LoteForm`). **Bloco** depois
    de Estoque (8.2.11 → 8.2.12), fora dos **tipos sem saldo próprio** (`TIPOS_SEM_SALDO_PROPRIO` do shared: combo,
    serviço, produzido e "Com variações", a mesma lista que tira o "Ajustar" do bloco Estoque e que o recebimento
    recusa; sem estoque próprio, sem lote; nesses tipos o corpo não leva `lotes` e a API mantém o que houver). O
    **"Solicita lote no PDV"** saiu de Outras informações para o bloco (o recebimento exige lote e validade do produto; a
    escolha do lote no caixa é da Fase 3, e a descrição diz que até lá a venda sem lote segue Configurações › Geral ›
    Estoque › "Saída sem lote de produto com lote", com o padrão FEFO entre parênteses: com "Não baixar" o saldo por
    lote não muda com a venda, D48). **Incluir lote** abre uma linha com **Loja** (as lojas ativas cujo estoque o
    usuário pode ver — `/auth/eu` › `lojas[].estoqueId`, sem depender de `estoques.ver` —, mais "Todas as lojas"), Lote,
    Validade, Fabricação, Fornecedor (`<SeletorPessoa categoria="fornecedor">`, decisão 55) e Ativo; no lote gravado a
    Loja vira texto com **a loja e o estoque vinculado** em que o lote vale ("Loja 1 · Estoque Loja 1", mesmo sem
    saldo; o estoque sem loja só, ou "Todas as lojas"): **o estoque não muda depois de gravado** (excluir e criar
    outro; o 422 da API cai na linha). Abaixo de cada lote, somente leitura, o **saldo por estoque e tipo** do
    `GET /produtos/:id/saldos` › `lotes` (a mesma consulta do bloco Estoque, em cache), "Sem saldo" no gravado sem
    saldo; o selo "vencido" pela data do navegador. O **lote com movimento** (do detalhe, `temMovimento`) não tem
    "Remover" (o tooltip diz para inativar); o 422 da lista (o lote com saldo, movimento ou acerto em rascunho que saiu)
    aparece acima da grade. Os **gravados inativos** ficam atrás de "Mostrar os inativos (N)" (a linha com erro aparece
    sempre). **O corpo leva só o que mudou** (revisão do bloco): `LoteForm.original` guarda os campos do detalhe, e
    `paraCorpo` manda em `lotes` só os lotes novos e os alterados — mais o gravado sem mudança com a mesma (loja, lote)
    de um deles, para o zod apontar o repetido em vez de a API reaproveitar o gravado em silêncio — e em
    `lotesExcluidos` os ids que o "Remover" tirou; sem mudança no bloco, o corpo não leva lotes. Assim o produto com
    centenas de lotes criados pelo recebimento (o lote com histórico não sai, D57) continua gravável: o teto de 200 é
    do que muda numa gravação. `errosParaFormulario` traz a linha N do corpo de volta à linha da grade (também o
    "(linha N)" da mensagem do repetido) e o erro de `lotesExcluidos` para cima da grade. Resumo do bloco fechado:
    quantos lotes, o próximo vencimento entre os ativos e "pede lote no PDV". O **Duplicar não copia os lotes** (são
    da mercadoria do produto de origem). Testes em `produtos/Validade.test.tsx`, com o `Date` do navegador fixo em
    05/11/2026 (os lotes com a loja e o estoque só leitura, o saldo de cada lote, o vencido, a descrição da chave e o
    "Remover" desligado com movimento; o lote novo com a loja escolhida, a loja de estoque não permitido fora da lista,
    o "Solicita lote no PDV" e o PUT só com o novo e o excluído; os inativos escondidos e o repetido com um gravado sem
    mudança; o 422 na linha certa da grade e na lista; os tipos sem saldo próprio sem o bloco e sem a lista no corpo, a
    troca de preço sem lotes, a cópia sem lotes; 250 lotes gravados e um alterado passando no zod).
58. **Chave da assinatura da NF-e de entrada em Configurações** (Fase 2, F2-B18; ERP 9.1, 13.4; README da API ›
    decisão 163; roadmap D50, **decidida pelo dono em 05/11/2026**). Configurações › Geral ganhou o bloco **"NF-e de
    entrada"** com **"Assinatura do XML que não confere"** (`notas_entrada.assinatura_invalida`): "Avisar (quem importa
    confirma)" (padrão), "Recusar a nota" ou "Não conferir a assinatura". É a primeira chave do grupo `notas_entrada`
    (o `CamposConfiguracoes` pede os grupos pelas chaves exibidas, então a API passou a aceitar o grupo no filtro). As
    telas da NF-e (`/estoque/notas-entrada`) são do F2-B19.
59. **Recebimento de NF-e: upload por arrastar, listagem e a nota em abas** (Fase 2, F2-B19; ERP 13.4; README da API
    › decisão 164; D6 e D50 do roadmap). O menu "Recebimento de NFe" ficou pronto (`/estoque/notas-entrada`).
    **Listagem** (`ListaNotasEntrada`, `paginas/estoques/NotasEntrada.tsx`): no topo, com `notas_entrada.importar`, a
    área de upload (`EnvioNotasEntrada`, `NotasEntradaEnvio.tsx`) — arrastar e soltar ou "Escolher arquivos" (`.xml` e
    `.zip`, vários; o mesmo arquivo não entra duas vezes; tipo, até 100 arquivos e 20 MB conferidos antes de enviar), o
    "Estoque de destino" opcional (vazio = o estoque da loja do CNPJ do destinatário de cada nota) e "Importar NF" — e
    o aviso fixo "Sem consulta à SEFAZ…"; o resultado mostra cada arquivo (importada, já importada com o link para a
    nota existente — só quando o usuário vê a loja e o estoque dela —, recusada com o motivo, o fornecedor cadastrado
    pelo emitente e os avisos de assinatura/totais/rastro). O lote grande vira tarefa, e a **própria tela a acompanha**
    (`AcompanharTarefa`: `GET /tarefas/:id` a cada segundo até `concluida`/`falhou`, com o progresso e a mensagem da
    tarefa; no fim, a mesma `TabelaResultados` com `tarefa.resultado.resultados`, ou a mensagem da falha — ex.: quem
    pediu perdeu a permissão ou o estoque), como a importação de planilha; o ícone Tarefas do cabeçalho é do F2-B30.
    Os estoques da área de envio e do Destino da nota vêm do mesmo `useEstoques` (`NotasEntradaEnvio.tsx`), e o "20
    MB" das mensagens vem do shared (`TETO_UPLOAD_NFE_TEXTO`/`MENSAGEM_ENVIO_GRANDE_NFE`). Sem `@mantine/dropzone` (nenhuma dependência
    nova): a área usa os eventos de arrastar do navegador e o `FileButton`. A listagem tem os filtros Nome (emitente),
    Loja, Período (emissão ou recebimento), Datas, Situação e Número/Chave e as colunas da ERP 13.4, sem
    "Manifestação" e sem "Novo" (a nota só nasce do XML). **A nota** (`FormularioNotaEntrada`, rota `:id/:aba?`):
    "Ignorar nota" (modal com o motivo obrigatório) e "Reabrir" no cabeçalho, os avisos (assinatura, SEFAZ) e as
    abas **Dados da nota** (nota, emitente com o link para o fornecedor, totais, transporte, protocolo e assinatura, e o
    **Destino** editável — loja permitida, estoque e tipo — com a nota pendente ou pronta), **Duplicatas** (somente
    leitura; viram contas a pagar na Fase 4) e **XML** (formatado por `formatarXml`, uma marca por linha com recuo, e
    "Baixar XML" com o arquivo original). A aba "Itens e vinculação" é do F2-B20 (decisão 61) e movimentar/estornar do
    F2-B21.
    Testes: `NotasEntrada.test.tsx` (formatação do XML, as regras do envio, o upload com o estoque e o resultado com os
    links, o arrastar com o lote em tarefa acompanhada até o resultado de cada arquivo, a tarefa que falha com a
    mensagem, a tela sem a permissão de importar, as abas com a troca do destino e o
    download do XML original, e Ignorar/Reabrir com a versão).

60. **Respostas do dono de 05/11/2026 no recebimento e nas configurações** (Fase 2; README da API › decisão 165;
    roadmap D47 e D56). **Estorno com saldo negativo** (`Recebimentos.tsx`): o "Estornar" manda `confirmarNegativo:
    []`; o 422 com `campos.confirmarNegativo` (quem pode deixar negativo: Master ou "Permite saldo negativo no ERP")
    troca o conteúdo do modal pela lista de `detalhes.saldosNegativos` ("O saldo ficará negativo em:", cada produto e
    lote com o saldo de agora e o final) e "Estornar mesmo assim", que repete o pedido com **a lista mostrada** em
    `confirmarNegativo` (não um "sim" geral: a API só estorna se ela cobrir os saldos de agora). Se uma venda
    sincronizou e a conta mudou, o 422 volta com a lista nova: o modal a mostra com "O saldo mudou desde a
    confirmação… confirme de novo" e o próximo "Estornar mesmo assim" manda a lista nova. Sem a permissão a recusa
    aparece como antes, sem a confirmação. **Preço no recebimento**: com `podeAlterarPreco = false` nos dados de
    compra ("Altera Preço do Produto no ERP" = Não e sem `produtos.alterar_preco`), o markup, o preço de venda e
    "Atualizar preço" da linha ficam só leitura, o salvar não abre a pergunta "geral / só desta loja" e todo item vai
    com "Não" (`itemParaApi` com `podeAlterarPreco`), inclusive a linha de um rascunho gravado com "geral" ou "só da
    loja" por quem podia: a coluna mostra "Não atualizar", um aviso (`preco-descartado`) diz que a mudança gravada não
    será aplicada, e o "Salvar e movimentar" regrava o rascunho com "Não" antes de movimentar (sem isso a
    movimentação do gravado seria 403 e não haveria como trocar a resposta na tela). Quem só movimenta (sem
    `recebimentos.editar`) não regrava e movimenta o que está gravado, como antes. Enquanto os dados não chegam vale o
    padrão da chave (ligada), e quem grava espera os dados. **Tolerância da conferência (D47)**: conferido que as duas
    chaves aparecem e se editam em Configurações › Geral › Estoque e, por loja, em Lojas › Parâmetros (Herdar ×
    Personalizar); nada mudou na tela. **Cadastro rápido de fornecedor**: o "+" do `<SeletorPessoa>` aparece também
    com `pessoas.criar_fornecedor` (a permissão estreita do Estoquista). Na resposta seguinte do dono o Estoquista
    ganhou também `pessoas.criar` (README da API › decisão 168): a tela de Pessoas já mostrava o "Novo" e o formulário
    da pessoa nova com ela, e a pessoa gravada fica somente leitura sem `pessoas.editar`; nada mudou no código. Testes: `Recebimentos.test.tsx` (a lista e a
    confirmação, a lista que mudou e a segunda confirmação, a recusa sem permissão, o recebimento sem poder mudar o
    preço e o rascunho gravado com "geral" regravado com "Não" antes de movimentar), `Fornecedores.test.tsx` (o "+"
    só com `pessoas.criar_fornecedor`) e `Configuracoes.test.tsx` (as duas chaves no bloco Estoque, editáveis na
    empresa e na loja).

61. **Recebimento de NF-e: aba "Itens e vinculação"** (Fase 2, F2-B20; ERP 13.4.1, 8.2.14; README da API › decisão
    166). A nota ganhou a aba **Itens e vinculação** (`AbaItensNota`, `paginas/estoques/NotasEntradaItens.tsx`, com as
    regras sem React em `notasEntradaItens.ts`; a contagem "resolvidos/total" no título da aba e no bloco Itens da aba
    Dados). Cada item do XML mostra o código, a descrição, os EANs ("SEM GTIN" quando falta), o NCM, o CFOP (só o do
    XML) e as quantidades comercial e tributável, e ao lado o **produto** (`<SeletorProduto>` com os tipos que têm
    estoque próprio), a **origem** ("Vínculo anterior", "EAN da embalagem" ou "Manual"), a embalagem de compra do
    produto (o fator vem dela), o **fator** com "Fator confirmado" e a quantidade no estoque (qCom × fator), o custo de
    entrada por unidade (o mesmo cálculo do shared que o F2-B21 grava), o lote e a validade quando o item tem `rastro`
    ou o produto tem lote, e o preço de venda proposto com o **markup ⇄ preço** do recebimento (o último digitado vale,
    sobre a base de `produtos.custo_base_margem`, decisão 56; o preço atual na loja) e "Atualizar preço" (escondido e
    "Não" sem `podeAlterarPreco`, decisão 60). **Sem vínculo gravado, a sugestão da API vem preenchida e com o fator
    por confirmar** (decisão técnica deste bloco: o usuário confere cada fator; "Confirmar todos os fatores" marca de
    uma vez os itens com produto e um fator válido); escolher outro produto volta o fator ao da sugestão (quando é o
    produto dela), ao do vínculo aprendido ou ao qTrib/qCom da nota, e qualquer mudança no fator ou na embalagem tira
    a confirmação. **O fator apagado ou inválido não se confirma** (revisão do bloco): "Fator confirmado" fica
    desativado e "Confirmar todos" pula a linha, e a API recusa o vazio confirmado com "Informe o fator" (antes ele
    virava 1 confirmado: 10 CX entravam 10 UN). O **fator que diverge do vínculo aprendido** com o fornecedor fica com
    a borda laranja e "Vínculo anterior: fator X" (e o produto diferente do aprendido, com um aviso); sem essa
    divergência, o fator que **diverge das quantidades da própria nota** (qTrib/qCom ≠ 1, `fatorDivergeDaNota`) fica
    com a mesma borda e "Pelas quantidades da nota: fator X" (a caixa de 12 vinculada com fator 1, por exemplo, na
    primeira nota do fornecedor). "Ignorar item" pede o motivo num modal (o item ignorado mostra o motivo e
    "Desfazer", que devolve a linha como estava antes de ignorar, com o produto e o fator confirmado; só o item que já
    veio ignorado do servidor volta pela sugestão de agora, `desfazerIgnorar`); "+" ao lado do produto (com
    `produtos.criar`) abre o **Cadastrar novo produto** do
    recebimento (decisão 56) pré-preenchido com o item: nome, EAN da unidade (cEANTrib, senão cEAN), a unidade
    tributável, o NCM, o **CEST** (campo novo no modal, que só aparece quando quem abre o conhece) e o custo por
    unidade; o produto criado entra na linha com o fator por confirmar. "Salvar vinculação" manda todos os itens ao
    `PUT /notas-entrada/:id/itens` com a versão; os erros da API (`itens.N.campo`) aparecem no item, e a nota que fica
    pronta avisa "pronta para movimentar". A aba fica sempre montada (trocar de aba não perde o que foi digitado) e
    recomeça pelo gravado quando a versão da nota muda. Sem `notas_entrada.importar`, ou com a nota fora de
    pendente/pronta, tudo fica só leitura. Os dados de compra (embalagens, lote, saldo e custo médio, preço da loja) vêm
    de `GET /notas-entrada/dados-produtos`, em blocos (`dadosCompraEmBlocos` do recebimento). Movimentar e estornar
    são do F2-B21 (decisão 62). Testes: `NotasEntradaItens.test.tsx` (a linha a partir da sugestão e do vínculo gravado, a origem, o
    fator divergente do vínculo e o das quantidades da nota, o fator vazio que não se confirma, o "Desfazer", a troca
    do produto e o corpo do `PUT`; a aba com a origem, o custo e o destaque, "Confirmar todos os fatores", ignorar com
    motivo e gravar; o erro da API na linha certa (`itens.0` na cerveja, e não nas outras) e o fator editado que perde
    a confirmação; o fator apagado com a caixa e o "Confirmar todos" desativados; o "Desfazer" num item já vinculado
    que grava o produto e o fator confirmado; o "Cadastrar novo produto" com o nome, o EAN da unidade, o CEST e o corpo
    do `POST /produtos` com o NCM e o custo 4,0000; e a aba só leitura sem a permissão e com a nota movimentada, mesmo
    com `notas_entrada.importar`).

62. **Recebimento de NF-e: Movimentar e Estornar** (Fase 2, F2-B21; ERP 13.4; README da API › decisão 169). O
    cabeçalho da nota ganhou as ações (`AcoesMovimentacaoNota`, `paginas/estoques/NotasEntradaMovimentar.tsx`), com as
    mesmas perguntas do recebimento manual (decisões 56 e 60): **Movimentar** (com `notas_entrada.movimentar`) aparece
    na nota aberta e só fica ativo na **"pronta"** (na pendente, desabilitado com a dica de vincular ou ignorar todos os
    itens); confirma num modal (o estoque de destino, os itens a lançar e os ignorados, e que entra o que está
    **gravado** na aba de itens) e, quando o custo da nota muda o preço de custo de algum produto (D49), abre "Atualizar
    o preço de custo?" com o atual e o desta nota ("Sim, atualizar" / "Não, manter"). **Estornar** (com
    `notas_entrada.estornar`, na movimentada) pede o motivo e, quando o estorno deixaria saldo negativo e quem estorna
    pode deixar (Master ou "Permite saldo negativo no ERP", D56 com aviso), mostra a lista "O saldo ficará negativo
    em…" e "Estornar mesmo assim" devolve a lista mostrada (se a API perguntar de novo, a lista nova e o aviso "o saldo
    mudou"). Abaixo do título, "Movimentada em … por …" e, na estornada, "Estornada em … por …: motivo"; o erro da ação
    aparece num alerta abaixo do cabeçalho. Na aba **Itens e vinculação**, a nota movimentada mostra o **custo gravado**
    (o das chaves de quando a nota entrou, `custoUnitario`), e não a prévia pelas chaves de agora; e o item com mais de
    um lote no `rastro`, com o lote sugerido mantido, avisa "Entra em N lotes do rastro: …" com a parte de cada lote (a
    mesma divisão da API, `partesLoteRastroNfe` do shared; trocar o lote tira o aviso). Testes: `NotasEntrada.test.tsx`
    (o "Movimentar" desabilitado na pendente e ausente sem a permissão; a pronta confirmada com a pergunta do preço de
    custo e os dois corpos, `atualizarPrecoCusto` nulo e depois `true`, e quem movimentou; o erro da movimentação no
    alerta; o estorno com o motivo obrigatório, a lista do saldo negativo e o corpo com a lista confirmada, e a
    estornada sem "Estornar") e `NotasEntradaItens.test.tsx` (o custo gravado da movimentada e o aviso da divisão pelo
    rastro, que some com o lote trocado).
    Na revisão do bloco: o **erro por item** do Movimentar (422/403 em `itens.N.campo`: o lote já cadastrado com outra
    validade, a embalagem que deixou de ser de compra, o produto que passou a pedir lote, o código do fornecedor ligado a
    outro produto sem "Produtos: Editar") deixou de virar só "Verifique os itens destacados": o alerta lista "Item
    <nItem>: <mensagem>" de cada item apontado (`erroAcaoNota`, com o número do item na nota, não a posição) e a aba
    Itens e vinculação destaca o campo na linha, como no erro do "Salvar vinculação" (`errosAcao` da `AbaItensNota`,
    até a linha ser alterada). A pergunta do preço de custo e a confirmação do saldo negativo no estorno passaram a ser
    um componente só para o recebimento e a NF-e (`paginas/estoques/ConfirmacoesEntrada.tsx`: `PerguntaPrecoCusto`,
    `ConfirmacaoNegativoEstorno` e `useConfirmacaoNegativo`; o texto muda só em "desta compra"/"desta nota"), para a
    regra D49/D56 não divergir entre as duas telas; o teste do "o saldo mudou" do recebimento cobre as duas. Teste:
    `NotasEntradaItens.test.tsx` (o 422 com `itens.0.validade` e `itens.1.produtoId`: o alerta com "Item 7: …" e
    "Item 2: …" e as duas linhas destacadas).

63. **Transferência: "Em trânsito" e "Divergência a tratar" no produto e nos saldos** (Fase 2, F2-B26; ERP 8.2.11,
    16.4; README da API › decisão 174). O bloco **Estoque** do produto (`BlocoEstoque` em `FormularioProduto.tsx`) e a
    tela **Saldos de estoque** (`paginas/estoques/Saldos.tsx`) ganharam a coluna **Em trânsito** (o enviado para o
    estoque e ainda não recebido) e a **Divergência a tratar** (a diferença recebida a menor ainda sem tratamento, na
    linha da **origem**, em laranja), com "—" quando zero (quase toda linha não tem pendência). No produto, a
    "Divergência a tratar" só aparece quando alguma linha a tem; o "Em trânsito", sempre. A linha do estoque que ainda
    não tem saldo lançado mas tem mercadoria a caminho vem da API com saldo zero (aparece no produto e na lista). Os
    estoques permitidos e o tipo de estoque de cada linha são os da API (a tela não filtra de novo); o "Ajustar" continua
    pelo saldo, sem contar o em trânsito. A chave `estoque.transferencia_alerta_dias` ("Alerta de transferência parada
    (dias)", Configurações › Geral › Estoque, inteiro) entrou em `rotulos.ts`. Testes: `BlocosProduto.test.tsx` (60 a
    caminho da Loja 2 sem saldo e 10 a tratar no CD; sem divergência, a coluna não aparece) e `Acertos.test.tsx` (o em
    trânsito na linha da lista e as duas colunas).

64. **Transferência de estoque: telas e romaneio** (Fase 2, F2-B27; ERP 13.7, 3.3, 3.7; README da API › decisões 171 a
    175). `paginas/estoques/Transferencias.tsx` (listagem e formulário), `transferenciaItens.ts` (as regras puras) e
    `TransferenciasRomaneio.tsx`; rotas `/estoque/transferencias`, `/novo`, `/:id` e `/:id/romaneio` (o segmento fixo
    ganha do `:id/:aba?`); o item do menu ficou pronto.
    - **Listagem**: filtros Nº, origem (os estoques permitidos de `GET /transferencias/origens`, também os inativos),
      destino (os mesmos mais os de `GET /transferencias/destinos`, porque o destino pode estar fora deles), situação, "Período por" (criação ou envio) e as datas; colunas Nº (o link),
      origem, destino, data de criação, de transferência (envio) e de recebimento, quantidade de itens e situação.
    - **Formulário** (o padrão do recebimento: `useCadastro`, `FormularioEntidade`, `GradeItens`, 409 com
      "Recarregar", 422 nos campos e nas linhas): origem entre os estoques permitidos e ativos (`GET
      /transferencias/origens`, mais a origem gravada; o padrão é o único permitido ou o primeiro depósito, o CD), destino de `GET /transferencias/destinos` **sem a origem** (trocar
      a origem para o destino escolhido limpa o destino), tipo de estoque, data, motivo, observações e a NF-e emitida por
      fora (só anotação, D6). Grade: produto (só os tipos com saldo próprio), **lote** (vazio = FEFO; aparece quando
      algum produto tem lote), **saldo na origem**, quantidade (enviada), **em embalagens** ("5 FD + 3 UN", pela
      embalagem de compra de maior fator), e depois do envio **recebida**, **diferença**, **tratamento** ("A tratar" ou o
      escolhido) e o custo do envio (com `produtos.ver_custo`). A coluna de variação fica para o PR-12 (D43). O saldo, os
      lotes e a embalagem do rascunho vêm de `GET /transferencias/dados-produtos` (sem as permissões do acerto); o
      gravado, do detalhe.
    - **Botões por situação e permissão** (`acoesTransferencia`, as transições do ERP 13.7 com as conferências da API;
      quem tem a origem ou o destino sai do próprio detalhe, `origemPermitida` e `destinoPermitido`, calculados pela
      API, e não de `GET /estoques`, que exige `estoques.ver` — a tela pede só as permissões da transferência, e o
      estoque de origem inativado depois do rascunho não tira os botões de quem o tem): no rascunho, Salvar, Excluir,
      **Sugerir reposição** e **Salvar e enviar** (grava antes; quem só tem `transferencias.enviar` envia o gravado sem
      alteração) com a origem, e Cancelar; em trânsito, **Receber** (o destino e `transferencias.receber`) e **Cancelar
      envio** (a origem); recebida com divergência, **Tratar diferença** (a origem ou o destino); a **NF-e de fora**
      depois do envio (a origem e `transferencias.enviar`); o **Romaneio** sempre que o documento está gravado (desligado
      com alteração não salva). Recebida e cancelada só imprimem.
    - **Sugerir reposição** mescla na grade: o produto já nela sem lote recebe a quantidade sugerida, o novo entra numa
      linha nova e o resto fica; os avisos da API viram notificação. O **403 em `estoqueDestinoId`** (decisão 173: a
      sugestão mostra o saldo do destino) marca o campo e explica: "o estoque de destino está fora dos seus estoques
      permitidos… Monte a carga à mão, ou peça a quem tem acesso ao destino".
    - **Receber** abre a conferência numa grade de **linhas fixas** (prop nova `linhasFixas` do `GradeItens`: edita os
      campos sem inserir nem remover linhas; Enter e ↑/↓ como na grade), com a enviada já preenchida (o conferente
      corrige o que faltou), a diferença por linha, o aviso de quantos itens vão ficar com divergência e o botão
      **Receber tudo como enviado** (com confirmação). A recebida acima da enviada bloqueia o Confirmar.
    - **Tratar diferença**: a grade fixa dos itens com diferença sem tratamento, um "Retornar à origem"/"Baixar como
      perda" por linha (e os atalhos "Todos: …"); manda só os escolhidos (o parcial deixa os outros a tratar).
    - **O alerta `TRANSFERENCIA_PARADA` aberto** (`alertaParada` do detalhe) aparece no topo, em laranja, com o título e
      a mensagem da varredura.
    - **Os erros por item da ação** (o saldo insuficiente do envio, `itens.N.quantidade`) ficam num estado à parte do
      `form.errors`, porque a recarga do rascunho gravado logo antes do envio (o `setValues` do `useCadastro`) podia
      limpá-los antes de a linha aparecer em vermelho; saem na edição da grade.
    - **Romaneio** (impressão pelo navegador, aba nova com `imprimir=1`, como o espelho do recebimento): o cabeçalho da
      empresa, a origem e o destino (estoque, loja com razão social e CNPJ, endereço), os itens com código, lote,
      embalagem, a quantidade na embalagem e em unidades, a coluna **Conferido** em branco (ou a recebida, depois do
      recebimento), os totais, as observações e três campos de **assinatura** (expedido, transportado, recebido e
      conferido). Avisa que não substitui a NF-e de transferência quando ela for exigida (nada fiscal).
    - Testes: `Transferencias.test.tsx` (as transições por situação e permissão — rascunho, em trânsito na loja e no
      CD, divergência, recebida e cancelada —, a linha, a sugestão mesclada, a conferência, o tratamento, a embalagem e
      a consulta em blocos; e as telas: a listagem com as opções dos filtros de origem — o inativo também — e de
      destino — a Loja 2 que o CD não vê, e a busca com ela —, o rascunho com a origem inativada depois (Salvar,
      Excluir, Cancelar e o seletor de origem continuam), o rascunho com o 403 da sugestão e depois a sugestão aplicada,
      o "Salvar e enviar" com o 422 no item, o recebimento a menor com o alerta parado, o conferente só com
      `transferencias.ver` e `receber` usando o "Receber tudo como enviado" — sem nenhuma chamada ao `GET /estoques`,
      que as referências do teste respondem com 403 —, o tratamento como perda, o 409 do cancelamento e o romaneio), `GradeItens.test.tsx` (linhas fixas) e o e2e `e2e/fluxo-transferencia.spec.ts` (CD →
      Loja 2 com 5 fardos, o romaneio, 58 recebidos de 60 e a perda; os saldos 40 e 58 no fim), fora do CI.

65. **`<Relatorio>` paginado no servidor e ícone Tarefas no cabeçalho** (Fase 2, F2-B30; ERP 3.5, 3.6, 5.1; README da
    API › decisão 177). A casca dos relatórios (`componentes/relatorio/Relatorio.tsx`) e o componente comum das tarefas
    (`componentes/tarefas/`) que os relatórios do PR-7 em diante usam; nenhum relatório real ainda (chegam no F2-B31..B33).
    - **Paginação no servidor** (`config.paginacao`): `pagina` manda `pagina` e `tamanho` e espera o `total` da API
      (primeira, anterior, "Página X de Y", próxima, última e "N registros"); `cursor` manda `tamanho` e o `cursor` e
      espera o `proximoCursor` (primeira, anterior e próxima), para o relatório que lê o razão em ordem e não conta o
      total (a Movimentação analítica, F2-B32). A página, o tamanho (20, 25, 35 ou 50, os do `paginacaoQuerySchema`;
      padrão 50 ou o `tamanhoPadrao`) e o cursor ficam na **URL** com os filtros: o link reabre a mesma página. O Filtrar
      e a troca de tamanho voltam à primeira (o tamanho escolhido continua), e também a troca da loja de contexto do
      cabeçalho quando o filtro de loja vem dela (fora da URL): a página ou o cursor da URL eram da loja anterior, e a
      tela os tira da URL (sem nova entrada no histórico) e já consulta a primeira página da loja nova. No cursor, o
      "Anterior" usa os cursores já vistos, guardados no **estado da entrada do histórico** junto com o cursor da URL
      (`cursoresAnteriores`), não no estado da tela: o Voltar e o Avançar do navegador trazem a página e a pilha juntas,
      e o rótulo "Página N", o botão Anterior e o cabeçalho da impressão continuam certos; o link aberto com cursor só
      tem "Primeira" ("Página aberta pelo link"). Os totais da tabela (`totais`) são do relatório
      inteiro, vindos da API. PDF e Imprimir saem da página aberta, com "Página X de Y (N registros)" no cabeçalho.
    - **Seleção de linhas opcional** (`config.selecao`): a coluna de marcação (da página aberta, com "todas da página"),
      a barra "N selecionada(s)" com as ações do relatório (`acoes(linhas, limpar)`, ex.: o "Definir NCM" em lote do
      F2-B41) e "Limpar seleção". Trocar de página ou de filtros limpa a seleção. Nada disso sai na impressão.
    - **Exportação** (`config.exportar`, normalmente `exportarPelaApi(<chave>)`, a rota comum `GET
      /relatorios/<chave>/exportar` do F2-B29, com os filtros e sem a página): Excel (.xlsx) e **CSV**. Até 50 mil linhas o
      arquivo baixa na hora; acima, a API responde `202 { tarefaId, linhas }` (o cliente HTTP ganhou o `baixarOuTarefa`,
      que lê o `202` como JSON) e a tela mostra a notificação, o aviso "Exportação em segundo plano · N linhas" com o
      andamento e, no fim, o link do arquivo; a mesma tarefa aparece no ícone Tarefas, que é atualizado na hora. A
      recusa (o teto de 5 milhões, as 2 exportações pendentes por usuário) vem na notificação de erro.
    - **Ícone Tarefas** (`componentes/tarefas/IconeTarefas.tsx`, no cabeçalho do `Layout.tsx`, entre a loja de contexto
      e o tema): o contador das tarefas do usuário na fila ou executando e o painel com as 50 mais recentes de `GET
      /tarefas` (o tipo, a data, a situação, o progresso e a mensagem, o motivo da falha, o link "Baixar arquivo" — 7
      dias, sem passar da retenção — ou "O arquivo expirou"). A forma da resposta virou contrato
      (`RespostaTarefas`/`TarefaUsuario` em `packages/shared/src/tarefas.ts`, com os rótulos dos tipos e das situações).
      Quando uma tarefa vista em andamento termina, uma notificação avisa (ERP 3.6).
    - **Consulta econômica** (`componentes/tarefas/tarefas.ts`): a lista é pedida uma vez ao abrir o ERP (válida por
      1 min) e só se repete a cada **5 s** enquanto houver tarefa em andamento ou com o painel aberto (abrir o painel
      consulta na hora); a tarefa acompanhada numa tela (`useTarefa`, `GET /tarefas/:id`) se repete a cada **2 s** só
      até terminar (antes, 1 s na Importação e no upload de NF-e), e ao terminar atualiza a lista. Com a aba do
      navegador em segundo plano nada se repete (o padrão do TanStack Query). Uma **falha passageira** (sem conexão,
      a API reiniciando na implantação, um 502) não para o acompanhamento: enquanto a última resposta mostrava tarefa
      em andamento, a consulta continua, a cada **15 s** (`INTERVALO_APOS_ERRO_MS`), e quando a API volta a tela chega
      ao resultado e o ícone avisa da conclusão sozinhos. Só a recusa da API (4xx: sem permissão, tarefa inexistente)
      para de vez, e a primeira lista que falha (sem lista nenhuma) espera o painel ser aberto. Na tela, o
      `AndamentoTarefa` mostra "Não foi possível acompanhar a …" com "Tentar novamente" acima da barra, que fica no
      último andamento recebido (o upload de NF-e também deixa fechar o quadro); o painel do ícone mostra o aviso com
      "Tentar novamente" também sobre a última lista recebida. Quem pede uma tarefa (exportação, importação, lote de NF-e)
      invalida a lista, e o ícone começa a acompanhar sem esperar.
    - **Permissão**: `GET /tarefas` não tem permissão própria (cada um vê as suas), mas o ícone só aparece — e só
      consulta — para o Master e para quem tem alguma permissão que cria tarefa em nome do usuário
      (`PERMISSOES_COM_TAREFA`: `relatorios.exportar`, `produtos.importar`, `pessoas.importar`,
      `notas_entrada.importar`, `terminais.gerenciar` e `pdv.config.fiscal`, a de quem autoriza a faixa no PDV e em
      nome de quem sai o reprocessamento depois da lacuna). Tipo novo de tarefa com outra permissão entra na lista.
    - **A Importação e o upload de NF-e** passaram a usar o mesmo componente (`AndamentoTarefa`: a barra, a mensagem, a
      falha e o conteúdo da concluída; `DownloadTarefa`: o botão do arquivo ou o aviso de expirado) e o mesmo
      `useTarefa`; o resultado de cada um continua na própria tela, e o aviso cita o ícone Tarefas.
    - Testes: `Relatorio.test.tsx` (o relatório de teste com **100 mil linhas** paginando num servidor simulado — só a
      página vai e volta, a URL com página e tamanho, a última página, a troca de tamanho, o Filtrar e o link com a
      página —, o cursor com próxima, anterior e primeira, a seleção, e o critério de pronto: no `Layout` de verdade, a
      exportação que vira tarefa mostra o aviso, o andamento e o contador do ícone e, quando termina, o link no aviso,
      a notificação e o link no painel), `Tarefas.test.tsx` (o intervalo da lista, o painel com cada situação, o vazio,
      quem não tem permissão — sem ícone e sem consulta — e a consulta que falha) e `http.test.ts` (o
      `baixarOuTarefa`). O relatório de teste só existe nos testes (nenhum relatório falso em produção); o e2e com um
      relatório real fica para o F2-B31 (Estoque Atual; decisão 66).
66. **Relatório Estoque Atual com o modal de ajuste** (Fase 2, F2-B31; ERP 16.4, 13.6, 13.1.5, 3.1, 3.5; README da
    API › decisão 178; `src/paginas/relatorios/EstoqueAtual.tsx` (novo), `ModalAjustarEstoque` em
    `src/paginas/produtos/BlocosProduto.tsx`, `menu.ts` (o item pronto), `rotas.tsx`; o primeiro relatório de verdade
    no `<Relatorio>` da decisão 65). Rota `/relatorios/estoque-atual` (`relatorios.estoque_atual`).
    - **Filtros** (gravados na URL pelo `<Relatorio>`, gerado só no Filtrar): Nome/código (nome, código interno ou
      EAN), **Loja (estoque)** — começa no estoque da loja de contexto (ERP 3.1; sem ela, ou fora dos permitidos,
      "Todas") e tem a opção **"Todas (soma dos permitidos)"** (`estoqueId=todas`, que a API lê como vazio) —, Marca,
      Departamento (a categoria e as filhas, pelo caminho da árvore), Tipo de estoque, Estoque (situação do saldo:
      Todos/Positivo/Zerado/Negativo/Abaixo do mínimo), Produtos (ativos/inativos/todos), **Vencendo em (dias)** e
      **Saldo em (data-base)**; "Loja de treino" (sem/com/só) quando a empresa tem uma (`useFiltroTreino`, D39).
    - **Colunas** (as do Nuvem3 e as novas): Ref. Interna, Produto (link para o cadastro), Preço Custo (custo médio),
      Venda, Atacado, iFood, Est. Mínimo, Est. Atual (na data-base, "Saldo em dd/mm/aaaa"), Em trânsito, Divergência a
      tratar (laranja; "—" sem pendência e na data-base), Vencendo (só com o filtro: a quantidade dos lotes e a
      validade mais próxima), Custo total, Venda total, Unidade, Estoque e Tipo. As de custo só aparecem com
      `produtos.ver_custo` (a API também as manda nulas). Cards e linha de totais do relatório inteiro (itens, custo
      total, venda total; o "Saldo em" com a data-base), paginação por página no servidor (`paginacao: 'pagina'`), e o
      Exportar com Excel/CSV pela API (`exportarPelaApi('estoque-atual')`: até 50 mil linhas baixa, acima vira tarefa
      no ícone Tarefas), PDF e Imprimir.
    - **Ajuste no clique do saldo** (com `estoque_acertos.criar`): o saldo é um botão ("Ajustar o saldo de <produto>
      em <estoque> (<tipo>)") que abre o **mesmo** `ModalAjustarEstoque` do "Ajustar" do produto (decisão 54), agora
      com opções: o estoque da linha fixo (`estoqueFixo`), o tipo da linha (`tipoInicial`, trocável), o nome do
      produto, os rótulos "Gravar"/"Fechar" (ERP 16.4) e o envio para `POST /relatorios/estoque-atual/ajustar`
      (origem `relatorio_estoque`). O "Saldo atual" de cada tipo vem do próprio relatório filtrado no produto e no
      estoque, então acompanha a troca do tipo; a hora da contagem segue a regra do modal (sem mexer, vai vazia e vale
      o instante da gravação). Depois de gravar, a notificação "Acerto Nº … efetivado" e o relatório consultado de
      novo. Não abre no **"Todas"** (a soma não é de um estoque; a dica pede para escolher a loja), na
      **data-base** (é o saldo de outro dia, ERP 16.4 "sem ajuste nesse modo") nem no **tipo de estoque inativo** (a
      API recusa acerto nele; a dica "Tipo de estoque inativo: reative o tipo para ajustar"). E o modal, se ainda
      receber um `tipoInicial` inativo, avisa e deixa o tipo vazio até o usuário escolher (antes caía calado no
      padrão, e o "Saldo atual" e o ajuste eram de outro tipo). Nos filtros **Zerado** e **Abaixo do mínimo** vêm
      também os produtos sem movimento no estoque (saldo 0, decisão 178 da API): o clique lança a contagem inicial.
      O "mover entre tipos" continua pelo acerto "Mudar tipo" (13.5).
    - Testes: `EstoqueAtual.test.tsx` (as colunas e os filtros mandados à API; sem "Ver custo" sem as colunas de
      custo e com o "Todas" como padrão sem loja de contexto; o clique no saldo com o modal, o "Saldo atual" da
      consulta do produto acompanhando a troca para Avaria, o corpo do ajuste e a tabela consultada de novo (contando
      só as consultas sem `produtoId`, as da tabela); o tipo inativo sem o clique e o modal com o tipo inicial
      inativo, que pede o tipo; a data-base e o "Todas" sem o clique; a coluna do "Vencendo"), o
      `BlocosProduto.test.tsx` de sempre (o "Ajustar" do produto com o modal generalizado) e o e2e
      `e2e/fluxo-estoque-atual.spec.ts` (também o e2e da casca da decisão 65 com um relatório de verdade: o filtro da
      marca, 20 por página e a página 2 com o total da API, a data-base de ontem, o ajuste no clique de 15 para 12, o
      acerto "Relatório Estoque Atual" na lista e o Excel que vira tarefa com o link no aviso e no ícone Tarefas; o
      servidor do e2e baixa na hora só até 10 linhas, `E2E_EXPORTACAO_NA_HORA`).
67. **Relatório Movimentação de Estoque, visão analítica** (Fase 2, F2-B32; ERP 16.5, 3.1, 3.5; README da API ›
    decisão 179; `src/paginas/relatorios/MovimentacaoEstoque.tsx` (novo), `src/componentes/listagem/Listagem.tsx`
    (os filtros `multisselecao` e `componente`), `src/componentes/relatorio/Relatorio.tsx` (a `nota` e os filtros
    usados das multisseleções), `menu.ts` (o item pronto), `rotas.tsx`). Rota `/relatorios/movimentacao-estoque`
    (`relatorios.movimentacao_estoque`).
    - **Filtros** (na URL, gerado só no Filtrar): **Local de estoque** (obrigatório, sem "Todas": começa no estoque
      ativo da loja de contexto, ERP 3.1; sem ela, no primeiro ativo permitido; a lista traz também os inativos,
      marcados "(inativo)", para o histórico de um local desativado — a API aceita o inativo, só recusa o excluído), **Data inicial** e **Data final** (padrão: do
      primeiro dia do mês até hoje, no fuso da empresa; a API recusa mais de 366 dias), **Tipos de movimento**
      (multisseleção das referências, `tiposMovimento=A,B`), **Produto** (o `<SeletorProduto>`, com `produtos.ver`),
      **Usuário** (com `usuarios.ver`, como o "Operador" das vendas), **Documento** (o tipo) e **Nº do documento**, e
      **Pessoa (cliente ou fornecedor)** (o `<SeletorPessoa>`, com `pessoas.ver`). Os seletores reabertos pelo link
      mostram o nome pelas `referencias` da resposta.
    - **Dois tipos novos de filtro** no `FiltroListagem` (servem a listagens e relatórios): `multisselecao` (o
      `MultiSelect` do Mantine, o valor em vírgulas) e `componente` (o campo desenhado por `renderizar`, para os
      seletores com busca no servidor; `descrever` dá o texto dos "Filtros" da impressão). O `<Relatorio>` ganhou a
      `nota` (o texto pequeno acima da tabela, também na impressão).
    - **Colunas** (as do export do Nuvem3 e as novas): Data/hora, Ref. Interna, Produto (link para o cadastro; com a
      variação quando houver), Tipo de movimento (com o tipo do Nuvem3 na dica quando confirmado), Tipo de estoque,
      Est. anterior, Qtd. movimentada (verde/vermelha, com o sinal), Est. atual, **Unidade** (a do produto: a da
      quantidade e dos saldos, sempre na unidade base), **Unid. do documento** (a `sigla` do Nuvem3 com o fator quando
      não é 1, ex.: "CX ×12" — 2 CX entram como +24; a nota também explica), Custo unit. e Custo total
      (só com `produtos.ver_custo`; a API também as manda nulas), **Documento** (o rótulo com o número — "Venda
      1-0042", "Acerto Nº 5", "Recebimento Nº 7", "NF-e 1234", "Transferência Nº 3" — e o link para a tela dele
      com a permissão de vê-la), Cliente/Fornecedor (a pessoa do movimento sempre que há: também a devolução de
      cascos e a compensação de uma venda, as que o filtro Pessoa acha), Usuário e Loja.
    - **Saldo recalculado**: a nota explica que Est. anterior e Est. atual seguem a ordem da data e hora de cada
      movimento e podem diferir do gravado no lançamento; quando diferem, o ícone laranja ao lado do saldo mostra os
      gravados na dica (a venda offline que chegou depois, o "Definir" na hora da contagem).
    - **Paginação por cursor** (`paginacao: 'cursor'`, decisão 65): Próxima/Anterior com o `proximoCursor` da API,
      "Página N" sem total (um ano de uma loja passa de um milhão de movimentos), 20/25/35/50 por página (padrão 50).
      O Exportar tem por enquanto só PDF e Imprimir (a página aberta): o Excel/CSV de 12 meses, em tarefa, é do
      F2-B33, com a visão sintética e o link "Ver movimentação" no produto e no Estoque Atual. O item do menu já fica
      pronto, porque a tela abre (a rota "Em construção" daria conflito com a rota de verdade).
    - Testes: `MovimentacaoEstoque.test.tsx` (as colunas, o custo, o documento com o link e os filtros da URL
      mandados à API sem página; sem "Ver custo" sem as colunas de custo, o ícone do gravado diferente e o documento
      sem link sem a permissão; Próxima/Anterior pelo cursor; o padrão do mês e do primeiro local ativo, só depois do
      Filtrar, e o inativo marcado que se escolhe à mão; o estoque da loja de contexto como padrão; a unidade do
      produto ao lado da quantidade e a do documento com o fator; a multisseleção marcada que manda os códigos e os
      "Filtros" da impressão com os nomes dos tipos e o `descrever` do produto e da pessoa).

68. **Movimentação de Estoque: visão sintética, exportação e "Ver movimentação"** (Fase 2, F2-B33; ERP 16.5, 3.5,
    3.6, 8.2.11; README da API › decisão 180; `src/paginas/relatorios/MovimentacaoEstoque.tsx`,
    `src/paginas/relatorios/EstoqueAtual.tsx`, `src/paginas/produtos/FormularioProduto.tsx` (o bloco Estoque)).
    - **Filtro Visão** na Movimentação: "Analítica (um movimento por linha)" (padrão) ou "Sintética por produto"; vai
      na URL como os outros filtros (`visao=sintetica`, só quando não é o padrão). A tela troca entre duas configurações
      do `<Relatorio>` com os mesmos filtros: a analítica por cursor (decisão 67) e a **sintética paginada por página**
      (`paginacao: 'pagina'`, com o total da API: uma linha por produto × tipo de estoque com movimento, milhares numa
      loja). A visão não vai na consulta da tela (cada uma tem a sua rota, `GET /relatorios/movimentacao-estoque` e
      `…/sintetica`), mas vai na exportação (a API escolhe as colunas e a consulta por ela).
    - **Colunas da sintética**: Ref. Interna, Produto (link para o cadastro, com a variação quando houver), Tipo de
      estoque, Saldo inicial, Entradas (verde, "+"), Saídas (vermelha, "−"; "—" quando zero), Saldo final, Unidade (a
      do produto), **Movimentos** (o número é o link para a analítica do produto com os mesmos filtros, sem a visão e
      sem a página; a analítica não filtra o tipo de estoque nem a variação, então o link abre **toda a movimentação
      do produto no local**, as outras linhas dele na sintética também, e o rótulo para o leitor de tela é "Ver toda a
      movimentação de X neste local", não "os N movimentos"; a nota diz o mesmo), Custo das entradas e Custo das saídas (só com `produtos.ver_custo`), **Última compra** (data e
      hora do último recebimento manual ou NF-e do produto no local até o fim do período; "—" sem compra) e Último
      custo (só com `produtos.ver_custo`, até 4 casas). A linha de totais traz o número de linhas e os custos do
      relatório inteiro. A nota explica que os saldos são os do estoque no começo e no fim do período e que, com
      filtro de tipo, usuário, documento ou pessoa, as entradas e as saídas são só as filtradas (o final deixa de ser
      o inicial + entradas − saídas).
    - **Exportação**: o Exportar ganhou Excel (.xlsx) e CSV pela API (`exportarPelaApi('movimentacao-estoque')`), com
      os filtros e a visão (`Relatorio_Movimentacao_Estoque_DD_MM_AAAA_HH_MM.xlsx`); acima de 50 mil linhas (os 12
      meses de uma loja passam de um milhão) vira tarefa, com o aviso e o andamento na tela e o link no ícone Tarefas
      (decisão 65).
    - **"Ver movimentação"** (com `relatorios.movimentacao_estoque`): no bloco **Estoque do produto**, uma coluna
      Movimentação com o link em cada linha (estoque × tipo); no **Estoque Atual**, a coluna Movimentação com o link na
      linha de um estoque ("—" no "Todas": a soma de vários locais não é um local, e a Movimentação exige um). O link
      (`linkVerMovimentacao`) abre a analítica já gerada com o **local, o produto e o período na URL**: os últimos 30
      dias (`DIAS_VER_MOVIMENTACAO`, contando o dia final) até hoje no fuso da empresa — no Estoque Atual com data-base,
      até a data-base (a que não é uma data, editada à mão na URL, vira hoje). Período de 30 dias, e não o "do primeiro
      dia do mês" do padrão da tela: no começo do mês o padrão mostraria um dia só.
    - Testes: `MovimentacaoEstoque.test.tsx` (a sintética pela rota dela com a página e sem a visão, as colunas, os
      sinais, a última compra e o "—" sem compra, os totais, a nota, o link dos movimentos para a analítica; sem "Ver
      custo" sem as colunas de custo e com a data da última compra; escolher a visão no filtro troca a consulta, e a
      exportação leva a visão e vira tarefa; o `linkVerMovimentacao` com os 30 dias no fuso da empresa, até a data dada
      e com a data inválida), `EstoqueAtual.test.tsx` (o link com a data-base; no "Todas", sem link) e
      `BlocosProduto.test.tsx` (o link de cada linha do bloco Estoque; sem a permissão, sem a coluna).
69. **Guarda das variações: a chave do caixa e o aviso ao ligar "Com variações"** (Fase 2, F2-B34; F2-Q2 = roadmap
    D44, decidida pelo dono em 05/11/2026; README da API › decisão 181;
    `src/paginas/configuracoes/CamposConfiguracoes.tsx`, `src/paginas/configuracoes/rotulos.ts`).
    - **"Recusa produto com variações no caixa"** (`pdv.recusa_produto_com_variacoes`, padrão Sim) em Configurações ›
      Parâmetros › PDV e, por loja, em Lojas › Parâmetros, com a ajuda do que cada valor faz no caixa.
    - **Ligar "Cadastrar produtos Com variações" avisa dos caixas antigos:** ao gravar a chave da empresa passando para
      Sim, a tela consulta `GET /configuracoes/terminais-sem-guarda-variacoes` e, havendo terminal ativo com o PDV
      anterior à R1 (ou sem versão conhecida), abre "Caixas sem a guarda das variações" com a loja, o caixa, a descrição
      e a versão de cada um (só das lojas permitidas ao usuário; os das outras lojas aparecem como "E mais n caixa(s) de
      outras lojas, fora do seu acesso", porque a chave vale para a empresa toda): "Cancelar" não grava; "Gravar mesmo
      assim" grava. Sem nenhum, grava direto, sem perguntar. A consulta que falha não trava a gravação: o mesmo diálogo
      diz que não deu para conferir e deixa gravar. Só ao **ligar** (desligar, ou gravar outra chave, não consulta). Um
      modal da própria tela, e não o `openConfirmModal`, porque a lista vem da consulta e o teste confere o conteúdo.
    - Testes: `Configuracoes.test.tsx` (os caixas listados e a contagem das outras lojas, só a contagem também avisa,
      "Cancelar" sem `PUT` e "Gravar mesmo assim" com o `PUT` da chave; a consulta com erro avisa e deixa gravar; o
      teste de F2-B1 que liga a chave grava direto sem caixa antigo).

70. **Consulta do estoque das outras lojas no caixa: a chave em Parâmetros › PDV** (Fase 2, F2-B35; F2-Q12 = roadmap
    D53, **vale a recomendação, sem resposta explícita do dono** — padrão até a confirmação do dono; README da API ›
    decisão 182, do PDV › decisão 82; `src/paginas/configuracoes/rotulos.ts`).
    - **"Consulta do estoque das outras lojas no caixa (F4)"** (`pdv.consulta_outras_lojas`, padrão Sim) em
      Configurações › Parâmetros › PDV e, por loja, em Lojas › Parâmetros (a chave é por loja), com a ajuda do que cada
      valor faz no caixa: Sim, o `F4` da pesquisa mostra online a quantidade nas outras lojas e no CD, sem a loja de
      treino e sem custo; Não, o `F4` avisa que está desligada. Só o rótulo: o campo booleano, a gravação e a
      sobreposição por loja são os de sempre. Nenhuma tela nova no ERP.

71. **Histórico de preços do produto: botão e modal no formulário** (Fase 2, F2-B37; MD 3.6.10; ERP 8.2 "Alteração de
    preço"; README da API › decisão 183; `src/paginas/produtos/HistoricoPrecos.tsx`, `FormularioProduto.tsx`).
    - **Botão "Histórico de preços"** nas ações do formulário (produto gravado; ao lado do Duplicar e do Histórico da
      auditoria), abrindo um **modal** e não um bloco do acordeão: a consulta só roda com o modal aberto (`enabled`),
      sem pesar na abertura do produto, e o formulário de 1.900 linhas não cresce.
    - **Filtros:** Tipo (os tipos do `TIPOS_PRECO_HISTORICO`, sem "Custo" para quem não tem `produtos.ver_custo`), Loja
      ("Geral (sem loja)" e as lojas do `/eu`, que já são só as permitidas) e o período De/Até (dias). Mudar um
      filtro volta à primeira página; a página tem 20 linhas, com o total e a paginação.
    - **Colunas:** data e hora, o preço (o tipo com a faixa — "6 a 11", "12 ou mais" —, a variação e a loja, ou "todas
      as lojas" na faixa sem loja), anterior e novo ("—" quando não havia ou deixou de haver; o custo com até 4
      casas, os preços com 2), a variação em % (`variacaoPct`, vazia sem um dos dois ou com o anterior zero), a origem
      (o rótulo de `ROTULOS_ORIGEM_HISTORICO_PRECO`, com "nº" do documento e o link do recebimento ou da NF-e para quem
      tem `recebimentos.ver`/`notas_entrada.ver`) e o usuário.
    - O corte do custo e das lojas é da API; a tela não esconde linha nenhuma por conta própria.
    - Testes: `HistoricoPrecos.test.tsx` (a faixa, a variação, o custo com 4 casas, o link da NF-e; o filtro de tipo na
      query; trocado na página 2 de 3, a chamada volta com a página 1; sem `ver_custo` não há "Custo"; sem a
      permissão da nota, o número sem o link).

72. **Relatório de EAN duplicado e o atalho da listagem** (Fase 2, F2-B38; MD 3.6.5; ERP 8.2 "Regras", 16.3.1;
    README da API › decisão 184; `src/paginas/relatorios/EanDuplicado.tsx`, `ListaProdutos.tsx`, `menu.ts`,
    `rotas.tsx`).
    - **Tela `/relatorios/ean-duplicado`** no `<Relatorio>` paginado no servidor (`pagina`, pelos códigos) com a
      exportação pela API (Excel/CSV, uma linha por código × produto). Gera ao abrir: é leve (só os códigos repetidos)
      e é a lista que a empresa revisita até zerar. Uma linha por código: o EAN, quantos produtos e os produtos (o link
      "Editar" abre o produto; a variação, a Ref. interna, o selo "EAN principal" ou a embalagem com o fator, e
      "Inativo"). Filtros: o começo do EAN e o produto (nome, código interno ou EAN: o código achado vem com todos os
      produtos dele).
    - **Cards**: "EAN repetidos" (o total) e "Regra de agora" (`geral.ean_duplicado`: Avisar/Bloquear), com a nota
      "quando o relatório zerar, volte Configurações › Geral › EAN duplicado para Bloquear" (o link só para quem tem
      `configuracoes.ver`).
    - **Permissão `produtos.ver`** (a rota, o item do menu em Relatórios › Produtos e a API): quem vê o cadastro já vê
      os mesmos produtos pelo filtro "EAN duplicado" da listagem. O item do menu sobrescreve a permissão
      `relatorios.<nome>` do `rel(...)`.
    - **Atalho**: na listagem de produtos, com o filtro "Situação de cadastro" = "EAN duplicado", o botão "Relatório de
      EAN duplicado" ao lado do Exportar (a listagem mostra um produto por linha; o relatório agrupa os pares).
    - Testes: `EanDuplicado.test.tsx` (as colunas, o link de editar, a embalagem com o fator, o inativo, os cards, a nota
      com e sem `configuracoes.ver`, os filtros na query) e `Produtos.test.tsx` (o atalho só com o filtro).
73. **Cadastro em massa por estoque: a grade, a Atualização em azul e o Gravar de uma vez** (Fase 2, F2-B39; ERP 8.3;
    F2-Q13 = D54 (a), padrão até a confirmação do dono; README da API › decisão 185;
    `src/paginas/produtos/CadastroEmMassa.tsx`, `src/paginas/produtos/cadastroMassa.ts`,
    `src/componentes/grade/GradeItens.tsx` (o `destaque`), `menu.ts`, `rotas.tsx`).
    - **Tela `/produtos/cadastro-em-massa`** (permissão `produtos.cadastro_massa`; o item do menu ficou pronto) sobre a
      `<GradeItens>` (F9, Enter, colar do Excel: EAN, nome, custo, preço e estoque — só as colunas que a tela mostra:
      sem `produtos.ver_custo` sai o custo e sem `estoque_acertos.criar` sai o estoque, para a colagem não preencher um
      campo escondido que a API recusaria). **Estoque**: os estoques ativos
      que o usuário vê (a API recusa o que ele não pode movimentar); o padrão é o da loja de contexto ou o primeiro
      ("Todas as lojas" não escolhe o CD só por ele também não ter loja). O estoque recebe o estoque somado e dá a loja
      do estoque mínimo; no CD a coluna fica recusada na linha.
    - **Colunas**: EAN, Nome, Unidade (padrão UN), NCM, Marca (autocomplete; o nome que não existe mostra "nova" e é
      criado ao gravar, com `marcas.criar`), Categoria (a árvore pelo caminho "Bebidas > Cervejas"), Preço custo e
      Markup % (só com `produtos.ver_custo`), Preço venda, Estoque (+) (só com `estoque_acertos.criar`), Estoque mín. e
      Situação. **Markup ⇄ preço** como no formulário: o markup refaz o preço, o preço refaz o markup, o custo refaz o
      preço pelo markup que já está (`alterarPreco`, com `precoPeloMarkupTexto` e `markupPct` do shared).
    - **Pesquisar EAN** (na base da empresa, sem base externa): ao sair do campo EAN, no botão (todas as linhas) e
      depois de colar (as linhas que a colagem pôs na grade com EAN, quantas forem e de onde se colou). O código achado
      vira **"Atualização"** (fundo azul pela prop nova `destaque` da grade, com o código do produto em link e o aviso
      do fator quando o código é de uma embalagem) e **completa** a linha com o que está gravado: o que o usuário já
      digitou ou colou fica (a lista nova de preços colada do Excel atualiza o produto; o markup gravado que não confere
      com o custo e o preço colados sai da conta), só os campos vazios recebem o gravado (a unidade padrão conta como
      vazia). O custo e o preço gravados aparecem com as 4 casas (`numeric(15,4)`: o custo de um recebimento,
      3,4567, não vira 3,46). O EAN em mais de um produto e o de uma variação ficam com erro (o relatório de EAN
      duplicado e o F2-B50). Trocar o estoque pesquisa de novo: os campos que ninguém mexeu recebem o gravado de agora
      (o estoque mínimo da loja nova), o digitado fica; ao deixar de ser Atualização, só sai o que a pesquisa trouxe.
    - **O que não mudou vai nulo**: a linha guarda os valores que a pesquisa pôs (`gravados`) e o `linhaParaApi` manda
      nulo no campo igual a eles (o vazio mantém o gravado na API). Assim a linha só de estoque não regrava o produto
      (sem versão nova, histórico de preço nem descida ao PDV), não arredonda o custo gravado, a Entrada sai ao custo
      médio (o de referência sem saldo, decisão 185 da API) e não pede `produtos.editar` nem `produtos.alterar_preco`. A
      marca que a Atualização trouxe também vai nula e não se procura na lista de marcas (quem não tem `marcas.ver`
      não tem a lista, e a marca gravada não pode virar "inexistente" nem "nova").
    - **Validação por linha** antes de gravar (`errosLinhaMassa`: o novo exige nome, unidade e preço, o EAN precisa da
      pesquisa e do GTIN válido, o estoque inteiro sem fração, o mínimo só com loja); os erros da API (`linhas.N.campo`,
      N entre as linhas preenchidas) voltam à linha e à coluna, e o "Linha N" das mensagens e do resultado (a API conta
      só as enviadas) vira o número da grade, o da coluna "#", com as linhas vazias do meio. **Gravar** manda tudo de
      uma vez (até `LIMITE_LINHAS_CADASTRO_MASSA` = 100 linhas, D65, confirmado pelo dono em 11/11/2026; acima, "grave em
      partes"; o "Pesquisar EAN" aceita até 500 códigos); o EAN repetido com "avisar" pede a confirmação; o resultado
      mostra quantos criados e atualizados, o link de cada produto e o do acerto de Entrada, e a grade volta vazia.
      **Limpar** esvazia a grade com a confirmação.
    - Testes: `CadastroEmMassa.test.tsx` (as contas da linha — a Atualização pela pesquisa, a pesquisa de novo do mesmo
      produto, a linha nova limpa, markup ⇄ preço, a validação e o corpo da API com a marca existente e a nova — e a
      tela: o EAN vira Atualização em azul ao sair do campo, a linha nova com a marca nova e o markup, o corpo do
      Gravar, os links do resultado, os erros da API na coluna e o Limpar; e, da revisão do bloco: a linha só de estoque
      com o cadastro nulo, o custo de 4 casas inteiro, a colagem com o EAN cadastrado que mantém os preços colados, a
      marca gravada sem `marcas.ver`, a colagem de 2 linhas na grade nova que pesquisa, a colagem sem o acerto que não
      preenche o estoque escondido e o "Linha N" da grade com a linha vazia no meio).

74. **Exportação de produtos e clientes de ida e volta** (Fase 2, F2-B40; ERP 8.5; README da API › decisão 186;
    `src/paginas/produtos/Exportacao.tsx`, `ExportacaoEmAndamento` exportado de `src/componentes/relatorio/Relatorio.tsx`,
    `menu.ts`, `rotas.tsx`, `auth/RotaProtegida.tsx`).
    - **Tela `/produtos/exportacao`** (o item do menu ficou pronto). **Acesso**: o item do menu e a rota abrem para
      quem exporta produtos **ou** clientes (`podeAbrirExportacao`), com a regra da tela e da API
      (`podeExportarCadastro`: o `<recurso>.ver` com o `<recurso>.exportar` ou o `relatorios.exportar`, ERP 3.1) — o
      perfil Financeiro (`pessoas.ver` e `relatorios.exportar`, sem produtos) chega aos clientes pelo menu. Para isso o
      `ItemMenu` ganhou o `acesso` opcional (uma regra no lugar da permissão única; `menuVisivel` e `ExigePermissao`
      o usam, e `permissao` fica a citada no "Sem permissão", aqui `produtos.exportar`):
      **Loja** com "Todas as lojas" (sem as colunas da loja), as lojas permitidas e os estoques sem loja (o CD, "só o
      estoque", com `estoques.ver`); **Formato** Excel ou CSV; "Exportar informações da NF", "Com NCM inválido",
      "Estoque zerado ou negativo" (desligado no "Todas") e "Somente ativos" (padrão Sim). O seletor ainda não mostra o
      CNPJ de cada loja (a sessão não o traz; fica para quando o `<SeletorLoja>` o tiver).
    - **Exportar Produtos** (com `produtos.ver` e `produtos.exportar` ou `relatorios.exportar`) e **Exportar Clientes**
      (com `pessoas.ver` e `pessoas.exportar` ou `relatorios.exportar`; só o "Somente ativos" vale): até 5.000 linhas o
      arquivo baixa na hora; acima, o `202` vira o aviso com o andamento e o link (o mesmo componente dos relatórios) e
      a tarefa aparece no ícone Tarefas. A API confere de novo o acesso, a loja e o estoque permitidos, e tira o custo
      de quem não o vê.
    - O texto da tela lembra a ida e volta: nos produtos e nos clientes, o que não mudou fica "Sem alteração" e não é
      gravado, e a prévia mostra o que muda (a decisão 186 da API estendeu o "Sem alteração" aos clientes); reimportar
      o estoque pela Importação com a mesma loja (ou o mesmo estoque).
    - Testes: `Exportacao.test.tsx` (os filtros na query com a loja, o CD como `estoqueId`, a tarefa acima do limite e o
      Exportar Clientes só com a permissão de pessoas), o `menu.test.ts` (o item com cada combinação de permissões) e o
      `Login.test.tsx` (Promoções como a tela "Em construção"; a Exportação sem permissão de exportar dá "Sem
      permissão", e abre só com `pessoas.ver` e `relatorios.exportar`).
75. **Relatórios Produtos geral e NCMs inválidos, com o "Definir NCM" em lote** (Fase 2, F2-B41; ERP 16.1, 16.3;
    README da API › decisão 187; `src/paginas/relatorios/ProdutosGeral.tsx`, `src/paginas/relatorios/NcmInvalidos.tsx`,
    `menu.ts`, `rotas.tsx`; os dois itens de Relatórios › Produtos ficaram prontos).
    - **Produtos geral** (`/relatorios/produtos-geral`, `relatorios.produtos_geral`) no `<Relatorio>` paginado no
      servidor, gerado no Filtrar: Produto (o link **Editar** e "Inativo"), Unidade, Código Interno, Código Barras,
      Marca, NCM, Preço custo, Preço venda, Preço atacado, Lucro R$, Lucro %, Markup % (o negativo em vermelho) e
      Departamentos; a WooComm fica escondida (Fase 7). Filtros: nome/código/EAN, marca, departamento (com os filhos),
      **loja** (o filtro `loja` do `<Relatorio>`: começa na loja de contexto e, vazio, é o preço do produto), "Somente
      sem preço" e situação. Os cards e a linha de totais mostram a quantidade e as **médias que a API calcula em
      decimal** (o ERP não refaz a conta; só formata). Com `produtos.ver_custo`, os três cards de média e a linha de
      totais seguem o mesmo critério (sem linhas, "—"); sem ela, as colunas, os cards e a nota de custo, lucro e markup
      somem (a API já os manda nulos). Exportação Excel/CSV pela API.
    - **NCMs inválidos** (`/relatorios/ncm-invalidos`, `relatorios.ncm_invalidos`): gera ao abrir, sem filtros, 50 por
      página; Produto, Código interno, EAN, NCM atual (com a máscara 0000.00.00), CEST, **Motivo** (o selo com a cor e o
      detalhe em texto da API) e a ação **Editar**; os cards por motivo, e o do CEST com "Tabela não carregada"
      enquanto a tabela `cests` está vazia (o motivo não é conferido). Com `produtos.editar`, a **seleção de linhas** da
      página (F2-B30) leva ao **"Definir NCM"**: o modal com o `<BuscaNcm>` e a lista dos marcados manda o NCM e a
      versão de cada linha; o erro (versão mudada, regra do cadastro) fica no modal com a mensagem de cada produto (a
      que não traz o produto ganha o "código - nome" do marcado pelo índice `produtos.N`; a chave da lista é a do campo,
      sem colidir nas mensagens repetidas) e nada é gravado; no sucesso, o aviso com quantos foram gravados, a seleção limpa e o relatório gerado de novo.
      Mais de `LIMITE_DEFINIR_NCM` (50) marcados desabilita o botão (a página tem no máximo 50).
    - Testes: `ProdutosGeral.test.tsx` (as colunas e as médias com e sem `produtos.ver_custo`, os cards com "—" sem
      linhas, sem a WooComm) e `NcmInvalidos.test.tsx` (os motivos e o detalhe, o Editar, o card do CEST, o "Definir
      NCM" com as versões e o relatório gerado de novo, o erro no modal, a mensagem sem o produto identificada pelo
      índice, sem seleção sem `produtos.editar`).

76. **Relatório Histórico de produtos** (Fase 2, F2-B42; ERP 16.2; README da API › decisão 188;
    `src/paginas/relatorios/HistoricoProdutos.tsx`, `menu.ts`, `rotas.tsx`; o item de Relatórios › Produtos ficou
    pronto).
    - `/relatorios/historico-produtos` (`relatorios.historico_produtos`) no `<Relatorio>` paginado no servidor, gerado
      no Filtrar. **Período obrigatório** (padrão: do primeiro dia do mês até hoje, no fuso da empresa; até 366 dias, a
      API recusa sem ele: a auditoria é particionada por mês). Filtros: **Histórico** (texto contido, sem acento — na
      descrição gravada, sem os valores de custo nem os dados de loja, o que a nota da tela avisa; e no corte de quem
      consulta: sem `produtos.ver_custo` não acha os rótulos de custo, com lojas restritas não acha o aviso de loja),
      **Usuário** (com `usuarios.ver`), **Tipo** (a legenda G/E/R/I) e **Produto** (o `<SeletorProduto>`, com
      `produtos.ver`).
    - Colunas do Nuvem3 — Usuário, Tipo (o selo da letra com o significado na dica), Localização (a mapeada pela API:
      "Cad. prod.", "Cadastro em massa", "Importação"…), Data/hora e Histórico (o texto legível) — mais o Produto (o
      link para abrir, com `produtos.ver`; o excluído marcado e sem link) e a ação **Ver diferença**: o modal com a
      tabela campo × antes × depois (`GET /relatorios/historico-produtos/:id?ocorridoEm=`). O texto e a tabela vêm
      prontos da API, já no corte de quem consulta (o custo só com `produtos.ver_custo`, as lojas permitidas): o ERP
      não recalcula nada. **Exportar** Excel/CSV pela API (`exportarPelaApi`, ERP 3.5; `relatorios.exportar`), com os
      filtros da tela e o texto no corte de quem exporta, além do PDF/Imprimir da página aberta. A localização
      "Recebimento"/"NF-e" mostra o preço mudado pela entrada (README da API › decisão 188); o aviso de cadastro do
      caixa não entra (não muda o cadastro).
    - Testes: `HistoricoProdutos.test.tsx` (as colunas, o texto, o link do produto e o excluído sem link, a legenda, o
      período padrão na consulta, sem link sem `produtos.ver`, o modal com o `ocorridoEm` da linha, o Exportar pela
      API com os filtros da tela).
77. **`<UploadArquivo>` e a aba Anexos da loja** (Fase 2, F2-B43; ERP 10.3.4, 8.2.6; README da API › decisão 189;
    `src/componentes/campos/UploadArquivo.tsx`, `src/paginas/lojas/Lojas.tsx`).
    - **`<UploadArquivo destino lojaId? valor aoMudar>`**: o campo de imagem dos cadastros (a foto do produto, a
      imagem da categoria e o logotipo da marca usam o mesmo no F2-B44). **Arrastar** o arquivo para o quadro da
      miniatura ou **escolhê-lo** no botão (ERP 3.4) **já o envia**
      (`POST /api/arquivos?destino=…`, `apiErp.enviar`) e devolve o id ao formulário, que o grava com o cadastro no
      Salvar (um Gravar só, como o resto do formulário); "Trocar imagem" envia outro; "Remover" só tira o id. Antes de
      enviar, a tela confere o **tamanho** e o **tipo pelo conteúdo** (`problemaDoArquivo`: os primeiros bytes com o
      `detectarTipoArquivo` do shared, o mesmo critério da API; a extensão e o tipo que o navegador diz não contam) e
      mostra a mensagem no campo; a recusa da API (413/415/422) aparece no mesmo lugar. O `accept` do seletor só
      filtra a janela de arquivos (PNG, JPG e WebP). Soltar no quadro passa pela mesma conferência (um arquivo só: o
      primeiro, se vierem vários); o `preventDefault` do soltar vale também no somente leitura, para o navegador não
      abrir a imagem na aba e levar o formulário não salvo. A dica padrão (tipos e limite) sai de
      `tiposELimiteArquivo`, do `DESTINOS_ARQUIVO` do shared: o texto não fica com um limite antigo.
    - **A miniatura** é a variante `pdv_256`, baixada pela API autenticada como blob (`apiErp.baixar`, o token vai no
      cabeçalho; um `<img src="/api/…">` não o mandaria) e mostrada como `data:` (são ~10–20 KB; sem
      `URL.createObjectURL`, não há o que revogar ao trocar ou sair). A consulta fica no cache do TanStack Query pelo id
      (`['arquivos', id, 'pdv_256']`): o arquivo de um id nunca muda. A CSP do ERP, quando entrar (pendência do
      README de `infra/producao`), precisa de `img-src 'self' data:`.
    - **Aba Anexos** da loja (só na loja já criada: o envio leva o id dela; entre Fiscal e Caixas): **Logotipo**
      (cupom e DANFE, até 1 MB; PNG monocromático recomendado) e **Foto da loja** (a fachada do menu digital, até
      2 MB), com os tipos e o limite da dica tirados do shared. O caixa ainda não imprime o logotipo (a `cupom_mono` e
      a descida ao PDV ficam pendentes, `docs/andamento.md`): a dica diz "a impressão no caixa entra numa próxima
      versão" em vez de prometer o cupom. O `corpoLoja` manda `logotipoArquivoId` e `fotoArquivoId` só na alteração; o erro da API nesses campos
      leva à aba (`abaDoErro`). Somente leitura sem `lojas.editar`: só a miniatura.
    - Testes: `UploadArquivo.test.tsx` (o envio com o destino e a loja, a miniatura com o token, Remover; o HTML com
      nome `.png` e o arquivo grande recusados sem enviar; arrastar e soltar com a mesma conferência e só o primeiro
      arquivo; soltar no somente leitura sem enviar e sem o navegador abrir o arquivo; a recusa da API no campo;
      somente leitura; o tipo pelo conteúdo) e `Lojas.test.tsx` (o logotipo enviado na aba Anexos vai no `PUT` da
      loja; a dica sem prometer a impressão e com os limites do shared; a loja nova sem os anexos no corpo).

78. **Foto e imagens do produto, arrastar e soltar das categorias, logotipo e ficha da marca** (Fase 2, F2-B44; ERP
    8.2.6, 8.4, 8.7; README da API › decisão 190; `src/paginas/produtos/FormularioProduto.tsx` (bloco "Foto e
    imagens") e `valores.ts`, `src/componentes/campos/GaleriaImagens.tsx`, `src/paginas/categorias/Categorias.tsx` e
    `soltura.ts`, `src/paginas/marcas/Marcas.tsx` e `FichaMarca.tsx`, a rota da ficha em `rotas.tsx`).
    - **Produto**: bloco **"Foto e imagens"** (depois de "Outras informações"; resumo fechado "Com foto · 2 imagem(ns)")
      com o `<UploadArquivo destino="produto_foto">` da foto (a do caixa, quando "Exibe foto do produto no PDV" estiver
      ligada) e a **galeria** (`<GaleriaImagens>`: as miniaturas `pdv_256` na ordem, "para a esquerda"/"para a
      direita" e Remover em cada uma, e um `<UploadArquivo>` para acrescentar no fim, até `MAXIMO_IMAGENS_PRODUTO`). O
      corpo manda **sempre** a foto e a lista inteira (`null`/`[]` tiram); a API só mantém quando o campo não vem (o
      ERP antigo, a planilha). O 422 de uma imagem (`imagens.N`) cai no campo da galeria. A **cópia** (Duplicar) sai
      sem foto e sem galeria (os arquivos são do produto de origem). Somente leitura sem `produtos.editar`: só as
      miniaturas. A galeria reordena por botões e não por arrastar (as imagens são poucas e os botões funcionam no
      teclado).
    - **Categorias – arrastar e soltar** (HTML5 nativo, sem biblioteca nova): a linha da categoria (com a alça ⠿) é
      arrastável para quem tem `categorias.editar` e com a busca vazia (a árvore filtrada esconde irmãs e a ordem
      sairia errada). Soltar **sobre** uma categoria a põe **dentro** dela, no fim das filhas (`mover` com a ordem
      depois da maior); soltar na **faixa** que aparece entre duas (e depois da última de cada nível) põe ali:
      `reordenar` com a lista inteira das irmãs do pai e a versão de cada uma, precedido do `mover` quando a faixa é de
      outro nível. O plano sai de `planejarSoltura` (puro, `soltura.ts`), que já recusa na tela, sem chamar a API, o
      ciclo (a categoria dentro de uma descendente), os 5 níveis com a subárvore e o nome repetido no nível novo, e não
      faz nada ao soltar no mesmo lugar; a API confere tudo de novo. Depois de gravar, a árvore recarrega e abre o pai
      novo; o 409 (outro usuário mexeu) aparece na notificação e a árvore recarrega para soltar de novo. **"Subir" e
      "Descer"** no ⋮ fazem o mesmo pelo teclado. O **painel aberto** (montado por categoria, sem remontar quando a
      versão muda) só adota a versão nova da árvore recarregada sem apagar o que foi digitado: sem nada digitado, troca
      o formulário pela versão nova; com algo digitado e a versão nova vinda só das solturas desta tela a partir da do
      formulário (a tela anota cada versão antes → depois que o `mover`/`reordenar` devolveu), leva a ordem, o pai e a
      versão novos e mantém o digitado (o Gravar não dá 409 depois de arrastar); com algo digitado e a categoria
      gravada em outro lugar (outro usuário), mantém a edição, avisa ("Esta categoria foi alterada…") e o Gravar dá o
      409 com quem alterou; "Descartar e carregar a versão nova" troca o formulário. A **imagem** da categoria
      (`categoria_imagem`) fica no painel.
    - **Marcas**: o **Logotipo** (`marca_logotipo`, até 1 MB) no formulário, gravado com a marca; o botão **Imprimir**
      (só com `produtos.ver`, que a API também exige) abre em aba nova a **ficha** (`/produtos/marcas/:id/ficha?imprimir=1`,
      `GET /marcas/:id/ficha`): o logotipo, o código e o nome, e os produtos (código, nome, EAN, unidade, preço de venda
      e a situação), sem custo, e chama a impressão do navegador quando os dados e o logotipo chegam (padrão do
      romaneio, decisão 64). A miniatura da ficha e da galeria usam o `useMiniaturaArquivo` do `<UploadArquivo>`.
    - Testes: `Imagens.test.tsx` (o detalhe → valores → corpo da foto e da galeria, a cópia sem imagens, o erro na
      galeria; no formulário, trocar a foto, acrescentar, mover e remover na galeria e o `PUT` com a foto e a lista;
      somente leitura), `soltura.test.ts` (dentro, entre irmãs de outro nível e do mesmo, no mesmo lugar, ciclo, 5
      níveis, nome repetido), `Categorias.test.tsx` ("Cervejas long neck" arrastada para dentro de "Cervejas" e depois
      antes de "Lata", com o corpo do `mover` e do `reordenar`; o ciclo recusado sem chamar a API; "Subir" com o 409
      avisado e a árvore recarregada; sem `categorias.editar` não arrasta; a imagem no Gravar do painel) e
      `Marcas.test.tsx` (o logotipo no Gravar, Imprimir em aba nova, sem Imprimir sem `produtos.ver`; a ficha com o
      logotipo, os produtos e a impressão).
79. **Modal Complementos do produto** (Fase 2, F2-B51; ERP 8.2.16; MD 3.6.8; F2-Q1 = roadmap D43; README da API ›
    decisão 194; `src/paginas/produtos/Complementos.tsx`, o bloco em `FormularioProduto.tsx` e o formulário ⇄ corpo em
    `valores.ts`; `src/paginas/configuracoes/rotulos.ts`).
    - **Bloco "Complementos"** do acordeão (depois da Ficha técnica), no tipo "Com complementos" e, depois de trocar o
      tipo, enquanto houver grupos (com o aviso para excluí-los: a API recusa grupos fora do tipo). Fechado, resume
      "1 grupo(s): Molhos (0 a 2)"; aberto, lista cada grupo com os complementos ativos e o preço adicional ("Molhos
      (0 a 2): Barbecue +R$ 2,00, CHEDDAR CREMOSO +R$ 3,50") e o primeiro erro dos complementos, e o botão
      **"Complementos…"** abre o modal (somente leitura: "Ver complementos").
    - **O modal edita o próprio formulário** (não uma cópia): a gravação é a do produto, pelo "Salvar", com as mesmas
      permissões e o mesmo 409; "Concluir" só fecha. Por grupo: nome, mínimo, máximo, obrigatório, subir/descer (a
      ordem é a da tela) e excluir. Por complemento: o **produto vinculado** (`<SeletorProduto>` só com Simples,
      Matéria-prima e Produzido, sem o próprio produto) ou a **descrição livre** (com o vinculado, a descrição é o nome
      que o caixa mostra; vazia = o nome do produto), o **preço adicional** (+R$, 4 casas na API), a **baixa de
      estoque** com a quantidade na unidade do produto (só com o vinculado) e o **Ativo**. O complemento gravado não
      tem "Remover": o botão o **inativa** (a API nunca o exclui, para o caixa offline que o tem numa venda); a linha
      nova sai da lista. Excluir um grupo gravado pede confirmação ("sai do cadastro e dos caixas com os N
      complementos"). "Inserir complemento" para nos 50 complementos **ativos** do grupo (o inativo gravado não sai
      e não conta) ou nas 300 linhas da lista. Os erros do zod e da API caem no campo do modal pelo mesmo caminho
      (`gruposComplementos.N.…`) e o bloco abre com o marcador de erro; o 403 do preço adicional sem "Produtos:
      Alterar preço" (com "Altera Preço do Produto no ERP" = Não) vem da API, como o dos outros preços.
    - **Corpo**: sempre a lista inteira (vazia = exclui os grupos; a API mantém só quando o campo não vem), com o
      mínimo e o máximo digitados, o preço adicional vazio como zero e a quantidade da baixa vazia como 1. O detalhe da
      API de antes desta versão (sem a lista) vira a lista vazia. A **cópia** (Duplicar) leva os grupos e os
      complementos ativos, sem os ids.
    - **Configurações**: "Cadastrar produtos "Com complementos"" deixa de ser "módulo futuro" e nasce ligada, com a
      ajuda de que o caixa ainda vende sem os complementos (a escolha na venda vem com a Fase 3).
    - Testes: `Complementos.test.tsx` (o formulário ⇄ corpo e a cópia; a "Porção" ganhando o grupo "Molhos (0 a 2)"
      com um complemento livre e o `PUT` com a lista; o gravado só inativado e a confirmação do grupo; o máximo menor
      que o mínimo no campo do modal, sem chamar a API; o teto de 50 contando só os ativos).
80. **Tributação só gravada no bloco Tributação** (Fase 2, F2-B52; ERP 8.2.10, 8.2.15; MD 3.6.3, 3.6.9; restrição do
    dono: nada fiscal até a fase fiscal; README da API › decisão 195; o bloco em `FormularioProduto.tsx` e o
    formulário ⇄ corpo em `valores.ts`).
    - **Aviso fixo** no alto do bloco: "Somente registro. Nenhum cálculo fiscal é feito nesta versão." (o texto vem
      de `AVISO_TRIBUTACAO_SO_REGISTRO` do shared). Nada é calculado nem sugerido e nada mexe no preço.
    - **Campos novos**, depois de PIS/COFINS/IPI: a **unidade tributável** (as unidades do cadastro; vazio = a do
      produto) e o **fator**; o **Imposto Seletivo** (situação, classificação, alíquota %, alíquota específica em R$ e
      a unidade dela). Na tela, os decimais como os outros (4 casas no máximo, sem zeros à direita).
    - **Sub-grade "Tributação por UF"**: uma linha por UF ("Inserir UF"; a UF já usada some do select das outras
      linhas), com CFOP, CST/CSOSN, modalidades, alíquotas, MVA, FCP, FCP-ST e cBenef; vazio = o valor do produto.
      Remover a linha a exclui ao gravar.
    - **Sub-grade "ST retido por loja"**: as mesmas lojas do bloco Lojas (só as permitidas e ativas), com os sete
      valores do grupo de ST retido (o rótulo com a tag do XML, para o contador reconhecer: "ICMS-ST retido
      (vICMSSTRet)") e o "Atualizado em" (somente leitura). Fica na Tributação, e não no bloco Lojas, para o contador
      achar tudo num lugar só; o erro de um desses campos marca e abre só a Tributação (o bloco Lojas, onde o campo
      não aparece, fica sem marcador). **Sem `produtos.ver_custo`**, só os dois percentuais (pST e pFCPSTRet): os cinco
      valores em R$ revelam o preço de compra (D68; README da API › decisão 195), então nem aparecem nem vão no corpo
      (`paraCorpo` com `verCusto` falso; ausentes = a API mantém os gravados).
    - **Corpo**: sempre todos os campos e a lista inteira de UFs (vazio apaga; a API só mantém o gravado quando o
      campo não vem, o que protege a importação e o ERP de antes desta versão). A loja só com o ST preenchido entra no
      corpo (cria a linha da loja); o erro que a API devolve em `lojas.N.…` volta para a linha certa da grade (o corpo
      leva só as lojas com dados). O detalhe da API de antes desta versão (sem os campos) abre como vazio.
    - **Cópia** (Duplicar): leva os campos fiscais do produto e a Tributação por UF; o ST retido das lojas não (vem das
      compras da mercadoria do produto de origem, como os lotes).
    - Testes: `Tributacao.test.tsx` (o formulário ⇄ corpo, a loja só com ST, o erro na linha certa, a cópia, o detalhe
      antigo; o aviso, a UF do PR e o ST da Loja 1 no `PUT` com o preço intacto; o erro do zod no campo do ST sem
      chamar a API, com a Tributação fechada antes do Salvar: o marcador e a abertura só nela, não no bloco Lojas; sem
      `produtos.ver_custo`, só os percentuais na tela e no corpo).

81. **Fechamento da Fase 2 no ERP: as telas entregues, a guarda das variações e as releases R1 e R2 do PDV** (Fase 2,
    F2-B53; roadmap Fase 2; README da API › decisão 196, do PDV › decisão 87). **Só documentação**: nenhuma tela,
    rota ou teste muda.
    - **Menu**: todos os itens marcados "Fase 2" estão prontos (Produtos › Cadastro em massa, Exportação; Estoque ›
      Recebimento manual de produtos, Recebimento de NFe, Transferência de estoque; Relatórios › Produtos geral,
      Histórico de produtos, NCMs inválidos, EAN duplicado, Estoque Atual e Movimentação), cada um na decisão do seu
      bloco (46 a 80). A aba "Pela Sefaz" e a coluna Manifestação do Recebimento de NFe **não existem** e saíram da
      Fase 2 (restrição do dono; roadmap Fase 3F): a tela mostra sempre o aviso fixo de que a SEFAZ não foi consultada
      (decisão 59). Configurações › CFOP's (a conversão de CFOP de entrada) também foi para a fase fiscal.
    - **Guarda das variações** (D43: variações fora da Fase 2; D44: o caixa recusa): o tipo "Com variações" continua
      fora do select na criação e na cópia (`produtos.variacoes_habilitadas` = Não; decisão 46); a chave do caixa
      `pdv.recusa_produto_com_variacoes` (padrão Sim) e o aviso dos caixas antigos ao ligar as variações (decisão 69)
      ficam como estão. O aviso compara com a `VERSAO_PDV_GUARDA_VARIACOES` do shared, que é a **primeira** versão com a
      guarda (0.11.0, a R1) e não acompanha as releases seguintes (README do PDV › decisões 84 e 85).
    - **Releases do PDV na Fase 2, do lado do ERP**: a **R1** (PDV 0.11.0, PR-8) trouxe a recusa do produto com
      variações, o `F4` "Outras lojas" (a chave `pdv.consulta_outras_lojas` em Parâmetros › PDV, decisão 70) e a
      pesquisa F2 com FTS5; a **R2** (PDV 0.12.0, PR-10) trouxe as imagens do catálogo e as tabelas de complementos no
      espelho, alimentadas pelo `<UploadArquivo>` (decisão 77), pela foto e galeria do produto e pelos logotipos e
      imagens (decisão 78) e pelo modal Complementos (decisão 79). Nenhuma das duas exige tela nova no ERP; a versão de
      cada caixa aparece em Terminais.
    - **O que ficou para depois** (roadmap): a venda com complementos, variação ou lote escolhido no caixa (Fase 3),
      as variações no produto (backlog, D43), a base externa de GTIN no "Pesquisar EAN" (backlog, D54), o "Gerar
      financeiro" do recebimento (Fase 4) e o uso fiscal da tributação gravada (Fase 3F).
    - **A execução real** (importação, carga do Nuvem3, contagens, NF-e reais, transferência, conferência) é do dono,
      pelas telas do ERP, no checklist `docs/implantacao/checklist-fechamento-fase2.md`.

82. **"Sair" confirmado pelo servidor e serializado com a renovação** (PR-15, SEG-B06; ERP 4.4; README da API ›
    decisão 206; `src/api/http.ts`, `src/auth/sessao.tsx`, `src/plataforma/sessao.tsx`,
    `src/auth/AvisoSaidaPendente.tsx`).
    - **A saída só vale com o 2xx do logout.** `encerrarSessao()` (no cliente HTTP) grava antes um marcador sem
      segredo no `localStorage` (`genesis:erp-saida-pendente`; na plataforma `genesis:plataforma-saida-pendente`) e só
      o apaga com o 2xx. O cookie de refresh é `httpOnly` e só a resposta do servidor o limpa: um logout que não chega
      (sem conexão) ou falha (500) não encerra a sessão, e o ERP não trata isso como saída.
    - **Com o marcador, nada renova pelo cookie**: `renovar()` devolve `null` sem chamar o servidor, em qualquer aba, e
      a resposta de uma renovação que chega depois do "Sair" é descartada (o token não volta à memória). Ao abrir, o
      ERP (e o painel) com o marcador tenta o logout **antes** de qualquer renovação e fica no login se ele falhar.
    - **Falhou: o navegador fica fechado e avisa.** O token sai da memória, o cache é limpo, as outras abas saem
      também e o login mostra "Saída não concluída" com **Tentar sair de novo**; o logout é tentado de novo sozinho a
      cada 30 s (`INTERVALO_NOVA_SAIDA_MS`) e quando a conexão volta (`online`). Entrar de novo com o marcador tenta o
      logout antes; o login bem-sucedido apaga o marcador (o cookie novo substitui o anterior).
    - **A nova tentativa nunca derruba a sessão de outra aba.** Ela usa `repetirSaida()`, não o `encerrarSessao()` do
      "Sair": não grava o marcador e confere, dentro da trava entre abas e logo antes do fetch, se ele ainda existe.
      Sem ele (outra aba concluiu a saída ou entrou de novo), não chama o servidor (sairia com o cookie novo, que as
      abas compartilham) e a aba só passa a "saiu". O login (`abrirSessao()`) faz o POST e apaga o marcador dentro da
      mesma trava, então a nova tentativa de outra aba não cruza com ele. O evento `storage` da chave do marcador tira
      o aviso das outras abas na hora (`aoConcluirSaidaEmOutraAba`). Vale também para o painel da plataforma.
    - **Logout serializado com a renovação**: `encerrarSessao()` espera a renovação em andamento desta aba e chama o
      logout dentro da mesma trava entre abas do refresh (Web Locks `genesis-erp-refresh` / `genesis-plataforma-refresh`),
      então sai com o cookie atual. A API, por sua vez, encerra a família inteira da sessão (decisão 206 dela), o que
      cobre também o logout que cruza com a renovação de uma aba com uma versão anterior do ERP.
    - Testes: `src/auth/saida.test.tsx` (logout que falha por rede e por 500 → aviso, nada de renovação na próxima
      abertura, "Tentar sair de novo" conclui e a abertura seguinte só tenta renovar; o controle com 204 sem aviso;
      entrar de novo com a saída pendente chama o logout antes do login e libera a renovação; o logout espera a
      renovação em andamento e não reinstala o token; com o marcador a renovação não chama o servidor; a nova tentativa
      automática a cada `INTERVALO_NOVA_SAIDA_MS` e no evento `online`; o "Sair" manda `pendente` às outras abas e a
      mensagem recebida leva ao login com ou sem o aviso; duas abas: o login de uma apaga o marcador e o tique da outra
      não chama o logout nem regrava o marcador; o evento `storage` tira o aviso sem chamar o servidor; `repetirSaida()`
      confere o marcador dentro da trava e o login segura a trava até apagá-lo; os dois casos de falha, a nova
      tentativa automática e as duas abas no painel da plataforma) e os de sempre (`Login.test.tsx`, `Plataforma.test.tsx`, `http.test.ts`).

83. **"Terminal perdido/roubado": o aviso diz quem recadastra o PIN** (PR-15, SEG-B10; ERP 12.4; README da API ›
    decisão 211; `src/paginas/terminais/DialogoRevogar.tsx`). A anulação do modo perdido cobre o PIN do PDV de quem
    acessa ou já acessou a loja e de quem é ou já foi Master (também nas outras lojas) e a senha de cliente de todas as
    pessoas que já foram da loja (o computador pode guardar credenciais de antes das edições recentes e de ativações
    anteriores). O diálogo diz isso nos dois casos (do terminal ativo e do já revogado), com os dois avisos numa
    constante só (`AVISO_PIN_PERDIDO`, `AVISO_SENHA_CLIENTE_PERDIDO`), e a notificação continua com o número de PINs e
    senhas anulados. Teste: `Terminais.test.tsx` (o diálogo do terminal ativo e o do já revogado mostram os dois
    avisos; o ativo pede o caixa e manda o modo `perdido`).
84. **Fila de decisão: "Aplicar com novo número" também na venda fora da sequência do caixa** (PR-15, SEG-B15; ERP
    12.5; README da API › decisão 212; `src/paginas/terminais/FilaDecisao.tsx`). A venda com o código
    `NUMERO_VENDA_IMPLAUSIVEL` (número muito acima da numeração do caixa) ganha a ação pelo `aceitaNovoNumero` do
    shared, e o diálogo diz o que acontece: a venda vai para a faixa de renumeração sem avançar a numeração do caixa,
    com o número original na observação e na auditoria, e que as próximas vendas do mesmo terminal também caem ali
    (o PDV continua contando a partir do número alto): para normalizar o caixa, "Substituir terminal". O diálogo de
    "Reprocessar todos com o código" avisa, nesse código, que reprocessar não resolve. O duplicado continua com o
    texto de antes. A recusa da própria renumeração (`RENUMERACAO_SEM_NUMERO`) não oferece a ação de novo. Teste:
    `Terminais.test.tsx` (o menu oferece a ação, o diálogo explica, o do lote avisa e o resultado mostra os dois
    números).
85. **Id da rota e caminho da API: a tela de um tipo de registro só fala com a rota da API daquele tipo** (PR-15,
    SEG-B11; ERP 3.2 e 4.1; `src/api/caminho.ts`, `src/api/http.ts`, `src/auth/RotaProtegida.tsx` (`ExigeIdValido`),
    `src/rotas.tsx`, `src/componentes/cadastro.ts`, `src/paginas/Login.tsx`). Todo registro da API tem id UUID
    (todas as rotas `:id` da API conferem `z.uuid()`), então o id da URL do ERP é conferido em três camadas: (1) a
    rota — toda rota com `:id` (formulários de cadastro, detalhes das consultas, impressões, o terminal) passa pelo
    `ExigeIdValido`, que mostra "Página não encontrada" sem montar a tela quando o parâmetro não é um UUID; no painel,
    o `:codigo` da empresa são 6 dígitos; (2) a tela — `useCadastro` e o formulário de usuários repetem a conferência
    (sem nenhuma consulta nem gravação com o id fora do formato) e montam o caminho com `segmento()`
    (`encodeURIComponent`), como as outras telas que levam o id da rota (ou de um registro) para o caminho; (3) o
    cliente HTTP — `requisitar` não envia caminho que o navegador desviaria de rota: barra invertida, `%2F`/`%5C`,
    segmento de ponto (`.`, `..`, também escrito com `%2E`) ou caractere de controle e espaço (o leitor de endereço do
    navegador apaga TAB/LF/CR em qualquer posição, e `.<TAB>.` vira `..`), só na parte antes do `?`; a recusa é um 404
    `NAO_ENCONTRADO` ("Endereço não encontrado."), que as telas já mostram como "não encontrado" (sem código novo no
    contrato). O `voltar` do login usa a mesma conferência do caminho e recusa o painel e as telas de sessão no
    caminho como o roteador o lê: sem diferenciar maiúsculas e com cada segmento decodificado (`/%73air` é a rota
    `/sair`; segmento que não decodifica é recusado), antes da consulta e do fragmento (`/plataforma#x` também). A API continua sendo a fonte da verdade das permissões;
    isto garante que o botão de uma tela age sobre o registro do tipo que ela mostra. Testes: `src/api/caminho.test.ts`,
    `http.test.ts` (nada é enviado), `Login.test.tsx` (`rotaVoltarSegura`) e `src/paginas/IdDaRota.test.tsx` (o link
    direto e o do login com o id de outro tipo de registro, as duas direções; todas as rotas `:id` da árvore com um id
    fora do formato; `useCadastro` e o formulário de usuários sem a guarda da rota; o id válido segue abrindo).

86. **Menu de Promoções pela permissão própria** (Fase 3, F3-B3; ERP 8.8 e 11.4; README da API › decisão 222;
    `src/menu.ts`). O item Produtos › Promoções (ainda "Em construção"; a tela é do F3-B34) passa de `produtos.ver` para
    `promocoes.ver`, que entrou no catálogo. Quem já editava produtos não perde o item: a migração 0031 deu
    `promocoes.ver/criar/editar` aos perfis com `produtos.editar` (e repetiu os ajustes por usuário), e o seed dá as
    mesmas ao Administrador, ao Gerente e ao Estoquista. Quem só via produtos (Vendedor, perfil de consulta) deixa de ver
    o item vazio. Testes: `src/menu.test.ts` (segue `promocoes.ver`, não `produtos.ver`; aparece nos perfis padrão que
    editam produtos; toda permissão do menu existe no catálogo).

87. **Alerta de auditoria com ação desconhecida nos terminais** (Fase 3, F3-B4; ERP 12.4; README da API › decisão 223;
    `src/paginas/terminais/DetalheTerminal.tsx`, `ListagemTerminais.tsx`). O `AUDITORIA_ACAO_DESCONHECIDA` (o caixa
    mandou na auditoria uma ação que esta versão da nuvem não conhece; o registro foi guardado como "ação desconhecida")
    aparece nos alertas do terminal, leva ao detalhe na listagem e tem o "Ciente" (com `terminais.gerenciar`), como o do
    relógio suspeito: o texto de exemplo do "O que foi verificado" fala da API atualizada. Sem tela nova.

88. **Conferência do fechamento na tela do Fechamento de caixa** (Fase 3, F3-B9; ERP 14.9; D114; README da API ›
    decisão 227; `src/paginas/vendas/FechamentosCaixa.tsx`). O bloco "Conferência" do detalhe traz, por forma, o
    calculado, o informado e o **conferido** num campo pré-preenchido com o informado pelo operador (ou, ao refazer,
    com a conferência anterior), a diferença (conferido − calculado) ao vivo e a previsão "Com estes valores:
    Conferida/Divergente", pela mesma função da API (`situacaoConferencia`) e com a tolerância de agora da loja; o selo
    gravado fica separado da previsão, para ninguém achar que já conferiu. O valor inválido trava o botão. "Conferir"
    vira "Refazer conferência" (manda a `versao` lida; o 409 aparece no bloco). Sem `fechamentos_caixa.conferir`, o bloco
    só mostra a conferência gravada. Os avisos da API não impedem: o de evento do turno pendente aparece no bloco; o de
    cálculo diferente (`calculo_divergente`) sai uma vez só, no bloco "Cálculo do dinheiro" (o alerta da 1C passou a
    ler o aviso da API, com a comparação decimal, em vez de comparar o texto na tela). Sessão aberta ou fechada pela
    nuvem sem o fechamento: o bloco mostra o motivo. O bloco é remontado a cada sessão (`key`): o formulário guarda os
    valores pelo id da forma, igual em todas as sessões, e a troca de sessão com o detalhe já no cache não passa pelo
    Skeleton. Gravar atualiza também o Histórico da página, com a ação "Conferência". A listagem ganhou as situações
    Conferida (verde) e Divergente (vermelha) no filtro e no selo e a coluna Conferido (com a diferença da
    conferência). Testes: `src/paginas/vendas/ConferenciaCaixa.test.tsx` (o detalhe, a troca de sessão, o Histórico e a
    listagem com uma sessão divergente).

89. **Comprovante de reforço e sangria pela impressão do navegador** (Fase 3, F3-B9; ERP 15.2 e 15.3; README da API ›
    decisão 227; `src/paginas/vendas/MovimentosCaixaComprovante.tsx`, `MovimentosCaixa.tsx`, `src/rotas.tsx`). Layout
    fixo, como o romaneio (decisão 64): não há tipo de template para ele. O botão "Imprimir comprovante" do detalhe (só
    com `movimentos_caixa.imprimir`) abre `/vendas/reforcos/:id/comprovante?imprimir=1` (ou `sangrias`) em aba nova, que
    chama a impressão quando os dados chegam. Saem **2 vias na mesma folha** (`VIAS_COMPROVANTE_MOVIMENTO`: a do caixa
    e a de quem retira), separadas por "corte aqui", cada uma com a empresa e a loja, o movimento (data, dia
    operacional, caixa, operador, quem retira na sangria, observação, inf. adicionais) e as assinaturas do operador e de
    quem retira (no reforço, de quem entregou o dinheiro); o cancelado sai marcado com o motivo, e o da loja de treino
    (O10, D39: mesma empresa, mesmo cabeçalho e CNPJ) com "TREINO – SEM VALOR" em cada via, para o papel não servir de
    prova de dinheiro que não saiu do caixa (recusar o comprovante de treino na API seria outra saída, que pediria uma
    decisão do dono). Testes: `src/paginas/vendas/ConferenciaCaixa.test.tsx` (as vias, a impressão automática com
    `imprimir=1` e a marca de treino).

90. **Cancelar venda pelo ERP: o botão e o modal** (Fase 3, F3-B11; ERP 15.4.3; D112, D113; README da API › decisão 229;
    `src/paginas/vendas/CancelarVenda.tsx`, `Vendas.tsx`). O botão "Cancelar venda" aparece no cabeçalho do detalhe só
    na venda do caixa finalizada e com `vendas.cancelar`; o modal lê a prévia da API (`GET /vendas/:id/cancelamento`)
    a cada abertura e não repete as regras: com bloqueio (sessão ainda aberta, "cancele no caixa"; o caixa já cancelou
    e não sincronizou; venda com troca ou com documento fiscal; já cancelada) mostra só a mensagem; senão, o motivo (15
    a 255, com o contador; o botão só libera dentro da faixa), a forma de devolução em botões de opção na venda de caixa
    fechado (o vale aparece desabilitado, "disponível quando os vales entrarem", e a descrição diz que até a Fase 4 a
    forma só fica registrada), os avisos do caixa de origem (offline ou com eventos pendentes em laranja, com o "Estou
    ciente" obrigatório que vai como `confirmarAvisos`; a versão que não lê a projeção em amarelo, só informativa) e,
    com a chave ligada, que os cascos vazios voltam ao cliente. O 409/422 sem campo (a situação mudou entre a prévia e a
    gravação: novo aviso, o cancelamento do caixa chegou, outro usuário já cancelou) relê a prévia, desmarca o "Estou
    ciente" e invalida o detalhe e a listagem atrás do modal (sem isso a página seguia com a venda "Finalizada" e o
    botão até recarregar). Gravado, o detalhe é trocado pela resposta, a
    listagem e o Histórico são invalidados, e a venda cancelada no ERP mostra "Devolução ao cliente: …
    (registrada; o lançamento no financeiro chega com a Fase 4)". Testes: `src/paginas/vendas/Vendas.test.tsx` (sem a
    permissão sem o botão; a venda já cancelada, com a permissão, também sem ele; a forma e o motivo travando o botão, o vale desabilitado, o corpo enviado e a forma no
    detalhe depois; o "Estou ciente" com o aviso de offline; o 409 `CONFIRMAR_AVISOS` relendo a prévia e desmarcando o "Estou
    ciente"; o 409 `ja_cancelada` mostrando o bloqueio e atualizando o detalhe atrás do modal; o bloqueio da sessão
    aberta sem o formulário).

91. **Parâmetros-PDV: aba Vendas, Lojas › Parâmetros completo, o aviso da versão do PDV e a trava** (Fase 3, F3-B12;
    ERP 9.3.1, 9.10, 10.3.9; D15; README da API › decisão 230; `src/paginas/configuracoes/{rotulos.ts,
    CamposConfiguracoes.tsx,Configuracoes.tsx}`, `src/paginas/lojas/Lojas.tsx`). Escolhas, sem pergunta ao dono:
    - **Aba Vendas** (`ABA_VENDAS`, todas as `vendas.*` do catálogo) e, abaixo dela, o "Nº da próxima venda" por loja
      (`ProximaVendaErp`: o seletor das lojas permitidas, o número só editável com "Numeração própria" gravada; a
      recusa da API aparece no campo, sem prender o campo ao mínimo; a consulta fica sob a chave `configuracoes` e é
      relida quando o bloco de cima grava). As de NF-e (remessa, PF fora do estado, volumes) desabilitadas com "Fase 6".
    - **Lojas › Parâmetros** (`PARAMETROS_LOJA`): toda chave Loja = S do catálogo, uma vez só (o vitest confere contra o
      catálogo): as das abas, os blocos de módulos futuros da 9.3 (PDV Mobile, pesquisa de satisfação; "ERP – alertas"
      com "Fase 5") e, desabilitadas com a fase, as de loja da 9.4 (fiscal) e da 9.7 (financeiro), que ainda não têm aba
      nas Configurações. Entraram também na aba PDV as do F3-B3 (`pdv.vasilhame_comodato_max_por_cliente`,
      `pdv.vale_exige_conferencia`), e o comodato deixou de ser "módulo futuro" (está pronto e desligado, D84, com a trava).
    - **Selos** (`RotuloConfiguracao`): `fase` (o selo com a fase e o campo desabilitado, também o "Herdar/Personalizar")
      e `semEfeito` (o selo amarelo "sem efeito ainda", com a explicação na dica e o campo editável, para a loja poder
      deixar pronto): a chave que nenhuma versão do PDV nem a nuvem lê ainda (conferido nas tags do PDV: fontes,
      agrupar produtos, troco máximo, CPF na finalização, confirmação de idade, recibo, entre outras), a do crediário e
      do PIX dinâmico (Fase 4) e as que só valem para a venda do ERP. Nenhuma chave de `VERSAO_PDV_DA_CHAVE` tem selo (o
      vitest confere).
    - **Aviso da versão**: cada bloco consulta uma vez `GET /configuracoes/terminais-desatualizados` com as chaves
      visíveis que têm versão (na loja, com a loja) e mostra, sob a chave, "Tem efeito a partir do PDV x.y; N caixa(s)
      desatualizado(s): Loja – caixa 01: versão 0.13.0; …" só quando há caixa antigo; a chave com trava diz sempre "Só
      liga com todos os caixas ativos no PDV x.y ou mais novo" (em laranja). A consulta que falha não mostra nada (a API
      continua barrando a trava). Quem só tem "Configurações: Ver" (sem "PDVs/Terminais: Ver" nem "Configurações:
      Editar") recebe os caixas das suas lojas só na contagem (`semDetalhes`): "N das suas lojas (os detalhes pedem
      "PDVs/Terminais: Ver")".
    - **Trava**: o 422 `TERMINAIS_DESATUALIZADOS` abre o modal "Caixas com o PDV antigo" com os caixas por chave (os de
      outras lojas só na contagem), sem "Gravar mesmo assim", e a mensagem fica no campo.
    - **Faixa**: o campo inteiro usa o mínimo e o máximo do catálogo (`faixaConfiguracao`); o valor gravado fora da
      faixa vem em `foraDaFaixa` e a linha avisa "O valor gravado X está fora da faixa a–b e não vale: vale o padrão (na
      loja, o da empresa). Gravar apaga o valor inválido (com o valor exibido ou outro válido)." A chave com
      `foraDaFaixa` no escopo da tela conta como alteração mesmo sem mexer: o exibido já é o que vale (o padrão na
      empresa, o "Herdar" na loja), e gravá-lo manda o padrão (a API apaga a linha igual ao padrão) ou o `null` na loja.
    - **D15** (F3-Q27 = A) na ajuda das duas chaves: o limite de valor pede o supervisor ao concluir (vazio = sem
      limite); o "em aberto" é o máximo de vendas suspensas por caixa (vazio = sem limite, 0 = não deixa suspender;
      sugestão 3). Os padrões do catálogo não mudam (nulos): a sugestão é do dono configurar.
    - Testes: `src/paginas/configuracoes/ParametrosPdv.test.tsx` (as chaves Loja = S, a aba Vendas e as da Fase 6, os
      selos fora das chaves com versão, a ajuda da D15, o texto do aviso, a consulta só das chaves com versão e com a
      loja, a contagem `semDetalhes`, a fase desabilitando, o aviso fora da faixa e a gravação que o apaga na empresa e
      na loja, o modal da trava e o "Nº da próxima venda" sem e com a chave,
      com a recusa no campo); os de `Configuracoes.test.tsx` e `Lojas.test.tsx` sem mudança.
92. **Atalhos do PDV: o aviso da versão do caixa e o `Ctrl+Alt+T` recusado** (Fase 3, F3-B13; PDV 28.3; README do PDV
    › decisão 101, README da API › decisão 231; `src/paginas/configuracoes/Configuracoes.tsx`). A validação da tabela ao
    gravar (28.3: tecla única entre as habilitadas, formato, teclas proibidas) já existia (`validarAtalhos` e a API); o
    bloco só acrescenta o `Ctrl+Alt+T` às proibidas (o tema do caixa, PDV 6.8, tecla fixa do PDV), pelo
    `normalizarTeclaAtalho` do shared, e uma linha sob o título da tabela: o caixa aplica a tabela a partir do PDV
    0.14.0 (`VERSAO_PDV_R3`), depois da sincronização, os mais antigos continuam com as teclas fixas, a Ordem é a dos
    botões da barra, e a ação que a versão do caixa ainda não tem fica fora da barra e só bipa (para nenhuma linha parecer
    funcionar sem funcionar, como os selos da decisão 91). **Concluir venda e Menu de funções não se desligam** (D122,
    decidido pelo dono em 30/11/2026, (A); README do PDV › decisão 101): o Switch delas fica travado e ligado
    (`ACOES_ATALHO_ESSENCIAIS` do shared; a linha antiga desligada aparece ligada e grava ligada no próximo Gravar),
    porque desligadas o caixa não conclui a venda ou fica sem sangria e fechamento; a API recusa do mesmo jeito. O aviso
    diz também que o ⚙ Central fica no fim da barra mesmo com a Central do PDV desabilitada. Teste:
    `Configuracoes.test.tsx` (o aviso, o `Ctrl+Alt+T` recusado e os Switches travados com o PUT que grava ligado).

93. **Etiqueta de balança no cadastro e "Peso digitado" nas vendas** (Fase 3, F3-B21; PDV 10.6, 10.7, 10.10 regra 4;
    ERP 8.2.13, 9.3, 15.4; README da API › decisão 237, README do PDV › decisão 108). **Produto** (bloco Balança de
    `FormularioProduto.tsx`): o PLU mostra a faixa do menor código da etiqueta em vigor ("1 a 99999 (etiqueta com 5
    dígitos)", `useBalancaTamanhoCodigo`, que vem no `tipos-habilitados`) e avisa ao digitar o que não cabe; a API recusa
    ao gravar. O "Gerar código de barras interno" sem a API gera no formato novo (a parte do PLU zerada, decisão 237 da
    API). **Configurações** (`CamposConfiguracoes.tsx`): gravar o código 6 com o valor 6 (na empresa ou no "Personalizar"
    da loja, com o valor que vale ali) mostra o erro nos dois campos e não grava (`layoutBalancaCabe` do shared, a mesma
    regra da API). **Vendas** (`Vendas.tsx`): o filtro "Peso digitado" ("Só com peso digitado", `pesoDigitado=true`) e,
    no detalhe, as marcas "Peso digitado" e "Etiqueta de balança" no item. Testes: `Vendas.test.tsx` (o filtro e as
    marcas), `Produtos.test.tsx` (o PLU com o código 5), `Configuracoes.test.tsx` (o 6 + 6 sem gravar e o 6 + 5 gravado).
94. **A dica do logotipo da loja diz que ele sai no cupom** (Fase 3, F3-B25; SYNC 6.12; README da API › decisão 239,
    README do PDV › decisão 112; D139). Lojas › Anexos: a dica do Logotipo deixa de dizer que "a impressão no caixa
    entra numa próxima versão" e passa a dizer que ele sai no cupom do caixa em preto e branco (PDV 0.14.0 ou mais
    novo). Quem gera a variante `cupom_mono` é a API, no envio: o marco é a atualização do sistema (a API), não a versão
    do caixa, e o logotipo enviado antes dela não a tem. Em vez de uma frase fixa na dica, a tela lê as `variantes` do
    logotipo gravado (`GET /api/arquivos/:id`, `useInfoArquivo`; o envio pela tela já guarda a resposta, sem pedir de
    novo) e avisa só quando falta a `cupom_mono`: "Este logotipo foi enviado antes da atualização do sistema que o leva
    ao cupom e não sai no cupom do caixa: envie-o de novo". Nada mais muda na tela. Teste: `Lojas.test.tsx` (a dica
    nova; o aviso com o logotipo sem a `cupom_mono` e a falta dele com a variante ou logo depois do envio).
95. **Imprimir crachá do usuário** (Fase 3, F3-B27; PDV 31.3; README do PDV › decisão 114; D141). Usuários › o
    formulário de um usuário gravado ganha "Imprimir crachá", que abre em aba nova `/cadastros/usuarios/:id/cracha`
    (`usuarios.ver`, a mesma de ver o usuário; o segmento fixo `cracha` vem antes do `:id/:aba?`) e chama a impressão do
    navegador assim que os dados chegam e a conferência do login não acha conflito, como o comprovante de reforço
    (decisão 89): um cartão de 85,6 × 54 mm (o
    tamanho de um cartão de crédito) com a linha de corte, a empresa, o nome, o código e o perfil, e o **Code128** `U` +
    código (`conteudoCracha` do shared) com o texto embaixo. **Sem biblioteca de código de barras**: o plano pedia uma
    "com versão fixada", mas o Code128 do conjunto B é a tabela dos 107 símbolos e o dígito de controle módulo 103
    (`packages/shared/src/code128.ts`, ~60 linhas), conferidos fora (a tabela e os símbolos de "U1", "U12", "Wikipedia"
    e "{B}~ " batem com o Code128 do reportlab, nos vetores `cracha.vetores.json`; o teste confere também os 11 módulos
    e a soma par das barras de cada símbolo), então nenhuma dependência nova entra no ERP. O SVG desenha um retângulo
    por barra (`shape-rendering: crispEdges`), com 10 módulos de silêncio de cada lado e o módulo de 0,33 mm no papel
    (a largura em milímetros: a impressão não estica). A tela avisa o **usuário inativo** (o caixa não deixa ele
    entrar) e o **login de outro usuário igual ao texto do crachá**, sem maiúsculas (o caixa procura o login antes do
    crachá e entenderia o crachá como esse outro). O conflito vem de `GET /usuarios/:id/cracha` (decisão 240 da API),
    que confere entre **todos** os usuários não excluídos da empresa, como o caixa, e não da listagem: para quem tem
    lojas restritas, ela esconde o Master e os usuários só de outras lojas (decisão 92 da API), justamente os que o
    caixa recebe e que tomariam o crachá. Do outro que a sessão vê, o aviso diz o nome e o login; do que ela não vê,
    só "outro usuário da empresa tem o login igual… peça ao administrador para trocar o login dele". Com o conflito, ou
    sem conseguir conferir (aviso amarelo), a **impressão automática não sai** (o aviso fica fora do papel e ficaria
    atrás do diálogo de impressão); o botão "Imprimir" continua para quem quiser imprimir assim mesmo. O crachá só
    identifica: o PIN continua obrigatório no caixa. Testes: `CrachaUsuario.test.tsx` (o cartão, os módulos iguais aos
    do shared, a conferência pela rota nova e não pela listagem, o aviso com o nome e o genérico; com `imprimir=1`, a
    impressão uma vez só depois da conferência, e nenhuma com o conflito ou com a conferência em erro; o SVG) e
    `FormularioUsuario.test.tsx` (o botão abre a aba nova).
96. **Vendedor nas vendas** (Fase 3, F3-B28; PDV 15; D28/D81; D142; README da API › decisão 241). Vendas › a listagem
    ganha a coluna **Vendedor** (o nome, "—" sem vendedor; sem ordenação: a loja não usa vendedor, D28, e a coluna serve
    para conferir) e o filtro **Vendedor**, com a mesma lista do filtro Operador PDV (todos os usuários, com
    `usuarios.ver`; sem ela, nenhum dos dois aparece), que manda `vendedorId` à API; o detalhe mostra o Vendedor no
    bloco "Loja e caixa". O rótulo fica "Vendedor" mesmo com `pdv.atendente_ao_inves_vendedor` (a chave é por loja e
    troca o texto do caixa e do cupom; nos relatórios, a Fase 5). A comissão prevista (`itens_venda.valor_comissao`)
    não aparece nesta tela: é do relatório de Comissão (Fase 5), e trocar o vendedor de venda finalizada também (D81).
    Testes: `Vendas.test.tsx` (a coluna com o nome, o filtro só com `usuarios.ver` mandando `vendedorId`, o vendedor
    no detalhe).

97. **O ERP com a release R3 do caixa (PDV 0.14.0)** (Fase 3, F3-B30; README da API › decisão 242; README do PDV ›
    decisão 117; D144). Nenhuma tela muda neste bloco: o que a onda trouxe ao ERP já estava pronto desde os blocos dela
    (o filtro "Peso digitado" e a etiqueta no detalhe, decisão 93; o logotipo para o cupom, 94; o crachá, 95; o vendedor,
    96; a conferência e o cancelamento pelo ERP, do PR-18). A versão que o ERP compara com a de cada caixa é a
    `VERSAO_PDV_R3` = `VERSAO_PDV_LE_STATUS_VENDA` = **0.14.0** do shared (o aviso "caixa desatualizado" das chaves da
    onda e o aviso do cancelamento pelo ERP), igual à `<Version>` do PDV desta release: as duas andam juntas. Com o
    caixa da loja no 0.14.0 os avisos somem sozinhos (o heartbeat traz a versão), e o dono liga as chaves da onda: a
    foto no caixa (D101) e o limite de 3 suspensas (D15), já decididas, e o resto quando quiser (as chaves do vendedor,
    o limite de valor; `docs/implantacao/roteiro-release-r3.md` › 8).

98. **O mínimo da casca dos relatórios de venda e os filtros comuns** (PR "Relatórios do dia a dia", REL-B1; ERP 3.5, 16;
    README da API › decisão 243; D131, D10, D151). Nenhuma tela nova neste bloco: ficam prontas as peças que os nove
    relatórios da D10 usam. **`<Relatorio>`** (`Relatorio.tsx`): a `nota` aceita também uma função do resultado (as
    notas que dependem dos números, como "N vendas sem custo gravado"; `null`, `false` ou texto vazio = sem nota), o
    `ResultadoRelatorio` ganha `extra` (os campos da resposta que a página usa para montar a nota; a casca não lê) e a
    `paginacao` aceita uma função dos filtros aplicados (`undefined` = sem paginação; ex.: os Produtos vendidos sem
    paginação nas visões de 30 e de 10). A nota fixa e a paginação fixa da Fase 2 continuam iguais. **`FiltroListagem`**
    (`Listagem.tsx`): `desabilitado(valores)` desabilita o campo pelo valor dos outros filtros, ligado no `<Listagem>` e
    no `<Relatorio>`: o campo fica cinza e o valor dele some do formulário na hora (`semDesabilitados`), não vai à URL no
    Filtrar e, num link antigo que ainda o traga, não vai à API; o campo `componente` recebe o `desabilitado` no
    `renderizar`. **`paginas/relatorios/filtrosVendas.tsx`**: `filtroPeriodo` (`dataInicial`/`dataFinal` do dia
    operacional, padrão do primeiro dia do mês até hoje, `periodoPadrao`), `filtroLojas` (multisseleção `lojaIds` pelas
    lojas permitidas, vazio = todas; o padrão é a loja de contexto do cabeçalho quando há uma, como os filtros de loja
    de sempre, ERP 3.1), `filtroCaixa` (desabilitado sem exatamente uma loja: o número se repete entre as lojas, e a API
    responde 422), `filtroOperador` e `filtroVendedor` (o vendedor da venda; os dois só com `usuarios.ver`, a regra da
    listagem de Vendas, decisão 96), o `useFiltrosVendas` que junta tudo na ordem da tela (com a loja de treino do
    `useFiltroTreino`), `colunasLucro(pode, colunas)` (as colunas de custo e lucro só com `vendas.ver_lucro`; a API
    manda nulo sem ela) e `LinkVenda` (o número com o link para `/vendas/:id` só com `vendas.ver`). Testes:
    `Relatorio.test.tsx` (a nota pelo resultado com o `extra` e a vazia que some, a nota fixa, a paginação pelos
    filtros, o campo desabilitado que perde o valor e não vai à URL nem à API, o link antigo), `Listagem.test.tsx` (o
    Caixa desabilitado com duas lojas e habilitado com uma, o valor que some, o da URL que não vai à API) e
    `filtrosVendas.test.tsx` (o padrão do período numa data fixa, o caixa, o operador e o vendedor só com `usuarios.ver`,
    a loja de treino, as colunas de lucro e o link da venda pelas permissões).

99. **A tela Vendas geral e o filtro oculto no `<Relatorio>`** (PR "Relatórios do dia a dia", REL-B2; ERP 16.15; README
    da API › decisão 244; D131, D10, D152; a REL-Q3 na ★(A), padrão até a confirmação do dono). `paginas/relatorios/
    VendasGeral.tsx` (`/relatorios/vendas-geral`, `relatorios.vendas_geral`; o item do menu Relatórios › Vendas com
    `pronto: true`) sobre o `<Relatorio>` paginado no servidor. Filtros na ordem da 16.15: o período, as lojas, o caixa
    (os de `filtrosVendas.tsx`, decisão 98), o Cliente (o `SeletorPessoa` com `pessoas.ver`), "Sem cliente", Agrupado
    por, Tipo (Vendas/Canceladas, sem "Trocas"), o Vendedor e o Usuário PDV (com `usuarios.ver`, decisão 96), "Sem
    vendedor", o Produto (o `SeletorProduto` com `produtos.ver`; aceita o combo), a Forma de pagamento (com
    `formas_pagamento.ver`), "Somente a forma selecionada" (desabilitado sem a forma), a Hora e a loja de treino; os
    pares que se excluem desabilitam um ao outro. Os 8 cards (Qtd vendas, SubTotal, Acréscimos, Descontos, Total,
    Markup % e Lucro R$ só com `vendas.ver_lucro`, Ticket médio), as colunas (o número com o link do detalhe da venda
    só com `vendas.ver`, `LinkVenda`; Custo, Lucro R$ e Lucro % só com `vendas.ver_lucro`, `colunasLucro`; a Data/Hora
    e o "Cancelada em" **no fuso da loja** da venda, o `lojaFuso` que a API manda, pelo `formatarDataHora(iso, fuso)`,
    como a Hora do filtro e do agrupado; a data e o motivo no Tipo "Canceladas"), a linha de totais do período e a
    **nota pelo resultado** (`notaVendasGeral`: a venda que conta e a diferença com a listagem de Vendas, ou, no Tipo
    "Canceladas", o texto das canceladas; "N vendas sem custo gravado"; "N vendas com custo zero"; o
    agrupado por forma; a ordem das horas). **Agrupado:** uma linha por grupo com as somas e o botão **Ver vendas**
    (REL-Q3 ★(A)): troca `agruparPor` para nenhum e grava na URL os `filtros` do grupo que a API manda (inclusive
    `hora`, `semCliente` e `semVendedor`), numa entrada nova do histórico, então o "Voltar" do navegador volta ao
    agrupado. Cada visão monta a própria casca (`key`), para a linha de uma não passar pela coluna da outra enquanto a
    nova página chega. **`<Relatorio>`** ganha o **filtro oculto** que a `<Listagem>` já tinha (`oculto`,
    `rotuloOculto`): vai à API, não tem campo, aparece acima da tabela com "Remover" (que tira da URL e volta à primeira
    página) e sai também com Limpar + Filtrar. Aqui ele leva o cliente, o vendedor, o produto e a forma que chegam pelo
    "Ver vendas" a quem não tem a permissão de ver a lista de onde o filtro é escolhido. Testes: `VendasGeral.test.tsx`
    (os 8 cards na ordem, com o Total, e os 6 sem `vendas.ver_lucro`, os totais formatados, as colunas de lucro e o
    link pelas permissões, o Vendedor só com `usuarios.ver`,
    a nota com o `semCusto` e o `custoZero`, os filtros na URL e na consulta, o "Ver vendas" do grupo "Sem cliente" e
    do grupo das 02h, o filtro oculto com "Remover", o Tipo "Canceladas" com a nota dele, a Data/Hora no fuso da loja
    (Manaus), o vazio, o erro e o Exportar pela rota do
    relatório) e `Relatorio.test.tsx` (o filtro oculto).

100. **A tela Produtos vendidos** (PR "Relatórios do dia a dia", REL-B3; ERP 16.13; README da API › decisão 245; as
    escolhas na **D153**, padrão aplicado até a confirmação do dono; a REL-Q1 e a REL-Q2 na opção (A), respondida pelo dono (02/12/2026), D146 e D147). `paginas/relatorios/ProdutosVendidos.tsx` (`ROTA_PRODUTOS_VENDIDOS`), na casca `<Relatorio>`,
    com a rota em `ExigePermissao permissao="relatorios.produtos_vendidos"` e o item do menu com `pronto: true`.
    **Filtros** (os comuns do `useFiltrosVendas`, decisão 98, mais os da 16.13): período, lojas, caixa, **Visão**
    (Mais vendidos (30), Menos vendidos (10), Não vendidos, Todos os vendidos; padrão os mais vendidos), **Ordenado por**
    (as opções da 16.13 como `campo:desc`, e o Nome como `nome:asc`; as de custo, lucro e margem só com
    `vendas.ver_lucro`; o Nome só na visão Todos, a do formulário, porque nos mais e nos menos vendidos o critério é um
    número e a API recusa o nome: o `FiltroListagem.valorValido` novo tira a opção da lista e devolve ao padrão, a
    quantidade, o Nome escolhido em Todos quando a visão passa para os mais ou os menos vendidos, e também o de um link
    antigo, antes da consulta, pelo `semDesabilitados`; desabilitado nos não vendidos, que saem pelo nome), Produto (`SeletorProduto`, que aceita o combo; sem
    `produtos.ver`, o filtro oculto), Marca, Departamento (com as filhas), **Considerar descontos** (Sim, o padrão; Não =
    preço de tabela; desabilitado nos não vendidos), Vendedor e Usuário PDV (com `usuarios.ver`, decisão 96) e a loja
    de treino. **Paginação em função dos filtros** (decisão 98): os mais e os menos vendidos sem paginação (a consulta
    vai sem a página e a tabela não tem o rodapé de páginas); Todos e Não vendidos paginados. **Colunas:** Código,
    Produto, Unidade, Quantidade (sem os zeros à direita), Nº vendas, Valor unitário médio, Total e, com
    `vendas.ver_lucro`, Custo, Lucro R$ e Margem % (negativos em vermelho); nos não vendidos, Código, Produto, Unidade,
    Marca e Preço de venda, sem totais. **Linha de totais** do relatório inteiro (todos os vendidos, também nas visões de
    30 e de 10): "Total (N produtos vendidos)", o valor e, com a permissão, o custo, o lucro e a margem; **sem total de
    quantidade** (unidades misturadas). **Nota pelo resultado** (`notaProdutosVendidos`): a venda que conta e o combo
    pelos produtos de dentro dele; nas visões de 30 e de 10, de quantos produtos vendidos a tabela mostra os primeiros;
    com "Sim", que o total bate com o do Vendas geral sem taxas; com "Não", "Valores sem descontos (preço de tabela da
    regra no momento da venda)", que no preço alterado no caixa sobre o atacado é o varejo, que no combo é a parte
    rateada e que bate com o SubTotal do Vendas geral só sem preço alterado no caixa e sem etiqueta de balança por
    valor; com as colunas de custo (`vendas.ver_lucro`), nos dois modos, que o custo pode diferir em centavos do Vendas
    geral; "N produtos com item sem custo gravado" e "N produtos com custo zero". Cada lista (vendidos e não vendidos) monta a
    própria casca (`key`), como as visões do Vendas geral. Exportação pela API: sempre a lista completa da visão
    (decisão 245). Testes: `ProdutosVendidos.test.tsx` (as colunas, a quantidade e os reais formatados, o negativo, a
    linha de totais sem a quantidade, a nota, a consulta sem a página nos mais vendidos e sem o rodapé de páginas; sem
    `vendas.ver_lucro` sem as colunas, os totais e as opções de lucro; Vendedor e Usuário PDV só com `usuarios.ver`; a
    troca para Todos grava a visão na URL, liga a paginação e mostra o Nome no "Ordenado por"; Todos com o Nome e a
    volta para os mais vendidos, com o Nome fora das opções, a quantidade no campo e nenhuma consulta com o Nome fora de
    Todos; o link com o Nome nos menos vendidos consultado com a quantidade; a nota do "Não" só com "Não" (com o
    SubTotal e os centavos do custo) e a do custo pelo resultado; sem `vendas.ver_lucro`, a nota sem os centavos do
    custo; os não vendidos com as colunas deles, sem totais e com os dois campos
    desabilitados; o vazio, o erro e o Exportar pela rota do relatório).
101. **A tela Fechamento de caixa e a `<Diferenca absoluto>`** (PR "Relatórios do dia a dia", REL-B4; ERP 16.7; README
    da API › decisão 246; as escolhas na **D154**, padrão aplicado até a confirmação do dono).
    `paginas/relatorios/FechamentoCaixa.tsx` (`ROTA_FECHAMENTO_CAIXA`), na casca `<Relatorio>`, com a rota em
    `ExigePermissao permissao="relatorios.fechamento_caixa"` e o item do menu (Relatórios › Financeiro) com
    `pronto: true`. **Filtros:** os comuns do `useFiltrosVendas` (período, lojas, caixa com uma loja só, Operador com
    `usuarios.ver`, decisão 96, e a loja de treino no fim), **Conferência** (Não conferida, Conferida, Divergente) e
    **Ordenado por** (Data, Loja e caixa, Operador em ordem crescente; Valor calculado, Valor digitado e Diferença do
    maior para o menor; o calculado e a diferença só com `fechamentos_caixa.ver`, porque a API recusa; o link com uma delas,
    aberto sem a permissão, volta à Data pelo `valorValido`, decisão 100). **Colunas:** Loja
    (com a marca de treino), Caixa, Operador, Fechado por, Data, Fechado em (no fuso da loja), Zera caixa (Sim/Não),
    Valor digitado, Conferido (a situação num selo e o valor conferido) e, com `fechamentos_caixa.ver`, Valor calculado,
    **Diferença** (pela variante nova `<Diferenca absoluto>` de `paginas/vendas/comum.tsx`: o valor **sem o sinal**,
    vermelho falta e azul sobra, com a dica "Falta"/"Sobra"; o `<Diferenca>` sem ela continua com o sinal, na tela de
    Fechamentos), Diferença entre formas e o link **Abrir** para a sessão em
    `/financeiro/fechamentos-caixa/:sessaoId` (fora da impressão). **Quadros:** Fechamentos e Total digitado e, com
    `fechamentos_caixa.ver`, Total calculado, Soma das diferenças, Diferença por forma e Saldo líquido. **Linha de
    totais** do relatório inteiro: "Total (N fechamentos)", o digitado e, com a permissão, o calculado e, sob a coluna
    Diferença, a soma das diferenças sem o sinal. A tela decide o esperado pela permissão e também pelo `verEsperado` da
    resposta. **Nota pelo resultado** (`notaFechamentoCaixa`): o dia operacional da sessão; com o esperado, como ler a
    diferença sem o sinal, a linha de totais × o saldo líquido e a diferença entre formas; sem ele, o aviso do
    fechamento cego; e "N sessões abertas ou fechadas pela nuvem sem o fechamento do caixa ficam fora". Exportação pela
    API (decisão 246). Testes: `FechamentoCaixa.test.tsx` (as colunas, os quadros, a falta e a sobra sem o sinal e com a
    dica, a troca de turno, a conferência, o "Fechado em" na hora da loja, o link Abrir, a linha de totais; sem
    `fechamentos_caixa.ver`, sem as colunas, os quadros, o link e as ordenações do esperado, com a nota do fechamento
    cego; o link ordenado pela diferença sem a permissão consultado pela data; a nota das sessões sem fechamento; os filtros na URL e na consulta; o vazio, o erro e o Exportar pela rota do
    relatório) e o `<Diferenca>` com e sem `absoluto`.
102. **A tela Sangria/Reforço** (PR "Relatórios do dia a dia", REL-B5; ERP 16.8; README da API › decisão 247; a
    REL-Q4 na recomendada ★(A), padrão até a confirmação do dono; as escolhas na **D155**, padrão aplicado até a
    confirmação do dono). `paginas/relatorios/SangriaReforco.tsx` (`ROTA_SANGRIA_REFORCO`), na casca `<Relatorio>`, com a
    rota em `ExigePermissao permissao="relatorios.sangria_reforco"` e o item do menu (Relatórios › Financeiro) com
    `pronto: true`. **Filtros:** os comuns do `useFiltrosVendas` (período, lojas, caixa com uma loja só, Operador com
    `usuarios.ver`, decisão 96, e a loja de treino no fim), **Tipo** (Todos de padrão, Sangria, Reforço), **Subtipo**
    (Abertura, Reforço, Sangria, Sangria de fechamento; pelo `valorValido`, decisão 100, a lista mostra só os do Tipo
    escolhido e o que deixou de valer some antes da consulta, porque a API recusaria) e **Situação** (Todos de padrão,
    Não cancelados, Somente cancelados). **Colunas:** Tipo (o subtipo num selo, vermelho a sangria e azul o reforço),
    Operador, Quem retira/entregou, Loja (com a marca de treino), Observação, Inf. adicionais, Caixa, Data/Hora (no fuso
    da loja), Cancelado ("Sim" em vermelho, com o motivo na dica), Data do cancelamento, Valor (riscado no cancelado) e,
    com `movimentos_caixa.ver`, o link **Abrir** para o movimento em `/vendas/sangrias/:id` ou `/vendas/reforcos/:id`
    (pelo grupo; a tela de lá tem o comprovante), fora da impressão. **Quadros:** Sangrias, Total das sangrias, Reforços,
    Total dos reforços, Cancelados e Total cancelado, do relatório inteiro e sem a Situação (a API manda assim). **Sem
    linha de totais** (somar sangria com reforço não diz nada). **Nota** fixa (`NOTA_SANGRIA_REFORCO`): o que entra em
    cada grupo, o dia operacional da sessão, o estorno fora e os quadros sem a Situação. Exportação pela API (decisão
    247). Testes: `SangriaReforco.test.tsx` (as colunas, os quadros, os tipos, o malote, as horas da loja, o cancelado
    com a dica e a data, os links por grupo; sem `movimentos_caixa.ver`, sem o Abrir; os filtros padrão na URL e na
    consulta; o tipo, o subtipo e a situação da URL; o subtipo de outro tipo fora da consulta; o Subtipo só com os do
    Tipo; o vazio, o erro e o Exportar pela rota do relatório).
103. **O gráfico de barras próprio e a tela Vendas por forma de pagamento** (PR "Relatórios do dia a dia", REL-B6; ERP
    16.16; README da API › decisão 248; as escolhas na **D156**, padrão aplicado até a confirmação do dono).
    - **`componentes/relatorio/Graficos.tsx`** (o gráfico dos Padrões do plano: um componente próprio em SVG, **sem
      biblioteca nova**; padrão até a confirmação do dono): o `GraficoBarras` desenha barras **horizontais** de uma série,
      na ordem recebida, com o rótulo à esquerda (encurtado com "…" depois de 22 letras; o inteiro no `<title>`), o valor
      formatado depois de cada barra (em reais de padrão, `reaisGrafico`; `formatar` troca), o eixo embaixo com os marcos
      "redondos" (`marcosEixo`: passo 1, 2, 2,5 ou 5 × 10ⁿ, do zero até cobrir o maior; com valor negativo, cobre os dois
      lados do zero, e tudo zero não divide por zero) e a grade tracejada. O valor negativo desenha a barra do zero para a
      esquerda, em vermelho. `viewBox` fixo com `width="100%"` (escala na largura do contêiner, até 760 px), as cores do
      tema pelas variáveis CSS do Mantine (`--mantine-primary-color-filled`, `--mantine-color-red-6`, o texto, o
      apagado e a borda; funcionam no claro e no escuro) e o `print-color-adjust: exact` para sair na impressão e no PDF.
      **Acessibilidade:** `role="img"` com o `aria-label` do resumo (o título e cada barra com o valor) e o `<title>` em
      cada barra (o valor ao passar o mouse). Recebe os valores em **texto decimal** e só converte para `number` para
      desenhar (nunca para somar). Sem barras, não desenha nada (a tabela diz "Nenhum dado"). A tabela com os números
      fica sempre embaixo, no `<Relatorio>`. O `GraficoSeries` (duas séries) entrou no REL-B7, no mesmo arquivo
      (decisão 104); se um dia precisar de zoom ou legenda interativa, o `@mantine/charts` entra por cima do mesmo
      contrato.
    - **A tela** `paginas/relatorios/VendasFormaPagamento.tsx` (`ROTA_VENDAS_FORMA_PAGAMENTO`), na casca `<Relatorio>`,
      com a rota em `ExigePermissao permissao="relatorios.vendas_forma_pagamento"` e o item do menu (Relatórios › Vendas
      › Por forma de pagamento) com `pronto: true`. **Filtros:** os comuns do `useFiltrosVendas` (período, lojas, caixa
      com uma loja só e a loja de treino). **Gráfico** (o `grafico` da casca, entre os cards e a nota): o Total por
      forma, do maior para o menor (a ordem da API). **Colunas:** Forma de pagamento (o nome atual), Vendas, Total, % do
      total geral, Ticket médio, Taxa estimada e Líquido estimado; a **linha de Total geral** no rodapé (as vendas
      distintas, o Σ, 100,00%, o ticket, a taxa e o líquido do período). **Cards:** Total geral, Vendas, Ticket médio e
      Taxa estimada. **Sem paginação** (as formas são poucas). **Nota** fixa (`NOTA_VENDAS_FORMA_PAGAMENTO`): os
      pagamentos aprovados das vendas finalizadas, o troco já abatido, a taxa de serviço e a de entrega no Total geral,
      a venda paga em duas formas e a taxa pelo percentual gravado na venda. Exportação pela API (decisão 248).
    Testes: `Graficos.test.tsx` (os marcos do eixo, com negativo e com tudo zero; zero, uma e várias barras, o
    comprimento proporcional, o eixo em reais, o valor negativo do zero para a esquerda em vermelho, a barra zero, o
    rótulo encurtado e o `aria-label`) e `VendasFormaPagamento.test.tsx` (o gráfico com as 3 barras e o resumo
    acessível, a tabela com a linha de Total geral, os cards e a nota; os filtros padrão na URL e na consulta, sem
    página; as lojas e o caixa da URL; o vazio sem gráfico, o erro; o Exportar pela rota do relatório; sem
    `relatorios.exportar`, sem o botão).
104. **O gráfico de séries próprio e a tela Evolução de vendas** (PR "Relatórios do dia a dia", REL-B7; ERP 16.10; README
    da API › decisão 249; as escolhas na **D157**, padrão aplicado até a confirmação do dono).
    - **`GraficoSeries`** em `componentes/relatorio/Graficos.tsx` (o mesmo padrão do `GraficoBarras` da decisão 103: SVG
      próprio, **sem biblioteca nova**, `viewBox` com `width="100%"`, as cores do tema pelas variáveis CSS do Mantine e o
      `print-color-adjust: exact`): duas (ou mais) séries por categoria, em **linhas** (um trecho por sequência de
      valores; o **nulo interrompe a linha**, e cada valor tem o seu ponto) ou em **colunas lado a lado** (a coluna do
      nulo falta; o valor negativo desce do zero), com a **legenda** no topo (o quadrado na cor e o nome: `CORES_SERIES`,
      o laranja para a 1ª série e a cor principal para a 2ª), o eixo dos valores à esquerda com os marcos "redondos" do
      `marcosEixo` e as categorias embaixo (até 12 rótulos; com mais categorias, um a cada tantos, os outros no
      `<title>`). **Acessibilidade:** `role="img"` com o `aria-label` do título, das séries e, até 31 categorias, de cada
      categoria com os valores ("10 R$ 70,00 / R$ 86,00"; "—" no nulo); acima, só o resumo ("366 pontos de 01/01 a
      31/12"); o `<title>` em cada ponto e em cada coluna ("10 · 2025: R$ 70,00"). Recebe os valores em texto decimal e
      só converte para desenhar.
    - **A tela** `paginas/relatorios/EvolucaoVendas.tsx` (`ROTA_EVOLUCAO_VENDAS`), na casca `<Relatorio>`, com a rota em
      `ExigePermissao permissao="relatorios.evolucao_vendas"` e o item do menu (Relatórios › Vendas › Evolução (gráfico))
      com `pronto: true`. **Filtros:** Ano 1 e Ano 2 (o ano passado e o atual do dia operacional de padrão), Mês (o mês
      atual de padrão, ou **"Ano inteiro"**: como o campo de seleção com padrão não fica vazio, a escolha tem o valor
      `ano` na URL, e o `paraApi` tira o mês antes da consulta e da exportação), Tipo (Por dia, padrão; Por semana; Por
      mês; Por hora) e os comuns do `useFiltrosVendas` sem o período (lojas, caixa com uma loja só e a loja de treino).
      **Gráfico** (o `grafico` da casca): Ano 1 × Ano 2 nas **linhas** por dia e por semana e nas **colunas lado a lado**
      por mês e por hora. **Colunas:** o período (o cabeçalho pelo tipo: Dia, Semana, Mês, Hora), o **Dia da semana** só
      por dia ("seg / ter", "—" no dia que não existe), `Total <ano 1>`, `Total <ano 2>` (os anos aplicados, da URL ou do
      padrão; "—" na linha que não existe naquele ano) e a **Variação %** (vermelho quando caiu, verde quando subiu; "—"
      com o Ano 1 zero); a **linha de totais** no rodapé. **Cards:** o total de cada ano e a variação. **Sem
      paginação** (até 366 linhas). **Nota** pelo tipo (`notaEvolucaoVendas`): o que entra, a variação e o "—", e a
      regra do tipo (o dia operacional; a semana ISO inteira: no ano inteiro, o total pode diferir do total do ano,
      porque os primeiros dias de janeiro podem ficar no ano anterior e os últimos de dezembro no seguinte; com o mês,
      nenhum dia dele fica fora, as pontas trazem dias do mês vizinho, e a semana da virada do ano entra na ponta, como
      "01/53"; a hora no fuso de cada loja a partir da hora de corte em vigor, que a resposta traz). Exportação pela API
      (decisão 249).
    Testes: `Graficos.test.tsx` (o `GraficoSeries` sem categorias, em colunas lado a lado com a legenda, o `<title>`, o
    `aria-label` e a coluna do nulo faltando, em linhas com o nulo interrompendo a linha, com 366 categorias até 12
    rótulos e o resumo curto, o valor negativo descendo do zero e tudo nulo só com o eixo, sem coluna, ponto ou NaN) e `EvolucaoVendas.test.tsx` (por dia, a tabela com o
    dia da semana, os totais, os cards e o gráfico em linhas com a legenda dos anos; por mês com os anos da URL, sem o
    dia da semana e em colunas; o 29/02 com "—"; por hora, a nota com o corte; os filtros padrão na consulta, sem
    página; o "Ano inteiro" sem o mês, os anos, o tipo, as lojas e o caixa da URL; o erro; o Exportar sem o mês; sem
    `relatorios.exportar`, sem o botão; a nota de cada tipo, com a da semana no ano inteiro e com o mês).
105. **A tela Produtos x Clientes** (PR "Relatórios do dia a dia", REL-B8; ERP 16.11; README da API › decisão 250; a
    REL-Q5 e a REL-Q1 na opção (A), respondida pelo dono (02/12/2026), D150 e D146; as escolhas na **D158**, padrão aplicado até a confirmação
    do dono). `paginas/relatorios/ProdutosClientes.tsx` (`ROTA_PRODUTOS_CLIENTES`), na casca `<Relatorio>`, com a rota
    em `ExigePermissao permissao="relatorios.produtos_clientes"` e o item do menu (Relatórios › Vendas › Produtos x
    Clientes) com `pronto: true`.
    - **Filtros:** os comuns do `useFiltrosVendas` (período, lojas, caixa com uma loja só e a loja de treino, no fim), o
      **Cliente** (`SeletorPessoa` da categoria cliente, com `pessoas.ver`) e o **Produto** (`SeletorProduto`, com
      `produtos.ver`; um combo traz os produtos dele). Sem a permissão do cadastro, o filtro que chegou pelo link fica
      **oculto**, com "Remover" (o mesmo padrão do Vendas geral, decisão 99). O seletor reaberto pelo link mostra o nome
      pelas `referencias` da resposta.
    - **Colunas:** Cliente (código e nome), Loja, Data/Hora (na hora da loja), Produto (código e nome, com "(combo …)"
      ao lado no componente de combo), Quantidade (sem os zeros à direita, com a unidade gravada), Valor e a **Venda**:
      o número é o link "Visualizar venda" para o detalhe (`LinkVenda`, `/vendas/:id`, só com `vendas.ver`; sem ela, só
      o número). **Sem CPF/CNPJ.** **Cards:** Clientes, Vendas e Valor total; a **linha de totais** com o número de
      itens e o valor (sem somar quantidades). Paginação por página; a **nota** fixa diz quais vendas entram (só com
      cliente cadastrado; a só com o CPF da nota e a cancelada fora; o mesclado pelo definitivo), o combo, o valor e que
      o documento não aparece. Exportação pela API (decisão 250).
    Testes: `ProdutosClientes.test.tsx` (as colunas, os cards, a linha de totais, o combo ao lado, a hora da loja e o
    link da venda; sem `vendas.ver`, sem o link; os filtros padrão na consulta; o cliente e o produto da URL na consulta
    e o nome do cliente no seletor; sem `pessoas.ver`, o filtro oculto com "Remover"; o vazio e o erro; o Exportar sem a
    página).

106. **A tela de Auditoria** (PR "Relatórios do dia a dia", REL-B9; ERP 17.3; README da API › decisão 251; as escolhas
    na **D159**, padrão aplicado até a confirmação do dono). `paginas/auditoria/Auditoria.tsx` em `/auditoria`, na
    casca `<Relatorio>` (o nome `auditoria` é só a chave do cache), com a rota em `ExigePermissao
    permissao="auditoria.ver"` e o item do menu (Relatórios › Administração › Auditoria) com `pronto: true` (sai do "Em
    construção"; sem `auditoria.ver`, o item não aparece).
    - **Abre gerada no dia de hoje** (`gerarAoAbrir`; "hoje" no fuso de Brasília, `FUSO_AUDITORIA`), paginada no
      servidor (50 por página). **Filtros** da 17.3, todos na URL: Data inicial e final, Usuário (`SeletorUsuario` com
      os inativos, só com `usuarios.ver`), Entidade (os rótulos do shared, com as entidades que o caixa grava com nome
      próprio: a venda e o item da venda no caixa, os eventos enviados, o terminal, a configuração do terminal, a
      Central e a tela do PDV), Ação (`ACOES_AUDITORIA`), Origem
      (`ORIGENS_AUDITORIA`), Loja (as permitidas), **Registro** (o id ou o código: o UUID vai como `registro_id`, o
      resto como `registro_codigo`, pela `filtrosParaApi`, na consulta e na exportação) e Texto (na descrição). Com o
      Registro **e** a Entidade, as datas ficam desabilitadas e saem da consulta (o histórico inteiro do registro, como o
      do formulário); só com o id, o período continua (a API leria todas as partições).
    - **Colunas** da 17.3 mais a Loja: Data/hora (o botão que abre o detalhe), Usuário, Liberado por, Origem,
      Localização, Loja, Entidade, Registro (os 8 primeiros caracteres do id, com o id inteiro na dica; o link para o
      formulário pelo `entidades.ts`, só quando a entidade tem tela e o usuário tem a permissão de abri-la; a `venda`
      do caixa leva à venda, como `vendas`), Ação e
      Descrição. Os rótulos da ação, da origem e da entidade são os do shared, os mesmos do Excel.
    - **Gaveta** (`GavetaAuditoria.tsx`, um `Drawer`): o cabeçalho da linha, o **antes × depois** lado a lado pela
      `diferencaCampos` do shared, com os campos alterados, incluídos e removidos destacados por cor e por um selo (por
      padrão só os que mudaram; "Mostrar os campos iguais" traz o resto), o aviso do `***` e da redação, e os dados
      técnicos (IP, user agent, evento do caixa, requisição), que só aparecem aqui.
    - **`Historico` dos formulários** (`componentes/FormularioEntidade.tsx`): o texto "chega com a tela de Auditoria, na
      Fase 1" saiu e entrou o link **"Abrir na Auditoria"** (`/auditoria?entidade=…&registro_id=…`, pelo
      `rotaAuditoriaDoRegistro`), que só aparece com `auditoria.ver`, como a própria linha do tempo; os rótulos das ações
      passaram a ser os do shared. A chamada à API é a mesma.
    - Exportação pela API (decisão 251), sem o antes/depois; a **nota** diz o escopo (as lojas, os usuários, a redação),
      o período até 92 dias e que o Excel não leva o antes/depois.
    Testes: `Auditoria.test.tsx` (abre gerada no dia de hoje, as colunas, o "Liberado por", a loja e os rótulos; o link
    do registro com e sem a permissão de abrir; os filtros da URL na consulta, o código como `registro_codigo` sem o
    período e o id com o período; a gaveta com os destaques, os dados técnicos e "Mostrar os campos iguais"; a linha sem
    antes/depois; o Exportar com o código e sem a página; sem `relatorios.exportar`, sem o Exportar; o item do menu; e o
    `Historico` com o link "Abrir na Auditoria" só com `auditoria.ver` e a mesma chamada).

107. **A tela Curva ABC** (PR "Relatórios do dia a dia", REL-B10; ERP 16.17, nova; D10-2; README da API › decisão 252;
    as escolhas na **D160**, padrão aplicado até a confirmação do dono). `paginas/relatorios/CurvaAbc.tsx` em
    `/relatorios/curva-abc`, na casca `<Relatorio>`, com a rota em `ExigePermissao permissao="relatorios.curva_abc"` (a
    permissão própria, nova no catálogo) e o item **Relatórios › Vendas › Curva ABC** no menu (`rel('Vendas', 'Curva
    ABC', 'curva-abc', 'PR Relatórios do dia a dia')`, `pronto: true`; sem a permissão, o item não aparece).
    - **Filtros**, todos na URL: o período, as lojas e o caixa comuns (`useFiltrosVendas`), **Critério** (Faturamento,
      o padrão; Quantidade; Lucro bruto só com `vendas.ver_lucro`: sem ela, a opção some e um link com `criterio=lucro`
      volta ao faturamento pelo `valorValido`, sem ir à API e levar o 403), **Corte da classe A (%)** e **Corte da classe
      B (%)** (80 e 95 de padrão; a API recusa fora de 1 a 99 ou A ≥ B), Produto (o `SeletorProduto`, que aceita o combo;
      com `produtos.ver`), Marca, Departamento (com os filhos) e a loja de treino.
    - **Colunas:** Posição, Código, Produto, Unidade, Quantidade, Faturamento, Lucro bruto (vermelho quando negativo),
      % do critério, % acumulado, **Classe** (o selo colorido do critério escolhido) e as três classes lado a lado
      (Classe por faturamento, por quantidade e por lucro); o Lucro bruto e a Classe por lucro só com `vendas.ver_lucro`
      (`colunasLucro`). Paginação no servidor (a API classifica a lista inteira e corta a página); a linha de totais com o
      faturamento e o lucro do relatório inteiro, sem a quantidade (unidades misturadas).
    - **Cards:** cada classe com os produtos e, no faturamento e no lucro, o % do critério ("2 produtos · 88,37%"); na
      quantidade, só a contagem; mais o Faturamento e, com a permissão, o Lucro bruto.
    - **Gráfico:** o `GraficoBarras` (decisão 103) acima da tabela, com o % do critério em A, B e C ("% do faturamento por
      classe") ou, na quantidade, os produtos de cada classe ("Produtos por classe (quantidade)"); sem produtos, nenhum.
    - **Nota pelo resultado** (`notaCurvaAbc`): a regra das classes com os cortes em vigor (o item que passa do corte fica
      na classe de cima; o empate pelo código), o que entra (as finalizadas pelo dia operacional, o combo pelos produtos de
      dentro, o faturamento com os descontos), na quantidade a curva por unidade (com as unidades quando há mais de uma),
      no lucro a regra do lucro bruto e o lucro ≤ 0 em C, e as contagens: lucro zero ou negativo, custo zero (o lucro
      cheio empurra o produto para A), item sem custo gravado e sem classe por lucro.
    - Exportação pela API (decisão 252): o Excel com a lista inteira, na ordem da tela.
    Testes: `CurvaAbc.test.tsx` (as colunas, as três classes, o lucro negativo, os totais, os cards, o gráfico com o
    `aria-label`, a nota e a consulta com os padrões; sem `vendas.ver_lucro`, sem a coluna de lucro, a classe por lucro,
    o card e a opção do critério, e o link com `criterio=lucro` indo com o faturamento; o critério e os cortes da URL na
    consulta e a troca pelo formulário; na quantidade, o gráfico de contagens, os cards sem % e a nota por unidade; a nota
    com as contagens; o vazio sem gráfico e o erro da API; o Exportar com o critério e sem a página) e `menu.test.ts` (o
    item só com `relatorios.curva_abc`, a chave no catálogo, o Gerente com ele e o Financeiro sem).

108. **O menu de Relatórios e a previsão do "Em construção"** (PR "Relatórios do dia a dia", REL-B11; ERP 3.5, 16,
    16.6, 16.9, 16.12, 16.14; D10, D131, D133, D145, D28; sem decisão do dono nova: as fases vêm do plano). Fecha o
    menu do PR: os **9 relatórios da D10** (os 8 de Relatórios — Vendas geral, Produtos vendidos, Fechamento de caixa,
    Sangria/Reforço, Por forma de pagamento, Evolução, Produtos x Clientes e Curva ABC — e a Auditoria, em Relatórios ›
    Administração) com `pronto: true`, cada um ligado pelo próprio bloco (decisões 99 a 107), e com o `fase` igual a
    `PR_RELATORIOS` ("PR Relatórios do dia a dia", a constante exportada do `menu.ts`; antes uns diziam "Fase 5" e a
    Auditoria "Fase 1", o que não aparece na tela, mas não era verdade). Os **4 de fora** ficam no menu, com a
    permissão de sempre, e mostram o "Em construção" com a previsão certa: **Financeiro geral** "Depois da Fase 4" (D145;
    a **DRE** vai junto e **não** tem item no menu, para não ser mais uma tela "Em construção"), **Comissão** e
    **Produtos x Vendedor** "Quando a loja usar vendedor" (D10-1 (A), D28) e **Recibos x Cupons** "Fase 3F" (D133).
    - **`paginas/EmConstrucao.tsx`:** o texto "chega na **{fase}** do roadmap" virou "Esta tela ainda está sendo
      construída. Previsão: **{fase}**.", que cabe numa fase ("Fase 5", "Fase 3F") e numa condição ("Depois da Fase 4",
      "Quando a loja usar vendedor"); o selo "Em construção · {fase}" ficou igual. O `fase` do `ItemMenu` passou a ser
      documentado como essa previsão.
    Testes: `menu.test.ts` (os 9 da D10 prontos, com a fase do PR, 8 em Relatórios e a Auditoria em Administração; os 4
    de fora com a previsão de cada um; nenhum item de DRE; as permissões do grupo no catálogo e o Administrador vendo o
    grupo inteiro) e `EmConstrucao.test.tsx` (pela rota real: o Financeiro geral com "Previsão: Depois da Fase 4." sem o
    "do roadmap" e a Comissão com "Quando a loja usar vendedor"; todo item não entregue com a previsão preenchida).

### Correções dos defeitos achados na caça (24/12/2026)

109. **O milhar com ponto e sem vírgula é recusado, com a mensagem de como escrever** (D194; ERP 1.5, 3.3). "1.000" era
    lido como 1 (o ponto como casa decimal) na contagem, no recebimento, na transferência, na nota e no preço. A tela não
    adivinha: `milharAmbiguo` (`packages/shared/src/campos.ts`: de 1 a 3 algarismos sem zero à esquerda e grupos de 3
    depois do ponto) deixa o campo em erro com "Escreva 1000 (sem o ponto de milhar) ou 1,000 (com casas decimais)". "1.000,00", "1000", "1,5", "1.5"
    e "0.500" continuam valendo. Nas grades, `lerDecimal`/`textoDecimal` devolvem nulo e `erroNumero` dá a mensagem; nos
    formulários, `validarDigitado(schema, corpo)` liga a regra só na validação da tela. **A API não mudou**: o caixa e as
    integrações mandam "1.500" com o ponto decimal. O número já resolvido vai com a vírgula quando seria ambíguo
    (`semAmbiguidade`), inclusive o do `NumberInput` com 3 casas ou mais (a taxa da forma de pagamento, o desconto da
    pessoa), que chega com o ponto decimal. Testes: `campos.spec.ts` (shared), `decimal.test.ts`, `Acertos.test.tsx`,
    `NotasEntradaItens.test.tsx`, `FormasPagamento.test.tsx`, `Pessoas.test.tsx`.
110. **Ajustes de permissão do usuário num estado só, gravados também pelo Salvar** (D195; ERP 11.2). Cada aba (Menus,
    Permissões) guardava os próprios ajustes, que sumiam ao trocar de aba ou ao clicar em Salvar. `useAjustesPermissoes`
    fica na tela: valem nas duas abas, contam como alteração não salva e o **Salvar** grava os dados e depois as
    permissões (com a versão que o primeiro PUT devolveu); só com ajustes, os dados não são regravados. Marcar "Master"
    descarta os ajustes (o Master tem tudo). O "Gravar permissões" da aba continua. Teste: `FormularioUsuario.test.tsx`.
111. **O registro que chega não apaga o que está sendo digitado** (D195; ERP 1.4, 3.2). Reler o registro (o PIN, uma ação da
    tela, a rede que volta) refazia os campos. `useRegistroNoFormulario`, usado pelo `useCadastro` (todos os cadastros),
    pelo usuário e pela Empresa: sem edição, assume o novo; com edição e os campos gravados iguais, mantém a edição e passa a usar
    a versão nova; com os campos mudados por outra pessoa, mantém a edição e a versão antiga (o Salvar leva o 409) e
    mostra o aviso com "Recarregar". A troca de aba do mesmo registro não pergunta mais "Descartar alterações?" (nada se
    perde). Testes: `registroNoFormulario.test.tsx`, `FormularioUsuario.test.tsx`.
112. **O preço gravado aparece inteiro** (ERP 1.5). O formulário do produto e a tabela por grupo cortavam em 2 casas o
    preço de até 4 (o custo da compra tem 4) e o Salvar regravava o arredondado. `precoParaTela` mostra 2 casas e as
    outras quando existem ("5,99", "3,4567"); o "Usar como preço de custo" também. Teste: `Produtos.test.tsx`.
113. **A NF-e só movimenta o que está salvo, e a vinculação não se perde** (D197; ERP 13.4). Salvar o destino, ou reler a
    nota, recomeçava a grade; sair da tela não perguntava; e o Movimentar usava a vinculação antiga. A grade segue a regra da
    decisão 111 (com o aviso "A vinculação gravada mudou"), comparando só o que está gravado nos itens: a sugestão, que a
    API recalcula a cada leitura, não conta como alteração de outra pessoa; com a vinculação ou o destino por salvar, o Movimentar fica
    desligado dizendo o que falta, e sair pergunta (`AvisoSaida`). Teste: `NotasEntradaItens.test.tsx`.
114. **O cadastro em massa repetido não soma o estoque de novo** (D196; ERP 8.3; README da API › decisão 261). A tela dá
    um id a cada grade (`gravacaoId`) e o repete quando a resposta não chega; ele só muda depois de gravar ou de Limpar. O
    id sai do `novoUuid` (`crypto.getRandomValues`: o `randomUUID` não existe fora de HTTPS). Teste:
    `CadastroEmMassa.test.tsx`.
115. **Configurações e Lojas › Parâmetros não perdem a edição** (D198; ERP 9, 10.3.9). Em Configurações, trocar de aba ou sair com
    algo por gravar pergunta antes (cada aba tem o próprio Gravar). Na loja, a aba Parâmetros fica montada ao trocar de
    aba, conta como alteração não salva, e o **Salvar** grava a loja e depois os parâmetros, pela própria aba (o erro, a
    trava da versão do PDV e a confirmação aparecem nela). Os `Tabs` com aba que fica montada usam
    `keepMountedMode="display-none"`: o padrão do Mantine (`activity`) desliga os efeitos do painel escondido, e a
    pendência sumiria. Testes: `Configuracoes.test.tsx`, `Lojas.test.tsx`.

### Fase 3 – PR-23 promoções

116. **Tela de Promoções** (Fase 3, F3-B34; ERP 8.8; README da API › decisão 262; D166, padrão até a confirmação do
    dono; `src/paginas/produtos/Promocoes.tsx`). Listagem com Nome, Tipo (e a regra numa frase: "Leve 3, pague 2"),
    Situação, Vigência, Dias e horário, Lojas, Prioridade e Acumulativa; o "Ativo" da especificação é a situação
    "Inativa".
    - **Formulário:** os campos mudam com o tipo (leve e pague; o % único ou por quantidade; o preço; a forma e o %; a
      forma gravada que depois ficou inativa ou saiu do caixa continua no campo, marcada, sem ser oferecida às outras);
      "Todas as lojas" é uma chave própria, e desligada pede ao menos uma loja. A grade tem produtos e categorias; o
      papel e a quantidade não aparecem, porque só valem no combo promocional, que ficou para depois (D78). A
      "Acumulativa" é gravada com o aviso de que ainda não tem efeito (D79).
    - **Somente leitura com o motivo:** com o preço travado (`alteraPreco` do `GET /promocoes/opcoes`) e na promoção que
      também vale em loja fora do acesso, a tela diz por quê e não mostra Salvar nem Excluir; a API recusa igual.
    - **Aviso "desligadas nos caixas"** com as lojas em que `pdv.promocoes` está Não, na listagem e no formulário: a
      promoção gravada não dá desconto lá. A chave fica em Configurações › Parâmetros › PDV › Avançado, com o aviso de
      versão e a trava do F3-B12.
    - **No produto,** Preços complementares mostra as promoções vigentes que o atingem, com o motivo (o produto, a
      categoria ou todos), só com `promocoes.ver`.
    Testes: `Promocoes.test.tsx` (listagem e aviso, o corpo por tipo, os erros no campo, a ida e volta do registro, os
    dois motivos de somente leitura, o bloco do produto com e sem a permissão).
117. **Os cadastros do caixa juntados aparecem na pessoa** (Fase 3, F3-B37; MD 3.5.2; README da API › decisão 265; D83;
    `src/paginas/pessoas/Pessoas.tsx`). Na aba "Vendas e Financeiro", ao lado do selo "Cadastrada no caixa", o bloco
    "Cadastros do caixa juntados a este cliente" lista cada cadastro rápido que a nuvem juntou a esta pessoa pelo
    CPF/CNPJ (`cadastrosCaixa` do detalhe): a data, a loja e o caixa do terminal ("Caixa não identificado" sem ele) e
    "juntado à mão" no alias manual. Só leitura e sem o id local; some quando não há nenhum. É o que explica, para quem
    olha o cadastro, por que as vendas feitas no caixa com aquele cadastro caem neste cliente.
    Testes: `Pessoas.test.tsx` (o selo e os dois cadastros, o automático e o manual sem caixa).
118. **Cancelar venda com cascos emprestados avisa o que recolher** (Fase 3, F3-B39; D85, D203; README da API ›
    decisão 266; `src/paginas/vendas/CancelarVenda.tsx`). Quando a prévia traz `cascosARecolher > 0`, o modal mostra
    o aviso amarelo "Recolher N cascos emprestados do cliente: o empréstimo (comodato) volta com o cancelamento e o
    saldo de cascos dele é abatido." (no singular com 1). O empréstimo volta sempre, com a chave dos vazios ligada ou
    desligada; sem empréstimo o aviso não aparece. Testes: `Vendas.test.tsx` (com 2 cascos emprestados e sem).
119. **Aplicar com novo código na fila de decisão** (Fase 3, F3-B41; SYNC 11.2; D213; README da API › decisão 267;
    `src/paginas/terminais/FilaDecisao.tsx`, `src/api/terminais.ts`). No menu de ações do evento com
    `VALE_CODIGO_DUPLICADO` de um tipo que emite vale (`aceitaNovoCodigo` do shared: `vale.emitido`, e depois o
    `troca.registrada` e o `vasilhame.movimentado`), o item "Aplicar com novo código" abre a confirmação, que explica
    que o vale ganha o próximo código do caixa 00 da loja e que o impresso (com o código de conferência de 4 dígitos)
    deixa de valer. Aplicado, abre o diálogo "Entregue o código novo ao cliente", com o código novo em destaque e a
    frase do desfecho (o código impresso e os dependentes reaplicados); nos outros desfechos, a notificação de
    sempre. O `mensagemReprocessamento` diz o código novo e o impresso quando o resultado traz `codigoVale`. O
    "Reprocessar todos com o código" avisa, no `VALE_CODIGO_DUPLICADO`, que reprocessar não resolve. Testes:
    `Terminais.test.tsx` (o item só no `VALE_CODIGO_DUPLICADO`: ausente no erro comum e no `NUMERO_VENDA_DUPLICADO`;
    sem o "Aplicar com novo número" no vale; a confirmação e o diálogo com o código novo).
120. **Cancelar venda paga com vale: o que volta ao vale e o que se devolve** (Fase 3, F3-B42; SYNC 10.4; D215;
    README da API › decisão 268; `src/paginas/vendas/CancelarVenda.tsx`). A prévia traz `valorVoltaAoVale` (os
    pagamentos em vale da venda que nasceu na v3) e `valorADevolver` (o total menos ele). Com valor no vale, o modal
    mostra o aviso azul "R$ X voltam ao vale do cliente: o valor pago com vale volta ao saldo dele e só o resto (R$ Y)
    é devolvido de outra forma." (ou "…, e não há nada a devolver de outra forma." na venda paga só com vale), e a
    descrição da forma de devolução passa a dizer "Devolver R$ Y ao cliente: …" com o resto, não o total. A venda paga
    só com vale não pede a forma (`exigeFormaDevolucao` falso: o modal não mostra as opções e grava com
    `formaDevolucao: null`). Hoje nenhuma venda tem pagamento em vale (o caixa só paga com vale a partir do F3-B48, com
    a v3 anunciada no F3-B53): até lá o aviso nunca aparece e o texto mostra o total, como antes. Testes:
    `Vendas.test.tsx` (a venda mista com o aviso e a forma para o resto; a paga só com vale sem a forma, com o corpo do
    POST; sem vale, sem o aviso).
121. **Vendas › Vales, as trocas da venda, os alertas com o "Ciente" e o vale no cancelamento** (Fase 3, F3-B50; ERP
    15.4.3, 15.4.4; D88, D214, D230, D231; README da API › decisão 274; `src/paginas/vendas/Vales.tsx`, `Trocas.tsx`,
    `AlertasVendas.tsx` e `src/paginas/pessoas/ComodatoPessoa.tsx`, novos; `CancelarVenda.tsx`, `Vendas.tsx`,
    `Dashboard.tsx`, `Pessoas.tsx`, `menu.ts`, `rotas.tsx` e `paginas/auditoria/entidades.ts`).
    - **Vales** (`/vendas/vales`, item "Vales" no grupo Vendas, `vendas.ver`): a listagem pela loja de emissão com a
      situação derivada (o vencido com saldo aparece como "Vencido com saldo", com o saldo, D88), o código (o lido pelo
      leitor acha o vale exato), o cliente, a loja, o tipo e o período, e o saldo em aberto no rodapé. Acima dela, os
      vales ainda desconhecidos que um caixa usou (`VALE_DESCONHECIDO`), com o "Ciente". O detalhe
      (`/vendas/vales/:id`) tem os dados (a origem com o link da venda, "Conferência (4 dígitos): Sim/Não", nunca os
      dígitos), os alertas com o "Ciente", o extrato com o saldo depois de cada movimento e o link da venda ou da troca,
      as reservas dos caixas online e o histórico. "Cancelar vale" e "Liberar reserva" (`vendas.cancelar`) pedem o
      motivo de 15 a 255 num modal (`ModalMotivo`); o vale com saldo negativo não oferece o cancelamento (o alerta se
      resolve com o "Ciente"). Os dois botões só aparecem para quem tem a **loja de emissão** (`lojaEmissaoPermitida`):
      o gerente da loja de um caixa que usou o vale chega ao detalhe pelo link do alerta no Dashboard e só vê e dá o
      "Ciente". Com uma **reserva em uso** (um caixa já gravou o pagamento e ainda não enviou a venda), o modal de
      cancelar avisa o valor e que o cancelamento será recusado (409 `reserva_em_uso` da API): espera-se o caixa
      sincronizar ou libera-se a reserva antes, na aba Reservas.
    - **Trocas** (`CartaoTroca`): o bloco "Trocas" no detalhe da venda (as trocas em que ela é a origem ou a venda nova,
      com os itens, o destino, o vale e os avisos da troca) e a página da troca (`/vendas/trocas/:id`, `vendas.ver`, com
      o histórico), aberta pelo link da Auditoria. Os alertas da venda (o crítico da venda trocada cancelada no caixa)
      aparecem acima das abas.
    - **"Ciente"** (`ListaAlertasVendas`): o botão só com `vendas.cancelar` (D231), pede o que foi conferido (3 a 255) e
      relê a tela e o Dashboard; o alerta fechado mostra quem, quando e o texto.
    - **Cancelar venda com vale** (D230): a forma "Vale compra" fica habilitada quando a prévia a oferece (a v3 do
      `venda.finalizada` anunciada, na R4); antes disso, desabilitada com "(disponível quando os caixas forem
      atualizados para a versão que lê os vales do ERP)". Escolhida, o modal diz o valor e a validade do vale e pede o
      **cliente do vale** (`SeletorPessoa`) quando a venda não tem cliente e o valor passa de
      `pdv.vale_exige_cliente_acima`. Gravado, o modal mostra o vale emitido com os **4 dígitos uma única vez** e o
      "Imprimir vale", que abre uma janela própria com o vale e chama a impressão do navegador (nada de rota com os
      dígitos: não vão a URL, histórico nem log); os dígitos ficam só no estado do modal, fora do cache da venda, e somem
      ao fechar. Fechou sem imprimir: cancela-se o vale e emite-se um avulso no caixa. O vale impresso tem o conteúdo do
      vale do caixa: o código em texto e em **Code128** (`svgCode128Vale`, o `code128.ts` do shared, o mesmo do crachá,
      para o leitor do caixa bipar), a **frase de bloqueio** e o **rodapé** da loja (`vendas.vale_frase_bloqueio`,
      `vendas.vale_rodape`), tudo escapado.
    - **Venda paga com um vale já cancelado**: a prévia traz `valorValeCancelado` e o modal avisa que esse valor não
      volta ao vale (nenhum caixa o aceita mais) e entra na devolução ao cliente.
    - **Dashboard**: os críticos de Vendas (`NOMES_ALERTA_VENDAS`) no mesmo painel, cada um levando ao vale ou à venda
      (`destinoAlertaCritico`); o link "PDVs / Terminais" só com `terminais.ver` e o "Vales" só com `vendas.ver`.
    - **Pessoa**: os cascos em comodato e o extrato na aba "Vendas e Financeiro" (`ComodatoDaPessoa`), só quando há.
    - **Auditoria**: as entidades `vales` e `trocas` ganham o link do registro (`FORMULARIOS_AUDITORIA`).

    Testes: `Vales.test.tsx` (o menu e as entidades da Auditoria; a listagem com o rodapé, o filtro do código e o
    desconhecido com o "Ciente"; o detalhe com o extrato, a liberação e o cancelamento com o motivo; sem
    `vendas.cancelar` e com saldo negativo, sem as ações; aberto fora da loja de emissão, só o "Ciente"; a reserva em
    uso avisada no modal), `Vendas.test.tsx` (o vale desabilitado sem a v3; com ela, o cliente obrigatório, os 4
    dígitos uma vez e fora da página depois de fechar; o bloco Trocas e o "Ciente" da venda; sem `vendas.cancelar`,
    sem o "Ciente"; o aviso da parte paga com vale já cancelado), `ImprimirVale.test.tsx` (a janela com o código, o
    Code128 do shared, a frase e o rodapé escapados; o pop-up bloqueado), `Trocas.test.tsx` (a página da troca com os
    itens, o vale, os avisos e o "Ciente"; a troca inexistente), `ComodatoPessoa.test.tsx` (o saldo e o extrato, o link
    da venda só com `vendas.ver`, nada sem comodato) e `Importacao.test.tsx` (o painel com os críticos de Vendas e os
    links).

122. **As trocas nos relatórios de venda** (Fase 3, F3-B50A; ERP 16.11, 16.13, 16.15, 16.17 e 6; D131, D221; README da
    API › decisão 275; sem rota nova). A devolução abate no **dia operacional da troca** e a venda original continua
    com o total; as telas mostram o que a API manda, com as mesmas colunas do Excel:
    - **Vendas geral** (`VendasGeral.tsx`): o Tipo **"Trocas"** abre uma visão própria (`key="trocas"`, como o agrupado)
      com as colunas do Excel (Loja, Caixa, Troca, Origem, Cliente, Dia operacional, Data/hora no fuso da loja, Usuário,
      Venda de origem com o `LinkVenda` (só com a venda na nuvem) ou o texto do `textoVendaOrigemTroca` ("Sem venda de
      origem" na registrada sem origem; "Venda ainda não sincronizada" na de outro terminal que ainda não chegou),
      Resolução, Motivo, Itens, Custo da entrada só com
      `vendas.ver_lucro`, Valor devolvido), os cards "Qtd trocas", "Devolvido" e "Custo da entrada" e a nota da regra do
      dia. Com o Tipo "Trocas", o "Agrupado por" e a "Forma de pagamento" ficam desabilitados (`desabilitado`; o link
      antigo não os manda: a API recusaria). No Tipo "Vendas", os cards ganham **Devolvido** e **Líquido** depois do
      Total (só quando a API manda, isto é, sem a forma de pagamento; a nota diz que, com a forma, as trocas ficam fora).
    - **Produtos vendidos**: as colunas **Quantidade devolvida** e **Devolvido** depois do Total (o Total, a Quantidade, o
      custo e o lucro já vêm líquidos), o devolvido na linha de totais e a nota (o produto só devolvido aparece negativo).
    - **Curva ABC**: a coluna **Devolvido** no fim, o card e o total; a nota diz que o produto só devolvido fica em C.
    - **Produtos x Clientes**: a coluna **Tipo** ("Venda" ou "Devolução (troca N)"), a linha da devolução negativa com o
      link da venda de origem (ou "—" sem ela), o card **Devolvido** e a nota.
    - **Evolução de vendas**: as colunas e os cards **Devolvido** e **Líquido** de cada ano, depois da Variação %; o
      gráfico segue o total vendido.
    - **Início (Dashboard)**: o card "Vendas no mês" mostra o devolvido e o líquido quando houve troca; a tabela por loja
      ganha "Devolvido hoje" e "Devolvido no mês" (e a largura mínima de 720 px).
    - **Vendas por forma de pagamento** não muda; a nota explica que as trocas não abatem ali.

    Testes: `VendasGeral.test.tsx` (os cards Devolvido e Líquido; o Tipo "Trocas" com as colunas do Excel, o link da
    venda de origem, os cards, a nota e os filtros que não se aplicam fora da consulta; sem `vendas.ver_lucro`; a nota
    com a forma de pagamento), `ProdutosVendidos.test.tsx` (as colunas e o produto só devolvido, negativo),
    `CurvaAbc.test.tsx` (a coluna, o card e a nota), `ProdutosClientes.test.tsx` (a linha da devolução, com e sem venda
    de origem), `EvolucaoVendas.test.tsx` (as colunas, os totais e os cards), `VendasFormaPagamento.test.tsx` (a nota),
    `Vendas.test.tsx` (o Dashboard com o devolvido) e `Importacao.test.tsx` (o tipo do Dashboard).

123. **Formas de pagamento: o tipo da forma usada e a trava por versão da baixa interna** (Fase 3, F3-B51; ERP 10.2;
    D237, D238; README da API › decisão 276; sem rota nova). Em `FormasPagamento.tsx`:
    - **Tipo** desabilitado na forma já usada em venda (`usadaEmVenda` do detalhe), com a explicação
      (`MENSAGEM_TIPO_FORMA_USADA`: "A forma já foi usada em venda: o tipo não muda mais. Para outro tipo, crie uma forma
      nova e inative esta."); na forma nova e na nunca usada, o campo segue livre. A API recusa do mesmo jeito (422 no
      `tipoForma`), e o erro cai no campo pelo `ErroRequisicao` de sempre.
    - **A trava por versão:** a gravação que passa a oferecer no PDV uma forma de baixa interna numa loja com caixa abaixo
      da 0.15.0 volta 422 com `detalhes.codigo = 'TERMINAIS_DESATUALIZADOS'`; a tela mostra o erro no campo que a API
      marcou (Ativa, "Usa no PDV", Tipo ou Lojas) e o aviso laranja **"Caixas com o PDV antigo"**
      (`AvisoCaixasDesatualizados`, no alto das abas Dados e PDV) com a lista dos caixas (loja, caixa e versão, pelo
      `descreverTerminal` da tela de Configurações), "N caixa(s) de outras lojas, fora do seu acesso" e o aviso de quem
      não vê os terminais. Nada se desabilita antes do salvar: a regra é da API (as lojas e os caixas mudam).
    Testes: `FormasPagamento.test.tsx` (3 novos: o Tipo desabilitado com a explicação na forma usada, livre na nunca
    usada, e a ativação recusada com o aviso e a lista).

124. **A baixa interna nas Vendas e no Fechamento de caixa** (Fase 3, F3-B52b; ERP 10.2, 15.4, 14.9; PDV 16.14; D235;
    README da API › decisão 278; sem rota nova). A baixa interna (a avaria ou o consumo lançados no caixa pela forma
    `consumo_interno`) não é venda: a API a tira dos totais e dos relatórios, e as telas a mostram assim.
    - **Vendas (lista):** a marca laranja **"Baixa interna"** (`BadgeBaixaInterna`) ao lado da situação; o filtro
      **"Baixa interna"** (Todas, padrão; "Só as baixas internas"; "Sem as baixas internas"; `baixaInterna` da query); no
      rodapé, os totais sem as baixas e, quando há alguma no filtro, "Baixas internas: N (fora dos totais)".
    - **Venda (detalhe):** a marca no título e o aviso "Baixa interna" com o motivo (a observação que o caixa pediu, 3 a
      255 caracteres, F3-B52), além da Observação de sempre nos Dados gerais.
    - **Cancelar venda:** com `baixaInterna` na prévia, o texto da devolução vira "Esta é uma baixa interna (avaria ou
      consumo da loja), não uma venda. A mercadoria volta ao estoque; não há dinheiro a devolver." e a forma de devolução
      não aparece (a API não a pede: `exigeFormaDevolucao` falso e `valorADevolver` zero).
    - **Fechamento de caixa (detalhe da sessão):** no bloco Vendas, a linha **"Baixas internas"** com a quantidade e, quando
      há, o valor a preço de venda "(fora das vendas)": as vendas e as canceladas da sessão já vêm sem as baixas, como no
      resumo diário do caixa, e a contagem à parte evita que a quantidade do caixa e a do ERP pareçam divergentes.
    - **Notas dos relatórios de venda** (`nota-relatorio`, ERP 16): a frase comum `NOTA_BAIXA_INTERNA`
      (`relatorios/filtrosVendas.tsx`: "A baixa interna (a avaria ou o consumo lançados no caixa com a forma de baixa
      interna) não é venda e fica fora; a venda que mistura essa forma com outra conta.") no Vendas geral (no Tipo
      "Canceladas", a da baixa cancelada), nos Produtos vendidos (também nos não vendidos), na Evolução, nos Produtos x
      Clientes e na Curva ABC; no Vendas por forma de pagamento, também que a forma de baixa interna mostra só o que foi
      pago nela nas vendas misturadas.
    Testes: `Vendas.test.tsx` (3 novos: a marca, o rodapé e o filtro na lista; a marca, o motivo e o cancelamento sem a
    forma de devolução; a linha "Baixas internas" no fechamento); a frase nas notas, nos testes de cada relatório.

125. **O caixa abaixo da versão de um recurso já ligado, em Terminais e no Início** (Fase 3, F3-B52c; ERP 12.2, 12.4, 6;
    D239; README da API › decisão 279; sem rota nova). A API manda, para cada terminal que ainda vende, os recursos com
    trava já ligados na loja dele que ele não entende (`recursosAcimaDaVersao`: as promoções, o comodato, a forma de
    baixa interna oferecida no PDV), e o Dashboard os caixas nessa situação (`caixasAbaixoDeRecurso`). É calculado a
    cada leitura: some quando o caixa atualiza ou o recurso é desligado, sem "Ciente".
    - **Terminais (lista):** ao lado da versão, a marca laranja **"cobra diferente"**, com a dica "Ligado na loja e não
      entendido por este caixa: Promoções (PDV 0.15.0), … Atualize o PDV deste caixa." (a vermelha "desatualizado" da
      versão mínima continua à parte).
    - **Terminal (detalhe):** no bloco da sincronização, a linha "Cobra diferente" com os recursos e a versão que pedem.
    - **Início:** o painel **"Caixas com o PDV antigo para o que está ligado (N)"** (com `terminais.ver`), ao lado dos
      alertas críticos e dos caixas esquecidos abertos, só quando há algum: loja e caixa com o link ao detalhe do
      terminal, a versão do PDV e os recursos ("Promoções (pede o PDV 0.15.0)").
    - **A versão mínima** que impede a ativação de um caixa antigo é marcada na VPS (`implantar.sh pdv minima`), não no
      ERP: a tela 19.5 de versões continua com o PR-22.
    Testes: `Terminais.test.tsx` (a marca só na linha do terminal com o recurso; a linha "Cobra diferente" do detalhe com
    o nome e a versão de cada recurso, e escondida sem nenhum); `Importacao.test.tsx` (o painel do
    Início com o link, a versão e os recursos, e escondido quando não há nenhum).

126. **O ERP com a release R4 do caixa (PDV 0.15.0)** (Fase 3, F3-B53; README da API › decisão 280, do PDV › decisão
    138; sem código novo no ERP, sem rota nova). A API passa a anunciar a v3 do `venda.finalizada` e os tipos da onda, e
    o que o ERP já tinha pronto para isso acende sozinho:
    - **Cancelar venda (modal):** a forma **"Vale"** da devolução da venda de caixa fechado deixa de ficar desabilitada
      (D230: a prévia a traz em `formasDevolucao` e o resumo do vale com a validade e a exigência do cliente), porque o
      caixa da 0.15.0 lê o vale do ERP. O resto do modal não muda.
    - **Formas de pagamento:** "Avarias" e "Baixas de utilização em loja" continuam inativas e a trava por versão
      continua (F3-B51, decisão 123): o ERP recusa ativá-las numa loja com caixa ativo abaixo da 0.15.0, com a lista
      dos caixas. As chaves de promoções e comodato, a trava dura de sempre (decisão 97). Os relatórios dão os mesmos
      números no dia do merge (não há baixa interna ainda).
    - **Vales, Trocas e o comodato na pessoa** (decisões 121 e 122) passam a receber os dados dos caixas da 0.15.0.
    - A ordem do que ligar, com a tela de cada recurso, está em `docs/implantacao/checklist-ligar-fase3.md`; o roteiro
      do dono, em `docs/implantacao/roteiro-release-r4.md`.
    Testes: os do ERP não mudam (a tela lê o que a API manda: `Vendas.test.tsx` já cobre o vale desabilitado e o
    habilitado); a prévia com o vale anunciado está no `cancelamento-erp.test.ts` da API.

127. **Templates de documentos nas Configurações e a impressão pelo padrão** (Fase 3, F3-B55; ERP 9.6, 9.10, 15.4.2;
    D251; README da API › decisão 282).
    - **Onde:** aba **Orçamentos** nova em Cadastros › Configurações (`/cadastros/configuracoes/orcamentos`), com os
      templates de orçamento (impressão e envio; link público), e um bloco na aba **Vendas** com os de impressão da venda e
      do recibo. É o mesmo componente (`TemplatesDocumentos`): a lista (tipo, nome, loja, "Padrão"/"Inativo"), "Novo
      template" e, ao abrir, tipo, loja (vazio = todas), nome, descrição, assunto (só no e-mail ao cliente: o orçamento
      não vai por e-mail enquanto vale a D116, e o assunto já gravado nele é devolvido como está na gravação), padrão,
      ativo, o conteúdo e a lista das variáveis do tipo (clique insere; a dica mostra a descrição e os sinônimos aceitos).
      **Tipo e loja ficam travados depois de gravados** (D251); num template novo, trocar o tipo para um de outro formato
      (a impressão da venda em `html` × o recibo em `texto`) apaga o conteúdo, com confirmação se havia algo digitado
      (as marcas HTML sairiam literais na térmica). Gravar, Pré-visualizar, Excluir; o erro da API vai no
      campo (a variável desconhecida no conteúdo). A alteração sem gravar entra no aviso da aba (decisão 115). Quem só tem
      `configuracoes.ver` vê ("Ver") e pré-visualiza, sem gravar.
    - **Editor pelo formato do tipo:** `html` no Tiptap do Mantine (`@mantine/tiptap` 9.7.4 com `@tiptap/react`,
      `starter-kit`, `pm` e `extension-link` 3.35.3; negrito, itálico, sublinhado, riscado, títulos, listas, citação,
      linha, link, desfazer), carregado sob demanda (`lazy`, e o `vite.config.ts` deixa o Tiptap, o ProseMirror e o `@mantine/tiptap` fora dos grupos `mantine` e `vendor`: o editor, ~440 kB, só é baixado quando um template HTML abre, não na abertura do ERP); `texto` (recibo, vale,
      cupom) num campo de texto simples em fonte fixa, como sai na impressora térmica. O editor não é a barreira contra
      XSS: a API sanitiza.
    - **Pré-visualização:** `POST /templates-documentos/pre-visualizar` com o conteúdo ainda não gravado e os dados
      inventados da API; o resultado abre num `<iframe sandbox="">` (sem script, sem formulário, sem navegação) com o
      documento de `documentoImpressao`, que leva uma CSP `default-src 'none'` (só estilo embutido e imagem `data:`). As
      variáveis desconhecidas aparecem num aviso.
    - **Impressão pelo padrão** (`util/impressao-template.ts`): `carregarTemplatePadrao(tipo, lojaId)` lê o padrão em vigor
      (da loja, senão o de todas), `renderizarPadrao` junta os `valoresBase` da API aos do documento (`valoresDaVenda` do
      shared na venda) e `imprimirDocumento` abre a janela de impressão com o mesmo documento (CSP e estilo: A4 no `html`,
      72 mm em `<pre>` no `texto`). É o que o Imprimir da venda (F3-B58) e do orçamento (F3-B61) chamam.
    - **Ajuda da aba Orçamentos:** o de "impressão e envio" é o do Imprimir/PDF do orçamento (F3-B61), e o envio ao cliente
      é o "Copiar texto" colado no WhatsApp; o do "link público" fica guardado, sem uso, até o envio voltar (D116: sem
      e-mail e sem link público por ora).
    - **Ajudas da aba Vendas:** `vendas.titulo_recibo` e `vendas.usa_recibo` saem do "sem efeito ainda": o título entra no
      recibo pela variável `{{configuracao.vendas.titulo_recibo}}` e o "Usa recibo" é o que o Imprimir da venda do ERP sem
      documento fiscal consulta para oferecer o recibo (o botão é do F3-B58, no mesmo PR-28: a ajuda descreve o efeito no
      merge); as duas dizem que o caixa ainda não as lê. O rodapé da página não
      lista mais Orçamentos entre as abas que faltam.
    Testes: `TemplatesDocumentos.test.tsx` (o recibo em texto com a variável inserida e o `PUT` com o formato do tipo e a
    versão, tipo e loja travados, sem assunto no texto; o erro da API no campo e a pré-visualização no quadro isolado com a
    CSP; o somente leitura com o Tiptap aberto desabilitado; o orçamento sem o campo Assunto e com o assunto gravado
    devolvido no `PUT`; a troca de tipo entre formatos com a confirmação, o "Manter o tipo" e o conteúdo apagado; o
    `documentoImpressao` escapando o texto) e `Configuracoes.test.tsx` (as abas Orçamentos e Vendas pedem os tipos certos;
    a edição de um template sem gravar pergunta ao trocar de aba, e "Continuar editando" mantém a edição).

128. **As telas da venda do ERP e a listagem completa de Vendas** (Fase 3, F3-B58; ERP 15.4.1, 15.4.2; D108, D244, D246,
    D247; F3-Q38 (A); README da API › decisão 285).
    - **Rotas:** `/vendas/nova` fica **antes** de `/vendas/:id/:aba?` (senão "nova" seria lida como id), com
      `vendas.ver` e `vendas.criar` (`ExigePermissao` com `acesso`; D244: criar é só com `vendas.criar`, como o
      `POST /vendas`, e o `vendas.editar` vale para o rascunho que já existe; no formulário novo, Gravar e Finalizar
      também pedem `vendas.criar`). O detalhe (`DetalheVenda`) abre o
      **formulário** (`paginas/vendas/FormularioVenda.tsx`) para o rascunho do ERP de quem pode alterá-lo (D244:
      `vendas.editar`, ou `vendas.criar` no próprio rascunho), com `key` = id e versão (a gravação de outra pessoa
      recarrega a tela limpa); o rascunho de outro usuário, só com `vendas.criar`, abre no detalhe só para leitura.
    - **O formulário:** o aviso fixo "Sem documento fiscal: emita a nota no Nuvem3 até a fase fiscal."
      (`AVISO_VENDA_ERP_SEM_DOCUMENTO`, F3-Q38 = D108) e as abas Dados gerais, Complementos, Financeiro, Documento fiscal
      ("Fase 3F") e Histórico (na venda gravada; as abas vão na URL só depois de gravada). Dados gerais: loja (travada
      depois de criado o rascunho), cliente (com os endereços de entrega e faturamento lidos do cadastro, com
      `pessoas.ver`), vendedor, tipo de preço, CPF/CNPJ e nome na nota e a `GradeItens` Produto (com a variação, as
      posições do combo com as alternativas e os grupos de complementos), Lote (FEFO ou o lote com validade e saldo),
      Qtd, Preço (o do cadastro como dica; editável só no produto que pede preço ou com `vendas.alterar_preco`), Desconto
      (R$ com vírgula ou %: `lerDescontoTela`), Total e Saldo (vermelho quando falta, com `vendas.valida_estoque`; vazio,
      e o lote sem o saldo, quando o estoque da loja está fora dos estoques permitidos: a prévia não o manda, decisão
      285 da API). A embalagem (código de barras) não é oferecida: fica a que o rascunho já tinha.
    - **Limite de desconto:** os totais ao vivo passam pelo `vendaCabeNoLimite` do shared com o `limiteDescontoPct` das
      opções (a mesma conta da gravação); fora do limite, sem `vendas.desconto_acima_limite`, o aviso amarelo no topo
      diz que o Gravar e o Finalizar vão recusar. O mesmo produto em duas linhas com `vendas.permite_produtos_iguais` =
      Não é marcado na linha pela própria prévia (o `erro.item`); o campo `permiteProdutosIguais` fica nas opções só
      para quem lê as chaves.
    - **Totais ao vivo** (escolha técnica): a tela manda o corpo do rascunho à **prévia** do servidor
      (`POST /vendas/previa`, com 400 ms de espera depois da última mudança e o resultado anterior mantido na tela),
      que devolve o preço e o bruto de cada linha pela mesma regra da gravação e o cadastro dos produtos; os **totais**
      saem do `calcularVenda` do shared (F3-B54) sobre essas linhas (`totaisAoVivo`), então o desconto, o acréscimo, o
      desconto do cliente e o frete mudam o total na hora, sem rede. A prévia só vale para os itens que ela recebeu (a
      tela compara as chaves das linhas). A gravação e o Finalizar recalculam tudo no servidor (decisões 283 e 284 da
      API).
    - **Financeiro:** o aviso do limite de crédito (os `avisos` da prévia, D246: só avisa), desconto e acréscimo no total,
      o desconto do cliente (Switch, quando o cliente tem um), os totais e a grade de pagamentos só com as formas de
      `GET /vendas/opcoes-erp` (as que a venda do ERP aceita na loja, sem precisar de `formas_pagamento.ver`). A forma
      a prazo com `vendas.gera_datas_parcelamento` gera os **vencimentos mensais** pela regra do shared
      (`parcelasMensaisVenda`, a mesma do servidor: a primeira um mês depois, a sobra dos centavos na primeira), refeitos
      quando o valor ou as parcelas mudam até a pessoa editar uma data ou um valor; "Gerar vencimentos mensais" refaz.
      **Preço parcelado** (ERP 15.4.2): quando a prévia volta com uma linha de origem `parcelado` e há pagamento em mais
      de uma parcela, o modal "Preço parcelado" mostra o novo total; "Confirmar o novo total" fica com ele e "Voltar a 1
      parcela" (ou fechar o modal) desfaz as parcelas. O rascunho que já abre com o preço parcelado vale como
      confirmado, e sem pagamento parcelado a confirmação zera (a próxima entrada no parcelado pergunta de novo).
      "Falta pagar" mostra a diferença para o total.
    - **Botões:** Voltar; Cancelar (o rascunho é excluído com um modal de confirmação; a venda nova só volta à
      listagem); Imprimir; Gravar (o primeiro cria o rascunho e abre `/vendas/:id`; os seguintes mandam a `versao`, e o
      409 avisa e recarrega); Finalizar (modal "Confirmar e finalizar"; na venda nova cria o rascunho antes, e se o
      `/finalizar` recusar, o rascunho criado entra no cache e a tela abre `/vendas/:id` com a recusa no `state` da
      navegação, lida uma vez: a nova tentativa vai para o mesmo id, sem outro `POST /vendas` nem outro número). As recusas do
      servidor (`detalhes.codigo`) aparecem no topo, com a lista do que falta no estoque; o aviso do limite volta como
      notificação. Os modais são `Modal` do Mantine com estado (sem o `ModalsProvider`, para os testes).
    - **Imprimir** (`BotaoImprimirVenda`, no formulário e no detalhe): o template padrão `impressao_venda` (decisão 127);
      na venda do ERP sem documento fiscal, quando a loja usa recibo (`vendas.usa_recibo`, pelo `emUso` do padrão do
      `recibo_venda`) e tem o template, vira um menu com "Venda (A4)" e "Recibo não fiscal" — o que a ajuda da chave
      prometia desde o F3-B55.
    - **Complementos depois de finalizada** (`ComplementosFinalizada`, D247): a aba da venda do ERP no detalhe, editável
      com a mesma regra de quem altera (com a `versao`), menos o **valor do frete**, só leitura (ele entrou no total).
    - **O detalhe** mostra, por item, o lote e a validade, os complementos, a promoção e a origem do preço ("Preço
      digitado", "Atacado"...), além das marcas de peso digitado que já existiam; o frete nos totais, os vencimentos de
      cada pagamento, o Caixa "ERP" (`rotuloCaixaVenda`) e, na aba Documento fiscal, "Fase 3F" com a situação fiscal em
      palavras. O Cancelar venda aparece também na venda do ERP finalizada.
    - **Listagem:** o filtro **Documento fiscal** ("Todos" / "Sem documento"), **Nova venda** (com `vendas.criar`), o
      Caixa "ERP" e o **Exportar** (`GET /vendas/exportacao`). O `Listagem` passou a aceitar a resposta em tarefa
      (`baixarOuTarefa`): a exportação grande vai para a fila e a tela avisa "Exportação em segundo plano" e atualiza o
      ícone Tarefas.
    - **Configurações › Vendas:** `vendas.gera_datas_parcelamento`, `vendas.exige_tipo_frete` e
      `vendas.permite_produtos_iguais` saem do "sem efeito ainda", com a ajuda do efeito real; a constante `VENDA_ERP`
      de `rotulos.ts` saiu.
    Testes: `FormularioVenda.test.tsx` (o desconto digitado; os totais ao vivo pelo shared com desconto do item, do
    total e frete, e a recusa do shared; os vencimentos mensais; nenhuma chave da venda do ERP com "sem efeito ainda";
    a listagem com Nova venda, o Caixa "ERP" e o filtro "Sem documento" na API; o Exportar em tarefa; `/vendas/nova`
    abrindo o formulário pela árvore de rotas e sem permissão sem `vendas.criar` (também com só `vendas.editar`); o
    Finalizar recusado da venda nova abrindo o rascunho criado, com um único `POST /vendas` na segunda tentativa; o
    rascunho reaberto com o Saldo e o total mudando sem nova prévia (conferido depois da folga de 400 ms, e a última
    prévia sem o desconto do total); o aviso do limite de desconto, e sem ele com `vendas.desconto_acima_limite`; o
    modal do preço parcelado, desfeito e depois confirmado; a forma a prazo gerando os vencimentos, editados e mandados
    no Finalizar; a recusa sem estoque; o rascunho de outro usuário só para leitura; a venda finalizada com o lote, a origem do preço,
    o menu Imprimir com o recibo e os complementos gravados sem o frete), `Vendas.test.tsx`, `ParametrosPdv.test.tsx` e
    `Listagem.test.tsx` sem mudança, e o e2e `e2e/fluxo-venda-erp.spec.ts` (Playwright, fora do CI, rodado localmente:
    empresa nova, a loja e a cerveja com saldo pela API; no ERP, Nova venda, o item com o total ao vivo, Gravar,
    Dinheiro no Financeiro, Finalizar, os complementos depois de finalizada, o saldo baixado e o Caixa "ERP" na
    listagem).

129. **A devolução feita no ERP** (Fase 3, F3-B59; ERP 15.4.3; D230, D244, D245; F3-Q45 (A), D115; README da API ›
    decisão 286).
    - **"Devolver itens"** no cabeçalho do detalhe da venda (`DetalheVenda`) finalizada que não é baixa interna nem está
      toda devolvida, com `vendas.cancelar` e `vendas.ver` (D244); vale para a venda do caixa, a do ERP e a de
      integração. Abre o `ModalDevolverVenda` (`paginas/vendas/DevolverVenda.tsx`), que lê a prévia
      (`GET /vendas/:id/devolucoes/previa`) a cada abertura: com bloqueio, só a mensagem (a sessão aberta diz "faça a
      troca no caixa"); senão, a tabela com o vendido, o já devolvido, a quantidade a devolver (com vírgula, até o
      devolvível, e o "Tudo", que preenche sem o ponto de milhar: "1200", nunca o "1.200" ambíguo que o próprio campo
      recusa, decisão 109), o destino (Estoque ou Avaria) e o valor da linha pela regra do restante do shared
      (`valorDevolvidoDoItem`, a mesma da API e do caixa), o total, o motivo (15 a 255) e a resolução. O combo pela
      metade, com `pdv.troca_kit_parcial` desligada, mostra o aviso e trava o botão (`gruposDeKitIncompletos`, a regra
      da API); a linha "só o valor" (Produzido, serviço) diz que não há estoque a devolver.
    - **A resolução:** "Vale-troca" só quando a prévia o oferece (a v3 anunciada, D230), com o aviso do valor, da
      validade e do nome; o cliente do vale (`SeletorPessoa`) quando a venda não tem cliente e o total passa de
      `pdv.vale_exige_cliente_acima`. "Dinheiro" diz que até o financeiro (Fase 4) só fica registrado (F3-Q45 (A)).
      Os avisos do caixa de origem que pedem confirmação mostram o "Estou ciente".
    - **O id da devolução** nasce ao abrir o modal (`novoUuid`) e só muda com a recusa da API (4xx: nada foi gravado)
      ou ao fechar. Sem resposta (`ErroRequisicao` com status 0, a rede caída) ou com 5xx (o 502/504 do proxy, a
      leitura do detalhe depois do commit) o id fica: a devolução pode estar gravada, e o mesmo pedido de novo devolve a
      gravada (decisão 286 da API) em vez de devolver e emitir o vale outra vez. O 409 (e o 422 sem campo) relê a prévia
      e o detalhe atrás do modal. A repetição que volta com `jaExistia` e vale-troca não traz os 4 dígitos: o modal
      fica aberto com o aviso de que a devolução já tinha sido gravada e de que, se o vale não foi impresso, a saída é
      cancelar a devolução no bloco Trocas e refazê-la; com dinheiro, a notificação diz "já estava gravada".
    - **O vale emitido** aparece no próprio modal com o `ValeEmitido` do cancelamento (agora exportado, com o texto do
      que fazer se a impressão falhar por parâmetro): os 4 dígitos uma única vez e o Imprimir, que sai com o título
      **VALE-TROCA** (o `imprimirVale` escolhe o título pelo `tipo` do vale; o do cancelamento continua VALE-COMPRA). O
      vale e os dígitos ficam só no estado do modal; o cache da venda recebe o detalhe sem eles. Com o vale na tela, o
      modal **não fecha por Esc, clique fora nem X** (`closeOnEscape`/`closeOnClickOutside`/`withCloseButton`
      desligados), só pelo "Fechar". A impressão fica no botão "Imprimir vale" e não abre sozinha na hora (o plano pedia
      "a impressão aberta na hora"): o `window.open` depois do `await` da gravação sai do gesto do usuário e o navegador
      o bloqueia como pop-up; o clique no botão é o gesto que o libera.
    - **"Cancelar devolução"** no `CartaoTroca` (o bloco Trocas do detalhe e a página da troca) da devolução do ERP ainda
      registrada, com `vendas.cancelar` e `vendas.ver`; a troca do caixa não tem o botão. O `ModalCancelarDevolucao`
      pede o motivo (15 a 255), explica que a mercadoria sai de novo e o vale é cancelado se ainda não foi usado, e as
      recusas da API (vale usado ou reservado, venda cancelada depois) aparecem nele. Na resposta, o detalhe da venda
      entra no cache e a troca é relida.
    Testes: `Vendas.test.tsx` (sem `vendas.cancelar` sem o botão; a sessão aberta com o bloqueio; a quantidade acima do
    devolvível, o total, o vale-troca com os 4 dígitos uma vez, o Esc que não fecha e o corpo do POST; o combo pela
    metade travando sozinho e o "Estou ciente"; o "Tudo" de 1.200 gravando 1200; o cliente do vale acima do limite; a
    409 trocando o id, a rede caída e o 504 mantendo-o e a repetição `jaExistia` com o aviso do vale sem os dígitos), `Trocas.test.tsx` (a troca do caixa e a devolução sem `vendas.cancelar` sem o botão; o
    cancelamento com o motivo e o POST na rota da venda) e `ImprimirVale.test.tsx` (o título VALE-TROCA e VALE-COMPRA).

130. **A devolução com a prazo e o lote vencido na venda do ERP** (Fase 3, revisão de segurança do PR-28, D63; README
    da API › decisões 287 e 288; D287 (A), respondida pelo dono).
    - **`DevolverVenda.tsx`**: com o `valorAPrazo` da prévia acima de zero, o modal avisa que o valor devolvido abate
      primeiro o a prazo ainda não pago e mostra "Abate do a prazo" e "volta ao cliente" pela `divisaoDaDevolucao` do
      shared (a mesma conta da API). Sem nada a devolver, a escolha da resolução some (o texto diz que só a mercadoria
      entra), o corpo vai com `resolucao: null` e o botão libera sem ela; o vale e o cliente do vale acima do limite
      usam o valor que volta, não o total. A notificação diz o abatido; o aviso da repetição com vale usa o
      `valorADevolver`. Com o abatimento, o total se chama "Valor da mercadoria devolvida" ao lado de "Volta ao cliente",
      e o botão diz o que volta ("Devolver R$ X", ou "Devolver os itens" quando nada volta), para ninguém entregar ao
      cliente o valor da mercadoria. A 422 da resolução com a prévia velha (outra devolução cancelada no meio) relê a
      prévia e mostra a escolha. O `ModalCancelarDevolucao` diz que o abatido volta ao a prazo da venda e não fala do
      dinheiro quando nada voltou.
    - **`VendasGeral.tsx`** (Tipo Trocas): a Resolução pela `textoResolucaoTroca` do shared ("Abatido do a prazo (nada
      voltou ao cliente)" ou "Dinheiro (R$ X abatidos do a prazo)"), o mesmo texto do Excel.
    - **`CartaoTroca`** (`Trocas.tsx`): a devolução que abateu mostra "Devolvido", o abatido e o que voltou (ou "nada
      voltou ao cliente").
    - **`FormularioVenda.tsx`**: a lista de lotes não oferece o vencido (`LotePrevia.vencido`; o inativo nem vem da
      prévia); o lote já gravado que venceu depois aparece com "vencido: escolha outro" (e o inativo como "Lote gravado
      (inativo): escolha outro"), para o usuário trocar antes de gravar, que a API recusaria.
    Testes: `Vendas.test.tsx` (a venda com R$ 50,00 a prazo: R$ 80,00 abate R$ 50,00 e o vale é de R$ 30,00, com o
    total e o botão pelo que volta; R$ 15,00 sem a resolução, o botão "Devolver os itens" e o POST com `resolucao:
    null`; a prévia velha relida na 422 da resolução), `Trocas.test.tsx` (o abatido no cartão e no modal do
    cancelamento), `VendasGeral.test.tsx` (a Resolução da devolução só abatida) e `FormularioVenda.test.tsx` (o vencido
    fora da lista e o gravado vencido marcado).

131. **Vendas › Orçamentos** (Fase 3, F3-B61; ERP 15.1; D116, D252, D256; README da API › decisão 290).
    `paginas/vendas/Orcamentos.tsx`, nas rotas `/vendas/orcamentos`, `/novo` e `/:id/:aba?` (o `cadastro` do
    `rotas.tsx`); o item do menu ficou `pronto` e a entidade `orcamentos` entrou no `FORMULARIOS_AUDITORIA` (o "Abrir
    registro" da Auditoria, com `orcamentos.ver`).
    - **Listagem:** Nome, Código, Data inicial e final (padrão: os últimos 30 dias), Situação (várias; padrão: Aberto),
      Loja (a de contexto) e Vendedor (a lista do `GET /orcamentos/opcoes`, que o perfil Vendedor lê sem `usuarios.ver`);
      as colunas Cód., Nome, Data, Total bruto, Respondido?, Validade, Situação e Total líquido.
    - **Formulário:** o cabeçalho (a Loja só na criação, o cliente do cadastro que preenche o Nome e, quando vazios, o
      e-mail e o telefone principais dele; o vendedor, que no orçamento novo vem como o usuário logado quando ele é
      vendedor; a data, que no orçamento novo vem como o "hoje" da loja do `GET /orcamentos/opcoes` (o fuso dela, de
      novo ao trocar a loja) enquanto o usuário não a muda; dias de validade com o "válido até", o padrão
      `DIAS_VALIDADE_ORCAMENTO_PADRAO` do shared; Ativo; o vendedor gravado que ficou inativo aparece "(inativo)" no
      campo, que a API aceita só como está) e a `GradeItens` (Produto com a variação, Qtd, Preço,
      Desconto em R$ ou %, Total, Observação). Como na venda (decisão 128), o servidor precifica pela prévia (`POST
      /orcamentos/previa`, 400 ms de folga, sem os descontos) e os totais andam ao vivo pelo `calcularOrcamento` do
      shared (`totaisOrcamentoAoVivo`): a mesma conta da gravação. A prévia da edição leva o `orcamentoId` e os ids dos
      itens, e o item que não mudou de produto, variação nem quantidade mantém o preço gravado (o campo Preço fica vazio,
      com o preço no placeholder); o Preço só se digita no genérico, no "Solicita preço" ou com `vendas.alterar_preco`;
      o combo não tem desconto do item. O aviso do limite de desconto é o `orcamentoCabeNoLimite` do shared, a regra da
      API: na revisão, o que não passa do % efetivo nem do R$ gravados não avisa (abrir o orçamento em que o gerente deu
      10% não avisa); subir o desconto, reduzir a quantidade ou tirar um item com o mesmo R$, acrescentar um item ou
      aumentar a quantidade com o mesmo % (README da API › decisão 294), ou o "Alterar preço" além do limite, avisam.
      Os itens aparecem pela `sequencia` gravada e são numerados na exibição.
    - **Ações:** Gravar (o `PUT` com a `versao`; o `409` de versão recarrega a tela), Novo, Voltar, Imprimir (o template
      `orcamento_logado` em vigor na loja, pelo `valoresDoOrcamento` do shared e a janela de impressão da decisão 127),
      **Copiar texto** (o `textoOrcamento` do shared na área de transferência, para colar no WhatsApp à mão; sem envio
      nem link, D116), Duplicar, Marcar resposta (aprovado, recusado ou de volta a sem resposta, com a observação),
      Cancelar orçamento, Excluir (`orcamentos.excluir`; não aparece no convertido) e a aba Histórico.
    - **Reserva do caixa:** com a reserva vigente, o aviso com o caixa e até quando, a tela só de leitura (Gravar,
      Cancelar e Excluir desabilitados) e "Liberar reserva" (o `ModalMotivo` do vale, 15 a 255 caracteres) só para quem
      tem `vendas.cancelar`: o Vendedor edita o orçamento, mas não solta a reserva de um caixa em uso. O convertido mostra
      a venda e fica só de leitura.
    Testes: `Orcamentos.test.tsx` (o menu e a Auditoria, os totais ao vivo iguais aos do `calcularOrcamento` e os erros
    do desconto, a listagem com o padrão, o formulário com a prévia da edição, o total ao vivo, o aviso do limite (e o
    de 10% do gerente que não avisa ao abrir, mas avisa ao subir o desconto ou ao baixar a quantidade com o mesmo R$; o
    vendedor inativo marcado), o `PUT` com os ids e o Copiar texto pela ordem gravada, a reserva sem e com
    `vendas.cancelar`, o convertido e o `/novo` com o "hoje" da loja);
    `Login.test.tsx` passou a usar Contas a pagar (Fase 4) como a tela "Em construção".

132. **Converter orçamento em venda no ERP** (Fase 3, F3-B62; ERP 15.1 › Converter no ERP; D257, D258; README da API ›
     decisão 291).
    - **No orçamento** (`Orcamentos.tsx`): o botão **Converter em venda** aparece no orçamento aberto (Aberto,
      Aprovado, Recusado ou Expirado) para quem tem `orcamentos.converter`, `vendas.criar` **e** `vendas.ver` (a API pede
      os três, como o `POST /vendas`: a tela abre a venda criada logo depois), desabilitado no inativo e com a reserva vigente de um caixa (com a explicação no `title`). O `ModalConverter`
      pergunta "Manter preços do orçamento" (o padrão no válido) ou "Atualizar para os preços atuais" (o padrão no
      expirado, que só converte com a caixa "converter mesmo assim" marcada) e manda o `POST /orcamentos/:id/converter`
      com a `versao`; feito, abre o rascunho da venda criado (`/vendas/:id`). As recusas (versão, reserva) seguem o
      caminho das outras ações da tela.
    - **Na venda** (`FormularioVenda.tsx`): a venda que veio de um orçamento mostra o aviso "Venda do orçamento N" (o
      código abre o orçamento com `orcamentos.ver`), com o modo de preço, que os descontos do orçamento não contam no
      limite do usuário e acompanham a quantidade, e que excluir o rascunho devolve o orçamento. A linha guarda o item do
      orçamento de que veio (`doOrcamento`) e o manda de volta (`itemOrcamentoId`) enquanto o produto e a variação forem
      os do orçamento; trocados, a linha vira item novo. O campo Desconto da linha mostra só o desconto do usuário (o
      gravado menos o da promoção e o do orçamento). A prévia leva o `vendaId` do rascunho e devolve as parcelas do
      orçamento (a do total e a de cada item, já na proporção da quantidade), que o `totaisAoVivo` passa ao
      `calcularVenda` como parcelas fora do limite: a tela soma e avisa do limite igual ao servidor.
    Testes: `Orcamentos.test.tsx` (sem `vendas.criar` ou sem `vendas.ver` não há o botão; inativo e reservado por um
    caixa desabilitados, com o `title`; Manter por padrão e Atualizar escolhido, com a versão, e a tela abrindo
    `/vendas/:id`; o expirado com Atualizar por padrão e o botão preso à confirmação) e `FormularioVenda.test.tsx` (o
    aviso com o link do orçamento, o total com as parcelas do orçamento, o campo com só o desconto do usuário, a prévia
    com o `vendaId` e o `itemOrcamentoId`, sem o aviso do limite, e o vínculo solto ao trocar o produto da linha).

133. **O ERP com a release R5 do caixa (PDV 0.16.0)** (Fase 3, F3-B65; README da API › decisão 293, do PDV › decisão
    141; sem código novo no ERP, sem rota nova). A API passa a anunciar os dois `orcamento.*`, e o que o ERP já tinha
    pronto para o caixa acende sozinho com a 0.16.0 e "Orçamento PDV" ligado:
    - **Vendas › Orçamentos:** o orçamento importado no caixa mostra "Reservado pelo caixa NN até …" (só leitura;
      "Liberar reserva" com `vendas.cancelar` e o motivo, decisão 131) e, depois do pagamento, fica "Convertido", com a
      venda (o `orcamento.convertido`); a venda mostra o orçamento no detalhe.
    - **Configurações:** as duas chaves (`pdv.orcamento_pdv` e `vendas.solicita_id_orcamento`) continuam com o aviso
      "N caixas desatualizados" da 0.16.0, sem trava; a mínima continua a da R4.
    - A ordem do que ligar, com a tela de cada recurso, está em `docs/implantacao/checklist-ligar-fase3.md` › R5; o
      roteiro do dono, em `docs/implantacao/roteiro-release-r5.md`.
    Testes: os do ERP não mudam (`Orcamentos.test.tsx` já cobre a reserva e o convertido; a tela lê o que a API manda).

134. **Os avisos do orçamento no caixa nas Configurações** (Fase 3, F3-B74; PDV 24.1, 28.1; README da API › decisão 299,
    do PDV › decisão 145). A ajuda estática das duas chaves continua; vêm dois avisos dinâmicos:
    - **A tecla do F9 ocupada:** gravar "Orçamento PDV" (na empresa ou no "Personalizar" da loja) com a tecla do
      Pedidos/orçamentos em uso por outra ação habilitada da empresa: a resposta do `PUT` traz `atalhoOcupado` na chave
      e o ERP abre o aviso "O atalho do orçamento não foi ligado" com a tecla e o nome da ação que a ocupa
      (`ROTULOS_ACOES_ATALHO`), os botões Fechar e "Abrir a tabela de atalhos" (a aba PDV com a âncora
      `#tabela-atalhos`, `ROTA_TABELA_ATALHOS`; a tela rola até a tabela também quando já está na aba). A chave foi
      gravada do mesmo jeito.
    - **A pergunta que não aparece:** com "Solicita o número do orçamento" (`vendas.solicita_id_orcamento`, aba Vendas)
      ligada e "Orçamento PDV" desligada na chave em vigor (a da empresa ou, na loja, a personalizada ou a herdada), o
      campo mostra em laranja que a pergunta não aparece nos caixas (`data-aviso="pergunta-sem-orcamento"`). Com as
      duas no mesmo formulário, o aviso segue a tela ao vivo; senão, a outra chave vem da API (`GET` do grupo `pdv`, na
      loja com o `lojaId`).
    Testes: `Configuracoes.test.tsx` (o aviso da tecla ocupada com o nome da ação e o botão que leva à tabela, conferida
    pela rota e pela âncora `#tabela-atalhos`, sem o aviso quando ligou; a tabela aberta pela âncora que rola até ela
    quando a lista carrega, e sem a âncora não rola; a pergunta sem o orçamento na empresa e na loja que herda, e sem o
    aviso com as duas ligadas).

### Fase 3 – PR-30 escala, ressincronização e fechamento

135. **As pendências no detalhe do terminal: o evento mais antigo e o ritmo** (Fase 3, F3-B66; ERP 12.4; SYNC 19.3;
    D266; README da API › decisão 301). No bloco Sincronização, embaixo de "Eventos pendentes", vem o **ritmo entre as
    leituras da própria tela** (a consulta já se refaz a cada 30 s): "Caindo ~120 por minuto, faltam ~4 min." ou "Sem
    baixar há 5 min."; na primeira leitura, "O ritmo aparece na próxima leitura"; com o último heartbeat além do limite
    de online (2 min, `LIMIARES_CONEXAO.onlineMs`: o caixa offline não manda leitura nova), "Sem heartbeat novo há
    30 min: o ritmo aparece quando o caixa voltar a se comunicar." no lugar do último ritmo, que ficaria na tela sem
    prazo ("faltam ~4 min" meia hora depois) ou prometeria uma próxima leitura que não vem; sem pendência, nada. E a linha
    **"Pendente mais antigo"** (`eventoMaisAntigoEm`, o `terminais.evento_mais_antigo_em` que o heartbeat já gravava),
    com a data e o "há quanto", só quando há pendência.
    - **Sem tabela nem histórico** (D266): as leituras ficam só na memória da tela (`useLeiturasPendencias`, uma por
      heartbeat: a tela relê a cada 30 s e o heartbeat pode não ter vindo; as dos últimos 30 min,
      `JANELA_LEITURAS_PENDENCIAS_MS`, mais a âncora do "sem baixar há", abaixo), e trocar de terminal ou sair da tela
      recomeça. O gráfico histórico ficou fora (pediria tabela e retenção próprias).
    - **A hora da tela** (`useAgora`, de novo a cada 30 s): o ritmo e o "há quanto" do mais antigo dependem dela, e uma
      releitura que volta igual não renderiza de novo (o React Query reaproveita o objeto), o que congelaria o texto
      justamente no caixa que parou de mandar.
    - **A conta** fica no `@genesis/shared` (`ritmoPendencias`, `juntarLeituraPendencias`): a última leitura contra a
      mais antiga dos últimos 5 min (`JANELA_RITMO_PENDENCIAS_MS`; um heartbeat sem baixa no meio de dois lotes não
      zera a conta), ou contra a anterior quando o heartbeat demorou mais que isso; o "faltam" arredonda para cima.
      Parado (inclusive subindo: o caixa vende mais rápido do que manda) conta desde o heartbeat em que baixou pela
      última vez, ou desde a primeira leitura da tela: essa leitura (a âncora) fica guardada mesmo depois do corte de
      30 min, então a fila parada há 2 h mostra 2 h, não os 30 min do corte. O texto (`textoRitmoPendencias`, em `rotulos.tsx`) usa o
      `duracaoLegivel` ("2 h 10 min") e o número em pt-BR (uma casa abaixo de 10 por minuto).
    - Caixa antigo que não manda o `evento_mais_antigo_em` (é opcional no heartbeat): a linha não aparece, e o ritmo
      funciona igual (só precisa do número de pendentes e da hora do heartbeat).
    Testes: `terminais.spec.ts` do shared (o ritmo caindo, parado, zerado, sem heartbeat e na primeira leitura, a
    janela de 5 min, o heartbeat demorado, o `juntarLeituraPendencias` e a fila parada por 2 h com a tela aberta, com e
    sem baixa antes); `Terminais.test.tsx` (o texto de cada caso, a linha do mais antigo com o "há 3 h", o aviso da
    primeira leitura, o caixa offline sem a promessa da próxima leitura, as leituras juntadas entre duas releituras até
    o "Caindo ~120 por minuto, faltam ~4 min." e o recomeço ao trocar de terminal, e nada disso sem pendência);
    `terminais.test.ts` da integração da API (o `eventoMaisAntigoEm` do heartbeat no detalhe, e nulo quando ele não
    manda).

136. **O menu Ressincronizar do terminal mostra também o fluxo Operação** (Fase 3, F3-B67; ERP 12.4; SYNC 6.11, 17.6;
    D263; README da API › decisão 302). O fluxo `operacao` ganhou tabelas no F3-B7 (orçamentos, itens do orçamento e o
    status das vendas no PDV), e o menu, que o escondia, passa a listar `FLUXOS` inteiro: "Todos os fluxos" e os sete
    fluxos, "Operação" por último; a escolha manda o `{ fluxo }` à rota que já existia, sem mudança no contrato. O
    histórico do terminal descreve o comando publicado por uma migração da nuvem como "Fluxo catalogo (migração
    <tag>)" (texto da API). Teste: `Terminais.test.tsx` (a lista do menu e o `{ fluxo: 'operacao' }` no corpo).

137. **A pré-visualização do orçamento mostra também o papel da térmica do caixa** (Fase 3, F3-B76; ERP 9.6; PDV 24.2;
    F3-Q51 = D294, padrão (A); README da API › decisão 303, do PDV › decisão 148). No modal da pré-visualização do
    template (Configurações › aba Orçamentos), quando a resposta traz o `termico` (só o `orcamento_logado`), abaixo do
    quadro do A4 aparece "Na impressora térmica do caixa (48 colunas)", com a explicação curta e o texto num bloco
    monoespaçado (`Code block`, texto puro: o React escapa, nada do template vira marcação). A ajuda da aba diz que o de
    "impressão e envio" também sai no orçamento salvo no caixa, e que o padrão de fábrica, sem edição, sai no layout
    próprio do caixa. Teste: `TemplatesDocumentos.test.tsx` (o texto térmico no modal, sem virar HTML).

### Fase 4 – PR-32 plano de contas e contas correntes

138. **O plano de contas em árvore e o componente de árvore das telas** (Fase 4, F4-B4; ERP 14.8; README da API ›
     decisão 311). Financeiro › Plano de contas (`paginas/financeiro/PlanoContas.tsx`, rota `/financeiro/plano-contas`
     e `/:id`, que o link "Registro" da Auditoria abre no painel da conta, com o `ExigeIdValido` da decisão 85 (o `:id?`
     opcional entra no `IdDaRota.test.tsx`); `pronto: true` no menu; `planos_contas` em
     `FORMULARIOS_AUDITORIA`).
     - **O componente de árvore** (`componentes/arvore/`): o `Arvore.tsx` desenha a árvore montada (recuo por nível,
       expandir/recolher, a linha clicável, o menu de ações de cada nó por `acoes`, o conteúdo da linha por `conteudo`) e
       o arrastar e soltar (soltar sobre um nó o põe dentro dele; a faixa entre dois reordena), e só avisa a soltura; o
       `soltura.ts` planeja o que gravar (`planejarSolturaArvore`: o `mover` e o `reordenar`, o ciclo, o limite de níveis
       e o nome repetido) com as `RegrasArvore` de cada tela, que podem trazer a recusa própria. As **Categorias passam a
       usá-lo sem mudar o comportamento** (decisão 78): o `paginas/categorias/soltura.ts` vira o adaptador com a mesma
       assinatura (`planejarSoltura`, `irmasNaOrdem`, o plano com `categoriaPaiId`), e os `data-testid`, os rótulos e as
       mensagens são os mesmos (os testes das Categorias passam como estavam).
     - **A tela:** as três raízes fixas com o código de cada conta (a sintética em negrito, a inativa riscada, os selos
       "Sistema" e "N lojas"); a busca pelo nome ou pelo começo do código; o **seletor de loja** ("Todas as lojas" ou uma)
       que mostra só as contas que valem nela (as sem restrição valem em todas) com os ancestrais. Com a busca ou a loja
       preenchidas não se arrasta (a árvore filtrada esconde irmãs).
     - **O menu de contexto (⋮):** Adicionar subconta (só na sintética e abaixo de 5 níveis), Editar, Inativar/Reativar
       (não nas raízes nem na conta de sistema ativa), Subir/Descer (o arrastar pelo teclado) e Excluir, que fica
       desligado com o motivo (`title`) quando a API recusaria: raiz, conta de sistema, com subcontas, com lançamento ou
       usada numa forma de pagamento ou em outro cadastro (a API confere tudo de novo).
     - **O painel lateral:** "Nova conta" mostra o pai e deixa o código vazio ("Gerado pela posição"; a API dá o
       próximo livre), com a dica do prefixo; Editar mostra o código, o nome, a natureza (Sintética/Analítica, travada
       na raiz, na conta de sistema, na sintética com subcontas e na analítica com lançamento ou em uso), Ativa e as
       lojas (vazio = todas; a loja fora do acesso do usuário aparece como "Loja sem acesso" e deixa o painel só
       leitura, como nas formas de pagamento, decisão 40). A conta com lançamento avisa que o código fica como está (também
       se ela for movida), que não se exclui e que não vira sintética, e trava o campo do código. A raiz avisa que só o
       nome muda. O painel remonta a cada versão nova da conta (a árvore recarregada é a fonte).
     - **Arrastar e soltar:** as recusas que a tela já sabe (a raiz não se move, outra raiz, o pai analítico, o ciclo,
       os 5 níveis, o nome repetido) aparecem sem chamar a API. A raiz se arrasta como qualquer linha (o componente não
       tem `podeArrastar` por nó), e solta antes ou depois de outra raiz o pai não muda, então o `recusar` das regras
       não roda: a tela recusa a raiz arrastada antes de planejar (senão mandava o `reordenar` com `paiId` nulo e
       mostrava o 422 da validação). Ao mudar de pai, a tela **pede a confirmação** dizendo
       que o código da conta e o das subcontas sem lançamento é refeito pela posição nova e que as com lançamento ficam
       com o que têm; depois grava o `mover` e o `reordenar` como nas Categorias (o 409 do segundo passo recarrega).
     - Testes: `PlanoContas.test.tsx` ("Despesas › Fixas › Contador" pelo menu, o código vazio e a loja no corpo do
       POST; o filtro por loja que esconde a conta restrita a outra e desliga o arrastar; o Excluir desligado na conta
       de sistema e na usada numa forma, e o DELETE da livre; o aviso e o código travado da conta com lançamento, aberto
       pelo `:id` da rota; a soltura em outra raiz recusada sem a API e a confirmação antes do mover com o corpo; a
       raiz solta antes de outra raiz recusada sem a API; sem `plano_contas.editar`, sem menu e sem arrastar), e os de
       Categorias (`Categorias.test.tsx`, `soltura.test.ts`)
       sem mudança.

139. **As contas correntes: listagem, cadastro, extrato, lançamento manual e transferência** (Fase 4, F4-B5; ERP 14.7;
     README da API › decisão 312). Financeiro › Contas correntes (`paginas/financeiro/ContasCorrentes.tsx`, rotas
     `/financeiro/contas-correntes`, `/novo` e `/:id/:aba?`; `pronto: true` no menu; `contas_correntes` em
     `FORMULARIOS_AUDITORIA`, o movimento não tem tela própria e aparece no extrato).
     - **A listagem:** Descrição, Banco (código e nome curto), Saldo atual (o negativo em vermelho), Tipo, Loja (a conta
       sem loja aparece como "Todas (sem loja)") e Ativa; os filtros Descrição, Tipo, Loja (uma seleção comum, não o
       filtro `loja` do cabeçalho, que esconderia as contas sem loja), Situação (Ativas de padrão) e o de treino dos
       Padrões. A API já não manda a conta de outra loja nem a sem loja para quem não vê todas.
     - **A aba Dados:** Descrição, Tipo, Loja (vazio = "Todas (sem loja)", só para quem vê todas as lojas; os outros
       começam na primeira loja deles e não limpam o campo), e, fora do caixa, o Banco (a tabela completa, com busca
       pelo código ou pelo nome), agência, conta, os dígitos, carteira, convênio e chave Pix; o caixa não mostra nem manda
       o banco (o escolhido antes de trocar o tipo não vai). Saldo inicial (aceita negativo, digitado com vírgula),
       Data do saldo (os movimentos antes dela não contam) e o Saldo atual. A conta de sistema avisa e trava o tipo, a
       loja e a situação; a conta com movimento diz que não se exclui, e o Excluir só aparece na sem movimento e fora do
       sistema.
     - **A inativação com saldo:** a API recusa com `CONFIRMAR_INATIVACAO`; a tela abre "Inativar conta com saldo" com
       a mensagem dela (o valor) e, confirmado, reenvia o mesmo corpo com `confirmarInativacao: true`, como o
       confirmar-e-reenviar das Formas de pagamento e dos Grupos de preço. Esse 422 não aparece como erro do formulário.
     - **A aba Extrato** (de consulta, na rota `/:id/extrato`, para o link da transferência abrir o extrato da outra
       conta): o período De/Até (o mês corrente até hoje de padrão; o início depois do fim avisa e não consulta), o
       "Saldo anterior (antes de <início>)" (sem os movimentos do próprio dia do início, que aparecem nas linhas), o
       saldo inicial e a data dele, a tabela com as colunas da ERP 14.7: Data, Descrição (e quem lançou),
       Documento/origem (a transferência com o link para o extrato da outra conta; a outra conta que o usuário não vê
       aparece como "outra conta corrente", sem link; a sangria e o reforço com o link para o fechamento de caixa),
       Plano de contas, Entrada e Saída (o valor sem sinal na coluna da natureza, a saída em vermelho) e Saldo; a linha
       anterior à data do saldo fica apagada, com o selo "Antes da data do saldo" e sem saldo. Os totais de entradas,
       saídas (sem sinal: o mês sem saída mostra "R$ 0,00", não "-0,00") e o saldo final embaixo. O link da baixa e do
       estorno para a conta a pagar ou a receber (a API já manda `contaFinanceiraId` e `contaFinanceiraTipo`) entra com
       as telas delas, no F4-B9/B10; até lá nenhuma rota grava baixa, então essa linha ainda não aparece.
     - **Lançamento manual** e **Transferência** (botões do extrato, só com `contas_correntes.lancar` e a conta ativa):
       o modal do lançamento escolhe Débito (sai) ou Crédito (entra), e o Plano de contas mostra só os analíticos ativos
       desse tipo (despesa no débito, receita no crédito, passivo nos dois; trocar a natureza limpa o plano) e que valem
       na loja da conta (ERP 14.8, `planoValeNaLoja` com os `lojaIds` das opções: a conta de uma loja oferece os sem
       restrição e os dessa loja, a sem loja só os sem restrição; a API confere de novo com 422); o da
       transferência escolhe o destino entre as outras contas ativas que o usuário vê. Valor com vírgula, data até hoje,
       descrição; os erros da API voltam no campo. Gravado, a listagem, o detalhe (o saldo), o extrato e as opções são
       relidos.
     - **Formas de pagamento:** a forma de tipo Dinheiro não mostra mais "Conta corrente de destino" e explica que o
       dinheiro vai sempre à conta "Caixa – loja" da loja da venda (F4-Q3 = D296; a API grava a coluna nula).
     - Testes: `ContasCorrentes.test.tsx` (a listagem com as colunas e a sem loja; o cadastro do "Banco X – conta
       movimento" com o banco da lista e o saldo com vírgula; o caixa sem banco; a inativação com saldo que pergunta e
       reenvia; a conta de sistema travada e sem Excluir; a com movimento sem Excluir; a sem movimento com Excluir, e sem
       ele quando falta `contas_correntes.excluir`; o extrato com o "antes de" do saldo anterior, as colunas na ordem da
       ERP 14.7 com Entrada e Saída sem sinal, a linha anterior à data do saldo marcada, o link da transferência, a outra
       conta sem acesso sem link e os totais; o mês sem saída com "Saídas: R$ 0,00"; o lançamento com os planos pela
       natureza e pela loja da conta (a sem loja sem os restritos; a de uma loja com os dela e sem os da outra); a
       transferência sem a própria conta no destino; sem `contas_correntes.lancar`, sem os botões) e o caso
       do dinheiro em `FormasPagamento.test.tsx`.
140. **Configurações › Financeiro e o campo "conta corrente"** (Fase 4, F4-B6; ERP 9.7 e 10.3.9; README da API ›
     decisão 313). A aba **Financeiro** (`/cadastros/configuracoes/financeiro`) com a `ABA_FINANCEIRO` de `rotulos.ts`
     nos blocos Integração das vendas (a consolidação das vendas quitadas e a quebra automática), Caixa (a conta de
     destino da sangria), Contas a receber (juros ao mês e multa), Crédito do cliente (limite padrão e dias de atraso
     para bloquear) e Boleto (o "Gera boleto automaticamente" desabilitado com "Fase 7"), e os templates
     `recibo_receber`, `recibo_pagar` e `email_cliente` pelo `TemplatesDocumentos` (o e-mail fica guardado, sem envio
     nesta fase). O que nada lê ainda leva o selo "sem efeito ainda" (decisão 91) com o bloco que o liga. A nota do pé
     da página tira o "Financeiro" das abas que faltam.
     - **O tipo de campo `contaCorrente`** (`CamposConfiguracoes.tsx`): um `Select` com busca e "Nenhuma" (limpar grava
       nulo: na empresa, sem conta; em Lojas › Parâmetros, nulo é "Herdar" e a loja volta à conta da empresa, e a ajuda
       do campo diz isso) que lê `GET /configuracoes/contas-correntes` com a loja (Lojas › Parâmetros: as da loja e as sem loja) ou
       sem ela (a aba da empresa: só as sem loja), quando algum campo visível é desse tipo. Oferece só as ativas; a
       inativa aparece, marcada "(inativa)", só se for a gravada, e o valor que a lista não traz (a conta sem loja para
       quem não vê todas as lojas) aparece como "Conta fora do seu acesso", nunca como o id (`opcoesContaCorrente`). O
       erro da API (outra loja, inativa) volta no campo.
     - **Lojas › Parâmetros:** a `financeiro.conta_destino_sangria` sai de `PARAMETROS_LOJA_OUTRAS_FASES` (deixa o
       "Fase 4") e entra pela `ABA_FINANCEIRO` (que só tem ela com Loja = S).
     - **A multa** tem `maximo: 2` (`RotuloConfiguracao.maximo`, o teto do `NumberInput` de percentual); a API confere
       de novo.
     - **As chaves congeladas** (`congelaComIntegracao`): com a `financeiro.integracao_ligada` verdadeira (vem no grupo
       `financeiro` da leitura), a consolidação e a quebra automática ficam desabilitadas com a explicação "Fixa desde que
       a integração automática do financeiro foi ligada…"; a API recusa com 422 de todo jeito. A integração ligada não é
       um campo da aba: liga pelo botão próprio (F4-B19).
     - Testes: `Financeiro.test.tsx` (a aba com todas as `financeiro.*` do catálogo menos a integração, o boleto pela
       Fase 7 e as duas congeladas; a conta da sangria em Lojas › Parâmetros sem a fase; as opções do seletor com a
       inativa só quando gravada e a fora do acesso; a aba nas Configurações gravando juros e multa de 2 % com o teto de
       2 e os templates dos três tipos; em Lojas › Parâmetros, o "Cofre – Loja 1" pelo seletor com a loja, sem a
       inativa e com a sem loja; o erro da API no campo; as congeladas desabilitadas com o aviso só com a integração
       ligada).
141. **Os modais Baixar e Estornar e a seleção de linhas na Listagem** (Fase 4, F4-B8; ERP 14.2, 14.4; README da API ›
     decisão 315). Os componentes ficam prontos aqui; quem os liga às telas das contas a pagar e a receber (a
     Quitar selecionadas na listagem, o Baixar e o Estornar na parcela do formulário) é o F4-B9.
     - **A seleção na `Listagem`** (`ConfigListagem.selecao`, `SelecaoListagem<T>`): opcional; sem ela, a listagem fica
       como sempre foi (nenhuma coluna nem caixa nova; o teste confere o cabeçalho). Com ela: uma caixa por linha (a
       que `podeSelecionar` recusa fica desabilitada), a de **todas da página** no cabeçalho (indeterminada com
       parte), e acima da tabela, enquanto há marcadas, o contador ("2 linhas selecionadas"), as ações em lote da tela
       (`acoes(selecionadas, limpar)`, as linhas na ordem da tela) e o Limpar seleção. A caixa não abre a linha (o
       clique e o Enter nela não navegam; nos cards da tela estreita também). A seleção vale para a página na tela e
       **zera quando a consulta muda** (filtros, página, tamanho, ordenação), para a ação em lote nunca levar uma
       linha que o usuário não está vendo.
     - **O modal Baixar** (`paginas/financeiro/ModalBaixa.tsx`, `ModalBaixa` com `tipo` e `parcelas`; a linha da
       listagem já serve de `ParcelaParaBaixa`). **Uma parcela:** a data (hoje; a API confere a não futura no fuso da
       loja) pede a sugestão (`GET …/sugestao-baixa?data=`), que preenche os juros, a multa e o Valor pago com o que
       quita; trocar a data refaz esses três (os padrões de conta corrente e forma, só da primeira vez, para não
       desfazer a escolha). O **máximo** do Valor pago é o `maximoValorPago` do shared **em decimal** (saldo + juros +
       multa − desconto; 100,10 + 0,20 aceita 100,30, que no `number` passaria do máximo), e o que passa dele, ou os juros
       e a multa acima do valor pago mais o desconto, aparecem no campo na hora e não vão à API; o menor é a **baixa
       parcial**, com o saldo que fica ("fica R$ 54,00 em aberto"). Os juros e a multa apagados contam como zero na tela
       e **vão como zero** no corpo (o ausente faria a API gravar a sugestão, D309: o modal manda o que mostrou, e
       dispensar os juros é apagá-los ou digitar 0). A conta corrente só lista as que valem na loja da
       conta (`contaCorrenteValeNaLoja`: a da loja ou a sem loja), com a sugerida escolhida. No receber, com crédito do
       cliente em aberto (a API só o manda para quem tem também `contas_pagar.baixar`), o **Crédito do cliente**
       troca o Valor pago pelo Valor compensado (até o saldo do crédito e o máximo da parcela), sem conta corrente nem
       forma, e grava pelo `…/compensar`. O corpo leva a `versao` da sugestão; o 409 ou o 422 da API relê a sugestão e
       mostra a mensagem no modal. **Imprimir recibo** marcado imprime depois de gravar (`imprimirReciboBaixa`,
       exportado para o Imprimir recibo da parcela no F4-B9: `GET …/baixas/:id/recibo`, o template padrão em vigor na
       loja com o `valoresDoRecibo` do shared e a janela de impressão da decisão 127; sem template, o aviso aponta
       Configurações › Financeiro). **Várias parcelas:** o lote (`POST …/baixar-lote`) com a data, a conta corrente
       (só as que valem em **todas** as lojas das parcelas; com uma só, já escolhida), a forma e a observação, e o total
       somado em decimal; sem juros, multa nem desconto (o texto diz para baixar a parcela sozinha quem quer cobrar
       juros); a recusa da API (a parcela quitada no meio) aparece com a parcela apontada na mensagem.
     - **O modal Estornar** (`ModalEstorno.tsx`): o motivo obrigatório pelo `estornoBaixaSchema` (3 a 255), o aviso de
       que a compensação se estorna em par (o crédito volta junto) e a recusa da API no modal (a baixa automática,
       `ORIGEM_AUTOMATICA`).
     - **O que a gravação invalida** (`useAposBaixa`): `['listagem', 'contas_<tipo>']`, `['contas_<tipo>']` e
       `['contas_correntes']` (no receber, também os do pagar, pelo crédito); as telas do F4-B9 usam essas chaves.
     - Testes: `Listagem.test.tsx` (sem `selecao`, nada muda; marcar sem abrir, todas da página só as que podem, a ação
       com as marcadas e o limpar, a linha ainda abre fora da caixa; a seleção zera na outra página) e
       `ModalBaixa.test.tsx` (o pronto com 2,00 + 2,00, os 150,00 recusados pelo máximo de 104,00, a conta corrente da
       loja, a quitação com o corpo e o recibo impresso; o máximo em decimal com o desconto; a parcial com o saldo que
       fica, os juros acima do pago e o erro da API; os juros e a multa apagados indo como '0.00'; a troca da data que
       refaz os juros, a multa e o Valor pago pelo `?data=` sem mexer na conta corrente escolhida; a compensação; o lote com a soma em decimal e a conta corrente das
       duas lojas; o estorno com o motivo obrigatório, a compensação e a recusa da baixa automática).

142. **As telas de contas a pagar e a receber** (Fase 4, F4-B9; ERP 14.2, 14.3, 14.5; README da API › decisões 314 a
     316). Os arquivos em `paginas/financeiro/` (um formulário e uma listagem para os dois tipos, pelo `tipo`):
     `ListaContas.tsx`, `FormularioConta.tsx`, `GradeParcelas.tsx` (a grade e o gerador), `ParcelasConta.tsx` (a aba
     Parcelas e baixas), `AnexosConta.tsx`, `ModalRenegociacao.tsx`, `AbrirConta.tsx` (o link da Auditoria) e
     `contas-comum.tsx`; o `componentes/QrCode.tsx`. As rotas pelo `cadastro()` (`/financeiro/contas-pagar` e
     `/financeiro/contas-receber`, com `/novo` e `/:id/:aba?`), e os dois itens do menu com `pronto: true`.
     - **A listagem** (uma linha por parcela): os filtros na URL, como todas as listagens; a **Situação** tem o padrão
       Em aberto + Atrasada + Parcial + Boleto enviado (`SITUACOES_FILTRO_PADRAO`) e o **Vencimento**, o mês de hoje
       (`mesDaData`); o filtro apagado fica na URL vazio e vai à API como `situacoes=todas` e `todosVencimentos=true`
       (`filtrosContasParaApi`), porque a ausência seria o padrão da API. As colunas da ERP 14.2/14.3 (o Favorecido no
       pagar e o Cliente no receber; a parcela como "2/5"; a Situação exibida, com a Atrasada; a Forma e a Venda com
       link no receber; o Copiar do código de barras no pagar), a ordenação pelas colunas da API
       (`colunasOrdenacaoContas`), o rodapé com as somas de **todas** as linhas filtradas (Parcelas, Total, Pago, Saldo,
       que a API soma), a Nova conta (`*.criar`), o Exportar (`*.exportar`, pela tarefa quando é grande) e a seleção
       (só as parcelas em aberto com saldo) com **Quitar/Receber selecionadas** (`*.baixar`, o `ModalBaixa` do F4-B8 em
       lote) e **Renegociar** (`*.criar` e `*.editar`; só habilita com as parcelas de uma só pessoa, e com pessoa:
       a do caixa ou da integração sem pessoa a API recusa, `renegociavel`).
     - **O formulário** (`FormularioEntidade`): o cabeçalho da ERP 14.2 (pessoa de qualquer categoria, descrição,
       documento, loja, plano pelo `planoAceitoNaConta` com a loja escolhida, datas de lançamento e competência, forma
       pelo `formaAceitaNaConta`, observações) e a **grade de parcelas** (`GradeItens`): os valores ficam como o texto
       digitado e todas as contas da tela são em decimal (`dec`; soma, líquido, falta), nunca em `number`. O **Lançar
       múltiplas parcelas** abre o gerador (quantidade, primeiro vencimento, mensal / quinzenal / a cada N dias, total a
       dividir ou valor por parcela, pelo `dividirParcelas` do shared: a sobra do centavo na primeira); o total gerado
       fica como o **total esperado**, e a soma que não fecha aparece em vermelho ("Falta R$ x" / "Sobra R$ x") e a
       gravação espera. A **parcela fixa** (com baixa válida ou fora de Em aberto) não muda nem sai do lugar (a posição
       é o número dela na API); a grade recusa a mudança e avisa, e o gerador na conta gravada mantém as linhas até a
       última fixa como estão (as em aberto antes dela também, com um aviso) e troca só as que vêm depois
       (`juntarGeradas`). O **código de barras/PIX** (só o pagar; o receber não tem, a cobrança é do P6) preenche o
       valor e o vencimento vazios (`preenchimentoPeloCodigo`; a parcela única da conta nova abre com o vencimento
       vazio, para o do boleto entrar nele), mostra o aviso de divergência na hora (`avisoCodigoPagamento`, o mesmo
       texto que a gravação devolve em `avisos`, mostrados como notificação amarela), tem Copiar e, no PIX, o
       **QR code** num modal.
     - **A origem automática** (`edicao.valores = false`: a venda, o recebimento, a nota, o caixa): um aviso explica, e
       pessoa, loja, forma, descrição, documento, datas e os valores das parcelas ficam travados; mudam o plano, as
       observações e o vencimento, o código e a observação das parcelas (as mesmas regras da API, que confere de novo).
       O receber da venda mostra a venda com link (`vendas.ver`).
     - **A duplicidade provável** (409 `DUPLICIDADE_PROVAVEL`): o modal pergunta e "Lançar mesmo assim" grava de novo
       com `confirmarDuplicidade: true`.
     - **A aba Parcelas e baixas** (na rota, `/:id/parcelas`; fica fora do `fieldset` de somente leitura): cada parcela
       com o pago, o saldo e a situação, o **Baixar** (`*.baixar`, a em aberto com saldo, o `ModalBaixa`), o
       **Cancelar parcela** (`*.excluir`, a em aberto sem baixa, nunca a da integração; o motivo
       obrigatório, `POST …/parcelas/:id/cancelar` com a versão da parcela) e, em cada baixa, o **Imprimir recibo**
       (`*.ver`; não no estorno) e o **Estornar baixa** (`*.estornar`; nunca a estornada, o estorno nem a automática
       da integração; o `ModalEstorno`). A renegociada leva para a conta nova, e a conta da renegociação lista as
       parcelas que substituiu.
     - **Renegociar** (no formulário e na seleção da listagem; `*.criar` e `*.editar`): o `ModalRenegociacao` soma os
       saldos com juros e desconto (`totalRenegociacao` do shared), gera as parcelas novas com o mesmo gerador (o total
       fixo) e só grava quando a soma fecha; a conta nova abre em seguida. **Desfazer renegociação** (na conta de
       origem `renegociacao`; confirmação; `POST …/desfazer-renegociacao`) volta à listagem.
     - **Os anexos** (a aba Anexos): escolher o arquivo já o envia (`POST /arquivos` com o destino do tipo e a loja da
       conta; PDF ou imagem até 10 MB, conferido antes pelo `problemaDoArquivo`); a lista vai com a conta no Gravar
       (`anexoIds`), até 20; baixar pede o conteúdo pela API autenticada.
     - **A Auditoria** (`FORMULARIOS_AUDITORIA`): a trilha da conta, das parcelas e das baixas é toda da entidade
       `contas_financeiras` (o registro é a conta), que abre `/financeiro/contas/:id` (`AbrirConta`): o tipo não vem no
       registro, então a tela pergunta à API em cada tipo que o usuário vê (a do outro tipo responde 404) e vai ao
       formulário certo. O destino ganhou `algumaDe` (basta uma das permissões: `contas_pagar.ver` ou
       `contas_receber.ver`). O Histórico do formulário é o mesmo registro.
     - **O QR do PIX** é desenhado pelo `uqr` (0.1.3, MIT, sem dependências; a versão fixa) num SVG (um retângulo por
       trecho preto, `crispEdges`, a borda branca de 4 módulos): nada sai do navegador.
     - **Fora daqui:** a recorrência ("Repetir mensalmente") e as cobranças mensais (chegaram no F4-B10, decisão 143),
       a importação das contas em aberto (F4-B11), o boleto e o envio da cobrança (P6). O Playwright `e2e/fluxo-contas.spec.ts` (lançar 3 parcelas
       → baixar → imprimir o recibo → estornar) roda com os outros e2e do ERP, fora do CI. Testes:
       `ContasFinanceiras.test.tsx`.

143. **As cobranças mensais e o "Repetir mensalmente"** (Fase 4, F4-B10; ERP 14.2, 14.3.1; README da API › decisão
     317). O `paginas/financeiro/ModalCobrancaMensal.tsx`, aberto pelo formulário da conta (`FormularioConta.tsx`):
     - **Na conta nova** (`*.criar`), o botão **Criar cobranças mensais** (receber) ou **Repetir mensalmente** (pagar;
       `ROTULO_COBRANCA_RECORRENTE` do shared) abre o modal com o que já foi digitado: a pessoa (o nome, sem consultar
       de novo), a descrição com ` {{mes}}/{{ano}}` no fim, o valor e o dia do vencimento da primeira parcela, a loja,
       o plano e a forma. O modal tem a descrição (o `{{mes}}` e o `{{ano}}` explicados), o valor, o dia (1 a 31; o 31
       cai no último dia do mês), o **primeiro mês** (padrão: o mês que vem), o **término** (após N meses, padrão 12;
       em data; indeterminado), a loja, o plano (pelo `planoAceitoNaConta`) e a forma (pelo `formaAceitaNaConta`); no
       receber, o **Enviar cobrança automaticamente** aparece desabilitado com "Fase 7" (F4-Q15). Abaixo, quantas
       contas nascem (`mesesDaCobranca` do shared: "Gera 12 conta(s) de uma vez…") ou, na indeterminada, que ela
       mantém 3 meses à frente. O que passa é conferido pelo mesmo zod da API (`cobrancaRecorrenteSchema`, com o
       `validarDigitado`), e os erros voltam nos campos. Gravada, a recorrência substitui a conta digitada (as contas
       nasceram dela): o formulário volta à listagem sem gravar a conta à parte e sem o "Descartar alterações?" (o
       `navigate` vai num efeito depois do render que desliga o aviso de saída: no mesmo passo do `resetDirty`, o
       bloqueio ainda via o formulário sujo, e quem clicasse "Continuar editando" podia gravar a conta de novo e
       duplicar o primeiro mês).
     - **Na conta gerada por uma recorrência** (`cobrancaRecorrenteId`): **Alterar valor da recorrência** (`*.editar`)
       pede o valor novo e o mês a partir do qual vale (padrão: o mês que vem; o campo não oferece mês antes do atual,
       e a API recusa com 422 `COBRANCA_MES_PASSADO`) e **Encerrar recorrência** (`*.editar` e `*.excluir`) pede o mês
       e o motivo; os dois leem a recorrência (`GET …/cobrancas-recorrentes/:id`, que mostra o resumo e até onde já
       gerou) e mandam a versão lida. A notificação diz quantas contas mudaram e quantas ficaram (as pagas, fora de Em
       aberto ou de loja sem acesso, `ignoradas`) e, na indeterminada com o mês depois do que já foi gerado, quantos
       meses antes dele foram lançados com o valor de antes (`geradas`); a recorrência encerrada não oferece nada. A
       conta aberta é lida de novo.
     - Os campos de mês são `type="month"` (o valor `aaaa-mm` que a API recebe). Testes: `ModalCobrancaMensal.test.tsx`
       (o corpo enviado, a descrição da conta com o sufixo — diferente do padrão "Mensalidade" — e cortada em 150, o
       término escolhido e o outro nulo, o dia fora de 1 a 31 sem chamar a API, a Fase 7, o pagar, alterar e encerrar
       com a versão, o mínimo do "A partir de" e a mensagem das `geradas`) e `ContasFinanceiras.test.tsx` (os botões
       pela permissão e, na conta nova, a pessoa, a descrição, o valor e o dia digitados chegando ao modal, e a gravação
       que volta à lista sem o `POST` da conta e sem o "Descartar alterações?").

144. **A importação das contas em aberto** (Fase 4, F4-B11; ERP 8.6.1; README da API › decisão 318). A tela de
     importação que já existe (`paginas/importacao/Importacao.tsx`) ganhou o tipo **Contas em aberto**, com a rota
     própria `/financeiro/importacao-contas` (menu Financeiro › Importação de contas, `tipoInicial="contas"`):
     - **Quem vê**: `contas_receber.criar` ou `contas_pagar.criar` (`podeImportarContas`, em `menu.ts`, usado pelo
       item do menu e pelo `ExigePermissao` da rota; nenhuma permissão nova, F4-Q13). O seletor "O que importar"
       mostra só os tipos que o usuário pode importar (antes mostrava sempre Produtos e Clientes) e some com um só.
     - **A loja** é opcional e só vale para as linhas sem a coluna Loja ("A loja das linhas sem a coluna Loja"); vai
       no envio da prévia e da confirmação. O texto de ajuda de cada tipo saiu para o `AJUDA` (o das contas avisa que
       a conta importada não pode ser excluída pela tela e pede o ensaio numa cópia).
     - **Os totais** (`TotaisContas`): a prévia e o resultado mostram a tabela "Totais das contas" (a receber e a
       pagar: contas, valor, já pago, em aberto; e quantas pessoas), para conferir com o sistema anterior. O resultado
       das contas diz quantas foram criadas, quantas já tinham sido importadas, as linhas com erro e com
       inconsistência, e que o saldo da caderneta chega aos caixas na próxima sincronização; o relatório de
       inconsistências baixa como nos outros tipos. O resto (a tabela por linha, os filtros, a confirmação pela tarefa)
       é o mesmo dos produtos e clientes.
     - Testes: `Importacao.test.tsx` (só com o "Criar" das contas a receber: sem seletor, a loja opcional, os totais na
       prévia, a confirmação com `lojaId: null` e o resultado das contas; e o seletor só com os tipos permitidos).

145. **As abas "Vendas e Financeiro" e "Total" da pessoa e os cards do financeiro do Dashboard** (Fase 4, F4-B12; ERP
     6 e 7.2; README da API › decisão 319). Os avisos "Em construção" das duas abas de `paginas/pessoas/Pessoas.tsx`
     saíram; os blocos novos ficam em `paginas/pessoas/ResumoFinanceiroPessoa.tsx`, só leitura:
     - **Vendas e Financeiro** (`ResumoFinanceiroDaPessoa`, `GET /pessoas/:id/resumo-financeiro`), entre os cadastros
       do caixa e os cascos em comodato, que continuam: o **Crédito** (limite, ou "Limite (padrão da empresa)", em
       aberto, disponível em vermelho se negativo, atrasado e maior atraso, com os avisos do crédito bloqueado no
       cadastro e do atraso acima de `financeiro.dias_bloqueio_atraso`); as **Contas a receber em aberto** e as **Contas
       a pagar em aberto** (o resumo e as 20 de vencimento mais antigo, com o link à conta, a situação em cor e os dias
       de atraso; o bloco do pagar só para o fornecedor ou quando há conta); as **Últimas vendas** (o link à venda só
       com `vendas.ver`; a cancelada pelo status e a baixa interna marcada); os **Orçamentos** (o link ao orçamento); e,
       do fornecedor, os **Recebimentos e NF-e de entrada** (os links às telas de Estoque). O bloco cuja permissão o
       usuário não tem vem `null` da API e não aparece; com lojas restritas, o aviso "As listas mostram só as suas
       lojas" (o crédito é o de todas, como no caixa). As entradas seguem os **estoques** permitidos, e não as lojas,
       como as telas de Recebimentos e de NF-e de entrada (README da API › decisão 319): o link de cada uma abre um
       detalhe que o usuário vê; a nota do bloco diz isso quando as lojas são restritas.
     - **Total** (`TotaisDaPessoa`, `GET /pessoas/:id/totais`): o total comprado na vida e nos últimos 12 meses (com a
       quantidade de compras), o ticket médio, o devolvido pelas trocas, a primeira e a última compra, o total em
       aberto e o maior atraso (só com `contas_receber.ver`) e o produto mais comprado (pelo valor), com a nota de que
       contam as vendas dos relatórios (sem as canceladas e as baixas internas).
     - Nas duas abas, o **"Incluir loja de treino"** (só se a empresa tem loja de treino; fora por padrão) manda
       `treino=incluir`. A pessoa nova (ainda não salva) mostra o aviso de que os blocos aparecem depois de salvar.
     - **Dashboard** (`paginas/Dashboard.tsx`): os cards "Contas a receber no mês" e "Contas a pagar no mês" mostram o
       **atrasado** junto do recebido/pago e do em aberto (em laranja quando há atraso) e ganharam o link "Listagem"
       (com `contas_receber.ver` / `contas_pagar.ver`) para a listagem de contas com o vencimento no mês do filtro, a
       loja e a loja de treino do Dashboard e as situações que o card soma (`linkContasDoMes`: todas menos a cancelada
       e a renegociada). O painel novo **"Contas a receber/pagar vencendo hoje"** (`PainelVencendoHoje`, um por tipo
       que o usuário vê) lista as de maior saldo com o link à conta, o total do dia e o link à listagem com o
       vencimento de hoje.
     - Testes: `ResumoFinanceiroPessoa.test.tsx` (o crédito, as contas com o link, as vendas com e sem `vendas.ver`, os
       orçamentos, os blocos sem permissão, o fornecedor com as entradas, o filtro da loja de treino e os totais) e
       `Importacao.test.tsx` (os cards com o atrasado e o link da listagem só para o tipo permitido, o painel com e sem
       contas vencendo hoje).
146. **O "Gerar financeiro?" do recebimento manual** (Fase 4, F4-B13; ERP 13.3; README da API › decisão 320). O
     comentário "escondido até a Fase 4" de `paginas/estoques/Recebimentos.tsx` saiu; o bloco fica em
     `paginas/estoques/FinanceiroEntrada.tsx`, escrito para a NF-e de entrada (F4-B14) usar igual:
     - **No rascunho** (`BlocoFinanceiroEntrada`, abaixo das observações): a caixa "Gerar financeiro?"; marcada, o
       **plano de contas** (só os de despesa aceitos na conta e na loja, das opções de `GET /contas-pagar/opcoes`; vazio
       = "Compra de mercadorias (padrão)", que a API resolve), a **forma de pagamento** opcional, o **gerador** (de 1 a
       60 parcelas, o primeiro vencimento hoje + 30, mensal ou a cada N dias, dividindo o **total geral**) e a **grade**
       das parcelas em decimal (`GradeParcelas` com `simples`: vencimento, valor e código de barras/PIX, sem acréscimo,
       desconto, líquido e observação; a soma contra o total geral). Marcar com a grade vazia já põe a parcela única
       (hoje + 30, o total geral). O bloco vai no corpo do rascunho (`financeiro`); o **"Salvar e movimentar"** recusa,
       sem chamar a API, a linha com erro, mais de 60 parcelas ou a soma diferente do total geral (a mesma mensagem da
       API), e a confirmação avisa que a conta a pagar é lançada.
     - **Permissão**: sem `contas_pagar.criar` o bloco não aparece no rascunho desmarcado e o marcado (gravado por quem
       podia) aparece só para ler, com a nota "Mexer no financeiro pede…", e vai como está no Salvar. As opções das
       contas só são pedidas com `contas_pagar.ver` (`useOpcoesContas` ganhou o `ativo`); sem ela, o plano e a forma
       mostram os nomes do detalhe gravado.
     - **No movimentado e no estornado** (`ResumoFinanceiroEntrada`): a conta gerada (o link "Conta a pagar Nº N" com
       `contas_pagar.ver`, a marca "Cancelada" quando nenhuma parcela está fora da Cancelada, o plano, a forma, o total
       e as "Parcelas lançadas pelo documento", as do bloco gravado: a situação e o vencimento atuais ficam na conta) ou
       "Sem conta a pagar gerada". O rodapé segue a situação: no estornado, que as parcelas em aberto foram canceladas
       no estorno (sem a orientação de estornar); com a conta toda cancelada à mão em Contas a pagar, que o "Gerar
       financeiro" lança a certa; senão, que o estorno do documento pede o das baixas antes. O modal do **Estornar**
       avisa que as parcelas em aberto da conta são canceladas e que a paga pede o estorno da baixa antes (sem o aviso
       com a conta já toda cancelada).
     - **"Gerar financeiro"** (F4-Q7 = D300 (A); `ModalGerarFinanceiro`): o botão no recebimento movimentado sem conta,
       ou com a conta toda cancelada (a nova toma o lugar dela; README da API › decisão 320), com `contas_pagar.criar`,
       abre o mesmo bloco num modal e manda `POST /recebimentos/:id/gerar-financeiro`. O modal começa pela **parcela
       única do padrão** (hoje + 30, o total geral; `parcelaUnicaPadrao`, a mesma da caixa marcada no rascunho; ERP
       13.3: "Quantidade de parcelas: padrão 1", "Grade: gerada"), e volta a ela depois de gerar; o erro da API fica no
       modal (com os campos), e o sucesso mostra a conta gerada.
     - `GeradorParcelas` ganhou `minimo`, `maximo`, `quantidadePadrao`, `semQuinzenal` e `rotuloTotal` (o das contas
       continua de 2 a 120, com o quinzenal).
     - Testes: `Recebimentos.test.tsx` › "Gerar financeiro?" (a parcela única ao marcar, a grade simples, o plano só de
       despesa, o gerador em 2 vezes, a soma divergente recusada sem chamar a API, o PUT com o bloco e o movimentar com
       a conta e o link; o "Gerar financeiro" do movimentado com o modal começando pela parcela única e o aviso do
       estorno; sem `contas_pagar.criar`, o bloco gravado só para ler, o rascunho desmarcado sem o bloco e o
       movimentado sem conta sem o botão; a conta toda cancelada com a marca, o rodapé, o botão e o modal que a
       substitui; o estornado com o rodapé do estorno; as funções do corpo, da conferência e da parcela única).

147. **A aba Financeiro da NF-e de fornecedor** (Fase 4, F4-B14; ERP 13.4; README da API › decisão 321). A aba
     Duplicatas da nota virou a **Financeiro** (`paginas/estoques/NotasEntradaFinanceiro.tsx`, `AbaFinanceiroNota`; o
     endereço antigo `/duplicatas` abre a nova), sempre montada como a de itens:
     - **Na nota aberta**: o `BlocoFinanceiroEntrada` do F4-B13 com a coluna **Duplicata** (`comDocumento`: a
       `GradeParcelas` ganhou a coluna e o campo `documento` opcional na `LinhaParcela`), o total contra a **referência**
       da API (o líquido da fatura ou o total da nota, no gerador e na soma) e a conferência da NF-e (`conferir`: até 120
       parcelas, o vencimento vazio grava). Acima da grade, a referência (com a fatura), o aviso da parcela **sem
       vencimento** com o botão "Usar dd/mm/aaaa nas parcelas sem vencimento" (a sugestão da API, a emissão + 30 dias) e
       o aviso da **soma diferente** (a mesma mensagem do shared, dizendo que o Movimentar pede a confirmação). A grade
       que nasceu das duplicatas avisa que é a sugestão. "Salvar financeiro" manda o `PUT /notas-entrada/:id/financeiro`;
       a grade mexida e não salva é uma **pendência** como a vinculação e o destino (o Movimentar fica desabilitado e a
       saída da tela avisa). Sem `contas_pagar.criar`, a grade fica só para ler e vai como está no Movimentar; quem
       importa a nota (o Estoquista) **completa só o vencimento que falta** (D301 (A): ele confere o boleto do
       fornecedor; `CompletarVencimentos`: um campo de data por parcela que veio sem ela, o botão da sugestão e
       "Salvar financeiro"), como a API aceita (README da API › decisão 321).
     - Abaixo, as **duplicatas do XML** como cópia, que não muda.
     - **Na movimentada e na estornada**: o `ResumoFinanceiroEntrada` (que ganhou a coluna "Dup. N" quando as parcelas
       têm o número) e, na movimentada sem conta ou com a conta toda cancelada, o **"Gerar financeiro"**
       (`ModalGerarFinanceiroNota`, com `contas_pagar.criar`): a grade começa pelas duplicatas do XML (sem duplicata, a
       parcela única de hoje + 30 com a referência), e a soma diferente pede a caixa "Lançar a conta a pagar com a soma
       das parcelas" (também quando a API aponta a divergência com a referência relida).
     - **Movimentar** (`NotasEntradaMovimentar.tsx`): a confirmação diz se gera a conta e com quantas parcelas; o 422 no
       campo `confirmarDivergencia` abre "A soma das parcelas é diferente" com a mensagem da API e "Movimentar com a soma
       das parcelas" manda de novo com `confirmarDivergencia: true`, guardando a resposta do preço de custo (e vice-versa).
       O **Estornar** avisa, como o do recebimento, que as parcelas em aberto da conta a pagar Nº N são canceladas (com
       parcela paga, estorne a baixa antes), diz isso na notificação e refaz a listagem de Contas a pagar.
     - Testes: `NotasEntrada.test.tsx` › "a aba Financeiro da NF-e" (a grade das duplicatas com a sem vencimento e a
       sugestão, distinta do vencimento das outras, o PUT com a grade e o Movimentar esperando a gravação; só leitura
       sem `contas_pagar.criar`, e o vencimento que falta completado e salvo sem ela; o XML não lido avisado; o endereço
       `/duplicatas` abrindo a Financeiro; a soma diferente avisada e confirmada no Movimentar, e junto com a pergunta
       do preço de custo; o "Gerar financeiro" da movimentada começando pelas duplicatas e o da conta toda cancelada; o
       estorno com a conta avisando e refazendo a listagem de Contas a pagar).

### Fase 4 – PR-35 integração automática das vendas e do caixa

148. **A ação logo depois de gravar o documento novo fica na tela que o usuário vê** (Fase 4, F4-B14b; ERP 13.3, 13.7;
     sem mudança na API). O defeito veio da primeira versão das telas e foi achado pelo Playwright
     `e2e/fluxo-recebimento.spec.ts` no fim do PR-34: no recebimento **novo**, o "Salvar e movimentar" gravava o rascunho
     e trocava a rota de `/estoque/recebimentos/novo` para `/:id` **antes** de chamar o Movimentar. As duas rotas são
     elementos diferentes do `cadastro()` (`rotas.tsx`: o `/:id` vai sob o `ExigeIdValido`), então o formulário desmonta
     e monta de novo, e a resposta do Movimentar chegava à instância desmontada: a pergunta "Atualizar o preço de custo?"
     (D49), a recusa por lote, a falta de permissão de preço e qualquer outro erro se perdiam, e o rascunho ficava gravado
     sem aviso (só o segundo clique movimentava). O "Salvar e enviar" da transferência nova tinha o mesmo padrão (a
     recusa do saldo insuficiente por item se perdia).
     - **Agora** a ação é feita na tela do `/novo`, logo depois de gravar, e só então a rota troca para a do rascunho
       gravado (`replace`: a tentativa seguinte não grava um segundo rascunho, como antes). Deu certo: a notificação de
       sempre e a tela do documento movimentado ou enviado. Não deu: a pergunta ou a recusa vai no `state` da navegação
       em objeto simples (`estadoComRecusa`, em `componentes/recusaNaNavegacao.ts`: o histórico copia o `state` por cópia
       estruturada, e a classe `ErroRequisicao` não passaria), e a tela nova a trata pelo `useRecusaDaNavegacao` com o
       **mesmo** tratamento do erro da ação feita nela (o erro refeito como `ErroRequisicao`): o modal do preço de custo
       com o "Sim, atualizar" / "Não" que movimenta de novo, o alerta com a mensagem e os erros por item na grade (o 409
       da transferência vai para o aviso de "outro usuário"). A recusa (não a pergunta) avisa também "Rascunho Nº N
       gravado; o recebimento não foi movimentado" (ou "a transferência não foi enviada"), como a venda nova faz.
     - O caminho foi o segundo do plano (fazer a ação antes de trocar a rota e levar a resposta), e não o de levar o
       **pedido** da ação para a tela nova refazer: assim **a ação nunca é repetida** por causa da navegação. O efeito
       repetido do StrictMode, o voltar e avançar do navegador e o recarregar da página só poderiam repetir o que a tela
       mostra, e nem isso: a recusa é tratada uma vez por navegação (`tratada`), só quando o registro já está no
       formulário (`pronto`, para os erros por campo não serem apagados pelo `setValues` do carregamento) e, lida, sai
       do histórico (`navigate` com `state: null`, como a `recusa` do `FormularioVenda`). O gancho também aceita a recusa
       que chega com a mesma instância montada (se um dia as duas rotas forem o mesmo elemento).
     - **O ERP inteiro conferido**: só o recebimento e a transferência tinham o padrão (gravar o novo, trocar a rota e
       seguir com uma ação que pode perguntar ou recusar). A venda nova já levava a recusa do Finalizar no `state`
       (decisão 128, F3-B58); o orçamento, as contas, as pessoas, os produtos e o usuário (a senha
       provisória fica na mesma tela antes de trocar a rota) só trocam a rota depois de gravar, sem ação depois; a NF-e
       de fornecedor não tem "Novo" (nasce do XML) e o acerto de estoque só efetiva o gravado.
     - Testes: `componentes/recusaNaNavegacao.test.tsx` (a tela nova trata o erro refeito uma vez, só pronta, e a recusa
       sai do histórico; a mesma instância montada também a recebe; o erro sem classe vira `Error`);
       `Recebimentos.test.tsx` › "novo: a pergunta do preço de custo (D49) do 'Salvar e movimentar' aparece no rascunho
       gravado, e 'Sim' movimenta uma vez" e "novo: o movimentar recusado deixa a tela no rascunho gravado…" (que agora
       confere a recusa **depois** da troca de rota); `Transferencias.test.tsx` › "novo: 'Salvar e enviar' com o saldo
       insuficiente mostra a recusa no rascunho gravado…". As rotas dos dois testes passaram a pôr o `/:id` sob o
       `ExigeIdValido`, como o `cadastro()`: com as duas rotas no mesmo elemento, o teste não desmontava o formulário e
       passava com o defeito (foi o que escondeu o defeito até o Playwright). Cada teste foi conferido falhando sem a
       correção. O Playwright `fluxo-recebimento.spec.ts` e o `fluxo-transferencia.spec.ts` ficaram verdes à mão.

149. **O financeiro da venda no ERP** (Fase 4, F4-B15b; ERP 14.10; README da API › decisão 323).
     - **As contas da venda**: a aba Financeiro do detalhe (`Vendas.tsx`) ganha o bloco "Contas no financeiro"
       (`VendaDetalhe.contas`), uma linha por conta gerada ou religada ("A receber nº 42 · descrição · valor"), com o link
       para a conta em Contas a receber ou a pagar (`ROTA_CONTAS`); sem contas (a integração desligada, a venda de antes
       dela ou pendente), o bloco não aparece. A API só manda as contas que o usuário pode ver (a receber com "Contas a
       receber: Ver"; a da baixa interna, cujo valor é o custo, com "Contas a pagar: Ver" e "Vendas: Ver lucro"; README
       da API › decisão 323), então o link nunca leva a uma tela que ele não abre. O texto do formulário da venda (`FormularioVenda.tsx`) deixa de dizer que
       as contas chegam "com o financeiro (Fase 4)" e diz o que acontece ao finalizar com a integração ligada. A recusa
       `financeiro_pendente` da finalização (422) chega pela mensagem da API, que diz qual cadastro corrigir.
     - **O `FINANCEIRO_PENDENTE` sem "Ciente"**: o alerta aparece no detalhe da venda e no painel do Dashboard (com o link
       à venda), mas fecha sozinho quando o financeiro é gerado; por isso o bloco de alertas (`AlertasVendas.tsx`) só
       oferece o "Ciente" aos tipos de `ALERTAS_CIENTE_VENDAS`, e o fechado aparece como "Resolvido".
     - **As marcas da forma usada**: em Formas de pagamento, a forma já usada em venda deixa desabilitadas, com a
       explicação (`MENSAGEM_MARCA_FORMA_USADA`), "Venda a prazo", "Crédito funcionário" e "É boleto" (aba Uso no PDV) e
       "Lança quitada" (aba Financeiro), como o tipo (decisão 123); as outras marcas continuam editáveis. A coerência do
       tipo (a prazo só em crediário, crédito do funcionário e boleto) vem do zod do shared na criação e da API na
       alteração, no campo.
     - Testes: `Vendas.test.tsx` (o alerta sem "Ciente" e as contas com o link; sem contas, sem o bloco) e
       `FormasPagamento.test.tsx` (as marcas desabilitadas na forma usada e editáveis na nunca usada).

150. **O `FINANCEIRO_PENDENTE` da sessão de caixa no Dashboard** (Fase 4, F4-B16; ERP 14.10; README da API › decisão
     324). O alerta crítico "Financeiro pendente" agora nasce também na sessão de caixa (a consolidação do fechamento,
     a abertura, a sangria ou o reforço sem o cadastro para lançar), e o painel do Dashboard o leva à conferência da
     sessão (`/financeiro/fechamentos-caixa/:id`) pelo `sessaoId` que a API manda (`destinoAlertaCritico`, depois do
     vale e da venda); o nome do tipo passa a "Financeiro pendente (venda ou caixa)". Vem só nos críticos de Vendas
     (com `vendas.ver`), não nos alertas dos terminais, e o `sessaoId` só vem para quem tem `fechamentos_caixa.ver` (a
     rota da conferência): sem ele, e sem `terminais.ver` para cair na tela dos terminais, o título aparece como texto,
     sem link. Como o da venda, não tem "Ciente": fecha sozinho quando o financeiro é gerado (o da sessão também quando
     uma venda atrasada da sessão o completa; o do movimento, pelo reprocessamento). Testes: `Importacao.test.tsx` (os
     críticos de Vendas, com o link à sessão e o alerta de movimento sem link).

151. **Os estornos nas telas de vendas e o extrato com a sessão** (Fase 4, F4-B17; ERP 14.7, 14.10, 15.4.3; README da
     API › decisão 325). Os textos que diziam "só registrada até a Fase 4" passam a dizer o que o financeiro lança: no
     modal **Cancelar venda**, a forma de devolução da venda de caixa fechado explica que a devolução entra em
     "Devoluções de vendas" (o dinheiro sai do cofre da loja, o PIX da conta do PIX, o estorno no cartão cancela o que
     a adquirente ainda ia pagar e o já pago vira uma conta a pagar a ela; o vale carrega o valor); no **Devolver
     venda**, o dinheiro "devolvido fora do caixa: com o financeiro integrado, sai da conta escolhida, por padrão o
     cofre da loja"; no detalhe da venda cancelada pelo ERP, a devolução "fica nas contas da venda, em Devoluções de
     vendas" (o vale: "nada é lançado no financeiro"). As contas da venda no detalhe passam a trazer os documentos do estorno (`estorno_venda` e a
     `devolucao` do cartão), pela API. No **extrato da conta corrente**, a linha com sessão de caixa (a sangria, o
     reforço, a abertura, a troca em dinheiro e a baixa da conta da sessão) leva ao fechamento do caixa
     (`/financeiro/fechamentos-caixa/:id`), com a outra conta ao lado no texto ("Sangria: Cofre – Loja Centro") em vez
     do link ao extrato dela: a sessão explica o movimento melhor que a outra conta. **A conta de onde sai o
     dinheiro**: com o financeiro integrado, o dinheiro do cofre no **Cancelar venda** e o dinheiro no **Devolver
     venda** mostram o Select "Conta de onde sai o dinheiro" (a lista `contasDevolucao` da prévia: as contas ativas da
     loja e da empresa que o usuário vê), já na padrão (`contaDevolucaoPadraoId`, a de destino da sangria da loja,
     senão a "Caixa – loja"); o POST leva `contaCorrenteDevolucaoId` (nulo sem a lista, e a API usa a padrão).
     Testes: `ContasCorrentes.test.tsx` (a sangria e a baixa da sessão com o link ao fechamento) e `Vendas.test.tsx`
     (a conta escolhida no cancelamento com o dinheiro do cofre).
152. **A quebra e a sobra de caixa na conferência** (Fase 4, F4-B18; ERP 14.9; F4-Q4 = D297; README da API › decisão
     326). O bloco **Conferência** do detalhe do fechamento (`FechamentosCaixa.tsx`) mostra a quebra/sobra do dinheiro
     lançada no financeiro (o campo `quebraSobra` do detalhe da sessão): "Quebra de caixa no financeiro: A pagar nº 17 ·
     R$ 5,00" (ou "Sobra de caixa … A receber nº …"), com o link ao detalhe da conta em Contas a pagar/receber; a
     lançada pelo que o operador contou no fechamento (`financeiro.lanca_quebra_automatica`) traz "(pelo contado no
     fechamento; a conferência substitui)". Sem diferença no dinheiro, ou com a integração desligada, nada aparece. A
     estornada pelo refazer não aparece aqui (fica no detalhe da própria conta). A pendência do cadastro (a loja sem a
     "Caixa – loja", o plano inativo) volta como o 422 `financeiro_pendente` da API e sai no alerta de erro do bloco,
     com a conferência não gravada. Sai o texto "a quebra/sobra no financeiro chega com a Fase 4". No **extrato da
     conta corrente**, a baixa e o estorno da quebra/sobra levam ao fechamento, como a baixa da conta da sessão
     (decisão 151), pela API. Testes: `ConferenciaCaixa.test.tsx` (a quebra com o link à conta a pagar, a sobra
     automática com o aviso e o link à conta a receber, e nada sem lançamento).
153. **Ligar a integração e gerar o financeiro do passado** (Fase 4, F4-B19; ERP 9.7, 14.10; F4-Q6 = D299, F4-Q13;
     README da API › decisão 327). A aba **Financeiro** de Configurações sai do `Configuracoes.tsx` para
     `AbaFinanceiro.tsx` (as chaves e os templates de antes, iguais) e ganha no topo o cartão **"Integração automática
     do financeiro"** (`IntegracaoFinanceira`), que lê `GET /financeiro/integracao`:
     - **Desligada**: o badge "Desligada" e o botão **"Ligar a integração automática"**, que abre o modal com o
       **checklist** (as formas sem plano ou sem conta corrente, com o que falta; as lojas sem "Caixa – loja"; as lojas
       sem conta de destino da sangria; as chaves que ficam fixas e o valor de cada uma, pelo rótulo da opção) e o aviso
       de que ela não desliga mais. O checklist avisa, não impede (o que faltar vira pendência que fecha sozinha depois
       de corrigido). "Ligar a integração" grava a chave pelo `PUT /configuracoes` de sempre e oferece, num segundo
       modal, **"Gerar o financeiro do passado"** (ou "Depois").
     - **Ligada**: o badge "Ligada", o checklist enquanto ainda houver pendência de cadastro e o botão **"Gerar o
       financeiro do passado"** (`POST /financeiro/integracao/reprocessar`), desabilitado enquanto uma geração anda.
       A **última execução** mostra o status, quem pediu e quando, a barra "Andamento da geração" (a tela relê a cada 3 s
       enquanto a tarefa está na fila ou executando; a tarefa também aparece no ícone Tarefas do cabeçalho, decisão 65),
       o erro da tarefa e o **resumo por tipo de documento** (documentos, gerados, em dia, sem financeiro, pendentes,
       erros). Rodar de novo é seguro: só grava o que falta.
     - Os botões aparecem só para quem tem "Configurações: Editar" **e** "Contas a receber: Criar" (a API recusa com 403
       os outros); quem só vê as configurações vê o estado e a última execução.
     Testes: `AbaFinanceiro.test.tsx` (as pendências do checklist; desligada → ligar → o PUT → a oferta → o pedido da
     tarefa; ligada com o resumo; sem "Contas a receber: Criar", sem os botões; em andamento, a barra e o botão
     desabilitado).
154. **Conferir o financeiro** (Fase 4, F4-B19b; ERP 14.10; F4-Q13; README da API › decisão 328). O cartão
     "Integração automática do financeiro" da aba Financeiro ganha, ao lado de "Gerar o financeiro do passado", o botão
     **"Conferir"** (`POST /financeiro/integracao/conferir`): a mesma tarefa no modo conferir, que refaz a conta de
     todos os documentos **sem gravar nada** e compara com o que está gravado.
     - Aparece só para quem tem "Configurações: Ver", "Configurações: Editar" **e** "Contas a receber: Criar" (as
       mesmas do gerar mais a de ver o estado; a API recusa os outros com 403). Os dois botões ficam desabilitados
       enquanto qualquer uma das duas tarefas anda (uma por vez por empresa), e a tela relê a cada 3 s enquanto alguma
       está na fila ou executando.
     - A **última conferência** (`ultimaConferencia` do estado) mostra o status, quem pediu e quando, a barra "Andamento
       da conferência" e o erro da tarefa (o mesmo `LinhaExecucao` da última execução); concluída, as contagens
       (documentos conferidos, lançamentos esperados e gravados) e, sem diferença, o aviso verde "Nenhuma diferença".
     - Com diferença: o total, o **resumo por loja × dia × forma** (a tabela "Diferenças por loja, dia e forma", com as
       diferenças e os valores esperado e gravado), a lista das **100 primeiras** (a tabela "Diferenças": tipo, o que,
       documento, esperado, gravado e o detalhe, como "Difere em: parcelas."), os documentos que deram erro e a legenda
       dos tipos. O **"Exportar CSV"** (`apiErp.baixar` de
       `/financeiro/integracao/conferencias/:tarefaId/exportar?formato=csv`, o arquivo de sempre pelo `salvarArquivo`)
       leva as guardadas (até 5.000, `LIMITE_DIFERENCAS_CONFERENCIA`: acima disso, o total diz "as 5.000 primeiras no
       Exportar" em vez de "todas no Exportar") e aparece só para quem pode conferir **e** tem "Contas a receber:
       Exportar" ou "Relatórios: Exportar" (a API pede as duas coisas).
     - **Quem vê o quê** (o `conferenciaVisivel` da API): sem as permissões do conferir, o estado vem com
       `detalheOculto` e a tela mostra só o total ("A lista fica para quem pode conferir"), sem a lista, o resumo nem o
       aviso verde; quem não vê todas as lojas recebe só as diferenças das suas, e a tela avisa "Só as diferenças das
       lojas que você vê" (`somenteLojasPermitidas`; sem nenhuma, "Nenhuma diferença nas lojas que você vê.").
     Testes: `AbaFinanceiro.test.tsx` (o pedido do Conferir e a conferência sem diferença; as diferenças com o resumo, a
     lista e o Exportar CSV; com diferenças, sem o Exportar para quem não exporta ou não confere; o texto das 5.000
     primeiras; o `detalheOculto` e o aviso das lojas; sem "Configurações: Ver", sem o Conferir; a conferência andando
     com a barra e os dois botões desabilitados).
155. **O limite de crédito na venda e o alerta do cliente acima do limite** (Fase 4, F4-B24; ERP 7.2 e 15.4; F4-Q11 =
     D304; README da API › decisão 335).
     - **Formulário da venda** (`FormularioVenda.tsx`): a aba Financeiro mostra o crédito do cliente que a prévia traz
       (`credito-cliente`: disponível, limite, em aberto, reservado pelos caixas e o que esta venda põe no crédito; o em
       aberto e o reservado só para quem tem "Contas a receber: Ver", D306: sem ela a API os manda nulos e a linha fica
       com o disponível, o limite e o desta venda). O
       Finalizar recusado pelo limite (`limite_credito_excedido`) mostra a recusa com o botão **"Vender assim mesmo"**
       só para quem tem "Pessoas: Editar crédito" (o `podeLiberar` da API e o `pode` da sessão) e com a venda ainda em
       rascunho; o clique refaz o Finalizar com `confirmarLimite: true`. Quem não pode vê a recusa sem o botão.
     - **O alerta** (`AlertasVendas.tsx`): o `LIMITE_CREDITO_EXCEDIDO` ("Cliente acima do limite de crédito") aparece no
       detalhe da venda e no bloco Crédito do Resumo financeiro da pessoa, com os links (`ligacoes-alerta`) para o
       cadastro do cliente e as vendas da lista, sem o link da própria venda ou da própria pessoa da tela; a severidade
       `info` em azul. Não tem "Ciente" (fecha sozinho quando o saldo volta para dentro do limite). No detalhe da venda
       ele só vem para quem tem "Contas a receber: Ver" (a API não o manda sem ela), e as vendas dos links são só as das
       lojas da sessão.
     - **O ponto de descoberta: o painel "Clientes acima do limite de crédito" do Dashboard** (`Dashboard.tsx`,
       `painel-acima-do-limite`): a "tela de Alertas" do plano é da Fase 5, e sem o painel o `aviso` da venda offline
       acima do limite só seria visto por quem abrisse a venda ou o cadastro certo (o painel de alertas críticos não o
       mostra). Com "Contas a receber: Ver" e algum alerta aberto, a tabela lista os clientes (o `aviso` primeiro, com a
       marca "sem liberação", e o maior excedido), o quanto passou, o em aberto e o limite, e o link ao cadastro (o
       Resumo financeiro, onde o alerta aparece com as vendas). Não segue o filtro de loja (o crédito é da pessoa em
       todas as lojas, D306); a API anterior, sem o campo, só não mostra o painel.
     Testes: `FormularioVenda.test.tsx` (sem a permissão, sem o botão; com ela, o clique manda `confirmarLimite`; o em
     aberto só com "Contas a receber: Ver"), `ResumoFinanceiroPessoa.test.tsx` (o alerta aberto no bloco Crédito, o link
     da venda, sem "Ciente" e sem o link da própria pessoa), `Vendas.test.tsx` (no detalhe da venda, o link do cliente e
     só o das outras vendas, o `vendaAtualId`, sem "Ciente") e `Importacao.test.tsx` (o painel do Dashboard com os
     clientes, a marca e os links; sem o campo, sem o painel).
156. **O recebimento de crediário no caixa com aviso** (Fase 4, F4-B25; SYNC 9.25; PDV 16.13; F4-Q10 = D303, D314;
     README da API › decisões 336 e 337).
     - **Os alertas** (`AlertasVendas.tsx`): o `RECEBIMENTO_CREDIARIO_A_MAIOR` (o caixa recebeu acima do que as
       parcelas deviam na nuvem; o valor a mais virou crédito do cliente) e o `RECEBIMENTO_CREDIARIO_DIVERGENTE` (os
       juros ou o saldo que o caixa via diferentes dos da nuvem; as baixas seguiram o caixa) têm **"Ciente"** (com
       "Vendas: Cancelar", a rota dos alertas de vendas). Os links do alerta (`ligacoes-alerta`) mostram, além do
       cliente, o **crédito do cliente** que o excedente gerou ("Crédito do cliente: R$ X") e o link **"Sessão de caixa"**
       para a conferência da sessão em que o recebimento foi feito, só com "Fechamentos de caixa: Ver" (a rota pede).
       Não há tela de detalhe do recebimento no ERP: a sessão é o destino.
     - **Onde aparecem**: no bloco Crédito do Resumo financeiro da pessoa, numa lista própria "Recebimentos de
       crediário no caixa" (`credito.alertasRecebimento`; com ela o `FINANCEIRO_PENDENTE` do recebimento, sem
       "Ciente": fecha quando o financeiro é gerado), e no painel novo **"Recebimentos de crediário com aviso"** do
       Dashboard (`painel-recebimentos-crediario`, com "Contas a receber: Ver"): o a maior (`aviso`) primeiro, o valor a
       mais, a data, a loja, o link ao cadastro do cliente (onde fica o "Ciente") e o link à sessão (a API só a manda
       com "Fechamentos de caixa: Ver"). Segue o filtro de loja; a API anterior, sem o campo, só não mostra o painel. O
       `FINANCEIRO_PENDENTE` do recebimento vai ao painel de alertas críticos, que já leva à sessão (`sessaoId`).
     Testes: `ResumoFinanceiroPessoa.test.tsx` (o a maior com o crédito, a sessão e o "Ciente"; sem "Fechamentos de
     caixa: Ver", sem o link da sessão), `Importacao.test.tsx` (o painel do Dashboard com o cliente, a sessão e o valor
     a mais; sem o campo, sem o painel) e `AbaFinanceiro.test.tsx` (a fase `recebimentos` na contagem do conferir).

157. **O crediário recebido em dinheiro no fechamento e o cancelamento do recebimento** (Fase 4, F4-B25b; PDV 20.4;
     SYNC 9.25; README da API › decisões 338 e 339).
     - **A conferência da sessão** (`FechamentosCaixa.tsx`, ERP 14.9): o quadro do cálculo do dinheiro ganha a linha
       **"Recebimentos de crediário em dinheiro"** (+, o `calculoDinheiro.recebimentosCrediarioDinheiro` da API): o
       dinheiro dos recebimentos feitos na sessão menos o dos cancelados nela (negativa na sessão em que se cancelou o
       recebimento de outra). Sem a linha, o esperado da nuvem via o recebimento como sobra.
     - **O relatório "Fechamento de caixa"** (`relatorios/FechamentoCaixa.tsx`, ERP 16.7): a coluna **"Crediário em
       dinheiro"** depois da "Diferença entre formas", entre as colunas do esperado (some no fechamento cego, sem
       "Fechamentos de caixa: Ver"), com o total na linha de totais; a exportação leva "Crediário recebido em dinheiro".
     - **O alerta novo** `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR` ("Recebimento de crediário cancelado para
       conferir": cancelado com a sessão já fechada, o crédito do cliente já usado ou o cartão que a adquirente já pagou)
       entra pela lista do shared (`ALERTAS_RECEBIMENTO_CREDIARIO`, `NOMES_ALERTA_VENDAS`) no bloco Crédito do Resumo
       financeiro da pessoa e no painel "Recebimentos de crediário com aviso" do Dashboard, com o "Ciente", sem tela nova.
     Testes: `FechamentoCaixa.test.tsx` (a coluna, a célula, o total e o cego sem ela) e, com o campo novo nos dados,
     `ConferenciaCaixa.test.tsx` e `Vendas.test.tsx`.

## O que ainda não foi feito (Fase 0)

Busca global (Ctrl+K) (o ícone Tarefas do cabeçalho chegou no F2-B30, decisão 65); avisos globais (certificado, PDV com pendências); "Ver diferenças" no conflito 409 e o antes × depois dentro do Histórico do formulário (o do relatório Histórico de produtos chegou no F2-B42, decisão 76; o de toda a auditoria, pela tela de Auditoria que o Histórico abre, no REL-B9, decisão 106); "Mostrar
excluídos" e Restaurar; seletores que dependem de cadastros futuros (`<SeletorEstoque>`, `<ArvoreSelecao>`; o `<UploadArquivo>` chegou no
F2-B43, decisão 77, e o `<SeletorPessoa>` chegou no F2-B13, decisão 55); no produto, as variações
(fora da Fase 2, D43) e o uso fiscal da tributação (a validade/lotes chegou no F2-B17, decisão 57; a foto, no F2-B44, decisão 78; os complementos, no F2-B51, decisão 79; a tributação por UF e o ST retido só gravados, no F2-B52, decisão 80) (Fase 2/fiscal; relacionados e "Ajustar" vieram no F2-B12, decisão 54, e
fornecedores no F2-B13, decisão 55); aba Acessos do usuário (sessões, últimos
logins); edição de planos e
progresso em tempo real das migrações no painel; inatividade de sessão configurável por empresa; e2e no CI.
