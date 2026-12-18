import { sessionId } from './history.mjs';
import { deviceOnline } from '@agento/core/presence';
import { originOf } from './origin.mjs';

const supported = new Set(['codex', 'codex-local', 'kimi', 'deepseek']);

// Keep archived metadata out of the live pool, prompt routes, draft defaults,
// project suggestions and mobile snapshots. Only the native list sees it.
export class RemoteArchives {
  rows = new Map();
  readers = new Map();
  online = new Set();
  requested = false;
  pending = new Set();
  constructor(source) { this.source = source; }

  merge(ids = []) { return [...new Set([...ids, ...this.rows.keys()])]; }

  reconcile(devices, changes) {
    const online = new Set();
    for (const device of devices.values()) {
      if (device.status === 'online' && device.access === 'ready' && supported.has(device.provider))
        online.add(device.id);
    }
    for (const key of this.readers.keys()) if (!online.has(key)) this.readers.delete(key);
    const previous = this.online;
    this.online = online;
    let changed = false;
    for (const [id, { row, summary }] of this.rows) {
      if (!devices.has(row.deviceId) || this.source.rows.has(id)) {
        this.rows.delete(id);
        if (!this.source.rows.has(id)) changes.set(id, summary);
        changed = true;
      } else if (summary.projections.values.agentConnectOrigin.online !== deviceOnline(devices.get(row.deviceId))) {
        const values = { ...summary.projections.values, agentConnectOrigin: originOf(row, devices.get(row.deviceId)) };
        const updated = { ...summary, projections: { ...summary.projections, values } };
        this.rows.set(id, { row, summary: updated });
        changes.set(id, summary);
        changed = true;
      }
    }
    if (this.requested) for (const key of online) if (!previous.has(key)) this.load(key);
    return changed;
  }

  refresh() {
    this.requested = true;
    return Promise.all([...this.online].map(key => this.load(key)));
  }
  load(deviceId) {
    if (this.readers.has(deviceId)) return this.readers.get(deviceId);
    const valid = () => this.readers.get(deviceId) === task && !this.source.disposed;
    const task = (async () => {
      const cursors = new Set(), rows = new Map();
      let cursor;
      do {
        if (cursors.has(cursor)) throw Error('归档分页重复');
        cursors.add(cursor);
        const page = await this.source.call('studio', { action: 'archives', deviceId, cursor });
        if (!valid()) return;
        for (const row of page.rows) {
          if (row.deviceId === deviceId && row.id && row.remoteId) rows.set(sessionId(row.id), row);
        }
        cursor = page.cursor;
      } while (cursor);
      await this.replace(deviceId, rows);
    })().catch(e => {
      if (valid()) this.source.ctx.logger?.warn('Agent Connect 归档刷新失败：' + e.message);
    }).finally(() => { if (valid()) this.readers.delete(deviceId); });
    this.readers.set(deviceId, task);
    return task;
  }

  // DSH normally removes the pin when archiving. Imported sessions bypass
  // that command, so do it only after the provider confirms the archive.
  async clearPin(id) {
    const { workspaceRegistry, logger } = this.source.ctx;
    try {
      await workspaceRegistry?.unpinSession?.(id);
    } catch (error) {
      // A failed local write cannot undo the archive. Retry on refresh.
      logger?.warn('Agent Connect 取消已归档会话置顶失败：' + error.message);
    }
  }

  async replace(deviceId, rows) {
    const { source } = this;
    const device = source.index.devices.find(d => d.id === deviceId);
    if (!device || device.access !== 'ready') return;
    const added = [], removed = [];
    for (const [id, entry] of this.rows) {
      if (entry.row.deviceId === deviceId && !rows.has(id) && !this.pending.has(id)) {
        this.rows.delete(id);
        if (!source.rows.has(id)) removed.push(id);
      }
    }
    for (const [id, row] of rows) {
      if (source.rows.has(id) || row.provider !== device.provider ||
          (row.provider === 'deepseek' && row.remoteId.startsWith('agent-connect-'))) continue;
      const old = this.rows.get(id);
      if (old && old.row.title === row.title && old.row.cwd === row.cwd && old.row.updatedAt === row.updatedAt) continue;
      const summary = {
        sessionId: id, cwd: row.cwd || '/', updatedAt: Date.parse(row.userMessageAt || row.updatedAt) || 0,
        blank: false, running: false, agentAvailable: false,
        projections: { kind: 'cached', asOfSeq: -1, values: {
          title: source.naming?.resolve(id, row.title) || row.title, agentConnectOrigin: originOf(row, device), agentConnectRevision: 0,
        } },
      };
      this.rows.set(id, { row, summary });
      added.push(summary);
    }
    const changes = new Map(removed.map(id => [id, undefined]));
    for (const summary of added) changes.set(summary.sessionId, undefined);
    if (added.length || removed.length) source.invalidateGroups();
    source.announceRows(changes);
    // A missing live row alone can also mean a disconnected device.
    const pins = source.ctx.workspaceRegistry?.pinnedSessionIds ?? [];
    await Promise.all(pins.filter(id => rows.has(id) && this.rows.has(id)).map(id => this.clearPin(id)));
  }

  async change(id, restore) {
    const source = this.source;
    const entry = (restore ? this.rows : source.rows).get(id);
    if (!entry || this.pending.has(id)) throw Error('该会话状态已变化，请刷新');
    const { row } = entry;
    if (!this.online.has(row.deviceId)) throw Error('请先连接该设备');
    this.pending.add(id);
    try {
      if (restore) {
        const active = await source.call('studio', { action: 'restoreArchive', deviceId: row.deviceId,
          remoteId: row.remoteId, title: row.title, cwd: row.cwd, updatedAt: row.updatedAt });
        if (active.id !== row.id) throw Error('恢复的会话与原会话不匹配');
      } else {
        await source.call('sessionAction', { key: row.id, action: 'archive' });
        await this.clearPin(id);
      }
      this.readers.delete(row.deviceId);
      const snapshot = await source.call('index');
      if (!restore && snapshot.devices.some(d => d.id === row.deviceId && d.access === 'ready'))
        this.rows.set(id, entry);
      source.updateIndex(snapshot);
      source.invalidateGroups();
    } finally {
      this.pending.delete(id);
      if (!source.rows.has(id) && !this.rows.has(id)) source.ctx.emit('api-session/removed', id);
    }
  }
}
