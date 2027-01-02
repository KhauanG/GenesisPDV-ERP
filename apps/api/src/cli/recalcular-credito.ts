import { and, inArray, isNull } from 'drizzle-orm';
import { empresas } from '../database/controle/schema.js';
import { garantirNomeBancoEmpresa } from '../database/nomes-bancos.js';
import {
  executorLoteCreditoDoCliente,
  LOTE_CREDITO_ATRASO,
  PESSOAS_DO_CREDITO,
  recalcularCreditoEmLotes,
} from '../financeiro/credito-atraso.js';
import { argumentos, codigosEmpresas, executarCli } from './comum.js';

const args = argumentos({
  empresas: { type: 'string' },
  todas: { type: 'boolean', default: false },
  lote: { type: 'string' },
  corrigir: { type: 'boolean', default: false },
});

/**
 * `db:recalcular-credito` (Fase 4, F4-B22; README da API › decisão 332): reconstrói as projeções do crédito que descem
 * ao caixa (`saldos_credito_pessoas` e `parcelas_credito_pessoas`, com a base dos juros e da multa) a partir das
 * parcelas e das baixas, empresa por empresa, com a role dona (o molde do `db:recalcular-saldos`). Percorre todas as
 * pessoas do crédito (`PESSOAS_DO_CREDITO`) pelo `recalcularCreditoPessoa`, o mesmo das baixas, do reprocessamento
 * retroativo (F4-B19) e da tarefa diária, em lotes de `--lote` pessoas (25), cada um numa transação com a 7300001.
 *
 * Sem `--corrigir`, só confere: cada lote roda o recálculo inteiro e desfaz no fim (`rollback`), e o relato diz quantas
 * linhas seriam regravadas (código 2 se alguma). Com `--corrigir`, grava (só o que mudou: rodar de novo não regrava
 * nada e dá código 0), e as linhas regravadas descem aos caixas com versão nova. Falha de uma empresa não impede as
 * outras (código 1 no fim). Use depois do `db:reprocessar-financeiro`, de uma correção feita direto na base ou, uma
 * vez, depois da implantação do F4-B22 (a base dos juros e da multa das parcelas que já tinham baixa parcial).
 *
 *   pnpm --filter api db:recalcular-credito --empresas 100001[,100002…] | --todas [--lote 25] [--corrigir]
 */
await executarCli(async (s) => {
  const codigos = codigosEmpresas(args.empresas);
  if (Boolean(codigos) === args.todas)
    throw new Error('Informe --empresas <código>[,<código>…] ou --todas (um dos dois)');
  const lote = args.lote ? Number(args.lote) : LOTE_CREDITO_ATRASO;
  if (!Number.isInteger(lote) || lote < 1 || lote > 1000)
    throw new Error(`--lote inválido: ${args.lote} (de 1 a 1000)`);
  const condicoes = [inArray(empresas.status, ['ativa', 'suspensa']), isNull(empresas.excluidoEm)];
  if (codigos?.length) condicoes.push(inArray(empresas.codigo, codigos));
  const lista = await s.controle.db
    .select()
    .from(empresas)
    .where(and(...condicoes));
  if (codigos?.length) {
    const achados = new Set(lista.map((e) => e.codigo));
    for (const c of codigos) if (!achados.has(c)) console.error(`${c}: empresa não encontrada (ou inativa)`);
  }
  let falhas = codigos?.length ? codigos.length - lista.length : 0;
  let divergentes = 0;
  for (const e of lista) {
    try {
      garantirNomeBancoEmpresa(e.nomeBanco, e.codigo);
      const c = await s.servidores.conectar(e.servidorBancoId, e.nomeBanco, 'genesis_recalcular_credito');
      try {
        const inicio = Date.now();
        const r = await recalcularCreditoEmLotes({
          executarLote: executorLoteCreditoDoCliente(c, args.corrigir),
          consulta: PESSOAS_DO_CREDITO,
          lote,
        });
        const linhas = r.saldosGravados + r.parcelasGravadas;
        const trava =
          `a 7300001 por lote: p50 ${r.trava.p50?.toFixed(1) ?? '—'} ms, ` +
          `p95 ${r.trava.p95?.toFixed(1) ?? '—'} ms, maior ${r.trava.maximo?.toFixed(1) ?? '—'} ms`;
        const base = `${r.pessoas} pessoa(s), ${r.lotes} lote(s) em ${((Date.now() - inicio) / 1000).toFixed(1)} s; ${trava}`;
        if (!linhas) console.log(`${e.codigo}: idêntico (${base})`);
        else if (args.corrigir)
          console.log(
            `${e.codigo}: regravados ${r.saldosGravados} saldo(s) e ${r.parcelasGravadas} linha(s) de parcela (${base}); ` +
              'rode de novo sem --corrigir para conferir',
          );
        else {
          divergentes++;
          console.log(
            `${e.codigo}: ${r.saldosGravados} saldo(s) e ${r.parcelasGravadas} linha(s) de parcela divergentes ` +
              `(${base}); nada foi gravado, rode com --corrigir`,
          );
        }
      } finally {
        await c.end();
      }
    } catch (erro) {
      falhas++;
      console.error(`${e.codigo}: ${erro instanceof Error ? erro.message : String(erro)}`);
    }
  }
  return falhas ? 1 : divergentes ? 2 : 0;
});
