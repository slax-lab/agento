import { isSessionWrite, sessionWrites } from './runtime/desktop-actions';
import { requireWritable } from '@agento/core/presence';
import { NativeDesktop } from './runtime/desktop-dsh';
import { sharing, releaseWorktree, releaseSession } from './runtime/sharing';
import { recentWork } from './agent-activity.mjs';
import { desktopActivity, activityRequest } from './runtime/desktop-activity';
import { agentProfile, projectOptions } from '@agento/core/agent-profiles';
import { workspaceRoots } from '@agento/core/project-folders';
import {
  phoneBridge,desktops,desktopHost,wantsDispatch,
  aiTool,
  cachedOptions,
  canLead,
  deviceModels,
  permissionsFor,
  clients,
  command,
  dshPending,
  dshSettings,
  interactionState,
  dshTasks,
  dshWait,
  hub,
  open,
  pool,
  releaseIdleReader,
  readableError,
} from './runtime/service';
import { init, platformCall, emit } from './runtime/platform';
import type { CachedConversation } from '@agento/core/conversation-pool';
import { predictionKey } from './enhancements.mjs';
import { PromptPrediction } from './prompt-prediction';
import { ChatSync } from '@agento/transport/sync';
import { emptyConversation, type Frame, type KimiClient } from '@agento/core/kimi';
import { usesNativeCLI, localAgentIDs } from '@agento/core/local-launch';

import { codexDeliveryPath } from '@agento/core/artifacts';
import { canRewind } from '@agento/core/session-controls';
import { sessionMetadata } from '@agento/core/hub';
import { activity } from '@agento/core/activity';
import {
  asyncReply,
  approvalFor,
  approvalIdentity,
  decisionFor,
  questionReply,
  validateModel,
} from './controls';

function features(key: string) {
  const row = hub.session(key),
    device = hub.device(row.deviceId);
  if (device.access !== 'ready' && !device.offlineCache) throw Error('该设备尚未配对');
  const entry = pool.get(key);
  const caps = entry?.capabilities;
  const cached = cachedOptions(device.id);
  const early = device.provider.startsWith('kimi') ? (clients[device.provider] as KimiClient).cachedModels(device.remoteId) : undefined;
  const sessionCatalog = agentProfile(row).sessionCatalog && entry?.loaded;
  const models = sessionCatalog || caps?.models.length ? caps?.models || [] : early || cached?.models || [];
  return {
    provider: row.provider,
    compact: !!(entry?.client.compact && caps?.compact && !device.browseOnly && !caps.readOnly),
    compacting: !!entry?.conversation.compacting,
    prediction: watches.get(key)?.prediction.value,
    canLead: !caps?.readOnly && (caps?.canLead || dshSettings(key).bound) && device.access === 'ready' && device.status === 'online' && !device.reconnecting,
    online: device.status === 'online',
    reconnecting: !caps?.readOnly && (device.status !== 'online' || !!device.reconnecting || !entry?.loaded || entry.status !== '已连接'),
    readOnly: caps?.readOnly,
    permissions: sessionCatalog ? caps?.permissions : caps?.permissions ?? cached?.permissions,
    permission: entry?.conversation.permission,
    nativeWriter: caps?.nativeWriter || row.provider.startsWith('kimi') || clients[row.provider].canQueue?.(device.remoteId,row.remoteId),
    nativeQueue: row.provider.startsWith('codex') || caps?.nativeQueue,
    rollback: !!(device.status === 'online' && entry?.loaded && entry.status === '已连接' && !caps?.readOnly &&
      canRewind(entry.client, entry.device, entry.session, entry.capabilities)),
    models,
    ...(caps?.readOnly ? {goal:false} : caps?.goal && {goal:true}),
    workspaceFiles: !!caps?.workspaceFiles,
    workspaceDiff: !!caps?.workspaceDiff && !!row.cwd,
    files: !!caps?.files,
    images: !!caps?.images,
    ...(caps?.audio && {audio:true}),
    model: entry?.conversation.model || cached?.defaults?.model || models.find((m) => m.isDefault)?.id,
    effort: entry?.conversation.effort,
    approvals: [
      ...(entry?.conversation.interactions || []),
      ...dshPending(key),
      ...((row.sourceProvider || row.provider).startsWith('codex')
        ? interactionState.pending(key, entry?.conversation.turns.at(-1))
        : []),
    ]
      .map((f) => approvalFor(row.sourceProvider || row.provider, f))
      .filter(Boolean),
  };
}
// Only explicit desktop operations are accepted by the engine. All lookups
// stay within the selected device, including multi-account Codex routing.
const fileWatches = new Map<string,{key:string; stop:()=>Promise<void>}>();
const archiveUpdates = new Map<string, number>();
async function studio(p: any): Promise<any> {
  const { action, key } = p;
  if (action === 'waitTasks' && p.source && Array.isArray(p.keys)) return dshWait(p.source, p.keys);
  if (action === 'tasks')
    return dshTasks()
      .filter((t) => p.all || !p.source || t.source === p.source || t.taskId === p.source)
      .slice(-120)
      .reverse();
  if (action === 'archives' || action === 'restoreArchive') {
    const device = hub.device(p.deviceId);
    if (device.access !== 'ready' || device.status !== 'online') throw Error('请先连接该设备');
    const client = clients[device.provider];
    if (action === 'archives') {
      if (!client.archivePage) return { rows: [] };
      const version = archiveUpdates.get(device.id);
      const page = await client.archivePage(device.remoteId, p.cursor);
      if (version !== archiveUpdates.get(device.id)) throw Error('归档状态已变更');
      if (page.has_more && !page.next_page_token) throw Error('归档分页不完整');
      const rows = page.items.map((item) => sessionMetadata(device, item));
      hub.dropArchived(device, rows);
      return { rows, cursor: page.has_more ? page.next_page_token : undefined };
    }
    if (!client.unarchive) throw Error('请在原 Agent 客户端中恢复这条对话');
    const result = await client.unarchive(device.remoteId, p.remoteId);
    archiveUpdates.set(device.id, (archiveUpdates.get(device.id) || 0) + 1);
    if (hub.device(device.id).access !== 'ready') throw Error('设备连接已改变');
    return hub.upsert(
      device,
      result || { id: p.remoteId, title: p.title, cwd: p.cwd, updated_at: p.updatedAt },
    );
  }
  if (action === 'canLead') return canLead(key, p.deviceId);
  if (action === 'kimiSetup') {
    if (!['install', 'test', 'remove'].includes(p.op)) throw Error('未知 MCP 操作');
    await command('kimiSetup', { op: p.op, deviceId: p.deviceId });
    return true;
  }
  if (action === 'access') return { ...dshSettings(), ai: await platformCall('aiStatus') };
  if (action === 'accessSave')
    return command('saveSettings', {
      aiAccess: { allowConfig:p.enabled===true && p.config===true, enabled: p.enabled === true, allowTasks: p.enabled === true && p.tasks === true },
    });
  if (action === 'mcpCopy') return command('copyAIConfig', {});
  if (action === 'localGet' || action === 'localSave') {
    if (!localAgentIDs.includes(p.id)) throw Error('未知本机 Agent');
    if (action === 'localSave') {
      if (typeof p.fullAccess !== 'boolean' || typeof p.path !== 'string' || typeof p.args !== 'string' ||
          (p.env !== undefined && typeof p.env !== 'string')) throw Error('本机启动设置无效');
      const path = p.path.trim();
      if (path && !path.startsWith('/')) throw Error('请填写可执行文件绝对路径，或留空自动查找');
      if (path.length > 4096 || p.args.length > 8192 || (p.env?.length ?? 0) > 32768 ||
          [path, p.args, p.env].some(value => value?.includes('\0'))) throw Error('启动设置过长或包含无效字符');
      await command('saveSettings', {
        localAgent: { id: p.id, path, fullAccess: p.fullAccess, extraArgs: p.args, environment: p.env },
      });
    }
    const agent = (await platformCall<any[]>('localCatalog')).find(a => a.id === p.id);
    if (!agent) throw Error('找不到本机 Agent');
    return {
      path: agent.configuredPath, detectedPath: agent.path, fullAccess: agent.fullAccess,
      args: agent.extraArgs, envNames: Object.keys(agent.environment),
    };
  }
  if (action === 'phone') {
    const methods: Record<string, string> = {
      enable: 'relayAutoConnect',
      disable: 'relayDisable',
      pair: 'relayPair',desktopPair:'desktopPair',desktopUpdate:'desktopUpdate',desktopAdd:'desktopAdd',desktopRemove:'desktopRemove',
      revoke: 'relayRevoke',
    };
    if (!Object.hasOwn(methods, p.op)) throw Error('未知手机操作');
    const result = await command(methods[p.op], { deviceId: p.deviceId,deviceIds:p.deviceIds,link:p.link,write:p.write,writeIds:p.writeIds,automation:p.automation,rights:p.rights });
    if (p.op === 'enable' || p.op === 'disable')
      await command('saveSettings', { relayEnabled: p.op === 'enable' });
    return result;
  }
  if (action === 'namedWorkspaces') {
    const d = hub.device(p.deviceId), client = clients[d.provider];
    if (d.access !== 'ready' || d.status !== 'online' || !client.namedWorkspaces)
      throw Error('当前设备不提供命名工作区');
    const rows = await client.namedWorkspaces(d.remoteId);
    const current = hub.device(d.id);
    if (current.access !== 'ready' || current.status !== 'online' || current.remoteId !== d.remoteId)
      throw Error('设备连接已变化，请重试');
    return rows;
  }
  if (action === 'projectFolders') {
    const d = hub.device(p.deviceId);
    if (d.access !== 'ready' || d.status !== 'online') throw Error('设备离线或未配对');
    const client = clients[d.provider];
    if (!projectOptions(d).browse || d.remoteId === 'localhost' || !client.projectFolders)
      throw Error('当前 Agent 不提供远程项目目录');
    const listing = await client.projectFolders(d.remoteId, p.path);
    const current = hub.device(d.id);
    if (current.access !== 'ready' || current.status !== 'online' || current.remoteId !== d.remoteId)
      throw Error('设备连接已变化，请重试');
    return listing;
  }
  if (action === 'options') {
    const d = hub.device(p.deviceId);
    if (d.status !== 'online' || d.access !== 'ready') throw Error('设备离线或未配对');
    if (p.modelsOnly === true && !usesNativeCLI(d.provider)) return { models: await deviceModels(d.id) };
    const choices = await command('deviceOptions', { id: d.id });
    if (d.provider === 'kimi') return { ...choices, dispatch: dshSettings().kimi.some(k => k.id === d.id && k.enabled) };
    return choices;
  }
  if (action === 'permissionOptions') {
    if (typeof p.cwd !== 'string' || p.cwd.length > 4096 || (p.cwd && !p.cwd.startsWith('/')))
      throw Error('请选择项目目录');
    return permissionsFor(p.deviceId, p.cwd);
  }
  const row = hub.session(key),
    device = hub.device(row.deviceId);
  if (action === 'contextFleet') {
    if (device.access !== 'ready' && !device.offlineCache) throw Error('设备未配对');
    const tasks = dshTasks()
      .filter((t) => t.source === key || t.taskId === key)
      .slice(-120);
    const client = clients[row.provider] as any;
    if (device.access !== 'ready' || device.status !== 'online' || !client.terminals || device.browseOnly || agentProfile(device).protocol !== 'codex') return { tasks };
    try {
      // Listing terminals is read-only. Don't open/resume a session to get them.
      const page = await client.terminals(device.remoteId, row.remoteId);
      return { tasks, terminals: page.data, more: !!page.nextCursor };
    } catch {
      return { tasks, note: '暂时无法读取这台设备的后台终端。' };
    }
  }
  if (device.access !== 'ready') throw Error('设备未配对');
  if (action==='watchFile' || action==='unwatchFile') {
    const watch=fileWatches.get(p.id);
    if (action==='unwatchFile') {
      if (watch?.key===key) {fileWatches.delete(p.id);await watch?.stop();}
      return null;
    }
    const client=clients[row.provider];
    if (device.status!=='online' || !client.watchFiles || watch || fileWatches.size>=128 ||
        !row.cwd || row.cwd==='/' || !p.path?.startsWith(row.cwd.replace(/\/$/,'')+'/') || /(^|\/)\.\.(\/|$)/.test(p.path))
      throw Error('该项目无法监听此文件');
    const signal=(closed:boolean)=>emit('dshFile',{id:p.id,closed});
    const stop=await client.watchFiles(device.remoteId,row.cwd,p.path,p.id,()=>signal(false),()=>signal(true),row.remoteId);
    fileWatches.set(p.id,{key,stop});
    return null;
  }
  if (action === 'native') {
    if (device.status !== 'online') throw Error('设备离线');
    const client = clients[row.provider];
    if (!client.native) throw Error('该设备未提供原生会话接口');
    const request = p.request;
    if (request.op === 'enqueue' && row.provider.startsWith('kimi')) {
      if (!request.id || !request.text?.trim()) throw Error('排队消息无效');
      const result = await client.send(device.remoteId,row.remoteId,request.text,request.id);
      hub.userSent(key,Date.now());
      return result;
    }
    const result = await client.native(device.remoteId, row.remoteId, row.cwd, request);
    if (request.op === 'enqueue') hub.userSent(key,Date.now());
    return result;
  }
  if (action === 'directory') {
    const client = clients[row.provider] as any;
    if (device.status !== 'online' || !client.directory) throw Error('设备离线或未提供文件目录');
    return client.directory(device.remoteId, row.cwd, p.path, row.remoteId);
  }
  // Use the subscribed transcript for plan details, including read-only
  // pairs and native DSH. Avoid opening a second reader on the sharing Mac.
  if (row.provider === 'relay' && (!device.nativeHost || action==='job' || action==='child') && (!device.browseOnly || action!=='job') && desktopActivity(action) &&
      !(action === 'activity' && p.section === 'plan' && pool.get(key)?.loaded))
    return desktops.call(device.remoteId, 'activity', { id: row.remoteId, request: activityRequest(p) });
  if (['activity', 'job', 'child'].includes(action)) {
    const e = await pool.ready(open(key)),
      client = clients[row.provider] as any;
    const codex = row.provider === 'codex' || row.provider === 'codex-local';
    if (action === 'activity' && p.section === 'plan') {
      const c = e.conversation;
      const current = c.planTurn ? c.plans?.[c.planTurn] : undefined;
      return {
        children: [], jobs: [], running: c.turns.at(-1)?.status === 'running',
        goal: c.goal, plan: c.plan ?? current?.entries, explanation: current?.explanation,
        recent: row.provider === 'relay' ? recentWork(c) : undefined,
      };
    }
    const { children, jobs } = activity(e.conversation);
    if (action === 'child') {
      if (!children.some((a) => a.id === p.child) || !client.childHistory)
        throw Error('找不到此对话的子 Agent');
      return client.childHistory(device.remoteId, row.remoteId, p.child, p.cursor);
    }
    if (action === 'job') {
      if (p.op !== 'watch' && p.confirm !== p.id) throw Error('请确认任务操作');
      if (codex && p.op === 'stop' && p.id === JSON.stringify([p.process, p.item]) && p.process && p.item)
        return client.terminateTerminal(device.remoteId, row.remoteId, p.process, p.item);
      const job = jobs.find((j) => j.id === p.id);
      if (
        !job ||
        !row.provider.startsWith('kimi') ||
        !job.active ||
        !['watch', 'stop', 'background'].includes(p.op) ||
        (p.op === 'background' && job.background)
      )
        throw Error('任务已变化，请刷新');
      return client.taskCommand(
        device.remoteId,
        row.remoteId,
        { task_id: job.task, agent_id: job.owner },
        p.op,
      );
    }
    let note, cursor;
    if (codex && (!p.section || p.section === 'job')) {
      try {
        const page = await client.terminals(device.remoteId, row.remoteId, p.cursor);
        cursor = page.nextCursor;
        for (const t of page.data)
          jobs.push({
            id: JSON.stringify([t.processId, t.itemId]),
            process: t.processId,
            item: t.itemId,
            kind: 'terminal',
            command: t.command,
            cwd: t.cwd,
            cpu: t.cpuPercent,
            rss: t.rssKb,
            status: 'running',
            active: true,
          });
      } catch (error) {
        // An unloaded thread can still have readable history and a plan. Never
        // resume it just to populate the optional terminal section.
        note = error instanceof Error && /thread not found|thread (?:is )?not loaded/i.test(error.message)
          ? 'Codex 尚未加载此对话，暂时无法查看后台终端。'
          : '后台终端列表暂不可用。' + (error instanceof Error ? error.message : '');
      }
    }
    return {
      children,
      jobs,
      note,
      cursor,
      running: e.conversation.turns.at(-1)?.status === 'running',
      plan: e.conversation.plan,
      plans: e.conversation.plans,
      planTurn: e.conversation.planTurn,
      childPlans: e.conversation.childPlans,
      latest: e.conversation.turns.at(-1)?.turn_id,
      outcome: e.conversation.turns.at(-1)?.outcome,
      turnNumbers: e.conversation.turns.map(t=>t.turn_number).filter(Number.isInteger).reverse(),
      goal: e.conversation.goal,
    };
  }
  if (action === 'parent' && ['codex', 'codex-local'].includes(row.provider))
    return (clients[row.provider] as any).parentHistory(device.remoteId, row.remoteId, p.cursor);
  if (action === 'capabilities') {
    const entry = await pool.ready(open(key));
    const caps = await pool.controls(entry);
    return {
      ...caps,
      ...(!device.browseOnly && entry.client.workspacePermissions && { permissions: await permissionsFor(device.id, row.cwd) }),
      turnNumbers:entry.conversation.turns.map(t=>t.turn_number).filter(Number.isSafeInteger).reverse(),
      latest:entry.conversation.turns.at(-1)?.turn_id,
      proposal:entry.conversation.turns.at(-1)?.items.find(i=>i.type==='plan' && i.status==='ended' && i.text)?.item_id,
      planMode:entry.conversation.planMode,
      swarmMode:entry.conversation.swarm,
      towerMode:entry.conversation.tower,
      actions: (await command('deviceOptions', { id: device.id })).actions,
      deviceId: row.deviceId,
      cwd: row.cwd,
      provider: row.provider, sourceProvider: row.sourceProvider,
      permission: entry.conversation.permission,
      goalValue: entry.conversation.goal,
    };
  }
  if (action === 'goal') {
    const e = await pool.ready(open(key));
    if (!e.client.goal || !(await pool.controls(e)).goal) throw Error('当前 Agent 不支持持续目标');
    return e.client.goal(e.device, e.session, p.objective || undefined);
  }
  if (action === 'handoffPreview' || action === 'mcpStatus') return command(action, { key });
  if (action === 'handoff') return command(action, { key, deviceId: p.deviceId, mode: p.mode, text: p.text });
  if (action === 'artifact') {
    if (p.sessionImage === true) {
      const row = hub.session(key), device = hub.device(row.deviceId);
      const client = clients[row.provider];
      if (device.access !== 'ready' || device.status !== 'online' || !('readSessionImage' in client) ||
          typeof client.readSessionImage !== 'function') throw Error('无法访问会话图片');
      const value = await client.readSessionImage(device.remoteId, row.remoteId, p.path);
      return { ...value, path: p.path };
    }
    return command(action, { key, path: p.path });
  }
  if (action === 'review') return command(action, { key, target: p.target });
  if (action === 'compact') return command(action, { key, instruction: p.text, afterTurn:p.afterTurn });
  if (action === 'rollback' && typeof p.turn === 'string' && typeof p.tail === 'string')
    return command(action, { key, turn: p.turn, tail: p.tail });
  if (action === 'delete' || action === 'archive' || action === 'fork')
    return command('sessionAction', { key, action, value: action === 'fork' ? p.turn : undefined });
  throw Error('未知对话操作');
}

// Older pages live in the DSH projection, outside the pool's live window.
// Retain only the attachment identities from those pages for this watch.
const watches = new Map<string, { close(): void; schedule(): void; option?: string; suggestions: boolean; prediction: PromptPrediction; olderMedia: Map<string, boolean> }>();
const mediaKey = (turn: string, item: string, file: string) => JSON.stringify([turn, item, file]);
async function dispatch(method: string, params: any, recheck?: () => void) {
  if (method === 'studio') return studio(params);
  if (method === 'features') return features(params.key);
  // Host-only operation. Never expose this as a renderer studio action.
  if(method==='releaseWorktree')return releaseWorktree(params);
  if (method === 'releaseSession') return releaseSession(params);
  if (method === 'sharingOptions' || method === 'newWorktree') return sharing(method, params);
  if (method === 'codexFile') {
    const row = hub.session(params.key), device = hub.device(row.deviceId);
    const path = params.path;
    if (row.provider==='relay' && row.sourceProvider==='codex' && codexDeliveryPath(path))
      return desktops.call(device.remoteId,'delivery',{id:row.remoteId,path});
    if (row.provider !== 'codex' || device.provider !== 'codex' || device.status !== 'online' ||
        device.access !== 'ready' || !codexDeliveryPath(path) || !clients.codex.readFile)
      throw Error('无法访问该对话的交付文件');
    // Check every ancestor (including the top-level directory) for links.
    const file = await clients.codex.readFile(device.remoteId, row.remoteId, path, '/' + path.split('/')[1]);
    return { ...file, path };
  }
  if (method === 'kimiAttachment' || method === 'dshAttachment') {
    const row = hub.session(params.key),
      device = hub.device(row.deviceId);
    const turn = pool.get(params.key)?.conversation.turns.find((t) => t.turn_id === params.turn);
    const item = turn?.items.find((i) => i.item_id === params.item && i.type === 'user_message');
    const attachment = item?.attachments?.find((a: any) => a?.file_id === params.fileId);
    const watch = watches.get(params.key);
    const image = attachment ? attachment.kind === 'image' :
      watch?.olderMedia.get(mediaKey(params.turn, params.item, params.fileId));
    if (agentProfile(row).protocol !== (method==='dshAttachment'?'dsh':'kimi') || device.status !== 'online' || device.access !== 'ready' ||
        !watch || image === undefined)
      throw Error('当前对话没有此附件');
    if(row.provider==='deepseek')return (clients.deepseek as import('@agento/core/dsh-remote').DSHRemoteClient).readAttachment(row.remoteId,params.fileId);
    if (row.provider==='relay') return desktops.call(device.remoteId,'attachment',{
      id:row.remoteId,turn:params.turn,item:params.item,fileId:params.fileId
    });
    return (clients[row.provider] as KimiClient).readAttachment(device.remoteId, params.fileId, image ? row.remoteId : undefined);
  }
  if (method === 'approvedDispatch') {
    if (typeof params.source !== 'string' || !params.source || params.source.startsWith('agent-connect-'))
      throw Error('缺少调度来源');
    const { source, ...task } = params;
    return platformCall('mcpBridge', { source: { approved: source }, args: { ...task, action: 'create_task' } });
  }
  if (method === 'dshDispatch') {
    if (params.dispatch && (!params.deviceId || !await canLead(undefined, params.deviceId))) throw Error('所选 Agent 无法连接调度 MCP');
    const device = hub.findDevice(params.deviceId);
    if (device?.reconnecting) throw Error(device.name + ' 设备重连中，消息尚未发送');
    // create_task validates against the selected device before creating anything.
    return aiTool(
      'create_task',
      params,
      true,
      params.source,
      {
        ...(params.workspaceName && {workspaceName:params.workspaceName,workspaceId:params.workspaceId}),
        ...(params.additionalDirs?.length && {workspaceRoots:workspaceRoots(params.cwd, params.additionalDirs)}),
        ...(params.goal && {goal:params.goal}),
        attachments: params.attachments,
        mediaId: params.mediaId,
        model: params.model,
        effort: params.effort,
        permission: params.permission,
      },
      params.dispatch === true,
    );
  }
  if (method === 'index') return { ...hub.snapshot(), folderDevices:hub.removedDevices() };
  if (method === 'localAgent') {
    if (!localAgentIDs.includes(params.id) || typeof params.enabled !== 'boolean')
      throw new Error('无效的本机 Agent');
    return command('saveSettings', { localAgent: { id: params.id, enabled: params.enabled } });
  }
  if (method === 'kimiPredictionStatus') {
    const d = hub.device(params.deviceId);
    if (!['kimi','kimi-local'].includes(d.provider) || d.access !== 'ready' || d.status !== 'online' || d.reconnecting)
      throw Error('请先连接 Kimi Code 设备');
    return (clients[d.provider] as KimiClient).promptPredictionStatus(d.remoteId, params.enable);
  }
  if (method === 'predictions') {
    for (const [key,watch] of watches) {
      if (params.key !== watch.option) continue;
      watch.suggestions = params.enabled;
      const entry = pool.get(key);
      entry?.client.setSuggestions?.(entry.device, entry.session, watch.suggestions);
      if (!params.enabled) { watch.prediction.clear(); watch.schedule(); }
    }
    return null;
  }
  if (method === 'unwatch') {
    watches.get(params.key)?.close();
    watches.delete(params.key);
    releaseIdleReader(params.key);
    return null;
  }
  if (isSessionWrite(method)) {
    const row = hub.session(params.key),
      device = hub.device(row.deviceId);
    if (device.access !== 'ready' || device.status !== 'online') throw new Error('设备离线或尚未配对');
    watches.get(params.key)?.prediction.clear();
    // Forward the original intent before interpreting the receiver's partial transcript.
    // Pick the protocol once. A lost acknowledgement must never trigger a legacy retry.
    if (row.provider === 'relay' && desktops.canForwardWrites(device.remoteId)) {
      requireWritable(device);
      const send = () => desktops.forwardWrite(device.remoteId, row.remoteId, method, params, wantsDispatch(params));
      if (method === 'answer')
        return interactionState.submit(row.id, params.interaction,
          params.interaction.startsWith('async:') && agentProfile(row).protocol === 'codex', send);
      const result = await send();
      if (method === 'send' || method === 'steer') hub.userSent(row.id, params.submittedAt ?? Date.now());
      if (method === 'send') hub.acceptedMessage(row.id, params.text);
      return result;
    }
    const entry = open(params.key);
    if (entry.capabilities.readOnly) throw new Error(entry.capabilities.readOnly);
    if ((method === 'send' || method === 'steer') &&
        (device.reconnecting || !entry.loaded || entry.status !== '已连接')) throw Error(device.name + ' 设备重连中，消息尚未发送');
    if (method === 'send' && params.options && (params.options.plan != null || params.options.mode || params.options.swarm != null ||
      params.options.goal || params.options.skillName || /^\/[\w.:-]+(?:\s|$)/.test(params.text || '')))
      await pool.controls(entry);
    if (method === 'send' && params.options && !params.options.skillName) {
      const name = /^\/([\w.:-]+)(?:\s|$)/.exec(params.text || '')?.[1];
      if (name && (await pool.ready(entry)).capabilities.skills.some((s) => s.name === name))
        params.options.skillName = name;
    }
    if (method === 'send' && params.options?.skillName) {
      const skill = (await pool.ready(entry)).capabilities.skills.find(
        (s) => s.name === params.options.skillName,
      );
      if (!skill) throw Error('所选技能不可用');
      params.options.skill = skill;
    }
    if (method === 'send' && params.options?.model) {
      const models = (await pool.ready(entry)).capabilities.models;
      validateModel(models.length ? models : await deviceModels(hub.session(params.key).deviceId),
        params.options.model, params.options.effort);
    }
    if (method === 'answer') {
      const pending = features(params.key).approvals.find((a) => a?.id === params.interaction);
      if (!pending || approvalIdentity(pending.request) !== params.expected)
        throw Error('审批已过期，请重新查看当前请求');
      const body =
        pending.kind === 'question'
          ? questionReply(pending.request, params.reply)
          : decisionFor(pending, params.decision, params.scope, params.feedback);
      const isAsync =
        pending.id.startsWith('async:') && !!pending.request.asyncTurn && (row.sourceProvider || row.provider).startsWith('codex');
      return interactionState.submit(params.key, pending.id, isAsync, () =>
        isAsync
          ? command('steer', {
              key: params.key,
              text: asyncReply(pending.request, body),
              delegated: true,
              messageId: params.messageId,
              options: { ...params.options, replyTurnId: pending.request.asyncTurn },
            }, recheck)
          : command('answer', { key: params.key, interaction: pending.id, body, expected: params.expected }, recheck),
      );
    }
  }
  if (method !== 'watch' && method !== 'history') return command(method, params, recheck);
  const key = params.key,
    row = hub.session(key),
    device = hub.device(row.deviceId);
  if (device.access !== 'ready' && !(method === 'watch' && device.offlineCache))
    throw new Error('请先完成设备配对');
  const client = clients[row.provider];
  if (method === 'history') {
    const watch = watches.get(key);
    const page = await client.older(device.remoteId, row.remoteId, params.agent, params.ordinal);
    if (['kimi','dsh'].includes(agentProfile(row).protocol) && watch && watches.get(key) === watch) {
      for (const turn of page.turns) for (const item of turn.items) {
        if (item.type !== 'user_message' || !Array.isArray(item.attachments)) continue;
        for (const a of item.attachments.slice(0, 8)) {
          if (typeof a?.file_id === 'string')
            watch.olderMedia.set(mediaKey(turn.turn_id, item.item_id, a.file_id), a.kind === 'image');
        }
      }
    }
    return page;
  }
  watches.get(key)?.close();
  const sync = new ChatSync(true);
  // Kimi won't predict while the just-finished main loop is settling.
  // Codex must request immediately on the existing writer before it detaches.
  const prediction = new PromptPrediction(agentProfile(row).settleMs ?? 0);
  let closed = false,
    timer: ReturnType<typeof setTimeout> | undefined,
    stop: (() => void) | undefined;
  let status = '正在连接',
    conversation = emptyConversation(),
    received = false;
  const close = () => {
    closed = true;
    prediction.clear();
    const entry = pool.get(key);
    entry?.client.setSuggestions?.(entry.device, entry.session, false);
    clearTimeout(timer);
    stop?.();
  };
  const watch = { close, schedule, prediction, option: predictionKey(row), suggestions: params.prediction !== false, olderMedia: new Map() };
  watches.set(key, watch);
  let lastFeatures = '',
    lastStatus = '',
    lastReceived = false,
    lastLive = false;
  function publish() {
    timer = undefined;
    const current = hub.findSession(key);
    if (closed || !current) return;
    const target = hub.findDevice(current.deviceId);
    if (target?.access !== 'ready' && !target?.offlineCache) return;
    const next = features(key),
      signature = JSON.stringify(next);
    const patch = sync.next(conversation);
    // Hydrating a cached transcript is enough to paint it, but its last
    // "running" flag cannot tell us whether the Agent still accepts steering.
    const live = target.status === 'online' && status === '已连接' && pool.get(key)?.loaded === true;
    if (!patch && signature === lastFeatures && lastStatus === status && lastReceived === received && lastLive === live) return;
    lastStatus = status;
    lastReceived = received;
    lastLive = live;
    emit('dshChat', {
      key,
      status,
      received,
      live,
      patch,
      ...(signature !== lastFeatures && { features: next }),
    });
    lastFeatures = signature;
  }
  function schedule() {
    if (!closed && !timer) timer = setTimeout(publish, lastFeatures ? 64 : 12);
  }
  try {
    const cached = pool.get(key)?.conversation.turns.length ? null :
      await platformCall<CachedConversation | null>('conversationCacheRead', { key }).catch(() => null);
    if (closed) return null;
    const current = hub.findDevice(row.deviceId);
    if (!current || (current.access !== 'ready' && !current.offlineCache)) throw Error('请先完成设备配对');
    const memory = pool.get(key)?.conversation;
    const saved = memory?.turns.length ? memory : cached?.conversation;
    if (saved) conversation = { ...saved, interactions: [], error: undefined };
    if (current.status !== 'online' && row.provider !== 'claude') {
      status = current.status !== 'offline' ? '正在核实设备状态' : saved?.turns.length ? '设备离线，正在显示缓存' : '设备离线，尚无本地记录';
      received = true;
      publish();
      return null;
    }
    const entry = open(key);
    entry.client.setSuggestions?.(entry.device, entry.session,watch.suggestions);
    // A cached transcript cannot attest to the active sandbox on a new connection.
    if (cached?.conversation && !entry.loaded && !entry.conversation.turns.length)
      pool.hydrate(key, cached);
    function readPool(frame?: Frame) {
      const entry = pool.get(key);
      if (watch.suggestions) prediction.observe(entry, frame, schedule);
      status = entry?.status || '会话已断开';
      if (entry?.loaded || entry?.conversation.turns.length || entry?.conversation.error) {
        conversation = entry.conversation;
        received = true;
      }
      if (!['正在连接', '已连接'].includes(status)) received = true;
      schedule();
    }
    if (['kimi', 'kimi-local', 'codex', 'codex-local'].includes(current.provider) && !features(key).models.length) {
      // Publish the device catalog independently of history, skills and permissions.
      void deviceModels(current.id).then(schedule, () => {});
    }
    stop = pool.observe(key, readPool);
    readPool();
    return null;
  } catch (error) {
    close();
    if (watches.get(key)?.close === close) watches.delete(key);
    throw error;
  }
}

const commands = new Set([
  'dispatchSetting',
  'forkTo',
  'kimiPredictionStatus',
  'predictions',
  'phoneGroups',
  'boot',
  'index',
  'watch',
  'unwatch',
  'history',
  ...sessionWrites,
  'features',
  'dshDispatch',
  'approvedDispatch',
  'workspaceDiff',
  'quotas',
  'tokenStats',
  'refresh',
  'resumeConnections',
  'more',
  'create',
  'sessionAction',
  'readState',
  'login',
  'desktopLogin',
  'verify',
  'pair',
  'studio',
  'remoteSchedule',
  'desktopAutomation',
  'phoneState', 'pairedComputers',
  'codexFile',
  'setupTaskTools','finishTaskTool','resumeTaskTools',
  'sharingOptions', 'agentIngress',
  'newWorktree','releaseWorktree','releaseSession',
  'kimiAttachment', 'dshAttachment',
  'mapModel',
  'codexAccounts',
  'removedDevices', 'removeDevice', 'restoreDevice',
  'cancelLogin',
  'dshRemoteSave', 'cloudSave', 'cloudProjects',
  'localAgent',
  'shutdown',
]);

export function activate(onEvent: (kind: string, data: any) => void, system: (args: any) => any, phone?: typeof phoneBridge.action) {
  phoneBridge.action = phone;
  desktopHost.native = phone ? new NativeDesktop(input => phone('desktopDSH',input)) : undefined;
  if(desktopHost.native)desktopHost.native.api.onReading=()=>desktopHost.index.notify(JSON.stringify(['deepseek','localhost']));
  desktopHost.automation = phone ? input=>phone('desktopAutomation',input) : undefined;
  desktopHost.sharing = dispatch;
  desktopHost.writeSession = async (method, params, recheck) => {
    // An encrypted desktop reader can be the only viewer on the host.
    if (method !== 'stop') await pool.ready(open(params.key));
    recheck();
    return dispatch(method, params, recheck);
  };
  desktopHost.activity = studio;
  desktopHost.layout = phone ? (keys,native)=>phone('desktopLayout',{keys,native}) : undefined;
  desktopHost.lead = (key,device)=>canLead(key,device,true);
  desktopHost.pending = dshPending;
  const env = init(onEvent, system, command);
  desktopHost.recordedUsage = row => env.usage.session(row);
  let stopping = false;
  return {
    async call(method: string, params: any = {}) {
      if (stopping || !commands.has(method) || method === 'shutdown') throw Error('不支持的操作');
      const p = structuredClone(params);
      try {
        if (method==='studio' && p.action==='recordedUsage') {
          const row=hub.session(p.key);
          const device=hub.device(row.deviceId);
          if(device.access!=='ready')return [];
          if(row.provider==='relay')return desktops.call(device.remoteId,'recordedUsage',{id:row.remoteId});
          return env.usage.session(row);
        }
        if (method === 'tokenStats') return env.usage.stats(p, command, env.flags);
        if (method === 'mapModel') return env.usage.map(p);
        if (method === 'phoneGroups') return phoneBridge.refresh(p);
        if(method==='remoteSchedule'){
          const d=hub.device(p.deviceId);
          if(agentProfile(d).protocol!=='dsh'||d.status!=='online'||d.access!=='ready')throw Error('远程 DSH 未连接');
          if(d.provider==='relay')return desktops.call(d.remoteId,'schedule',{method:p.method,request:p.request});
          return (clients.deepseek as import('@agento/core/dsh-remote').DSHRemoteClient).schedule(d.remoteId,p.method,p.request);
        }
        if(method==='desktopAutomation')return desktops.automation(p.peer,p.input);
        if (method === 'pairedComputers') {
          const { devices = [], connected } = await env.phoneInfo();
          return {
            incoming: desktops.list(),
            outgoing: devices.flatMap(({id, name, online}: {id:string; name:string; online:boolean}) => {
              const scope = desktopHost.grants(id);
              return scope ? [{id, name, online:!!connected && online, agents:scope.agents,
                automation:scope.grant.automation, write:scope.write}] : [];
            }),
          };
        }
        if (method === 'phoneState') {
          const info = await env.phoneInfo();
          const local = hub.snapshot().devices
            .filter(d => d.remoteId === 'localhost' && d.access === 'ready' && d.status === 'online')
            .map(({id, name, provider}) => ({id, name, provider}));
          return {
            ...info, local, shareable:desktopHost.shareable(), desktops: desktops.list(),
            devices: info.devices?.map((d: {id:string}) => ({...d, ...desktopHost.grants(d.id)})),
          };
        }
        return structuredClone((await dispatch(method, p)) ?? null);
      } catch (error) {
        if (method === 'steer' && (error as {code?: string})?.code === 'turn-inactive') throw error;
        throw Error(readableError(error));
      }
    },
    async close() {
      if (stopping) return;
      stopping = true;
      try {
        for (const watch of watches.values()) watch.close();
        desktopHost.native?.api.suspend();
        watches.clear();
        await Promise.allSettled(Array.from(fileWatches.values(),w=>w.stop()));
        fileWatches.clear();
        await command('shutdown', {});
      } finally {
        env.close();
      }
    },
  };
}
