import { track } from './runner.mjs';

// The board needs durable turn boundaries, never tool output, images or reasoning.
// Hold the provider's follow stream open even when its sidebar row is hidden.
export function followRuns(ctx, board, signal) {
  const runs = new Map();
  let control,
    queued = false;
  const warn = (e) => {
    if (!signal.aborted) ctx.logger.warn('Kanban: ' + e.message);
  };
  function stop(job) {
    runs.delete(job.id);
    clearTimeout(job.timer);
    job.life.abort();
  }
  function refresh(job, delay = 80) {
    if (job.life.signal.aborted) return;
    job.dirty = true;
    if (job.reading || job.timer) return;
    job.timer = setTimeout(async () => {
      job.timer = undefined;
      if (job.life.signal.aborted) return;
      job.dirty = false;
      job.reading = true;
      try {
        const c = board.card(job.id);
        if (!c.run?.live || c.run.key !== job.key || c.run.sessionId !== job.sid) return stop(job);
        // Reuse the subscription snapshot. A timeout or an unavailable stream
        // requires a fresh check before deciding whether this turn is ours.
        const due = c.run.automatic && c.run.minutes && Date.now() - c.run.at >= c.run.minutes * 60000;
        const state =
          !due && job.page ? { records: job.page.records.slice(), pending: job.pending } : undefined;
        await track(ctx, board, c, AbortSignal.any([job.life.signal, AbortSignal.timeout(12000)]), state);
      } catch (e) {
        warn(e);
      } finally {
        job.reading = false;
        if (job.dirty) refresh(job);
      }
    }, delay);
  }
  async function stream(job) {
    const bridge = ctx.get('agentConnect')?.session.routes;
    if (!bridge?.follow || job.stream) return;
    const sessionId = job.sid;
    const handle = (job.stream = new AbortController());
    const active = AbortSignal.any([job.life.signal, handle.signal]);
    const opening = setTimeout(() => handle.abort(), 12000);
    try {
      const req = { address: { kind: 'session', sessionId }, maxMessages: 16 };
      for await (const frame of bridge.follow(null, req, active)) {
        if (active.aborted) break;
        if (frame.type === 'snapshot') {
          clearTimeout(opening);
          job.pending = frame.projections?.values?.agentConnectPending;
          job.page = { records: frame.records.filter(relevant).map(compact), cursor: frame.cursor };
          refresh(job);
        } else if (frame.type === 'event' && job.page) {
          if (frame.event.seq <= job.page.cursor) continue;
          if (frame.event.seq !== job.page.cursor + 1) break;
          job.page.cursor = frame.event.seq;
          if (!relevant(frame)) continue;
          job.page.records.push(compact(frame));
          if (job.page.records.length > 4096) break;
          refresh(job);
        }
      }
    } catch (e) {
      if (!active.aborted) warn(e);
    } finally {
      clearTimeout(opening);
      handle.abort();
      job.stream = job.page = undefined;
      if (!job.life.signal.aborted) refresh(job, 250);
    }
  }
  // The DSH control stream publishes approvals independently from history.
  async function projections() {
    const bridge = ctx.get('agentConnect')?.session.routes;
    if (control || !bridge?.control || !ctx.sessionController?.control) return;
    const scope = (control = new AbortController());
    try {
      for await (const f of bridge.control(
        ctx.sessionController.control.bind(ctx.sessionController),
        scope.signal,
      )) {
        if (scope.signal.aborted) break;
        if (f.type !== 'projection') continue;
        const pending = f.changes.find((c) => c.key === 'agentConnectPending');
        if (!pending) continue;
        for (const job of runs.values())
          if (job.remote && job.sid === f.sessionId) {
            job.pending = pending.val;
            refresh(job);
          }
      }
    } catch (e) {
      if (!scope.signal.aborted) warn(e);
    } finally {
      if (control === scope) control = undefined;
    }
  }
  function sync(tick = false) {
    if (signal.aborted) return;
    const cards = board.active().filter((c) => !c.run.shared);
    const keep = new Set(cards.map((c) => c.id));
    for (const job of runs.values()) if (!keep.has(job.id)) stop(job);
    let remote = false;
    for (const { id, run } of cards) {
      let job = runs.get(id);
      if (
        job &&
        (job.key !== run.key || job.sid !== run.sessionId || job.preparing !== (run.status === '准备派发'))
      ) {
        stop(job);
        job = undefined;
      }
      const fresh = !job;
      if (!job) {
        job = {
          id,
          sid: run.sessionId,
          key: run.key,
          remote: !!run.deviceId,
          preparing: run.status === '准备派发',
          life: new AbortController(),
        };
        runs.set(id, job);
      }
      if (job.remote && !job.preparing) {
        remote = true;
        if ((fresh || tick) && !job.stream) void stream(job);
      }
      if ((tick && (!job.stream || job.page || !job.remote)) || (fresh && !job.stream)) refresh(job);
    }
    if (!remote) {
      control?.abort();
      control = undefined;
    } else void projections();
  }
  const schedule = () => {
    if (queued || signal.aborted) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      try {
        sync();
      } catch (e) {
        warn(e);
      }
    });
  };
  const unlisten = board.subscribe(schedule);
  ctx.on(
    'session/event',
    (session, event) => {
      for (const job of runs.values())
        if (!job.remote && job.sid === session.id && event.type !== 'assistant-stream') refresh(job);
    },
    { global: true },
  );
  signal.addEventListener(
    'abort',
    () => {
      unlisten();
      control?.abort();
      for (const job of runs.values()) stop(job);
    },
    { once: true },
  );
  sync();
  return () => sync(true);
}
function relevant(record) {
  return ['turn/start', 'user/message', 'step/start', 'assistant/message', 'turn/end'].includes(
    record.event?.type,
  );
}

function compact({ event: { type, data } }) {
  if (type === 'user/message')
    return {
      event: {
        type,
        data: {
          source: { rpcId: data.source?.rpcId },
          content: data.content
            ?.filter((p) => p.type === 'text')
            .map((p) => ({ type: 'text', text: p.text.slice(0, 180) })),
        },
      },
    };
  if (type === 'assistant/message') {
    const text = data.message?.content
      ?.filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
      .slice(0, 12000);
    return { event: { type, data: { message: { content: text ? [{ type: 'text', text }] : [] } } } };
  }
  return { event: { type, data: type === 'turn/end' ? { reason: { kind: data.reason?.kind } } : {} } };
}
