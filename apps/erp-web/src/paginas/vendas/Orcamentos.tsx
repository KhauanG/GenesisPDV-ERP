import {
  calcularOrcamento,
  dataNoFuso,
  dec,
  DIAS_VALIDADE_ORCAMENTO_PADRAO,
  ErroCalculoVenda,
  MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MAX,
  MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MIN,
  orcamentoCabeNoLimite,
  referenciaLimiteOrcamento,
  ROTULOS_RESPOSTA_ORCAMENTO,
  ROTULOS_SITUACAO_ORCAMENTO,
  SITUACOES_ORCAMENTO,
  textoOrcamento,
  validadeOrcamento,
  valoresDoOrcamento,
  type AlterarOrcamentoEntrada,
  type ConversaoOrcamento,
  type ConverterOrcamentoEntrada,
  type CriarOrcamentoEntrada,
  type DescontoInformadoVenda,
  type ItemOrcamentoEntrada,
  type MarcarRespostaOrcamentoEntrada,
  type OpcoesOrcamento,
  type OrcamentoCalculado,
  type OrcamentoDetalhe,
  type OrcamentoResumo,
  type PaginaOrcamentos,
  type PessoaDetalhe,
  type PessoaOpcao,
  type PreviaOrcamento,
  type PrecosConversaoOrcamento,
  type PreviaOrcamentoEntrada,
  type ProdutoOpcao,
  type ProdutoPreviaOrcamento,
  type RespostaOrcamento,
  type SituacaoOrcamento,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Modal,
  NativeSelect,
  SegmentedControl,
  Select,
  SimpleGrid,
  Skeleton,
  Stack,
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
  IconBan,
  IconCopy,
  IconDeviceFloppy,
  IconLockOpen,
  IconMessageCheck,
  IconPlus,
  IconPrinter,
  IconShoppingCart,
  IconTrash,
} from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao, query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { Historico } from '../../componentes/FormularioEntidade';
import { formatarDecimal, textoDecimal } from '../../componentes/grade/decimal';
import { GradeItens, type ColunaGrade } from '../../componentes/grade/GradeItens';
import { Listagem, type ConfigListagem } from '../../componentes/listagem/Listagem';
import { SeletorLoja } from '../../componentes/seletores/SeletorLoja';
import { SeletorPessoa } from '../../componentes/seletores/SeletorPessoa';
import { SeletorProduto } from '../../componentes/seletores/SeletorProduto';
import { useLojaContexto } from '../../layout/lojaContexto';
import { carregarTemplatePadrao, imprimirDocumento, renderizarPadrao } from '../../util/impressao-template';
import { formatarData, formatarDataHora } from '../../util/formato';
import { ModalMotivo } from './AlertasVendas';
import { reais, useOpcoesLojas } from './comum';
import { lerDescontoTela } from './FormularioVenda';

/**
 * Vendas › Orçamentos (ERP 15.1; Fase 3, F3-B61; D116, D252, D256; README do ERP › decisão 131): a listagem (Nome,
 * Data inicial/final dos últimos 30 dias, Situação Aberto, a loja de contexto e o Vendedor) e o formulário com a
 * `GradeItens`. Como na venda do ERP (F3-B58), o servidor precifica (a prévia `POST /orcamentos/previa`, com 400 ms de
 * folga) e a tela soma ao vivo pelo `calcularOrcamento` do shared: a mesma conta da gravação, nunca uma segunda. O item
 * reaberto que não muda de produto, variação nem quantidade mantém o preço do orçamento. Imprimir usa o template
 * `orcamento_logado`; "Copiar texto" leva o orçamento ao WhatsApp à mão (sem envio, D116). Com a reserva vigente de
 * um caixa, a tela fica só de leitura e oferece "Liberar reserva" a quem tem `vendas.cancelar`. "Converter em venda"
 * (F3-B62; README do ERP › decisão 132) pergunta "Manter preços" ou "Atualizar" (no expirado, Atualizar e a
 * confirmação) e abre o rascunho da venda criado.
 */

export const ROTA_ORCAMENTOS = '/vendas/orcamentos';

const CORES_SITUACAO: Record<SituacaoOrcamento, string> = {
  aberto: 'blue',
  aprovado: 'green',
  recusado: 'orange',
  expirado: 'gray',
  convertido: 'teal',
  cancelado: 'red',
};

export function BadgeSituacaoOrcamento({ situacao }: { situacao: SituacaoOrcamento }) {
  return (
    <Badge variant="light" color={CORES_SITUACAO[situacao]}>
      {ROTULOS_SITUACAO_ORCAMENTO[situacao]}
    </Badge>
  );
}

/** A data `AAAA-MM-DD` deslocada em dias (o filtro padrão: os últimos 30 dias). */
export function somarDias(data: string, dias: number): string {
  const d = new Date(`${data}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

const caixa = (n: number) => `Cx ${String(n).padStart(2, '0')}`;

export function ListaOrcamentos() {
  const lojas = useOpcoesLojas();
  const opcoes = useQuery({
    queryKey: ['orcamentos', 'opcoes', null],
    queryFn: ({ signal }) => apiErp.get<OpcoesOrcamento>('/orcamentos/opcoes', { sinal: signal }),
    staleTime: 60_000,
  });
  const hoje = dataNoFuso(new Date());
  const vendedores = opcoes.data?.vendedores;
  const config = useMemo<ConfigListagem<OrcamentoResumo>>(
    () => ({
      recurso: 'orcamentos',
      titulo: 'Orçamentos',
      ordenacaoPadrao: 'codigo:desc',
      rotaNovo: `${ROTA_ORCAMENTOS}/novo`,
      rotuloNovo: 'Novo orçamento',
      rotaEdicao: (o) => `${ROTA_ORCAMENTOS}/${o.id}`,
      chaveLinha: (o) => o.id,
      filtros: [
        { campo: 'nome', rotulo: 'Nome', tipo: 'texto', placeholder: 'Nome do cliente' },
        { campo: 'codigo', rotulo: 'Código', tipo: 'numero' },
        { campo: 'dataInicial', rotulo: 'Data inicial', tipo: 'data', padrao: somarDias(hoje, -30) },
        { campo: 'dataFinal', rotulo: 'Data final', tipo: 'data', padrao: hoje },
        {
          campo: 'situacoes',
          rotulo: 'Situação',
          tipo: 'multisselecao',
          padrao: 'aberto',
          opcoes: SITUACOES_ORCAMENTO.map((s) => ({ value: s, label: ROTULOS_SITUACAO_ORCAMENTO[s] })),
        },
        { campo: 'lojaId', rotulo: 'Loja', tipo: 'loja', placeholder: 'Todas as lojas', opcoes: lojas },
        {
          campo: 'vendedorId',
          rotulo: 'Vendedor',
          tipo: 'selecao',
          opcoes: (vendedores ?? []).map((v) => ({ value: v.id, label: `${v.codigo} - ${v.nome}` })),
        },
      ],
      colunas: [
        { campo: 'codigo', rotulo: 'Cód.', ordenavel: true, formato: (o) => o.codigo },
        { campo: 'nome', rotulo: 'Nome', ordenavel: true, formato: (o) => o.nome },
        { campo: 'data', rotulo: 'Data', ordenavel: true, formato: (o) => formatarData(o.data) },
        {
          campo: 'total_bruto',
          rotulo: 'Total bruto',
          ordenavel: true,
          alinhamento: 'right',
          formato: (o) => reais(o.subtotalBruto),
        },
        {
          campo: 'respondido',
          rotulo: 'Respondido?',
          formato: (o) => (o.respondido === 'nao' ? 'Não' : 'Sim'),
        },
        { campo: 'validade', rotulo: 'Validade', ordenavel: true, formato: (o) => formatarData(o.validoAte) },
        {
          campo: 'situacao',
          rotulo: 'Situação',
          formato: (o) => <BadgeSituacaoOrcamento situacao={o.situacao} />,
        },
        {
          campo: 'total',
          rotulo: 'Total líquido',
          ordenavel: true,
          alinhamento: 'right',
          formato: (o) => reais(o.total),
        },
      ],
      buscar: (params, sinal) => apiErp.get<PaginaOrcamentos>(`/orcamentos${query(params)}`, { sinal }),
    }),
    [lojas, vendedores, hoje],
  );
  return <Listagem config={config} />;
}

// ---------------------------------------------------------------- o estado do formulário

interface LinhaOrcamento {
  chave: string;
  /** O item gravado (a edição casa por ele); nulo = item novo. */
  id: string | null;
  produto: ProdutoOpcao | null;
  /** '' = sem variação. */
  variacaoId: string;
  quantidade: string;
  /** O preço digitado (pt-BR); vazio = o do cadastro, ou o gravado no item que não mudou. */
  preco: string;
  /** "2,50" (R$) ou "10%". */
  desconto: string;
  observacao: string;
}

interface EstadoOrcamento {
  lojaId: string | null;
  cliente: PessoaOpcao | null;
  nome: string;
  email: string;
  telefone: string;
  data: string;
  diasValidade: string;
  vendedorId: string | null;
  ativo: boolean;
  descontoTotal: string;
  condicoesPagamento: string;
  observacoes: string;
  itens: LinhaOrcamento[];
}

let sequenciaChave = 0;
const novaChave = () => `o${++sequenciaChave}`;

const linhaVazia = (): LinhaOrcamento => ({
  chave: novaChave(),
  id: null,
  produto: null,
  variacaoId: '',
  quantidade: '1',
  preco: '',
  desconto: '',
  observacao: '',
});

const dinheiroTela = (v: string) => formatarDecimal(Number(v), 2);
const qtdTela = (v: string) => formatarDecimal(Number(v), 3);

function produtoDoItem(i: OrcamentoDetalhe['itens'][number]): ProdutoOpcao {
  return {
    id: i.produtoId,
    codigo: i.produtoCodigo ?? 0,
    nome: i.descricao,
    tipo: i.produtoTipo === 'kit' ? 'kit' : 'simples',
    ativo: true,
    unidadeId: '',
    unidadeSigla: i.unidade,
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

function estadoInicial(o: OrcamentoDetalhe | null, lojaPadrao: string | null, hoje: string): EstadoOrcamento {
  if (!o)
    return {
      lojaId: lojaPadrao,
      cliente: null,
      nome: '',
      email: '',
      telefone: '',
      data: hoje,
      diasValidade: String(DIAS_VALIDADE_ORCAMENTO_PADRAO),
      vendedorId: null,
      ativo: true,
      descontoTotal: '',
      condicoesPagamento: '',
      observacoes: '',
      itens: [linhaVazia()],
    };
  return {
    lojaId: o.lojaId,
    cliente: o.pessoaId
      ? {
          id: o.pessoaId,
          codigo: 0,
          tipo: 'PF',
          nome: o.nome,
          apelido: null,
          cpfCnpj: o.pessoaDocumento,
          ativa: true,
          excluida: false,
        }
      : null,
    nome: o.nome,
    email: o.email ?? '',
    telefone: o.telefone ?? '',
    data: o.data,
    diasValidade: String(o.diasValidade),
    vendedorId: o.vendedorId,
    ativo: o.ativo,
    descontoTotal:
      o.descontoTipo === 'percentual' && o.descontoPct
        ? `${formatarDecimal(Number(o.descontoPct), 4)}%`
        : dec(o.descontoValor).gt(0)
          ? dinheiroTela(o.descontoValor)
          : '',
    condicoesPagamento: o.condicoesPagamento ?? '',
    observacoes: o.observacoes ?? '',
    // Pela ordem gravada (a `sequencia` não é 1..N: a tela numera na exibição).
    itens: [...o.itens]
      .sort((a, b) => a.sequencia - b.sequencia)
      .map((i) => ({
        chave: novaChave(),
        id: i.id,
        produto: produtoDoItem(i),
        variacaoId: i.variacaoId ?? '',
        quantidade: qtdTela(i.quantidade),
        preco: '',
        desconto: dec(i.descontoItem).gt(0) ? dinheiroTela(i.descontoItem) : '',
        observacao: i.observacao ?? '',
      })),
  };
}

const quantidadeValida = (q: string) => {
  const t = textoDecimal(q);
  return t !== null && dec(t).gt(0) ? t : null;
};
const linhaEnviavel = (l: LinhaOrcamento) => l.produto !== null && quantidadeValida(l.quantidade) !== null;
const vazia = (l: LinhaOrcamento) => l.produto === null && !l.desconto && !l.preco && !l.observacao;

function itemDaLinha(l: LinhaOrcamento, comDesconto: boolean): ItemOrcamentoEntrada {
  return {
    id: l.id,
    produtoId: l.produto!.id,
    variacaoId: l.variacaoId || null,
    quantidade: quantidadeValida(l.quantidade)!,
    precoManual: l.preco.trim() ? textoDecimal(l.preco) : null,
    descontoItem: comDesconto ? (lerDescontoTela(l.desconto) ?? null) : null,
    observacao: l.observacao.trim() || null,
  };
}

/** O corpo do Gravar (sem a loja e a versão). */
function corpoDoOrcamento(e: EstadoOrcamento) {
  return {
    pessoaId: e.cliente?.id ?? null,
    nome: e.nome.trim(),
    email: e.email.trim() || null,
    telefone: e.telefone.trim() || null,
    data: e.data,
    diasValidade: Number(e.diasValidade),
    ativo: e.ativo,
    vendedorId: e.vendedorId,
    descontoTotal: lerDescontoTela(e.descontoTotal) ?? null,
    condicoesPagamento: e.condicoesPagamento.trim() || null,
    observacoes: e.observacoes.trim() || null,
    itens: e.itens.filter(linhaEnviavel).map((l) => itemDaLinha(l, true)),
  };
}

export interface TotaisOrcamentoAoVivo {
  calculo: OrcamentoCalculado | null;
  erro: string | null;
}

/**
 * Os totais da tela pelo `calcularOrcamento` do shared (a conta da gravação), sobre as linhas que a prévia do servidor
 * devolveu e com os descontos digitados agora (o do item e o do total mudam o total na hora, sem esperar a rede).
 */
export function totaisOrcamentoAoVivo(
  previa: Pick<PreviaOrcamento, 'itens'> | null,
  enviadas: ReadonlyArray<Pick<LinhaOrcamento, 'desconto'>>,
  descontoTotal: string,
): TotaisOrcamentoAoVivo {
  if (!previa?.itens || previa.itens.length !== enviadas.length) return { calculo: null, erro: null };
  if (lerDescontoTela(descontoTotal) === undefined)
    return { calculo: null, erro: 'Desconto no total inválido.' };
  try {
    const calculo = calcularOrcamento(
      previa.itens.map((l, i) => ({
        sequencia: i + 1,
        quantidade: l.quantidade,
        precoTabela: l.precoTabela,
        valorBruto: l.valorBruto,
        origemPreco: l.origemPreco,
        combo: l.combo,
        descontoItem: lerDescontoTela(enviadas[i]!.desconto) ?? null,
      })),
      (lerDescontoTela(descontoTotal) as DescontoInformadoVenda | null) ?? null,
    );
    return { calculo, erro: null };
  } catch (e) {
    if (e instanceof ErroCalculoVenda) return { calculo: null, erro: e.message };
    throw e;
  }
}

// ---------------------------------------------------------------- Imprimir e Copiar texto

/** O Imprimir/PDF (ERP 15.1): o template padrão `orcamento_logado` em vigor na loja, na janela de impressão. */
export async function imprimirOrcamento(o: OrcamentoDetalhe): Promise<void> {
  try {
    const padrao = await carregarTemplatePadrao('orcamento_logado', o.lojaId);
    const itens = [...o.itens].sort((a, b) => a.sequencia - b.sequencia);
    const r = renderizarPadrao(padrao, (base) => valoresDoOrcamento({ ...o, itens }, base));
    if (!r) {
      notifications.show({
        color: 'yellow',
        message: 'Não há template do orçamento: escolha um em Configurações › Templates de documentos.',
      });
      return;
    }
    if (!imprimirDocumento(`Orçamento ${o.codigo}`, r.formato, r.conteudo))
      notifications.show({
        color: 'yellow',
        message: 'O navegador bloqueou a janela de impressão: libere os pop-ups.',
      });
  } catch (e) {
    notifications.show({ color: 'red', message: (e as Error).message });
  }
}

/** "Copiar texto" (D116): o orçamento em texto, para colar no WhatsApp à mão. */
export async function copiarTextoOrcamento(o: OrcamentoDetalhe): Promise<void> {
  const itens = [...o.itens].sort((a, b) => a.sequencia - b.sequencia);
  try {
    await navigator.clipboard.writeText(textoOrcamento({ ...o, itens }));
    notifications.show({ color: 'green', message: 'Texto do orçamento copiado: cole no WhatsApp.' });
  } catch {
    notifications.show({
      color: 'red',
      message: 'O navegador não deixou copiar: libere a área de transferência.',
    });
  }
}

// ---------------------------------------------------------------- as telas

/** `/vendas/orcamentos/novo` e `/vendas/orcamentos/:id/:aba?`. */
export function PaginaOrcamento() {
  const { id } = useParams();
  const r = useQuery({
    queryKey: ['orcamento', id],
    queryFn: ({ signal }) => apiErp.get<OrcamentoDetalhe>(`/orcamentos/${segmento(id)}`, { sinal: signal }),
    enabled: !!id,
  });
  useDocumentTitle(
    `${id ? (r.data ? `Orçamento ${r.data.codigo}` : 'Orçamento') : 'Novo orçamento'} · GenesisPDV`,
  );
  if (!id) return <FormularioOrcamento orcamento={null} />;
  if (r.isError) return <Alert color="red">{(r.error as Error).message}</Alert>;
  if (!r.data) return <Skeleton h={300} />;
  // A versão na chave: o que o servidor gravou (ou a recarga do 409) refaz o formulário a partir do detalhe.
  return <FormularioOrcamento key={`${r.data.id}:${r.data.versao}`} orcamento={r.data} />;
}

const ABAS = ['dados', 'historico'] as const;

export function FormularioOrcamento({ orcamento }: { orcamento: OrcamentoDetalhe | null }) {
  const navigate = useNavigate();
  const { aba } = useParams();
  const pode = usePode();
  const eu = useEu();
  const queryClient = useQueryClient();
  const { lojaId: lojaContexto } = useLojaContexto();
  const [estado, setEstado] = useState<EstadoOrcamento>(() =>
    estadoInicial(
      orcamento,
      lojaContexto ?? (eu.lojas.length === 1 ? eu.lojas[0]!.id : null),
      dataNoFuso(new Date()),
    ),
  );
  const [mostrarErros, setMostrarErros] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [modal, setModal] = useState<null | 'excluir' | 'cancelar' | 'resposta' | 'liberar' | 'converter'>(
    null,
  );
  const [abaNova, setAbaNova] = useState<string>('dados');
  const atual = orcamento ? ((ABAS as readonly string[]).includes(aba ?? '') ? aba! : 'dados') : abaNova;
  const mudar = (f: (e: EstadoOrcamento) => EstadoOrcamento) => {
    setErro(null);
    setEstado(f);
  };
  const lojaId = estado.lojaId;
  const chave = ['orcamento', orcamento?.id];

  const opcoes = useQuery({
    queryKey: ['orcamentos', 'opcoes', lojaId],
    queryFn: ({ signal }) =>
      apiErp.get<OpcoesOrcamento>(`/orcamentos/opcoes${query({ lojaId: lojaId! })}`, { sinal: signal }),
    enabled: !!lojaId,
    staleTime: 60_000,
  });
  // ERP 15.1: o vendedor padrão do orçamento novo é o usuário logado, se ele é vendedor (uma vez, ao chegar a lista).
  const [vendedorPadraoAplicado, setVendedorPadraoAplicado] = useState(!!orcamento);
  if (!vendedorPadraoAplicado && opcoes.data) {
    setVendedorPadraoAplicado(true);
    if (estado.vendedorId === null && opcoes.data.vendedores.some((v) => v.id === eu.usuario.id))
      setEstado((e) => ({ ...e, vendedorId: eu.usuario.id }));
  }
  // A data padrão do orçamento novo é o "hoje" da loja (`opcoes.hoje`, no fuso dela), enquanto o usuário não mexeu na
  // data; trocar a loja na criação traz o hoje da loja nova.
  const [dataTocada, setDataTocada] = useState(!!orcamento);
  const hojeDaLoja = opcoes.data?.hoje ?? null;
  if (!dataTocada && hojeDaLoja && estado.data !== hojeDaLoja) setEstado((e) => ({ ...e, data: hojeDaLoja }));

  // A prévia (os preços pelo cadastro), com 400 ms de folga; sem os descontos, que a tela soma ao vivo.
  const [cadastros, setCadastros] = useState<ReadonlyMap<string, ProdutoPreviaOrcamento>>(new Map());
  const enviadas = useMemo(() => estado.itens.filter(linhaEnviavel), [estado.itens]);
  const corpoPrevia = useMemo(
    () =>
      lojaId
        ? JSON.stringify({
            chaves: enviadas.map((l) => l.chave),
            pedido: {
              lojaId,
              orcamentoId: orcamento?.id ?? null,
              itens: enviadas.map((l) => itemDaLinha(l, false)),
            } satisfies PreviaOrcamentoEntrada,
          })
        : null,
    [lojaId, enviadas, orcamento?.id],
  );
  const [corpoAtrasado] = useDebouncedValue(corpoPrevia, 400);
  const previa = useQuery({
    queryKey: ['orcamento-previa', corpoAtrasado],
    queryFn: async ({ signal }) => {
      const { chaves, pedido } = JSON.parse(corpoAtrasado!) as {
        chaves: string[];
        pedido: PreviaOrcamentoEntrada;
      };
      const r = await apiErp.post<PreviaOrcamento>('/orcamentos/previa', pedido, { sinal: signal });
      setCadastros((antes) => {
        const novo = new Map(antes);
        for (const p of r.produtos) novo.set(p.id, p);
        return novo;
      });
      return { r, chaves };
    },
    enabled: !!corpoAtrasado,
    placeholderData: keepPreviousData,
    staleTime: 0,
  });
  const resposta = previa.data?.r ?? null;
  const previaAtual =
    resposta && previa.data!.chaves.join('|') === enviadas.map((l) => l.chave).join('|') ? resposta : null;
  const totais = useMemo(
    () => totaisOrcamentoAoVivo(previaAtual, enviadas, estado.descontoTotal),
    [previaAtual, enviadas, estado.descontoTotal],
  );
  const erroItemChave =
    resposta?.erro?.item && previa.data!.chaves[resposta.erro.item - 1]
      ? previa.data!.chaves[resposta.erro.item - 1]!
      : null;

  const pessoa = useQuery({
    queryKey: ['pessoa', estado.cliente?.id],
    queryFn: ({ signal }) =>
      apiErp.get<PessoaDetalhe>(`/pessoas/${segmento(estado.cliente!.id)}`, { sinal: signal }),
    enabled: !!estado.cliente && pode('pessoas.ver'),
    staleTime: 60_000,
  });
  // O e-mail e o telefone vêm da pessoa escolhida (o principal), sem apagar o que o usuário já digitou.
  const [preencherDe, setPreencherDe] = useState<string | null>(null);
  if (preencherDe && pessoa.data?.id === preencherDe) {
    setPreencherDe(null);
    const p = pessoa.data;
    const email = (p.emails.find((x) => x.principal) ?? p.emails[0])?.email ?? '';
    const tel = p.telefones.find((x) => x.principal) ?? p.telefones[0];
    const telefone = tel ? `${tel.ddd ? `(${tel.ddd}) ` : ''}${tel.numero}`.slice(0, 20) : '';
    setEstado((e) => ({ ...e, email: e.email || email, telefone: e.telefone || telefone }));
  }

  // ------------------------------------------------ as ações
  const aoGravar = (o: OrcamentoDetalhe, mensagem: string) => {
    queryClient.setQueryData(['orcamento', o.id], o);
    void queryClient.invalidateQueries({ queryKey: ['listagem', 'orcamentos'] });
    void queryClient.invalidateQueries({ queryKey: ['auditoria', 'orcamentos', o.id] });
    notifications.show({ color: 'green', message: mensagem });
  };
  const aoErro = (e: unknown) => {
    if (e instanceof ErroRequisicao && e.status === 409 && e.codigo === 'CONFLITO_VERSAO') {
      notifications.show({
        color: 'red',
        message:
          'O orçamento foi alterado por outra pessoa (ou reservado por um caixa): a tela foi recarregada.',
      });
      void queryClient.invalidateQueries({ queryKey: chave });
      return;
    }
    if (e instanceof ErroRequisicao && e.status === 409)
      void queryClient.invalidateQueries({ queryKey: chave });
    setErro((e as Error).message);
  };
  const gravar = useMutation({
    mutationFn: () =>
      orcamento
        ? apiErp.put<OrcamentoDetalhe>(`/orcamentos/${segmento(orcamento.id)}`, {
            versao: orcamento.versao,
            ...corpoDoOrcamento(estado),
          } satisfies AlterarOrcamentoEntrada)
        : apiErp.post<OrcamentoDetalhe>('/orcamentos', {
            lojaId: lojaId!,
            ...corpoDoOrcamento(estado),
          } satisfies CriarOrcamentoEntrada),
    onSuccess: (o) => {
      aoGravar(o, `Orçamento ${o.codigo} gravado.`);
      if (!orcamento) navigate(`${ROTA_ORCAMENTOS}/${o.id}`, { replace: true });
    },
    onError: aoErro,
  });
  const acao = (caminho: string, corpo?: unknown) =>
    apiErp.post<OrcamentoDetalhe>(`/orcamentos/${segmento(orcamento!.id)}/${caminho}`, corpo ?? {});
  const cancelar = useMutation({
    mutationFn: () => acao('cancelar'),
    onSuccess: (o) => {
      setModal(null);
      aoGravar(o, `Orçamento ${o.codigo} cancelado.`);
    },
    onError: (e) => {
      setModal(null);
      aoErro(e);
    },
  });
  const responder = useMutation({
    mutationFn: (r: Omit<MarcarRespostaOrcamentoEntrada, 'versao'>) =>
      acao('resposta', { versao: orcamento!.versao, ...r } satisfies MarcarRespostaOrcamentoEntrada),
    onSuccess: (o) => {
      setModal(null);
      aoGravar(o, 'Resposta registrada.');
    },
    onError: (e) => {
      setModal(null);
      aoErro(e);
    },
  });
  const duplicar = useMutation({
    mutationFn: () => acao('duplicar'),
    onSuccess: (o) => {
      aoGravar(o, `Orçamento ${o.codigo} criado a partir do ${orcamento!.codigo}.`);
      navigate(`${ROTA_ORCAMENTOS}/${o.id}`);
    },
    onError: aoErro,
  });
  const liberar = useMutation({
    mutationFn: (motivo: string) => acao('liberar-reserva', { motivo }),
    onSuccess: (o) => {
      setModal(null);
      aoGravar(o, 'Reserva liberada.');
    },
  });
  const converter = useMutation({
    mutationFn: (c: Omit<ConverterOrcamentoEntrada, 'versao'>) =>
      apiErp.post<ConversaoOrcamento>(`/orcamentos/${segmento(orcamento!.id)}/converter`, {
        versao: orcamento!.versao,
        ...c,
      } satisfies ConverterOrcamentoEntrada),
    onSuccess: (c) => {
      setModal(null);
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'orcamentos'] });
      void queryClient.invalidateQueries({ queryKey: chave });
      notifications.show({
        color: 'green',
        message: `Orçamento ${orcamento!.codigo} convertido no rascunho da venda ${c.vendaNumeroExibicao}.`,
      });
      navigate(`/vendas/${c.vendaId}`);
    },
    onError: (e) => {
      setModal(null);
      aoErro(e);
    },
  });
  const excluir = useMutation({
    mutationFn: () => apiErp.del(`/orcamentos/${segmento(orcamento!.id)}`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['listagem', 'orcamentos'] });
      notifications.show({ color: 'green', message: `Orçamento ${orcamento!.codigo} excluído.` });
      navigate(ROTA_ORCAMENTOS);
    },
    onError: (e) => {
      setModal(null);
      aoErro(e);
    },
  });
  const ocupado =
    gravar.isPending ||
    cancelar.isPending ||
    responder.isPending ||
    duplicar.isPending ||
    excluir.isPending ||
    converter.isPending;

  // ------------------------------------------------ o que vale
  const reserva = orcamento?.reserva ?? null;
  const aberto = !orcamento || orcamento.status === 'aberto';
  const editavel =
    aberto && !reserva && (orcamento ? pode('orcamentos.editar') : pode('orcamentos.criar')) && !ocupado;
  const podeAlterarPreco = pode('vendas.alterar_preco');
  const limite = opcoes.data?.limiteDescontoPct;
  // A regra do servidor (`orcamentoCabeNoLimite`): na revisão, o que não passa do % efetivo gravado não avisa (o
  // desconto que o gerente deu continua); reduzir a quantidade, tirar um item ou baixar o preço com o mesmo R$ avisa.
  const referenciaLimite = useMemo(
    () =>
      orcamento
        ? referenciaLimiteOrcamento(
            orcamento,
            enviadas.map((l) => ({ id: l.id, produtoId: l.produto!.id, variacaoId: l.variacaoId || null })),
          )
        : null,
    [orcamento, enviadas],
  );
  const acimaDoLimite =
    editavel &&
    !!totais.calculo &&
    limite !== undefined &&
    !pode('vendas.desconto_acima_limite') &&
    !orcamentoCabeNoLimite(totais.calculo, limite, referenciaLimite);
  const cadastroDe = (l: LinhaOrcamento) => (l.produto ? cadastros.get(l.produto.id) : undefined);
  const indiceEnviada = (l: LinhaOrcamento) => enviadas.findIndex((x) => x.chave === l.chave);

  const validarLinha = (l: LinhaOrcamento): Partial<Record<keyof LinhaOrcamento | '_linha', string>> => {
    const erros: Partial<Record<keyof LinhaOrcamento | '_linha', string>> = {};
    if (!l.produto) erros.produto = 'Escolha o produto';
    if (quantidadeValida(l.quantidade) === null) erros.quantidade = 'Quantidade inválida';
    if (l.preco.trim() && textoDecimal(l.preco) === null) erros.preco = 'Preço inválido';
    if (lerDescontoTela(l.desconto) === undefined) erros.desconto = 'Use R$ (2,50) ou % (10%)';
    if (l.chave === erroItemChave && resposta?.erro) erros._linha = resposta.erro.mensagem;
    return erros;
  };
  const alterarLinha = (chaveLinha: string, f: (l: LinhaOrcamento) => LinhaOrcamento) =>
    mudar((e) => ({ ...e, itens: e.itens.map((l) => (l.chave === chaveLinha ? f(l) : l)) }));

  const colunas: ColunaGrade<LinhaOrcamento>[] = [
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
                  preco: '',
                  desconto: '',
                }))
              }
              size="xs"
              error={!!campo['aria-invalid']}
              ref={campo.ref as never}
              onKeyDown={campo.onKeyDown as never}
              aria-label={campo['aria-label']}
              disabled={campo.disabled}
            />
            {cad && cad.variacoes.length > 0 && (
              <NativeSelect
                size="xs"
                aria-label="Variação"
                data={[
                  { value: '', label: 'Escolha a variação' },
                  ...cad.variacoes.map((v) => ({ value: v.id, label: v.nome })),
                ]}
                value={linha.variacaoId}
                disabled={campo.disabled}
                onChange={(ev) => {
                  const variacaoId = ev.currentTarget.value;
                  alterarLinha(linha.chave, (l) => ({ ...l, variacaoId }));
                }}
              />
            )}
            {cad?.tipo === 'kit' && (
              <Text size="xs" c="dimmed">
                Combo: o caixa e a conversão montam os componentes.
              </Text>
            )}
          </Stack>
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
        const i = indiceEnviada(linha);
        const doServidor =
          previaAtual?.itens && i >= 0 ? dinheiroTela(previaAtual.itens[i]!.precoUnitario) : '';
        const podeDigitar = !!cad && cad.tipo !== 'kit' && (cad.pedePreco || podeAlterarPreco);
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
            disabled={campo.disabled || !podeDigitar}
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
      campo: 'id',
      rotulo: 'Total',
      tipo: 'leitura',
      largura: 100,
      formato: (l) => {
        const i = indiceEnviada(l);
        const t = totais.calculo && i >= 0 ? totais.calculo.itens[i] : undefined;
        return t ? reais(t.valorTotal) : '—';
      },
    },
    { campo: 'observacao', rotulo: 'Observação', tipo: 'texto', largura: 180 },
  ];

  const tentarGravar = () => {
    setMostrarErros(true);
    if (estado.itens.some((l) => !vazia(l) && Object.keys(validarLinha(l)).length > 0)) {
      setErro('Corrija os itens marcados em vermelho.');
      return;
    }
    gravar.mutate();
  };

  const c = totais.calculo;
  const textoCampo = (campo: 'nome' | 'email' | 'telefone' | 'condicoesPagamento' | 'observacoes') => ({
    value: estado[campo],
    disabled: !editavel,
    onChange: (ev: { currentTarget: { value: string } }) => {
      const v = ev.currentTarget.value;
      mudar((e) => ({ ...e, [campo]: v }));
    },
  });
  const validoAte =
    /^\d{4}-\d{2}-\d{2}$/.test(estado.data) && /^\d+$/.test(estado.diasValidade)
      ? validadeOrcamento(estado.data, Number(estado.diasValidade))
      : null;

  return (
    <Stack gap="md">
      <Anchor component={Link} to={ROTA_ORCAMENTOS} size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Orçamentos
        </Group>
      </Anchor>
      <Group gap="xs">
        <Title order={2} size="h3">
          {orcamento ? `Orçamento ${orcamento.codigo}` : 'Novo orçamento'}
        </Title>
        {orcamento && <BadgeSituacaoOrcamento situacao={orcamento.situacao} />}
        {orcamento?.origem === 'pdv' && (
          <Badge variant="light" color="gray">
            {orcamento.origemNumeroCaixa !== null
              ? `Do caixa ${caixa(orcamento.origemNumeroCaixa)}`
              : 'Do caixa'}
          </Badge>
        )}
        <Group gap="xs" ml="auto">
          <Button
            variant="default"
            leftSection={<IconArrowLeft size={16} />}
            onClick={() => navigate(ROTA_ORCAMENTOS)}
          >
            Voltar
          </Button>
          {orcamento && pode('orcamentos.criar') && (
            <Button
              variant="default"
              leftSection={<IconPlus size={16} />}
              onClick={() => navigate(`${ROTA_ORCAMENTOS}/novo`)}
            >
              Novo
            </Button>
          )}
          {orcamento && (
            <>
              <Button
                variant="default"
                leftSection={<IconPrinter size={16} />}
                onClick={() => void imprimirOrcamento(orcamento)}
              >
                Imprimir
              </Button>
              <Button
                variant="default"
                leftSection={<IconCopy size={16} />}
                onClick={() => void copiarTextoOrcamento(orcamento)}
              >
                Copiar texto
              </Button>
              {pode('orcamentos.criar') && (
                <Button
                  variant="default"
                  loading={duplicar.isPending}
                  disabled={ocupado}
                  onClick={() => duplicar.mutate()}
                >
                  Duplicar
                </Button>
              )}
              {aberto && pode('orcamentos.converter') && pode('vendas.criar') && pode('vendas.ver') && (
                <Button
                  variant="default"
                  leftSection={<IconShoppingCart size={16} />}
                  disabled={ocupado || !!reserva || !orcamento.ativo}
                  title={
                    !orcamento.ativo
                      ? 'Orçamento inativo não se converte: ative-o antes.'
                      : reserva
                        ? 'Reservado por um caixa: não se converte enquanto o caixa o usa.'
                        : undefined
                  }
                  onClick={() => setModal('converter')}
                >
                  Converter em venda
                </Button>
              )}
              {aberto && pode('orcamentos.editar') && (
                <Button
                  variant="default"
                  leftSection={<IconMessageCheck size={16} />}
                  disabled={ocupado}
                  onClick={() => setModal('resposta')}
                >
                  Marcar resposta
                </Button>
              )}
              {aberto && pode('orcamentos.editar') && (
                <Button
                  variant="default"
                  color="red"
                  leftSection={<IconBan size={16} />}
                  disabled={ocupado || !!reserva}
                  onClick={() => setModal('cancelar')}
                >
                  Cancelar orçamento
                </Button>
              )}
              {orcamento.status !== 'convertido' && pode('orcamentos.excluir') && (
                <Button
                  variant="default"
                  color="red"
                  leftSection={<IconTrash size={16} />}
                  disabled={ocupado || !!reserva}
                  onClick={() => setModal('excluir')}
                >
                  Excluir
                </Button>
              )}
            </>
          )}
          {aberto && (
            <Button
              leftSection={<IconDeviceFloppy size={16} />}
              loading={gravar.isPending}
              disabled={!editavel || !lojaId}
              onClick={tentarGravar}
            >
              Gravar
            </Button>
          )}
        </Group>
      </Group>
      {reserva && (
        <Alert color="orange" icon={<IconAlertTriangle size={18} />} data-testid="aviso-reserva">
          <Group justify="space-between" gap="xs">
            <Text size="sm">
              Reservado pelo{' '}
              {reserva.numeroCaixa !== null
                ? `caixa ${String(reserva.numeroCaixa).padStart(2, '0')}`
                : 'caixa'}{' '}
              até {formatarDataHora(reserva.reservadoAte)}: enquanto o caixa o usa, não se edita, cancela,
              exclui nem converte.
            </Text>
            {pode('vendas.cancelar') && (
              <Button
                size="xs"
                variant="light"
                leftSection={<IconLockOpen size={14} />}
                onClick={() => setModal('liberar')}
              >
                Liberar reserva
              </Button>
            )}
          </Group>
        </Alert>
      )}
      {orcamento?.status === 'convertido' && (
        <Alert color="teal" data-testid="aviso-convertido">
          Convertido em venda{orcamento.vendaNumeroExibicao ? ` ${orcamento.vendaNumeroExibicao}` : ''}
          {orcamento.convertidoEm ? ` em ${formatarDataHora(orcamento.convertidoEm)}` : ''}.{' '}
          {orcamento.vendaId && pode('vendas.ver') && (
            <Anchor component={Link} to={`/vendas/${orcamento.vendaId}`}>
              Abrir a venda
            </Anchor>
          )}
        </Alert>
      )}
      {orcamento && orcamento.respondido !== 'nao' && (
        <Text size="sm" c="dimmed" data-testid="resposta-orcamento">
          Resposta do cliente: {ROTULOS_RESPOSTA_ORCAMENTO[orcamento.respondido]}
          {orcamento.respondidoEm ? ` em ${formatarDataHora(orcamento.respondidoEm)}` : ''}
          {orcamento.respostaObservacao ? ` · ${orcamento.respostaObservacao}` : ''}
        </Text>
      )}
      {acimaDoLimite && (
        <Alert color="yellow" icon={<IconAlertTriangle size={18} />} data-testid="aviso-limite-desconto">
          O desconto passa do seu limite ({dec(limite!).toString().replace('.', ',')}%): o Gravar recusa sem a
          permissão Vendas: Desconto acima do limite.
        </Alert>
      )}
      {erro && (
        <Alert
          color="red"
          icon={<IconAlertTriangle size={18} />}
          title="Não foi possível"
          data-testid="recusa-orcamento"
        >
          {erro}
        </Alert>
      )}
      <Tabs
        value={atual}
        onChange={(a) =>
          orcamento
            ? navigate(`${ROTA_ORCAMENTOS}/${orcamento.id}/${a ?? 'dados'}`, { replace: true })
            : setAbaNova(a ?? 'dados')
        }
      >
        <Tabs.List>
          <Tabs.Tab value="dados">Dados gerais</Tabs.Tab>
          {orcamento && <Tabs.Tab value="historico">Histórico</Tabs.Tab>}
        </Tabs.List>
        <Tabs.Panel value="dados" pt="md">
          <Stack gap="md">
            <SimpleGrid cols={{ base: 1, md: 3 }}>
              <SeletorLoja
                label="Loja"
                required
                value={lojaId}
                onChange={(l) => mudar((e) => ({ ...e, lojaId: l }))}
                disabled={!!orcamento}
                description={orcamento ? 'O orçamento nasce na loja e não muda.' : undefined}
              />
              <SeletorPessoa
                label="Cliente do cadastro"
                placeholder="Sem cadastro (só o nome)"
                value={estado.cliente?.id ?? null}
                pessoa={
                  pessoa.data
                    ? {
                        id: pessoa.data.id,
                        codigo: pessoa.data.codigo,
                        tipo: pessoa.data.tipo,
                        nome: pessoa.data.nome,
                        apelido: pessoa.data.apelido,
                        cpfCnpj: pessoa.data.cpfCnpj,
                        ativa: pessoa.data.ativa,
                        excluida: false,
                      }
                    : estado.cliente
                }
                onChange={(_, p) => {
                  setPreencherDe(p?.id ?? null);
                  mudar((e) => ({ ...e, cliente: p, nome: p && !e.nome.trim() ? p.nome : e.nome }));
                }}
                categoria="cliente"
                disabled={!editavel}
              />
              <TextInput label="Nome" required maxLength={150} {...textoCampo('nome')} />
              <TextInput label="E-mail" maxLength={255} {...textoCampo('email')} />
              <TextInput label="Telefone" maxLength={20} {...textoCampo('telefone')} />
              <Select
                label="Vendedor"
                placeholder="Sem vendedor"
                clearable
                data={[
                  ...(opcoes.data?.vendedores ?? []).map((x) => ({
                    value: x.id,
                    label: `${x.codigo} - ${x.nome}`,
                  })),
                  // O vendedor gravado que ficou inativo (a API o aceita só como está): aparece, marcado.
                  ...(orcamento?.vendedorId &&
                  opcoes.data &&
                  !opcoes.data.vendedores.some((x) => x.id === orcamento.vendedorId)
                    ? [
                        {
                          value: orcamento.vendedorId,
                          label: `${orcamento.vendedorNome ?? 'Vendedor'} (inativo)`,
                        },
                      ]
                    : []),
                ]}
                value={estado.vendedorId}
                onChange={(id) => mudar((e) => ({ ...e, vendedorId: id }))}
                disabled={!editavel}
              />
              <TextInput
                label="Data"
                type="date"
                required
                value={estado.data}
                disabled={!editavel}
                onChange={(ev) => {
                  const data = ev.currentTarget.value;
                  setDataTocada(true);
                  mudar((e) => ({ ...e, data }));
                }}
              />
              <TextInput
                label="Dias de validade"
                required
                value={estado.diasValidade}
                disabled={!editavel}
                description={validoAte ? `Válido até ${formatarData(validoAte)}` : undefined}
                error={
                  /^\d+$/.test(estado.diasValidade) && Number(estado.diasValidade) <= 365
                    ? null
                    : 'Dias de validade de 0 a 365'
                }
                onChange={(ev) => {
                  const diasValidade = ev.currentTarget.value;
                  mudar((e) => ({ ...e, diasValidade }));
                }}
              />
              <Checkbox
                mt="xl"
                label="Ativo (o caixa só importa o ativo)"
                checked={estado.ativo}
                disabled={!editavel}
                onChange={(ev) => {
                  const ativo = ev.currentTarget.checked;
                  mudar((e) => ({ ...e, ativo }));
                }}
              />
            </SimpleGrid>
            <GradeItens
              rotulo="Itens do orçamento"
              linhas={estado.itens}
              aoMudar={(itens) => mudar((e) => ({ ...e, itens }))}
              colunas={colunas}
              novaLinha={linhaVazia}
              chave={(l) => l.chave}
              validar={validarLinha}
              vazia={vazia}
              mostrarErros={mostrarErros}
              somenteLeitura={!editavel}
              rotuloInserir="Inserir item"
            />
            <SimpleGrid cols={{ base: 1, md: 2 }}>
              <Stack gap="xs">
                <TextInput
                  label="Desconto no total"
                  placeholder="R$ ou %"
                  value={estado.descontoTotal}
                  disabled={!editavel}
                  error={
                    lerDescontoTela(estado.descontoTotal) === undefined ? 'Use R$ (2,50) ou % (10%)' : null
                  }
                  onChange={(ev) => {
                    const descontoTotal = ev.currentTarget.value;
                    mudar((e) => ({ ...e, descontoTotal }));
                  }}
                />
                <Textarea
                  label="Condições de pagamento"
                  autosize
                  minRows={2}
                  maxLength={500}
                  {...textoCampo('condicoesPagamento')}
                />
                <Textarea
                  label="Observações"
                  autosize
                  minRows={2}
                  maxLength={2000}
                  {...textoCampo('observacoes')}
                />
              </Stack>
              <Stack gap={4} data-testid="totais-orcamento">
                {c ? (
                  <>
                    <Group justify="space-between">
                      <Text size="sm">Total bruto</Text>
                      <Text size="sm">{reais(c.subtotalBruto)}</Text>
                    </Group>
                    <Group justify="space-between">
                      <Text size="sm">Descontos nos itens</Text>
                      <Text size="sm">{reais(c.descontoItens)}</Text>
                    </Group>
                    <Group justify="space-between">
                      <Text size="sm">Desconto no total</Text>
                      <Text size="sm">{reais(c.descontoValor)}</Text>
                    </Group>
                    <Group justify="space-between">
                      <Text fw={700}>Total líquido</Text>
                      <Text fw={700} data-testid="total-orcamento">
                        {reais(c.total)}
                      </Text>
                    </Group>
                  </>
                ) : (
                  <Text size="sm" c={totais.erro || resposta?.erro ? 'red' : 'dimmed'}>
                    {totais.erro ??
                      resposta?.erro?.mensagem ??
                      (previa.isFetching ? 'Calculando…' : 'Inclua os itens para ver os totais.')}
                  </Text>
                )}
              </Stack>
            </SimpleGrid>
          </Stack>
        </Tabs.Panel>
        {orcamento && (
          <Tabs.Panel value="historico" pt="md">
            <Historico entidade="orcamentos" registroId={orcamento.id} />
          </Tabs.Panel>
        )}
      </Tabs>
      {orcamento && (
        <>
          <Modal opened={modal === 'excluir'} onClose={() => setModal(null)} title="Excluir orçamento">
            <Stack>
              <Text size="sm">
                Excluir o orçamento {orcamento.codigo}? Ele sai da listagem e dos caixas (a exclusão fica na
                auditoria).
              </Text>
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setModal(null)}>
                  Voltar
                </Button>
                <Button color="red" loading={excluir.isPending} onClick={() => excluir.mutate()}>
                  Excluir
                </Button>
              </Group>
            </Stack>
          </Modal>
          <Modal opened={modal === 'cancelar'} onClose={() => setModal(null)} title="Cancelar orçamento">
            <Stack>
              <Text size="sm">
                Cancelar o orçamento {orcamento.codigo}? Ele não se edita nem se converte mais (Duplicar faz
                um novo).
              </Text>
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setModal(null)}>
                  Voltar
                </Button>
                <Button color="red" loading={cancelar.isPending} onClick={() => cancelar.mutate()}>
                  Cancelar orçamento
                </Button>
              </Group>
            </Stack>
          </Modal>
          {modal === 'converter' && (
            <ModalConverter
              orcamento={orcamento}
              pendente={converter.isPending}
              aoConfirmar={(c) => converter.mutate(c)}
              aoFechar={() => setModal(null)}
            />
          )}
          <ModalResposta
            aberto={modal === 'resposta'}
            atual={orcamento.respondido}
            observacao={orcamento.respostaObservacao ?? ''}
            pendente={responder.isPending}
            aoConfirmar={(r) => responder.mutate(r)}
            aoFechar={() => setModal(null)}
          />
          <ModalMotivo
            aberto={modal === 'liberar'}
            titulo="Liberar reserva"
            texto="Solte a reserva só se o caixa travou ou desistiu da venda: ele perde o orçamento na tela."
            rotuloBotao="Liberar reserva"
            minimo={MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MIN}
            maximo={MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MAX}
            pendente={liberar.isPending}
            erro={liberar.error as Error | null}
            aoConfirmar={(motivo) => liberar.mutate(motivo)}
            aoFechar={() => {
              liberar.reset();
              setModal(null);
            }}
          />
        </>
      )}
    </Stack>
  );
}

/**
 * "Converter em venda" (ERP 15.1 › Converter no ERP; F3-B62; D257): "Manter preços do orçamento" (o padrão no válido) ou
 * "Atualizar para os preços atuais" (o padrão no expirado, que pede a confirmação). Os descontos do orçamento vão para
 * a venda fora do limite do usuário (D258); o que ele der por cima no formulário da venda conta.
 */
export function ModalConverter({
  orcamento,
  pendente,
  aoConfirmar,
  aoFechar,
}: {
  orcamento: Pick<OrcamentoDetalhe, 'codigo' | 'situacao' | 'validoAte'>;
  pendente: boolean;
  aoConfirmar: (c: { precos: PrecosConversaoOrcamento; confirmarExpirado: boolean }) => void;
  aoFechar: () => void;
}) {
  const expirado = orcamento.situacao === 'expirado';
  const [precos, setPrecos] = useState<PrecosConversaoOrcamento>(expirado ? 'atualizar' : 'manter');
  const [confirmado, setConfirmado] = useState(false);
  return (
    <Modal opened onClose={aoFechar} title={`Converter o orçamento ${orcamento.codigo} em venda`}>
      <Stack>
        <Text size="sm">
          Cria o rascunho da venda com o cliente, o vendedor, os itens, os descontos e as observações do
          orçamento, e o orçamento fica Convertido. Os descontos do orçamento não contam no seu limite;
          excluir o rascunho devolve o orçamento.
        </Text>
        <SegmentedControl
          value={precos}
          onChange={(v) => setPrecos(v as PrecosConversaoOrcamento)}
          data={[
            { value: 'manter', label: 'Manter preços do orçamento' },
            { value: 'atualizar', label: 'Atualizar para os preços atuais' },
          ]}
        />
        {expirado && (
          <Checkbox
            label={`O orçamento venceu em ${formatarData(orcamento.validoAte)}: converter mesmo assim`}
            checked={confirmado}
            onChange={(ev) => setConfirmado(ev.currentTarget.checked)}
          />
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={aoFechar}>
            Voltar
          </Button>
          <Button
            leftSection={<IconShoppingCart size={16} />}
            loading={pendente}
            disabled={expirado && !confirmado}
            onClick={() => aoConfirmar({ precos, confirmarExpirado: expirado && confirmado })}
          >
            Converter em venda
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** "Marcar resposta" (ERP 15.1): aprovado, recusado ou "sem resposta" de volta, com a observação. */
function ModalResposta({
  aberto,
  atual,
  observacao,
  pendente,
  aoConfirmar,
  aoFechar,
}: {
  aberto: boolean;
  atual: RespostaOrcamento;
  observacao: string;
  pendente: boolean;
  aoConfirmar: (r: { respondido: RespostaOrcamento; observacao: string | null }) => void;
  aoFechar: () => void;
}) {
  const [respondido, setRespondido] = useState<RespostaOrcamento>(atual === 'nao' ? 'aprovado' : atual);
  const [texto, setTexto] = useState(observacao);
  return (
    <Modal opened={aberto} onClose={aoFechar} title="Marcar resposta do cliente">
      <Stack>
        <SegmentedControl
          value={respondido}
          onChange={(v) => setRespondido(v as RespostaOrcamento)}
          data={(['aprovado', 'recusado', 'nao'] as const).map((r) => ({
            value: r,
            label: ROTULOS_RESPOSTA_ORCAMENTO[r],
          }))}
        />
        <Textarea
          label="Observação"
          autosize
          minRows={2}
          maxLength={500}
          value={texto}
          onChange={(ev) => setTexto(ev.currentTarget.value)}
        />
        <Group justify="flex-end">
          <Button variant="default" onClick={aoFechar}>
            Voltar
          </Button>
          <Button
            loading={pendente}
            onClick={() => aoConfirmar({ respondido, observacao: texto.trim() || null })}
          >
            Registrar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
