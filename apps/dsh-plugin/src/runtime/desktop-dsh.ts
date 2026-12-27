import { workspaceRoots } from '@agento/core/project-folders';
import { randomUUID } from 'node:crypto';
import { DSHRemoteClient } from '@agento/core/dsh-remote';
import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import type { HubDevice, HubSession } from '@agento/core/hub';
import type { Session } from '@agento/core/kimi';

export const nativeDevice: HubDevice = {
  id: JSON.stringify(['deepseek', 'localhost']),
  provider: 'deepseek',
  remoteId: 'localhost',
  name: '本机 DSH',
  access: 'ready',
  status: 'online',
  loading: false,
};
type Invoke = (request: object) => Promise<any>;
// Adapt DSH's in-process controllers to the same session mapping used by
// DSH Web. No network listener, saved login or synthetic device in the hub.
function connect(invoke: Invoke) {
  const watchers = new Map<string, AbortController>();
  const reading = new AbortController();
  const transport: ProcessTransport = {
    async write({ id, method, params }) {
      let result;
      if (method === 'watch') {
        const controller = new AbortController(),
          stream = params.id;
        watchers.get(stream)?.abort();
        watchers.set(stream, controller);
        for (const endpoint of ['session/observeState', 'job/list']) {
          void invoke({
            endpoint,
            args: params.args,
            signal: controller.signal,
            emit: (params: unknown) => {
              if (!controller.signal.aborted) transport.onMessage?.({ method: 'session/control', params });
            },
          }).catch(() => {});
        }
        const publish = (frame: object) => {
          if (!controller.signal.aborted)
            transport.onMessage?.({ method: 'stream', params: { id: stream, frame } });
        };
        void invoke({
          endpoint: 'session/follow',
          args: params.args,
          signal: controller.signal,
          emit: (value: unknown) => publish({ type: 'item', value }),
        })
          .then(
            () => publish({ type: 'end' }),
            () => publish({ type: 'error' }),
          )
          .finally(() => {
            controller.abort();
            if (watchers.get(stream) === controller) watchers.delete(stream);
          });
      } else if (method === 'unwatch') {
        watchers.get(params.id)?.abort();
        watchers.delete(params.id);
      } else if (method === 'call' || method === 'archiveIndex') {
        result = await invoke({
          ...params,
          endpoint: method === 'call' ? params.endpoint : method,
          signal: AbortSignal.timeout(34000),
        });
      } else if (method === 'configure') {
        transport.onMessage?.({ method: 'session/control', params: { type: 'baseline', value: {} } });
        for (const endpoint of ['session/control', '$events']) {
          void invoke({
            endpoint,
            signal: reading.signal,
            emit: (params: unknown) => {
              if (!reading.signal.aborted) transport.onMessage?.({ method: endpoint, params });
            },
          }).catch(() => {});
        }
        const publish = (params: unknown) => transport.onMessage?.({ method: 'sessionStatus', params });
        void invoke({ endpoint: 'sessionStatus/follow', signal: reading.signal, emit: publish })
          .catch(() => {})
          .finally(() => publish({ type: 'disconnected' }));
      } else throw Error('未知 DSH 请求');
      transport.onMessage?.({ id, result });
    },
    close() {
      reading.abort();
      for (const controller of watchers.values()) controller.abort();
      watchers.clear();
    },
  };
  return new StdioRPC(transport);
}

const local = 'http://localhost/';
export class NativeDesktop {
  readonly api: DSHRemoteClient;
  private known = new Map<string, Session>();
  private drafts = new Map<string, number>();
  private ready: Promise<boolean>;
  constructor(private invoke: Invoke) {
    this.api = new DSHRemoteClient({
      load: async () => ({ url: local, name: nativeDevice.name }),
      save: async () => {},
      uuid: randomUUID,
      connect: async () => connect(invoke),
    });
    this.ready = this.api.restore();
  }
  job(sessionId: string, p: any) {
    const [owner, jobId] = JSON.parse(p.id);
    if (
      owner !== 'main' ||
      typeof jobId !== 'string' ||
      !['watch', 'stop'].includes(p.op) ||
      (p.op === 'stop' && p.confirm !== p.id)
    )
      throw Error('请确认任务操作');
    return this.invoke({
      endpoint: 'job',
      args: { sessionId, jobId, op: p.op },
      signal: AbortSignal.timeout(12000),
    });
  }
  async multi() {
    return !!(await this.invoke({ endpoint: 'rootsSupported' }).catch(() => false));
  }
  async create(cwd: string, additionalDirs: unknown = [], model?: string, permission?: string) {
    const roots = workspaceRoots(cwd, additionalDirs);
    if (roots.length > 1 && !(await this.multi())) throw Error('此 DSH 未开放多目录');
    const row = await this.api.createSession(local, cwd, { model, permission });
    if (roots.length > 1)
      await this.invoke({
        endpoint: 'roots',
        args: { sessionId: row.id, cwd, additionalDirs: roots.slice(1) },
      });
    return this.remember(row, true);
  }
  listen(sessionId: string, write: boolean) {
    const controller = new AbortController();
    void this.invoke({ endpoint: 'listen', args: { sessionId, write }, signal: controller.signal }).catch(
      () => {},
    );
    return () => controller.abort();
  }
  async list(archives: boolean) {
    await this.ready;
    if ((await this.api.devices()).devices[0]?.status !== 'online') throw Error('无法读取本机 DSH 会话');
    const page = archives ? await this.api.archivePage(local) : await this.api.sessions(local);
    // A refresh between create and the first prompt omits blank DSH sessions.
    if (!archives) {
      for (const id of this.known.keys()) {
        if ((this.drafts.get(id) ?? 0) > Date.now()) continue;
        this.drafts.delete(id);
        this.known.delete(id);
      }
    }
    for (const row of page.items) {
      row.forwardedRead = this.api.reading(row.id);
      this.drafts.delete(row.id);
      this.remember(row);
    }
    return page;
  }
  async mark(id: string, version: number, read: boolean, acknowledge = false) {
    const current = this.api.reading(id);
    if (!current || (read && (current.version !== version || (acknowledge && current.manual)))) return { stale: true };
    return { synced: await this.api.setRead(local, id, read, acknowledge) };
  }
  remember(row: Session, draft = false) {
    if (!row.id || row.id.startsWith('agent-connect-')) throw Error('不可再次转发接入的会话');
    if (draft) this.drafts.set(row.id, Date.now() + 120_000);
    this.known.set(row.id, row);
    return row;
  }
  async row(id: string): Promise<HubSession> {
    if (!this.known.has(id)) {
      await this.list(false);
      if (!this.known.has(id)) await this.list(true);
    }
    const item = this.known.get(id);
    if (!item) throw Error('未找到共享的 DSH 会话');
    return {
      id: JSON.stringify(['deepseek', 'localhost', id]),
      deviceId: nativeDevice.id,
      provider: 'deepseek',
      title: item.title,
      remoteId: id,
      cwd: item.cwd || '',
      preview: '',
      updatedAt: item.updated_at,
      isRunning: item.activity === 'turn',
      needsAttention: false,
      cached: false,
    };
  }
  directory(id: string, cwd: string, path: string) {
    return this.api.directory(local, cwd, path, id);
  }
  read(id: string, path: string, cwd: string) {
    return this.api.readFile(local, id, path, cwd);
  }
}
