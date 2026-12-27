import { parseArgs } from 'node:util';
import {
  desfazerVersaoMinima,
  marcarVersaoMinima,
  versaoMinimaEfetiva,
} from '../terminais/versao-minima-pdv.js';
import { executarCli } from './comum.js';

/**
 * Versão mínima do PDV (F3-B52c; D239; README da API › decisão 279), chamado pelo `implantar.sh pdv minima` na VPS, que
 * confere antes o instalador publicado na página de download e passa o endereço, o sha256 e o tamanho dele:
 *
 *   pdv-versao.js minima --versao X.Y.Z --url <https://.../pdv/GenesisPDV-Setup-X.Y.Z.exe> --sha256 <hash>
 *                        --tamanho <bytes> --publicada-em <AAAA-MM-DDTHH:MM:SSZ> [--forcar]
 *   pdv-versao.js desfazer --versao X.Y.Z
 *   pdv-versao.js estado
 *
 * A recusa (terminal ativo abaixo, sem `--forcar`, ou um valor fora do formato) sai com 1 e não muda nada.
 */
const { positionals, values } = parseArgs({
  allowPositionals: true,
  strict: true,
  options: {
    versao: { type: 'string' },
    url: { type: 'string' },
    sha256: { type: 'string' },
    tamanho: { type: 'string' },
    'publicada-em': { type: 'string' },
    forcar: { type: 'boolean', default: false },
  },
});

const USO =
  'uso: pdv-versao.js minima --versao X.Y.Z --url <url> --sha256 <hash> --tamanho <bytes> --publicada-em <data> ' +
  '[--forcar] | desfazer --versao X.Y.Z | estado';

await executarCli(async (s) => {
  const acao = positionals[0];
  if (positionals.length !== 1) throw new Error(USO);
  const executadoPor = `cli:${process.env.USER ?? 'desconhecido'}`;
  if (acao === 'estado') {
    const minima = await versaoMinimaEfetiva(s.controle.db);
    console.log(minima ? `Versão mínima do PDV: ${minima}` : 'Sem versão mínima do PDV marcada');
    return 0;
  }
  if (!values.versao) throw new Error(USO);
  if (acao === 'desfazer') {
    const r = await desfazerVersaoMinima(s.controle.db, values.versao, { executadoPor });
    console.log(
      r.desfeita
        ? `Marca de mínima tirada do PDV ${values.versao}.`
        : `O PDV ${values.versao} não estava marcado como mínimo (nada mudou).`,
    );
    console.log(
      r.minimaEfetiva
        ? `Versão mínima agora: ${r.minimaEfetiva}`
        : 'Sem versão mínima do PDV marcada: o aviso de atualizar some dos caixas no próximo contato com a nuvem.',
    );
    return 0;
  }
  if (acao !== 'minima') throw new Error(USO);
  if (!values.url || !values.sha256 || !values.tamanho || !values['publicada-em']) throw new Error(USO);
  if (!/^\d{1,15}$/.test(values.tamanho)) throw new Error(`tamanho inválido: "${values.tamanho}"`);
  const r = await marcarVersaoMinima(
    s.controle.db,
    {
      versao: values.versao,
      urlPacote: values.url,
      sha256: values.sha256,
      tamanhoBytes: Number(values.tamanho),
      publicadaEm: new Date(values['publicada-em']),
    },
    { forcar: values.forcar, executadoPor },
  );
  console.log(
    `${r.jaMarcada ? 'O PDV já estava marcado como mínimo' : 'PDV marcado como versão mínima'}: ${r.versao}` +
      (r.terminaisAbaixo ? ` (forçado com ${r.terminaisAbaixo} terminal(is) ativo(s) abaixo dela)` : ''),
  );
  console.log(
    `Versão mínima em vigor: ${r.minimaEfetiva ?? '(nenhuma)'}. A ativação de um caixa abaixo dela é recusada, e ` +
      'o caixa instalado abaixo dela avisa no login.',
  );
  return 0;
});
