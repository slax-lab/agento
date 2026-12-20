import type { Frame } from './kimi';
import type { SendOptions } from './agent';

export function claudePrompt(text: string, options?: SendOptions) {
  if (!options?.goal) return text;
  const objective = options.goal.trim();
  if (
    !objective ||
    objective.length > 12000 ||
    options.attachments?.length ||
    options.skill ||
    text.trim() !== objective
  )
    throw Error('请在输入框中单独发送 /goal 和目标内容');
  return '/goal ' + objective;
}

export function claudeGoal(m: Frame) {
  // The CLI acknowledges /goal before the first Stop hook evaluation.
  // Never interpret model text as a command acknowledgement.
  if (
    m.type === 'assistant' &&
    m.local_command_run?.command === 'goal' &&
    m.message?.model === '<synthetic>'
  ) {
    const args = m.local_command_run.args?.trim();
    const source = m.local_command_source;
    if (args && source === '<local-command-stdout>Goal set: ' + args + '</local-command-stdout>')
      return { type: 'goal', goal: { objective: args, status: 'active' } };
    if (
      args === 'clear' &&
      typeof source === 'string' &&
      source.startsWith('<local-command-stdout>Goal cleared: ')
    )
      return { type: 'goal', goal: null };
  }
  if (m.type === 'attachment' && m.attachment?.type === 'goal_status') {
    const { condition, met, sentinel } = m.attachment;
    if (typeof condition !== 'string' || !condition.trim() || typeof met !== 'boolean') return;
    return {
      type: 'goal',
      goal: met && sentinel ? null : { objective: condition, status: met ? 'complete' : 'active' },
    };
  }
  if (m.type !== 'active_goal') return;
  const v = m.value;
  if (v === null) return { type: 'goal', goal: null };
  if (typeof v?.condition !== 'string' || !v.condition.trim()) return;
  return {
    type: 'goal',
    goal: {
      objective: v.condition,
      status: 'active',
      turns_used: v.iterations,
      createdAt: v.set_at,
      completion_criterion: v.last_reason,
    },
  };
}
