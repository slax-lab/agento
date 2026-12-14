import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexQuota, codexQuotaAccount, kimiQuota, kimiQuotaAccount, deepseekQuota, qoderQuotaAccount, readAccountQuota, QuotaStore, type AgentQuota } from '../src/quota';
import { artifactPath, checkedArtifact, artifactLimit } from '../src/artifacts';
import { emptyConversation, reduceFrame } from '../src/kimi';
import { claudeContext } from '../src/context';
import type { HubDevice } from '../src/hub';
import { CodexClient, type CodexIO } from '../src/codex';
import { StdioRPC, type ProcessTransport } from '../src/stdio';

test('Account limits keep missing data unknown, distinguish windows and preserve zero balances', () => {
  const codex = codexQuota({ rateLimits: { primary: { usedPercent: 85, windowDurationMins: 300, resetsAt: 1800000000 }, secondary: { usedPercent: null }, credits: { balance: '0.00' } } });
  assert.equal(codex.windows.length, 1); assert.equal(codex.windows[0].remainingPercent, 15); assert.equal(codex.windows[0].label, '5 小时'); assert.equal(codex.balances[0].amount, '0.00'); assert.ok(codex.windows[0].resetsAt!.endsWith('Z'));
  assert.deepEqual(codexQuota({}).windows, []);
  const kimi = kimiQuota({ kind: 'ok', quota: { usages: { limit5h: { usedRatio: 0.25 }, limit7d: { usedRatio: 1 } }, extraUsage: { balanceCents: 1280, currency: 'CNY' } } });
  assert.deepEqual(kimi.windows.map(w => w.remainingPercent), [75, 0]); assert.equal(kimi.balances[0].amount, '12.80');
  assert.throws(() => kimiQuota({ kind: 'error', message: 'upstream offline' }), /offline/);
  assert.equal(deepseekQuota({ is_available: false, balance_infos: [{ total_balance: '0.0000', currency: 'CNY' }] }).balances[0].amount, '0.0000');
});
test('Quota refreshes deduplicate, cache per host, retain failed snapshots and drop revoked access', async () => {
  const device: HubDevice = { id: 'host1', remoteId: 'r', provider: 'codex', name: 'Mac', status: 'online', access: 'ready', loading: false };
  let calls = 0, failure = false, release: (() => void) | undefined;
  const store = new QuotaStore(async () => { calls++; if (failure) throw new Error('offline'); await new Promise<void>(r => { release = r; }); return codexQuota({ rateLimits: { primary: { usedPercent: 40 } } }); }, () => {});
  store.reconcile([device]); assert.equal(calls, 0, 'device discovery must not probe quota');
  const pending = store.refresh(device, true); assert.equal(store.refresh(device, true), pending); assert.equal(calls, 1); release!(); await pending;
  store.reconcile([device]); assert.equal(calls, 1); assert.equal(store.snapshot()[0].windows[0].remainingPercent, 60);
  failure = true; await store.refresh(device, true); assert.equal(store.snapshot()[0].status, 'error'); assert.equal(store.snapshot()[0].windows[0].remainingPercent, 60);
  failure = false; const revoked = store.refresh(device, true); store.reconcile([{ ...device, access: 'pairing-required' }]); release!(); await revoked; assert.deepEqual(store.snapshot(), []);
});
test('Quota identity comes from the provider and distinguishes separate workspace allowances', () => {
  const personal = (email: string) => codexQuotaAccount({ account: { type: 'chatgpt', email, planType: 'pro' } });
  assert.deepEqual(personal(' Sam@example.com '), personal('sam@example.com'));
  assert.equal(codexQuotaAccount({ account: { type: 'chatgpt', email: 'sam@example.com', planType: 'business' } }), undefined);
  const business = (workspaceId: string) => codexQuotaAccount({ account: { type: 'chatgpt', email: 'sam@example.com', planType: 'business', workspaceId } });
  assert.notDeepEqual(business('A'), business('B'));
  assert.equal(kimiQuotaAccount({ kind: 'error', userInfo: { userId: 'x' } }), undefined);
  assert.equal(kimiQuotaAccount({ kind: 'ok', userInfo: { userId: '42', name: 'Kim' } })?.name, 'Kim');
  assert.equal(qoderQuotaAccount({ data: { id: 42 } })?.key, 'id:42');
  assert.equal(qoderQuotaAccount({ nickname: 'same name' }), undefined);
});

test('Quota lists show one real reading per account while preserving unknown sources and account changes', async () => {
  const device = (id: string, provider: HubDevice['provider']): HubDevice =>
    ({ id, remoteId: id, provider, name: 'Mac', status: 'online', access: 'ready', loading: false });
  const devices = [device('local', 'codex-local'), device('remote', 'codex'), device('another', 'codex'), device('unknown', 'codex'), device('kimi', 'kimi')];
  const accounts = ['one', 'one', 'two', '', 'one'];
  let fail = false;
  const store = new QuotaStore(async d => {
    const i = devices.findIndex(item => item.id === d.id);
    const account = accounts[i] ? { key: accounts[i], name: 'Display' } : undefined;
    const reading: AgentQuota = { windows: [], source: 'official', balances: [{ label: 'credits', amount: String(10 + i) }] };
    return readAccountQuota(fail && i === 0 ? Promise.reject(new Error('offline')) : Promise.resolve(reading), Promise.resolve(account));
  }, () => {});
  store.reconcile(devices);
  for (const d of devices) await store.refresh(d, true);
  assert.equal(store.snapshot().length, 4);
  const shared = store.snapshot().find(row => row.deviceIds?.length === 2)!;
  assert.deepEqual(shared.deviceIds, ['local', 'remote']);
  assert.equal(shared.balances.length, 1);
  assert.ok(['10', '11'].includes(shared.balances[0].amount));
  assert.equal(store.snapshot().find(row => row.id === 'unknown')?.accountName, undefined);
  fail = true;
  await store.refresh(devices[0], true);
  assert.equal(store.snapshot().find(row => row.id === shared.id)?.balances[0].amount, '11');
  accounts[0] = 'new-login';
  await store.refresh(devices[0], true);
  const switched = store.snapshot().find(row => row.deviceIds?.includes('local'))!;
  assert.notEqual(switched.id, shared.id);
  assert.deepEqual(switched.balances, []);
  assert.equal(switched.updatedAt, undefined);
  store.reconcile(devices.slice(1));
  assert.equal(store.snapshot().some(row => row.deviceIds?.includes('local')), false);
});

test('All Qoder environments read the same account quota, including an offline environment', async () => {
  const devices = ['online', 'offline'].map((status, i) => ({ id: 'env' + i, remoteId: String(i), provider: 'qoder-web', name: 'env', status, access: 'ready', loading: false }) as HubDevice);
  const store = new QuotaStore(async () => ({ source: 'Qoder', account: { key: 'me', name: 'My account' }, windows: [], balances: [{ label: 'Credits', amount: '8' }] }), () => {});
  store.reconcile(devices);
  assert.equal(store.snapshot().length, 1);
  await Promise.all(devices.map(d => store.refresh(d, true)));
  const [row] = store.snapshot();
  assert.deepEqual([row.accountName, row.deviceIds?.length, row.balances[0].amount, row.stale], ['My account', 2, '8', false]);
});

test('Context uses most recent Codex turn, survives unrelated usage updates, never invents a window', () => {
  let chat = reduceFrame(emptyConversation(), { type: 'usage', usage: { total: { totalTokens: 900000 }, last: { totalTokens: 20000 }, modelContextWindow: 200000 } });
  assert.deepEqual(chat.context, { used: 20000, total: 200000 });
  chat = reduceFrame(chat, { type: 'usage', usage: { costUSD: 1 } }); assert.equal(chat.context?.used, 20000);
  chat = reduceFrame(chat, { type: 'context', context_tokens: 123, max_context_tokens: 1000 }); assert.equal(chat.context?.used, 123);
  chat = reduceFrame(chat, { type: 'context', context_tokens: 123 }); assert.equal(chat.context, undefined);
  assert.equal(claudeContext({ input_tokens: 20, cache_read_input_tokens: 200, cache_creation_input_tokens: 100, output_tokens: 10 }, 1000)?.used, 330);
  assert.equal(claudeContext({ input_tokens: 20 }, undefined), undefined);
});
test('Artifact reads stay in their conversation workspace and reject network URLs and oversized content', () => {
  assert.equal(artifactPath('/work/project', 'docs/report.html'), '/work/project/docs/report.html');
  assert.equal(artifactPath('/work/project/', 'sandbox:/work/project/report.svg:12'), '/work/project/report.svg');
  for (const path of ['../../.ssh/id_rsa', '/work/project-other/a', 'https://example.com/a', 'file:///etc/passwd', '//example/a', '/work/project\0/a']) assert.throws(() => artifactPath('/work/project', path));
  assert.throws(() => artifactPath('/', '/etc/passwd'));
  assert.throws(() => checkedArtifact({ dataBase64: 'a'.repeat(Math.ceil(artifactLimit / 3) * 4 + 1) }));
});
test('Codex light resume keeps replayed context while recent history loads separately', async () => {
  const methods: string[] = [];
  const transport: ProcessTransport = { close() {}, async write(m) {
    methods.push(m.method); if (m.id == null) return;
    if (m.method === 'thread/resume') {
      transport.onMessage?.({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread', tokenUsage: { last: { totalTokens: 500 }, total: { totalTokens: 900000 }, modelContextWindow: 10000 } } });
      assert.equal(m.params.excludeTurns, true); assert.equal(m.params.initialTurnsPage, undefined);
      transport.onMessage?.({ id: m.id, result: { model: 'model' } });
    } else if (m.method === 'thread/turns/list') transport.onMessage?.({ id: m.id, result: { data: [{ id: 'turn', status: 'completed', items: [{ id: 'answer', type: 'agentMessage', text: 'Hello' }] }], nextCursor: null } });
    else transport.onMessage?.({ id: m.id, result: {} });
  } };
  const rpc = new StdioRPC(transport), client = new CodexClient({} as CodexIO, { available: async () => true, connect: async () => rpc });
  let chat = emptyConversation(), stop = () => {};
  await new Promise<void>(resolve => { stop = client.watch('localhost', 'thread', frame => { chat = reduceFrame(chat, frame); }, status => { if (status === '已连接') resolve(); }); });
  assert.deepEqual(chat.context, { used: 500, total: 10000 }); assert.equal(chat.turns.length, 1); assert.equal(methods.includes('thread/turns/list'), true);
  stop(); client.suspend();
});
