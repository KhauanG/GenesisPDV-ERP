import {
  RELATORIO_PRODUTOS_CLIENTES,
  type LinhaProdutoCliente,
  type ProdutoOpcao,
  type RespostaProdutosClientes,
  type ResumoProdutosClientes,
} from '@genesis/shared';
import { Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { formatarDecimal } from '../../componentes/grade/decimal';
import type { FiltroListagem } from '../../componentes/listagem/Listagem';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { SeletorPessoa, SeletorProduto } from '../../componentes/seletores';
import { formatarDataHora, formatarInteiro } from '../../util/formato';
import { reais, RotuloLoja } from '../vendas/comum';
import { LinkVenda, NOTA_BAIXA_INTERNA, useFiltrosVendas } from './filtrosVendas';

export const ROTA_PRODUTOS_CLIENTES = '/relatorios/produtos-clientes';

/** A nota sobre os números (ERP 16.11): quais vendas entram, o combo e o valor. */
export const NOTA_PRODUTOS_CLIENTES =
  'Os itens das vendas finalizadas com cliente cadastrado, pelo dia operacional; a venda só com o CPF ou o nome ' +
  'digitado na nota (sem cadastro) e a cancelada ficam fora. O cadastro rápido do caixa já mesclado aparece como o ' +
  'cliente em que foi mesclado. O combo aparece pelos produtos de dentro dele, com o nome do combo ao lado. O valor ' +
  'é o do item com os descontos e os acréscimos rateados da venda. O documento (CPF/CNPJ) do cliente não aparece ' +
  'aqui nem no Excel. As trocas do período entram como "Devolução" (no dia operacional da troca, não no da venda), ' +
  'com a quantidade e o valor negativos e o cliente da venda de origem (senão o da troca); a troca sem cliente ' +
  'cadastrado fica fora. O Valor total é o líquido das devoluções. ' +
  NOTA_BAIXA_INTERNA;

/** Quantidade sem os zeros à direita (até 3 casas: "5", "1,25"). */
const qtd = (v: string) => formatarDecimal(Number(v), 3);

/** Os cards do relatório inteiro (todas as linhas com os filtros, não só a página). */
function cards(r: ResumoProdutosClientes) {
  return [
    { rotulo: 'Clientes', valor: formatarInteiro(r.clientes) },
    { rotulo: 'Vendas', valor: formatarInteiro(r.vendas) },
    { rotulo: 'Valor total', valor: reais(r.valor) },
    { rotulo: 'Devolvido', valor: reais(r.devolvido) },
  ];
}

/**
 * Relatório **Produtos x Clientes** (ERP 16.11; PR "Relatórios do dia a dia", REL-B8; README do ERP › decisão 105): o
 * que cada cliente comprou no período, item a item, com a loja, a data e a hora (na hora da loja), o produto, a
 * quantidade e o valor, na ordem do cliente e da venda mais recente. Pela REL-Q5 ★(A) (padrão até a confirmação do
 * dono), só as vendas com cliente cadastrado; pela REL-Q1 ★(A), o combo aparece pelos produtos de dentro dele, com o
 * nome do combo ao lado. O número da venda é o link **Visualizar venda** (`/vendas/:id`, só com `vendas.ver`). Os
 * seletores de Cliente e de Produto exigem `pessoas.ver` e `produtos.ver`; sem elas, o filtro que chegou pelo link
 * aparece oculto, com "Remover". Exportação pela API (Excel/CSV), sem o documento do cliente. Desde o F3-B50A (D221;
 * README do ERP › decisão 122), o item devolvido numa troca do período entra como linha de **Devolução** (negativa),
 * com o número da troca e o link da venda de origem, quando houver.
 */
export function ProdutosClientes() {
  const pode = usePode();
  const comuns = useFiltrosVendas({ caixa: true });
  const verPessoas = pode('pessoas.ver');
  const verProdutos = pode('produtos.ver');
  // Os nomes do cliente e do produto escolhidos (o seletor reaberto pelo link): da última resposta.
  const [referencias, setReferencias] = useState<RespostaProdutosClientes['referencias'] | null>(null);

  const config = useMemo<ConfigRelatorio<LinhaProdutoCliente>>(() => {
    const produtoConhecido = referencias?.produto
      ? ({ ...referencias.produto, ativo: true } as unknown as ProdutoOpcao)
      : null;
    // A loja de treino fica no fim, como nos outros relatórios; o cliente e o produto antes dela.
    const treino = comuns.filter((f) => f.campo === 'treino');
    const filtros: FiltroListagem[] = [
      ...comuns.filter((f) => f.campo !== 'treino'),
      verPessoas
        ? {
            campo: 'clienteId',
            rotulo: 'Cliente',
            tipo: 'componente',
            descrever: (v) =>
              referencias?.cliente?.id === v
                ? `${referencias.cliente.codigo} - ${referencias.cliente.nome}`
                : v,
            renderizar: ({ filtro, valor, aoMudar }) => (
              <SeletorPessoa
                label={filtro.rotulo}
                placeholder="Todos"
                categoria="cliente"
                value={valor || null}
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
          }
        : {
            campo: 'clienteId',
            rotulo: 'Cliente',
            tipo: 'texto',
            oculto: true,
            rotuloOculto: `Filtrando pelo cliente ${referencias?.cliente?.nome ?? ''}`.trim(),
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
      ...treino,
    ];

    const colunas: ColunaRelatorio<LinhaProdutoCliente>[] = [
      { campo: 'cliente', rotulo: 'Cliente', formato: (l) => `${l.clienteCodigo} - ${l.clienteNome}` },
      {
        campo: 'loja',
        rotulo: 'Loja',
        formato: (l) => <RotuloLoja codigo={l.lojaCodigo} nome={l.lojaNome} treino={l.lojaTreino} />,
      },
      { campo: 'data', rotulo: 'Data/Hora', formato: (l) => formatarDataHora(l.finalizadaEm, l.lojaFuso) },
      {
        campo: 'produto',
        rotulo: 'Produto',
        formato: (l) => (
          <>
            {`${l.produtoCodigo} - ${l.produtoNome}`}
            {l.kitDescricao ? (
              <Text span size="xs" c="dimmed">
                {` (combo ${l.kitDescricao})`}
              </Text>
            ) : null}
          </>
        ),
      },
      {
        campo: 'quantidade',
        rotulo: 'Quantidade',
        alinhamento: 'right',
        formato: (l) => `${qtd(l.quantidade)} ${l.unidade}`,
      },
      { campo: 'valor', rotulo: 'Valor', alinhamento: 'right', formato: (l) => reais(l.valor) },
      {
        campo: 'venda',
        rotulo: 'Venda',
        formato: (l) =>
          l.vendaId && l.numeroExibicao ? <LinkVenda id={l.vendaId} numero={l.numeroExibicao} /> : '—',
      },
      // F3-B50A: a linha da devolução (negativa) mostra o número da troca (o contrato o garante na devolução).
      {
        campo: 'tipo',
        rotulo: 'Tipo',
        formato: (l) => {
          if (l.tipo !== 'devolucao') return 'Venda';
          return l.trocaCodigo === null ? 'Devolução' : `Devolução (troca ${l.trocaCodigo})`;
        },
      },
    ];

    return {
      nome: RELATORIO_PRODUTOS_CLIENTES,
      titulo: 'Produtos x Clientes',
      filtros,
      colunas,
      chaveLinha: (l) => l.itemId,
      paginacao: 'pagina',
      exportar: exportarPelaApi(RELATORIO_PRODUTOS_CLIENTES),
      nota: NOTA_PRODUTOS_CLIENTES,
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaProdutosClientes>(`/relatorios/produtos-clientes${query(p)}`, {
          sinal,
        });
        setReferencias(r.referencias);
        return {
          total: r.total,
          resumo: cards(r.resumo),
          // A linha de totais é do relatório inteiro, sem a quantidade (unidades misturadas).
          totais: {
            cliente: `Total (${formatarInteiro(r.total)} ${r.total === 1 ? 'item' : 'itens'})`,
            valor: reais(r.resumo.valor),
          },
          linhas: r.itens,
        };
      },
    };
  }, [comuns, verPessoas, verProdutos, referencias]);

  return <Relatorio config={config} />;
}
