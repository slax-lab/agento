import { hostname } from 'node:os';
import { Buffer } from 'node:buffer';
import { open, realpath, stat } from 'node:fs/promises';
import { basename, join, sep } from 'node:path';

// A second local app-server reports notLoaded and synthesizes "interrupted"
// even while the owner is writing. Only use native lifecycle records here.
// Messages, commands and attachments still come exclusively from app-server.
export class LocalCodexActivity {
  matches(name: string) {
    const normalized = (v: string) => v.toLowerCase().replace(/\.local\.?$/, '');
    return !!name && normalized(name) === normalized(hostname());
  }
  private cache = new Map<string, { path: string; offset: number; turn?: string }>();
  async read(home: string, thread: { id: string; path?: string }) {
    const { id, path } = thread;
    if (
      !home ||
      !path ||
      !/^[\da-f-]{36}$/i.test(id) ||
      !basename(path).includes(id) ||
      !path.endsWith('.jsonl') ||
      !path.startsWith(join(home, 'sessions') + sep)
    )
      return;
    try {
      await stat(join(home, 'thread-writer-locks', id + '.lock'));
      const actual = await realpath(path);
      if (!actual.startsWith((await realpath(join(home, 'sessions'))) + sep)) return;
      const file = await open(actual, 'r');
      try {
        const { size, mtimeMs } = await file.stat();
        const last = this.cache.get(id);
        const prior = last?.path === actual && last.offset <= size ? last : undefined;
        const floor = Math.max(prior?.offset ?? 0, size - 32 * 1024 * 1024);
        let turn = prior?.turn,
          end = size,
          suffix = '',
          offset = size;
        // Read backwards once, then inspect only bytes appended since last time.
        let incomplete = true;
        scan: while (end > floor) {
          const start = Math.max(floor, end - 65536);
          const buf = Buffer.alloc(end - start);
          const { bytesRead } = await file.read(buf, 0, buf.length, start);
          if (bytesRead !== buf.length) return;
          const lines = (buf.toString('latin1') + suffix).split('\n');
          if (incomplete) {
            offset -= lines.pop()!.length;
            if (!lines.length) {
              end = start;
              continue;
            }
            incomplete = false;
          }
          suffix = lines.shift()!.slice(0, 65536);
          if (start === floor && floor === (prior?.offset ?? 0)) lines.unshift(suffix);
          for (const line of lines.reverse()) {
            // The final answer in task_complete can be larger than a read block.
            // Check only the structured prefix, never a substring in user text.
            const type =
              /^\{"timestamp":"[^"]+",(?:"ordinal":\d+,)?"type":"event_msg","payload":\{"type":"(task_started|task_complete|turn_aborted)"/.exec(
                line,
              )?.[1];
            if (!type) continue;
            turn = type === 'task_started' ? JSON.parse(line).payload.turn_id : undefined;
            break scan;
          }
          end = start;
        }
        if (this.cache.size >= 128) this.cache.delete(this.cache.keys().next().value!);
        this.cache.set(id, { path: actual, offset, turn });
        if (turn && Date.now() - mtimeMs < 30 * 60 * 1000) return { turn, offset };
      } finally {
        await file.close();
      }
    } catch {
      /* Old host, unloaded session, or a file rotated during the read. */
    }
  }
}
