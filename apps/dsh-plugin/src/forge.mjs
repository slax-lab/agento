import { forgeDiff } from './git.mjs';

const serviceKey = 'agentConnectForgePanel';
const worktree = {
  editable: false,
  blocker: 'read-only',
  request: null,
  created: null,
  creation: null,
  failure: null,
  missing: null,
  restoration: null,
  waiting: null,
};
const owned = (id) => typeof id === 'string' && id.startsWith('agent-connect-');

export class RemoteForge {
  constructor(ctx, source) {
    this.ctx = ctx;
    this.source = source;
    this.cache = new Map();
    this.listeners = new Map();
    this.queue = Promise.resolve();
    this.ready = ctx.storage.backend
      .get('json')
      .kv.open({
        name: 'agent_connect_forge',
        version: 1,
        tables: [],
        hasGlobal: true,
      })
      .then(async (unit) => {
        this.unit = unit;
        const { global } = await unit.loadAll();
        this.saved = global ?? {};
      });
    ctx.effect(() => () => this.close());
  }
  async close() {
    await this.queue;
    await this.ready;
    await this.unit.close();
  }
  invalidate(id) {
    if (this.cache.delete(id) || this.listeners.has(id)) this.notify(id);
  }
  notify(id) {
    for (const listener of this.listeners.get(id) ?? []) listener();
  }
  row(id) {
    const row = this.source.rows.get(id)?.row;
    if (!row) throw Error('该 Agent 会话不可用');
    return row;
  }
  // Never turn a device cwd into the host cwd. Only the device resolves it.
  async read(id, refresh = false) {
    await this.source.start();
    const row = this.row(id);
    const empty = { repository: null, readiness: null, urls: [] };
    // Project only wire data from this checkout. A local GitHub login and
    // a matching branch do not establish a remote pull request.
    if (!row.cwd?.startsWith('/') || row.cwd === '/') return empty;
    const cached = this.cache.get(id);
    if (cached && (!refresh || cached.pending) && cached.key === row.cwd && cached.until > Date.now())
      return cached.result;
    const entry = { key: row.cwd, until: Date.now() + 120000, pending: true };
    entry.result = (async () => {
      try {
        const git = await this.source.call('workspaceDiff', { key: row.id, forge: true, refresh });
        if (!git?.sha || typeof git.diff !== 'string') return empty;
        const ref = typeof git.pullRequest === 'string' && this.ctx.forge.changeRequestFromUrl(git.pullRequest);
        if (!ref) return { ...empty, git };
        const repository = ref.repository;
        const readiness = await this.ctx.forge.readiness(repository, AbortSignal.timeout(12000)).catch(() => null);
        return { git, repository, readiness, urls: [this.ctx.forge.changeRequestUrl(ref)] };
      } catch (e) {
        entry.until = Date.now() + 5000;
        return { ...empty, error: e.message };
      } finally {
        entry.pending = false;
      }
    })();
    this.cache.delete(id);
    this.cache.set(id, entry);
    if (this.cache.size > 32) this.cache.delete(this.cache.keys().next().value);
    return entry.result;
  }
  entries(id, data) {
    const bindings = { ...Object.fromEntries(data.urls.map((url) => [url, 'discover'])), ...this.saved[id] };
    return Object.entries(bindings).filter(([, action]) => action !== 'dismiss');
  }
  session(id, data) {
    // Detached projection input solely for the official GitHub controller's
    // binding checks. /dev/null cannot be inspected as a host git checkout.
    const seed = this.entries(id, data).map(([url, action], seq) => ({
      type: 'plugin:forge-session/binding',
      ignorable: true,
      seq,
      time: 0,
      data: { url, action },
    }));
    // DSH 0.3 folds bindings over a ReadonlySessionData view. Preparing a
    // store session would require writable data and may claim a real session.
    const header = { id, cwd: '/dev/null' };
    const view = {
      header, inheritedEventCount: 0, seq: seed.length, isEmpty: !seed.length,
      snapshotEvents: (from = 0, to = seed.length) => seed.slice(from, to),
      eventAt: (seq) => seed[seq],
    };
    return { id, header, readonlyView: () => view };
  }
  bind(id, url, action) {
    const next = this.queue.then(async () => {
      await this.ready;
      this.row(id);
      const ref = this.ctx.forge.changeRequestFromUrl(url);
      if (!ref) throw Error('DSH 未识别此变更请求地址');
      const canonical = this.ctx.forge.changeRequestUrl(ref);
      const saved = { ...this.saved, [id]: { ...this.saved[id], [canonical]: action } };
      await this.unit.setGlobal(saved);
      this.saved = saved;
      this.notify(id);
    });
    this.queue = next.catch(() => {});
    return next;
  }
  async *follow(id, signal) {
    await this.ready;
    const listeners = this.listeners.get(id) ?? new Set();
    this.listeners.set(id, listeners);
    let wake,
      dirty = true;
    const notify = () => {
      dirty = true;
      wake?.();
    };
    listeners.add(notify);
    const watches = new Map();
    signal.addEventListener('abort', notify, { once: true });
    try {
      while (!signal.aborted) {
        if (!dirty)
          await new Promise((resolve) => {
            wake = resolve;
          });
        if (signal.aborted) break;
        dirty = false;
        const data = await this.read(id);
        const row = this.row(id);
        const entries = this.entries(id, data).map(([url, action]) => {
          const ref = this.ctx.forge.changeRequestFromUrl(url) ?? null;
          const update = ref ? this.ctx.forge.latest(ref) ?? null : null;
          return { url, origin: action === 'track' ? 'tracked' : 'discovered', ref, update };
        });
        const visible = new Set(entries.map((e) => e.url));
        for (const [url, stop] of watches)
          if (!visible.has(url)) {
            stop();
            watches.delete(url);
          }
        for (const e of entries)
          if (e.ref && !watches.has(e.url)) watches.set(e.url, this.ctx.forge.watch(e.ref, notify));
        const git = data.git;
        const files = git ? forgeDiff(git, null).files : [];
        yield {
          directory: row.cwd || '',
          checkout: git
            ? {
                state: 'ready',
                checkout: {
                  root: row.cwd,
                  branch: git.branch || null,
                  linked: false,
                  commit: git.commit || null,
                },
              }
            : { state: 'none' },
          repository: data.repository,
          readiness: data.readiness,
          worktree,
          changeRequests: entries.map((e) => ({ ...e, snapshot: e.update?.snapshot ?? null })),
          local: git
            ? {
                base: git.sha,
                files: files.map(({ path, additions, deletions, binary }) => ({
                  path,
                  additions,
                  deletions,
                  binary,
                })),
              }
            : null,
        };
      }
    } finally {
      signal.removeEventListener('abort', notify);
      listeners.delete(notify);
      if (!listeners.size) this.listeners.delete(id);
      for (const stop of watches.values()) stop();
    }
  }
  async call(method, id, args) {
    await this.ready;
    if (method === 'track' || method === 'dismiss') return this.bind(id, args[0], method);
    const data = await this.read(id, method === 'refresh');
    if (method === 'refresh') {
      for (const [url] of this.entries(id, data)) {
        const ref = this.ctx.forge.changeRequestFromUrl(url);
        if (ref) this.ctx.forge.refresh(ref);
      }
      this.notify(id);
      return;
    }
    const git = data.git;
    if (method === 'localDiff' || method === 'localText') {
      if (!git) throw Error(data.error || '远端未提供 Git 改动');
      // The native changes tab opens the default branch scope first.
      // A provider without a fork point can only compare against HEAD.
      const scope = args[0];
      const headOnly = git.sha === 'HEAD' || this.row(id).provider?.startsWith('kimi');
      if (scope.head || scope.commits || (scope.base && scope.base !== git.sha))
        throw Error('远端未提供所选基准的比较。');
      if (scope.kind !== 'branch' && !(headOnly && scope.kind === 'uncommitted'))
        throw Error('远端未提供所选范围的改动。');
      const diff = forgeDiff(git, scope.kind === 'branch' ? git.sha : null);
      if (method === 'localDiff') return diff;
      const path = args[1];
      const file = diff.files.find(f => f.path === path);
      if (!file || file.binary || file.oversized || file.status === 'deleted' ||
          !path || path.startsWith('/') || path.split('/').includes('..'))
        throw Error('无法读取此改动的文件内容');
      const row = this.row(id);
      const result = await this.source.call('studio', {action:'artifact',key:row.id,path});
      if (this.row(id).id !== row.id) throw Error('文件来源已变化');
      return new TextDecoder('utf-8', {fatal:true}).decode(Buffer.from(result.dataBase64, 'base64'));
    }
    if (method === 'diffBases')
      return {
        automatic: git && git.sha !== 'HEAD' && this.row(id).provider?.startsWith('kimi') !== true ? { name: git.sha, worktree: false } : null,
        remote: [],
        local: [],
      };
    if (method === 'worktreeCleanup') return null;
    // Code-host reads and confirmed actions use the same native controller and
    // GitHub provider as ordinary DSH sessions, including head-SHA checks.
    if (
      /^changeRequest(Checks|Commits|Diff|Text|Viewed|Review|ReviewWrite)$/.test(method) ||
      [
        'setFileViewed',
        'submitReview',
        'markReady',
        'merge',
        'rerunChecks',
        'requestReviews',
        'reviewerCandidates',
        'updateBranch',
      ].includes(method)
    ) {
      return this.ctx.forgePanel[method](this.session(id, data), ...args);
    }
    throw Error('当前远端 Agent 未提供此 Git 操作');
  }
}

export function forgeEndpoint(ctx, adapter) {
  const native = ctx.forgePanel;
  const endpoint = { typertRemote: null };
  endpoint.typertRemote = Object.freeze({ service: endpoint, serviceKey, namespace: 'forgePanel' });
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(native))) {
    if (name === 'constructor' || typeof native[name] !== 'function') continue;
    endpoint[name] = (id, ...args) => {
      if (owned(id))
        return name === 'follow' ? adapter.follow(id, args.at(-1)) : adapter.call(name, id, args);
      return native[name](id, ...args);
    };
  }
  ctx.provide(serviceKey, endpoint);
}
