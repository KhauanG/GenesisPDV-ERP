import { TextInput } from '@mantine/core';
import { useForm } from '@mantine/form';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useParams } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../teste/utilidades';
import { useCadastro } from './cadastro';
import { FormularioEntidade } from './FormularioEntidade';

afterEach(() => vi.unstubAllGlobals());

const ID = '01928f3a-0000-7000-8000-0000000000c1';
interface Registro {
  id: string;
  versao: number;
  nome: string;
  produtos: number;
  atualizadoPorNome: string | null;
}

/** Um cadastro mínimo com o `useCadastro` (o de todas as telas), com duas abas no endereço. */
function Tela() {
  const { id } = useParams();
  const form = useForm({ mode: 'controlled', initialValues: { nome: '' } });
  const c = useCadastro<Registro, { nome: string }>({
    api: '/coisas',
    rota: '/coisas',
    recurso: 'coisas',
    id,
    form,
    paraValores: (d) => ({ nome: d.nome }),
    paraCorpo: (v) => v,
  });
  return (
    <FormularioEntidade
      titulo="Coisa"
      carregando={c.registro.isPending}
      salvando={c.salvando}
      sujo={form.isDirty()}
      rotaVoltar="/coisas"
      aoSalvar={c.salvar}
      erro={c.erro}
      aoRecarregar={c.recarregar}
      abas={[
        {
          valor: 'dados',
          rotulo: 'Dados',
          conteudo: <TextInput label="Nome" {...form.getInputProps('nome')} />,
        },
      ]}
    />
  );
}

async function abrir(mudar: Partial<Registro>) {
  let atual: Registro = { id: ID, versao: 3, nome: 'ORIGINAL', produtos: 1, atualizadoPorNome: null };
  const { chamadas } = simularApi(...rotasSessao({ permissoes: [] }), ({ url, metodo, corpo }) => {
    if (url.pathname !== `/api/coisas/${ID}`) return undefined;
    if (metodo === 'PUT') {
      atual = { ...atual, ...(corpo as object), versao: atual.versao + 1 };
      return { corpo: atual };
    }
    return { corpo: atual };
  });
  const usuario = userEvent.setup();
  const { queryClient } = renderizarComSessao(<Tela />, `/coisas/${ID}`, 'coisas/:id');
  const nome = await screen.findByLabelText('Nome');
  await waitFor(() => expect(nome).toHaveValue('ORIGINAL'));
  return {
    usuario,
    nome,
    chamadas,
    /** Outra pessoa (ou outra ação) grava, e o registro é relido (a rede que volta, uma invalidação). */
    chegaOutraVersao: async () => {
      atual = { ...atual, versao: 4, ...mudar };
      await act(() => queryClient.invalidateQueries({ queryKey: ['coisas', ID] }));
      await waitFor(() => expect(queryClient.getQueryData<Registro>(['coisas', ID])!.versao).toBe(4));
    },
  };
}

describe('o registro que chega com o formulário aberto (decisão 111)', () => {
  it('sem edição, os campos assumem o registro novo', async () => {
    const t = await abrir({ nome: 'DE OUTRO' });
    await t.chegaOutraVersao();
    await waitFor(() => expect(t.nome).toHaveValue('DE OUTRO'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('com edição, e a mudança fora dos campos: a edição fica e o Salvar vai com a versão nova', async () => {
    const t = await abrir({ produtos: 9 });
    await t.usuario.clear(t.nome);
    await t.usuario.type(t.nome, 'EDITADO');
    await t.chegaOutraVersao();
    expect(t.nome).toHaveValue('EDITADO');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await t.usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(t.chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(t.chamadas.find((c) => c.metodo === 'PUT')!.corpo).toEqual({ nome: 'EDITADO', versao: 4 });
  });

  it('com edição, e os campos mudados por outro: a edição fica, avisa, e o Salvar manda a versão antiga', async () => {
    const t = await abrir({ nome: 'DE OUTRO', atualizadoPorNome: 'JOAO TESTE' });
    await t.usuario.clear(t.nome);
    await t.usuario.type(t.nome, 'EDITADO');
    await t.chegaOutraVersao();
    expect(t.nome).toHaveValue('EDITADO');
    expect(await screen.findByRole('alert')).toHaveTextContent('JOAO TESTE alterou este registro');
    await t.usuario.click(screen.getByRole('button', { name: 'Salvar' }));
    await waitFor(() => expect(t.chamadas.some((c) => c.metodo === 'PUT')).toBe(true));
    expect(t.chamadas.find((c) => c.metodo === 'PUT')!.corpo).toMatchObject({ versao: 3 });
  });

  it('"Recarregar" descarta a edição e mostra o registro de agora', async () => {
    const t = await abrir({ nome: 'DE OUTRO' });
    await t.usuario.type(t.nome, 'X');
    await t.chegaOutraVersao();
    await t.usuario.click(await screen.findByRole('button', { name: /Recarregar/ }));
    await waitFor(() => expect(t.nome).toHaveValue('DE OUTRO'));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
