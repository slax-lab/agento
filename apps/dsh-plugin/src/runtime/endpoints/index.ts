import { noCapabilities, type ChatAgent, type CreateOptions, type SendOptions } from '@agento/core/agent';
import type { HubAdapter } from '@agento/core/hub';
import type { Device, Frame } from '@agento/core/kimi';
import { profile, reason, type Connector, type Kind, type Page, type Profile } from './base';
import { OpenCode, Qwen, Hermes } from './rest';
import { AHP, OpenClaw } from './socket';
import { WorkBuddy, WorkBuddyPC } from './workbuddy';

const kinds = {
  qwen: Qwen,
  'opencode-server': OpenCode,
  hermes: Hermes,
  openclaw: OpenClaw,
  ahp: AHP,
  'workbuddy-pc': WorkBuddyPC,
  workbuddy: WorkBuddy,
} satisfies Record<Kind, new (config: Profile) => Connector>;
type Entry = { link: Connector; error?: string; page?: Page; probe?: Promise<Device> };
class Group implements HubAdapter, ChatAgent {
  entries = new Map<string, Entry>();
  async restore() {
    return this.entries.size > 0;
  }
  get authorized() {
    return this.entries.size > 0;
  }
  private get(device: string) {
    const entry = this.entries.get(device);
    if (!entry) throw Error('连接已移除');
    return entry;
  }
  // Discovery and the hub's first page share one catalog read. No session
  // loads on startup, when reconnecting, or when requesting device options.
  async probe(entry: Entry): Promise<Device> {
    if (entry.probe) return entry.probe;
    const { id, name } = entry.link.config;
    entry.probe = (async () => {
      try {
        entry.page = await entry.link.list();
        entry.error = undefined;
      } catch (e) {
        entry.error = reason(e);
        entry.page = undefined;
      }
      return { device_id: id, alias: name, status: entry.error ? 'offline' : 'online' };
    })().finally(() => {
      entry.probe = undefined;
    });
    return entry.probe;
  }
  async devices() {
    return { devices: await Promise.all([...this.entries.values()].map((entry) => this.probe(entry))) };
  }
  async sessions(device: string, cursor?: string) {
    const entry = this.get(device);
    if (!cursor && entry.page) {
      const result = entry.page;
      entry.page = undefined;
      return result;
    }
    return entry.link.list(cursor);
  }
  async createSession(device: string, cwd: string, options?: CreateOptions) {
    return this.get(device).link.create(cwd, options?.model);
  }
  async deviceOptions(device: string) {
    return this.get(device).link.options();
  }
  async capabilities(device: string) {
    const entry = this.get(device);
    if (entry.link.config.kind !== 'opencode-server') return noCapabilities();
    return { ...noCapabilities(), models: (await this.deviceOptions(device)).models };
  }
  async older() {
    return { turns: [], has_more: false };
  }
  async send(device: string, id: string, text: string, key: string, options?: SendOptions) {
    if (options?.attachments?.length) throw Error('当前服务未开放附件发送');
    return this.get(device).link.send(id, text, key, options);
  }
  async workBuddyResult(device: string, id: string, progress: (state: 'running' | 'needs_attention') => void) {
    const { link } = this.get(device);
    if (!(link instanceof WorkBuddy || link instanceof WorkBuddyPC)) throw Error('不是 WorkBuddy 设备');
    return link.result(id, progress);
  }
  async abort(device: string, id: string) {
    return this.get(device).link.abort(id);
  }
  async answer(device: string, id: string, key: string, body: any) {
    return this.get(device).link.answer(id, key, body);
  }
  watch(device: string, id: string | undefined, frame: (f: Frame) => void, status: (s: string) => void) {
    if (!id) return () => {};
    const link = this.get(device).link;
    const controller = new AbortController();
    const signal = AbortSignal.any([link.life.signal, controller.signal]);
    const send = (f: Frame) => {
      if (!signal.aborted) frame({ ...f, session_id: id });
    };
    const set = (s: string) => {
      if (!signal.aborted) status(s);
    };
    void link.open(id, { frame: send, status: set, signal }).catch((e) => {
      send({ type: 'turns.failed', msg: reason(e) });
      set(reason(e));
    });
    return () => controller.abort();
  }
  suspend() {
    for (const e of this.entries.values()) e.link.close();
    this.entries.clear();
  }
}
const slot = 'agent-endpoints';
type Store = { load: (slot: string) => Promise<any>; save: (slot: string, value: Profile[]) => Promise<unknown> };
export class Endpoints {
  readonly groups = Object.fromEntries(Object.keys(kinds).map((kind) => [kind, new Group()])) as Record<
    Kind,
    Group
  >;
  private queue = Promise.resolve();
  private storageError = false;
  constructor(private store: Store) {}
  owns(client: ChatAgent) {
    return Object.values(this.groups).some((group) => group === client);
  }
  configured(kind: string, id: string) {
    return !Object.hasOwn(kinds, kind) || this.groups[kind as Kind].entries.has(id);
  }
  private add(config: Profile) {
    const link = new kinds[config.kind](config);
    this.groups[config.kind].entries.set(config.id, { link });
  }
  async restore() {
    try {
      const profiles: Profile[] = (await this.store.load(slot)) || [];
      for (const p of profiles) if (Object.hasOwn(kinds, p.kind)) this.add(p);
    } catch {
      this.storageError = true;
      throw Error('无法读取已保存的服务连接，未覆盖原有配置');
    }
  }
  private entries() {
    return Object.values(this.groups).flatMap((g) => [...g.entries.values()]);
  }
  async configure(input: any, changed: (kind: Kind, removed?: string) => Promise<void>) {
    if (this.storageError) throw Error('无法读取已保存的服务连接');
    const task = this.queue.then(async () => {
      const profiles = this.entries().map((e) => e.link.config);
      const prior = profiles.find((p) => p.id === input.id);
      if (input.op === 'add') {
        const p = profile(input);
        if (profiles.some((o) => o.kind === p.kind && o.name === p.name))
          throw Error('同类服务请使用不同的连接名称');
        await this.store.save(slot, [...profiles, p]);
        this.add(p);
        await changed(p.kind);
      } else if (input.op === 'remove') {
        if (!prior) throw Error('找不到服务');
        await this.store.save(
          slot,
          profiles.filter((p) => p !== prior),
        );
        const group = this.groups[prior.kind];
        group.entries.get(prior.id)?.link.close();
        group.entries.delete(prior.id);
        await changed(prior.kind, prior.id);
      } else if (input.op === 'retry' && prior) {
        const group = this.groups[prior.kind];
        await group.probe(group.entries.get(prior.id)!);
        await changed(prior.kind);
      }
    });
    this.queue = task.catch(() => {});
    await task;
    return this.entries().map(({ link, error }) => {
      const { id, kind, name, url } = link.config;
      return { id, kind, name, error, host: new URL(url).host };
    });
  }
}
