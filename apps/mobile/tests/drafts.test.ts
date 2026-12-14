import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DraftStore } from '../src/relay/drafts';

test('draft store keeps per-chat text, notifies once per change and ignores no-ops', () => {
  const store = new DraftStore(); let notified = 0; const stop = store.subscribe(() => notified++);
  store.set(values => ({ ...values, a: '草稿测试 draft' }));
  store.set(values => ({ ...values, b: 'other' }));
  assert.equal(store.get('a'), '草稿测试 draft'); assert.equal(store.get('b'), 'other'); assert.equal(store.get('missing'), '');
  assert.equal(notified, 2);
  store.set(values => values); assert.equal(notified, 2);
  store.clear(); assert.equal(store.get('a'), ''); assert.equal(notified, 3);
  stop(); store.set({ a: 'x' }); assert.equal(notified, 3);
});
