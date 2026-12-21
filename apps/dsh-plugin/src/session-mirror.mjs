import { withEdits } from './timeline-edits.mjs';
import { agentProfile } from '@agento/core/agent-profiles';
import { enabled } from './enhancements.mjs';
import { agentActivity, recentWork } from './agent-activity.mjs';
import { SessionStats } from './session-stats.mjs';
import { goalView } from './goal-view.mjs';
import { sessionId } from './history.mjs';
import { visiblePrompt } from '@agento/core/hub';

const status = {
  running: 'active',
  waiting: 'pending',
  attention: 'blocked',
  inactive: 'paused',
  canceled: 'retired',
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
  const occurrences = new Map();
  const tasks = progress.entries
    .filter((p) => p.step?.trim())
    .map(step => {
      const occurrence = occurrences.get(step.step) ?? 0;
      occurrences.set(step.step, occurrence + 1);
      const phase = status[step.status] || 'pending';
      return {
        id: sessionId(JSON.stringify([id, step.step, occurrence])).slice(-32),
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
const defaultInterval = 900000;
function cadence(source) {
  // The timeline extension owns its settings. Older DSH versions may
  // not expose a profile loader to third party plugins.
  const loader = source.ctx?.get?.('loader');
  const entry = [...(loader?.entries?.() || [])].find(e=>e.options?.name==='@deepseek-ai/dsh-timeline');
  const config = entry?.options.config;
  if (entry?.disabled || config?.reportsEnabled === false) return 0;
  const ms = config?.intervalMs;
  return Number.isInteger(ms) && ms>=60000 && ms<=86400000 ? ms : defaultInterval;
}
const millis = v => typeof v === 'number' ? (v < 1e12 ? v*1000 : v) : Date.parse(v);
// Replay using provider timestamps. Do not include reasoning, user prompts,
// tool arguments or inferred progress. Empty windows don't generate reports.
function reports(turns, now, interval) {
  if (!interval) return [];
  const buckets = new Map();
  for (const turn of turns) {
    for (const item of turn.items ?? []) {
      if (item.type !== 'tool_call' && item.type !== 'assistant_message') continue;
      const at = millis(item.ended_at ?? item.created_at ?? turn.ended_at ?? turn.started_at);
      if (!(at > 0 && at <= now)) continue;
      const start = Math.floor(at / interval) * interval;
      if ((turn.status === 'running' || item.status === 'running') && now < start + interval) continue;
      const bucket = buckets.get(start) || {progress:[],uncertainties:[],userActions:[],toolCount:0,end:at};
      buckets.set(start, bucket);
      bucket.end = Math.max(bucket.end,at);
      if (item.type === 'tool_call') {
        bucket.toolCount++;
        if (item.outcome === 'failed' || item.status === 'failed')
          bucket.uncertainties.push((String(item.name || '工具') + ' 执行失败').slice(0, 600));
      } else if (Array.isArray(item.questions) && item.questions.length) {
        for (const q of item.questions) {
          const title = q?.title || q?.question;
          if (typeof title === 'string' && title.trim()) bucket.userActions.push(title.trim().slice(0, 600));
        }
      } else if (typeof item.text === 'string' && item.text.trim()) {
        bucket.progress.push(item.text.trim().slice(0,600).trim());
      }
    }
  }
  return [...buckets].filter(([,b])=>b.progress.length).sort(([a],[b])=>a-b).slice(-96)
    .map(([start,{progress,uncertainties,userActions,toolCount,end}])=>({
      id:'interval-'+start, level:0,start,end:Math.max(start+1,end),policy:JSON.stringify([interval]),children:[],
      source:'model',toolCount,covered:progress.length,contextSeq:0,
      summary:{progress:progress.slice(-4),uncertainties:uncertainties.slice(-5),userActions:userActions.slice(-5)},
    }));
}
// DSH 0.3 Timeline's public wire view. Keep provider snapshots separate from
// DSH's editable task store. A blank snapshot explicitly clears the old tree.
export function timelineView(value, title, now = Date.now(), live = true, interval = defaultInterval) {
  const trees = [];
  let activeTreeId = null;
  for (const [id, progress] of Object.entries(value.plans || {})) {
    if (!progress.entries.length) continue;
    const current = id === value.planTurn;
    const t = tree('turn:' + id, current ? title : progress.entries[0].step, progress);
    if (current) activeTreeId = t.id;
    trees.push(t);
  }
  const turns = value.turns || [];
  // History may have a committed plan or a TODO tool but no live plan event.
  for (const turn of turns.slice(-48)) {
    if (value.plans?.[turn.turn_id]) continue;
    const item = turn.items?.findLast(i => i.type==='plan' && i.text?.trim() ||
      i.type==='tool_call' && ['todowrite','settodolist','todo'].includes(i.name?.toLowerCase()) &&
      ['completed','success'].includes(i.outcome||i.status) && Array.isArray(i.input?.todos));
    if (!item) continue;
    const entries = item.type==='plan' ? [{step:item.text,status:'pending'}] :
      item.input.todos.filter(t=>t && typeof (t.title||t.content)==='string').map(t=>({step:t.title||t.content,status:t.status}));
    if (entries.length) trees.push(tree('turn:'+turn.turn_id,'记录的计划',{entries,at:millis(turn.started_at)||0}));
  }
  const {rows} = agentActivity({...value, turns}, live);
  const nested = new Set();
  if (rows.length) {
    const at = millis(turns.at(-1)?.started_at) || 0;
    const work = tree('activity','子 Agent 与后台任务',{at,entries:rows.map(r=>({step:r.text,status:r.status}))});
    const parents = new Map(rows.map(row => [row.id, row.parent]));
    function validParent(row) {
      if (!parents.has(row.parent)) return false;
      const seen = new Set([row.id]);
      for (let id = row.parent; id; id = parents.get(id)) {
        if (seen.has(id)) return false;
        seen.add(id);
      }
      return true;
    }
    for (const [i,row] of rows.entries()) {
      const task = work.tasks[i];
      task.id = sessionId(row.id).slice(-64);
      task.mode = 'parallel';
      if (validParent(row)) task.parent = sessionId(row.parent).slice(-64);
      const id = row.id.slice(6);
      const plan = row.id.startsWith('agent/') ? value.childPlans?.[id] : undefined;
      if (!plan?.entries.length) continue;
      nested.add(id);
      const steps = tree(id,row.text,plan).tasks;
      work.tasks.push(...steps.map(step=>({...step,id:sessionId(task.id+'-'+step.id).slice(-64),parent:task.id})));
      work.lastTaskUpdate = Math.max(work.lastTaskUpdate,plan.at||0);
    }
    if (!activeTreeId && work.tasks.some(t=>t.status==='active')) activeTreeId = work.id;
    trees.push(work);
  }
  for (const [id, progress] of Object.entries(value.childPlans || {})) {
    if (nested.has(id)) continue;
    if (progress.entries.length) trees.push(tree('child:' + id, '子 Agent · ' + id, progress));
  }
  return { trees, activeTreeId, annotations: [], reports: reports(turns, now, interval), error: null };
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
    const provider = agentProfile(thread.history.row).protocol;
    if (
      stats && thread.live &&
      !this.readUsage &&
      c.turns.length &&
      (provider?.startsWith('kimi') ? c.hasMore : provider?.startsWith('codex') && !c.usage?.total)
    ) {
      this.readUsage = true;
      void this.restoreUsage(thread).catch(() => {});
    }
    // Text appends cannot change provider usage or decode timing.
    if (
      stats && (['kimi','codex'].includes(agentProfile(thread.history.row).protocol) || c.usage?.total || c.context || this.values.sessionStats) &&
      (!this.values.sessionStats ||
        data.paged ||
        patch?.reset ||
        patch?.order ||
        patch?.meta ||
        patch?.turns?.some((t) => t.turn || t.head || t.itemOrder || t.items?.some((i) => i.debug)))
    ) {
      for (const [key, value] of Object.entries(this.stats.read(thread.history))) set(key, value);
    }
    // Keep DSH's session panel and the composer on the same snapshot.
    // Forwarded commentary can also change the live progress preview.
    if (data.features) this.pending = data.features.approvals?.[0]?.kind;
    if (this.activityLive !== thread.live || data.features || patch?.reset || patch?.meta || patch?.order ||
        patch?.turns?.some(t => t.turn || t.head || t.itemOrder || (thread.history.row.provider === 'relay' && t.items?.length))) {
      this.activityLive = thread.live;
      const view = agentActivity(c, thread.live);
      const pending = thread.live && this.pending;
      if (thread.live && thread.history.row.provider === 'relay' && c.turns.at(-1)?.status === 'running') {
        view.running = true;
        view.recent = recentWork(c);
      }
      if (view.running || pending || view.plan.length || view.rows.length || this.values.agentConnectActivity)
        set('agentConnectActivity', { ...view, ...(pending && { pending }) });
    }
    const last = c.turns.at(-1);
    const boundary = [last?.turn_id,last?.status,c.turns.length].join('/');
    if (this.boundary !== boundary && this.boundary && last?.status !== 'running') this.source.forge?.invalidate(this.id);
    this.boundary = boundary;
    const timeline = enabled(preferences, 'timeline');
    if (this.interval == null || data.report || data.optionsChanged || this.reportBoundary !== boundary)
      this.interval = timeline ? cadence(this.source) : 0;
    const interval = this.interval;
    if (!interval || !thread.live || last?.status !== 'running') {
      clearTimeout(this.reportTimer);
      this.reportTimer = undefined;
    } else if (!this.reportTimer && !this.closed) {
      this.reportTimer = setTimeout(() => {
        this.reportTimer = undefined;
        if (!this.closed) this.update(thread,{report:true});
      },interval-Date.now()%interval+10);
      this.reportTimer.unref?.();
    }
    if (!timeline) {
      if (this.values.timeline) set('timeline', timelineView({}, ''));
    } else {
      // Text deltas never require a new tree.
      if (
        data.report || data.paged || patch?.reset || patch?.order || this.reportBoundary !== boundary ||
        this.activity !== this.values.agentConnectActivity || data.optionsChanged || this.latest !== c.plan ||
        this.plans !== c.plans ||
        this.children !== c.childPlans ||
        this.planTurn !== c.planTurn
      ) {
        this.reportBoundary = boundary;
        this.activity = this.values.agentConnectActivity;
        this.latest = c.plan;
        this.plans = c.plans;
        this.children = c.childPlans;
        this.planTurn = c.planTurn;
        const view =
          !c.plans && c.plan?.length ? { ...c, plans: { main: { entries: c.plan } }, planTurn: 'main' } : c;
        set(
          'timeline',
          withEdits(timelineView(view, this.source.rows.get(this.id)?.summary.projections.values.title || '任务计划',
            Date.now(),thread.live,interval), this.source.timelineEdits?.[this.id]),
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
      if (this.externalCodex() && this.rows.length) this.source.changed?.(this.id);
      clearTimeout(this.timer);
      if (thread.live && this.nativeQueue) {
        void this.refresh().catch(() => {});
        if (!this.goalRequested && ['codex','hermes','dsh'].includes(agentProfile(thread.history.row).protocol)) {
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
    if (agentProfile(row).protocol === 'kimi') {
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
      if (this.externalCodex()) this.source.changed?.(this.id);
      if (!rows.length) this.source.flushQueue(this.id);
    }
    // Queue notifications are process-local on Codex.
    if (this.externalCodex() && rows.length && this.source.threads.get(this.id)?.live)
      this.timer = setTimeout(() => void this.refresh().catch(() => {}), 4000).unref();
    // KAP has no queue notification. Refresh only while a live turn is open.
    if (agentProfile(this.source.rows.get(this.id)?.row).protocol === 'kimi' && this.source.remoteRunning(this.id))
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
  externalCodex() {
    return this.nativeQueue && !this.nativeWriter &&
      agentProfile(this.source.rows.get(this.id)?.row).protocol === 'codex';
  }
  canQueue(request, conflict = false) {
    // No remote queue can faithfully represent local file reservations,
    // model overrides, pending handoffs or per-message control changes.
    const thread = this.source.threads.get(this.id);
    // Codex's persisted queue can only start a new turn. Keep DSH prompts
    // steerable while a turn is live, including on the receiving computer.
    if (!conflict && agentProfile(this.source.rows.get(this.id)?.row).protocol === 'codex' &&
        this.source.remoteRunning(this.id)) return false;
    return (
      (this.nativeWriter || this.externalCodex()) &&
      (this.ready || conflict) &&
      thread?.live &&
      !this.source.queues.get(this.id)?.items.length &&
      !this.source.selections.has(this.id) &&
      !Object.values(request.agentOptions || {}).some((x) => x != null) &&
      request.content.length === 1 &&
      request.content[0].type === 'text' &&
      !!request.content[0].text.trim() &&
      !(this.externalCodex() ? /(?:^\s*[/]|@|<agent_connect_)/ : /[@/<>]/).test(request.content[0].text)
    );
  }
  async enqueue(request) {
    const external = this.externalCodex();
    if (external && !this.ready) await this.refresh();
    if (this.closed || !this.canQueue(request,external)) throw Error('排队条件已变化，消息尚未发送');
    const accepted = await nativeCall(this.source, this.id, {
      op: 'enqueue',
      id: request.requestId,
      text: request.content[0].text,
    });
    if (external) {
      const queued = accepted?.queuedSubmission;
      if (!queued?.id || queued.clientUserMessageId !== request.requestId)
        throw Error('未能确认 Codex 排队结果，请先查看原窗口队列，避免重复发送');
    }
    if (accepted?.prompt_id && accepted.status==='running')
      this.source.recovery?.remember(this.id,accepted.prompt_id);
    this.source.touch(this.id, request.submittedAt);
    await this.refresh().catch(() => {
      if (!this.closed) this.timer = setTimeout(() => void this.refresh().catch(() => {}), 4000).unref();
    });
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
      const protocol = agentProfile(this.source.rows.get(this.id)?.row).protocol;
      const op = {
        edit: 'edit',
        remove: 'remove',
        steer: 'promote',
        start: 'start',
        up: 'reorder',
        down: 'reorder',
      }[action.kind];
      const allowed = {kimi:['promote','remove'],dsh:['promote','remove','edit'],codex:['edit','remove','start','reorder']};
      if (!allowed[protocol]?.includes(op))
        throw Error('该设备未提供此队列操作，原消息已保留');
      const req = { op, id: item.id };
      if (op === 'start' && !this.nativeWriter &&
          (!this.externalCodex() || this.source.remoteRunning(this.id) || item !== this.rows[0])) throw Error('请在当前执行任务的窗口启动该消息');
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
    clearTimeout(this.reportTimer);
    this.closed = true;
    clearTimeout(this.timer);
  }
}
