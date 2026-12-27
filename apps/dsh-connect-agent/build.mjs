import { build } from 'esbuild';
import { verifyDshRange } from '../../scripts/dsh-compat.mjs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const dir = 'build/package';
await rm(dir, { recursive: true, force: true });
await mkdir(dir, { recursive: true });
await mkdir('release', { recursive: true });
const meta = JSON.parse(await readFile('manifest.json'));
verifyDshRange(meta.engines.dsh, meta.name);
for (const f of ['README.md', 'README.zh-CN.md', 'locale', 'icon.svg', 'cordis.patch.yml'])
  await cp(f, dir + '/' + f, { recursive: true });
await cp('../../LICENSE', dir + '/LICENSE');
await cp('manifest.json', dir + '/package.json');
await build({
  entryPoints: ['src/host.mjs'],
  outfile: dir + '/host.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
});
const app = await build({
  entryPoints: ['src/client.jsx'],
  write: false,
  platform: 'browser',
  bundle: true,
  format: 'cjs',
  target: 'es2022',
  loader: { '.css': 'text' },
  external: ['react', 'react-dom'],
  minify: true,
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
});
// Distribute licenses for the components that actually made it into the plugin.
const notices = new Map();
for (const [file, contribution] of Object.entries(Object.values(app.metafile.outputs)[0].inputs)) {
  if (!file.includes('node_modules/') || !contribution.bytesInOutput) continue;
  const root = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1];
  if (!root || notices.has(root)) continue;
  const pkg = JSON.parse(await readFile(root + '/package.json'));
  const license = await readFile(root + '/LICENSE', 'utf8').catch(() =>
    readFile(root + '/LICENSE.md', 'utf8'),
  );
  notices.set(root, pkg.name + ' ' + pkg.version + '\n' + license);
}
await writeFile(dir + '/THIRD-PARTY-NOTICES.txt', [...notices.values()].join('\n\n'));
await writeFile(
  dir + '/client.js',
  'window.__ModuleLoader__.load({id:' +
    JSON.stringify(meta.name) +
    ',factory(require){const module={exports:{}};const exports=module.exports;\n' +
    app.outputFiles[0].text +
    '\nreturn module.exports;}});\n',
);
execFileSync(
  'npm',
  ['pack', '--workspaces=false', '--ignore-scripts', '--pack-destination', resolve('release')],
  { cwd: dir, stdio: 'inherit' },
);
