import {
  ORDENACOES_PRODUTOS_VENDIDOS,
  ORDENACOES_PRODUTOS_VENDIDOS_LUCRO,
  RELATORIO_PRODUTOS_VENDIDOS,
  ROTULOS_ORDENACAO_PRODUTOS_VENDIDOS,
  ROTULOS_VISAO_PRODUTOS_VENDIDOS,
  VISOES_PRODUTOS_VENDIDOS,
  visaoSemPaginacao,
  type LinhaProdutoNaoVendido,
  type LinhaProdutoVendido,
  type ProdutoOpcao,
  type RespostaProdutosVendidos,
  type ResumoProdutosVendidos,
  type VisaoProdutosVendidos,
} from '@genesis/shared';
import { Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { useCategorias, useMarcas } from '../../api/produtos';
import { usePode } from '../../auth/permissoes';
import { formatarDecimal } from '../../componentes/grade/decimal';
import type { FiltroListagem } from '../../componentes/listagem/Listagem';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
  type ResultadoRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { SeletorProduto } from '../../componentes/seletores';
import { formatarInteiro } from '../../util/formato';
import { reais } from '../vendas/comum';
import { colunasLucro, NOTA_BAIXA_INTERNA, useFiltrosVendas } from './filtrosVendas';

export const ROTA_PRODUTOS_VENDIDOS = '/relatorios/produtos-vendidos';

const pct = (v: string | null | undefined) =>
  v === null || v === undefined ? '—' : `${formatarDecimal(Number(v), 2)}%`;
/** Quantidade sem os zeros à direita (até 3 casas: "5", "1,25"). */
const qtd = (v: string) => formatarDecimal(Number(v), 3);
/** Lucro negativo em vermelho (o produto saiu abaixo do custo gravado). */
const comSinal = (v: string | null, texto: string) =>
  v !== null && Number(v) < 0 ? (
    <Text span size="sm" c="red">
      {texto}
    </Text>
  ) : (
    texto
  );

/** A visão da URL (padrão: os mais vendidos). */
const visaoDe = (v: string | null | undefined): VisaoProdutosVendidos =>
  (VISOES_PRODUTOS_VENDIDOS as readonly string[]).includes(v ?? '')
    ? (v as VisaoProdutosVendidos)
    : 'mais_vendidos';

/** O que a página guarda do resultado para a nota (`extra`). */
interface ExtraProdutosVendidos {
  visao: VisaoProdutosVendidos;
  considerarDescontos: boolean;
  semCusto: number | null;
  custoZero: number | null;
  /** As colunas de custo aparecem (`vendas.ver_lucro`: o resumo veio com o custo). */
  comCusto: boolean;
  /** Quantos produtos venderam (para a nota das visões sem paginação). */
  produtos: number;
}

/** A nota sobre os números (ERP 16.13): as regras e os avisos que dependem do resultado. */
export function notaProdutosVendidos(extra: ExtraProdutosVendidos): string {
  const partes: string[] = [];
  if (extra.visao === 'nao_vendidos')
    partes.push(
      'Os produtos ativos (sem os combos e as matérias-primas) sem venda finalizada no período, nas lojas, no caixa ' +
        'e do vendedor e do usuário escolhidos. O Excel leva a lista inteira.',
      NOTA_BAIXA_INTERNA,
    );
  else {
    partes.push(
      'Só as vendas finalizadas, pelo dia operacional; o combo aparece pelos produtos de dentro dele (o que sai do ' +
        'estoque). O custo e o lucro são os gravados na venda; o lucro e a margem são só dos itens com custo.',
      NOTA_BAIXA_INTERNA,
    );
    // F3-B50A (D221): a devolução abate no dia operacional da troca.
    partes.push(
      'As trocas do período (pelo dia operacional da troca, não o da venda) abatem a quantidade, o total, o custo e o ' +
        'lucro: os valores são líquidos das devoluções, e as colunas "Quantidade devolvida" e "Devolvido" mostram o ' +
        'que voltou. O custo devolvido é o da entrada no estoque. O produto devolvido sem venda no período aparece ' +
        'com valores negativos; o valor unitário médio é o do vendido.',
    );
    if (visaoSemPaginacao(extra.visao))
      partes.push(
        `A tabela mostra ${extra.visao === 'mais_vendidos' ? 'os 30 primeiros' : 'os 10 últimos'} de ${formatarInteiro(extra.produtos)} ${extra.produtos === 1 ? 'produto vendido' : 'produtos vendidos'}; os totais e o Excel são da lista inteira.`,
      );
    partes.push(
      extra.considerarDescontos
        ? 'Valores com os descontos (e os acréscimos) rateados nos itens; sem taxa de serviço ou de entrega, o total ' +
            'bate com o do Vendas geral.'
        : 'Valores sem descontos (preço de tabela da regra no momento da venda): o preço que valeu antes de qualquer ' +
            'alteração no caixa, já com o atacado, a faixa ou a promoção (no preço alterado no caixa sobre o atacado, ' +
            'a faixa ou a embalagem, o de varejo). Nos produtos de um combo, o preço de tabela é a parte do preço do ' +
            'combo rateada para eles. O total bate com o SubTotal do Vendas geral só sem preço alterado no caixa e sem ' +
            'etiqueta de balança por valor (e pode diferir dele em centavos no combo e na embalagem).',
    );
    // O custo é o mesmo nos dois modos (o "Considerar descontos" muda só o valor): o aviso vale para os dois.
    if (extra.comCusto)
      partes.push(
        'O custo pode diferir do "Preço de custo" do Vendas geral em centavos (o custo do item é dividido pela ' +
          'quantidade com 4 casas).',
      );
  }
  if (extra.semCusto)
    partes.push(
      `${formatarInteiro(extra.semCusto)} ${extra.semCusto === 1 ? 'produto tem item sem custo gravado, que fica' : 'produtos têm item sem custo gravado, que ficam'} fora do custo e do lucro.`,
    );
  if (extra.custoZero)
    partes.push(
      `${formatarInteiro(extra.custoZero)} ${extra.custoZero === 1 ? 'produto com custo zero: o lucro dele está inflado' : 'produtos com custo zero: o lucro deles está inflado'} (sem preço de custo).`,
    );
  return partes.join(' ');
}

/**
 * Relatório **Produtos vendidos, considerando os descontos** (ERP 16.13; PR "Relatórios do dia a dia", REL-B3; README do
 * ERP › decisão 100): uma tabela com a escolha **Visão** (REL-Q2 ★(A), padrão até a confirmação do dono): os 30 mais
 * vendidos e os 10 menos vendidos pelo critério do **Ordenado por** (sem paginação), todos os vendidos e os não vendidos
 * (paginados no servidor). O combo aparece pelos produtos de dentro dele (REL-Q1 ★(A)). **Considerar descontos** (Sim,
 * o padrão) mostra o valor com os descontos rateados; Não, o preço de tabela da regra (a nota avisa). Custo, lucro e
 * margem (as colunas, os totais e a ordenação por eles) só com `vendas.ver_lucro`. A linha de totais é do relatório
 * inteiro, sem total de quantidade (unidades misturadas). Exportação pela API: sempre a lista completa. Desde o
 * F3-B50A (D221; README do ERP › decisão 122), os valores são líquidos das trocas do período (pelo dia da troca), com
 * as colunas **Quantidade devolvida** e **Devolvido**.
 */
export function ProdutosVendidos() {
  const pode = usePode();
  const [params] = useSearchParams();
  const visao = visaoDe(params.get('visao'));
  const marcas = useMarcas();
  const categorias = useCategorias();
  const comuns = useFiltrosVendas({ caixa: true, operador: true, vendedor: true });
  const verLucro = pode('vendas.ver_lucro');
  const verProdutos = pode('produtos.ver');
  // O nome do produto escolhido (o seletor reaberto pelo link): da última resposta.
  const [referencias, setReferencias] = useState<RespostaProdutosVendidos['referencias'] | null>(null);

  const configs = useMemo(() => {
    const produtoConhecido = referencias?.produto
      ? ({ ...referencias.produto, ativo: true } as unknown as ProdutoOpcao)
      : null;
    // O critério: os campos de lucro só com `vendas.ver_lucro`; o nome só em "Todos os vendidos" (`valorValido` do
    // campo, pela visão do formulário: nos mais e nos menos vendidos o critério é um número e a API recusa o nome; nos
    // não vendidos a ordem é sempre o nome, e o campo fica desabilitado).
    const ordenacoes = ORDENACOES_PRODUTOS_VENDIDOS.filter(
      (c) => verLucro || !ORDENACOES_PRODUTOS_VENDIDOS_LUCRO.includes(c),
    );
    const comum = (...campos: string[]) => comuns.filter((f) => campos.includes(f.campo));
    const filtros: FiltroListagem[] = [
      // Período, lojas e caixa, dos filtros comuns.
      ...comum('dataInicial', 'dataFinal', 'lojaIds', 'numeroCaixa'),
      {
        campo: 'visao',
        rotulo: 'Visão',
        tipo: 'selecao',
        padrao: 'mais_vendidos',
        opcoes: VISOES_PRODUTOS_VENDIDOS.map((v) => ({
          value: v,
          label: ROTULOS_VISAO_PRODUTOS_VENDIDOS[v],
        })),
      },
      {
        campo: 'ordenar',
        rotulo: 'Ordenado por',
        tipo: 'selecao',
        padrao: 'quantidade:desc',
        opcoes: ordenacoes.map((c) => ({
          value: c === 'nome' ? 'nome:asc' : `${c}:desc`,
          label: ROTULOS_ORDENACAO_PRODUTOS_VENDIDOS[c],
        })),
        desabilitado: (v) => v.visao === 'nao_vendidos',
        // O Nome escolhido em "Todos" volta ao padrão (a quantidade) ao trocar para os mais ou os menos vendidos.
        valorValido: (o, v) => !o.startsWith('nome:') || visaoDe(v.visao) === 'todos',
      },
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
                placeholder="Todos (um combo traz os produtos dele)"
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
      {
        campo: 'marcaId',
        rotulo: 'Marca',
        tipo: 'selecao',
        opcoes: (marcas.data?.itens ?? []).map((m) => ({ value: m.id, label: m.descricao })),
      },
      {
        campo: 'categoriaId',
        rotulo: 'Departamento',
        tipo: 'selecao',
        placeholder: 'Todos (inclui os filhos)',
        opcoes: (categorias.data ?? [])
          .map((c) => ({ value: c.id, label: c.caminhoNomes }))
          .sort((a, b) => a.label.localeCompare(b.label, 'pt-BR')),
      },
      {
        campo: 'considerarDescontos',
        rotulo: 'Considerar descontos',
        tipo: 'selecao',
        padrao: 'true',
        opcoes: [
          { value: 'true', label: 'Sim' },
          { value: 'false', label: 'Não (preço de tabela)' },
        ],
        desabilitado: (v) => v.visao === 'nao_vendidos',
      },
      // Vendedor e Usuário PDV (com `usuarios.ver`, decisão 96) e a loja de treino, dos filtros comuns.
      ...comum('vendedorId'),
      ...comum('operadorId').map((f) => ({ ...f, rotulo: 'Usuário PDV' })),
      ...comuns.filter(
        (f) =>
          !['dataInicial', 'dataFinal', 'lojaIds', 'numeroCaixa', 'vendedorId', 'operadorId'].includes(
            f.campo,
          ),
      ),
    ];

    const lucro = colunasLucro<LinhaProdutoVendido>(pode, [
      { campo: 'custo', rotulo: 'Custo', alinhamento: 'right', formato: (l) => reais(l.custo) },
      {
        campo: 'lucro',
        rotulo: 'Lucro R$',
        alinhamento: 'right',
        formato: (l) => comSinal(l.lucro, reais(l.lucro)),
      },
      {
        campo: 'margem',
        rotulo: 'Margem %',
        alinhamento: 'right',
        formato: (l) => comSinal(l.margem, pct(l.margem)),
      },
    ]);
    const colunasVendidos: ColunaRelatorio<LinhaProdutoVendido>[] = [
      { campo: 'codigo', rotulo: 'Código', alinhamento: 'right', formato: (l) => String(l.produtoCodigo) },
      { campo: 'produto', rotulo: 'Produto', formato: (l) => l.produtoNome },
      { campo: 'unidade', rotulo: 'Unidade', formato: (l) => l.unidade },
      { campo: 'quantidade', rotulo: 'Quantidade', alinhamento: 'right', formato: (l) => qtd(l.quantidade) },
      {
        campo: 'numVendas',
        rotulo: 'Nº vendas',
        alinhamento: 'right',
        formato: (l) => formatarInteiro(l.numVendas),
      },
      {
        campo: 'valorUnitarioMedio',
        rotulo: 'Valor unitário médio',
        alinhamento: 'right',
        formato: (l) => reais(l.valorUnitarioMedio),
      },
      { campo: 'valorTotal', rotulo: 'Total', alinhamento: 'right', formato: (l) => reais(l.valorTotal) },
      // F3-B50A: o que voltou nas trocas do período (o Total e a Quantidade já vêm líquidos), na ordem do Excel.
      {
        campo: 'quantidadeDevolvida',
        rotulo: 'Quantidade devolvida',
        alinhamento: 'right',
        formato: (l) => qtd(l.quantidadeDevolvida),
      },
      {
        campo: 'valorDevolvido',
        rotulo: 'Devolvido',
        alinhamento: 'right',
        formato: (l) => reais(l.valorDevolvido),
      },
      ...lucro,
    ];
    const colunasNaoVendidos: ColunaRelatorio<LinhaProdutoNaoVendido>[] = [
      { campo: 'codigo', rotulo: 'Código', alinhamento: 'right', formato: (l) => String(l.produtoCodigo) },
      { campo: 'produto', rotulo: 'Produto', formato: (l) => l.produtoNome },
      { campo: 'unidade', rotulo: 'Unidade', formato: (l) => l.unidade },
      { campo: 'marca', rotulo: 'Marca', formato: (l) => l.marcaNome ?? '—' },
      {
        campo: 'precoVenda',
        rotulo: 'Preço de venda',
        alinhamento: 'right',
        formato: (l) => reais(l.precoVenda),
      },
    ];

    /** Os totais do relatório inteiro (todos os vendidos): sem a quantidade (unidades misturadas). */
    const totais = (s: ResumoProdutosVendidos) => ({
      produto: `Total (${formatarInteiro(s.produtos)} ${s.produtos === 1 ? 'produto vendido' : 'produtos vendidos'})`,
      valorTotal: reais(s.valorTotal),
      valorDevolvido: reais(s.valorDevolvido),
      ...(verLucro ? { custo: reais(s.custo), lucro: reais(s.lucro), margem: pct(s.margem) } : {}),
    });

    async function buscar(p: Record<string, string>, sinal: AbortSignal) {
      const r = await apiErp.get<RespostaProdutosVendidos>(`/relatorios/produtos-vendidos${query(p)}`, {
        sinal,
      });
      setReferencias(r.referencias);
      return {
        total: r.total,
        totais: r.resumo ? totais(r.resumo) : undefined,
        extra: {
          visao: r.visao,
          considerarDescontos: r.considerarDescontos,
          semCusto: r.resumo?.semCusto ?? null,
          custoZero: r.resumo?.custoZero ?? null,
          comCusto: (r.resumo?.custo ?? null) !== null,
          produtos: r.resumo?.produtos ?? 0,
        } satisfies ExtraProdutosVendidos,
        linhas: r.itens,
      };
    }

    const base = {
      titulo: 'Produtos vendidos',
      filtros,
      // Os mais e os menos vendidos sem paginação (os primeiros do critério); as outras visões paginadas.
      paginacao: (p: Record<string, string>) =>
        visaoSemPaginacao(visaoDe(p.visao)) ? undefined : ('pagina' as const),
      exportar: exportarPelaApi(RELATORIO_PRODUTOS_VENDIDOS),
      nota: (resultado: ResultadoRelatorio<unknown>) =>
        notaProdutosVendidos(resultado.extra as unknown as ExtraProdutosVendidos),
    };
    const vendidos: ConfigRelatorio<LinhaProdutoVendido> = {
      ...base,
      nome: RELATORIO_PRODUTOS_VENDIDOS,
      colunas: colunasVendidos,
      chaveLinha: (l) => l.produtoId,
      buscar: async (p, sinal) => {
        const r = await buscar(p, sinal);
        return { ...r, linhas: r.linhas as LinhaProdutoVendido[] };
      },
    };
    const naoVendidos: ConfigRelatorio<LinhaProdutoNaoVendido> = {
      ...base,
      nome: `${RELATORIO_PRODUTOS_VENDIDOS}-nao-vendidos`,
      colunas: colunasNaoVendidos,
      chaveLinha: (l) => l.produtoId,
      buscar: async (p, sinal) => {
        const r = await buscar(p, sinal);
        return { ...r, linhas: r.linhas as LinhaProdutoNaoVendido[] };
      },
    };
    return { vendidos, naoVendidos };
  }, [comuns, marcas.data, categorias.data, verLucro, verProdutos, referencias, pode]);

  // Cada lista monta a própria casca: a linha de uma não passa pela coluna da outra enquanto a nova página chega.
  return visao === 'nao_vendidos' ? (
    <Relatorio key="nao-vendidos" config={configs.naoVendidos} />
  ) : (
    <Relatorio key="vendidos" config={configs.vendidos} />
  );
}
