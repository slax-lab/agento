export type ContextUsage = { used: number; total: number; estimated?: boolean };
export function contextUsage(used: unknown, total: unknown, estimated = false): ContextUsage | undefined {
  return typeof used === 'number' && Number.isFinite(used) && used >= 0 && typeof total === 'number' && Number.isFinite(total) && total > 0
    ? { used, total, ...(estimated ? { estimated } : {}) } : undefined;
}
export function codexContext(usage: any) { return contextUsage(usage?.last?.totalTokens, usage?.modelContextWindow); }
export function claudeContext(usage: any, total: unknown) {
  if (typeof usage?.input_tokens !== 'number') return undefined;
  return contextUsage(usage.input_tokens + (usage.cache_read_input_tokens || 0) + (usage.cache_creation_input_tokens || 0) + (usage.output_tokens || 0), total, true);
}
