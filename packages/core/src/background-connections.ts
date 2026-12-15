import type { ChatAgent } from './agent';
import type { HubDevice } from './hub';
import type { Frame } from './kimi';

// Device subscriptions carry lifecycle events and reconnect even when no chat
// is selected. They never resume a thread or fetch conversation history.
export class BackgroundConnections {
  private entries = new Map<string, { stop?: () => void; status: string; check?: ReturnType<typeof setTimeout> }>();
  constructor(private client: (device: HubDevice) => ChatAgent,
    private frame: (device: HubDevice, frame: Frame) => void,
    private connected?: (device: HubDevice) => void,
    private recheck?: () => void,
    private link?: (device: HubDevice, connected: boolean) => void) {}
  reconcile(devices: HubDevice[]) {
    const ready = devices.filter(d => ['codex', 'kimi'].includes(d.provider) && d.access === 'ready' && d.status === 'online');
    const allowed = new Set(ready.map(d => d.id));
    for (const [id, entry] of this.entries) if (!allowed.has(id)) { this.entries.delete(id); clearTimeout(entry.check); entry.stop?.(); }
    for (const device of ready) {
      if (this.entries.has(device.id)) continue;
      const entry = { status: '正在连接', stop: undefined as (() => void) | undefined, check: undefined as ReturnType<typeof setTimeout> | undefined };
      this.entries.set(device.id, entry);
      this.link?.(device, false);
      entry.stop = this.client(device).watch(device.remoteId, undefined,
        frame => { if (this.entries.get(device.id) === entry) this.frame(device, frame); },
        status => {
          if (this.entries.get(device.id) !== entry) return;
          const wasReady = entry.status === '已连接';
          entry.status = status;
          // The device stream gates new drafts. An existing conversation has
          // its own subscription and can recover independently.
          if (wasReady !== (status === '已连接')) this.link?.(device, !wasReady);
          if (status === '已连接') {
            clearTimeout(entry.check);
            if (!wasReady) this.connected?.(device);
          } else if (wasReady && this.recheck) {
            entry.check = setTimeout(this.recheck, 4000);
          }
        });
    }
  }
  snapshot() { return [...this.entries].map(([id, e]) => ({ id, status: e.status })); }
  closeAll() { this.reconcile([]); }
}
