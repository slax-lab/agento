import { forwardingPeer } from '@agento/core/agent-profiles';
import { forkPrompt } from './branch-text.mjs';
import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { localAgentIDs } from '@agento/core/local-launch';
import { splitMedia } from '@agento/core/media';
import { visibleUserText, sessionId } from './history.mjs';
import { draftTargets } from './draft-routing.mjs';
import { nativeWorkspacePath, registryProjects } from './native-projects.mjs';
import { enabled, requireFeature } from './enhancements.mjs';

const redact = (text) =>
  text.replace(/\b(?:(?:npm_|gh[pousr]_|github_pat_|sk-)[\w-]{16,}|Bearer [\w.~-]{16,})/gi, '[已隐藏凭证]');
const changed = '原对话已变化，请重新选择分叉位置';
const unavailable = '目标设备或项目已不可用，请重新选择';
const local = 'dsh';
const limit = 180000;
const paths = (source) => registryProjects(source.ctx.workspaceRegistry);

// Agent ids are scoped to a provider/account. Only local adapters and
// unambiguous machine names identify a shared filesystem. Cloud repository
// names and arbitrary aliases are not filesystem identities.
const hostKey = (name) =>
  name
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/\.local$/, '');
const localAdapter = (d) => d?.remoteId === 'localhost' && localAgentIDs.includes(d.provider);

function remoteHost(device) {
  if (!device || !['codex', 'kimi'].includes(device.provider)) return;
  const name = device.hostName || device.name?.replace(/^账号 \d+ · /, '');
  if (!name || (!device.hostName && !/^[^./]+\.local\.?$/i.test(name))) return;
  return hostKey(name);
}

function sharedPath(source, id, targetId, cwd) {
  if (
    typeof cwd !== 'string' ||
    !cwd.startsWith('/') ||
    cwd === '/' ||
    cwd.includes('\0') ||
    cwd.length > 4096
  )
    return;
  const devices = source.index.devices;
  const origin = source.rows.get(id)?.row;
  const from = devices.find((d) => d.id === origin?.deviceId);
  const to = devices.find((d) => d.id === targetId);
  const fromLocal = origin ? localAdapter(from) : source.localIds.has(id);
  const toLocal = targetId === local || localAdapter(to);
  if (fromLocal && toLocal) return cwd;
  if (from?.provider === 'relay' && to?.provider === 'relay' && from.remoteId && to.remoteId &&
      forwardingPeer(from.remoteId) === forwardingPeer(to.remoteId) &&
      [from,to].every(d=>localAgentIDs.includes(d.hostName) || d.nativeHost===true)) return cwd;
  const here = hostKey(hostname());
  const host = fromLocal ? here : remoteHost(from);
  if (!host || host !== (toLocal ? here : remoteHost(to))) return;
  const providers = devices
    .filter((d) => d.status === 'online' && remoteHost(d) === host)
    .map((d) => d.provider);
  if (new Set(providers).size !== providers.length) return;
  // A matching remote name alone cannot preselect an unknown local path.
  if (!fromLocal && toLocal) {
    const known =
      targetId === local
        ? paths(source).some((w) => w.path === cwd)
        : source.index.sessions.some((s) => s.deviceId === targetId && s.cwd === cwd);
    if (!known) return;
  }
  return cwd;
}

export function forkTargets(source, id) {
  const row = source.rows.get(id)?.row;
  if (!row && !source.localIds.has(id)) throw Error('找不到原对话');
  const all = draftTargets(source).devices;
  const current = all.find((d) => d.id === row?.deviceId);
  const projects = paths(source);
  const devices = enabled(source.preferences?.state, 'handoff')
    ? all.filter((d) => d.online && !d.reconnecting && d.id !== row?.deviceId)
    : [];
  if (
    row &&
    enabled(source.preferences?.state, 'handoff') &&
    (projects.length || source.ctx.workspaceRegistry.create) &&
    source.ctx.get('sessionData')
  )
    devices.unshift({
      id: local,
      label: 'DSH · 本机',
      provider: 'dsh',
      local: true,
      projects: projects.map((w) => w.path),
    });
  return {
    provider: row?.provider,
    current: current?.label || (row ? row.provider : 'DSH · 本机'),
    devices,
  };
}

// Only transfer committed, visible dialogue. Never replay tool calls, approvals,
// model reasoning, the system head, file receipts or transport metadata.
export function dialogue(events, atSeq) {
  let pending,
    last,
    size = 0;
  const messages = [];
  for (const event of events) {
    if (atSeq != null && event.seq > atSeq) break;
    const { type, data } = event;
    if (type === 'turn/start') pending = [];
    if (!pending) continue;
    if (type === 'turn/end') {
      for (const message of pending) {
        size += message.text.length;
        if (size > limit) throw Error('对话过长，请选择更早的分叉位置或使用原生分叉');
        messages.push(message);
      }
      last = event.seq;
      pending = undefined;
      continue;
    }
    const human = type === 'user/message' && data.source?.kind === 'user';
    const msg = human ? data : type === 'assistant/message' ? data.message : null;
    if (!msg || (!human && msg.role !== 'assistant')) continue;
    if (human && Array.isArray(data.source.agentConnectBranch)) {
      for (const m of data.source.agentConnectBranch) {
        if (!['user', 'assistant'].includes(m?.role) || typeof m.text !== 'string') continue;
        pending.push({ role: m.role, text: redact(m.text) });
      }
      continue;
    }
    const raw = msg.content
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
    const text = human ? visibleUserText(splitMedia(raw).text) : raw.trim();
    if (text) {
      pending.push({ role: human ? 'user' : 'assistant', text: redact(text) });
    }
  }
  if (atSeq != null && last !== atSeq) throw Error(changed);
  if (!messages.some((m) => m.role === 'user')) throw Error('没有可分叉的已结束问答');
  return messages;
}

async function read(source, { sessionId: id, atSeq, turn }) {
  if (atSeq !== undefined && (!Number.isSafeInteger(atSeq) || atSeq < 0 || turn !== undefined))
    throw Error(changed);
  if (!source.rows.has(id)) {
    if (!source.localIds.has(id) || turn !== undefined) throw Error(changed);
    const query = source.ctx.get('sessionQuery');
    if (!query?.observeSession) throw Error('当前 DSH 不提供会话读取接口');
    const snapshot = await query.observeSession(id);
    try {
      if (
        atSeq > snapshot.cursor ||
        snapshot.header.id !== id ||
        ['side', 'subagent'].includes(snapshot.header.origin)
      )
        throw Error(changed);
      return {
        cwd: snapshot.header.cwd || paths(source).find((w) => w.workspace.sessionIds.includes(id))?.path,
        messages: dialogue(await snapshot.data.readEvents(0, (atSeq ?? snapshot.cursor) + 1), atSeq),
      };
    } finally {
      snapshot[Symbol.dispose]();
    }
  }
  const { thread, done } = source.acquire(id);
  try {
    await thread.watch;
    const h = thread.history;
    if (!thread.live && !thread.closed)
      await new Promise((resolve) => {
        const check = () => {
          if (thread.live || thread.closed) finish();
        };
        const finish = () => {
          clearTimeout(timer);
          thread.listeners.delete(check);
          resolve();
        };
        const timer = setTimeout(finish, 8000);
        thread.listeners.add(check);
      });
    await thread.mediaQueue;
    if (!thread.live || thread.closed) throw Error('原对话还未同步，请连接后再试');
    const generation = h.generation;
    // Resolve the selected event before fetching older pages shifts array indices.
    if (atSeq !== undefined && h.records[atSeq - h.base]?.type !== 'turn/end') throw Error(changed);
    const cutoff = atSeq === undefined ? turn : h.keys[atSeq - h.base]?.turnId;
    if ((turn !== undefined || atSeq !== undefined) && (!cutoff || !h.closed.has(cutoff)))
      throw Error(changed);
    for (let i = 0; h.hasMore; i++) {
      if (i >= 50) throw Error('历史页数过多，请使用原生分叉');
      const before = h.older.size;
      await source.loadOlder(id, thread);
      if (thread.closed || !thread.live || h.generation !== generation) throw Error(changed);
      if (before === h.older.size) throw Error('历史未完整加载，请稍后再试');
    }
    const end = cutoff && h.keys.findIndex((k, i) => k.turnId === cutoff && h.records[i].type === 'turn/end');
    if (cutoff && !(end >= 0)) throw Error(changed);
    const records = cutoff ? h.records.slice(0, end + 1) : h.records;
    return { cwd: source.rows.get(id)?.row.cwd, messages: dialogue(records) };
  } finally {
    done();
  }
}

// DSH session format v4, matching the native chat importer. A blank system
// head lets DSH install the selected preset on the first subsequent prompt.
export function seedDialogue(messages, title) {
  const events = [],
    time = Date.now();
  const add = (type, data, append = false) =>
    events.push({ type, data, time, seq: events.length, ...(append && { surfaceOp: 'append' }) });
  let turn = 0,
    step = 1,
    answered = false;
  const end = () => {
    add('step/end', { turn, step });
    add('turn/end', { turn, reason: { kind: 'completed' } });
    if (turn === 1 && title) add('session/title', { title, messageSeqs: [], source: { kind: 'user' } });
  };
  for (const { role, text } of messages) {
    const message = { id: randomUUID(), role, content: [{ type: 'text', text }] };
    if (role === 'user') {
      if (turn) end();
      turn++;
      step = 1;
      answered = false;
      add('turn/start', { turn });
      add('step/start', { turn, step });
      if (turn === 1)
        add(
          'system/message',
          {
            turn,
            step,
            message: {
              id: randomUUID(),
              role: 'system',
              content: [],
              source: { kind: 'system-prompt' },
            },
          },
          true,
        );
      add('user/message', { ...message, source: { kind: 'user' } }, true);
    } else if (turn) {
      if (answered) {
        add('step/end', { turn, step });
        add('step/start', { turn, step: ++step });
      }
      answered = true;
      add(
        'assistant/message',
        {
          turn,
          step,
          message: { ...message, source: { kind: 'model', provider: 'agento', model: 'imported' } },
          stream: [],
        },
        true,
      );
    }
  }
  if (turn) end();
  return events;
}

async function importDSH(source, cwd, messages, title) {
  // DSH canonicalizes the local directory and reuses any existing registration.
  // Only the confirmed target directory reaches the workspace registry.
  const registry = source.ctx.workspaceRegistry;
  const workspace = paths(source).find((w) => w.path === cwd)?.workspace || (await registry.create?.(cwd));
  const path = nativeWorkspacePath(registry, workspace);
  if (!path) throw Error(unavailable);
  const id = randomUUID(),
    seed = seedDialogue(messages, title),
    signal = AbortSignal.timeout(30000);
  const data = await source.ctx
    .get('sessionData')
    .create(
      { version: 4, id, createdAt: seed[0].time, cwd: path, isSeeded: false },
      { seed, signal },
    );
  const handle = await source.ctx.agents.createFromData(data, { mode: 'create', signal });
  await handle.dispose();
  await workspace.attachSession(id);
  return { id };
}

export async function crossFork(source, input) {
  await requireFeature(source, 'handoff');
  const { sessionId: id, deviceId, action } = input;
  if (typeof id !== 'string' || typeof deviceId !== 'string') throw Error(unavailable);
  const { messages, cwd: original } = await read(source, input);
  const defaultCwd = sharedPath(source, id, deviceId, original);
  const revision = sessionId(JSON.stringify([id, deviceId, defaultCwd, input.atSeq, input.turn, messages]));
  if (action === 'forkPreview') {
    if (deviceId !== local) forkPrompt(messages);
    return { revision, defaultCwd, count: messages.length, last: messages.at(-1).text.slice(0, 150) };
  }
  if (action !== 'forkTo' || input.confirm !== id || revision !== input.revision) throw Error(changed);
  await requireFeature(source, 'handoff');
  const target = forkTargets(source, id).devices.find((d) => d.id === deviceId);
  const cwd = input.cwd ?? defaultCwd;
  if (
    !target ||
    typeof cwd !== 'string' ||
    cwd === '/' ||
    !cwd.startsWith('/') ||
    cwd.includes('\0') ||
    cwd.length > 4096
  )
    throw Error(unavailable);
  if (deviceId === local) {
    const name = source.rows.get(id)?.row.title || messages[0].text;
    const title = '分叉 · ' + Array.from(redact(name).replace(/\s+/g, ' ').trim()).slice(0, 50).join('');
    return importDSH(source, cwd, messages, title);
  }
  const child = await source.call('forkTo', { deviceId, cwd, prompt: forkPrompt(messages) });
  if (
    !child?.id ||
    !child.remoteId ||
    child.deviceId !== deviceId ||
    child.id === source.rows.get(id)?.row.id
  )
    throw Error('分叉结果异常，请检查目标设备');
  const childId = sessionId(child.id);
  if (!source.rows.has(childId))
    source.updateIndex({
      ...source.index,
      sessions: [child, ...source.index.sessions.filter((s) => s.id !== child.id)],
    });
  if (!source.rows.has(childId)) throw Error('分叉已创建，请刷新目标设备的会话列表');
  return { id: childId };
}
