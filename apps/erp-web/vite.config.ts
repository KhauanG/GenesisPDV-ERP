import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import { configDefaults, defineConfig } from 'vitest/config';

/**
 * O editor dos templates (Tiptap/ProseMirror, F3-B55) só abre em Configurações: fica fora dos grupos de bibliotecas e vai
 * no arquivo baixado sob demanda com o `EditorHtmlTemplate` (README › decisão 127). Um grupo próprio puxaria junto o
 * React e o Mantine de que ele depende, e o arquivo entraria na abertura do ERP.
 */
const EDITOR = String.raw`tiptap|@mantine[\\/]tiptap|@tiptap|prosemirror-|orderedmap|rope-sequence|w3c-keyname|linkifyjs`;

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const api = env.VITE_API_PROXY ?? 'http://localhost:3000';
  return {
    plugins: [react()],
    server: {
      port: Number(env.VITE_PORTA ?? 5173),
      strictPort: true,
      // Mesmo domínio no navegador: o cookie de refresh (SameSite=Strict, caminho /api/auth) funciona sem CORS.
      proxy: {
        '/api': { target: api, changeOrigin: false },
        '/saude': { target: api, changeOrigin: false },
      },
    },
    preview: {
      port: Number(env.VITE_PORTA_PREVIEW ?? 4173),
      strictPort: true,
      proxy: { '/api': { target: api }, '/saude': { target: api } },
    },
    build: {
      rolldownOptions: {
        output: {
          // Bibliotecas mudam pouco: ficam em arquivos próprios e o navegador as mantém em cache entre versões.
          codeSplitting: {
            groups: [
              {
                name: 'react',
                test: /node_modules[\\/](react|react-dom|react-router|scheduler)[\\/]/,
                priority: 3,
              },
              {
                name: 'mantine',
                test: new RegExp(`node_modules[\\\\/]@mantine[\\\\/](?!${EDITOR})`),
                priority: 2,
              },
              // O `.pnpm` fica de fora para o teste valer no último `node_modules` do caminho (o do pacote).
              { name: 'vendor', test: new RegExp(`node_modules[\\\\/](?!\\.pnpm|${EDITOR})`), priority: 1 },
            ],
          },
        },
      },
    },
    define: {
      __VERSAO_ERP__: JSON.stringify(
        (JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string })
          .version,
      ),
    },
    test: {
      environment: 'jsdom',
      setupFiles: ['./src/teste/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      exclude: [...configDefaults.exclude],
      css: false,
    },
  };
});
