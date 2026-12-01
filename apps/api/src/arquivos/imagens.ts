/**
 * Conferência e variantes das imagens enviadas (F2-B43; SYNC 6.12; README da API › decisão 189), com o `sharp`
 * (libvips). A imagem é **decodificada de verdade** (o começo certo não basta: um PNG truncado ou um HTML com o
 * cabeçalho de PNG não passa) e a `pdv_256` sai em WebP de até 256 px no maior lado. O logotipo da loja também ganha a
 * `cupom_mono` (Fase 3, F3-B25; README da API › decisão 239): PNG de 1 bit para o cupom do caixa.
 *
 * O que protege o processo, que é de todas as empresas:
 * - **semáforo de concorrência 1** (`IMAGENS_CONCORRENCIA`, como o argon2 e a planilha da decisão 93) e uma thread
 *   do libvips por imagem (`sharp.concurrency(1)`), sem cache de operações (`sharp.cache(false)`): uma imagem por vez,
 *   com a memória dela só;
 * - **limite de pixels** antes de decodificar (`IMAGENS_LIMITE_PIXELS`, 36 MP): um PNG de 2 MB pode declarar
 *   100.000 × 100.000 pixels (a bomba de descompressão); o cabeçalho é lido primeiro (`metadata`, sem decodificar) e o
 *   `limitInputPixels` do sharp é a segunda barreira;
 * - **só os leitores de PNG, JPEG e WebP em memória** (`sharp.block`/`unblock`): SVG, TIFF, PDF, HEIF, GIF e os
 *   leitores de arquivo do libvips ficam bloqueados no processo inteiro, mesmo que um dia alguém chame o sharp com
 *   outra entrada.
 */
import sharp, { type Metadata } from 'sharp';
import {
  ALTURA_MAXIMA_CUPOM_MONO,
  LADO_VARIANTE_PDV,
  LARGURA_CUPOM_MONO,
  type TipoArquivo,
  type VarianteArquivo,
} from '@genesis/shared';
import { limiteDoAmbiente, Semaforo } from '../comum/limites-processo.js';

sharp.concurrency(1);
sharp.cache(false);
sharp.block({ operation: ['VipsForeignLoad'] });
sharp.unblock({
  operation: ['VipsForeignLoadPngBuffer', 'VipsForeignLoadJpegBuffer', 'VipsForeignLoadWebpBuffer'],
});

const semaforo = new Semaforo(limiteDoAmbiente('IMAGENS_CONCORRENCIA', 1));

/** Pixels de entrada aceitos (largura × altura): 36 MP cobre a foto do celular (12 a 24 MP) com folga. */
export const limitePixelsImagem = () => limiteDoAmbiente('IMAGENS_LIMITE_PIXELS', 36_000_000);

/** O formato que o libvips reconhece em cada tipo detectado pelos magic bytes. */
const FORMATO_SHARP: Partial<Record<TipoArquivo, string>> = { png: 'png', jpeg: 'jpeg', webp: 'webp' };

const MENSAGEM_INVALIDA = 'Não foi possível ler a imagem: o arquivo está corrompido ou não é uma imagem.';

export class ImagemRecusada extends Error {
  constructor(
    readonly motivo: 'invalida' | 'pixels',
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ImagemRecusada';
  }
}

export interface VarianteGerada {
  conteudo: Buffer;
  tipoMime: string;
  extensao: string;
  largura: number;
  altura: number;
}

export interface ImagemProcessada {
  largura: number;
  altura: number;
  variantes: Partial<Record<VarianteArquivo, VarianteGerada>>;
}

/**
 * Confere a imagem e gera as variantes pedidas (a `pdv_256` e, no logotipo da loja, a `cupom_mono`), uma imagem por
 * vez no processo. A orientação do EXIF é aplicada na variante (a foto do celular sai em pé); a variante não leva
 * metadados (o EXIF, com o GPS, fica só no original).
 */
export function processarImagem(
  conteudo: Buffer,
  tipo: TipoArquivo,
  variantes: readonly VarianteArquivo[],
): Promise<ImagemProcessada> {
  return semaforo.executar(async () => {
    const limite = limitePixelsImagem();
    const opcoes = { limitInputPixels: limite, failOn: 'error' as const };
    let meta: Metadata;
    try {
      // Só o cabeçalho (nada é decodificado): sem o limite aqui, para a mensagem dizer o tamanho da imagem recusada.
      meta = await sharp(conteudo, { ...opcoes, limitInputPixels: false }).metadata();
    } catch {
      throw new ImagemRecusada('invalida', MENSAGEM_INVALIDA);
    }
    if (meta.format !== FORMATO_SHARP[tipo] || !meta.width || !meta.height)
      throw new ImagemRecusada('invalida', MENSAGEM_INVALIDA);
    const paginas = meta.pages ?? 1;
    if (meta.width * meta.height > limite || paginas > 1)
      throw new ImagemRecusada(
        'pixels',
        `A imagem tem ${meta.width} × ${meta.height} pixels${paginas > 1 ? ' e várias páginas (animação)' : ''}: ` +
          `envie uma imagem simples de até ${Math.floor(limite / 1_000_000)} megapixels.`,
      );
    const geradas: ImagemProcessada['variantes'] = {};
    for (const v of variantes) {
      try {
        geradas[v] =
          v === 'pdv_256' ? await variantePdv(conteudo, opcoes) : await varianteCupomMono(conteudo, opcoes);
      } catch {
        throw new ImagemRecusada('invalida', MENSAGEM_INVALIDA);
      }
    }
    return { largura: meta.width, altura: meta.height, variantes: geradas };
  });
}

type OpcoesEntrada = { limitInputPixels: number; failOn: 'error' };

/** A `pdv_256`: WebP de até 256 px no maior lado, sem ampliar, com o EXIF girado e sem metadados. */
async function variantePdv(conteudo: Buffer, opcoes: OpcoesEntrada): Promise<VarianteGerada> {
  const { data, info } = await sharp(conteudo, opcoes)
    .autoOrient()
    .resize(LADO_VARIANTE_PDV, LADO_VARIANTE_PDV, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 80, effort: 4 })
    .toBuffer({ resolveWithObject: true });
  return {
    conteudo: data,
    tipoMime: 'image/webp',
    extensao: 'webp',
    largura: info.width,
    altura: info.height,
  };
}

/** O limiar do preto e branco da `cupom_mono`: o cinza mais escuro que a metade vira preto. */
export const LIMIAR_CUPOM_MONO = 128;

/**
 * A `cupom_mono` (SYNC 6.12; F3-B25): o logotipo da loja como o caixa imprime na térmica (imagem raster de 1 bit,
 * `GS v 0`). A transparência vira **branco** (o papel), o resto vai para cinza e corta no
 * {@link LIMIAR_CUPOM_MONO} (sem pontilhado: o logotipo é traço e texto, que o pontilhado borraria), em até
 * {@link LARGURA_CUPOM_MONO} × {@link ALTURA_MAXIMA_CUPOM_MONO} px sem ampliar. Sai em PNG de paleta com 2 cores e 1
 * bit por ponto (as duas cores são o preto e o branco), sem EXIF, com a compressão máxima (o logotipo tem poucos KB).
 */
async function varianteCupomMono(conteudo: Buffer, opcoes: OpcoesEntrada): Promise<VarianteGerada> {
  const { data, info } = await sharp(conteudo, opcoes)
    .autoOrient()
    .flatten({ background: '#ffffff' })
    .resize(LARGURA_CUPOM_MONO, ALTURA_MAXIMA_CUPOM_MONO, { fit: 'inside', withoutEnlargement: true })
    .greyscale()
    .threshold(LIMIAR_CUPOM_MONO)
    .png({ palette: true, colours: 2, dither: 0, compressionLevel: 9 })
    .toBuffer({ resolveWithObject: true });
  return { conteudo: data, tipoMime: 'image/png', extensao: 'png', largura: info.width, altura: info.height };
}
