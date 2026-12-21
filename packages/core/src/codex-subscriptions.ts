import type { AppStream } from './stdio';

export const codexWriterConflict = '另一个 Codex 窗口正在使用此对话。请在那边关闭对话后重试，消息尚未发送。';

type Subscription = {
  stream: AppStream;
  active: boolean | undefined;
  sending: boolean;
  attached: boolean;
  timer?: ReturnType<typeof setTimeout>;
  releasing?: Promise<void>;
};

// thread/resume acquires a process-wide writer. Keep its lifetime independent
// from both the pooled transcript and the device's shared RPC connection.
export class CodexSubscriptions {
  private entries = new Map<string, Subscription>();
  constructor(private released: (id: string) => void) {}

  has(id: string) { return this.entries.has(id); }
  private forget(id: string, entry: Subscription) {
    if (this.entries.get(id) !== entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(id);
    this.released(id);
  }
  reset() {
    for (const [id, entry] of this.entries) this.forget(id, entry);
  }
  disconnected(stream: AppStream) {
    for (const [id, entry] of this.entries) if (entry.stream === stream) this.forget(id, entry);
  }
  private release(id: string, entry: Subscription) {
    if (entry.releasing) return entry.releasing;
    if (entry.active || entry.sending || this.entries.get(id) !== entry) return;
    clearTimeout(entry.timer);
    if (entry.stream.isClosed) return this.forget(id, entry);
    entry.releasing = entry.stream.rpc('thread/unsubscribe', { threadId: id }, 5000).then(
      () => this.forget(id, entry),
      (error) => {
        // A failed RPC must not permanently strand the writer. A new send
        // will reattach explicitly if the unsubscribe outcome was unknown.
        if (entry.stream.isClosed || error?.code === -32601) return this.forget(id, entry);
        entry.releasing = undefined;
        entry.attached = false;
        this.idle(id, entry, 5000);
      },
    );
    return entry.releasing;
  }
  // On plugin shutdown, flush queued releases before the remote socket closes.
  // Never interrupt a running turn or acquire a subscription just to release it.
  async releaseIdle() {
    await Promise.all([...this.entries].map(([id, entry]) => this.release(id, entry)));
  }
  private idle(id: string, entry: Subscription, delay = 500) {
    clearTimeout(entry.timer);
    if (entry.active || entry.sending || entry.releasing || this.entries.get(id) !== entry) return;
    entry.timer = setTimeout(() => { void this.release(id, entry); }, delay);
  }
  // Start and fork implicitly subscribe. A new blank needs its first turn
  // before it has any persisted history. A fork already has history.
  created(stream: AppStream, id: string, blank: boolean) {
    clearTimeout(this.entries.get(id)?.timer);
    const entry: Subscription = { stream, attached: true, active: false, sending: false };
    this.entries.set(id, entry);
    this.idle(id, entry, blank ? 30000 : 0);
  }
  event(stream: AppStream, method: string, id: string, status?: string) {
    const entry = this.entries.get(id);
    if (entry?.stream !== stream) return;
    if (method === 'turn/started') {
      clearTimeout(entry.timer);
      entry.active = true;
    } else if (method === 'turn/completed' ||
        (method === 'thread/status/changed' && entry.active && (status === 'idle' || status === 'systemError'))) {
      entry.active = false;
      this.idle(id, entry);
    } else if (method === 'thread/closed' || method === 'thread/archived' || method === 'thread/deleted') {
      this.forget(id, entry);
    }
  }
  async send<T>(stream: AppStream, id: string, attach: () => Promise<void>, write: () => Promise<T>, mode: 'turn' | 'revert' = 'turn'): Promise<T> {
    let entry = this.entries.get(id);
    if (entry?.releasing) {
      await entry.releasing;
      entry = this.entries.get(id);
    }
    if (entry && entry.stream !== stream) {
      this.forget(id, entry);
      entry = undefined;
    }
    if (!entry) {
      entry = { stream, attached: false, active: false, sending: false };
      this.entries.set(id, entry);
    }
    if (entry.sending || entry.active) throw Error('当前一轮仍在运行，请稍后再发送');
    entry.sending = true;
    clearTimeout(entry.timer);
    let timedOut = false;
    try {
      if (!entry.attached) {
        try {
          await attach();
          entry.attached = true;
        } catch (error) {
          // The server may already have subscribed us if only the reply was lost.
          if (error instanceof Error && /超时|timed? ?out/i.test(error.message)) {
            timedOut = true;
          }
          throw error;
        }
      }
      if (this.entries.get(id) !== entry || stream.isClosed) throw Error('Codex 连接已断开');
      // The completion notification may arrive before the turn/start reply.
      if (mode === 'revert') return await write();
      entry.active = undefined;
      const result = await write();
      entry.active ??= true;
      return result;
    } finally {
      entry.sending = false;
      // A history edit has no turn/completed event. Drop its writer immediately.
      if (mode === 'revert' && (entry.attached || timedOut)) await this.release(id, entry);
      else if (entry.attached || timedOut) this.idle(id, entry);
      else this.forget(id, entry);
    }
  }
}

// A passive view follows the device index. While a paired viewer is present
// also check for missed events. Never overlap reads or apply a stale page
// after the user starts writing, closes the view or reconnects.
export class CodexHistoryReader {
  private timer?: ReturnType<typeof setTimeout>;
  private reading = false;
  private again = 0;
  private stopped = false;
  constructor(
    private updated: number,
    private paused: () => boolean,
    private read: () => Promise<any>,
    private apply: (page: any) => boolean,
    private passive: () => boolean = () => false,
  ) {}
  // A different app-server can start writing without an item event on our
  // socket. Recheck only visible readers, never acquire a writer on idle.
  private waitingIdle = false;
  idle() {
    if(!this.passive()||this.stopped||this.timer||this.reading||this.paused())return;
    this.waitingIdle=true;
    this.timer=setTimeout(()=>void this.update(),8000);
    this.timer.unref?.();
  }
  close() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
  refresh(stamp: number, running: boolean) {
    if (this.stopped || this.paused()) return;
    const changed = stamp > this.updated;
    if (!changed && !running) return;
    if (this.reading) { if(changed)this.again=Math.max(this.again,stamp); return; }
    if (this.timer && !changed && !this.waitingIdle) return;
    this.waitingIdle = false;
    this.updated = Math.max(this.updated, stamp);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), changed ? 100 : 3000);
  }
  private async update() {
    this.timer = undefined;
    const idle = this.waitingIdle;
    this.waitingIdle = false;
    if (this.stopped || this.paused() || (idle && !this.passive())) return;
    this.reading = true;
    let running = false;
    try {
      const page = await this.read();
      if (!this.stopped && !this.paused()) running = this.apply(page);
    } catch {
      // Let the next index change retry, including a missed completion.
      this.updated = 0;
    } finally {
      this.reading = false;
    }
    const next=this.again;
    this.again=0;
    if (next || running) this.refresh(next, running);
    else this.idle();
  }
}
