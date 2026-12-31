import type { ReactNode } from 'react';
import { Outlet, type RouteObject } from 'react-router';
import { codigoEmpresaValido } from './api/caminho';
import { ExigeIdValido, ExigePermissao, RotaProtegida } from './auth/RotaProtegida';
import { ProvedorSessao } from './auth/sessao';
import { Layout } from './layout/Layout';
import { ITENS_MENU, podeAbrirExportacao, podeImportarContas } from './menu';
import { Dashboard } from './paginas/Dashboard';
import { EmConstrucao } from './paginas/EmConstrucao';
import { NaoEncontrado, SemPermissao } from './paginas/Erros';
import { Login } from './paginas/Login';
import { MinhaConta } from './paginas/MinhaConta';
import { Sair } from './paginas/Sair';
import { TrocarSenha } from './paginas/TrocarSenha';
import { Auditoria, ROTA_AUDITORIA } from './paginas/auditoria/Auditoria';
import { Categorias } from './paginas/categorias/Categorias';
import {
  FormularioContaCorrente,
  ListaContasCorrentes,
  ROTA_CONTAS_CORRENTES,
} from './paginas/financeiro/ContasCorrentes';
import { AbrirConta, ROTA_ABRIR_CONTA } from './paginas/financeiro/AbrirConta';
import { ROTA_CONTAS } from './paginas/financeiro/contas-comum';
import { FormularioContaPagar, FormularioContaReceber } from './paginas/financeiro/FormularioConta';
import { ListaContasPagar, ListaContasReceber } from './paginas/financeiro/ListaContas';
import { PlanoContas, ROTA_PLANO_CONTAS } from './paginas/financeiro/PlanoContas';
import { Configuracoes } from './paginas/configuracoes/Configuracoes';
import { Empresa } from './paginas/empresa/Empresa';
import { FormularioAcerto, ListaAcertos } from './paginas/estoques/Acertos';
import { FormularioEstoque, ListaEstoques } from './paginas/estoques/Estoques';
import { FolhaContagemImpressao, ROTA_FOLHA_CONTAGEM } from './paginas/estoques/FolhaContagem';
import { FormularioNotaEntrada, ListaNotasEntrada } from './paginas/estoques/NotasEntrada';
import { FormularioRecebimento, ListaRecebimentos } from './paginas/estoques/Recebimentos';
import { EspelhoRecebimento } from './paginas/estoques/RecebimentosEspelho';
import { ListaSaldos } from './paginas/estoques/Saldos';
import { FormularioTransferencia, ListaTransferencias } from './paginas/estoques/Transferencias';
import { RomaneioTransferenciaImpressao } from './paginas/estoques/TransferenciasRomaneio';
import { FormularioTipoEstoque, TiposEstoque } from './paginas/estoques/TiposEstoque';
import { DetalheTerminal } from './paginas/terminais/DetalheTerminal';
import { ListagemTerminais } from './paginas/terminais/ListagemTerminais';
import { Prontidao } from './paginas/implantacao/Prontidao';
import { Importacao } from './paginas/importacao/Importacao';
import { FormularioFormaPagamento, ListaFormasPagamento } from './paginas/formas-pagamento/FormasPagamento';
import { FormularioLoja, ListaLojas } from './paginas/lojas/Lojas';
import { FichaMarcaImpressao } from './paginas/marcas/FichaMarca';
import { FormularioMarca, ListaMarcas } from './paginas/marcas/Marcas';
import { FormularioPerfil, ListaPerfis } from './paginas/perfis/Perfis';
import { FormularioPessoa, ListaPessoas } from './paginas/pessoas/Pessoas';
import { CadastroEmMassa, ROTA_CADASTRO_MASSA } from './paginas/produtos/CadastroEmMassa';
import { Exportacao, ROTA_EXPORTACAO } from './paginas/produtos/Exportacao';
import { FormularioProduto } from './paginas/produtos/FormularioProduto';
import { FormularioGrupoPreco, ListaGruposPreco } from './paginas/produtos/GruposPreco';
import { ListaProdutos } from './paginas/produtos/ListaProdutos';
import { FormularioPromocao, ListaPromocoes } from './paginas/produtos/Promocoes';
import { FormularioRestricaoHorario, ListaRestricoesHorario } from './paginas/produtos/RestricoesHorario';
import { CurvaAbc, ROTA_CURVA_ABC } from './paginas/relatorios/CurvaAbc';
import { EanDuplicado, ROTA_EAN_DUPLICADO } from './paginas/relatorios/EanDuplicado';
import { EstoqueAtual, ROTA_ESTOQUE_ATUAL } from './paginas/relatorios/EstoqueAtual';
import { EvolucaoVendas, ROTA_EVOLUCAO_VENDAS } from './paginas/relatorios/EvolucaoVendas';
import { FechamentoCaixa, ROTA_FECHAMENTO_CAIXA } from './paginas/relatorios/FechamentoCaixa';
import { HistoricoProdutos, ROTA_HISTORICO_PRODUTOS } from './paginas/relatorios/HistoricoProdutos';
import { MovimentacaoEstoque, ROTA_MOVIMENTACAO_ESTOQUE } from './paginas/relatorios/MovimentacaoEstoque';
import { NcmInvalidos, ROTA_NCM_INVALIDOS } from './paginas/relatorios/NcmInvalidos';
import { ProdutosClientes, ROTA_PRODUTOS_CLIENTES } from './paginas/relatorios/ProdutosClientes';
import { ProdutosGeral, ROTA_PRODUTOS_GERAL } from './paginas/relatorios/ProdutosGeral';
import { ProdutosVendidos, ROTA_PRODUTOS_VENDIDOS } from './paginas/relatorios/ProdutosVendidos';
import { ROTA_SANGRIA_REFORCO, SangriaReforco } from './paginas/relatorios/SangriaReforco';
import { ROTA_VENDAS_FORMA_PAGAMENTO, VendasFormaPagamento } from './paginas/relatorios/VendasFormaPagamento';
import { ROTA_VENDAS_GERAL, VendasGeral } from './paginas/relatorios/VendasGeral';
import { CrachaUsuarioImpressao } from './paginas/usuarios/CrachaUsuario';
import { FormularioUsuario } from './paginas/usuarios/FormularioUsuario';
import { DetalheFechamentoCaixa, ListaFechamentosCaixa } from './paginas/vendas/FechamentosCaixa';
import {
  DetalheReforco,
  DetalheSangria,
  ListaReforcos,
  ListaSangrias,
} from './paginas/vendas/MovimentosCaixa';
import { ComprovanteMovimentoImpressao } from './paginas/vendas/MovimentosCaixaComprovante';
import { ListaOrcamentos, PaginaOrcamento } from './paginas/vendas/Orcamentos';
import { DetalheTroca } from './paginas/vendas/Trocas';
import { DetalheVale, ListaVales } from './paginas/vendas/Vales';
import { NovaVenda } from './paginas/vendas/FormularioVenda';
import { DetalheVenda, ListaVendas } from './paginas/vendas/Vendas';
import { ListaUsuarios } from './paginas/usuarios/ListaUsuarios';
import { DetalheEmpresa } from './plataforma/DetalheEmpresa';
import { Empresas } from './plataforma/Empresas';
import { LayoutPlataforma } from './plataforma/Layout';
import { LoginPlataforma } from './plataforma/Login';
import { Migracoes } from './plataforma/Migracoes';
import { NovaEmpresa } from './plataforma/NovaEmpresa';
import { Planos } from './plataforma/Planos';
import { ProvedorSessaoPlataforma } from './plataforma/sessao';

/** Tela de um registro: o `:id` da rota só chega a ela quando é um id de registro (README do ERP › decisão 85). */
function comId(elemento: ReactNode, inicio: string): ReactNode {
  return <ExigeIdValido inicio={inicio}>{elemento}</ExigeIdValido>;
}

/** Listagem + "Novo" + formulário (`:id/:aba?`) de um cadastro, cada rota com a permissão própria (ERP 2.2). */
function cadastro(
  rota: string,
  recurso: string,
  lista: ReactNode,
  formulario: ReactNode,
  permissaoVer = `${recurso}.ver`,
): RouteObject[] {
  return [
    { path: rota, element: <ExigePermissao permissao={permissaoVer}>{lista}</ExigePermissao> },
    {
      path: `${rota}/novo`,
      element: <ExigePermissao permissao={`${recurso}.criar`}>{formulario}</ExigePermissao>,
    },
    {
      path: `${rota}/:id/:aba?`,
      element: <ExigePermissao permissao={permissaoVer}>{comId(formulario, rota)}</ExigePermissao>,
    },
  ];
}

/** Cadastro com permissão de ver e uma só de gravar (`<recurso>.editar` também cria; ERP 8.9, 8.10). */
function cadastroVerEditar(
  rota: string,
  ver: string,
  editar: string,
  lista: ReactNode,
  formulario: ReactNode,
): RouteObject[] {
  return [
    { path: rota, element: <ExigePermissao permissao={ver}>{lista}</ExigePermissao> },
    { path: `${rota}/novo`, element: <ExigePermissao permissao={editar}>{formulario}</ExigePermissao> },
    {
      path: `${rota}/:id`,
      element: <ExigePermissao permissao={ver}>{comId(formulario, rota)}</ExigePermissao>,
    },
  ];
}

/** Consulta só de leitura (Fase 1C, C12): listagem e detalhe com a mesma permissão de ver. */
function consulta(
  rota: string,
  permissao: string,
  lista: ReactNode,
  detalhe: ReactNode,
  sufixo = ':id',
): RouteObject[] {
  return [
    { path: rota, element: <ExigePermissao permissao={permissao}>{lista}</ExigePermissao> },
    {
      path: `${rota}/${sufixo}`,
      element: <ExigePermissao permissao={permissao}>{comId(detalhe, rota)}</ExigePermissao>,
    },
  ];
}

/** Telas do menu ainda não entregues: a rota existe (e respeita a permissão) e mostra "Em construção". */
const emConstrucao: RouteObject[] = ITENS_MENU.filter((i) => !i.pronto).flatMap((i) => {
  const element = (
    <ExigePermissao permissao={i.permissao} acesso={i.acesso}>
      <EmConstrucao item={i} />
    </ExigePermissao>
  );
  return [
    { path: i.rota, element },
    { path: `${i.rota}/*`, element },
  ];
});

export const rotas: RouteObject[] = [
  {
    path: '/plataforma',
    element: (
      <ProvedorSessaoPlataforma>
        <Outlet />
      </ProvedorSessaoPlataforma>
    ),
    children: [
      { path: 'login', element: <LoginPlataforma /> },
      {
        element: <LayoutPlataforma />,
        children: [
          { index: true, element: <Empresas /> },
          { path: 'empresas', element: <Empresas /> },
          { path: 'empresas/nova', element: <NovaEmpresa /> },
          {
            path: 'empresas/:codigo',
            element: (
              <ExigeIdValido parametro="codigo" valido={codigoEmpresaValido} inicio="/plataforma/empresas">
                <DetalheEmpresa />
              </ExigeIdValido>
            ),
          },
          { path: 'planos', element: <Planos /> },
          { path: 'migracoes', element: <Migracoes /> },
          { path: '*', element: <NaoEncontrado inicio="/plataforma/empresas" /> },
        ],
      },
    ],
  },
  {
    element: (
      <ProvedorSessao>
        <Outlet />
      </ProvedorSessao>
    ),
    children: [
      { path: '/login', element: <Login /> },
      { path: '/sair', element: <Sair /> },
      {
        element: <RotaProtegida />,
        children: [
          {
            element: <Layout />,
            children: [
              { index: true, element: <Dashboard /> },
              { path: '/minha-conta', element: <MinhaConta /> },
              { path: '/minha-conta/senha', element: <TrocarSenha /> },
              {
                path: '/cadastros/usuarios',
                element: (
                  <ExigePermissao permissao="usuarios.ver">
                    <ListaUsuarios />
                  </ExigePermissao>
                ),
              },
              {
                path: '/cadastros/usuarios/novo',
                element: (
                  <ExigePermissao permissao="usuarios.criar">
                    <FormularioUsuario />
                  </ExigePermissao>
                ),
              },
              // O crachá do supervisor (F3-B27) impresso pelo navegador: o segmento fixo `cracha`.
              {
                path: '/cadastros/usuarios/:id/cracha',
                element: (
                  <ExigePermissao permissao="usuarios.ver">
                    {comId(<CrachaUsuarioImpressao />, '/cadastros/usuarios')}
                  </ExigePermissao>
                ),
              },
              {
                path: '/cadastros/usuarios/:id/:aba?',
                element: (
                  <ExigePermissao permissao="usuarios.ver">
                    {comId(<FormularioUsuario />, '/cadastros/usuarios')}
                  </ExigePermissao>
                ),
              },
              ...cadastro('/pessoas', 'pessoas', <ListaPessoas />, <FormularioPessoa />),
              ...cadastro('/produtos', 'produtos', <ListaProdutos />, <FormularioProduto />),
              ...cadastroVerEditar(
                '/produtos/grupos-preco',
                'grupos_preco.ver',
                'grupos_preco.editar',
                <ListaGruposPreco />,
                <FormularioGrupoPreco />,
              ),
              ...cadastroVerEditar(
                '/produtos/restricoes-horario',
                'restricoes_horario.ver',
                'restricoes_horario.editar',
                <ListaRestricoesHorario />,
                <FormularioRestricaoHorario />,
              ),
              ...cadastro('/produtos/promocoes', 'promocoes', <ListaPromocoes />, <FormularioPromocao />),
              ...cadastro('/produtos/marcas', 'marcas', <ListaMarcas />, <FormularioMarca />),
              // A ficha impressa da marca (F2-B44; o segmento fixo `ficha` ganha do `:id/:aba?` do cadastro). A API
              // exige também `produtos.ver`.
              {
                path: '/produtos/marcas/:id/ficha',
                element: (
                  <ExigePermissao
                    permissao="marcas.ver"
                    acesso={(pode) => pode('marcas.ver') && pode('produtos.ver')}
                  >
                    {comId(<FichaMarcaImpressao />, '/produtos/marcas')}
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_CADASTRO_MASSA,
                element: (
                  <ExigePermissao permissao="produtos.cadastro_massa">
                    <CadastroEmMassa />
                  </ExigePermissao>
                ),
              },
              {
                // Abre para quem exporta produtos ou clientes (o `acesso` do item do menu); os botões conferem cada
                // um, e a API também.
                path: ROTA_EXPORTACAO,
                element: (
                  <ExigePermissao permissao="produtos.exportar" acesso={podeAbrirExportacao}>
                    <Exportacao />
                  </ExigePermissao>
                ),
              },
              // F4-B9: as contas a pagar e a receber (as abas Parcelas e baixas e Anexos vão na rota).
              ...cadastro(ROTA_CONTAS.pagar, 'contas_pagar', <ListaContasPagar />, <FormularioContaPagar />),
              ...cadastro(
                ROTA_CONTAS.receber,
                'contas_receber',
                <ListaContasReceber />,
                <FormularioContaReceber />,
              ),
              {
                // O link "Registro" da Auditoria (`contas_financeiras`, dos dois tipos) acha o tipo e abre a conta.
                path: `${ROTA_ABRIR_CONTA}/:id`,
                element: (
                  <ExigePermissao
                    permissao="contas_pagar.ver"
                    acesso={(pode) => pode('contas_pagar.ver') || pode('contas_receber.ver')}
                  >
                    {comId(<AbrirConta />, '/')}
                  </ExigePermissao>
                ),
              },
              // F4-B5: a aba Extrato vai na rota (`/:id/extrato`).
              ...cadastro(
                ROTA_CONTAS_CORRENTES,
                'contas_correntes',
                <ListaContasCorrentes />,
                <FormularioContaCorrente />,
              ),
              {
                // F4-B4: o `:id` (o link da Auditoria) abre o painel da conta.
                path: `${ROTA_PLANO_CONTAS}/:id?`,
                element: (
                  <ExigePermissao permissao="plano_contas.ver">
                    {comId(<PlanoContas />, ROTA_PLANO_CONTAS)}
                  </ExigePermissao>
                ),
              },
              {
                path: '/produtos/categorias',
                element: (
                  <ExigePermissao permissao="categorias.ver">
                    <Categorias />
                  </ExigePermissao>
                ),
              },
              {
                path: '/cadastros/configuracoes/:aba?',
                element: (
                  <ExigePermissao permissao="configuracoes.ver">
                    <Configuracoes />
                  </ExigePermissao>
                ),
              },
              {
                path: '/cadastros/empresa',
                element: (
                  <ExigePermissao permissao="empresa.ver">
                    <Empresa />
                  </ExigePermissao>
                ),
              },
              ...cadastro(
                '/cadastros/formas-pagamento',
                'formas_pagamento',
                <ListaFormasPagamento />,
                <FormularioFormaPagamento />,
              ),
              ...cadastro('/cadastros/lojas', 'lojas', <ListaLojas />, <FormularioLoja />),
              ...cadastro('/cadastros/perfis', 'perfis', <ListaPerfis />, <FormularioPerfil />),
              {
                path: '/cadastros/pdvs',
                element: (
                  <ExigePermissao permissao="terminais.ver">
                    <ListagemTerminais />
                  </ExigePermissao>
                ),
              },
              {
                path: '/cadastros/pdvs/:id',
                element: (
                  <ExigePermissao permissao="terminais.ver">
                    {comId(<DetalheTerminal />, '/cadastros/pdvs')}
                  </ExigePermissao>
                ),
              },
              {
                path: '/cadastros/implantacao/prontidao',
                element: (
                  <ExigePermissao permissao="configuracoes.ver">
                    <Prontidao />
                  </ExigePermissao>
                ),
              },
              ...cadastro('/estoque/locais', 'estoques', <ListaEstoques />, <FormularioEstoque />),
              ...cadastro('/estoque/acertos', 'estoque_acertos', <ListaAcertos />, <FormularioAcerto />),
              {
                path: ROTA_FOLHA_CONTAGEM,
                element: (
                  <ExigePermissao permissao="estoque_acertos.ver">
                    <FolhaContagemImpressao />
                  </ExigePermissao>
                ),
              },
              ...cadastro(
                '/estoque/recebimentos',
                'recebimentos',
                <ListaRecebimentos />,
                <FormularioRecebimento />,
              ),
              {
                // O espelho impresso (F2-B16): o segmento fixo `espelho` ganha do `:id/:aba?` do cadastro.
                path: '/estoque/recebimentos/:id/espelho',
                element: (
                  <ExigePermissao permissao="recebimentos.ver">
                    {comId(<EspelhoRecebimento />, '/estoque/recebimentos')}
                  </ExigePermissao>
                ),
              },
              // NF-e de fornecedor por XML (F2-B19): a listagem com o upload e a nota com as abas (sem "Novo").
              ...consulta(
                '/estoque/notas-entrada',
                'notas_entrada.ver',
                <ListaNotasEntrada />,
                <FormularioNotaEntrada />,
                ':id/:aba?',
              ),
              ...cadastro('/estoque/tipos', 'tipos_estoque', <TiposEstoque />, <FormularioTipoEstoque />),
              // Transferência CD ⇄ loja (F2-B27): o rascunho, as etapas e o romaneio impresso (o segmento fixo
              // `romaneio` ganha do `:id/:aba?` do cadastro).
              ...cadastro(
                '/estoque/transferencias',
                'transferencias',
                <ListaTransferencias />,
                <FormularioTransferencia />,
              ),
              {
                path: '/estoque/transferencias/:id/romaneio',
                element: (
                  <ExigePermissao permissao="transferencias.ver">
                    {comId(<RomaneioTransferenciaImpressao />, '/estoque/transferencias')}
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_ESTOQUE_ATUAL,
                element: (
                  <ExigePermissao permissao="relatorios.estoque_atual">
                    <EstoqueAtual />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_PRODUTOS_GERAL,
                element: (
                  <ExigePermissao permissao="relatorios.produtos_geral">
                    <ProdutosGeral />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_HISTORICO_PRODUTOS,
                element: (
                  <ExigePermissao permissao="relatorios.historico_produtos">
                    <HistoricoProdutos />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_NCM_INVALIDOS,
                element: (
                  <ExigePermissao permissao="relatorios.ncm_invalidos">
                    <NcmInvalidos />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_EAN_DUPLICADO,
                element: (
                  <ExigePermissao permissao="produtos.ver">
                    <EanDuplicado />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_VENDAS_GERAL,
                element: (
                  <ExigePermissao permissao="relatorios.vendas_geral">
                    <VendasGeral />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_PRODUTOS_VENDIDOS,
                element: (
                  <ExigePermissao permissao="relatorios.produtos_vendidos">
                    <ProdutosVendidos />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_FECHAMENTO_CAIXA,
                element: (
                  <ExigePermissao permissao="relatorios.fechamento_caixa">
                    <FechamentoCaixa />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_SANGRIA_REFORCO,
                element: (
                  <ExigePermissao permissao="relatorios.sangria_reforco">
                    <SangriaReforco />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_VENDAS_FORMA_PAGAMENTO,
                element: (
                  <ExigePermissao permissao="relatorios.vendas_forma_pagamento">
                    <VendasFormaPagamento />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_EVOLUCAO_VENDAS,
                element: (
                  <ExigePermissao permissao="relatorios.evolucao_vendas">
                    <EvolucaoVendas />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_PRODUTOS_CLIENTES,
                element: (
                  <ExigePermissao permissao="relatorios.produtos_clientes">
                    <ProdutosClientes />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_CURVA_ABC,
                element: (
                  <ExigePermissao permissao="relatorios.curva_abc">
                    <CurvaAbc />
                  </ExigePermissao>
                ),
              },
              // A tela de Auditoria (ERP 17.3; REL-B9): a mesma permissão da `GET /auditoria`.
              {
                path: ROTA_AUDITORIA,
                element: (
                  <ExigePermissao permissao="auditoria.ver">
                    <Auditoria />
                  </ExigePermissao>
                ),
              },
              {
                path: ROTA_MOVIMENTACAO_ESTOQUE,
                element: (
                  <ExigePermissao permissao="relatorios.movimentacao_estoque">
                    <MovimentacaoEstoque />
                  </ExigePermissao>
                ),
              },
              {
                path: '/estoque/saldos',
                element: (
                  <ExigePermissao permissao="estoque_saldos.ver">
                    <ListaSaldos />
                  </ExigePermissao>
                ),
              },
              {
                path: '/produtos/importacao',
                element: (
                  <ExigePermissao permissao="produtos.importar">
                    <Importacao />
                  </ExigePermissao>
                ),
              },
              // F4-B11: as contas em aberto do sistema anterior (o "Criar" de qualquer um dos dois tipos).
              {
                path: '/financeiro/importacao-contas',
                element: (
                  <ExigePermissao permissao="contas_receber.criar" acesso={podeImportarContas}>
                    <Importacao tipoInicial="contas" />
                  </ExigePermissao>
                ),
              },
              {
                path: '/pessoas/importacao',
                element: (
                  <ExigePermissao permissao="pessoas.importar">
                    <Importacao tipoInicial="clientes" />
                  </ExigePermissao>
                ),
              },
              // F3-B61: Orçamentos (ERP 15.1); o segmento fixo ganha do `:id` da venda no roteador.
              ...cadastro('/vendas/orcamentos', 'orcamentos', <ListaOrcamentos />, <PaginaOrcamento />),
              // F3-B50: Vales e a página da troca (o segmento fixo ganha do `:id` da venda no roteador).
              ...consulta('/vendas/vales', 'vendas.ver', <ListaVales />, <DetalheVale />),
              {
                path: '/vendas/trocas/:id',
                element: (
                  <ExigePermissao permissao="vendas.ver">{comId(<DetalheTroca />, '/vendas')}</ExigePermissao>
                ),
              },
              // F3-B58: `/vendas/nova` antes de `/vendas/:id/:aba?` (senão "nova" seria lida como id).
              {
                path: '/vendas/nova',
                element: (
                  // D244: criar a venda é só com `vendas.criar` (o `POST /vendas`); `vendas.editar` é do rascunho.
                  <ExigePermissao
                    permissao="vendas.criar"
                    acesso={(pode) => pode('vendas.ver') && pode('vendas.criar')}
                  >
                    <NovaVenda />
                  </ExigePermissao>
                ),
              },
              ...consulta('/vendas', 'vendas.ver', <ListaVendas />, <DetalheVenda />, ':id/:aba?'),
              ...consulta('/vendas/reforcos', 'movimentos_caixa.ver', <ListaReforcos />, <DetalheReforco />),
              ...consulta('/vendas/sangrias', 'movimentos_caixa.ver', <ListaSangrias />, <DetalheSangria />),
              // Comprovante de reforço e sangria (F3-B9) impresso pelo navegador: o segmento fixo `comprovante`.
              ...['/vendas/reforcos', '/vendas/sangrias'].map((rota) => ({
                path: `${rota}/:id/comprovante`,
                element: (
                  <ExigePermissao permissao="movimentos_caixa.imprimir">
                    {comId(<ComprovanteMovimentoImpressao />, rota)}
                  </ExigePermissao>
                ),
              })),
              ...consulta(
                '/financeiro/fechamentos-caixa',
                'fechamentos_caixa.ver',
                <ListaFechamentosCaixa />,
                <DetalheFechamentoCaixa />,
              ),
              ...emConstrucao,
              { path: '/sem-permissao', element: <SemPermissao /> },
              { path: '/nao-encontrado', element: <NaoEncontrado /> },
              { path: '*', element: <NaoEncontrado /> },
            ],
          },
        ],
      },
      // Fora do layout e da RotaProtegida: a própria tela confere a sessão.
      { path: '/trocar-senha', element: <TrocarSenha obrigatoria /> },
    ],
  },
];
