import { agentProfile } from '@agento/core/agent-profiles';
export { approvalFor, approvalIdentity, decisionFor } from '@agento/core/approvals';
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
