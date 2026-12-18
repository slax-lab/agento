// First scope is the one to request. Accept equivalent grants on existing apps.
const grants = {
  dm: ['接收私聊', 'im:message.p2p_msg:readonly', 'im:message.p2p_msg'],
  mention: [
    '接收群内 @',
    'im:message.group_at_msg:readonly',
    'im:message.group_at_msg',
    'im:message.group_msg',
  ],
  original: ['核对群消息', 'im:message:readonly', 'im:message', 'im:message.history:readonly'],
  send: ['回复消息', 'im:message:send_as_bot', 'im:message'],
  reaction: ['处理表情', 'im:message.reactions:write_only', 'im:message'],
  stream: ['流式卡片', 'cardkit:card:write'],
  groups: ['加载群列表', 'im:chat:read', 'im:chat:readonly', 'im:chat'],
  monitor: ['接收未 @ 的群消息', 'im:message.group_msg'],
};
const receive = 'im.message.receive_v1';

// Only expose these capability flags to the renderer, never the app's full scope list.
export function botGrants(scopes, events) {
  /** @type {Record<string, boolean>} */
  const flags = {};
  if (
    Array.isArray(scopes) &&
    scopes.every(
      (s) => typeof s?.scope === 'string' && (s.token_types == null || Array.isArray(s.token_types)),
    )
  ) {
    const enabled = new Set(
      scopes.filter((s) => s.token_types == null || s.token_types.includes('tenant')).map((s) => s.scope),
    );
    for (const [key, [, ...alternatives]] of Object.entries(grants))
      flags[key] = alternatives.some((s) => enabled.has(s));
  }
  if (Array.isArray(events) && events.every((e) => typeof e?.event_type === 'string'))
    flags.receive = events.some((e) => e.event_type === receive);
  return flags;
}

export function botChecks(flags, features) {
  const { shared, dm, groupMentions, feedback, replyDone, reaction, stream } = features;
  const keys = ['receive'];
  if (shared || dm) keys.push('dm');
  else keys.push('groups', 'monitor');
  if (shared && groupMentions) keys.push('mention', 'original');
  if (shared || feedback || replyDone) keys.push('send');
  if (shared && reaction !== false) keys.push('reaction');
  if (shared && stream !== false) keys.push('stream');
  return keys.map((key) => {
    const [title, scope] = key === 'receive' ? ['接收消息事件', receive] : grants[key];
    return { key, title, scope, ok: flags?.[key] };
  });
}
