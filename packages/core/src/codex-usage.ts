// Executed through the paired App Server's command/exec, inside its read-only
// sandbox. Only the existing accounting table is queried; no sessions/logs.
export const codexUsageQuery = `import os, sqlite3, json, re
from pathlib import Path
root = Path(os.environ.get('CODEX_HOME', str(Path.home()/'.codex')))
files = [p for p in root.iterdir() if re.fullmatch(r'state_\\d+\\.sqlite', p.name)]
if not files: raise RuntimeError('Codex usage index unavailable')
file = max(files, key=lambda p: int(p.stem.split('_')[1]))
db = sqlite3.connect(file.as_uri()+'?mode=ro', uri=True, timeout=0.5)
db.execute('PRAGMA query_only=ON')
columns = {r[1] for r in db.execute('PRAGMA table_info(threads)')}
model = 'model' if 'model' in columns else 'NULL'
updated = 'updated_at' if 'updated_at' in columns else '0'
created = 'created_at' if 'created_at' in columns else '0'
order = 'updated_at DESC' if 'updated_at' in columns else 'tokens_used DESC'
rows = db.execute('SELECT id, tokens_used, '+model+', '+updated+', '+created+' FROM threads WHERE tokens_used > 0 ORDER BY '+order+' LIMIT 20001').fetchall()
db.close()
if len(rows)>20000: raise RuntimeError('Codex usage index exceeds response limit')
print(json.dumps({'rows':[{'session':s,'total':t, **({'model':m.strip()} if isinstance(m,str) and m.strip() else {}), **({'updatedAt':u} if u else {}), **({'createdAt':c} if c else {})} for s,t,m,u,c in rows]}, separators=(',',':')))
`;

export type CodexUsageRow = { session: string; total: number; model?: string; updatedAt?: number; createdAt?: number; input?: number; output?: number; cached?: number };
export function parseCodexUsage(result: { exitCode: number; stdout: string }) {
  if (result.exitCode !== 0) throw new Error('远程 Codex 用量索引不可读（只读查询未成功）');
  let value: any;
  try { value = JSON.parse(result.stdout); } catch { throw new Error('远程用量摘要返回不完整'); }
  if (!Array.isArray(value?.rows) || value.rows.length > 20000 || value.rows.some((r: any) => typeof r.session !== 'string' || !r.session || typeof r.total !== 'number' || !Number.isSafeInteger(r.total) || r.total <= 0 || r.model != null && (typeof r.model !== 'string' || r.model.length > 500))) throw new Error('远程用量摘要格式不兼容');
  return value.rows as CodexUsageRow[];
}

// account/usage/read is an accounting endpoint: no resume, turns or log reads.
// Its buckets are cumulative; input includes cached input. Older versions and
// billing routes may return no counts, so leave the known index total intact.
export function codexUsageSplit(value: any, session: string) {
  const usage = value?.threadUsage;
  if (usage?.threadId !== session || !Array.isArray(usage.groups)) return;
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  let input = 0, output = 0, cached = 0, total = 0;
  for (const group of usage.groups) {
    if (!group || typeof group !== 'object') continue;
    const c = group.cachedInputTokens;
    const i = group.inputTokens ?? (valid(group.netNewInputTokens) && valid(group.cachedInputTokens) ? group.netNewInputTokens + c : undefined);
    const o = group.outputTokens, t = group.totalTokens ?? (valid(i) && valid(o) ? i + o : undefined);
    if (![i, o, c, t].every(valid) || c > i || i + o > t) continue;
    input += i; output += o; cached += c; total += t;
  }
  if (!total || input + output === 0 || ![input, output, cached, total].every(valid)) return;
  return { input, output, cached, total };
}

export type CodexUsageIssue = 'unsupported' | 'auth' | 'timeout' | 'transport' | 'no-data' | 'no-counts' | 'invalid';
export function codexUsageError(error: unknown): CodexUsageIssue {
  const e = error as { code?: number; message?: string };
  const message = e?.message || String(error);
  if (e?.code === -32601 || /unknown (method|variant)|method not found|unrecognized.*account\/usage\/read/i.test(message)) return 'unsupported';
  if (/401|403|unauth|forbidden|not logged|requires.*auth|authentication required|not supported.*api.?key/i.test(message)) return 'auth';
  if (/timed? ?out|timeout|超时/i.test(message)) return 'timeout';
  return 'transport';
}
export type CodexUsageResult = { requested: number; matched: number; failed: number; unavailable: boolean; issues: Partial<Record<CodexUsageIssue, number>>; consumer?: { available: number; sampled: number; asOf?: string } };
export function codexUsageDescription(result: CodexUsageResult) {
  if (result.consumer && !result.matched) return result.consumer.available ? '个人套餐接口可读 · 返回额度占比，未提供 Token 拆分' : '个人套餐接口可读 · 抽样会话暂无计费摘要，未提供 Token 拆分';
  const labels: Record<CodexUsageIssue, string> = {
    unsupported: '此设备协议版本不支持计费明细', auth: '计费明细未获授权', timeout: '计费服务响应超时',
    transport: '计费连接暂不可用', 'no-data': '计费服务暂未返回明细', 'no-counts': '计费摘要未提供 Token 拆分', invalid: '计费摘要格式不兼容',
  };
  const reasons = (Object.keys(result.issues) as CodexUsageIssue[]).map(issue => labels[issue]);
  return [`${result.matched} 个会话已补全拆分`, ...reasons].join(' · ');
}

export class CodexUsageDetails {
  private cache = new Map<string, { total: number; until: number; split?: ReturnType<typeof codexUsageSplit>; issue?: CodexUsageIssue }>();
  private blocked = new Map<string, { until: number; issue: CodexUsageIssue }>();
  private generation = 0;
  clear() { this.generation++; this.cache.clear(); this.blocked.clear(); }
  async read(device: string, rows: CodexUsageRow[], rpc: (method: string, params: any, timeout: number) => Promise<any>, update: (rows: CodexUsageRow[]) => void): Promise<CodexUsageResult> {
    let requested = 0, matched = 0, failed = 0; const generation = this.generation;
    const issues: CodexUsageResult['issues'] = {};
    const note = (issue: CodexUsageIssue) => { issues[issue] = (issues[issue] || 0) + 1; };
    const pending: CodexUsageRow[] = [], cached: CodexUsageRow[] = [], deadline = Date.now() + 20000;
    for (const row of rows) {
      const saved = this.cache.get(device + '/' + row.session);
      if (saved && saved.total === row.total && saved.until > Date.now()) {
        if (saved.split) { cached.push({ ...row, ...saved.split, total: Math.max(row.total, saved.split.total) }); matched++; }
        else if (saved.issue) note(saved.issue);
      } else pending.push(row);
    }
    if (cached.length) update(cached);
    const blocked = this.blocked.get(device);
    if (blocked && blocked.until > Date.now()) { note(blocked.issue); return { requested, matched, failed, unavailable: true, issues }; }
    // Probe the largest missing counters first; bound latency and concurrency.
    pending.sort((a, b) => b.total - a.total);
    let cursor = 0, stopped = false;
    const worker = async () => {
      while (!stopped && generation === this.generation && Date.now() < deadline && cursor < pending.length) {
        const row = pending[cursor++]; requested++;
        try {
          // The official server allows 60 s upstream. Four seconds incorrectly
          // classified slow billing responses as lack of protocol support.
          const value = await rpc('account/usage/read', { threadId: row.session }, 15000);
          if (generation !== this.generation) return;
          const split = codexUsageSplit(value, row.session);
          // App Server intentionally maps upstream 403/404 to threadUsage:null.
          // Null alone cannot establish whether this account lacks permission.
          const issue = split ? undefined : value?.threadUsage === null ? 'no-data' : value?.threadUsage?.threadId === row.session && Array.isArray(value.threadUsage.groups) ? 'no-counts' : 'invalid';
          if (issue) note(issue);
          this.cache.set(device + '/' + row.session, { total: row.total, until: Date.now() + (split ? 300000 : 60000), split, issue });
          if (split) { matched++; update([{ ...row, ...split, total: Math.max(row.total, split.total) }]); }
          // A gated billing route can return null for every ID. Bound the
          // capability probe instead of repeating it for hundreds of sessions.
          if (issue === 'no-data' && !matched && (issues['no-data'] || 0) >= 2) { stopped = true; this.blocked.set(device, { until: Date.now() + 60000, issue }); }
        } catch (error) {
          if (generation !== this.generation) return;
          const issue = codexUsageError(error); note(issue);
          failed++; stopped = true; this.blocked.set(device, { until: Date.now() + (issue === 'unsupported' ? 300000 : 60000), issue });
        }
      }
    };
    await Promise.all([worker(), worker()]);
    return { requested, matched, failed, unavailable: stopped, issues };
  }
}
