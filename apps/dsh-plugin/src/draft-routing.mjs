import { goalText } from './session-endpoints.mjs';
import { enabled } from './enhancements.mjs';
import { folderPrefix, flatGroup } from './folders.mjs';
import { mentionNames } from './mentions.mjs';
import { randomUUID } from 'node:crypto';
import { agentNames } from './origin.mjs';
import { sessionId } from './history.mjs';
import { projectFeed } from './workspaces.mjs';

// A sidebar group stands for the Agent that last worked in it, so picking the
// group (or its New Session button) also picks that Agent and project.
export function workspaceTarget(source, workspaceId) {
  if (typeof workspaceId !== 'string' || !workspaceId.startsWith('agent-connect-')) return;
  if (workspaceId === 'agent-connect-view/dsh' || workspaceId === flatGroup || workspaceId.startsWith(folderPrefix)) return {};
  const view = projectFeed(source, source.nativeProjects).find((w) => w.workspaceId === workspaceId);
  const online = new Set(
    source.index.devices.filter((d) => d.access === 'ready' && d.status === 'online').map((d) => d.id),
  );
  const rows = (view?.sessionIds || [])
    .map((id) => source.rows.get(id)?.row)
    .filter((row) => row && online.has(row.deviceId))
    .sort((a, b) => Date.parse(b.userMessageAt || b.updatedAt) - Date.parse(a.userMessageAt || a.updatedAt));
  const row = rows.find((r) => r.cwd?.startsWith('/') && r.cwd !== '/') || rows[0];
  if (!row) {
    const deviceId = [...online].find(id => workspaceId === 'agent-connect-view/agent/' + encodeURIComponent(id));
    return deviceId ? { deviceId, cwd: '', manual: true } : undefined;
  }
  return row.cwd?.startsWith('/') && row.cwd !== '/'
    ? { deviceId: row.deviceId, cwd: row.cwd }
    : { deviceId: row.deviceId, cwd: '', manual: true };
}

const located = (cwd) => typeof cwd === 'string' && cwd.startsWith('/') && cwd !== '/';

export function draftTargets(source, previousId) {
  const devices = source.index.devices
    .filter((d) => d.access === 'ready' && !d.browseOnly)
    .map((d) => {
      const rows = source.index.sessions.filter((r) => r.deviceId === d.id && located(r.cwd) && !source.hidden?.(source.rowIds?.get(r.id)));
      rows.sort((a, b) => Date.parse(b.userMessageAt || b.updatedAt) - Date.parse(a.userMessageAt || a.updatedAt));
      return {
        id: d.id,
        provider: d.provider,
        ...(d.provider==='relay' && {sourceProvider:d.hostName}),
        agent: agentNames[d.provider==='relay'?d.hostName:d.provider] || d.provider,
        device: d.remoteId === 'localhost' ? '本机' : d.name,
        label:
          (agentNames[d.provider==='relay'?d.hostName:d.provider] || d.provider) + (d.provider==='relay'?' · 转发 · ':' · ') + (d.remoteId === 'localhost' ? '本机' : d.name),
        online: d.status === 'online',
        ...(d.reconnecting && { reconnecting: true }),
        local: d.remoteId === 'localhost',
        projects: [...new Set(rows.map((r) => r.cwd))],
      };
    });
  const previous = source.rows.get(previousId)?.row;
  return {
    devices,
    recent: source.index.sessions
      .filter((r) => devices.some(d => d.id === r.deviceId) && located(r.cwd) && source.rowIds?.has(r.id) && !source.hidden?.(source.rowIds.get(r.id)))
      .sort((a, b) => Date.parse(b.userMessageAt || b.updatedAt) - Date.parse(a.userMessageAt || a.updatedAt))
      .slice(0, 24)
      .map((r) => ({ id: source.rowIds.get(r.id), deviceId: r.deviceId, title: source.rows?.get(source.rowIds.get(r.id))?.summary?.projections?.values?.title || r.title, cwd: r.cwd })),
    previous: previous && { deviceId: previous.deviceId, cwd: previous.cwd },
  };
}

export async function dispatchDraft(ctx, source, input, automated = false) {
  const { draftId, deviceId, cwd, requestKey, text, attachments = [] } = input;
  if (source.access?.failed && input.permission) throw Error('无法保存会话权限，请重新加载插件');
  const agent = ctx.agents.get(draftId);
  if (!agent || draftId.startsWith('agent-connect-')) throw Error('请在 DSH 新对话页选择 Agent');
  if (
    typeof requestKey !== 'string' ||
    !requestKey ||
    requestKey.length > 100 ||
    typeof cwd !== 'string' ||
    !cwd.startsWith('/') ||
    cwd.length > 4096 ||
    typeof text !== 'string' ||
    text.length > 200000 ||
    !Array.isArray(attachments) ||
    (!text.trim() && !attachments.length)
  )
    throw Error('请选择 Agent 项目并填写任务');
  const device = source.index.devices.find((d) => d.id === deviceId);
  if (device?.reconnecting) throw Error(device.name + ' 设备重连中，消息尚未发送');
  if (device?.access !== 'ready' || device.status !== 'online' || device.browseOnly) throw Error('所选 Agent 已离线或还未配对');
  const resolved = await source.uploads.parts(
    draftId,
    attachments,
    requestKey,
    (key) => {
      const staged = ctx.fileUploads.resolve(agent, key);
      if (!staged) return;
      return {
        id: draftId,
        ref: staged.attachment,
        audio: device.provider === 'qwen-local',
        mime: staged.type === 'image' ? staged.attachment.mediaType : undefined,
        size: staged.attachment.bytes,
        until: Infinity,
      };
    },
    device.provider,
  );
  const goal = goalText(text);
  if (goal && !/^(codex|kimi)(-local)?$/.test(device.provider) && device.provider !== 'relay') throw Error('此 Agent 未提供持续目标');
  const message = goal || text;
  const prompt = !automated && source.uploads.includeLocal
    ? await source.uploads.includeLocal(message, device, cwd, resolved)
    : message;
  const mediaId = resolved.blocks?.length ? randomUUID() : undefined;
  const mentioned = !automated && enabled(source.preferences?.state, 'dispatch') && mentionNames(text).length > 0;
  const result = await source.call('dshDispatch', {
    source: draftId,
    ...(source.recovery && { trackOrigin: true }),
    deviceId,
    cwd,
    ...(input.workspaceName && {workspaceName:input.workspaceName,workspaceId:input.workspaceId}),
    ...(input.additionalDirs?.length && {additionalDirs:input.additionalDirs}),
    requestKey,
    ...(goal && {goal}),
    prompt: prompt.trim() ? prompt : '请查看附件',
    ...(mediaId && { mediaId }),
    ...(input.model && { model: input.model, effort: input.effort }),
    ...(mentioned && { dispatch: true, mentionText: text }),
    ...(input.permission && { permission: input.permission }),
    attachments: resolved.attachments,
  });
  if (result?.draftError) return { draftError: result.draftError };
  if (!result?.conversationId || (result.deviceId && result.deviceId !== deviceId))
    throw Error('返回的会话与所选 Agent 不匹配，请检查远程会话列表');
  const id = sessionId(result.conversationId);
  if (mediaId) await source.media.remember(id, resolved.blocks, mediaId);
  if (!source.rows.has(id)) source.updateIndex(await source.call('index'));
  if (source.rows.get(id)?.row.deviceId !== deviceId)
    throw Error('尚未找到所选 Agent 创建的会话，请刷新远程会话列表');
  if (result.origin) source.recovery?.remember(id, result.origin);
  if (input.permission) {
    source.controls.set(id, { ...source.controls.get(id), permission: input.permission });
    // The first prompt has already been accepted. Never replay it on a disk error.
    await source.access?.save(source.rows.get(id).row, input.permission)
      .catch(() => source.ctx.logger.warn('无法保存会话权限，重启后请重新选择'));
    source.changed?.(id);
  }
  if (input.model) source.selections.set(id, {
    model: input.model, ...(input.effort && { reasoningEffort: input.effort }),
  });
  return { sessionId: id };
}
