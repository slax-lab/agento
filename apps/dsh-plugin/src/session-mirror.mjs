import { enabled } from './enhancements.mjs';
import { agentActivity } from './agent-activity.mjs';
import { SessionStats } from './session-stats.mjs';
import { goalView } from './goal-view.mjs';
import { sessionId } from './history.mjs';
import { visiblePrompt } from '@agento/core/hub';

const status = {
  inProgress: 'active',
  in_progress: 'active',
  completed: 'done',
  done: 'done',
  paused: 'paused',
  blocked: 'blocked',
  pending: 'pending',
  failed: 'blocked',
  cancelled: 'retired',
};
function tree(id, name, progress) {
  const at = Math.max(0, progress.at || 0);
  const tasks = progress.entries
    .filter((p) => p.step?.trim())
    .map((step, i) => {
      const phase = status[step.status] || 'pending';
      return {
        id: String(i + 1),
        parent: null,
        title: step.step.trim().slice(0, 120),
        description: '',
        details: step.step.slice(0, 4000),
        status: phase,
        done: [phase === 'done' ? 1 : 0, 1],
        timeShare: 1,
        remaining: null,
        mode: 'serial',
        note: '',
        priority: null,
        history: [],
        createdAt: at,
        updatedAt: at,
      };
    });
  return {
    id: sessionId(id).slice(-64),
    title: name.trim().slice(0, 120),
    description: (progress.explanation || '').slice(0, 320),
    tasks,
    createdAt: at,
    lastTaskUpdate: at,
  };
}
// DSH 0.3 Timeline's public wire view. Keep provider snapshots separate from
// DSH's editable task store. A blank snapshot explicitly clears the old tree.
export function timelineView(value, title) {
  const trees = [];
  let activeTreeId = null;
  for (const [id, progress] of Object.entries(value.plans || {})) {
    if (!progress.entries.length) continue;
    const current = id === value.planTurn;
    const t = tree('turn:' + id, current ? title : progress.entries[0].step, progress);
    if (current) activeTreeId = t.id;
    trees.push(t);
  }
  for (const [id, progress] of Object.entries(value.childPlans || {})) {
    if (progress.entries.length) trees.push(tree('child:' + id, '子 Agent · ' + id, progress));
  }
  return { trees, activeTreeId, annotations: [], reports: [], error: null };
}

export async function nativeCall(source, id, request) {
  const entry = source.rows.get(id);
  if (!entry?.summary.agentAvailable || source.recovering) throw Error('远程设备尚未连接');
  return source.call('studio', { action: 'native', key: entry.row.id, request });
}

export class SessionMirror {
  values = {};
  rows = [];
  stats = new SessionStats();
  constructor(source, id) {
    this.source = source;
    this.id = id;
  }
  emit(changes) {
    if (!this.closed && changes.length) this.source.publishProjection(this.id, changes);
  }
  goal(value) {
    const next = goalView(this.id, value, this.values.goal);
    if (JSON.stringify(next) === JSON.stringify(this.values.goal)) return;
    this.values.goal = next;
    this.emit([{ key: 'goal', val: next }]);
    this.goalListener?.();
  }
  waitForGoal(previous) {
    if (this.values.goal !== previous) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.goalListener = undefined;
        reject(Error('远端未确认目标，请刷新查看'));
      }, 6000);
      this.goalListener = () => {
        clearTimeout(timer);
        this.goalListener = undefined;
        resolve();
      };
    });
  }
  profile(agent) {
    const thread = this.source.threads.get(this.id);
    if (!thread || this.closed) return;
    const c = thread.history.conversation;
    if (agent.profile_revision != null && agent.profile_revision < c.profileRevision) return;
    thread.history.conversation = {
      ...c,
      planMode: agent.plan_mode,
      swarm: agent.swarm_mode,
      tower: agent.tower_mode,
      profileRevision: agent.profile_revision,
    };
  }
  update(thread, data) {
    const c = thread.history.conversation;
    const controls = this.source.controls.get(this.id);
    if (this.lastGoal !== c.goal) {
      this.lastGoal = c.goal;
      this.goal(c.goal);
    }
    const changes = [];
    const set = (key, val) => {
      if (JSON.stringify(val) === JSON.stringify(this.values[key])) return;
      this.values[key] = val;
      changes.push({ key, val });
    };
    const preferences = this.source.preferences?.state;
    const stats = enabled(preferences, 'stats');
    if (!stats && data.optionsChanged && this.values.sessionStats) {
      for (const [key, value] of Object.entries(this.stats.empty())) set(key, value);
    }
    const patch = data.patch;
    const provider = thread.history.row.provider;
    if (
      stats && thread.live &&
      !this.readUsage &&
      c.turns.length &&
      (provider === 'kimi' ? c.hasMore : provider?.startsWith('codex') && !c.usage?.total)
    ) {
      this.readUsage = true;
      void this.restoreUsage(thread).catch(() => {});
    }
    // Text appends cannot change provider usage or decode timing.
    if (
      stats && /^(kimi|codex)(-local)?$/.test(thread.history.row.provider) &&
      (!this.values.sessionStats ||
        data.paged ||
        patch?.reset ||
        patch?.order ||
        patch?.meta ||
        patch?.turns?.some((t) => t.turn || t.head || t.items?.some((i) => i.debug)))
    ) {
      for (const [key, value] of Object.entries(this.stats.read(thread.history))) set(key, value);
    }
    // Keep DSH's session panel and the composer on the same snapshot.
    // Text appends do not affect jobs, questions or plan steps.
    if (data.features) this.pending = data.features.approvals?.[0]?.kind;
    if (this.activityLive !== thread.live || data.features || patch?.reset || patch?.meta || patch?.order ||
        patch?.turns?.some(t => t.turn || t.head || t.items?.length)) {
      this.activityLive = thread.live;
      const view = agentActivity(c, thread.live);
      const pending = thread.live && this.pending;
      if (pending || view.plan.length || view.rows.length || this.values.agentConnectActivity)
        set('agentConnectActivity', { ...view, ...(pending && { pending }) });
    }
    if (!enabled(preferences, 'timeline')) {
      if (this.values.timeline?.trees.length) set('timeline', timelineView({}, ''));
    } else if (c.plans || c.plan || c.childPlans || this.values.timeline) {
      // Text deltas never require a new tree.
      if (
        data.optionsChanged || this.latest !== c.plan ||
        this.plans !== c.plans ||
        this.children !== c.childPlans ||
        this.planTurn !== c.planTurn
      ) {
        this.latest = c.plan;
        this.plans = c.plans;
        this.children = c.childPlans;
        this.planTurn = c.planTurn;
        const view =
          !c.plans && c.plan?.length ? { ...c, plans: { main: { entries: c.plan } }, planTurn: 'main' } : c;
        set(
          'timeline',
          timelineView(view, this.source.rows.get(this.id)?.summary.projections.values.title || '任务计划'),
        );
      }
    }
    if (c.planMode != null || controls?.plan != null || this.values.plan)
      set('plan', { active: controls?.plan ?? !!c.planMode, pending: false });
    this.emit(changes);
    if (data.features) {
      this.nativeQueue = data.features.nativeQueue;
      this.nativeWriter = data.features.nativeWriter;
    }
    if (!thread.live) this.ready = false;
    const tail = c.turns.at(-1);
    const token = [thread.live, tail?.turn_id, tail?.status, c.queueRevision, this.nativeQueue].join('/');
    if (token !== this.token) {
      this.token = token;
      clearTimeout(this.timer);
      if (thread.live && this.nativeQueue) {
        void this.refresh().catch(() => {});
        if (!this.goalRequested && thread.history.row.provider?.startsWith('codex')) {
          this.goalRequested = true;
          const prior = this.lastGoal;
          void nativeCall(this.source, this.id, { op: 'getGoal' })
            .then((goal) => {
              if (!this.closed && prior === this.lastGoal && goal && !this.values.goal) this.goal(goal);
            })
            .catch(() => {});
        }
      }
    }
  }
  async restoreUsage(thread) {
    const row = thread.history.row;
    const records = await this.source
      .call('studio', { action: 'recordedUsage', key: row.id })
      .catch(() => []);
    if (this.closed) return;
    if (row.provider === 'kimi') {
      if (!records?.length) return;
      this.stats.records = records;
    } else {
      const bill =
        records?.find((r) => r.turn === 'snapshot') ||
        (await nativeCall(this.source, this.id, { op: 'accountTotals' }).catch(() => null));
      if (this.closed || !bill || thread.history.conversation.usage?.total) return;
      this.stats.historical = {
        inputTokens: bill.input,
        cachedInputTokens: bill.cached,
        cacheWriteInputTokens: bill.write,
        outputTokens: bill.output,
      };
    }
    this.update(thread, { paged: true });
  }
  async refresh() {
    const ticket = (this.ticket = {});
    clearTimeout(this.timer);
    let result;
    try {
      result = await nativeCall(this.source, this.id, { op: 'queue' });
    } catch (error) {
      if (ticket === this.ticket) this.ready = false;
      throw error;
    }
    if (this.closed || ticket !== this.ticket || !Array.isArray(result?.rows)) return;
    const rows = result.rows
      .filter((r) => r.id)
      .map((r) => ({
        ...r,
        text: visiblePrompt(r.text),
        itemId: 'ac-native-' + sessionId(this.id + '/' + r.id).slice(-48),
      }));
    this.hasMore = !!result.cursor;
    this.ready = true;
    if (JSON.stringify(rows) !== JSON.stringify(this.rows)) {
      this.rows = rows;
      this.source.publishInbox(this.id);
      if (!rows.length) this.source.flushQueue(this.id);
    }
    // KAP has no queue notification. Refresh only while a live turn is open.
    if (this.source.rows.get(this.id)?.row.provider === 'kimi' && this.source.remoteRunning(this.id))
      this.timer = setTimeout(() => void this.refresh().catch(() => {}), 4000).unref();
  }
  inbox() {
    return this.rows.map((q) => ({
      id: q.itemId,
      role: 'user',
      source: { kind: 'user', rpcId: q.requestId || q.itemId },
      content: [{ type: 'text', text: q.text || '[附件]' }],
    }));
  }
  canQueue(request) {
    // No remote queue can faithfully represent local file reservations,
    // model overrides, pending handoffs or per-message control changes.
    const thread = this.source.threads.get(this.id);
    return (
      this.nativeWriter &&
      this.ready &&
      thread?.live &&
      !this.source.queues.get(this.id)?.items.length &&
      !this.source.selections.has(this.id) &&
      !Object.values(request.agentOptions || {}).some((x) => x != null) &&
      request.content.length === 1 &&
      request.content[0].type === 'text' &&
      !!request.content[0].text.trim() &&
      !/[@/<>]/.test(request.content[0].text)
    );
  }
  async enqueue(request) {
    const accepted = await nativeCall(this.source, this.id, {
      op: 'enqueue',
      id: request.requestId,
      text: request.content[0].text,
    });
    if (accepted?.prompt_id && accepted.status==='running')
      this.source.recovery?.remember(this.id,accepted.prompt_id);
    this.source.touch(this.id, request.submittedAt);
    await this.refresh().catch(() => {});
    return { accepted: true };
  }
  async change(itemId, action) {
    const prior = this.rows.find((r) => r.itemId === itemId);
    if (!prior || this.busy) throw Error('队列正在变化，请刷新');
    this.busy = true;
    try {
      await this.refresh();
      const item = this.rows.find((r) => r.itemId === itemId);
      if (!item || item.text !== prior.text) throw Error('排队消息已变化，请刷新');
      const kimi = this.source.rows.get(this.id)?.row.provider === 'kimi';
      const op = {
        edit: 'edit',
        remove: 'remove',
        steer: 'promote',
        start: 'start',
        up: 'reorder',
        down: 'reorder',
      }[action.kind];
      if (!op || (kimi && !['promote', 'remove'].includes(op)) || (!kimi && op === 'promote'))
        throw Error('该设备未提供此队列操作，原消息已保留');
      const req = { op, id: item.id };
      if (op === 'start' && !this.nativeWriter) throw Error('请在当前执行任务的窗口启动该消息');
      if (op === 'edit') {
        if (!item.editable || action.content?.length !== 1 || action.content[0].type !== 'text')
          throw Error('仅可编辑纯文字消息');
        req.text = action.content[0].text;
      }
      if (op === 'reorder') {
        const ids = this.rows.map((r) => r.id),
          index = ids.indexOf(item.id),
          dest = index + (action.kind === 'up' ? -1 : 1);
        if (this.hasMore || !ids[dest]) throw Error('无法移动到此位置');
        [ids[dest], ids[index]] = [ids[index], ids[dest]];
        req.ids = ids;
      }
      await nativeCall(this.source, this.id, req);
      return { accepted: true };
    } finally {
      this.busy = false;
      await this.refresh().catch(() => {});
    }
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}
