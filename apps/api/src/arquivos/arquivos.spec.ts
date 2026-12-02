import { readFileSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { imagemTeste, logotipoInventado, pngBomba } from '../../test/fixtures/imagens.js';
import { chaveArquivo, chaveVariante } from '../infra/armazenamento.js';
import { nomeOriginalSeguro } from './arquivos.js';
import { ImagemRecusada, processarImagem } from './imagens.js';

describe('nomes e chaves do envio (F2-B43)', () => {
  it('o nome do cliente perde as pastas e os caracteres de controle', () => {
    expect(nomeOriginalSeguro('../../etc/passwd')).toBe('passwd');
    expect(nomeOriginalSeguro('C:\\fotos\\garrafa\u0007.jpg')).toBe('garrafa.jpg');
    expect(nomeOriginalSeguro('   ')).toBe('arquivo');
    expect(nomeOriginalSeguro('a'.repeat(400))).toHaveLength(255);
  });

  it('a chave da variante fica ao lado da do original, gerada pelo servidor', () => {
    const chave = chaveArquivo(12, 'foto_produto', 'jpg', new Date('2026-11-11T12:00:00Z'));
    expect(chave).toMatch(/^emp\/12\/foto_produto\/2026\/11\/[0-9a-f-]{36}\.jpg$/);
    expect(chaveVariante(chave, 'pdv_256', 'webp')).toBe(chave.replace(/\.jpg$/, '.pdv_256.webp'));
    expect(chaveVariante('emp/1/x/a.png', '../pdv', '../webp')).toBe('emp/1/x/a.pdv.webp');
  });
});

describe('processarImagem', () => {
  it('gera a pdv_256 em WebP sem ampliar, com a orientação do EXIF aplicada', async () => {
    const r = await processarImagem(await imagemTeste(1000, 500, 'png'), 'png', ['pdv_256']);
    expect([r.largura, r.altura]).toEqual([1000, 500]);
    expect(r.variantes.pdv_256).toMatchObject({ tipoMime: 'image/webp', largura: 256, altura: 128 });
    // JPEG de 400 × 200 marcado com a orientação 6 (girar 90°): a variante sai em pé, 128 × 256.
    const deitada = await sharp(await imagemTeste(400, 200, 'jpeg'))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const g = await processarImagem(deitada, 'jpeg', ['pdv_256']);
    expect(g.variantes.pdv_256).toMatchObject({ largura: 128, altura: 256 });
    const pequena = await processarImagem(await imagemTeste(40, 30, 'webp'), 'webp', ['pdv_256']);
    expect(pequena.variantes.pdv_256).toMatchObject({ largura: 40, altura: 30 });
  });

  it('gera a cupom_mono do logotipo: PNG de 1 bit, até 576 × 288 sem ampliar, a transparência em branco', async () => {
    // Um logotipo inventado, pixel a pixel (o leitor de SVG está bloqueado no processo): retângulo cinza-escuro sobre
    // fundo transparente (PNG com alfa).
    const bruto = Buffer.alloc(1200 * 400 * 4);
    for (let y = 100; y < 300; y++)
      for (let x = 200; x < 1000; x++) bruto.set([0x20, 0x20, 0x20, 255], (y * 1200 + x) * 4);
    const png = await sharp(bruto, { raw: { width: 1200, height: 400, channels: 4 } })
      .png()
      .toBuffer();
    const r = await processarImagem(png, 'png', ['pdv_256', 'cupom_mono']);
    const v = r.variantes.cupom_mono!;
    expect(v).toMatchObject({ tipoMime: 'image/png', extensao: 'png', largura: 576, altura: 192 });
    // IHDR: largura, altura, profundidade 1 e paleta (tipo de cor 3), sem entrelaçamento.
    expect(v.conteudo.readUInt32BE(16)).toBe(576);
    expect(v.conteudo.readUInt32BE(20)).toBe(192);
    expect([v.conteudo[24], v.conteudo[25], v.conteudo[28]]).toEqual([1, 3, 0]);
    // Só preto e branco: o fundo transparente vira branco (o papel) e o retângulo, preto.
    const { data, info } = await sharp(v.conteudo).greyscale().raw().toBuffer({ resolveWithObject: true });
    expect(new Set(data)).toEqual(new Set([0, 255]));
    expect(data[0]).toBe(255);
    expect(data[Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)]).toBe(0);
    expect(r.variantes.pdv_256).toMatchObject({ tipoMime: 'image/webp' });

    // A imagem alta cabe em 288 de altura; a pequena não é ampliada.
    const alta = await processarImagem(await imagemTeste(300, 900, 'jpeg'), 'jpeg', ['cupom_mono']);
    expect(alta.variantes.cupom_mono).toMatchObject({ largura: 96, altura: 288 });
    const pequena = await processarImagem(await imagemTeste(120, 40, 'webp'), 'webp', ['cupom_mono']);
    expect(pequena.variantes.cupom_mono).toMatchObject({ largura: 120, altura: 40 });
    expect(pequena.variantes.pdv_256).toBeUndefined();
  });

  it('a fixture do logotipo que o PDV lê é a saída da cupom_mono (os mesmos pontos, linha a linha)', async () => {
    // packages/shared/testes/imagens: o PNG da `cupom_mono` do logotipo inventado e os pontos dele em hexadecimal (o
    // formato do `GS v 0`, 1 = preto), que o `LogotipoCupomTests` do PDV compara com o que o leitor de PNG dele lê. Se o
    // sharp mudar a saída, gere os dois de novo pelo `processarImagem(await logotipoInventado(), 'png', ['cupom_mono'])`.
    const pasta = new URL('../../../../packages/shared/testes/imagens/', import.meta.url);
    const fixture = readFileSync(new URL('logotipo.cupom_mono.png', pasta));
    const esperado = readFileSync(new URL('logotipo.cupom_mono.pontos.txt', pasta), 'utf8')
      .trimEnd()
      .split('\n');
    const pontos = async (png: Buffer) => {
      const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
      const linhas: string[] = [];
      for (let y = 0; y < info.height; y++) {
        const b = Buffer.alloc(Math.ceil(info.width / 8));
        for (let x = 0; x < info.width; x++)
          if (data[y * info.width + x] === 0) b[x >> 3]! |= 0x80 >> (x & 7);
        linhas.push(b.toString('hex'));
      }
      return linhas;
    };
    const r = await processarImagem(await logotipoInventado(), 'png', ['cupom_mono']);
    expect(r.variantes.cupom_mono).toMatchObject({ largura: 576, altura: 216 });
    expect(await pontos(r.variantes.cupom_mono!.conteudo)).toEqual(esperado);
    expect(await pontos(fixture)).toEqual(esperado);
  });

  it('recusa a bomba pelo cabeçalho, o formato trocado e o conteúdo que não decodifica', async () => {
    await expect(processarImagem(pngBomba(), 'png', ['pdv_256'])).rejects.toMatchObject({ motivo: 'pixels' });
    const png = await imagemTeste(20, 20, 'png');
    // O começo diz JPEG, o conteúdo é PNG: o formato que o libvips vê precisa ser o detectado.
    await expect(processarImagem(png, 'jpeg', ['pdv_256'])).rejects.toBeInstanceOf(ImagemRecusada);
    await expect(processarImagem(png.subarray(0, 60), 'png', ['pdv_256'])).rejects.toMatchObject({
      motivo: 'invalida',
    });
  });

  it('o SVG não decodifica nem chamando o sharp direto (leitores bloqueados no processo)', async () => {
    await expect(
      sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>')).png().toBuffer(),
    ).rejects.toThrow();
  });
});
