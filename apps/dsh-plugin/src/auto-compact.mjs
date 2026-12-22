import { enabled } from './enhancements.mjs';

// Watch only transitions observed in this live subscription. Reading saved
// history or reconnecting to a completed turn must not mutate the session.
export function observeCompaction(source, id, thread, data, previous) {
  if (data.features) thread.canCompact = data.features.compact && !data.features.readOnly;
  const current = thread.history.conversation;
  const tail = current.turns.at(-1);
  const usage = current.context;
  const live = thread.live && !data.patch?.reset && !current.error && !current.compacting;
  if (usage && !usage.estimated && usage.total > 0 && usage.used < usage.total * 0.85)
    thread.compactRequested = false;
  if (!live || !tail || tail.turn_id !== thread.compactTurn) {
    clearTimeout(thread.compactTimer);
    thread.compactTurn = undefined;
    thread.freshUsage = false;
  }
  if (!live || !tail || (tail.kind && tail.kind !== 'agent')) return;
  if (tail.items?.some(item => item.compaction)) {
    clearTimeout(thread.compactTimer);
    return;
  }
  if (tail.status === 'running') thread.compactTurn = tail.turn_id;
  if (thread.compactTurn !== tail.turn_id) return;
  if (usage && !usage.estimated && usage.total > 0 && Number.isFinite(usage.used) &&
      (usage.used !== previous?.used || usage.total !== previous?.total)) {
    thread.freshUsage = true;
  }
  if (tail.status !== 'ended' || tail.outcome !== 'completed' || !thread.freshUsage ||
      thread.compactRequested || !thread.canCompact || !usage || usage.estimated ||
      usage.used < usage.total * 0.85 || !enabled(source.preferences?.state, 'autoCompact')) return;
  clearTimeout(thread.compactTimer);
  thread.compactTimer = setTimeout(() => {
    const c = thread.history.conversation;
    const last = c.turns.at(-1);
    if (thread.closed || !thread.live || !thread.canCompact || thread.compactRequested ||
        !enabled(source.preferences?.state, 'autoCompact') || last?.turn_id !== tail.turn_id ||
        last.status !== 'ended' || last.outcome !== 'completed' || c.compacting || c.error ||
        !c.context || c.context.estimated || c.context.used < c.context.total * 0.85 ||
        c.interactions.length || thread.mirror?.rows.length || source.queues.get(id)?.items.length ||
        source.rewinding.has(id) || source.delivering?.has(id) || source.remoteRunning(id)) return;
    thread.compactRequested = true;
    source.call('studio', {action:'compact', key:thread.history.row.id, afterTurn:tail.turn_id})
      .catch(error => source.ctx.logger?.warn?.('Agento 自动压缩未执行 · ' + error.message));
  }, 1200);
}
