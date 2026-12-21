import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { matchesSource, matchesSearch, mergeSaved } from '../src/visibility.mjs';

test('local cards are immediately usable without a poll or a Feishu connection', t => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  const id = b.edit({ title: 'Example', description: 'Local content', stage: 'todo' });
  const card = b.card(id);
  const cards = mergeSaved([], card);
  assert.deepEqual(cards, b.snapshot().cards);
  assert.equal(matchesSource(card, 'local'), true);
  assert.equal(matchesSource(card, 'task'), false);
  assert.equal(matchesSearch(card, 'local CONTENT'), true);
  assert.equal(matchesSearch(card, 'K-' + id), true);
  assert.equal(matchesSearch(card, 'other'), false);
  assert.equal(b.q('SELECT * FROM sends').length, 0);
  assert.equal(mergeSaved(cards, card), cards);
  b.edit({ ...card, title: 'Edited' });
  const updated = b.snapshot().cards;
  assert.deepEqual(mergeSaved(cards, b.card(id)), updated);
  assert.equal(mergeSaved(updated, card), updated);
});

test('pending and linked Feishu tasks remain discoverable by both origin and link', () => {
  for (const source of [null, {kind:'message'}]) {
    for (const link of [{ creation:{summary:'pending'} }, { feishuTask:{guid:'g',summary:'linked'} }]) {
      const card = {source,...link};
      assert.equal(matchesSource(card, ''), true);
      assert.equal(matchesSource(card, source?.kind || 'local'), true);
      assert.equal(matchesSource(card, 'task'), true);
      assert.equal(matchesSource(card, 'github'), false);
    }
  }
  assert.equal(matchesSource({source:{kind:'task'}},'local'),false);
});
