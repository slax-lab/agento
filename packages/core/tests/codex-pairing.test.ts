import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient, type CodexIO, type CodexCredentials } from '../src/codex';
import { base64 } from '../src/codex-stream';

function fixture(handler: (path: string, body: any) => any, pairedEnvironmentIds?: string[]) {
  let saved: CodexCredentials | null = {
    accessToken: 'header.' + base64(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'test-account' } })) + '.signature',
    refreshToken: '', expiresAt: Date.now() + 3600000, clientId: 'our-controller', pairedEnvironmentIds,
  };
  let sockets = 0;
  const requests: string[] = [];
  const io = {
    load: async () => saved, save: async (value: CodexCredentials | null) => { saved = value; },
    request: async (url: string, options: any) => { const path = url.split('/remote/control')[1]; requests.push(path); return { status: 200, text: JSON.stringify(await handler(path, options?.body && JSON.parse(options.body))) }; },
    socket: () => { sockets++; throw new Error('Unexpected socket'); },
  } as unknown as CodexIO;
  return { client: new CodexClient(io), saved: () => saved, sockets: () => sockets, requests };
}

test('Enrollment alone cannot list sessions or send to an unpaired host', async () => {
  const f = fixture(() => ({})); await f.client.restore();
  assert.equal(f.client.authorized, true);
  await assert.rejects(f.client.sessions('not-paired'), /单独接入/);
  await assert.rejects(f.client.createSession('not-paired', '/tmp'), /单独接入/);
  await assert.rejects(f.client.send('not-paired', 'thread', 'message', 'message-id'), /单独接入/);
  assert.equal(f.sockets(), 0); assert.equal(f.requests.length, 0);
});

test('Pairing persists only the server-returned host and retains earlier pairings', async () => {
  const f = fixture((path, body) => { assert.equal(path, '/client/pair'); assert.equal(body.manual_pairing_code, 'ABCD1234'); return { environment_id: 'host-b' }; }, ['host-a']);
  await f.client.restore(); await f.client.pair('ABCD-1234', 'host-b');
  assert.deepEqual(f.saved()?.pairedEnvironmentIds, ['host-a', 'host-b']);
  await f.client.restore(); await assert.rejects(f.client.sessions('host-c'), /单独接入/);
});

test('Wrong-host or malformed pairing responses cannot authorize the selected host', async () => {
  const f = fixture(() => ({ environment_id: 'actual-host' })); await f.client.restore();
  await assert.rejects(f.client.pair('ABCD1234', 'selected-host'), /另一台主机/);
  assert.deepEqual(f.saved()?.pairedEnvironmentIds, ['actual-host']);
  await assert.rejects(f.client.sessions('selected-host'), /单独接入/);
  const malformed = fixture(() => ({})); await malformed.client.restore();
  await assert.rejects(malformed.client.pair('ABCD1234'), /缺少目标设备/);
  assert.equal(malformed.saved()?.pairedEnvironmentIds, undefined);
});

test('Discovery restores per-host pairings from this controller ID, including pagination', async () => {
  const f = fixture(path => {
    if (path === '/environments?limit=100') return { items: [{ env_id: 'paired', online: true }, { env_id: 'other-client', online: true }, { env_id: 'broken', online: true }] };
    if (path.includes('/paired/clients')) return path.includes('cursor=next') ? { items: [{ client_id: 'our-controller', enrollment_status: 'enrolled_device_key' }] } : { items: [{ client_id: 'someone-else' }], cursor: 'next' };
    if (path.includes('/other-client/clients')) return { items: [{ client_id: 'someone-else' }] };
    throw new Error('Network failure');
  });
  await f.client.restore(); const { devices } = await f.client.devices();
  assert.deepEqual(devices.map(d => d.pairing), ['paired', 'unpaired', 'unknown']);
  assert.deepEqual(f.saved()?.pairedEnvironmentIds, ['paired']);
  await assert.rejects(f.client.sessions('other-client'), /单独接入/);
  await assert.rejects(f.client.sessions('broken'), /单独接入/);
  assert.equal(f.sockets(), 0);
});

test('A revoked host loses access without removing a different paired host', async () => {
  const f = fixture(path => path === '/environments?limit=100'
    ? { items: [{ env_id: 'revoked', online: true }, { env_id: 'retained', online: false }] }
    : { items: path.includes('/retained/') ? [{ client_id: 'our-controller' }] : [] }, ['revoked', 'retained']);
  await f.client.restore(); await f.client.devices();
  assert.deepEqual(f.saved()?.pairedEnvironmentIds, ['retained']);
  await assert.rejects(f.client.sessions('revoked'), /单独接入/);
});

test('A pairing response arriving after logout cannot restore credentials', async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const f = fixture(async () => { await pending; return { environment_id: 'late-host' }; });
  await f.client.restore(); const pairing = f.client.pair('ABCD1234');
  await new Promise(resolve => setTimeout(resolve, 0)); await f.client.logout(); release();
  await assert.rejects(pairing, /登录状态已改变/); assert.equal(f.saved(), null);
});

test('omitted environments retain account-scoped cache but never allow a live request after restart', async () => {
  let missing = true;
  const f = fixture(path => path.startsWith('/environments?')
    ? { items: missing ? [] : [{ env_id: 'old', online: true }] } : { items: [] }, ['old']);
  await f.client.restore(); await f.client.devices();
  assert.deepEqual(f.saved()?.pairedEnvironmentIds, []);
  await f.client.restore();
  assert.equal(f.client.canReadOffline('old'), true);
  assert.equal(f.client.canReadOffline('other'), false);
  await assert.rejects(f.client.sessions('old'), /单独接入/);
  assert.equal(f.sockets(), 0);
  missing = false; await f.client.devices();
  assert.equal(f.client.canReadOffline('old'), false);
  await f.client.logout();
  assert.equal(f.client.canReadOffline('old'), false);
});
