/**
 * Importação das contas em aberto do sistema anterior (Fase 4, F4-B11; F4-Q14 = D307; roadmap 15.2; README da API ›
 * decisão 318), pelo modelo do Genesis (`COLUNAS_IMPORTACAO_CONTAS`): **uma linha = uma conta de uma parcela**, com
 * origem `importacao`.
 *
 * - **A pessoa** é achada pelo CPF/CNPJ (o mesmo `documentoPlanilha` dos clientes, que devolve os zeros que o Excel
 *   tira) e nunca criada aqui: a que falta vira erro da linha (cadastre antes, pela importação de clientes).
 * - **A chave de origem** é o arquivo + a linha: o `origem_id` sai do SHA-256 do arquivo (`origemDoArquivo`) e o
 *   `origem_item` é `linha:<n>`. Reimportar o mesmo arquivo não duplica: a linha que já entrou aparece "Sem alteração"
 *   na prévia, e a gravação idempotente do núcleo (`criarConta`) devolve a que existe. A mesma conta vinda de **outro**
 *   arquivo (a planilha editada e salva de novo) é recusada pela linha: a mesma pessoa, o mesmo documento, o mesmo
 *   vencimento e o mesmo valor de uma conta já importada (tantas linhas quantas contas iguais já existem).
 * - **O valor já pago** entra como baixa de origem `importacao`, sem conta corrente e sem movimento de dinheiro (o
 *   dinheiro entrou no sistema anterior), com juros e multa zero. A data é a da coluna ou, sem ela, o vencimento (o
 *   dia da importação, se o vencimento ainda não chegou): os juros do que falta correm desde o vencimento, como nas
 *   parcelas sem pagamento.
 * - **Padrões**: a loja da coluna (código ou nome) ou a escolhida na tela; o plano pela chave do sistema, pelo código
 *   ou pelo nome, senão `vendas_pdv` no receber e `compra_mercadorias` no pagar; a forma pelo nome, senão a caderneta
 *   (a forma ativa de crediário a prazo) no receber e nenhuma no pagar. A forma `consumo_interno` não entra (não gera
 *   conta a receber, ERP 14.3).
 * - **Permissão**: a linha de um tipo sem `contas_*.criar` vira erro na prévia (F4-Q13 = D306); a loja fora das
 *   permitidas também.
 *
 * A análise só lê (prévia e tarefa); a gravação de uma linha (`gravarContaImportada`) roda dentro do lote da tarefa
 * (`importacao.ts`), num savepoint, com o crédito das pessoas adiado para o fim do lote.
 */
import { createHash } from 'node:crypto';
import {
  COLUNAS_OBRIGATORIAS_CONTAS,
  dec,
  decTexto,
  formatarCpfCnpj,
  lerCodigoPlanilha,
  lerDecimalPlanilha,
  lerParcelaPlanilha,
  lerTipoContaPlanilha,
  nomesDaMesmaPessoa,
  normalizarCabecalho,
  validarCnpj,
  validarCpf,
  type LinhaPreviaImportacao,
  type OcorrenciaImportacao,
  type TipoContaFinanceira,
  type TotaisImportacaoContas,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import { agruparEm, coletarCedendo } from '../comum/colecoes.js';
import { ErroApi } from '../comum/erros.js';
import { hojeNaLoja } from '../comum/fuso.js';
import { baixarParcela } from '../financeiro/baixas.js';
import { reais, type DepsFinanceiro } from '../financeiro/comum.js';
import { conferirPessoa, snapshotDaForma } from '../financeiro/contas-servico.js';
import { conferirPlanoConta, criarConta } from '../financeiro/lancamentos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { dataPlanilha, documentoPlanilha } from './clientes.js';
import type { Celula, LinhaPlanilha } from './planilha.js';
import { chaveNome } from './produtos.js';

/** Os planos padrão de cada tipo, pela `chave_sistema` do seed (sem a coluna Plano de contas). */
export const PLANO_PADRAO_IMPORTACAO: Record<TipoContaFinanceira, string> = {
  receber: 'vendas_pdv',
  pagar: 'compra_mercadorias',
};

/** O que a gravação da linha precisa (a análise já resolveu a pessoa, a loja, o plano e a forma). */
export interface ContaPlanilha {
  tipo: TipoContaFinanceira;
  pessoaId: string;
  lojaId: string;
  planoContasId: string;
  formaPagamentoId: string | null;
  descricao: string;
  documento: string | null;
  dataLancamento: string;
  /** `aaaa-mm-01`: o mês da data de lançamento. */
  competencia: string;
  vencimento: string;
  valor: string;
  /** `0.00` sem pagamento. */
  valorPago: string;
  /** A data da baixa do valor já pago (nula sem pagamento). */
  dataPagamento: string | null;
  /** `linha:<n>`: a parte da linha na chave de origem. */
  origemItem: string;
}

export interface LinhaContaImportada extends LinhaPreviaImportacao {
  /** Nula na linha com erro e na já importada. */
  conta: ContaPlanilha | null;
  /** Para os totais da prévia e do resultado. */
  tipoConta: TipoContaFinanceira | null;
}

interface LojaRef {
  id: string;
  codigo: number;
  nome: string;
  hoje: string;
}

interface PlanoRef {
  id: string;
  codigo: string;
  nome: string;
  tipo: string;
  natureza: string;
  ativo: boolean;
  chaveSistema: string | null;
  /** As lojas em que vale (`planos_contas_lojas`); `null` = todas. */
  lojas: Set<string> | null;
}

interface FormaRef {
  id: string;
  descricao: string;
  tipoForma: string;
  ativa: boolean;
  /** A prazo, crédito de funcionário ou boleto: a parcela entra no crédito do cliente que desce ao caixa. */
  credito: boolean;
}

export interface ReferenciasContas {
  pessoas: Map<string, { id: string; nome: string }>;
  lojas: LojaRef[];
  planos: PlanoRef[];
  formas: FormaRef[];
  /** A caderneta: a forma ativa de crediário a prazo de menor ordem (o padrão do receber). */
  formaPadraoReceber: FormaRef | null;
  /** As contas deste arquivo já importadas, pelo `origem_item`. */
  jaImportadas: Map<string, { id: string; codigo: number; tipo: string }>;
  /** As contas importadas de outros arquivos, pela chave da duplicidade (`chaveDuplicidade`), com os códigos. */
  outrasImportadas: Map<string, number[]>;
}

/** O que a sessão pode (decisão 85; F4-Q13 = D306). */
export interface PermissoesAnaliseContas {
  criar: Record<TipoContaFinanceira, boolean>;
  /** `contas_*.ver`: o id da conta já importada sai na prévia. */
  ver: Record<TipoContaFinanceira, boolean>;
  /** `pessoas.ver`: o nome do cadastro achado aparece e confere o da planilha (sem ela, só o que veio na planilha). */
  verPessoas: boolean;
  lojaPermitida: (lojaId: string) => boolean;
}

/** O `origem_id` das contas do arquivo: os 128 bits iniciais do SHA-256 do conteúdo, no formato do uuid. */
export function origemDoArquivo(conteudo: Buffer): string {
  const h = createHash('sha256').update(conteudo).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** A chave da duplicidade entre arquivos: o tipo, a pessoa, o documento (sem caixa e espaços), o vencimento e o valor. */
export const chaveDuplicidade = (c: {
  tipo: string;
  pessoaId: string;
  documento: string | null;
  vencimento: string;
  valor: string;
}): string =>
  [c.tipo, c.pessoaId, (c.documento ?? '').trim().toLowerCase(), c.vencimento, decTexto(c.valor, 2)].join(
    '|',
  );

const texto = (v: Celula | undefined): string | null => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const t = String(v).trim();
  return t || null;
};

const dataBr = (iso: string) => iso.split('-').reverse().join('/');

/** O documento da pessoa como a análise o lê (para buscar todas as pessoas da planilha de uma vez). */
const documentoDaCelula = (v: Celula | undefined): string => documentoPlanilha(lerCodigoPlanilha(v), null);

export async function carregarReferenciasContas(
  db: DbEmpresa,
  linhas: readonly LinhaPlanilha[],
  indices: Record<string, number>,
  origemId: string,
): Promise<ReferenciasContas> {
  const docs =
    indices.cpf_cnpj === undefined
      ? []
      : [...new Set(linhas.map((l) => documentoDaCelula(l.valores[indices.cpf_cnpj!])).filter(Boolean))];
  const arr = (v: readonly string[]) => `{${v.map((x) => `"${x.replace(/["\\]/g, '')}"`).join(',')}}`;
  // Uma consulta de cada vez na mesma conexão (o `pg` não enfileira mais as concorrentes).
  const [pessoas, lojas, planos, planosLojas, formas, ja] = [
    await db.execute<{ id: string; nome: string; cpf_cnpj: string }>(sql`
      select id, nome, cpf_cnpj from pessoas where excluido_em is null and cpf_cnpj = any(${arr(docs)}::text[])`),
    await db.execute<{ id: string; codigo: number; nome: string; hoje: string }>(sql`
      select l.id, l.codigo, l.nome, ${hojeNaLoja(sql`l.id`)}::text as hoje
        from lojas l where l.excluido_em is null order by l.codigo`),
    await db.execute<{
      id: string;
      codigo: string;
      nome: string;
      tipo: string;
      natureza: string;
      ativo: boolean;
      chave_sistema: string | null;
    }>(sql`
      select id, codigo, nome, tipo, natureza, ativo, chave_sistema from planos_contas
       where excluido_em is null order by codigo`),
    await db.execute<{ plano_contas_id: string; loja_id: string }>(sql`
      select pl.plano_contas_id, pl.loja_id from planos_contas_lojas pl
        join lojas lj on lj.id = pl.loja_id and lj.excluido_em is null
       where pl.excluido_em is null`),
    await db.execute<{
      id: string;
      descricao: string;
      tipo_forma: string;
      ativa: boolean;
      credito: boolean;
      a_prazo: boolean;
    }>(sql`
      select id, descricao, tipo_forma, ativa, a_prazo,
             (a_prazo or credito_funcionario or e_boleto) as credito
        from formas_pagamento where excluido_em is null order by ordem, descricao`),
    await db.execute<{ id: string; codigo: number; tipo: string; origem_item: string }>(sql`
      select id, codigo, tipo, origem_item from contas_financeiras
       where origem = 'importacao' and origem_id = ${origemId} and excluido_em is null`),
  ];
  const pessoasPorDoc = new Map(pessoas.rows.map((p) => [p.cpf_cnpj, { id: p.id, nome: p.nome }]));
  // As contas importadas de outros arquivos, só das pessoas desta planilha (a duplicidade por arquivo editado).
  const outras = pessoasPorDoc.size
    ? await db.execute<{
        tipo: string;
        pessoa_id: string;
        documento: string | null;
        vencimento: string;
        valor: string;
        codigo: number;
      }>(sql`
        select c.tipo, c.pessoa_id, c.documento, p.vencimento::text, p.valor::text, c.codigo
          from contas_financeiras c
          join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
         where c.origem = 'importacao' and c.excluido_em is null and c.origem_id is distinct from ${origemId}::uuid
           and c.pessoa_id = any(${`{${[...pessoasPorDoc.values()].map((p) => p.id).join(',')}}`}::uuid[])
         order by c.codigo`)
    : { rows: [] };
  const outrasImportadas = new Map<string, number[]>();
  for (const r of outras.rows) {
    const chave = chaveDuplicidade({ ...r, pessoaId: r.pessoa_id });
    agruparEm(outrasImportadas, chave, r.codigo);
  }
  const lojasDoPlano = new Map<string, Set<string>>();
  for (const r of planosLojas.rows)
    lojasDoPlano.set(r.plano_contas_id, (lojasDoPlano.get(r.plano_contas_id) ?? new Set()).add(r.loja_id));
  const formasRef = formas.rows.map((f) => ({
    id: f.id,
    descricao: f.descricao,
    tipoForma: f.tipo_forma,
    ativa: f.ativa,
    credito: f.credito,
  }));
  const caderneta = formas.rows.find((f) => f.ativa && f.a_prazo && f.tipo_forma === 'crediario');
  return {
    pessoas: pessoasPorDoc,
    lojas: lojas.rows,
    planos: planos.rows.map((p) => ({
      id: p.id,
      codigo: p.codigo,
      nome: p.nome,
      tipo: p.tipo,
      natureza: p.natureza,
      ativo: p.ativo,
      chaveSistema: p.chave_sistema,
      lojas: lojasDoPlano.get(p.id) ?? null,
    })),
    formas: formasRef,
    formaPadraoReceber: caderneta ? formasRef.find((f) => f.id === caderneta.id)! : null,
    jaImportadas: new Map(ja.rows.map((c) => [c.origem_item, { id: c.id, codigo: c.codigo, tipo: c.tipo }])),
    outrasImportadas,
  };
}

/** A loja da coluna: o código (`1`, `Loja 1`) ou o nome, sem acento e caixa. */
function acharLoja(lojas: readonly LojaRef[], valor: string): LojaRef | null | 'ambigua' {
  const codigo = /^(?:loja\s*)?0*(\d{1,6})$/i.exec(valor.trim());
  if (codigo) return lojas.find((l) => l.codigo === Number(codigo[1])) ?? null;
  const chave = chaveNome(valor);
  const achadas = lojas.filter((l) => chaveNome(l.nome) === chave);
  return achadas.length > 1 ? 'ambigua' : (achadas[0] ?? null);
}

/** O plano da coluna: a chave do sistema, o código ou o nome (o nome repetido em dois planos não decide). */
function acharPlano(planos: readonly PlanoRef[], valor: string): PlanoRef | null | 'ambiguo' {
  const t = valor.trim();
  const porChave = planos.find((p) => p.chaveSistema !== null && p.chaveSistema === t.toLowerCase());
  if (porChave) return porChave;
  const porCodigo = planos.find((p) => p.codigo === t);
  if (porCodigo) return porCodigo;
  const chave = chaveNome(t);
  const achados = planos.filter((p) => chaveNome(p.nome) === chave);
  return achados.length > 1 ? 'ambiguo' : (achados[0] ?? null);
}

/** A forma da coluna, pelo nome (sem acento, caixa e pontuação). */
function acharForma(formas: readonly FormaRef[], valor: string): FormaRef | null | 'ambigua' {
  const chave = normalizarCabecalho(valor);
  const achadas = formas.filter((f) => normalizarCabecalho(f.descricao) === chave);
  const ativas = achadas.filter((f) => f.ativa);
  if (ativas.length > 1) return 'ambigua';
  return ativas[0] ?? achadas[0] ?? null;
}

type ParametrosAnaliseContas = Parameters<typeof linhasAnalisadasContas>;

/** Analisa as linhas (sem gravar), de uma vez. */
export function analisarContas(...parametros: ParametrosAnaliseContas): LinhaContaImportada[] {
  return [...linhasAnalisadasContas(...parametros)];
}

/** A mesma análise, cedendo o laço de eventos a cada `ITENS_POR_CESSAO` linhas (decisão 209). */
export function analisarContasCedendo(
  ...parametros: ParametrosAnaliseContas
): Promise<LinhaContaImportada[]> {
  return coletarCedendo(linhasAnalisadasContas(...parametros));
}

/** Confere as colunas obrigatórias antes de analisar (sem elas nenhuma linha teria conta). */
export function conferirColunasContas(indices: Record<string, number>): void {
  const faltam = COLUNAS_OBRIGATORIAS_CONTAS.filter((c) => indices[c] === undefined);
  if (faltam.length)
    throw new ErroApi(
      'VALIDACAO',
      `A planilha de contas precisa das colunas ${faltam.join(', ')}. Confira o cabeçalho (linha 1) ou baixe o modelo.`,
    );
}

function* linhasAnalisadasContas(
  linhas: readonly LinhaPlanilha[],
  indices: Record<string, number>,
  ref: ReferenciasContas,
  pode: PermissoesAnaliseContas,
  lojaPadraoId: string | null,
): Generator<LinhaContaImportada, void, undefined> {
  const tem = (chave: string) => indices[chave] !== undefined;
  // Linhas iguais na mesma planilha (aviso) e quantas contas iguais de outros arquivos já foram usadas (erro).
  const iguais = new Map<string, number>();
  const usadasDeOutros = new Map<string, number>();
  const lojaPadrao = lojaPadraoId ? (ref.lojas.find((l) => l.id === lojaPadraoId) ?? null) : null;

  for (const l of linhas) {
    const cel = (chave: string): Celula | undefined => (tem(chave) ? l.valores[indices[chave]!] : undefined);
    const erros: string[] = [];
    const avisos: OcorrenciaImportacao[] = [];

    const tipo = lerTipoContaPlanilha(cel('tipo'));
    if (tipo === null) erros.push('Informe o tipo (pagar ou receber)');
    else if (tipo === false) erros.push(`Tipo "${texto(cel('tipo'))}" desconhecido (use pagar ou receber)`);
    else if (!pode.criar[tipo])
      erros.push(
        tipo === 'receber'
          ? 'Sem permissão para criar contas a receber ("Contas a receber: Criar")'
          : 'Sem permissão para criar contas a pagar ("Contas a pagar: Criar")',
      );
    const tipoOk = tipo === 'pagar' || tipo === 'receber' ? tipo : null;

    // A pessoa, só pelo CPF/CNPJ (nunca criada aqui).
    const docBruto = lerCodigoPlanilha(cel('cpf_cnpj'));
    const doc = documentoPlanilha(docBruto, null);
    let pessoa: { id: string; nome: string } | null = null;
    if (!doc) erros.push('Informe o CPF/CNPJ da pessoa');
    else if (!(doc.length > 11 ? validarCnpj(doc) : validarCpf(doc)))
      erros.push(`${doc.length > 11 ? 'CNPJ' : 'CPF'} ${docBruto} inválido`);
    else {
      pessoa = ref.pessoas.get(doc) ?? null;
      if (!pessoa)
        erros.push(
          `Pessoa com o CPF/CNPJ ${formatarCpfCnpj(doc)} não encontrada: cadastre-a antes (Pessoas › Importação de clientes)`,
        );
    }
    const nome = texto(cel('nome'));
    // O nome só confere o cadastro achado (e só para quem vê as pessoas: senão a resposta diria o nome do CPF).
    if (pessoa && nome && pode.verPessoas && !nomesDaMesmaPessoa(nome, pessoa.nome))
      avisos.push({
        codigo: 'nome_diferente',
        campo: 'nome',
        mensagem: `O CPF/CNPJ é de "${pessoa.nome}", e a planilha diz "${nome}": confira a pessoa`,
      });

    // A loja: a da coluna ou a escolhida na tela.
    const lojaTexto = texto(cel('loja'));
    let loja: LojaRef | null = null;
    if (lojaTexto) {
      const achada = acharLoja(ref.lojas, lojaTexto);
      if (achada === 'ambigua')
        erros.push(`Loja "${lojaTexto}": mais de uma loja com esse nome, use o código`);
      else if (!achada) erros.push(`Loja "${lojaTexto}" não encontrada (use o código ou o nome da loja)`);
      else loja = achada;
    } else if (lojaPadrao) loja = lojaPadrao;
    else erros.push('Informe a loja (na coluna Loja ou na tela, antes de enviar a planilha)');
    if (loja && !pode.lojaPermitida(loja.id)) {
      erros.push(`A loja ${loja.codigo} está fora das suas lojas permitidas`);
      loja = null;
    }

    // O plano: da coluna ou o padrão do tipo; analítico, ativo, do tipo e que vale na loja.
    let plano: PlanoRef | null = null;
    if (tipoOk) {
      const planoTexto = texto(cel('plano_contas'));
      const achado = planoTexto
        ? acharPlano(ref.planos, planoTexto)
        : (ref.planos.find((p) => p.chaveSistema === PLANO_PADRAO_IMPORTACAO[tipoOk]) ?? null);
      const rotulo = planoTexto ? `"${planoTexto}"` : `padrão (${PLANO_PADRAO_IMPORTACAO[tipoOk]})`;
      const esperado = tipoOk === 'receber' ? 'receita' : 'despesa';
      if (achado === 'ambiguo')
        erros.push(`Plano de contas ${rotulo}: mais de um com esse nome, use o código`);
      else if (!achado) erros.push(`Plano de contas ${rotulo} não encontrado`);
      else if (achado.natureza !== 'analitica')
        erros.push(`Plano de contas ${achado.codigo} ${achado.nome} é sintético: escolha um analítico`);
      else if (!achado.ativo) erros.push(`Plano de contas ${achado.codigo} ${achado.nome} está inativo`);
      else if (achado.tipo !== esperado && achado.tipo !== 'passivo')
        erros.push(
          `Plano de contas ${achado.codigo} ${achado.nome} não é de ${tipoOk === 'receber' ? 'receita' : 'despesa'}`,
        );
      else if (loja && achado.lojas && !achado.lojas.has(loja.id))
        erros.push(`Plano de contas ${achado.codigo} ${achado.nome} não vale na loja ${loja.codigo}`);
      else plano = achado;
    }

    // A forma: da coluna ou o padrão (a caderneta no receber; nenhuma no pagar).
    let forma: FormaRef | null = null;
    const formaTexto = texto(cel('forma'));
    if (formaTexto) {
      const achada = acharForma(ref.formas, formaTexto);
      if (achada === 'ambigua')
        erros.push(`Forma de pagamento "${formaTexto}": mais de uma ativa com esse nome`);
      else if (!achada) erros.push(`Forma de pagamento "${formaTexto}" não encontrada`);
      else if (achada.tipoForma === 'consumo_interno')
        erros.push(`A forma "${achada.descricao}" é de consumo interno e não gera conta (ERP 14.3)`);
      else if (!achada.ativa) erros.push(`A forma "${achada.descricao}" está inativa`);
      else forma = achada;
    } else if (tipoOk === 'receber') {
      forma = ref.formaPadraoReceber;
      if (!forma)
        avisos.push({
          codigo: 'fora_do_credito',
          campo: 'forma',
          mensagem:
            'Sem forma de crediário a prazo ativa: a conta entra sem forma e fora do crédito do caixa',
        });
    }
    if (tipoOk === 'receber' && forma && !forma.credito)
      avisos.push({
        codigo: 'fora_do_credito',
        campo: 'forma',
        mensagem: `A forma "${forma.descricao}" não é de crédito (a prazo, funcionário ou boleto): o saldo não desce ao caixa`,
      });

    // A parcela do sistema anterior (só informativa: vai no documento).
    const parcelaLida = lerParcelaPlanilha(cel('parcela'));
    if (parcelaLida === false) erros.push(`Parcela "${texto(cel('parcela'))}" inválida (use 2 ou 2/5)`);
    const parcela = parcelaLida
      ? parcelaLida.total
        ? `${parcelaLida.numero}/${parcelaLida.total}`
        : String(parcelaLida.numero)
      : null;

    // As datas (no fuso da loja): vencimento obrigatório; lançamento e pagamento não podem ser futuros.
    const hoje = loja?.hoje ?? ref.lojas[0]?.hoje ?? new Date().toISOString().slice(0, 10);
    const lerData = (chave: string, rotulo: string, obrigatoria: boolean): string | null => {
      const v = cel(chave);
      if (v === undefined || v === null || v === '') {
        if (obrigatoria) erros.push(`Informe o ${rotulo}`);
        return null;
      }
      const iso = dataPlanilha(v);
      if (!iso)
        erros.push(`${rotulo[0]!.toUpperCase()}${rotulo.slice(1)} "${String(v)}" inválido (use dd/mm/aaaa)`);
      return iso;
    };
    const vencimento = lerData('vencimento', 'vencimento', true);
    const lancamentoLido = lerData('data_lancamento', 'lançamento', false);
    if (lancamentoLido && lancamentoLido > hoje) erros.push('A data de lançamento não pode ser futura');
    const pagamentoLido = lerData('data_pagamento', 'pagamento', false);
    if (pagamentoLido && pagamentoLido > hoje) erros.push('A data do pagamento não pode ser futura');

    // Os valores (texto decimal; 2 casas).
    const lerValor = (chave: string, rotulo: string): string | null => {
      const v = lerDecimalPlanilha(cel(chave), 2);
      if (v === false) {
        erros.push(`${rotulo} "${String(cel(chave))}" inválido`);
        return null;
      }
      if (v !== null && dec(v).decimalPlaces() > 2) {
        erros.push(`${rotulo} com mais de 2 casas decimais`);
        return null;
      }
      return v;
    };
    const valor = lerValor('valor', 'Valor');
    if (valor === null && !erros.some((e) => e.startsWith('Valor'))) erros.push('Informe o valor');
    else if (valor !== null && !dec(valor).gt(0)) erros.push('O valor precisa ser maior que zero');
    const pagoLido = lerValor('valor_pago', 'Valor já pago');
    if (pagoLido !== null && dec(pagoLido).lt(0)) erros.push('O valor já pago não pode ser negativo');
    const valorPago = decTexto(pagoLido !== null && dec(pagoLido).gt(0) ? pagoLido : 0, 2);
    if (valor !== null && dec(valor).gt(0) && dec(valorPago).gt(dec(valor)))
      erros.push(`O valor já pago (${reais(valorPago)}) é maior que o valor (${reais(decTexto(valor, 2))})`);
    else if (valor !== null && dec(valor).gt(0) && dec(valorPago).eq(dec(valor)))
      avisos.push({
        codigo: 'conta_quitada',
        campo: 'valor_pago',
        mensagem: 'O valor já pago cobre o valor: a conta entra quitada (não muda o que a pessoa deve)',
      });

    const documentoTexto = texto(cel('documento'));
    const documento = [documentoTexto, parcela].filter(Boolean).join(' ').slice(0, 40) || null;
    // Sem a coluna (ou a célula em branco), o lançamento é o vencimento já passado ou hoje, mas nunca depois do
    // pagamento informado: o pagamento parcial da caderneta feito antes do vencimento (ou antes de hoje) entra.
    const lancamentoPadrao = vencimento && vencimento < hoje ? vencimento : hoje;
    const pagamentoInformado = dec(valorPago).gt(0) ? pagamentoLido : null;
    const lancamento =
      lancamentoLido ??
      (pagamentoInformado && pagamentoInformado < lancamentoPadrao ? pagamentoInformado : lancamentoPadrao);
    // Sem a coluna do pagamento, nunca antes do lançamento (o padrão do lançamento, ou o informado se for depois).
    const dataPagamento = dec(valorPago).gt(0)
      ? (pagamentoInformado ?? [lancamento, lancamentoPadrao].sort().at(-1)!)
      : null;
    // Só quando as duas datas vieram da planilha: as que o sistema preenche nunca se contradizem.
    if (lancamentoLido && pagamentoInformado && pagamentoInformado < lancamentoLido)
      erros.push('A data do pagamento é anterior à data de lançamento');

    const origemItem = `linha:${l.numero}`;
    const jaImportada = ref.jaImportadas.get(origemItem);
    const descricaoLinha = [
      tipoOk === 'receber' ? 'Receber' : tipoOk === 'pagar' ? 'Pagar' : null,
      (pode.verPessoas ? pessoa?.nome : null) ?? nome ?? (docBruto ? formatarCpfCnpj(doc) : null),
      documento,
      vencimento ? `venc. ${dataBr(vencimento)}` : null,
      valor !== null ? reais(decTexto(valor, 2)) : null,
    ]
      .filter(Boolean)
      .join(' · ');

    let conta: ContaPlanilha | null = null;
    if (!erros.length && !jaImportada && tipoOk && pessoa && loja && plano && vencimento && valor !== null) {
      conta = {
        tipo: tipoOk,
        pessoaId: pessoa.id,
        lojaId: loja.id,
        planoContasId: plano.id,
        formaPagamentoId: forma?.id ?? null,
        descricao: (
          texto(cel('descricao')) ??
          `Importação do sistema anterior${documentoTexto ? ` - ${documentoTexto}` : ''}${parcela ? ` parcela ${parcela}` : ''}`
        ).slice(0, 150),
        documento,
        dataLancamento: lancamento,
        competencia: `${lancamento.slice(0, 7)}-01`,
        vencimento,
        valor: decTexto(valor, 2),
        valorPago,
        dataPagamento,
        origemItem,
      };
      const chave = chaveDuplicidade(conta);
      // A conta igual já importada de outro arquivo (a planilha editada e salva de novo): uma linha por conta que já existe.
      const outras = ref.outrasImportadas.get(chave) ?? [];
      const usadas = usadasDeOutros.get(chave) ?? 0;
      if (usadas < outras.length) {
        usadasDeOutros.set(chave, usadas + 1);
        erros.push(
          `A conta ${outras[usadas]} já foi importada de outra planilha com a mesma pessoa, documento, vencimento e valor: tire a linha da planilha (ou mude o documento, se for outra conta)`,
        );
        conta = null;
      } else {
        const anterior = iguais.get(chave);
        if (anterior !== undefined)
          avisos.push({
            codigo: 'possivel_duplicata',
            campo: null,
            mensagem: `Igual à linha ${anterior} (mesma pessoa, documento, vencimento e valor): confira se não é a mesma conta`,
          });
        else iguais.set(chave, l.numero);
      }
    }

    const linha: LinhaContaImportada = {
      linha: l.numero,
      acao: erros.length ? 'ignorar' : jaImportada ? 'sem_alteracao' : 'criar',
      descricao: (jaImportada
        ? `${descricaoLinha} (já importada: conta ${jaImportada.codigo})`
        : descricaoLinha
      ).slice(0, 160),
      registroId: jaImportada && pode.ver[jaImportada.tipo as TipoContaFinanceira] ? jaImportada.id : null,
      erros,
      avisos,
      conta: erros.length ? null : conta,
      tipoConta: tipoOk,
    };
    yield linha;
  }
}

/** Os totais das contas (as linhas com conta: as que a prévia vai gravar, ou as que a tarefa gravou). */
export function totaisDasContas(contas: readonly ContaPlanilha[]): TotaisImportacaoContas {
  const vazio = () => ({ contas: 0, valor: dec(0), pago: dec(0) });
  const t = { receber: vazio(), pagar: vazio() };
  const pessoas = new Set<string>();
  for (const c of contas) {
    const x = t[c.tipo];
    x.contas++;
    x.valor = x.valor.plus(dec(c.valor));
    x.pago = x.pago.plus(dec(c.valorPago));
    pessoas.add(c.pessoaId);
  }
  const fechar = (x: ReturnType<typeof vazio>) => ({
    contas: x.contas,
    valor: decTexto(x.valor, 2),
    pago: decTexto(x.pago, 2),
    aberto: decTexto(x.valor.minus(x.pago), 2),
  });
  return { receber: fechar(t.receber), pagar: fechar(t.pagar), pessoas: pessoas.size };
}

/**
 * Grava uma linha (dentro do lote da tarefa, já com a 7300001 presa e num savepoint): confere de novo a pessoa, o plano
 * (analítico, ativo, do tipo e na loja) e a forma (viva, ativa, fora do consumo interno) com o banco do momento, cria a
 * conta com a chave de origem e, com valor já pago, a baixa `importacao` sem conta corrente. Com a chave já gravada
 * (o mesmo arquivo de novo), a conta que existe volta com `criada: false` e nada mais é gravado. Auditoria `criar` com
 * a origem `importacao` e a localização da tela de importação (`localizacao`, "Financeiro › Importação de contas"; o
 * núcleo não audita o que a integração grava).
 */
export async function gravarContaImportada(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  auditoria: AuditoriaService,
  origem: OrigemAcao,
  conta: ContaPlanilha,
  origemId: string,
  nomeArquivo: string,
  localizacao: string,
): Promise<{ id: string; codigo: number; criada: boolean }> {
  await conferirPessoa(tx, conta.pessoaId);
  await conferirPlanoConta(tx, conta, false);
  const snapshot = await snapshotDaForma(tx, conta.formaPagamentoId);
  const linha = Number(conta.origemItem.slice('linha:'.length));
  const criada = await criarConta(tx, deps, {
    tipo: conta.tipo,
    origem: 'importacao',
    origemId,
    origemItem: conta.origemItem,
    pessoaId: conta.pessoaId,
    descricao: conta.descricao,
    documento: conta.documento,
    lojaId: conta.lojaId,
    planoContasId: conta.planoContasId,
    dataLancamento: conta.dataLancamento,
    competencia: conta.competencia,
    formaPagamentoId: conta.formaPagamentoId,
    ...snapshot,
    observacoes: `Importada da planilha "${nomeArquivo.slice(0, 120)}" (linha ${linha}).`,
    parcelas: [{ vencimento: conta.vencimento, valor: conta.valor }],
  });
  if (!criada.criada) return { id: criada.id, codigo: criada.codigo, criada: false };
  let baixaId: string | null = null;
  if (dec(conta.valorPago).gt(0)) {
    const b = await baixarParcela(tx, deps, criada.parcelaIds[0]!, {
      dataPagamento: conta.dataPagamento!,
      valorPago: conta.valorPago,
      juros: '0.00',
      multa: '0.00',
      desconto: '0.00',
      contaCorrenteId: null,
      origem: 'importacao',
      observacao: 'Valor já pago no sistema anterior (importação das contas em aberto).',
    });
    baixaId = b.baixaId;
  }
  await auditoria.registrar(tx, origem, {
    acao: 'criar',
    entidade: 'contas_financeiras',
    registroId: criada.id,
    localizacao,
    lojaId: conta.lojaId,
    descricao:
      `Conta ${criada.codigo} a ${conta.tipo} de ${reais(conta.valor)} importada da planilha (linha ${linha})` +
      (baixaId ? `, com ${reais(conta.valorPago)} já pago` : ''),
    depois: {
      codigo: criada.codigo,
      tipo: conta.tipo,
      origem: 'importacao',
      pessoa_id: conta.pessoaId,
      plano_contas_id: conta.planoContasId,
      forma_pagamento_id: conta.formaPagamentoId,
      documento: conta.documento,
      vencimento: conta.vencimento,
      valor: conta.valor,
      valor_pago: conta.valorPago,
      data_pagamento: conta.dataPagamento,
      baixa_id: baixaId,
    },
  });
  return { id: criada.id, codigo: criada.codigo, criada: true };
}
