import {sharedLayout} from './forwarded-sidebar.mjs';
import { projectSidebar } from './sidebar-projection.mjs';
import { basename } from 'node:path';

import { sessionId } from './history.mjs';

// Imported ids live in SessionSource, outside DSH's session log. Let the
// registry perform its normal queued, durable pin with a lookup scoped to
// this one request. Never modify the shared registry or open an Agent thread.
export async function pinImportedSession(source, id) {
  const registry = source.ctx.workspaceRegistry;
  const known = () => !source.disposed && source.rows.has(id) &&
    !source.archives.rows.has(id) && !source.archives.pending.has(id);
  if (!known()) throw Error('该会话已归档或不可用');
  const scoped = new Proxy(registry, {
    get(target, key) {
      if (key === 'sessionKnown') return candidate => candidate === id && known();
      return target[key];
    },
  });
  await scoped.pinSession(id);
  return { pinnedSessionIds: [...registry.pinnedSessionIds] };
}

export function deviceProjects(rows, devices) {
  const groups = new Map();
  for (const [id, { row, summary }] of rows) {
    if (!row.cwd?.startsWith('/')) continue;
    const workspaceId = sessionId(JSON.stringify(['workspace', row.deviceId, row.cwd]));
    let group = groups.get(workspaceId);
    if (!group) {
      const device = devices.get(row.deviceId);
      const stamp = new Date(summary.updatedAt).toISOString();
      const title = device.name + ' · ' + (basename(row.cwd) || '/');
      group = {
        deviceId: device.id,
        view: { workspaceId, path: row.cwd, title, sessionIds: [], createdAt: stamp, updatedAt: stamp },
      };
      groups.set(workspaceId, group);
    }
    group.view.sessionIds.push(id);
  }
  return groups;
}

export function projectFeed(source, nativeItems) {
  const rows = Object.fromEntries(
    [...source.localIds].filter(id=>!source.hidden?.(id)).map((id) => [id, { updatedAt: source.localUpdated?.get(id) || 0 }]),
  );
  for (const [id, entry] of source.listed?.() ?? source.rows)
    rows[id] = {
      projectionValues: entry.summary.projections.values,
      cwd: entry.row.cwd,
      updatedAt: entry.summary.updatedAt,
    };
  const visible = source.delegated?.size ? nativeItems.map(w => ({
    ...w, sessionIds:w.sessionIds.filter(id=>!source.hidden(id)),
  })) : nativeItems;
  const {prefs,ranks}=sharedLayout(source);
  const groups=projectSidebar(visible, rows, prefs, source.workspaceEnvironments);
  if(ranks.size)for(const group of groups){
    if(prefs.orders?.[prefs.mode]?.members?.[group.workspaceId])continue;
    group.sessionIds=[...group.sessionIds].sort((a,b)=>(ranks.get(a)??Infinity)-(ranks.get(b)??Infinity));
  }
  return groups;
}

// Merge DSH's workspace feed and device-project changes into the stock workspace picker.
export async function* followProjects(source, original, signal) {
  const queue = [];
  let wake,
    failure,
    ended = false,
    baseline,
    previous;
  const notify = () => wake?.();
  const push = (frame) => {
    queue.push(frame);
    notify();
  };
  let nativeItems = [], lastArchived, environments;
  const archived = () => source.archives?.merge(baseline.archivedSessionIds) ?? baseline.archivedSessionIds;
  let lastPins;
  const pins=()=>lastPins=[...new Set([...(baseline.pinnedSessionIds||[]),...sharedLayout(source).pins])];
  const withArchives = meta => ({ ...meta, ...(baseline.pinnedSessionIds && {pinnedSessionIds:pins()}), archivedSessionIds: lastArchived = archived() });
  const snapshot = items => withArchives({
    ...baseline, items,
    // On 0.4 an environment can change independently of its workspace.
    // Replacements must reflect the latest resources and the projected order.
    ...(environments && { environments: items.map(item => environments.get(item.defaultEnvironmentId)).filter(Boolean) }),
  });
  const changed = (deletedId) => {
    if (!baseline) return;
    source.nativeProjects = nativeItems;
    const items = projectFeed(source, nativeItems);
    const next = new Map(items.map((w) => [w.workspaceId, w]));
    const updates = [...next].filter(([id, view]) => JSON.stringify(previous.get(id)) !== JSON.stringify(view));
    // DSH tombstones a removed workspace for the lifetime of the client.
    // Hiding a group (including its last device going away) is reversible.
    // Replace membership atomically and keep the latest pin/archive sets.
    if (updates.length > 3 || [...previous.keys()].some(id => id !== deletedId && !next.has(id))) {
      push({ type: 'replace', value: snapshot(items) });
      previous = next;
      return;
    }
    const oldPins=lastPins;
    if (baseline.pinnedSessionIds && JSON.stringify(oldPins)!==JSON.stringify(pins()))
      push({type:'pinned',pinnedSessionIds:lastPins});
    const ids = archived();
    if (JSON.stringify(lastArchived) !== JSON.stringify(ids))
      push({ type: 'archived', archivedSessionIds: lastArchived = ids });
    for (const [id, view] of updates) {
      // A grouping change can reveal a native project the client has never seen.
      const environment = environments?.get(view.defaultEnvironmentId);
      if (environment && previous.get(id)?.defaultEnvironmentId !== view.defaultEnvironmentId)
        push({ type: 'environment', environment });
      push({ type: 'upsert', workspace: view });
    }
    if (previous.has(deletedId) && !next.has(deletedId)) push({ type: 'remove', workspaceId: deletedId });
    if (JSON.stringify([...previous.keys()]) !== JSON.stringify([...next.keys()]))
      push({ type: 'order', workspaceIds: [...next.keys()] });
    previous = next;
  };
  const controller = new AbortController(),
    abort = () => {
      controller.abort();
      notify();
    };
  if (signal.aborted) return;
  signal.addEventListener('abort', abort, { once: true });
  source.groupListeners.add(changed);
  const pump = (async () => {
    try {
      for await (const frame of original(controller.signal)) {
        if (frame.type === 'baseline' || frame.type === 'replace') {
          await source.preferences?.ready;
          const { items: received, ...metadata } = frame.value;
          baseline = metadata;
          environments = Array.isArray(metadata.environments)
            ? new Map(metadata.environments.map(env => [env.environmentId, env]))
            : undefined;
          source.workspaceEnvironments = !!environments;
          nativeItems = received;
          source.nativeProjects = nativeItems;
          const items = projectFeed(source, nativeItems);
          previous = new Map(items.map((w) => [w.workspaceId, w]));
          push({ ...frame, value: snapshot(items) });
        } else if (frame.type === 'environment') {
          const { environment } = frame;
          environments?.set(environment.environmentId, environment);
          if ([...previous.values()].some(w => w.defaultEnvironmentId === environment.environmentId)) push(frame);
        } else if (frame.type === 'environmentRemoved') {
          environments?.delete(frame.environmentId);
          push(frame);
        } else if (frame.type === 'upsert') {
          const index = nativeItems.findIndex((w) => w.workspaceId === frame.workspace.workspaceId);
          nativeItems = [...nativeItems];
          if (index < 0) nativeItems.push(frame.workspace);
          else nativeItems[index] = frame.workspace;
          changed();
        } else if (frame.type === 'remove') {
          nativeItems = nativeItems.filter((w) => w.workspaceId !== frame.workspaceId);
          changed(frame.workspaceId);
        } else if (frame.type === 'order') {
          const order = new Map(nativeItems.map((w) => [w.workspaceId, w]));
          nativeItems = frame.workspaceIds.map((id) => order.get(id)).filter(Boolean);
          changed();
        } else {
          if (frame.type === 'pinned') { baseline.pinnedSessionIds = frame.pinnedSessionIds; source.syncPhoneGroups?.();push({...frame,pinnedSessionIds:pins()});continue; }
          if (frame.type === 'archived') baseline.archivedSessionIds = frame.archivedSessionIds;
          push(frame.type === 'archived' ? withArchives(frame) : frame);
        }
      }
    } catch (e) {
      failure = e;
    } finally {
      ended = true;
      notify();
    }
  })();
  try {
    while (!signal.aborted) {
      if (queue.length) yield queue.shift();
      else if (ended) {
        if (failure) throw failure;
        break;
      } else
        await new Promise((resolve) => {
          wake = resolve;
        });
    }
  } finally {
    source.groupListeners.delete(changed);
    signal.removeEventListener('abort', abort);
    controller.abort();
    await pump;
  }
}
