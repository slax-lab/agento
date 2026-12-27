import { managementActions, disconnectDesktop } from './management.mjs';
import { registryProjects } from './native-projects.mjs';
import { registerConfig, toggle } from '../../../packages/dsh-config/src/tool.mjs';
import { visibleView, requireFeature, sections, enabled } from './enhancements.mjs';
import { randomUUID } from 'node:crypto';
import { codexDeviceOwner } from '@agento/core/codex-device';
import { localAgentIDs } from '@agento/core/local-launch';
import { runTool } from './studio.mjs';
import { draftTargets, dispatchDraft, workspaceTarget } from './draft-routing.mjs';
async function setFeature(source, input) {
  await source.preferences.feature(input.key, input.enabled);
  if (input.key === 'hideDelegated') {
    const changes = new Map();
    source.revealed.clear();
    for (const [id, entry] of source.listed(true))
      if (source.delegated.has(id) || entry.row.layout?.hidden) changes.set(id, undefined);
    source.announceRows(changes);
  }
  if (['folders', 'grouping','hideDelegated'].includes(input.key)) source.invalidateGroups();
  if (['stats', 'timeline'].includes(input.key)) {
    for (const thread of source.threads.values())
      thread.mirror?.update(thread, { optionsChanged: true, paged: true });
  }
  if (input.key === 'dispatch') await source.runtime?.call('dispatchSetting', { enabled: input.enabled });
  if (input.key.endsWith('Prediction'))
    await source.runtime?.call('predictions', { key: input.key, enabled: input.enabled });
}

export function registerAgentoConfig(ctx, source) {
  const settings = {};
  for (const [,rows] of sections) for (const [key,label] of rows) {
    settings[key] = toggle('Agento 增强 · ' + label, async () => {
      await source.preferences.ready;
      return enabled(source.preferences.state,key);
    }, async enabled => {
      await source.preferences.ready;
      await setFeature(source, {key,enabled});
    });
  }
  settings.sidebar = {
    label:'工作区分组', options:['agents','devices','projects','flat'],
    async read() { await source.preferences.ready; return visibleView(source.preferences.state).mode; },
    async write(mode) {
      await source.preferences.ready;
      if (['agents','devices'].includes(mode)) await requireFeature(source,'grouping');
      await source.preferences.select(mode);
      source.invalidateGroups();
    },
  };
  for (const id of localAgentIDs) {
    settings[id] = toggle('本机 Agent · ' + id, async () => {
      await source.start();
      return source.localAgents?.[id] ?? null;
    }, async enabled => {
      await source.start();
      await source.call('localAgent', {id,enabled});
    });
  }
  source.config=registerConfig(ctx,'agento_config','Configure Agento enhancements, conversation grouping and local Agents, pairing grants and local or paired DSH schedules.',settings,managementActions(source));
}

// Authenticated owner-only raw endpoints. All device RPC arguments are selected
// here; a renderer cannot forward arbitrary runtime commands.
export function registerPreferences(ctx, source) {
  for (const route of ['tools', 'nativeRoots', 'projects', 'targets', 'dispatch', 'sidebarView', 'connections', 'quota', 'usage'])
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: '/api/agent-connect/' + route,
        methods: ['POST'],
        requestBody: 'buffered',
        async fetch(request) {
          try {
            const input = await request.json();
            let value;
            if (route === 'tools') {
              await source.start();
              value = await runTool(source, input);
            } else if (route === 'connections' && input.action === 'kimiPredictionStatus') {
              await source.start();
              if (typeof input.deviceId !== 'string') throw Error('请选择 Kimi Code 设备');
              value = await source.call('kimiPredictionStatus', {deviceId: input.deviceId, enable: typeof input.enable === 'boolean' ? input.enable : undefined});
            } else if (route === 'targets' && input.action === 'cloudProjects') {
              await source.start();
              value = await source.call('cloudProjects', { deviceId: input.deviceId });
            } else if (route === 'nativeRoots') {
              value = await source.nativeRoots.save(input.sessionId, input.cwd, input.additionalDirs);
            } else if (route === 'projects') {
              value = {
                projects: source.nativeProjects.map(({ workspaceId, path, sessionIds }) => ({
                  workspaceId,
                  path,
                  sessionIds,
                })),
              };
            } else if (route === 'targets' && input.deviceId) {
              await source.start();
              const d = source.index.devices.find(device => device.id === input.deviceId);
              value = d && { id: d.id, device: d.name, provider: d.provider, local: d.remoteId === 'localhost',
                online: d.access === 'ready' && d.status === 'online', reconnecting: !!d.reconnecting };
            } else if (route === 'targets' || route === 'dispatch') {
              await source.start();
              value =
                route === 'targets'
                  ? { ...draftTargets(source, input.previous),
                      nativeRoots:source.nativeRoots?.supported() ? registryProjects(ctx.workspaceRegistry).map(w => w.path) : undefined,
                      preset: workspaceTarget(source, input.workspace) }
                  : await dispatchDraft(ctx, source, input);
            } else if (route === 'sidebarView') {
              await source.preferences.ready;
              if (input.action === 'feature') {
                await setFeature(source, input);
              } else if (input.action !== undefined) {
                const id = input.sessionId;
                if (id !== undefined && !source.localIds.has(id) && !source.rows.has(id) && !source.archives.rows.has(id))
                  throw Error('会话已不可用');
                await source.preferences.edit(input, randomUUID);
                source.invalidateGroups();
              } else if (input.mode !== undefined) {
                if (['agents', 'devices'].includes(input.mode)) await requireFeature(source, 'grouping');
                await source.preferences.select(input.mode);
                source.invalidateGroups();
              }
              value = visibleView(source.preferences.state);
            } else {
              await source.start();
              if (route === 'quota') await requireFeature(source, 'balance');
              if (route === 'connections') {
                const { action, provider, code, accountId } = input;
                if (accountId !== undefined && (typeof accountId !== 'string' || !accountId || accountId.length > 64))
                  throw Error('无效的 Codex 账号');
                if (action === 'disconnectDesktop' || action === 'removeDevice' || action === 'restoreDevice') {
                  const { deviceId } = input;
                  if (typeof deviceId !== 'string' || !deviceId || deviceId !== input.confirm) throw Error('请确认设备后重试');
                  if (action === 'removeDevice') {
                    for (const [id, { row }] of source.rows) {
                      if (row.deviceId !== deviceId) continue;
                      const queue = source.queues.get(id);
                      if (queue?.items.length || queue?.inFlight || source.delivering.has(id))
                        throw Error('该设备还有未发送的消息，请先处理后再移除');
                    }
                  }
                  if (action === 'disconnectDesktop') await disconnectDesktop(source, deviceId);
                  else await source.call(action, { deviceId });
                } else if (action === 'cloud') {
                  const { url, username, token, disconnect } = input;
                  if (disconnect !== true && (typeof token !== 'string' || typeof url !== 'string' ||
                    url.length > (provider === 'openclaw' ? 16384 : 2048) || typeof username !== 'string')) throw Error('请检查连接参数');
                  await source.call('cloudSave', { provider, url, username, token, disconnect,
                    ...(provider==='openclaw'&&input.admin===true&&{admin:true}),
                    ...(provider==='openclaw'&&input.approvals===true&&{approvals:true}),
                    ...(provider === 'hermes-web' && input.hermesAuth === 'webapp' && { hermesAuth: 'webapp' }) });
                  source.updateIndex(await source.call('index'));
                } else if (action === 'login' && ['kimi', 'codex'].includes(provider)) {
                  source.login = null;
                  await source.call('login', { provider, accountId });
                } else if (action === 'pair' && typeof code === 'string' && code.trim() && code.length < 4096) {
                  const device = input.deviceId && source.index.devices.find(d => d.id === input.deviceId && d.provider === 'codex');
                  if (input.deviceId !== undefined && (!accountId || !device || device.access !== 'pairing-required' ||
                    codexDeviceOwner(device.remoteId) !== accountId)) throw Error('设备或所属账号已更改，请刷新后再配对');
                  await source.call('pair', { code: code.trim(), accountId, ...(device && { environmentId: device.remoteId }) });
                } else if (action === 'remote' && typeof code === 'string' && code.trim() && code.length < 8192)
                  await source.call('dshRemoteSave', { url: code.trim() });
                else if (
                  action === 'local' &&
                  localAgentIDs.includes(provider) &&
                  typeof input.enabled === 'boolean'
                )
                  await source.call('localAgent', { id: provider, enabled: input.enabled });
                else if (['verify', 'desktopLogin', 'refresh', 'cancelLogin'].includes(action)) {
                  await source.call(action, action === 'verify' ? { accountId } : {});
                  if (action === 'cancelLogin') source.login = null;
                } else if (action) throw Error('连接参数无效');
                const { accounts, devices } = source.index;
                value = {
                  accounts,
                  computers: await source.call('pairedComputers'),
                  removedDevices: (await source.call('removedDevices')).map(({ id, name, provider, remoteId }) => ({
                    id, name, provider, ...(provider === 'codex' && { accountId: codexDeviceOwner(remoteId) }),
                  })),
                  codexAccounts: await source.call('codexAccounts'),
                  devices: devices.map(({ id, name, status, access, provider, remoteId, reconnecting }) => ({
                    id,
                    name,
                    status,
                    access,
                    provider,
                    ...(provider === 'codex' && { accountId: codexDeviceOwner(remoteId) }),
                    ...(reconnecting && { reconnecting: true }),
                    local: remoteId === 'localhost',
                  })),
                  login: source.login,
                  installed: source.installed,
                  fullAccess: source.fullAccess,
                  local: Object.fromEntries(
                    Object.entries(source.localAgents || {}).filter(([id]) => localAgentIDs.includes(id)),
                  ),
                };
              } else if (route === 'quota')
                value = await source.call('quotas', { refresh: input.refresh === true, ifStale: input.ifStale === true });
              else if (route === 'usage')
                value = await source.call('tokenStats', {
                  period: input.period,
                  refresh: input.refresh === true,
                });
            }
            return Response.json({ ok: true, value }, { headers: { 'cache-control': 'no-store' } });
          } catch (e) {
            return Response.json(
              { ok: false, error: { message: e.message } },
              { headers: { 'cache-control': 'no-store' } },
            );
          }
        },
      }),
    );
}
