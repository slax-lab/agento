// DSH's own sessionStatus service only sees turns stored in its session log.
// Imported sessions have a separate transcript. Merge their reading records at
// the owner gateway without emitting synthetic log events or changing activity.
const imported = (id) => typeof id === 'string' && id.startsWith('agent-connect-');
const empty = (sessionId) => ({
  sessionId,
  completedTurn: 0,
  failed: false,
  readTurn: 0,
  manualUnread: false,
});

export class AgentReading {
  records = new Map();
  listeners = new Set();
  completions = new Map();
  constructor(source) {
    this.source = source;
  }

  update(id, row, history) {
    const previous = this.records.get(id);
    if (!row?.unread && !previous) return;
    if (!row) {
      this.records.delete(id);
      this.completions.delete(id);
      for (const notify of this.listeners) notify(empty(id));
      return;
    }
    // Pagination offsets DSH turn numbers. When a completion beats the final
    // transcript patch, the previous turn must not satisfy its acknowledgement.
    const changed = row.completionId && this.completions.get(id) !== row.completionId;
    if (row.completionId) this.completions.set(id, row.completionId);
    let completedTurn = previous?.completedTurn ?? 0;
    if (row.unread) {
      const tail = history?.conversation.turns.at(-1);
      const number = tail && history.numbers.get(tail.turn_id);
      if (number) {
        // Reconnects can replay the old tail more than once before the
        // completed turn arrives. Keep the fence through every stale patch.
        // Manual reminders can outlive the referenced turn in legacy caches.
        // Only a newly announced completion needs its own transcript event.
        const pending = !row.manualUnread && row.completionId && !row.completionId.startsWith('run:') && !history.numbers.has(row.completionId);
        completedTurn = pending ? Math.max(completedTurn, number + 1) : number;
      } else if (changed) completedTurn++;
      else if (!row.manualUnread) completedTurn ||= 1;
    }
    // Hide stale success in the native row too. Do not write a read receipt
    // to the provider, or acknowledge the new turn while it is in flight.
    const busy = !!(row.isRunning || row.needsAttention) && !row.completionFailed;
    const state = {
      sessionId: id,
      completedTurn,
      failed: !!row.completionFailed,
      readTurn: row.unread && !busy ? 0 : completedTurn,
      manualUnread: !!(row.unread && !busy && row.manualUnread),
    };
    if (previous && Object.keys(state).every((k) => previous[k] === state[k])) return;
    this.records.set(id, state);
    for (const notify of this.listeners) notify(state);
  }

  async mark(original, id, action) {
    if (!imported(id)) return original(id, action);
    const row = this.source.rows.get(id)?.row;
    if (!row) throw Error('会话已移除');
    if (!['read', 'unread', 'acknowledge'].includes(action?.type)) throw Error('无效的已读操作');
    const current = this.records.get(id) || empty(id);
    const read = action.type !== 'unread';
    if (read && (!Number.isSafeInteger(action.throughTurn) || action.throughTurn !== current.completedTurn))
      return;
    if (action.type === 'acknowledge' && (current.manualUnread || !row.unread || current.readTurn >= current.completedTurn)) return;
    await this.source.call('readState', {
      key: row.id, read, readVersion: row.readVersion ?? 0,
      ...(action.type === 'acknowledge' && { acknowledge: true }),
    });
  }

  // The baseline must precede all updates. Keep at most one pending change per
  // conversation for slow subscribers and cancel the native stream on detach.
  async *follow(original, signal) {
    const stop = new AbortController();
    const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    const changes = new Map();
    let wake,
      ended = false,
      failure;
    const notify = (state) => {
      changes.set(state.sessionId, state);
      wake?.();
    };
    const abort = () => wake?.();
    active.addEventListener('abort', abort);
    const it = original(active)[Symbol.asyncIterator]();
    try {
      const [initial] = await Promise.all([it.next(), this.source.waitForIndex?.(undefined, active)]);
      if (initial.done || active.aborted) return;
      if (initial.value.type !== 'baseline') throw Error('缺少会话阅读状态');
      this.listeners.add(notify);
      yield {
        type: 'baseline',
        items: [...initial.value.items.filter((s) => !imported(s.sessionId)), ...this.records.values()],
      };
      void (async () => {
        try {
          while (!active.aborted) {
            const { done, value } = await it.next();
            if (done) break;
            if (value.type === 'changed' && !imported(value.state.sessionId)) notify(value.state);
          }
        } catch (e) {
          failure = e;
        } finally {
          ended = true;
          wake?.();
        }
      })();
      let sent = 0;
      while (!active.aborted) {
        if (changes.size) {
          // SessionStatus accepts only one baseline and one record per
          // subsequent frame. Bound the burst after a late device connects.
          if (sent === 4) {
            await new Promise(resolve => {
              const finish = () => { clearTimeout(timer); active.removeEventListener('abort', finish); resolve(); };
              const timer = setTimeout(finish, 32);
              active.addEventListener('abort', finish, { once: true });
            });
            sent = 0;
            continue;
          }
          sent++;
          const [id, state] = changes.entries().next().value;
          changes.delete(id);
          yield { type: 'changed', state };
        } else if (ended) {
          if (failure) throw failure;
          return;
        } else {
          sent = 0;
          await new Promise((resolve) => {
            wake = resolve;
          });
          wake = undefined;
        }
      }
    } finally {
      this.listeners.delete(notify);
      active.removeEventListener('abort', abort);
      stop.abort();
      await it.return?.();
    }
  }
}
