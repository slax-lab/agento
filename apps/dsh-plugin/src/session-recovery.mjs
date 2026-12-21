import { agentProfile } from '@agento/core/agent-profiles';
import { randomUUID } from 'node:crypto';
import { nativeCall } from './session-mirror.mjs';

const imported = (id) => typeof id === 'string' && id.startsWith('agent-connect-');
const continuation = 'DSH 已重新启动。请先核对上轮操作是否已完成，再从中断处继续，避免重复执行。';

// This journal holds only accepted remote identifiers, never user text or
// credentials. On startup providers are authoritative, even for old markers.
export class Recovery {
  previous = new Map();
  current = new Map();
  items = new Map();
  listeners = new Set();
  writes = Promise.resolve();
  checking = new Set();
  constructor(source, store) {
    this.source = source;
    this.ready = store.then(async (unit) => {
      this.unit = unit;
      const { global } = await unit.loadAll();
      for (const [id, origin] of Object.entries(global || {})) {
        if (imported(id) && typeof origin === 'string' && !this.current.has(id) && !this.cancelled.has(id))
          this.previous.set(id, origin);
      }
      this.check();
      this.initialized = true;
      this.cancelled.clear();
    });
  }
  cancelled = new Set();
  changed() {
    for (const fn of this.listeners) fn();
  }
  save() {
    this.writes = this.writes
      .then(async () => {
        await this.ready;
        await this.unit.setGlobal(Object.fromEntries([...this.previous, ...this.current]));
      })
      .catch(() => this.source.ctx?.logger?.warn('无法保存远程会话恢复状态'));
  }
  remember(id, origin) {
    if (this.closed || !imported(id) || typeof origin !== 'string') return;
    this.previous.delete(id);
    this.cancelled.delete(id);
    if (this.items.get(id)?.status === 'awaiting-decision') {
      this.items.delete(id);
      this.changed();
    }
    this.current.set(id, origin);
    this.save();
    const t = this.source.threads.get(id);
    if (t?.live) this.observe(id, t.history.conversation.turns);
  }
  observe(id, turns) {
    const origin = this.current.get(id);
    if (!origin) return;
    for (let i = turns.length - 1; i >= 0; i--) {
      const t = turns[i];
      if (
        t.turn_id === origin ||
        t.items?.some(
          (m) => m.type === 'user_message' && (m.item_id === origin || m.prompt_ids?.includes(origin)),
        )
      ) {
        if (t.status === 'ended' || i < turns.length - 1) this.forget(id);
        return;
      }
      if (i < turns.length - 2) break;
    }
  }
  forget(id) {
    if (!this.initialized) this.cancelled.add(id);
    const previous = this.previous.delete(id);
    if (this.current.delete(id) || previous) this.save();
    if (this.items.delete(id)) this.changed();
  }
  async verify(id, origin) {
    const row = this.source.rows.get(id);
    if (
      !row?.summary.agentAvailable ||
      this.source.remoteRunning(id) ||
      this.source.queues.get(id)?.items.length ||
      this.source.delivering.has(id) ||
      this.source.threads.get(id)?.history.conversation.interactions.length
    )
      return;
    const result = await nativeCall(this.source, id, { op: 'recovery', id: origin });
    if (
      this.previous.get(id) === origin &&
      result.turn &&
      this.source.rows.get(id)?.row.id === row.row.id &&
      !this.source.remoteRunning(id) &&
      !this.source.delivering.has(id)
    )
      return result.turn;
  }
  check() {
    if (this.closed || this.source.recovering) return;
    for (const [id, origin] of this.previous) {
      if (this.items.has(id) || this.checking.has(id) || !this.source.rows.get(id)?.summary.agentAvailable)
        continue;
      this.checking.add(id);
      void this.verify(id, origin)
        .then((turn) => {
          if (this.closed || this.previous.get(id) !== origin) return;
          if (!turn) {
            this.forget(id);
            return;
          }
          this.items.set(id, {
            sessionId: id,
            title: this.source.rows.get(id)?.row.title,
            status: 'awaiting-decision',
          });
          this.changed();
        })
        .catch(() => {})
        .finally(() => this.checking.delete(id));
    }
  }
  async resume(id) {
    const item = this.items.get(id),
      origin = this.previous.get(id);
    if (item?.status !== 'awaiting-decision' || !origin) return;
    const publish = (status, error) => {
      if (!this.items.has(id)) return;
      this.items.set(id, { ...item, status, error });
      this.changed();
    };
    publish('resuming');
    try {
      const turn = await this.verify(id, origin);
      if (!turn || this.closed || this.previous.get(id) !== origin) throw Error('任务已变化，请打开对话检查');
      this.previous.delete(id);
      this.save();
      if (agentProfile(this.source.rows.get(id).row).protocol === 'kimi')
        await nativeCall(this.source, id, { op: 'continue', id: turn });
      else
        await this.source.write('send', {
          sessionId: id,
          requestId: randomUUID(),
          mode: 'queue',
          content: [{ type: 'text', text: continuation }],
        });
      publish('resumed');
    } catch (e) {
      publish('failed', e.message);
    }
  }
  async decide(original, decision) {
    const { resume = [], dismiss = [] } = decision;
    await original({
      ...decision,
      resume: resume.filter((i) => !imported(i)),
      dismiss: dismiss.filter((i) => !imported(i)),
    });
    for (const id of dismiss)
      if (this.items.has(id) && this.items.get(id).status !== 'resuming') this.forget(id);
    for (const id of resume) if (imported(id)) await this.resume(id);
  }
  async *watch(frames, signal) {
    let view,
      error,
      done = false,
      wake,
      dirty = false;
    const notify = () => {
      dirty = true;
      wake?.();
    };
    this.listeners.add(notify);
    signal.addEventListener('abort', notify, { once: true });
    const stream = frames[Symbol.asyncIterator]();
    const pump = async () => {
      try {
        while (!done) {
          const next = await stream.next();
          if (next.done) break;
          view = next.value;
          notify();
        }
      } catch (e) {
        error = e;
      } finally {
        done = true;
        notify();
      }
    };
    void pump();
    try {
      while (!signal.aborted && !this.closed) {
        if (!dirty)
          await new Promise((resolve) => {
            wake = resolve;
          });
        dirty = false;
        if (error) throw error;
        if (signal.aborted || this.closed) break;
        if (view) yield { ...view, items: [...view.items, ...this.items.values()] };
        if (done) break;
      }
    } finally {
      done = true;
      this.listeners.delete(notify);
      signal.removeEventListener('abort', notify);
      void stream.return?.().catch(() => {});
    }
  }
}

export function installRecovery(ctx, source) {
  ctx.inject(['sessionAutoResume'], (c) => {
    const recovery = new Recovery(
      source,
      ctx.storage.backend.get('json').kv.open({
        name: 'agent_connect_pending',
        version: 1,
        tables: [],
        hasGlobal: true,
      }),
    );
    source.recovery = recovery;
    recovery.ready.catch(() => ctx.logger.warn('无法读取远程会话恢复状态'));
    const endpoint = {};
    endpoint.typertRemote = Object.freeze({
      service: endpoint,
      serviceKey: 'agentConnectRecovery',
      namespace: 'sessionAutoResume',
    });
    const original = (self) => {
      const invocation = self.ctx?.invocation || c.invocation;
      const service = invocation ? c.extend({ invocation }).get('sessionAutoResume') : c.sessionAutoResume;
      return { service, owner: !invocation?.peer?.principal || invocation.peer.principal.kind === 'owner' };
    };
    endpoint.watch = function (signal) {
      const { service, owner } = original(this);
      const frames = service.watch(signal);
      return owner ? recovery.watch(frames, signal) : frames;
    };
    endpoint.decide = function (decision) {
      const { service, owner } = original(this);
      return owner ? recovery.decide((d) => service.decide(d), decision) : service.decide(decision);
    };
    c.provide('agentConnectRecovery', endpoint);
    c.effect(() => () => {
      recovery.closed = true;
      recovery.changed();
      source.recovery = undefined;
      return recovery.writes;
    });
  });
}
