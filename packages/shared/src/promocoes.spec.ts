import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  alterarPromocaoSchema,
  criarPromocaoSchema,
  PARAMETROS_PROMOCAO,
  quandoPromocao,
  resumoPromocao,
  situacaoPromocao,
  TIPOS_PROMOCAO,
  TIPOS_PROMOCAO_DISPONIVEIS,
  TIPOS_PROMOCAO_MUDAM_PRECO,
  type CriarPromocaoEntrada,
} from './promocoes.js';

const PRODUTO = '0190a000-0000-7000-8000-0000000000c1';
const CATEGORIA = '0190a000-0000-7000-8000-0000000000c2';
const FORMA = '0190a000-0000-7000-8000-0000000000c3';
const LOJA = '0190a000-0000-7000-8000-0000000000f1';

const base = {
  nome: 'Leve 3 pague 2',
  tipo: 'leve_pague',
  parametros: { leve: 3, pague: 2 },
  itens: [{ produtoId: PRODUTO }],
};
const erros = (corpo: unknown) => {
  const r = criarPromocaoSchema.safeParse(corpo);
  return r.success ? [] : r.error.issues.map((i) => i.path.join('.'));
};

describe('parâmetros por tipo (PDV 11.4)', () => {
  it('dinheiro e percentual saem em texto com as casas fixas; leve e pague, inteiros', () => {
    const p = PARAMETROS_PROMOCAO;
    expect(p.leve_pague.parse({ leve: '3', pague: '2' })).toEqual({ leve: 3, pague: 2 });
    expect(p.desconto_pct_item.parse({ pct: '10' })).toEqual({ pct: '10.0000' });
    expect(p.preco_fixo.parse({ preco: '9,9' })).toEqual({ preco: '9.90' });
    expect(p.forma_pagamento.parse({ forma_pagamento_id: FORMA, pct: '5' })).toEqual({
      forma_pagamento_id: FORMA,
      pct: '5.0000',
    });
    expect(p.combo.parse({ preco: '49.90' })).toEqual({ preco: '49.90' });
    expect(p.combo.parse({ desconto: '5' })).toEqual({ desconto: '5.00' });
  });

  it('as faixas saem em ordem de quantidade, sem repetir', () => {
    const s = PARAMETROS_PROMOCAO.desconto_pct_item;
    expect(
      s.parse({
        faixas: [
          { qtd: '12', pct: '15' },
          { qtd: '6', pct: '10' },
        ],
      }),
    ).toEqual({
      faixas: [
        { qtd: '6.000', pct: '10.0000' },
        { qtd: '12.000', pct: '15.0000' },
      ],
    });
    const repetida = s.safeParse({
      faixas: [
        { qtd: '6', pct: '10' },
        { qtd: '6,000', pct: '15' },
      ],
    });
    expect(repetida.success).toBe(false);
  });

  it.each([
    ['leve_pague', { leve: 1, pague: 1 }],
    ['leve_pague', { leve: 3, pague: 3 }],
    ['leve_pague', { leve: 3, pague: 0 }],
    ['leve_pague', { leve: 2.5, pague: 1 }],
    ['leve_pague', { leve: '', pague: '' }],
    ['desconto_pct_item', {}],
    ['desconto_pct_item', { pct: '0' }],
    ['desconto_pct_item', { pct: '100' }],
    ['desconto_pct_item', { faixas: [] }],
    ['desconto_pct_item', { pct: '10', faixas: [{ qtd: '6', pct: '10' }] }],
    ['desconto_pct_item', { faixas: [{ qtd: '0', pct: '10' }] }],
    ['preco_fixo', { preco: '0' }],
    ['preco_fixo', { preco: '' }],
    ['forma_pagamento', { forma_pagamento_id: null, pct: '5' }],
    ['combo', {}],
    ['combo', { preco: '10', desconto: '5' }],
  ] as const)('%s recusa %j', (tipo, parametros) => {
    expect(PARAMETROS_PROMOCAO[tipo].safeParse(parametros).success).toBe(false);
  });
});

describe('criarPromocaoSchema (ERP 8.8)', () => {
  it('preenche o que falta: todas as lojas, todos os dias, sem prazo, ativa e gatilho com quantidade 1', () => {
    expect(criarPromocaoSchema.parse(base)).toMatchObject({
      inicio: null,
      fim: null,
      diasSemana: null,
      horaInicio: null,
      horaFim: null,
      lojas: null,
      prioridade: 0,
      acumulativa: false,
      ativo: true,
      itens: [{ produtoId: PRODUTO, categoriaId: null, quantidade: '1.000', papel: 'gatilho' }],
    });
  });

  it('os parâmetros são os do tipo: os de outro são recusados', () => {
    expect(erros({ ...base, parametros: { pct: '10' } })).toContain('parametros.leve');
    expect(erros({ ...base, tipo: 'outro' })).toEqual(['tipo']);
  });

  it('vigência e horário: fim depois do início; as duas horas ou nenhuma; atravessa a meia-noite', () => {
    const inicio = '2026-12-01T12:00:00Z';
    expect(erros({ ...base, inicio, fim: inicio })).toEqual(['fim']);
    expect(erros({ ...base, horaInicio: '17:00' })).toEqual(['horaFim']);
    expect(erros({ ...base, horaFim: '19:00' })).toEqual(['horaInicio']);
    expect(erros({ ...base, horaInicio: '17:00', horaFim: '17:00' })).toEqual(['horaFim']);
    expect(erros({ ...base, horaInicio: '22:00', horaFim: '02:00' })).toEqual([]);
  });

  it('a lista de lojas vazia é recusada, e não lida como "todas"', () => {
    expect(erros({ ...base, lojas: [] })).toEqual(['lojas']);
    expect(criarPromocaoSchema.parse({ ...base, lojas: [LOJA, LOJA] }).lojas).toEqual([LOJA]);
  });

  it('itens: ao menos um (menos na forma de pagamento), produto ou categoria, sem repetir', () => {
    expect(erros({ ...base, itens: [] })).toEqual(['itens']);
    expect(
      erros({
        ...base,
        tipo: 'forma_pagamento',
        parametros: { forma_pagamento_id: FORMA, pct: '5' },
        itens: [],
      }),
    ).toEqual([]);
    expect(erros({ ...base, itens: [{}] })).toEqual(['itens.0.produtoId']);
    expect(erros({ ...base, itens: [{ produtoId: PRODUTO, categoriaId: CATEGORIA }] })).toEqual([
      'itens.0.produtoId',
    ]);
    expect(erros({ ...base, itens: [{ produtoId: PRODUTO }, { produtoId: PRODUTO.toUpperCase() }] })).toEqual(
      ['itens.1.produtoId'],
    );
    expect(erros({ ...base, itens: [{ produtoId: PRODUTO }, { categoriaId: CATEGORIA }] })).toEqual([]);
  });

  it('o que o caixa não aplicaria é recusado: brinde, quantidade por item e o combo promocional (D78)', () => {
    expect(
      erros({ ...base, itens: [{ produtoId: PRODUTO }, { categoriaId: CATEGORIA, papel: 'brinde' }] }),
    ).toEqual(['itens.1.papel']);
    expect(erros({ ...base, itens: [{ produtoId: PRODUTO, quantidade: '2' }] })).toEqual([
      'itens.0.quantidade',
    ]);
    const combo: CriarPromocaoEntrada = {
      nome: 'Combo',
      tipo: 'combo',
      parametros: { preco: '49.90' },
      itens: [{ produtoId: PRODUTO, quantidade: '12' }],
    };
    expect(erros(combo)).toEqual(['tipo']);
    expect(TIPOS_PROMOCAO_DISPONIVEIS).toEqual(TIPOS_PROMOCAO.filter((t) => t !== 'combo'));
  });

  it('a alteração exige a versão; todos os tipos mudam o preço (a trava do ERP)', () => {
    expect(alterarPromocaoSchema.safeParse(base).success).toBe(false);
    expect(alterarPromocaoSchema.safeParse({ ...base, versao: 3 }).success).toBe(true);
    expect(TIPOS_PROMOCAO_MUDAM_PRECO).toEqual(TIPOS_PROMOCAO);
  });
});

describe('situação e textos', () => {
  it('a situação sai do ativo e da vigência, inclusive nas pontas', () => {
    const agora = new Date('2026-12-10T12:00:00Z');
    const s = (ativo: boolean, inicio: string | null, fim: string | null) =>
      situacaoPromocao({ ativo, inicio, fim }, agora);
    expect(s(true, null, null)).toBe('vigente');
    expect(s(true, agora.toISOString(), agora.toISOString())).toBe('vigente');
    expect(s(true, '2026-12-11T00:00:00Z', null)).toBe('futura');
    expect(s(true, null, '2026-12-09T00:00:00Z')).toBe('encerrada');
    expect(s(false, null, null)).toBe('inativa');
  });

  it('o resumo diz a regra numa frase; parâmetro fora do formato vira "—"', () => {
    expect(resumoPromocao('leve_pague', { leve: 3, pague: 2 })).toBe('Leve 3, pague 2');
    expect(resumoPromocao('desconto_pct_item', { pct: '12.5000' })).toBe('12,5%');
    expect(
      resumoPromocao('desconto_pct_item', {
        faixas: [
          { qtd: '6.000', pct: '10.0000' },
          { qtd: '12.000', pct: '15.0000' },
        ],
      }),
    ).toBe('A partir de 6: 10%; de 12: 15%');
    expect(resumoPromocao('preco_fixo', { preco: '1234.90' })).toBe('R$ 1.234,90');
    expect(resumoPromocao('forma_pagamento', { forma_pagamento_id: FORMA, pct: '5.0000' }, 'PIX')).toBe(
      '5% em PIX',
    );
    expect(resumoPromocao('combo', { preco: '49.90' })).toBe('R$ 49,90 o conjunto');
    expect(resumoPromocao('combo', { desconto: '5.00' })).toBe('Conjunto com R$ 5,00 a menos');
    expect(resumoPromocao('leve_pague', {})).toBe('—');
    expect(resumoPromocao('outro', {})).toBe('—');
  });

  it('quando: dias e horário', () => {
    expect(quandoPromocao({ diasSemana: null, horaInicio: null, horaFim: null })).toBe('Sempre');
    expect(quandoPromocao({ diasSemana: [5, 6], horaInicio: '17:00', horaFim: '19:00' })).toBe(
      'Sex, Sáb · 17:00–19:00',
    );
  });
});

/** O mesmo arquivo do `MotorPromocaoTests` do PDV (GenesisPDV.Core.Tests; F3-B35), que confere o desconto de cada linha. */
interface PromocaoVetor extends Record<string, unknown> {
  tipo: string;
  parametros: Record<string, unknown>;
  itens: Array<{ produto?: string; categoria?: string }>;
  lojas?: string[];
}
const V = JSON.parse(
  readFileSync(new URL('../testes/precos/promocoes.vetores.json', import.meta.url), 'utf8'),
) as { casos: Array<{ nome: string; promocoes: PromocaoVetor[] }> };

describe('promocoes.vetores.json: o motor do caixa é conferido com promoções que o ERP grava', () => {
  it('os casos têm nomes únicos e cobrem os quatro tipos gravados', () => {
    expect(new Set(V.casos.map((c) => c.nome)).size).toBe(V.casos.length);
    const tipos = new Set(V.casos.flatMap((c) => c.promocoes.map((p) => p.tipo)));
    expect([...tipos].sort()).toEqual([...TIPOS_PROMOCAO_DISPONIVEIS].sort());
  });

  it.each(V.casos)('$nome', (c) => {
    // Os apelidos viram ids: um por apelido, só para o cadastro aceitar.
    const ids = new Map<string, string>();
    const id = (apelido: string) => {
      if (!ids.has(apelido))
        ids.set(apelido, `0190a000-0000-7000-8000-${String(ids.size + 1).padStart(12, '0')}`);
      return ids.get(apelido)!;
    };
    for (const p of c.promocoes) {
      const parametros =
        'forma_pagamento_id' in p.parametros
          ? { ...p.parametros, forma_pagamento_id: id(p.parametros.forma_pagamento_id as string) }
          : p.parametros;
      const gravada = criarPromocaoSchema.parse({
        ...p,
        parametros,
        lojas: p.lojas?.map(id) ?? null,
        itens: p.itens.map((i) =>
          i.produto ? { produtoId: id(i.produto) } : { categoriaId: id(i.categoria!) },
        ),
      });
      expect(gravada.parametros).toEqual(parametros);
    }
  });
});
