import { activeTranscript, forkTranscript, transcriptMessage, transcriptTitle } from './claude-transcript.mjs';
import { Buffer } from 'node:buffer';
import { execFile, spawn } from 'node:child_process';
import { realpathSync, constants, accessSync, statSync, readdirSync } from 'node:fs';
import { lstat, realpath, open, rename, mkdir, readdir, writeFile, rmdir } from 'node:fs/promises';
import { dirname, join, basename, extname, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { localAgentIDs, localLaunch, reservedLaunchArg } from '@agento/core/local-launch';
import { visiblePrompt } from '@agento/core/hub';
import { remoteTransport } from './remote-dsh.mjs';

const executable = (path) => {
  try {
    accessSync(path, constants.X_OK);
    return isAbsolute(path) && statSync(path).isFile();
  } catch {
    return false;
  }
};

export class Local {
  constructor(home, store) {
    this.home = home;
    this.store = store;
    this.active = new Set();
    // Finder-launched DSH often has a minimal PATH. Do not run a login
    // shell or source startup files just to locate the installed CLIs.
    const paths = ['.local/devtools/node/current/bin', '.local/bin', '.kimi-code/bin', '.opencode/bin',
      '.bun/bin', 'Library/pnpm/bin', 'Library/pnpm', '.volta/bin', '.npm-global/bin', '.local/share/pnpm', '.hermes/hermes-agent/venv/bin']
      .map(n => join(home, n));
    const nvm = join(home, '.nvm/versions/node');
    try {
      const versions = readdirSync(nvm).filter(v => /^v[0-9.]+$/.test(v));
      for (const v of versions.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })))
        paths.push(join(nvm, v, 'bin'));
    } catch { /* nvm is optional */ }
    this.paths = [...new Set([...paths, ...(process.env.PATH || '').split(':').filter(isAbsolute),
      '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])];
  }
  catalog() {
    return localAgentIDs.map((id) => {
      const profile = localLaunch[id];
      const s = this.store.prefs.localAgents?.[id] || {};
      const candidates = this.paths.map((path) => join(path, profile.program));
      if (profile.bundled) candidates.unshift(profile.bundled);
      // Repair a stale auto-discovered path, but never silently substitute
      // another program for an explicit wrapper or pass it custom secrets.
      if (s.path) {
        const pinned = basename(s.path) !== profile.program || s.extraArgs?.length || Object.keys(s.environment || {}).length;
        if (pinned) candidates.length = 0;
        candidates.unshift(s.path);
      }
      const path = candidates.find(executable) || '';
      return {
        id,
        path,
        configuredPath: s.path || '',
        installed: !!path,
        enabled: s.enabled ?? !!profile.enabled,
        // Native clients handle permissions per request.
        fullAccess: !!profile.fullAccess && (s.fullAccess ?? true),
        extraArgs: s.extraArgs || [],
        environment: s.environment || {},
        protocolArgs: profile.args,
        accessArgs: profile.fullAccess ?? [],
      };
    });
  }
  launch(id, session) {
    const c = this.catalog().find((a) => a.id === id);
    if (!c?.installed || !c.enabled) throw Error('本机 Agent 未安装或未启用');
    if (reservedLaunchArg(id, c.extraArgs)) throw Error('自定义参数与通信协议冲突');
    const env = {
      ...process.env,
      PATH: this.paths.join(':'),
      NO_COLOR: '1',
      TERM: 'dumb',
    };
    for (const k of ['CLAUDECODE', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'NODE_CHANNEL_FD']) delete env[k];
    for (const [key, val] of Object.entries(c.environment))
      if (/^[A-Za-z_]\w*$/.test(key) && !['PATH', 'HOME'].includes(key)) env[key] = val;
    const args = [...c.protocolArgs, ...(c.fullAccess ? c.accessArgs : []), ...c.extraArgs, ...session];
    if(id==='hermes-local'){
      // Resolve the virtualenv from the CLI entry, even when installed through a symlink.
      const bin = dirname(realpathSync(c.path));
      const python=join(bin,'python');
      if(!executable(python)) throw Error('请配置 Hermes 虚拟环境内的 hermes 可执行文件');
      return {path:python,args,env};
    }
    return { path: c.path, args, env };
  }
  async openCodeModels() {
    // The CLI can list its own models without creating a throwaway session.
    const { path, env } = this.launch('opencode', []);
    return new Promise(resolve => {
      execFile(path, ['models'], {
        cwd: this.home, env, timeout: 6000, maxBuffer: 2 * 1024 * 1024,
      }, (error, stdout) => {
        if (error) return resolve([]);
        const ids = new Set(stdout.split(/\r?\n/).map(v => v.trim())
          .filter(v => /^[\w.-]+\/[\w.:+/-]+$/.test(v) && v.length <= 200));
        resolve([...ids].map(id => {
          const i = id.indexOf('/');
          return { id, group: id.slice(0, i), name: id.slice(i + 1) };
        }));
      });
    });
  }
  async kimiModels() {
    // Read configured aliases without borrowing an existing conversation.
    const { path, env } = this.launch('kimi-local', []);
    return new Promise(resolve => {
      execFile(path, ['provider', 'list', '--json'], {
        cwd: this.home, env, timeout: 5000, maxBuffer: 2 * 1024 * 1024,
      }, (error, stdout) => {
        // Provider config can include credentials. Never log, cache or forward
        // the command output or the error object. Only return model labels.
        if (error) return resolve([]);
        try {
          const models = JSON.parse(stdout)?.models;
          if (!models || Array.isArray(models)) return resolve([]);
          resolve(Object.entries(models).flatMap(([id, entry]) => {
            if (!id || typeof entry?.provider !== 'string' || !entry.provider) return [];
            const name = typeof entry.displayName === 'string' && entry.displayName ? entry.displayName : id;
            return [{ id, name, group: entry.provider }];
          }));
        } catch { resolve([]); }
      });
    });
  }
  transport(id, cwd = this.home, session = []) {
    if (id === 'deepseek-remote') {
      const transport = remoteTransport();
      const close = transport.close;
      transport.close = () => {
        this.active.delete(transport);
        close();
      };
      this.active.add(transport);
      return transport;
    }
    if (!isAbsolute(cwd) || this.active.size >= 18) throw Error('项目路径无效或已达到连接上限');
    const { path, args, env } = this.launch(id, session);
    const cp = spawn(path, args, { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    let ended = false;
    const finish = (message) => {
      if (ended) return;
      ended = true;
      this.active.delete(t);
      cp.stdin.destroy();
      if (cp.exitCode === null && !cp.signalCode) cp.kill();
      t.onClose?.(message);
    };
    const t = {
      write: (value) =>
        new Promise((resolve, reject) => {
          const data = JSON.stringify(value) + '\n';
          if (ended || Buffer.byteLength(data) > 20 * 1024 * 1024)
            return reject(Error('连接已关闭或请求过大'));
          cp.stdin.write(data, (e) => (e ? reject(e) : resolve()));
        }),
      close: () => finish('本机 Agent 连接已关闭'),
    };
    this.active.add(t);
    cp.once('error', (e) => finish(e.message));
    cp.stdin.on('error', (e) => finish(e.message));
    cp.once('close', (code) => finish('本机 Agent 已退出（' + code + '）'));
    cp.stdout.setEncoding('utf8');
    // One oversized line fails only its own request; the Agent keeps running.
    cp.stdout.on('data', lineReader((v) => { if (!ended) t.onMessage?.(v); }));
    return t;
  }
  close() {
    for (const t of this.active) t.close();
  }
}

async function bounded(path, limit, tail = false, strict = false) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size } = await file.stat().then((s) => {
      if (!s.isFile()) throw Error('仅允许普通文件');
      return s;
    });
    if (strict && size > limit) throw Error('文件过大');
    const buf = Buffer.alloc(Math.min(size, limit));
    const offset = tail ? Math.max(0, size - limit) : 0;
    const { bytesRead } = await file.read(buf, 0, buf.length, offset);
    return buf.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
const lineLimit = 32 * 1024 * 1024;
// JSON-RPC responses start with their id; a notification has none and is dropped.
export function responseId(line) {
  const m = /^\s*\{\s*(?:"jsonrpc"\s*:\s*"2\.0"\s*,\s*)?"id"\s*:\s*(\d{1,15}|"[^"\\]{1,200}")/.exec(line.slice(0, 512));
  return m ? JSON.parse(m[1]) : undefined;
}
const tooLarge = (id) => ({ jsonrpc: '2.0', id, error: { code: -32099, message: 'Agent 返回的单条内容超过 32 MB，已跳过', data: { details: 'response_too_large' } } });
export function lineReader(onMessage, limit = lineLimit) {
  let buffer = '', skipping;
  return (chunk) => {
    if (skipping) {
      const end = chunk.indexOf('\n');
      if (end < 0) return;
      chunk = chunk.slice(end + 1);
      if (skipping.id != null) onMessage(tooLarge(skipping.id));
      skipping = undefined;
    }
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      if (line.length > limit) {
        const id = responseId(line);
        if (id != null) onMessage(tooLarge(id));
        continue;
      }
      let v;
      try { v = JSON.parse(line); } catch { continue; }
      onMessage(v);
    }
    if (buffer.length > limit) { skipping = { id: responseId(buffer) }; buffer = ''; }
  };
}
export async function artifact(path, cwd) {
  const dir = await realpath(cwd),
    file = await realpath(path);
  if (dir === '/' || !file.startsWith(dir + '/')) throw Error('工件链接指向工作目录之外');
  const data = await bounded(file, 8 * 1024 * 1024, false, true);
  const mime = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    pdf: 'application/pdf',
    md: 'text/markdown',
    txt: 'text/plain',
  }[extname(file).slice(1).toLowerCase()];
  return { dataBase64: data.toString('base64'), mime: mime || 'application/octet-stream' };
}
const entries = (dir) => readdir(dir, { withFileTypes: true }).catch(() => []);
const readMarker = async (file) => {
  try {
    return JSON.parse(await bounded(file, 256 * 1024, false, true));
  } catch {
    return {};
  }
};
async function rows(path, tail = false, complete = false, limit = 256 * 1024) {
  const buf = await bounded(path, complete ? 64 * 1024 * 1024 : limit, tail, complete);
  const out = [];
  for (const line of buf.toString().split('\n'))
    try {
      const row = JSON.parse(line);
      if (row?.type) out.push(row);
    } catch {}
  return out;
}
function userAfter(line, stamp) {
  if (Date.parse(line.timestamp) <= stamp || !line.timestamp) return false;
  const queued = line.type === 'queued_command';
  if (!queued && line.type !== 'user') return false;
  if (((queued ? line.attachment : line)?.origin?.kind || 'human') !== 'human') return false;
  const text = queued ? line.attachment?.prompt : line.message?.content;
  return typeof text === 'string'
    ? !!text.trim()
    : text?.some?.((block) => ['text', 'image'].includes(block.type));
}
async function info(file, archivedOnly = false) {
  let archived = false;
  const [head, stat] = await Promise.all([rows(file), lstat(file)]);
  const first = head.map(transcriptMessage).find((r) => r?.type === 'user');
  if (!first) return;
  const side = file.slice(0, -6);
  let chosen;
  if ((await lstat(side).catch(() => null))?.isDirectory()) {
    const archive = await readMarker(join(side, 'archived.json'));
    const title = await readMarker(join(side,'custom-title.json'));
    if(typeof title.customTitle==='string')chosen=title.customTitle.trim().slice(0,200);
    const time = Date.parse(archive.at);
    if (
      archive.archived &&
      time &&
      (stat.mtimeMs <= time || !(await rows(file, true, false, 8 * 1024 * 1024)).some((r) => userAfter(r, time)))
    )
      archived = true;
  }
  if (archived !== archivedOnly) return;
  const end = stat.size > 256 * 1024 ? await rows(file, true) : head;
  const title = chosen || transcriptTitle([...head,...(end===head?[]:end)]);
  const body = first.message?.content;
  const raw =
    typeof body === 'string'
      ? body
      : (body || [])
          .map((b) => b.text)
          .filter(Boolean)
          .join('\n');
  const text = visiblePrompt(raw);
  const handoff = raw.match(/你接手一段进行中的对话[\s\S]*?原对话：「(.*?)」。/);
  return {
    id: basename(file, '.jsonl'),
    title: title || (handoff ? '接手：' + handoff[1] : text.slice(0, 90)),
    last_prompt: text.slice(0, 240),
    cwd: first.cwd || '',
    updated_at: new Date(stat.mtimeMs).toISOString(),
  };
}
async function manage(file, action, home) {
  const side = file.slice(0, -6),
    meta = await lstat(side).catch((e) => {
      if (e.code !== 'ENOENT') throw e;
    });
  if (
    !['archive', 'restore', 'delete'].includes(action) ||
    (await realpath(file)) !== file ||
    (meta && !meta.isDirectory())
  )
    throw Error('会话路径无效');
  if (action === 'archive' || action === 'restore') {
    if (action === 'restore') {
      const record = await readMarker(join(side, 'archived.json'));
      if (record.by !== 'agent-connect' || !await info(file, true)) throw Error('该归档已变化或来自其他应用');
    }
    if (!meta) await mkdir(side, { mode: 0o700 });
    const temp = join(side, randomUUID());
    await writeFile(
      temp,
      JSON.stringify({ archived: action === 'archive', at: new Date().toISOString(), by: 'agent-connect' }),
      { mode: 0o600, flag: 'wx' },
    );
    await rename(temp, join(side, 'archived.json'));
    if (action === 'restore') return info(file);
    return;
  }
  const trash = join(home, '.Trash');
  if (!(await lstat(trash)).isDirectory()) throw Error('无法访问废纸篓');
  const staging = join(trash, 'Agent Connect - ' + randomUUID());
  await mkdir(staging, { mode: 0o700 });
  const moved = [];
  try {
    for (const src of meta ? [file, side] : [file]) {
      const dest = join(staging, basename(src));
      await rename(src, dest);
      moved.push([dest, src]);
    }
  } catch (e) {
    for (const [dest, src] of moved.reverse()) await rename(dest, src);
    await rmdir(staging).catch(() => {});
    throw e;
  }
}
export async function history(home, kind, p) {
  if (!['claudeArchives', 'claudeRestore', 'claudeSessions', 'claudeHistory', 'claudeManage', 'claudeFork'].includes(kind)) throw Error('不支持的操作');
  const root = join(home, '.claude', 'projects');
  const files = [];
  for (const dir of await entries(root))
    if (dir.isDirectory()) {
      const folder = join(root, dir.name);
      for (const entry of await entries(folder))
        if (entry.isFile() && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\.jsonl$/i.test(entry.name)) {
          const path = join(folder, entry.name);
          if (kind === 'claudeSessions' || kind === 'claudeArchives') files.push(path);
          else if (entry.name === p.session + '.jsonl') {
            if (kind === 'claudeRestore') return manage(path, 'restore', home);
            if (kind === 'claudeManage') return manage(path, p.action, home);
            const data = await rows(path, false, true);
            if (kind === 'claudeFork')
              return info(await forkTranscript(path, p.session, data, p.turn));
            return activeTranscript(data).map(transcriptMessage).filter(Boolean);
          }
        }
    }
  if (kind === 'claudeHistory') return [];
  if (kind !== 'claudeSessions' && kind !== 'claudeArchives') throw Error('会话不存在，请刷新');
  const out = [];
  for (let i = 0; i < files.length; i += 6)
    out.push(...(await Promise.all(files.slice(i, i + 6).map((f) => info(f, kind === 'claudeArchives').catch(() => null)))));
  return out.filter(Boolean).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}
