import { shrinking, tooLarge, type AppStream } from './stdio';

// All tabs on a Codex host share the same outbound queue. Yield after each
// item page so lists, live events and other tabs can get through.
const tails = new WeakMap<AppStream, Promise<void>>();
function page<T>(stream: AppStream, read: () => Promise<T>) {
  const request = (tails.get(stream) ?? Promise.resolve()).then(read);
  tails.set(stream, request.then(() => {}, () => {}));
  return request;
}

export class CodexDetails {
  private complete = new Set<string>();
  private pending = new Map<string, AppStream>();
  // Only the running turn can grow between polls. Keep its chronological
  // prefix so a new tail page doesn't refetch the whole tool transcript.
  private active?: { id: string; items: any[] };
  private current = new Map<string, any>();
  private legacy = false;
  constructor(private threadId: string) {}

  async recent(stream: AppStream) {
    return shrinking(limit => stream.rpc('thread/turns/list', {
      threadId: this.threadId, limit, sortDirection: 'desc', itemsView: this.legacy ? 'full' : 'summary',
    }), 6);
  }

  // Display the native summaries first. Fill in the transcript independently
  // of send readiness. Never restore a superseded turn or resume a writer.
  hydrate(stream: AppStream, turns: any[], paused: () => boolean, publish: (turn: any) => void) {
    // Interrupted without a completion time may be an unloaded external writer.
    for (const turn of turns) if(turn.status==='inProgress' || (turn === turns[0] && turn.status==='interrupted' && !turn.completedAt))
      this.complete.delete(turn.id);
    this.current = new Map(turns.map(turn => [turn.id, turn]));
    if (this.active && !this.current.has(this.active.id)) this.active = undefined;
    for (const id of this.complete) if (!this.current.has(id)) this.complete.delete(id);
    for (const turn of turns) {
      if (turn.itemsView !== 'summary' || this.complete.has(turn.id) || this.pending.get(turn.id) === stream) continue;
      this.pending.set(turn.id, stream);
      void this.fill(stream, turn, paused, publish).catch(() => {
        // The summary stays usable. A later snapshot can retry this read.
      }).finally(() => {
        if (this.pending.get(turn.id) === stream) this.pending.delete(turn.id);
      });
    }
  }

  private async fill(stream: AppStream, turn: any, paused: () => boolean, publish: (turn: any) => void): Promise<void> {
    const threadId = this.threadId, turnId = turn.id;
    const stale = () => stream.isClosed || paused() || this.pending.get(turnId) !== stream || !this.current.has(turnId);
    const prior = this.active && this.active.id === turnId ? this.active.items : [];
    const items: any[] = [];
    let overlap = -1;
    let cursor: string | undefined;
    do {
      const result = await page(stream, async () => {
        if (stale() || this.legacy) return;
        try {
          return await shrinking(limit => stream.rpc('thread/items/list', { threadId, turnId, limit, sortDirection: 'desc', ...(cursor && { cursor }) }), 12);
        } catch (error) {
          // One item alone exceeds the pipe limit: keep the summary for this turn.
          if (tooLarge(error)) return;
          if ((error as {code?: number})?.code !== -32601 || stale()) throw error;
          this.legacy = true;
          const full = await this.recent(stream);
          for (const t of full.data) if (!stale() && this.current.get(t.id)?.status === t.status) publish(t);
        }
      });
      if (stale() || !result?.data?.length || result.data.some((e: any) => e.turnId !== turnId || !e.item)) return;
      for (const entry of result.data) items.push(entry.item);
      const oldest = items.at(-1)?.id;
      if (oldest && prior.length) {
        overlap = prior.findIndex(item => item.id === oldest);
        if (overlap >= 0) break;
      }
      if (cursor && cursor === result.nextCursor) return;
      cursor = result.nextCursor;
    } while (cursor);
    const latest = this.current.get(turnId);
    if (latest.status !== turn.status) {
      // A completion arrived during pagination. Fetch its settled version.
      return this.fill(stream, latest, paused, publish);
    }
    const ordered = items.reverse();
    const full = overlap > 0 ? prior.slice(0, overlap).concat(ordered) : ordered;
    if (latest.status === 'inProgress' || (this.current.keys().next().value === turnId && latest.status==='interrupted' && !latest.completedAt)) this.active = { id: turnId, items: full };
    else {
      if (this.active?.id === turnId) this.active = undefined;
      this.complete.add(turnId);
    }
    publish({ ...latest, itemsView: 'full', items: full });
  }
}
