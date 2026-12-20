import type { Conversation, Turn } from '@agento/core/kimi';

// A small tail for first paint. It is never used as the base of a provider
// subscription or for approvals, capabilities, pagination or writes.
export function previewTurns(turns: Turn[], settings?: Pick<Conversation, 'model' | 'effort'>): Conversation | undefined {
  const tail: Turn[] = [];
  let remaining = 96 * 1024, count = 96;
  for (let n = turns.length - 1; n >= 0 && tail.length < 12 && remaining > 0 && count > 0; n--) {
    const t = turns[n], items = [];
    for (let i = t.items.length - 1; i >= 0 && count-- > 0; i--) {
      const item = t.items[i];
      // Skip heavyweight results and inline media. The real history still
      // delivers them, and we don't serialize an entire transcript on a tap.
      if ([item.output, item.text, item.input_text].some(v => typeof v === 'string' && v.length > remaining)) continue;
      const size = JSON.stringify(item).length;
      if (size > remaining) continue;
      remaining -= size;
      items.push(item);
    }
    if (items.length) tail.push({ turn_id: t.turn_id, ordinal: t.ordinal, status: 'ended', items: items.reverse() });
  }
  if (!tail.length) return;
  return { turns: tail.reverse(), interactions: [], hasMore: false,
    ...(settings?.model && { model: settings.model }), ...(settings?.effort && { effort: settings.effort }) };
}

// Per-pairing, in memory only. Discard entries as soon as the Mac stops
// advertising the session (logout, delete, archive, access revoked).
export class RecentChats {
  private entries = new Map<string, Conversation>();
  remember(key: string, conversation: Conversation) {
    if (!key) return;
    this.entries.delete(key);
    const preview = previewTurns(conversation.turns, conversation);
    if (!preview) return;
    this.entries.set(key, preview);
    if (this.entries.size > 8) this.entries.delete(this.entries.keys().next().value!);
  }
  has(key: string) { return this.entries.has(key); }
  take(key: string) {
    const value = this.entries.get(key);
    this.entries.delete(key);
    return value;
  }
  prune(keys: Set<string>) {
    for (const key of this.entries.keys()) if (!keys.has(key)) this.entries.delete(key);
  }
  clear() { this.entries.clear(); }
}
