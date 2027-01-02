import type { Conversation, Item, Turn } from '@agento/core/kimi';

// A phone receives a bounded view of the Mac's conversation. The Mac keeps the
// full history; older turns reach the phone through `older`, one budget at a time.
export const windowBytes = 4 * 1024 * 1024;
export const fieldChars = 200_000;
const itemBytes = 1024 * 1024;
const fields = ['text', 'output', 'input_text'] as const;
// Constant, so a field that keeps growing past the limit produces no more patches.
export const clipped = '\n\n…（内容过长，手机上只显示前一部分，完整内容请在电脑上查看）';
const oversized = '（内容过大，请在电脑上查看）';
const encoder = new TextEncoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value) ?? '').length;

const items = new WeakMap<Item, Item>();
function fitItem(item: Item): Item {
  const known = items.get(item);
  if (known) return known;
  let next = item;
  for (const field of fields) {
    const value = item[field];
    if (typeof value === 'string' && value.length > fieldChars) next = { ...next, [field]: value.slice(0, fieldChars) + clipped };
  }
  // UTF-8 uses at most 3 bytes per UTF-16 unit; measure only items that may be too large.
  if ((JSON.stringify(next)?.length ?? 0) * 3 > itemBytes && bytes(next) > itemBytes)
    next = { item_id: item.item_id, type: item.type, ...(item.status && { status: item.status }), ...(item.name && { name: item.name }),
      [typeof item.output === 'string' ? 'output' : 'text']: oversized };
  items.set(item, next);
  return next;
}

// Stable per source turn, so unchanged finished turns keep their identity for ChatSync.
const turns = new WeakMap<Turn, Turn>();
function fit(turn: Turn): Turn {
  const known = turns.get(turn);
  if (known) return known;
  let changed = false;
  const list = turn.items.map(item => { const v = fitItem(item); if (v !== item) changed = true; return v; });
  const next = changed ? { ...turn, items: list } : turn;
  turns.set(turn, next);
  return next;
}
const sizes = new WeakMap<Turn, number>();
function size(turn: Turn) {
  let value = sizes.get(turn);
  if (value === undefined) { value = bytes(fit(turn)); sizes.set(turn, value); }
  return value;
}

// The ordinal of the earliest turn to show, walking back from `before`
// (exclusive). It always includes at least one turn when one is available.
export function floorBefore(list: Turn[], before = Infinity, budget = windowBytes): number | undefined {
  let used = 0, floor: number | undefined;
  for (let i = list.length - 1; i >= 0; i--) {
    const turn = list[i];
    if (turn.ordinal >= before) continue;
    const n = size(turn);
    if (floor !== undefined && used + n > budget) break;
    used += n;
    floor = turn.ordinal;
  }
  return floor;
}

const partial = new WeakMap<Turn, Turn>();
// The newest items of one turn that alone exceeds the budget.
function tail(turn: Turn) {
  const known = partial.get(turn);
  if (known) return known;
  let used = 0, start = turn.items.length;
  while (start > 0) {
    const n = bytes(turn.items[start - 1]);
    if (start < turn.items.length && used + n > windowBytes) break;
    used += n; start--;
  }
  const next = start ? { ...turn, items: turn.items.slice(start) } : turn;
  partial.set(turn, next);
  return next;
}

export function windowed(c: Conversation, floor: number | undefined): Conversation {
  if (floor === undefined || !c.turns.length) return c;
  const start = c.turns.findIndex(t => t.ordinal >= floor);
  if (start < 0) return c;
  const shown = c.turns.slice(start).map(fit);
  if (shown.length === 1 && size(c.turns[start]) > windowBytes) shown[0] = tail(shown[0]);
  const ids = new Set(shown.map(t => t.turn_id));
  let diffs = c.diffs;
  if (diffs && Object.keys(diffs).some(id => !ids.has(id) || diffs![id].length > fieldChars))
    diffs = Object.fromEntries(Object.entries(diffs).filter(([id]) => ids.has(id))
      .map(([id, diff]) => [id, diff.length > fieldChars ? diff.slice(0, fieldChars) + clipped : diff]));
  const hidden = start > 0 || shown[0].items.length < c.turns[start].items.length;
  if (!hidden && diffs === c.diffs && shown.every((t, i) => t === c.turns[i])) return c;
  return { ...c, turns: shown, ...(diffs && { diffs }), hasMore: c.hasMore || start > 0 };
}
