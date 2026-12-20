import assert from 'node:assert/strict';
import test from 'node:test';
import { configure, enabled, predictionKey, savedFeatures, sections, visibleView } from '../src/enhancements.mjs';
import { SidebarPreferences } from '../src/sidebar-view.mjs';
import { runTool } from '../src/studio.mjs';
import { phoneAction } from '../src/phone-actions.mjs';
import { bindDesktop } from '../src/desktop.mjs';
import { projectSidebar } from '../src/sidebar-projection.mjs';

function storage() {
  let global: unknown;
  const unit = {
    loadAll: async () => ({ global }),
    setGlobal: async (data: unknown) => { global = structuredClone(data); },
    close() {},
  };
  return { backend: { get: () => ({ kv: { open: async () => unit } }) } };
}

test('native titles have no switch and bad feature edits are rejected', () => {
  const keys = sections.flatMap(([, rows]: any) => rows.map(([key]: string[]) => key));
  assert.equal(keys.length, new Set(keys).size);
  assert.ok(!keys.includes('autoTitle'));
  for (const key of keys) {
    assert.equal(enabled({}, key), true);
    const changed = configure({}, key, !enabled({}, key));
    assert.notEqual(enabled(changed, key), enabled({}, key));
    assert.deepEqual(configure(changed, key, enabled({}, key)), {});
  }
  for (const key of ['__proto__', 'constructor', 'unexpected']) assert.throws(() => configure({}, key, true));
  assert.throws(() => configure({}, 'download', 'false'));
});

test('hiding folders and agent groups preserves native membership, phone pins and preferences', async () => {
  const db = storage();
  const prefs = new SidebarPreferences(db);
  await Promise.all([
    prefs.edit({ action: 'create', name: 'Test', sessionId: 'a' }, () => 'f'),
    prefs.edit({ action: 'pin', id: 'f', pinned: true }),
    prefs.feature('folders', false), prefs.feature('grouping', false),
  ]);
  const again = new SidebarPreferences(db);
  await again.ready;
  const source = { preferences: again, ctx: { workspaceRegistry: { pinnedSessionIds: ['a'] } },
    rows: new Map([['a', { row: { id: 'remote' } }]]), rowIds: new Map([['remote', 'a']]) };
  const list = () => phoneAction(source, 'sidebar', { action: 'list' });
  assert.deepEqual(await list(), { pins: ['remote'], folders: [] });
  assert.equal(visibleView(again.state).mode, 'projects');
  const group = () => projectSidebar([], { a: { projectionValues: { agentConnectOrigin: { id: 'dev' } } } }, again.state);
  assert.deepEqual(group().flatMap((g: any) => g.sessionIds), ['a']);
  await assert.rejects(again.edit({ action: 'delete', id: 'f' }), /关闭/);
  await again.feature('folders', true);
  assert.deepEqual((await list()).folders, [{id:'f', name:'Test', pinned:true, members:['remote']}]);
  assert.equal(group()[0].title, 'Test');
  await again.edit({ action: 'delete', id: 'f' });
  assert.equal(enabled(again.state, 'grouping'), false);
  await again.feature('grouping', true);
  assert.equal(visibleView(again.state).mode, 'agents');
});

test('disabled operations reject stale requests before contacting agents', async () => {
  const source = { preferences: { state: { features: { rewind:false, dispatch:false, handoff:false, insights:false, download:false } } },
    rowIds:new Map(), rows:new Map([['s',{row:{id:'s'}}]]), async start() {} };
  for (const action of ['rollback','rewindPreview','dispatchGroup','agentTargets','handoff','contextInsight'])
    for (const sessionId of ['s','native']) await assert.rejects(runTool(source, {action, sessionId}), /关闭/);
  await assert.rejects(phoneAction(source, 'mobileRewind', { key:'s' }), /关闭/);
  const routes = new Map();
  bindDesktop({ effect:(fn:any)=>fn(), connection:{ fetch:{ register:(r:any)=>routes.set(r.path,r.fetch) } } },source);
  const reply = await routes.get('/api/agent-connect/saveAttachment')(new Request('http://localhost/?sessionId=s'));
  assert.equal(reply.status,404);
});

test('migrate disabled suggestions and opt back into each provider independently', () => {
  const old = {features:savedFeatures({prediction:false, autoTitle:true})};
  assert.deepEqual(old.features, {codexPrediction:false, kimiPrediction:false, claudePrediction:false});
  const next = configure(old, 'codexPrediction', true);
  for (const provider of ['codex','codex-local']) assert.equal(enabled(next, predictionKey(provider)), true);
  for (const provider of ['kimi','kimi-local','deepseek']) assert.equal(enabled(next, predictionKey(provider)), false);
});

test('phone artifact reads require downloads enabled and the mapped imported session', async()=>{
  const source={rowIds:new Map([['key','id']]),rows:new Map([['id',{summary:{agentAvailable:true},row:{id:'key',provider:'openclaw'}}]]),preferences:{state:{features:{download:false}}},call:async(_:string,v:any)=>v.request};
  await assert.rejects(phoneAction(source,'sessionOutput',{key:'key'}),/关闭/);
  source.preferences.state.features.download=true;
  await assert.rejects(phoneAction(source,'sessionOutput',{key:'other'}),/未提供/);
  assert.deepEqual(await phoneAction(source,'sessionOutput',{key:'key',id:'abc'}),{op:'artifactBytes',id:'abc'});
});
