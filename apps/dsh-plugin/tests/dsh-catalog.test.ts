import test from 'node:test';
import assert from 'node:assert/strict';
import { draftCatalogs } from '../src/draft-catalog.mjs';
import { registerNewConversation } from '../src/draft-client.mjs';
import { placeDrafts } from '../src/sidebar-projection.mjs';
import { describe, selectModel } from '../src/desktop.mjs';
import { KimiClient } from '@agento/core/kimi';

const kimi = { provider: 'kimi', agent: 'Kimi Code', id: 'mac1', label: 'Kimi Code · one' };
const codex = { provider: 'codex', agent: 'Codex', id: 'mac2', label: 'Codex · two' };
const models = [
  { id: 'slax/a', name: 'A', group: 'slax', isDefault: true },
  { id: 'slax/b', name: 'B', group: 'slax-cc', efforts: ['low', 'high'], defaultEffort: 'low' },
];
function fixture(rpc: Function, pickDirectory?: () => Promise<string>) {
  const native: string[] = [];
  const row = { id: 'draft', blank: true, retainedBy: { mainView: true } };
  let hero: any;
  const ctx = {
    sessions: { list: { getSnapshot: () => ({ byId: { draft: row } }) }, create() {} },
    workspaces: { list: {} }, uiWorkspace: { pickDirectory, openSession() {} },
    slots: { inject: (_: string, cb: Function) => cb(), register: (v: any) => { hero = v; } },
    conversation: { serializeDraftAttachments: async () => ({ attachments: [] }),
      sendSession: (_: any, text: string) => native.push(text) },
    modelDirectories: { directoryFor: () => ({ store: { getSnapshot: () => 'local' } }) },
    remote: { $on() {} }, effect() {},
  };
  registerNewConversation(ctx, (_: any, target: any, key: string, wrap: Function) => {
    target[key] = wrap(target[key]);
  }, rpc, () => null);
  const directory: any = (ctx.modelDirectories as any).directoryFor('draft');
  const send = () => (ctx.conversation as any).sendSession({ sessionId: 'draft' }, 'hi', []);
  return { draft: hero.inject('draft').draft, directory, send, native, row };
}
test('Kimi model groups are ready before settings and late defaults do not override an explicit choice', async () => {
  const calls: any[] = [];
  let finish!: (value: any) => void;
  const settings = new Promise(resolve => { finish = resolve; });
  const f = fixture(async (method: string, body: any) => {
    calls.push({ method, body });
    if (method === 'dispatch') return { sessionId: 'agent-connect-child' };
    return body.modelsOnly ? { models } : settings;
  });
  f.draft.select({ deviceId: kimi.id, cwd: '/project' }, kimi);
  const [a, b] = await Promise.all([f.directory.load(), f.directory.load()]);
  assert.equal(a, b);
  assert.deepEqual(a.groups.map((g: any) => g.name), ['slax', 'slax-cc']);
  assert.equal(a.current.model, 'slax/a');
  assert.equal(calls.length, 2);
  assert.equal((await f.directory.select({ provider: a.groups[0].id, model: 'slax/b' })).ok, false);
  assert.equal((await f.directory.select({ provider: a.groups[1].id, model: 'slax/b', reasoningEffort: 'high' })).ok, true);
  finish({ models, defaults: { model: 'slax/a' }, permissions: [{ id: 'manual' }] });
  await f.draft.entry.complete;
  assert.equal(f.draft.catalog.choices.permissions[0].id, 'manual');
  assert.equal((await f.directory.load()).current.model, 'slax/b');
  await f.send();
  const { deviceId, model, effort } = calls.at(-1).body;
  assert.deepEqual({ deviceId, model, effort }, { deviceId: kimi.id, model: 'slax/b', effort: 'high' });
  assert.deepEqual(f.native, []);
});
test('switching devices isolates late catalogs and changed drafts never fall through to DSH', async () => {
  let release!: (value: any) => void;
  const delayed = new Promise(resolve => { release = resolve; });
  const f = fixture(async (_: string, input: any) => input.deviceId === kimi.id ? delayed : { models: [{ id: 'c', isDefault: true }] });
  f.draft.select({ deviceId: kimi.id, cwd: '/a' }, kimi);
  const pending = f.directory.load();
  f.draft.select({ deviceId: codex.id, cwd: '/b' }, codex);
  assert.equal((await f.directory.load()).current.model, 'c');
  release({ models });
  await pending;
  assert.equal(f.directory.store.getSnapshot().current.model, 'c');
  f.row.blank = false;
  await assert.rejects(f.send(), /状态已变化/);
  assert.deepEqual(f.native, []);
  f.draft.select({});
  await f.send();
  assert.deepEqual(f.native, ['hi']);
});
test('empty model results can retry immediately and successful reads are shared by new drafts', async () => {
  let count = 0;
  const catalogs = draftCatalogs(async () => ({ models: ++count === 1 ? [] : models }));
  const first = catalogs.forDevice(codex);
  await first.complete;
  assert.ok(first.error);
  const second = catalogs.forDevice(codex);
  await second.complete;
  assert.equal(catalogs.forDevice(codex), second);
  assert.deepEqual(second.choices.models, models);
  assert.equal(count, 2);
  catalogs.dispose();
});
test('grouped selections in an existing Kimi session cannot cross providers', async () => {
  const features = { provider: 'kimi', models, model: 'slax/b', online: true, approvals: [] };
  const source = { selections: new Map(), rows: new Map([['id', { row: { id: 'key' } }]]),
    call: async () => features, changed() {} };
  const { catalog, selected } = describe(source, 'id', features);
  assert.equal(selected.provider, catalog.groups[1].id);
  assert.equal(catalog.routableProviders.length, 2);
  await assert.rejects(selectModel(source, { ...selected, sessionId: 'id', provider: catalog.groups[0].id }));
  await selectModel(source, { ...selected, sessionId: 'id' });
  assert.equal(source.selections.get('id').model, 'slax/b');
});
test('forwarded models show their actual Agent and route back over the original connection', () => {
  const row = {id:'key', provider:'relay',sourceProvider:'kimi-local',deviceId:'remote',remoteId:'session'};
  const source = { selections:new Map(),rows:new Map([['id',{row}]]),
    index:{devices:[{id:'remote',provider:'relay',name:'Studio',status:'online',access:'ready'}]} };
  const result = describe(source,'id',{provider:'relay',online:true,models:[{id:'custom'}],approvals:[]});
  assert.equal(result.access.provider,'kimi-local');
  assert.equal(result.catalog.groups[0].name,'Kimi Code');
  assert.equal(result.selected.provider,'agent-connect/relay');
});

test('a projected blank only changes native Agent membership in this window', () => {
  const original = { items: [
    { workspaceId: 'agent-connect-view/dsh', sessionIds: ['local', 'draft'] },
    { workspaceId: 'agent-connect-view/agent/mac1', sessionIds: ['remote'] },
  ] };
  const result = placeDrafts(original, new Map([['draft', kimi]]));
  assert.deepEqual(result.items.map((w: any) => w.sessionIds), [['local'], ['remote', 'draft']]);
  assert.deepEqual(original.items[0].sessionIds, ['local', 'draft']);
  assert.equal(placeDrafts(original, new Map()), original);
});
test('Kimi uses one device catalog across warmup, capabilities and drafts, and sets the model at creation and prompt', async () => {
  const calls: { url: string; body: any }[] = [];
  const c = new KimiClient({
    load: async () => ({ accessToken: 'test', refreshToken: 'test', deviceId: 'mac', expiresAt: Date.now()+3600000 }),
    uuid: () => 'id', socket: () => { throw Error('unexpected'); }, save: async () => {},
    request: async (url, opts) => {
      calls.push({ url, body: opts?.body && JSON.parse(opts.body) });
      const data = url.endsWith('/models') ? { items: [{ model: 'slax/b', provider: 'slax-cc' }] } : {};
      return { status: 200, text: JSON.stringify(data) };
    },
  });
  await c.restore();
  const [options] = await Promise.all([c.deviceOptions('mac'), c.listModels('mac'), c.capabilities('mac', 'old')]);
  assert.equal(options.models[0].group, 'slax-cc');
  assert.deepEqual(c.cachedModels('mac'), options.models);
  assert.equal(calls.filter(r => r.url.endsWith('/models')).length, 1);
  await c.createSession('mac', '/dir', { model: 'slax/b' });
  assert.deepEqual(calls.at(-1)?.body, { metadata: { cwd: '/dir' }, agent_config: { model: 'slax/b' } });
  await c.send('mac', 'new', 'hi', 'id', { model: 'slax/b', effort: 'high' });
  assert.equal(calls.at(-1)?.body.model, 'slax/b');
  assert.equal(calls.at(-1)?.body.thinking, 'high');
  await c.deviceOptions('mac', true);
  assert.equal(calls.filter(r => r.url.endsWith('/models')).length, 2);
});

test('a restored destination can open /model before the hero component mounts', async () => {
  const f = fixture(async (action: string) => action === 'targets'
    ? { devices: [{ ...kimi, online: true }] }
    : { models });
  f.draft.select({ deviceId: kimi.id, cwd: '/project' });
  const snapshot = await f.directory.load();
  assert.equal(snapshot.status, 'ready');
  assert.equal(snapshot.groups[1].name, 'slax-cc');
});

test('a draft keeps permissions on send failure, clears them on project switch and never grants them to another agent', async () => {
  const f = fixture(async (method: string, body: any) => {
    if (method === 'dispatch') {
      assert.equal(body.permission, 'full-access');
      throw Error('offline');
    }
    return { models, permissions: [{ id: 'full-access' }] };
  });
  f.draft.select({ deviceId: codex.id, cwd: '/a' }, codex);
  f.draft.select({ ...f.draft.get(), permission: 'full-access' });
  await assert.rejects(f.send(), /offline/);
  assert.equal(f.draft.get().permission, 'full-access');
  f.draft.select({ ...f.draft.get(), cwd: '/b' });
  assert.equal(f.draft.get().permission, undefined);
  f.draft.select({ ...f.draft.get(), permission: 'full-access' });
  f.draft.select({ ...f.draft.get(), deviceId: kimi.id }, kimi);
  assert.equal(f.draft.get().permission, undefined);
});

test('DSH persists only explicit access for the same device, project and thread across a restart', async () => {
  const { SessionAccess } = await import('../src/session-access.mjs');
  let global: Record<string, string> = {};
  const storage = { backend: { get: () => ({ kv: { open: async () => ({
    loadAll: async () => ({ global }), setGlobal: async (value: typeof global) => { global = value; }, close() {},
  }) } }) } };
  const row = { provider: 'codex', deviceId: 'mac-1', id: 'thread', cwd: '/private/project' };
  const first = new SessionAccess(storage);
  await first.save(row, 'full-access');
  await first.save(row, 'read-only');
  await first.close();
  assert.deepEqual(Object.values(global), ['read-only']);
  assert.equal(JSON.stringify(global).includes(row.cwd), false);
  const second = new SessionAccess(storage);
  await second.ready;
  assert.equal(second.restore(row), 'read-only');
  for (const change of [{ id: 'fork' }, { deviceId: 'mac-2' }, { cwd: '/elsewhere' }, { provider: 'kimi' }])
    assert.equal(second.restore({ ...row, ...change }), undefined);
  await second.save(row, undefined);
  assert.equal(second.restore(row), undefined);
  await second.close();
});

test('local Hermes allows the CLI default without opening a session, then refreshes the real model list', async () => {
  const localAgent = { id: 'localAgent', provider: 'hermes-local', local: true };
  let reads = 0;
  const catalog = draftCatalogs(async (method:string, p:any) => {
    assert.equal(method,'tools');
    assert.equal(p.action,'options');
    return {models: ++reads === 1 ? [] : models, permissions:[{id:'default',name:'Ask'}]};
  });
  const first = catalog.forDevice(localAgent);
  await first.complete;
  assert.equal(first.error,undefined);
  assert.equal(first.choices.permissions[0].id,'default');
  const second = catalog.forDevice(localAgent);
  await second.complete;
  assert.equal(second.choices.models.length,2);
  assert.equal(catalog.forDevice(localAgent),second);
  catalog.dispose();
});

test('local folder choice keeps the model but never copies grants or applies a late pick to another Agent', async () => {
  let resolve!: (cwd:string) => void;
  const f = fixture(async () => ({models}), () => new Promise<string>(r => {resolve = r;}));
  f.draft.select({deviceId:'opencode',cwd:'/repo',model:'a'});
  f.draft.select({...f.draft.get(),permission:'auto'});
  const request = f.draft.pickLocal();
  resolve('/next');
  await request;
  assert.equal(f.draft.get().cwd,'/next');
  assert.equal(f.draft.get().permission,undefined);
  assert.equal(f.draft.get().model,'a');
  const late = f.draft.pickLocal();
  f.draft.select({deviceId:'kimi',cwd:'/other'});
  resolve('/too-late');
  await late;
  assert.equal(f.draft.get().cwd,'/other');
  const web = fixture(async () => ({}), async () => {throw Error('not supported');});
  web.draft.select({deviceId:'opencode',cwd:''});
  assert.equal(await web.draft.pickLocal(),false);
});

test('applying a named multi-root workspace is atomic and resets previous grants',async()=>{
  const f=fixture(async (method:string,body:any)=>{
    if(method!=='dispatch')return {models};
    assert.equal(body.cwd,'/src');
    assert.deepEqual(body.additionalDirs,['/doc']);
    assert.equal(body.workspaceName,'文档');
    assert.equal(body.workspaceId,'project-a');
    throw Error('stop');
  });
  f.draft.select({deviceId:codex.id,cwd:'/before'});
  f.draft.select({...f.draft.get(),permission:'full-access'});
  f.draft.applyWorkspace(['/src','/doc'],'文档','project-a');
  assert.equal(f.draft.get().permission,undefined);
  await assert.rejects(f.send(),/stop/);
  f.draft.select({...f.draft.get(),cwd:'/other'});
  assert.equal(f.draft.get().workspaceId,undefined);
  assert.equal(f.draft.get().workspaceName,undefined);
  assert.equal(f.draft.get().additionalDirs,undefined);
});

test('the DSH picker attaches directories only to its native draft and clears them after the first send',async()=>{
  const calls:any[]=[];
  const f=fixture(async(method:string,body:any)=>calls.push({method,body}));
  Object.assign(f.row,{cwd:'/main'});
  f.draft.cwd='/main';
  f.draft.applyWorkspace(['/main','/docs']);
  assert.throws(()=>f.draft.applyWorkspace(['/wrong','/docs']),/主目录/);
  await f.send();
  assert.deepEqual(calls,[{method:'nativeRoots',body:{sessionId:'draft',cwd:'/main',additionalDirs:['/docs']}}]);
  assert.deepEqual(f.native,['hi']);
  assert.equal(f.draft.get().additionalDirs,undefined);
});
