import test from 'node:test';
import assert from 'node:assert/strict';
import { originOf } from '../src/origin.mjs';
import { SidebarPreferences, rowOrigin } from '../src/sidebar-view.mjs';
import { folderPrefix, flatGroup } from '../src/folders.mjs';
import { projectSidebar } from '../src/sidebar-projection.mjs';
import { workspaceTarget } from '../src/draft-routing.mjs';

test('remote copy uses provider IDs even offline and never changes local IDs', () => {
  for (const [provider, remoteId] of [['codex', '01a26fcc-4f0d-7841-b97e-b403c497e49d'], ['kimi', 'session_abc']]) {
    const row = { id: 'internal', deviceId: 'mac', provider, remoteId };
    const agentConnectOrigin = originOf(row, { remoteId: 'mac', status: 'offline' });
    const list = { byId: { 'agent-connect-hash': { projectionValues: { agentConnectOrigin } } } };
    assert.equal(rowOrigin(list, 'agent-connect-hash').sessionId, remoteId);
    assert.equal(rowOrigin(list, 'native'), undefined);
    assert.equal(originOf(row, { remoteId: 'localhost' }).sessionId, undefined);
  }
});

test('serialized folder edits survive reload, failed edits, mode changes and dissolution', async () => {
  let global: any, fail = false;
  const unit = {
    loadAll: async () => ({ global }),
    setGlobal: async (v: unknown) => { if (fail) throw Error('disk'); global = structuredClone(v); },
    close() {},
  };
  const load = () => new SidebarPreferences({ backend: { get: () => ({ kv: { open: async () => unit } }) } });
  const prefs = load();
  const edit = (input: object) => prefs.edit(input, () => 'a');
  await Promise.all([
    edit({ action: 'create', sessionId: 'remote', name: ' One ' }),
    prefs.select('devices'),
    prefs.edit({ action: 'create', name: 'Two' }, () => 'b'),
    edit({ action: 'move', sessionId: 'remote', id: 'b' }),
    edit({ action: 'pin', id: 'b', pinned: true }),
  ]);
  await assert.rejects(edit({ action: 'rename', id: 'b', name: 'One' }), /已存在/);
  await assert.rejects(edit({ action: 'move', id: 'gone', sessionId: 'remote' }), /不存在/);
  fail = true;
  await assert.rejects(edit({ action: 'delete', id: 'b' }), /disk/);
  fail = false;
  const again = load();
  await again.ready;
  assert.deepEqual(again.state, prefs.state);
  assert.equal(global.mode, 'devices');
  assert.equal(global.folders[1].pinned, true);
  assert.deepEqual(global.folders.map((f: any) => f.members), [[], ['remote']]);
  await edit({ action: 'move', sessionId: 'remote' });
  assert.deepEqual(global.folders[1].members, []);
  await edit({ action: 'delete', id: 'a' });
  await edit({ action: 'delete', id: 'b' });
  assert.deepEqual(global, { mode: 'devices' });
  await again.close();
  await prefs.close();
});

test('mixed folders render once in each layout without changing workspaces or choosing an agent for drafts', () => {
  const remote = { cwd: '/project', projectionValues: { agentConnectOrigin: { id: 'mac', deviceId: 'mac', device: 'Mac', agent: 'Codex' } } };
  const list = { local: {}, remote, other: remote };
  const projects = [{ workspaceId: 'ws', path: '/project', sessionIds: ['local'] }];
  const folders = [
    { id: 'a', name: 'empty', pinned: false, members: [] },
    { id: 'b', name: 'mixed', pinned: true, members: ['remote', 'missing', 'local'] },
  ];
  for (const mode of ['devices', 'projects', 'agents', 'flat']) {
    const groups = projectSidebar(projects, list, { mode, folders });
    assert.equal(groups[0].workspaceId, folderPrefix + 'b');
    assert.deepEqual(groups[0].sessionIds, ['remote', 'local']);
    assert.equal(groups.at(-1).workspaceId, folderPrefix + 'a');
    assert.deepEqual(groups.flatMap((g: any) => g.sessionIds).sort(), ['local', 'other', 'remote']);
    assert.deepEqual(projects[0].sessionIds, ['local']);
    assert.deepEqual(workspaceTarget({}, groups[0].workspaceId), {});
    assert.deepEqual(workspaceTarget({}, flatGroup), {});
    const restored = projectSidebar(projects, list, { mode, folders: [] });
    assert.deepEqual(restored.flatMap((g: any) => g.sessionIds).sort(), ['local', 'other', 'remote']);
  }
});
