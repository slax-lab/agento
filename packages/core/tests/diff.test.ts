import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUnifiedDiff, fileChangeDiffs, diffTotals, textPatch, claudeChanges } from '../src/diff';

const sample = [
  'diff --git a/src/app.ts b/src/app.ts', 'index 1..2 100644', '--- a/src/app.ts', '+++ b/src/app.ts', '@@ -1,3 +1,4 @@', ' keep', '-old', '+new', '+added',
  'diff --git a/new.md b/new.md', 'new file mode 100644', '--- /dev/null', '+++ b/new.md', '@@ -0,0 +1 @@', '+hello',
  'diff --git a/gone.txt b/gone.txt', 'deleted file mode 100644', '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-bye',
  'diff --git a/a.txt b/b.txt', 'similarity index 90%', 'rename from a.txt', 'rename to b.txt',
].join('\n');

test('unified diff parses files, kinds and line counts', () => {
  const files = parseUnifiedDiff(sample);
  assert.deepEqual(files.map(f => [f.path, f.kind, f.additions, f.deletions]), [['src/app.ts', 'update', 2, 1], ['new.md', 'add', 1, 0], ['gone.txt', 'delete', 0, 1], ['b.txt', 'rename', 0, 0]]);
  assert.equal(files[3].oldPath, 'a.txt');
  assert.ok(files[0].patch.includes('+added'));
  assert.deepEqual(diffTotals(files), { files: 4, additions: 3, deletions: 2 });
});

test('diff without git headers and empty input', () => {
  assert.deepEqual(parseUnifiedDiff(''), []);
  const files = parseUnifiedDiff('--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b');
  assert.deepEqual(files.map(f => [f.path, f.additions, f.deletions]), [['x.ts', 1, 1]]);
});

test('Codex fileChange entries map to file summaries', () => {
  const files = fileChangeDiffs([{ path: 'a.ts', kind: { type: 'update', move_path: null }, diff: '@@\n-x\n+y\n+z' }, { path: 'n.ts', kind: { type: 'add' }, diff: '+1' }, { path: 'old.ts', kind: { type: 'update', move_path: 'new.ts' }, diff: '' }]);
  assert.deepEqual(files.map(f => [f.path, f.kind, f.additions, f.deletions]), [['a.ts', 'update', 2, 1], ['n.ts', 'add', 1, 0], ['new.ts', 'rename', 0, 0]]);
  assert.equal(files[2].oldPath, 'old.ts');
});

test('text patches mark only changed lines and keep nearby context', () => {
  const patch = textPatch('a\nb\nc\nd\ne\nf\ng\nh\ni', 'a\nb\nc\nd\nE\nf\ng\nh\ni');
  const lines = patch.split('\n');
  assert.ok(lines.includes('-e') && lines.includes('+E'));
  assert.equal(lines.filter(l => l.startsWith('+') || l.startsWith('-')).length, 2);
  assert.ok(!lines.includes(' a'), 'context is trimmed to three lines');
});

test('Claude file tools become file changes', () => {
  assert.equal(claudeChanges('Edit', { file_path: '/p/b.ts', old_string: 'one', new_string: 'two' })[0].kind.type, 'update');
  assert.equal(claudeChanges('Write', { file_path: '/p/c.ts', content: 'l1\nl2' })[0].diff.split('\n').filter(l => l.startsWith('+')).length, 2);
  assert.equal(claudeChanges('MultiEdit', { file_path: '/p/d.ts', edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: 'd' }] })[0].diff.split('\n').filter(l => l.startsWith('-')).length, 2);
  assert.deepEqual(claudeChanges('Bash', { command: 'ls' }), []);
});
