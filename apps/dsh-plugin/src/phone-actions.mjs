import { sharedLayout } from './forwarded-sidebar.mjs';
import { scheduleCommand } from '../../../packages/dsh-config/src/schedules.mjs';
import { sessionOperation } from './native-operations.mjs';
import { visibleView, requireFeature } from './enhancements.mjs';
import { agentProfile, sourceAgent } from '@agento/core/agent-profiles';
import { nativeCall } from './session-mirror.mjs';
import { randomUUID } from 'node:crypto';
import { pinImportedSession } from './workspaces.mjs';
import { orderedGroups } from './sidebar-order.mjs';
import { folderPrefix } from './folders.mjs';
import { sessionId } from './history.mjs';

const names = { kimi: 'Kimi', codex: 'Codex', claude: 'Claude', dsh: 'DSH', hermes: 'Hermes' };
// The phone names a conversation by its key. Only an imported session becomes a board target.
function boardInput(source, input) {
  if (input.key === undefined) return input;
  const { key, ...rest } = input;
  const id = source.rowIds.get(key), row = source.rows.get(id)?.row;
  if (!id || row?.id !== key) throw Error('这个对话暂不支持关联看板');
  const device = source.index.devices.find((d) => d.id === row.deviceId);
  return {
    ...rest,
    target: {
      sessionId: id,
      deviceId: row.deviceId,
      cwd: row.cwd || '',
      label: (names[sourceAgent(row)] || 'Agent') + (device?.name ? ' · ' + device.name : ''),
      title: String(row.title || '当前对话').slice(0, 180),
    },
  };
}

// Translate only imported sessions. Never pass a phone-supplied DSH id to the registry.
export async function phoneAction(source, method, input) {
  if (source.disposed || source.recovering) throw Error('DSH 正在重连');
  if (method === 'schedules') return scheduleCommand(source.ctx, input.action, input);
  if (method === 'kanban') {
    if (!source.phoneBoard) return { available: false };
    const data = source.phoneBoard(boardInput(source, input));
    return {
      ...data,
      available: true,
      cards: data.cards.map(({ sessionId, ...c }) => ({ ...c, key: source.rows.get(sessionId)?.row?.id })),
    };
  }
  const id = source.rowIds.get(input.key);
  if (method === 'sessionOutput') {
    await requireFeature(source, 'download');
    const entry = source.rows.get(id);
    if (!entry || entry.row.id !== input.key || !agentProfile(entry.row).outputs)
      throw Error('会话未提供产物');
    const request = input.id
      ? { op: 'artifactBytes', id: input.id }
      : { op: 'artifacts', cursor: input.cursor };
    return nativeCall(source, id, request);
  }
  if (method === 'sessionTools') {
    if (!id || source.rows.get(id)?.row.id !== input.key) throw Error('会话不可用');
    const { thread, done } = source.acquire(id);
    try {
      await thread.watch;
      const deadline = Date.now() + 8000;
      while (!thread.closed && !thread.live && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 80));
      return await sessionOperation(source, id, { op: input.op, cursor: input.cursor, text: input.text });
    } finally {
      done();
    }
  }
  if (method === 'mobileRewind') {
    await requireFeature(source, 'rewind');
    if (!id) throw Error('会话不可用');
    const { thread, done } = source.acquire(id);
    try {
      await thread.watch;
      const deadline = Date.now() + 8000;
      while (!thread.closed && !thread.live && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 80));
      await thread.mediaQueue;
      const turn = thread.history.turns().find((t) => t.turn_id === input.turn);
      if (
        !turn ||
        thread.history.rewindOpener(turn)?.item_id !== input.item ||
        thread.history.turns().at(-1)?.turn_id !== input.tail
      )
        throw Error('历史已变化，请重新选择已结束的轮次');
      const messageId = sessionId(JSON.stringify([input.key, input.turn, input.item]));
      if (input.revision === undefined)
        return await source.rewind(id, { action: 'rewindPreview', messageId });
      return await source.rewind(id, {
        action: 'rollback',
        messageId,
        confirm: id,
        revision: input.revision,
      });
    } finally {
      done();
    }
  }
  if (method !== 'sidebar') throw Error('不支持的手机操作');
  await source.preferences.ready;
  const registry = source.ctx.workspaceRegistry;
  if (input.action !== 'list') {
    if (!id || !source.rows.has(id) || source.archives.rows.has(id)) throw Error('会话已不可用');
    if (input.action === 'pin') {
      if (input.pinned) await pinImportedSession(source, id);
      else await registry.unpinSession(id);
    } else {
      if (!['create', 'move', 'folderPin'].includes(input.action)) throw Error('无法整理会话');
      await source.preferences.edit(
        { ...input, sessionId: id, action: input.action === 'folderPin' ? 'pin' : input.action },
        randomUUID,
      );
      source.invalidateGroups();
    }
  }
  const keys = (ids) => ids.filter(id=>!source.hidden?.(id)).map((k) => source.rows.get(k)?.row.id).filter(Boolean);
  const { prefs, pins } = sharedLayout(source);
  const folders = (visibleView(prefs).folders || []).map((f) => ({
    workspaceId: folderPrefix + f.id,
    sessionIds: f.members,
    folder: f,
  }));
  return {
    pins: keys([...new Set([...(registry?.pinnedSessionIds || []), ...pins])]),
    folders: orderedGroups(folders, source.preferences.state).map(({ folder: f, sessionIds }) => ({
      id: f.id,
      name: f.name,
      pinned: f.pinned,
      members: keys(sessionIds),
    })),
  };
}
