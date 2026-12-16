import type { Conversation, Frame } from './kimi';

export type DispatchRecord = {
  id: string; requestKey: string; source: string; deviceId: string; deviceName: string; provider: string;
  cwd: string; prompt: string; reason: string; createdAt: number; updatedAt: number;
  status: 'submitting' | 'accepted' | 'running' | 'needs_attention' | 'completed' | 'failed' | 'stopped' | 'unknown';
  direct?: boolean; permission?: string; model?: string; effort?: string; taskId?: string; finalTurnId?: string; error?: string; summary?: string;
};

// A WorkBuddy PC account has one shared conversation. Keep taskId as
// the navigable conversation key, and issue a distinct handle per wait.
export const waitHandle = (row: DispatchRecord) =>
  !row.direct && row.provider === 'workbuddy-pc' ? row.id : row.taskId!;

// Persist before any remote write. An uncertain submission must never be replayed.
export class DispatchJournal {
  rows: DispatchRecord[] = [];
  constructor(private changed: (rows: DispatchRecord[]) => void) {}
  restore(rows: DispatchRecord[]) {
    this.rows = rows.filter(r => r.id && r.requestKey).map(r => ['submitting', 'accepted', 'running', 'needs_attention'].includes(r.status) ? { ...r, status: 'unknown' } : r) as DispatchRecord[];
    this.changed(this.rows);
  }
  previous(source: string, key: string, input: Pick<DispatchRecord, 'deviceId' | 'cwd' | 'prompt' | 'model' | 'effort' | 'permission'>) {
    const row = this.rows.find(r => r.source === source && r.requestKey === key);
    if (row && (row.deviceId !== input.deviceId || row.cwd !== input.cwd || row.prompt !== input.prompt || row.model !== input.model || row.effort !== input.effort || row.permission !== input.permission)) throw new Error('requestKey has already been used for a different task');
    return row;
  }
  add(row: DispatchRecord) { this.rows.push(row); this.changed(this.rows); }
  update(id: string, values: Partial<DispatchRecord>) {
    const row = this.rows.find(r => r.id === id); if (!row) return;
    Object.assign(row, values, { updatedAt: Date.now() }); this.changed(this.rows);
    for (const wake of this.watchers.get(id) || []) wake();
  }
  private watchers = new Map<string, Set<(cancel?: boolean) => void>>();
  cancelWaits(source: string) {
    if (!this.watchers.size) return;
    for (const row of this.rows) if (row.source === source)
      for (const wake of this.watchers.get(row.id) || []) wake(true);
  }
  // The child transcript, tool arguments and reasoning never cross this boundary.
  wait(source: string, taskId: string, timeout = 60000) {
    const row = this.rows.find(r => !!source && r.source === source && !!taskId && waitHandle(r) === taskId);
    if (!row) throw Error('找不到当前会话发出的任务');
    const snapshot = () => ({
      taskId, status: row.status, model: row.model, effort: row.effort,
      summary: row.summary, error: row.error, needsAttention: row.status === 'needs_attention',
    });
    const active = () => ['submitting', 'accepted', 'running'].includes(row.status);
    if (!active() || timeout <= 0) return Promise.resolve(snapshot());
    return new Promise<ReturnType<typeof snapshot>>(resolve => {
      const group = this.watchers.get(row.id) || new Set<(cancel?: boolean) => void>();
      const finish = () => {
        clearTimeout(timer); group.delete(wake);
        if (!group.size) this.watchers.delete(row.id);
        resolve(snapshot());
      };
      const timer = setTimeout(finish, timeout);
      const wake = (cancel = false) => { if (cancel || !active()) finish(); };
      group.add(wake); this.watchers.set(row.id, group);
    });
  }
  event(taskId: string, conversation: Conversation, frame?: Frame) {
    const row = this.rows.findLast(r => r.taskId === taskId); if (!row || !frame) return;
    // WorkBuddy uses the originating message ID or server task status.
    // A history replay from a shared mailbox is not a completion signal.
    if (!row.direct && (row.provider === 'workbuddy-pc' || row.provider === 'workbuddy')) return;
    // Later conversation turns may contain unrelated user work. A completed
    // dispatch owns only its original result, even if the child is reopened.
    if (row.finalTurnId && conversation.turns.at(-1)?.turn_id !== row.finalTurnId) return;
    if (conversation.error) { this.update(row.id, { status: 'failed', error: conversation.error }); return; }
    if (conversation.interactions.length) { if (row.status !== 'needs_attention') this.update(row.id, { status: 'needs_attention' }); return; }
    if (conversation.turns.some(t => t.status === 'running')) { if (row.status !== 'running') this.update(row.id, { status: 'running' }); return; }
    // Only an actual final turn proves completion; idle/empty snapshots do not.
    const turn = frame.type === 'turn.ended' ? frame.turn : frame.type === 'turns' ? conversation.turns.at(-1) : undefined;
    if (!turn) return;
    const status = /fail|error/i.test(turn.status || '') ? 'failed' : /cancel|interrupt|abort|stop/i.test(turn.status || '') ? 'stopped' : ['ended', 'completed'].includes(turn.status || '') ? 'completed' : undefined;
    if (!status || (row.finalTurnId && turn.turn_id !== row.finalTurnId)) return;
    const current = conversation.turns.find(t => t.turn_id === turn.turn_id) || turn;
    const text = [...(current.items || [])].reverse().find(i => i.type === 'assistant_message' && i.text)?.text;
    const summary = text && text.length > 24000 ? text.slice(0, 24000) + '…（已截断）' : text;
    if (row.status !== status || row.summary !== summary || row.error)
      this.update(row.id, { status, summary, finalTurnId: turn.turn_id, error: undefined });
  }
}
