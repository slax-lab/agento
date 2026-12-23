// A card linked to a conversation follows it read-only: it never writes to
// that conversation. The card moves to 进行中 while the conversation works
// and to 待验收 with the new answer once it settles. The first observation
// only sets a baseline, so linking never replays an old answer.
const prefix = 'agent-connect-';
const watched = (c) => c.watch?.sessionId && c.stage !== 'done' && !c.run?.live;

export function localState(records) {
  const events = records.map((r) => r.event).filter(Boolean);
  const start = events.findLastIndex((e) => e.type === 'user/message');
  if (start < 0) return { busy: false, end: null };
  const end = events.slice(start).find((e) => e.type === 'turn/end');
  if (!end) return { busy: true };
  const answer = events
    .slice(start, events.indexOf(end))
    .filter((e) => e.type === 'assistant/message')
    .map((e) =>
      (e.data?.message?.content || [])
        .filter((p) => p.type === 'text' && typeof p.text === 'string')
        .map((p) => p.text)
        .join('\n')
        .trim(),
    )
    .filter(Boolean)
    .at(-1);
  return {
    busy: false,
    end: String(end.seq ?? events.indexOf(end)),
    failed: end.data?.reason?.kind !== 'completed',
    ...(answer && { answer: answer.slice(0, 12000) }),
  };
}

export function applyState(b, id, sid, st) {
  if (!st) return;
  b.tx(() => {
    const c = b.card(id);
    if (!watched(c) || c.watch.sessionId !== sid) return;
    const w = c.watch;
    if (st.busy) {
      if (w.busy && w.end !== undefined) return;
      if (w.end === undefined) w.end = null;
      w.busy = true;
      b.save(c, st.waiting ? '关联对话等待回答' : '关联对话开始处理');
      if (['inbox', 'todo', 'review'].includes(c.stage)) b.move(c, 'active');
      return;
    }
    if (w.end === undefined) {
      w.end = st.end;
      w.busy = false;
      return b.save(c);
    }
    if (st.end === w.end) {
      if (!w.busy) return;
      w.busy = false;
      return b.save(c);
    }
    Object.assign(w, { end: st.end, busy: false, at: Date.now(), failed: !!st.failed, result: st.answer || '' });
    b.save(c, st.failed ? '关联对话未成功结束' : '关联对话已给出结论');
    const next = st.failed ? 'todo' : 'review';
    if (c.stage !== next) b.move(c, next);
    else b.notify(c, next);
  });
}

export function watchSessions(ctx, b, signal) {
  const streams = new Map();
  const due = new Set();
  let timer;
  const warn = (e) => {
    if (!signal.aborted) ctx.logger?.warn('Kanban: ' + e.message);
  };
  async function stateOf(sid) {
    if (sid.startsWith(prefix)) return ctx.get('agentConnect')?.sessionState?.(sid);
    const page = await ctx.sessionController.page(
      { address: { kind: 'session', sessionId: sid }, maxMessages: 4 },
      AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    );
    return localState(page.records);
  }
  async function evaluate(ids) {
    for (const c of b.list().filter(watched)) {
      if (ids && !ids.has(c.watch.sessionId)) continue;
      try {
        applyState(b, c.id, c.watch.sessionId, await stateOf(c.watch.sessionId));
      } catch (e) {
        warn(e);
      }
    }
  }
  // Holding the follow stream keeps the remote transcript live for reads.
  async function follow(sid) {
    const routes = ctx.get('agentConnect')?.session.routes;
    if (!routes?.follow || streams.has(sid)) return;
    const life = new AbortController();
    streams.set(sid, life);
    try {
      const req = { address: { kind: 'session', sessionId: sid }, maxMessages: 4 };
      for await (const frame of routes.follow(null, req, AbortSignal.any([signal, life.signal]))) {
        if (frame.type !== 'event' && frame.type !== 'snapshot') continue;
        due.add(sid);
        timer ??= setTimeout(() => {
          timer = undefined;
          const ids = new Set(due);
          due.clear();
          void evaluate(ids);
        }, 500);
      }
    } catch (e) {
      if (!life.signal.aborted) warn(e);
    } finally {
      if (streams.get(sid) === life) streams.delete(sid);
    }
  }
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    for (const s of streams.values()) s.abort();
  });
  return async function tick() {
    if (signal.aborted) return;
    const ids = new Set(b.list().filter(watched).map((c) => c.watch.sessionId));
    for (const [sid, s] of streams) if (!ids.has(sid)) s.abort();
    for (const sid of ids) if (sid.startsWith(prefix)) void follow(sid);
    await evaluate();
  };
}

// A shared Agent conversation picks up the card it is clearly about: a
// GitHub card whose link appears in the request, or a Feishu card for the
// quoted message or topic root. The Agent already answers in Feishu, so the
// card only tracks progress and never repeats the answer.
export function autoLink(b, { m, text, sessionId, cwd, cfg }) {
  const refs = new Set([m.reply_to, m.parent_id, m.root_id].filter(Boolean));
  const matches = b
    .list()
    .filter(
      (c) =>
        c.stage !== 'done' &&
        !c.run?.live &&
        !c.target?.sessionId &&
        ((c.source?.kind === 'github' && c.source.url && text.includes(c.source.url)) ||
          (c.source?.message && c.source.chat === m.chat_id && refs.has(c.source.message))),
    )
    .slice(0, 3);
  for (const card of matches) {
    const c = b.card(card.id);
    c.target = {
      sessionId,
      deviceId: cfg.deviceId,
      cwd,
      label: cfg.label,
      title: text.split('\n')[0].slice(0, 180),
      watchOnly: true,
    };
    c.watch = { sessionId, quiet: true };
    b.save(c, '已自动关联分身对话');
  }
  return matches.map((c) => c.id);
}
