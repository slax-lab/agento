import assert from 'node:assert/strict';
import test from 'node:test';
import { removableDevices } from '../src/sidebar-view.mjs';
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
  assert.deepEqual(agents.map(a => remoteName(a.id)), ['Codex', 'Kimi Code', 'DSH', 'OpenCode', 'OpenClaw', 'Hermes']);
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
      if (method === 'pairedComputers') return {incoming:[], outgoing:[]};
      if (method === 'removedDevices') return [];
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

test('remote device actions resolve a session or an Agent/device group, never a whole mixed project', () => {
  const byId: any = {};
  for (const [key, id, state] of [['a','one','offline'], ['b','one','offline'], ['c','two','offline'],
    ['d','three','online'], ['e','four','local'], ['f','five','reconnecting']]) {
    byId['agent-connect-' + key] = { projectionValues: { agentConnectOrigin: {
      id, device: 'Mac mini', provider: 'kimi', online: state === 'online',
      local: state === 'local', reconnecting: state === 'reconnecting',
    } } };
  }
  const group = (kind: string) => {
    const workspaceId = 'agent-connect-view/' + kind + '/mac';
    return removableDevices({ workspaceId }, { byId }, [{ workspaceId, sessionIds: Object.keys(byId) }]);
  };
  assert.deepEqual(group('host').map(d => d.id), ['one','two','three','five']);
  assert.deepEqual(group('project'), []);
  assert.deepEqual(removableDevices({ sessionId: 'agent-connect-b' }, { byId }, []).map(d => d.id), ['one']);
});

test('device removal rejects unconfirmed requests and protects queued or in-flight messages', async () => {
  let handler: any;
  const calls: string[] = [];
  const queue = { items: ['draft'], inFlight: false };
  const delivering = new Map();
  registerPreferences({ effect: (fn: any) => fn(), connection: { fetch: {
    register(route: any) { if (route.path.endsWith('/connections')) handler = route.fetch; },
  } } }, {
    index: { accounts: [], devices: [] }, start() {},
    rows: new Map([['a', { row: { deviceId: 'mac' } }]]), queues: new Map([['a',queue]]), delivering,
    call(method: string) { if (method === 'removeDevice') calls.push(method); return []; },
  });
  const request = async (confirm: string) => (await handler({ json: () => ({ action: 'removeDevice', deviceId: 'mac', confirm }) })).json();
  assert.equal((await request('other')).ok, false);
  assert.equal((await request('mac')).ok, false);
  queue.items = []; queue.inFlight = true;
  assert.equal((await request('mac')).ok, false);
  queue.inFlight = false; delivering.set('a', 1);
  assert.equal((await request('mac')).ok, false);
  delivering.clear();
  assert.deepEqual(calls, []);
  assert.equal((await request('mac')).ok, true);
  assert.deepEqual(calls, ['removeDevice']);
});

test('one disconnect per paired computer, including online readers and queues on sibling agents', async () => {
  const {disconnectDesktop} = await import('../src/management.mjs');
  const key = (agent:string) => JSON.stringify(['relay', 'host:'+agent]);
  const byId = Object.fromEntries(['kimi','codex'].map(agent=>['agent-connect-'+agent, {
    projectionValues:{agentConnectOrigin:{id:key(agent),provider:'relay',device:'Mac',online:true}}
  }]));
  const workspaceId='agent-connect-view/host/mac';
  const actions = removableDevices({workspaceId},{byId},[{workspaceId,sessionIds:Object.keys(byId)}]);
  assert.deepEqual(actions.map(d=>d.id), ['host']);
  const calls:unknown[]=[];
  const source = {
    rows:new Map([['chat',{row:{deviceId:key('codex')}}]]),
    queues:new Map([['chat',{items:['unsent']}]]),delivering:new Set(),
    call(method:string,p:unknown){if(method==='pairedComputers')return {incoming:[{id:'host'}]};calls.push(p);}
  };
  await assert.rejects(disconnectDesktop(source,'other'),/找不到/);
  await assert.rejects(disconnectDesktop(source,'host'),/未发送/);
  assert.equal(calls.length,0);
  source.queues.clear();
  await disconnectDesktop(source,'host');
  assert.deepEqual(calls,[{action:'phone',op:'desktopRemove',deviceId:'host'}]);
});
