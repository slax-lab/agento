// A refresh reads the host's complete, access-filtered catalog. DSH coalesces
// in-flight reads, so a change during a pull needs one trailing refresh.
export function watchCatalog(ctx) {
  let timer, pulling = false, dirty = false, closed = false;
  const schedule = () => {
    if (closed || typeof ctx.sessions.refresh !== 'function') return;
    dirty = true;
    if (pulling || timer) return;
    timer = setTimeout(async () => {
      timer = undefined;
      dirty = false;
      pulling = true;
      try {
        const pending = ctx.sessions.list.getSnapshot().phase === 'pending';
        await ctx.sessions.refresh();
        if (pending && !closed) await ctx.sessions.refresh();
      } catch (error) {
        if (!closed) console.warn('Agent Connect: failed to refresh sessions', error);
      } finally {
        pulling = false;
        if (dirty) schedule();
      }
    }, 32);
  };
  ctx.remote.$on('api-session/added', s => {
    if (s.sessionId.startsWith('session-kanban-') ||
      (s.sessionId.startsWith('agent-connect-') && s.projections?.values?.agentConnectBatch)) schedule();
  });
  ctx.remote.$on('api-session/removed', id => {
    if (id.startsWith('agent-connect-')) schedule();
  });
  ctx.effect(() => () => {
    closed = true;
    clearTimeout(timer);
  });
}

// DSH can reconnect the gateway before a hot-reloaded plugin registers its
// HTTP routes. Check one read-only route before fanning out to open tabs.
// The session list remains the source of truth for which bindings survive.
export function reconnect(ctx, sidebar, ready, delays = [400, 800, 1600, 3200]) {
  let timer, controller;
  function cancel() {
    clearTimeout(timer);
    controller?.abort();
  }
  ctx.on('connection/reset', () => {
    cancel();
    controller = new AbortController();
    const { signal } = controller;
    function schedule(index) {
      timer = setTimeout(async () => {
        try {
          await sidebar(signal);
        } catch {
          if (!signal.aborted && index + 1 < delays.length) schedule(index + 1);
          return;
        }
        if (!signal.aborted) ready();
      }, delays[index]);
    }
    schedule(0);
  });
  ctx.effect(() => cancel);
}
