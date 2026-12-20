import { qwenRecords } from '@agento/core/qwen-controls';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdir, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '@agento/core/kimi';
import { platform } from './platform';

// Only accept the loopback listener printed by this child. Never persist its password.
export async function serveOpenCode(exit: () => void) {
  const { local } = platform(),
    { path, args, env } = local.launch('opencode', []);
  const token = randomBytes(32).toString('hex');
  const child = spawn(path, args, {
    cwd: local.home,
    env: { ...env, OPENCODE_SERVER_PASSWORD: token, OPENCODE_SERVER_USERNAME: 'opencode' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.once('exit', exit);
  try {
    const url = await new Promise<string>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(Error('OpenCode 本机服务未启动，请检查版本和端口'));
      };
      const timer = setTimeout(fail, 20000);
      child.once('error', fail).once('exit', fail);
      for (const stream of [child.stdout, child.stderr]) {
        let tail = '';
        stream.on('data', (chunk) => {
          tail = (tail + chunk).slice(-2048);
          const match = tail.match(/opencode server listening on (http:\/\/127\.0\.0\.1:\d+)\s/i);
          if (match) {
            clearTimeout(timer);
            resolve(match[1]);
          }
        });
      }
    });
    return { url, token, close: () => child.kill() };
  } catch (error) {
    child.kill();
    throw error;
  }
}

// Qwen's project index uses JSONL, not the SDK's wire message format.
export function qwenHistory(home: () => string) {
  const paths = new Map<string, string>();
  const cache = new Map<string, { stamp: string; row: Session }>();
  async function read(path: string, preview = false) {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || (!preview && stat.size > 64 * 1024 * 1024))
        throw Error('Qwen 会话文件不可用或超过 64 MB');
      const buffer = Buffer.alloc(Math.min(stat.size, preview ? 65536 : stat.size));
      await file.read(buffer, 0, buffer.length, 0);
      return buffer
        .toString()
        .split('\n')
        .flatMap((line) => {
          try {
            return [JSON.parse(line)];
          } catch {
            return [];
          }
        });
    } finally {
      await file.close();
    }
  }
  return {
    async sessions() {
      const root = join(home(), '.qwen', 'projects'),
        rows: Session[] = [];
      const dirs = await readdir(root, { withFileTypes: true }).catch((e) => {
        if (e.code === 'ENOENT') return [];
        throw e;
      });
      for (const dir of dirs) {
        if (!dir.isDirectory()) continue;
        const chats = join(root, dir.name, 'chats');
        const { lstat } = await import('node:fs/promises');
        if (!(await lstat(chats).catch(() => null))?.isDirectory()) continue;
        for (const name of await readdir(chats)) {
          if (!/^[\da-f-]{36}\.jsonl$/i.test(name)) continue;
          const path = join(chats, name),
            id = name.slice(0, -6);
          try {
            const st = await lstat(path);
            if (!st.isFile()) continue;
            const stamp = st.size + ':' + st.mtimeMs;
            if (cache.get(path)?.stamp !== stamp) {
              const data = qwenRecords(await read(path, true), id);
              const first = data.find(
                (x) => x?.type === 'user' && x.sessionId === id && x.cwd?.startsWith('/'),
              );
              if (!first) continue;
              const title =
                first.message?.parts?.find((p: any) => p.text)?.text?.slice(0, 100) || 'Qwen Code';
              cache.set(path, {
                stamp,
                row: { id, title, cwd: first.cwd, updated_at: st.mtime.toISOString() },
              });
            }
            paths.set(id, path);
            rows.push(cache.get(path)!.row);
          } catch {
            /* an individual file may disappear during a refresh */
          }
        }
      }
      return rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    },
    async history(id: string) {
      const path = paths.get(id);
      if (!path) return [];
      return qwenRecords(await read(path), id).map((m) => ({
        ...m,
        type: m.type === 'model' ? 'assistant' : m.type,
        message: {
          content:
            m.message?.content ??
            (m.message?.parts || []).map((p: any) =>
              p.functionCall
                ? { type: 'tool_use', ...p.functionCall, input: p.functionCall.args }
                : p.functionResponse
                  ? {
                      type: 'tool_result',
                      tool_use_id: p.functionResponse.id,
                      content: p.functionResponse.response,
                    }
                  : p.thought
                    ? { type: 'thinking', thinking: p.text }
                    : { type: 'text', text: p.text },
            ),
        },
      }));
    },
  };
}
