import { describe, expect, it } from 'vitest';
import {
  alterarPlanoContasSchema,
  codigoDaPosicaoPlano,
  compararCodigosPlano,
  conferirCodigoPlano,
  criarPlanoContasSchema,
  montarArvorePlanoContas,
  planoValeNaLoja,
  reordenarPlanosContasSchema,
  sugerirCodigoPlano,
  type PlanoContasNo,
} from './planos-contas.js';

const ID = '01890a5d-ac96-774b-bcce-b302099a8057';
const ID2 = '01890a5d-ac96-774b-bcce-b302099a8058';

describe('código do plano de contas (F4-B4; ERP 14.8)', () => {
  it('pela posição, como o seed do MD 7.5: 2 dígitos no 2º nível, 3 dali em diante', () => {
    expect(codigoDaPosicaoPlano('2', 1)).toBe('2.01');
    expect(codigoDaPosicaoPlano('2.02', 7)).toBe('2.02.007');
    expect(codigoDaPosicaoPlano('2.02.007', 12)).toBe('2.02.007.012');
  });

  it('a sugestão pula o código já usado (a irmã que manteve o código por ter lançamento)', () => {
    expect(sugerirCodigoPlano('2.02', 7, new Set())).toBe('2.02.007');
    expect(sugerirCodigoPlano('2.02', 7, new Set(['2.02.007', '2.02.008']))).toBe('2.02.009');
    expect(sugerirCodigoPlano('2.02', 0, new Set())).toBe('2.02.001');
    // Não cabe nos 20 caracteres.
    expect(sugerirCodigoPlano('1.01.001.001.001.01', 1, new Set())).toBeNull();
  });

  it('editado à mão: o prefixo do pai, um ponto e até 4 dígitos', () => {
    expect(conferirCodigoPlano('2.02.010', '2.02')).toBeNull();
    expect(conferirCodigoPlano('2.02.0105', '2.02')).toBeNull();
    expect(conferirCodigoPlano('2.03.001', '2.02')).toMatch(/^Use 2\.02\./);
    expect(conferirCodigoPlano('2.02.001.001', '2.02')).toMatch(/^Use 2\.02\./);
    expect(conferirCodigoPlano('2.02', '2.02')).toMatch(/^Use/);
    expect(conferirCodigoPlano('2.02.0', '2.02')).toBeNull();
  });

  it('a ordem natural dos códigos, segmento a segmento', () => {
    const lista = ['2.10', '2.9', '2.02.001', '2.02', '10', '2'];
    expect([...lista].sort(compararCodigosPlano)).toEqual(['2', '2.02', '2.02.001', '2.9', '2.10', '10']);
  });
});

describe('contratos do plano de contas', () => {
  it('a conta nova: o código vazio vira nulo (a API gera), as lojas sem repetição', () => {
    const r = criarPlanoContasSchema.parse({
      paiId: ID,
      codigo: '',
      nome: ' Contador ',
      natureza: 'analitica',
      lojaIds: [ID2, ID2.toUpperCase()],
    });
    expect(r).toEqual({
      paiId: ID,
      codigo: null,
      nome: 'Contador',
      natureza: 'analitica',
      ativo: true,
      lojaIds: [ID2],
    });
  });

  it('recusa o código fora do formato, a natureza desconhecida e o nome vazio', () => {
    const r = alterarPlanoContasSchema.safeParse({ versao: 1, codigo: '2.a', nome: '', natureza: 'x' });
    expect(r.success).toBe(false);
    const campos = r.error!.issues.map((i) => i.path.join('.'));
    expect(campos).toEqual(expect.arrayContaining(['codigo', 'nome', 'natureza']));
  });

  it('reordenar recusa a conta repetida', () => {
    const r = reordenarPlanosContasSchema.safeParse({
      paiId: ID,
      itens: [
        { id: ID2, versao: 1 },
        { id: ID2.toUpperCase(), versao: 1 },
      ],
    });
    expect(r.success).toBe(false);
  });
});

const no = (
  id: string,
  codigo: string,
  paiId: string | null,
  ordem: number,
  lojaIds: string[] = [],
): PlanoContasNo => ({
  id,
  codigo,
  nome: codigo,
  tipo: 'despesa',
  natureza: paiId ? 'analitica' : 'sintetica',
  paiId,
  nivel: codigo.split('.').length,
  ordem,
  ativo: true,
  chaveSistema: null,
  lojaIds,
  comLancamento: false,
  emUso: false,
  versao: 1,
});

describe('árvore do plano de contas', () => {
  it('as irmãs pela ordem e, na mesma ordem, pelo código natural', () => {
    const a = montarArvorePlanoContas([
      no('r', '2', null, 1),
      no('b', '2.10', 'r', 5),
      no('a', '2.9', 'r', 5),
      no('c', '2.01', 'r', 1),
    ]);
    expect(a[0]!.filhas.map((f) => f.codigo)).toEqual(['2.01', '2.9', '2.10']);
  });

  it('a conta sem loja vale em todas; a restrita, só nas dela', () => {
    expect(planoValeNaLoja(no('x', '2.01', 'r', 1), ID)).toBe(true);
    expect(planoValeNaLoja(no('x', '2.01', 'r', 1, [ID2]), ID)).toBe(false);
    expect(planoValeNaLoja(no('x', '2.01', 'r', 1, [ID2]), ID2)).toBe(true);
  });
});
