import { inboxSettings, hasAccess, saveInbox, migrateInbox } from './inbox.mjs';
import { BotSetup, profiles, verifyBot } from './bot.mjs';
import { configure, assignShared, bindShared, classifyDM, isolatedAgent } from './sharing.mjs';
import { GitHub, githubIdentity, githubSettings, githubRead } from './github.mjs';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Board } from './store.mjs';
import { Feishu, identity, groups, settings, botSettings } from './feishu.mjs';
import { destinations, editWithTarget, analyze } from './recommend.mjs';
import { launch, bind, fail, catalog, track } from './runner.mjs';
export const inject = [
  'connection',
  'sessionController',
  'workspaceRegistry',
  'remoteAccess',
  'agentDefaultModel',
  'llm',
  'agents',
];
export function apply(ctx) {
  const dir = fileURLToPath(new URL('./.kanban/', ctx.baseUrl));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const b = new Board(join(dir, 'board.sqlite'));
  const agent = () => ctx.get('agentConnect')?.sharedAgent;
  migrateInbox(b);
  const fs = new Feishu(b, agent, false, (input, signal) => classifyDM(ctx, input, signal));
  const personal = new Feishu(b, null, true);
  const setup = new BotSetup();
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
    setup.cancel(setup.current?.id);
    fs.stop();
    personal.stop();
    gh.stop();
    b.db.close();
  });
  async function command(v) {
    switch (v.action) {
      case 'list':
        return {
          ...(v.revision === b.revision ? {} : b.snapshot()),
          status: { ...fs.status, ...personal.status, ...gh.status },
        };
      case 'edit':
        return editWithTarget(ctx, b, v, v.bindShared ? (c) => bindShared(b, c) : undefined);
      case 'destinations':
        return destinations(ctx, b, AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
      case 'analyze':
        return analyze(ctx, b, v, life.signal);
      case 'replyDone':
        return b.replyDone(v.id, v.rev);
      case 'completeTask':
        return b.completeTask(v.id, v.rev);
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
      case 'sharedDevices':
        return (await isolatedAgent(agent()).devices()).map((d) =>
          d.local
            ? {
                ...d,
                projects: [...new Set([...d.projects, ...ctx.workspaceRegistry.list().map((w) => w.path)])],
              }
            : d,
        );
      case 'sharedOptions':
        return isolatedAgent(agent()).options(v);
      case 'assignShared':
        return assignShared(b, v);
      case 'sharing': {
        const cfg = await configure(b, v, agent());
        life.signal.throwIfAborted();
        b.tx(() => b.set('sharing', cfg));
        fs.restart();
        return;
      }
      case 'botProfiles':
        return profiles(life.signal);
      case 'botStart':
        return setup.start(v);
      case 'botState':
        return setup.state(v.id);
      case 'botCancel':
        return setup.cancel(v.id);
      case 'botVerify':
        return verifyBot(settings({ profile: v.profile }).profile, life.signal);
      case 'groups':
        return groups(settings({ profile: v.profile }).profile);
      case 'sync':
        return personal.sync?.();
      case 'inboxLogin':
        return setup.login(
          inboxSettings({ ...v, enabled: true }, settings({ profile: v.profile }).profile),
          life.signal,
        );
      case 'inboxSettings': {
        const cfg = await prepareInbox(v, life.signal);
        b.tx(() => saveInbox(b, cfg));
        personal.restart();
        return;
      }
      case 'dismiss':
        return b.tx(() => {
          const item = b.q(
            "UPDATE sends SET status='dismissed' WHERE id=? AND status IN ('error','check') RETURNING kind,card",
            v.id,
          )[0];
          if (item?.kind === 'create') {
            const c = b.card(item.card);
            delete c.creation;
            b.save(c, '已取消飞书任务关联，请核对飞书中的创建结果');
          }
        });
      case 'retry':
        return b.tx(() =>
          b.run(
            "UPDATE sends SET status='waiting' WHERE id=? AND status IN ('error','check') AND NOT EXISTS(SELECT 1 FROM sends s WHERE s.card=sends.card AND s.kind=sends.kind AND s.id>sends.id)",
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
        const prior = b.setting('feishu');
        const cfg = botSettings(prior, v);
        if (cfg.enabled && !v.enabled && prior.account) {
          // Disabling one source must still work when the CLI is offline.
          Object.assign(cfg, {
            account: prior.account,
            appAccount: prior.appAccount,
            botName: prior.botName,
          });
        } else if (cfg.enabled) {
          const { account, appAccount, name } = await identity(
            cfg.profile,
            life.signal,
            cfg.dm || !!cfg.groups.length,
          );
          cfg.botName = name;
          if (
            prior.enabled &&
            prior.profile === cfg.profile &&
            prior.appAccount &&
            prior.appAccount !== appAccount
          )
            throw Error('机器人身份已变化，请先停用原数据源并重新绑定');
          cfg.appAccount = appAccount;
          cfg.account =
            prior.profile === cfg.profile && (prior.appAccount === appAccount || prior.account === account)
              ? prior.account
              : appAccount;
        }
        life.signal.throwIfAborted();
        if (JSON.stringify(prior) !== JSON.stringify(b.setting('feishu')))
          throw Error('数据源已更新，请重新打开设置');
        b.tx(() => {
          const shared = b.setting('sharing');
          if (
            shared.account &&
            (!cfg.enabled || !cfg.dm || shared.profile !== cfg.profile || shared.account !== cfg.account)
          )
            b.set('sharing', {
              ...(cfg.enabled && (shared.account !== cfg.account || shared.profile !== cfg.profile)
                ? {}
                : shared),
              enabled: false,
              revision: crypto.randomUUID(),
            });
          b.set('feishu', cfg);
          if (!cfg.enabled || cfg.dm !== prior.dm || cfg.account !== prior.account)
            b.run(
              "UPDATE sends SET status='check', error='配置已修改，请核对回写' WHERE kind='message' AND status IN ('waiting','sending')",
            );
        });
        fs.updateBot(cfg);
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

async function prepareInbox(v, signal) {
  const cfg = inboxSettings(v, settings({ profile: v.profile }).profile);
  if (cfg.enabled) {
    const id = await identity(cfg.profile, signal);
    signal.throwIfAborted();
    if (!hasAccess(id, cfg)) throw Error('请重新授权个人收件箱');
    cfg.account = id.account;
    cfg.name = id.userName;
  }
  return cfg;
}
