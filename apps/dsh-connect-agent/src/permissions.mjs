// An exception replaces the entire baseline. An empty exception denies access.
export function memberFor(cfg, id) {
  if (!cfg?.enabled || typeof id !== 'string' || !/^ou_[\w-]+$/.test(id)) return;
  const override = cfg.members?.find((m) => m.id === id);
  const allow = override ? override.allow : cfg.defaults;
  if (allow?.length) return { id, allow, name: override?.name || '' };
}

export function monitoring(cfg) {
  return !!(cfg.enabled && cfg.groupEnabled !== false && cfg.groups?.length);
}

// Older profiles used one pair of reply switches for both bot sources.
export function botReplies(cfg, dm) {
  return {
    feedback: dm ? (cfg.dmFeedback ?? cfg.feedback) : cfg.feedback,
    replyDone: (dm ? cfg.dmReplyDone : undefined) ?? cfg.replyDone ?? cfg.feedback,
  };
}

export function canReplyToBot(cfg, source, stage) {
  const allowed =
    source.dm || source.shared
      ? cfg.enabled && cfg.dm
      : monitoring(cfg) && cfg.groups.some((g) => g.id === source.chat);
  return !!(
    allowed && botReplies(cfg, source.dm || source.shared)[stage === 'done' ? 'replyDone' : 'feedback']
  );
}

export function sharedSource(cfg, source) {
  return (
    cfg?.enabled &&
    (cfg.id || '') === (source?.shareId || '') &&
    cfg.binding === source?.binding &&
    (source.dm || cfg.groupMentions) &&
    memberFor(cfg, source.sender)
  );
}
