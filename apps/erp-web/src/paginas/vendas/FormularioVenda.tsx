import {
  AVISO_VENDA_ERP_SEM_DOCUMENTO,
  calcularVenda,
  dec,
  decTexto,
  ErroCalculoVenda,
  MODALIDADES_FRETE_VENDA,
  parcelasMensaisVenda,
  ROTULOS_MODALIDADE_FRETE,
  ROTULOS_TIPO_FRETE,
  STATUS_FISCAL_COM_DOCUMENTO,
  TIPOS_FRETE_VENDA,
  valoresDaVenda,
  vendaCabeNoLimite,
  type AlterarComplementosVendaEntrada,
  type CriarRascunhoVendaEntrada,
  type DescontoInformadoVenda,
  type DetalhesLimiteCreditoExcedido,
  type FaltaEstoqueFinalizar,
  type ItemCalculoVenda,
  type ItemRascunhoVenda,
  type ItemVendaDetalhe,
  type LinhaPreviaVenda,
  type OpcoesVendaErp,
  type OrigemPrecoItem,
  type PessoaDetalhe,
  type PessoaOpcao,
  type PreviaVendaErp,
  type PreviaVendaErpEntrada,
  type ProdutoOpcao,
  type ProdutoPreviaVenda,
  type RespostaFinalizarVenda,
  type VendaCalculada,
  type VendaDetalhe,
} from '@genesis/shared';
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Menu,
  Modal,
  MultiSelect,
  NativeSelect,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Tabs,
  Text,
  Textarea,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue, useDocumentTitle } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconCheck,
  IconDeviceFloppy,
  IconPlus,
  IconPrinter,
  IconTrash,
  IconX,
} from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao, query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { Historico } from '../../componentes/FormularioEntidade';
import { formatarDecimal, lerDecimal, textoDecimal } from '../../componentes/grade/decimal';
import { GradeItens, type ColunaGrade } from '../../componentes/grade/GradeItens';
import { SeletorLoja } from '../../componentes/seletores/SeletorLoja';
import { SeletorPessoa } from '../../componentes/seletores/SeletorPessoa';
import { SeletorProduto } from '../../componentes/seletores/SeletorProduto';
import { useLojaContexto } from '../../layout/lojaContexto';
import { carregarTemplatePadrao, imprimirDocumento, renderizarPadrao } from '../../util/impressao-template';
import { Bloco, Campo, diaOperacionalHoje, reais } from './comum';

/**
 * As telas da venda do ERP (ERP 15.4.2; Fase 3, F3-B58; D108, D244, D246, D247; README do ERP › decisão 128): o
 * formulário da venda nova (`/vendas/nova`) e do rascunho (`/vendas/:id/:aba`), com as abas Dados gerais (o cabeçalho e
 * a `GradeItens`: Produto, Lote, Qtd, Preço, Desconto, Total, Saldo; a variação, as alternativas do combo e os
 * complementos na célula do produto), Complementos, Financeiro, Documento fiscal ("Fase 3F") e Histórico, e os botões
 * Gravar, Finalizar, Imprimir (`impressao_venda`), Cancelar e Voltar, com o aviso fixo da F3-Q38 (D108).
 *
 * O servidor é quem calcula (F3-B54): a cada mudança das linhas (com 400 ms de folga) a tela pede a prévia
 * (`POST /vendas/previa`, o cálculo da gravação sem gravar) e recebe as linhas que cada item gravaria e o cadastro dos
 * produtos (variações, combo, complementos, lotes em FEFO com o saldo, o saldo da loja). Os totais andam ao vivo pelo
 * `calcularVenda` do shared sobre essas linhas: o desconto do item, o do cliente, o do total, o acréscimo e o frete
 * mudam o total na hora, sem esperar a rede. Gravar e Finalizar mandam o formulário inteiro e o servidor refaz tudo.
 */

// ---------------------------------------------------------------- o estado do formulário

interface LinhaVenda {
  chave: string;
  produto: ProdutoOpcao | null;
  /** '' = sem variação. */
  variacaoId: string;
  /** A embalagem do rascunho reaberto (a tela não oferece a escolha; vai de volta como veio). */
  codigoBarrasId: string | null;
  /** '' = FEFO (o que vence primeiro, sem os vencidos nem os inativos: decisão 298 da API) no Finalizar. */
  loteId: string;
  quantidade: string;
  /** O preço digitado (pt-BR); vazio = o preço do cadastro. */
  preco: string;
  /** "2,50" (R$) ou "10%". */
  desconto: string;
  complementos: string[];
  /** A escolha de cada posição do combo (`componenteId` → alternativa; '' = o produto padrão). */
  combo: Record<string, string>;
  /**
   * O item do orçamento de que a linha veio (F3-B62): vai de volta enquanto o produto e a variação forem os do
   * orçamento; trocados, a linha vira item novo (preço normal, sem o desconto do orçamento, D258).
   */
  doOrcamento: { itemId: string; produtoId: string; variacaoId: string } | null;
}

interface VencimentoForm {
  vencimento: string;
  valor: string;
}

interface PagamentoForm {
  chave: string;
  formaPagamentoId: string;
  valor: string;
  parcelas: number;
  vencimentos: VencimentoForm[] | null;
  /** O usuário mexeu nos vencimentos: a tela não os gera de novo sozinha. */
  vencimentosEditados: boolean;
}

interface VolumeForm {
  chave: string;
  quantidade: string;
  especie: string;
  marca: string;
  numeracao: string;
  pesoLiquido: string;
  pesoBruto: string;
}

interface ComplementosForm {
  dataEntrega: string;
  observacao: string;
  observacaoNfe: string;
  freteModalidade: string;
  freteTipo: string;
  transportadora: PessoaOpcao | null;
  volumes: VolumeForm[];
}

interface EstadoVenda {
  lojaId: string | null;
  cliente: PessoaOpcao | null;
  cpfCnpjNota: string;
  nomeNota: string;
  vendedorId: string | null;
  tipoPreco: 'varejo' | 'atacado';
  enderecoEntregaId: string | null;
  enderecoFaturamentoId: string | null;
  descontoTotal: string;
  acrescimoTotal: string;
  descontoCliente: boolean;
  valorFrete: string;
  itens: LinhaVenda[];
  pagamentos: PagamentoForm[];
  complementos: ComplementosForm;
}

let sequenciaChave = 0;
const novaChave = () => `l${++sequenciaChave}`;

const linhaVazia = (): LinhaVenda => ({
  chave: novaChave(),
  produto: null,
  variacaoId: '',
  codigoBarrasId: null,
  loteId: '',
  quantidade: '1',
  preco: '',
  desconto: '',
  complementos: [],
  combo: {},
  doOrcamento: null,
});

const pagamentoVazio = (): PagamentoForm => ({
  chave: novaChave(),
  formaPagamentoId: '',
  valor: '',
  parcelas: 1,
  vencimentos: null,
  vencimentosEditados: false,
});

const volumeVazio = (): VolumeForm => ({
  chave: novaChave(),
  quantidade: '',
  especie: '',
  marca: '',
  numeracao: '',
  pesoLiquido: '',
  pesoBruto: '',
});

const dinheiroTela = (v: string | null | undefined) => (v ? formatarDecimal(Number(v), 2) : '');
const qtdTela = (v: string) => formatarDecimal(Number(v), 3);

/** O desconto ou o acréscimo como digitado ("2,50" ou "10%") → o informado da API; `undefined` = inválido. */
export function lerDescontoTela(texto: string): DescontoInformadoVenda | null | undefined {
  const t = texto.trim();
  if (!t) return null;
  if (t.endsWith('%')) {
    const p = textoDecimal(t.slice(0, -1));
    return p === null ? undefined : { percentual: p };
  }
  const v = textoDecimal(t);
  return v === null ? undefined : { valor: v };
}

const descontoTela = (d: DescontoInformadoVenda | null | undefined) =>
  !d ? '' : 'percentual' in d ? `${formatarDecimal(Number(d.percentual), 4)}%` : dinheiroTela(d.valor);

function produtoDoItem(
  id: string,
  codigo: number | null,
  nome: string,
  unidade: string,
  kit: boolean,
): ProdutoOpcao {
  return {
    id,
    codigo: codigo ?? 0,
    nome,
    tipo: kit ? 'kit' : 'simples',
    ativo: true,
    unidadeId: '',
    unidadeSigla: unidade,
    permiteFracao: true,
    controlaEstoque: true,
    ean: null,
    precoVenda: '0',
    precoAtacado: null,
    qtdMinimaAtacado: null,
    precoCusto: null,
    grupoPrecoQuantidadeId: null,
  };
}

/** As linhas da grade a partir do rascunho gravado: o combo (as linhas do mesmo `kitGrupoId`) volta a ser uma linha. */
function linhasDoRascunho(itens: readonly ItemVendaDetalhe[]): LinhaVenda[] {
  const linhas: LinhaVenda[] = [];
  const combos = new Map<string, LinhaVenda>();
  for (const i of [...itens].filter((x) => !x.cancelado).sort((a, b) => a.sequencia - b.sequencia)) {
    if (i.kitGrupoId && i.kitProdutoId) {
      const existente = combos.get(i.kitGrupoId);
      if (existente) {
        if (i.kitComponenteId && i.kitAlternativaId) existente.combo[i.kitComponenteId] = i.kitAlternativaId;
        continue;
      }
      const l: LinhaVenda = {
        ...linhaVazia(),
        produto: produtoDoItem(i.kitProdutoId, null, i.kitDescricao ?? i.descricao, 'UN', true),
        quantidade: qtdTela(i.kitQuantidade ?? '1'),
        combo: i.kitComponenteId && i.kitAlternativaId ? { [i.kitComponenteId]: i.kitAlternativaId } : {},
        doOrcamento: i.itemOrcamentoId
          ? { itemId: i.itemOrcamentoId, produtoId: i.kitProdutoId, variacaoId: '' }
          : null,
      };
      combos.set(i.kitGrupoId, l);
      linhas.push(l);
      continue;
    }
    // O desconto do item na tela é só o do usuário: o da promoção e o do orçamento (F3-B62) o servidor põe sozinho.
    const desconto = dec(i.descontoItem)
      .minus(dec(i.descontoPromocao))
      .minus(dec(i.descontoItemOrcamento ?? '0'));
    linhas.push({
      ...linhaVazia(),
      produto: produtoDoItem(i.produtoId, i.produtoCodigo, i.descricao, i.unidade, false),
      variacaoId: i.variacaoId ?? '',
      codigoBarrasId: i.codigoBarrasId,
      loteId: i.loteId ?? '',
      quantidade: qtdTela(i.quantidade),
      preco: i.origemPreco === 'manual' ? dinheiroTela(i.precoUnitario) : '',
      desconto: desconto.gt(0) ? dinheiroTela(decTexto(desconto, 2)) : '',
      complementos: i.complementos.flatMap((c) => (c.complementoId ? [c.complementoId] : [])),
      doOrcamento: i.itemOrcamentoId
        ? { itemId: i.itemOrcamentoId, produtoId: i.produtoId, variacaoId: i.variacaoId ?? '' }
        : null,
    });
  }
  return linhas;
}

function complementosDoDetalhe(v: VendaDetalhe | null): ComplementosForm {
  const c = v?.complementos;
  return {
    dataEntrega: c?.dataEntrega ?? '',
    observacao: c?.observacao ?? '',
    observacaoNfe: c?.observacaoNfe ?? '',
    freteModalidade: c?.freteModalidade ?? '',
    freteTipo: c?.freteTipo ?? '',
    transportadora:
      c?.transportadoraId && v
        ? {
            id: c.transportadoraId,
            codigo: 0,
            tipo: 'PJ',
            nome: v.transportadoraNome ?? 'Transportadora',
            apelido: null,
            cpfCnpj: null,
            ativa: true,
            excluida: false,
          }
        : null,
    volumes: (c?.volumes ?? []).map((x) => ({
      chave: novaChave(),
      quantidade: x.quantidade === null ? '' : String(x.quantidade),
      especie: x.especie ?? '',
      marca: x.marca ?? '',
      numeracao: x.numeracao ?? '',
      pesoLiquido: x.pesoLiquido === null ? '' : formatarDecimal(Number(x.pesoLiquido), 3),
      pesoBruto: x.pesoBruto === null ? '' : formatarDecimal(Number(x.pesoBruto), 3),
    })),
  };
}

function estadoInicial(v: VendaDetalhe | null, lojaPadrao: string | null): EstadoVenda {
  if (!v)
    return {
      lojaId: lojaPadrao,
      cliente: null,
      cpfCnpjNota: '',
      nomeNota: '',
      vendedorId: null,
      tipoPreco: 'varejo',
      enderecoEntregaId: null,
      enderecoFaturamentoId: null,
      descontoTotal: '',
      acrescimoTotal: '',
      descontoCliente: true,
      valorFrete: '',
      itens: [linhaVazia()],
      pagamentos: [pagamentoVazio()],
      complementos: complementosDoDetalhe(null),
    };
  const f = v.formularioRascunho;
  return {
    lojaId: v.lojaId,
    cliente: v.clienteId
      ? {
          id: v.clienteId,
          codigo: 0,
          tipo: 'PF',
          nome: v.clienteNome ?? 'Cliente',
          apelido: null,
          cpfCnpj: null,
          ativa: true,
          excluida: false,
        }
      : null,
    cpfCnpjNota: v.cpfCnpjNota ?? '',
    nomeNota: v.nomeNota ?? '',
    vendedorId: v.vendedorId,
    tipoPreco: v.tipoPreco === 'atacado' ? 'atacado' : 'varejo',
    enderecoEntregaId: v.enderecoEntregaId,
    enderecoFaturamentoId: v.enderecoFaturamentoId,
    descontoTotal: descontoTela(f?.descontoTotal),
    acrescimoTotal: descontoTela(f?.acrescimoTotal),
    descontoCliente: f?.descontoCliente ?? true,
    valorFrete: dec(v.valorFrete).gt(0) ? dinheiroTela(v.valorFrete) : '',
    itens: [...linhasDoRascunho(v.itens), linhaVazia()],
    pagamentos: v.pagamentos.length
      ? v.pagamentos
          .filter((p) => p.status !== 'cancelado')
          .map((p) => ({
            chave: novaChave(),
            formaPagamentoId: p.formaPagamentoId,
            valor: dinheiroTela(p.valor),
            parcelas: p.parcelas,
            vencimentos: p.vencimentos.length
              ? p.vencimentos.map((x) => ({ vencimento: x.vencimento, valor: dinheiroTela(x.valor) }))
              : null,
            vencimentosEditados: p.vencimentos.length > 0,
          }))
      : [pagamentoVazio()],
    complementos: complementosDoDetalhe(v),
  };
}

const quantidadeValida = (q: string) => {
  const t = textoDecimal(q);
  return t !== null && dec(t).gt(0) ? t : null;
};

/** A linha que vai à API: com produto e quantidade válida (a vazia e a incompleta ficam de fora da prévia). */
const linhaEnviavel = (l: LinhaVenda) => l.produto !== null && quantidadeValida(l.quantidade) !== null;

function itemDaLinha(l: LinhaVenda, cadastro: ProdutoPreviaVenda | undefined): ItemRascunhoVenda {
  const kit = (cadastro?.tipo ?? l.produto!.tipo) === 'kit';
  const desconto = lerDescontoTela(l.desconto);
  const o = l.doOrcamento;
  return {
    produtoId: l.produto!.id,
    variacaoId: kit ? null : l.variacaoId || null,
    codigoBarrasId: kit ? null : l.codigoBarrasId,
    loteId: kit ? null : l.loteId || null,
    quantidade: quantidadeValida(l.quantidade)!,
    precoManual: kit || !l.preco.trim() ? null : textoDecimal(l.preco),
    descontoItem: kit ? null : (desconto ?? null),
    complementos: kit ? [] : l.complementos,
    combo: kit
      ? cadastro
        ? cadastro.combo.map((p) => ({
            componenteId: p.componenteId,
            alternativaId: l.combo[p.componenteId] || null,
          }))
        : null
      : null,
    itemOrcamentoId:
      o && o.produtoId === l.produto!.id && o.variacaoId === (kit ? '' : l.variacaoId) ? o.itemId : null,
  };
}

/** O corpo do Gravar, do Finalizar e da prévia (sem a loja e a versão). */
function corpoDaVenda(e: EstadoVenda, cadastros: ReadonlyMap<string, ProdutoPreviaVenda>) {
  const enviadas = e.itens.filter(linhaEnviavel);
  return {
    enviadas,
    corpo: {
      clienteId: e.cliente?.id ?? null,
      cpfCnpjNota: e.cpfCnpjNota.trim() || null,
      nomeNota: e.nomeNota.trim() || null,
      vendedorId: e.vendedorId,
      tipoPreco: e.tipoPreco,
      enderecoEntregaId: e.cliente ? e.enderecoEntregaId : null,
      enderecoFaturamentoId: e.cliente ? e.enderecoFaturamentoId : null,
      descontoTotal: lerDescontoTela(e.descontoTotal) ?? null,
      acrescimoTotal: lerDescontoTela(e.acrescimoTotal) ?? null,
      descontoCliente: e.descontoCliente,
      valorFrete: textoDecimal(e.valorFrete) ?? '0',
      itens: enviadas.map((l) => itemDaLinha(l, cadastros.get(l.produto!.id))),
      pagamentos: e.pagamentos
        .filter((p) => p.formaPagamentoId && textoDecimal(p.valor) !== null)
        .map((p) => ({
          formaPagamentoId: p.formaPagamentoId,
          valor: textoDecimal(p.valor)!,
          parcelas: p.parcelas,
          vencimentos: p.vencimentos
            ? p.vencimentos.map((x) => ({ vencimento: x.vencimento, valor: textoDecimal(x.valor) ?? '0' }))
            : null,
        })),
      complementos: corpoComplementos(e.complementos),
    },
  };
}

function corpoComplementos(c: ComplementosForm) {
  const peso = (t: string) => (t.trim() ? textoDecimal(t) : null);
  return {
    dataEntrega: c.dataEntrega || null,
    observacao: c.observacao.trim() || null,
    observacaoNfe: c.observacaoNfe.trim() || null,
    freteModalidade: (c.freteModalidade || null) as AlterarComplementosVendaEntrada['freteModalidade'],
    freteTipo: (c.freteTipo || null) as AlterarComplementosVendaEntrada['freteTipo'],
    transportadoraId: c.transportadora?.id ?? null,
    volumes: c.volumes
      .filter((x) =>
        [x.quantidade, x.especie, x.marca, x.numeracao, x.pesoLiquido, x.pesoBruto].some((t) => t.trim()),
      )
      .map((x) => ({
        quantidade: x.quantidade.trim() ? Number(x.quantidade) : null,
        especie: x.especie.trim() || null,
        marca: x.marca.trim() || null,
        numeracao: x.numeracao.trim() || null,
        pesoLiquido: peso(x.pesoLiquido),
        pesoBruto: peso(x.pesoBruto),
      })),
  };
}

// ---------------------------------------------------------------- os totais ao vivo

export interface TotaisAoVivo {
  calculo: VendaCalculada | null;
  erro: string | null;
  /** Por linha da grade: as sequências do cálculo que são dela. */
  porLinha: Map<string, { linhas: LinhaPreviaVenda[]; sequencias: number[] }>;
}

/**
 * Os totais da tela pelo `calcularVenda` do shared (F3-B54), sobre as linhas que a prévia do servidor devolveu e com o
 * que a tela tem agora: o desconto de cada item, o do cliente (`descontoClientePct` da prévia, se ligado), o do total,
 * o acréscimo e o frete. O combo leva um grupo por linha da grade (o rateio dele não é desconto). Na venda convertida
 * de um orçamento (F3-B62, D258), a prévia devolve as parcelas do orçamento (a do total e a de cada item, já na
 * proporção da quantidade): entram como parcelas fora do limite, e o que a tela tem é o que o usuário dá por cima.
 */
export function totaisAoVivo(
  previa:
    | (Pick<PreviaVendaErp, 'itens' | 'descontoClientePct'> & Partial<Pick<PreviaVendaErp, 'orcamento'>>)
    | null,
  enviadas: readonly LinhaVenda[],
  estado: Pick<EstadoVenda, 'descontoTotal' | 'acrescimoTotal' | 'descontoCliente' | 'valorFrete'>,
): TotaisAoVivo {
  const porLinha = new Map<string, { linhas: LinhaPreviaVenda[]; sequencias: number[] }>();
  if (!previa?.itens || previa.itens.length !== enviadas.length)
    return { calculo: null, erro: null, porLinha };
  const itens: ItemCalculoVenda[] = [];
  let sequencia = 0;
  previa.itens.forEach((item, i) => {
    const linha = enviadas[i]!;
    const sequencias: number[] = [];
    const desconto = lerDescontoTela(linha.desconto);
    for (const l of item.linhas) {
      sequencia += 1;
      sequencias.push(sequencia);
      const combo = l.kitComponenteId !== null;
      itens.push({
        sequencia,
        quantidade: l.quantidade,
        precoTabela: l.precoTabela,
        valorBruto: l.valorBruto,
        origemPreco: l.origemPreco as OrigemPrecoItem,
        descontoItem: !combo && item.linhas.length === 1 ? (desconto ?? null) : null,
        descontoItemOrcamento:
          !combo && item.linhas.length === 1 ? previa.orcamento?.descontoItensOrcamento[i] : undefined,
        kitGrupoId: combo ? `combo-${linha.chave}` : null,
      });
    }
    porLinha.set(linha.chave, { linhas: item.linhas, sequencias });
  });
  const invalido = (t: string) => lerDescontoTela(t) === undefined;
  if (invalido(estado.descontoTotal)) return { calculo: null, erro: 'Desconto no total inválido.', porLinha };
  if (invalido(estado.acrescimoTotal)) return { calculo: null, erro: 'Acréscimo inválido.', porLinha };
  try {
    const calculo = calcularVenda({
      itens,
      descontoTotal: lerDescontoTela(estado.descontoTotal) ?? null,
      descontoCliente:
        estado.descontoCliente && previa.descontoClientePct
          ? { percentual: previa.descontoClientePct }
          : null,
      descontoOrcamento: previa.orcamento?.descontoOrcamento ?? null,
      acrescimoTotal: lerDescontoTela(estado.acrescimoTotal) ?? null,
      valorFrete: textoDecimal(estado.valorFrete) ?? '0',
    });
    return { calculo, erro: null, porLinha };
  } catch (e) {
    if (e instanceof ErroCalculoVenda) return { calculo: null, erro: e.message, porLinha };
    throw e;
  }
}

/** Os vencimentos mensais a partir de hoje (`vendas.gera_datas_parcelamento`), no formato da tela. */
export function vencimentosGerados(
  valor: string,
  parcelas: number,
  hoje = diaOperacionalHoje(),
): VencimentoForm[] {
  return parcelasMensaisVenda(hoje, textoDecimal(valor) ?? '0', parcelas).map((p) => ({
    vencimento: p.vencimento,
    valor: dinheiroTela(p.valor),
  }));
}

// ---------------------------------------------------------------- as recusas do Finalizar

interface Recusa {
  mensagem: string;
  faltas: FaltaEstoqueFinalizar[];
  /** O limite de crédito (F4-B24): com `podeLiberar`, a recusa oferece o "Vender assim mesmo". */
  limite?: DetalhesLimiteCreditoExcedido | null;
}

function recusaDoErro(e: unknown): Recusa {
  if (e instanceof ErroRequisicao) {
    const itens = e.corpo.detalhes?.itens;
    return {
      mensagem: e.message,
      faltas:
        e.corpo.detalhes?.codigo === 'sem_estoque' && Array.isArray(itens)
          ? (itens as FaltaEstoqueFinalizar[])
          : [],
      limite:
        e.corpo.detalhes?.codigo === 'limite_credito_excedido'
          ? (e.corpo.detalhes as unknown as DetalhesLimiteCreditoExcedido)
          : null,
    };
  }
  return { mensagem: (e as Error).message, faltas: [] };
}

// ---------------------------------------------------------------- Imprimir

/**
 * O Imprimir da venda (ERP 15.4.2; F3-B58): o template padrão em vigor na loja (`impressao_venda`, A4; ou o recibo não
 * fiscal `recibo_venda`, 72 mm), com os valores da venda pelo shared (`valoresDaVenda`), na janela de impressão do
 * navegador (README do ERP › decisão 127).
 */
export async function imprimirVenda(
  v: VendaDetalhe,
  tipo: 'impressao_venda' | 'recibo_venda' = 'impressao_venda',
): Promise<void> {
  try {
    const padrao = await carregarTemplatePadrao(tipo, v.lojaId);
    const r = renderizarPadrao(padrao, (base, fuso) =>
      valoresDaVenda({ ...v, frete: v.valorFrete }, base, fuso),
    );
    if (!r) {
      notifications.show({
        color: 'yellow',
        message:
          tipo === 'recibo_venda'
            ? 'Não há template do recibo de venda: escolha um em Configurações › Vendas.'
            : 'Não há template de impressão da venda: escolha um em Configurações › Vendas.',
      });
      return;
    }
    const titulo = `${tipo === 'recibo_venda' ? 'Recibo' : 'Venda'} ${v.numeroExibicao}`;
    if (!imprimirDocumento(titulo, r.formato, r.conteudo))
      notifications.show({
        color: 'yellow',
        message: 'O navegador bloqueou a janela de impressão: libere os pop-ups.',
      });
  } catch (e) {
    notifications.show({ color: 'red', message: (e as Error).message });
  }
}

/**
 * O botão Imprimir da venda. A venda do ERP sem documento fiscal oferece também o recibo não fiscal quando a loja usa
 * recibo (`vendas.usa_recibo`, lida no padrão do `recibo_venda`: `emUso`) e tem o template; senão, imprime a venda.
 */
export function BotaoImprimirVenda({ venda, ml }: { venda: VendaDetalhe; ml?: string }) {
  const semDocumento =
    venda.canal === 'erp' && !(STATUS_FISCAL_COM_DOCUMENTO as readonly string[]).includes(venda.statusFiscal);
  const recibo = useQuery({
    queryKey: ['template-padrao', 'recibo_venda', venda.lojaId],
    queryFn: () => carregarTemplatePadrao('recibo_venda', venda.lojaId),
    enabled: semDocumento,
    staleTime: 60_000,
  });
  const comRecibo = semDocumento && recibo.data?.emUso === true && recibo.data.template !== null;
  if (!comRecibo)
    return (
      <Button
        ml={ml}
        variant="default"
        leftSection={<IconPrinter size={16} />}
        onClick={() => void imprimirVenda(venda)}
      >
        Imprimir
      </Button>
    );
  return (
    <Menu position="bottom-end" withinPortal={false}>
      <Menu.Target>
        <Button ml={ml} variant="default" leftSection={<IconPrinter size={16} />}>
          Imprimir
        </Button>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => void imprimirVenda(venda)}>Venda (A4)</Menu.Item>
        <Menu.Item onClick={() => void imprimirVenda(venda, 'recibo_venda')}>Recibo não fiscal</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

// ---------------------------------------------------------------- a tela

const ABAS_FORMULARIO = ['dados', 'complementos', 'financeiro', 'fiscal', 'historico'] as const;

/** `/vendas/nova` (ERP 15.4.2): o formulário vazio; o primeiro Gravar cria o rascunho e abre `/vendas/:id`. */
export function NovaVenda() {
  useDocumentTitle('Nova venda · GenesisPDV');
  return <FormularioVenda venda={null} />;
}

/** O aviso fixo da venda do ERP antes da fase fiscal (F3-Q38 = D108). */
export function AvisoSemDocumento() {
  return (
    <Alert color="yellow" icon={<IconAlertTriangle size={18} />} data-testid="aviso-sem-documento">
      {AVISO_VENDA_ERP_SEM_DOCUMENTO}
    </Alert>
  );
}

export function FormularioVenda({ venda }: { venda: VendaDetalhe | null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { aba } = useParams();
  const pode = usePode();
  const eu = useEu();
  const queryClient = useQueryClient();
  const { lojaId: lojaContexto } = useLojaContexto();
  const [estado, setEstado] = useState<EstadoVenda>(() =>
    estadoInicial(venda, lojaContexto ?? (eu.lojas.length === 1 ? eu.lojas[0]!.id : null)),
  );
  const [abaNova, setAbaNova] = useState<string>('dados');
  // A recusa do Finalizar da venda nova chega pela navegação para o rascunho que o Finalizar criou (ver `finalizar`).
  const [recusa, setRecusa] = useState<Recusa | null>(
    () => (location.state as { recusa?: Recusa } | null)?.recusa ?? null,
  );
  // Lida a recusa, ela sai do histórico: recarregar a página não a mostra de novo.
  useEffect(() => {
    if ((location.state as { recusa?: Recusa } | null)?.recusa)
      navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);
  const [mostrarErros, setMostrarErros] = useState(false);
  const [confirmarFinalizar, setConfirmarFinalizar] = useState(false);
  const [confirmarDescartar, setConfirmarDescartar] = useState(false);
  const atual = venda
    ? (ABAS_FORMULARIO as readonly string[]).includes(aba ?? '')
      ? aba!
      : 'dados'
    : abaNova;
  const mudar = (f: (e: EstadoVenda) => EstadoVenda) => {
    setRecusa(null);
    setEstado(f);
  };
  const lojaId = estado.lojaId;

  const opcoes = useQuery({
    queryKey: ['venda-opcoes-erp', lojaId],
    queryFn: ({ signal }) =>
      apiErp.get<OpcoesVendaErp>(`/vendas/opcoes-erp${query({ lojaId: lojaId! })}`, { sinal: signal }),
    enabled: !!lojaId,
    staleTime: 60_000,
  });
  const formas = opcoes.data?.formas ?? [];
  const cfg = opcoes.data?.configuracoes;

  // A prévia: o corpo sem o cadastro (o combo vai pelas escolhas já feitas), com 400 ms de folga.
  const [cadastros, setCadastros] = useState<ReadonlyMap<string, ProdutoPreviaVenda>>(new Map());
  const { enviadas, corpo } = useMemo(() => corpoDaVenda(estado, cadastros), [estado, cadastros]);
  // As chaves das linhas vão junto (e saem antes do envio): a resposta casa com as linhas que a pediram.
  const corpoPrevia = useMemo(
    () =>
      lojaId
        ? JSON.stringify({
            chaves: enviadas.map((l) => l.chave),
            lojaId,
            // O rascunho que já existe: a prévia segue a conversão do orçamento dele (F3-B62).
            vendaId: venda?.id ?? null,
            clienteId: corpo.clienteId,
            tipoPreco: corpo.tipoPreco,
            descontoCliente: corpo.descontoCliente,
            itens: corpo.itens,
            pagamentos: corpo.pagamentos,
          })
        : null,
    [lojaId, corpo, enviadas, venda?.id],
  );
  const [corpoAtrasado] = useDebouncedValue(corpoPrevia, 400);
  const previa = useQuery({
    queryKey: ['venda-previa', corpoAtrasado],
    queryFn: async ({ signal }) => {
      const { chaves, ...pedido } = JSON.parse(corpoAtrasado!) as PreviaVendaErpEntrada & {
        chaves: string[];
      };
      const r = await apiErp.post<PreviaVendaErp>('/vendas/previa', pedido, { sinal: signal });
      setCadastros((antes) => {
        const novo = new Map(antes);
        for (const p of r.produtos) novo.set(p.id, p);
        return novo;
      });
      return { r, chaves };
    },
    enabled: !!corpoAtrasado && (pode('vendas.criar') || pode('vendas.editar')),
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const resposta = previa.data?.r ?? null;
  // A prévia vale para as linhas que ela calculou; se a grade mudou desde então, os totais esperam a próxima.
  const previaAtual =
    resposta && previa.data!.chaves.join('|') === enviadas.map((l) => l.chave).join('|') ? resposta : null;
  const totais = useMemo(() => totaisAoVivo(previaAtual, enviadas, estado), [previaAtual, enviadas, estado]);
  const erroItemChave =
    resposta?.erro?.item && previa.data!.chaves[resposta.erro.item - 1]
      ? previa.data!.chaves[resposta.erro.item - 1]!
      : null;

  const cliente = useQuery({
    queryKey: ['pessoa', estado.cliente?.id],
    queryFn: ({ signal }) =>
      apiErp.get<PessoaDetalhe>(`/pessoas/${segmento(estado.cliente!.id)}`, { sinal: signal }),
    enabled: !!estado.cliente && pode('pessoas.ver'),
    staleTime: 60_000,
  });
  const enderecos = (cliente.data?.enderecos ?? []).map((x) => ({
    value: x.id,
    label:
      [x.logradouro, x.numero, x.bairro, x.municipioNome && `${x.municipioNome}/${x.uf ?? ''}`]
        .filter(Boolean)
        .join(', ') || 'Endereço sem logradouro',
  }));

  // ------------------------------------------------ gravar, finalizar, descartar
  const corpoCompleto = () => corpo;
  const aoErro = (e: unknown) => {
    if (e instanceof ErroRequisicao && e.status === 409) {
      notifications.show({
        color: 'red',
        message: 'A venda foi alterada por outra pessoa enquanto você editava: a tela foi recarregada.',
      });
      if (venda) void queryClient.invalidateQueries({ queryKey: ['venda', venda.id] });
      return;
    }
    setRecusa(recusaDoErro(e));
  };
  const criar = () =>
    apiErp.post<VendaDetalhe>('/vendas', {
      lojaId: lojaId!,
      ...corpoCompleto(),
    } as CriarRascunhoVendaEntrada);
  const gravar = useMutation({
    mutationFn: async () =>
      venda
        ? apiErp.put<VendaDetalhe>(`/vendas/${segmento(venda.id)}`, {
            versao: venda.versao,
            ...corpoCompleto(),
          })
        : criar(),
    onSuccess: (v) => {
      queryClient.setQueryData(['venda', v.id], v);
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      notifications.show({ color: 'green', message: `Rascunho ${v.numeroExibicao} gravado.` });
      if (!venda) navigate(`/vendas/${v.id}`, { replace: true });
    },
    onError: aoErro,
  });
  // O rascunho que o Finalizar da venda nova criou: se o /finalizar recusar, a tela passa a ser dele (abaixo).
  const criadaNoFinalizar = useRef<VendaDetalhe | null>(null);
  // F4-B24 (F4-Q11 = D304): `confirmarLimite` é o "Vender assim mesmo" de quem tem `pessoas.editar_credito`.
  const finalizar = useMutation({
    mutationFn: async (confirmarLimite: boolean) => {
      criadaNoFinalizar.current = null;
      const base = venda ?? (criadaNoFinalizar.current = await criar());
      return apiErp.post<RespostaFinalizarVenda>(`/vendas/${segmento(base.id)}/finalizar`, {
        versao: base.versao,
        ...corpoCompleto(),
        ...(confirmarLimite ? { confirmarLimite: true } : {}),
      });
    },
    onSuccess: (r) => {
      setConfirmarFinalizar(false);
      const { jaFinalizada, avisos, ...detalhe } = r;
      queryClient.setQueryData(['venda', r.id], detalhe);
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      notifications.show({
        color: 'green',
        message: jaFinalizada
          ? `A venda ${r.numeroExibicao} já estava finalizada.`
          : `Venda ${r.numeroExibicao} finalizada.`,
      });
      for (const a of avisos)
        notifications.show({
          color: 'yellow',
          title: 'Limite de crédito',
          message: a.mensagem,
          autoClose: false,
        });
      navigate(`/vendas/${r.id}`, { replace: true });
    },
    onError: (e) => {
      setConfirmarFinalizar(false);
      const criada = criadaNoFinalizar.current;
      if (!venda && criada) {
        // ERP 15.4.2: a Nova venda gera um rascunho. O `POST /vendas` já gravou; o /finalizar recusou (422) numa
        // transação que voltou inteira, e o rascunho continua lá. A tela abre o rascunho (`/vendas/:id`, com a
        // recusa), e o próximo Gravar ou Finalizar vai para o mesmo id, sem criar outro (nem gastar outro número).
        queryClient.setQueryData(['venda', criada.id], criada);
        void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
        notifications.show({
          color: 'yellow',
          message: `Rascunho ${criada.numeroExibicao} gravado; a venda não foi finalizada.`,
        });
        navigate(`/vendas/${criada.id}/${abaNova}`, { replace: true, state: { recusa: recusaDoErro(e) } });
        return;
      }
      aoErro(e);
    },
  });
  const descartar = useMutation({
    mutationFn: () => apiErp.del(`/vendas/${segmento(venda!.id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'vendas'] });
      notifications.show({ color: 'green', message: 'Rascunho excluído.' });
      navigate('/vendas');
    },
    onError: aoErro,
  });
  const ocupado = gravar.isPending || finalizar.isPending || descartar.isPending;

  // ------------------------------------------------ a grade
  const validarLinha = (l: LinhaVenda): Partial<Record<keyof LinhaVenda | '_linha', string>> => {
    const erros: Partial<Record<keyof LinhaVenda | '_linha', string>> = {};
    if (!l.produto) erros.produto = 'Escolha o produto';
    if (quantidadeValida(l.quantidade) === null) erros.quantidade = 'Quantidade inválida';
    if (l.preco.trim() && textoDecimal(l.preco) === null) erros.preco = 'Preço inválido';
    if (lerDescontoTela(l.desconto) === undefined) erros.desconto = 'Use R$ (2,50) ou % (10%)';
    if (l.chave === erroItemChave && resposta?.erro) erros._linha = resposta.erro.mensagem;
    return erros;
  };
  const alterarLinha = (chave: string, f: (l: LinhaVenda) => LinhaVenda) =>
    mudar((e) => ({ ...e, itens: e.itens.map((l) => (l.chave === chave ? f(l) : l)) }));
  const cadastroDe = (l: LinhaVenda) => (l.produto ? cadastros.get(l.produto.id) : undefined);
  const podeAlterarPreco = pode('vendas.alterar_preco');
  const calculoDaLinha = (l: LinhaVenda) => {
    const p = totais.porLinha.get(l.chave);
    if (!p || !totais.calculo) return null;
    const itens = totais.calculo.itens.filter((i) => p.sequencias.includes(i.sequencia));
    const total = itens.reduce(
      (s, i) => s.plus(dec(i.valorBruto)).minus(dec(i.descontoItem)).minus(dec(i.descontoPromocao)),
      dec(0),
    );
    return { linhas: p.linhas, total: decTexto(total, 2) };
  };
  const saldoDe = (l: LinhaVenda, cad: ProdutoPreviaVenda | undefined): string | null => {
    if (!cad) return null;
    if (l.loteId) return cad.lotes.find((x) => x.id === l.loteId)?.saldo ?? null;
    const s = cad.saldos.find((x) => x.variacaoId === (l.variacaoId || null));
    // O lote sem saldo (nulo) é o estoque da loja fora dos permitidos do usuário: a coluna fica vazia, não 0.
    return s ? s.quantidade : cad.saldos.length || cad.lotes.some((x) => x.saldo !== null) ? '0' : null;
  };

  const colunas: ColunaGrade<LinhaVenda>[] = [
    {
      campo: 'produto',
      rotulo: 'Produto',
      tipo: 'texto',
      largura: 320,
      editor: ({ linha, campo }) => {
        const cad = cadastroDe(linha);
        const conhecido =
          linha.produto && cad ? { ...linha.produto, codigo: cad.codigo, nome: cad.nome } : linha.produto;
        return (
          <Stack gap={4}>
            <SeletorProduto
              value={linha.produto?.id ?? null}
              produto={conhecido}
              onChange={(_, p: ProdutoOpcao | null) =>
                alterarLinha(linha.chave, (l) => ({
                  ...l,
                  produto: p,
                  variacaoId: '',
                  codigoBarrasId: null,
                  loteId: '',
                  preco: '',
                  desconto: '',
                  complementos: [],
                  combo: {},
                }))
              }
              size="xs"
              error={!!campo['aria-invalid']}
              ref={campo.ref as never}
              onKeyDown={campo.onKeyDown as never}
              aria-label={campo['aria-label']}
              disabled={campo.disabled}
            />
            {cad && (
              <EscolhasDoProduto linha={linha} cadastro={cad} aoMudar={(f) => alterarLinha(linha.chave, f)} />
            )}
          </Stack>
        );
      },
    },
    {
      campo: 'loteId',
      rotulo: 'Lote',
      tipo: 'selecao',
      largura: 170,
      editor: ({ linha, campo }) => {
        const cad = cadastroDe(linha);
        const daVariacao = (cad?.lotes ?? []).filter(
          (x) => !x.variacaoId || x.variacaoId === (linha.variacaoId || null),
        );
        // O vencido não é oferecido (a API o recusa, decisão 288 / D287); o inativo nem vem na prévia.
        const lotes = daVariacao.filter((x) => !x.vencido);
        const gravado = linha.loteId && !lotes.some((x) => x.id === linha.loteId) ? linha.loteId : null;
        const gravadoVencido = gravado ? daVariacao.find((x) => x.id === gravado) : undefined;
        const rotuloLote = (x: (typeof daVariacao)[number]) =>
          `${x.lote}${x.validade ? ` · val. ${x.validade.split('-').reverse().join('/')}` : ''}${x.saldo === null ? '' : ` (${qtdTela(x.saldo)})`}`;
        if (!cad || cad.tipo === 'kit' || (lotes.length === 0 && !gravado))
          return <Text size="sm">{linha.loteId ? 'Lote gravado' : '—'}</Text>;
        return (
          <NativeSelect
            size="xs"
            data={[
              { value: '', label: 'FEFO (o que vence primeiro, sem os vencidos)' },
              ...lotes.map((x) => ({ value: x.id, label: rotuloLote(x) })),
              // O lote já gravado que venceu ou foi inativado depois: fica visível para o usuário trocá-lo.
              ...(gravado
                ? [
                    {
                      value: gravado,
                      label: gravadoVencido
                        ? `${rotuloLote(gravadoVencido)} · vencido: escolha outro`
                        : 'Lote gravado (inativo): escolha outro',
                    },
                  ]
                : []),
            ]}
            value={linha.loteId}
            onChange={(ev) => {
              const loteId = ev.currentTarget.value;
              alterarLinha(linha.chave, (l) => ({ ...l, loteId }));
            }}
            ref={campo.ref as never}
            onKeyDown={campo.onKeyDown as never}
            aria-label={campo['aria-label']}
            disabled={campo.disabled}
          />
        );
      },
    },
    { campo: 'quantidade', rotulo: 'Qtd', tipo: 'numero', largura: 90 },
    {
      campo: 'preco',
      rotulo: 'Preço',
      tipo: 'dinheiro',
      largura: 110,
      editor: ({ linha, campo }) => {
        const cad = cadastroDe(linha);
        const calc = calculoDaLinha(linha);
        const doServidor =
          calc && calc.linhas.length === 1
            ? formatarDecimal(Number(calc.linhas[0]!.precoUnitario), 2)
            : calc && cad?.tipo === 'kit'
              ? formatarDecimal(
                  Number(calc.linhas.reduce((s, x) => s.plus(dec(x.valorBruto)), dec(0))) /
                    (lerDecimal(linha.quantidade) ?? 1),
                  2,
                )
              : '';
        const editavel = !!cad && cad.tipo !== 'kit' && (cad.pedePreco || podeAlterarPreco);
        return (
          <TextInput
            size="xs"
            value={linha.preco}
            placeholder={doServidor}
            onChange={(ev) => {
              const preco = ev.currentTarget.value;
              alterarLinha(linha.chave, (l) => ({ ...l, preco }));
            }}
            error={!!campo['aria-invalid']}
            ref={campo.ref as never}
            onKeyDown={campo.onKeyDown as never}
            aria-label={campo['aria-label']}
            disabled={campo.disabled || !editavel}
          />
        );
      },
    },
    {
      campo: 'desconto',
      rotulo: 'Desconto',
      tipo: 'texto',
      largura: 100,
      editor: ({ linha, campo }) => (
        <TextInput
          size="xs"
          value={linha.desconto}
          placeholder="R$ ou %"
          onChange={(ev) => {
            const desconto = ev.currentTarget.value;
            alterarLinha(linha.chave, (l) => ({ ...l, desconto }));
          }}
          error={!!campo['aria-invalid']}
          ref={campo.ref as never}
          onKeyDown={campo.onKeyDown as never}
          aria-label={campo['aria-label']}
          disabled={campo.disabled || cadastroDe(linha)?.tipo === 'kit'}
        />
      ),
    },
    {
      campo: 'combo',
      rotulo: 'Total',
      tipo: 'leitura',
      largura: 100,
      formato: (l) => {
        const c = calculoDaLinha(l);
        return c ? reais(c.total) : '—';
      },
    },
    {
      campo: 'complementos',
      rotulo: 'Saldo',
      tipo: 'leitura',
      largura: 90,
      formato: (l) => {
        const s = saldoDe(l, cadastroDe(l));
        if (s === null) return '—';
        const falta = !!cfg?.validaEstoque && dec(s).lt(dec(quantidadeValida(l.quantidade) ?? '0'));
        return (
          <Text size="sm" c={falta ? 'red' : undefined} data-testid="saldo-linha">
            {qtdTela(s)}
          </Text>
        );
      },
    },
  ];

  // ------------------------------------------------ o financeiro
  const totalVenda = totais.calculo?.total ?? null;
  const somaPagamentos = estado.pagamentos.reduce(
    (s, p) => s.plus(dec(textoDecimal(p.valor) ?? '0')),
    dec(0),
  );
  const falta = totalVenda ? dec(totalVenda).minus(somaPagamentos) : null;
  const alterarPagamento = (chave: string, f: (p: PagamentoForm) => PagamentoForm) =>
    mudar((e) => ({
      ...e,
      pagamentos: e.pagamentos.map((p) => {
        if (p.chave !== chave) return p;
        const novo = f(p);
        const forma = formas.find((x) => x.id === novo.formaPagamentoId);
        // Os vencimentos mensais (editáveis) da forma a prazo, com a chave ligada; a mão do usuário prevalece.
        if (
          forma?.aPrazo &&
          cfg?.geraDatasParcelamento &&
          !novo.vencimentosEditados &&
          textoDecimal(novo.valor)
        )
          return { ...novo, vencimentos: vencimentosGerados(novo.valor, novo.parcelas) };
        if (!forma?.aPrazo) return { ...novo, vencimentos: null, vencimentosEditados: false };
        return novo;
      }),
    }));

  // ERP 15.4.2 (Pagamentos): o pagamento em parcelas numa forma que permite parcelar põe o preço parcelado nos itens
  // que o têm (quem decide é o servidor, PDV 11.2; a prévia marca a linha com a origem `parcelado`). Quando a prévia
  // mostra o preço parcelado, a tela pede a confirmação do novo total; não confirmar volta os pagamentos a 1 parcela.
  // O rascunho que já abre com o preço parcelado vale como confirmado; sem pagamento parcelado, a confirmação zera.
  const pagamentoParcelado = estado.pagamentos.some((p) => p.parcelas > 1);
  const [parceladoAceito, setParceladoAceito] = useState(
    () => !!venda?.itens.some((i) => i.origemPreco === 'parcelado'),
  );
  if (parceladoAceito && !pagamentoParcelado) setParceladoAceito(false);
  const precoParcelado = !!previaAtual?.itens?.some((i) =>
    i.linhas.some((l) => l.origemPreco === 'parcelado'),
  );
  const confirmarParcelado = precoParcelado && pagamentoParcelado && !parceladoAceito && !confirmarFinalizar;
  const voltarUmaParcela = () => {
    for (const p of estado.pagamentos)
      if (p.parcelas > 1)
        alterarPagamento(p.chave, (x) => ({ ...x, parcelas: 1, vencimentosEditados: false }));
  };

  // O limite de desconto do usuário (`limiteDescontoPct`, a mesma conta do servidor, `vendaCabeNoLimite` do shared):
  // a tela avisa antes de gravar; quem tem `vendas.desconto_acima_limite` passa sem aviso.
  const limiteDesconto = opcoes.data?.limiteDescontoPct;
  const descontoAcimaDoLimite =
    !!totais.calculo &&
    limiteDesconto !== undefined &&
    !pode('vendas.desconto_acima_limite') &&
    !vendaCabeNoLimite(totais.calculo, limiteDesconto);

  // D244: criar a venda é só com `vendas.criar`; o `vendas.editar` vale para o rascunho que já existe.
  const lancar = venda ? pode('vendas.criar') || pode('vendas.editar') : pode('vendas.criar');
  const semLoja = !lojaId;
  const vencimentoInvalido = estado.pagamentos.some(
    (p) =>
      p.vencimentos &&
      !p.vencimentos
        .reduce((s, x) => s.plus(dec(textoDecimal(x.valor) ?? '0')), dec(0))
        .eq(dec(textoDecimal(p.valor) ?? '0')),
  );
  const podeGravar = lancar && !semLoja && !ocupado;
  const tentar = (acao: () => void) => {
    setMostrarErros(true);
    const comErro = estado.itens.some(
      (l) => !(l.produto === null && !l.desconto && !l.preco) && Object.keys(validarLinha(l)).length > 0,
    );
    if (comErro) {
      setRecusa({ mensagem: 'Corrija os itens marcados em vermelho.', faltas: [] });
      return;
    }
    acao();
  };

  return (
    <Stack gap="md">
      <Anchor component={Link} to="/vendas" size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Vendas
        </Group>
      </Anchor>
      <Group gap="xs">
        <Title order={2} size="h3">
          {venda ? `Venda ${venda.numeroExibicao}` : 'Nova venda'}
        </Title>
        <Badge variant="light" color="gray">
          Rascunho
        </Badge>
        <Group gap="xs" ml="auto">
          <Button
            variant="default"
            leftSection={<IconArrowLeft size={16} />}
            onClick={() => navigate('/vendas')}
            disabled={ocupado}
          >
            Voltar
          </Button>
          <Button
            variant="default"
            color="red"
            leftSection={<IconX size={16} />}
            onClick={() => (venda ? setConfirmarDescartar(true) : navigate('/vendas'))}
            disabled={ocupado}
          >
            Cancelar
          </Button>
          {venda && <BotaoImprimirVenda venda={venda} />}
          <Button
            variant="light"
            leftSection={<IconDeviceFloppy size={16} />}
            loading={gravar.isPending}
            disabled={!podeGravar}
            onClick={() => tentar(() => gravar.mutate())}
          >
            Gravar
          </Button>
          <Button
            leftSection={<IconCheck size={16} />}
            loading={finalizar.isPending}
            disabled={!podeGravar || enviadas.length === 0}
            onClick={() => tentar(() => setConfirmarFinalizar(true))}
          >
            Finalizar
          </Button>
        </Group>
      </Group>
      <AvisoSemDocumento />
      {venda?.orcamento && (
        <Alert color="teal" data-testid="aviso-orcamento-da-venda">
          Venda do orçamento{' '}
          {venda.orcamento.codigo !== null && pode('orcamentos.ver') ? (
            <Anchor component={Link} to={`/vendas/orcamentos/${venda.orcamento.id}`}>
              {venda.orcamento.codigo}
            </Anchor>
          ) : (
            (venda.orcamento.codigo ?? '')
          )}
          {venda.orcamento.precos === 'manter'
            ? ' com os preços do orçamento'
            : venda.orcamento.precos === 'atualizar'
              ? ' com os preços atuais'
              : ''}
          . Os descontos do orçamento não contam no seu limite e acompanham a quantidade (menos quantidade,
          menos desconto); o que você der por cima conta. Excluir o rascunho devolve o orçamento.
        </Alert>
      )}
      {descontoAcimaDoLimite && (
        <Alert color="yellow" icon={<IconAlertTriangle size={18} />} data-testid="aviso-limite-desconto">
          O desconto passa do seu limite ({dec(limiteDesconto!).toString().replace('.', ',')}%): o Gravar e o
          Finalizar recusam sem a permissão Vendas: Desconto acima do limite.
        </Alert>
      )}
      {recusa && (
        <Alert
          color="red"
          icon={<IconAlertTriangle size={18} />}
          title="Não foi possível"
          data-testid="recusa-venda"
        >
          {recusa.mensagem}
          {recusa.limite?.podeLiberar && pode('pessoas.editar_credito') && venda?.status === 'rascunho' && (
            <Group mt="xs">
              <Button
                size="xs"
                color="red"
                variant="light"
                loading={finalizar.isPending}
                disabled={ocupado}
                data-testid="vender-assim-mesmo"
                onClick={() => finalizar.mutate(true)}
              >
                Vender assim mesmo
              </Button>
              <Text size="xs" c="dimmed">
                Fica na auditoria; se o saldo do cliente passar do limite, abre o alerta no cadastro dele.
              </Text>
            </Group>
          )}
          {recusa.faltas.length > 0 && (
            <Stack gap={2} mt="xs">
              {recusa.faltas.map((f) => (
                <Text size="sm" key={`${f.produtoId}|${f.variacaoId ?? ''}`}>
                  {f.produto}: faltam {qtdTela(f.falta)}
                </Text>
              ))}
            </Stack>
          )}
        </Alert>
      )}
      <Tabs
        value={atual}
        onChange={(a) =>
          venda
            ? navigate(`/vendas/${venda.id}/${a ?? 'dados'}`, { replace: true })
            : setAbaNova(a ?? 'dados')
        }
      >
        <Tabs.List>
          <Tabs.Tab value="dados">Dados gerais</Tabs.Tab>
          <Tabs.Tab value="complementos">Complementos</Tabs.Tab>
          <Tabs.Tab value="financeiro">Financeiro</Tabs.Tab>
          <Tabs.Tab value="fiscal">Documento fiscal</Tabs.Tab>
          {venda && <Tabs.Tab value="historico">Histórico</Tabs.Tab>}
        </Tabs.List>
        <Tabs.Panel value="dados" pt="md">
          <Stack gap="md">
            <SimpleGrid cols={{ base: 1, md: 3 }}>
              <SeletorLoja
                label="Loja"
                required
                value={lojaId}
                onChange={(l) => mudar((e) => ({ ...e, lojaId: l }))}
                disabled={!!venda}
                description={venda ? 'O rascunho nasce na loja e não muda.' : undefined}
              />
              <SeletorPessoa
                label="Cliente"
                placeholder="Consumidor final"
                value={estado.cliente?.id ?? null}
                pessoa={
                  cliente.data
                    ? {
                        id: cliente.data.id,
                        codigo: cliente.data.codigo,
                        tipo: cliente.data.tipo,
                        nome: cliente.data.nome,
                        apelido: cliente.data.apelido,
                        cpfCnpj: cliente.data.cpfCnpj,
                        ativa: cliente.data.ativa,
                        excluida: false,
                      }
                    : estado.cliente
                }
                onChange={(_, p) =>
                  mudar((e) => ({ ...e, cliente: p, enderecoEntregaId: null, enderecoFaturamentoId: null }))
                }
                categoria="cliente"
              />
              <Select
                label="Vendedor"
                placeholder="Sem vendedor"
                clearable
                required={!!cfg?.forcaEscolhaVendedor}
                data={(opcoes.data?.vendedores ?? []).map((x) => ({
                  value: x.id,
                  label: `${x.codigo} - ${x.nome}`,
                }))}
                value={estado.vendedorId}
                onChange={(id) => mudar((e) => ({ ...e, vendedorId: id }))}
              />
              <NativeSelect
                label="Tipo de preço"
                data={[
                  { value: 'varejo', label: 'Varejo' },
                  { value: 'atacado', label: 'Atacado' },
                ]}
                value={estado.tipoPreco}
                onChange={(ev) => {
                  const tipoPreco = ev.currentTarget.value as 'varejo' | 'atacado';
                  mudar((e) => ({ ...e, tipoPreco }));
                }}
              />
              <TextInput
                label="CPF/CNPJ na nota"
                value={estado.cpfCnpjNota}
                onChange={(ev) => {
                  const v = ev.currentTarget.value;
                  mudar((e) => ({ ...e, cpfCnpjNota: v }));
                }}
              />
              <TextInput
                label="Nome na nota"
                maxLength={60}
                value={estado.nomeNota}
                onChange={(ev) => {
                  const v = ev.currentTarget.value;
                  mudar((e) => ({ ...e, nomeNota: v }));
                }}
              />
              {estado.cliente && enderecos.length > 0 && (
                <>
                  <Select
                    label="Endereço de entrega"
                    clearable
                    data={enderecos}
                    value={estado.enderecoEntregaId}
                    onChange={(id) => mudar((e) => ({ ...e, enderecoEntregaId: id }))}
                  />
                  <Select
                    label="Endereço de faturamento"
                    clearable
                    data={enderecos}
                    value={estado.enderecoFaturamentoId}
                    onChange={(id) => mudar((e) => ({ ...e, enderecoFaturamentoId: id }))}
                  />
                </>
              )}
            </SimpleGrid>
            <GradeItens
              rotulo="Itens da venda"
              linhas={estado.itens}
              aoMudar={(itens) => mudar((e) => ({ ...e, itens }))}
              colunas={colunas}
              novaLinha={linhaVazia}
              chave={(l) => l.chave}
              validar={validarLinha}
              vazia={(l) => l.produto === null && !l.desconto && !l.preco}
              mostrarErros={mostrarErros}
              somenteLeitura={!lancar}
              rotuloInserir="Inserir item"
            />
            <ResumoTotais
              totais={totais}
              carregando={previa.isFetching}
              erroPrevia={resposta?.erro?.mensagem}
            />
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="complementos" pt="md">
          <CamposComplementos
            valor={estado.complementos}
            aoMudar={(complementos) => mudar((e) => ({ ...e, complementos }))}
            exigeFrete={!!cfg?.exigeTipoFrete}
            frete={
              <TextInput
                label="Valor do frete"
                description="Entra no total da venda (não muda depois de finalizada)."
                value={estado.valorFrete}
                onChange={(ev) => {
                  const valorFrete = ev.currentTarget.value;
                  mudar((e) => ({ ...e, valorFrete }));
                }}
                error={
                  estado.valorFrete.trim() && textoDecimal(estado.valorFrete) === null
                    ? 'Valor inválido'
                    : null
                }
              />
            }
          />
        </Tabs.Panel>
        <Tabs.Panel value="financeiro" pt="md">
          <Stack gap="md">
            {(resposta?.avisos ?? []).map((a) => (
              <Alert
                key={a.codigo}
                color="yellow"
                icon={<IconAlertTriangle size={18} />}
                data-testid="aviso-limite"
              >
                {a.mensagem}
              </Alert>
            ))}
            {/* Sem `contas_receber.ver` (D306) a API não manda o em aberto nem o reservado: fica o disponível. */}
            {resposta?.credito && (
              <Text size="sm" c={resposta.credito.motivo ? 'red' : 'dimmed'} data-testid="credito-cliente">
                Crédito do cliente: disponível <b>{reais(resposta.credito.disponivel)}</b> (limite{' '}
                {reais(resposta.credito.limite)}
                {resposta.credito.limiteProprio ? '' : ', o padrão da empresa'}
                {resposta.credito.saldoAberto !== null
                  ? `; em aberto ${reais(resposta.credito.saldoAberto)}`
                  : ''}
                {resposta.credito.reservado !== null && Number(resposta.credito.reservado) > 0
                  ? `; reservado nos caixas ${reais(resposta.credito.reservado)}`
                  : ''}
                ). Esta venda põe {reais(resposta.credito.aPrazo)} no crédito.
              </Text>
            )}
            <SimpleGrid cols={{ base: 1, md: 4 }}>
              <TextInput
                label="Desconto no total"
                placeholder="R$ ou %"
                value={estado.descontoTotal}
                onChange={(ev) => {
                  const descontoTotal = ev.currentTarget.value;
                  mudar((e) => ({ ...e, descontoTotal }));
                }}
              />
              <TextInput
                label="Acréscimo"
                placeholder="R$ ou %"
                value={estado.acrescimoTotal}
                onChange={(ev) => {
                  const acrescimoTotal = ev.currentTarget.value;
                  mudar((e) => ({ ...e, acrescimoTotal }));
                }}
              />
              {resposta?.descontoClientePct && (
                <Switch
                  mt="lg"
                  label={`Desconto do cliente (${formatarDecimal(Number(resposta.descontoClientePct), 2)}%)`}
                  checked={estado.descontoCliente}
                  onChange={(ev) => {
                    const descontoCliente = ev.currentTarget.checked;
                    mudar((e) => ({ ...e, descontoCliente }));
                  }}
                />
              )}
            </SimpleGrid>
            <ResumoTotais
              totais={totais}
              carregando={previa.isFetching}
              erroPrevia={resposta?.erro?.mensagem}
            />
            <Table aria-label="Pagamentos" withTableBorder>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Forma de pagamento</Table.Th>
                  <Table.Th w={140}>Valor</Table.Th>
                  <Table.Th w={110}>Parcelas</Table.Th>
                  <Table.Th>Vencimentos</Table.Th>
                  <Table.Th w={40} />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {estado.pagamentos.map((p, i) => {
                  const forma = formas.find((x) => x.id === p.formaPagamentoId);
                  return (
                    <Table.Tr key={p.chave}>
                      <Table.Td>
                        <NativeSelect
                          size="xs"
                          aria-label={`Forma do pagamento ${i + 1}`}
                          data={[
                            { value: '', label: 'Escolha a forma' },
                            ...formas.map((x) => ({ value: x.id, label: x.descricao })),
                          ]}
                          value={p.formaPagamentoId}
                          onChange={(ev) => {
                            const formaPagamentoId = ev.currentTarget.value;
                            alterarPagamento(p.chave, (x) => ({
                              ...x,
                              formaPagamentoId,
                              parcelas: 1,
                              vencimentosEditados: false,
                              valor:
                                x.valor || (falta && falta.gt(0) ? dinheiroTela(decTexto(falta, 2)) : ''),
                            }));
                          }}
                        />
                        {forma?.exigePessoa && !estado.cliente && (
                          <Text size="xs" c="red">
                            Esta forma exige o cliente.
                          </Text>
                        )}
                      </Table.Td>
                      <Table.Td>
                        <TextInput
                          size="xs"
                          aria-label={`Valor do pagamento ${i + 1}`}
                          value={p.valor}
                          onChange={(ev) => {
                            const valor = ev.currentTarget.value;
                            alterarPagamento(p.chave, (x) => ({ ...x, valor }));
                          }}
                        />
                      </Table.Td>
                      <Table.Td>
                        <NumberInput
                          size="xs"
                          aria-label={`Parcelas do pagamento ${i + 1}`}
                          min={1}
                          max={forma?.permiteParcelar ? Math.max(1, forma.parcelasMaximo) : 1}
                          disabled={!forma?.permiteParcelar}
                          value={p.parcelas}
                          onChange={(n) =>
                            alterarPagamento(p.chave, (x) => ({
                              ...x,
                              parcelas: Math.max(1, Number(n) || 1),
                              vencimentosEditados: false,
                            }))
                          }
                        />
                      </Table.Td>
                      <Table.Td>
                        {forma?.aPrazo ? (
                          <Vencimentos
                            indice={i + 1}
                            pagamento={p}
                            aoMudar={(vencimentos) =>
                              mudar((e) => ({
                                ...e,
                                pagamentos: e.pagamentos.map((x) =>
                                  x.chave === p.chave ? { ...x, vencimentos, vencimentosEditados: true } : x,
                                ),
                              }))
                            }
                          />
                        ) : (
                          '—'
                        )}
                      </Table.Td>
                      <Table.Td>
                        <ActionIcon
                          variant="subtle"
                          color="red"
                          aria-label={`Remover pagamento ${i + 1}`}
                          onClick={() =>
                            mudar((e) => ({
                              ...e,
                              pagamentos: e.pagamentos.filter((x) => x.chave !== p.chave),
                            }))
                          }
                        >
                          <IconTrash size={16} />
                        </ActionIcon>
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
            <Group justify="space-between">
              <Button
                variant="default"
                size="xs"
                leftSection={<IconPlus size={14} />}
                onClick={() => mudar((e) => ({ ...e, pagamentos: [...e.pagamentos, pagamentoVazio()] }))}
              >
                Adicionar pagamento
              </Button>
              {falta && (
                <Text size="sm" c={falta.isZero() ? 'dimmed' : 'red'} data-testid="falta-pagar">
                  {falta.isZero()
                    ? 'Pagamentos conferem com o total.'
                    : falta.gt(0)
                      ? `Falta pagar ${reais(decTexto(falta, 2))}`
                      : `Pagamentos passam do total em ${reais(decTexto(falta.neg(), 2))} (o ERP não dá troco)`}
                </Text>
              )}
            </Group>
            {vencimentoInvalido && (
              <Text size="sm" c="red">
                A soma dos vencimentos tem de ser igual ao valor do pagamento.
              </Text>
            )}
            <Text size="xs" c="dimmed">
              Só aparecem as formas que a venda do ERP aceita nesta loja (sem vale, baixa interna, TEF nem PIX
              dinâmico). Com a integração do financeiro ligada, ao finalizar cada pagamento vira a sua conta
              (a prazo, uma parcela por vencimento), mostrada com o link na aba Financeiro da venda
              finalizada.
            </Text>
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="fiscal" pt="md">
          <Text c="dimmed">Documento fiscal: Fase 3F. {AVISO_VENDA_ERP_SEM_DOCUMENTO}</Text>
        </Tabs.Panel>
        {venda && (
          <Tabs.Panel value="historico" pt="md">
            {atual === 'historico' && <Historico entidade="vendas" registroId={venda.id} />}
          </Tabs.Panel>
        )}
      </Tabs>
      <Modal
        opened={confirmarFinalizar}
        onClose={() => setConfirmarFinalizar(false)}
        title="Finalizar a venda"
        centered
      >
        <Stack gap="sm">
          <Text size="sm">
            Finalizada, a venda baixa o estoque e não volta a ser rascunho (os complementos continuam
            editáveis, menos o valor do frete). Total: <b>{totalVenda ? reais(totalVenda) : '—'}</b>.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirmarFinalizar(false)}>
              Voltar
            </Button>
            <Button loading={finalizar.isPending} onClick={() => finalizar.mutate(false)}>
              Confirmar e finalizar
            </Button>
          </Group>
        </Stack>
      </Modal>
      <Modal opened={confirmarParcelado} onClose={voltarUmaParcela} title="Preço parcelado" centered>
        <Stack gap="sm">
          <Text size="sm">
            O pagamento em parcelas usa o preço parcelado dos itens que o têm: o total da venda passa a ser{' '}
            <b data-testid="total-parcelado">{totalVenda ? reais(totalVenda) : '—'}</b>. Confira o valor dos
            pagamentos.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={voltarUmaParcela}>
              Voltar a 1 parcela
            </Button>
            <Button onClick={() => setParceladoAceito(true)}>Confirmar o novo total</Button>
          </Group>
        </Stack>
      </Modal>
      <Modal
        opened={confirmarDescartar}
        onClose={() => setConfirmarDescartar(false)}
        title="Cancelar o rascunho"
        centered
      >
        <Stack gap="sm">
          <Text size="sm">
            O rascunho é excluído (o número dele não volta a ser usado). Nada foi lançado no estoque.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setConfirmarDescartar(false)}>
              Voltar
            </Button>
            <Button color="red" loading={descartar.isPending} onClick={() => descartar.mutate()}>
              Excluir o rascunho
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}

/** A variação, as alternativas do combo e os complementos, na célula do produto. */
function EscolhasDoProduto({
  linha,
  cadastro,
  aoMudar,
}: {
  linha: LinhaVenda;
  cadastro: ProdutoPreviaVenda;
  aoMudar: (f: (l: LinhaVenda) => LinhaVenda) => void;
}) {
  return (
    <>
      {cadastro.variacoes.length > 0 && (
        <NativeSelect
          size="xs"
          aria-label={`Variação de ${cadastro.nome}`}
          data={[
            { value: '', label: 'Escolha a variação' },
            ...cadastro.variacoes.map((v) => ({ value: v.id, label: v.nome })),
          ]}
          value={linha.variacaoId}
          onChange={(ev) => {
            const variacaoId = ev.currentTarget.value;
            aoMudar((l) => ({ ...l, variacaoId, loteId: '' }));
          }}
        />
      )}
      {cadastro.combo
        .filter((p) => p.opcoes.length > 1)
        .map((p) => (
          <NativeSelect
            key={p.componenteId}
            size="xs"
            aria-label={`${p.rotulo} do combo`}
            data={p.opcoes.map((o) => ({
              value: o.alternativaId ?? '',
              label: `${o.nome}${dec(o.acrescimo).gt(0) ? ` (+ ${reais(o.acrescimo)})` : ''}`,
            }))}
            value={linha.combo[p.componenteId] ?? ''}
            onChange={(ev) => {
              const escolha = ev.currentTarget.value;
              aoMudar((l) => ({ ...l, combo: { ...l.combo, [p.componenteId]: escolha } }));
            }}
          />
        ))}
      {cadastro.complementos.map((g) => (
        <MultiSelect
          key={g.nome}
          size="xs"
          aria-label={`Complementos: ${g.nome}`}
          placeholder={`${g.nome}${g.minimo > 0 ? ` (mín. ${g.minimo})` : ''}`}
          maxValues={g.maximo > 0 ? g.maximo : undefined}
          data={g.opcoes.map((o) => ({
            value: o.id,
            label: `${o.descricao}${dec(o.precoAdicional).gt(0) ? ` (+ ${reais(o.precoAdicional)})` : ''}`,
          }))}
          value={linha.complementos.filter((c) => g.opcoes.some((o) => o.id === c))}
          onChange={(escolhidos) =>
            aoMudar((l) => ({
              ...l,
              complementos: [
                ...l.complementos.filter((c) => !g.opcoes.some((o) => o.id === c)),
                ...escolhidos,
              ],
            }))
          }
        />
      ))}
    </>
  );
}

/** Os vencimentos (editáveis) do pagamento a prazo; "Gerar mensais" refaz pela regra do shared. */
function Vencimentos({
  indice,
  pagamento,
  aoMudar,
}: {
  indice: number;
  pagamento: PagamentoForm;
  aoMudar: (v: VencimentoForm[] | null) => void;
}) {
  const lista = pagamento.vencimentos ?? [];
  return (
    <Stack gap={4} data-testid={`vencimentos-${indice}`}>
      {lista.map((x, n) => (
        <Group key={n} gap={4} wrap="nowrap">
          <TextInput
            size="xs"
            type="date"
            aria-label={`Vencimento ${n + 1} do pagamento ${indice}`}
            value={x.vencimento}
            onChange={(ev) => {
              const vencimento = ev.currentTarget.value;
              aoMudar(lista.map((y, m) => (m === n ? { ...y, vencimento } : y)));
            }}
          />
          <TextInput
            size="xs"
            w={100}
            aria-label={`Valor da parcela ${n + 1} do pagamento ${indice}`}
            value={x.valor}
            onChange={(ev) => {
              const valor = ev.currentTarget.value;
              aoMudar(lista.map((y, m) => (m === n ? { ...y, valor } : y)));
            }}
          />
        </Group>
      ))}
      <Anchor
        component="button"
        type="button"
        size="xs"
        onClick={() => aoMudar(vencimentosGerados(pagamento.valor, pagamento.parcelas))}
      >
        Gerar vencimentos mensais
      </Anchor>
    </Stack>
  );
}

/** O resumo dos totais ao vivo (o mesmo nas abas Dados gerais e Financeiro). */
function ResumoTotais({
  totais,
  carregando,
  erroPrevia,
}: {
  totais: TotaisAoVivo;
  carregando: boolean;
  erroPrevia: string | undefined;
}) {
  const c = totais.calculo;
  return (
    <Stack gap={4} data-testid="totais-venda">
      {(totais.erro || erroPrevia) && (
        <Text size="sm" c="red">
          {totais.erro ?? erroPrevia}
        </Text>
      )}
      <Group justify="flex-end" gap="xl">
        <Text size="sm">
          Subtotal: <b>{c ? reais(c.subtotalBruto) : '—'}</b>
        </Text>
        <Text size="sm">
          Descontos: <b>{c ? reais(decTexto(dec(c.descontoItens).plus(dec(c.descontoTotal)), 2)) : '—'}</b>
        </Text>
        <Text size="sm">
          Acréscimo: <b>{c ? reais(c.acrescimoTotal) : '—'}</b>
        </Text>
        <Text size="sm">
          Frete: <b>{c ? reais(c.valorFrete) : '—'}</b>
        </Text>
        <Text size="md">
          Total: <b data-testid="total-venda">{c ? reais(c.total) : carregando ? 'calculando…' : '—'}</b>
        </Text>
      </Group>
    </Stack>
  );
}

/**
 * Os campos da aba Complementos (ERP 15.4.2): data de entrega, observações, frete (modalidade, tipo, transportadora) e
 * os volumes. `frete` é o campo do valor do frete, que só o rascunho mostra (D247).
 */
export function CamposComplementos({
  valor,
  aoMudar,
  exigeFrete,
  frete,
  somenteLeitura = false,
}: {
  valor: ComplementosForm;
  aoMudar: (c: ComplementosForm) => void;
  exigeFrete: boolean;
  frete?: ReactNode;
  somenteLeitura?: boolean;
}) {
  const mudarCampo = <K extends keyof ComplementosForm>(k: K, v: ComplementosForm[K]) =>
    aoMudar({ ...valor, [k]: v });
  const mudarVolume = (chave: string, campo: keyof Omit<VolumeForm, 'chave'>, v: string) =>
    mudarCampo(
      'volumes',
      valor.volumes.map((x) => (x.chave === chave ? { ...x, [campo]: v } : x)),
    );
  return (
    <Stack gap="md">
      <SimpleGrid cols={{ base: 1, md: 3 }}>
        <TextInput
          type="date"
          label="Data de entrega"
          value={valor.dataEntrega}
          readOnly={somenteLeitura}
          onChange={(ev) => mudarCampo('dataEntrega', ev.currentTarget.value)}
        />
        <NativeSelect
          label="Modalidade do frete"
          required={exigeFrete}
          disabled={somenteLeitura}
          data={[
            { value: '', label: 'Não informada' },
            ...MODALIDADES_FRETE_VENDA.map((m) => ({ value: m, label: ROTULOS_MODALIDADE_FRETE[m] ?? m })),
          ]}
          value={valor.freteModalidade}
          onChange={(ev) => mudarCampo('freteModalidade', ev.currentTarget.value)}
        />
        <NativeSelect
          label="Tipo do frete"
          disabled={somenteLeitura}
          data={[
            { value: '', label: 'Não informado' },
            ...TIPOS_FRETE_VENDA.map((t) => ({ value: t, label: ROTULOS_TIPO_FRETE[t] })),
          ]}
          value={valor.freteTipo}
          onChange={(ev) => mudarCampo('freteTipo', ev.currentTarget.value)}
        />
        <SeletorPessoa
          label="Transportadora"
          value={valor.transportadora?.id ?? null}
          pessoa={valor.transportadora}
          onChange={(_, p) => mudarCampo('transportadora', p)}
          categoria="transportadora"
          disabled={somenteLeitura}
        />
        {frete}
      </SimpleGrid>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Textarea
          label="Observação"
          autosize
          minRows={2}
          maxLength={2000}
          readOnly={somenteLeitura}
          value={valor.observacao}
          onChange={(ev) => mudarCampo('observacao', ev.currentTarget.value)}
        />
        <Textarea
          label="Observação da NF-e"
          description="Vai para a nota quando a fase fiscal chegar."
          autosize
          minRows={2}
          maxLength={2000}
          readOnly={somenteLeitura}
          value={valor.observacaoNfe}
          onChange={(ev) => mudarCampo('observacaoNfe', ev.currentTarget.value)}
        />
      </SimpleGrid>
      <Stack gap={4}>
        <Text fw={600} size="sm">
          Volumes
        </Text>
        {valor.volumes.length > 0 && (
          <Table aria-label="Volumes" withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Qtd</Table.Th>
                <Table.Th>Espécie</Table.Th>
                <Table.Th>Marca</Table.Th>
                <Table.Th>Numeração</Table.Th>
                <Table.Th>Peso líquido (kg)</Table.Th>
                <Table.Th>Peso bruto (kg)</Table.Th>
                <Table.Th w={40} />
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {valor.volumes.map((x, i) => (
                <Table.Tr key={x.chave}>
                  {(['quantidade', 'especie', 'marca', 'numeracao', 'pesoLiquido', 'pesoBruto'] as const).map(
                    (c) => (
                      <Table.Td key={c}>
                        <TextInput
                          size="xs"
                          aria-label={`${c} do volume ${i + 1}`}
                          readOnly={somenteLeitura}
                          value={x[c]}
                          onChange={(ev) => mudarVolume(x.chave, c, ev.currentTarget.value)}
                        />
                      </Table.Td>
                    ),
                  )}
                  <Table.Td>
                    {!somenteLeitura && (
                      <ActionIcon
                        variant="subtle"
                        color="red"
                        aria-label={`Remover volume ${i + 1}`}
                        onClick={() =>
                          mudarCampo(
                            'volumes',
                            valor.volumes.filter((y) => y.chave !== x.chave),
                          )
                        }
                      >
                        <IconTrash size={16} />
                      </ActionIcon>
                    )}
                  </Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {!somenteLeitura && (
          <Group>
            <Button
              variant="default"
              size="xs"
              leftSection={<IconPlus size={14} />}
              onClick={() => mudarCampo('volumes', [...valor.volumes, volumeVazio()])}
            >
              Adicionar volume
            </Button>
          </Group>
        )}
      </Stack>
    </Stack>
  );
}

/**
 * A aba Complementos da venda do ERP **finalizada** (D247): editável (data de entrega, observações, frete sem o valor,
 * volumes) por `PUT /vendas/:id/complementos`, com a versão lida. O valor do frete aparece só para leitura.
 */
export function ComplementosFinalizada({ venda, editavel }: { venda: VendaDetalhe; editavel: boolean }) {
  const queryClient = useQueryClient();
  const [valor, setValor] = useState(() => complementosDoDetalhe(venda));
  const gravar = useMutation({
    mutationFn: () =>
      apiErp.put<VendaDetalhe>(`/vendas/${segmento(venda.id)}/complementos`, {
        versao: venda.versao,
        ...corpoComplementos(valor),
      } satisfies AlterarComplementosVendaEntrada),
    onSuccess: (v) => {
      queryClient.setQueryData(['venda', v.id], v);
      notifications.show({ color: 'green', message: 'Complementos gravados.' });
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.status === 409)
        void queryClient.invalidateQueries({ queryKey: ['venda', venda.id] });
      notifications.show({ color: 'red', message: (e as Error).message });
    },
  });
  return (
    <Stack gap="md">
      <CamposComplementos
        valor={valor}
        aoMudar={setValor}
        exigeFrete={false}
        somenteLeitura={!editavel}
        frete={
          <Bloco titulo="Frete">
            <Campo rotulo="Valor do frete">{reais(venda.valorFrete)}</Campo>
          </Bloco>
        }
      />
      {editavel && (
        <Group>
          <Button
            leftSection={<IconDeviceFloppy size={16} />}
            loading={gravar.isPending}
            onClick={() => gravar.mutate()}
          >
            Gravar complementos
          </Button>
        </Group>
      )}
    </Stack>
  );
}
