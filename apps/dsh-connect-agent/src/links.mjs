// The source is immutable provenance. A separate Feishu task can coexist with it.
export const linkedTask = (card) => (card?.source?.kind === 'task' ? card.source : card?.feishuTask);

export function canFollow(source, inbox, bot) {
  if (!inbox?.enabled || !source || source.profile !== inbox.profile) return false;
  if (source.kind === 'message')
    return !!(bot.enabled && bot.profile === source.profile && bot.account === source.account);
  return ['task', 'personal'].includes(source.kind) && source.account === inbox.account;
}
