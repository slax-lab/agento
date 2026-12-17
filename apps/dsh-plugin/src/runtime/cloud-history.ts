import type { Item, Turn } from '@agento/core/kimi';

export function timestamp(value: unknown) {
  const time = typeof value === 'number' ? value * (value < 1e11 ? 1000 : 1) : Date.parse(String(value));
  return new Date(Number.isFinite(time) && Math.abs(time) <= 8.64e15 ? time : 0).toISOString();
}

export function list(value: unknown): any[] {
  if (!Array.isArray(value)) throw Error('该地址没有返回兼容的 Agent 数据，请检查服务版本和地址');
  return value;
}

// OpenCode wraps each message in { info, parts }. Other gateways supply
// flat transcript rows. Preserve native message IDs across snapshot refreshes.
export function transcript(messages: unknown, busy: boolean) {
  const turns: Turn[] = [];
  for (const [index, raw] of list(messages).entries()) {
    const m = raw.info || raw;
    const role = m.role || m.type?.replace(/_message$/, '');
    if (!['assistant', 'user', 'tool', 'toolResult'].includes(role)) continue;
    const id = String(m.id ?? m.messageId ?? m.message_id ?? index);
    const when = m.time?.created ?? m.timestamp ?? m.createdAt ?? m.created_at;
    const items: Item[] = [];
    const parts = raw.parts ?? m.content ?? m.text ?? '';
    for (const [i, part] of (Array.isArray(parts) ? parts : [parts]).entries()) {
      if (!part || part.synthetic || part.ignored) continue;
      const item_id = String(part.id || id + ':' + i);
      const text = typeof part === 'string' ? part : part.text ?? part.thinking;
      if (role === 'tool' || role === 'toolResult' || ['tool','toolCall','tool_use'].includes(part.type)) {
        const running = ['pending', 'running'].includes(part.state?.status);
        items.push({ item_id, type: 'tool_call', name: part.tool || part.name || m.name || m.toolName || '工具',
          input_text: JSON.stringify(part.state?.input ?? part.arguments ?? part.input),
          output: String(part.state?.output ?? part.state?.error ?? text ?? ''), status: running ? 'running' : 'ended' });
      } else if (typeof text === 'string' && text) {
        items.push({ item_id, text, type: role === 'user' ? 'user_message' :
          ['thinking','reasoning'].includes(part.type) ? 'reasoning' : 'assistant_message',
          ...(when && { created_at: timestamp(when) }) });
      }
    }
    if (m.error) items.push({item_id: id + ':error', type:'assistant_message', text: String(m.error.data?.message || m.error.name || '请求失败')});
    if (!items.length) continue;
    if (role === 'user' || !turns.length) turns.push({ turn_id: id, ordinal: turns.length, status: 'ended', items: [],
      ...(when && { started_at: timestamp(when) }) });
    turns.at(-1)!.items.push(...items);
  }
  if (busy && turns.length) turns.at(-1)!.status = 'running';
  return turns;
}
