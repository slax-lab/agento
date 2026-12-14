import type { HubDevice } from './hub';
export type QuotaWindow = { id: string; label: string; remainingPercent: number; resetsAt?: string };
export type QuotaBalance = { label: string; amount: string; currency?: string; unit?: string };
export type QuotaAccount = { key: string; name: string };
export type AgentQuota = { account?: QuotaAccount; windows: QuotaWindow[]; balances: QuotaBalance[]; source: string; note?: string; plan?: string };
export type DeviceQuota = AgentQuota & { id: string; provider: string; deviceName: string; status: 'loading' | 'available' | 'unavailable' | 'error'; updatedAt?: string; error?: string; accountName?: string; deviceIds?: string[]; stale?: boolean };
function identifier(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : '';
}
function profileAccount(profile: any, id: unknown): QuotaAccount | undefined {
  const stableID = identifier(id), email = identifier(profile?.email).toLowerCase();
  if (!stableID && !email) return;
  const name = [profile?.email, profile?.displayName, profile?.display_name, profile?.name, profile?.nickname, profile?.userName, profile?.username].map(identifier).find(Boolean);
  return { key: stableID ? 'id:' + stableID : 'email:' + email, name: name || '账号 ' + stableID };
}
export function kimiQuotaAccount(response: any) {
  const user = response?.kind === 'ok' ? response.userInfo : undefined;
  return profileAccount(user, user?.userId);
}
export function qoderQuotaAccount(response: any) {
  const profile = response?.data ?? response;
  return profileAccount(profile, profile?.id ?? profile?.user_id ?? profile?.userId ?? profile?.uid);
}
export function codexQuotaAccount(response: any): QuotaAccount | undefined {
  const user = response?.account;
  if (user?.type !== 'chatgpt') return;
  const email = identifier(user.email).toLowerCase(), workspace = identifier(user.workspaceId ?? user.accountId);
  if (!email) return;
  // A single login can have separate personal and organization allowances.
  if (workspace) return { key: JSON.stringify([email, workspace]), name: email + ' · ' + (identifier(user.workspaceName) || workspace) };
  if (!['free', 'go', 'plus', 'pro', 'prolite'].includes(String(user.planType).toLowerCase())) return;
  return { key: email, name: email };
}
class QuotaReadFailure extends Error {
  constructor(message: string, readonly account?: QuotaAccount) { super(message); }
}
export async function readAccountQuota(reading: Promise<AgentQuota>, identity: Promise<QuotaAccount | undefined>): Promise<AgentQuota> {
  const [result, account] = await Promise.allSettled([reading, identity]);
  const owner = account.status === 'fulfilled' ? account.value : undefined;
  if (result.status === 'rejected') throw new QuotaReadFailure(result.reason instanceof Error ? result.reason.message : '额度获取失败', owner);
  return { ...result.value, account: owner };
}
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const percent = (used: number) => Math.max(0, Math.min(100, 100 - used));
const epoch = (v: unknown) => finite(v) && v > 0 ? new Date(v * 1000).toISOString() : undefined;
const money = (v: unknown) => typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v) ? v : undefined;
const windowName = (minutes: unknown, fallback: string) => !finite(minutes) || minutes <= 0 ? fallback : minutes % 1440 === 0 ? `${minutes / 1440} 天` : minutes % 60 === 0 ? `${minutes / 60} 小时` : `${minutes} 分钟`;
export function codexQuota(data: any): AgentQuota {
  const windows: QuotaWindow[] = [], balances: QuotaBalance[] = [], primary = data.rateLimits || {};
  const buckets = data.rateLimitsByLimitId && Object.keys(data.rateLimitsByLimitId).length ? Object.entries(data.rateLimitsByLimitId) : [['codex', primary]];
  for (const [key, raw] of buckets) {
    const value = raw as any, prefix = buckets.length > 1 ? (value.limitName || key) + ' · ' : '';
    for (const [id, fallback] of [['primary', '主额度'], ['secondary', '周期额度']]) {
      const w = value[id]; if (finite(w?.usedPercent)) windows.push({ id: key + ':' + id, label: prefix + windowName(w.windowDurationMins, fallback), remainingPercent: percent(w.usedPercent), resetsAt: epoch(w.resetsAt) });
    }
  }
  const credits = primary.credits;
  if (credits?.unlimited) balances.push({ label: '额外额度', amount: '不限量' });
  else if (money(credits?.balance) != null) balances.push({ label: '额外额度', amount: credits.balance, unit: 'credits' });
  const limit = primary.individualLimit;
  if (finite(limit?.remainingPercent)) windows.push({ id: 'monthly-spend', label: '月度支出上限', remainingPercent: Math.max(0, Math.min(100, limit.remainingPercent)), resetsAt: epoch(limit.resetsAt) });
  return { windows, balances, source: '来自 Codex 账号', plan: primary.planType || undefined, note: data.ordinaryUsageAllowed === false ? '当前账号的常规用量已受限；以官方客户端提示为准。' : undefined };
}
export function kimiQuota(data: any): AgentQuota {
  if (data.kind === 'error') throw new Error(data.message || 'Kimi 暂时无法获取额度');
  const quota = data.quota || {}, labels: Record<string, string> = { limit5h: '5 小时', limit7d: '7 天', monthTotal: '月度总额度', monthCode: '月度 Code 额度' }, windows: QuotaWindow[] = [], balances: QuotaBalance[] = [];
  for (const [id, raw] of Object.entries(quota.usages || {})) { const w = raw as any; if (finite(w.usedRatio)) windows.push({ id, label: labels[id] || id, remainingPercent: percent(w.usedRatio * 100), resetsAt: typeof w.resetAt === 'string' && Number.isFinite(Date.parse(w.resetAt)) ? new Date(w.resetAt).toISOString() : undefined }); }
  const extra = quota.extraUsage; if (finite(extra?.balanceCents)) balances.push({ label: '额外用量钱包', amount: (extra.balanceCents / 100).toFixed(2), currency: extra.currency || undefined });
  return { windows, balances, source: '来自 Kimi 账号', note: '同一 Kimi 账号的设备共享额度，不按设备相加。' };
}
export function deepseekQuota(data: any): AgentQuota {
  const balances = (data.balance_infos || []).filter((b: any) => money(b.total_balance) != null).map((b: any) => ({ label: 'API 可用余额', amount: b.total_balance, currency: b.currency }));
  return { windows: [], balances, source: '本机 DSH 配置的 DeepSeek 官方 API 账号', note: data.is_available === false ? '官方 API 报告当前余额不足。' : 'API 余额不是订阅额度，也不是本次对话的 token 用量。' };
}
const creditNumber = (value: unknown) => {
  if (finite(value)) return value;
  if (typeof value === 'string' && value.trim()) { const parsed = Number(value); return Number.isFinite(parsed) ? parsed : undefined; }
};
const creditValue = (...values: unknown[]) => { for (const value of values) { const parsed = creditNumber(value); if (parsed !== undefined) return parsed; } };
const creditAmount = (value: number) => String(Math.max(0, Math.round(value * 100) / 100));
const creditReset = (value: unknown) => { const stamp = creditNumber(value); return stamp && stamp > 0 ? new Date(stamp < 1e12 ? stamp * 1000 : stamp).toISOString() : undefined; };
function creditBucket(raw: any, fallback?: any, cap = false) {
  const source = raw && typeof raw === 'object' ? raw : undefined, summary = source?.quota_summary && typeof source.quota_summary === 'object' ? source.quota_summary : {};
  const fields = ['used_value', cap ? 'cap_value' : 'limit_value', 'remaining_value', 'usage_percentage'];
  if (![summary, source, fallback].some(row => row && fields.some(field => creditNumber(row[field]) !== undefined))) return;
  const used = creditValue(summary.used_value, source?.used_value, fallback?.used_value, 0)!;
  const limit = creditValue(cap ? summary.cap_value : undefined, source?.cap_value, source?.user_cap, source?.user_cap_value, summary.limit_value, source?.limit_value, fallback?.limit_value, 0)!;
  const remaining = creditValue(summary.remaining_value, source?.remaining_value, fallback?.remaining_value, Math.max(0, limit - used))!;
  const calculated = limit > 0 ? used / limit * 100 : used > 0 ? 100 : 0;
  const usedPercent = Math.max(0, Math.min(100, creditValue(summary.usage_percentage, source?.usage_percentage, fallback?.usage_percentage, calculated)!));
  return { used, limit, remaining, remainingPercent: 100 - usedPercent };
}
/** Qoder account Credits, not context occupancy or an estimated balance. */
export function qoderQuota(data: any, userplan?: any): AgentQuota {
  const windows: QuotaWindow[] = [], balances: QuotaBalance[] = [];
  const plan = creditBucket(data?.plan_quota, data), addOn = creditBucket(data?.resource_package_quota);
  const sharedKey = ['shared_resource_package_quota', 'shared_add_on_quota', 'shared_addon_quota', 'share_resource_package_quota', 'organization_resource_package_quota', 'org_resource_package_quota', 'enterprise_resource_package_quota'].find(key => data?.[key] && typeof data[key] === 'object');
  const shared = sharedKey ? creditBucket(data?.[sharedKey], undefined, true) : undefined;
  if (plan) { windows.push({ id: 'plan', label: '套餐 Credits', remainingPercent: plan.remainingPercent, resetsAt: creditReset(data?.next_reset_at) }); balances.push({ label: '套餐剩余', amount: creditAmount(plan.remaining), unit: 'Credits' }); }
  if (addOn) { windows.push({ id: 'add-on', label: '加油包 Credits', remainingPercent: addOn.remainingPercent }); balances.push({ label: '加油包剩余', amount: creditAmount(addOn.remaining), unit: 'Credits' }); }
  if (shared) { windows.push({ id: 'shared', label: '共享 Credits', remainingPercent: shared.remainingPercent }); balances.push({ label: '共享额度剩余', amount: creditAmount(shared.remaining), unit: 'Credits' }); }
  const planName = userplan?.plan?.display_name || userplan?.plan?.name || userplan?.plan_name || userplan?.name;
  return { windows, balances, source: '来自当前 Qoder 在线账号', plan: typeof planName === 'string' && planName ? planName : undefined, note: '套餐与加油包由 Qoder 账号接口返回；同一账号的在线环境共享额度，不按设备相加。' };
}
export class QuotaStore {
  private rows = new Map<string, DeviceQuota>(); private pending = new Map<string, Promise<void>>(); private attempted = new Map<string, number>();
  constructor(private fetch: (device: HubDevice) => Promise<AgentQuota> | undefined, private changed: (rows: DeviceQuota[]) => void) {}
  private online = new Set<string>();
  snapshot(): DeviceQuota[] {
    const groups = new Map<string, DeviceQuota[]>();
    for (const row of this.rows.values()) {
      const provider = row.provider === 'codex-local' ? 'codex' : row.provider;
      // Every Qoder environment reads the exact same /me credit endpoint.
      const key = provider === 'qoder-web' ? 'account:qoder-web' : row.account ? 'account:' + JSON.stringify([provider, row.account.key]) : row.id;
      const members = groups.get(key);
      if (members) members.push(row); else groups.set(key, [row]);
    }
    return [...groups].map(([id, members]) => {
      if (members.length === 1 && id === members[0].id) return members[0];
      const current = (r: DeviceQuota) => r.status === 'available' && (r.provider === 'qoder-web' || this.online.has(r.id));
      const rank = (r: DeviceQuota) => current(r) ? 3 : r.windows.length || r.balances.length ? 2 : r.status === 'error' ? 1 : 0;
      const best = members.reduce((a, b) => rank(b) > rank(a) || (rank(b) === rank(a) && (b.updatedAt || '') > (a.updatedAt || '')) ? b : a);
      const { account, ...quota } = best;
      return { ...quota, id, accountName: account?.name || '当前 Qoder 账号', deviceIds: members.map(r => r.id),
        stale: !current(best) && !!(best.windows.length || best.balances.length) };
    });
  }
  private emit() { this.changed(this.snapshot()); }
  reconcile(devices: HubDevice[]) {
    const supported = devices.filter(d => d.access === 'ready' && ['codex', 'codex-local', 'kimi', 'deepseek', 'qoder-web'].includes(d.provider)), allowed = new Set(supported.map(d => d.id));
    this.online = new Set(supported.filter(d => d.status === 'online').map(d => d.id));
    for (const id of this.rows.keys()) if (!allowed.has(id)) { this.rows.delete(id); this.attempted.delete(id); this.pending.delete(id); }
    for (const d of supported) {
      if (!this.rows.has(d.id)) this.rows.set(d.id, { id: d.id, provider: d.provider, deviceName: d.name, status: 'unavailable', windows: [], balances: [], source: '', note: d.status === 'online' ? '等待获取额度' : '设备离线' });
      // Discovery only maintains the inventory. Fetch quota only on an explicit
      // open/refresh action, never as a side effect of chat or device updates.
    }
    this.emit();
  }
  refresh(d: HubDevice, force = false): Promise<void> {
    if (this.pending.has(d.id)) return this.pending.get(d.id)!;
    if (d.access !== 'ready' || (d.status !== 'online' && d.provider !== 'qoder-web') || !force && Date.now() - (this.attempted.get(d.id) || 0) < 300000) return Promise.resolve();
    const previous = this.rows.get(d.id); if (!previous) return Promise.resolve();
    this.attempted.set(d.id, Date.now()); const row = { ...previous, status: 'loading' as const, error: undefined }; this.rows.set(d.id, row); this.emit();
    const task = (async () => {
      try {
        const value = await this.fetch(d); if (this.rows.get(d.id) !== row) return;
        this.rows.set(d.id, { ...row, ...(value || {}), account: value?.account, plan: value?.plan, windows: value?.windows || [], balances: value?.balances || [], status: value && (value.windows.length || value.balances.length) ? 'available' : 'unavailable', note: value?.note || (value && (value.windows.length || value.balances.length) ? undefined : '当前连接未提供可用的账号额度'), updatedAt: new Date().toISOString() });
      } catch (e) {
        if (this.rows.get(d.id) !== row) return;
        const owner = e instanceof QuotaReadFailure ? e.account : undefined;
        const reset = owner && owner.key !== previous.account?.key;
        this.rows.set(d.id, { ...previous, ...(reset ? { windows: [], balances: [], source: '', updatedAt: undefined, plan: undefined } : {}),
          account: owner ?? previous.account, note: !reset && previous.updatedAt ? previous.note : undefined, status: 'error', error: e instanceof Error ? e.message : '额度获取失败' });
      }
    })().finally(() => {
      if (this.pending.get(d.id) === task) this.pending.delete(d.id);
      this.emit();
    });
    this.pending.set(d.id, task);
    return task;
  }
}
