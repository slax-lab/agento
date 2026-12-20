import { createRequire } from 'node:module';
import { buildSystem } from './build-system.mjs';
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { cp, readFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPlugin } from './verify-dsh.mjs';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const stage = 'build/dsh-package';
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
const engine = await build({
  entryPoints: ['src/engine.ts'],
  bundle: true,
  platform: 'node',
  format: 'iife',
  globalName: 'ACEngine',
  // The Claude session SDK uses createRequire(import.meta.url) under Node.
  define: { 'import.meta.url': '__filename' },
  target: 'node22',
  external: ['bufferutil', 'utf-8-validate'],
  write: false,
});
const wrapper = await readFile('scripts/engine-wrapper.cjs', 'utf8');
await writeFile(
  stage + '/engine.cjs',
  wrapper.replace('/* BUNDLE */', () => engine.outputFiles[0].text),
);
buildSystem(stage + '/system.node');
const mermaid = createRequire(import.meta.url).resolve('mermaid/package.json');
await cp(resolve(mermaid, '../dist/mermaid.min.js'), stage + '/mermaid.min.js');
await cp(resolve(mermaid, '../LICENSE'), stage + '/MERMAID-LICENSE');
await cp('manifest.json', stage + '/package.json');
for (const file of ['gateway.mjs', 'registry.mjs', 'runtime.mjs'])
  await cp('src/' + file, stage + '/' + file);
for (const file of ['cordis.patch.yml', 'README.md', 'README.zh-CN.md', 'icon.svg', 'locale'])
  await cp(file, stage + '/' + file, { recursive: true });
await cp('../../LICENSE', stage + '/LICENSE');
const claudeSDK = createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk');
await cp(resolve(claudeSDK, '../LICENSE.md'), stage + '/CLAUDE-SDK-LICENSE');
await build({
  entryPoints: ['src/host.mjs'],
  outfile: stage + '/host.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['./runtime.mjs'],
});
const clientBundle = await build({
  entryPoints: ['src/client.jsx'],
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  target: 'es2022',
  loader: { '.css': 'text', '.png': 'dataurl', '.svg': 'dataurl' },
  external: [
    'react',
    'react-dom',
    '@deepseek-ai/dsh-client-ui-primitives',
    '@deepseek-ai/dsh-client-ui-model-selection',
  ],
  write: false,
});
await writeFile(
  stage + '/client.js',
  'window.__ModuleLoader__.load({id:"dsh-agent-connect",factory(require){const module={exports:{}};const exports=module.exports;\n' +
    clientBundle.outputFiles[0].text +
    '\nreturn module.exports;}});\n',
);
await mkdir('release', { recursive: true });
const archive = execFileSync(
  'npm',
  ['pack', '--workspaces=false', '--silent', '--ignore-scripts', '--pack-destination', resolve('release')],
  {
    cwd: stage,
    encoding: 'utf8',
  },
).trim();
const path = resolve('release', archive);
try {
  await verifyPlugin(path);
} catch (error) {
  await rm(path, { force: true });
  throw error;
}
console.log(archive);
