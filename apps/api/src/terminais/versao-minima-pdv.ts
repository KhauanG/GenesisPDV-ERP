import { and, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm';
import type { DbControle } from '../database/controle/conexao.js';
import { empresas, terminaisPdv, versoesAppPdv } from '../database/controle/schema.js';
import { registrarAuditoriaPlataforma } from '../plataforma/auditoria-plataforma.js';
import { compararVersoes } from '../sync/versoes-app.js';

/**
 * Versão mínima do PDV sem o PR-22 (F3-B52c; SYNC 17.3; D239; README da API › decisão 279). O dono marca a mínima por
 * `implantar.sh pdv minima <X.Y.Z>` na VPS, que confere o instalador **publicado** na página de download e chama o
 * `dist/cli/pdv-versao.js` com o arquivo, o tamanho e o sha256 dele. Sem tabela nova: o heartbeat (o aviso no login do
 * caixa) e a ativação (426 `PROTOCOLO_NAO_SUPORTADO`) já leem `versoes_app_pdv` (a linha publicada de `versao_minima`
 * mais alta da plataforma e do canal da empresa). A marca vale para o Windows (`windows_x64`, a plataforma das lojas)
 * no canal `estavel`; a empresa no canal `beta` (nenhuma hoje) não a lê (o canal por terminal é do PR-22).
 */
export const PLATAFORMA_MINIMA = 'windows_x64';
export const CANAL_MINIMA = 'estavel';

/**
 * O que o heartbeat e o `/sync/estado` mandam em `app.versao_minima` depois de um `--desfazer` que deixa o canal sem
 * mínima (há versão publicada, nenhuma marcada). O PDV instalado só grava a mínima que não é nula
 * (`ServicoSincronizacaoHttp`): com o nulo, a versão desfeita ficaria gravada no caixa e o login continuaria pedindo-a. A
 * neutra sobrescreve e nenhuma versão fica abaixo dela. A ativação continua lendo só as marcadas.
 */
export const VERSAO_MINIMA_NEUTRA = '0.0.0';

/** O instalador publicado na página de download (`download/pdv/atual.json` da VPS). */
export interface PublicacaoPdv {
  versao: string;
  /** `https://<DOWNLOAD_DOMINIO>/pdv/GenesisPDV-Setup-<versao>.exe`. */
  urlPacote: string;
  sha256: string;
  tamanhoBytes: number;
  publicadaEm: Date;
}

export interface ResultadoVersaoMinima {
  versao: string;
  /** Terminais ativos abaixo dela (de todas as empresas) na hora da marca: só com `--forcar` passa de 0. */
  terminaisAbaixo: number;
  /** A mínima que o caixa passa a ver (a mais alta marcada; pode ser outra, maior). */
  minimaEfetiva: string | null;
  /** A marca já existia (rodar de novo não muda nada além do pacote, que segue o publicado). */
  jaMarcada: boolean;
}

const VERSAO = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/**
 * Terminais que ainda vendem (`ativo` e `desativando`, como a trava das chaves) com o PDV abaixo da versão, ou sem
 * versão conhecida, em todas as empresas vivas (a cancelada e a excluída não vendem). A versão é a do controle
 * (`terminais_pdv.versao_app`, a da ativação e do último heartbeat com o hardware conferido).
 */
export async function contarTerminaisAbaixo(controle: DbControle, versao: string): Promise<number> {
  const linhas = await controle
    .select({ versaoApp: terminaisPdv.versaoApp })
    .from(terminaisPdv)
    .innerJoin(empresas, eq(empresas.id, terminaisPdv.empresaId))
    .where(
      and(
        inArray(terminaisPdv.status, ['ativo', 'desativando']),
        isNull(terminaisPdv.excluidoEm),
        isNull(empresas.excluidoEm),
        notInArray(empresas.status, ['cancelada']),
      ),
    );
  return linhas.filter((t) => !t.versaoApp || compararVersoes(t.versaoApp, versao) < 0).length;
}

/** A mínima em vigor no Windows e no canal estável: a mais alta publicada com a marca (nula = nenhuma). */
export async function versaoMinimaEfetiva(controle: DbControle): Promise<string | null> {
  const linhas = await controle
    .select({ versao: versoesAppPdv.versaoApp })
    .from(versoesAppPdv)
    .where(
      and(
        eq(versoesAppPdv.plataforma, PLATAFORMA_MINIMA),
        eq(versoesAppPdv.canal, CANAL_MINIMA),
        eq(versoesAppPdv.versaoMinima, true),
        isNull(versoesAppPdv.excluidoEm),
        sql`${versoesAppPdv.publicadaEm} is not null`,
      ),
    );
  return (
    linhas
      .map((l) => l.versao)
      .sort(compararVersoes)
      .at(-1) ?? null
  );
}

/** Confere o que chega do `implantar.sh` (nada de valor fora do formato vai para a tabela que o caixa lê). */
export function conferirPublicacao(p: PublicacaoPdv): void {
  if (!VERSAO.test(p.versao)) throw new Error(`versão inválida: "${p.versao}" (X.Y.Z)`);
  if (!/^[0-9a-f]{64}$/.test(p.sha256))
    throw new Error('sha256 inválido (64 caracteres hexadecimais minúsculos)');
  if (!Number.isSafeInteger(p.tamanhoBytes) || p.tamanhoBytes <= 0)
    throw new Error(`tamanho inválido: ${p.tamanhoBytes}`);
  if (Number.isNaN(p.publicadaEm.getTime())) throw new Error('data de publicação inválida');
  let url: URL;
  try {
    url = new URL(p.urlPacote);
  } catch {
    throw new Error(`endereço do instalador inválido: "${p.urlPacote}"`);
  }
  const arquivo = `GenesisPDV-Setup-${p.versao}.exe`;
  if (url.protocol !== 'https:' || url.pathname !== `/pdv/${arquivo}` || url.search || url.hash)
    throw new Error(`o endereço do instalador tem de ser https://<página de download>/pdv/${arquivo}`);
}

/**
 * Marca a versão publicada como mínima (`versao_minima = true`), criando a linha de `versoes_app_pdv` se ainda não há
 * (o pacote, o sha256 e o tamanho são os do publicado). Recusa, sem mudar nada, enquanto houver terminal ativo abaixo
 * dela em alguma empresa, salvo `forcar` (a mensagem dá só a contagem: a VPS não mostra dados das empresas). A marca vai
 * para a auditoria da plataforma.
 */
export async function marcarVersaoMinima(
  controle: DbControle,
  p: PublicacaoPdv,
  opcoes: { forcar?: boolean; executadoPor?: string } = {},
): Promise<ResultadoVersaoMinima> {
  conferirPublicacao(p);
  const abaixo = await contarTerminaisAbaixo(controle, p.versao);
  if (abaixo > 0 && !opcoes.forcar)
    throw new Error(
      `${abaixo} terminal(is) ativo(s) abaixo do PDV ${p.versao} em alguma empresa: com a mínima, eles continuam ` +
        'vendendo, mas um caixa reinstalado com o instalador antigo não ativa mais. Atualize esses caixas (ERP › ' +
        'Terminais, coluna Versão) e rode de novo, ou use --forcar; nada mudou',
    );
  return controle.transaction(async (tx) => {
    const [antes] = await tx
      .select()
      .from(versoesAppPdv)
      .where(
        and(
          eq(versoesAppPdv.versaoApp, p.versao),
          eq(versoesAppPdv.canal, CANAL_MINIMA),
          eq(versoesAppPdv.plataforma, PLATAFORMA_MINIMA),
        ),
      )
      .for('update');
    const valores = {
      urlPacote: p.urlPacote,
      sha256: p.sha256,
      tamanhoBytes: p.tamanhoBytes,
      versaoMinima: true,
      publicadaEm: antes?.publicadaEm ?? p.publicadaEm,
      excluidoEm: null,
    };
    const [linha] = antes
      ? await tx.update(versoesAppPdv).set(valores).where(eq(versoesAppPdv.id, antes.id)).returning()
      : await tx
          .insert(versoesAppPdv)
          .values({ versaoApp: p.versao, canal: CANAL_MINIMA, plataforma: PLATAFORMA_MINIMA, ...valores })
          .returning();
    const jaMarcada = !!antes?.versaoMinima && antes.excluidoEm === null && antes.publicadaEm !== null;
    await registrarAuditoriaPlataforma(tx, {
      acao: 'pdv_versao_minima_marcada',
      entidade: 'versoes_app_pdv',
      registroId: linha!.id,
      antes: antes
        ? {
            versao_minima: antes.versaoMinima,
            sha256: antes.sha256,
            tamanho_bytes: antes.tamanhoBytes,
            excluido_em: antes.excluidoEm,
          }
        : null,
      depois: {
        versao: p.versao,
        canal: CANAL_MINIMA,
        plataforma: PLATAFORMA_MINIMA,
        url_pacote: p.urlPacote,
        sha256: p.sha256,
        tamanho_bytes: p.tamanhoBytes,
        terminais_abaixo: abaixo,
        forcada: abaixo > 0,
        executado_por: opcoes.executadoPor ?? null,
      },
    });
    return {
      versao: p.versao,
      terminaisAbaixo: abaixo,
      minimaEfetiva: await versaoMinimaEfetiva(tx),
      jaMarcada,
    };
  });
}

/**
 * Tira a marca de mínima da versão (`--desfazer`): a linha fica (o pacote continua o publicado), só `versao_minima`
 * volta a falso, e vale a mínima marcada anterior, se houver; sem nenhuma, o caixa passa a receber a
 * {@link VERSAO_MINIMA_NEUTRA} (o aviso do login some no próximo contato com a nuvem). É o primeiro passo para voltar um caixa à versão anterior
 * (o roteiro da volta, `docs/implantacao/roteiro-volta-versao-pdv.md`): com a marca, a reinstalação do instalador
 * anterior não ativa. Sem a marca nessa versão, não faz nada.
 */
export async function desfazerVersaoMinima(
  controle: DbControle,
  versao: string,
  opcoes: { executadoPor?: string } = {},
): Promise<{ desfeita: boolean; minimaEfetiva: string | null }> {
  if (!VERSAO.test(versao)) throw new Error(`versão inválida: "${versao}" (X.Y.Z)`);
  return controle.transaction(async (tx) => {
    const linhas = await tx
      .update(versoesAppPdv)
      .set({ versaoMinima: false })
      .where(
        and(
          eq(versoesAppPdv.versaoApp, versao),
          eq(versoesAppPdv.canal, CANAL_MINIMA),
          eq(versoesAppPdv.plataforma, PLATAFORMA_MINIMA),
          eq(versoesAppPdv.versaoMinima, true),
        ),
      )
      .returning({ id: versoesAppPdv.id });
    for (const l of linhas)
      await registrarAuditoriaPlataforma(tx, {
        acao: 'pdv_versao_minima_desfeita',
        entidade: 'versoes_app_pdv',
        registroId: l.id,
        antes: { versao_minima: true },
        depois: { versao, versao_minima: false, executado_por: opcoes.executadoPor ?? null },
      });
    return { desfeita: linhas.length > 0, minimaEfetiva: await versaoMinimaEfetiva(tx) };
  });
}
