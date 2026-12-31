import { useMemo } from 'react';
import { encode } from 'uqr';

/**
 * O QR code de um texto (o PIX copia e cola da parcela, ERP 14.5; README do ERP › decisão 142), desenhado como SVG a
 * partir da matriz do `uqr` (sem HTML injetado nem imagem externa). A borda de 4 módulos é a zona de silêncio que os
 * leitores esperam; a correção de erro média (M) é a dos apps de banco.
 */
export function QrCode({
  texto,
  tamanho = 180,
  rotulo,
}: {
  texto: string;
  tamanho?: number;
  rotulo: string;
}) {
  const caminho = useMemo(() => {
    const { data } = encode(texto, { ecc: 'M', border: 4 });
    // Um retângulo por trecho preto de cada linha: o SVG fica pequeno mesmo no PIX de 200+ caracteres.
    const partes: string[] = [];
    data.forEach((linha, y) => {
      let x = 0;
      while (x < linha.length) {
        if (!linha[x]) {
          x++;
          continue;
        }
        const inicio = x;
        while (x < linha.length && linha[x]) x++;
        partes.push(`M${inicio} ${y}h${x - inicio}v1h-${x - inicio}z`);
      }
    });
    return { d: partes.join(''), lado: data.length };
  }, [texto]);
  return (
    <svg
      role="img"
      aria-label={rotulo}
      width={tamanho}
      height={tamanho}
      viewBox={`0 0 ${caminho.lado} ${caminho.lado}`}
      shapeRendering="crispEdges"
      style={{ background: '#fff' }}
    >
      <path d={caminho.d} fill="#000" />
    </svg>
  );
}
