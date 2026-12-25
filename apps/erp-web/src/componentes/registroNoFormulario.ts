import type { UseFormReturnType } from '@mantine/form';
import { useEffect, useMemo, useState } from 'react';
import { ErroRequisicao } from '../api/http';

/** O que o registro precisa ter para o aviso de "alterado por outro usuário". */
interface RegistroVersionado {
  id: string;
  versao: number;
  atualizadoEm?: string | null;
  atualizadoPorNome?: string | null;
}

/** Os valores como texto comparável, sem as chaves de linha geradas na tela (`chave`, novas a cada conversão). */
const assinatura = (v: unknown) => JSON.stringify(v, (k, x: unknown) => (k === 'chave' ? undefined : x));

export const ehConflitoVersao = (e: unknown): e is ErroRequisicao =>
  e instanceof ErroRequisicao && e.codigo === 'CONFLITO_VERSAO';

/**
 * O registro da API num formulário aberto (README do ERP › decisão 111). O registro chega de novo sem ninguém pedir (a
 * rede que volta, outra tela que o invalida, uma ação que sobe a versão, como gravar o PIN); os campos só são refeitos
 * quando não há o que perder:
 *
 * - formulário sem alteração: assume o registro novo;
 * - com alteração, e o que mudou não está nos campos: continua a edição, já com a versão nova;
 * - com alteração, e os campos do registro mudaram: a edição e a versão **antiga** ficam, e sai o `conflito` (o mesmo
 *   aviso do 409, com "Recarregar"). Salvar assim manda a versão antiga, e a API recusa: nada é gravado por cima.
 */
export function useRegistroNoFormulario<D extends { id: string; versao: number }, V>({
  dados,
  form,
  paraValores,
}: {
  dados: D | undefined;
  form: UseFormReturnType<V & Record<string, unknown>> | UseFormReturnType<V>;
  paraValores: (d: D) => V;
}) {
  const f = form as unknown as UseFormReturnType<Record<string, unknown>>;
  /** O registro de que os campos partiram. */
  const [base, setBase] = useState<D | null>(null);
  const sujo = f.isDirty();

  /** Refaz os campos com o registro (o carregado, o devolvido pela gravação), descartando a edição. */
  function aplicar(d: D) {
    const v = paraValores(d) as Record<string, unknown>;
    f.setValues(v);
    f.resetDirty(v);
    setBase(d);
  }

  useEffect(() => {
    if (!dados || dados === base) return;
    const outro = !base || base.id !== dados.id;
    // O registro mais antigo que a base é o cache de antes da gravação, que já vai ser trocado.
    // Preencher o formulário é a sincronização: não há como derivar os campos editáveis na renderização.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (outro || (!f.isDirty() && dados.versao >= base.versao)) aplicar(dados);
    // `form`, `base` e `paraValores` mudam a cada render; o que recarrega é a chegada do registro ou a edição desfeita.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dados, sujo]);

  const mudouForaDaTela = !!dados && !!base && base.id === dados.id && dados.versao > base.versao;
  const camposMudaram = useMemo(
    () => mudouForaDaTela && assinatura(paraValores(dados)) !== assinatura(paraValores(base)),
    // `paraValores` é refeita a cada render e não depende de nada além do registro.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dados, base, mudouForaDaTela],
  );
  const conflito = useMemo(() => {
    if (!camposMudaram || !sujo || !dados) return null;
    const d: RegistroVersionado = dados;
    return new ErroRequisicao(409, {
      codigo: 'CONFLITO_VERSAO',
      mensagem: 'O registro foi alterado depois que você o abriu.',
      detalhes: {
        ...(d.atualizadoPorNome ? { alteradoPorNome: d.atualizadoPorNome } : {}),
        ...(d.atualizadoEm ? { alteradoEm: d.atualizadoEm } : {}),
      },
    });
  }, [camposMudaram, sujo, dados]);

  return {
    aplicar,
    conflito,
    /** A versão que a gravação manda: a do registro de que os campos partiram (ou a nova, com os campos iguais). */
    versao: mudouForaDaTela && !camposMudaram ? dados.versao : (base?.versao ?? dados?.versao),
    /** O erro da tela: o conflito vale mais que um erro antigo de gravação. */
    erroCom: (erro: unknown): unknown => (ehConflitoVersao(erro) ? erro : (conflito ?? erro)),
  };
}
