import test from 'node:test';
import assert from 'node:assert/strict';
import { folderSignals } from '../src/folder-status.mjs';

const clear = { done: false, pending: false, failed: false };
const done = { completionUnread: true };
const failed = { ...done, completionFailed: true };

test('folders combine distinct reminders beyond the visible page and clear them independently', () => {
  const ids = [...Array.from({ length: 12 }, (_, n) => 'idle-' + n), 'a', 'b', 'c', 'd'];
  const list = { byId: Object.fromEntries(ids.map(id => [id, {}])) };
  const statuses = new Map<string, object>([
    ['a', done], ['b', failed], ['c', done], ['d', { pendingInteraction: { kind: 'question' } }],
  ]);
  const archived = new Set<string>();
  const signals = () => folderSignals(ids, list, statuses, archived);
  assert.deepEqual(signals(), { done: true, pending: true, failed: true });
  statuses.delete('a');
  archived.add('c');
  assert.deepEqual(signals(), { ...clear, pending: true, failed: true });
  statuses.set('b', { completionUnread: false, completionFailed: true });
  assert.deepEqual(signals(), { ...clear, pending: true });
  statuses.delete('d');
  assert.deepEqual(signals(), clear);
});

test('folder signals honor live remote requests, offline transitions and membership changes', () => {
  const id = 'agent-connect-codex';
  const values = { agentConnectOrigin: { online: true }, agentConnectPending: 'approval' };
  const byId = { [id]: { projectionValues: values } };
  const statuses = new Map([[id, failed]]);
  const read = (list: object) => folderSignals([id], list, statuses, new Set());
  assert.deepEqual(read({ byId }), { ...clear, pending: true, failed: true });
  const projectionsBySession = { [id]: { values: { agentConnectPending: null } } };
  assert.deepEqual(read({ byId, projectionsBySession }), { ...clear, failed: true });
  values.agentConnectOrigin.online = false;
  assert.deepEqual(read({ byId }), { ...clear, failed: true });
  assert.deepEqual(read({ byId: {} }), clear);
  assert.deepEqual(folderSignals([], { byId }, statuses, new Set()), clear);
});

test('running, blank and hidden sessions do not light up a clean folder', () => {
  const byId = { draft: { blank: true }, worker: { origin: 'subagent' }, side: { origin: 'side' }, live: {} };
  const statuses = new Map<string, object>([
    ['draft', done], ['worker', failed], ['side', done], ['live', { running: true }],
  ]);
  assert.deepEqual(folderSignals(Object.keys(byId), { byId }, statuses, new Set()), clear);
});

test('a previous unread Kimi reply cannot turn a running or waiting folder green', () => {
  const id = 'agent-connect-kimi';
  const row = { running: true, projectionValues: { agentConnectPending: '' } };
  const list = { byId: { [id]: row, other: {} } };
  const status = { ...done, running: false };
  const statuses = new Map([[id, status], ['other', { ...status }]]);
  const signals = (ids = [id]) => folderSignals(ids, list, statuses, new Set());
  assert.deepEqual(signals(), clear);
  assert.deepEqual(signals([id, 'other']), { ...clear, done: true });
  row.running = false;
  status.running = true;
  assert.deepEqual(signals(), clear);
  status.running = false;
  row.projectionValues.agentConnectPending = 'question';
  assert.deepEqual(signals(), { ...clear, pending: true });
  row.projectionValues.agentConnectPending = '';
  assert.deepEqual(signals(), { ...clear, done: true });
});
