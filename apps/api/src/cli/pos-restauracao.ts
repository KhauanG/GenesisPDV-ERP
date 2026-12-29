import { and, eq, inArray, isNull } from 'drizzle-orm';
import { empresas } from '../database/controle/schema.js';
import { garantirNomeBancoEmpresa } from '../database/nomes-bancos.js';
import {
  conferirApiParada,
  exigirApiParada,
  lerHistoricoPosRestauracao,
  posRestauracao,
  registrarPosRestauracao,
  SALTO_NUMERACAO_NUVEM,
} from '../database/pos-restauracao.js';
import { argumentos, executarCli } from './comum.js';

/**
 * `db:pos-restauracao --empresa <código>` (Fase 3, F3-B71; SYNC 6.3, 22.5; README da API › decisão 295): depois de
 * restaurar o banco da empresa de um backup e de rodar o `migrar-empresas`, **com a API parada**, dá a todas as linhas
 * que descem uma `versao` acima de qualquer uma que um caixa guarde, acerta as numerações e pede `ressincronizar` a
 * cada terminal (`database/pos-restauracao.ts`). Na VPS: `implantar.sh tarefa pos-restauracao --empresa <código>`, que
 * recusa com o container `genesis-api` rodando (a API ociosa não tem conexão com o banco da empresa); aqui, a conexão
 * da role de runtime é conferida antes de começar e de novo antes de cada passo.
 * Com a role dona do banco. As marcas de cada execução ficam no `genesis_control` (`auditoria_plataforma`, ação
 * `pos_restauracao`), fora do banco restaurado: o piso do salto da próxima e a repetição pura, em que o caixa `00` não
 * salta de novo. Repetir é seguro. Imprime contagens, nunca linhas; erro sai com 1.
 */
const args = argumentos({ empresa: { type: 'string' } });

await executarCli(async (s) => {
  if (!args.empresa || !/^[1-9]\d{0,14}$/.test(args.empresa)) {
    throw new Error('Informe --empresa <código> (um só: a empresa restaurada)');
  }
  const codigo = Number(args.empresa);
  const [e] = await s.controle.db
    .select()
    .from(empresas)
    .where(
      and(
        eq(empresas.codigo, codigo),
        inArray(empresas.status, ['ativa', 'suspensa']),
        isNull(empresas.excluidoEm),
      ),
    );
  if (!e) throw new Error(`${codigo}: empresa não encontrada (ou inativa)`);
  garantirNomeBancoEmpresa(e.nomeBanco, e.codigo);
  const c = await s.servidores.conectar(e.servidorBancoId, e.nomeBanco, 'genesis_pos_restauracao');
  try {
    const impedimento = await conferirApiParada(c, e.nomeBanco);
    if (impedimento) throw new Error(`${codigo}: ${impedimento}; nada foi feito`);
    const historico = await lerHistoricoPosRestauracao(s.controle.db, e.id);
    const r = await posRestauracao(c, {
      historico,
      aoRegistrar: (marca) => registrarPosRestauracao(s.controle.db, e.id, marca),
      antesDoPasso: async (passo) => {
        try {
          await exigirApiParada(c, e.nomeBanco);
        } catch (erro) {
          throw new Error(
            `${codigo}: ${(erro as Error).message}; parado antes do passo ${passo} ` +
              '(o que já foi feito fica: rodar de novo é seguro)',
            { cause: erro },
          );
        }
      },
    });
    console.log(
      `${codigo}: seq_versao ${r.seqAntes} → ${r.seqDepois} (maior cursor dos terminais: ${r.maiorCursor}` +
        (r.piso ? `; piso das execuções anteriores: ${r.piso}` : '') +
        (r.cursoresIgnorados ? `; ${r.cursoresIgnorados} cursor(es) acima do plausível ignorado(s)` : '') +
        ')',
    );
    const porTabela = Object.entries(r.tocadas)
      .map(([t, n]) => `${t} ${n}`)
      .join(', ');
    console.log(
      `${codigo}: ${r.totalTocadas} linha(s) tocada(s) em ${Object.keys(r.tocadas).length} tabela(s), ` +
        `${r.lotes} lote(s)${porTabela ? ` (${porTabela})` : ''}`,
    );
    console.log(
      `${codigo}: ${r.numeracoesAvancadas} numeração(ões) de venda/vale avançada(s)` +
        (r.informadosForaDaMargem
          ? `; ${r.informadosForaDaMargem} número(s) informado(s) por terminal acima da margem, ignorado(s)`
          : '') +
        (r.documentosForaDaMargem
          ? `; ${r.documentosForaDaMargem} documento(s) com o número acima da margem, fora da conta`
          : '') +
        (r.saltoNumeracaoNuvem
          ? `; caixa 00 de cada loja com a folga de ${SALTO_NUMERACAO_NUVEM} (o que o ERP emitiu depois do backup)`
          : '; caixa 00 sem folga nova (repetição sem nada gravado no meio)'),
    );
    console.log(
      `${codigo}: ressincronizar pedido a ${r.terminaisRessincronizados} terminal(is) ativo(s) ou em desativação; ` +
        'suba a API: cada caixa recebe o comando no próximo heartbeat',
    );
    return 0;
  } finally {
    await c.end();
  }
});
