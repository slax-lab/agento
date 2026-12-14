// Classifies failures so unrecoverable errors stop automatic retries and
// retryable ones are spaced with jitter. Write requests are never replayed here.
export type FailureKind = 'retry' | 'rate' | 'fatal';
export class RateLimitError extends Error { constructor(message: string, public retryAfterMs: number) { super(message); } }
export class FatalRequestError extends Error { readonly fatal = true; }

const fatalPatterns = [
  /尚未(完成)?配对|配对已失效|单独接入|完成.*设备验证/,
  /重新登录|登录已过期|请先登录|重新授权|登录状态已改变|登录已退出/,
  /拒绝连接|设备身份不匹配|账号不匹配|认证响应异常/,
  /\b(401|403)\b|forbidden|unauthori[sz]ed|revoked/i,
];
export function classifyFailure(error: unknown): { kind: FailureKind; delay?: number } {
  if (error instanceof RateLimitError) return { kind: 'rate', delay: error.retryAfterMs };
  const value = error as { fatal?: boolean; status?: number; message?: string } | undefined;
  if (value?.fatal || value?.status === 401 || value?.status === 403) return { kind: 'fatal' };
  if (value?.status === 429) return { kind: 'rate', delay: 60000 };
  const message = error instanceof Error ? error.message : String(error ?? '');
  return fatalPatterns.some(pattern => pattern.test(message)) ? { kind: 'fatal' } : { kind: 'retry' };
}
// Retry-After is either delta seconds or an HTTP date. Bounded to 1 s – 15 min.
export function retryAfterMs(value: string | undefined | null, now = Date.now()) {
  const text = (value || '').trim();
  const ms = /^\d+$/.test(text) ? Number(text) * 1000 : text ? Date.parse(text) - now : NaN;
  return Number.isFinite(ms) ? Math.min(900000, Math.max(1000, ms)) : 60000;
}
// Half-jitter exponential backoff: attempt 0 → 0.5–1 s, capped by `cap`.
export function backoffMs(attempt: number, cap = 120000, random = Math.random) {
  const ceiling = Math.min(cap, 1000 * 2 ** Math.min(Math.max(0, attempt), 12));
  return ceiling / 2 + random() * ceiling / 2;
}

type Gate = { attempts: number; until: number; fatal?: string; parked: Set<() => void> };
// One gate per remote host. Every watcher of that host shares its backoff, so a
// dropped host produces one reconnect cadence instead of one per conversation.
// A fatal failure parks all watchers until an explicit user action resets it.
export class HostGates {
  private gates = new Map<string, Gate>();
  constructor(private now = () => Date.now(), private random = Math.random) {}
  private gate(key: string) { let g = this.gates.get(key); if (!g) { g = { attempts: 0, until: 0, parked: new Set() }; this.gates.set(key, g); } return g; }
  check(key: string): { fatal?: string; wait: number } {
    const g = this.gates.get(key); if (!g) return { wait: 0 };
    return g.fatal ? { fatal: g.fatal, wait: Infinity } : { wait: Math.max(0, g.until - this.now()) };
  }
  failure(key: string, error: unknown): { fatal?: string; wait: number } {
    const g = this.gate(key), result = classifyFailure(error), now = this.now();
    if (result.kind === 'fatal') { g.fatal = error instanceof Error && error.message ? error.message : '连接已失效，请重新授权'; return { fatal: g.fatal, wait: Infinity }; }
    // Watchers failing together inside one window count as a single failure.
    if (g.until > now) return { wait: g.until - now };
    const delay = Math.max(result.delay || 0, backoffMs(g.attempts++, 120000, this.random));
    g.until = now + delay; return { wait: delay };
  }
  success(key: string) { const g = this.gates.get(key); if (g) { g.attempts = 0; g.until = 0; g.fatal = undefined; } }
  park(key: string, wake: () => void) { const g = this.gate(key); g.parked.add(wake); return () => { g.parked.delete(wake); }; }
  reset(key?: string) {
    for (const [id, g] of this.gates) if (key == null || id === key) { g.attempts = 0; g.until = 0; g.fatal = undefined; const parked = [...g.parked]; g.parked.clear(); for (const wake of parked) wake(); }
  }
  // App activation shortens pending retryable waits, at most once per 15 s each.
  nudge() { const now = this.now(); for (const g of this.gates.values()) if (!g.fatal && g.until - now > 2000 && g.until - backoffMs(Math.max(0, g.attempts - 1), 120000, () => 1) < now - 15000) g.until = now + 500 + this.random() * 1500; }
}

// Counts outgoing requests per host and minute; used to detect request storms.
export class RequestMeter {
  private windows = new Map<string, { minute: number; count: number }>();
  constructor(private limit = 120, private warn: (host: string, count: number) => void = () => {}, private now = () => Date.now()) {}
  record(url: string) {
    let host = url; try { host = new URL(url).hostname || url; } catch { /* keep raw */ }
    const minute = Math.floor(this.now() / 60000), row = this.windows.get(host);
    const next = row && row.minute === minute ? { minute, count: row.count + 1 } : { minute, count: 1 };
    this.windows.set(host, next); if (next.count === this.limit) this.warn(host, next.count);
  }
  snapshot() { const minute = Math.floor(this.now() / 60000); return Object.fromEntries([...this.windows].filter(([, v]) => v.minute === minute).map(([k, v]) => [k, v.count])); }
}
