import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyFailure, retryAfterMs, backoffMs, HostGates, RateLimitError, RequestMeter } from '../src/request-governor';
import { AgentHub } from '../src/hub';
import { ConversationPool } from '../src/conversation-pool';

test('classification separates fatal, rate-limited and retryable failures', () => {
  assert.equal(classifyFailure(new Error('这台 Codex 主机尚未完成配对，请在管理连接中单独接入')).kind, 'fatal');
  assert.equal(classifyFailure(new Error('Codex 登录已过期，请重新登录')).kind, 'fatal');
  assert.equal(classifyFailure(Object.assign(new Error('x'), { status: 403 })).kind, 'fatal');
  assert.equal(classifyFailure(new RateLimitError('slow', 30000)).kind, 'rate');
  assert.equal(classifyFailure(new Error('Codex 连接中断')).kind, 'retry');
  assert.equal(classifyFailure(new Error('initialize 超时')).kind, 'retry');
});

test('Retry-After accepts seconds and HTTP dates within bounds', () => {
  assert.equal(retryAfterMs('30'), 30000);
  assert.equal(retryAfterMs(new Date(1_000_000 + 45000).toUTCString(), 1_000_000), 45000);
  assert.equal(retryAfterMs('99999'), 900000);
  assert.equal(retryAfterMs(''), 60000);
});

test('backoff grows with half jitter and respects the cap', () => {
  assert.equal(backoffMs(0, 120000, () => 0), 500);
  assert.equal(backoffMs(0, 120000, () => 1), 1000);
  assert.equal(backoffMs(4, 120000, () => 1), 16000);
  assert.equal(backoffMs(20, 120000, () => 1), 120000);
});

test('watchers of one host share a single backoff window', () => {
  let now = 0; const gates = new HostGates(() => now, () => 1);
  const first = gates.failure('host', new Error('Codex 连接中断'));
  const second = gates.failure('host', new Error('Codex 连接中断'));
  assert.equal(first.wait, 1000); assert.equal(second.wait, 1000);
  now = 1500; assert.equal(gates.failure('host', new Error('Codex 连接中断')).wait, 2000);
  gates.success('host'); assert.equal(gates.check('host').wait, 0);
});

test('a fatal failure parks watchers until an explicit reset', () => {
  const gates = new HostGates(() => 0, () => 1); let woken = 0;
  const state = gates.failure('host', new Error('登录已过期，请退出后重新授权'));
  assert.ok(state.fatal); assert.equal(gates.check('host').wait, Infinity);
  gates.park('host', () => woken++); gates.park('host', () => woken++);
  gates.reset('other'); assert.equal(woken, 0);
  gates.reset('host'); assert.equal(woken, 2); assert.equal(gates.check('host').fatal, undefined);
});

test('request meter counts per host and minute and warns once at the limit', () => {
  let now = 0; const warnings: string[] = []; const meter = new RequestMeter(3, host => warnings.push(host), () => now);
  for (let i = 0; i < 5; i++) meter.record('https://chatgpt.com/backend-api/x');
  meter.record('https://code-rc.kimi.com/devices');
  assert.deepEqual(meter.snapshot(), { 'chatgpt.com': 5, 'code-rc.kimi.com': 1 });
  assert.deepEqual(warnings, ['chatgpt.com']);
  now = 61000; assert.deepEqual(meter.snapshot(), {});
});

test('hub skips discovery for an account after a fatal failure until forced', async () => {
  let calls = 0;
  const adapter = { restore: async () => true, authorized: true, devices: async () => { calls++; throw new Error('Codex 登录已过期，请重新登录'); }, sessions: async () => ({ items: [], has_more: false }) };
  const hub = new AgentHub({ codex: adapter } as any, () => {});
  await hub.restore(); await hub.refresh(); assert.equal(calls, 1);
  await hub.refresh(); await hub.refresh(); assert.equal(calls, 1);
  await hub.refresh(true); assert.equal(calls, 2);
  hub.unblock('codex'); await hub.refresh(); assert.equal(calls, 3);
});

test('retryable discovery failures are not blocked', async () => {
  let calls = 0;
  const adapter = { restore: async () => true, authorized: true, devices: async () => { calls++; throw new Error('Codex 连接中断'); }, sessions: async () => ({ items: [], has_more: false }) };
  const hub = new AgentHub({ kimi: adapter } as any, () => {});
  await hub.restore(); await hub.refresh(); await hub.refresh(); assert.equal(calls, 2);
});

test('pool.ready resolves from watch events and rejects when the entry closes', async () => {
  let frame: (f: any) => void = () => {}, status: (s: string) => void = () => {};
  const client = { watch: (_d: string, _s: string, f: any, st: any) => { frame = f; status = st; return () => {}; } } as any;
  const pool = new ConversationPool(() => {}, 4);
  const entry = pool.open('k', client, 'd', 's', '/tmp');
  const ready = pool.ready(entry, 5000);
  frame({ type: 'turns', turns: [], has_more: false }); status('已连接');
  assert.equal(await ready, entry);
  const other = pool.open('k2', client, 'd', 's2', '/tmp');
  const pending = pool.ready(other, 5000); pool.close('k2');
  await assert.rejects(pending, /会话已断开/);
});

test('one hour offline: 12 watchers of a host retry no more often than a single watcher; a fatal error yields one attempt', () => {
  const simulate = (watchers: number) => {
    let now = 0, attempts = 0; const gates = new HostGates(() => now, () => 0.5), at = new Array(watchers).fill(0);
    while (now < 3600000) {
      for (let w = 0; w < watchers; w++) if (at[w] <= now) { if (gates.check('host').wait === 0) attempts++; at[w] = now + gates.failure('host', new Error('Codex 连接中断')).wait; }
      now = Math.min(...at);
    }
    return attempts;
  };
  const single = simulate(1), shared = simulate(12);
  // Previously each watcher retried every 15 s: 12 × 240 = 2880 attempts per hour.
  assert.equal(shared, single); assert.ok(single < 60, 'hourly attempts ' + single);
  const fatal = new HostGates(() => 0, () => 0.5); let fatalAttempts = 0;
  for (let w = 0; w < 12; w++) { if (fatal.check('host').wait === 0) fatalAttempts++; fatal.failure('host', new Error('这台 Codex 主机尚未完成配对，请在管理连接中单独接入')); }
  assert.equal(fatalAttempts, 1);
});
