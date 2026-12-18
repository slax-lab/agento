import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

// Match the host's prerelease handling. Test the packed manifest as well as
// the source so a release cannot drop either supported DSH line by accident.
export function verifyDshRange(range) {
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.1', '0.3.0']) {
    assert.ok(semver.satisfies(version, range, { includePrerelease: true }), 'Missing DSH ' + version);
  }
  for (const version of ['0.2.2-rc.4', '0.3.0-alpha.1', '0.4.0-rc.1']) {
    assert.ok(!semver.satisfies(version, range, { includePrerelease: true }), 'Untested DSH ' + version);
  }
}

// Check the packed archive, including the in-process system library.
// Signing or compiling on the consumer's machine is never an installation step.
export async function verifyPlugin(archive) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-package-'));
  try {
    execFileSync('tar', ['-xzf', archive, '-C', dir]);
    const root = join(dir, 'package');
    const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    assert.equal(manifest.name, 'dsh-agent-connect');
    assert.match(manifest.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
    assert.equal(manifest.dsh.bundle.patch, './cordis.patch.yml');
    verifyDshRange(manifest.engines.dsh);
    assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');
    assert.equal(manifest.icon, './icon.svg');
    for (const doc of ['README.md', 'README.zh-CN.md', 'mermaid.min.js', 'MERMAID-LICENSE']) await access(join(root, doc));
    assert.ok((await readFile(join(root, manifest.icon))).length <= 256 * 1024);
    for (const locale of ['en', 'zh']) {
      const { meta } = JSON.parse(await readFile(join(root, 'locale', locale + '.json'), 'utf8'));
      assert.ok(meta.title && meta.description);
    }
    for (const path of [manifest.main, ...Object.values(manifest.exports)]) {
      if (!path.includes('*')) await access(join(root, path));
    }
    assert.deepEqual(manifest.os, ['darwin']);
    assert.deepEqual(manifest.cpu.toSorted(), ['arm64', 'x64']);
    assert.equal(manifest.scripts, undefined);
    for (const filename of await readdir(root, { recursive: true })) {
      assert.doesNotMatch(filename, /\.(?:mobileprovision|provisionprofile|p12|pem|key|swift|rb)$/i);
      assert.doesNotMatch(filename, /\.app(?:\/|$)|worker\.mjs|dsh-remote-client|\.exe$/i);
    }
    for (const file of ['runtime.mjs', 'engine.cjs', 'host.mjs']) {
      assert.doesNotMatch(
        await readFile(join(root, file), 'utf8'),
        /DSHWorker|nativeRequest\(|__nativeComplete/,
      );
    }
    const binary = join(root, 'system.node');
    assert.equal((await readFile(binary)).includes(homedir() + '/'), false, 'Remove local build paths');
    const archs = execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim().split(/\s+/);
    assert.deepEqual(archs.sort(), ['arm64', 'x86_64']);
    execFileSync('codesign', ['--verify', '--strict', '--all-architectures', binary]);
    for (const arch of archs) {
      const frameworks = execFileSync('otool', ['-arch', arch, '-L', binary], { encoding: 'utf8' });
      assert.doesNotMatch(frameworks, /\/(?:WebKit|AppKit)\.framework\//, 'Device signing must stay headless');
      const symbols = execFileSync('nm', ['-arch', arch, '-u', binary], { encoding: 'utf8' });
      assert.doesNotMatch(
        symbols,
        /_SecItem(?:Add|Update|Delete|CopyMatching)|_SecKeychain/,
        'System library must not access Keychain',
      );
      const entitlements = execFileSync('codesign', ['-d', '--arch', arch, '--entitlements', '-', binary], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      assert.equal(entitlements.length, 0, 'The system library must have no restricted entitlements');
    }
    const home = join(root, 'smoke');
    execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./check-dsh-runtime.mjs', import.meta.url)), root],
      {
        env: {
          HOME: home,
          CFFIXED_USER_HOME: home,
          DSH_HOME: join(home, '.dsh'),
          CODEX_HOME: join(home, '.codex'),
          PATH: '/usr/bin:/bin',
        },
        stdio: 'inherit',
        timeout: 20000,
      },
    );
    console.log(`Verified ${manifest.name} ${manifest.version} (${archs.join(', ')})`);
    return manifest;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
