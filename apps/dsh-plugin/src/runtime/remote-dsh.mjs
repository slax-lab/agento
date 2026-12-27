// A client of an already running official DSH Web service. Never starts DSH.
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
export function remoteTransport() {
  let closed = false;
  let controller = new AbortController();
  let connection,
    launchURL = '';
  const sockets = new Map();
  const allowed = new Set([
    'workspace/unarchiveSession',
    'workspace/archiveSession',
    'session/list',
    'directoryPicker/list',
    'sessionStatus/mark',
    'session/events',
    'session/create',
    'session/prompt',
    'session/attachment',
    'session/updateQueue',
    'session/resumeQueue',
    '$events/result',
    'session/cancel',
    'session/rename',
    'session/fork',
    'session/modelCatalog',
    'models/catalog',
    'schedule/list',
    'schedule/create',
    'schedule/edit',
    'schedule/run',
    'permissionPresets/catalog',
    'permissionPresets/set',
    'skills/list',
    'commands/list',
    'commands/execute',
    'goals/get',
    'goals/create',
    'goals/edit',
    'goals/complete',
    'goals/pause',
    'goals/resume',
    'goals/clear',
    'workspaceFiles/list',
    'workspaceFiles/readBytes',
    'session/selectModel',
  ]);
  const output = (value) => {
    if (!closed) transport.onMessage?.(value);
  };
  function reset() {
    controller.abort();
    if (!closed) controller = new AbortController();
    for (const socket of sockets.values()) socket.terminate();
    sockets.clear();
    void connection?.then(
      (link) => link.archiveSocket?.terminate(),
      () => {},
    );
    connection = undefined;
  }
  function validate(value) {
    const url = new URL(value);
    if (
      url.username ||
      url.password ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    )
      throw new Error('远程 DSH 请使用 HTTPS；本机可使用 localhost HTTP 地址');
    return url;
  }
  async function connect() {
    if (connection) return connection;
    if (!launchURL) throw new Error('请先配置已运行的 DSH 连接地址');
    const { signal } = controller;
    connection = (async () => {
      const url = validate(launchURL);
      let response;
      try {
        response = await fetch(url, {
          redirect: 'manual',
          signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]),
        });
      } catch {
        throw new Error('DSH 未运行或暂时无法连接');
      }
      await response.body?.cancel();
      signal.throwIfAborted();
      const cookie = response.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; ');
      if (![200, 303].includes(response.status) || (response.status === 303 && !cookie))
        throw new Error('DSH 连接地址已失效，请重新粘贴官方登录链接');
      const base = new URL(url);
      base.search = '';
      base.hash = '';
      if (!base.pathname.endsWith('/')) base.pathname += '/';
      return { base: base.href, origin: url.origin, cookie, signal };
    })().catch((e) => {
      if (!signal.aborted) connection = undefined;
      throw e;
    });
    return connection;
  }
  // The session list contains every session. Its archive bit belongs to a
  // separate workspace feed. Share one metadata-only stream per connection.
  function workspaceIndex(link) {
    if (link.index) return link.index;
    const url = new URL('api/remote.mux', link.base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(url, {
      headers: { Cookie: link.cookie, Origin: link.origin },
      handshakeTimeout: 5000,
      maxPayload: 24 * 1024 * 1024,
    });
    const streamId = randomUUID(), reading = randomUUID();
    const extra = new Map([[randomUUID(), 'session/control'], [randomUUID(), '$events']]);
    sockets.set(streamId, socket);
    link.archiveSocket = socket;
    link.index = new Promise((resolve, reject) => {
      const timeout = setTimeout(close, 6000);
      function close() {
        clearTimeout(timeout);
        sockets.delete(streamId);
        if (link.archiveSocket === socket) {
          link.index = undefined;
          link.archiveSocket = undefined;
          output({ method: 'sessionStatus', params: { type: 'disconnected', all: true } });
        }
        socket.terminate();
        reject(Error('远程 DSH 归档列表暂不可用'));
      }
      socket.on('open', () => {
        // Older hosts can reject the optional status stream. Keep the archive
        // stream independent and never wait for status to load the list.
        for (const [id, endpoint] of [[streamId, 'workspace/follow'], [reading, 'sessionStatus/follow'], ...extra])
          socket.send(JSON.stringify({ type: 'open', streamId: id, endpoint, payload: { args: {} } }));
      });
      socket.on('error', close);
      socket.on('close', close);
      socket.on('message', (raw) => {
        try {
          const frame = JSON.parse(String(raw));
          if (link.archiveSocket !== socket || link.signal.aborted) return;
          const method = extra.get(frame.streamId);
          if (method) {
            if (frame.type === 'item') output({method, params:frame.value});
            if (['error','end','closed'].includes(frame.type)) output({method,params:{type:'disconnected'}});
            return;
          }
          if (frame.streamId === reading) {
            if (frame.type === 'item') output({ method: 'sessionStatus', params: frame.value });
            if (['error', 'end', 'closed'].includes(frame.type))
              output({ method: 'sessionStatus', params: { type: 'disconnected' } });
            return;
          }
          if (frame.streamId !== streamId) return;
          if (['error', 'end', 'closed'].includes(frame.type)) return close();
          if (frame.type !== 'item') return;
          const change = frame.value;
          const ids =
            change.type === 'archived' ? change.archivedSessionIds : change.value?.archivedSessionIds;
          if (Array.isArray(ids)) {
            clearTimeout(timeout);
            link.archived = ids;
            resolve();
          }
        } catch {
          close();
        }
      });
    });
    return link.index;
  }
  async function dispatch(method, p) {
    if (method === 'configure') {
      validate(p.url);
      reset();
      launchURL = p.url;
      return {};
    }
    if (method === 'unwatch') {
      const socket = sockets.get(p.id);
      sockets.delete(p.id);
      socket?.close();
      return {};
    }
    const link = await connect();
    if (closed) throw Error('连接已关闭');
    const { base, origin, cookie } = link;
    const disconnect = () => {
      if (link.signal.aborted) return;
      link.archiveSocket?.terminate();
      connection = undefined;
    };
    if (method === 'archiveIndex') {
      await workspaceIndex(link);
      return { ids: link.archived };
    }
    if (method === 'call') {
      if (!allowed.has(p.endpoint)) throw new Error('不支持的 DSH 操作');
      if (p.endpoint === 'commands/execute' &&
          (!['/compact','/plan','/plan off'].includes(p.args?.line) ||
           !Array.isArray(p.args?.submittedAttachments) || p.args.submittedAttachments.length))
        throw Error('不支持的 DSH 命令');
      const rpcId = randomUUID();
      let response;
      try {
        response = await fetch(new URL('api/' + p.endpoint, base), {
          method: 'POST',
          redirect: 'error',
          headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            type: 'client-request',
            rpcId,
            method: p.endpoint,
            payload: { args: p.args || {} },
          }),
          signal: AbortSignal.any([link.signal, AbortSignal.timeout(25000)]),
        });
      } catch {
        disconnect();
        throw new Error('DSH 连接中断，请确认原客户端已打开');
      }
      if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 401) disconnect();
        throw new Error('DSH 请求失败：' + response.status);
      }
      if (p.endpoint === 'workspaceFiles/readBytes' && response.headers.get('content-type')?.startsWith('multipart/')) {
        const parts = await response.formData();
        const full = JSON.parse(String(parts.get('metadata')));
        const attachment = full.attachments?.[0];
        const blob = parts.get(attachment?.part);
        const value = full.result?.value;
        if (full.rpcId !== rpcId || !full.result?.ok || full.attachments.length !== 1 ||
            attachment?.codec !== 'bytes' || JSON.stringify(attachment.path) !== '["data"]' ||
            !(blob instanceof Blob) || blob.size !== value?.bytes || blob.size > 8 * 1024 * 1024 ||
            value.offset !== 0 || !value.eof) throw Error('DSH 文件不完整或超过预览上限');
        return { dataBase64: Buffer.from(await blob.arrayBuffer()).toString('base64') };
      }
      const full = await response.json();
      if (full.rpcId !== rpcId || !full.result?.ok)
        throw new Error(full.result?.error?.message || 'DSH 响应无效');
      if (Array.isArray(full.result.value?.archivedSessionIds))
        link.archived = full.result.value.archivedSessionIds;
      return full.result.value;
    }
    if (method === 'watch') {
      if (p.endpoint !== 'session/follow') throw new Error('不支持的 DSH 订阅');
      sockets.get(p.id)?.close();
      const url = new URL('api/remote.mux', base);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url, {
        headers: { Cookie: cookie, Origin: origin },
        handshakeTimeout: 7000,
        maxPayload: 24 * 1024 * 1024,
      });
      sockets.set(p.id, socket);
      socket.on('open', () =>
        socket.send(
          JSON.stringify({
            type: 'open',
            streamId: p.id,
            endpoint: p.endpoint,
            payload: { args: p.args || {} },
          }),
        ),
      );
      socket.on('message', (raw) => {
        try {
          const frame = JSON.parse(String(raw));
          if (sockets.get(p.id) === socket) output({ method: 'stream', params: { id: p.id, frame } });
        } catch {}
      });
      socket.on('error', () => {});
      socket.on('close', () => {
        if (sockets.get(p.id) === socket) {
          sockets.delete(p.id);
          disconnect();
          output({
            method: 'stream',
            params: { id: p.id, frame: { type: 'error', error: { message: 'DSH 已关闭或连接中断' } } },
          });
        }
      });
      return {};
    }
    throw new Error('不支持的远程客户端操作');
  }
  const transport = {
    async write(message) {
      if (closed) throw Error('连接已关闭');
      try {
        const result = await dispatch(message.method, message.params || {});
        output({ jsonrpc: '2.0', id: message.id, result });
      } catch (error) {
        output({ jsonrpc: '2.0', id: message.id, error: { message: error.message } });
      }
    },
    close() {
      if (closed) return;
      closed = true;
      reset();
      transport.onClose?.('连接已关闭');
    },
  };
  return transport;
}
