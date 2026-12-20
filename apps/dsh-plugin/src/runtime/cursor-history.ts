import type { Frame, Item, Turn } from '@agento/core/kimi';
import { list, transcript } from './cloud-history';
import { cursorUsage } from './cursor-cloud';

const active = new Set(['CREATING', 'RUNNING', 'WAITING_FOR_BACKGROUND_WORK', 'QUEUED', 'PENDING']);
export const cursorRunning = (state: string) => active.has(state);
const outcomes: Record<string, string> = {
  ERROR: 'failed',
  EXPIRED: 'failed',
  CANCELLED: 'interrupted',
  FINISHED: 'completed',
};
type Http = (path: string) => Promise<any>;
type Open = (path: string, signal: AbortSignal, eventId?: string) => Promise<Response>;

export async function readRunEvents(
  response: Response,
  accept: (type: string, data: any, id?: string) => void,
) {
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('content-type')?.includes('text/event-stream')
  ) {
    await response.body?.cancel();
    throw Error('Cursor 未提供运行事件流');
  }
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of response.body as any) {
    buffer += decoder.decode(chunk, { stream: true });
    if (buffer.length > 4 * 1024 * 1024) throw Error('Cursor 单次事件超出显示上限');
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop()!;
    for (const block of blocks) {
      const lines = block.split(/\r?\n/);
      const value = (name: string) =>
        lines
          .find((line) => line.startsWith(name + ':'))
          ?.slice(name.length + 1)
          .trim();
      const name = value('event');
      if (!name || ['heartbeat', 'interaction_update', 'thinking'].includes(name)) continue;
      if (name === 'done') return;
      const raw = lines
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5))
        .join('\n');
      if (raw) accept(name, JSON.parse(raw), value('id'));
    }
  }
}

// One subscription per watched conversation. Stream updates render against the
// most recent HTTP snapshot without issuing more history requests per token.
export class CursorHistory {
  private run?: string;
  private stream?: AbortController;
  private closed = false;
  private eventId?: string;
  private items = new Map<string, Item>();
  private refreshedAt = 0;
  private disabled = false;
  private status = '';
  private tail?: string;
  private usageKey?: string;
  private seen = new Set<string>();
  private seq = 0;
  private buffer?: ReturnType<typeof setTimeout>;
  private final?: string;
  private base: Turn[] = [];
  constructor(
    private path: string,
    private http: Http,
    private open: Open,
    private refresh: () => void,
    private emit: (frame: Frame) => void,
  ) {}

  close() {
    this.closed = true;
    clearTimeout(this.buffer);
    this.stream?.abort();
  }

  private render() {
    const rows = this.base.slice();
    const tail = rows.at(-1);
    if (!tail) return rows;
    const busy = active.has(this.status);
    const turn = {
      ...tail,
      status: busy ? 'running' : 'ended',
      outcome: outcomes[this.status],
      items: tail.items.slice(),
    };
    const fresh = [...this.items.values()].filter(
      (item) =>
        !turn.items.some(
          (i) =>
            i.item_id === item.item_id ||
            (item.type === 'assistant_message' && i.type === item.type && i.text === item.text),
        ),
    );
    const isResult = (i: Item) => i.type === 'assistant_message' && i.text === this.final;
    const reply = this.final ? turn.items.findLastIndex(isResult) : -1;
    if (reply >= 0) turn.items.splice(reply, 0, ...fresh);
    else turn.items.push(...fresh);
    if (this.final) {
      const result = turn.items.findLastIndex(isResult);
      if (result < 0)
        turn.items.push({
          type: 'assistant_message',
          item_id: this.run + ':result',
          text: this.final,
          phase: 'final_answer',
        });
      else turn.items[result] = { ...turn.items[result], phase: 'final_answer' };
    }
    rows[rows.length - 1] = turn;
    return rows;
  }

  private accept(type: string, event: any, id?: string) {
    if (event?.runId && event.runId !== this.run) return;
    if (id) {
      this.eventId = id;
      if (this.seen.has(id)) return;
      this.seen.add(id);
    }
    if (type === 'tool_call' && event.callId && event.name) {
      const key = String(event.callId);
      const completed = event.status === 'completed';
      this.items.set(key, {
        ...this.items.get(key),
        item_id: key,
        type: 'tool_call',
        name: event.name,
        ...(event.args !== undefined && { input: event.args, input_text: JSON.stringify(event.args) }),
        status: completed ? 'ended' : 'running',
        ...(completed && {
          output: JSON.stringify(event.result ?? ''),
          outcome: event.result?.error ? 'failed' : 'completed',
        }),
      });
    } else if (type === 'assistant' && event.text) {
      const key = this.run + ':message:' + (id || ++this.seq);
      this.items.set(key, { item_id: key, type: 'assistant_message', phase: 'commentary', text: event.text });
    } else if (type === 'result' || type === 'status') {
      // Only the matching run can finish the selected turn. Older HTTP responses
      // may still say RUNNING after a terminal result.
      if (event.status && !outcomes[this.status]) this.status = event.status;
      if (type === 'result') this.final = event.text;
      if (outcomes[this.status]) this.refresh();
    } else return;
    if (!this.buffer)
      this.buffer = setTimeout(() => {
        this.buffer = undefined;
        if (!this.closed) this.emit({ type: 'turns', turns: this.render(), has_more: false });
      }, 65);
  }

  private subscribe() {
    if (!this.run || this.stream || this.disabled || this.closed || Date.now() < this.refreshedAt) return;
    const stream = (this.stream = new AbortController());
    const path = this.path + '/runs/' + encodeURIComponent(this.run) + '/stream';
    void this.open(path, stream.signal, this.eventId)
      .then(async (response) => {
        if (stream.signal.aborted) return response.body?.cancel();
        if ([403, 404, 410].includes(response.status)) this.disabled = true;
        await readRunEvents(response, (type, event, id) => {
          if (!stream.signal.aborted) this.accept(type, event, id);
        });
      })
      .catch(() => {
        /* HTTP polling remains active for gateways without streaming. */
      })
      .finally(() => {
        if (this.stream !== stream || stream.signal.aborted) return;
        this.stream = undefined;
        this.refreshedAt = Date.now() + 4000;
        this.refresh();
      });
  }

  async read() {
    const [history, runs] = await Promise.all([
      this.http(this.path.replace('/v1/', '/v0/') + '/conversation').catch((e) => {
        if (/HTTP (404|410)/.test(e.message)) return null;
        throw e;
      }),
      this.http(this.path + '/runs?limit=20'),
    ]);
    if (this.closed) return [];
    const latest = list(runs.items)[0];
    const messages = history?.messages || [];
    if (!latest) return transcript(messages, false);
    if (latest.id && latest.id !== this.run) {
      this.stream?.abort();
      clearTimeout(this.buffer);
      this.buffer = undefined;
      this.stream = undefined;
      this.run = latest.id;
      this.tail = this.base.at(-1)?.turn_id;
      this.status = '';
      this.items.clear();
      this.seen.clear();
      this.eventId = undefined;
      this.seq = 0;
      this.disabled = false;
      this.refreshedAt = 0;
      this.final = undefined;
    }
    if (!outcomes[this.status]) this.status = latest.status;
    const busy = active.has(this.status);
    let turns = transcript(messages, false);
    // /runs can advance before /conversation. Keep the previous turn intact
    // while the pending run has no corresponding user message in history.
    if (turns.length && this.tail && turns.at(-1)?.turn_id === this.tail) {
      turns.push({
        turn_id: latest.id,
        ordinal: turns.length,
        started_at: latest.createdAt,
        status: busy ? 'running' : 'ended',
        items: [],
      });
    } else if (turns.length) this.tail = undefined;
    if (!turns.length && latest.id) {
      // V1 may have no v0 transcript. Preserve each available result by native
      // run id; do not invent user prompts or treat statuses as assistant text.
      turns = list(runs.items)
        .slice()
        .reverse()
        .map((r, i) => ({
          turn_id: r.id,
          ordinal: i,
          started_at: r.createdAt,
          status: active.has(r.status) ? 'running' : 'ended',
          outcome: outcomes[r.status],
          items: r.result ? [{ item_id: r.id + ':result', type: 'assistant_message', text: r.result }] : [],
        }));
    }
    this.base = turns;
    if (!busy) {
      if (latest.result) this.final = latest.result;
      if (latest.id && this.usageKey !== latest.id && !this.disabledUsage) {
        this.usageKey = latest.id;
        void this.http(this.path + '/usage')
          .then((value) => {
            if (!this.closed && this.run === latest.id)
              this.emit({ type: 'usage', usage: { total: cursorUsage(value).total } });
          })
          .catch((e) => {
            if (/HTTP (403|404)/.test(e.message)) this.disabledUsage = true;
          });
      }
    } else this.subscribe();
    return this.render();
  }
  private disabledUsage = false;
}
