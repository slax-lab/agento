import type { HubDevice, HubSession } from '@agento/core/hub';
import type { Conversation } from '@agento/core/kimi';
import type { ModelOption } from '@agento/core/agent';

export const canCreate = (d: HubDevice) => d.status === 'online' && !d.reconnecting && d.access === 'ready' && d.provider !== 'cursor';
export const projectOptional = (provider: string) => provider === 'openclaw' || provider === 'hermes-web';
export const validPath = (path: string) => path.trim().startsWith('/') && !path.includes('\0');

export function modelRows(models: ModelOption[]) {
  return models.map(m => ({ id: m.id, label: m.name, group: m.group, detail: m.name !== m.id ? m.id : undefined }));
}

export function sessionStatus(s: HubSession, offline: boolean) {
  if (offline) return '离线';
  if (s.needsAttention) return s.pendingKind === 'approval' ? '待审批' : s.pendingKind === 'question' ? '待回答' : '待处理';
  if (s.isRunning) return '进行中';
  if (s.completionFailed) return '失败';
  return '';
}

export function progressLabel(c: Conversation) {
  const tasks = c.tasks?.filter(t => t.status === 'running') || [];
  const agents = new Set<string>();
  const jobs = tasks.filter(t => !t.child_agent_id).length;
  const last = c.turns.at(-1);
  // Codex can report only subagent references, with a later update for the same ID.
  if (last?.status === 'running') for (const item of last.items) {
    if (!Array.isArray(item.agent_refs)) continue;
    for (const ref of item.agent_refs) {
      const id = ref?.agent_id;
      if (!id || id === 'main' || !ref.status) continue;
      if (['running', 'inProgress', 'in_progress'].includes(ref.status)) agents.add(id);
      else agents.delete(id);
    }
  }
  for (const t of c.endedTasks || []) if (t.child_agent_id) agents.delete(t.child_agent_id);
  for (const t of tasks) if (t.child_agent_id) agents.add(t.child_agent_id);
  const plan = last?.status === 'running' && (!c.planTurn || c.planTurn === last.turn_id) ? c.plan || [] : [];
  const step = plan.find(p => p.status === 'in_progress' || p.status === 'inProgress');
  return [
    plan.length && (plan.filter(p => p.status === 'completed').length + '/' + plan.length),
    agents.size && agents.size + ' 个协作 Agent', jobs && jobs + ' 个任务',
    step?.step || step?.title || step?.content,
  ].filter(Boolean).join(' · ');
}
