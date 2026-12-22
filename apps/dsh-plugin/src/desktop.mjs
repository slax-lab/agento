import { readFile } from 'node:fs/promises';
import { requireFeature } from './enhancements.mjs';
import { nativeCLIIDs } from '@agento/core/local-launch';
import { catalogGroups, modelProvider } from './draft-models.mjs';
import { workspaceAccess } from './workspace-access.mjs';
import { originOf } from './origin.mjs';
import { createHash } from 'node:crypto';
import { approvalIdentity, validateModel } from './controls.ts';

export function bindDesktop(ctx, source) {
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/agent-connect/flowchart',
    methods: ['POST'],
    requestBody: 'buffered',
    async fetch() {
      await requireFeature(source, 'flowchart');
      return new Response(await readFile(new URL('./mermaid.min.js', import.meta.url)), {
        headers: { 'content-type': 'text/plain', 'x-content-type-options': 'nosniff' },
      });
    },
  }));
  // Connection raw routes are owner-only. A paired peer cannot submit a decision for the desktop owner.
  for (const operation of ['features', 'upload', 'answer', 'saveAttachment']) {
    ctx.effect(() =>
      ctx.connection.fetch.register({
        path: '/api/agent-connect/' + operation,
        methods: ['POST'],
        requestBody: operation === 'upload' ? 'streaming' : 'buffered',
        async fetch(request) {
          let lease, reservation;
          try {
            const url = new URL(request.url),
              id = url.searchParams.get('sessionId');
            await source.start();
            const row = source.rows.get(id)?.row;
            if (!row) throw Error('该会话已移除或设备未配对');
            // Stored message attachments are local to this session. No provider lease or reconnect.
            if (operation === 'saveAttachment') {
              await requireFeature(source, 'download');
              const data = await source.uploads.exportFile(source.threads.get(id)?.history,
                url.searchParams.get('messageId'), url.searchParams.get('attachmentId'), request.signal);
              return new Response(data, { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
            }
            lease = source.acquire(id);
            const { thread } = lease;
            const watch = thread.watch;
            await watch;
            const revision = thread.linkRevision;
            const f = await source.call('features', { key: row.id });
            // A lost dshChat can leave the Host's send guard behind the
            // engine. Never overwrite a newer subscription or status frame.
            if (operation === 'features' && f.online && f.reconnecting === false &&
                thread.live === false && thread.linkRevision === revision && thread.watch === watch &&
                !thread.closed && !source.recovering && source.threads.get(id) === thread) {
              thread.live = true;
              thread.mirror.update(thread, { features: f });
              source.changed(id);
              source.flushQueue(id);
            }
            let value;
            switch (operation) {
              case 'features':
                value = describe(source, id, f);
                break;
              case 'upload':
                value = await source.uploads.stage(id, f, request);
                break;
              case 'answer': {
                const input = await request.json(),
                  approval = f.approvals.find((a) => approvalKey(id, a) === input.key);
                if (!approval) throw Error('审批已过期');
                let options;
                if (approval.kind === 'question' && approval.request.asyncTurn && !input.reply?.dismissed) {
                  const parts = input.reply?.files || [];
                  if (!Array.isArray(parts) || parts.length > 8 || parts.some((p) => p.type !== 'file'))
                    throw Error('附件格式无效');
                  reservation = source.uploads.reserve(id, parts, input.key);
                  const resolved = await source.uploads.parts(id, parts, input.key, undefined, row.provider);
                  const device = source.index.devices.find((d) => d.id === row.deviceId);
                  for (const q of approval.request.questions) {
                    const answer = input.reply?.answers?.[q.id];
                    if (typeof answer?.text === 'string')
                      answer.text = await source.uploads.includeLocal(answer.text, device, row.cwd, resolved);
                  }
                  if (resolved.blocks.length)
                    options = {
                      attachments: resolved.attachments,
                      mediaId: await source.media.remember(id, resolved.blocks),
                    };
                }
                await source.call('answer', {
                  ...(options && { options }),
                  key: row.id,
                  interaction: approval.id,
                  expected: approvalIdentity(approval.request),
                  ...(approval.kind === 'question' && { reply: input.reply, messageId: input.key }),
                  decision: input.decision,
                  scope: input.scope,
                  feedback: input.feedback,
                });
                reservation?.commit();
                source.changed(id);
                value = {};
                break;
              }
            }
            return Response.json({ ok: true, value }, { headers: { 'cache-control': 'no-store' } });
          } catch (e) {
            if (operation === 'saveAttachment') return new Response(null, { status: 404 });
            return Response.json(
              { ok: false, error: { code: 'agent-connect/unavailable', message: e.message, details: {} } },
              { headers: { 'cache-control': 'no-store' } },
            );
          } finally {
            reservation?.release();
            lease?.done();
          }
        },
      }),
    );
  }
}
function approvalKey(id, a) {
  return createHash('sha256')
    .update(JSON.stringify([id, a.id, a.kind, approvalIdentity(a.request)]))
    .digest('hex');
}
export function describe(source, id, f) {
  const provider = 'agent-connect/' + f.provider,
    models = f.models;
  const row = source.rows?.get(id)?.row;
  const device = source.index?.devices?.find((d) => d.id === row?.deviceId);
  const origin = device && row && originOf(row, device);
  const underlying = row?.sourceProvider || f.provider;
  const displayName = row?.sourceProvider && origin?.agent || underlying;
  const pref = source.selections.get(id);
  const model = models.some((m) => m.id === pref?.model)
    ? pref.model
    : f.model || models[0]?.id || f.provider;
  const effort = pref?.model === model ? pref.reasoningEffort : f.effort;
  const selected = { provider: modelProvider(provider, models.find(m => m.id === model)), model, ...(effort && { reasoningEffort: effort }) };
  // A configured model can be active while absent from model/list. Let
  // DSH label the live selection, without adding an unverified send target.
  const groups = catalogGroups(provider, displayName, models);
  const routableProviders = groups.map(g => g.id);
  // A label for host-managed defaults, never a selectable or transmitted model ID.
  if (!models.length && !f.model && nativeCLIIDs.includes(underlying))
    groups.push({ id: provider, name: origin?.agent || underlying, models: [{ id: model, name: '默认模型' }] });
  if (f.model && f.model === model && !models.some(m=>m.id===model)) {
    const current = groups.find(g=>g.id===provider);
    const item = {id:model,name:model};
    if (current) current.models.unshift(item);
    else groups.unshift({id:provider,name:displayName,models:[item]});
  }
  return {
    selected,
    ...(source.threads?.get(id)?.mirror?.externalCodex?.() && {
      codexQueue: source.threads.get(id).mirror.rows[0]?.itemId,
      codexBusy: source.remoteRunning(id),
    }),
    canLead: f.canLead === true,
    ...(f.prediction && f.online && !f.reconnecting && !f.readOnly && !f.approvals.length && { prediction: f.prediction }),
    ...((f.permissions?.length || f.goal || f.compact || /^(codex|kimi)(-local)?$/.test(underlying)) && { access: {
      provider: underlying, deviceId: row?.deviceId, cwd: row?.cwd,
      ...(f.goal != null && {goal:f.goal}),
      ...(f.compact && !f.readOnly && {compact:true, compacting:!!f.compacting}),
      permissions: f.permissions,
      permission: source.controls?.get(id)?.permission ?? f.permission,
      disabled: !f.online || !!f.readOnly || !!f.reconnecting,
    } }),
    ...(origin && { origin }),
    ...(f.reconnecting !== undefined && { reconnecting: f.reconnecting }),
    ...(f.rollback && { rollback: true }),
    ...(f.files && { files: true }),
    workspace: workspaceAccess(row, f.online && origin, f.workspaceFiles),
    workspaceDiff: f.online && f.workspaceDiff === true,
    selectable: f.online && !f.readOnly && models.length > 0,
    catalog: {
      default: selected,
      groups,
      failures: [],
      routableProviders,
    },
    approvals: f.online && !f.readOnly ? f.approvals.map((a) => ({ ...a, key: approvalKey(id, a) })) : [],
  };
}
export async function selectModel(source, r) {
  const row = source.rows.get(r.sessionId)?.row;
  if (!row) throw Error('找不到会话');
  const f = await source.call('features', { key: row.id });
  if (!f.online || f.readOnly || r.provider !== modelProvider('agent-connect/' + f.provider, f.models.find(m => m.id === r.model)))
    throw Error('模型不属于当前可写会话');
  validateModel(f.models, r.model, r.reasoningEffort);
  const selected = {
    provider: r.provider,
    model: r.model,
    ...(r.reasoningEffort && { reasoningEffort: r.reasoningEffort }),
  };
  source.selections.set(r.sessionId, selected);
  source.changed(r.sessionId);
  return { selected };
}
