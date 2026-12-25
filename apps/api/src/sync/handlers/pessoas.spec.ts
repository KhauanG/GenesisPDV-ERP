import { payloadPessoaCriadaNoCaixaSchema, type PayloadPessoaCriadaNoCaixa } from '@genesis/shared';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { higienizarPessoaCaixa, NOME_CLIENTE_SEM_NOME } from './pessoas.js';

/**
 * Higienização do cadastro rápido do caixa (F3-B37; SYNC 9.18): nada é recusado, o que não serve fica de fora e entra
 * em `higienizados`. A fixture do contrato (CPF de teste) passa inteira.
 */
const FIXTURE = payloadPessoaCriadaNoCaixaSchema.parse(
  JSON.parse(
    readFileSync(
      new URL(
        '../../../../../packages/shared/testes/sync/pessoa.criada_no_caixa.payload.json',
        import.meta.url,
      ),
      'utf8',
    ),
  ),
);
const HOJE = '2026-12-25';

function com(mudar: (p: PayloadPessoaCriadaNoCaixa) => void): PayloadPessoaCriadaNoCaixa {
  const p = structuredClone(FIXTURE);
  mudar(p);
  return payloadPessoaCriadaNoCaixaSchema.parse(p);
}

describe('higienizarPessoaCaixa (F3-B37)', () => {
  it('a fixture passa inteira, sem campo higienizado', () => {
    expect(higienizarPessoaCaixa(FIXTURE, HOJE)).toEqual({
      id: '01a1876f-9033-7e02-b8db-0672f42d47cc',
      tipo: 'PF',
      nome: 'JOAO DA SILVA',
      cpfCnpj: '52998224725',
      telefone: { ddd: '11', numero: '987654321' },
      email: 'joao@example.com',
      endereco: {
        cep: '01001000',
        logradouro: 'PRACA DA SE',
        numero: '100',
        complemento: null,
        bairro: 'SE',
        uf: 'SP',
        municipioIbge: 3550308,
        referencia: 'Ao lado da banca',
      },
      nascimento: null,
      criadoEm: '2026-10-29T16:40:12.000Z',
      criadoPorId: '01a18754-76cb-7b74-b2e7-06298fadc1a6',
      higienizados: [],
    });
  });

  it('CPF com dígito errado vira cadastro sem documento; com máscara é normalizado; o tipo segue o documento', () => {
    const errado = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.cpf_cnpj = '52998224726';
      }),
      HOJE,
    );
    expect([errado.cpfCnpj, errado.tipo, errado.higienizados]).toEqual([null, 'PF', ['cpf_cnpj']]);
    const mascara = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.cpf_cnpj = '529.982.247-25';
      }),
      HOJE,
    );
    expect([mascara.cpfCnpj, mascara.higienizados]).toEqual(['52998224725', []]);
    // CNPJ de teste válido com o tipo PF do caixa: vale o documento (PJ), e o tipo entra nos higienizados.
    const cnpj = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.cpf_cnpj = '11.222.333/0001-81';
      }),
      HOJE,
    );
    expect([cnpj.cpfCnpj, cnpj.tipo, cnpj.higienizados]).toEqual(['11222333000181', 'PJ', ['tipo']]);
  });

  it('sem documento: o tipo que veio (ou PF); nome vazio vira o padrão; categoria diferente de cliente não muda nada', () => {
    const h = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.cpf_cnpj = null;
        p.pessoas_locais.tipo = 'XX';
        p.pessoas_locais.nome = '   ';
        p.categoria = 'funcionario';
      }),
      HOJE,
    );
    expect([h.cpfCnpj, h.tipo, h.nome]).toEqual([null, 'PF', NOME_CLIENTE_SEM_NOME]);
    expect(h.higienizados).toEqual(['tipo', 'nome', 'categoria']);
    const pj = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.cpf_cnpj = '';
        p.pessoas_locais.tipo = 'pj';
      }),
      HOJE,
    );
    expect([pj.tipo, pj.higienizados]).toEqual(['PJ', []]);
  });

  it('nome com espaços e controles é limpo e cortado em 150', () => {
    const h = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.nome = `  MARIA\t\nDE   SOUZA ${'X'.repeat(200)}`;
      }),
      HOJE,
    );
    expect(h.nome.startsWith('MARIA DE SOUZA X')).toBe(true);
    expect(h.nome).toHaveLength(150);
  });

  it('telefone: o DDD no número é separado; inválido fica de fora', () => {
    const junto = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.ddd = null;
        p.pessoas_locais.telefone = '(41) 99999-0000';
      }),
      HOJE,
    );
    expect(junto.telefone).toEqual({ ddd: '41', numero: '999990000' });
    const curto = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.ddd = '01';
        p.pessoas_locais.telefone = '1234';
      }),
      HOJE,
    );
    expect([curto.telefone, curto.higienizados]).toEqual([null, ['telefone']]);
  });

  it('e-mail inválido e nascimento no futuro ou malformado ficam de fora', () => {
    const h = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.email = 'sem-arroba';
        p.nascimento = '2030-01-01';
      }),
      HOJE,
    );
    expect([h.email, h.nascimento, h.higienizados]).toEqual([null, null, ['email', 'nascimento']]);
    const ok = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.email = ' Joao@Example.COM ';
        p.nascimento = '1990-05-17';
      }),
      HOJE,
    );
    expect([ok.email, ok.nascimento, ok.higienizados]).toEqual(['joao@example.com', '1990-05-17', []]);
    expect(
      higienizarPessoaCaixa(
        com((p) => {
          p.nascimento = '17/05/1990';
        }),
        HOJE,
      ).higienizados,
    ).toEqual(['nascimento']);
  });

  it('endereço incompleto fica de fora (ck_pessoas_enderecos_completo); vazio não conta como higienizado', () => {
    const sem = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.endereco!.numero = ' ';
      }),
      HOJE,
    );
    expect([sem.endereco, sem.higienizados]).toEqual([null, ['endereco']]);
    const cep = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.endereco!.cep = '0100';
      }),
      HOJE,
    );
    expect([cep.endereco, cep.higienizados]).toEqual([null, ['endereco']]);
    const vazio = higienizarPessoaCaixa(
      com((p) => {
        p.pessoas_locais.endereco = {
          cep: null,
          logradouro: '',
          numero: null,
          complemento: null,
          bairro: null,
          municipio_ibge: null,
          uf: null,
          referencia: null,
        };
      }),
      HOJE,
    );
    expect([vazio.endereco, vazio.higienizados]).toEqual([null, []]);
  });

  it('município fora dos 7 dígitos do IBGE tira o endereço (acima de int4 estouraria a conferência com 22003)', () => {
    for (const municipio of [35503080000, 3000000000, 2147483648, 999999, 10000000, 0, -3550308]) {
      const r = higienizarPessoaCaixa(
        com((p) => {
          p.pessoas_locais.endereco!.municipio_ibge = municipio;
        }),
        HOJE,
      );
      expect([municipio, r.endereco, r.higienizados]).toEqual([municipio, null, ['endereco']]);
    }
    for (const municipio of [1000000, 9999999]) {
      const r = higienizarPessoaCaixa(
        com((p) => {
          p.pessoas_locais.endereco!.municipio_ibge = municipio;
        }),
        HOJE,
      );
      expect([r.endereco?.municipioIbge, r.higienizados]).toEqual([municipio, []]);
    }
  });
});
