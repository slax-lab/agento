// The API server interrupts a live run when its SSE consumer disconnects.
// Keep the reader with the connection even if the user switches tabs.
export type HermesRun = { id:string; prompt:string; reply:string; controller:AbortController; failure?:string };

export async function readHermes(response:Response, run:HermesRun, changed:()=>void, accepted:()=>void) {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
    throw Error('Hermes 未返回会话事件流，HTTP ' + response.status);
  const decoder = new TextDecoder();
  let buffer = '', started = false;
  for await (const bytes of response.body as any) {
    buffer += decoder.decode(bytes,{stream:true});
    if (buffer.length > 16*1024*1024) throw Error('Hermes 事件过大');
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop()!;
    for (const raw of events) {
      const lines = raw.split(/\r?\n/);
      const name = lines.find(s => s.startsWith('event:'))?.slice(6).trim();
      const data = lines.filter(s=>s.startsWith('data:')).map(s=>s.slice(5)).join('\n');
      if (!name || !data) continue;
      const event = JSON.parse(data);
      if (name === 'run.started') {
        started = true;
        run.id = event.run_id || run.id;
        accepted();
      } else if (name === 'assistant.delta' && typeof event.delta === 'string') {
        run.reply += event.delta;
      } else if (name === 'assistant.completed') {
        if (typeof event.content === 'string') run.reply = event.content;
      } else if (name === 'error' || name === 'run.failed') throw Error('Hermes 执行失败');
      else if (name === 'done' && started) return;
      else continue;
      changed();
    }
  }
  throw Error('Hermes 事件流已断开，请核对主机上的会话');
}
