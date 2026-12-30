/**
 * Peças comuns das cargas do sincronismo (F3-B66: `pull-catalogo.ts` e `push-offline.ts`): o terminal ativado pelo
 * `/sync/ativar` real, os cabeçalhos do protocolo, o envelope do evento (C4) e o resumo dos tempos pelo mesmo
 * percentil do medidor da 7300001. Fora do CI, como as cargas.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { MedidorTravaVersao } from '../../src/sync/aplicacao.js';
import { consultar, type Ambiente, type EmpresaTeste } from '../integracao/ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');

export function cabecalhos(token?: string): Record<string, string> {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    'X-Genesis-Protocolo': '1',
    'X-Genesis-App-Versao': '1.0.0',
    'X-Genesis-Plataforma': 'windows_x64',
    'X-Requisicao-Id': uuidv7(),
    'X-Genesis-Hora-Local': new Date().toISOString(),
    'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
  };
}

/** Um caixa da loja com o terminal ativado pelo `/sync/ativar` real e o que o envio precisa dele. */
export interface TerminalCarga {
  loja: string;
  lojaCodigo: number;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  /** A última `sequencia` de evento usada. */
  seq: number;
}

/** Cria o caixa `numero` da loja, gera o código pelo ERP (ERP 12.3) e ativa o terminal nele. */
export async function ativarTerminal(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
  loja: { id: string; codigo: number },
  numero: number,
): Promise<TerminalCarga> {
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [loja.id, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set({ Authorization: `Bearer ${tokenAdmin}` })
    .send({ lojaId: loja.id, caixaId: caixa, descricao: 'PC da carga', validadeHoras: 24 });
  if (g.status !== 201) throw new Error(`código de ativação: ${g.status} ${JSON.stringify(g.body)}`);
  const r = await amb
    .http()
    .post('/sync/ativar')
    .set(cabecalhos())
    .send({
      ...ATIVAR,
      codigo_empresa: emp.codigo,
      codigo_ativacao: g.body.codigo,
      requisicao_ativacao_id: uuidv7(),
      chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
      chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
    });
  if (r.status !== 201) throw new Error(`ativação: ${r.status} ${JSON.stringify(r.body)}`);
  return {
    loja: loja.id,
    lojaCodigo: loja.codigo,
    caixa,
    numero,
    terminal: r.body.terminal_id as string,
    token: r.body.token as string,
    seq: 0,
  };
}

/** O envelope do contrato na `versao` dada (C4); as dependências a nuvem recalcula do payload (SYNC 8.5). */
export function evento(
  t: TerminalCarga,
  usuario: string,
  tipo: keyof typeof CONTRATOS_EVENTOS,
  payload: Record<string, unknown>,
  ocorridoEm: string,
  versao = 1,
) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++t.seq,
    tipo,
    versao_schema: versao,
    agregado_tipo: contrato.agregadoTipo,
    agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
    dependencias: [],
    ocorrido_em: ocorridoEm,
    relogio_confiavel: true,
    usuario_id: usuario,
    contexto: { loja_id: t.loja, caixa_id: t.caixa, numero_caixa: t.numero, versao_app: '1.0.0' },
    payload,
    payload_sha256: createHash('sha256').update(jcs(payload), 'utf8').digest('hex'),
  };
}

export type EventoCarga = ReturnType<typeof evento>;

const arred = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

/** p50, p95 e máximo pelo posto mais próximo (o mesmo percentil do `MedidorTravaVersao`). */
export function resumoTempos(ms: readonly number[]) {
  const m = new MedidorTravaVersao(Math.max(1, ms.length));
  for (const v of ms) m.registrar(v);
  const r = m.resumo();
  return { amostras: r.amostras, p50: arred(r.p50), p95: arred(r.p95), maximo: arred(r.maximo) };
}

/** Os argumentos `--nome=valor` da linha de comando. */
export function lerArgumentos(): {
  numero(nome: string, padrao: number): number;
  texto(nome: string): string | undefined;
  tem(nome: string): boolean;
} {
  const mapa = new Map(
    process.argv.slice(2).map((a) => {
      const [k, ...v] = a.replace(/^--/, '').split('=');
      return [k!, v.length ? v.join('=') : 'true'] as const;
    }),
  );
  return {
    numero: (nome, padrao) => Number(mapa.get(nome) ?? padrao),
    texto: (nome) => mapa.get(nome),
    tem: (nome) => mapa.has(nome),
  };
}
