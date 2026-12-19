import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { KimiClient, type Runtime, type Socket } from '@agento/core/kimi';
import { connectSocket, http } from './net.mjs';

type Launch = () => { path: string; args: string[]; env: NodeJS.ProcessEnv; cwd: string };
type Endpoint = { origin: string; token: string };

// Only the private child may supply the loopback port. Its ephemeral key
// never goes through preferences, the renderer or the remote OAuth flow.
export function localKimi(available: () => Promise<boolean>, launch: Launch) {
  let pending: Promise<Endpoint> | undefined, child: ChildProcess | undefined;
  const sockets = new Set<any>();
  const stop = () => {
    const cp = child;
    child = pending = undefined;
    for (const ws of sockets) ws.terminate();
    if (cp && cp.exitCode === null) cp.kill();
  };
  function start() {
    if (pending) return pending;
    const { path, args, cwd, env } = launch();
    const cp = (child = spawn(path, args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] }));
    pending = new Promise<Endpoint>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        if (cp === child) stop();
        reject(Error('本机 Kimi Web 启动失败，请确认 kimi web 支持 --json'));
      };
      const timer = setTimeout(fail, 15000);
      let line = '';
      cp.once('error', fail).once('exit', fail);
      cp.stdout.setEncoding('utf8').on('data', function read(chunk: string) {
        line += chunk;
        if (line.length > 16384) return fail();
        if (!line.includes('\n')) return;
        cp.stdout.off('data', read);
        try {
          const { origin, token } = JSON.parse(line.split('\n')[0]);
          if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(origin) || typeof token !== 'string' || !token)
            return fail();
          clearTimeout(timer);
          resolve({ origin, token });
        } catch {
          fail();
        }
      });
    });
    return pending;
  }
  const signal = new AbortController().signal;
  const io: Runtime = {
    uuid: randomUUID,
    load: async () => null,
    save: async () => {},
    local: start,
    request: (url, options) => http('http', { url, options }, signal, true) as any,
    binary: (url, headers) => http('binaryHTTP', { url, headers }, signal, true) as any,
    socket: (url, token) =>
      connectSocket(url, { Authorization: 'Bearer ' + token }, false, sockets, true) as unknown as Socket,
  };
  return Object.assign(new KimiClient(io), {
    restore: available,
    suspend: stop,
    async devices() {
      if (!(await available())) {
        stop();
        return { devices: [] };
      }
      await start();
      return { devices: [{ device_id: 'localhost', alias: '本机 · Kimi Code', status: 'online' }] };
    },
  });
}
