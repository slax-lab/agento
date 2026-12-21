import { configure, enabled, savedFeatures } from './enhancements.mjs';
import { desktopPeer } from './remote-connections.mjs';
import { updateFolders } from './folders.mjs';

export const views = [
  { mode: 'agents', label: '按 Agent' },
  { mode: 'projects', label: '按项目' },
  { mode: 'devices', label: '按设备' },
];
const supported = mode => mode === 'flat' || views.some(view => view.mode === mode);

// DSH stores its own layout. Only the workspace layout uses Agent Connect's
// group headings. A tree or a flat list must keep its own checkmark.
export function sidebarMode(layout, mode) {
  return layout === 'workspace' && supported(mode) ? mode : null;
}

export function rowOrigin(list, id) {
  if (!id?.startsWith('agent-connect-')) return;
  return list.byId[id]?.projectionValues?.agentConnectOrigin;
}

// The flat list reuses the last workspace feed. Inspect the active DSH
// layout as well as the actual headings, including during a view change.
export function showRowMarks(layout, items) {
  return layout === 'flat' || !items.some(({ workspaceId }) => workspaceId.startsWith('agent-connect-view/agent/'));
}

// Read group identities from DSH's index even when a group is collapsed.
// No binding, conversation history or per-row remote lookup is involved.
export function groupMarks(items, list) {
  const marks = [];
  for (const { workspaceId, sessionIds } of items) {
    if (workspaceId === 'agent-connect-view/dsh') marks.push([workspaceId, 'deepseek']);
    if (!workspaceId.startsWith('agent-connect-view/agent/')) continue;
    const origin = rowOrigin(list, sessionIds[0]);
    const provider = origin?.sourceProvider || origin?.provider;
    if (provider) marks.push([workspaceId, provider]);
  }
  return marks;
}

export class SidebarPreferences {
  state = { mode: 'agents' };
  queue = Promise.resolve();
  constructor(storage, resolve = value => value) {
    this.resolve = resolve;
    // Older versions also saved named groups here. Ignore the obsolete groups field.
    this.ready = storage.backend.get('json').kv
      .open({ name: 'agent_connect_groups', version: 1, tables: [], hasGlobal: true })
      .then(async unit => {
        this.unit = unit;
        const { global } = await unit.loadAll();
        if (supported(global?.mode)) this.state = { mode: global.mode };
        if (global?.orders && typeof global.orders === 'object') this.state.orders = global.orders;
        const features = savedFeatures(global?.features);
        if (Object.keys(features).length) this.state.features = features;
        if (Array.isArray(global?.folders) && global.folders.length) this.state.folders = global.folders;
        if (global?.folderLinks) this.state.folderLinks = global.folderLinks;
        this.saved = this.state;
        this.refresh();
      });
  }
  refresh() {
    if (this.saved?.folders) this.state = this.resolve(this.saved);
  }
  select(mode) {
    if (!supported(mode)) throw Error('未知侧栏视图');
    return this.change(state => mode === state.mode ? state : { ...state, mode });
  }
  feature(key, value) {
    return this.change(state => configure(state, key, value));
  }
  edit(input, createId) {
    return this.change(({ folders = [], ...state }) => {
      if (!enabled(state, 'folders')) throw Error('会话文件夹已关闭');
      const next = updateFolders(folders, input, createId);
      return next.length ? { ...state, folders: next } : state;
    });
  }
  change(transform) {
    const result = this.queue.then(async () => {
      await this.ready;
      const next = transform(this.state);
      if (next === this.state) return;
      const saved = this.resolve(next);
      await this.unit.setGlobal(saved);
      this.saved = this.state = saved;
      this.refresh();
    });
    this.queue = result.catch(() => {});
    return result;
  }
  async close() {
    await this.queue;
    await this.ready;
    await this.unit.close();
  }
}

// Bonjour groups can contain several independent accounts or providers.
export function removableDevices(item, list, items) {
  const { sessionId, workspaceId } = item;
  const ids = sessionId ? [sessionId] : /^agent-connect-view\/(agent|host|device)\//.test(workspaceId)
    ? items.find(w => w.workspaceId === workspaceId)?.sessionIds : [];
  const devices = new Map();
  for (const id of ids || []) {
    const o = rowOrigin(list, id);
    if (!o?.id || o.local) continue;
    if (o.provider === 'relay') {
      const peer = desktopPeer(o.id);
      if (peer) devices.set(peer, { id: peer, name: o.device, provider: 'relay', agent: 'Agento' });
      continue;
    }
    devices.set(o.id, { id: o.id, name: o.device, provider: o.provider, agent: o.agent });
  }
  return [...devices.values()];
}
