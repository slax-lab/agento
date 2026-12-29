import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, stat, writeFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { signAndroid } from '../../scripts/android-release.mjs';
import { buildLocal } from '../../scripts/mobile-local.mjs';
test('mobile local build has one cross-platform lock and cleans before continuing, even after a delivery failure', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'mobile-test-'));
  t.after(() => rm(home, { recursive: true }));
  const events: string[] = [];
  const argv: [string, string, string, ...string[]] = [
    'all',
    '--',
    'deliver',
    '{platform}',
    '{artifact}',
  ];
  let prior = '';
  const invoke = async (program: string, args: string[], env: any) => {
    if (program === 'npx') {
      assert.ok(args.includes('--local'));
      await assert.rejects(buildLocal(argv, invoke, home), /不能并发/);
      if (prior) await assert.rejects(stat(prior), { code: 'ENOENT' });
      events.push(args[args.indexOf('--platform') + 1]);
      prior = env.GRADLE_USER_HOME;
      await writeFile(args.at(-1)!, 'fixture');
    } else {
      assert.equal(program, 'deliver');
      assert.ok((await stat(args[1])).size);
      events.push('deliver');
      if (args[0] === 'android') throw Error('delivery failed');
    }
  };
  await assert.rejects(
    buildLocal(argv, invoke, home, async (apk) => {
      assert.ok(apk.endsWith('.apk'));
      events.push('sign');
    }),
    /delivery failed/,
  );
  assert.deepEqual(events, ['ios', 'deliver', 'android', 'sign', 'deliver']);
  await assert.rejects(stat(prior), { code: 'ENOENT' });
  assert.deepEqual(await readdir(home), []);
});

test('release signing blocks delivery when the certificate differs', async () => {
  const env = { AGENTO_ANDROID_KEYSTORE: 'package.json' };
  const fake = async () => ({ stdout: 'Signer #1 certificate SHA-256 digest: ' + '0'.repeat(64) });
  await assert.rejects(signAndroid('fixture.apk', env, fake), /does not match/);
});

test('release verification accepts matching Android build tools 36 and 37 signer labels', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'agento-sign-test-'));
  t.after(() => rm(dir, { recursive: true }));
  const digest = '5bb6a5f1cbb4752ab0b3d321ec76656d56dbeb161e50617553afd698193c60d8';
  const apk = join(dir, 'fixture.apk');
  const env = { AGENTO_ANDROID_KEYSTORE: 'package.json' };
  for (const label of ['Signer #1', 'V3.0 Signer:']) {
    const fake = async (_program: string, args: string[]) => {
      if (args[0] === 'sign') await writeFile(args[args.indexOf('--out') + 1], 'signed');
      return { stdout: label + ' certificate SHA-256 digest: ' + digest + '\n' };
    };
    await signAndroid(apk, env, fake);
    assert.equal((await stat(apk)).size, 6);
  }
});

test('an Android seed and init script are copied into the build’s own Gradle home only', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'mobile-test-'));
  t.after(() => rm(home, { recursive: true }));
  const script = join(home, 'mirror.gradle');
  await writeFile(script, '// mirror');
  const seed = join(home, 'seed');
  await mkdir(join(seed, 'wrapper', 'dists'), { recursive: true });
  await writeFile(join(seed, 'wrapper', 'dists', 'ok'), 'dist');
  const saved = [process.env.AGENTO_GRADLE_INIT, process.env.AGENTO_GRADLE_SEED];
  process.env.AGENTO_GRADLE_INIT = script;
  process.env.AGENTO_GRADLE_SEED = seed;
  t.after(() => {
    for (const [i, k] of ['AGENTO_GRADLE_INIT', 'AGENTO_GRADLE_SEED'].entries())
      if (saved[i] === undefined) delete process.env[k];
      else process.env[k] = saved[i];
  });
  const seen: string[] = [];
  const invoke = async (program: string, args: string[], env: any) => {
    if (program !== 'npx') return;
    seen.push(await readFile(join(env.GRADLE_USER_HOME, 'wrapper', 'dists', 'ok'), 'utf8'));
    seen.push(await readFile(join(env.GRADLE_USER_HOME, 'init.d', 'agento.gradle'), 'utf8'));
    await writeFile(args.at(-1)!, 'fixture');
  };
  await buildLocal(['android', '--', 'deliver', '{artifact}'], invoke, home, async () => {});
  assert.deepEqual(seen, ['dist', '// mirror']);
  await readFile(join(seed, 'wrapper', 'dists', 'ok'));
});
