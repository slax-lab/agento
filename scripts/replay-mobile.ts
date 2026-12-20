// Synthetic end-to-end JS replay. Includes serialization, consumer state and row
// projection. Network transport, native layout and GPU time are outside this test.
import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';
import { emptyConversation, type Turn } from '@agento/core/kimi';
import { ChatSync, applyChatPatch } from '@agento/transport/sync';
import { createTranscriptView } from '../apps/mobile/src/mobile/presentation';

export function replayMobile(count = 390, updates = 240) {
  const sender = new ChatSync(true);
  const render = createTranscriptView();
  const origin = emptyConversation();
  origin.turns = Array.from(
    { length: count },
    (_, ordinal): Turn => ({
      turn_id: 'turn' + ordinal,
      ordinal,
      status: ordinal === count - 1 ? 'running' : 'ended',
      items: [
        { type: 'user_message', item_id: 'u', text: '检查' },
        { type: 'tool_call', item_id: 't', output: 'x'.repeat(ordinal === count - 1 ? 200 * 1024 : 512) },
        { type: 'assistant_message', item_id: 'a', text: '结果' },
      ],
    }),
  );
  const first = JSON.stringify(sender.next(origin));
  let current = applyChatPatch(emptyConversation(), JSON.parse(first));
  let rows = render(current.turns);
  const times: number[] = [];
  let bytes = 0,
    changed = 0;
  const tail = origin.turns.at(-1)!;
  for (let i = 0; i < updates; i++) {
    const reply = tail.items.at(-1)!;
    tail.items[tail.items.length - 1] = { ...reply, text: reply.text + '，第' + i + '条' };
    const start = performance.now();
    const delta = JSON.stringify(sender.next(origin));
    current = applyChatPatch(current, JSON.parse(delta));
    const next = render(current.turns);
    times.push(performance.now() - start);
    bytes += Buffer.byteLength(delta);
    changed = Math.max(changed, next.filter((r, k) => r !== rows[k]).length);
    rows = next;
  }
  assert.deepEqual(current, origin);
  assert.equal(rows[0].items.at(-1)?.text, tail.items.at(-1)?.text);
  times.sort((a, b) => a - b);
  return {
    rows: rows.length,
    updates,
    firstBytes: Buffer.byteLength(first),
    deltaBytes: bytes,
    maxChangedRows: changed,
    p95JsMs: Number(times[Math.ceil(times.length * 0.95) - 1].toFixed(3)),
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(replayMobile());
