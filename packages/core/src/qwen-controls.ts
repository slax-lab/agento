import type { Frame } from './kimi';
import type { SendOptions } from './agent';

export function qwenGoal(m: Frame) {
  const snapshot =
    m.type === 'stream_event' && m.event?.type === 'goal_state'
      ? m.event.goal_state
      : m.type === 'system' && m.subtype === 'goal_state'
        ? m.systemPayload?.snapshot
        : undefined;
  if (!snapshot || snapshot.v !== 2) return;
  const g = snapshot.goal;
  if (g === null) return { type: 'goal', goal: null };
  if (!g?.goalId || typeof g.objective !== 'string' || !g.objective.trim()) return;
  return {
    type: 'goal',
    goal: {
      objective: g.objective,
      status: g.status === 'completed' ? 'complete' : g.status,
      turns_used: g.turnCount,
      createdAt: g.createdAt,
      updatedAt: g.updatedAt,
      completion_criterion: g.lastReason,
    },
  };
}

export function qwenPrompt(text: string, options?: SendOptions) {
  if (!options?.goal) return text;
  if (options.attachments?.length || options.skill || text.trim() !== options.goal.trim())
    throw Error('请单独发送 Qwen 目标，附件或技能请在下一轮使用');
  const value = options.goal.trim();
  if (!value || value.length > 12000) throw Error('请填写有效的 Qwen 目标');
  // Qwen reserves bare /goal for status. Use the explicit form even for
  // objectives such as "clear", which would otherwise delete the goal.
  return '/goal set ' + value;
}

export function qwenRecords(records: any[], id: string) {
  const goals = new Map<string, string>(),
    shown = new Set<string>();
  const items = [];
  for (const row of records) {
    if (row?.sessionId !== id) continue;
    if (row.type === 'system' && row.subtype === 'goal_state') {
      const goal = row.systemPayload?.snapshot?.goal;
      if (goal?.goalId && typeof goal.objective === 'string') goals.set(goal.goalId, goal.objective);
      items.push(row);
    } else if (row.type === 'user' && row.subtype === 'goal_runtime') {
      // Internal auto-continuation instructions are not messages from the user.
      const key = row.goalContext?.goalId,
        objective = goals.get(key);
      if (!shown.has(key)) {
        shown.add(key);
        items.push({ ...row, message: { parts: [{ text: objective || '持续目标' }] } });
      }
    } else if (['user', 'assistant', 'model', 'tool'].includes(row.type)) items.push(row);
  }
  return items;
}

export async function workflow(control: (req: Frame) => Promise<any>, op: string) {
  const read = async () => {
    const value = await control({ subtype: 'get_workflow_mode' });
    if (typeof value?.effective !== 'boolean' || typeof value.available !== 'boolean')
      throw Error('Qwen 未返回工作流状态');
    return { enabled: value.effective, available: value.available };
  };
  const state = await read();
  if (op === 'workflow') return state;
  if (!state.available) throw Error('此 Qwen 会话未开放工作流');
  const enabled = op === 'enableWorkflow';
  if (state.enabled !== enabled) await control({ subtype: 'set_workflow_mode', enabled });
  const result = await read();
  if (result.enabled !== enabled) throw Error('Qwen 未应用工作流切换');
  return result;
}
