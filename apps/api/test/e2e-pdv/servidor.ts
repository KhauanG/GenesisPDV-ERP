/**
 * API para o e2e PDV ↔ API da Fase 1B (`apps/pdv/tests/GenesisPDV.E2E.Tests`): banco de controle próprio, faixa de
 * códigos de empresa 600000–699999 (separada da 700000 do e2e do ERP e da 800000+ da integração), uma empresa com loja,
 * dezoito caixas (o quarto é o da recuperação do backup de 2 h, C17; o quinto, o da venda suspensa, F3-B23; o sexto, o do
 * ensaio da release R3, F3-B30; o sétimo, o do ensaio da release R4, F3-B53; o oitavo, o do ensaio da release R5,
 * F3-B65; o nono, o do ensaio do banco restaurado com o PDV das tags, F3-B71/F3-Q50; o décimo e o décimo primeiro, os do
 * "Salvar como orçamento" no caixa e da importação dele em outro caixa, F3-B73; o décimo segundo, o do ensaio da
 * ressincronização publicada pela migração, F3-B67; o décimo terceiro, o do ensaio da release R6, a ressincronização em
 * sombra com o caixa vendendo, F3-B68; do décimo quarto ao décimo oitavo, os do teste com dois caixas do fechamento da
 * Fase 3, F3-B70, com o caixa 01 de uma segunda loja, também "Treino", para o vale usado em outra loja), um operador
 * com PIN definido pela rota do ERP e um produto com EAN, e a API escutando em `E2E_PORTA_API` (padrão 3399). Fase 1C
 * (C13): a loja é a "Treino" do piloto (O10 do dono: `lojas.treino`, não fiscal), com o gerente que libera o
 * cancelamento da venda paga (O6), e o catálogo do caixa da Ice Beer no ERP — lata com o DUN do fardo de 12, cerveja
 * retornável com o casco e o combo de whisky com a troca do energético —, com saldo por um acerto de Entrada, e o
 * catálogo do ensaio da R3 (F3-B30: porção com molho, lote, pesável com PLU, gelada e atacado, vendedor) e o da R4
 * (F3-B53: a lata da promoção, as chaves `pdv.promocoes` e `pdv.vasilhame_comodato` ligadas e a forma "Avarias" ativa,
 * todas pelas rotas do ERP antes de qualquer terminal, como o dono faria) e o da R5 (F3-B65: a chave `pdv.orcamento_pdv`
 * ligada, que liga também o F9 da empresa, e os orçamentos reservado, convertido e excluído que o servidor semeia quando
 * o primeiro terminal do caixa 01 entra em desativação, `vigiarOrcamentosR5`) e, desde o F4-B15b, a integração do
 * financeiro ligada com o cadastro conferido (`ligarFinanceiro`). O estado
 * (URL, empresa, credenciais do ERP, PIN, ids) vai para `E2E_ESTADO` só depois que tudo está pronto: o teste do PDV
 * espera o arquivo aparecer, com o formato conferido contra o exemplo versionado `estado.exemplo.json` (o mesmo que o
 * `EstadoE2ETests` do PDV lê). O bloco de 1.000 códigos fica sob uma trava consultiva até o fim do processo; ao receber
 * SIGINT/SIGTERM, ou se o preparo falhar no meio, apaga os bancos e as roles que criou. Restos de um processo morto à
 * força (`kill -9`) saem com `pnpm --filter api test:limpar`. Com `E2E_PORTA_CONTROLE` (só o `compatibilidade.sh`), sobe
 * também o controle do ensaio do banco restaurado (`ensaio-restauracao/controle.ts`, só em 127.0.0.1): backup,
 * restauração e `db:pos-restauracao` com a API parada, pedidos pelo `EnsaioRestauracaoTests.cs` (README da API ›
 * decisão 297), e as migrações de teste do `EnsaioMigracaoTests.cs` (`ensaio-restauracao/migracao.ts`; as tags dele
 * entram nas que o heartbeat conhece, decisão 302).
 *
 * Uso: `pnpm --filter api e2e:pdv:servidor` (ou `tsx test/e2e-pdv/servidor.ts`), com `DATABASE_URL` do servidor local.
 */
import { randomInt } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  CHAVE_INTEGRACAO_LIGADA,
  calcularDvGtin,
  completarCnpj,
  criarEmpresaSchema,
  montarCodigoVale,
} from '@genesis/shared';
import { criarAplicacao } from '../../src/app.js';
import { carregarConfiguracao } from '../../src/config/configuracao.js';
import { garantirBanco, migrarControle, seedControle } from '../../src/database/migracoes/controle.js';
import { PASTA_MIGRACOES_EMPRESA, tagsDoJournal } from '../../src/database/migracoes/journal.js';
import { criarServicos } from '../../src/servicos.js';
import { consultar, criarLoja, urlDoBanco } from '../integracao/ambiente.js';
import { type ControleRestauracao, iniciarControleRestauracao } from './ensaio-restauracao/controle.js';
import { TAGS_ENSAIO_MIGRACAO } from './ensaio-restauracao/migracao.js';
import { RecursosE2ePdv } from './recursos.js';

const SENHA_ERP = 'SenhaE2ePdv123';
const OPERADOR = { login: 'caixa1', nome: 'MARIA CAIXA', pin: '258036' } as const;
const PRODUTO = { nome: 'CERV BRAHMA LT 350ML', ean: '7891149103102', preco: '4.99' } as const;
const GERENTE = { login: 'gerente1', nome: 'CARLOS GERENTE', pin: '369147' } as const;
/** CPF de teste (dígitos válidos, inventado) do cliente cadastrado nos dois caixas sem internet e no ERP (F3-B70). */
const CPF_DOIS_CAIXAS = '98765432100';
/** GTIN com o dígito verificador calculado (EAN-13 de 12 dígitos, DUN-14 de 13). */
const gtin = (base: string) => `${base}${calcularDvGtin(base)}`;

const estadoArquivo = process.env.E2E_ESTADO ?? 'e2e-pdv-estado.json';
const porta = Number(process.env.E2E_PORTA_API ?? 3399);
/**
 * Porta do controle do ensaio do banco restaurado; sem ela (ou vazia), o controle não sobe: o e2e-sync, o ensaio do
 * piloto e as tags da matriz que não rodam o ensaio.
 */
const portaControle = process.env.E2E_PORTA_CONTROLE ? Number(process.env.E2E_PORTA_CONTROLE) : null;
/** O controle no ar (fechado na limpeza, antes dos bancos: `ensaio-restauracao/controle.ts`). */
let controleRestauracao: ControleRestauracao | null = null;
/**
 * Ligado pelo controle do ensaio enquanto a API está parada e na limpeza: o vigia da R5 não abre conexão com o banco da
 * empresa.
 */
let emManutencao = false;
const recursos = new RecursosE2ePdv();
const bancoControle = recursos.bancoControle;
rmSync(estadoArquivo, { force: true });

/** Apaga o que foi criado (idempotente): bancos, roles e o arquivo de estado (`recursos.ts`). */
async function limpar(): Promise<void> {
  // O vigia da R5 não abre mais conexão com o banco da empresa que vai ser apagado.
  emManutencao = true;
  // O controle do ensaio fecha e espera a operação em andamento: nenhuma cópia nasce, nem a API sobe de novo, depois
  // de a limpeza começar.
  await controleRestauracao?.encerrar();
  await recursos.limpar();
  rmSync(estadoArquivo, { force: true });
}

type Formato = 'array' | 'null' | 'object' | 'string' | 'number' | 'boolean' | 'outro';
const formato = (v: unknown): Formato =>
  Array.isArray(v)
    ? 'array'
    : v === null
      ? 'null'
      : ['object', 'string', 'number', 'boolean'].includes(typeof v)
        ? (typeof v as Formato)
        : 'outro';

/**
 * A conexão com o banco da empresa no formato do Npgsql (chave=valor; ele não lê a URL `postgres://`): o teste com dois
 * caixas (F3-B70) confere no banco o que a nuvem gravou. Só a máquina do teste a usa: é a do PostgreSQL local dos testes.
 */
function conexaoNpgsql(url: string): string {
  const u = new URL(url);
  return [
    `Host=${u.hostname}`,
    `Port=${u.port || '5432'}`,
    `Username=${decodeURIComponent(u.username)}`,
    `Password=${decodeURIComponent(u.password)}`,
    `Database=${u.pathname.slice(1)}`,
  ].join(';');
}

/**
 * O estado gravado tem as mesmas chaves e tipos do exemplo versionado (recursivo; listas pelo 1º item do exemplo). O
 * `EstadoE2ETests` do PDV desserializa o mesmo exemplo: uma chave renomeada aqui falha neste ponto, com o caminho dela,
 * e não como um 0 ou um nulo no meio do roteiro do PDV.
 */
function conferirFormato(valor: unknown, exemplo: unknown, caminho = 'estado'): void {
  if (formato(valor) !== formato(exemplo)) {
    throw new Error(`${caminho}: ${formato(valor)} no estado, ${formato(exemplo)} no estado.exemplo.json`);
  }
  if (Array.isArray(valor) && Array.isArray(exemplo)) {
    valor.forEach((v, i) => conferirFormato(v, exemplo[0], `${caminho}[${i}]`));
    return;
  }
  if (formato(valor) !== 'object') return;
  const v = valor as Record<string, unknown>;
  const e = exemplo as Record<string, unknown>;
  const chaves = [...new Set([...Object.keys(v), ...Object.keys(e)])].sort();
  for (const chave of chaves) {
    if (!(chave in v)) throw new Error(`${caminho}.${chave}: falta no estado (está no estado.exemplo.json)`);
    if (!(chave in e)) throw new Error(`${caminho}.${chave}: falta no estado.exemplo.json`);
    conferirFormato(v[chave], e[chave], `${caminho}.${chave}`);
  }
}

async function preparar(): Promise<void> {
  const inicio = await recursos.reservarBloco();

  const url = urlDoBanco(bancoControle);
  recursos.marcarControle();
  await garantirBanco(url);
  await migrarControle(url);
  const config = carregarConfiguracao({
    AMBIENTE: 'teste',
    DATABASE_URL: url,
    PORTA: String(porta),
    LOG_NIVEL: process.env.E2E_LOG_NIVEL ?? 'warn',
    LOG_LEGIVEL: 'false',
    // A revogação e a desativação confirmada acontecem nas rotas; a manutenção de 5 min não entra no roteiro.
    FILA_TRABALHADOR: 'false',
    TENANCY_CACHE_MS: '0',
    CEP_CONSULTA_URL: 'desligada',
    LOGIN_LIMITE_POR_MINUTO: '1000',
    LOGIN_LIMITE_POR_CONTA_MINUTO: '1000',
  });
  // Com o controle (só o `compatibilidade.sh`), o heartbeat conhece também as tags de teste do ensaio da migração
  // (F3-B67): esta API é a "nova", que já tem no journal a migração que pediu o comando (README da API › 302).
  const tagsMigracao = new Set([
    ...tagsDoJournal(PASTA_MIGRACOES_EMPRESA),
    ...(portaControle !== null ? Object.values(TAGS_ENSAIO_MIGRACAO) : []),
  ]);
  const servicos = criarServicos(config, {
    executadoPor: 'e2e-pdv',
    tagsMigracaoEmpresa: () => tagsMigracao,
  });
  await seedControle(servicos.controle, servicos.servidores);
  await servicos.controle.pool.query(`alter sequence seq_codigo_empresa restart with ${inicio + 1}`);

  const empresa = await servicos.provisionamento.criar(
    criarEmpresaSchema.parse({
      razaoSocial: 'Ice Beer E2E Comércio de Bebidas Ltda',
      cnpj: completarCnpj(`${randomInt(10 ** 11, 10 ** 12 - 1)}`.slice(0, 12)),
      planoCodigo: 'padrao',
    }),
  );

  const { app } = await criarAplicacao(config, servicos);
  recursos.app = app;
  await app.listen(porta, '127.0.0.1');
  const base = `http://127.0.0.1:${porta}`;

  async function chamar<T>(metodo: string, rota: string, corpo?: unknown, token?: string): Promise<T> {
    const r = await fetch(`${base}${rota}`, {
      method: metodo,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const texto = await r.text();
    if (!r.ok) throw new Error(`${metodo} ${rota}: ${r.status} ${texto}`);
    return (texto ? JSON.parse(texto) : undefined) as T;
  }

  // Admin com a senha provisória trocada (o e2e do PDV entra com ela para gerar códigos, mudar preço e revogar).
  const primeiro = await chamar<{ tokenAcesso: string; trocarSenha: boolean }>('POST', '/api/auth/login', {
    codigoEmpresa: empresa.codigo,
    login: 'admin',
    senha: empresa.senhaProvisoria!,
  });
  const admin = (
    await chamar<{ tokenAcesso: string }>(
      'POST',
      '/api/auth/trocar-senha',
      { senhaAtual: empresa.senhaProvisoria!, novaSenha: SENHA_ERP },
      primeiro.tokenAcesso,
    )
  ).tokenAcesso;

  const lojaId = await criarLoja(empresa.nomeBanco, 1, 'Loja 1 - Centro');
  const caixas = await consultar<{ id: string }>(
    empresa.nomeBanco,
    `insert into caixas (loja_id, numero, descricao)
     values ($1, 1, 'Caixa 01'), ($1, 2, 'Caixa 02'), ($1, 3, 'Caixa 03'), ($1, 4, 'Caixa 04'), ($1, 5, 'Caixa 05'),
            ($1, 6, 'Caixa 06'), ($1, 7, 'Caixa 07'), ($1, 8, 'Caixa 08'), ($1, 9, 'Caixa 09'), ($1, 10, 'Caixa 10'),
            ($1, 11, 'Caixa 11'), ($1, 12, 'Caixa 12'), ($1, 13, 'Caixa 13'), ($1, 14, 'Caixa 14'),
            ($1, 15, 'Caixa 15'), ($1, 16, 'Caixa 16'), ($1, 17, 'Caixa 17'), ($1, 18, 'Caixa 18') returning id`,
    [lojaId],
  );
  // O10 do dono (D39): o piloto roda na loja "Treino" dentro da empresa real, não fiscal. O e2e confere pelo ERP que as
  // vendas dela ficam fora das consultas por padrão e aparecem com o filtro.
  await consultar(
    empresa.nomeBanco,
    "update lojas set treino = true, tipo_emissao = 'nao_fiscal' where id = $1",
    [lojaId],
  );
  // Perfil de supervisor: o e2e cancela a venda em andamento direto pelo serviço, sem a tela da liberação, e o serviço
  // confere `pdv.venda.cancelar_venda_aberta` (O6 do dono; fora do perfil do operador).
  const [operador] = await consultar<{ id: string }>(
    empresa.nomeBanco,
    `insert into usuarios (nome, login, perfil_id)
     values ($1, $2, (select id from perfis where chave_sistema = 'supervisor_caixa')) returning id`,
    [OPERADOR.nome, OPERADOR.login],
  );
  await consultar(empresa.nomeBanco, 'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $2)', [
    operador!.id,
    lojaId,
  ]);
  // O PIN pela rota do ERP (argon2id da SYNC 4.2): é ele que desce no fluxo `acesso` e o PDV verifica offline.
  await chamar('PUT', `/api/usuarios/${operador!.id}/pin`, { pin: OPERADOR.pin }, admin);

  // O gerente (perfil padrão `gerente`, com `pdv.venda.cancelar_venda_finalizada`) libera o cancelamento da venda paga.
  const [gerente] = await consultar<{ id: string }>(
    empresa.nomeBanco,
    `insert into usuarios (nome, login, perfil_id)
     values ($1, $2, (select id from perfis where chave_sistema = 'gerente')) returning id`,
    [GERENTE.nome, GERENTE.login],
  );
  await consultar(empresa.nomeBanco, 'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $2)', [
    gerente!.id,
    lojaId,
  ]);
  await chamar('PUT', `/api/usuarios/${gerente!.id}/pin`, { pin: GERENTE.pin }, admin);

  // Teste com dois caixas (F3-B70): a segunda loja, "Treino" e não fiscal como a primeira, com um caixa, o operador e o
  // gerente nela também e o estoque próprio. O vale-troca emitido no caixa da loja 1 é usado no caixa da loja 2
  // (`DoisCaixasE2ETests`); nenhum outro roteiro nem o PDV das tags antigas usa esta loja.
  const loja2Id = await criarLoja(empresa.nomeBanco, 2, 'Loja 2 - Bairro');
  await consultar(
    empresa.nomeBanco,
    "update lojas set treino = true, tipo_emissao = 'nao_fiscal' where id = $1",
    [loja2Id],
  );
  const [caixaLoja2] = await consultar<{ id: string }>(
    empresa.nomeBanco,
    "insert into caixas (loja_id, numero, descricao) values ($1, 1, 'Caixa 01') returning id",
    [loja2Id],
  );
  await consultar(
    empresa.nomeBanco,
    'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $3), ($2, $3)',
    [operador!.id, gerente!.id, loja2Id],
  );
  const [{ estoque_id: estoqueLoja2Id }] = (await consultar<{ estoque_id: string }>(
    empresa.nomeBanco,
    'select estoque_id from lojas where id = $1',
    [loja2Id],
  )) as [{ estoque_id: string }];

  const unidades = await chamar<Array<{ id: string; sigla: string }>>(
    'GET',
    '/api/referencias/unidades',
    undefined,
    admin,
  );
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const fd = unidades.find((u) => u.sigla === 'FD')!.id;
  const kg = unidades.find((u) => u.sigla === 'KG')!.id;
  const criarProduto = async (corpo: Record<string, unknown>) =>
    (
      await chamar<{ id: string }>(
        'POST',
        '/api/produtos',
        { unidadeId: un, ncm: '2203.00.00', precoCusto: '1', ...corpo },
        admin,
      )
    ).id;
  const produto = {
    id: await criarProduto({
      nome: PRODUTO.nome,
      precoVenda: PRODUTO.preco,
      codigosBarras: [{ codigo: PRODUTO.ean, principal: true }],
    }),
  };

  // Catálogo do caixa da Ice Beer (Fase 1C, C13): lata com o fardo de 12 pelo DUN, retornável com o casco e o combo.
  const lata = { ean: gtin('789199101300'), dun: gtin('1789199101300') };
  const lataId = await criarProduto({
    nome: 'CERV SKOL LT 350ML',
    precoVenda: '3.49',
    precoCusto: '2',
    codigosBarras: [
      { codigo: lata.ean, principal: true },
      { codigo: lata.dun, unidadeId: fd, fator: '12' },
    ],
  });
  const cascoId = await criarProduto({ nome: 'CASCO 600ML', tipo: 'vasilhame', precoVenda: '2.50' });
  const retornavel = { ean: gtin('789114910400') };
  const retornavelId = await criarProduto({
    nome: 'CERV ORIGINAL 600ML RET',
    precoVenda: '9.90',
    precoCusto: '4',
    vasilhameProdutoId: cascoId,
    vasilhameQuantidade: 1,
    codigosBarras: [{ codigo: retornavel.ean, principal: true }],
  });
  const whisky = await criarProduto({ nome: 'WHISKY 1L', precoVenda: '99.90', precoCusto: '60' });
  const redBull = await criarProduto({
    nome: 'ENERGETICO RED BULL 2L',
    precoVenda: '24.90',
    precoCusto: '10',
  });
  const monster = await criarProduto({
    nome: 'ENERGETICO MONSTER 2L',
    precoVenda: '24.90',
    precoCusto: '12',
  });
  const gelo = await criarProduto({ nome: 'GELO DE COCO', precoVenda: '4.50', precoCusto: '1' });
  const combo = { ean: gtin('789000013130') };
  const comboId = await criarProduto({
    nome: 'COMBO DE WHISKY 1L',
    tipo: 'kit',
    precoVenda: '129.90',
    codigosBarras: [{ codigo: combo.ean, principal: true }],
    componentes: [
      { tipo: 'kit', componenteId: whisky, quantidade: '1' },
      {
        tipo: 'kit',
        componenteId: redBull,
        quantidade: '1',
        rotuloPosicao: 'Energético 2L',
        permiteSubstituicao: true,
        alternativas: [{ produtoId: monster, acrescimo: '2,00' }],
      },
      { tipo: 'kit', componenteId: gelo, quantidade: '2' },
    ],
  });

  // Saldo inicial por um acerto de Entrada efetivado (o caixa vende sem o aviso de estoque, O15).
  const [{ estoque_id: estoqueId }] = (await consultar<{ estoque_id: string }>(
    empresa.nomeBanco,
    'select estoque_id from lojas where id = $1',
    [lojaId],
  )) as [{ estoque_id: string }];
  const acerto = await chamar<{ id: string; versao: number }>(
    'POST',
    '/api/acertos',
    {
      estoqueId,
      tipoAjuste: 'entrada',
      dataContagem: new Date(Date.now() - 3_600_000).toISOString(),
      motivo: 'Saldo inicial do e2e',
      itens: [lataId, retornavelId, cascoId, whisky, redBull, monster, gelo].map((produtoId) => ({
        produtoId,
        quantidade: '5000',
        custoUnitario: '2',
      })),
    },
    admin,
  );
  const lido = await chamar<{ versao: number }>('GET', `/api/acertos/${acerto.id}`, undefined, admin);
  await chamar('POST', `/api/acertos/${acerto.id}/efetivar`, { versao: lido.versao }, admin);

  // Fase 3 (F3-B7): uma linha de cada tabela nova dos fluxos `catalogo` (promoção inativa, que nenhum caixa aplica),
  // `pessoas` (vale; e o alias do cadastro rápido juntado, F3-B37) e `operacao` (orçamento com item), para o PDV desta
  // árvore gravá-las e o PDV instalado (tags antigas, `compatibilidade.sh`) descartá-las com o cursor avançando. Desde o
  // PR-25 (F3-B45), também o status de uma venda do caixa 01 com devolução parcial (`vendas_status_pdv`, de uma venda e
  // um terminal revogado inventados).
  const fase3 = await semearFase3(empresa.nomeBanco, lojaId, produto.id, cascoId, caixas[0]!.id);
  // A promoção pelo cadastro do ERP (F3-B34), inativa: desce ao SQLite do caixa e não mexe no roteiro.
  await chamar(
    'POST',
    '/api/promocoes',
    {
      nome: 'E2E LEVE 3 PAGUE 2',
      tipo: 'leve_pague',
      parametros: { leve: 3, pague: 2 },
      lojas: [lojaId],
      ativo: false,
      itens: [{ produtoId: produto.id }],
    },
    admin,
  );

  // Ensaio da release R3 (F3-B30; plano da Fase 3 › F3-B30): uma venda do PDV desta árvore que junta complemento, lote,
  // etiqueta de balança, peso digitado, gelada, o F8 (atacado) e o vendedor, gravada na v2 do `venda.finalizada`. Os
  // produtos pelo ERP (as mesmas validações da tela); o grupo de complementos, o lote e o vendedor por SQL, como a
  // integração. Inventados e só usados pelo `ReleaseR3E2ETests` (o PDV das tags antigas não os vende).
  const r3 = {
    lata: { ean: gtin('789199103000') },
    porcao: { ean: gtin('789199103001') },
    iogurte: { ean: gtin('789199103002'), lote: 'L-E2E-R3' },
    queijo: { ean: gtin('789199103003'), plu: 123, etiqueta: gtin('200123001590') },
  };
  const lataR3 = await criarProduto({
    nome: 'CERV R3 LT 350ML',
    precoVenda: '5.00',
    precoAtacado: '4.50',
    precoCusto: '2',
    codigosBarras: [{ codigo: r3.lata.ean, principal: true }],
    lojas: [{ lojaId, acrescimoGelada: '1.00' }],
  });
  const porcao = await criarProduto({
    nome: 'PORCAO FRITAS R3',
    tipo: 'com_complementos',
    precoVenda: '25.00',
    precoCusto: '8',
    codigosBarras: [{ codigo: r3.porcao.ean, principal: true }],
  });
  const molho = await criarProduto({ nome: 'MOLHO BARBECUE R3', tipo: 'materia_prima', precoCusto: '0.40' });
  const iogurte = await criarProduto({
    nome: 'IOGURTE NATURAL R3 170G',
    precoVenda: '3.50',
    solicitaLotePdv: true,
    codigosBarras: [{ codigo: r3.iogurte.ean, principal: true }],
  });
  const queijo = await criarProduto({
    nome: 'QUEIJO COALHO R3 KG',
    unidadeId: kg,
    permiteFracao: true,
    precoVenda: '39.90',
    precoCusto: '20',
    balancaTipo: 'peso',
    balancaPlu: r3.queijo.plu,
    codigosBarras: [{ codigo: r3.queijo.ean, principal: true }],
  });
  const vendedor = await semearR3(empresa.nomeBanco, lojaId, estoqueId, {
    porcao,
    molho,
    iogurte,
    lote: r3.iogurte.lote,
  });
  const acertoR3 = await chamar<{ id: string }>(
    'POST',
    '/api/acertos',
    {
      estoqueId,
      tipoAjuste: 'entrada',
      dataContagem: new Date(Date.now() - 3_600_000).toISOString(),
      motivo: 'Saldo inicial do ensaio da R3',
      itens: [lataR3, porcao, molho, queijo].map((produtoId) => ({
        produtoId,
        quantidade: '5000',
        custoUnitario: '2',
      })),
    },
    admin,
  );
  const lidoR3 = await chamar<{ versao: number }>('GET', `/api/acertos/${acertoR3.id}`, undefined, admin);
  await chamar('POST', `/api/acertos/${acertoR3.id}/efetivar`, { versao: lidoR3.versao }, admin);

  // Ensaio da release R4 (F3-B53; plano da Fase 3 › F3-B53): promoção, cliente novo, comodato, vale, troca e a baixa
  // interna com o cancelamento dela, pelo PDV desta árvore no sétimo caixa (`ReleaseR4E2ETests`). Tudo pelas rotas do
  // ERP, antes de qualquer terminal ativo: a trava por versão (F3-B12 nas chaves, F3-B51 na forma) não tem caixa abaixo
  // da 0.15.0 para recusar. O PDV instalado das tags antigas (matriz de compatibilidade) recebe no pull as duas chaves e a
  // forma "Avarias" ativa ao lado da "Baixas de utilização em loja" inativa, e não usa nada disso: a 0.13.0 e a 0.14.x
  // escondem a forma `consumo_interno` e a `vale` e não conhecem as chaves. A promoção ativa da lata, o próprio ensaio a
  // cria pelo ERP: o e2e das tags (0.14.x) confere uma promoção só no espelho, a inativa do `semearFase3`.
  const r4 = await prepararR4(chamar, admin, { lojaId, estoqueId, gtin, criarProduto });

  // Ensaio da release R5 (F3-B65; plano da Fase 3 › F3-B65): o orçamento do ERP importado no caixa (F9 e ORC + código),
  // pelo PDV desta árvore no oitavo caixa (`ReleaseR5E2ETests`, que cria os orçamentos dele pelo ERP). A chave
  // `pdv.orcamento_pdv` liga antes de qualquer terminal, pela rota do ERP (só avisa: o F9 do PDV instalado abaixo da
  // 0.16.0 bipa, e a matriz confere que ele segue vendendo); a `vendas.solicita_id_orcamento` fica desligada (a pergunta
  // abriria em toda venda dos outros roteiros). Os orçamentos nos outros estados entram depois (`vigiarOrcamentosR5`).
  await chamar('PUT', '/api/configuracoes', { valores: { 'pdv.orcamento_pdv': true } }, admin);

  // O financeiro da venda (F4-B15b; plano da Fase 4 › F4-B15b, "a matriz de compatibilidade inteira"): a integração
  // ligada antes de qualquer terminal, com o cadastro conferido, para o PDV desta árvore e o das tags venderem com
  // ela e o `conferir-compatibilidade.ts` conferir que as contas nasceram (`ligarFinanceiro`).
  await ligarFinanceiro(chamar, admin, empresa.nomeBanco, [lojaId, loja2Id]);

  const estado = {
    api: `${base}/`,
    codigoEmpresa: empresa.codigo,
    erp: { login: 'admin', senha: SENHA_ERP },
    operador: { login: OPERADOR.login, pin: OPERADOR.pin, nome: OPERADOR.nome },
    gerente: { login: GERENTE.login, pin: GERENTE.pin, nome: GERENTE.nome },
    lojaId,
    estoqueId,
    caixas: caixas.map((c) => c.id),
    produto: { id: produto.id, ean: PRODUTO.ean, preco: PRODUTO.preco },
    catalogo: {
      lata: { id: lataId, ean: lata.ean, dun: lata.dun },
      retornavel: { id: retornavelId, ean: retornavel.ean },
      casco: { id: cascoId },
      combo: { id: comboId, ean: combo.ean },
      componentesCombo: [whisky, redBull, gelo],
    },
    r3: {
      lata: { id: lataR3, ean: r3.lata.ean },
      porcao: { id: porcao, ean: r3.porcao.ean },
      molho: { id: molho },
      iogurte: { id: iogurte, ean: r3.iogurte.ean, lote: r3.iogurte.lote },
      queijo: { id: queijo, ean: r3.queijo.ean, etiqueta: r3.queijo.etiqueta },
      vendedor,
    },
    r4,
    doisCaixas: {
      loja2: { lojaId: loja2Id, estoqueId: estoqueLoja2Id, caixas: [caixaLoja2!.id] },
      cpfCliente: CPF_DOIS_CAIXAS,
      conexaoBanco: conexaoNpgsql(urlDoBanco(empresa.nomeBanco)),
    },
    bancoControle,
    nomeBanco: empresa.nomeBanco,
  };
  conferirFormato(
    estado,
    JSON.parse(readFileSync(new URL('./estado.exemplo.json', import.meta.url), 'utf8')) as unknown,
  );
  if (portaControle !== null) {
    // O ensaio do banco restaurado (F3-B71, F3-Q50): a API parada é a aplicação Nest fechada (o caixa vê a conexão
    // recusada) e de volta com os mesmos serviços, na mesma porta; o processo e os bancos ficam (README da API › 297).
    // A porta ocupada (ou inválida) falha aqui, antes do estado: o preparo é desfeito e o script vê a API não pronta.
    if (!Number.isInteger(portaControle) || portaControle <= 0) {
      throw new Error(`E2E_PORTA_CONTROLE inválida: ${process.env.E2E_PORTA_CONTROLE}`);
    }
    controleRestauracao = await iniciarControleRestauracao({
      porta: portaControle,
      codigoEmpresa: empresa.codigo,
      nomeBanco: empresa.nomeBanco,
      bancoControle,
      servicos,
      produtoId: produto.id,
      pararApi: async () => {
        await recursos.app?.close();
        recursos.app = null;
      },
      subirApi: async () => {
        const { app: nova } = await criarAplicacao(config, servicos);
        recursos.app = nova;
        await nova.listen(porta, '127.0.0.1');
      },
      emManutencao: (sim) => {
        emManutencao = sim;
      },
    });
  }
  writeFileSync(estadoArquivo, JSON.stringify(estado, null, 2));
  vigiarOrcamentosR5(empresa.nomeBanco, { lojaId, produtoId: produto.id, caixaId: caixas[0]!.id, ...fase3 });
  console.log(`e2e PDV: API em ${base}, empresa ${empresa.codigo}; estado em ${estadoArquivo}`);
}

/**
 * Linhas da Fase 3 que descem (F3-B7) e ainda não têm tela, inventadas e inofensivas ao roteiro: vale, orçamento e (F3-B37)
 * um cliente com um alias `mesclada_cpf` em `pessoas_aliases`, o que a nuvem grava quando junta o cadastro rápido do
 * caixa a um cliente que já existe: o PDV instalado tem de receber o alias no fluxo `pessoas` sem quebrar. Desde o
 * F3-B39, um cliente de comodato (2 cascos emprestados numa venda inventada, com o saldo e a relevância `comodato` de
 * loja nula que a nuvem mantém): o PDV instalado recebe o saldo de cascos e o motivo novo (o espelho não tem CHECK).
 * Desde o PR-25, a venda do caixa 01 com devolução parcial em `vendas_status_pdv`.
 */
async function semearFase3(
  banco: string,
  lojaId: string,
  produtoId: string,
  cascoId: string,
  caixaId: string,
): Promise<{ terminalAntigo: string; vendaTrocada: string }> {
  const [{ id: admin }] = (await consultar<{ id: string }>(
    banco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  await consultar(
    banco,
    `insert into vales (codigo, tipo, loja_emissao_id, valor_original, saldo, validade, origem_tipo, emitido_em, emitido_por_id)
     values ($3, 'vale_compra', $1, '20.00', '20.00', current_date + 90, 'manual', now(), $2)`,
    // Loja 1, caixa 00 (o vale emitido pelo ERP, SYNC 13.4), com o DV certo.
    [lojaId, admin, montarCodigoVale(1, 0, 1)],
  );
  // PR-25 (F3-B45): o vale com saldo negativo e o cancelado **não** entram aqui: o e2e do PDV instalado (0.14.0) e o
  // desta árvore conferem um vale só no espelho depois da carga inicial (`PontaAPontaTests`). O espelho dos vales não
  // tem CHECK de saldo nem de status (o `AplicadorPullTests` aplica o vale de saldo negativo no PDV).
  // O status de uma venda do caixa 01 trocada em parte (`devolucao = 'parcial'`, MD 3.11.9): a projeção desce ao PDV do
  // caixa no fluxo `operacao`. A venda (número alto, fora da sequência do roteiro e sem sessão, então fora das consultas
  // do e2e) e o terminal revogado que a fez são inventados: a ativação do roteiro só olha os terminais do controle.
  const [{ id: terminalAntigo }] = (await consultar<{ id: string }>(
    banco,
    `insert into terminais (loja_id, caixa_id, descricao, status, ativado_em, revogado_em)
     values ($1, $2, 'PC antigo (e2e)', 'revogado', now() - interval '30 days', now() - interval '20 days') returning id`,
    [lojaId, caixaId],
  )) as [{ id: string }];
  const [{ id: vendaTrocada }] = (await consultar<{ id: string }>(
    banco,
    `insert into vendas (numero, numero_exibicao, loja_id, caixa_id, numero_caixa, terminal_id, tipo, status, devolucao,
                         operador_id, qtd_itens, subtotal_bruto, total, iniciada_em, finalizada_em, dia_operacional)
     values (900000001, 'L01-C01-900000001', $1, $2, 1, $3, 'pdv', 'finalizada', 'parcial', $4, 1, '9.98', '9.98',
             now() - interval '25 days', now() - interval '25 days', current_date - 25) returning id`,
    [lojaId, caixaId, terminalAntigo, admin],
  )) as [{ id: string }];
  await consultar(
    banco,
    `insert into vendas_status_pdv (id, caixa_id, terminal_id, status, status_fiscal, devolucao)
     values ($1, $2, $3, 'finalizada', 'nao_aplicavel', 'parcial')`,
    [vendaTrocada, caixaId, terminalAntigo],
  );
  const [{ id: orcamento }] = (await consultar<{ id: string }>(
    banco,
    "insert into orcamentos (loja_id, nome, subtotal_bruto, total) values ($1, 'BAR E2E', '49.90', '49.90') returning id",
    [lojaId],
  )) as [{ id: string }];
  await consultar(
    banco,
    `insert into itens_orcamento (orcamento_id, sequencia, produto_id, descricao, unidade, quantidade, preco_unitario, valor_total)
     values ($1, 1, $2, 'CERV BRAHMA LT 350ML', 'UN', '10.000', '4.9900', '49.90')`,
    [orcamento, produtoId],
  );
  // CPF de teste inventado; o alias aponta um id local que nenhum caixa gerou (o PDV o grava sem FK).
  const [{ id: cliente }] = (await consultar<{ id: string }>(
    banco,
    "insert into pessoas (tipo, nome, cpf_cnpj, busca) values ('PF', 'CLIENTE JUNTADO E2E', '52998224725', 'cliente juntado e2e 52998224725') returning id",
  )) as [{ id: string }];
  await consultar(banco, "insert into pessoas_categorias (pessoa_id, categoria) values ($1, 'cliente')", [
    cliente,
  ]);
  await consultar(
    banco,
    "insert into pessoas_aliases (alias_id, pessoa_id, motivo) values ('01a1876f-9033-7e02-b8db-0672f42d47cc', $1, 'mesclada_cpf')",
    [cliente],
  );
  // F3-B39: o comodato como a nuvem grava (o lançamento, o saldo pela soma e a relevância), sem venda de verdade: o
  // `documento_id` não tem FK. A relevância nova toca a pessoa depois (a linha sobe acima do cursor do caixa).
  const [{ id: devedor }] = (await consultar<{ id: string }>(
    banco,
    "insert into pessoas (tipo, nome, busca) values ('PF', 'CLIENTE COMODATO E2E', 'cliente comodato e2e') returning id",
  )) as [{ id: string }];
  await consultar(banco, "insert into pessoas_categorias (pessoa_id, categoria) values ($1, 'cliente')", [
    devedor,
  ]);
  await consultar(
    banco,
    `insert into movimentos_comodato (pessoa_id, produto_vasilhame_id, loja_id, quantidade, tipo, documento_tipo,
                                      documento_id, operador_id, ocorrido_em)
     values ($1, $2, $3, 2, 'emprestimo', 'venda', '01a1876f-9033-7e02-b8db-0672f42d47dd', $4, now())`,
    [devedor, cascoId, lojaId, admin],
  );
  await consultar(
    banco,
    'insert into saldos_vasilhame_pessoas (pessoa_id, produto_vasilhame_id, quantidade) values ($1, $2, 2)',
    [devedor, cascoId],
  );
  await consultar(
    banco,
    "insert into pessoas_relevancia_loja (pessoa_id, loja_id, motivo, ultima_ocorrencia_em) values ($1, null, 'comodato', now())",
    [devedor],
  );
  return { terminalAntigo, vendaTrocada };
}

/**
 * Release R5 (F3-B65; padrões da Fase 3 › matriz de compatibilidade): o orçamento reservado (por 2 h, pelo terminal
 * revogado inventado do `semearFase3`), o convertido (na venda trocada inventada) e o excluído, um item cada, na loja do
 * roteiro, ao lado do aberto do `semearFase3`. Entram só quando o primeiro terminal do caixa 01 (`PontaAPontaTests`) entra
 * em desativação, depois de ele conferir o orçamento único no espelho (o e2e das tags 0.14.x e 0.15.0 lê um orçamento só):
 * o segundo terminal do caixa 01 e os roteiros seguintes os puxam, e o `conferir-compatibilidade.ts` exige que algum
 * terminal da versão passe deles. A espera consulta o banco a cada 250 ms (o PDV leva segundos do aviso de desativação à
 * confirmação, e o terminal seguinte só ativa depois dela) e para depois de semear.
 */
function vigiarOrcamentosR5(
  banco: string,
  c: { lojaId: string; produtoId: string; caixaId: string; terminalAntigo: string; vendaTrocada: string },
): void {
  let ocupado = false;
  const vigia = setInterval(() => {
    if (ocupado || emManutencao) return;
    ocupado = true;
    void (async () => {
      const [primeiro] = await consultar<{ id: string }>(
        banco,
        `select id from terminais where caixa_id = $1 and id <> $2 and status in ('desativando', 'revogado') limit 1`,
        [c.caixaId, c.terminalAntigo],
      );
      if (!primeiro) return;
      clearInterval(vigia);
      await semearOrcamentosR5(banco, c);
      console.log('e2e PDV: orçamentos reservado, convertido e excluído semeados (release R5)');
    })()
      .catch((e: unknown) => {
        clearInterval(vigia);
        console.error('e2e PDV: falha ao semear os orçamentos da R5', e);
      })
      .finally(() => {
        ocupado = false;
      });
  }, 250);
  vigia.unref();
}

async function semearOrcamentosR5(
  banco: string,
  c: { lojaId: string; produtoId: string; terminalAntigo: string; vendaTrocada: string },
): Promise<void> {
  const linhas = await consultar<{ id: string; excluido: boolean }>(
    banco,
    `insert into orcamentos (loja_id, nome, subtotal_bruto, total, status, reservado_terminal_id, reservado_ate, venda_id,
                             convertido_em, excluido_em)
     values ($1, 'BAR E2E RESERVADO', '9.98', '9.98', 'aberto', $2, now() + interval '2 hours', null, null, null),
            ($1, 'BAR E2E CONVERTIDO', '9.98', '9.98', 'convertido', null, null, $3, now(), null),
            ($1, 'BAR E2E EXCLUIDO', '9.98', '9.98', 'aberto', null, null, null, null, now())
     returning id, excluido_em is not null as excluido`,
    [c.lojaId, c.terminalAntigo, c.vendaTrocada],
  );
  for (const { id, excluido } of linhas) {
    // O item do excluído sai junto, como no `DELETE /orcamentos/:id`.
    await consultar(
      banco,
      `insert into itens_orcamento (orcamento_id, sequencia, produto_id, descricao, unidade, quantidade, preco_unitario,
                                    valor_total, excluido_em)
       values ($1, 1, $2, 'CERV BRAHMA LT 350ML', 'UN', '2.000', '4.9900', '9.98', case when $3 then now() end)`,
      [id, c.produtoId, excluido],
    );
  }
}

/**
 * O resto do catálogo do ensaio da R3 (F3-B30), por SQL como a integração: o grupo "Molhos" da porção (obrigatório, uma
 * opção: o barbecue vinculado, com baixa de 1 por porção e R$ 2,00 a mais), o lote do iogurte (sem validade vencida: a
 * lista do caixa oferece só ele) e o vendedor da loja, com a comissão de 2% (sem PIN: só aparece no F7).
 */
async function semearR3(
  banco: string,
  lojaId: string,
  estoqueId: string,
  r3: { porcao: string; molho: string; iogurte: string; lote: string },
): Promise<{ id: string; nome: string }> {
  const [{ id: grupo }] = (await consultar<{ id: string }>(
    banco,
    `insert into produtos_grupos_complementos (produto_id, nome, minimo, maximo, obrigatorio)
     values ($1, 'Molhos', 1, 1, true) returning id`,
    [r3.porcao],
  )) as [{ id: string }];
  await consultar(
    banco,
    `insert into produtos_complementos (grupo_id, produto_id, preco_adicional, baixa_estoque, quantidade_baixa, ordem)
     values ($1, $2, '2.0000', true, '1.000', 1)`,
    [grupo, r3.molho],
  );
  await consultar(
    banco,
    'insert into produtos_lotes (produto_id, lote, validade, estoque_id) values ($1, $2, current_date + 60, $3)',
    [r3.iogurte, r3.lote, estoqueId],
  );
  const nome = 'JOAO VENDEDOR R3';
  const [{ id }] = (await consultar<{ id: string }>(
    banco,
    `insert into usuarios (nome, login, perfil_id, vendedor, comissao_pct)
     values ($1, 'vendedor_r3', (select id from perfis where chave_sistema = 'vendedor'), true, '2.0000') returning id`,
    [nome],
  )) as [{ id: string }];
  await consultar(banco, 'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $2)', [id, lojaId]);
  return { id, nome };
}

type Chamar = <T>(metodo: string, rota: string, corpo?: unknown, token?: string) => Promise<T>;

/**
 * A integração do financeiro ligada no e2e (F4-B15b; README da API › decisão 323), com o checklist do cadastro que o
 * dono confere antes de ligar: a "Caixa – loja" das duas lojas (o `criarLoja` entra direto no banco, sem a pós-migração
 * que a cria, F4-B5), o plano "Vendas no PDV" nas formas sem plano (a "Avarias" já vem com o dela do seed) e uma conta
 * corrente nas que não têm (a adquirente no cartão e no vale-alimentação, a conta do banco nas outras; a forma `vale`
 * e a baixa interna não lançam com conta). A consolidação das quitadas vem de `E2E_CONSOLIDACAO` (`por_sessao`, o
 * padrão do produto, ou `por_venda`; antes de ligar: depois ela congela): com `por_venda`, o dinheiro gera a conta
 * quitada na "Caixa – loja" a cada venda; com `por_sessao` (F4-B16), o fechamento do caixa gera a conta da sessão por
 * forma, e a revogação e a substituição do terminal, a da sessão que fecham. O `compatibilidade.sh` alterna as duas pelas
 * tags, e o PDV das tags mais antigas, que só vende em dinheiro, exercita as duas. A conta de destino da sangria de cada
 * loja (um "Cofre", F4-Q3 = D296) faz a abertura, a sangria, o reforço e a sangria do fechamento virarem transferências
 * com a "Caixa – loja". A quebra automática (`financeiro.lanca_quebra_automatica`, F4-B18) fica no padrão, desligada:
 * o `caixa.fechado` com diferença não lança, e a quebra/sobra só nasce da conferência do ERP, que o e2e não faz. As
 * chaves da empresa pela rota do ERP, como o dono faria (a do destino, por loja, direto no
 * banco: a rota a confere igual); a ligada desce ao caixa (o PDV instalado ignora a chave que não conhece). Com o
 * cadastro completo, nenhuma venda, sessão ou movimento do e2e fica pendente.
 */
async function ligarFinanceiro(chamar: Chamar, admin: string, banco: string, lojas: string[]): Promise<void> {
  const consolidacao = process.env.E2E_CONSOLIDACAO || 'por_sessao';
  if (consolidacao !== 'por_sessao' && consolidacao !== 'por_venda')
    throw new Error(`E2E_CONSOLIDACAO inválida: ${consolidacao} (por_sessao ou por_venda)`);
  for (const [n, loja] of lojas.entries())
    await consultar(
      banco,
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       select $1, 'caixa', $2::uuid, '2020-01-01', 'caixa_loja:' || $2::text
        where not exists (select 1 from contas_correntes where chave_sistema = 'caixa_loja:' || $2::text)`,
      [`Caixa – Loja ${n + 1}`, loja],
    );
  const conta = async (descricao: string, tipo: string) =>
    (
      (await consultar<{ id: string }>(
        banco,
        `insert into contas_correntes (descricao, tipo, banco_codigo, data_saldo)
         values ($1, $2, '001', '2020-01-01') returning id`,
        [descricao, tipo],
      )) as [{ id: string }]
    )[0].id;
  const adquirente = await conta('Adquirente do e2e', 'adquirente');
  const bancoE2e = await conta('Banco do e2e', 'conta_corrente');
  await consultar(
    banco,
    `update formas_pagamento
        set plano_contas_id = (select id from planos_contas where chave_sistema = 'vendas_pdv' and excluido_em is null)
      where plano_contas_id is null and excluido_em is null`,
  );
  await consultar(
    banco,
    `update formas_pagamento
        set conta_corrente_id = case when tipo_forma in ('cartao_credito', 'cartao_debito', 'vale_alimentacao',
                                                         'vale_refeicao') then $1::uuid else $2::uuid end
      where conta_corrente_id is null and excluido_em is null and tipo_forma not in ('vale', 'consumo_interno')`,
    [adquirente, bancoE2e],
  );
  for (const [n, loja] of lojas.entries()) {
    const [cofre] = (await consultar<{ id: string }>(
      banco,
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo)
       values ($1, 'caixa', $2, '2020-01-01') returning id`,
      [`Cofre da Loja ${n + 1}`, loja],
    )) as [{ id: string }];
    await consultar(
      banco,
      `insert into configuracoes (escopo, loja_id, chave, valor)
       values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))`,
      [loja, cofre.id],
    );
  }
  await chamar(
    'PUT',
    '/api/configuracoes',
    { valores: { 'financeiro.consolidar_vendas_quitadas': consolidacao } },
    admin,
  );
  await chamar('PUT', '/api/configuracoes', { valores: { [CHAVE_INTEGRACAO_LIGADA]: true } }, admin);
}

/**
 * O catálogo e as chaves do ensaio da R4 (F3-B53), pelas rotas do ERP: a lata "CERV R4" (R$ 6,00, com o saldo para a
 * venda, a troca e a baixa; o "leve 3 pague 2" ativo dela o ensaio cria), `pdv.promocoes` e `pdv.vasilhame_comodato`
 * ligadas na empresa e a forma "Avarias" (`consumo_interno`, do seed) ativa. O CPF do cliente novo (de teste, inventado)
 * é o que o caixa cadastra pelo F5 › Ins: nenhuma pessoa da nuvem o tem.
 */
async function prepararR4(
  chamar: Chamar,
  admin: string,
  c: {
    lojaId: string;
    estoqueId: string;
    gtin: (base: string) => string;
    criarProduto: (corpo: Record<string, unknown>) => Promise<string>;
  },
): Promise<{ lata: { id: string; ean: string }; formaBaixa: { id: string }; cpfClienteNovo: string }> {
  const ean = c.gtin('789199104000');
  const lata = await c.criarProduto({
    nome: 'CERV R4 LT 350ML',
    precoVenda: '6.00',
    precoCusto: '2',
    codigosBarras: [{ codigo: ean, principal: true }],
  });
  await chamar(
    'PUT',
    '/api/configuracoes',
    { valores: { 'pdv.promocoes': true, 'pdv.vasilhame_comodato': true } },
    admin,
  );
  const formas = await chamar<{ itens: Array<{ id: string; descricao: string; tipoForma: string }> }>(
    'GET',
    '/api/formas-pagamento?tamanho=todos&situacao=inativos',
    undefined,
    admin,
  );
  const avarias = formas.itens.find((f) => f.tipoForma === 'consumo_interno' && f.descricao === 'Avarias');
  if (!avarias) throw new Error('e2e PDV: a forma "Avarias" do seed não existe');
  const {
    id: _i,
    criadoEm: _c,
    atualizadoEm: _a,
    atualizadoPorNome: _n,
    senhaLiberacaoDefinida: _s,
    usadaEmVenda: _u,
    ...corpo
  } = await chamar<Record<string, unknown>>('GET', `/api/formas-pagamento/${avarias.id}`, undefined, admin);
  await chamar('PUT', `/api/formas-pagamento/${avarias.id}`, { ...corpo, ativa: true }, admin);
  const acerto = await chamar<{ id: string }>(
    'POST',
    '/api/acertos',
    {
      estoqueId: c.estoqueId,
      tipoAjuste: 'entrada',
      dataContagem: new Date(Date.now() - 3_600_000).toISOString(),
      motivo: 'Saldo inicial do ensaio da R4',
      itens: [{ produtoId: lata, quantidade: '5000', custoUnitario: '2' }],
    },
    admin,
  );
  const lido = await chamar<{ versao: number }>('GET', `/api/acertos/${acerto.id}`, undefined, admin);
  await chamar('POST', `/api/acertos/${acerto.id}/efetivar`, { versao: lido.versao }, admin);
  return { lata: { id: lata, ean }, formaBaixa: { id: avarias.id }, cpfClienteNovo: '39053344705' };
}

let encerrando = false;
async function encerrar(codigo: number): Promise<void> {
  if (encerrando) return;
  encerrando = true;
  try {
    await limpar();
  } catch (e) {
    console.error('e2e PDV: falha ao apagar os bancos (use pnpm --filter api test:limpar):', e);
    codigo = codigo || 1;
  }
  process.exit(codigo);
}
process.on('SIGINT', () => void encerrar(0));
process.on('SIGTERM', () => void encerrar(0));

try {
  await preparar();
} catch (e) {
  // Preparo que falha no meio (provisionamento, login, produto, porta ocupada): nada fica para trás no Postgres.
  console.error('e2e PDV: o preparo falhou; apagando o que foi criado.', e);
  await encerrar(1);
}
