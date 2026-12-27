// The owner gateway calls these routes for imported IDs only. Sample the
// existing catalog and readers without starting an Agent or loading history.
const category = kind => kind === 'approval' || kind === 'question' ? kind : 'other';

export class ImportedSessionStates {
  listeners = new Map();
  constructor(source) {
    this.source = source;
  }
  async read(id, signal) {
    signal?.throwIfAborted();
    if (!this.source.rows.has(id)) await this.source.waitForIndex(id, signal);
    signal?.throwIfAborted();
    return this.sample(id);
  }
  sample(id) {
    const source = this.source;
    const entry = source.rows.get(id);
    if (!entry || source.disposed) throw Object.assign(Error('找不到该会话'), {
      name: 'RemoteError', isDSHRemoteError: true, code: 'session/not-found', details: { sessionId: id },
    });
    const thread = source.threads.get(id);
    const online = entry.summary.agentAvailable && !source.recovering && !source.reconnecting(id);
    // Locally held items remain editable even when the remote Agent goes
    // offline. Never report the last remote queue as current in that case.
    const local = source.queues.get(id);
    const active = !!(online || local?.items.length);
    const native = new Map((thread?.mirror?.rows || []).map(item => [item.itemId, item.placement]));
    const queue = active ? source.inbox(id)['next-turn']
      .filter(item => online || !native.has(item.id))
      .map(item => ({
        id: item.id,
        placement: local?.steering?.id === item.id || native.get(item.id) === 'steering' ? 'steering' : 'queued',
        rpcId: item.source.rpcId,
        content: item.content,
      })) : null;
    const pending = new Set();
    if (online && thread?.live) {
      for (const kind of thread.pendingInput || []) pending.add(category(kind));
      for (const item of thread.history.conversation.interactions || [])
        if (!item.status || item.status === 'pending') pending.add(category(item.kind));
    }
    if (online && !pending.size && entry.row.needsAttention) pending.add(category(entry.row.pendingKind));
    return {
      cursor: thread?.history.cursor ?? -1, active, running: !!online && source.remoteRunning(id),
      queue, pendingInput: [...pending],
    };
  }
  notify(id, queueChanged = false) {
    for (const notify of this.listeners.get(id) || []) notify(queueChanged);
  }
  refresh() {
    for (const id of this.listeners.keys()) this.notify(id);
  }
  observe(id, signal) {
    const cancel = new AbortController();
    const stream = this.follow(id, signal ? AbortSignal.any([signal, cancel.signal]) : cancel.signal);
    return {
      [Symbol.asyncIterator]() { return this; },
      next: () => stream.next(),
      return() {
        cancel.abort();
        return stream.return();
      },
    };
  }
  async *follow(id, signal) {
    if (!this.source.rows.has(id)) await this.source.waitForIndex(id, signal);
    if (signal.aborted || this.source.disposed) return;
    let dirty = true, queueChanged = true, previous, wake;
    const listeners = this.listeners.get(id) || new Set();
    const close = () => {
      listeners.delete(notify);
      if (!listeners.size && this.listeners.get(id) === listeners) this.listeners.delete(id);
      signal.removeEventListener('abort', close);
      wake?.();
    };
    const notify = changed => {
      if (this.source.disposed || !this.source.rows.has(id)) return close();
      dirty = true;
      queueChanged ||= changed;
      wake?.();
    };
    this.listeners.set(id, listeners);
    listeners.add(notify);
    signal.addEventListener('abort', close, { once: true });
    try {
      while (listeners.has(notify)) {
        if (!dirty) {
          await new Promise(resolve => { wake = resolve; });
          wake = undefined;
          continue;
        }
        dirty = false;
        const state = this.sample(id);
        // Queue changes are explicit. Avoid repeatedly serializing staged
        // attachments when only a live text delta or unrelated row changed.
        const key = JSON.stringify([state.cursor, state.running, state.active, state.pendingInput,
          state.queue?.map(item => [item.id, item.placement])]);
        if (!queueChanged && key === previous) continue;
        previous = key;
        queueChanged = false;
        yield state;
      }
    } finally {
      close();
    }
  }
}
