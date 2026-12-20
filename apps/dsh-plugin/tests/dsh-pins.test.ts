import test from 'node:test';
import assert from 'node:assert/strict';
import { sessionId } from '../src/history.mjs';
import { SessionSource } from '../src/host.mjs';
import { pinImportedSession, projectFeed } from '../src/workspaces.mjs';

// DSH only knows its own logs. The pin operation rechecks existence when
// it reaches the front of the shared workspace queue.
class Registry {
  pinnedSessionIds = ['native'];
  sessionKnown(id: string) { return id === 'native'; }
  async pinSession(id: string) {
    await Promise.resolve();
    if (this.pinnedSessionIds.includes(id)) return;
    if (!await this.sessionKnown(id)) throw Error('unknown session');
    this.pinnedSessionIds = [id, ...this.pinnedSessionIds];
  }
  async unpinSession(id: string) {
    this.pinnedSessionIds = this.pinnedSessionIds.filter(pin => pin !== id);
  }
}
const devices = ['kimi', 'codex'].map(provider => ({
  provider, id: provider, name: 'mini', remoteId: 'remote', status: 'online', access: 'ready',
}));
const sessions = devices.map(({ id, provider }) => ({
  provider, deviceId: id, remoteId: 'same', id: JSON.stringify([provider, id, 'same']),
  title: 'same', cwd: '/work', updatedAt: '2026-01-05',
}));
const [kimi, codex] = sessions.map(row => sessionId(row.id));
function setup() {
  const registry = new Registry();
  const source = new SessionSource({ workspaceRegistry: registry, emit() {} });
  source.updateIndex({ devices, sessions });
  source.call = async () => { throw Error('unexpected Agent request'); };
  return { source, registry };
}

test('Agent pins share the native order, retain distinct identities and work from an offline list', async () => {
  const { source, registry } = setup();
  source.updateIndex({ devices: devices.map(d => ({ ...d, status: 'offline', offlineCache: true })), sessions });
  await pinImportedSession(source, kimi);
  await pinImportedSession(source, codex);
  const state = await pinImportedSession(source, kimi);
  assert.deepEqual(state.pinnedSessionIds, [codex, kimi, 'native']);
  assert.deepEqual(registry.pinnedSessionIds, state.pinnedSessionIds);
  const groups = projectFeed(Object.assign(source, { preferences: { state: { mode: 'agents' } } }), []);
  assert.deepEqual(groups.map((g: { sessionIds: string[] }) => g.sessionIds).sort(), [[kimi], [codex]].sort());
  await registry.unpinSession(kimi);
  assert.deepEqual(registry.pinnedSessionIds, [codex, 'native']);
  assert.equal(source.threads.size, 0);
});

test('pin lookup is scoped to one queued operation and rejects missing, archiving and revoked rows', async () => {
  const { source, registry } = setup();
  const pending = pinImportedSession(source, kimi);
  assert.equal(registry.sessionKnown(kimi), false);
  source.archives.pending.add(kimi);
  await assert.rejects(pending, /unknown session/);
  await assert.rejects(pinImportedSession(source, kimi));
  await assert.rejects(pinImportedSession(source, sessionId('missing')));
  source.updateIndex({ devices: [], sessions: [] });
  await assert.rejects(pinImportedSession(source, codex));
  assert.deepEqual(registry.pinnedSessionIds, ['native']);
});

test('failed archives preserve pins, confirmed archives remove only the matching DSH pin', async () => {
  const { source, registry } = setup();
  await pinImportedSession(source, kimi);
  await pinImportedSession(source, codex);
  source.call = async () => { throw Error('offline'); };
  await assert.rejects(source.archives.change(kimi, false), /offline/);
  assert.deepEqual(registry.pinnedSessionIds, [codex, kimi, 'native']);
  source.call = async (method: string) => method === 'index' ? { devices, sessions: [sessions[1]] } : {};
  await source.archives.change(kimi, false);
  assert.deepEqual(registry.pinnedSessionIds, [codex, 'native']);
  await assert.rejects(pinImportedSession(source, kimi));
});

test('disappearance is reversible, an archive confirmed on another device clears the pin', async () => {
  const { source, registry } = setup();
  await pinImportedSession(source, codex);
  source.updateIndex({ devices, sessions: [] });
  assert.deepEqual(registry.pinnedSessionIds, [codex, 'native']);
  await source.archives.replace('codex', new Map([[codex, sessions[1]]]));
  assert.deepEqual(registry.pinnedSessionIds, ['native']);
});

test('native reorder returns complete groups and session view, survives restart and is scoped per layout', async () => {
  const {sidebarRoutes} = await import('../src/sidebar-order.mjs');
  const {SidebarPreferences} = await import('../src/sidebar-view.mjs');
  let global: any;
  const storage = { backend: {get:()=>({kv:{open:async()=>({
    loadAll: async()=>({global}),setGlobal:async (v:any)=>{global=structuredClone(v);},close:async()=>{}
  })}})} };
  const prefs = new SidebarPreferences(storage);
  await prefs.ready;
  const rows = new Map(['a','b','c'].map((id,i)=>['agent-connect-'+id,{row:{cwd:'/p'},summary:{updatedAt:i,projections:{values:{
    agentConnectOrigin:{id:i===2?'z':'y',device:'mac',agent:i===2?'Z':'Y'}
  }}}}]));
  const src = {preferences:prefs,nativeProjects:[],rows,localIds:new Set(),invalidateGroups(){}};
  const routes = sidebarRoutes(src,projectFeed);
  const [one,two] = projectFeed(src,[]);
  const original = () => { throw Error('native registry must not see synthetic identities'); };
  assert.deepEqual(await routes.insertBefore(original,{workspaceId:two.workspaceId,beforeWorkspaceId:one.workspaceId}),{workspaceIds:[two.workspaceId,one.workspaceId]});
  const {workspace} = await routes.insertSessionBefore(original,{workspaceId:one.workspaceId,sessionId:'agent-connect-a'});
  assert.deepEqual(workspace.sessionIds,['agent-connect-b','agent-connect-a']);
  await assert.rejects(routes.insertSessionBefore(original,{workspaceId:one.workspaceId,sessionId:'agent-connect-c'}),/已变化/);
  await prefs.close();
  src.preferences = new SidebarPreferences(storage);
  await src.preferences.ready;
  assert.deepEqual(projectFeed(src,[]),[two,workspace]);
  await src.preferences.select('flat');
  assert.equal(projectFeed(src,[]).length,1);
  await src.preferences.edit({action:'create', name:'F'},()=> 'f');
  assert.equal((await routes.rename(original,{workspaceId:'agent-connect-view/folder/f',title:'G'})).workspace.title,'G');
  assert.deepEqual(await routes.delete(original,{workspaceId:'agent-connect-view/folder/f'}),{deleted:true});
  await src.preferences.close();
});
