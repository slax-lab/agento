import { orderedGroups } from './sidebar-order.mjs';
import { visibleView } from './enhancements.mjs';
import { folderPrefix } from './folders.mjs';

const localDSH = { local: true, agent: 'DSH', device: '本机', deviceId: 'localhost' };
const bonjourName = /^([^./]+)\.local\.?$/i;
const leaf = (path) => path.replace(/\/+$/, '').split('/').pop() || path;
const projectKey = (path) => leaf(path).toLowerCase();
const located = (cwd) => typeof cwd === 'string' && cwd.startsWith('/') && cwd !== '/';

// Supply workspace data to DSH. The native browser owns rows, ordering,
// selection, pinned items, filters and all rendering.
export function projectSidebar(workspaces, byId, prefs, environments = workspaces.some(w => w.defaultEnvironmentId != null)) {
  const groups = projectedGroups(workspaces, byId, prefs);
  if (!environments) return groups;
  // The 0.4 WorkspaceView codec requires an id even for display-only groups.
  // Reserve their own virtual ids. Never bind remote paths to a host environment.
  return groups.map(group => group.workspaceId.startsWith('agent-connect-')
    ? { ...group, defaultEnvironmentId: group.workspaceId }
    : group);
}

function projectedGroups(workspaces, byId, prefs) {
  if (!prefs) return workspaces;
  prefs = visibleView(prefs);
  if (!prefs.folders?.length) return orderedGroups(baseGroups(workspaces, byId, prefs), prefs);
  const assigned = new Set(), top = [], rest = [];
  for (const f of prefs.folders) {
    const sessionIds = f.members.filter(id => Object.hasOwn(byId, id) && !byId[id].parentSessionId);
    for (const id of sessionIds) assigned.add(id);
    (f.pinned ? top : rest).push({
      workspaceId: folderPrefix + f.id, path: '/agent-connect-folder-' + f.id,
      title: f.name, createdAt: f.createdAt, updatedAt: f.createdAt, sessionIds,
    });
  }
  // Only project the sidebar. DSH keeps the actual workspace and pin records.
  const available = Object.fromEntries(Object.entries(byId).filter(([id]) => !assigned.has(id)));
  const projects = workspaces.map(w => ({ ...w, sessionIds: w.sessionIds.filter(id => !assigned.has(id)) }));
  return orderedGroups([...top, ...baseGroups(projects, available, prefs), ...rest], prefs);
}

function baseGroups(workspaces, byId, prefs) {
  const devices = new Map();
  const heading = (id, title, members, created = '1970-01-01T00:00:00.000Z', path) => ({
    workspaceId: 'agent-connect-view/' + id,
    title,
    path: path || '/' + encodeURIComponent(id),
    sessionIds: members,
    createdAt: created,
    updatedAt: created,
  });
  if (prefs.mode === 'flat')
    return [heading('all', '全部会话', Object.keys(byId).filter(id => !byId[id].parentSessionId))];
  if (prefs.mode === 'agents') {
    // Feed the stock workspace rows. Distinct accounts and devices must retain
    // their own creation target, even when the hostnames are the same.
    const agents = new Map();
    for (const [id, session] of Object.entries(byId)) {
      if (session.parentSessionId) continue;
      const origin = session.projectionValues?.agentConnectOrigin;
      const key = origin ? 'agent/' + encodeURIComponent(origin.id || origin.deviceId) : 'dsh';
      if (!agents.has(key)) {
        const title = !origin ? 'DSH' : origin.local ? origin.agent : origin.agent + ' · ' + origin.device;
        agents.set(key, { rank: !origin ? 0 : origin.local ? 1 : 2, offline: true, view: heading(key, title, []) });
      }
      const group = agents.get(key);
      group.offline &&= origin?.online === false;
      group.view.sessionIds.push(id);
    }
    return [...agents.values()].sort((a, b) => a.rank - b.rank || a.view.title.localeCompare(b.view.title, 'zh'))
      .map(({ view, offline }) => offline ? { ...view, title: view.title + ' · 离线' } : view);
  }
  if (prefs.mode !== 'devices') {
    const time = (id) => byId[id]?.updatedAt || 0;
    const buckets = new Map(),
      chats = [];
    for (const [id, s] of Object.entries(byId)) {
      if (s.parentSessionId || !s.projectionValues?.agentConnectOrigin) continue;
      if (!located(s.cwd)) {
        chats.push(id);
        continue;
      }
      const key = projectKey(s.cwd);
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, (bucket = { ids: [], path: s.cwd, updated: -1 }));
      bucket.ids.push(id);
      if (time(id) > bucket.updated) {
        bucket.updated = time(id);
        bucket.path = s.cwd;
      }
    }
    const projects = [];
    for (const w of workspaces) {
      if (w.workspaceId.startsWith('agent-connect-')) continue;
      const own = w.sessionIds;
      const key = located(w.path) ? projectKey(w.path) : undefined;
      const bucket = key === undefined ? undefined : buckets.get(key);
      if (bucket) buckets.delete(key);
      const sessionIds = bucket ? [...new Set([...own, ...bucket.ids])] : own;
      projects.push({
        view: bucket ? { ...w, sessionIds } : w,
        // Workspace metadata changes on its own; only session activity orders projects.
        updated: Math.max(bucket?.updated ?? -1, ...own.map(time)),
      });
    }
    for (const [key, bucket] of buckets)
      projects.push({
        view: heading('project/' + encodeURIComponent(key), leaf(bucket.path), bucket.ids, undefined, bucket.path),
        updated: bucket.updated,
      });
    projects.sort((a, b) => b.updated - a.updated);
    return [
      ...projects.map((p) => p.view),
      ...(chats.length ? [heading('chats', '其他对话', chats)] : []),
    ];
  }
  for (const [id, s] of Object.entries(byId)) {
    if (s.parentSessionId) continue;
    const o = s.projectionValues?.agentConnectOrigin || (id.startsWith('agent-connect-') ? null : localDSH);
    if (!o) continue;
    // The same Bonjour host can be listed by several providers. This is a
    // presentation key only; creation still uses the concrete Agent workspace.
    const hostname = !o.local && bonjourName.exec(o.device)?.[1];
    const key = hostname ? 'host/' + hostname.toLowerCase() : 'device/' + encodeURIComponent(o.deviceId);
    if (!devices.has(key)) devices.set(key, heading(key, o.local ? '本机' : hostname || o.device, []));
    devices.get(key).sessionIds.push(id);
  }
  const counts = new Map();
  for (const g of devices.values()) counts.set(g.title, 1 + (counts.get(g.title) || 0));
  for (const g of devices.values())
    if (counts.get(g.title) > 1 && g.workspaceId !== 'agent-connect-view/device/localhost')
      g.title += ' · ' + (byId[g.sessionIds[0]]?.projectionValues?.agentConnectOrigin?.agent || 'DSH');
  return [
    ...[...devices.values()].sort(
      (a, b) =>
        Number(b.title === '本机') - Number(a.title === '本机') ||
        a.title.localeCompare(b.title) ||
        a.workspaceId.localeCompare(b.workspaceId),
    ),
  ];
}

// Only native workspaces can host DSH's new-conversation page.
export function nativeDraftProject(projects, current) {
  const local = projects.filter((p) => !p.workspaceId.startsWith('agent-connect-'));
  return local.find((p) => p.sessionIds.includes(current)) || local[0];
}

// The blank session belongs to DSH for editor/attachment lifetime, but the
// current window's choice determines its position until the first send.
export function placeDrafts(snapshot, destinations) {
  const local = snapshot.items.find(w => w.workspaceId === 'agent-connect-view/dsh');
  if (!local) return snapshot;
  const moves = new Map();
  for (const id of local.sessionIds) {
    const device = destinations.get(id);
    if (!device) continue;
    const key = 'agent-connect-view/agent/' + encodeURIComponent(device.id);
    if (!moves.has(key)) moves.set(key, { device, ids: [] });
    moves.get(key).ids.push(id);
  }
  if (!moves.size) return snapshot;
  const items = snapshot.items.map(item => {
    if (item === local) return { ...local, sessionIds: local.sessionIds.filter(id => !destinations.has(id)) };
    const move = moves.get(item.workspaceId);
    if (!move) return item;
    moves.delete(item.workspaceId);
    return { ...item, sessionIds: [...item.sessionIds, ...move.ids] };
  });
  for (const [workspaceId, { device, ids }] of moves)
    items.push({ ...local, workspaceId, ...(local.defaultEnvironmentId != null && { defaultEnvironmentId: workspaceId }), title: device.local ? device.agent : device.label,
      path: '/' + encodeURIComponent(workspaceId.slice('agent-connect-view/'.length)), sessionIds: ids });
  return { ...snapshot, items };
}
