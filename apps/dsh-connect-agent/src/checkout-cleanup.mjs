import { workspaces } from './workspaces.mjs';

// A direct run keeps its checkout so follow-ups in the same conversation
// continue there. Release it once nothing points at it, or once that
// conversation has been idle for a while. Agento removes a tree only when it
// is product-made, unused and has no uncommitted or unpushed work. A refused
// tree is retried later and the conversation keeps it until then.
export const idleMs = 30 * 60000;
export const retryMs = 6 * 3600000;

// Feishu topics and API conversations (including aliases for the same chat)
// all reserve a checkout until the session is idle.
function channels(b, session) {
  return b.q(
    "SELECT key, body FROM settings WHERE key GLOB 'shared/*' AND json_extract(body,'$.sessionId')=? ORDER BY key",
    session,
  );
}
// Several shares can use one device. Kimi checks each tree's repository, so a
// wrong guess is refused rather than removing the wrong tree.
function rootsFor(b, device) {
  const seen = new Map();
  for (const { config } of b.shares())
    if (config.deviceId === device && config.cwd) {
      const roots = [config.cwd, ...(config.additionalDirs || [])];
      seen.set(JSON.stringify(roots), roots);
    }
  return [...seen.values()];
}

export async function cleanCheckouts(b, agent, signal, now = Date.now()) {
  if (!agent?.releaseCheckout) return [];
  const notes = b.setting('checkoutCleanup');
  const done = [];
  for (const row of b.q('SELECT device, cwd, session FROM shared_checkouts')) {
    signal.throwIfAborted();
    const note = notes[row.session];
    if (note && now - note.at < retryMs) continue;
    const users = channels(b, row.session);
    const saved = users.map((c) => JSON.parse(c.body)).find((v) => v.cwd === row.cwd);
    const additionalDirs = saved?.additionalDirs || [];
    const target = {
      deviceId: row.device, sessionId: row.session, cwd: row.cwd, additionalDirs,
      idleMs: users.length ? idleMs : 0,
    };
    // A device can host multiple shares. New API conversations record the
    // original projects, so changes to the current settings cannot redirect cleanup.
    const candidates = (saved?.roots ? [saved.roots] : rootsFor(b, row.device)).filter(
      (r) => !additionalDirs.length || r.length === additionalDirs.length + 1,
    );
    if (!candidates.length) continue;
    try {
      if (users.length && !(await agent.releaseCheckout({ ...target, roots: candidates[0], check: true })))
        continue;
    } catch (e) {
      notes[row.session] = { at: now, error: String(e.message).slice(0, 200) };
      continue;
    }
    signal.throwIfAborted();
    // Detach first. A message arriving now starts a new conversation instead
    // of resuming in a directory that is about to be removed.
    const detached = b.tx(() => {
      // A follow-up may have replaced the binding while the device checked idle time.
      if (users.length && JSON.stringify(channels(b, row.session)) !== JSON.stringify(users)) return false;
      b.run('DELETE FROM shared_checkouts WHERE session=?', row.session);
      for (const c of users) b.run('DELETE FROM settings WHERE key=?', c.key);
      return true;
    });
    if (!detached) continue;
    let error = '';
    for (const roots of candidates) {
      try {
        if (await agent.releaseCheckout({ ...target, roots })) {
          error = '';
          break;
        }
        error = '会话仍在运行';
      } catch (e) {
        error = String(e.message || '清理失败').slice(0, 200);
      }
    }
    if (!error) {
      delete notes[row.session];
      done.push(row.cwd);
      continue;
    }
    // Restore the conversation unless someone already started a new one.
    b.tx(() => {
      if (!b.q('SELECT 1 FROM shared_checkouts WHERE device=? AND cwd=?', row.device, row.cwd).length)
        b.run('INSERT OR IGNORE INTO shared_checkouts(device,cwd,session) VALUES(?,?,?)', row.device, row.cwd, row.session);
      for (const c of users) b.run('INSERT OR IGNORE INTO settings(key,body) VALUES(?,?)', c.key, c.body);
    });
    notes[row.session] = { at: now, error };
  }
  const live = new Set(b.q('SELECT session FROM shared_checkouts').map((r) => r.session));
  for (const id of Object.keys(notes)) if (!live.has(id)) delete notes[id];
  b.tx(() => b.set('checkoutCleanup', notes));
  return done;
}

// An automatic task that ran in its own worktree releases it once accepted.
export async function cleanTaskCheckouts(ctx, b, signal, remove) {
  for (const c of b.list()) {
    signal.throwIfAborted();
    const run = c.run;
    if (c.stage !== 'done' || !run?.roots || run.cleaned || run.live || !run.cwd) continue;
    if (run.cleanAt && Date.now() - run.cleanAt < retryMs) continue;
    let note;
    try {
      if (run.deviceId) {
        const agent = ctx.get('agentConnect')?.sharedAgent;
        if (!agent?.releaseCheckout) continue;
        const ok = await agent.releaseCheckout({
          deviceId: run.deviceId,
          sessionId: run.sessionId,
          cwd: run.cwd,
          additionalDirs: run.additionalDirs || [],
          roots: run.roots,
        });
        if (!ok) continue;
      } else {
        const matching = workspaces(ctx).filter((w) => w.path === run.cwd);
        if (matching.length > 1 || (matching.length && run.workspaceId && matching[0].id !== run.workspaceId))
          throw Error('其他工作区正在使用此目录');
        await remove(run.roots, [run.cwd, ...(run.additionalDirs || [])]);
        const ws = matching[0];
        if (ws && workspaces(ctx).some((w) => w.id === ws.id && w.path === run.cwd))
          await ctx.workspaceRegistry.delete(ws.id);
      }
      note = '已清理独立工作树';
    } catch (e) {
      note = '工作树未清理 · ' + String(e.message || '').slice(0, 120);
    }
    b.tx(() => {
      const fresh = b.card(c.id);
      if (fresh.run?.key !== run.key) return;
      if (note === '已清理独立工作树') fresh.run.cleaned = true;
      else fresh.run.cleanAt = Date.now();
      b.save(fresh, note);
    });
  }
}
