import { taskChats } from './visibility.mjs';
import { scheduleCommand } from '../../../packages/dsh-config/src/schedules.mjs';
import { boardAutomation, registerBoardConfig } from './config.mjs';
import {phoneBoard} from './phone.mjs';
import { configure, previewRules } from './automation.mjs';
import { inboxSettings, hasAccess, saveInbox, migrateInbox } from './inbox.mjs';
import { BotSetup, profiles, verifyBot } from './bot.mjs';
import { saveShare, removeShare, assertAvailable, invalidateBotReplies } from './shares.mjs';
import { recoverShared, assignShared, bindShared, isolatedAgent } from './sharing.mjs';
import { GitHub, githubIdentity, githubSettings, githubRead } from './github.mjs';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Board } from './store.mjs';
import { Feishu, identity, groups, settings, botSettings } from './feishu.mjs';
import { destinations, editWithTarget, analyze } from './recommend.mjs';
import { followRuns } from './tracking.mjs';
import { cleanCheckouts, cleanTaskCheckouts } from './checkout-cleanup.mjs';
import { watchSessions } from './watching.mjs';
import { agentApi, apiSettings, manageApi } from './agent-api.mjs';
import { runBoardTool, registerBoardTool, linkedTo, boardTool as boardToolSchema } from './board-tool.mjs';
import { removeCheckouts } from './checkouts.mjs';
import { launch, bind, fail, catalog, runAutomation, newChat } from './runner.mjs';
import { workspaces } from './workspaces.mjs';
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
  ctx.inject(['agentConnect'], scope => {
    scope.agentConnect.recordDelegated?.(b.generatedSessions());
    if(scope.agentConnect.registerBoard)scope.effect(()=>scope.agentConnect.registerBoard(input=>phoneBoard(ctx,b,input)));
  });
  migrateInbox(b);
  const start = (id) => new Feishu(b, agent, false, id);
  const bots = new Map(b.shares().map(({ id }) => [id, start(id)]));
  const fs = bots.get('');
  const personal = new Feishu(b, null, true);
  const setup = new BotSetup();
  const gh = new GitHub(b);
  const life = new AbortController();
  const refreshRuns = followRuns(ctx,b,life.signal);
  const refreshWatches = watchSessions(ctx, b, life.signal);
  let busy = false,
    cleaning = false,
    cleaned = 0;
  // Worktree removal can take a while; never block run tracking on it.
  const cleanup = async () => {
    if (cleaning || Date.now() - cleaned < 300000) return;
    cleaning = true;
    cleaned = Date.now();
    try {
      await cleanCheckouts(b, agent(), life.signal);
      await cleanTaskCheckouts(ctx, b, life.signal, removeCheckouts);
    } catch (e) {
      if (!life.signal.aborted) ctx.logger.warn('Kanban: ' + e.message);
    } finally {
      cleaning = false;
    }
  };
  const timer = setInterval(async () => {
    void cleanup();
    if (busy) return;
    busy = true;
    try {
      refreshRuns();
      await refreshWatches();
      if (!life.signal.aborted) await runAutomation(ctx,b,life.signal);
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
    for (const bot of bots.values()) bot.stop();
    personal.stop();
    gh.stop();
    b.db.close();
  });
  const config=registerBoardConfig(ctx,b,v=>command(v,life.signal));
  registerBoardTool(ctx, (v) => command(v, life.signal));
  const boardTool = (args, caller) =>
    runBoardTool(b, args, caller, { linkTask: personal.linkTask && ((p) => personal.linkTask(p)) });
  ctx.inject(['agentConnect'],scope=>{
    if(scope.agentConnect.registerBoardManager)scope.effect(()=>scope.agentConnect.registerBoardManager({
      config, automation:(action,p)=>boardAutomation(b,v=>command(v,life.signal),action,p),
      boardTool,
      boardToolSchema,
    }));
  });
  // External agents reach the shared Agent through the Agento relay.
  const api = agentApi(b, { agent, signal: life.signal });
  let apiHandle,
    apiHost = null;
  const syncApi = async () => {
    const connect = ctx.get('agentConnect');
    if (apiSettings(b).enabled && !apiHandle?.hostId && connect?.registerAgentApi) {
      apiHandle = await connect.registerAgentApi(api);
      apiHost = apiHandle.hostId;
    } else if (!apiSettings(b).enabled && apiHandle) {
      apiHandle.dispose();
      apiHandle = undefined;
      apiHost = null;
    }
  };
  const apiState = (extra = {}) => {
    const base = apiHost && 'https://agent-connect-api.lixapi.cn/v1/agents/' + apiHost;
    return {
      ...extra,
      available: !!ctx.get('agentConnect')?.registerAgentApi,
      ...(base && { mcp: base + '/mcp', openai: base + '/openai/v1' }),
    };
  };
  ctx.inject(['agentConnect'], (scope) => {
    void syncApi().catch(() => {});
    scope.effect(() => () => {
      apiHandle?.dispose();
      apiHandle = undefined;
      apiHost = null;
    });
  });
  async function conversations(signal) {
    // Task numbers are local to a board. Only deduplicate by session identity.
    const chats = new Map();
    for (const c of b.list()) {
      for (const {id, label} of taskChats(c)) {
        if (!chats.has(id)) chats.set(id, { id, label, title:c.title, number:'K-' + c.id, running:!!(c.run?.live && c.run.sessionId === id) });
      }
    }
    for (const row of await ctx.get('agentConnect')?.taskSessions?.(signal) || [])
      if (!chats.has(row.id)) chats.set(row.id, row);
    return [...chats.values()];
  }
  async function command(v, signal) {
    switch (v.action) {
      case 'manageAutomation': {
        if(!v.peer && v.operation!=='hosts')return scheduleCommand(ctx,v.operation,v.input||{});
        const api=ctx.get('agentConnect');
        if(!api?.manageAutomation){
          if(v.operation==='hosts')return [];
          throw Error('请安装或更新 Agento 以管理其他电脑');
        }
        return api.manageAutomation({...v.input,peer:v.peer,action:v.operation});
      }
      case 'batchUpdate':
        if (v.enabled !== undefined) {
          if (typeof v.enabled !== 'boolean') throw Error('无效的显示设置');
          b.tx(() => b.set('interface', {...b.setting('interface'), hideBatchUpdate:!v.enabled}));
        }
        return !b.setting('interface').hideBatchUpdate;
      case 'list':
        if (v.wait && v.revision) await b.wait(v.revision, signal);
        signal.throwIfAborted();
        return {
          waitSupported: b.listeners.size < 64,
          ...(v.revision === b.revision ? {} : b.snapshot()),
          botStatus: Object.fromEntries([...bots].map(([id, bot]) => [id, bot.status])),
          status: { ...fs.status, ...personal.status, ...gh.status },
        };
      case 'edit': {
        const id = await editWithTarget(ctx, b, v, v.bindShared ? (c) => bindShared(b, c) : undefined);
        return v.returnCard ? b.card(id) : id;
      }
      case 'taskChats':
        return conversations(signal);
      case 'revealChat': {
        const linked = v.id ? taskChats(b.card(v.id)) : await conversations(signal);
        if (!linked.some(chat => chat.id === v.sessionId)) throw Error('对话关联已变化，请刷新任务');
        await ctx.get('agentConnect')?.revealSession?.(v.sessionId, signal);
        return true;
      }
      case 'destinations':
        return destinations(ctx, b, AbortSignal.any([life.signal, AbortSignal.timeout(8000)]));
      case 'analyze':
        return analyze(ctx, b, v, life.signal);
      case 'replyDone':
        return b.replyDone(v.id, v.rev);
      case 'sendReply':
        return b.sendReply(v.id, v.rev, v.text);
      case 'boardTool':
        return boardTool(v.args, v.caller);
      case 'agentApi': {
        const result = manageApi(b, v);
        if (v.op === 'enable' || v.op === 'list') await syncApi();
        return apiState(result);
      }
      case 'sessionTasks': {
        if (typeof v.sessionId !== 'string' || !v.sessionId) throw Error('请选择对话');
        const cards = b.list();
        return {
          cards: cards.filter((c) => linkedTo(c, v.sessionId)),
          others: cards
            .filter((c) => c.stage !== 'done' && !c.run?.live && !linkedTo(c, v.sessionId))
            .slice(0, 50)
            .map(({ id, rev, title }) => ({ id, rev, title })),
          outgoing: b.snapshot().outgoing,
        };
      }
      case 'linkSession': {
        // Link a card to the open conversation from its side panel.
        const sessionId = v.target?.sessionId;
        if (typeof sessionId !== 'string' || !sessionId) throw Error('请选择对话');
        const items = await destinations(ctx, b);
        const match = items.find((x) => x.sessionId === sessionId);
        if (!match) throw Error('该对话已不可用');
        if (v.id) {
          const c = b.card(v.id, v.rev);
          if (c.run?.live) throw Error('任务正在执行，请先停止跟踪');
          b.edit({ ...c }, match);
          return b.card(v.id);
        }
        const id = b.edit({ title: v.title, description: v.description || '', stage: 'todo' }, match);
        return b.card(id);
      }
      case 'newChat':
        return newChat(ctx, b, v);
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
      case 'taskCatalog':
        if (!personal.catalog) throw Error('请先开启飞书任务读写');
        return personal.catalog(v);
      case 'refreshTask':
        if (!personal.refreshTask) throw Error('请先连接个人收件箱');
        return personal.refreshTask(v);
      case 'history':
        return b.history(v.id);
      case 'catalog':
        return catalog(ctx);
      case 'previewRules':
        return previewRules(b,b.card(v.id,v.rev));
      case 'moveRule':
      case 'setConcurrency':
      case 'editRule':
      case 'addRule':
      case 'toggleRule':
      case 'removeRule':
      case 'queueOne':
      case 'cancelAuto':
        return configure(ctx,b,v);
      case 'launch':
        return launch(ctx, b, v);
      case 'bind':
        return bind(b, v.id, v.key, v.sid);
      case 'failed':
        return fail(b, v.id, v.key);
      case 'sharedDevices':
        return (await isolatedAgent(agent()).devices(v.refresh === true)).map((d) => ({
          ...d,
          multiProject: !!agent()?.multiProject,
          ...(d.local && {
            projects: [...new Set([...d.projects, ...workspaces(ctx).map((w) => w.path)])],
          }),
        }));
      case 'sharedOptions':
        return isolatedAgent(agent()).options(v);
      case 'assignShared':
        return assignShared(b, v);
      case 'sharing': {
        const id = await saveShare(b, v, agent(), life.signal);
        if (bots.has(id)) bots.get(id).restart();
        else bots.set(id, start(id));
        return;
      }
      case 'removeShare': {
        removeShare(b, v);
        if (!v.shareId) fs.restart();
        else {
          bots.get(v.shareId)?.stop();
          bots.delete(v.shareId);
          recoverShared(b, v.shareId);
        }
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
        assertAvailable(b, '', cfg);
        b.tx(() => {
          const shared = b.setting('sharing');
          if (
            shared.enabled &&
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
            invalidateBotReplies(b, '');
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
            { ok: true, value: await command(await request.json(), request.signal ? AbortSignal.any([life.signal, request.signal]) : life.signal) },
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
