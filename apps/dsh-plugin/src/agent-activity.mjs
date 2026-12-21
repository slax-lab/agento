import { activity } from '@agento/core/activity';

// Only provider-owned states. Never infer a running child or a plan from
// free-form output, and don't expose task payloads in sidebar summaries.
export function phase(value) {
  switch (value) {
    case 'running': case 'working': case 'inProgress': case 'in_progress': case 'active': case 'started':
      return 'running';
    case 'blocked': case 'waitingOnUserInput': case 'waitingOnApproval': return 'attention';
    case 'pending': case 'pendingInit': case 'queued': case 'waiting': case 'paused': return 'waiting';
    case 'done': case 'completed': case 'success': case 'succeeded': case 'ended': return 'done';
    case 'failed': case 'error': case 'errored': return 'failed';
    case 'interrupted': case 'canceled': case 'cancelled': case 'shutdown': return 'canceled';
    default: return 'inactive';
  }
}
const short = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 128) : '';
const active = row => ['running', 'attention', 'waiting'].includes(row.status);

export function recentWork(conversation) {
  const turn = conversation.turns?.at(-1);
  if (turn?.status !== 'running') return [];
  return (turn.items || []).filter(i =>
    (i.type === 'assistant_message' && i.phase === 'commentary' && i.text) ||
    (['file_change','tool_call','subagent'].includes(i.type) && i.name)
  ).slice(-6).map(i => ({ id:i.item_id, text:short(i.type === 'assistant_message' ? i.text : i.name), status:phase(i.status) }));
}

export function agentActivity(conversation, live) {
  const { children, jobs } = activity(conversation);
  const rows = [];
  for (const child of children) {
    const status = phase(child.status);
    const name = short(child.path) || short(child.role) || short(child.model) || '子 Agent';
    const step = conversation.childPlans?.[child.id]?.entries.find(e => phase(e.status) === 'running');
    const task = short(step?.step) || short(child.prompt);
    rows.push({ id: 'agent/' + child.id, ...(child.parent && {parent:'agent/'+child.parent}), text: task && task !== name ? name + ' · ' + task : name, status });
  }
  for (const job of jobs) {
    if (job.child) continue;
    rows.push({ id: 'job/' + job.id, ...(job.owner && job.owner!=='main' && {parent:'agent/'+job.owner}), text: short(job.command) || short(job.kind) || '后台任务',
      status: phase(job.active ? 'running' : job.status) });
  }
  const steps = conversation.plan ?? conversation.plans?.[conversation.planTurn]?.entries ?? [];
  const plan = steps.map((step, i) => ({ id: 'step/' + i, text: short(step.step), status: phase(step.status) }))
    .filter(step => step.text);
  const work = rows.filter(active);
  // Never show a cached "running" row as live after a disconnect.
  return { plan: live ? plan : [], rows: [...(live ? work : []), ...rows.filter(row => !active(row)).slice(-16)] };
}

export function activityOf(list, id) {
  return list.projectionsBySession?.[id]?.values?.agentConnectActivity ?? list.byId[id]?.projectionValues?.agentConnectActivity;
}

export function attentionOf(list, id) {
  const summary = list.byId[id]?.projectionValues;
  if (summary?.agentConnectOrigin?.online === false) return;
  const live = list.projectionsBySession?.[id]?.values;
  const pending = live && 'agentConnectPending' in live ? live.agentConnectPending : summary?.agentConnectPending;
  return activityOf(list, id)?.pending || pending;
}

export function currentActivity(value) {
  const plan = value?.plan || [];
  const current = plan.find(row => row.status === 'running' || row.status === 'attention')
    || plan.find(row => row.status === 'waiting');
  const done = plan.filter(row => row.status === 'done').length;
  const tasks = value?.rows.filter(active) || [];
  const agents = tasks.filter(row => row.id.startsWith('agent/')).length;
  return { current, done, total: plan.length, agents, jobs: tasks.length - agents };
}

// Kimi reports both the child and its backing job. Keep every job control
// reachable on the child, including multiple runs and incomplete snapshots.
export function groupActivity(children, jobs) {
  const agents = new Map(children.map(child => [child.id, { child, jobs: [] }]));
  const tasks = [];
  for (const job of jobs) {
    const parent = job.child && agents.get(job.child);
    if (parent) parent.jobs.push(job);
    else tasks.push(job);
  }
  const byActivity = (a, b) => Number(b) - Number(a);
  const ongoing = row => row.active || active({ status: phase(row.status) });
  const busy = agent => ongoing(agent.child) || agent.jobs.some(ongoing);
  return {
    agents: [...agents.values()].sort((a, b) => byActivity(busy(a), busy(b))),
    tasks: tasks.sort((a, b) => byActivity(ongoing(a), ongoing(b))),
  };
}

export const activityTabs = { plan: 'ac-activity', agent: 'ac-agents', job: 'ac-jobs' };
export const phaseLabels = {
  running: '进行中', attention: '待处理', done: '已完成', failed: '失败',
  waiting: '等待中', canceled: '已取消', inactive: '空闲',
};

// The preview and native session panel share one filtered view of the live
// projection. No RPCs, job watches or thread resumes just to open a preview.
export function previewRows(value, field) {
  if (field === 'plan') return value?.plan || [];
  const rows = value?.rows?.filter(row => row.id.startsWith(field + '/')) || [];
  return rows.filter(active).concat(rows.filter(row => !active(row)));
}
