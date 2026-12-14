import type { Frame } from './kimi';
import type { PooledConversation } from './conversation-pool';
import { dispatchResultPrompt, finishedAssistantMessage, hasDispatchBlock, parseDispatch, readActions, textDispatchInstructions, contextTag, type DispatchRequest } from './text-dispatch';

type Result = { request: DispatchRequest; ok: boolean; value?: unknown; error?: string };
type Batch = { key: string; message: string; requests: DispatchRequest[]; errors: string[]; results: Map<string, Result>; waiting: Set<string> };
export type TextDispatchIO = {
  enabled(key: string): boolean;
  run(key: string, request: DispatchRequest): Promise<unknown>;
  wait?(key: string, taskId: string): Promise<unknown>;
  reply(key: string, text: string): Promise<void>;
  changed(key: string): void;
  persist(handled: string[]): void;
  /** Device name and Agent for a task card; unknown devices keep only their ID. */
  describe?(deviceId: string): { device_name?: string; provider?: string } | undefined;
};

/** Caps automatic result replies per conversation so two Agents cannot loop forever. */
const maxAutomaticReplies = 6;

export class TextDispatcher {
  private handled = new Set<string>();
  private batches = new Map<string, Batch>();
  private deliveries = new Map<string, Batch>();
  private chain = new Map<string, number>();
  private primed = new Set<string>();
  constructor(private io: TextDispatchIO) {}
  restore(rows: string[]) { this.handled = new Set(rows.slice(-500)); }

  /** Brief only an explicitly requested compatibility dispatch. */
  prompt(key: string, text: string, fresh: boolean) {
    if (!this.io.enabled(key) || this.primed.has(key)) return text;
    this.primed.add(key);
    return `<${contextTag}>${textDispatchInstructions}${fresh ? '' : '\n(This instruction is repeated because the conversation was reopened in Agent Connect.)'}</${contextTag}>\n${text}`.replace(`</${contextTag}>\n<${contextTag}>`, '\n\n');
  }
  /** Draft sessions (Qoder online) get their real ID on the first send. */
  moved(from: string, to: string) { if (this.primed.delete(from)) this.primed.add(to); }
  /** A message typed by the user restarts the automatic reply budget. */
  userSent(key: string) {
    this.chain.delete(key); this.deliveries.delete(key); this.primed.delete(key);
    if (this.batches.delete(key)) this.io.changed(key);
  }

  pending(key: string): Frame[] {
    const batch = this.batches.get(key); if (!batch) return [];
    return batch.requests.filter(r => batch.waiting.has(r.id)).map(r => ({
      type: 'interaction', status: 'pending', kind: 'approval', interaction_id: 'dispatch:' + r.id,
      request: { tool_name: 'Agent Connect 调度', title: '把任务派给其他 Agent？', action: [r.args.reason, r.args.model, r.args.effort].filter(Boolean).join(' · '),
        dispatch_task: { device_id: String(r.args.deviceId ?? ''), cwd: String(r.args.cwd ?? ''), prompt: String(r.args.prompt ?? ''), ...this.io.describe?.(String(r.args.deviceId ?? '')) },
        session_scope: false, can_approve: true, approve_label: '派出任务' },
    }));
  }
  owns(key: string, interaction: string) { return interaction.startsWith('dispatch:') && !!this.batches.get(key)?.waiting.has(interaction.slice(9)); }

  async answer(key: string, interaction: string, body: any) {
    const batch = this.batches.get(key), id = interaction.slice(9), request = batch?.requests.find(r => r.id === id);
    if (!batch || !request || !batch.waiting.has(id) || !this.io.enabled(key)) throw new Error('调度请求已失效');
    batch.waiting.delete(id); this.io.changed(key);
    if (body.decision === 'approved') await this.execute(batch, request);
    else batch.results.set(id, { request, ok: false, error: body.decision === 'cancelled' || body.dismissed ? '用户取消了这个任务' : '用户拒绝了这个任务' });
    await this.finish(batch);
  }

  observe(entry: PooledConversation, frame?: Frame) {
    if (!frame || (frame.type !== 'turn.ended' && frame.type !== 'turns') || !this.io.enabled(entry.key)) return;
    const conversation = entry.conversation;
    if (conversation.turns.some(t => t.status === 'running') || this.batches.has(entry.key)) return;
    const found = finishedAssistantMessage(conversation), message = found && { ...found, id: JSON.stringify([entry.key, found.id]) };
    if (!message || this.handled.has(message.id) || !hasDispatchBlock(message.text)) return;
    // Only conversations this client has briefed in this run are executed; old history never is.
    this.mark(message.id);
    if (!this.primed.has(entry.key) || (this.chain.get(entry.key) || 0) >= maxAutomaticReplies) return;
    const { requests, errors } = parseDispatch(message.text, message.id);
    const batch: Batch = { key: entry.key, message: message.id, requests, errors, results: new Map(), waiting: new Set(requests.filter(r => !readActions.has(r.action)).map(r => r.id)) };
    this.batches.set(entry.key, batch); this.io.changed(entry.key);
    void (async () => {
      for (const request of requests) if (readActions.has(request.action)) await this.execute(batch, request);
      await this.finish(batch);
    })();
  }

  private mark(id: string) { this.handled.add(id); if (this.handled.size > 500) this.handled.delete(this.handled.values().next().value!); this.io.persist([...this.handled]); }
  private async execute(batch: Batch, request: DispatchRequest) {
    try {
      if (request.action === 'create_task' && request.args.conversationId === batch.key) throw new Error('不能把任务派回当前对话');
      batch.results.set(request.id, { request, ok: true, value: await this.io.run(batch.key, request) });
    } catch (error) { batch.results.set(request.id, { request, ok: false, error: error instanceof Error ? error.message : String(error) }); }
  }
  private async finish(batch: Batch) {
    if (batch.waiting.size || batch.results.size < batch.requests.length || this.batches.get(batch.key) !== batch) return;
    this.batches.delete(batch.key); this.io.changed(batch.key);
    const results = batch.requests.map(r => batch.results.get(r.id)!);
    const jobs = results.filter(r => this.io.wait && r.ok && r.request.action === 'create_task' && r.request.args.wait !== false && (r.value as any)?.taskId);
    if (jobs.length) {
      // Return immediately to the approval UI. The child event wakes the parent
      // once, regardless of how many intermediate frames the child sends.
      this.deliveries.set(batch.key, batch);
      void Promise.all(jobs.map(async job => {
        try { job.value = await this.io.wait!(batch.key, (job.value as any).taskId); }
        catch (error) { job.ok = false; job.error = String(error); }
      })).then(() => {
        if (this.deliveries.get(batch.key) !== batch || !this.io.enabled(batch.key)) return;
        this.deliveries.delete(batch.key); return this.deliver(batch, results);
      });
      return;
    }
    await this.deliver(batch, results);
  }
  private async deliver(batch: Batch, results: Result[]) {
    const count = (this.chain.get(batch.key) || 0) + 1; this.chain.set(batch.key, count);
    const errors = count >= maxAutomaticReplies ? [...batch.errors, `已连续自动处理 ${maxAutomaticReplies} 次调度，在用户再次发言前不再执行新的调度块`] : batch.errors;
    await this.io.reply(batch.key, dispatchResultPrompt(results, errors)).catch(() => {});
  }
}
