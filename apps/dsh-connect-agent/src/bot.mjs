import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { hasAccess, inboxScopes } from './inbox.mjs';
import { botGrants } from './bot-checks.mjs';
import { call, env, identity } from './feishu.mjs';

export async function profiles(signal) {
  const rows = await call('', ['profile', 'list'], signal);
  if (!Array.isArray(rows)) throw Error('请更新 lark-cli 后重试');
  return rows.map(({ name, appId }) => ({ name, appId }));
}

// auth status --verify checks identity. auth scopes lists user grants on some CLI
// versions, so read the published app's tenant scopes with the bot identity.
export async function inspectBot(profile, appId, signal, request = call) {
  if (!/^cli_[\w-]{1,100}$/.test(appId)) return {};
  const read = async (path, params) => {
    try {
      return await request(
        profile,
        [
          'api',
          'GET',
          '/open-apis/application/v6/applications/' + path,
          '--params',
          JSON.stringify({ lang: 'zh_cn', ...params }),
          '--as',
          'bot',
        ],
        signal,
      );
    } catch {
      signal.throwIfAborted();
      return null;
    }
  };
  const versions = await read(appId + '/app_versions', { page_size: 2 });
  if (Array.isArray(versions?.items)) {
    const live = versions.items.find((v) => v?.status === 1 && v.publish_time);
    if (live) return botGrants(live.scopes, live.event_infos);
    if (versions.has_more === false) return { unpublished: true };
  }
  // Some custom apps can read their own scopes but not the version history.
  const info = await read('me', {});
  if (info?.app?.app_id !== appId) return {};
  return botGrants(info.app.scopes);
}

export async function verifyBot(profile, signal) {
  const { appId, name, brand } = await identity(profile, signal, true);
  return { appId, name, brand, grants: await inspectBot(profile, appId, signal) };
}

// The non-interactive CLI prints the registration URL on its own stderr line.
// Keep the short-lived link out of board snapshots, diagnostics and storage.
function link(line) {
  if (typeof line !== 'string') return;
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
  constructor(start = spawn, verify = verifyBot, status = identity) {
    this.status = status;
    this.spawn = start;
    this.verify = verify;
  }
  async login(cfg, signal) {
    if (this.current?.pending) throw Error('已有授权进行中，请完成或取消');
    const scopes = inboxScopes(cfg);
    if (!scopes.length) throw Error('请先选择个人收件内容');
    const { profile } = cfg;
    const prior = await this.status(profile, signal, 'user');
    signal.throwIfAborted();
    if (hasAccess(prior, cfg)) return { authorized: true, name: prior.userName };
    if (this.current?.pending) throw Error('已有授权进行中，请完成或取消');
    const args = [
      ...(profile ? ['--profile', profile] : []),
      'auth',
      'login',
      '--json',
      '--scope',
      scopes.join(' '),
    ];
    const child = this.spawn('lark-cli', args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
    const id = randomUUID(),
      life = new AbortController();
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
      clearTimeout(job.timer);
      job.pending = false;
      job.view = { id, ...result };
      job.stop = null;
    };
    const expire = () => {
      const stop = job.stop;
      finish({ error: '二维码已过期，请重新授权' });
      stop?.();
    };
    job.timer = setTimeout(expire, 300000);
    job.timer.unref();
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      if (!job.pending || job.view.url) return;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event?.event !== 'device_authorization') return;
      const url = link(event.verification_uri_complete);
      if (!url) {
        finish({ error: '飞书授权链接无效，请重新授权' });
        child.kill();
        return;
      }
      job.view = { id, url };
      if (event.expires_in > 0 && event.expires_in < 300) {
        clearTimeout(job.timer);
        job.timer = setTimeout(expire, event.expires_in * 1000);
        job.timer.unref();
      }
    });
    child.once('error', () => finish({ error: '无法启动飞书登录，请检查 lark-cli' }));
    child.once('close', async (code) => {
      if (!job.pending) return;
      if (code !== 0) return finish({ error: '授权未完成，请检查应用权限或重新扫码' });
      job.view = { id, verifying: true };
      try {
        const next = await this.status(profile, life.signal, 'user');
        if (next.appId !== prior.appId || !hasAccess(next, cfg)) throw Error();
        finish({ authorized: true, name: next.userName });
      } catch {
        finish({ error: '未获得所选权限，请检查应用配置并重新授权' });
      }
    });
    return { id };
  }
  start({ mode, appId = '', secret = '', personal = false }) {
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
        const bot = personal
          ? await this.status(profile, life.signal)
          : await this.verify(profile, life.signal);
        if (!quick && bot.appId !== appId) throw Error();
        finish({
          profile,
          bot: {
            appId: bot.appId,
            name: bot.name,
            ...(!personal && { grants: bot.grants, brand: bot.brand }),
          },
        });
      } catch {
        finish({ error: '配置已写入 CLI，验证失败。请检查应用凭据、网络与机器人能力，再从列表选择并验证。' });
      }
    });
    return { id };
  }
  /** @returns {{ id: string, authorized?: boolean, name?: string, url?: string, verifying?: boolean, error?: string, profile?: string, bot?: {appId:string,name:string, grants?:Record<string,boolean>} }} */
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
