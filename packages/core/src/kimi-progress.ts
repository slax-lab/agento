import type { Item } from './kimi';

// NotifyUser streams JSON arguments before Kimi supplies the parsed object.
// Only read a JSON string at the message field. Never show a half escape,
// raw tool envelope, or the delivery acknowledgement as conversation text.
function streamingMessage(raw: string) {
  const match = /(?:^\s*\{|,)\s*"message"\s*:\s*"((?:[^"\\]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*)/.exec(raw);
  if (!match) return '';
  try { return (JSON.parse('"' + match[1] + '"') as string).replace(/[\uD800-\uDBFF]$/, ''); }
  catch { return ''; }
}

// Keep the original call in the transport and cache. Both transcript views
// project the same item id on every delta and on history replay.
export function visibleItem(item: Item): Item | undefined {
  if (item.type !== 'tool_call' || item.name !== 'NotifyUser') return item;
  if (item.error || item.status === 'failed' || item.outcome === 'failed') return item;
  const raw = item.input_text || (typeof item.input === 'string' ? item.input : '');
  let input = item.input;
  if (raw && !input?.message) {
    try { input = JSON.parse(raw); }
    catch { input = { message: streamingMessage(raw) }; }
  }
  const message = typeof input?.message === 'string' ? input.message : '';
  const title = typeof input?.title === 'string' ? input.title.trim() : '';
  const text = title && !message.startsWith(title) ? ['**' + title + '**', message].filter(Boolean).join('\n\n') : message;
  if (!text) return item.status === 'running' ? undefined : item;
  return { item_id: item.item_id, type: 'assistant_message', text, status: item.status,
    created_at: item.created_at, started_at: item.started_at, ended_at: item.ended_at };
}
