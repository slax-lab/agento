import assert from 'node:assert/strict';
import test from 'node:test';
import { agentConnections, remoteName } from '../src/remote-connections.mjs';
import { registerPreferences } from '../src/preferences.mjs';

test('one entry per remote Agent, without retired service profiles or local CLI entries', () => {
  const hosts = [
    ['codex', 'host'], ['codex', 'account-b'], ['codex-local', 'localhost'],
    ['retired', 'pc'], ['retired', 'cloud'], ['kimi', 'k'],
  ].map(([provider, remoteId]) => ({
    id: JSON.stringify([provider, remoteId]), provider, remoteId, local: remoteId === 'localhost',
    status: remoteId === 'cloud' ? 'offline' : 'online',
    access: remoteId === 'account-b' ? 'pairing-required' : 'ready',
  }));
  const agents = agentConnections({ devices: [...hosts, hosts[0]], accounts: [{ id: 'kimi', connected: true }] });
  assert.deepEqual(agents.map(a => remoteName(a.id)), ['Codex', 'Kimi Code', 'DSH']);
  assert.deepEqual(agents[0].hosts, hosts.slice(0, 2));
  assert.match(agents[0].status, /待配对/);
  assert.equal(agents[1].status, '在线');
  assert.equal(agents[2].status, '');
});

test('a Codex pairing stays with its selected account and refuses changed device ownership before any write', async () => {
  const accountId = 'ed56c7bd-48cd-49d2-8f4c-cc42cd639d72';
  const remoteId = 'codex-account/' + accountId + '/same';
  const devices = ['same', remoteId].map((key, i) => ({
    provider: 'codex', id: 'device' + i, remoteId: key, name: 'Mac mini', access: 'pairing-required', status: 'online',
  }));
  let handler: any;
  const writes: any[] = [];
  registerPreferences({ effect: (fn: any) => fn(), connection: { fetch: {
    register(route: any) { if (route.path.endsWith('/connections')) handler = route.fetch; },
  } } }, {
    index: { accounts: [], devices }, start() {},
    call(method: string, p: any) {
      if (method === 'codexAccounts') return [{ id: 'primary' }, { id: accountId }];
      writes.push([method, p]);
    },
  });
  const request = async (body: any) => (await handler({ json: () => body })).json();
  const result = await request({});
  assert.deepEqual(result.value.devices.map((d: any) => d.accountId), ['primary', accountId]);
  const payload = { action: 'pair', code: ' 12345678 ', deviceId: 'device1', accountId };
  assert.equal((await request({ ...payload, accountId: 'primary' })).ok, false);
  assert.equal((await request({ ...payload, deviceId: 'missing' })).ok, false);
  assert.equal((await request(payload)).ok, true);
  devices[1].access = 'ready';
  assert.equal((await request(payload)).ok, false);
  assert.deepEqual(writes, [['pair', { accountId, code: '12345678', environmentId: remoteId }]]);
  assert.equal((await request({ action: 'pair', code: 'test', accountId: 'primary' })).ok, true);
  assert.deepEqual(writes[1], ['pair', { code: 'test', accountId: 'primary' }]);
});
