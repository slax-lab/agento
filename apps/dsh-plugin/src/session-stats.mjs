import { agentProfile } from '@agento/core/agent-profiles';
import { normalizeTokens } from '@agento/core/usage';

const amount = (n) => (Number.isFinite(n) && n > 0 ? n : 0);
const empty = () => ({
  turns: 0,
  steps: 0,
  llmMs: 0,
  toolMs: 0,
  ttftMs: 0,
  ttftSteps: 0,
  decodeMs: 0,
  decodeTokens: 0,
});
const blank = () => ({ uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 });
function tokens(value, format) {
  const usage = normalizeTokens(value, format);
  if (!usage) return;
  const write = Math.min(
    usage.input - usage.cached,
    amount(value.input_cache_creation ?? value.cacheWriteInputTokens),
  );
  return {
    uncachedInputTokens: usage.input - usage.cached - write,
    cacheReadTokens: usage.cached,
    cacheWriteTokens: write,
    outputTokens: usage.output,
  };
}
function add(total, value) {
  if (value) for (const key of Object.keys(total)) total[key] += amount(value[key]);
}
function foldTurn(turn, kimi) {
  const stats = empty(),
    usage = blank();
  const debug = new Map(),
    first = new Map();
  for (const item of turn.items || []) {
    if (item.type === 'tool_call')
      stats.toolMs +=
        amount(item.duration_ms) || amount(Date.parse(item.ended_at) - Date.parse(item.started_at));
    if (item.debug && item.step_index != null) debug.set(item.step_index, item.debug);
    if (
      item.step_index != null &&
      ['assistant_message', 'reasoning'].includes(item.type) &&
      item.text &&
      !first.has(item.step_index)
    )
      first.set(item.step_index, Date.parse(item.created_at));
  }
  if (kimi) {
    // A KAP step may put the same billing data on its turn, step and
    // multiple message parts. Charge a closed step at most once.
    for (const step of turn.steps || []) {
      if (!step || (!step.ended_at && !step.outcome)) continue;
      stats.steps++;
      const detail = debug.get(step.index);
      const bill = step.usage || detail?.usage;
      if (!turn.usage) add(usage, tokens(bill, 'kimi'));
      const timing = detail?.timing || step.timing;
      const wall = amount(Date.parse(step.ended_at) - Date.parse(step.started_at));
      const observed = amount(first.get(step.index) - Date.parse(step.started_at));
      const ttft =
        amount(timing?.first_token_ms) || (observed < wall && wall - observed >= 100 ? observed : 0);
      const decode =
        amount(timing?.server_decode_ms) || amount(timing?.stream_ms) || (ttft && amount(wall - ttft));
      stats.llmMs += wall;
      if (ttft) {
        stats.ttftSteps++;
        stats.ttftMs += ttft;
      }
      if (decode && amount(bill?.output)) {
        stats.decodeMs += decode;
        stats.decodeTokens += bill.output;
      }
    }
    if (turn.usage) add(usage, tokens(turn.usage, 'kimi'));
  } else {
    const samples = Object.values(turn.decodeSamples || {});
    stats.steps = samples.length;
    for (const sample of samples) {
      stats.decodeMs += sample.ms;
      stats.decodeTokens += sample.tokens;
    }
  }
  if (stats.steps) stats.turns = 1;
  return { stats, usage };
}

// DSH's own StatsPills and ContextMeter read three independent projection
// keys. The Codex total is already cumulative, never sum it across turns.
export class SessionStats {
  cache = new WeakMap();
  records = [];
  empty() {
    return { sessionStats: empty(), tokenUsage: blank(), contextPressure: {} };
  }
  read(history) {
    const c = history.conversation,
      kimi = agentProfile(history.row).protocol === 'kimi';
    const stats = empty(),
      usage = blank();
    const turns = history.turns();
    // Keep only samples preceding the visible window. A rewind or re-page
    // must not put hidden newer turns or overlapping records back into totals.
    if (kimi && c.hasMore && this.records?.length) {
      const start = Date.parse(turns[0]?.started_at) / 1000;
      const loaded = new Set(turns.map((t) => t.turn_id));
      for (const r of this.records)
        if (r.timestamp < start && !loaded.has(r.turn))
          add(
            usage,
            tokens(
              {
                inputTokens: r.input,
                outputTokens: r.output,
                cachedInputTokens: r.cached,
                cacheWriteInputTokens: r.write,
              },
              'codex',
            ),
          );
    }
    for (const turn of turns) {
      let value = this.cache.get(turn);
      if (!value) {
        value = foldTurn(turn, kimi);
        this.cache.set(turn, value);
      }
      add(stats, value.stats);
      if (kimi) add(usage, value.usage);
    }
    if (!kimi) add(usage, tokens(c.usage?.total || this.historical, 'codex'));
    const context = c.context;
    const pressure =
      context && context.total > 0
        ? {
            contextWindow: context.total,
            projectedTokens: context.used,
            ...(!context.estimated && { pressureTokens: kimi ? context.used : c.usage?.last?.inputTokens ?? context.used }),
          }
        : {};
    return { sessionStats: stats, tokenUsage: usage, contextPressure: pressure };
  }
}
