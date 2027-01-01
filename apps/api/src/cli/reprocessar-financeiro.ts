import { writeFileSync } from 'node:fs';
import {
  FASES_RETROATIVO_FINANCEIRO,
  ROTULOS_FASE_RETROATIVO,
  ROTULOS_GRUPO_CONFERENCIA,
  ROTULOS_TIPO_DIFERENCA,
} from '@genesis/shared';
import { and, inArray, isNull } from 'drizzle-orm';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { ErroApi } from '../comum/erros.js';
import { empresas } from '../database/controle/schema.js';
import { garantirNomeBancoEmpresa } from '../database/nomes-bancos.js';
import {
  conferirFinanceiro,
  DOCUMENTOS_POR_LOTE_RETROATIVO,
  executorLoteDoCliente,
  leitorConferenciaDoCliente,
  reprocessarFinanceiro,
} from '../financeiro/integracao/retroativo.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { argumentos, codigosEmpresas, executarCli } from './comum.js';

const args = argumentos({
  empresas: { type: 'string' },
  todas: { type: 'boolean', default: false },
  lote: { type: 'string' },
  saida: { type: 'string' },
  conferir: { type: 'boolean', default: false },
});

/** Quantas diferenças o terminal mostra por empresa (todas vão no `--saida`). */
const DIFERENCAS_NO_TERMINAL = 30;

/**
 * `db:reprocessar-financeiro` (Fase 4, F4-B19; README da API › decisão 327): o "Gerar o financeiro do passado" da aba
 * Financeiro de Configurações pela linha de comando, empresa por empresa, com a role dona (como o
 * `db:recalcular-saldos`): o mesmo percurso da tarefa (`reprocessarFinanceiro`), em lotes de `--lote` documentos
 * (100), cada um numa transação com a 7300001, com a origem `sistema`. Só na empresa com
 * `financeiro.integracao_ligada` (a desligada é pulada, com aviso). Idempotente: rodar de novo grava só o que faltou.
 * Falha de uma empresa não impede as outras (código 1 no fim); com documento pendente ou com erro, código 2.
 *
 * Com `--conferir` (F4-B19b; decisão 328), o modo conferir (`conferirFinanceiro`): nada é gravado (uma transação só
 * leitura por empresa, sem a 7300001); mostra o resumo por loja × dia × forma e as primeiras diferenças, e o `--saida`
 * guarda a lista (até 5.000). Código 2 com diferença ou erro.
 *
 *   pnpm --filter api db:reprocessar-financeiro --empresas 100001[,100002…] | --todas [--lote 100] [--conferir]
 *     [--saida r.json]
 */
await executarCli(async (s) => {
  const codigos = codigosEmpresas(args.empresas);
  if (Boolean(codigos) === args.todas)
    throw new Error('Informe --empresas <código>[,<código>…] ou --todas (um dos dois)');
  const tamanhoLote = args.lote ? Number(args.lote) : DOCUMENTOS_POR_LOTE_RETROATIVO;
  if (!Number.isInteger(tamanhoLote) || tamanhoLote < 1 || tamanhoLote > 5000)
    throw new Error(`--lote inválido: ${args.lote} (de 1 a 5000)`);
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
  let comPendencia = 0;
  const saida: Record<string, unknown> = {};
  for (const e of lista) {
    try {
      garantirNomeBancoEmpresa(e.nomeBanco, e.codigo);
      const c = await s.servidores.conectar(e.servidorBancoId, e.nomeBanco, 'genesis_reprocessar_financeiro');
      try {
        const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
        let ultimo = -1;
        if (args.conferir) {
          const r = await conferirFinanceiro({
            ler: leitorConferenciaDoCliente(c),
            progresso: async (pct, mensagem) => {
              if (Math.floor(pct / 10) > ultimo) {
                ultimo = Math.floor(pct / 10);
                console.log(`${e.codigo}: ${Math.floor(pct)}% (${mensagem})`);
              }
            },
          });
          saida[String(e.codigo)] = r;
          const lidos = FASES_RETROATIVO_FINANCEIRO.reduce((t, f) => t + r.documentos[f], 0);
          console.log(
            `${e.codigo}: conferido em ${(r.duracaoMs / 1000).toFixed(1)} s, ${lidos} documento(s), ` +
              `${r.itens.esperados} lançamento(s) esperado(s) × ${r.itens.gravados} gravado(s): ` +
              `${r.totalDiferencas} diferença(s), ${r.erros.length} erro(s)`,
          );
          for (const x of r.resumo)
            console.log(
              `  ${x.loja ?? 'sem loja'} · ${x.dia ?? 'sem dia'} · ${x.forma ?? 'sem forma'}: ${x.diferencas} ` +
                `diferença(s) (esperado ${x.esperado}, gravado ${x.gravado})`,
            );
          for (const d of r.diferencas.slice(0, DIFERENCAS_NO_TERMINAL))
            console.log(
              `  ${ROTULOS_TIPO_DIFERENCA[d.tipo]} · ${ROTULOS_GRUPO_CONFERENCIA[d.grupo]} · ${d.documento}: ${d.detalhe}`,
            );
          if (r.totalDiferencas > DIFERENCAS_NO_TERMINAL)
            console.log(
              `  … e mais ${r.totalDiferencas - DIFERENCAS_NO_TERMINAL} (a lista inteira vai no --saida)`,
            );
          for (const x of r.erros) console.log(`  erro [${x.fase}] ${x.documentoId}: ${x.mensagem}`);
          if (r.totalDiferencas || r.erros.length) comPendencia++;
          continue;
        }
        const r = await reprocessarFinanceiro({
          origem: { origem: 'sistema', usuarioId: null, usuarioNome: 'db:reprocessar-financeiro' },
          executarLote: executorLoteDoCliente(c),
          ler: (fn) => fn(db),
          tamanhoLote,
          progresso: async (pct, mensagem) => {
            // Uma linha a cada 10% (o terminal da VPS não precisa de cada lote).
            if (Math.floor(pct / 10) > ultimo) {
              ultimo = Math.floor(pct / 10);
              console.log(`${e.codigo}: ${Math.floor(pct)}% (${mensagem})`);
            }
          },
        });
        saida[String(e.codigo)] = r;
        console.log(
          `${e.codigo}: concluído em ${(r.duracaoMs / 1000).toFixed(1)} s, ${r.lotes} lote(s); a 7300001 por lote: ` +
            `p50 ${r.trava.p50 ?? '—'} ms, p95 ${r.trava.p95 ?? '—'} ms, maior ${r.trava.maximo ?? '—'} ms; ` +
            `${r.pendentesFechados} pendência(s) fechada(s), ${r.pessoasRecalculadas} crédito(s) refeito(s)`,
        );
        let pendentes = 0;
        for (const f of FASES_RETROATIVO_FINANCEIRO) {
          const x = r.fases[f];
          pendentes += x.pendentes + x.erros;
          console.log(
            `  ${ROTULOS_FASE_RETROATIVO[f]}: ${x.documentos} documento(s), ${x.gerados} gerado(s), ${x.emDia} em dia, ` +
              `${x.semFinanceiro} sem financeiro, ${x.pendentes} pendente(s), ${x.erros} erro(s)`,
          );
        }
        for (const x of r.erros) console.log(`  erro [${x.fase}] ${x.documentoId}: ${x.mensagem}`);
        if (pendentes) comPendencia++;
      } finally {
        await c.end();
      }
    } catch (erro) {
      // A integração desligada não é falha do comando: a empresa fica como está.
      if (erro instanceof ErroApi && erro.extras.detalhes?.codigo === 'integracao_desligada') {
        console.log(`${e.codigo}: integração automática do financeiro desligada; nada feito`);
        continue;
      }
      falhas++;
      console.error(`${e.codigo}: ${erro instanceof Error ? erro.message : String(erro)}`);
    }
  }
  if (args.saida) {
    writeFileSync(args.saida, `${JSON.stringify(saida, null, 2)}\n`, 'utf8');
    console.log(`Resultado: ${args.saida}`);
  }
  return falhas ? 1 : comPendencia ? 2 : 0;
});
