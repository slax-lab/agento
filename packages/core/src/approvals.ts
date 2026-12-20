import { agentProfile } from './agent-profiles';
import { questionReply, questionsFor } from './questions';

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
  const protocol = agentProfile({ provider }).protocol;
  return {
    id: frame.interaction_id,
    kind: frame.kind,
    request: r,
    canApprove: r.can_approve !== false,
    session:
      (protocol === 'hermes' && r.session_scope === true) ||
      (['codex', 'kimi'].includes(protocol) && r.session_scope !== false),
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

// Rebuild provider input against the pending request. Never pass a
// peer-supplied approval kind, option ID or grant scope through unchecked.
export function checkedAnswer(provider: string, frame: any, body: any, expected?: string) {
  const pending = approvalFor(provider, frame);
  if (!pending || (expected != null && approvalIdentity(pending.request) !== expected))
    throw Error('请求已变化，请重新查看');
  if (pending.kind === 'approval')
    return decisionFor(
      pending,
      body?.decision,
      body?.scope,
      typeof body?.feedback === 'string' ? body.feedback : undefined,
    );
  const answers = Object.create(null);
  for (const q of questionsFor(pending.request)) {
    const a = body?.answers?.[q.id];
    if (a?.kind === 'single') answers[q.id] = { ids: [a.option_id] };
    else if (a?.kind === 'other') answers[q.id] = { text: a.text };
    else if (q.multi && (a?.kind === 'multi' || a?.kind === 'multiWithOther'))
      answers[q.id] = { ids: a.option_ids, text: a.other_text };
  }
  return questionReply(pending.request, { answers, dismissed: body?.dismissed });
}
