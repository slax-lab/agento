import type { Frame, Item } from '@agento/core/kimi';
import { randomUUID } from 'node:crypto';

export function answers(value: any): string[] {
  if (typeof value === 'string') return [value];
  return [
    ...(Array.isArray(value?.option_ids) ? value.option_ids : []),
    value?.option_id,
    value?.text,
    value?.other_text,
  ].filter((v) => typeof v === 'string' && v.trim());
}
export function plan(entries: any[]) {
  return entries.flatMap((t) =>
    typeof t?.content === 'string'
      ? [{ step: t.content, status: t.status === 'in_progress' ? 'inProgress' : t.status }]
      : [],
  );
}
export class NativeEvents {
  usage?: Record<string, number>;
  prompt?: string;
  final?: { id: string; prompt: string; reply: string; anchor?: string };
  items = new Map<string, Item>();
  pending = new Map<string, Frame>();
  tasks = new Map<string, Frame>();
  entries?: ReturnType<typeof plan>;
  addRequest(key: string, p: any, questions?: any[]) {
    if (this.pending.has(key)) return;
    const request = questions
      ? {
          questions: questions.map((q, i) => ({
            id: String(i),
            question: q.question,
            header: q.header,
            allow_other: q.custom !== false,
            multi_select: q.multiple === true,
            options: (q.options || []).map((x: any) =>
              typeof x === 'string' ? { id: x, label: x } : { ...x, id: x.label },
            ),
          })),
        }
      : {
          tool_name: p.permission || p.name || '工具调用',
          action: String(p.command || p.description || JSON.stringify(p.patterns || p)).slice(0, 10000),
          session_scope: key.startsWith('approval:') && p.choices?.includes('session') === true,
          ...(key.startsWith('approval:') &&
            p.choices?.includes('always') && { remember_label: '始终允许此操作' }),
          can_approve:
            !key.startsWith('approval:') || !Array.isArray(p.choices) || p.choices.includes('once'),
        };
    this.pending.set(key, {
      type: 'interaction',
      status: 'pending',
      interaction_id: key,
      kind: questions ? 'question' : 'approval',
      request,
    });
  }
  approval(session: string, a: any) {
    if (typeof a?.id !== 'string' || !a.id || (a.sourceSessionKey && a.sourceSessionKey !== session)) return;
    const key = 'claw:' + a.id;
    if (a.status !== 'pending' || a.canDecide === false || !(a.expiresAtMs > Date.now())) {
      this.pending.delete(key);
      return;
    }
    const p = a.presentation;
    if (
      !['exec', 'plugin', 'system-agent'].includes(p?.kind) ||
      (p.kind === 'exec' ? !p.commandText : !p.title || !p.description) ||
      !Array.isArray(p.allowedDecisions) ||
      !p.allowedDecisions.includes('deny')
    ) {
      this.pending.delete(key);
      return;
    }
    const exec = p.kind === 'exec';
    this.pending.set(key, {
      type: 'interaction',
      status: 'pending',
      kind: 'approval',
      interaction_id: key,
      request: {
        approval_kind: p.kind,
        tool_name: exec ? '终端命令' : p.kind === 'plugin' ? '插件权限' : '系统权限',
        title: exec ? '允许 OpenClaw 执行命令？' : p.title,
        session_scope: false,
        can_approve:
          !p.externalResolution && !p.hasReviewEvidence && p.allowedDecisions.includes('allow-once'),
        action: [
          p.host,
          p.nodeId,
          p.pluginId,
          p.toolName,
          p.agentId,
          p.description,
          p.detail,
          p.commandText,
          p.warningText,
          (p.hasReviewEvidence || p.externalResolution) && '请在原网关查看证据或完成外部授权',
          p.proposalHash,
          p.scope && JSON.stringify(p.scope),
        ]
          .filter(Boolean)
          .join('\n'),
        expires: a.expiresAtMs,
      },
    });
  }
  update(type: string, p: any) {
    if (!p) return;
    if (type === 'clarify.request' && p.request_id)
      this.addRequest('clarify:' + p.request_id, p, [{ question: p.question, options: p.choices }]);
    if (type === 'approval.request') this.addRequest('approval:' + (p.request_id || randomUUID()), p);
    if (type.startsWith('subagent.') || type.startsWith('task.')) {
      const id = p.subagent_id || p.child_session_id || p.task_id || p.taskId || p.task_index;
      if (id == null) return;
      const ended = /\.(?:complet(?:e|ed)|finish(?:ed)?|failed|error|end(?:ed)?|cancel(?:led|ed)?)$/.test(
        type,
      );
      const task_id = String(id);
      this.tasks.set(task_id, {
        ...this.tasks.get(task_id),
        type: 'task',
        task_id,
        kind: 'agent',
        parent_agent_id: p.parent_agent_id || p.parent_id || this.tasks.get(task_id)?.parent_agent_id,
        child_agent_id: p.subagent_id || p.child_session_id || this.tasks.get(task_id)?.child_agent_id,
        model: p.model || this.tasks.get(task_id)?.model,
        status: ended ? 'ended' : 'running',
        description: p.goal || p.description || p.label || this.tasks.get(task_id)?.description || 'Agent',
        ...(ended && { outcome: /error|fail/.test(type) ? 'failed' : 'completed' }),
      });
    }
    if (type === 'tool.start' || type === 'tool.complete' || type === 'tool.update') {
      const key = p.tool_id || p.toolCallId;
      if (!key) return;
      const old = this.items.get(key),
        ended = type === 'tool.complete';
      const args = p.args ?? old?.input;
      const result = p.result ?? p.partialResult ?? p.preview ?? old?.output;
      const failed =
        p.isError || p.error || p.success === false || result?.error || result?.success === false;
      const name = p.name || old?.name || '工具';
      const item: Item = {
        item_id: key,
        type: 'tool_call',
        name,
        input: args,
        ...(Number.isFinite(p.duration_s) && { duration_ms: Math.round(p.duration_s * 1000) }),
        input_text: JSON.stringify(args),
        output: typeof result === 'string' ? result : JSON.stringify(result),
        status: ended ? 'ended' : 'running',
        ...(ended && { outcome: failed ? 'failed' : 'completed' }),
      };
      this.items.set(key, item);
      if (ended && !failed && Array.isArray(p.todos || args?.todos))
        this.entries = plan(p.todos || args.todos);
      if (this.items.size > 200) this.items.delete(this.items.keys().next().value!);
    }
    if (type === 'message.complete' || type === 'error' || type === 'disconnected') {
      this.pending.clear();
      if (type === 'disconnected') this.tasks.clear();
    }
  }
}
