import type { TemplateDocumentoDetalhe, TemplateDocumentoResumo } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { documentoImpressao } from '../../util/impressao-template';
import { TemplatesDocumentos } from './TemplatesDocumentos';

const ID_RECIBO = '01928f3a-0000-7000-8000-0000000000a1';
const ID_ORC = '01928f3a-0000-7000-8000-0000000000a2';

const resumo = (t: Partial<TemplateDocumentoResumo>): TemplateDocumentoResumo => ({
  id: ID_RECIBO,
  tipo: 'recibo_venda',
  nome: 'Recibo de venda',
  descricao: null,
  formato: 'texto',
  lojaId: null,
  lojaNome: null,
  padrao: true,
  ativo: true,
  versao: 3,
  ...t,
});
const detalhe = (t: Partial<TemplateDocumentoDetalhe>): TemplateDocumentoDetalhe => ({
  ...resumo(t),
  assunto: null,
  conteudo: '{{configuracao.vendas.titulo_recibo}}\nTotal: {{venda.total}}',
  criadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoEm: '2026-12-01T12:00:00.000Z',
  atualizadoPorNome: null,
  ...t,
});

const ESCREVE = ['configuracoes.ver', 'configuracoes.editar'];

describe('<TemplatesDocumentos>', () => {
  it('texto: edita o recibo em texto simples, insere a variável e grava com o formato do tipo e a versão', async () => {
    const u = userEvent.setup();
    const { chamadas } = simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo, corpo }) => {
      if (url.pathname === '/api/templates-documentos' && metodo === 'GET') return { corpo: [resumo({})] };
      if (url.pathname === `/api/templates-documentos/${ID_RECIBO}` && metodo === 'GET')
        return { corpo: detalhe({}) };
      if (url.pathname === `/api/templates-documentos/${ID_RECIBO}` && metodo === 'PUT') {
        return { corpo: detalhe({ ...(corpo as object), versao: 4 }) };
      }
      return undefined;
    });
    renderizarComSessao(
      <TemplatesDocumentos tipos={['impressao_venda', 'recibo_venda']} titulo="Templates da venda" />,
    );
    expect(await screen.findByText('Recibo de venda')).toBeInTheDocument();
    expect(
      chamadas.find((c) => c.url.pathname === '/api/templates-documentos')!.url.searchParams.get('tipos'),
    ).toBe('impressao_venda,recibo_venda');
    await u.click(screen.getByRole('button', { name: 'Editar' }));
    const area = await screen.findByRole('textbox', { name: 'Conteúdo do template' });
    // Tipo e loja não mudam depois de gravados (D251).
    expect(screen.getByRole('combobox', { name: 'Tipo' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Loja' })).toBeDisabled();
    // Recibo é texto da impressora térmica: sem "Assunto".
    expect(screen.queryByLabelText('Assunto do e-mail')).not.toBeInTheDocument();
    await u.clear(area);
    await u.type(area, 'Obrigado ');
    await u.click(screen.getByRole('button', { name: 'Inserir {{cliente.nome}}' }));
    await u.click(screen.getByRole('button', { name: 'Gravar template' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({
      tipo: 'recibo_venda',
      nome: 'Recibo de venda',
      descricao: '',
      assunto: null,
      formato: 'texto',
      conteudo: 'Obrigado {{cliente.nome}}',
      lojaId: null,
      padrao: true,
      ativo: true,
      versao: 3,
    });
  });

  it('mostra o erro da API no campo (variável desconhecida) e a pré-visualização num quadro isolado', async () => {
    const u = userEvent.setup();
    simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) => {
      if (url.pathname === '/api/templates-documentos' && metodo === 'GET') return { corpo: [] };
      if (url.pathname === '/api/templates-documentos' && metodo === 'POST') {
        return {
          status: 422,
          corpo: {
            codigo: 'VALIDACAO',
            mensagem: 'Revise os campos destacados',
            campos: { conteudo: ['Variável desconhecida: {{cliente.apelido}}'] },
          },
        };
      }
      if (url.pathname === '/api/templates-documentos/pre-visualizar') {
        return {
          corpo: {
            formato: 'html',
            conteudo: '<p>Orçamento 1234</p>',
            assunto: 'Orçamento 1234',
            desconhecidas: [],
            termico: '          Orçamento 1234\n<b>Maria</b>\n||||| ORC01234 |||||',
          },
        };
      }
      return undefined;
    });
    renderizarComSessao(
      <TemplatesDocumentos
        tipos={['orcamento_logado', 'orcamento_nao_logado']}
        titulo="Templates de orçamento"
      />,
    );
    await u.click(await screen.findByRole('button', { name: 'Novo template' }));
    const form = screen.getByTestId('formulario-template');
    // Sem e-mail nem link por ora (D116): o orçamento não mostra o "Assunto", que não teria efeito.
    expect(within(form).queryByLabelText('Assunto do e-mail')).not.toBeInTheDocument();
    await u.type(within(form).getByRole('textbox', { name: 'Nome' }), 'Orçamento simples');
    await u.click(within(form).getByRole('button', { name: 'Gravar template' }));
    expect(await screen.findByText('Variável desconhecida: {{cliente.apelido}}')).toBeInTheDocument();
    await u.click(within(form).getByRole('button', { name: 'Pré-visualizar' }));
    const quadro = await screen.findByTitle('Pré-visualização do template');
    expect(quadro).toHaveAttribute('sandbox', '');
    expect(quadro.getAttribute('srcdoc')).toContain('<p>Orçamento 1234</p>');
    expect(quadro.getAttribute('srcdoc')).toContain("default-src 'none'");
    // F3-B76: o mesmo orçamento como o caixa o imprime na térmica, em texto puro (a marca não vira HTML).
    const termica = screen.getByTestId('previa-termica');
    expect(termica.textContent).toBe('          Orçamento 1234\n<b>Maria</b>\n||||| ORC01234 |||||');
    expect(termica.querySelector('b')).toBeNull();
  });

  it('somente leitura: sem Novo, sem Gravar e sem Excluir; o editor HTML abre desabilitado', async () => {
    const u = userEvent.setup();
    simularApi(...rotasSessao({ permissoes: ['configuracoes.ver'] }), ({ url, metodo }) => {
      if (url.pathname === '/api/templates-documentos' && metodo === 'GET') {
        return {
          corpo: [resumo({ id: ID_ORC, tipo: 'orcamento_logado', nome: 'Orçamento', formato: 'html' })],
        };
      }
      if (url.pathname === `/api/templates-documentos/${ID_ORC}`) {
        return {
          corpo: detalhe({
            id: ID_ORC,
            tipo: 'orcamento_logado',
            nome: 'Orçamento',
            formato: 'html',
            assunto: 'Orçamento {{orcamento.codigo}}',
            conteudo: '<p>Orçamento {{orcamento.codigo}}</p>',
          }),
        };
      }
      return undefined;
    });
    renderizarComSessao(
      <TemplatesDocumentos
        tipos={['orcamento_logado', 'orcamento_nao_logado']}
        titulo="Templates"
        somenteLeitura
      />,
    );
    expect(screen.queryByRole('button', { name: 'Novo template' })).not.toBeInTheDocument();
    await u.click(await screen.findByRole('button', { name: 'Ver' }));
    expect(await screen.findByTestId('formulario-template')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gravar template' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Excluir template' })).not.toBeInTheDocument();
    const editor = await screen.findByLabelText('Conteúdo do template');
    await waitFor(() => expect(editor).toHaveAttribute('contenteditable', 'false'));
    expect(editor.textContent).toContain('Orçamento {{orcamento.codigo}}');
  });
});

describe('<TemplatesDocumentos> assunto e troca de tipo', () => {
  it('o orçamento sem o campo Assunto (D116) grava o assunto já guardado como está', async () => {
    const u = userEvent.setup();
    const orcamento = {
      id: ID_ORC,
      tipo: 'orcamento_logado' as const,
      nome: 'Orçamento',
      formato: 'html' as const,
      padrao: false,
      assunto: 'Orçamento {{orcamento.codigo}}',
      conteudo: '<p>Orçamento {{orcamento.codigo}}</p>',
    };
    const { chamadas } = simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo, corpo }) => {
      if (url.pathname === '/api/templates-documentos' && metodo === 'GET')
        return { corpo: [resumo(orcamento)] };
      if (url.pathname === `/api/templates-documentos/${ID_ORC}` && metodo === 'GET')
        return { corpo: detalhe(orcamento) };
      if (url.pathname === `/api/templates-documentos/${ID_ORC}` && metodo === 'PUT')
        return { corpo: detalhe({ ...orcamento, ...(corpo as object), versao: 4 }) };
      return undefined;
    });
    renderizarComSessao(
      <TemplatesDocumentos tipos={['orcamento_logado', 'orcamento_nao_logado']} titulo="Templates" />,
    );
    await u.click(await screen.findByRole('button', { name: 'Editar' }));
    const form = await screen.findByTestId('formulario-template');
    expect(within(form).queryByLabelText('Assunto do e-mail')).not.toBeInTheDocument();
    const nome = within(form).getByRole('textbox', { name: 'Nome' });
    await u.clear(nome);
    await u.type(nome, 'Orçamento novo');
    await u.click(within(form).getByRole('button', { name: 'Gravar template' }));
    await waitFor(() => expect(chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(chamadas.find((c) => c.metodo === 'PUT')!.corpo).toMatchObject({
      nome: 'Orçamento novo',
      assunto: 'Orçamento {{orcamento.codigo}}',
    });
  });

  it('trocar o tipo entre formatos pergunta antes de apagar o conteúdo digitado', async () => {
    const u = userEvent.setup();
    simularApi(...rotasSessao({ permissoes: ESCREVE }), ({ url, metodo }) =>
      url.pathname === '/api/templates-documentos' && metodo === 'GET' ? { corpo: [] } : undefined,
    );
    renderizarComSessao(
      <TemplatesDocumentos tipos={['recibo_venda', 'impressao_venda']} titulo="Templates da venda" />,
    );
    await u.click(await screen.findByRole('button', { name: 'Novo template' }));
    const area = screen.getByRole('textbox', { name: 'Conteúdo do template' });
    await u.type(area, 'Total: ');
    const escolher = async (nome: string) => {
      const campo = screen.getByRole('combobox', { name: 'Tipo' });
      await u.click(campo);
      const lista = await waitFor(() => document.getElementById(campo.getAttribute('aria-controls')!)!);
      await u.click(within(lista).getByRole('option', { name: nome, hidden: true }));
    };
    // Do texto simples (recibo) para o texto formatado (impressão): o conteúdo não serve e seria apagado.
    await escolher('Impressão da venda');
    expect(await screen.findByText(/o conteúdo digitado será apagado/)).toBeInTheDocument();
    await u.click(screen.getByRole('button', { name: 'Manter o tipo' }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Tipo' })).toHaveValue('Recibo de venda (não fiscal)'),
    );
    expect(screen.getByRole('textbox', { name: 'Conteúdo do template' })).toHaveValue('Total: ');
    await escolher('Impressão da venda');
    await u.click(await screen.findByRole('button', { name: 'Trocar e apagar o conteúdo' }));
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Tipo' })).toHaveValue('Impressão da venda'),
    );
    const editor = await screen.findByLabelText('Conteúdo do template');
    expect(editor).toHaveAttribute('contenteditable', 'true');
    expect(editor.textContent).toBe('');
    // Vazio, a volta não pergunta.
    await escolher('Recibo de venda (não fiscal)');
    expect(await screen.findByRole('textbox', { name: 'Conteúdo do template' })).toHaveValue('');
    // (O aviso da troca anterior ainda pode estar fechando: o que não pode aparecer é o desta troca.)
    expect(screen.queryByText(/^"Recibo de venda \(não fiscal\)" usa/)).not.toBeInTheDocument();
  }, 30_000);
});

describe('documentoImpressao', () => {
  it('leva a CSP sem script; o texto vai escapado num <pre>', () => {
    const doc = documentoImpressao('Recibo <1>', 'texto', 'Total: R$ 10,00 <b>');
    expect(doc).toContain('Content-Security-Policy');
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('<pre>Total: R$ 10,00 &lt;b&gt;</pre>');
    expect(doc).toContain('<title>Recibo &lt;1&gt;</title>');
    expect(documentoImpressao('Venda', 'html', '<p>ok</p>')).toContain('<body><p>ok</p></body>');
  });
});
