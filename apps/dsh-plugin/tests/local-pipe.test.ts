import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lineReader, responseId } from '../src/runtime/local.mjs';
import { StdioRPC, shrinking, tooLarge } from '@agento/core/stdio';

test('an oversized Agent reply fails only its own request and later replies still arrive', () => {
  const seen: any[] = [];
  const read = lineReader((v: any) => seen.push(v), 64);
  read('{"jsonrpc":"2.0","method":"note","params":{}}\n{"id":7,"result":"');
  read('x'.repeat(200));
  read('x".repeat"}\n{"id":8,"result":1}\n');
  read('{"id":9,"result":"' + 'y'.repeat(100) + '"}\n{"id":10,"result":2}\n');
  assert.deepEqual(seen.map(v => [v.id, v.result ?? v.error?.data?.details ?? v.method]), [
    [undefined, 'note'], [7, 'response_too_large'], [8, 1], [9, 'response_too_large'], [10, 2],
  ]);
  assert.equal(responseId('{"jsonrpc":"2.0","id":"a-1","result":'), 'a-1');
  assert.equal(responseId('{"method":"x","params":{"id":3}}'), undefined);
});

test('a too-large page is read again with fewer entries, and other errors stay errors', async () => {
  let transport: any;
  const rpc = new StdioRPC(transport = { write: async (m: any) => { queueMicrotask(() => transport.onMessage(
    m.params.limit > 3 ? { id: m.id, error: { message: 'big', data: { details: 'response_too_large' } } } : { id: m.id, result: m.params.limit }
  )); }, close() {} });
  assert.equal(await shrinking(limit => rpc.rpc('thread/turns/list', { limit }), 12), 3);
  await assert.rejects(shrinking(async () => { throw Object.assign(Error('x'), { tooLarge: true }); }, 1), (e: unknown) => tooLarge(e));
  await assert.rejects(shrinking(async () => { throw Error('other'); }, 8), /other/);
  assert.equal(rpc.isClosed, false);
});
