import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { call, env, identity } from './feishu.mjs';

export async function profiles(signal) {
  const rows = await call('', ['profile', 'list'], signal);
  if (!Array.isArray(rows)) throw Error('请更新 lark-cli 后重试');
  return rows.map(({ name, appId }) => ({ name, appId }));
}

export async function verifyBot(profile, signal) {
  const { appId, name } = await identity(profile, signal, true);
  return { appId, name };
}

// The non-interactive CLI prints the registration URL on its own stderr line.
// Keep the short-lived link out of board snapshots, diagnostics and storage.
function link(line) {
  const raw = line.trim();
  if (!/^https:\/\/\S+$/.test(raw) || !URL.canParse(raw)) return;
  const u = new URL(raw);
  if (
    !u.username &&
    !u.password &&
    !u.port &&
    ['open.feishu.cn', 'open.larksuite.com', 'accounts.feishu.cn', 'accounts.larksuite.com'].includes(
      u.hostname,
    )
  )
    return raw;
}

export class BotSetup {
  constructor(start = spawn, verify = verifyBot) {
    this.spawn = start;
    this.verify = verify;
  }
  start({ mode, appId = '', secret = '' }) {
    if (this.current?.pending) throw Error('正在配置机器人，请先完成或取消');
    const quick = mode === 'quick';
    if (
      !quick &&
      (mode !== 'existing' ||
        !/^cli_[\w-]{1,100}$/.test(appId) ||
        typeof secret !== 'string' ||
        !/^\S{1,512}$/.test(secret))
    )
      throw Error('请填写有效的 App ID 和 App Secret');
    const id = randomUUID();
    const profile = 'agento-' + id.slice(0, 8);
    const args = quick
      ? ['config', 'init', '--new']
      : ['profile', 'add', '--app-id', appId, '--app-secret-stdin'];
    const child = this.spawn('lark-cli', [...args, '--name', profile, '--brand', 'feishu', '--lang', 'zh'], {
      env,
      stdio: ['pipe', 'ignore', 'pipe'],
    });
    const life = new AbortController();
    const job = (this.current = {
      id,
      pending: true,
      view: { id },
      stop: () => {
        life.abort();
        if (child.exitCode == null) child.kill();
      },
    });
    const finish = (result) => {
      if (!job.pending) return;
      clearTimeout(timer);
      job.pending = false;
      job.view = { id, ...result };
      job.stop = null;
    };
    const timer = (job.timer = setTimeout(() => this.cancel(id), 5 * 60 * 1000));
    timer.unref();
    const lines = createInterface({ input: child.stderr });
    lines.on('line', (line) => {
      if (!quick || !job.pending || job.view.url) return;
      const url = link(line);
      if (url) job.view = { id, url };
    });
    child.once('error', () => finish({ error: '无法启动 lark-cli，请先在 DSH 主机安装官方 CLI' }));
    child.stdin.on('error', () => {}); // early exit is reported by close
    child.stdin.end(quick ? undefined : secret + '\n');
    child.once('close', async (code) => {
      if (!job.pending) return;
      if (code !== 0)
        return finish({
          error: quick
            ? '飞书创建未完成，请检查 CLI 版本或重新授权'
            : '添加失败。若应用已配置，请直接从列表选择。',
        });
      job.view = { id, verifying: true };
      try {
        const bot = await this.verify(profile, life.signal);
        if (!quick && bot.appId !== appId) throw Error();
        finish({ profile, bot });
      } catch {
        finish({ error: '配置已写入 CLI，验证失败。请检查应用凭据、网络与机器人能力，再从列表选择并验证。' });
      }
    });
    return { id };
  }
  /** @returns {{ id: string, url?: string, verifying?: boolean, error?: string, profile?: string, bot?: {appId:string,name:string} }} */
  state(id) {
    if (!id || this.current?.id !== id) throw Error('配置已结束，请重新开始');
    return this.current.view;
  }
  cancel(id) {
    const job = this.current;
    if (!job || job.id !== id) return;
    this.current = null;
    job.pending = false;
    clearTimeout(job.timer);
    job.stop?.();
  }
}
