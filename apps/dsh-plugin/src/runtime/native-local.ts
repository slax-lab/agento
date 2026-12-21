import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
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
