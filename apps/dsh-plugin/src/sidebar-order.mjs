import { folderPrefix } from './folders.mjs';
import { visibleView } from './enhancements.mjs';

const isGroup = (id) => id?.startsWith('agent-connect-view/');
const isImported = (id) => id?.startsWith('agent-connect-');

function ranked(rows, order, identity) {
  if (!order?.length) return rows;
  const rank = new Map(order.map((id, i) => [id, i]));
  const index = (row) => rank.get(identity(row)) ?? order.length;
  return [...rows].sort((a, b) => index(a) - index(b));
}

export function orderedGroups(items, state) {
  const prefs = visibleView(state);
  const layout = prefs.orders?.[prefs.mode];
  if (!layout) return items;
  const pinned = new Set(prefs.folders?.filter((f) => f.pinned).map((f) => folderPrefix + f.id));
  const ordered = ranked(items, layout.groups, (w) => w.workspaceId);
  return ordered
    .sort((a, b) => Number(pinned.has(b.workspaceId)) - Number(pinned.has(a.workspaceId)))
    .map((w) => {
      const ids = ranked(w.sessionIds, layout.members?.[w.workspaceId], (id) => id);
      return ids === w.sessionIds ? w : { ...w, sessionIds: ids };
    });
}

function move(ids, id, before) {
  if (!ids.includes(id) || (before != null && !ids.includes(before)))
    throw Error('分组内容已变化，请刷新后重试');
  if (before === id) return ids;
  const next = ids.filter((key) => key !== id);
  next.splice(before == null ? next.length : next.indexOf(before), 0, id);
  return next;
}

// Native registries cannot store synthetic group IDs. Keep only explicit
// owner gestures in profile storage, separately for each sidebar layout.
export function sidebarRoutes(source, feed) {
  const views = () => feed(source, source.nativeProjects);
  const reorder = (original, input, ...args) => {
    const { workspaceId, beforeWorkspaceId, sessionId, beforeSessionId } = input;
    const group = views().find((w) => w.workspaceId === workspaceId);
    const projected =
      isGroup(workspaceId) ||
      isGroup(beforeWorkspaceId) ||
      (sessionId ? group?.sessionIds.some(isImported) : views().some((w) => isGroup(w.workspaceId)));
    if (!projected) return original(input, ...args);
    return source.preferences
      .change((state) => {
        const { mode } = visibleView(state);
        const layout = { ...state.orders?.[mode] };
        if (sessionId) {
          const ids = views().find((w) => w.workspaceId === workspaceId)?.sessionIds || [];
          layout.members = { ...layout.members, [workspaceId]: move(ids, sessionId, beforeSessionId) };
        } else
          layout.groups = move(
            views().map((w) => w.workspaceId),
            workspaceId,
            beforeWorkspaceId,
          );
        return { ...state, orders: { ...state.orders, [mode]: layout } };
      })
      .then(() => {
        source.invalidateGroups();
        const rows = views();
        if (!sessionId) return { workspaceIds: rows.map((w) => w.workspaceId) };
        const workspace = rows.find((w) => w.workspaceId === workspaceId);
        if (!workspace) throw Error('分组已移除');
        return { workspace };
      });
  };
  const edit =
    (action) =>
    async (original, input, ...args) => {
      const { workspaceId, title } = input;
      if (!isGroup(workspaceId)) return original(input, ...args);
      if(workspaceId.startsWith(folderPrefix+'shared-'))throw Error('请在共享电脑管理此文件夹');
      if (!workspaceId.startsWith(folderPrefix))
        throw Error('自动分组由当前分类生成，请在侧栏切换分类或管理设备');
      await source.preferences.edit({ action, id: workspaceId.slice(folderPrefix.length), name: title });
      source.invalidateGroups();
      return action === 'delete'
        ? { deleted: true }
        : { workspace: views().find((w) => w.workspaceId === workspaceId) };
    };
  return {
    insertBefore: reorder,
    insertSessionBefore: reorder,
    rename: edit('rename'),
    delete: edit('delete'),
  };
}
