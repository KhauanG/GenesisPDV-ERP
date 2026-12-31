/**
 * Importação das contas em aberto por planilha (Fase 4, F4-B11; F4-Q14 = D307; README da API › decisão 318), com a
 * fila pg-boss e o S3 em memória, numa planilha **inventada** (pessoas e CPF/CNPJ de teste): prévia com os erros por
 * linha (pessoa desconhecida, valor pago maior que o valor, data inválida, forma de consumo interno) sem gravar nada,
 * confirmação em tarefa, contas com origem `importacao` e a chave do arquivo + linha, o já pago como baixa sem dinheiro,
 * o crédito das pessoas refeito e descendo ao caixa (pull), a reimportação do mesmo arquivo sem duplicar, o mesmo
 * conteúdo salvo de novo recusado pela linha, a permissão por tipo de linha, o pagamento parcial antes do vencimento
 * sem a coluna do lançamento e a falha na gravação (gatilhos do teste): a linha que falha volta ao savepoint e a outra
 * do lote entra; o lote que falha inteiro vira erro e os seguintes continuam.
 */
import { setTimeout as esperar } from 'node:timers/promises';
import { respostaPullSchema } from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ativarTerminal, cabecalhos, type TerminalCarga } from '../carga/terminal-carga.js';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import { iniciarS3Falso, type S3Falso } from './s3-falso.js';

// Muitas prévias seguidas do mesmo usuário (o limite real é 10/min, IMPORTACAO_PREVIAS_POR_MINUTO).
process.env.IMPORTACAO_PREVIAS_POR_MINUTO = '1000';
// Lotes pequenos: a planilha do teste passa por mais de um lote (e o crédito é refeito no fim de cada um).
process.env.IMPORTACAO_CONTAS_POR_LOTE = '2';

let amb: Ambiente;
let emp: EmpresaTeste;
let s3: S3Falso | null = null;
let admin: string;
let soPagar: string;
let semContas: string;
let lojaId: string;
let maria: string;
let joao: string;
let fornecedor: string;
let jose: string;
let terminal: TerminalCarga;
let hoje: string;
let csv: string;
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

const umaLinha = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await consultar<T>(emp.nomeBanco, sql, params))[0]!;

/** `dd/mm/aaaa` a `n` dias de hoje (no fuso da empresa). */
const dia = (n: number) =>
  new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10)
    .split('-')
    .reverse()
    .join('/');
const iso = (n: number) => dia(n).split('/').reverse().join('-');

async function perfil(chave: string, permissoes: string[]): Promise<void> {
  const { id } = await umaLinha<{ id: string }>(
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
    [chave, 'teste'],
  );
  for (const p of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      id,
      p,
    ]);
}

const novaPessoa = async (nome: string, doc: string) =>
  (
    await umaLinha<{ id: string }>(
      `insert into pessoas (nome, tipo, cpf_cnpj, busca)
       values ($1::text, $3, $2, lower(fn_unaccent($1::text))) returning id`,
      [nome, doc, doc.length > 11 ? 'PJ' : 'PF'],
    )
  ).id;

beforeAll(async () => {
  const s3Real = process.env.ARMAZENAMENTO_TESTE_URL;
  if (!s3Real) s3 = await iniciarS3Falso();
  amb = await criarAmbiente({
    env: {
      FILA_TRABALHADOR: 'true',
      ARMAZENAMENTO_ENDPOINT: s3Real ?? s3!.url,
      ARMAZENAMENTO_BUCKET: `genesis-teste-impcontas-${Date.now()}`,
    },
  });
  await amb.servicos.armazenamento.garantirBucket();
  await amb.servicos.fila.iniciar();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  lojaId = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Teste');
  hoje = (await umaLinha<{ d: string }>("select (now() at time zone 'America/Sao_Paulo')::date::text as d"))
    .d;
  maria = await novaPessoa('MARIA TESTE DA SILVA', '52998224725');
  joao = await novaPessoa('JOAO TESTE SOUZA', '11144477735');
  fornecedor = await novaPessoa('DISTRIBUIDORA TESTE LTDA', '11222333000181');
  // O CPF de teste que começa com zero (na planilha, sem o zero da frente, como o Excel deixa a célula numérica).
  jose = await novaPessoa('JOSE TESTE ZERO', '01234567890');
  await perfil('so_pagar', ['contas_pagar.ver', 'contas_pagar.criar']);
  await perfil('sem_contas', ['contas_receber.ver', 'pessoas.ver']);
  await criarUsuario(emp.nomeBanco, { login: 'sopagar', perfil: 'so_pagar', lojas: [lojaId] });
  await criarUsuario(emp.nomeBanco, { login: 'semcontas', perfil: 'sem_contas', lojas: [lojaId] });
  soPagar = await amb.entrar(emp.codigo, 'sopagar', SENHA_TESTE);
  semContas = await amb.entrar(emp.codigo, 'semcontas', SENHA_TESTE);
  terminal = await ativarTerminal(amb, emp, admin, { id: lojaId, codigo: 1 }, 1);
  csv = [
    'Tipo;CPF/CNPJ;Nome;Documento;Parcela;Forma de pagamento;Vencimento;Valor;Valor já pago;Data do pagamento',
    // 2: a caderneta da Maria (o CPF sem os pontos), já paga em parte.
    `receber;52998224725;MARIA TESTE DA SILVA;CAD-1;1/2;Caderneta;${dia(-20)};150,50;50,00;${dia(-5)}`,
    // 3: o João, com o CPF formatado e sem forma (a caderneta é o padrão do receber).
    `receber;111.444.777-35;;CAD-7;;;${dia(10)};80,00;;`,
    // 4: a conta a pagar do fornecedor (plano padrão compra_mercadorias, sem forma).
    `pagar;11.222.333/0001-81;DISTRIBUIDORA TESTE LTDA;NF 55;2/3;;${dia(15)};300,00;;`,
    // 5: pessoa desconhecida (CPF válido sem cadastro).
    `receber;935.411.347-80;FULANO TESTE;CAD-9;;;${dia(-1)};20,00;;`,
    // 6: pago maior que o valor.
    `receber;529.982.247-25;;CAD-2;;;${dia(-1)};40,00;45,00;`,
    // 7: data inválida.
    `receber;529.982.247-25;;CAD-3;;;31/02/2026;40,00;;`,
    // 8: forma de consumo interno (ERP 14.3).
    `receber;529.982.247-25;;CAD-4;;Avarias;${dia(-1)};40,00;;`,
  ].join('\r\n');
}, 180_000);

afterAll(async () => {
  await amb?.fechar();
  await s3?.fechar();
});

async function aguardarTarefa(id: string, token = admin) {
  const fim = Date.now() + 60_000;
  for (;;) {
    const r = await amb.http().get(`/api/tarefas/${id}`).set(bearer(token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    if (r.body.status === 'concluida' || r.body.status === 'falhou') return r.body;
    if (Date.now() > fim) throw new Error(`tarefa não terminou: ${JSON.stringify(r.body)}`);
    await esperar(200);
  }
}

const previa = (conteudo: string, token = admin, nome = 'contas.csv') =>
  amb
    .http()
    .post('/api/importacoes/contas/previa')
    .set(bearer(token))
    .field('lojaId', lojaId)
    .attach('arquivo', Buffer.from(`\uFEFF${conteudo}`, 'utf8'), nome);

const confirmar = (arquivoId: string, token = admin) =>
  amb.http().post('/api/importacoes/contas/confirmar').set(bearer(token)).send({ arquivoId, lojaId });

const contasImportadas = () =>
  consultar<{ tipo: string; pessoa_id: string; documento: string; origem_item: string; valor_total: string }>(
    emp.nomeBanco,
    `select tipo, pessoa_id, documento, origem_item, valor_total::text from contas_financeiras
      where origem = 'importacao' and excluido_em is null order by origem_item`,
  );

const saldo = async (pessoaId: string) =>
  (
    await umaLinha<{ s: string }>(
      "select coalesce((select saldo_aberto::text from saldos_credito_pessoas where pessoa_id = $1), '0.00') as s",
      [pessoaId],
    )
  ).s;

describe('importação das contas em aberto (F4-B11)', () => {
  let arquivoId: string;

  it('modelo: xlsx com o layout das contas', async () => {
    const r = await amb
      .http()
      .get('/api/importacoes/contas/modelo')
      .set(bearer(admin))
      .buffer(true)
      .parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (p: Buffer) => partes.push(p));
        res.on('end', () => cb(null, Buffer.concat(partes)));
      });
    expect(r.status).toBe(200);
    expect(r.headers['content-disposition']).toContain('modelo_importacao_contas.xlsx');
    expect((r.body as Buffer).subarray(0, 2).toString()).toBe('PK');
  });

  it('prévia: erros por linha, totais do que entra e nada gravado', async () => {
    const r = await previa(csv);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    arquivoId = r.body.arquivoId;
    expect(r.body.tipo).toBe('contas');
    expect(r.body.resumo).toMatchObject({ linhas: 7, criar: 3, ignorar: 4 });
    const porLinha = new Map(
      (r.body.linhas as Array<{ linha: number; acao: string; erros: string[] }>).map((l) => [l.linha, l]),
    );
    expect(porLinha.get(2)).toMatchObject({ acao: 'criar', erros: [] });
    expect(porLinha.get(3)).toMatchObject({ acao: 'criar', erros: [] });
    expect(porLinha.get(4)).toMatchObject({ acao: 'criar', erros: [] });
    expect(porLinha.get(5)!.erros).toEqual([
      'Pessoa com o CPF/CNPJ 935.411.347-80 não encontrada: cadastre-a antes (Pessoas › Importação de clientes)',
    ]);
    expect(porLinha.get(6)!.erros).toEqual(['O valor já pago (R$ 45,00) é maior que o valor (R$ 40,00)']);
    expect(porLinha.get(7)!.erros).toEqual(['Vencimento "31/02/2026" inválido (use dd/mm/aaaa)']);
    expect(porLinha.get(8)!.erros).toEqual([
      'A forma "Avarias" é de consumo interno e não gera conta (ERP 14.3)',
    ]);
    expect(r.body.totaisContas).toEqual({
      receber: { contas: 2, valor: '230.50', pago: '50.00', aberto: '180.50' },
      pagar: { contas: 1, valor: '300.00', pago: '0.00', aberto: '300.00' },
      pessoas: 3,
    });
    expect(await contasImportadas()).toEqual([]);
  });

  it('confirmação: contas com a chave do arquivo, o já pago sem dinheiro e o crédito refeito', async () => {
    const c = await confirmar(arquivoId);
    expect(c.status, JSON.stringify(c.body)).toBe(202);
    const t = await aguardarTarefa(c.body.tarefaId);
    expect(t.status, JSON.stringify(t)).toBe('concluida');
    expect(t.resultado).toMatchObject({ tipo: 'contas', criados: 3, comErro: 4 });
    expect(t.download).toBeTruthy();

    const contas = await contasImportadas();
    expect(contas).toEqual([
      {
        tipo: 'receber',
        pessoa_id: maria,
        documento: 'CAD-1 1/2',
        origem_item: 'linha:2',
        valor_total: '150.50',
      },
      { tipo: 'receber', pessoa_id: joao, documento: 'CAD-7', origem_item: 'linha:3', valor_total: '80.00' },
      {
        tipo: 'pagar',
        pessoa_id: fornecedor,
        documento: 'NF 55 2/3',
        origem_item: 'linha:4',
        valor_total: '300.00',
      },
    ]);
    // Uma chave de origem para o arquivo inteiro.
    const { n } = await umaLinha<{ n: number }>(
      "select count(distinct origem_id)::int as n from contas_financeiras where origem = 'importacao'",
    );
    expect(n).toBe(1);
    // O já pago: baixa da importação, sem conta corrente e sem movimento de dinheiro.
    const baixas = await consultar<{
      origem: string;
      conta_corrente_id: string | null;
      valor_pago: string;
      data: string;
    }>(
      emp.nomeBanco,
      `select b.origem, b.conta_corrente_id, b.valor_pago::text, b.data_pagamento::text as data
         from baixas_financeiras b join parcelas_financeiras p on p.id = b.parcela_id
         join contas_financeiras c on c.id = p.conta_id where c.origem = 'importacao'`,
    );
    expect(baixas).toEqual([
      { origem: 'importacao', conta_corrente_id: null, valor_pago: '50.00', data: iso(-5) },
    ]);
    const { m } = await umaLinha<{ m: number }>('select count(*)::int as m from movimentos_conta_corrente');
    expect(m).toBe(0);
    // A parcela da Maria em aberto pelo resto; o crédito do caixa com o que falta.
    expect(await saldo(maria)).toBe('100.50');
    expect(await saldo(joao)).toBe('80.00');
    expect(await saldo(fornecedor)).toBe('0.00');
    // A auditoria de cada conta, com a origem e a localização da importação (decisão 318).
    const auditorias = await consultar<{ localizacao: string; n: number }>(
      emp.nomeBanco,
      `select localizacao, count(*)::int as n from auditoria
        where entidade = 'contas_financeiras' and acao = 'criar' and origem = 'importacao' group by localizacao`,
    );
    expect(auditorias).toEqual([{ localizacao: 'Financeiro › Importação de contas', n: 3 }]);
  });

  it('o saldo de crédito desce ao caixa no pull (fluxo pessoas)', async () => {
    const alteracoes: Array<{ tabela: string; linha: Record<string, unknown> }> = [];
    let cursor = 0;
    for (let i = 0; i < 50; i++) {
      const r = await amb
        .http()
        .get(`/sync/pull?fluxo=pessoas&desde=${cursor}&limite=2000`)
        .set(cabecalhos(terminal.token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      respostaPullSchema.parse(r.body);
      alteracoes.push(...r.body.alteracoes);
      cursor = r.body.novo_cursor;
      if (!r.body.tem_mais) break;
    }
    const saldos = new Map(
      alteracoes
        .filter((x) => x.tabela === 'saldos_credito_pessoas')
        .map((x) => [x.linha.pessoa_id as string, x.linha.saldo_aberto]),
    );
    expect(saldos.get(maria)).toBe('100.50');
    expect(saldos.get(joao)).toBe('80.00');
    const parcelas = alteracoes
      .filter((x) => x.tabela === 'parcelas_credito_pessoas' && x.linha.pessoa_id === maria)
      .map((x) => x.linha);
    expect(parcelas).toEqual([expect.objectContaining({ documento: 'CAD-1 1/2', saldo: '100.50' })]);
  });

  it('reimportar o mesmo arquivo não duplica: as linhas que entraram ficam "Sem alteração"', async () => {
    const r = await previa(csv);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.resumo).toMatchObject({ linhas: 7, criar: 0, sem_alteracao: 3, ignorar: 4 });
    const c = await confirmar(r.body.arquivoId);
    expect(c.status, JSON.stringify(c.body)).toBe(202);
    const t = await aguardarTarefa(c.body.tarefaId);
    expect(t.resultado).toMatchObject({ criados: 0, semAlteracao: 3 });
    expect(await contasImportadas()).toHaveLength(3);
    expect(await saldo(maria)).toBe('100.50');
  });

  it('o mesmo conteúdo salvo de novo (outro arquivo) é recusado pela linha', async () => {
    // A mesma planilha com uma linha a mais no fim: outro arquivo, outra chave de origem.
    const editada = `${csv}\r\nreceber;111.444.777-35;;CAD-8;;;${dia(20)};25,00;;`;
    const r = await previa(editada, admin, 'contas-editada.csv');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.resumo).toMatchObject({ criar: 1 });
    const porLinha = new Map(
      (r.body.linhas as Array<{ linha: number; erros: string[] }>).map((l) => [l.linha, l]),
    );
    for (const linha of [2, 3, 4])
      expect(porLinha.get(linha)!.erros[0]).toMatch(/já foi importada de outra planilha/);
    const c = await confirmar(r.body.arquivoId);
    const t = await aguardarTarefa(c.body.tarefaId);
    expect(t.resultado).toMatchObject({ criados: 1 });
    expect(await contasImportadas()).toHaveLength(4);
    expect(await saldo(joao)).toBe('105.00');
  });

  it('permissão: por tipo de linha; sem nenhum "Criar" de contas, 403 antes da planilha', async () => {
    const r = await previa(csv.replace(/CAD-/g, 'OUTRA-'), soPagar);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const porLinha = new Map(
      (r.body.linhas as Array<{ linha: number; erros: string[]; descricao: string }>).map((l) => [
        l.linha,
        l,
      ]),
    );
    expect(porLinha.get(3)!.erros).toEqual([
      'Sem permissão para criar contas a receber ("Contas a receber: Criar")',
    ]);
    // A do fornecedor já entrou (sem "Contas a receber: Ver" isso não importa: é a pagar).
    expect(porLinha.get(4)!.erros[0]).toMatch(/já foi importada de outra planilha/);
    // Sem "Pessoas: Ver", a descrição não diz o nome do cadastro achado.
    expect(porLinha.get(3)!.descricao).not.toContain('JOAO');
    for (const rota of ['previa', 'confirmar'] as const) {
      const p = await amb
        .http()
        .post(`/api/importacoes/contas/${rota}`)
        .set(bearer(semContas))
        .send({ arquivoId: '0190a000-0000-7000-8000-000000000001' });
      expect(p.status).toBe(403);
    }
    const m = await amb.http().get('/api/importacoes/contas/modelo').set(bearer(semContas));
    expect(m.status).toBe(403);
  });

  it('o pagamento parcial antes do vencimento, sem a coluna do lançamento: o lançamento é a data do pagamento', async () => {
    const parcial = [
      'Tipo;CPF/CNPJ;Documento;Vencimento;Valor;Valor já pago;Data do pagamento',
      `receber;529.982.247-25;CAD-30;${dia(10)};100,00;30,00;${dia(-3)}`,
    ].join('\r\n');
    const r = await previa(parcial, admin, 'contas-parcial.csv');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.linhas).toEqual([expect.objectContaining({ linha: 2, acao: 'criar', erros: [] })]);
    const c = await confirmar(r.body.arquivoId);
    const t = await aguardarTarefa(c.body.tarefaId);
    expect(t.resultado).toMatchObject({ criados: 1, comErro: 0 });
    const conta = await umaLinha<{ lancamento: string; pagamento: string; valor_pago: string }>(
      `select c.data_lancamento::text as lancamento, b.data_pagamento::text as pagamento, b.valor_pago::text
         from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id
         join baixas_financeiras b on b.parcela_id = p.id
        where c.origem = 'importacao' and c.documento = 'CAD-30'`,
    );
    expect(conta).toEqual({ lancamento: iso(-3), pagamento: iso(-3), valor_pago: '30.00' });
    expect(await saldo(maria)).toBe('170.50');
  });

  it('falha na gravação: a linha volta ao savepoint e a outra do lote entra; o lote que cai inteiro não para os seguintes', async () => {
    // Gatilhos do teste: a conta do documento FALHA-* não grava (a linha cai dentro do savepoint), e o saldo do José
    // não grava (o recálculo do crédito, no fim do lote, derruba o lote inteiro).
    await consultar(
      emp.nomeBanco,
      `create function fn_teste_falha_conta() returns trigger language plpgsql as $$
       begin if new.origem = 'importacao' and new.documento like 'FALHA-%' then
         raise exception 'falha forçada do teste na conta %', new.documento; end if; return new; end $$;
       create trigger tg_teste_falha_conta before insert on contas_financeiras
         for each row execute function fn_teste_falha_conta();
       create function fn_teste_falha_saldo() returns trigger language plpgsql as $$
       begin if new.pessoa_id = '${jose}' then raise exception 'falha forçada do teste no saldo'; end if;
         return new; end $$;
       create trigger tg_teste_falha_saldo before insert or update on saldos_credito_pessoas
         for each row execute function fn_teste_falha_saldo();`,
    );
    try {
      const antes = { maria: await saldo(maria), joao: await saldo(joao) };
      const falhas = [
        'Tipo;CPF/CNPJ;Documento;Vencimento;Valor',
        // Lote 1: a 2 entra, a 3 cai no gatilho da conta.
        `receber;529.982.247-25;CAD-40;${dia(10)};10,00`,
        `receber;529.982.247-25;FALHA-41;${dia(10)};20,00`,
        // Lote 2: o José (o CPF sem o zero da frente) derruba o recálculo; a 5, do João, sai junto.
        `receber;1234567890;CAD-42;${dia(10)};30,00`,
        `receber;111.444.777-35;CAD-43;${dia(10)};40,00`,
        // Lote 3: entra.
        `receber;111.444.777-35;CAD-44;${dia(10)};50,00`,
      ].join('\r\n');
      const r = await previa(falhas, admin, 'contas-falhas.csv');
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.resumo).toMatchObject({ linhas: 5, criar: 5, ignorar: 0 });
      const c = await confirmar(r.body.arquivoId);
      const t = await aguardarTarefa(c.body.tarefaId);
      expect(t.status, JSON.stringify(t)).toBe('concluida');
      expect(t.resultado).toMatchObject({
        criados: 2,
        comErro: 3,
        totaisContas: { receber: { contas: 2, valor: '60.00' }, pessoas: 2 },
      });
      expect(t.download).toBeTruthy();
      const documentos = await consultar<{ documento: string }>(
        emp.nomeBanco,
        `select documento from contas_financeiras
          where origem = 'importacao' and documento in ('CAD-40', 'FALHA-41', 'CAD-42', 'CAD-43', 'CAD-44')
          order by documento`,
      );
      expect(documentos.map((d) => d.documento)).toEqual(['CAD-40', 'CAD-44']);
      // O crédito refeito nos lotes que entraram; o do lote que caiu ficou como estava.
      expect(await saldo(maria)).toBe(dec2(antes.maria, 10));
      expect(await saldo(joao)).toBe(dec2(antes.joao, 50));
      expect(await saldo(jose)).toBe('0.00');
    } finally {
      await consultar(
        emp.nomeBanco,
        `drop trigger tg_teste_falha_conta on contas_financeiras; drop function fn_teste_falha_conta();
         drop trigger tg_teste_falha_saldo on saldos_credito_pessoas; drop function fn_teste_falha_saldo();`,
      );
    }
  });
});

/** O saldo em texto mais `n` reais (2 casas). */
const dec2 = (saldoTexto: string, n: number) => (Number(saldoTexto) + n).toFixed(2);
