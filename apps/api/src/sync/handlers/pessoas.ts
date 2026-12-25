/**
 * Handler do `pessoa.criada_no_caixa` (SYNC 9.18, 10.1; MD 3.5.1, 3.5.2, 4.4.9; PDV 14.3; Fase 3, F3-B37; D83, D205,
 * D206): o cliente do cadastro rápido do caixa (F5 › Ins) vira um cadastro da nuvem. Três caminhos, decididos pelo
 * CPF/CNPJ **normalizado** (`normalizarCnpj`, o mesmo do fornecedor rápido):
 *
 * - **documento novo ou sem documento:** cria `pessoas` com o `id` local, `origem = 'pdv'`, o terminal, o código da
 *   sequência e o `limite_compras` de `pdv.limite_padrao_cliente_pdv` da loja (D206; padrão R$ 0,00 = sem crediário),
 *   com a categoria Cliente, o telefone, o e-mail e o endereço (só completo, `ck_pessoas_enderecos_completo`);
 * - **documento de uma pessoa viva:** junta (F3-Q12, D83): mantém o cadastro da nuvem, preenche só o que está vazio
 *   (nascimento, telefone, e-mail, endereço; a categoria Cliente entra se faltar), **nunca** o limite de compras, e
 *   grava `pessoas_aliases (alias_id = id local, motivo 'mesclada_cpf')`: as vendas com o id local resolvem por ele;
 * - **documento só de uma pessoa excluída:** cria uma pessoa nova, **sem alias** (D205, LGPD): o alias levaria o
 *   histórico da excluída, talvez apagado a pedido dela, para o cadastro novo. A auditoria só registra que existia
 *   uma excluída com o mesmo documento, sem nenhum dado dela.
 *
 * Concorrência: a trava `genesis:pessoa_documento:<doc>` (a do fornecedor rápido, `pessoas/fornecedores.ts`) e a
 * leitura do documento com `for update` ficam no `aplicar`, **depois** da 7300001 — nunca no `preparar`, que roda antes
 * dela e inverteria a ordem do ERP (7300001 e depois a do documento: deadlock) ou leria um cadastro velho. O `POST
 * /pessoas`, a edição e a importação não pegam a trava do documento: quem os põe em fila com o caixa é a 7300001. O
 * `INSERT` vai num SAVEPOINT: o 23505 do `uq_pessoas_cpf_cnpj` (um escritor que escapou das duas travas) volta a ele, lê
 * de novo e junta, nunca `erro`.
 *
 * Dado inválido é **higienizado**, nunca recusado (`higienizarPessoaCaixa`): a venda que cita o cliente ficaria retida
 * para sempre atrás do evento em `erro`. O CPF/CNPJ com dígito errado vira cadastro sem documento; o telefone, o e-mail,
 * o nascimento e o endereço inválidos ou incompletos ficam de fora; os campos mexidos vão no resultado e na auditoria.
 *
 * A pessoa final (criada ou juntada) ganha a relevância `compra` da loja do terminal (a regra da venda, com o teto do
 * relógio, `relevanciaCompra`) e o `recalcularRelevancia` (com o limite padrão acima de zero, a `crediario`), para descer
 * aos caixas; o alias desce a todos. Resultado `{pessoa_id_final, mesclada, codigo, motivo}`. O tipo fica **fora** de
 * `versoes_schema` (`anunciada: false`) até o F3-B53: nenhum caixa o grava antes.
 */
import {
  municipioCampo,
  normalizarCnpj,
  payloadPessoaCriadaNoCaixaSchema,
  somenteDigitos,
  validarCnpj,
  validarCpf,
  type PayloadPessoaCriadaNoCaixa,
} from '@genesis/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { erroDoDriver } from '../../database/erro-postgres.js';
import {
  pessoas,
  pessoasAliases,
  pessoasCategorias,
  pessoasEmails,
  pessoasEnderecos,
  pessoasTelefones,
} from '../../database/empresa/schema/index.js';
import { textoBusca } from '../../pessoas/busca.js';
import { recalcularRelevancia } from '../../pessoas/relevancia.js';
import {
  agregadoDivergente,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
} from './comum.js';
import { relevanciaCompra } from './vendas.js';

/** Chave do limite de compras do cliente criado no caixa (MD 3.1.2; PDV 14.3; D206). */
export const CHAVE_LIMITE_PADRAO_CLIENTE_PDV = 'pdv.limite_padrao_cliente_pdv';

/** Nome gravado quando o caixa manda o nome vazio (a coluna é obrigatória; o ERP corrige depois). */
export const NOME_CLIENTE_SEM_NOME = 'CLIENTE CADASTRADO NO CAIXA';

/** A localização da auditoria do cadastro rápido (criação e junção). */
export const LOCALIZACAO_CADASTRO_CAIXA = 'PDV › Cadastro rápido de cliente';

/** `motivo` do resultado: o cadastro novo (com ou sem documento) ou a junção pelo documento (o `motivo` do alias). */
export type MotivoPessoaCaixa = 'criada' | 'mesclada_cpf' | 'mesclada_manual';

const minusculo = (v: string) => v.toLowerCase();
/** Apara, junta espaços repetidos e tira caracteres de controle. */
const limpar = (v: string | null | undefined) =>
  (v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Texto opcional cortado no tamanho da coluna (vazio = nulo). */
const opcional = (v: string | null | undefined, max: number) => limpar(v).slice(0, max) || null;

const emailSchema = z.email();

/**
 * Código IBGE de município plausível: os 7 dígitos do `municipioCampo` do ERP (1000000 a 9999999). O contrato aceita
 * qualquer inteiro (`z.number().int()`, até 2^53), e a coluna `municipios.codigo_ibge` é `integer`: um valor acima de
 * 2147483647 na conferência do `preparar` estouraria com 22003 e o evento iria para `erro` (a venda que cita o cliente
 * ficaria retida). Fora da faixa, o endereço sai e entra em `higienizados`, como o de outra UF.
 */
const municipioIbgePlausivel = (m: unknown): m is number =>
  typeof m === 'number' && Number.isSafeInteger(m) && municipioCampo.safeParse(m).success;

export interface EnderecoCaixa {
  cep: string;
  logradouro: string;
  numero: string;
  complemento: string | null;
  bairro: string;
  uf: string;
  municipioIbge: number;
  referencia: string | null;
}

/** O cadastro do caixa pronto para gravar: só valores que as colunas e os CHECKs aceitam. */
export interface PessoaCaixaHigienizada {
  id: string;
  tipo: 'PF' | 'PJ';
  nome: string;
  cpfCnpj: string | null;
  telefone: { ddd: string; numero: string } | null;
  email: string | null;
  endereco: EnderecoCaixa | null;
  /** `aaaa-mm-dd`. */
  nascimento: string | null;
  criadoEm: string | null;
  criadoPorId: string | null;
  /** Campos que vieram e foram descartados ou corrigidos (o resultado e a auditoria os listam; nunca o valor). */
  higienizados: string[];
}

/**
 * Higieniza o payload (puro: `hoje` em `aaaa-mm-dd` decide o nascimento no futuro). Nada é recusado: o que não serve
 * fica de fora (ou vira o padrão) e entra em `higienizados`. O tipo segue o documento válido (11 = PF, 14 = PJ); sem
 * documento, o que veio (ou PF). A categoria é sempre Cliente: o caixa não cadastra funcionário nem fornecedor.
 */
export function higienizarPessoaCaixa(p: PayloadPessoaCriadaNoCaixa, hoje: string): PessoaCaixaHigienizada {
  const l = p.pessoas_locais;
  const higienizados: string[] = [];
  const veio = (v: unknown) => v !== null && v !== undefined && !(typeof v === 'string' && !v.trim());

  const doc = normalizarCnpj(l.cpf_cnpj ?? '');
  const cpfCnpj =
    (doc.length === 11 && validarCpf(doc)) || (doc.length === 14 && validarCnpj(doc)) ? doc : null;
  if (!cpfCnpj && veio(l.cpf_cnpj)) higienizados.push('cpf_cnpj');

  const tipoVeio = limpar(l.tipo).toUpperCase();
  const tipo: 'PF' | 'PJ' = cpfCnpj ? (cpfCnpj.length === 11 ? 'PF' : 'PJ') : tipoVeio === 'PJ' ? 'PJ' : 'PF';
  if (veio(l.tipo) && tipoVeio !== tipo) higienizados.push('tipo');

  let nome = limpar(l.nome).slice(0, 150);
  if (!nome) {
    nome = NOME_CLIENTE_SEM_NOME;
    higienizados.push('nome');
  }

  let ddd = somenteDigitos(l.ddd ?? '');
  let numero = somenteDigitos(l.telefone ?? '');
  if (!ddd && numero.length >= 10) [ddd, numero] = [numero.slice(0, 2), numero.slice(2)];
  const telefone = /^[1-9][0-9]$/.test(ddd) && /^[0-9]{8,9}$/.test(numero) ? { ddd, numero } : null;
  if (!telefone && (veio(l.ddd) || veio(l.telefone))) higienizados.push('telefone');

  const emailLido = limpar(l.email).toLowerCase();
  const email = emailLido.length <= 254 && emailSchema.safeParse(emailLido).success ? emailLido : null;
  if (!email && veio(l.email)) higienizados.push('email');

  let endereco: EnderecoCaixa | null = null;
  const e = l.endereco;
  if (e) {
    const cep = somenteDigitos(e.cep ?? '');
    const uf = limpar(e.uf).toUpperCase();
    const logradouro = opcional(e.logradouro, 150);
    const numeroEnd = opcional(e.numero, 20);
    const bairro = opcional(e.bairro, 80);
    if (
      /^[0-9]{8}$/.test(cep) &&
      /^[A-Z]{2}$/.test(uf) &&
      logradouro &&
      numeroEnd &&
      bairro &&
      municipioIbgePlausivel(e.municipio_ibge)
    ) {
      endereco = {
        cep,
        logradouro,
        numero: numeroEnd,
        complemento: opcional(e.complemento, 80),
        bairro,
        uf,
        municipioIbge: e.municipio_ibge,
        referencia: opcional(e.referencia, 150),
      };
    } else if (Object.values(e).some(veio)) {
      higienizados.push('endereco');
    }
  }

  const nascimentoLido = limpar(p.nascimento);
  const nascimento =
    z.iso.date().safeParse(nascimentoLido).success && nascimentoLido >= '1900-01-01' && nascimentoLido <= hoje
      ? nascimentoLido
      : null;
  if (!nascimento && veio(p.nascimento)) higienizados.push('nascimento');

  if (veio(p.categoria) && limpar(p.categoria).toLowerCase() !== 'cliente') higienizados.push('categoria');

  return {
    id: minusculo(l.id),
    tipo,
    nome,
    cpfCnpj,
    telefone,
    email,
    endereco,
    nascimento,
    criadoEm: l.criado_em ?? null,
    criadoPorId: l.criado_por_id ? minusculo(l.criado_por_id) : null,
    higienizados,
  };
}

/** O que o `preparar` leu sem trava: o cadastro higienizado (com o município conferido), o autor e o limite padrão. */
export interface PessoaPreparada {
  pessoa: PessoaCaixaHigienizada;
  /** Quem cadastrou, se existe em `usuarios` (as colunas de autoria têm FK): o do payload ou o do envelope. */
  autorId: string | null;
  /** `pdv.limite_padrao_cliente_pdv` da loja do terminal, `numeric(15,2)` em texto. */
  limitePadrao: string;
}

/**
 * `aaaa-mm-dd` de hoje **em UTC** (`toISOString`, qualquer que seja o fuso do processo; só a borda do nascimento no
 * futuro). À noite no horário de Brasília já é o dia seguinte em UTC: um nascimento de "amanhã na loja" passa nessas
 * poucas horas, a mesma folga do cadastro do ERP (`criarPessoaSchema`, também em UTC), e as duas pontas ficam iguais.
 */
const hojeIso = () => new Date().toISOString().slice(0, 10);

/**
 * Só lendo, antes da trava 7300001: higieniza, confere o município do endereço contra a UF (o que não bate fica de
 * fora, `fk_pessoas_enderecos_municipio_ibge`), o autor e o limite padrão da loja. O documento **não** é lido aqui (o
 * `aplicar` o lê sob as travas). Exportada para o teste do 23505 forçado (`gravarPessoaCaixa`).
 */
export async function prepararPessoa(
  ctx: ContextoHandler,
  p: PayloadPessoaCriadaNoCaixa,
): Promise<PessoaPreparada> {
  const { tx, terminal, evento } = ctx;
  const pessoa = higienizarPessoaCaixa(p, hojeIso());
  if (pessoa.endereco) {
    const { rows } = await tx.execute<{ uf: string }>(sql`
      select uf from municipios where codigo_ibge = ${pessoa.endereco.municipioIbge}`);
    if (rows[0]?.uf.trim() !== pessoa.endereco.uf) {
      pessoa.endereco = null;
      pessoa.higienizados.push('endereco');
    }
  }
  const candidatos = [pessoa.criadoPorId, evento.usuario_id ? minusculo(evento.usuario_id) : null].filter(
    (id): id is string => !!id,
  );
  let autorId: string | null = null;
  if (candidatos.length) {
    const { rows } = await tx.execute<{ id: string }>(sql`
      select id::text from usuarios where id = any(${`{${[...new Set(candidatos)].join(',')}}`}::uuid[])`);
    const existentes = new Set(rows.map((r) => r.id));
    autorId = candidatos.find((id) => existentes.has(id)) ?? null;
  }
  const valor = await lerConfiguracao<unknown>(tx, CHAVE_LIMITE_PADRAO_CLIENTE_PDV, terminal.lojaId);
  const limite = Number(valor);
  return {
    pessoa,
    autorId,
    limitePadrao: Number.isFinite(limite) && limite >= 0 ? limite.toFixed(2) : '0.00',
  };
}

/** O resultado devolvido ao caixa (SYNC 9.18), gravado em `eventos_recebidos.resultado`. */
export interface ResultadoPessoaCaixa extends Record<string, unknown> {
  pessoa_id_final: string;
  mesclada: boolean;
  codigo: number;
  motivo: MotivoPessoaCaixa;
}

/**
 * Camada 2 da idempotência (SYNC 8.4): o mesmo id local já aplicado por outro evento (o caixa gerou de novo). O alias
 * dele → a junção; a pessoa com o id → o cadastro criado, se for deste terminal (outro dono é `AGREGADO_DIVERGENTE`).
 * O cadastro pode ter sido editado no ERP depois: o conteúdo não é comparado, e o resultado é o de agora.
 */
async function jaAplicada(
  ctx: ContextoHandler,
  id: string,
): Promise<(ResultadoPessoaCaixa & { ja_existia: true }) | null> {
  const { tx, terminal } = ctx;
  const { rows: aliases } = await tx.execute<{
    pessoa_id: string;
    codigo: number;
    motivo: MotivoPessoaCaixa;
  }>(sql`
    select a.pessoa_id::text, p.codigo, a.motivo from pessoas_aliases a join pessoas p on p.id = a.pessoa_id
     where a.alias_id = ${id} and a.excluido_em is null`);
  const alias = aliases[0];
  if (alias) {
    return {
      pessoa_id_final: alias.pessoa_id,
      mesclada: true,
      codigo: Number(alias.codigo),
      motivo: alias.motivo,
      ja_existia: true,
    };
  }
  const { rows } = await tx.execute<{
    codigo: number;
    origem: string;
    origem_terminal_id: string | null;
  }>(sql`
    select codigo, origem, origem_terminal_id::text from pessoas where id = ${id}`);
  const gravada = rows[0];
  if (!gravada) return null;
  if (gravada.origem !== 'pdv' || gravada.origem_terminal_id !== terminal.terminalId) {
    throw agregadoDivergente('pessoas', id, ['origem', 'origem_terminal_id']);
  }
  return {
    pessoa_id_final: id,
    mesclada: false,
    codigo: Number(gravada.codigo),
    motivo: 'criada',
    ja_existia: true,
  };
}

export type PessoaViva = { id: string; codigo: number; nascimento: string | null };

/** A pessoa viva com o documento, travada (`for update`; a trava do documento já está presa). */
async function lerPessoaDoDocumento(ctx: ContextoHandler, doc: string): Promise<PessoaViva | null> {
  const [viva] = await ctx.tx
    .select({ id: pessoas.id, codigo: pessoas.codigo, nascimento: pessoas.nascimento })
    .from(pessoas)
    .where(and(eq(pessoas.cpfCnpj, doc), isNull(pessoas.excluidoEm)))
    .for('update');
  return viva ?? null;
}

/** As filhas que o cadastro do caixa traz, para a pessoa nova ou para preencher o vazio da que já existe. */
async function gravarFilhas(
  ctx: ContextoHandler,
  pessoaId: string,
  autorId: string | null,
  o: Pick<PessoaCaixaHigienizada, 'telefone' | 'email' | 'endereco'> & { categoria: boolean },
): Promise<void> {
  const { tx } = ctx;
  const autoria = { criadoPorId: autorId, atualizadoPorId: autorId };
  if (o.categoria) await tx.insert(pessoasCategorias).values({ pessoaId, categoria: 'cliente', ...autoria });
  if (o.telefone) {
    await tx.insert(pessoasTelefones).values({
      pessoaId,
      tipo: 'celular',
      ddd: o.telefone.ddd,
      numero: o.telefone.numero,
      principal: true,
      ...autoria,
    });
  }
  if (o.email)
    await tx.insert(pessoasEmails).values({ pessoaId, email: o.email, principal: true, ...autoria });
  if (o.endereco)
    await tx.insert(pessoasEnderecos).values({ pessoaId, tipo: 'principal', ...o.endereco, ...autoria });
}

/**
 * Junta o cadastro do caixa à pessoa viva com o mesmo documento (F3-Q12, D83): só o vazio, nunca o nome, o tipo nem o
 * limite de compras; grava o alias. Devolve os campos preenchidos.
 */
async function mesclar(
  ctx: ContextoHandler,
  prep: PessoaPreparada,
  viva: PessoaViva,
): Promise<{ preenchidos: string[] }> {
  const { tx, terminal } = ctx;
  const h = prep.pessoa;
  const preenchidos: string[] = [];
  const { rows } = await tx.execute<{
    categoria: boolean;
    telefone: boolean;
    email: boolean;
    endereco: boolean;
  }>(sql`
    select
      exists (select 1 from pessoas_categorias where pessoa_id = ${viva.id} and categoria = 'cliente'
                and excluido_em is null) as categoria,
      exists (select 1 from pessoas_telefones where pessoa_id = ${viva.id} and excluido_em is null) as telefone,
      exists (select 1 from pessoas_emails where pessoa_id = ${viva.id} and excluido_em is null) as email,
      exists (select 1 from pessoas_enderecos where pessoa_id = ${viva.id} and tipo = 'principal'
                and excluido_em is null) as endereco`);
  const tem = rows[0]!;
  if (h.nascimento && !viva.nascimento) {
    await tx
      .update(pessoas)
      .set({ nascimento: h.nascimento, atualizadoPorId: prep.autorId })
      .where(eq(pessoas.id, viva.id));
    preenchidos.push('nascimento');
  }
  const filhas = {
    categoria: !tem.categoria,
    telefone: tem.telefone ? null : h.telefone,
    email: tem.email ? null : h.email,
    endereco: tem.endereco ? null : h.endereco,
  };
  await gravarFilhas(ctx, viva.id, prep.autorId, filhas);
  if (filhas.categoria) preenchidos.push('categoria');
  if (filhas.telefone) preenchidos.push('telefone');
  if (filhas.email) preenchidos.push('email');
  if (filhas.endereco) preenchidos.push('endereco');
  await tx.insert(pessoasAliases).values({
    aliasId: h.id,
    pessoaId: viva.id,
    terminalId: terminal.terminalId,
    motivo: 'mesclada_cpf',
    criadoPorId: prep.autorId,
    atualizadoPorId: prep.autorId,
  });
  return { preenchidos };
}

/** Cria a pessoa com o id local (num SAVEPOINT, para o 23505 do documento voltar só a ele). Devolve o código. */
async function criar(ctx: ContextoHandler, prep: PessoaPreparada): Promise<number> {
  const { tx, terminal } = ctx;
  const h = prep.pessoa;
  const [p] = await tx
    .insert(pessoas)
    .values({
      id: h.id,
      tipo: h.tipo,
      nome: h.nome,
      cpfCnpj: h.cpfCnpj,
      nascimento: h.nascimento,
      limiteCompras: prep.limitePadrao,
      origem: 'pdv',
      origemTerminalId: terminal.terminalId,
      busca: textoBusca({ nome: h.nome, apelido: null, cpfCnpj: h.cpfCnpj }),
      criadoPorId: prep.autorId,
      atualizadoPorId: prep.autorId,
    })
    .returning({ codigo: pessoas.codigo });
  await gravarFilhas(ctx, h.id, prep.autorId, { ...h, categoria: true });
  return p!.codigo;
}

const ehDocumentoDuplicado = (e: unknown) => {
  const d = erroDoDriver(e);
  return d.code === '23505' && d.constraint === 'uq_pessoas_cpf_cnpj';
};

/** O que `gravarPessoaCaixa` fez (antes da relevância e da auditoria). */
export type GravacaoPessoaCaixa =
  | { mesclada: false; pessoaId: string; codigo: number; documentoDeExcluida: boolean }
  | { mesclada: true; pessoaId: string; codigo: number; preenchidos: string[] };

/**
 * Cria ou junta, já com as travas presas (`aplicarPessoa`). `viva` é a pessoa com o documento lida sob a trava (nulo:
 * nenhuma, ou sem documento). Exportada para o teste do 23505 forçado: com `viva` nulo e uma pessoa com o documento no
 * banco, o `INSERT` colide, volta ao SAVEPOINT, relê e junta.
 */
export async function gravarPessoaCaixa(
  ctx: ContextoHandler,
  prep: PessoaPreparada,
  viva: PessoaViva | null,
): Promise<GravacaoPessoaCaixa> {
  const { tx, c } = ctx;
  const doc = prep.pessoa.cpfCnpj;
  if (viva)
    return { mesclada: true, pessoaId: viva.id, codigo: viva.codigo, ...(await mesclar(ctx, prep, viva)) };
  let documentoDeExcluida = false;
  if (doc) {
    const { rows } = await tx.execute<{ existe: boolean }>(sql`
      select exists (select 1 from pessoas where cpf_cnpj = ${doc} and excluido_em is not null) as existe`);
    documentoDeExcluida = rows[0]?.existe ?? false;
  }
  await c.query('savepoint pessoa_do_caixa');
  try {
    const codigo = await criar(ctx, prep);
    await c.query('release savepoint pessoa_do_caixa');
    return { mesclada: false, pessoaId: prep.pessoa.id, codigo, documentoDeExcluida };
  } catch (e) {
    if (!doc || !ehDocumentoDuplicado(e)) throw e;
    await c.query('rollback to savepoint pessoa_do_caixa');
    const outra = await lerPessoaDoDocumento(ctx, doc);
    if (!outra) throw e;
    return { mesclada: true, pessoaId: outra.id, codigo: outra.codigo, ...(await mesclar(ctx, prep, outra)) };
  }
}

async function aplicarPessoa(
  ctx: ContextoHandler,
  _p: PayloadPessoaCriadaNoCaixa,
  prep: PessoaPreparada,
): Promise<ResultadoPessoaCaixa> {
  const { tx, terminal } = ctx;
  const h = prep.pessoa;
  const repetida = await jaAplicada(ctx, h.id);
  if (repetida) return repetida;

  let viva: PessoaViva | null = null;
  if (h.cpfCnpj) {
    // Depois da 7300001 (a ordem do ERP): a trava do documento e a leitura com `for update`.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`genesis:pessoa_documento:${h.cpfCnpj}`}, 0))`,
    );
    viva = await lerPessoaDoDocumento(ctx, h.cpfCnpj);
  }
  const g = await gravarPessoaCaixa(ctx, prep, viva);

  // A relevância depois das linhas (a pessoa e as filhas tocadas ganham versão maior que ela, o PDV aplica em ordem).
  const relevancia = await relevanciaCompra(ctx, g.pessoaId, h.criadoEm ?? ctx.evento.ocorrido_em);
  await recalcularRelevancia(tx, [g.pessoaId]);

  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  const comHigienizados = h.higienizados.length ? { higienizados: h.higienizados } : {};
  if (g.mesclada) {
    await registrarAuditoriaPdv(ctx, {
      entidade: 'pessoas',
      registroId: g.pessoaId,
      acao: 'editar',
      localizacao: LOCALIZACAO_CADASTRO_CAIXA,
      descricao:
        `Cadastro rápido do caixa ${caixa} juntado ao cliente ${g.codigo} pelo CPF/CNPJ` +
        (g.preenchidos.length ? ` (preenchido: ${g.preenchidos.join(', ')})` : ''),
      usuarioId: prep.autorId,
      depois: { alias_id: h.id, motivo: 'mesclada_cpf', preenchidos: g.preenchidos, ...comHigienizados },
    });
  } else {
    await registrarAuditoriaPdv(ctx, {
      entidade: 'pessoas',
      registroId: g.pessoaId,
      acao: 'criar',
      localizacao: LOCALIZACAO_CADASTRO_CAIXA,
      descricao:
        `Cliente ${g.codigo} cadastrado no caixa ${caixa}` +
        (g.documentoDeExcluida
          ? '; existia um cadastro excluído com o mesmo documento, sem ligação com este'
          : ''),
      usuarioId: prep.autorId,
      depois: {
        codigo: g.codigo,
        tipo: h.tipo,
        nome: h.nome,
        cpf_cnpj: h.cpfCnpj,
        nascimento: h.nascimento,
        telefone: h.telefone,
        email: h.email,
        endereco: h.endereco,
        limite_compras: prep.limitePadrao,
        categorias: ['cliente'],
        // D205: só o fato, nenhum dado (nem o id) da excluída.
        ...(g.documentoDeExcluida ? { documento_de_pessoa_excluida: true } : {}),
        ...comHigienizados,
      },
    });
  }
  return {
    pessoa_id_final: g.pessoaId,
    mesclada: g.mesclada,
    codigo: g.codigo,
    motivo: g.mesclada ? 'mesclada_cpf' : 'criada',
    ...(relevancia ? { relevancia_compra: relevancia } : {}),
    ...comHigienizados,
  };
}

export const HANDLERS_PESSOA: CatalogoHandlers = {
  'pessoa.criada_no_caixa': {
    1: {
      schema: payloadPessoaCriadaNoCaixaSchema,
      // Fora de `versoes_schema` até o F3-B53 (o caixa 0.15.0 com o cadastro rápido): o PDV instalado nunca o grava.
      anunciada: false,
      preparar: prepararPessoa,
      aplicar: aplicarPessoa,
    },
  },
};
