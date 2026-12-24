import {
  AGRUPAMENTOS_VENDAS_GERAL,
  RELATORIO_VENDAS_GERAL,
  ROTULOS_AGRUPAMENTO_VENDAS_GERAL,
  ROTULOS_TIPO_VENDAS_GERAL,
  TIPOS_VENDAS_GERAL,
  type AgrupamentoVendasGeral,
  type LinhaGrupoVendaGeral,
  type LinhaVendaGeral,
  type ProdutoOpcao,
  type RespostaVendasGeral,
  type ResumoVendasGeral,
  type TipoVendasGeral,
} from '@genesis/shared';
import { Button, Text } from '@mantine/core';
import { IconListDetails } from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { formatarDecimal } from '../../componentes/grade/decimal';
import type { FiltroListagem, OpcaoFiltro } from '../../componentes/listagem/Listagem';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
  type ResultadoRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { SeletorPessoa, SeletorProduto } from '../../componentes/seletores';
import { useLojaContexto } from '../../layout/lojaContexto';
import { formatarDataHora, formatarInteiro } from '../../util/formato';
import {
  diaOperacionalHoje,
  reais,
  useFiltroTreino,
  useOpcoesFormas,
  useOpcoesLojas,
  useOpcoesOperadores,
} from '../vendas/comum';
import {
  colunasLucro,
  filtroCaixa,
  filtroLojas,
  filtroOperador,
  filtroPeriodo,
  filtroVendedor,
  LinkVenda,
} from './filtrosVendas';

export const ROTA_VENDAS_GERAL = '/relatorios/vendas-geral';

const pct = (v: string | null | undefined) =>
  v === null || v === undefined ? '—' : `${formatarDecimal(Number(v), 2)}%`;
/** Lucro negativo em vermelho (a venda saiu abaixo do custo gravado). */
const comSinal = (v: string | null, texto: string) =>
  v !== null && Number(v) < 0 ? (
    <Text span size="sm" c="red">
      {texto}
    </Text>
  ) : (
    texto
  );

const HORAS: OpcaoFiltro[] = Array.from({ length: 24 }, (_, h) => ({
  value: String(h),
  label: `${String(h).padStart(2, '0')}h`,
}));

/** O que a página guarda do resultado para a nota (`extra`). */
interface ExtraVendasGeral {
  agruparPor: AgrupamentoVendasGeral;
  /** O Tipo da busca (o texto da nota muda nas canceladas). */
  tipo: TipoVendasGeral;
  semCusto: number | null;
  custoZero: number | null;
}

/** A nota sobre os números (ERP 16.15): as regras da venda que conta e os avisos que dependem do resultado. */
export function notaVendasGeral(extra: ExtraVendasGeral): string {
  const partes = [
    extra.tipo === 'canceladas'
      ? 'Só as vendas canceladas, pelo dia operacional da venda (a venda da madrugada conta no dia anterior), com a ' +
        'data e o motivo do cancelamento; os cards e os totais são os do que foi cancelado. O custo e o lucro são ' +
        'os gravados na venda.'
      : 'Só as vendas finalizadas, pelo dia operacional (a venda da madrugada conta no dia anterior); as canceladas ' +
        'ficam no Tipo "Canceladas". A listagem de Vendas conta as canceladas na quantidade: compare com ela filtrando ' +
        'a situação "Finalizada". O custo e o lucro são os gravados na venda.',
  ];
  if (extra.semCusto)
    partes.push(
      `${formatarInteiro(extra.semCusto)} ${extra.semCusto === 1 ? 'venda sem custo gravado fica' : 'vendas sem custo gravado ficam'} fora do custo e do lucro.`,
    );
  if (extra.custoZero)
    partes.push(
      `${formatarInteiro(extra.custoZero)} ${extra.custoZero === 1 ? 'venda com custo zero: o lucro dela está inflado' : 'vendas com custo zero: o lucro delas está inflado'} (produto sem preço de custo).`,
    );
  if (extra.agruparPor === 'forma_pagamento')
    partes.push(
      'Agrupado por forma de pagamento: a venda paga em mais de uma forma entra em cada uma, com o valor pago nela; ' +
        'as outras somas não se aplicam.',
    );
  if (extra.agruparPor === 'hora')
    partes.push(
      'As horas são as do fuso da loja e começam na hora de corte do dia operacional (a da loja escolhida; com ' +
        'nenhuma ou várias lojas, a da empresa).',
    );
  return partes.join(' ');
}

/** Os cards do período (16.15): o markup % e o lucro R$ só com `vendas.ver_lucro`, mais o ticket médio (Novo). */
function cards(r: ResumoVendasGeral, verLucro: boolean) {
  return [
    { rotulo: 'Qtd vendas', valor: formatarInteiro(r.quantidade) },
    { rotulo: 'SubTotal', valor: reais(r.subtotal) },
    { rotulo: 'Acréscimos', valor: reais(r.acrescimos) },
    { rotulo: 'Descontos', valor: reais(r.descontos) },
    { rotulo: 'Total', valor: reais(r.total) },
    ...(verLucro
      ? [
          { rotulo: 'Markup %', valor: pct(r.markupPct) },
          { rotulo: 'Lucro R$', valor: reais(r.lucro) },
        ]
      : []),
    { rotulo: 'Ticket médio', valor: reais(r.ticketMedio) },
  ];
}

/**
 * Relatório **Vendas geral** (ERP 16.15; PR "Relatórios do dia a dia", REL-B2; README do ERP › decisão 99): as vendas do
 * período com o subtotal, o desconto, o acréscimo, o total, o custo gravado e o lucro (as colunas e os cards de lucro só
 * com `vendas.ver_lucro`), paginadas no servidor, com os cards do período inteiro e o link do número para o detalhe da
 * venda (com `vendas.ver`). Com **Agrupado por** (cliente, data, hora, loja, caixa, vendedor ou forma de pagamento), uma
 * linha por grupo com as somas e o botão **Ver vendas** (REL-Q3 ★(A), padrão até a confirmação do dono): troca para a
 * lista das vendas do grupo, com os filtros dele na URL; o "Voltar" do navegador volta ao agrupado. Filtros na ordem da
 * 16.15; o Tipo não tem "Trocas" (D131). Exportação pela API (Excel/CSV), da visão escolhida.
 */
export function VendasGeral() {
  const pode = usePode();
  const [params, setParams] = useSearchParams();
  const agruparPor = (
    (AGRUPAMENTOS_VENDAS_GERAL as readonly string[]).includes(params.get('agruparPor') ?? '')
      ? params.get('agruparPor')
      : 'nenhum'
  ) as AgrupamentoVendasGeral;
  const canceladas = params.get('tipo') === 'canceladas';
  const lojas = useOpcoesLojas();
  const { lojaId } = useLojaContexto();
  const treino = useFiltroTreino();
  const operadores = useOpcoesOperadores();
  const formas = useOpcoesFormas();
  const hoje = diaOperacionalHoje();
  const verLucro = pode('vendas.ver_lucro');
  const verPessoas = pode('pessoas.ver');
  const verProdutos = pode('produtos.ver');
  // Os nomes do cliente e do produto escolhidos (o seletor reaberto pelo link): da última resposta.
  const [referencias, setReferencias] = useState<RespostaVendasGeral['referencias'] | null>(null);

  /** "Ver vendas" do grupo: a lista das vendas com os filtros do grupo (uma entrada nova no histórico). */
  function verVendas(g: LinhaGrupoVendaGeral) {
    setParams((atual) => {
      const novo = new URLSearchParams(atual);
      for (const k of ['agruparPor', 'pagina', 'cursor', 'ordenar']) novo.delete(k);
      for (const [k, v] of Object.entries(g.filtros)) novo.set(k, v);
      // O par que se exclui: o grupo "Sem cliente" tira o cliente escolhido, e vice-versa.
      if (g.filtros.semCliente) novo.delete('clienteId');
      if (g.filtros.clienteId) novo.delete('semCliente');
      if (g.filtros.semVendedor) novo.delete('vendedorId');
      if (g.filtros.vendedorId) novo.delete('semVendedor');
      novo.set('gerado', '1');
      return novo;
    });
  }

  const configs = useMemo(() => {
    const produtoConhecido = referencias?.produto
      ? ({ ...referencias.produto, ativo: true } as unknown as ProdutoOpcao)
      : null;
    const sim = (rotulo: string): OpcaoFiltro[] => [{ value: 'true', label: rotulo }];
    const filtros: FiltroListagem[] = [...filtroPeriodo(hoje), filtroLojas(lojas, lojaId), filtroCaixa()];
    // Cliente: o seletor com `pessoas.ver`; sem ela, o filtro só chega pelo "Ver vendas" do grupo (oculto).
    filtros.push(
      verPessoas
        ? {
            campo: 'clienteId',
            rotulo: 'Cliente',
            tipo: 'componente',
            descrever: (v) =>
              referencias?.cliente?.id === v
                ? `${referencias.cliente.codigo} - ${referencias.cliente.nome}`
                : v,
            renderizar: ({ filtro, valor, aoMudar, desabilitado }) => (
              <SeletorPessoa
                label={filtro.rotulo}
                placeholder="Todos"
                categoria="cliente"
                value={valor || null}
                disabled={desabilitado}
                pessoa={
                  referencias?.cliente && referencias.cliente.id === valor
                    ? {
                        id: referencias.cliente.id,
                        codigo: referencias.cliente.codigo,
                        nome: referencias.cliente.nome,
                        tipo: 'PF',
                        apelido: null,
                        cpfCnpj: null,
                        ativa: true,
                        excluida: false,
                      }
                    : null
                }
                onChange={(id) => aoMudar(id ?? '')}
                comboboxProps={{ withinPortal: true }}
              />
            ),
            desabilitado: (v) => v.semCliente === 'true',
          }
        : {
            campo: 'clienteId',
            rotulo: 'Cliente',
            tipo: 'texto',
            oculto: true,
            rotuloOculto: `Filtrando pelo cliente ${referencias?.cliente?.nome ?? ''}`.trim(),
          },
      {
        campo: 'semCliente',
        rotulo: 'Sem cliente',
        tipo: 'selecao',
        placeholder: 'Todas',
        opcoes: sim('Só as vendas sem cliente cadastrado'),
        desabilitado: (v) => !!v.clienteId,
      },
      {
        campo: 'agruparPor',
        rotulo: 'Agrupado por',
        tipo: 'selecao',
        padrao: 'nenhum',
        opcoes: AGRUPAMENTOS_VENDAS_GERAL.map((a) => ({
          value: a,
          label: ROTULOS_AGRUPAMENTO_VENDAS_GERAL[a],
        })),
      },
      {
        campo: 'tipo',
        rotulo: 'Tipo',
        tipo: 'selecao',
        padrao: 'vendas',
        opcoes: TIPOS_VENDAS_GERAL.map((t) => ({ value: t, label: ROTULOS_TIPO_VENDAS_GERAL[t] })),
      },
    );
    // Vendedor e Usuário PDV com `usuarios.ver` (decisão 96); sem ela, o vendedor só chega pelo "Ver vendas" (oculto).
    const vendedor = filtroVendedor(operadores);
    filtros.push(
      vendedor
        ? { ...vendedor, desabilitado: (v) => v.semVendedor === 'true' }
        : {
            campo: 'vendedorId',
            rotulo: 'Vendedor',
            tipo: 'texto',
            oculto: true,
            rotuloOculto: 'Filtrando por um vendedor',
          },
      {
        campo: 'semVendedor',
        rotulo: 'Sem vendedor',
        tipo: 'selecao',
        placeholder: 'Todas',
        opcoes: sim('Só as vendas sem vendedor'),
        desabilitado: (v) => !!v.vendedorId,
      },
    );
    const operador = filtroOperador(operadores);
    if (operador) filtros.push({ ...operador, rotulo: 'Usuário PDV' });
    filtros.push(
      verProdutos
        ? {
            campo: 'produtoId',
            rotulo: 'Produto',
            tipo: 'componente',
            descrever: (v) =>
              referencias?.produto?.id === v
                ? `${referencias.produto.codigo} - ${referencias.produto.nome}`
                : v,
            renderizar: ({ filtro, valor, aoMudar }) => (
              <SeletorProduto
                label={filtro.rotulo}
                placeholder="Todos (nome, código ou EAN)"
                value={valor || null}
                produto={produtoConhecido}
                onChange={(id) => aoMudar(id ?? '')}
                comboboxProps={{ withinPortal: true }}
              />
            ),
          }
        : {
            campo: 'produtoId',
            rotulo: 'Produto',
            tipo: 'texto',
            oculto: true,
            rotuloOculto: 'Filtrando por um produto',
          },
      formas
        ? { campo: 'formaPagamentoId', rotulo: 'Forma de pagamento', tipo: 'selecao', opcoes: formas }
        : {
            campo: 'formaPagamentoId',
            rotulo: 'Forma de pagamento',
            tipo: 'texto',
            oculto: true,
            rotuloOculto: 'Filtrando por uma forma de pagamento',
          },
      {
        campo: 'somenteForma',
        rotulo: 'Somente a forma selecionada',
        tipo: 'selecao',
        placeholder: 'Não (vendas que usaram a forma)',
        opcoes: sim('Sim (pagas só com a forma)'),
        desabilitado: (v) => !v.formaPagamentoId,
      },
      { campo: 'hora', rotulo: 'Hora', tipo: 'selecao', placeholder: 'Todas', opcoes: HORAS },
    );
    if (treino) filtros.push(treino);

    const lucro = <T,>(colunas: ColunaRelatorio<T>[]) => colunasLucro<T>(pode, colunas);
    const colunasVenda: ColunaRelatorio<LinhaVendaGeral>[] = [
      { campo: 'loja', rotulo: 'Loja', formato: (l) => `${l.lojaCodigo} - ${l.lojaNome}` },
      { campo: 'caixa', rotulo: 'Caixa', alinhamento: 'right', formato: (l) => String(l.numeroCaixa) },
      {
        campo: 'numero',
        rotulo: 'Venda',
        formato: (l) => <LinkVenda id={l.id} numero={l.numeroExibicao} />,
      },
      { campo: 'cliente', rotulo: 'Cliente', formato: (l) => l.clienteNome },
      // No fuso da loja, como a Hora do filtro e do agrupado (a venda das 02:10 de Manaus no grupo "02h" sai 02:10).
      { campo: 'data', rotulo: 'Data/Hora', formato: (l) => formatarDataHora(l.finalizadaEm, l.lojaFuso) },
      { campo: 'usuario', rotulo: 'Usuário', formato: (l) => l.operadorNome ?? '—' },
      { campo: 'itens', rotulo: 'Itens', alinhamento: 'right', formato: (l) => formatarInteiro(l.itens) },
      { campo: 'subtotal', rotulo: 'SubTotal', alinhamento: 'right', formato: (l) => reais(l.subtotal) },
      { campo: 'desconto', rotulo: 'Desconto', alinhamento: 'right', formato: (l) => reais(l.desconto) },
      { campo: 'acrescimo', rotulo: 'Acréscimo', alinhamento: 'right', formato: (l) => reais(l.acrescimo) },
      ...lucro<LinhaVendaGeral>([
        { campo: 'custo', rotulo: 'Custo', alinhamento: 'right', formato: (l) => reais(l.custo) },
      ]),
      { campo: 'total', rotulo: 'Total', alinhamento: 'right', formato: (l) => reais(l.total) },
      ...lucro<LinhaVendaGeral>([
        {
          campo: 'lucro',
          rotulo: 'Lucro R$',
          alinhamento: 'right',
          formato: (l) => comSinal(l.lucro, reais(l.lucro)),
        },
        {
          campo: 'lucroPct',
          rotulo: 'Lucro %',
          alinhamento: 'right',
          formato: (l) => comSinal(l.lucroPct, pct(l.lucroPct)),
        },
      ]),
      { campo: 'formas', rotulo: 'Forma de pagamento', formato: (l) => l.formas || '—' },
      ...(canceladas
        ? ([
            {
              campo: 'canceladaEm',
              rotulo: 'Cancelada em',
              formato: (l) => formatarDataHora(l.canceladaEm, l.lojaFuso),
            },
            { campo: 'motivo', rotulo: 'Motivo', formato: (l) => l.motivoCancelamento ?? '—' },
          ] satisfies ColunaRelatorio<LinhaVendaGeral>[])
        : []),
    ];

    const porForma = agruparPor === 'forma_pagamento';
    const colunasGrupo: ColunaRelatorio<LinhaGrupoVendaGeral>[] = [
      {
        campo: 'grupo',
        rotulo: agruparPor === 'nenhum' ? 'Grupo' : ROTULOS_AGRUPAMENTO_VENDAS_GERAL[agruparPor],
        formato: (g) => g.rotulo,
      },
      {
        campo: 'quantidade',
        rotulo: 'Qtd vendas',
        alinhamento: 'right',
        formato: (g) => formatarInteiro(g.quantidade),
      },
      { campo: 'subtotal', rotulo: 'SubTotal', alinhamento: 'right', formato: (g) => reais(g.subtotal) },
      { campo: 'desconto', rotulo: 'Desconto', alinhamento: 'right', formato: (g) => reais(g.desconto) },
      { campo: 'acrescimo', rotulo: 'Acréscimo', alinhamento: 'right', formato: (g) => reais(g.acrescimo) },
      ...lucro<LinhaGrupoVendaGeral>([
        { campo: 'custo', rotulo: 'Custo', alinhamento: 'right', formato: (g) => reais(g.custo) },
      ]),
      {
        campo: 'total',
        rotulo: porForma ? 'Total pago na forma' : 'Total',
        alinhamento: 'right',
        formato: (g) => reais(g.total),
      },
      ...lucro<LinhaGrupoVendaGeral>([
        {
          campo: 'lucro',
          rotulo: 'Lucro R$',
          alinhamento: 'right',
          formato: (g) => comSinal(g.lucro, reais(g.lucro)),
        },
        {
          campo: 'lucroPct',
          rotulo: 'Lucro %',
          alinhamento: 'right',
          formato: (g) => comSinal(g.lucroPct, pct(g.lucroPct)),
        },
      ]),
      {
        campo: 'acoes',
        rotulo: 'Ações',
        formato: (g) => (
          <Button
            size="compact-xs"
            variant="subtle"
            className="nao-imprimir"
            leftSection={<IconListDetails size={14} />}
            aria-label={`Ver vendas de ${g.rotulo}`}
            onClick={() => verVendas(g)}
          >
            Ver vendas
          </Button>
        ),
      },
    ];

    async function buscar(p: Record<string, string>, sinal: AbortSignal) {
      const r = await apiErp.get<RespostaVendasGeral>(`/relatorios/vendas-geral${query(p)}`, { sinal });
      setReferencias(r.referencias);
      const s = r.resumo;
      // A linha de totais é a do período inteiro (os cards); no agrupado por forma, só a quantidade e o total.
      const somas = porForma
        ? {}
        : {
            subtotal: reais(s.subtotal),
            desconto: reais(s.descontos),
            acrescimo: reais(s.acrescimos),
            ...(verLucro ? { custo: reais(s.custo), lucro: reais(s.lucro), lucroPct: pct(s.lucroPct) } : {}),
          };
      const quantidade = `${formatarInteiro(s.quantidade)} ${s.quantidade === 1 ? 'venda' : 'vendas'}`;
      return {
        total: r.total,
        resumo: cards(s, verLucro),
        totais:
          r.agruparPor === 'nenhum'
            ? { loja: `Total (${quantidade})`, total: reais(s.total), ...somas }
            : { grupo: 'Total', quantidade: formatarInteiro(s.quantidade), total: reais(s.total), ...somas },
        extra: {
          agruparPor: r.agruparPor,
          tipo: p.tipo === 'canceladas' ? 'canceladas' : 'vendas',
          semCusto: s.semCusto,
          custoZero: s.custoZero,
        } satisfies ExtraVendasGeral,
        linhas: r.itens,
      };
    }

    const comum = {
      titulo: 'Vendas geral',
      filtros,
      paginacao: 'pagina' as const,
      exportar: exportarPelaApi(RELATORIO_VENDAS_GERAL),
      nota: (resultado: ResultadoRelatorio<unknown>) =>
        notaVendasGeral(resultado.extra as unknown as ExtraVendasGeral),
    };
    const vendas: ConfigRelatorio<LinhaVendaGeral> = {
      ...comum,
      nome: RELATORIO_VENDAS_GERAL,
      colunas: colunasVenda,
      chaveLinha: (l) => l.id,
      buscar: async (p, sinal) => {
        const r = await buscar(p, sinal);
        return { ...r, linhas: r.linhas as LinhaVendaGeral[] };
      },
    };
    const grupos: ConfigRelatorio<LinhaGrupoVendaGeral> = {
      ...comum,
      nome: `${RELATORIO_VENDAS_GERAL}-agrupado`,
      colunas: colunasGrupo,
      chaveLinha: (g) => g.chave || '(sem)',
      buscar: async (p, sinal) => {
        const r = await buscar(p, sinal);
        return { ...r, linhas: r.linhas as LinhaGrupoVendaGeral[] };
      },
    };
    return { vendas, grupos };
    // `verVendas` só usa o `setParams` (estável), com os parâmetros da hora do clique.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    hoje,
    lojas,
    lojaId,
    treino,
    operadores,
    formas,
    verLucro,
    verPessoas,
    verProdutos,
    referencias,
    agruparPor,
    canceladas,
    pode,
  ]);

  // Cada visão monta a própria casca: a linha de uma não passa pela coluna da outra enquanto a nova página chega.
  return agruparPor === 'nenhum' ? (
    <Relatorio key="vendas" config={configs.vendas} />
  ) : (
    <Relatorio key="agrupado" config={configs.grupos} />
  );
}
