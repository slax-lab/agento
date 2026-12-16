import { createHash } from 'node:crypto';

// Only an explicit choice in this DSH profile survives a restart. A cached
// transcript, another project or a fork is never a source of authority.
function scope(row) {
  return createHash('sha256').update(JSON.stringify([row.provider, row.deviceId, row.id, row.cwd])).digest('hex');
}

export class SessionAccess {
  choices = new Map();
  writes = Promise.resolve();
  constructor(storage) {
    this.ready = storage.backend.get('json').kv
      .open({ name: 'agent_connect_access', version: 1, tables: [], hasGlobal: true })
      .then(async unit => {
        this.unit = unit;
        const { global } = await unit.loadAll();
        for (const [key, id] of Object.entries(global || {})) {
          if (/^[a-f0-9]{64}$/.test(key) && typeof id === 'string' && id.length <= 100) this.choices.set(key, id);
        }
      }).catch(() => { this.failed = true; });
  }
  restore(row) {
    return this.choices.get(scope(row));
  }
  save(row, permission) {
    const result = this.writes.then(async () => {
      await this.ready;
      if (this.failed) throw Error('无法保存会话权限，请重新加载插件');
      const key = scope(row);
      if (this.choices.get(key) === permission) return;
      const next = new Map(this.choices);
      if (permission) next.set(key, permission);
      else next.delete(key);
      await this.unit.setGlobal(Object.fromEntries(next));
      this.choices = next;
    });
    this.writes = result.catch(() => {});
    return result;
  }
  async close() {
    await this.writes;
    await this.ready;
    await this.unit?.close();
  }
}
