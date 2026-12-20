import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import QRCode from 'qrcode';
import { Local, history, artifact } from './local.mjs';
import { Authorization, MCP, http, connectSocket, launch } from './net.mjs';
import { Storage } from './storage.mjs';
import { Usage } from './usage.mjs';

async function desktopLogin(home) {
  const file = join(process.env.CODEX_HOME || join(home, '.codex'), 'auth.json');
  const auth = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  const accessToken = auth?.tokens?.access_token;
  if (!accessToken) throw Error('请先在 Codex 桌面端登录');
  const payload = accessToken.split('.');
  if (payload.length !== 3) throw Error('请在 Codex 桌面端重新登录');
  const { exp } = JSON.parse(Buffer.from(payload[1], 'base64url'));
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) throw Error('本机 Codex 登录已失效');
  return { source: 'desktop', accessToken, refreshToken: '', expiresAt: exp * 1000 };
}

export class Environment {
  constructor(onEvent, system, invoke, version, home = process.env.HOME || homedir()) {
    this.home = home;
    this.system = system;
    this.onEvent = onEvent;
    this.closed = false;
    this.abort = new AbortController();
    this.sockets = new Set();
    const store = (this.store = new Storage(join(home, 'Library/Application Support/Agent Connect DSH')));
    this.local = new Local(home, store);
    this.ai = new MCP(store, invoke, version);
    this.internal = new MCP(store, invoke, version, true);
    this.auth = new Authorization();
    this.usage = new Usage(home, store);
    this.flags = {};
    this.phone = {};
    let last = Date.now();
    this.wake = setInterval(() => {
      const now = Date.now(),
        gap = now - last;
      last = now;
      if (this.started && gap > 60000) void invoke('resumeConnections', {}).catch(() => {});
    }, 20000);
    this.wake.unref();
  }
  emit(kind, value) {
    if (this.closed) return;
    switch (kind) {
      case 'settings':
        this.flags = Object.fromEntries(
          value.localAgents.map((a) => [a.id, value.preferences.localAgents?.[a.id]?.enabled ?? a.enabled]),
        );
        return this.onEvent('agentSettings', {
          localAgents: { ...this.flags },
          installed: Object.fromEntries(value.localAgents.map(a => [a.id, !!a.installed])),
          fullAccess: Object.fromEntries(value.localAgents.map(a => [a.id, a.fullAccess ?? true])),
        });
      case 'relay':
        if (this.phone.qr !== value.qr) this.image = null;
        this.phone = value;
        return;
      case 'login': {
        const { provider = '', code = '', error = '', complete = false, url } = value;
        if (url)
          void Promise.resolve()
            .then(() => launch(url))
            .catch((e) => this.emit('login', { provider, error: e.message }));
        return this.onEvent(kind, { provider, code, error, complete });
      }
      case 'usageRecords':
      case 'usageModel':
      case 'usageModels':
      case 'usageSummaryStatus':
        return this.usage.receive(kind, value);
      case 'dispatchTasks': {
        // Only identifiers travel to the sidebar. Ordinary drafts also use
        // the task journal. Never classify them by titles or prompt text.
        for (const r of value.rows) {
          if (!r.taskId || r.taskId === r.source || this.delegated?.has(r.taskId)) continue;
          const legacy = r.source === '' || r.source?.startsWith('[') ||
            /^(?:[a-f0-9]{64}|(?:wait|background|cluster)-[a-f0-9-]{36})\.\d+$/.test(r.requestKey);
          if (!(r.delegated ?? legacy) && r.source !== 'session-' + r.requestKey) continue;
          (this.delegated ??= new Set()).add(r.taskId);
          this.onEvent('delegated', r.taskId);
        }
        return;
      }
      case 'snapshot':
      case 'dshChat':
      case 'dshInteraction':
      case 'dshReady':
      case 'fatal':
        return this.onEvent(kind, structuredClone(value));
    }
  }
  /** @returns {Promise<{paused:boolean, image?:string} & Record<string,any>>} */
  async phoneInfo() {
    const { qr, ...state } = this.phone;
    if (qr && state.desktop) state.link = qr;
    else if (qr) {
      this.image ??= QRCode.toDataURL(qr, { margin: 2, scale: 6 }).then((url) => url.split(',')[1]);
      state.image = await this.image;
    }
    return structuredClone({ ...state, paused: this.store.prefs.relayEnabled === false });
  }
  socket(url, headers, relay) {
    return connectSocket(url, headers, relay, this.sockets);
  }
  async call(kind, p) {
    const {
      store,
      home,
      abort: { signal },
    } = this;
    signal.throwIfAborted();
    switch (kind) {
      case 'load':
        return store.vault.account(p.provider).loadJSON();
      case 'save':
        return store.vault.account(p.provider).saveJSON(p.value);
      case 'preferencesLoad':
        await this.ai.configure();
        this.started = true;
        return structuredClone(store.prefs);
      case 'preferencesSave':
        store.write('preferences', p);
        store.prefs = structuredClone(p);
        return this.ai.configure();
      case 'cacheLoad':
        try {
          return store.load('conversations');
        } catch {
          return {};
        }
      case 'cacheSave':
        return store.write('conversations', p);
      case 'conversationCacheRead':
      case 'conversationCacheWrite':
      case 'conversationCacheTouch':
      case 'conversationCacheRemove':
        return store.cache(kind, p);
      case 'openCodeModels':
        return this.local.openCodeModels();
      case 'kimiModels':
        return this.local.kimiModels();
      case 'localCatalog':
        return structuredClone(this.local.catalog());
      case 'localArtifact':
        return artifact(p.path, p.cwd);
      case 'claudeArchives':
      case 'claudeRestore':
      case 'claudeSessions':
      case 'claudeFork':
      case 'claudeManage':
      case 'claudeHistory':
        return history(home, kind, p);
      case 'createLocalWorkspace':
        if (!isAbsolute(p.path) || p.path.includes('\0')) throw Error('无效的项目路径');
        await mkdir(p.path, { recursive: true });
        return null;
      case 'http':
      case 'relayHttp':
      case 'binaryHTTP':
        return http(kind, p, signal);
      case 'sha256':
        return createHash('sha256').update(p.text).digest('base64url');
      case 'desktopLogin':
        return desktopLogin(home);
      case 'key':
        return store.vault.device(p, this.system);
      case 'authorize':
        return this.auth.start(p.url, p.state);
      case 'cancelAuthorization':
        return this.auth.cancel?.();
      case 'aiStatus':
        return this.ai.status();
      case 'aiCopyConfig':
        return this.ai.copy();
      case 'kimiProbe': return this.internal.discovered.delete(p.device);
      case 'kimiDetected': return this.internal.discovered.has(p.device);
      case 'kimiMcp':
        return this.internal.kimi(p.device, p.op);
      case 'mcpBridge':
        return this.internal.bridge(p.source, p.args);
      case 'dispatchConfig':
        return this.internal.config(p.source);
      case 'dispatchBind':
        return this.internal.bind(p.source, p.conversation);
      default:
        throw Error('不支持的操作');
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.wake);
    this.abort.abort();
    this.auth.cancel?.();
    this.ai.close();
    this.internal.close();
    for (const ws of this.sockets) ws.terminate();
    this.sockets.clear();
    this.local.close();
    try {
      this.usage.close();
    } finally {
      this.store.close();
    }
  }
}
