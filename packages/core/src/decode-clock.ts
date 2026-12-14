// Pair only observed streams with the provider's own per-request output count.
// A reconnect, replay, tool execution or missing token count breaks the sample.
export class DecodeClock {
  private turn?: string;
  private first?: number;
  private last?: number;
  private previous?: number;
  observe(method: string, p: any, now: number) {
    if (method === 'turn/started') {
      this.turn = p.turn?.id;
      this.first = this.last = this.previous = undefined;
      return;
    }
    if (!this.turn || this.turn !== p.turnId) return;
    if (method === 'thread/tokenUsage/updated') {
      const total = p.tokenUsage?.total?.outputTokens,
        tokens = p.tokenUsage?.last?.outputTokens;
      const ms = (this.last ?? 0) - (this.first ?? 0);
      this.first = this.last = undefined;
      if (!Number.isSafeInteger(total) || total === this.previous) return;
      this.previous = total;
      if (ms >= 10 && Number.isSafeInteger(tokens) && tokens > 0 && tokens <= total)
        return { ms, tokens, total };
    } else if (
      method === 'item/started' &&
      ['commandExecution', 'fileChange', 'mcpToolCall', 'dynamicToolCall'].includes(p.item?.type)
    ) {
      this.first = this.last = undefined;
    } else if (
      p.delta &&
      [
        'item/agentMessage/delta',
        'item/plan/delta',
        'item/reasoning/textDelta',
        'item/reasoning/summaryTextDelta',
      ].includes(method)
    ) {
      this.first ??= now;
      this.last = now;
    }
  }
}
