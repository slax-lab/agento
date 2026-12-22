import { linkedTask } from './links.mjs';

export function matchesSource(card, source) {
  return !source || (card.source?.kind || 'local') === source ||
    (source === 'task' && !!(linkedTask(card) || card.creation));
}

export function matchesSearch(card, search) {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  const task = linkedTask(card);
  return [
    card.title, card.description, task?.summary, task?.description,
    ...(task?.comments || []).map((x) => x.content),
    ...(card.checks || []).map((x) => x.title),
    card.assignment, card.run?.label, card.run?.cwd,
    card.target?.title, card.target?.label, card.target?.cwd,
    card.source?.name, 'K-' + card.id,
  ].join(' ').toLowerCase().includes(needle);
}

// The long poll can deliver the same commit (or a subsequent assignment)
// before the save response. Never replace a newer card or advance the board
// revision from a single-card response.
export function mergeSaved(cards, saved) {
  const current = cards.find((card) => card.id === saved.id);
  if (!current) return [saved, ...cards];
  if (current.rev >= saved.rev) return cards;
  return cards.map((card) => card.id === saved.id ? saved : card);
}

// The intake thread and the execution thread can be the same (continue).
export function taskChats(card) {
  const seen = new Set();
  return [
    [card?.run?.sessionId, '执行对话'],
    [card?.chatId, '需求对话'],
    [card?.target?.sessionId, '关联对话'],
  ].flatMap(([id, label]) => {
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ id, label }];
  });
}

export async function openTaskChat(ctx, rpc, card, sessionId) {
  const { sessions, uiWorkspace } = ctx;
  const listed = () => !!sessions.list.getSnapshot().byId[sessionId];
  if (!listed()) {
    await rpc('revealChat', { id: card?.id, sessionId });
    await sessions.refresh();
    if (!listed()) throw Error('未找到这条对话，请检查来源设备的连接和会话是否已删除');
  }
  await sessions.using(sessionId, {
    source: 'workspaceOperation', facets: { conversation: true }, signal: AbortSignal.timeout(15000),
  }, () => uiWorkspace.openSession(sessionId));
}
