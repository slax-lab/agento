import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseSSE } from '@agento/core/qoder';
import { Cookies, eventLines, Qoder, checkedPath } from '../src/runtime/qoder.mjs';
import { Vault } from '../src/runtime/storage.mjs';

test('Qoder UTF-8 SSE events survive split characters, multiline data and CR boundaries', async () => {
  const input = Buffer.from(
    '\uFEFFdata: {"text":"你好"}\r\n\r\n: heartbeat\n\ndata: {"n":\ndata: 2}\n\ndata: {"n":3}\r\rdata: {"incomplete":true}\n',
  );
  for (const step of [1, 3, 11, input.length]) {
    const chunks = [];
    for (let i = 0; i < input.length; i += step) chunks.push(input.subarray(i, i + step));
    const carry = { buffer: '' },
      out = [];
    for await (const chunk of eventLines(chunks)) out.push(...parseSSE(chunk, carry));
    assert.deepEqual(out, [{ text: '你好' }, { n: 2 }, { n: 3 }]);
  }
});
test('Qoder rejects stale cookies, untrusted paths and persisted mobile device identifiers', () => {
  const url = checkedPath('/api/v1/me'),
    jar = new Cookies();
  jar.receive(url, ['test=one; Path=/; Secure', 'qoder_mobile_device_id=id; Path=/'], []);
  const sent = jar.entries.slice();
  jar.receive(url, ['test=two; Path=/'], sent);
  jar.receive(url, ['test=old; Path=/'], sent);
  assert.equal(jar.header(url), 'test=two');
  jar.receive(url, ['test=; Max-Age=0; Path=/'], jar.entries.slice());
  assert.equal(jar.header(url), '');
  assert.throws(() => checkedPath('/api/v1/../other'));
  assert.throws(() => checkedPath('//example.org/'));
});
test('Qoder keeps rotated login between plugin activations and logout clears it', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'ac-qoder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sent: string[] = [];
  const client = () =>
    new Qoder(
      new Vault(root),
      () => assert.fail('unexpected login'),
      new AbortController().signal,
      async (_, init) => {
        sent.push(new Headers(init?.headers).get('Cookie') || '');
        return new Response('{}', { headers: { 'set-cookie': 'saved=rotated; Secure; Path=/' } });
      },
    );
  const p = { method: 'GET', path: '/api/v1/me' };
  await client().request(p);
  await client().request(p);
  client().logout();
  await client().request(p);
  assert.deepEqual(sent, ['', 'saved=rotated', '']);
});
