import type { IngressFrame, IngressRequest } from '@agento/transport/host';

type Write = (frame: Omit<IngressFrame, 'id'>) => void;
type Action = (method: string, input: any) => Promise<any>;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

export function notAvailable(write: Write) {
  write({ type: 'http.head', status: 404, headers: { 'Content-Type': 'application/json' } });
  write({ type: 'http.data', chunk: '{"error":"not_available"}' });
}

// The plugin answers at once, or names a stream. A long answer is polled from
// the plugin and written as it grows, with keepalives so no proxy times out.
export async function streamAgentApi(action: Action, request: IngressRequest, write: Write, signal: AbortSignal, interval = 1000) {
  const reply = await action('agentApi', { request });
  write({ type: 'http.head', status: reply.status, headers: reply.headers });
  if (typeof reply.body === 'string' && reply.body) write({ type: 'http.data', chunk: reply.body });
  if (!reply.stream) return;
  let cursor = 0, quiet = Date.now();
  try {
    while (!signal.aborted) {
      const next = await action('agentApiPoll', { stream: reply.stream, cursor });
      for (const chunk of next.chunks || []) write({ type: 'http.data', chunk });
      cursor = next.cursor;
      if (next.chunks?.length) quiet = Date.now();
      if (next.done) return;
      if (Date.now() - quiet > 15000) { write({ type: 'http.data', chunk: reply.keepalive ?? ': keepalive\n\n' }); quiet = Date.now(); }
      await pause(interval, signal);
    }
  } finally {
    if (signal.aborted) await action('agentApiCancel', { stream: reply.stream }).catch(() => {});
  }
}
