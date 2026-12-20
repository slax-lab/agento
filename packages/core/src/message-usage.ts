import { normalizeTokens } from './usage';

// Only aggregate measured messages. A result packet may repeat the entire
// run's usage, so it must not be added to the per-message counters.
export class MessageUsage {
  private rows = new Map<string, ReturnType<MessageUsage['read']>>();
  private total = {
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
  };
  private read(usage: any) {
    const t = normalizeTokens(usage, 'claude');
    if (t)
      return {
        inputTokens: t.input,
        outputTokens: t.output,
        totalTokens: t.total,
        cachedInputTokens: t.cached,
        cacheWriteInputTokens: Math.max(0, Number(usage.cache_creation_input_tokens) || 0),
      };
  }
  record(id: string, usage: any) {
    const next = this.read(usage);
    if (!id || !next) return;
    const previous = this.rows.get(id);
    for (const k of Object.keys(next) as (keyof typeof next)[])
      this.total[k] += next[k] - (previous?.[k] || 0);
    this.rows.set(id, next);
  }
  snapshot() {
    return this.rows.size ? { total: { ...this.total } } : {};
  }
}
