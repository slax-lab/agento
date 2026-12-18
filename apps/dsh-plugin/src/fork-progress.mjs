// DSH creates a child, calls onCreated, then attempts a separate title update.
// A failure in that last operation must never make the user repeat the fork.
export function trackFork(original, open, publish, choose) {
  const pending = new Map();
  return (request) => {
    if (
      (!choose && !request.sessionId?.startsWith('agent-connect-')) ||
      !request.sessionId ||
      request.origin === 'side'
    )
      return original(request);
    const key = JSON.stringify([request.sessionId, request.atSeq]);
    if (pending.has(key)) return pending.get(key);
    let child, opening, warning;
    // The native chat footer opens the returned id itself. The sidebar
    // doesn't, so navigate as soon as the child exists, before renaming.
    const openSidebar = (id) => {
      if (request.atSeq !== undefined || opening) return;
      opening = Promise.resolve()
        .then(() => open(id))
        .catch((error) => {
          warning = '分叉已创建，未能自动打开，请从会话列表进入。' + (error?.message || '');
        });
    };
    const job = Promise.resolve()
      .then(async () => {
        const target = choose && (await choose(request));
        if (target === null) throw new DOMException('已取消分叉', 'AbortError');
        if (!target && !request.sessionId.startsWith('agent-connect-')) return original(request);
        publish({ key, message: '正在创建分叉…' });
        try {
          if (target) {
            child = target.id;
            openSidebar(child);
          } else
            child = await original({
              ...request,
              onCreated(id) {
                child = id;
                publish({ key, message: '已创建分叉，正在同步会话…' });
                openSidebar(id);
                request.onCreated?.(id);
              },
            });
        } catch (error) {
          const detail = error?.rpcError?.message || error?.message || String(error);
          if (!child) {
            publish({ key, message: '分叉未完成。' + detail, error: true });
            throw error;
          }
          warning ||= detail.startsWith('fork child rename failed')
            ? '分叉已创建，标题未能自动更新。'
            : '分叉已创建，后续操作失败。' + detail;
        }
        openSidebar(child);
        await opening;
        publish(
          warning ? { key, message: warning, error: true } : { key, message: '已创建分叉', done: true },
        );
        return child;
      })
      .finally(() => pending.delete(key));
    pending.set(key, job);
    return job;
  };
}
