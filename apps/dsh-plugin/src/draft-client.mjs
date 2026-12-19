import { draftDirectory } from './draft-models.mjs';
import { draftCatalogs } from './draft-catalog.mjs';
import { nativeDraftProject, placeDrafts } from './sidebar-projection.mjs';

export const goalModes = new WeakMap();
const imported = (id) => id?.startsWith('agent-connect-');
function currentSession(ctx) {
  return Object.values(ctx.sessions.list.getSnapshot().byId).find((s) => s.retainedBy?.mainView);
}

export function registerNewConversation(ctx, extend, rpc, AgentChoice, renderAccess, importedDirectory) {
  const drafts = new Map();
  const catalogs = draftCatalogs(rpc);
  const destinations = new Map();
  const workspaceListeners = new Set();
  const linkListeners = new Set();
  // DSH may retain a followed session's old projection while its journal is open.
  // Deliver the device transition directly to mounted draft composers.
  ctx.remote.$on('api-session/added', s => {
    const origin = s.projections?.values?.agentConnectOrigin;
    if (origin) for (const fn of linkListeners) fn(origin);
  });
  const list = ctx.workspaces.list;
  let baseline, projected;
  if (list.subscribe) {
    extend(ctx, list, 'getSnapshot', original => () => {
      const snapshot = original();
      if (!destinations.size) return snapshot;
      if (baseline !== snapshot) {
        baseline = snapshot;
        projected = placeDrafts(snapshot, destinations);
      }
      return projected;
    });
    extend(ctx, list, 'subscribe', original => listener => {
      const stop = original(listener);
      workspaceListeners.add(listener);
      return () => { workspaceListeners.delete(listener); stop(); };
    });
  }
  function place(id, device) {
    if (destinations.get(id)?.id === device?.id) return;
    if (device) destinations.set(id, device);
    else destinations.delete(id);
    baseline = undefined;
    for (const fn of workspaceListeners) fn();
  }
  const lastKey = 'agent-connect.last-destination';
  function remember(value) {
    try { localStorage.setItem(lastKey, JSON.stringify(value)); } catch { /* private window */ }
  }
  function last() {
    try {
      const s = JSON.parse(localStorage.getItem(lastKey));
      if (s?.deviceId && s?.cwd?.startsWith('/')) return { deviceId:s.deviceId, cwd:s.cwd };
    } catch { /* storage unavailable */ }
    return {};
  }
  function draftOf(id) {
    let draft = drafts.get(id);
    if (draft) return draft;
    let value = ctx.sessions.list.getSnapshot().byId[id]?.blank ? last() : {};
    const listeners = new Set();
    draft = {
      id, revision: 0,
      watchLink(fn) {
        linkListeners.add(fn);
        return () => linkListeners.delete(fn);
      },
      readLink: (deviceId, signal) => rpc('targets', { deviceId }, signal),
      get: () => value,
      subscribe(fn) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
      async loadCatalog(device = draft.device) {
        if (!device && value.deviceId) {
          const id = value.deviceId;
          try {
            const targets = await rpc('targets', { previous: draft.previous });
            device = targets.devices?.find(d => d.id === id && d.online);
            if (!device) throw Error('所选 Agent 已离线或还未配对');
          } catch (e) {
            draft.setCatalog({ id, error: e.message });
            return;
          }
        }
        if (!device || device.id !== value.deviceId || drafts.get(id) !== draft) return;
        draft.device = device;
        place(id, device);
        const entry = catalogs.forDevice(device);
        const sync = () => {
          if (draft.entry !== entry || value.deviceId !== device.id || drafts.get(id) !== draft) return;
          const { choices, error } = entry;
          if (!choices && !error) return;
          if (draft.catalog?.choices === choices && draft.catalog?.error === error) return;
          draft.setCatalog({ id: device.id, agent: device.agent, local: device.local, choices, error });
        };
        if (draft.entry !== entry) {
          draft.entry = entry;
          sync();
          void entry.ready.then(sync);
          void entry.complete.then(sync);
        }
        if (!entry.choices?.models?.length) await entry.ready;
      },
      setCatalog(catalog) {
        if (value.deviceId !== catalog.id) return;
        draft.catalog = catalog;
        value = { ...value };
        for (const fn of listeners) fn();
      },
      async pickLocal(adding=false) {
        const { deviceId, cwd } = value, nativeCwd = draft.cwd;
        if ((!deviceId && !adding) || value.sending) return true;
        let path;
        try {
          path = await ctx.uiWorkspace.pickDirectory();
        } catch {
          // DSH Web may not have a native directory picker. Allow manual input.
          return false;
        }
        if (typeof path === 'string' && path.startsWith('/') && drafts.get(id) === draft &&
            !value.sending && value.deviceId === deviceId && value.cwd === cwd && (deviceId || draft.cwd === nativeCwd)) {
          if (adding) {
            if (path!=='/' && path!==(cwd||draft.cwd)) draft.select({...value,...(!deviceId && {nativeCwd:draft.cwd}),additionalDirs:[...new Set([...(!deviceId && value.nativeCwd !== nativeCwd ? [] : value.additionalDirs||[]),path])]});
          } else draft.select({ ...value, cwd: path, manual: false });
        }
        return true;
      },
      applyWorkspace(roots, name, workspaceId) {
        if (value.sending || !roots.length) return;
        const [cwd, ...additionalDirs] = roots;
        if (!value.deviceId && cwd !== draft.cwd) throw Error('主目录已变化，请重新选择');
        const same = (value.cwd || draft.cwd) === cwd && JSON.stringify(value.additionalDirs || []) === JSON.stringify(additionalDirs);
        value = { ...value, ...(value.deviceId ? {cwd, manual:false} : {nativeCwd:cwd}),
          additionalDirs, workspaceName:name || undefined, workspaceId,
          ...(!same && {permission:undefined}) };
        draft.revision++;
        for (const fn of listeners) fn();
      },
      select(next, device) {
        draft.revision++;
        const changed = next.deviceId !== value.deviceId;
        if (changed) draft.catalog = draft.entry = draft.device = undefined;
        // Never carry an explicit grant over to a different device or project.
        if (changed || next.cwd !== value.cwd) {
          if (next.additionalDirs || next.workspaceName) next = {...next, additionalDirs: undefined, workspaceName:undefined,workspaceId:undefined};
        } else if (next.additionalDirs !== value.additionalDirs && next.workspaceId) {
          next = {...next, workspaceId:undefined, workspaceName:undefined};
        }
        if ((changed || next.cwd !== value.cwd || next.additionalDirs !== value.additionalDirs) && next.permission) next = { ...next, permission: undefined };
        value = next;
        if (changed) place(id, device);
        if (device) void draft.loadCatalog(device);
        for (const fn of listeners) fn();
      },
    };
    drafts.set(id, draft);
    return draft;
  }

  // One resolver for the native trigger and /model. Never stack a second
  // wrapper over the draft resolver: Cordis may release effects in either order.
  if (ctx.modelDirectories) extend(ctx, ctx.modelDirectories, 'directoryFor', original => id => {
    if (imported(id)) return importedDirectory?.(id) ?? original(id);
    const local = original(id);
    if (!ctx.sessions.list.getSnapshot().byId[id]?.blank) return local;
    const draft = draftOf(id);
    if (local !== draft.local) {
      draft.local = local;
      draft.directory = draftDirectory(local, draft);
    }
    return draft.directory;
  });

  // A device or sidebar group is a projection. Only a real DSH workspace can
  // supply the native blank Session that owns the hero, editor and local draft.
  extend(ctx, ctx.sessions, 'create', (original) => async (request) => {
    const previous = currentSession(ctx);
    let input = request;
    if (imported(request.workspaceId)) {
      const { projects } = await rpc('projects');
      const project =
        nativeDraftProject(projects, previous?.id) || (await ctx.workspaces.initializeDefault());
      if (!project) throw Error('请先在 DSH 添加工作区');
      const state = ctx.sessions.list.getSnapshot();
      const archived = ctx.workspaces.list.getSnapshot().archivedSessionIds;
      const blank = project.sessionIds.find((id) => {
        const s = state.byId[id];
        const preset = s?.projectionValues?.agentPreset;
        return (
          s?.blank &&
          s.cwd === project.path &&
          !archived.includes(id) &&
          (!request.agentPreset || !preset || preset === request.agentPreset)
        );
      });
      input = {
        workspaceId: project.workspaceId,
        ...(blank && { sessionId: blank }),
        ...(request.agentPreset && { agentPreset: request.agentPreset }),
      };
    }
    const id = await original(input);
    const draft = draftOf(id);
    if (previous?.id && previous.id !== id) {
      if (!draft.get().sending && !draft.get().deviceId) draft.select(last());
      draft.previous = imported(previous.id) ? previous.id : undefined;
    }
    if (imported(request.workspaceId) && !draft.get().sending) {
      const before = draft.revision;
      const { preset, devices } = await rpc('targets', { workspace: request.workspaceId }).catch(() => ({}));
      if (preset && draft.revision === before)
        draft.select(preset, devices?.find(d => d.id === preset.deviceId && d.online));
    }
    return id;
  });

  if (renderAccess) ctx.slots.inject('conversation.input.left', () =>
    ctx.slots.register({
      name: 'conversation.input.left',
      id: 'agent-connect.access',
      inject: id => ({
        draft: !imported(id) && ctx.sessions.list.getSnapshot().byId[id]?.blank ? draftOf(id) : null,
        binding: imported(id) ? ctx.sessions.binding(id) : null,
      }),
    }, ({ draft, binding }) => draft || binding ? renderAccess(draft, binding) : null),
  );

  ctx.slots.inject('conversation.hero.options', () =>
    ctx.slots.register(
      {
        name: 'conversation.hero.options',
        id: 'agent-connect.target',
        order: 10,
        inject: (id) => {
          const draft = draftOf(id);
          draft.cwd = ctx.sessions.list.getSnapshot().byId[id]?.cwd;
          draft.load ||= signal => rpc('targets', { previous: draft.previous }, signal);
          draft.browse ||= (deviceId, path, signal) => rpc('tools', { action: 'projectFolders', deviceId, path }, signal);
          return { draft, open:id => ctx.uiWorkspace.openSession(id), remember,
            warm: catalogs.forDevice, load: draft.load,
            pickLocal: ctx.uiWorkspace.pickDirectory && draft.pickLocal,
            browseLocal: ctx.uiWorkspace.pickDirectory && (() => ctx.uiWorkspace.pickDirectory()),
            browse: draft.browse,
          };
        },
      },
      AgentChoice,
    ),
  );

  // Let DSH finish ordinary prompts and slash commands itself. Only an explicit
  // destination on its blank page passes the first ordinary send to the scheduler.
  extend(
    ctx,
    ctx.conversation,
    'sendSession',
    (original) => async (session, text, ids, mode, signal, accept) => {
      const id = session.sessionId;
      const draft = drafts.get(id);
      const selection = draft?.get();
      const binding = ctx.sessions.binding?.(id);
      const target = draft || binding;
      const goal = target && goalModes.get(target);
      if (goal && (imported(id) || selection?.deviceId === goal.deviceId)) {
        if (!text.trim()) throw Error('请填写持续目标');
        const accepted = accept;
        accept = (...args) => {
          if (goalModes.get(target) === goal) {
            goalModes.delete(target);
            goal.clear();
          }
          return accepted?.(...args);
        };
        if (!/^\s*\/goal(?:\s|$)/.test(text)) text = '/goal ' + text;
      }
      if (!selection?.deviceId) {
        if (!selection?.additionalDirs?.length) return original(session, text, ids, mode, signal, accept);
        const row = ctx.sessions.list.getSnapshot().byId[id];
        if (selection.sending) throw Error('正在发送，请稍候');
        if (!row?.blank || !row.cwd || row.cwd !== selection.nativeCwd) {
          draft.select({});
          throw Error('当前工作区已变化，请重新选择附加项目');
        }
        draft.select({...selection, sending:true});
        const configure = additionalDirs => rpc('nativeRoots', {sessionId:id,cwd:row.cwd,additionalDirs});
        try {
          await configure(selection.additionalDirs);
          signal?.throwIfAborted();
          const result = await original(session,text,ids,mode,signal,accept);
          draft.select({});
          return result;
        } catch (error) {
          if (ctx.sessions.list.getSnapshot().byId[id]?.blank) await configure([]).catch(()=>{});
          draft.select(selection);
          throw error;
        }
      }
      if (!ctx.sessions.list.getSnapshot().byId[id]?.blank)
        throw Error('新对话状态已变化，请重新选择 Agent 后再发送');
      if (selection.sending) throw Error('正在发送，请稍候');
      if (!selection.cwd) throw Error('请先选择该 Agent 上的项目');
      const { model, effort, permission } = selection;
      const intent = JSON.stringify([selection.deviceId, selection.cwd, selection.additionalDirs, selection.workspaceName, selection.workspaceId, model, effort, permission, text, ids]);
      if (draft.intent !== intent) {
        draft.intent = intent;
        draft.requestKey = crypto.randomUUID();
      }
      draft.select({ ...selection, sending: true });
      try {
        const { attachments } = await ctx.conversation.serializeDraftAttachments(ids);
        const result = await rpc(
          'dispatch',
          {
            draftId: id,
            requestKey: draft.requestKey,
            text,
            deviceId: selection.deviceId,
            cwd: selection.cwd,
            ...(selection.workspaceName && {workspaceName:selection.workspaceName,workspaceId:selection.workspaceId}),
            ...(selection.additionalDirs?.length && {additionalDirs:selection.additionalDirs}),
            ...(model && { model, ...(effort && { effort }) }), ...(permission && { permission }),
            attachments,
          },
          signal,
        );
        if (result?.draftError) {
          draft.intent = undefined;
          throw Error(result.draftError);
        }
        remember({deviceId:selection.deviceId, cwd:selection.cwd});
        accept?.();
        for (const attachment of ids) ctx.conversation.releaseDraftAttachment(attachment);
        draft.select({});
        draft.intent = undefined;
        if (currentSession(ctx)?.id === id) ctx.uiWorkspace.openSession(result.sessionId);
        return { kind: 'success' };
      } catch (e) {
        draft.select(selection);
        throw e;
      }
    },
  );
  ctx.remote.$on('api-session/removed', id => { drafts.delete(id); place(id); });
  ctx.effect(() => () => {
    catalogs.dispose();
    drafts.clear();
    destinations.clear();
    workspaceListeners.clear();
    linkListeners.clear();
  });
  draftOf.refreshDispatch = () => {
    const devices = new Set([...drafts.values()].filter(d => d.device?.provider === 'kimi').map(d => d.device.id));
    for (const id of devices) catalogs.invalidate(id);
    for (const draft of drafts.values()) if (draft.device?.provider === 'kimi') void draft.loadCatalog();
  };
  return draftOf;
}
