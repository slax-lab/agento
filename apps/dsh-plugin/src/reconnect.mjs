// A live chat subscription takes precedence over the independent device feed.
// New drafts only have a device feed. Never block DSH or another agent's input.
export function reconnectReason(origin, waiting) {
  if (!origin || origin.local || !['codex', 'kimi', 'relay'].includes(origin.provider)) return;
  if (waiting ?? (origin.reconnecting || origin.online === false)) return origin.device + ' 设备重连中';
}

// DSH has a single native composer block per session. Release only our block,
// including on pane switches, plugin reload or when a different plugin takes over.
export function blockComposer(blocks, id, reason) {
  if (!blocks || !reason) return;
  const store = blocks.storeFor(id);
  if (store.getSnapshot()) return;
  const own = { reason: '连接恢复后可发送' };
  blocks.set(id, own);
  return () => {
    if (store.getSnapshot() === own) blocks.set(id, undefined);
  };
}
