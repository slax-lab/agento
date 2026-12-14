import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export function buildSystem(out) {
  // Tests and packaging can compile in parallel, even from different workspaces.
  const dir = mkdtempSync(resolve(tmpdir(), 'agento-system-'));
  try {
    compile(dir, out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function compile(dir, out) {
  const source = fileURLToPath(new URL('../system/', import.meta.url));
  const include = process.env.NODE_INCLUDE_DIR || resolve(dirname(process.execPath), '../include/node');
  const inputs = ['arm64', 'x86_64'].map((arch) => {
    const obj = dir + '/' + arch + '.o',
      lib = dir + '/' + arch + '.node';
    const target = ['-target', arch + '-apple-macos14.0'];
    const run = (command, ...args) =>
      execFileSync('xcrun', [command, ...target, ...args], { stdio: 'inherit' });
    run('clang', '-I' + include, '-DNAPI_VERSION=8', '-O2', '-c', resolve(source, 'bridge.c'), '-o', obj);
    run(
      'swiftc',
      '-parse-as-library',
      '-Osize',
      '-emit-library',
      resolve(source, 'Apple.swift'),
      obj,
      '-Xlinker',
      '-undefined',
      '-Xlinker',
      'dynamic_lookup',
      '-o',
      lib,
    );
    return lib;
  });
  execFileSync('lipo', ['-create', ...inputs, '-output', out]);
  execFileSync('codesign', ['--force', '--sign', '-', '--timestamp=none', out]);
}
