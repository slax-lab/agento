import { GitHub, githubIdentity, githubSettings, githubRead } from './github.mjs';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Board } from './store.mjs';
import { Feishu, identity, groups, settings } from './feishu.mjs';
import { launch, bind, fail, catalog, track } from './runner.mjs';
export const inject = ['connection', 'sessionController', 'workspaceRegistry', 'llm', 'agents'];
export function apply(ctx) {
  const dir = fileURLToPath(new URL('./.kanban/', ctx.baseUrl));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const b = new Board(join(dir, 'board.sqlite'));
  const fs = new Feishu(b);
  const gh = new GitHub(b);
  const life = new AbortController();
  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const c of b.active()) {
        if (life.signal.aborted) return;
        await track(ctx, b, c, AbortSignal.any([life.signal, AbortSignal.timeout(12000)]));
      }
    } catch (e) {
      ctx.logger.warn('Kanban: ' + e.message);
    } finally {
      busy = false;
    }
  }, 5000);
  ctx.effect(() => () => {
    clearInterval(timer);
    life.abort();
    fs.stop();
    gh.stop();
    b.db.close();
  });
  async function command(v) {
    switch (v.action) {
      case 'list':
        return { ...(v.revision === b.revision ? {} : b.snapshot()), status: { ...fs.status, ...gh.status } };
      case 'edit':
        return b.edit(v);
      case 'move':
        return b.tx(() => {
          const c = b.card(v.id, v.rev);
          if (c.run?.live) throw Error('请先等待执行结束或停止跟踪');
          b.move(c, v.stage);
        });
      case 'detach':
        return b.tx(() => {
          const c = b.card(v.id, v.rev);
          if (c.run?.live) {
            c.run.live = false;
            c.run.status = '已停止跟踪';
            b.save(c, '已停止跟踪，原对话不受影响');
          }
        });
      case 'history':
        return b.history(v.id);
      case 'catalog':
        return catalog(ctx);
      case 'launch':
        return launch(ctx, b, v);
      case 'bind':
        return bind(b, v.id, v.key, v.sid);
      case 'failed':
        return fail(b, v.id, v.key);
      case 'groups':
        return groups(settings({ profile: v.profile }).profile);
      case 'sync':
        return fs.sync?.();
      case 'dismiss':
        return b.tx(() =>
          b.run("UPDATE sends SET status='dismissed' WHERE id=? AND status IN ('error','check')", v.id),
        );
      case 'retry':
        return b.tx(() =>
          b.run(
            "UPDATE sends SET status='waiting' WHERE id=? AND status IN ('error','check') AND NOT EXISTS(SELECT 1 FROM sends s WHERE s.card=sends.card AND s.id>sends.id)",
            v.id,
          ),
        );
      case 'githubSync':
        return gh.sync?.();
      case 'githubSettings': {
        const cfg = githubSettings(v);
        if (cfg.enabled)
          Object.assign(cfg, await githubIdentity((path) => githubRead(path, {}, life.signal)));
        b.tx(() => b.set('github', cfg));
        gh.restart();
        return;
      }
      case 'settings': {
        const cfg = settings(v);
        if (cfg.enabled) {
          const { account, user } = await identity(cfg.profile, life.signal);
          if (cfg.tasks && !user) throw Error('请先运行 lark-cli auth login');
          cfg.account = account;
        }
        b.tx(() => {
          b.set('feishu', cfg);
          b.run(
            "UPDATE sends SET status='check', error='配置已修改，请核对回写' WHERE status IN ('waiting','sending')",
          );
        });
        fs.restart();
        return;
      }
      default:
        throw Error('未知看板操作');
    }
  }
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: '/api/connect-kanban',
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        try {
          if (!request.headers.get('content-type')?.startsWith('application/json'))
            throw Error('请求格式错误');
          return Response.json(
            { ok: true, value: await command(await request.json()) },
            { headers: { 'cache-control': 'no-store' } },
          );
        } catch (e) {
          return Response.json({ ok: false, error: { message: e.message } });
        }
      },
    }),
  );
}
