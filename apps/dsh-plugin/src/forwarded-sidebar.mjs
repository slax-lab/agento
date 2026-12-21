import { sessionId } from './history.mjs';
import { visibleView } from './enhancements.mjs';
import { orderedGroups } from './sidebar-order.mjs';
import { folderPrefix } from './folders.mjs';

// Export only metadata for the exact rows the host already authorised. Never
// serialize workspace IDs, other members or local preference objects.
export async function sidebarMetadata(source, { keys, native }) {
  await source.preferences.ready;
  const state = visibleView(source.preferences.state);
  const groups = orderedGroups(
    (state.folders || []).map((folder) => ({
      folder,
      workspaceId: folderPrefix + folder.id,
      sessionIds: folder.members,
    })),
    state,
  );
  const index = new Map();
  groups.forEach(({ folder, sessionIds }, order) =>
    sessionIds.forEach((id, rank) => {
      index.set(id, { id: sessionId(folder.id), name: folder.name, pinned: !!folder.pinned, order, rank });
    }),
  );
  const pins = new Map((source.ctx.workspaceRegistry.pinnedSessionIds || []).map((id, i) => [id, i]));
  const ranks = new Map();
  for (const ids of Object.values(state.orders?.[state.mode]?.members || {}))
    ids.forEach((id, i) => ranks.set(id, i));
  return keys.map((key) => {
    const id = native ? key : source.rowIds.get(key) || sessionId(key);
    return {
      folder: index.get(id),
      pin: pins.get(id),
      hidden: source.hidden(id),
      rank: ranks.get(id),
      mode: state.mode,
    };
  });
}

// Project host layout without writing it to the receiving computer's registry.
// A local folder takes precedence when both owners organised the same chat.
export function sharedLayout(source) {
  const prefs = source.preferences?.state;
  const local = new Set(prefs?.folders?.flatMap((f) => f.members));
  const folders = new Map(),
    pins = [],
    ranks = new Map();
  for (const [id, { row }] of source.rows) {
    const meta = row?.provider === 'relay' && row.layout;
    if (!meta || source.hidden?.(id)) continue;
    if (Number.isSafeInteger(meta.pin)) pins.push([id, meta.pin]);
    const f = meta.folder;
    if (!f || local.has(id) || typeof f.name !== 'string' || !f.name.trim()) {
      if (meta.mode === prefs?.mode && Number.isSafeInteger(meta.rank)) ranks.set(id, meta.rank);
      continue;
    }
    const peer = JSON.parse(row.deviceId)[1].split(':')[0];
    const key = 'shared-' + sessionId(JSON.stringify([peer, f.id]));
    if (!folders.has(key))
      folders.set(key, {
        id: key,
        name: f.name.slice(0, 64),
        pinned: f.pinned === true,
        createdAt: '1970-01-01T00:00:00.000Z',
        order: f.order,
        members: [],
      });
    folders.get(key).members.push([id, f.rank]);
  }
  const ids = (items) => items.sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  const shared = [...folders.values()]
    .sort((a, b) => a.order - b.order)
    .map((f) => ({ ...f, members: ids(f.members) }));
  return {
    pins: ids(pins),
    ranks,
    prefs: shared.length ? { ...prefs, folders: [...(prefs?.folders || []), ...shared] } : prefs,
  };
}
