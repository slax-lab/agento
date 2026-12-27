import { posix } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';

const localProviders = new Set(['claude', 'codex-local', 'kimi-local', 'opencode', 'hermes-local']);
const owns = (v) => typeof v === 'string' && v.startsWith('agent-connect-');
const maximum = 2 * 1024 * 1024;

function scopeOf(source, id) {
  const row = source.rows.get(id)?.row;
  const device = row && source.index.devices.find((d) => d.id === row.deviceId && d.provider === row.provider);
  if (!device || device.access !== 'ready' || device.status !== 'online')
    throw Error('对话已移除或设备离线，请重新连接后查看');
  const root = row.cwd && posix.resolve('/', row.cwd);
  if (!row.cwd?.startsWith('/') || root === '/') throw Error('对话没有可用的项目目录');
  return { root, row, local: localProviders.has(row.provider) && device.remoteId === 'localhost' };
}

// Remote Kimi checks the session's main and additional directories itself.
const hostScoped = (row, local) => !local && row.provider === 'kimi';
function locate(root, path, base = root, outside = false) {
  if (
    typeof path !== 'string' ||
    path.length > 8192 ||
    /[\0\r\n]/.test(path) ||
    /^(?:[a-z][\w+.-]*:|\/\/)/i.test(path)
  )
    throw Error('无效的项目文件路径');
  const value = posix.resolve(base, path);
  if (value === '/' || (!outside && value !== root && !value.startsWith(root + '/')))
    throw Error('只能访问当前项目目录内的文件');
  return value;
}

function number(value, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw Error('文件读取范围无效');
  return value;
}

export function fileResult(method, path, bytes, options = {}) {
  const meta = {
    absolutePath: path,
    bytes: bytes.length,
    version: createHash('sha256').update(bytes).digest('hex'),
  };
  if (method === 'stat') return meta;
  if (method === 'readBytes') {
    const offset = number(options.range?.offset ?? 0, 0);
    const length = options.range ? number(options.range.length ?? maximum, 1, maximum) : bytes.length;
    const data = new Uint8Array(bytes.subarray(offset, offset + length));
    return { ...meta, data, offset, eof: offset + data.length >= bytes.length };
  }
  if (method !== 'read') throw Error('不支持该文件操作');
  const offset = number(options.offset ?? 1, 1);
  const limit = number(options.limit ?? 5000, 1, 5000);
  let start = 0,
    end = 0,
    lines = 0;
  for (let i = 1; i < offset && start < bytes.length; i++) {
    const next = bytes.indexOf(10, start);
    start = next === -1 ? bytes.length : next + 1;
  }
  end = start;
  while (end < bytes.length && lines < limit) {
    const next = bytes.indexOf(10, end);
    end = next === -1 ? bytes.length : next + 1;
    lines++;
  }
  const page = bytes.subarray(start, end > start && bytes[end - 1] === 10 ? end - 1 : end);
  if (page.length > maximum) throw Error('本页文本超过 2 MB，请缩小读取范围');
  if (page.includes(0)) throw Error('该文件不支持文本预览');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(page);
  return { ...meta, text, offset, lines, eof: end === bytes.length };
}

// No polling loop on a sleeping device. Refreshing/reopening a tab always
// reads the current file. Keep the observation stream open until the tab exits.
async function* changes(source,row,path,signal) {
  const id=randomUUID();
  let dirty=false, closed=false, wake;
  const notify=(end=false)=>{closed ||= end;dirty=true;wake?.();};
  const abort=()=>notify(true);
  source.fileListeners??=new Map();
  source.fileListeners.set(id,notify);
  signal.addEventListener('abort',abort,{once:true});
  const request={key:row.id,path,id};
  try {
    let watching=false;
    if ((row.sourceProvider || row.provider)==='codex') {
      try {await source.call('studio',{action:'watchFile',...request});watching=true;}
      catch { /* Older devices have only read support. */ }
    }
    if (signal.aborted) return;
    yield {kind:'ready'};
    while (!closed && !signal.aborted) {
      if (!dirty) await new Promise(resolve=>{wake=resolve;});
      if (closed || signal.aborted || !watching) return;
      dirty=false;
      try {
        const file=await source.call('studio',{action:'artifact',key:row.id,path});
        if (file.path!==path || closed) return;
        yield {kind:'change',change:fileResult('stat',path,Buffer.from(file.dataBase64,'base64'))};
      } catch(error) {
        if (/ENOENT|no such file/i.test(error.message)) yield {kind:'change',change:{absolutePath:path,absent:true}};
        else throw error;
      }
    }
  } finally {
    source.fileListeners.delete(id);
    signal.removeEventListener('abort',abort);
    if ((row.sourceProvider || row.provider)==='codex' && !source.disposed && !source.recovering)
      await source.call('studio',{action:'unwatchFile',...request}).catch(()=>{});
  }
}

async function directory(source, id, row, root, path, signal) {
  signal.throwIfAborted();
  const result = await source.call('studio', { action: 'directory', key: row.id, path });
  signal.throwIfAborted();
  if (scopeOf(source, id).root !== root) throw Error('项目目录已更改');
  const entries = result.entries.filter(
    (e) => typeof e.name === 'string' && !/[\/\0]/.test(e.name) && !['.', '..', ''].includes(e.name),
  );
  return { path: posix.relative(root, path), entries, truncated: !!result.truncated };
}

async function search(source, id, row, root, start, request, signal) {
  const q = request.query.trim().toLowerCase(),
    matches = [];
  if (!q) throw Error('请输入搜索内容');
  const excluded = new Set(request.excludedPaths ?? []);
  const dirs = [start];
  let incomplete = false;
  for (let i = 0; i < dirs.length && i < 32; i++) {
    const list = await directory(source, id, row, root, dirs[i], signal);
    incomplete ||= list.truncated;
    for (const entry of list.entries) {
      const path = posix.join(posix.relative(start, dirs[i]), entry.name);
      if (excluded.has(path) || excluded.has(entry.name) || (!request.includeHidden && entry.name.startsWith('.'))) continue;
      if (request.respectGitignore && ['.git', 'node_modules', 'vendor', 'dist', 'build'].includes(entry.name))
        continue;
      if ((q.includes('/') ? path : entry.name).toLowerCase().includes(q)) matches.push({ path, type: entry.type });
      if (matches.length >= 200) return { matches, truncated: true, incomplete };
      if (entry.type === 'directory') dirs.push(posix.join(start, path));
    }
  }
  return { matches, truncated: false, incomplete: incomplete || dirs.length > 32 };
}

export function workspaceCall(source, original, method, id, ...args) {
  if (!owns(id)) return original[method](id, ...args);
  const { root, row, local } = scopeOf(source, id);
  const signal = args.at(-1);
  signal.throwIfAborted();
  // DSH 0.4 uses a location on every method. In 0.3 search instead
  // receives just a request and always starts at the session root.
  const modern = method === 'search' ? args.length === 3 : typeof args[0] === 'object';
  const external = modern ? args[0]?.path : method === 'search' ? root : args[0];
  if (modern) {
    // Imported sessions have one origin selected by Agento, never a
    // caller-selected DSH execution host.
    const baseFile = method === 'readBytes' ? args[1]?.baseFile : undefined;
    if (args[0]?.hostId !== undefined || typeof external !== 'string' || !external ||
        (baseFile === undefined ? !posix.isAbsolute(external) :
          typeof baseFile !== 'string' || !posix.isAbsolute(baseFile) || /^[\\/]/.test(external)))
      throw Error('无效的项目文件位置');
  }
  if (!local && (row.sourceProvider || row.provider) === 'codex' && ['read', 'readBytes', 'stat', 'changes'].includes(method) &&
      !args[1]?.baseFile && source.images?.allows(id, row, external)) {
    // A delivered file is a single resource, never a new workspace or
    // permission to enumerate, watch or load adjacent HTML assets.
    if (method === 'changes') return (async function* () { yield { kind: 'ready' }; })();
    // DSH prepares file menus with a 1s deadline. The session already
    // identified this exact delivery. Defer remote I/O and path checks to
    // read/readBytes and keep only the most recent metadata, never the body.
    const paths = source.images.scope(id, row).paths;
    if (method === 'stat') return Promise.resolve(paths.get(external));
    return source.images.read(id, row, external).then(file => {
      signal.throwIfAborted();
      scopeOf(source, id);
      const result = fileResult(method, external, Buffer.from(file.dataBase64, 'base64'), args[1]);
      paths.set(external, { absolutePath: external, version: result.version, bytes: result.bytes });
      return result;
    });
  }
  const outside = hostScoped(row, local) && ['read', 'readBytes', 'stat', 'changes'].includes(method);
  const base =
    method === 'readBytes' && args[1]?.baseFile ? posix.dirname(locate(root, args[1].baseFile, root, outside)) : root;
  const path = locate(root, external, base, outside);
  if (local) {
    const scope = modern
      ? { sessionId: id, roots: [{ host: { kind: 'local' }, rootDir: root }] }
      : { sessionId: id, workspaceRoot: root };
    if (method === 'changes' || method === 'search' || method === 'list')
      return original[method](scope, ...args);
    return localFile(root, path, () =>
      original[method](
        scope,
        modern ? { path } : path,
        ...(method === 'readBytes' ? [{ range: args[1]?.range }, signal] : args.slice(1)),
      ),
    );
  }
  if (!['codex', 'kimi','relay','opencode-web','hermes-web','deepseek'].includes(row.provider)) throw Error('此设备未提供项目文件访问');
  if (method === 'changes') return changes(source,row,path,signal);
  if (method === 'search') return search(source, id, row, root, path, args[modern ? 1 : 0], signal);
  if (method === 'list') return directory(source, id, row, root, path, signal);
  if (!['read', 'readBytes', 'stat'].includes(method)) throw Error('不支持该文件操作');
  return source.call('studio', { action: 'artifact', key: row.id, path }).then((file) => {
    signal.throwIfAborted();
    if (scopeOf(source, id).row.id !== row.id || file.path !== path) throw Error('文件来源已变化，请刷新');
    return fileResult(method, path, Buffer.from(file.dataBase64, 'base64'), args[1]);
  });
}
async function localFile(root, path, read) {
  const [base, target] = await Promise.all([realpath(root), realpath(path)]);
  if (!target.startsWith(base + '/')) throw Error('文件不在项目内');
  return read();
}

function expose(ctx, serviceKey, namespace, names, invoke) {
  const endpoint = {};
  endpoint.typertRemote = Object.freeze({ service: endpoint, serviceKey, namespace });
  for (const name of names) endpoint[name] = (...args) => invoke(name, ...args);
  ctx.provide(serviceKey, endpoint);
}

export function installWorkspace(ctx, source) {
  expose(
    ctx,
    'agentConnectFiles',
    'workspaceFiles',
    ['stat', 'read', 'readBytes', 'changes', 'list', 'search'],
    (method, ...args) => workspaceCall(source, ctx.workspaceFiles, method, ...args),
  );
  ctx.inject(['sessionSkillCatalog'], (c) => {
    expose(c, 'agentConnectSkills', 'skills', ['list'], async (name, request, signal) => {
      const id = request.sessionId;
      if (!owns(id)) return c.sessionSkillCatalog.list(request, signal);
      const row = source.rows.get(id);
      if (!row?.summary.agentAvailable) return { skills: [] };
      const lease = source.acquire(id);
      try {
        await lease.thread.watch;
        signal?.throwIfAborted();
        const { skills = [] } = await source.call('studio', { action: 'capabilities', key: row.row.id });
        return {
          skills: skills.map((s) => ({ name: s.name, description: s.description || '', modelInvocable: true })),
        };
      } finally {
        lease.done();
      }
    });
  });
}

// Keep the original TerminalController bound to its per-call Cordis context.
// Both input and resize travel over that invocation's duplex stream.
export function terminalOwner(ctx, source, id) {
  const { root, local } = scopeOf(source, id);
  if (!local) throw Error('远程项目不能在本机启动终端');
  const directory = {
    get: () => root,
    async ensure(_, signal) {
      signal.throwIfAborted();
      if (!(await stat(root)).isDirectory()) throw Error('项目目录不可用');
      return root;
    },
  };
  return {
    id,
    ctx: {
      effect: (...v) => ctx.effect(...v),
      get: (key) => (key === 'workingDirectory' ? directory : ctx.get(key)),
    },
  };
}
