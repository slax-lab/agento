import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTokens, recordsFromFrame, sessionModelFromFrame } from '../src/usage';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexUsageQuery, parseCodexUsage, codexUsageSplit, codexUsageError, codexUsageDescription, CodexUsageDetails, type CodexUsageRow } from '../src/codex-usage';
const identity = { provider: 'codex', session: 's', agentID: 'd', agentName: 'Mac', channel: '远程 Agent' };
test('statistics never counts context occupancy or reasoning/cache subsets twice', () => {
  assert.deepEqual(recordsFromFrame(identity, { type: 'context', context_tokens: 9000, max_context_tokens: 20000 }), []);
  assert.deepEqual(normalizeTokens({ inputTokens: 1000, cachedInputTokens: 900, outputTokens: 100, reasoningOutputTokens: 80, totalTokens: 1100 }, 'codex'), { input: 1000, cached: 900, output: 100, total: 1100 });
  assert.deepEqual(normalizeTokens({ input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 50, output_tokens: 20 }, 'claude'), { input: 1050, output: 20, cached: 900, total: 1070 });
  assert.equal(normalizeTokens({ contextTokens: 200 }, 'codex'), undefined);
});
test('local and online Qoder usage share token accounting without sharing record identity', () => {
  const frame = { type: 'message.usage', message_id: 'm', model: 'auto', timestamp: '2026-12-02T00:00:00Z', usage: { input_tokens: 10, cache_read_input_tokens: 4, cache_creation_input_tokens: 2, output_tokens: 3 } } as const;
  const local = recordsFromFrame({ ...identity, provider: 'qoder' }, frame)[0];
  const online = recordsFromFrame({ ...identity, provider: 'qoder-web' }, frame)[0];
  assert.equal(local.total, 19); assert.equal(local.input, 16); assert.equal(local.cached, 4); assert.equal(local.cacheWrite, 2);
  assert.equal(online.total, 19); assert.notEqual(local.id, online.id);
  assert.match(local.id, /^qoder\//); assert.match(online.id, /^qoder-web\//);
});
test('remote cumulative totals remain undated and unattributed instead of becoming today spend', () => {
  const [r] = recordsFromFrame(identity, { type: 'usage', usage: { total: { inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheWriteInputTokens: 5 }, last: { totalTokens: 50 } } });
  assert.equal(r.total, 120); assert.equal(r.kind, 'snapshot'); assert.equal(r.timestamp, undefined); assert.equal(r.model, '未归属模型');
  assert.equal(r.cacheWrite, 5);
});

const billing = (session = 's') => ({ threadUsage: { threadId: session, groups: [
  { inputTokens: 100, outputTokens: 20, cachedInputTokens: 80, totalTokens: 120 },
  { netNewInputTokens: 4, cachedInputTokens: 6, outputTokens: 3, totalTokens: 13 },
] } });
test('Codex accounting groups provide splits without message history or double-counting cache', () => {
  assert.deepEqual(codexUsageSplit(billing(), 's'), { input: 110, output: 23, cached: 86, total: 133 });
  for (const value of [null, { threadUsage: null }, billing('another'), { threadUsage: { threadId: 's', groups: [{ totalTokens: 100 }, { inputTokens: 10, outputTokens: 5, cachedInputTokens: 20, totalTokens: 15 }] } }]) assert.equal(codexUsageSplit(value, 's'), undefined);
});
test('Codex split probing caches by device and total, retains index tails and bounds unsupported hosts', async () => {
  const reader = new CodexUsageDetails(), updates: CodexUsageRow[] = [], calls: string[] = [];
  const rpc = async (method: string, p: any, timeout: number) => { calls.push(method); assert.equal(timeout, 15000); return billing(p.threadId); };
  const rows = [{ session: 's', total: 200, model: 'gpt-6.2-sol' }];
  await reader.read('one', rows, rpc, found => updates.push(...found));
  assert.deepEqual(updates[0], { ...rows[0], input: 110, output: 23, cached: 86 });
  await reader.read('one', rows, rpc, () => {}); assert.equal(calls.length, 1);
  await reader.read('two', rows, rpc, () => {}); assert.equal(calls.length, 2);
  await reader.read('one', [{ ...rows[0], total: 201 }], rpc, () => {}); assert.equal(calls.length, 3);
  assert.ok(calls.every(m => m === 'account/usage/read'));
  let failures = 0;
  const fail = async () => { failures++; throw new Error('unknown method'); };
  const many = Array.from({ length: 100 }, (_, i) => ({ session: String(i), total: i + 1 }));
  assert.equal((await reader.read('old', many, fail, () => assert.fail())).unavailable, true);
  await reader.read('old', many, fail, () => assert.fail()); assert.ok(failures <= 2);
});
test('Codex null accounting is not misreported as zero consumption or unsupported protocol', async () => {
  const reader = new CodexUsageDetails(), rows = [{ session: 's', total: 100 }];
  const first = await reader.read('one', rows, async () => ({ threadUsage: null }), () => assert.fail());
  assert.equal(first.failed, 0); assert.equal(first.matched, 0); assert.equal(first.issues['no-data'], 1);
  assert.match(codexUsageDescription(first), /计费服务暂未返回明细/);
  const cached = await reader.read('one', rows, async () => assert.fail(), () => assert.fail());
  assert.equal(cached.requested, 0); assert.equal(cached.issues['no-data'], 1);
  const noCounts = await reader.read('two', rows, async () => ({ threadUsage: { threadId: 's', groups: [{ inputTokens: null, outputTokens: null }] } }), () => assert.fail());
  assert.equal(noCounts.issues['no-counts'], 1);
  assert.equal(codexUsageError(new Error('unknown variant `account/usage/read`')), 'unsupported');
  assert.equal(codexUsageError(new Error('account/usage/read 超时')), 'timeout');
  assert.equal(codexUsageError(new Error('HTTP 403 Forbidden')), 'auth');
  assert.equal(codexUsageError(new Error('chatgpt authentication required to read token usage')), 'auth');
  assert.equal(codexUsageError(new Error('connection closed')), 'transport');
});
test('Missing Codex cache counts are unknown, never fabricated as zero', () => {
  assert.equal(codexUsageSplit({ threadUsage: { threadId: 's', groups: [{ inputTokens: 100, outputTokens: 20, totalTokens: 120 }] } }, 's'), undefined);
  assert.deepEqual(codexUsageSplit({ threadUsage: { threadId: 's', groups: [{ inputTokens: 100, outputTokens: 20, cachedInputTokens: 0, totalTokens: 120 }] } }, 's'), { input: 100, output: 20, cached: 0, total: 120 });
});
test('Kimi turn usage has a stable replay key and disjoint token categories', () => {
  const f = { type: 'turns', turns: [{ turn_id: 't', ended_at: '2026-11-27T10:00:00Z', usage: { input_other: 10, input_cache_read: 100, input_cache_creation: 5, output: 7 } }] };
  const [r] = recordsFromFrame({ ...identity, provider: 'kimi' }, f);
  assert.equal(r.total, 122); assert.equal(r.cached, 100); assert.equal(r.timestamp, 1795773600);
  assert.equal(r.id, recordsFromFrame({ ...identity, provider: 'kimi-local' }, f)[0].id);
  assert.equal(r.cacheWrite, 5);
});
test('remote Codex summary accepts only complete accounting rows and reads a read-only index', () => {
  assert.deepEqual(parseCodexUsage({ exitCode: 0, stdout: JSON.stringify({ rows: [{ session: 's', total: 42 }] }) }), [{ session: 's', total: 42 }]);
  for (const result of [{ exitCode: 1, stdout: '{}' }, { exitCode: 0, stdout: '{"rows":[' }, { exitCode: 0, stdout: '{"rows":[{"session":"s","total":-1}]}' }]) assert.throws(() => parseCodexUsage(result));
  assert.match(codexUsageQuery, /mode=ro/); assert.match(codexUsageQuery, /PRAGMA query_only=ON/);
  assert.doesNotMatch(codexUsageQuery, /rglob|walk\(|rollout_path|read_text|sessions\//);
});
test('Codex summary retrieves model metadata and supports old indexes without a model column', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-usage-'));
  try {
    execFileSync('python3', ['-c', "import sqlite3,sys; d=sqlite3.connect(sys.argv[1]); d.execute('CREATE TABLE threads(id TEXT,tokens_used INTEGER,model TEXT)'); d.executemany('INSERT INTO threads VALUES(?,?,?)',[('s',42,'openai/gpt-6.2-sol'),('old',10,None),('empty',1,' ')]); d.commit()", join(dir, 'state_5.sqlite')]);
    const run = () => parseCodexUsage({ exitCode: 0, stdout: execFileSync('python3', ['-c', codexUsageQuery], { env: { ...process.env, CODEX_HOME: dir }, encoding: 'utf8' }) });
    assert.deepEqual(run(), [{ session: 's', total: 42, model: 'openai/gpt-6.2-sol' }, { session: 'old', total: 10 }, { session: 'empty', total: 1 }]);
    execFileSync('python3', ['-c', "import sqlite3,sys; d=sqlite3.connect(sys.argv[1]); d.execute('ALTER TABLE threads DROP COLUMN model'); d.commit()", join(dir, 'state_5.sqlite')]);
    assert.equal(run()[0].model, undefined);
    assert.throws(() => parseCodexUsage({ exitCode: 0, stdout: '{"rows":[{"session":"s","total":1,"model":{}}]}' }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('Kimi session model uses the matching main agent frame, never another session or subagent', () => {
  const id = { ...identity, provider: 'kimi' }, frame = { type: 'agent', agent_id: 'main', session_id: 's', model: 'k3' };
  assert.deepEqual(sessionModelFromFrame(id, frame), { provider: 'kimi', session: 's', agentID: 'd', model: 'k3' });
  for (const changed of [{ agent_id: 'child' }, { session_id: 'other' }, { model: ' ' }, { model: null }, { type: 'context' }]) assert.equal(sessionModelFromFrame(id, { ...frame, ...changed }), undefined);
  assert.equal(sessionModelFromFrame(identity, frame), undefined);
});
