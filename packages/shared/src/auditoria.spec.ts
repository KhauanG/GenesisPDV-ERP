import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  consultaAuditoriaSchema,
  diaAuditoria,
  diferencaCampos,
  ehEntidadeVendaAuditoria,
  entidadesDoRegistroAuditoria,
  erroPeriodoAuditoria,
  filtroAuditoriaSchema,
  PERIODO_MAXIMO_DIAS_AUDITORIA,
  ROTULOS_ACAO_AUDITORIA,
  ROTULOS_ENTIDADE_AUDITORIA,
  rotuloAcaoAuditoria,
  rotuloEntidadeAuditoria,
  rotuloOrigemAuditoria,
} from './auditoria.js';
import { ACOES_AUDITORIA } from './enums.js';

const ID = '0190a1b2-0000-7000-8000-000000000001';
const LOJA = '0190a1b2-0000-7000-8000-0000000000aa';

describe('diferencaCampos (ERP 17.3: o antes × depois da gaveta)', () => {
  it('campo alterado, incluído e removido, na ordem do antes e os incluídos no fim', () => {
    const r = diferencaCampos(
      { nome: 'Lata 350 ml', precoVenda: '5.00', ativo: true, ncm: '22030000' },
      { nome: 'Lata 350 ml gelada', precoVenda: '5.00', ativo: true, cest: '0302100' },
    );
    expect(r).toEqual([
      { caminho: 'nome', antes: 'Lata 350 ml', depois: 'Lata 350 ml gelada', situacao: 'alterado' },
      { caminho: 'ncm', antes: '22030000', depois: undefined, situacao: 'removido' },
      { caminho: 'cest', antes: undefined, depois: '0302100', situacao: 'incluido' },
    ]);
  });

  it('com `iguais`, os campos que não mudaram também vêm, marcados', () => {
    const r = diferencaCampos({ a: 1, b: 2 }, { a: 1, b: 3 }, { iguais: true });
    expect(r.map((c) => [c.caminho, c.situacao])).toEqual([
      ['a', 'igual'],
      ['b', 'alterado'],
    ]);
  });

  it('objetos aninhados por caminho', () => {
    const r = diferencaCampos(
      { endereco: { cep: '01001000', numero: '1' }, contato: { email: 'a@exemplo.com' } },
      { endereco: { cep: '01001001', numero: '1' }, contato: { email: 'a@exemplo.com' } },
    );
    expect(r).toEqual([
      { caminho: 'endereco.cep', antes: '01001000', depois: '01001001', situacao: 'alterado' },
    ]);
  });

  it('listas comparadas inteiras, sem depender da ordem das chaves dos itens', () => {
    const mesma = diferencaCampos(
      { codigosBarras: [{ codigo: '7891234567895', tipo: 'gtin' }] },
      { codigosBarras: [{ tipo: 'gtin', codigo: '7891234567895' }] },
    );
    expect(mesma).toEqual([]);
    const outra = diferencaCampos({ lojas: [LOJA] }, { lojas: [LOJA, ID] });
    expect(outra).toEqual([{ caminho: 'lojas', antes: [LOJA], depois: [LOJA, ID], situacao: 'alterado' }]);
  });

  it('o valor protegido "***" fica como está; dos dois lados conta como igual', () => {
    expect(diferencaCampos({ pinHash: '***', nome: 'A' }, { pinHash: '***', nome: 'B' })).toEqual([
      { caminho: 'nome', antes: 'A', depois: 'B', situacao: 'alterado' },
    ]);
    expect(diferencaCampos({ pinHash: null }, { pinHash: '***' })).toEqual([
      { caminho: 'pinHash', antes: null, depois: '***', situacao: 'alterado' },
    ]);
  });

  it('criação (antes nulo) e exclusão (depois nulo); nulo × objeto', () => {
    expect(diferencaCampos(null, { a: 1 })).toEqual([
      { caminho: 'a', antes: undefined, depois: 1, situacao: 'incluido' },
    ]);
    expect(diferencaCampos({ a: 1 }, null)).toEqual([
      { caminho: 'a', antes: 1, depois: undefined, situacao: 'removido' },
    ]);
    expect(diferencaCampos({ x: null }, { x: { y: 1 } }).map((c) => [c.caminho, c.situacao])).toEqual([
      ['x', 'removido'],
      ['x.y', 'incluido'],
    ]);
    expect(diferencaCampos(null, null)).toEqual([]);
  });

  it('número × texto do mesmo valor é alteração (o tipo gravado mudou)', () => {
    expect(diferencaCampos({ v: 1 }, { v: '1' })[0]?.situacao).toBe('alterado');
  });
});

describe('período da auditoria (até 92 dias)', () => {
  it('conta as pontas; 92 dias passam, 93 não; o fim antes do início é recusado', () => {
    expect(PERIODO_MAXIMO_DIAS_AUDITORIA).toBe(92);
    expect(erroPeriodoAuditoria('2026-09-01', '2026-12-01', '2026-12-02')).toBeUndefined();
    expect(erroPeriodoAuditoria('2026-08-31', '2026-12-01', '2026-12-02')).toBe('O período vai até 92 dias');
    expect(erroPeriodoAuditoria('2026-12-02', '2026-12-01', '2026-12-02')).toBe(
      'A data final é anterior à inicial',
    );
  });

  it('sem `ate`, até hoje; sem `de`, nada a conferir', () => {
    expect(erroPeriodoAuditoria('2026-09-02', undefined, '2026-12-02')).toBeUndefined();
    expect(erroPeriodoAuditoria('2026-09-01', undefined, '2026-12-02')).toBe('O período vai até 92 dias');
    expect(erroPeriodoAuditoria(undefined, '2026-12-01', '2026-12-02')).toBeUndefined();
  });

  it('o instante vira o dia no fuso de Brasília', () => {
    // 02:00 UTC de 02/12 = 23:00 de 01/12 em Brasília.
    expect(diaAuditoria('2026-12-02T02:00:00Z')).toBe('2026-12-01');
    expect(diaAuditoria('2026-12-02')).toBe('2026-12-02');
  });

  it('o schema recusa o período de 93 dias com as duas pontas (422 na API)', () => {
    const r = filtroAuditoriaSchema.safeParse({ de: '2026-08-31', ate: '2026-12-01' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]).toMatchObject({ path: ['ate'], message: 'O período vai até 92 dias' });
    expect(filtroAuditoriaSchema.safeParse({ de: '2026-09-01', ate: '2026-12-01' }).success).toBe(true);
  });
});

describe('filtroAuditoriaSchema / consultaAuditoriaSchema', () => {
  it('aceita os nomes de sempre do Historico (snake_case) e a página', () => {
    const q = consultaAuditoriaSchema.parse({ entidade: 'produtos', registro_id: ID, tamanho: '50' });
    expect(q).toMatchObject({ entidade: 'produtos', registro_id: ID, tamanho: 50, pagina: 1 });
  });

  it('vazios viram ausentes (os filtros da tela)', () => {
    expect(filtroAuditoriaSchema.parse({ de: '', usuario_id: '', texto: '' })).toEqual({});
  });

  it('registro pelo código: pede a entidade do mapa, número inteiro, e o número da venda como texto', () => {
    expect(filtroAuditoriaSchema.parse({ entidade: 'produtos', registro_codigo: '12' })).toMatchObject({
      registro_codigo: '12',
    });
    const semEntidade = filtroAuditoriaSchema.safeParse({ registro_codigo: '12' });
    expect(semEntidade.error?.issues[0]?.path).toEqual(['entidade']);
    const foraDoMapa = filtroAuditoriaSchema.safeParse({ entidade: 'marcas', registro_codigo: '12' });
    expect(foraDoMapa.error?.issues[0]?.path).toEqual(['entidade']);
    const naoNumero = filtroAuditoriaSchema.safeParse({ entidade: 'pessoas', registro_codigo: 'abc' });
    expect(naoNumero.error?.issues[0]?.path).toEqual(['registro_codigo']);
    // A venda pelas duas entidades: `vendas` (a API) e `venda` (a trilha do caixa, "Venda (caixa)").
    for (const entidade of ['vendas', 'venda'])
      expect(
        filtroAuditoriaSchema.safeParse({ entidade, registro_codigo: 'L01-C02-000123' }).success,
        entidade,
      ).toBe(true);
    const osDois = filtroAuditoriaSchema.safeParse({
      entidade: 'produtos',
      registro_codigo: '1',
      registro_id: ID,
    });
    expect(osDois.error?.issues[0]?.path).toEqual(['registro_codigo']);
  });
});

describe('as duas entidades da venda (`vendas` da API e `venda` do caixa)', () => {
  it('com o registro, uma vale pela outra; as outras entidades ficam exatas', () => {
    expect(entidadesDoRegistroAuditoria('vendas')).toEqual(['vendas', 'venda']);
    expect(entidadesDoRegistroAuditoria('venda')).toEqual(['vendas', 'venda']);
    expect(entidadesDoRegistroAuditoria('produtos')).toEqual(['produtos']);
    expect(entidadesDoRegistroAuditoria('itens_venda')).toEqual(['itens_venda']);
    expect(ehEntidadeVendaAuditoria(undefined)).toBe(false);
  });
});

/**
 * As entidades que o caixa grava na própria auditoria (`RegistrarAuditoriaAsync`, `new RegistroAuditoria` e os
 * `LogAuditoriaLocal` montados à mão), lidas do código do PDV: cada uma tem de ser opção do filtro Entidade da tela.
 */
function entidadesGravadasPeloPdv(): Set<string> {
  const raiz = new URL('../../../apps/pdv/src/', import.meta.url);
  const padroes = [
    /(?:RegistrarAuditoriaAsync|new RegistroAuditoria)\(\s*[^,]+,\s*[^,]+,\s*"([a-z_]+)"/g,
    /\bentidade:\s*"([a-z_]+)"/g,
    /\bEntidade\s*=\s*"([a-z_]+)"/g,
  ];
  const achadas = new Set<string>();
  // Desce pelas pastas sem entrar nas `bin` e `obj` da compilação: listadas inteiras e filtradas depois, elas faziam a
  // leitura passar dos 5 s do teste com o PDV compilando ao lado (a verificação local completa).
  const percorrer = (pasta: URL) => {
    for (const e of readdirSync(pasta, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (e.name !== 'bin' && e.name !== 'obj') percorrer(new URL(`${e.name}/`, pasta));
      } else if (e.name.endsWith('.cs')) {
        const texto = readFileSync(new URL(e.name, pasta), 'utf8');
        for (const p of padroes) for (const m of texto.matchAll(p)) achadas.add(m[1]!);
      }
    }
  };
  percorrer(raiz);
  return achadas;
}

describe('rótulos da auditoria', () => {
  it('toda entidade que o caixa grava é opção do filtro Entidade (com rótulo)', () => {
    const doPdv = entidadesGravadasPeloPdv();
    // A leitura achou o que se sabe que o caixa grava (um padrão quebrado não passa vazio).
    for (const conhecida of ['venda', 'vendas', 'item_venda', 'eventos_saida', 'terminal', 'tela_pdv'])
      expect(doPdv, conhecida).toContain(conhecida);
    const semRotulo = [...doPdv].filter((e) => !ROTULOS_ENTIDADE_AUDITORIA[e]);
    expect(semRotulo).toEqual([]);
  });

  it('toda ação do catálogo tem rótulo; o desconhecido aparece como foi gravado', () => {
    for (const a of ACOES_AUDITORIA) expect(ROTULOS_ACAO_AUDITORIA[a]).toBeTruthy();
    expect(rotuloAcaoAuditoria('editar')).toBe('Alterado');
    expect(rotuloAcaoAuditoria('acao_do_futuro')).toBe('acao_do_futuro');
    expect(rotuloOrigemAuditoria('pdv')).toBe('PDV');
    expect(rotuloEntidadeAuditoria('produtos')).toBe('Produtos');
    expect(rotuloEntidadeAuditoria('tabela_nova')).toBe('tabela_nova');
  });
});
