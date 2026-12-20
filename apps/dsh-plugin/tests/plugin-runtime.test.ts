import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import { Storage } from '../src/runtime/storage.mjs';
import { Environment } from '../src/runtime/environment.mjs';
import { MCP, endpoint, multipart } from '../src/runtime/net.mjs';
import { Usage } from '../src/runtime/usage.mjs';

async function home(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ac-plugin-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}
test('plugin reload restores preferences, bounds cache lifetime, and persists removals', async (t) => {
  const dir = await home(t);
  const store = new Storage(dir);
  store.write('preferences', { relayEnabled: false });
  const data = { key: 'current', value: { conversation: { turns: [{ text: '你好' }] } } };
  store.cache('conversationCacheWrite', data, 3600);
  store.cache('conversationCacheWrite', data, 3800);
  store.cache('conversationCacheWrite', { ...data, key: 'old' }, 3800);
  store.close();
  const next = new Storage(dir);
  try {
    assert.equal(next.prefs.relayEnabled, false);
    assert.deepEqual(next.cache('conversationCacheRead', data, 2 * 86400), data.value);
    assert.deepEqual(next.cache('conversationCacheRead', data, 4 * 86400), data.value);
    assert.equal(next.cache('conversationCacheRead', { key: 'old' }, 4 * 86400), null);
    next.cache('conversationCacheRemove', { keys: ['current'] }, 4 * 86400);
    assert.equal(next.cache('conversationCacheRead', data, 4 * 86400), null);
  } finally {
    next.close();
  }
});
test('only projected settings and QR images reach DSH, and shutdown invalidates APIs', async (t) => {
  const out: any[] = [];
  const env = new Environment(
    (kind: string, p: any) => out.push([kind, p]),
    () => assert.fail('unexpected OS request'),
    () => {},
    '0',
    await home(t),
  );
  try {
    env.emit('settings', {
      localAgents: [{ id: 'claude', enabled: true, environment: { PRIVATE: 'secret' } }],
      preferences: { localAgents: { claude: { enabled: false } } },
    });
    env.emit('relay', { qr: 'ac2:test', connected: true });
    env.emit('login', { code: '123', provider: 'test', token: 'secret' });
    const state = await env.phoneInfo();
    assert.match(state.image ?? '', /^iVBOR/);
    assert.equal('qr' in state, false);
    const desktop = { deviceId: 'codex-local', write: false };
    env.emit('relay', { desktop, qr: 'agento-desktop:example', connected: true });
    const shared = await env.phoneInfo();
    assert.equal(shared.image, undefined);
    assert.equal(shared.link, 'agento-desktop:example');
    assert.deepEqual(shared.desktop, desktop);
    env.emit('relay', { qr: 'ac2:next', connected: true });
    const mobile = await env.phoneInfo();
    assert.equal(mobile.link, undefined);
    assert.equal(mobile.desktop, undefined);
    assert.notEqual(mobile.image, state.image);
    assert.deepEqual(out[0], ['agentSettings', {
      localAgents: { claude: false }, installed: { claude: false }, fullAccess: { claude: true },
    }]);
    assert.equal(JSON.stringify(out).includes('secret'), false);
    env.emit('relay', { connected: false });
    assert.equal((await env.phoneInfo()).image, undefined);
  } finally {
    env.close();
  }
  await assert.rejects(env.call('preferencesLoad', {}));
});
test('per-conversation MCP capabilities cannot cross sessions and revoke at shutdown', async (t) => {
  const dir = await home(t);
  const calls: any[] = [];
  const mcp = new MCP(
    new Storage(dir),
    (name: string, p: any) => {
      calls.push({ name, p });
      return { ok: true };
    },
    '0',
    true,
    0,
  );
  t.after(() => mcp.close());
  const a = await mcp.config('draft'),
    b = await mcp.config('peer');
  mcp.bind('draft', 'session');
  const call = (auth: string, headers = {}) =>
    fetch(a.url, {
      method: 'POST',
      headers: { Authorization: auth, ...headers },
      body: JSON.stringify({
        id: 1,
        method: 'tools/call',
        params: { name: 'list_devices', source: 'forged' },
      }),
    });
  const auth = a.headers[0].value;
  assert.equal((await call('Bearer wrong')).status, 401);
  assert.equal((await call(auth, { Origin: 'https://example.invalid' })).status, 403);
  for (const item of [a, b]) assert.ok((await (await call(item.headers[0].value)).json()).result);
  assert.deepEqual(
    calls.map((c) => c.p.source),
    ['session', 'peer'],
  );
  const server = (mcp as any).server,
    done = once(server, 'close');
  mcp.close();
  await done;
  assert.equal(server.listening, false);
  assert.equal(mcp.scopes.size, 0);
});
test('encrypted relay is routed only to the configured host, Kimi uploads preserve original bytes', () => {
  assert.equal(endpoint('wss://agent-connect-api.lixapi.cn/v1/socket', true, true).protocol, 'wss:');
  assert.throws(() => endpoint('wss://example.com/v1/socket', true, true));
  assert.throws(() => endpoint('https://chatgpt.com/elsewhere'));
  const bytes = Buffer.from([0, 255, 64]);
  const url = endpoint('https://code-rc.kimi.com/api/v1/files');
  const file = {
    name: '附件.png',
    mime: 'image/png',
    boundary: 'agentconnect-123',
    data: bytes.toString('base64'),
  };
  assert.ok(multipart(file, url).includes(bytes));
  assert.throws(() => multipart({ ...file, name: 'bad\nheader' }, url));
});
test('usage snapshots do not double count local and remote totals, model mappings persist', async (t) => {
  const dir = await home(t),
    store = new Storage(dir);
  const record = {
    provider: 'codex',
    session: 'c1',
    kind: 'snapshot',
    model: 'alias',
    agentName: 'Codex',
    channel: 'remote',
  };
  const usage = new Usage(dir, store);
  usage.receive('usageRecords', {
    records: [
      { ...record, id: 'c1', total: 100, input: 75, output: 25, cached: 5 },
      { ...record, id: 'db', agentID: 'local', total: 110, input: 0, output: 0, cached: 0 },
      { ...record, id: 'old', provider: 'retired', session: 'old', total: 20, input: 15, output: 5, cached: 0 },
    ],
  });
  usage.map({ provider: 'codex', raw: 'alias', target: 'gpt-6-sol' });
  usage.close();
  const next = new Usage(dir, store);
  try {
    const summary = await next.stats({}, () => {}, {});
    assert.equal(summary.total, 110);
    assert.equal(summary.input, 75);
    assert.equal(summary.priced, 110);
    assert.equal(summary.models[0].name, 'gpt-6-sol');
  } finally {
    next.close();
    store.close();
  }
});

test('session meter queries only exact device and session accounting records', async t => {
  const dir = await home(t), store=new Storage(dir);
  const usage = new Usage(dir, store);
  const r = {provider:'kimi',session:'c',agentID:'mine',kind:'event',model:'m',total:26,input:21,output:5,cached:10};
  try {
    usage.receive('usageRecords',{records:[
      {...r,id:'kimi/c/t1'},
      {...r,id:'kimi/c/t2',agentID:'other'},
      {...r,id:'kimi/c2/t1',session:'c2'},
    ]});
    usage.flush();
    const rows=usage.session({provider:'kimi',remoteId:'c',deviceId:'mine'});
    assert.deepEqual(rows.map(row=>row.turn),['t1']);
    assert.equal(rows[0].cached,10);
  } finally { usage.close(); }
});

test('native tools cross the loopback MCP with disposable scopes and no external access', async t => {
  const store = new Storage(await home(t));
  const mcp = new MCP(store, (name: string, p: any) => {
    if (name === 'dispatchTools') return { tools: [{ name: 'agent_connect' }] };
    assert.equal(name, 'dispatchTool');
    assert.equal(p.name, 'agent_connect');
    if (p.arguments.action === 'invalid') throw Error('rejected');
    return p.source;
  }, 'test', true, 0);
  t.after(() => mcp.close());
  assert.equal(await mcp.bridge('probe'), true);
  const scope = { approved: 'native' };
  assert.deepEqual(await mcp.bridge(scope, { action: 'create_task', source: 'spoof' }), scope);
  assert.equal(await mcp.bridge('codex', { action: 'targets' }), 'codex');
  await assert.rejects(mcp.bridge('a', { action: 'invalid' }), /rejected/);
  assert.equal(mcp.scopes.size, 0);
  const a = await mcp.kimi('dev', 'prepare');
  assert.deepEqual(await mcp.kimi('dev', 'load'), a);
  assert.notDeepEqual(await mcp.kimi('peer', 'prepare'), a);
  await mcp.kimi('dev', 'forget');
  assert.equal(await mcp.kimi('dev', 'load'), undefined);
  assert.equal(mcp.scopes.size, 1);
  assert.equal(store.prefs.aiAccess, undefined);
});
