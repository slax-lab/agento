import type { HubSnapshot } from '@agento/core/hub';

// Notify on transitions only. A new login or another page of old results isn't an event.
export function alertBody(old: HubSnapshot, next: HubSnapshot) {
  const previous = new Map(old.sessions.map(row => [row.id, row]));
  const ready = new Set(next.devices.filter(d => d.status === 'online' && !d.reconnecting && d.access === 'ready').map(d => d.id));
  let done = false, failed = false;
  for (const s of next.sessions) {
    const before = previous.get(s.id);
    if (!before || s.cached || !ready.has(s.deviceId)) continue;
    if (s.needsAttention && !before.needsAttention) return '有任务等你回答或审批';
    if (!s.isRunning && !s.needsAttention && (before.isRunning || (s.unread && s.completionId && before.completionId !== s.completionId))) {
      done = true; failed ||= !!s.completionFailed;
    }
  }
  return failed ? '有任务执行失败' : done ? '有任务已完成' : '';
}
