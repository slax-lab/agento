import type { Frame } from './kimi';
import type { NativeRequest } from './session-native';
import type { StdioRPC } from './stdio';

type Emit = (v: Frame) => void;
type Pending = { session: string; request: any; kind: string; busy?: boolean };
const kinds = new Map([
  ['approval/request', 'approval'],
  ['user-questions/request', 'question'],
]);

function answerValue(p: Pending, body: any) {
  if (p.kind === 'approval') {
    if (body?.scope || !['approved', 'rejected'].includes(body?.decision))
      throw Error('只支持本次允许或拒绝');
    return body.decision === 'approved' ? 'allowed-once' : 'rejected';
  }
  return {
    answers: p.request.questions.map((q: any) => {
      const a = body?.answers?.[q.id];
      if (!a && !body?.dismissed) throw Error('缺少问题答案');
      const selected = a?.option_ids ?? (a?.option_id ? [a.option_id] : []);
      const custom = a?.other_text ?? a?.text;
      if (
        !Array.isArray(selected) ||
        selected.some((id) => !q.options?.some((o: any) => o.label === id)) ||
        (!q.multiSelect && selected.length + Number(!!custom) > 1) ||
        (custom != null && typeof custom !== 'string')
      )
        throw Error('问题选项已变化');
      return { id: q.id, selected, ...(custom && { custom }) };
    }),
  };
}

function queueRows(items: any[]) {
  return items
    .filter((x) => x?.id && x.placement !== 'context')
    .map((x) => {
      const parts = x.message?.content || x.content || [];
      return {
        id: x.id,
        text: parts
          .filter((p: any) => p.type === 'text')
          .map((p: any) => p.text)
          .join('\n'),
        editable: parts.length === 1 && parts[0].type === 'text',
        placement: x.placement,
      };
    });
}

export function remoteGoal(v: any) {
  if (!v?.objective) return null;
  return { ...v, status: v.phase, turns_used: v.roundsStarted, completion_criterion: v.blockedReason?.message };
}

// Projection snapshots and incremental changes may arrive on independent
// streams. Keep a separate watermark per key so a delayed history snapshot
// cannot undo a newer model choice.
const projectors = new Map<string, (v: any) => Frame | undefined>([
  [
    'goal',
    (v) => ({type: 'goal', goal: v ? remoteGoal({...v.goal, roundsStarted:v.roundsStarted,createdAt:v.createdAt,updatedAt:v.updatedAt}) : null}),
  ],
  [
    'plan',
    (v) => typeof v?.active === 'boolean' ? {type:'model',plan_mode:v.active} : undefined,
  ],
  [
    'permissions',
    (v) => typeof v?.currentValue === 'string' ? {type:'model',permission:v.currentValue} : undefined,
  ],
  [
    'modelSelection',
    (v) => {
      const model = v?.next ?? v?.lastUsed;
      if (typeof model?.provider === 'string' && typeof model.model === 'string')
        return {
          type: 'model',
          model: JSON.stringify([model.provider, model.model]),
          ...(typeof model.reasoningEffort === 'string' && { effort: model.reasoningEffort }),
        };
    },
  ],
  [
    'tokenUsage',
    (u) => {
      if (
        !u ||
        !['uncachedInputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens'].every(
          (k) => Number.isSafeInteger(u[k]) && u[k] >= 0,
        )
      )
        return;
      const inputTokens = u.uncachedInputTokens + u.cacheReadTokens + u.cacheWriteTokens;
      return {
        type: 'usage',
        usage: {
          total: {
            inputTokens,
            outputTokens: u.outputTokens,
            cachedInputTokens: u.cacheReadTokens,
            cacheWriteInputTokens: u.cacheWriteTokens,
            totalTokens: inputTokens + u.outputTokens,
          },
        },
      };
    },
  ],
  [
    'contextPressure',
    (v) => {
      if (
        Number.isFinite(v?.pressureTokens) &&
        v.pressureTokens >= 0 &&
        Number.isFinite(v.contextWindow) &&
        v.contextWindow > 0
      )
        return { type: 'context', context_tokens: v.pressureTokens, max_context_tokens: v.contextWindow };
    },
  ],
]);

// One host-wide control stream and one event stream per connection. A
// session/follow transcript alone cannot establish a live permission request.
export class DSHLive {
  private listeners = new Map<string, Set<Emit>>();
  private pending = new Map<string, Pending>();
  private client?: string;
  private queues?: Record<string, any[]>;
  private jobs: Record<string, any[]> = {};
  private projections = new Map<string, Map<string, { seq: number; frame?: Frame }>>();
  constructor(private rpc: StdioRPC) {}
  snapshot(session: string, baseline: any) {
    if (!baseline?.values) return;
    for (const key of projectors.keys()) {
      if (Object.hasOwn(baseline.values, key))
        this.update(session, key, baseline.values[key], baseline.asOfSeq ?? 0);
    }
  }
  private update(session: string, key: string, value: any, seq: number) {
    const project = projectors.get(key);
    if (!project || !Number.isSafeInteger(seq) || !session) return;
    const entries = this.projections.get(session) ?? new Map();
    if ((entries.get(key)?.seq ?? -1) > seq) return;
    const frame = project(value);
    entries.set(key, { seq, frame });
    this.projections.set(session, entries);
    if (frame) this.emit(session, frame);
  }
  watch(session: string, emit: Emit) {
    const listeners = this.listeners.get(session) ?? new Set<Emit>();
    listeners.add(emit);
    this.listeners.set(session, listeners);
    for (const { frame } of this.projections.get(session)?.values() || [])
      if (frame) emit({ ...frame, session_id: session });
    if (this.queues) this.publish(session);
    for (const [id, p] of this.pending) if (p.session === session) this.show(id, p);
    return () => {
      listeners.delete(emit);
      if (!listeners.size) this.listeners.delete(session);
    };
  }
  private emit(session: string, frame: Frame) {
    for (const f of this.listeners.get(session) || []) f({ ...frame, session_id: session });
  }
  private publish(session: string) {
    this.emit(session, { type: 'queue.changed' });
    const tasks = (this.jobs[session] || []).map((j) => ({
      task_id: j.id,
      description: j.label,
      kind: j.kind,
      detached: true,
      phase: j.status,
      status: ['running', 'stopping'].includes(j.status) ? 'running' : 'ended',
      result_summary: j.progress || j.detail,
      started_at: j.startedAt,
      ended_at: j.finishedAt,
    }));
    this.emit(session, { type: 'task.list', tasks });
  }
  control(v: any) {
    if (v?.type === 'baseline') {
      this.queues = v.value?.queues ?? this.queues ?? {};
      this.jobs = v.value?.jobs ?? this.jobs ?? {};
      for (const [id, projection] of Object.entries(v.value?.projections || {}))
        this.snapshot(id, projection);
      for (const session of this.listeners.keys()) this.publish(session);
      return;
    }
    if (!this.queues || !v?.sessionId) return;
    const id = v.sessionId;
    if (v.type === 'projection') {
      if(!Array.isArray(v.changes))return this.update(id,v.key,v.value,v.seq);
      for(const {key,val} of v.changes)this.update(id,key,val,v.seq);
      return;
    }
    if (v.type === 'queue') this.queues = { ...this.queues, [id]: v.items };
    else if (v.type === 'jobs') this.jobs = { ...this.jobs, [id]: v.jobs };
    else return;
    this.publish(id);
  }
  private show(id: string, p: Pending) {
    const r = p.request;
    this.emit(p.session, {
      type: 'interaction',
      interaction_id: id,
      status: 'pending',
      kind: p.kind,
      request:
        p.kind === 'approval'
          ? { tool_name: r.toolName, action: r.reason || r.toolName, call_id: r.callId, session_scope: false }
          : { questions: r.questions },
    });
  }
  private clear(id: string) {
    const p = this.pending.get(id);
    this.pending.delete(id);
    if (p)
      this.emit(p.session, { type: 'interaction', interaction_id: id, status: 'answered', kind: p.kind });
  }
  private result(eventId: string, outcome: object) {
    return this.rpc.rpc('call', {
      endpoint: '$events/result',
      args: { clientId: this.client, eventId, outcome },
    });
  }
  event(v: any) {
    if (v?.type === 'ready') {
      this.resetEvents();
      this.client = v.clientId;
      return;
    }
    if (!this.client || !v?.eventId) return;
    if (v.type === 'cancel') return this.clear(v.eventId);
    if (v.type !== 'waterfall' || this.pending.has(v.eventId)) return;
    const kind = kinds.get(v.event);
    if (!kind || (kind === 'approval' ? !v.request?.toolName : !v.request?.questions?.length)) {
      void this.result(v.eventId, { kind: 'next' }).catch(() => {});
      return;
    }
    const p = { kind, session: v.agentId, request: v.request };
    this.pending.set(v.eventId, p);
    this.show(v.eventId, p);
  }
  async answer(session: string, id: string, body: any) {
    const p = this.pending.get(id);
    if (!this.client || p?.session !== session || !this.listeners.has(session) || p.busy)
      throw Error('此请求已失效或正在提交');
    const value = answerValue(p, body);
    p.busy = true;
    try {
      await this.result(id, { kind: 'result', value });
      if (this.pending.get(id) === p) this.clear(id);
    } finally {
      p.busy = false;
    }
  }
  async queue(session: string, req: NativeRequest) {
    if (!this.queues) throw Error('远程 DSH 尚未提供实时队列');
    const rows = queueRows(this.queues[session] || []);
    if (req.op === 'queue') return { rows };
    const row = rows.find((x) => x.id === req.id);
    if (!row) throw Error('此消息已离开队列');
    if (req.op === 'resumeQueue') {
      if (row !== rows[0]) throw Error('队列顺序已变化，请刷新');
      return this.rpc.rpc('call', {
        endpoint: 'session/resumeQueue',
        args: { request: { sessionId: session } },
      });
    }
    const action = new Map([
      ['remove', 'remove'],
      ['edit', 'edit'],
      ['promote', 'steer'],
    ]).get(req.op);
    if (!action || (action === 'edit' && (!row.editable || !req.text?.trim())))
      throw Error('远程 DSH 不支持此队列操作');
    return this.rpc.rpc('call', {
      endpoint: 'session/updateQueue',
      args: {
        request: {
          sessionId: session,
          itemId: row.id,
          action: { kind: action, ...(action === 'edit' && { content: [{ type: 'text', text: req.text }] }) },
        },
      },
    });
  }
  resetEvents() {
    this.client = undefined;
    for (const id of this.pending.keys()) this.clear(id);
  }
  resetControl() {
    this.projections.clear();
    this.queues = undefined;
    this.jobs = {};
    for (const session of this.listeners.keys()) this.publish(session);
  }
}
