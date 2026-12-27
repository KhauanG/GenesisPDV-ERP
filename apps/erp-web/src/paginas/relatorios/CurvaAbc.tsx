import {
  CORTES_CURVA_ABC_PADRAO,
  CRITERIOS_CURVA_ABC,
  RELATORIO_CURVA_ABC,
  ROTULOS_CRITERIO_CURVA_ABC,
  type ClasseCurvaAbc,
  type CriterioCurvaAbc,
  type LinhaCurvaAbc,
  type ProdutoOpcao,
  type RespostaCurvaAbc,
  type ResumoCurvaAbc,
} from '@genesis/shared';
import { Badge, Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { useCategorias, useMarcas } from '../../api/produtos';
import { usePode } from '../../auth/permissoes';
import { formatarDecimal } from '../../componentes/grade/decimal';
import type { FiltroListagem } from '../../componentes/listagem/Listagem';
import { GraficoBarras } from '../../componentes/relatorio/Graficos';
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

export const ROTA_CURVA_ABC = '/relatorios/curva-abc';

const pct = (v: string | null | undefined) =>
  v === null || v === undefined ? '—' : `${formatarDecimal(Number(v), 2)}%`;
/** Quantidade sem os zeros à direita (até 3 casas: "5", "1,25"). */
const qtd = (v: string) => formatarDecimal(Number(v), 3);
const produtos = (n: number) => `${formatarInteiro(n)} ${n === 1 ? 'produto' : 'produtos'}`;

/** As cores das classes (A, a que mais pesa, em destaque). */
const COR_CLASSE: Record<ClasseCurvaAbc, string> = { A: 'teal', B: 'yellow', C: 'gray' };

/** A classe num selo; sem classe, "—". */
function Classe({ classe }: { classe: ClasseCurvaAbc | null }) {
  if (!classe) return <>—</>;
  return (
    <Badge size="sm" variant="light" color={COR_CLASSE[classe]} aria-label={`Classe ${classe}`}>
      {classe}
    </Badge>
  );
}

/** O lucro negativo em vermelho (o produto saiu abaixo do custo gravado). */
const lucroComSinal = (v: string | null) =>
  v !== null && Number(v) < 0 ? (
    <Text span size="sm" c="red">
      {reais(v)}
    </Text>
  ) : (
    reais(v)
  );

/** O critério da URL (padrão: o faturamento). */
const criterioDe = (v: string | null | undefined): CriterioCurvaAbc =>
  (CRITERIOS_CURVA_ABC as readonly string[]).includes(v ?? '') ? (v as CriterioCurvaAbc) : 'faturamento';

/** O que a página guarda do resultado para a nota e o gráfico (`extra`). */
export interface ExtraCurvaAbc {
  criterio: CriterioCurvaAbc;
  corteA: number;
  corteB: number;
  resumo: ResumoCurvaAbc;
}

/** A nota sobre os números (ERP 16.17): a regra das classes, o critério e os avisos que dependem do resultado. */
export function notaCurvaAbc(extra: ExtraCurvaAbc): string {
  const { criterio, corteA, corteB, resumo } = extra;
  const partes: string[] = [
    `Classe A: os produtos que fazem os primeiros ${corteA}% do ${ROTULOS_CRITERIO_CURVA_ABC[criterio].toLowerCase()}; ` +
      `B: até ${corteB}%; C: o resto. O produto que passa do corte fica na classe de cima, e o empate vai pelo código.`,
    'Só as vendas finalizadas, pelo dia operacional; o combo aparece pelos produtos de dentro dele, e o faturamento é ' +
      'o valor com os descontos (e os acréscimos) rateados nos itens.',
    NOTA_BAIXA_INTERNA,
    // F3-B50A (D221): a devolução abate no dia operacional da troca.
    'As trocas do período (pelo dia operacional da troca) abatem a quantidade, o faturamento e o lucro de cada ' +
      'produto; a coluna "Devolvido" mostra o valor que voltou. O produto devolvido sem venda no período fica com ' +
      'valor negativo, em C, fora do 100%.',
  ];
  if (criterio === 'quantidade')
    partes.push(
      'Na quantidade, a curva é feita dentro de cada unidade (UN com UN, KG com KG), porque as unidades não se somam: ' +
        `a posição, o % e o % acumulado são da unidade do produto${resumo.unidades.length > 1 ? ` (${resumo.unidades.join(', ')})` : ''}.`,
    );
  if (criterio === 'lucro')
    partes.push(
      'O lucro bruto é o valor menos o custo gravado na venda, só dos itens com custo; o produto com lucro zero ou ' +
        'negativo fica em C, fora do 100%.',
    );
  if (resumo.lucroNaoPositivo)
    partes.push(
      `${produtos(resumo.lucroNaoPositivo)} com lucro zero ou negativo (vendido abaixo do custo gravado).`,
    );
  if (resumo.custoZero)
    partes.push(
      `${resumo.custoZero === 1 ? '1 produto com custo zero: o lucro dele sai cheio' : `${formatarInteiro(resumo.custoZero)} produtos com custo zero: o lucro deles sai cheio`} e o empurra para a classe A (sem preço de custo).`,
    );
  if (resumo.semCusto)
    partes.push(
      `${resumo.semCusto === 1 ? '1 produto tem item sem custo gravado, que fica' : `${formatarInteiro(resumo.semCusto)} produtos têm item sem custo gravado, que ficam`} fora do lucro.`,
    );
  if (resumo.semClasse)
    partes.push(`${produtos(resumo.semClasse)} sem nenhum custo gravado: sem classe por lucro ("—").`);
  return partes.join(' ');
}

/** Os cards: os produtos de cada classe e, no faturamento e no lucro, o % do critério; mais os totais. */
function cards(r: RespostaCurvaAbc, verLucro: boolean) {
  const lista = r.resumo.classes.map((c) => ({
    rotulo: `Classe ${c.classe}`,
    valor:
      r.criterio === 'quantidade' ? produtos(c.produtos) : `${produtos(c.produtos)} · ${pct(c.percentual)}`,
  }));
  lista.push({ rotulo: 'Faturamento', valor: reais(r.resumo.faturamento) });
  lista.push({ rotulo: 'Devolvido', valor: reais(r.resumo.devolvido) });
  if (verLucro) lista.push({ rotulo: 'Lucro bruto', valor: reais(r.resumo.lucro) });
  return lista;
}

/**
 * Relatório **Curva ABC** (ERP 16.17, nova; PR "Relatórios do dia a dia", REL-B10; D10-2; README do ERP › decisão
 * 107): os produtos vendidos no período divididos em A (os que fazem os primeiros 80% do critério), B (até 95%) e C (o
 * resto), pelo **Critério** escolhido (faturamento, quantidade ou lucro bruto) e pelos **cortes** (80/95 de padrão,
 * ajustáveis), com as três classes de cada produto lado a lado e o **gráfico de barras** do % do critério em cada
 * classe (na quantidade, quantos produtos em cada uma). A lista inteira é classificada na API e paginada. O critério
 * lucro, a coluna de lucro e a classe por lucro só com `vendas.ver_lucro`. Exportação pela API (Excel/CSV). Desde o
 * F3-B50A (D221; README do ERP › decisão 122), os valores são líquidos das trocas do período, com a coluna
 * **Devolvido**.
 */
export function CurvaAbc() {
  const pode = usePode();
  const marcas = useMarcas();
  const categorias = useCategorias();
  const comuns = useFiltrosVendas({ caixa: true });
  const verLucro = pode('vendas.ver_lucro');
  const verProdutos = pode('produtos.ver');
  // O nome do produto escolhido (o seletor reaberto pelo link): da última resposta.
  const [referencias, setReferencias] = useState<RespostaCurvaAbc['referencias'] | null>(null);

  const config = useMemo<ConfigRelatorio<LinhaCurvaAbc>>(() => {
    const produtoConhecido = referencias?.produto
      ? ({ ...referencias.produto, ativo: true } as unknown as ProdutoOpcao)
      : null;
    const comum = (...campos: string[]) => comuns.filter((f) => campos.includes(f.campo));
    const filtros: FiltroListagem[] = [
      ...comum('dataInicial', 'dataFinal', 'lojaIds', 'numeroCaixa'),
      {
        campo: 'criterio',
        rotulo: 'Critério',
        tipo: 'selecao',
        padrao: 'faturamento',
        // O lucro só com `vendas.ver_lucro` (a API responde 403); o link com ele volta ao faturamento.
        opcoes: CRITERIOS_CURVA_ABC.filter((c) => verLucro || c !== 'lucro').map((c) => ({
          value: c,
          label: ROTULOS_CRITERIO_CURVA_ABC[c],
        })),
        valorValido: (v) => verLucro || v !== 'lucro',
      },
      {
        campo: 'corteA',
        rotulo: 'Corte da classe A (%)',
        tipo: 'numero',
        padrao: String(CORTES_CURVA_ABC_PADRAO.corteA),
      },
      {
        campo: 'corteB',
        rotulo: 'Corte da classe B (%)',
        tipo: 'numero',
        padrao: String(CORTES_CURVA_ABC_PADRAO.corteB),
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
      // A loja de treino, dos filtros comuns.
      ...comuns.filter((f) => !['dataInicial', 'dataFinal', 'lojaIds', 'numeroCaixa'].includes(f.campo)),
    ];

    const colunas: ColunaRelatorio<LinhaCurvaAbc>[] = [
      {
        campo: 'posicao',
        rotulo: 'Posição',
        alinhamento: 'right',
        formato: (l) => formatarInteiro(l.posicao),
      },
      { campo: 'codigo', rotulo: 'Código', alinhamento: 'right', formato: (l) => String(l.produtoCodigo) },
      { campo: 'produto', rotulo: 'Produto', formato: (l) => l.produtoNome },
      { campo: 'unidade', rotulo: 'Unidade', formato: (l) => l.unidade },
      { campo: 'quantidade', rotulo: 'Quantidade', alinhamento: 'right', formato: (l) => qtd(l.quantidade) },
      {
        campo: 'faturamento',
        rotulo: 'Faturamento',
        alinhamento: 'right',
        formato: (l) => reais(l.faturamento),
      },
      ...colunasLucro<LinhaCurvaAbc>(pode, [
        {
          campo: 'lucro',
          rotulo: 'Lucro bruto',
          alinhamento: 'right',
          formato: (l) => lucroComSinal(l.lucro),
        },
      ]),
      {
        campo: 'percentual',
        rotulo: '% do critério',
        alinhamento: 'right',
        formato: (l) => pct(l.percentual),
      },
      { campo: 'acumulado', rotulo: '% acumulado', alinhamento: 'right', formato: (l) => pct(l.acumulado) },
      {
        campo: 'classe',
        rotulo: 'Classe',
        alinhamento: 'center',
        formato: (l) => <Classe classe={l.classe} />,
      },
      {
        campo: 'classeFaturamento',
        rotulo: 'Classe por faturamento',
        alinhamento: 'center',
        formato: (l) => l.classeFaturamento ?? '—',
      },
      {
        campo: 'classeQuantidade',
        rotulo: 'Classe por quantidade',
        alinhamento: 'center',
        formato: (l) => l.classeQuantidade ?? '—',
      },
      ...colunasLucro<LinhaCurvaAbc>(pode, [
        {
          campo: 'classeLucro',
          rotulo: 'Classe por lucro',
          alinhamento: 'center',
          formato: (l) => l.classeLucro ?? '—',
        },
      ]),
      // F3-B50A: o valor devolvido nas trocas do período (o faturamento já vem líquido), no fim, como no Excel.
      { campo: 'devolvido', rotulo: 'Devolvido', alinhamento: 'right', formato: (l) => reais(l.devolvido) },
    ];

    /** Os totais do relatório inteiro: o faturamento e o lucro (sem a quantidade: unidades misturadas). */
    const totais = (s: ResumoCurvaAbc) => ({
      produto: `Total (${produtos(s.produtos)})`,
      faturamento: reais(s.faturamento),
      devolvido: reais(s.devolvido),
      ...(verLucro ? { lucro: reais(s.lucro) } : {}),
    });

    return {
      nome: RELATORIO_CURVA_ABC,
      titulo: 'Curva ABC',
      filtros,
      colunas,
      chaveLinha: (l) => l.produtoId,
      paginacao: 'pagina',
      exportar: exportarPelaApi(RELATORIO_CURVA_ABC),
      nota: (resultado: ResultadoRelatorio<LinhaCurvaAbc>) =>
        notaCurvaAbc(resultado.extra as unknown as ExtraCurvaAbc),
      grafico: (resultado) => {
        const extra = resultado.extra as unknown as ExtraCurvaAbc | undefined;
        if (!extra || extra.resumo.produtos === 0) return null;
        // Na quantidade, quantos produtos em cada classe (as unidades não se somam); nos outros, o % do critério.
        return extra.criterio === 'quantidade' ? (
          <GraficoBarras
            titulo="Produtos por classe (quantidade)"
            barras={extra.resumo.classes.map((c) => ({
              rotulo: `Classe ${c.classe}`,
              valor: String(c.produtos),
            }))}
            formatar={(v) => produtos(Number(v))}
          />
        ) : (
          <GraficoBarras
            titulo={`% do ${ROTULOS_CRITERIO_CURVA_ABC[extra.criterio].toLowerCase()} por classe`}
            barras={extra.resumo.classes.map((c) => ({
              rotulo: `Classe ${c.classe} (${produtos(c.produtos)})`,
              valor: c.percentual ?? '0',
            }))}
            formatar={(v) => pct(String(v))}
          />
        );
      },
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaCurvaAbc>(`/relatorios/curva-abc${query(p)}`, { sinal });
        setReferencias(r.referencias);
        return {
          resumo: cards(r, verLucro),
          linhas: r.itens,
          total: r.total,
          totais: totais(r.resumo),
          extra: {
            criterio: criterioDe(r.criterio),
            corteA: r.corteA,
            corteB: r.corteB,
            resumo: r.resumo,
          } satisfies ExtraCurvaAbc,
        };
      },
    };
  }, [comuns, marcas.data, categorias.data, verLucro, verProdutos, referencias, pode]);

  return <Relatorio config={config} />;
}
