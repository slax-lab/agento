import type { CodexUsageRow } from './codex-usage';

// Codex Desktop's consumer usage screen uses this route. V1's token/credit
// breakdown is a different billing capability; reauthorizing remote control
// does not turn consumer quota percentages into token counts.
export const codexConsumerUsageURL = 'https://chatgpt.com/backend-api/wham/usage/thread_usage/query_v2';
export function consumerUsageRequest(rows: CodexUsageRow[]) {
  const seen = new Set<string>();
  return { threads: rows.filter(row => row.session && !seen.has(row.session) && seen.add(row.session)).slice(0, 100).map(row => {
    const seconds = row.createdAt;
    const date = typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0 ? new Date(seconds < 1e12 ? seconds * 1000 : seconds) : undefined;
    return { thread_id: row.session, created_at: date && Number.isFinite(date.getTime()) ? date.toISOString() : null, descendant_thread_ids: [] };
  }) };
}
export type ConsumerUsage = { session: string; status: string; source?: string; weeklyPercent?: number; fiveHourPercent?: number; credits?: number; models: string[] };
export function parseConsumerUsage(value: any, requested: string[]): { rows: ConsumerUsage[]; asOf?: string } {
  if (!value || !Array.isArray(value.threads) || value.threads.length > 100) throw new Error('Codex 个人套餐用量格式不兼容');
  const allowed = new Set(requested), seen = new Set<string>();
  const number = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
  const rows = value.threads.map((row: any) => {
    if (!row || !allowed.has(row.thread_id) || seen.has(row.thread_id) || !Array.isArray(row.groups)) throw new Error('Codex 个人套餐用量会话不匹配');
    seen.add(row.thread_id);
    return { session: row.thread_id, status: typeof row.data_status === 'string' ? row.data_status : 'unknown', source: typeof row.usage_source === 'string' ? row.usage_source : undefined,
      weeklyPercent: number(row.weekly_limit_percent), fiveHourPercent: number(row.five_hour_limit_percent),
      credits: typeof row.balance_usage_credits === 'string' && row.balance_usage_credits.trim() ? number(Number(row.balance_usage_credits)) : number(row.balance_usage_credits),
      models: [...new Set<string>(row.groups.flatMap((g: any) => typeof g?.model === 'string' && g.model.length <= 500 ? [g.model] : []))],
    };
  });
  // Intentionally not a TokenRecord: percentages / credits cannot be converted
  // into input, output, cache tokens, or a historical API cost.
  return { rows, asOf: typeof value.data_as_of === 'string' ? value.data_as_of : undefined };
}
