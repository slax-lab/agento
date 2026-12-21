import type { Session } from '@agento/core/kimi';

// One snapshot at subscription, then coalesced changes per authorised target.
// Never diff opaque relay IDs on the sharing machine.
export class DesktopIndex {
  private subscriptions = new Map<
    string,
    {
      peer: string;
      device: string;
      read: () => Promise<Session[]>;
      previous: Map<string, string>;
      timer?: ReturnType<typeof setTimeout>;
      pending?: boolean;
      again?: boolean;
    }
  >();
  constructor(private push: (peer: string, device: string, items: Session[], removed: string[]) => void) {}
  subscribe(peer: string, device: string, read: () => Promise<Session[]>, items: Session[]) {
    this.remove(peer, device);
    this.subscriptions.set(JSON.stringify([peer, device]), {
      peer,
      device,
      read,
      previous: this.index(items),
    });
  }
  private index(items: Session[]) {
    return new Map(items.map((row) => [row.id, JSON.stringify(row)]));
  }
  remove(peer: string, device?: string) {
    for (const [key, s] of this.subscriptions)
      if (s.peer === peer && (!device || s.device === device)) {
        clearTimeout(s.timer);
        this.subscriptions.delete(key);
      }
  }
  notify(device?: string, exclude?: string) {
    for (const [key, s] of this.subscriptions) {
      if (s.device === exclude || (device && device !== s.device) || s.timer) continue;
      if (s.pending) {
        s.again = true;
        continue;
      }
      s.timer = setTimeout(async () => {
        s.timer = undefined;
        s.pending = true;
        try {
          const rows = await s.read();
          if (this.subscriptions.get(key) !== s) return;
          const next = this.index(rows);
          const changed = rows.filter((row) => next.get(row.id) !== s.previous.get(row.id));
          const removed = [...s.previous.keys()].filter((id) => !next.has(id));
          if (changed.length || removed.length) this.push(s.peer, s.device, changed, removed);
          s.previous = next;
        } catch {
          /* Discovery retries after reconnect. Never clear an offline list. */
        } finally {
          s.pending = false;
          if (s.again) {
            s.again = false;
            this.notify(s.device);
          }
        }
      }, 180);
      s.timer.unref();
    }
  }
}
