import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import { mkdtemp, readFile, readdir, writeFile, rm, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Storage } from '../src/runtime/storage.mjs';
import { buildSystem } from '../scripts/build-system.mjs';

test('credentials survive host reload, reject substitution and never replace a lost key', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-vault-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const first = new Storage(dir);
  const reload = () => new Storage(dir).vault;
  first.vault.account('codex').saveJSON({ credential: 'test-only-value' });
  const store = join(dir, 'credentials-v1');
  const file = join(store, (await readdir(store)).find((f) => f.endsWith('.sealed'))!);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  const data = await readFile(file);
  assert.equal(data.includes('test-only-value'), false);
  assert.deepEqual(reload().account('codex').loadJSON(), { credential: 'test-only-value' });
  first.vault.account('kimi').saveJSON({ credential: 'two' });
  const other = join(
    store,
    (await readdir(store)).find((f) => f.endsWith('.sealed') && join(store, f) !== file)!,
  );
  await writeFile(other, data);
  assert.throws(() => reload().account('kimi').loadJSON());
  await rm(join(store, 'master.key'));
  assert.throws(() => reload().account('relay').saveJSON({}));
  assert.throws(() => reload().account('codex').loadJSON());
});

test(
  'in-process hardware key can sign Codex requests after reload and rejects arbitrary messages',
  { skip: process.platform !== 'darwin', timeout: 60000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'ac-device-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const lib = join(dir, 'system.node');
    buildSystem(lib);
    const handle = createRequire(import.meta.url)(lib);
    const system = (p: any) => {
      const result = JSON.parse(handle(JSON.stringify(p)));
      if (result.error) throw Error(result.error);
      return result;
    };
    const run = (p: any) => new Storage(dir).vault.device(p, system);
    let identity: any;
    try {
      identity = run({ operation: 'create' });
    } catch (e) {
      if (String(e).includes('不支持 Codex')) return t.skip('Secure Enclave unavailable');
      throw e;
    }
    const { keyId, publicKeySpkiDerBase64 } = identity;
    assert.deepEqual(run({ operation: 'get', keyId }), identity);
    const data = Buffer.from(
      JSON.stringify({ domain: 'codex-device-key-sign-payload/v1', payload: { challenge: 'fixture' } }),
    );
    const signed = run({ operation: 'sign', keyId, payload: data.toString('base64') }) as any;
    const key = createPublicKey({
      key: Buffer.from(publicKeySpkiDerBase64, 'base64'),
      type: 'spki',
      format: 'der',
    });
    assert.ok(verify('sha256', data, key, Buffer.from(signed.signatureDerBase64, 'base64')));
    assert.throws(() => run({ operation: 'sign', keyId, payload: 'e30=' }));
    run({ operation: 'delete', keyId });
    assert.throws(() => run({ operation: 'get', keyId }));
  },
);
