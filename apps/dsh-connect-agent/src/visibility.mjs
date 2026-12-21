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
