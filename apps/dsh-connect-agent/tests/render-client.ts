import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

// Compile the actual DSH client without a browser. The host supplies React.
export async function renderClient() {
  const require = createRequire(import.meta.url);
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL('../src/client.jsx', import.meta.url))],
    write: false, bundle: true, external: ['react', 'react-dom'], platform: 'node', format: 'cjs',
    loader: { '.css': 'text' },
  });
  const module = { exports: {} as any };
  compileFunction(outputFiles[0].text, ['module', 'require'])(module, require);
  return {
    client: module.exports,
    element: require('react').createElement,
    render: require('react-dom/server').renderToStaticMarkup,
  };
}
