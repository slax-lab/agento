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
    session: ['codex', 'kimi'].includes(provider.replace(/-local$/, '')) && r.session_scope !== false,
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
