export interface AppStream {
  codexHome?: string;
  platformOs?: string;
  rpc(method: string, params: any, timeout?: number, issued?: (id: string | number) => void): Promise<any>;
  respond(id: string | number, result: any): void;
  subscribe(fn: (message: any) => void): () => void;
  subscribeClose(fn: (error: Error) => void): () => void;
  close(): void;
  readonly isClosed: boolean;
}
export type ProcessTransport = { write(value: any): Promise<void>; close(): void; onMessage?: (value: any) => void; onClose?: (message: string) => void };
export class StdioRPC implements AppStream {
  codexHome?: string;
  platformOs?: string;
  private next = 0; private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private listeners = new Set<(message: any) => void>(); private closedListeners = new Set<(error: Error) => void>();
  isClosed = false;
  constructor(private transport: ProcessTransport) {
    transport.onMessage = message => {
      const pending = this.pending.get(message.id);
      if (pending && !message.method) {
        this.pending.delete(message.id);
        clearTimeout(pending.timer);
        if (message.error) {
          const { code, data } = message.error;
          const busy = typeof data?.details === 'string' && data.details.includes('session is in use by another Kimi Code');
          pending.reject(Object.assign(new Error(message.error.message || 'Agent 请求失败'), { code, ...(busy && { sessionInUse: true }), ...(data?.details === 'storage_unavailable' && { storageUnavailable: true }), ...(data?.details === 'response_too_large' && { tooLarge: true }) }));
        } else pending.resolve(message.result);
      } else for (const listener of this.listeners) listener(message);
    };
    transport.onClose = message => this.finish(new Error(message));
  }
  rpc(method: string, params: any, timeout = 30000, issued?: (id: string | number) => void): Promise<any> {
    if (this.isClosed) return Promise.reject(new Error('本机 Agent 连接已关闭'));
    const id = ++this.next;
    issued?.(id);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`${method} 超时，请检查本机 Agent`)); }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      void this.transport.write({ jsonrpc: '2.0', id, method, params }).catch(error => { clearTimeout(timer); this.pending.delete(id); reject(error); });
    });
  }
  notify(method: string, params: any = {}) { void this.transport.write({ jsonrpc: '2.0', method, params }).catch(e => this.finish(e)); }
  respond(id: string | number, result: any) { void this.transport.write({ jsonrpc: '2.0', id, result }).catch(e => this.finish(e)); }
  reject(id: string | number, message: string) { void this.transport.write({ jsonrpc: '2.0', id, error: { code: -32601, message } }).catch(e => this.finish(e)); }
  subscribe(fn: (message: any) => void) { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  subscribeClose(fn: (error: Error) => void) { this.closedListeners.add(fn); return () => { this.closedListeners.delete(fn); }; }
  close() { if (this.isClosed) return; this.transport.close(); this.finish(new Error('本机 Agent 连接已关闭')); }
  private finish(error: Error) { if (this.isClosed) return; this.isClosed = true; for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(error); }; this.pending.clear(); for (const listener of this.closedListeners) listener(error); this.listeners.clear(); this.closedListeners.clear(); }
}
export const tooLarge = (error: unknown) => !!(error as { tooLarge?: boolean } | undefined)?.tooLarge;
// Retry a paged read with fewer entries when one reply exceeds the pipe's line limit.
export async function shrinking<T>(read: (limit: number) => Promise<T>, limit: number): Promise<T> {
  for (;;) {
    try { return await read(limit); }
    catch (error) { if (!tooLarge(error) || limit <= 1) throw error; limit = Math.max(1, Math.floor(limit / 2)); }
  }
}
