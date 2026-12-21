import type { AppStream } from './stdio';

export const codexPlaceholder = 'Codex 会话';

// thread/started includes internal work that thread/list normally omits. A fork
// has its own timeline even if it shares sessionId and cwd with another thread.
export function listedCodexThread(t: any): boolean {
  return (
    typeof t?.id === 'string' &&
    !!t.id &&
    !t.ephemeral &&
    !t.attachedToThreadId &&
    !t.parentThreadId &&
    !t.source?.subAgent &&
    !t.source?.subagent &&
    t.threadSource !== 'subagent' &&
    t.threadSource !== 'guardian_review'
  );
}

export function codexName(t: any) {
  return (
    (typeof t.name === 'string' && t.name.trim()) ||
    (typeof t.title === 'string' && t.title.trim()) ||
    undefined
  );
}

// Only the legacy index needs this repair. A partial page or timeout is never
// evidence of deletion. Do not resume, subscribe or acquire the writer.
export async function inspectCodexThread(stream: AppStream, id: string) {
  try {
    const { thread } = await stream.rpc('thread/read', { threadId: id, includeTurns: false }, 5000);
    if (stream.isClosed || thread?.id !== id) return;
    return listedCodexThread(thread) ? { title: codexName(thread) } : { absent: true };
  } catch (e) {
    if (
      !stream.isClosed &&
      e instanceof Error &&
      'code' in e &&
      e.code === -32600 &&
      (e.message === 'thread not loaded: ' + id || e.message === 'thread not found: ' + id)
    )
      return { absent: true };
  }
}

// A resumed conversation can have multiple rollout files, including on
// different list pages. The older files describe the same thread, not an
// idle transition, a rename, a receipt or an independent conversation.
export function currentThreads(rows: any[]) {
  const selected = new Map<string, any>();
  for (const t of rows) {
    if (!listedCodexThread(t)) continue;
    const prior = selected.get(t.id);
    if (
      !prior ||
      t.updatedAt > prior.updatedAt ||
      (t.updatedAt === prior.updatedAt && t.status?.type === 'active' && prior.status?.type !== 'active')
    )
      selected.set(t.id, t);
  }
  return [...selected.values()];
}
