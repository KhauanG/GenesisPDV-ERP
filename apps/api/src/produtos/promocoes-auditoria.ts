/**
 * Auditoria legível das promoções (F3-B34; ERP 8.8, 17.2; README › decisão 254): `antes` e `depois` com os nomes no
 * lugar dos ids (o tipo, a regra numa frase, as lojas, os itens) e o texto do que mudou em `descricao`. Puro.
 *
 * As lojas vão em `antes`/`depois` como `{lojaId, nome}`, que a leitura filtra pelas lojas de quem consulta
 * (`redigirParaVisao`); na `descricao`, que todos com `auditoria.ver` leem, só "Lojas alteradas", sem nomes, como na
 * auditoria do produto (`ESCOPO_GRAVADO`).
 */
import {
  DIAS_SEMANA,
  ROTULOS_PAPEL_PROMOCAO,
  ROTULOS_TIPO_PROMOCAO,
  type TipoPromocao,
} from '@genesis/shared';
import { formatarValor } from '../auditoria/diferenca-produto.js';

export interface FotoPromocao {
  nome: string;
  tipo: string;
  /** `resumoPromocao`: "Leve 3, pague 2". */
  regra: string;
  parametros: unknown;
  inicio: string | null;
  fim: string | null;
  diasSemana: string;
  horario: string | null;
  /** `null` = todas as lojas. */
  lojas: Array<{ lojaId: string; nome: string }> | null;
  prioridade: number;
  acumulativa: boolean;
  ativo: boolean;
  /** "Produto 12 - CERV LATA", "Categoria BEBIDAS > CERVEJA". */
  itens: string[];
}

export interface DadosFoto {
  nome: string;
  tipo: TipoPromocao;
  resumo: string;
  parametros: unknown;
  inicio: string | null;
  fim: string | null;
  diasSemana: readonly number[] | null;
  horaInicio: string | null;
  horaFim: string | null;
  prioridade: number;
  acumulativa: boolean;
  ativo: boolean;
  itens: ReadonlyArray<{
    produtoId: string | null;
    nome: string;
    papel: keyof typeof ROTULOS_PAPEL_PROMOCAO;
    quantidade: string;
  }>;
}

const nomeItem = (i: DadosFoto['itens'][number]) =>
  `${i.produtoId ? 'Produto' : 'Categoria'} ${i.nome}` +
  // O papel e a quantidade só dizem alguma coisa no combo; no resto é sempre gatilho com 1.
  (i.papel === 'gatilho' && Number(i.quantidade) === 1
    ? ''
    : ` (${ROTULOS_PAPEL_PROMOCAO[i.papel]}, ${formatarValor(i.quantidade, 'quantidade', {})})`);

export function fotoPromocao(d: DadosFoto, lojas: FotoPromocao['lojas']): FotoPromocao {
  return {
    nome: d.nome,
    tipo: ROTULOS_TIPO_PROMOCAO[d.tipo] ?? d.tipo,
    regra: d.resumo,
    parametros: d.parametros,
    inicio: d.inicio,
    fim: d.fim,
    diasSemana: d.diasSemana?.map((x) => DIAS_SEMANA[x]).join(', ') ?? 'Todos os dias',
    horario: d.horaInicio && d.horaFim ? `${d.horaInicio}–${d.horaFim}` : null,
    lojas,
    prioridade: d.prioridade,
    acumulativa: d.acumulativa,
    ativo: d.ativo,
    itens: d.itens.map(nomeItem),
  };
}

const CAMPOS = [
  ['nome', 'Nome', 'texto'],
  ['tipo', 'Tipo', 'texto'],
  ['regra', 'Regra', 'texto'],
  ['inicio', 'Início', 'dataHora'],
  ['fim', 'Fim', 'dataHora'],
  ['diasSemana', 'Dias da semana', 'texto'],
  ['horario', 'Horário', 'texto'],
  ['prioridade', 'Prioridade', 'inteiro'],
  ['acumulativa', 'Acumulativa', 'booleano'],
  ['ativo', 'Ativa', 'booleano'],
] as const;

/** Itens citados no texto antes do "e mais N". */
const ITENS_NO_TEXTO = 10;
const listar = (rotulo: string, itens: string[]) => {
  if (!itens.length) return [];
  const resto = itens.length - ITENS_NO_TEXTO;
  return [`${rotulo}: ${itens.slice(0, ITENS_NO_TEXTO).join(', ')}${resto > 0 ? ` e mais ${resto}` : ''}`];
};

/** O que mudou, numa linha: "Regra: 10% → 15%; Itens incluídos: Produto 12 - CERV; Lojas alteradas". */
export function textoDiferencaPromocao(antes: FotoPromocao, depois: FotoPromocao): string {
  const partes: string[] = [];
  for (const [campo, rotulo, formato] of CAMPOS)
    if (antes[campo] !== depois[campo])
      partes.push(
        `${rotulo}: ${formatarValor(antes[campo], formato, {})} → ${formatarValor(depois[campo], formato, {})}`,
      );
  partes.push(
    ...listar(
      'Itens incluídos',
      depois.itens.filter((i) => !antes.itens.includes(i)),
    ),
  );
  partes.push(
    ...listar(
      'Itens retirados',
      antes.itens.filter((i) => !depois.itens.includes(i)),
    ),
  );
  const chave = (l: FotoPromocao['lojas']) =>
    l === null
      ? 'todas'
      : l
          .map((x) => x.lojaId)
          .sort()
          .join();
  if (chave(antes.lojas) !== chave(depois.lojas)) partes.push('Lojas alteradas');
  return partes.join('; ') || 'Nenhum campo alterado';
}
