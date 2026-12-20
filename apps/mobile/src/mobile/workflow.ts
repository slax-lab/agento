import { agentProfile } from '@agento/core/agent-profiles';
import { writeBlock } from '@agento/core/presence';
import type { HubDevice, HubSession } from '@agento/core/hub';
import { artifactPath } from '@agento/core/artifacts';
import { textPatch } from '@agento/core/diff';
import type { Conversation, Turn } from '@agento/core/kimi';
import type { ModelOption } from '@agento/core/agent';

export const canCreate = (d: HubDevice, repositoryLaunch = false) =>
  !writeBlock(d) && (!agentProfile(d).repositoryPicker || repositoryLaunch);
export const projectOptional = (provider: string) => !!agentProfile({provider}).projectOptional;
export const validPath = (path: string) => path.trim().startsWith('/') && !path.includes('\0');

export function modelRows(models: ModelOption[]) {
  return models.map((m) => ({
    id: m.id,
    label: m.name,
    group: m.group,
    detail: m.name !== m.id ? m.id : undefined,
  }));
}

export function sessionStatus(s: HubSession, offline: boolean) {
  if (offline) return '离线';
  if (s.needsAttention)
    return s.pendingKind === 'approval' ? '待审批' : s.pendingKind === 'question' ? '待回答' : '待处理';
  if (s.isRunning) return '进行中';
  if (s.completionFailed) return '失败';
  return '';
}

export function progressLabel(c: Conversation) {
  const tasks = c.tasks?.filter((t) => t.status === 'running') || [];
  const agents = new Set<string>();
  const jobs = tasks.filter((t) => !t.child_agent_id).length;
  const last = c.turns.at(-1);
  // Codex can report only subagent references, with a later update for the same ID.
  if (last?.status === 'running')
    for (const item of last.items) {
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
  const step = plan.find((p) => p.status === 'in_progress' || p.status === 'inProgress');
  return [
    plan.length && plan.filter((p) => p.status === 'completed').length + '/' + plan.length,
    agents.size && agents.size + ' 个协作 Agent',
    jobs && jobs + ' 个任务',
    step?.step || step?.title || step?.content,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function outputs(turns: Turn[], cwd: string) {
  const paths = new Set<string>();
  for (const turn of [...turns].reverse())
    for (const item of turn.items) {
      if (item.error || !['completed', 'success', 'succeeded'].includes(item.outcome || item.status || ''))
        continue;
      const changes = [...(item.acpDiffs || []), ...(item.changes || [])];
      if (['write', 'Write', 'WriteFile', 'Edit', 'edit', 'write_file', 'patch'].includes(item.name || '')) {
        try {
          const args = item.input || JSON.parse(item.input_text || '{}');
          changes.push({ path: args.file_path || args.path || args.filePath });
        } catch {}
      }
      for (const change of changes) {
        if (!change?.path || change.kind?.type === 'delete' || change.kind === 'delete') continue;
        try {
          paths.add(artifactPath(cwd, change.path));
        } catch {
          continue;
        }
        if (paths.size >= 80) return [...paths];
      }
    }
  return [...paths];
}
export function nativePatch(turn?: Turn) {
  return (
    turn?.items
      .flatMap((i) => {
        if (i.error || i.outcome !== 'completed') return [];
        if (i.acpDiffs?.length)
          return i.acpDiffs
            .filter((d: any) => typeof d.newText === 'string')
            .map(
              (d: any) =>
                '--- ' +
                d.path +
                '\n+++ ' +
                d.path +
                '\n' +
                ((d.oldText?.length || 0) + d.newText.length > 250000
                  ? '改动较大，请在电脑查看'
                  : textPatch(d.oldText || '', d.newText)),
            );
        return (i.changes || []).map((d: any) => '--- ' + d.path + '\n+++ ' + d.path + '\n' + (d.diff || ''));
      })
      .join('\n') || undefined
  );
}
