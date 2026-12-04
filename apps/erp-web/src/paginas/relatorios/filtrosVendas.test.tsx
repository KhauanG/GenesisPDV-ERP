import { screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { usePode } from '../../auth/permissoes';
import { Relatorio, type ColunaRelatorio, type ConfigRelatorio } from '../../componentes/relatorio/Relatorio';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import {
  colunasLucro,
  filtroCaixa,
  filtroLojas,
  filtroOperador,
  filtroPeriodo,
  filtroVendedor,
  LinkVenda,
  periodoPadrao,
  useFiltrosVendas,
} from './filtrosVendas';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-15',
}));

const LOJAS = [
  { id: '0190a000-0000-7000-8000-000000000001', codigo: 1, nome: 'Loja Centro', ativa: true, treino: false },
  { id: '0190a000-0000-7000-8000-000000000002', codigo: 2, nome: 'Loja Bairro', ativa: true, treino: false },
];
const TREINO = {
  id: '0190a000-0000-7000-8000-000000000009',
  codigo: 9,
  nome: 'Loja Treino',
  ativa: true,
  treino: true,
};
const [CENTRO, BAIRRO] = LOJAS.map((l) => l.id) as [string, string];

interface Linha {
  id: string;
  numero: string;
  lucro: string | null;
}

function TelaTeste({ opcoes }: { opcoes?: Parameters<typeof useFiltrosVendas>[0] }) {
  const pode = usePode();
  const filtros = useFiltrosVendas(opcoes);
  const colunas: ColunaRelatorio<Linha>[] = [
    { campo: 'numero', rotulo: 'Venda', formato: (l) => <LinkVenda id={l.id} numero={l.numero} /> },
    ...colunasLucro<Linha>(pode, [{ campo: 'lucro', rotulo: 'Lucro', alinhamento: 'right' }]),
  ];
  const config: ConfigRelatorio<Linha> = {
    nome: 'vendas-teste',
    titulo: 'Vendas de teste',
    filtros,
    colunas,
    chaveLinha: (l) => l.id,
    buscar: async () => ({ linhas: [{ id: 'v-1', numero: 'L01-C01-000001', lucro: '4.00' }] }),
  };
  return <Relatorio config={config} />;
}

function montar(
  url: string,
  permissoes: string[] = [],
  lojas = LOJAS,
  opcoes?: Parameters<typeof useFiltrosVendas>[0],
) {
  simularApi(...rotasSessao({ permissoes, lojas }), ({ url: u }) =>
    u.pathname === '/api/usuarios'
      ? {
          corpo: {
            itens: [{ id: 'u-1', codigo: 1, nome: 'OPERADOR UM' }],
            total: 1,
            pagina: 1,
            tamanho: 'todos',
          },
        }
      : undefined,
  );
  return renderizarComSessao(<TelaTeste opcoes={opcoes} />, url);
}

describe('filtros comuns dos relatórios de venda (REL-B1)', () => {
  it('o período padrão é o mês corrente até hoje (dia operacional)', () => {
    expect(periodoPadrao('2026-11-15')).toEqual({ dataInicial: '2026-11-01', dataFinal: '2026-11-15' });
    expect(periodoPadrao('2027-01-01')).toEqual({ dataInicial: '2027-01-01', dataFinal: '2027-01-01' });
    expect(filtroPeriodo('2026-02-28').map((f) => [f.campo, f.padrao])).toEqual([
      ['dataInicial', '2026-02-01'],
      ['dataFinal', '2026-02-28'],
    ]);
  });

  it('lojas em multisseleção, com a loja de contexto como padrão quando há uma', () => {
    const opcoes = [{ value: CENTRO, label: '1 - Loja Centro' }];
    expect(filtroLojas(opcoes)).toMatchObject({ campo: 'lojaIds', tipo: 'multisselecao', opcoes });
    expect(filtroLojas(opcoes).padrao).toBeUndefined();
    expect(filtroLojas(opcoes, CENTRO).padrao).toBe(CENTRO);
  });

  it('o caixa só com exatamente uma loja', () => {
    const caixa = filtroCaixa();
    expect(caixa.desabilitado?.({ lojaIds: '' })).toBe(true);
    expect(caixa.desabilitado?.({ lojaIds: CENTRO })).toBe(false);
    expect(caixa.desabilitado?.({ lojaIds: `${CENTRO},${BAIRRO}` })).toBe(true);
  });

  it('operador e vendedor só com a lista (usuarios.ver)', () => {
    expect(filtroOperador(null)).toBeNull();
    expect(filtroVendedor(null)).toBeNull();
    expect(filtroVendedor([{ value: 'u', label: 'U' }])).toMatchObject({
      campo: 'vendedorId',
      tipo: 'selecao',
    });
  });

  it('na tela: o período padrão, o Caixa desabilitado sem uma loja e habilitado com uma', async () => {
    montar('/relatorios/vendas-teste');
    expect(await screen.findByLabelText('Data inicial (dia operacional)')).toHaveValue('2026-11-01');
    expect(screen.getByLabelText('Data final (dia operacional)')).toHaveValue('2026-11-15');
    expect(screen.getByLabelText('Caixa')).toBeDisabled();
    expect(screen.queryByLabelText('Operador PDV')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Loja de treino')).not.toBeInTheDocument();
  });

  it('o Caixa da URL vale com uma loja e some com duas', async () => {
    const { unmount } = montar(`/relatorios/vendas-teste?lojaIds=${CENTRO}&numeroCaixa=2`);
    const caixa = await screen.findByLabelText('Caixa');
    expect(caixa).toBeEnabled();
    expect(caixa).toHaveValue('2');
    unmount();
    montar(`/relatorios/vendas-teste?lojaIds=${CENTRO},${BAIRRO}&numeroCaixa=2`);
    const desabilitado = await screen.findByLabelText('Caixa');
    expect(desabilitado).toBeDisabled();
    expect(desabilitado).toHaveValue('');
  });

  it('operador e vendedor com usuarios.ver (quando o relatório os usa); a loja de treino quando há uma', async () => {
    montar('/relatorios/vendas-teste', ['usuarios.ver'], [...LOJAS, TREINO], {
      operador: true,
      vendedor: true,
    });
    // O Select do Mantine liga o rótulo ao campo e à lista: basta haver o campo.
    expect((await screen.findAllByLabelText('Operador PDV')).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Vendedor').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Loja de treino').length).toBeGreaterThan(0);
  });

  it('o relatório sem caixa nem operador não mostra os campos', async () => {
    montar('/relatorios/vendas-teste', ['usuarios.ver'], LOJAS, { caixa: false });
    expect(await screen.findByLabelText('Data inicial (dia operacional)')).toBeInTheDocument();
    expect(screen.queryByLabelText('Caixa')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Operador PDV')).not.toBeInTheDocument();
  });

  it('colunas de lucro só com vendas.ver_lucro; o link da venda só com vendas.ver', async () => {
    const { unmount } = montar('/relatorios/vendas-teste?gerado=1', ['vendas.ver', 'vendas.ver_lucro']);
    expect(await screen.findByRole('link', { name: 'L01-C01-000001' })).toHaveAttribute(
      'href',
      '/vendas/v-1',
    );
    expect(screen.getByRole('columnheader', { name: 'Lucro' })).toBeInTheDocument();
    unmount();
    montar('/relatorios/vendas-teste?gerado=1', []);
    await waitFor(() => expect(screen.getByText('L01-C01-000001')).toBeInTheDocument());
    expect(screen.queryByRole('link', { name: 'L01-C01-000001' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Lucro' })).not.toBeInTheDocument();
  });
});
