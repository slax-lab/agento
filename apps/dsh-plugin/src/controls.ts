import { agentProfile } from '@agento/core/agent-profiles';
// JSON dictionaries can be reordered by the Swift bridge. The approval shown to a
// user and the request still pending on the Agent must represent the same fields.
export function approvalIdentity(request: Record<string, unknown>): string {
  return JSON.stringify(request, (_key, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, value[key]]),
    );
  });
}

// Match the same approval choices the original client offers for each provider.
export function approvalFor(provider: string, frame: any) {
  if (!['approval', 'question'].includes(frame.kind) || frame.status !== 'pending') return null;
  const r = frame.request ?? {};
  return {
    id: frame.interaction_id,
    kind: frame.kind,
    request: r,
    canApprove: r.can_approve !== false,
    session:
      (['hermes-web', 'hermes-local'].includes(provider) && r.session_scope === true) ||
      (['codex', 'kimi'].includes(provider.replace(/-local$/, '')) && r.session_scope !== false),
    remember: typeof r.remember_label === 'string' && !!r.remember_label,
  };
}

export function decisionFor(
  approval: ReturnType<typeof approvalFor>,
  decision: string,
  scope?: string,
  feedback?: string,
) {
  if (!approval || approval.kind === 'question') throw Error('审批已过期');
  if (decision === 'rejected') return { decision, ...(feedback?.trim() && { feedback: feedback.trim() }) };
  if (decision !== 'approved' || !approval.canApprove) throw Error('当前请求不能批准');
  if (scope && !((scope === 'session' && approval.session) || (scope === 'remember' && approval.remember)))
    throw Error('该审批不支持所选范围');
  return { decision, ...(scope && { scope }) };
}

export { asyncQuestions, asyncReply, questionsFor, questionReply } from '@agento/core/questions';

export function validateModel(models: { id: string; efforts?: string[] }[], model: string, effort?: string) {
  const choice = models.find((m) => m.id === model);
  if (!choice || (effort !== undefined && !choice.efforts?.includes(effort)))
    throw Error('当前 Agent 不支持所选模型或推理强度');
}

// DSH's remember checkbox persists both decisions. Agent scopes only apply to grants.
export function approvalCard(p: any, error = '', icon?: string) {
  const r = p.request;
  const task = r.dispatch_task;
  const title = r.title || r.tool_name || 'Agent 请求审批';
  const input =
    typeof r.tool_input_display === 'string'
      ? r.tool_input_display
      : JSON.stringify(r.tool_input_display, null, 2);
  const lines = [
    task && [task.device_name || task.device_id, task.cwd, task.prompt].join('\n'),
    r.action,
    input,
    ...(r.permissions_text || []).filter((line: string) => !input?.split('\n').includes(line)),
    r.remember_detail,
    r.link,
    error,
  ];
  const subject = [p.origin?.agent, p.origin?.device].filter(Boolean).join(' · ');
  const scopes = p.canApprove && (p.session || p.remember);
  const feedback = agentProfile(p.origin).protocol === 'kimi';
  const risk = task || /权限|终端|文件修改|shell|bash|command|write|patch|edit|exec/i.test(r.tool_name || '');
  return {
    requestKey: p.key,
    title,
    description: [...new Set(lines.filter(Boolean))].filter((x) => x !== title).join('\n'),
    ...(subject && { subject: { name: subject, icon } }),
    ...(risk && {
      warning: {
        label: '风险提示',
        title: '请确认操作范围',
        detail: task
          ? '允许后将把任务内容交给指定设备执行。'
          : '允许后，Agent 将获得所列操作的授权。请核对命令、文件路径和授权范围。',
      },
    }),
    ...((scopes || feedback) && { callId: p.key }),
    ...(!p.canApprove
      ? { allowLabel: '保留待处理' }
      : r.approve_label
        ? { allowLabel: r.approve_label }
        : {}),
  };
}
