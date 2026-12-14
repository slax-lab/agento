import type { Item, Turn } from './kimi';

// Codex may omit streamed messages from the persisted rollout. Preserve visible
// text only. Never replay approvals, background actions, reasoning or tool calls.
const visible = (i: Item) =>
  i.type === 'user_message' ||
  (i.type === 'assistant_message' && !i.questions?.length && i.delivery !== 'async');

export function retainCodexText(next: Turn, prior: Turn): Turn {
  const old = prior.items.filter(visible);
  if (!old.length) return next;
  const ids = new Map(next.items.map((item, index) => [item.item_id, index]));
  const matched = new Map<string, number>();
  const used = new Set<number>();
  for (const item of prior.items) {
    const index = ids.get(item.item_id);
    if (index !== undefined) {
      matched.set(item.item_id, index);
      used.add(index);
    }
  }
  // Some rollouts allocate new message IDs. Match by content first, then by
  // position for a corrected final answer. Don't append the old wording.
  for (const type of ['user_message', 'assistant_message']) {
    const before = old.filter((i) => i.type === type && !matched.has(i.item_id));
    const after = next.items.flatMap((i, n) => (i.type === type && visible(i) && !used.has(n) ? [n] : []));
    for (const item of before) {
      const text = item.text;
      if (!text) continue;
      const index = after.find((n) => !used.has(n) && next.items[n].text === text);
      if (index !== undefined) {
        matched.set(item.item_id, index);
        used.add(index);
      }
    }
    const left = before.filter((i) => !matched.has(i.item_id)),
      right = after.filter((n) => !used.has(n));
    if (left.length === right.length) left.forEach((i, n) => matched.set(i.item_id, right[n]));
  }
  const items = next.items.slice();
  const inserts = new Map<number, Item[]>();
  let anchor = items.length,
    changed = false;
  for (let n = prior.items.length - 1; n >= 0; n--) {
    const item = prior.items[n],
      index = matched.get(item.item_id);
    if (index !== undefined) anchor = index;
    if (!visible(item) || !item.text?.trim()) continue;
    if (index === undefined) {
      const group = inserts.get(anchor) ?? [];
      group.push(item);
      inserts.set(anchor, group);
      changed = true;
    } else {
      const fresh = items[index];
      if (fresh.type === item.type && fresh.text !== item.text && item.text.startsWith(fresh.text || '')) {
        items[index] = { ...fresh, text: item.text };
        changed = true;
      }
    }
  }
  if (!changed) return next;
  for (const [index, group] of [...inserts].sort((a, b) => b[0] - a[0]))
    items.splice(index, 0, ...group.reverse());
  return { ...next, items };
}

export function superseded(turn: Turn): Turn {
  return turn.status === 'running' ? { ...turn, status: 'ended', outcome: 'interrupted' } : turn;
}

// A reconnect reads a short, newest-first page. The page cursor belongs to
// its first ordinal, so any retained prefix must go *before* that anchor.
export function codexWindow(page: Turn[], prior: Turn[], hasMore: boolean): Turn[] {
  if (!prior.length) return page;
  if (!page.length) return prior;
  const positions = new Map(page.map((t, i) => [t.turn_id, i]));
  const shared = prior.findLast((t) => positions.has(t.turn_id));
  const afterShared = shared ? positions.get(shared.turn_id)! + 1 : undefined;
  const prefix: Turn[] = [];
  const middle = new Map<number, Turn[]>();
  let before = page.length;
  for (let i = prior.length - 1; i >= 0; i--) {
    const old = prior[i],
      index = positions.get(old.turn_id);
    if (index !== undefined) {
      before = index;
      continue;
    }
    const partial = old.outcome === 'interrupted' || old.status === 'running';
    // The latest stopped turn may be entirely absent from the rollout, even
    // when earlier completed turns are present. Keep it next to its predecessor.
    const trailing = before === page.length && afterShared !== undefined;
    if (trailing && !partial) continue;
    const earlier =
      old.started_at && page[0].started_at && Date.parse(old.started_at) < Date.parse(page[0].started_at);
    if (before === 0 && hasMore) {
      if (prefix.length >= 32) break;
      prefix.push(superseded(old));
    } else if (!hasMore && earlier && (before === 0 || !shared)) prefix.push(superseded(old));
    else if (partial && old.items.some((i) => visible(i) && i.text?.trim())) {
      const place = trailing ? afterShared : before;
      if (place === 0 || (!shared && !hasMore)) prefix.push(superseded(old));
      else if (shared) {
        const group = middle.get(place) ?? [];
        group.push(superseded(old));
        middle.set(place, group);
      }
    }
  }
  if (!middle.size && !prefix.length) return page;
  const turns = [
    ...prefix.reverse(),
    ...page.flatMap((t, i) => [...(middle.get(i) ?? []).reverse(), t]),
    ...(middle.get(page.length) ?? []).reverse(),
  ];
  return turns.map((t, n) => {
    const ordinal = page[0].ordinal + n - prefix.length;
    return t.ordinal === ordinal ? t : { ...t, ordinal };
  });
}

// Bootstrap reads race live notifications. Replay only events the page did
// not contain, never append the same text delta to an already persisted item.
export function replayCodexEvents(turns: Turn[], queued: any[], handle: (message: any) => void) {
  if (!queued.length) return;
  const loaded = new Map(turns.map((t) => [t.turn_id, t]));
  const active = new Set(loaded.keys());
  const metadata = new Set([
    'serverRequest/resolved',
    'thread/tokenUsage/updated',
    'turn/plan/updated',
    'thread/goal/updated',
    'thread/goal/cleared',
    'turn/diff/updated',
  ]);
  for (const message of queued) {
    const { method, params: p } = message;
    if (message.id != null || metadata.has(method)) {
      handle(message);
      continue;
    }
    if (method === 'turn/started' && p.turn?.id && !active.has(p.turn.id)) {
      active.add(p.turn.id);
      handle(message);
    } else if (method === 'turn/completed' && p.turn?.id) {
      const turn = loaded.get(p.turn.id);
      if (!turn || turn.status === 'running') handle(message);
    } else if (method?.startsWith('item/') && active.has(p.turnId)) {
      const item = loaded.get(p.turnId)?.items.find((i) => i.item_id === (p.item?.id ?? p.itemId));
      if (!item || (!item.text && item.type === 'assistant_message' && !item.questions?.length))
        handle(message);
    }
  }
}
