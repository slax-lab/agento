import type { Conversation } from './kimi';

// Agent IDs come from provider-owned metadata only. Prompts and tool output
// are untrusted text, never a source of thread identifiers or process IDs.
export function activity(c: Conversation) {
  const children = new Map<string, any>();
  const add = (id: string, patch: any) => {
    if (!id || id === 'main') return;
    const update = Object.fromEntries(Object.entries(patch).filter(([, v]) => v != null && v !== ''));
    children.set(id, { ...children.get(id), id, ...update });
  };
  for (const turn of c.turns)
    for (const item of turn.items || []) {
      if (item.type === 'notification' && item.agent_id)
        add(item.agent_id, { message: item.answer || item.output || item.body, task: item.task_id });
      for (const ref of item.agent_refs || [])
        add(ref.agent_id, {
          role: ref.role,
          path: ref.path,
          index: ref.swarm_index,
          task: ref.task_id,
          model: ref.model,
          effort: ref.effort,
          status: ref.status,
          action: ref.action,
          prompt: ref.path ? undefined : item.input_text?.slice(0, 2048),
          message: ref.message,
        });
    }
  const jobs = new Map<string, any>();
  for (const t of [...(c.endedTasks || [])].reverse().concat(c.tasks || [])) {
    const key = JSON.stringify([t.agent_id || 'main', t.task_id]);
    const row = {
      id: key,
      task: t.task_id,
      owner: t.agent_id || 'main',
      kind: t.kind,
      command: t.command || t.description,
      status: t.outcome || t.phase || t.status,
      active: t.status === 'running',
      background: t.detached,
      message: t.result_summary || t.error || t.state_reason,
      model: t.model,
      child: t.child_agent_id,
    };
    jobs.set(key, row);
    if (t.child_agent_id)
      add(t.child_agent_id, {
        ...(t.parent_agent_id && {parent:t.parent_agent_id}),
        model: t.model,
        task: t.task_id,
        index: t.swarm_index,
        prompt: t.description,
        status: row.status,
        message: row.message,
        effort: t.thinking,
      });
  }
  return { children: [...children.values()], jobs: [...jobs.values()].reverse() };
}
