import { byUserMessage, type HubSession, type HubSnapshot } from '@agento/core/hub';
import type { Conversation, Item, Turn } from '@agento/core/kimi';

// Incremental relay sync. The Mac keeps what it last sent to each phone and
// sends only changed turns, items and appended streaming text. The phone keeps
// object identity for everything unchanged, so its rows skip re-rendering.
export type TurnPatch = { id: string; itemOrder?: string[]; turn?: Turn; head?: Omit<Turn, 'items'>; items?: Item[]; append?: [string, string, string][] };
type Meta = Omit<Conversation, 'turns' | 'diffs'>;
export type ChatPatch = { reset: Conversation } | { meta?: Meta; order?: string[]; turns?: TurnPatch[]; diffs?: Record<string, string | null> };
export type SnapshotPatch = { reset: HubSnapshot } | { accounts?: HubSnapshot['accounts']; devices?: HubSnapshot['devices']; hasMore?: boolean; refreshing?: boolean; upsert?: HubSession[]; remove?: string[] };
export class SyncError extends Error {}

const streamed = ['text', 'output', 'input_text'] as const;
const json = (value: unknown) => JSON.stringify(value) ?? 'null';
const metaOf = (c: Conversation): Meta => { const { turns: _turns, diffs: _diffs, ...rest } = c; return rest; };
const headOf = (t: Turn) => { const { items: _items, ...rest } = t; return rest; };
function split(item: Item) {
  const rest: Record<string, unknown> = {}, text: Record<string, string> = {};
  for (const [key, value] of Object.entries(item)) if ((streamed as readonly string[]).includes(key) && typeof value === 'string') text[key] = value; else rest[key] = value;
  return { ref:item, rest: json(rest), text };
}
type SentItem = ReturnType<typeof split>;
type SentTurn = { ref: Turn; status?: string; head: string; order: string; items: Map<string, SentItem> };

export class ChatSync {
  constructor(private itemDelta = false) {}
  private turns = new Map<string, SentTurn>();
  private order = '';
  private meta = '';
  private diffs: Record<string, string> = {};
  private started = false;
  reset() { this.turns.clear(); this.order = ''; this.meta = ''; this.diffs = {}; this.started = false; }
  private remember(t: Turn, order = json(t.items.map(i => i.item_id))) {
    this.turns.set(t.turn_id, { ref: t, status: t.status, head: json(headOf(t)), order, items: new Map(t.items.map(i => [i.item_id, split(i)])) });
  }
  next(c: Conversation): ChatPatch | null {
    if (!this.started) {
      this.reset(); this.started = true; this.meta = json(metaOf(c)); this.order = json(c.turns.map(t => t.turn_id)); this.diffs = { ...c.diffs };
      for (const t of c.turns) this.remember(t);
      return { reset: c };
    }
    const patch: { meta?: Meta; order?: string[]; turns?: TurnPatch[]; diffs?: Record<string, string | null> } = {};
    const meta = json(metaOf(c)); if (meta !== this.meta) { this.meta = meta; patch.meta = metaOf(c); }
    const diffs = c.diffs || {};
    for (const [id, diff] of Object.entries(diffs)) if (this.diffs[id] !== diff) (patch.diffs ||= {})[id] = diff;
    for (const id of Object.keys(this.diffs)) if (!(id in diffs)) (patch.diffs ||= {})[id] = null;
    if (patch.diffs) this.diffs = { ...diffs };
    const ids = c.turns.map(t => t.turn_id), order = json(ids); if (order !== this.order) { this.order = order; patch.order = ids; }
    const turns: TurnPatch[] = [], seen = new Set(ids);
    for (const t of c.turns) {
      const sent = this.turns.get(t.turn_id);
      // Finished turns that were not replaced cannot change; skip the comparison.
      if (sent && sent.ref === t && sent.status && sent.status !== 'running') continue;
      const itemIds = t.items.map(i => i.item_id), itemOrder = json(itemIds);
      if (!sent || (sent.order !== itemOrder && (!this.itemDelta || new Set(itemIds).size !== itemIds.length))) { this.remember(t, itemOrder); turns.push({ id: t.turn_id, turn: t }); continue; }
      const p: TurnPatch = { id: t.turn_id }, head = json(headOf(t));
      if (sent.order !== itemOrder) {
        p.itemOrder = itemIds;
        sent.order = itemOrder;
        const remaining = new Set(itemIds);
        for (const id of sent.items.keys()) if (!remaining.has(id)) sent.items.delete(id);
      }
      if (head !== sent.head) { sent.head = head; p.head = headOf(t); }
      for (const item of t.items) {
        const before = sent.items.get(item.item_id);
        if (!before) {
          (p.items ||= []).push(item);
          sent.items.set(item.item_id, split(item));
          continue;
        }
        if (item === before.ref && item.status === 'ended') continue;
        const now = split(item);
        const grown = now.rest === before.rest && Object.keys(before.text).every(k => typeof now.text[k] === 'string' && now.text[k].startsWith(before.text[k]));
        if (grown) { for (const [field, value] of Object.entries(now.text)) { const old = before.text[field] || ''; if (value.length > old.length) (p.append ||= []).push([item.item_id, field, value.slice(old.length)]); } }
        else (p.items ||= []).push(item);
        sent.items.set(item.item_id, now);
      }
      sent.ref = t; sent.status = t.status;
      if (p.itemOrder || p.head || p.items || p.append) turns.push(p);
    }
    for (const id of this.turns.keys()) if (!seen.has(id)) this.turns.delete(id);
    if (turns.length) patch.turns = turns;
    return patch.meta || patch.order || patch.turns || patch.diffs ? patch : null;
  }
}
export function applyChatPatch(c: Conversation, patch: ChatPatch): Conversation {
  if ('reset' in patch) return patch.reset;
  const p=patch.turns?.[0], tail=c.turns.at(-1);
  if (!patch.order && !patch.diffs && patch.turns?.length===1 && tail && p?.id===tail.turn_id && !p.itemOrder && !p.head && !p.items && !p.turn && p.append?.length===1) {
    const [id,field,delta]=p.append[0], last=tail.items.at(-1);
    if (last && id===last.item_id) {
      const items=tail.items.slice(), turns=c.turns.slice();
      items[items.length-1]={ ...last,[field]:(last[field] || '')+delta };
      turns[turns.length-1]={ ...tail, items };
      return { ...(patch.meta ?? metaOf(c)), ...(c.diffs && Object.keys(c.diffs).length ? {diffs:c.diffs} : {}), turns } as Conversation;
    }
  }
  let turns = c.turns;
  if (patch.turns?.length || patch.order) {
    const byId = new Map(c.turns.map(t => [t.turn_id, t]));
    for (const p of patch.turns || []) {
      if (p.turn) { byId.set(p.id, p.turn); continue; }
      const old = byId.get(p.id); if (!old) throw new SyncError('missing turn');
      let turn: Turn = p.head ? { ...p.head, items: old.items } as Turn : old;
      if (p.itemOrder || p.items || p.append) {
        const items = turn.items.slice(), index = new Map(items.map((item, n) => [item.item_id, n]));
        const at = (id: string) => { const n = index.get(id); if (n == null) throw new SyncError('missing item'); return n; };
        for (const item of p.items || []) {
          if (p.itemOrder && !index.has(item.item_id)) index.set(item.item_id, items.length);
          items[at(item.item_id)] = item;
        }
        for (const [id, field, text] of p.append || []) { const n = at(id); items[n] = { ...items[n], [field]: (items[n][field] || '') + text }; }
        if (p.itemOrder && new Set(p.itemOrder).size !== p.itemOrder.length) throw new SyncError('duplicate item');
        turn = { ...turn, items: p.itemOrder ? p.itemOrder.map(id => items[at(id)]) : items };
      }
      byId.set(p.id, turn);
    }
    turns = patch.order ? patch.order.map(id => { const t = byId.get(id); if (!t) throw new SyncError('missing turn'); return t; }) : c.turns.map(t => byId.get(t.turn_id)!);
  }
  let diffs = c.diffs;
  if (patch.diffs) { diffs = { ...diffs }; for (const [id, diff] of Object.entries(patch.diffs)) if (diff == null) delete diffs[id]; else diffs[id] = diff; }
  return { ...(patch.meta ?? metaOf(c)), ...(diffs && Object.keys(diffs).length ? { diffs } : {}), turns } as Conversation;
}

// Session lists can hold thousands of rows; only changed rows cross the relay.
export class SnapshotSync {
  // HubSession values are replaced by AgentHub on every update.
  private rows = new Map<string, { ref: HubSession; text: string }>();
  private head = '';
  private started = false;
  reset() { this.rows.clear(); this.head = ''; this.started = false; }
  next(s: HubSnapshot): SnapshotPatch | null {
    const head = { accounts: s.accounts, devices: s.devices, hasMore: s.hasMore, refreshing: s.refreshing }, headText = json(head);
    if (!this.started) { this.started = true; this.head = headText; this.rows = new Map(s.sessions.map(ref => [ref.id, { ref, text: json(ref) }])); return { reset: s }; }
    const patch: Exclude<SnapshotPatch, { reset: HubSnapshot }> = {};
    if (headText !== this.head) { this.head = headText; Object.assign(patch, head); }
    const seen = new Set<string>();
    for (const row of s.sessions) {
      seen.add(row.id);
      const old = this.rows.get(row.id);
      if (old?.ref === row) continue;
      const text = json(row);
      this.rows.set(row.id, { ref: row, text });
      if (old?.text !== text) (patch.upsert ||= []).push(row);
    }
    for (const id of [...this.rows.keys()]) if (!seen.has(id)) { this.rows.delete(id); (patch.remove ||= []).push(id); }
    return Object.keys(patch).length ? patch : null;
  }
}
export function applySnapshotPatch(s: HubSnapshot, patch: SnapshotPatch): HubSnapshot {
  if ('reset' in patch) return patch.reset;
  let sessions = s.sessions;
  if (patch.upsert || patch.remove) {
    const rows = new Map(s.sessions.map(r => [r.id, r]));
    for (const id of patch.remove || []) rows.delete(id);
    for (const row of patch.upsert || []) rows.set(row.id, row);
    sessions = [...rows.values()].sort(byUserMessage);
  }
  return { accounts: patch.accounts ?? s.accounts, devices: patch.devices ?? s.devices, hasMore: patch.hasMore ?? s.hasMore, refreshing: patch.refreshing ?? s.refreshing, sessions };
}
