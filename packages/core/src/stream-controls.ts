import type { Frame } from './kimi';
import { questionsFor } from './questions';

type Control = (request: Frame) => Promise<any>;

export async function claudeContextDetails(control: Control) {
  const {
    categories,
    totalTokens: used,
    maxTokens: max,
    model,
    apiUsage,
  } = await control({ subtype: 'get_context_usage' });
  if (!Number.isFinite(used) || used < 0 || !(max > 0)) throw Error('Claude Code 未返回上下文用量');
  const groups = (Array.isArray(categories) ? categories : [])
    .filter((c) => c.kind === 'used' && typeof c.name === 'string' && Number.isFinite(c.tokens))
    .map((c) => ({ role: c.name, tokens: c.tokens }));
  return { model, tokens: { used, max }, groups, estimated: !apiUsage };
}

export async function qwenContextDetails(control: Control) {
  const {
    totalTokens: used,
    contextWindowSize: max,
    breakdown,
    modelName: model,
    isEstimated,
  } = await control({ subtype: 'get_context_usage', show_details: false });
  if (!Number.isFinite(used) || used < 0 || !(max > 0)) throw Error('未返回有效的上下文用量');
  const categories = {
    systemPrompt: '系统提示词',
    builtinTools: '内置工具',
    mcpTools: 'MCP 工具',
    instructionFiles: '指令文件',
    memoryFiles: '记忆',
    skills: '技能',
    startupContext: '启动上下文',
    messages: '消息',
  };
  const groups = Object.entries(categories).flatMap(([k, role]) =>
    Number.isFinite(breakdown?.[k]) && breakdown[k] > 0 ? [{ role, tokens: breakdown[k] }] : [],
  );
  return { model, tokens: { used, max }, estimated: isEstimated === true, groups };
}

export function toolRequest(request: Frame) {
  if (
    request.tool_name === 'AskUserQuestion' &&
    Array.isArray(request.input?.questions) &&
    request.input.questions.length
  ) {
    return { kind: 'question', request: { questions: request.input.questions } };
  }
  return {
    kind: 'approval',
    request: {
      tool_name: request.tool_name,
      action: request.tool_name + '\n' + JSON.stringify(request.input, null, 2),
    },
  };
}

export function toolAnswer(request: Frame, body: Frame) {
  const deny = { behavior: 'deny', message: body?.feedback || '用户拒绝了这次操作' };
  if (toolRequest(request).kind !== 'question')
    return body?.decision === 'approved' ? { behavior: 'allow', updatedInput: request.input } : deny;
  if (body?.dismissed) return { behavior: 'deny', message: '用户跳过了问题' };
  const answers = Object.create(null);
  for (const q of questionsFor(request.input)) {
    const a = body?.answers?.[q.id];
    const ids = a?.option_ids ?? (a?.option_id ? [a.option_id] : []);
    const other = a?.other_text ?? a?.text;
    if (
      !Array.isArray(ids) ||
      (!ids.length && !other) ||
      (!q.multi && ids.length + Number(!!other) > 1) ||
      (other != null && (typeof other !== 'string' || !q.other))
    )
      throw Error('请检查问题的选项或填写回复');
    const selected = ids.map((id) => {
      const choice = q.options.find((o: any) => o.id === id);
      if (!choice) throw Error('问题选项已变化');
      return choice.label;
    });
    if (other) selected.push(other);
    answers[q.title] = selected.join(', ');
  }
  return { behavior: 'allow', updatedInput: { ...request.input, answers } };
}

export async function rewindClaude(control: Control, target: string) {
  const result = await control({
    subtype: 'rewind_conversation',
    target_message_uuid: target,
    refuse_if_open_elsewhere: true,
  });
  if (!result.rewound) {
    if (result.reason === 'stale_target')
      throw Error('此版本 Claude Code 拒绝撤回到较早的提问，可从上一条回复分叉继续');
    throw Error('Claude Code 未撤回消息，请确认其他窗口已关闭且会话未变化');
  }
}
