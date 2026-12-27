import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registryProjects } from '../src/native-projects.mjs';
import { placeDrafts, projectSidebar } from '../src/sidebar-projection.mjs';
import { followProjects } from '../src/workspaces.mjs';

const createdAt = '2026-01-01T00:00:00.000Z';
const origin = { id: 'peer', agent: 'Kimi', device: 'Mac', deviceId: 'peer' };
const remote = { cwd: '/remote/code', projectionValues: { agentConnectOrigin: origin } };
const project = {
  workspaceId: 'native', defaultEnvironmentId: 'env', sessionIds: ['local'], path: '/local/repo',
  title: 'repo', createdAt, updatedAt: createdAt,
};
const environment = {
  environmentId: 'env', resources: [{ kind: 'dir', path: project.path }], createdAt, updatedAt: createdAt,
};
const empty = { pinnedSessionIds: [], archivedSessionIds: [], items: [] };

test('DSH 0.4 resolves the current native directory, never a projected or stale path', () => {
  let directory = '/first';
  const entity = { id: 'w', defaultEnvironmentId: 'env', path: '/outdated' };
  const registry = {
    list: () => [
      entity,
      { workspaceId: 'agent-connect-view/project/code', path: '/remote/code' },
      { defaultEnvironmentId: 'agent-connect-view/device/peer', path: '/remote/code' },
    ],
    environments: { mainDirectory(id: string) { assert.equal(id, 'env'); return directory; } },
  };
  assert.deepEqual(registryProjects(registry), [{ workspace: entity, path: directory }]);
  directory = '/moved';
  assert.equal(registryProjects(registry)[0].path, directory);
  assert.deepEqual(registryProjects({ list: registry.list }), []);
  const legacy = { path: '/legacy' };
  assert.deepEqual(registryProjects({ list: () => [legacy] }), [{ workspace: legacy, path: legacy.path }]);
});

test('virtual groups and draft destinations have independent ids without host environments on DSH 0.4', () => {
  const rows = { local: {}, 'agent-connect-r': remote };
  for (const mode of ['agents', 'devices', 'projects', 'flat']) {
    const prefs = { mode, folders: [{ id: 'abc', name: 'Folder', createdAt, members: [] }] };
    const views = projectSidebar([], rows, prefs, true);
    assert.ok(views.length > 1);
    for (const group of views) {
      assert.equal(group.defaultEnvironmentId, group.workspaceId);
      assert.match(group.defaultEnvironmentId, /^agent-connect-view\//);
      assert.equal('resources' in group, false);
    }
    for (const group of projectSidebar([], rows, prefs)) assert.equal('defaultEnvironmentId' in group, false);
  }
  const items = projectSidebar([], { draft: {} }, { mode: 'agents' }, true);
  const moved = placeDrafts({ items, environments: [] }, new Map([['draft', { ...origin, label: 'Mac' }]]));
  assert.deepEqual(moved.environments, []);
  assert.equal(moved.items[1].defaultEnvironmentId, 'agent-connect-view/agent/peer');
  assert.deepEqual(moved.items[1].sessionIds, ['draft']);
});

test('a DSH 0.4 feed keeps the latest native environment through group changes and removes it on deletion', async () => {
  const source = {
    preferences: { state: { mode: 'agents' } }, localIds: new Set(), rows: new Map(),
    groupListeners: new Set<() => void>(),
  };
  const change = (mode: string) => {
    source.preferences.state.mode = mode;
    source.groupListeners.forEach(listener => listener());
  };
  const updated = { ...environment, resources: [{ kind: 'dir', path: '/local/moved' }] };
  const moved = { ...project, path: '/local/moved' };
  async function* original() {
    yield { type: 'baseline', value: { ...empty, items: [project], environments: [environment] } };
    yield { type: 'environment', environment: updated };
    yield { type: 'upsert', workspace: moved };
    // No agent groups are visible. Revealing a project now uses an upsert.
    change('projects');
    change('flat');
    change('projects');
    yield { type: 'remove', workspaceId: project.workspaceId };
    yield { type: 'environmentRemoved', environmentId: environment.environmentId };
    change('flat');
    change('projects');
  }
  const frames = [];
  for await (const frame of followProjects(source, original, new AbortController().signal)) frames.push(frame);
  assert.deepEqual(frames[0], { type: 'baseline', value: { ...empty, environments: [] } });
  assert.deepEqual(frames[1], { type: 'environment', environment: updated });
  assert.deepEqual(frames[2], { type: 'upsert', workspace: moved });
  assert.deepEqual(frames[3], { type: 'order', workspaceIds: ['native'] });
  assert.equal(frames[4].value.items[0].defaultEnvironmentId, 'agent-connect-view/all');
  assert.deepEqual(frames[4].value.environments, []);
  assert.deepEqual(frames[5], { type: 'replace', value: { ...empty, items: [moved], environments: [updated] } });
  assert.deepEqual(frames[6], { type: 'remove', workspaceId: 'native' });
  assert.deepEqual(frames[8], { type: 'environmentRemoved', environmentId: 'env' });
  assert.deepEqual(frames.at(-1), { type: 'replace', value: { ...empty, environments: [] } });
});
