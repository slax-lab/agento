import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { WebSocket } from 'ws';

export function endpoint(input, websocket = false, relay = false) {
  const u = new URL(input),
    host = u.hostname,
    path = u.pathname;
  if (u.protocol !== (websocket ? 'wss:' : 'https:') || u.username || u.password || u.port || u.hash)
    throw Error('不支持的远程地址');
  if (relay) {
    if (
      host !== 'agent-connect-api.lixapi.cn' ||
      u.search ||
      !(websocket ? path === '/v1/socket' : ['/v1/hosts', '/v1/hosts/auto','/v1/pair'].includes(path))
    )
      throw Error('不支持的中转地址');
  } else if (websocket) {
    if (
      !(
        (host === 'code-rc.kimi.com' && path.endsWith('/api/v1/ws')) ||
        (host === 'chatgpt.com' && path === '/backend-api/wham/remote/control/client')
      )
    )
      throw Error('不支持的消息通道');
  } else if (
    !['auth.kimi.com', 'code-rc.kimi.com'].includes(host) &&
    !(
      host === 'chatgpt.com' &&
      (path.startsWith('/backend-api/wham/remote/control/') ||
        (path === '/backend-api/wham/usage/thread_usage/query_v2' && !u.search))
    ) &&
    !(
      host === 'auth.openai.com' &&
      ['/oauth/token', '/api/accounts/deviceauth/usercode', '/api/accounts/deviceauth/token'].includes(path)
    )
  )
    throw Error('不支持的远程接口');
  return u;
}
export async function limited(response, limit) {
  let n = 0;
  const chunks = [];
  for await (const chunk of response.body || []) {
    n += chunk.length;
    if (n > limit) throw Error('响应超出大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, n);
}

export function multipart(file, url, local) {
  const { boundary, name, mime, data } = file;
  if (
    (!local && url.hostname !== 'code-rc.kimi.com') ||
    !url.pathname.endsWith('/api/v1/files') ||
    !/^agentconnect-[a-zA-Z0-9-]+$/.test(boundary) ||
    typeof name !== 'string' ||
    /[\r\n\0]/.test(name)
  )
    throw Error('附件无效');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > 8 * 1024 * 1024) throw Error('附件过大');
  const type = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime)
    ? mime
    : 'application/octet-stream';
  return Buffer.concat([
    Buffer.from(
      '--' +
        boundary +
        '\r\nContent-Disposition: form-data; name="file"; filename="' +
        name.replace(/["\\]/g, '\\$&') +
        '"\r\nContent-Type: ' +
        type +
        '\r\n\r\n',
    ),
    bytes,
    Buffer.from('\r\n--' + boundary + '--\r\n'),
  ]);
}
function localEndpoint(input, ws = false) {
  const u = new URL(input);
  if (u.protocol !== (ws ? 'ws:' : 'http:') || u.hostname !== '127.0.0.1' || !u.port ||
      u.username || u.password || u.hash || (ws ? u.pathname !== '/api/v1/ws' :
      !u.pathname.startsWith('/api/v1/') && u.pathname !== '/openapi.json')) throw Error('无效的本机 Kimi 地址');
  return u;
}
export async function http(kind, p, signal, local = false) {
  const url = local ? localEndpoint(p.url) : endpoint(p.url, false, kind === 'relayHttp');
  const { method = 'GET', headers = p.headers, body, file } = p.options || {};
  const removeMcp = method === 'DELETE' && url.hostname === 'code-rc.kimi.com' &&
    /^\/devices\/[a-zA-Z0-9_-]+\/api\/v1\/mcp\/servers\/agent-connect$/.test(url.pathname) && !url.search && !file && !body;
  if (!removeMcp && !['GET', 'POST'].includes(method)) throw Error('不支持的请求');
  const request = {
    method,
    headers: new Headers(headers),
    body,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
  };
  if (file) {
    request.body = multipart(file, url, local);
    request.headers.set('content-type', 'multipart/form-data; boundary=' + file.boundary);
  }
  const res = await fetch(url, request);
  const binary = kind === 'binaryHTTP',
    data = await limited(res, (binary ? 8 : 64) * 1024 * 1024);
  if (binary) {
    let errorMessage;
    if (res.status !== 200)
      try {
        const e = JSON.parse(data);
        errorMessage = (e.msg || e.message)?.slice(0, 300);
      } catch {}
    return {
      status: res.status,
      dataBase64: data.toString('base64'),
      mime: res.headers.get('content-type')?.split(';')[0] || 'application/octet-stream',
      errorMessage,
    };
  }
  return { status: res.status, text: data.toString(), retryAfter: res.headers.get('retry-after') || '' };
}
export function connectSocket(url, headers, relay, connections, local = false) {
  if (connections.size >= 24) throw Error('连接过多，请稍后重试');
  const ws = new WebSocket(local ? localEndpoint(url, true) : endpoint(url, true, relay), {
    headers,
    handshakeTimeout: 20000,
    followRedirects: false,
    maxPayload: 64 * 1024 * 1024,
  });
  connections.add(ws);
  let alive = true;
  const timer = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 25000);
  timer.unref();
  ws.on('pong', () => {
    alive = true;
  });
  ws.on('message', () => {
    alive = true;
  });
  ws.on('error', () => {});
  ws.on('close', () => {
    clearInterval(timer);
    connections.delete(ws);
  });
  return ws;
}
export function launch(url) {
  if (new URL(url).protocol !== 'https:') throw Error('无效的登录地址');
  return new Promise((resolve, reject) =>
    execFile('/usr/bin/open', [url], (error) => (error ? reject(Error('无法打开浏览器')) : resolve())),
  );
}
export class Authorization {
  start(input, state, open = launch) {
    if (this.cancel) throw Error('已有验证正在进行');
    const url = new URL(input),
      original = 'http://localhost:1457';
    if (
      !state ||
      url.origin !== 'https://auth.openai.com' ||
      url.username ||
      url.password ||
      url.pathname !== '/oauth/authorize' ||
      url.searchParams.get('state') !== state ||
      url.searchParams.get('redirect_uri') !== original + '/auth/callback'
    )
      throw Error('无效的验证地址');
    return new Promise((resolve, reject) => {
      const finish = (err, result) => {
        if (this.cancel !== cancel) return;
        clearTimeout(timer);
        this.cancel = null;
        server.close();
        server.closeIdleConnections();
        if (err) reject(err);
        else resolve(result);
      };
      const cancel = (this.cancel = () => finish(Error('验证已取消')));
      const timer = setTimeout(() => finish(Error('验证超时')), 600000);
      const server = createServer({ requestTimeout: 15000 }, (req, res) => {
        let callback;
        try {
          callback = new URL(req.url, original);
        } catch {}
        if (
          req.method !== 'GET' ||
          req.headers.host !== 'localhost:1457' ||
          callback?.origin !== original ||
          callback.pathname !== '/auth/callback' ||
          callback.searchParams.get('state') !== state
        ) {
          res.writeHead(400).end();
          return;
        }
        res
          .writeHead(200, {
            'content-type': 'text/plain;charset=utf-8',
            'cache-control': 'no-store',
            connection: 'close',
          })
          .end('请返回 DSH 查看验证结果。');
        finish(callback.searchParams.get('code') ? null : Error('验证已取消'), callback.href);
      });
      server.on('error', () => finish(Error('验证端口正被占用')));
      server.listen(1457, '127.0.0.1', () => void open(input).catch((e) => finish(e)));
    });
  }
}

export class MCP {
  constructor(store, invoke, version, internal = false, port = internal ? 47823 : 47821) {
    Object.assign(this, { store, invoke, version, internal, port });
    this.scopes = new Map();
    this.discovered = new Set();
  }
  get endpoint() {
    return 'http://127.0.0.1:' + this.port + '/mcp';
  }
  status() {
    return {
      enabled: !!this.server?.listening,
      endpoint: this.endpoint,
      allowConfig: !!this.store.prefs.aiAccess?.allowConfig,
      allowTasks: !!this.store.prefs.aiAccess?.allowTasks,
      error: this.error || '',
    };
  }
  async configure() {
    if (!this.internal && !this.store.prefs.aiAccess?.enabled) return this.close();
    if (this.server) return this.starting;
    const entry = !this.internal && this.store.vault.account('ai-access');
    this.token = entry && entry.loadJSON()?.token;
    if (!this.token) {
      this.token = randomBytes(32).toString('base64');
      if (entry) entry.saveJSON({ token: this.token });
    }
    const server = (this.server = createServer(
      { requestTimeout: 15000 },
      (req, res) => void this.handle(req, res),
    ));
    server.maxConnections = 20;
    server.setTimeout(this.internal ? 210000 : 60000);
    this.error = '';
    this.starting = new Promise((resolve, reject) => {
      server.on('error', (e) => {
        this.error = e.message;
        this.close();
        if (this.internal) reject(Error('本机调度端口被占用'));
        else resolve();
      });
      server.on('close', resolve);
      server.listen(this.port, '127.0.0.1', () => {
        this.port = server.address().port;
        resolve();
      });
    });
    await this.starting;
  }
  async config(source) {
    await this.configure();
    if (!this.server?.listening || !this.internal) throw Error('调度未启用');
    const token = randomBytes(32).toString('base64url');
    this.scopes.set(token, source);
    return {
      name: 'agent-connect',
      type: 'http',
      url: this.endpoint,
      headers: [{ name: 'Authorization', value: 'Bearer ' + token }],
    };
  }
  // The persistent secret is scoped to a device. It never grants access to
  // general MCP tools, transcripts, or tasks outside an active DSH mention.
  async kimi(device, op) {
    const entry = this.store.vault.entry('kimi-mcp', device);
    let token = entry.loadJSON();
    if (op === 'forget') {
      if (token) this.scopes.delete(token);
      entry.remove();
      return;
    }
    if (!token && op !== 'prepare') return;
    await this.configure();
    if (!token) {
      token = randomBytes(32).toString('base64url');
      entry.saveJSON(token);
    }
    this.scopes.set(token, 'kimi:' + device);
    return { name: 'agent-connect', transport: 'http', url: this.endpoint, enabled: true,
      deferred: false, tool_timeout_ms: 200000, headers: { Authorization: 'Bearer ' + token } };
  }
  // A host without HTTP MCP configuration (DSH or a remote Codex) can
  // call its native tool. Use the same loopback MCP service as CLI agents.
  async bridge(source, params) {
    const config = await this.config(source);
    const auth = config.headers[0].value;
    try {
      let id = 0;
      const rpc = async (method, params, notify = false) => {
        const res = await fetch(config.url, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(200000),
          headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: notify ? undefined : ++id, method, params }),
        });
        if (!res.ok) throw Error('MCP 连接失败');
        if (notify) return;
        const data = await res.json();
        if (data.error) throw Error(data.error.message);
        return data.result;
      };
      await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'agento', version: this.version } });
      await rpc('notifications/initialized', {}, true);
      if (!params) return (await rpc('tools/list', {})).tools.some(t => t.name === 'agent_connect');
      const result = await rpc('tools/call', { name: 'agent_connect', arguments: params });
      return JSON.parse(result.content[0].text);
    } finally {
      this.scopes.delete(auth.slice(7));
    }
  }
  bind(from, to) {
    for (const [k, v] of this.scopes) if (v === from) this.scopes.set(k, to);
  }
  copy() {
    if (!this.server?.listening || this.internal) throw Error('请先开启 AI 接入');
    return new Promise((resolve, reject) => {
      const task = execFile('/usr/bin/pbcopy', [], (err) => (err ? reject(Error('复制失败')) : resolve()));
      task.stdin.on('error', reject);
      task.stdin.end(
        JSON.stringify({
          mcpServers: {
            'agent-connect': {
              type: 'http',
              url: this.endpoint,
              headers: { Authorization: 'Bearer ' + this.token },
            },
          },
        }),
      );
    });
  }
  async handle(req, res) {
    const reply = (status, data) =>
      res
        .writeHead(status, {
          'content-type': 'application/json',
          'cache-control': 'no-store',
          connection: 'close',
        })
        .end(JSON.stringify(data));
    let id = null;
    try {
      const h = req.headers;
      if (req.url !== '/mcp' || req.method !== 'POST' || h['transfer-encoding']) return reply(405);
      if (!['127.0.0.1:' + this.port, 'localhost:' + this.port].includes(h.host) || 'origin' in h)
        return reply(403);
      const a = Buffer.from(h.authorization || ''),
        b = Buffer.from('Bearer ' + this.token);
      const source = h.authorization?.startsWith('Bearer ')
        ? this.scopes.get(h.authorization.slice(7))
        : undefined;
      if (this.internal ? !source : a.length !== b.length || !timingSafeEqual(a, b)) return reply(401);
      if (!h['content-length'] || Number(h['content-length']) > 1000000) return reply(413);
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) raw += chunk;
      const msg = JSON.parse(raw);
      id = msg.id;
      if (id === undefined) return reply(202);
      let result;
      switch (msg.method) {
        case 'initialize':
          result = {
            protocolVersion: '2025-03-26',
            serverInfo: { name: 'Agent Connect', version: this.version },
            capabilities: { tools: { listChanged: false } },
          };
          break;
        case 'ping':
          result = {};
          break;
        case 'tools/list':
          result = await this.invoke(this.internal ? 'dispatchTools' : 'aiTools', this.internal ? {source} : {});
          if (this.internal && typeof source === 'string' && source.startsWith('kimi:')) this.discovered.add(source.slice(5));
          break;
        case 'tools/call': {
          if (!this.internal && msg.params?.name === 'create_task' && !this.store.prefs.aiAccess?.allowTasks)
            throw Error('未启用任务权限');
          const value = await this.invoke(this.internal ? 'dispatchTool' : 'aiTool', {
            ...msg.params,
            source: source || '',
          });
          result = { content: [{ type: 'text', text: JSON.stringify(value) }], isError: false };
          break;
        }
        default:
          return reply(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
      }
      reply(200, { jsonrpc: '2.0', id, result });
    } catch (e) {
      reply(200, { jsonrpc: '2.0', id, error: { code: -32000, message: e.message } });
    }
  }
  close() {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    this.discovered.clear();
    this.scopes.clear();
    this.token = '';
  }
}
