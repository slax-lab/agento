import type { IngressFrame, IngressRequest } from '@agento/transport/host';

type Write = (frame: Omit<IngressFrame, 'id'>) => void;
type Action = (method: string, input: any) => Promise<any>;

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
  });
}

export function notAvailable(write: Write) {
  write({ type: 'http.head', status: 404, headers: { 'Content-Type': 'application/json' } });
  write({ type: 'http.data', chunk: '{"error":"not_available"}' });
}

// The plugin answers at once, or names a stream. A long answer is polled from
// the plugin and written as it grows, with keepalives so no proxy times out.
export async function streamAgentApi(action: Action, request: IngressRequest, write: Write, signal: AbortSignal, interval = 300) {
  if (signal.aborted) return;
  const reply = await action('agentApi', { request });
  let finished = false;
  try {
    if (signal.aborted) return;
    write({ type: 'http.head', status: reply.status, headers: reply.headers });
    if (typeof reply.body === 'string' && reply.body) write({ type: 'http.data', chunk: reply.body });
    if (!reply.stream) return;
    let cursor = 0, quiet = Date.now();
    while (!signal.aborted) {
      const next = await action('agentApiPoll', { stream: reply.stream, cursor });
      if (signal.aborted) return;
      // Losing the plugin during a reload must not look like a complete answer.
      if (next?.error || !Array.isArray(next?.chunks) || !Number.isSafeInteger(next.cursor) || next.cursor < cursor)
        throw Error('共享 Agent 响应已中断');
      for (const chunk of next.chunks) write({ type: 'http.data', chunk });
      if (next.done) {
        finished = true;
        return;
      }
      cursor = next.cursor;
      if (next.chunks.length) quiet = Date.now();
      if (Date.now() - quiet > 15000) {
        write({ type: 'http.data', chunk: reply.keepalive ?? ': keepalive\n\n' });
        quiet = Date.now();
      }
      await pause(interval, signal);
    }
  } finally {
    if (reply.stream && !finished) {
      // The in-process plugin can return synchronously, including on cancel.
      try { await action('agentApiCancel', { stream: reply.stream }); } catch { /* plugin disconnected */ }
    }
  }
}
