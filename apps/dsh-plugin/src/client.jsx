import { agentProfile } from '@agento/core/agent-profiles';
import { featureScope, predictionKey } from './enhancements.mjs';
import { extend, recoverModelSeat } from './service-extension.mjs';
import { ReconnectDock } from './reconnect.jsx';
import { reconnectReason } from './reconnect.mjs';
import { registerNewConversation } from './draft-client.mjs';
import { AgentAccess } from './agent-access.jsx';
import { AgentChoice } from './new-conversation.jsx';
import { rpc } from './requests.jsx';
import { guideRules, workspaceClient } from './workspace-access.mjs';
import { registerVisuals } from './visualize.jsx';
import visualStyles from './visualize.css';
import { imageNode } from './image-node.mjs';
import Question from './question.jsx';
import { questionsFor, approvalCard } from './controls';
import { brandIcon } from './brand.mjs';
import { RewindAction } from './rewind.jsx';
import { watchCatalog, reconnect } from './catalog-refresh.mjs';
import desktopStyles from './settings.css';
import activityStyles from './activity.css';
import balanceStyles from './balance.css';
import insightStyles from './insights.css';
import { registerInsights } from './insights.jsx';
import { registerDesktopSettings } from './settings.jsx';
import React, { useState, useSyncExternalStore } from 'react';
import { ModelDirectory, inject as modelDependencies } from '@deepseek-ai/dsh-client-ui-model-selection';

export const inject = [
  'sessions',
  'conversation',
  'uiSession',
  'uiSession.sessionStatus',
  'uiWorkspace',
  'sidebarRight',
  'sidebarRightTabs',
  'workspaces',
  'slots',
  'remote',
  'remote.session',
  'remote.fileReferences',
  'remote.workspaceFiles',
  'typert',
  'modelDirectories',
  'fileUpload',
  'commandUi',
  'contextMenus',
];
const owned = (id) => typeof id === 'string' && id.startsWith('agent-connect-');
const route = (operation, id) =>
  '/api/agent-connect/' + operation + '?' + new URLSearchParams({ sessionId: id });
async function invoke(operation, id, body, signal) {
  const response = await fetch(route(operation, id), {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  if (!response.ok) throw Error('DSH 请求失败（' + response.status + '）');
  const result = await response.json();
  if (!result.ok) throw Error(result.error.message);
  return result.value;
}
function store(value) {
  const listeners = new Set();
  return {
    getSnapshot: () => value,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    set(next) {
      value = next;
      for (const update of listeners) update();
    },
  };
}
const noQuestion = store(null);
const noRewind = store(false);
const nativeRewind = store(true);
function QuestionDock({ questions }) {
  const pending = useSyncExternalStore(questions.subscribe, questions.getSnapshot);
  return pending ? <Question key={pending.key} pending={pending} /> : null;
}
function Approval({ matched: p, renderFactorySlot }) {
  const [error, setError] = useState('');
  const answer = async (decision, scope) => {
    try {
      await p.answer(decision, scope);
      setError('');
    } catch (e) {
      setError(e.message);
      throw e;
    }
  };
  if (p.kind === 'question') return <Question key={p.key} pending={p} />;
  return renderFactorySlot('conversation.approval.card', {
    ...approvalCard(p, error, p.origin?.provider && brandIcon(p.origin.sourceProvider || p.origin.provider)),
    canAnswer: () => p.active,
    onAllow: () => (p.canApprove ? answer('approved', p.choice) : p.defer()),
    onReject: () => answer('rejected'),
  });
}
function ApprovalDetails({ matched: p }) {
  return (
    <details key={p.key} style={{fontSize: '0.9em'}} onToggle={e => {
      if (!e.currentTarget.open) {
        p.setChoice(undefined);
        p.setFeedback('');
        for (const el of e.currentTarget.querySelectorAll('select,input')) el.value = '';
      }
    }}>
      <summary style={{cursor:'pointer'}}>更多选项</summary>
      {p.canApprove && (p.session || p.remember) && (
        <label>允许范围{' '}
          <select defaultValue="" onChange={e=>p.setChoice(e.target.value || undefined)}>
            <option value="">仅本次</option>
            {p.session && <option value="session">本会话内</option>}
            {p.remember && <option value="remember">{p.request.remember_label}</option>}
          </select>
        </label>
      )}
      {agentProfile(p.origin).protocol === 'kimi' && (
        <label> 拒绝原因 <input placeholder="可选" onChange={e=>p.setFeedback(e.target.value)} /></label>
      )}
    </details>
  );
}
// Use DSH's authorized loader, drag actions and lightbox. Give each image
// its own natural aspect ratio rather than a cropped attachment tile.
function ViewedImages({ node, loadImage, renderFactorySlot }) {
  return node.data.images.map((image, i) => {
    const { width, height, attachmentId } = image.attachment;
    const size = width > 0 && height > 0 ? {
      width: 'min(100%, ' + width + 'px, ' + (78 * width / height) + 'vh)',
      aspectRatio: width + ' / ' + height,
    } : undefined;
    return (
      <div key={attachmentId + ':' + i} className="ac-viewed-image" style={size}>
        {renderFactorySlot('conversation.images.content', { images: [image], loadImage, align: 'start' })}
      </div>
    );
  });
}
function registerImageNode(ctx) {
  ctx.inject(['uiConversation', 'slots'], (c) => {
    if (!c.uiConversation.events?.register) return;
    c.uiConversation.events.register(imageNode);
    c.slots.inject('conversation.chat.node', () =>
      c.slots.register({ name: 'conversation.chat.node', key: imageNode.kind }, ViewedImages));
  });
}
export function apply(ctx) {
  registerImageNode(ctx);
  const state = store(null);
  registerVisuals(ctx, state);
  ctx.effect(() => {
    const style = document.createElement('style');
    style.dataset.plugin = 'dsh-agent-connect';
    style.textContent = desktopStyles + activityStyles + balanceStyles + insightStyles + visualStyles;
    document.head.appendChild(style);
    return () => style.remove();
  });
  featureScope(ctx, state, 'insights', registerInsights);
  const bindings = new Map(),
    pending = new Map(),
    addPending = ctx.uiSession.registerPendingInteraction(() => 1);
  function attach(binding) {
    const id = binding.sessionId;
    if (!owned(id)) return;
    const existing = bindings.get(id);
    if (existing?.binding === binding) return existing;
    existing?.release();
    const catalog = store({ value: null, status: 'idle', error: null }),
      selection = store(undefined),
      link = store(reconnectReason(ctx.sessions.list.getSnapshot().byId[id]?.projectionValues?.agentConnectOrigin, true)),
      codexQueue = store(null),
      prediction = store(null),
      questions = store(null),
      access = store(null),
      rewind = store(true);
    const life = new AbortController();
    const guide = document.createElement('style');
    const restrictGuide = access => {
      const rules = guideRules(id, access);
      if (guide.textContent !== rules) guide.textContent = rules;
    };
    restrictGuide({});
    document.head.appendChild(guide);
    let inflight,
      dirty = false,
      request,
      remove,
      muted;
    function clear() {
      if (request) {
        request.active = false;
        pending.delete(request.key);
        if (questions.getSnapshot() === request) questions.set(null);
        request = undefined;
      }
      remove?.();
      remove = undefined;
    }
    function update(value) {
      const a = value.approvals[0];
      if (!a || request?.key !== a.key) clear();
      if (!a || request || muted === a.key) return;
      const p = {
        ...a,
        sessionId: id,
        kind: a.kind === 'question' ? 'question' : 'approval',
        active: true,
        agentConnect: true,
        // Other DSH composer selectors inspect the native question list
        // even when our renderer ultimately owns this request.
        ...(a.kind === 'question' && { questions: questionsFor(a.request) }),
        setChoice(choice) { p.choice = choice; },
        setFeedback(feedback) { p.feedback = feedback; },
        origin: value.origin,
        upload:
          value.files && a.request?.asyncTurn
            ? async (file) => {
                const params = new URLSearchParams({ name: file.name });
                if (file.type.startsWith('image/')) params.set('mediaType', file.type);
                const response = await fetch(route('upload', id) + '&' + params, {
                  method: 'POST',
                  body: file,
                  signal: life.signal,
                });
                if (!response.ok) throw Error('上传失败，请重试');
                const result = await response.json();
                if (!result.ok) throw Error(result.error.message);
                return { type: 'file', receiptId: result.value.receiptId };
              }
            : undefined,
        async reply(input) {
          if (!p.active) throw Error('问题已失效');
          await invoke('answer', id, { key: a.key, reply: input }, life.signal);
          if (request === p) clear();
          await refresh();
        },
        async answer(decision, scope) {
          await invoke(
            'answer',
            id,
            { key: a.key, decision, scope, feedback: decision === 'rejected' ? p.feedback : undefined },
            life.signal,
          );
          if (request === p) clear();
          await refresh();
        },
        async defer() {
          muted = a.key;
          clear();
        },
      };
      request = p;
      if (p.kind === 'question' && p.request?.asyncTurn) questions.set(p);
      pending.set(p.key, p);
      remove = addPending(p, async () => {
        clear();
      });
    }
    function refresh() {
      if (life.signal.aborted) return Promise.resolve();
      if (inflight) {
        dirty = true;
        return inflight;
      }
      inflight = (async () => {
        do {
          dirty = false;
          const revision = entry.linkRevision;
          const f = await invoke('features', id, {}, life.signal);
          if (life.signal.aborted) return;
          if (JSON.stringify(selection.getSnapshot()?.next) !== JSON.stringify(f.selected))
            selection.set({ next: f.selected, lastUsed: null });
          const previous = catalog.getSnapshot();
          if (previous.status !== 'ready' || JSON.stringify(previous.value) !== JSON.stringify(f.catalog))
            catalog.set({ status: 'ready', value: f.catalog, error: null });
          if (revision === entry.linkRevision) link.set(reconnectReason(f.origin, f.reconnecting));
          if (prediction.getSnapshot()?.turnId !== f.prediction?.turnId)
            prediction.set(f.prediction ? { ...f.prediction, option: predictionKey(f.origin?.sourceProvider ?? f.origin?.provider ?? f.access?.provider) } : null);
          codexQueue.set(f.codexQueue ? { itemId:f.codexQueue, busy:f.codexBusy } : null);
          entry.canLead = f.canLead;
          entry.workspace = f.workspace;
          if (JSON.stringify(access.getSnapshot()) !== JSON.stringify(f.access ?? null))
            access.set(f.access ?? null);
          restrictGuide(f.workspace || {});
          update(f);
        } while (dirty && !life.signal.aborted);
      })()
        .catch((e) => {
          if (life.signal.aborted) return;
          // A failed catalog request tells us nothing about a live chat socket.
          entry.canLead = false;
          entry.workspace = undefined;
          if (access.getSnapshot()) access.set({ ...access.getSnapshot(), disabled: true });
          restrictGuide({});
          catalog.set({ value: catalog.getSnapshot().value, status: 'error', error: e.message });
        })
        .finally(() => {
          inflight = undefined;
          if (dirty && !life.signal.aborted) void refresh();
        });
      return inflight;
    }
    // DSH 0.3 moved model selection to a callback and now expects a
    // subagent address. Imported sessions have no DSH parent address.
    const addressed = modelDependencies?.some(key => key === 'remote.subagents' || key === 'remote:subagents');
    const directory = new ModelDirectory(
      addressed ? value => ctx.remote.session.selectModel({ sessionId: id, ...value }) : ctx.remote.session,
      id,
      addressed ? () => undefined : () => true,
      {
        store: catalog,
        load: () => {
          const snapshot = catalog.getSnapshot();
          return inflight || (snapshot.status === 'ready' && snapshot.value?.groups.length ? Promise.resolve() : refresh());
        },
        reasoningFor: (s) =>
          catalog
            .getSnapshot()
            .value?.groups.find((g) => g.id === s.provider)
            ?.models.find((m) => m.id === s.model)?.reasoning,
      },
      selection,
      () => false,
    );
    let unblock;
    const entry = {
      binding,
      linkRevision: 0,
      prediction,
      link,
      questions,
      access,
      codexQueue,
      async compact() {
        try {
          const result = await rpc('tools', {action:'compact', sessionId:id}, life.signal);
          if (!life.signal.aborted) ctx.conversation.input.for(binding.ctx).notify('info',
            result?.queued ? '压缩已排队' : '已向 Agent 请求压缩上下文');
          await refresh();
        } catch (error) {
          if (!life.signal.aborted) ctx.conversation.input.for(binding.ctx).notify('error', error.message);
        }
      },
      async startQueued(itemId) {
        try {
          await rpc('tools', {action:'native', sessionId:id, op:'queueChange', change:'start', id:itemId, confirm:itemId}, life.signal);
          await refresh();
        } catch (error) {
          if (!life.signal.aborted) ctx.conversation.input.for(binding.ctx).notify('error', error.message);
        }
      },
      async selectPermission(permission) {
        if (life.signal.aborted) return;
        const blocks = ctx.conversation.blocks;
        const block = { reason: '正在切换权限' };
        const store = blocks?.storeFor(id);
        if (store && !store.getSnapshot()) {
          blocks.set(id, block);
          unblock = () => { if (store.getSnapshot() === block) blocks.set(id, undefined); };
        }
        try {
          await rpc('tools', { action: 'permission', sessionId: id, permission }, life.signal);
          await refresh();
        } catch (error) {
          if (!life.signal.aborted) ctx.conversation.input.for(binding.ctx).notify('error', error.message);
        } finally {
          unblock?.();
          unblock = undefined;
        }
      },
      rewind,
      directory,
      refresh,
      release() {
        if (life.signal.aborted) return;
        unblock?.();
        unblock = undefined;
        life.abort();
        prediction.set(null);
        access.set(null);
        if (rewind.getSnapshot()) rewind.set(false);
        guide.remove();
        clear();
        directory.dispose();
        if (bindings.get(id) === entry) bindings.delete(id);
      },
    };
    bindings.set(id, entry);
    binding.ctx.effect(() => () => entry.release());
    void refresh();
    return entry;
  }
  ctx.uiSession.provide({
    resolve(binding) {
      attach(binding);
      return {};
    },
  });
  const draftOf = registerNewConversation(
    ctx, extend, rpc, AgentChoice,
    (draft, binding) => <AgentAccess key={binding?.sessionId || 'new'} binding={binding} ctx={ctx} draft={draft} chat={binding && attach(binding)} />,
    id => {
      const binding = ctx.sessions.binding(id);
      return binding ? attach(binding).directory : undefined;
    },
  );
  ctx.effect(() => {
    const changed = () => {
      draftOf.refreshDispatch();
      for (const entry of bindings.values()) void entry.refresh();
    };
    window.addEventListener('ac-mcp-changed', changed);
    return () => window.removeEventListener('ac-mcp-changed', changed);
  });
  recoverModelSeat(ctx.slots, React.createElement);
  if (ctx.sidebarRight.openTabFromTarget) extend(ctx, ctx.sidebarRight, 'openTabFromTarget',
    original => (kind, target) => {
      const id = target?.sessionId;
      if (owned(id) && ['terminal', 'files'].includes(kind) && !bindings.get(id)?.workspace?.[kind]) return;
      return original(kind, target);
    });
  function rewindState(id) {
    if (owned(id)) return bindings.get(id)?.rewind ?? noRewind;
    const row = ctx.sessions.list.getSnapshot().byId[id];
    return row && !row.blank && !['subagent', 'side'].includes(row.origin) &&
      !ctx.workspaces.list.getSnapshot().archivedSessionIds?.includes(id) && !ctx.get('remote.rewind')
      ? nativeRewind : noRewind;
  }
  const refreshSidebar = registerDesktopSettings(ctx, state, store, extend, rewindState, id => {
    if (owned(id)) {
      const entry = bindings.get(id);
      return { enabled: entry?.canLead === true && !entry.link.getSnapshot() };
    }
    if (!ctx.sessions.list.getSnapshot().byId[id]?.blank) return { enabled: true };
    const draft = draftOf(id);
    const deviceId = draft.get().deviceId;
    return { deviceId, enabled: !deviceId || draft.catalog?.choices?.dispatch === true };
  });
  extend(
    ctx,
    ctx.commandUi.directory,
    'warm',
    (original) =>
      (id, ...args) =>
        owned(id) ? undefined : original(id, ...args),
  );
  // Imported agents have no DSH command receiver. Keep the native client actions
  // (including File and Model) without querying a nonexistent local Agent.
  extend(
    ctx,
    ctx.commandUi.directory,
    'ensureReady',
    (original) =>
      (id, ...rest) =>
        owned(id) ? Promise.resolve([]) : original(id, ...rest),
  );
  // The host feedback store has no entries for imported provider messages.
  // Avoid a failing host request per conversation, keeping native ratings intact.
  ctx.inject(['remote.messageFeedback'], (c) => {
    extend(
      c,
      c.remote.messageFeedback,
      'list',
      (original) =>
        (req, ...args) =>
          owned(req.sessionId)
            ? Promise.resolve({ ok: true, value: { ok: true, value: { items: [] } } })
            : original(req, ...args),
    );
  });
  // An imported session is not a DSH Agent. Resolve @ completions through
  // the same scoped, read-only listing as the file pane, never on the host cwd.
  extend(ctx, ctx.remote.fileReferences, 'list', (original) => async (id, query, signal) => {
    if (!owned(id)) return original(id, query, signal);
    const pivot = query.lastIndexOf('/') + 1;
    const parent = query.slice(0, pivot),
      match = query.slice(pivot).toLowerCase();
    const result = await workspaceClient(ctx).list(id, parent, signal);
    if (!result.ok) return result;
    return {
      ok: true,
      value: result.value.entries
        .filter((e) => e.type !== 'other' && e.name.toLowerCase().includes(match))
        .slice(0, 80)
        .map((e) => ({ path: parent + e.name, kind: e.type })),
    };
  });
  // Retain the native upload worker, progress, cancellation, receipt parsing and file picker.
  const fileUpload = ctx.fileUpload;
  const forward = (original) => (request) => {
    const url = new URL(request.path, document.baseURI);
    if (url.pathname === '/api/session/uploadFileBinary' && owned(url.searchParams.get('sessionId')))
      return original({ ...request, path: '/api/agent-connect/upload' + url.search });
    return original(request);
  };
  extend(ctx, fileUpload, 'post', forward);
  extend(
    ctx,
    fileUpload,
    'upload',
    (original) =>
      (id, data, ...rest) =>
        original(id, owned(id) && data instanceof Uint8Array ? new Blob([data]) : data, ...rest),
  );
  watchCatalog(ctx);
  ctx.remote.$on('api-session/added', (s) => {
    const entry = bindings.get(s.sessionId),
      revision = s.projections?.values?.agentConnectRevision;
    const origin = s.projections?.values?.agentConnectOrigin;
    const live = s.projections?.values?.agentConnectLive;
    if (entry && origin && (origin.online === false || typeof live === 'boolean')) {
      entry.linkRevision++;
      entry.link.set(reconnectReason(origin, origin.online === false || !live));
    }
    if (entry && (entry.revision !== revision || entry.online !== origin?.online)) {
      entry.online = origin?.online;
      entry.revision = revision;
      if (s.projections?.values?.agentConnectRewound) {
        // A DSH follow reconnect cannot move its event cursor backwards.
        // Reopen only this session's history, including when the new tail is empty.
        const session = entry.binding.session;
        if (typeof session.resync === 'function') {
          void session.resync().catch(() => {
            if (bindings.get(s.sessionId) === entry)
              ctx.conversation.input.for(entry.binding.ctx).notify('error', '已撤回，请重新打开对话以加载最新记录');
          });
        }
        document.dispatchEvent(new CustomEvent('agent-connect:rewound', { detail: s.sessionId }));
      }
      void entry.refresh();
    }
  });
  reconnect(ctx, refreshSidebar, () => {
    const { byId } = ctx.sessions.list.getSnapshot();
    for (const [id, entry] of bindings) {
      if (byId[id] && ctx.sessions.binding(id) === entry.binding) void entry.refresh();
    }
  });
  featureScope(ctx, state, 'rewind', scope => {
    scope.slots.inject('conversation.chat.user-actions', () =>
      scope.slots.register({
        name: 'conversation.chat.user-actions',
        id: 'agent-connect-rewind',
        order: 20,
        inject: sid => {
          const binding = owned(sid) && ctx.sessions.binding(sid);
          return { sid, ctx, enabled: binding ? attach(binding).rewind : rewindState(sid) };
        },
      }, RewindAction),
    );
  });
  ctx.slots.inject('conversation.chat.user.before', () => ctx.slots.register({
    name: 'conversation.chat.user.before',
    select: ({kind,source}) => {
      const messages = source?.agentConnectBranch;
      return kind === 'user' && Array.isArray(messages) && messages.length &&
        messages.every(m => typeof m?.text === 'string') ? { messages } : null;
    },
  }, function BranchContext({matched:{messages}}) {
    const [open,setOpen] = useState(false);
    return <details className="ac-answer-context ac-branch-context" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>{open ? '收起历史问答 ▴' : '查看历史问答 ▾'}</summary>
      {open && <section>{messages.map((m,i) => <div key={i}>
        <b>{m.role === 'user' ? '我' : 'Agent'}</b>{'\n'}{m.text}
      </div>)}</section>}
    </details>;
  }));
  ctx.slots.inject('conversation.chat.user.before', () =>
    ctx.slots.register(
      {
        name: 'conversation.chat.user.before',
        select: ({ kind, source }) => {
          const questions = source?.agentConnectQuestions;
          return kind === 'user' &&
            Array.isArray(questions) &&
            questions.length &&
            questions.every((v) => typeof v === 'string')
            ? { questions }
            : null;
        },
      },
      function AnswerContext({ matched: { questions } }) {
        return (
          <details className="ac-answer-context">
            <summary>
              <svg
                width="14"
                height="14"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M16.5 15v-3.4a4 4 0 0 0-4-4H3m4.4-4.4L3 7.6 7.4 12" />
              </svg>
              <span>{questions.length === 1 ? questions[0] : '回答了 ' + questions.length + ' 个问题'}</span>
              <svg
                width="12"
                height="12"
                viewBox="0 0 12 12"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.3"
                aria-hidden="true"
              >
                <path d="m2 4 4 4 4-4" />
              </svg>
            </summary>
            {questions.map((question, i) => (
              <div key={i}>
                {questions.length > 1 && i + 1 + '. '}
                {question}
              </div>
            ))}
          </details>
        );
      },
    ),
  );
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register({
      name: 'conversation.input.dock',
      id: 'agent-connect-reconnect',
      order: 30,
      inject: id => {
        const list = ctx.sessions.list;
        const binding = owned(id) && ctx.sessions.binding(id);
        return { id, state, slots: ctx.slots, blocks: ctx.conversation.blocks, composerFacade: binding ? ctx.conversation.input.for(binding.ctx) : undefined, chat: binding ? attach(binding) : undefined,
          draft: !owned(id) && list.getSnapshot().byId[id]?.blank ? draftOf(id) : undefined };
      },
    }, ReconnectDock),
  );
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'agent-connect-async',
        order: 0,
        inject: (id) => {
          const binding = owned(id) && ctx.sessions.binding(id);
          return { questions: binding ? attach(binding).questions : noQuestion };
        },
      },
      QuestionDock,
    ),
  );
  ctx.slots.inject('conversation.composer', () =>
    ctx.slots.register(
      {
        name: 'conversation.composer',
        priority: 2,
        select: ({ pendingInteraction: p }) => (p?.agentConnect && !p.request?.asyncTurn ? p : null),
      },
      Approval,
    ),
  );
  ctx.slots.inject('conversation.approval.detail', () =>
    ctx.slots.register(
      {
        name: 'conversation.approval.detail',
        priority: 2,
        select: ({ callId }) => pending.get(callId) || null,
      },
      ApprovalDetails,
    ),
  );
  ctx.effect(() => () => {
    for (const entry of bindings.values()) entry.release();
  });
}
