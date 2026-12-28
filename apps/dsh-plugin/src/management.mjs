import { sidebarMetadata } from './forwarded-sidebar.mjs';
import { localDSH } from './native-desktop.mjs';
import { desktopPeer } from './remote-connections.mjs';
import { scheduleCommand } from '../../../packages/dsh-config/src/schedules.mjs';
import { draftTargets } from './draft-routing.mjs';
import { sessionId } from './history.mjs';

const schedules = {
  schedules: '列出 DSH 定时任务，可传 offset',
  createSchedule: '创建定时任务 title,prompt,timing (例如 {"kind":"every","every_seconds":3600}),可选 target',
  editSchedule: '更新定时任务 id,expectedUpdatedAt,patch (title,prompt,timing,target,active)',
  runSchedule: '立即运行定时任务 id',
  deleteSchedule: '删除定时任务和执行记录 id,expectedUpdatedAt',
};
// A paired machine can never invoke plugin configuration, pair another host,
// or forward a management command recursively. All ids are local to this host.
export async function onThisHost(source, { action, ...p }) {
  if (Object.hasOwn(schedules, action)) return scheduleCommand(source.ctx, action, p);
  if (action === 'targets') return { devices: draftTargets(source).devices };
  if (action === 'options' || action === 'projectFolders') {
    const { deviceId, path } = p;
    return source.call('studio', { action, deviceId, path });
  }
  if (!source.boardManager) throw Error('请在该电脑安装或更新 toagent');
  return source.boardManager.automation(action, p);
}
async function state(source) {
  await source.start();
  const { shareable, desktops, devices, connected, enabled } = await source.call('phoneState');
  return {
    shareable,
    connected,
    enabled,
    desktops: desktops || [],
    devices: (devices || []).map(({ id, label, name, online, grant }) => ({
      id,
      label,
      name,
      online,
      grant,
    })),
  };
}
export async function manage(source, { peer, ...input }) {
  await source.start();
  if (input.action === 'hosts') {
    const hosts = (await state(source)).desktops.map(
      ({ id, label, online, automation, board, remoteSchedules }) => ({
        id,
        label,
        online,
        automation,
        board,
        remoteSchedules,
      }),
    );
    for (const d of source.index.devices)
      if (
        d.provider === 'deepseek' ||
        (d.provider === 'relay' &&
          d.hostName === 'deepseek' &&
          !d.nativeHost &&
          !d.browseOnly &&
          hosts.some((h) => h.id === desktopPeer(d.id) && h.automation && h.remoteSchedules))
      ) {
        hosts.push({
          id: 'dsh:' + d.id,
          label: d.name + (d.provider === 'relay' ? ' · 转发 DSH Web' : ' · DSH Web'),
          online: d.access === 'ready' && d.status === 'online',
          automation: true,
          schedulesOnly: true,
        });
      }
    return hosts;
  }
  if (peer !== undefined && peer !== '') {
    if (!peer || typeof peer !== 'string') throw Error('请选择已授权的电脑');
    if (peer.startsWith('dsh:')) {
      if (!Object.hasOwn(schedules, input.action))
        throw Error('DSH Web 直连仅提供定时任务，远程看板请使用电脑配对');
      const call = (method) => (request) =>
        source.call('remoteSchedule', { deviceId: peer.slice(4), method, request });
      const api = { list: call('list'), edit: call('edit'), create: call('create'), run: call('run') };
      return scheduleCommand({ get: () => api }, input.action, input);
    }
    return source.call('desktopAutomation', { peer, input });
  }
  return onThisHost(source, input);
}
export async function disconnectDesktop(source, peer) {
  if (!peer || !(await source.call('pairedComputers')).incoming.some((d) => d.id === peer))
    throw Error('找不到这台配对电脑，请刷新列表');
  for (const [id, { row }] of source.rows) {
    if (desktopPeer(row.deviceId) !== peer) continue;
    const queue = source.queues.get(id);
    if (queue?.items.length || queue?.inFlight || source.delivering.has(id))
      throw Error('这台电脑还有未发送的消息，请先处理后再断开');
  }
  return source.call('studio', { action: 'phone', op: 'desktopRemove', deviceId: peer });
}

export function managementActions(source) {
  const actions = {
    help: { help: '操作说明' },
    hosts: { help: '列出配对电脑和直连 DSH Web', run: () => manage(source, { action: 'hosts' }) },
    pairings: { help: '列出转发目标、授权和配对设备，不返回配对码', run: () => state(source) },
  };
  for (const [action, help] of Object.entries(schedules)) {
    actions[action] = {
      help: help + '。可传 peer 指定已授权电脑，省略为本机',
      write: action !== 'schedules',
      run: (p) => manage(source, { ...p, action }),
    };
  }
  for (const [op, help] of Object.entries({
    enable: '开启设备共享',
    disable: '关闭设备共享',
    pair: '生成手机二维码',
    desktopPair:
      '生成电脑配对码 deviceIds,writeIds,automation，可选 rights {fileIds,manage,dispatch,board,remoteSchedules}',
    desktopUpdate:
      '替换电脑转发授权 deviceId,deviceIds,writeIds,automation，可选 rights {fileIds,manage,dispatch,board}',
    revoke: '撤销配对 deviceId',
    desktopRemove: '断开接入的电脑 deviceId',
  })) {
    actions[op] = {
      help,
      write: true,
      async run({ deviceIds, deviceId, writeIds, automation, rights }) {
        const d = await state(source);
        if (['desktopPair', 'desktopUpdate'].includes(op)) {
          if (!Array.isArray(deviceIds) || !Array.isArray(writeIds) || typeof automation !== 'boolean')
            throw Error('请明确选择共享列表、可执行列表和自动化权限');
        }
        if (
          ['desktopRemove', 'desktopUpdate', 'revoke'].includes(op) &&
          !(op === 'desktopRemove' ? d.desktops : d.devices).some((v) => v.id === deviceId)
        )
          throw Error('配对不存在');
        if (op === 'desktopRemove') await disconnectDesktop(source, deviceId);
        else
          await source.call('studio', {
            action: 'phone',
            op,
            deviceId,
            deviceIds,
            writeIds,
            automation,
            rights,
          });
        return op === 'pair' || op === 'desktopPair'
          ? { message: '请在 Agento 连接 → 设备配对查看一次性配对码' }
          : { ok: true };
      },
    };
  }
  return actions;
}
export function bridge(source, method, input, fallback) {
  if (method === 'desktopDisconnect') return disconnectDesktop(source, input.id);
  if (method === 'agentApi' || method === 'agentApiPoll' || method === 'agentApiCancel') {
    if (!source.agentApi) return method === 'agentApi' ? { status: 404, headers: { 'Content-Type': 'application/json' }, body: '{"error":"not_available"}' } : { chunks: [], done: true };
    return source.agentApi[{ agentApi: 'request', agentApiPoll: 'poll', agentApiCancel: 'cancel' }[method]](method === 'agentApi' ? input.request : input);
  }
  if (method === 'desktopLayout') return sidebarMetadata(source, input);
  if (method === 'desktopDSH') return localDSH(source, input);
  if (method === 'desktopAutomation') return onThisHost(source, input);
  const configs = [source.config, source.boardManager?.config].filter(Boolean);
  if (method === 'mcpTools') return configs.map((c) => c.tool);
  if (method === 'boardTools') return source.boardManager?.boardToolSchema ? [source.boardManager.boardToolSchema] : [];
  if (method === 'boardTool') {
    if (!source.boardManager?.boardTool) throw Error('请在本机安装或更新 toagent');
    const { row, args } = input;
    const device = source.index.devices.find((d) => d.id === row.deviceId);
    return source.boardManager.boardTool(args, {
      sessionId: sessionId(row.id),
      deviceId: row.deviceId,
      cwd: row.cwd,
      title: row.title,
      label: 'Kimi · ' + (device?.name || ''),
    });
  }
  if (method === 'mcpConfig') {
    const cfg = configs.find((c) => c.tool.name === input.name);
    if (!cfg) throw Error('配置工具不可用');
    // External MCP is separately opted in by the owner, never the dispatch token.
    return cfg.invoke(input.arguments, async () => input.check());
  }
  return fallback();
}
