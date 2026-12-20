// The draft is the only copy of the goal. A typed command and the button
// share parsing so that edits are never lost between selecting and sending.
const prefix = /^\s*\/(?:ac-)?goal(?:[\t ]+|(?=\s|$))/i;

export function hasGoalPrefix(text: string) {
  return prefix.test(text);
}

export function toggleGoalPrefix(text: string) {
  return hasGoalPrefix(text) ? text.replace(prefix, '') : '/goal ' + text;
}

export function goalText(text: string) {
  if (!hasGoalPrefix(text)) return;
  const objective = text.replace(prefix, '').trim();
  if (!objective || objective.length > 12000) throw Error('请在 /goal 后填写目标，最多 12000 字');
  return objective;
}
