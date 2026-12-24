import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { carregarConfiguracao, type Configuracao } from '../config/configuracao.js';
import { ArmazenamentoObjetos } from './armazenamento.js';

/** A configuração da VPS (banco-na-vps BV-B4): o RustFS pela rede interna, o host público só nas URLs assinadas. */
function config(extra: Partial<Configuracao['armazenamento']> = {}): Configuracao['armazenamento'] {
  return {
    endpoint: 'http://genesis-armazenamento:9000',
    regiao: 'us-east-1',
    bucket: 'genesis-arquivos',
    chaveAcesso: 'genesisteste',
    chaveSecreta: 'segredo-de-teste',
    estiloCaminho: true,
    endpointPublico: null,
    inatividadeMs: 120_000,
    ...extra,
  };
}

/** Assina com o objeto e devolve a URL como o SDK a escreve (`getSignedUrl` só calcula: nenhum pedido sai). */
async function assinarCru(c: Configuracao['armazenamento'], f: (a: ArmazenamentoObjetos) => Promise<string>) {
  const a = new ArmazenamentoObjetos(c);
  try {
    return await f(a);
  } finally {
    a.destruir();
  }
}

/** A mesma URL, já lida. */
async function assinar(c: Configuracao['armazenamento'], f: (a: ArmazenamentoObjetos) => Promise<string>) {
  return new URL(await assinarCru(c, f));
}

/** Um arquivo da configuração do nginx do ERP (apps/erp-web/nginx). */
function confNginx(nome: string) {
  return readFileSync(fileURLToPath(new URL(`../../../erp-web/nginx/${nome}`, import.meta.url)), 'utf8');
}

/** O `$request_uri` e o `$args` que o nginx vê para a URL (o pedido cru, como o navegador o manda). */
function pedidoCru(href: string) {
  const requestUri = href.slice(new URL(href).origin.length);
  const q = requestUri.indexOf('?');
  return { requestUri, args: q < 0 ? '' : requestUri.slice(q + 1) };
}

/**
 * Os blocos `map` de apps/erp-web/nginx/genesis.conf, avaliados como o nginx: primeiro a fonte exata, depois as
 * expressões `~` na ordem do arquivo (vale a primeira que casa), senão o `default`. O PCRE dos mapas usa só o que o
 * RegExp do JS lê igual (`(?:`, `[^&]*`, `\x5c`, `\.`).
 */
function mapasNginx() {
  const texto = confNginx('genesis.conf');
  type Mapa = { fonte: string; exatas: Map<string, string>; expressoes: [RegExp, string][]; padrao: string };
  const mapas = new Map<string, Mapa>();
  // Na configuração do nginx, dentro de aspas, só \" e \\ são escapes; o resto da barra invertida fica.
  const tirarAspas = (t: string) => (t.startsWith('"') ? t.slice(1, -1).replace(/\\(["\\])/g, '$1') : t);
  for (const [, fonte, nome, corpo] of texto.matchAll(/^map\s+("[^"]*"|\S+)\s+(\$\w+)\s*\{([^}]*)\}/gm)) {
    const mapa: Mapa = { fonte: tirarAspas(fonte!), exatas: new Map(), expressoes: [], padrao: '' };
    for (const linha of corpo!.split('\n')) {
      const m = /^\s*("(?:[^"\\]|\\.)*"|[^\s#]\S*)\s+(\S+);\s*$/.exec(linha);
      if (!m) continue;
      const chave = tirarAspas(m[1]!);
      if (m[1] === 'default') mapa.padrao = m[2]!;
      else if (chave.startsWith('~')) mapa.expressoes.push([new RegExp(chave.slice(1)), m[2]!]);
      else mapa.exatas.set(chave, m[2]!);
    }
    mapas.set(nome!, mapa);
  }
  // Os quatro da rota (arquivos.conf); se algum sumir ou mudar de nome, o teste tem de ser revisto.
  for (const nome of ['caminho', 'consulta', 'assinatura']) {
    expect(mapas.get(`$genesis_arquivos_${nome}`)?.expressoes.length, nome).toBeGreaterThan(0);
  }
  expect(mapas.get('$genesis_arquivos_aceito')?.exatas.get('111')).toBe('1');
  const avaliar = (variavel: string, requestUri: string, args: string): string => {
    const mapa = mapas.get(variavel);
    if (!mapa) throw new Error(`mapa ${variavel} não está no genesis.conf`);
    const fonte = mapa.fonte.replace(/\$\w+/g, (v) =>
      v === '$request_uri' ? requestUri : v === '$args' ? args : avaliar(v, requestUri, args),
    );
    return mapa.exatas.get(fonte) ?? mapa.expressoes.find(([re]) => re.test(fonte))?.[1] ?? mapa.padrao;
  };
  return { avaliar };
}

const CHAVE = 'emp/7/exportacoes/2026/12/0193f0aa-0000-7000-8000-000000000001.xlsx';
const publico = config({ endpointPublico: 'https://erp.exemplo.com.br' });

describe('ArmazenamentoObjetos: URLs assinadas (decisão 253)', () => {
  it('com o endpoint público, a URL de download leva o host público e o caminho /<bucket>/<chave>', async () => {
    const url = await assinar(config({ endpointPublico: 'https://erp.exemplo.com.br' }), (a) =>
      a.urlDownload(CHAVE, { nomeArquivo: 'Relatório de vendas.xlsx', validadeS: 600 }),
    );
    expect(url.protocol).toBe('https:');
    expect(url.host).toBe('erp.exemplo.com.br');
    expect(url.pathname).toBe(`/genesis-arquivos/${CHAVE}`);
    expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/);
    // A assinatura cobre só o host (o Traefik e o nginx do ERP o repassam igual ao RustFS) e vale pelo tempo pedido.
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('host');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('600');
    expect(url.searchParams.get('X-Amz-Credential')).toMatch(/^genesisteste\/\d{8}\/us-east-1\/s3\/aws4_request$/);
    expect(url.searchParams.get('response-content-disposition')).toBe(
      `attachment; filename*=UTF-8''${encodeURIComponent('Relatório de vendas.xlsx')}`,
    );
    // O endereço interno nunca vai para o navegador.
    expect(url.href).not.toContain('genesis-armazenamento');
  });

  it('a chave com espaço e acento vai codificada no caminho, sem trocar o host', async () => {
    const url = await assinar(config({ endpointPublico: 'https://erp.exemplo.com.br' }), (a) =>
      a.urlDownload('emp/7/xml/nota fiscal ção.xml'),
    );
    expect(url.host).toBe('erp.exemplo.com.br');
    expect(url.pathname).toBe('/genesis-arquivos/emp/7/xml/nota%20fiscal%20%C3%A7%C3%A3o.xml');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('900');
  });

  it('a URL de download passa pelos mapas do nginx do ERP (genesis.conf), que a levam ao RustFS', async () => {
    // Os mapas $genesis_arquivos_* de apps/erp-web/nginx/genesis.conf, lidos do arquivo e aplicados como o nginx
    // aplica: um parâmetro novo do SDK (uma atualização, outro modo de checksum) ou um nome tirado do mapa da
    // consulta respondem 404 na VPS sem chegar ao RustFS, e este teste quebra antes.
    const nginx = mapasNginx();
    const urls = [
      await assinarCru(publico, (a) => a.urlDownload(CHAVE)),
      await assinarCru(publico, (a) => a.urlDownload(CHAVE, { nomeArquivo: 'Relatório de vendas.xlsx', validadeS: 600 })),
      await assinarCru(publico, (a) => a.urlDownload('emp/7/xml/nota fiscal ção.xml', { nomeArquivo: 'Nota ção.xml' })),
      await assinarCru(publico, (a) => a.urlDownload('emp/7/produtos/0193f0aa-0000-7000-8000-000000000002.pdv_256.webp')),
    ];
    for (const href of urls) {
      const { requestUri, args } = pedidoCru(href);
      expect(nginx.avaliar('$genesis_arquivos_caminho', requestUri, args), requestUri).toBe('1');
      expect(nginx.avaliar('$genesis_arquivos_consulta', requestUri, args), args).toBe('1');
      expect(nginx.avaliar('$genesis_arquivos_assinatura', requestUri, args), args).toBe('1');
      expect(nginx.avaliar('$genesis_arquivos_aceito', requestUri, args), href).toBe('1');
      expect(new URL(href).searchParams.get('x-id')).toBe('GetObject');
    }
  });

  it('os mapas do nginx do ERP recusam o que não é o download assinado de um objeto (sem chegar ao RustFS)', async () => {
    // As recusas do ensaio real do BV-B4 (README de infra/producao), contra os mesmos mapas do genesis.conf.
    const nginx = mapasNginx();
    const { requestUri, args } = pedidoCru(await assinarCru(publico, (a) => a.urlDownload(CHAVE)));
    const caminho = requestUri.slice(0, requestUri.indexOf('?'));
    const assinatura = /(?:^|&)X-Amz-Signature=[^&]*/.exec(args)![0];
    const recusados: [string, string, string][] = [
      ['a raiz do bucket (a listagem)', '/genesis-arquivos/', args],
      ['a raiz com list-type=2', '/genesis-arquivos/', `list-type=2&${args}`],
      ['list-type no objeto', caminho, `${args}&list-type=2`],
      ['versioning sem "="', caminho, `${args}&versioning`],
      ['versioning com "="', caminho, `versioning=&${args}`],
      ['versioning codificado', caminho, `${args}&%76ersioning`],
      ['versionId', caminho, `${args}&versionId=abc`],
      ['acl', caminho, `${args}&acl=`],
      ['uploads', caminho, `${args}&uploads=`],
      ['sem consulta', caminho, ''],
      ['sem X-Amz-Signature', caminho, args.replace(assinatura, '')],
      ['X-Amz-Signature vazia', caminho, args.replace(/X-Amz-Signature=[^&]*/, 'X-Amz-Signature=')],
      ['segmento "/./"', caminho.replace('/exportacoes/', '/exportacoes/./'), args],
      ['segmento ".."', caminho.replace('/exportacoes/', '/exportacoes/../'), args],
      ['segmento oculto', caminho.replace('/exportacoes/', '/.exportacoes/'), args],
      ['ponto codificado', caminho.replace('/exportacoes/', '/%2e%2e/'), args],
      ['barra codificada', caminho.replace('/exportacoes/', '/exportacoes%2F'), args],
      ['barra invertida codificada', caminho.replace('/exportacoes/', '/exportacoes%5c'), args],
      ['barra invertida', caminho.replace('/exportacoes/', '/exportacoes\\'), args],
      ['NUL codificado', `${caminho}%00`, args],
      ['"//"', caminho.replace('/exportacoes/', '/exportacoes//'), args],
      ['outro prefixo', caminho.replace('/genesis-arquivos/', '/x/../genesis-arquivos/'), args],
    ];
    for (const [caso, c, a] of recusados) {
      expect(nginx.avaliar('$genesis_arquivos_aceito', a ? `${c}?${a}` : c, a), caso).toBe('0');
    }
  });

  it('a rota do nginx do ERP usa os mapas e nunca grava a consulta (a assinatura) nos logs', () => {
    const rota = confNginx('arquivos.conf').replace(/#.*$/gm, '');
    expect(rota).toMatch(/if \(\$genesis_arquivos_aceito = 0\) \{\s*return 404;/);
    // Cada location da rota (a sem barra, a dos objetos e a do 503): o log de acesso sem a consulta e o de erro só
    // em crit (a linha de erro do nginx traz o pedido inteiro).
    const locations = [...rota.matchAll(/^location\s+([^{]+)\{/gm)].map((m) => m[1]!.trim());
    expect(locations).toEqual(['= /genesis-arquivos', '^~ /genesis-arquivos/', '@genesis_arquivos_fora']);
    for (const bloco of rota.split(/^location\s+/m).slice(1)) {
      expect(bloco, bloco.slice(0, 40)).toMatch(/^\s*access_log\s+\S+\s+genesis_arquivos;/m);
      expect(bloco, bloco.slice(0, 40)).toMatch(/^\s*error_log\s+\S+\s+crit;/m);
    }
    const formato = /log_format\s+genesis_arquivos\s+([^;]+);/.exec(confNginx('genesis.conf'))?.[1];
    expect(formato).toContain('$uri');
    expect(formato).not.toMatch(/\$(?:request\b|request_uri|args|query_string|arg_|is_args)/);
  });

  it('o upload direto também assina com o host público', async () => {
    const url = await assinar(config({ endpointPublico: 'https://erp.exemplo.com.br' }), (a) =>
      a.urlUpload(CHAVE, 'application/vnd.ms-excel'),
    );
    expect(url.host).toBe('erp.exemplo.com.br');
    expect(url.pathname).toBe(`/genesis-arquivos/${CHAVE}`);
    expect(url.searchParams.get('x-id')).toBe('PutObject');
  });

  it('a mesma chave no mesmo instante assina diferente no host público e no interno (o host entra na assinatura)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-12-23T12:00:00Z'));
      const publico = await assinar(config({ endpointPublico: 'https://erp.exemplo.com.br' }), (a) =>
        a.urlDownload(CHAVE),
      );
      const interno = await assinar(config(), (a) => a.urlDownload(CHAVE));
      expect(publico.searchParams.get('X-Amz-Date')).toBe('20261223T120000Z');
      expect(interno.searchParams.get('X-Amz-Date')).toBe('20261223T120000Z');
      expect(publico.searchParams.get('X-Amz-Signature')).not.toBe(interno.searchParams.get('X-Amz-Signature'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('sem o endpoint público, tudo como antes: a URL leva o endpoint do armazenamento', async () => {
    const download = await assinar(config(), (a) => a.urlDownload(CHAVE));
    expect(download.origin).toBe('http://genesis-armazenamento:9000');
    expect(download.pathname).toBe(`/genesis-arquivos/${CHAVE}`);
    const upload = await assinar(config(), (a) => a.urlUpload(CHAVE, 'text/csv'));
    expect(upload.origin).toBe('http://genesis-armazenamento:9000');
  });

  it('da configuração lida do ambiente: a barra do fim sai e o host é o público', async () => {
    const c = carregarConfiguracao({
      ARMAZENAMENTO_ENDPOINT: 'http://genesis-armazenamento:9000',
      ARMAZENAMENTO_BUCKET: 'genesis-arquivos',
      ARMAZENAMENTO_ENDPOINT_PUBLICO: 'https://erp.exemplo.com.br/',
    });
    expect(c.armazenamento.endpointPublico).toBe('https://erp.exemplo.com.br');
    const url = await assinar(c.armazenamento, (a) => a.urlDownload(CHAVE));
    expect(url.host).toBe('erp.exemplo.com.br');
    expect(url.pathname).toBe(`/genesis-arquivos/${CHAVE}`);
  });
});
