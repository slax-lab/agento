import { Buffer } from 'node:buffer';
import { join } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { providers } from '@agento/core/hub';
import prices from './prices.mjs';
import { database } from './storage.mjs';

const unknown = '未归属模型';
const activeProviders = new Set(providers.map(({ id }) => id));
const valid = (r) =>
  r?.id &&
  activeProviders.has(r.provider) &&
  typeof r.model === 'string' &&
  r.total > 0 &&
  [r.total, r.input, r.output, r.cached].every((n) => Number.isFinite(n) && n >= 0 && n < 1e16);
const ref = (r) => [r.agentID, r.provider, r.session].join('/');
const localRow = (id, provider, session, model, name) => ({
  id,
  provider,
  session,
  model: model || unknown,
  agentID: JSON.stringify([provider === 'codex' ? 'codex-local' : provider, 'localhost']),
  agentName: '本机 · ' + name,
  channel: '本机 Agent',
  kind: 'snapshot',
});
async function localRows(home, flags) {
  const rows = [];
  if (flags['codex-local']) {
    const root = process.env.CODEX_HOME || join(home, '.codex');
    const file = (await readdir(root).catch(() => []))
      .filter((f) => /^state_\d+\.sqlite$/.test(f))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
    if (file) {
      let db;
      try {
        db = new DatabaseSync(join(root, file), { readOnly: true });
        const model = db
          .prepare('PRAGMA table_info(threads)')
          .all()
          .some((r) => r.name === 'model');
        for (const r of db
          .prepare(
            'SELECT id,tokens_used,' +
              (model ? 'model' : 'NULL AS model') +
              ' FROM threads WHERE tokens_used>0',
          )
          .iterate()) {
          rows.push({
            ...localRow('codex/' + r.id + '/database', 'codex', r.id, r.model, 'Codex'),
            source: 'summary:codex-db',
            input: 0,
            output: 0,
            cached: 0,
            total: r.tokens_used,
            modelBasis: 'session',
          });
        }
      } catch {
      } finally {
        db?.close();
      }
    }
  }
  if (flags.claude) {
    try {
      const cached = JSON.parse(
        await readFile(
          join(process.env.CLAUDE_CONFIG_DIR || join(home, '.claude'), 'stats-cache.json'),
          'utf8',
        ),
      );
      const cutoff = Date.parse(cached.lastComputedDate + 'T23:59:59') / 1000;
      for (const [model, v] of Object.entries(cached.modelUsage)) {
        const read = v.cacheReadInputTokens || 0,
          write = v.cacheCreationInputTokens || 0,
          input = (v.inputTokens || 0) + read + write,
          output = v.outputTokens || 0;
        rows.push({
          ...localRow('claude/cache/' + model, 'claude', 'summary:' + model, model, 'Claude Code'),
          input,
          output,
          total: input + output,
          cached: read,
          cacheWrite: write,
          source: 'summary:claude-cache',
          timestamp: cutoff,
        });
      }
    } catch {}
  }
  return rows;
}
function effective(rows) {
  const chosen = new Map(),
    details = new Map(),
    cutoff = new Map(),
    events = [];
  for (const row of rows) {
    const key = row.provider === 'codex' ? 'codex/' + row.session : ref(row);
    if (row.source === 'summary:claude-cache')
      cutoff.set(row.model, Math.max(cutoff.get(row.model) || 0, row.timestamp || 0));
    if (row.kind !== 'snapshot') {
      events.push(row);
      const sum = details.get(key) || { total: 0, input: 0, output: 0, cached: 0 };
      for (const field of Object.keys(sum)) sum[field] += row[field];
      details.set(key, sum);
      continue;
    }
    const prior = chosen.get(key);
    if (!prior) {
      chosen.set(key, row);
      continue;
    }
    const top = row.total > prior.total ? row : prior,
      split = row.input + row.output > prior.input + prior.output ? row : prior;
    chosen.set(key, {
      ...top,
      input: split.input,
      output: split.output,
      cached: split.cached,
      cacheWrite: split.cacheWrite,
      model: top.model === unknown ? (row === top ? prior : row).model : top.model,
    });
  }
  const out = events.filter((r) => !(r.provider === 'claude' && r.timestamp <= cutoff.get(r.model)));
  for (const [key, row] of chosen) {
    const delta = details.get(key);
    if (!delta) {
      out.push(row);
      continue;
    }
    if (row.total <= delta.total) continue;
    const rest = { ...row, timestamp: undefined };
    for (const k of Object.keys(delta)) rest[k] = Math.max(0, rest[k] - delta[k]);
    if (rest.input + rest.output > rest.total) rest.input = rest.output = rest.cached = 0;
    out.push(rest);
  }
  return out;
}
const bucket = (name) => ({ name, total: 0, input: 0, output: 0, cached: 0, priced: 0, cost: 0 });
const modelKey = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const names = new Map(Object.keys(prices).map((model) => [modelKey(model), model]));
for (const name of Object.keys(prices))
  if (name.startsWith('gpt-')) names.set(modelKey(name + '-fast'), name + '-fast');
const aliasesByName = new Map([
  ['deepseek-v4-flash', 'deepseek-flash'],
  ['deepseek-v4-flash-vision-exp', 'deepseek-flash'],
  ['gpt-5.6', 'gpt-5.6-sol'],
]);
function canonical(raw, provider, aliases) {
  const value = aliases[provider + '|' + raw] || aliases['*|' + raw] || raw || unknown;
  let name = value
    .trim()
    .toLowerCase()
    .split('/')
    .pop()
    .replace(/-20\d{6}$/, '');
  if (provider === 'kimi') name = name.replace(/^k3-256k$/, 'k3').replace(/^k(3.*)$/, 'kimi-k$1');
  name = name.replace(/^claude-([0-9]+(?:[.-][0-9]+)?)-(opus|sonnet|haiku|fable)$/, 'claude-$2-$1');
  return names.get(modelKey(name)) || aliasesByName.get(name) || value;
}
async function configured(home, flags) {
  const aliases = {};
  if (flags.claude) {
    const data = await readFile(join(home, '.claude/settings.json'), 'utf8')
      .then(JSON.parse)
      .catch(() => ({}));
    for (const family of ['opus', 'sonnet', 'haiku', 'fable']) {
      const v = data?.env?.['ANTHROPIC_DEFAULT_' + family.toUpperCase() + '_MODEL'];
      if (typeof v === 'string') aliases['claude|' + family] = v;
    }
  }
  const kimi = await readFile(join(home, '.kimi-code/config.toml'), 'utf8').catch(() => '');
  let label;
  for (const line of kimi.split(/\r?\n/)) {
    if (line.trim().startsWith('[')) label = /^\[models\."([^"]+)"\]$/.exec(line.trim())?.[1];
    const model = /^model\s*=\s*"([^"]+)"/.exec(line.trim())?.[1];
    if (label && model) aliases['kimi|' + label] = model;
  }
  return aliases;
}
function rate(model) {
  const key = model;
  if (key.endsWith('-fast') && key.startsWith('gpt-')) return prices[key.slice(0, -5)]?.map((n) => n * 2);
  return Array.isArray(prices[key]) ? prices[key] : null;
}
function add(b, row, model) {
  for (const k of ['total', 'input', 'output', 'cached']) b[k] += row[k];
  const prices = rate(model);
  if (!prices || row.input + row.output > row.total) return;
  const [i, o, c, w] = prices,
    cache = Math.min(row.cached, row.input),
    write = Math.min(row.input - cache, row.cacheWrite || 0);
  const rest = row.total - row.input - row.output;
  b.cost +=
    ((row.input - cache - write) * i +
      cache * c +
      write * w +
      row.output * o +
      (rest * (Math.min(i, o, c, w) + Math.max(i, o, c, w))) / 2) /
    1e6;
  b.priced += row.total;
}
function format(row) {
  return { ...row, estimate: row.priced ? '≈ $' + row.cost.toFixed(2) : '' };
}
export function summarize(records, period, aliases = {}) {
  const count = { 今天: 1, '7 天': 7, '30 天': 30 }[period] || 30;
  const days = Array.from({ length: count }, (_, i) => {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    date.setDate(date.getDate() - count + i + 1);
    return { date: date.getTime() / 1000, total: 0 };
  });
  const groups = { agents: new Map(), models: new Map(), channels: new Map() };
  const all = bucket('全部'),
    keys = new Set();
  const normalized = records.map((r) => {
    keys.add(r.provider + '|' + r.model);
    return { ...r, model: canonical(r.model, r.provider, aliases) };
  });
  for (const row of effective(normalized)) {
    const model = row.model;
    if (period && period !== '全部' && !(row.timestamp >= days[0].date)) continue;
    add(all, row, model);
    const day = days.findLast((d) => row.timestamp >= d.date);
    if (day) day.total += row.total;
    for (const [k, name] of [
      ['agents', row.agentName],
      ['models', model],
      ['channels', row.channel],
    ]) {
      if (!groups[k].has(name)) groups[k].set(name, bucket(name));
      add(groups[k].get(name), row, model);
    }
  }
  const lists = Object.fromEntries(
    Object.entries(groups).map(([k, rows]) => [
      k,
      [...rows.values()].sort((a, b) => b.total - a.total).map(format),
    ]),
  );
  return {
    ...format(all),
    ...lists,
    days,
    mappings: [...keys].sort().map((key) => ({ key, value: aliases[key] || '' })),
  };
}
export class Usage {
  constructor(home, storage) {
    this.home = home;
    this.storage = storage;
    this.models = new Map();
    this.pending = new Map();
    this.aliases = storage.load('model-aliases');
    this.running = false;
  }
  open() {
    if (this.db) return;
    const db = (this.db = database(join(this.storage.root, 'token-usage-v1.sqlite')));
    db.exec(
      'CREATE TABLE IF NOT EXISTS records(id TEXT PRIMARY KEY,json BLOB NOT NULL);CREATE TABLE IF NOT EXISTS meta(kind TEXT NOT NULL,key TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(kind,key))',
    );
    for (const { key, value } of db.prepare("SELECT key,value FROM meta WHERE kind='model'").iterate())
      this.models.set(key, value);
  }
  receive(kind, p) {
    if (this.closed) return;
    if (kind === 'usageSummaryStatus') this.running = p.running;
    if (kind === 'usageModel' || kind === 'usageModels') {
      this.open();
      const stmt = this.db.prepare("INSERT OR REPLACE INTO meta VALUES('model',?,?)");
      for (const r of p.models || [p])
        if (r.model) {
          this.models.set(ref(r), r.model);
          stmt.run(ref(r), r.model);
        }
    }
    if (kind !== 'usageRecords') return;
    for (const r of p.records)
      if (valid(r)) {
        const prev = this.pending.get(r.id);
        if (!prev || prev.total <= r.total) this.pending.set(r.id, r);
      }
    if (!this.timer)
      this.timer = setTimeout(() => {
        try {
          this.flush();
        } catch (e) {
          this.notice = e.message;
        }
      }, 500);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending.size) return;
    this.open();
    const db = this.db;
    const get = db.prepare('SELECT json FROM records WHERE id=?'),
      put = db.prepare('INSERT OR REPLACE INTO records VALUES(?,?)');
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of this.pending.values()) {
        const saved = get.get(r.id);
        let row = r;
        if (saved && r.kind === 'snapshot') {
          const prev = JSON.parse(Buffer.from(saved.json));
          if (prev.total > r.total) continue;
          if (prev.input + prev.output > r.input + r.output)
            row = {
              ...r,
              input: prev.input,
              output: prev.output,
              cached: prev.cached,
              cacheWrite: prev.cacheWrite,
            };
        }
        put.run(r.id, Buffer.from(JSON.stringify(row)));
      }
      db.exec('COMMIT');
      this.pending.clear();
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  // Use the existing primary-key index, never scan usage for unrelated
  // devices or fetch old transcripts just to paint the bottom bar.
  session(row) {
    this.open();
    const provider = row.provider.replace(/-local$/, '');
    const prefix = provider + '/' + row.remoteId + '/';
    const records = [];
    for (const entry of this.db.prepare('SELECT json FROM records WHERE id>=? AND id<?').iterate(prefix, prefix.slice(0,-1)+'0')) {
      const r = JSON.parse(Buffer.from(entry.json));
      if (r.agentID !== row.deviceId || r.session !== row.remoteId || r.provider !== provider || !valid(r)) continue;
      records.push({turn:r.id.slice(prefix.length),timestamp:r.timestamp,input:r.input,output:r.output,cached:r.cached,write:r.cacheWrite});
    }
    return records;
  }
  map({ provider, raw, target }) {
    if (![provider, raw, target].every((s) => typeof s === 'string' && s.length <= 500))
      throw Error('无效模型映射');
    const k = provider + '|' + raw;
    if (target) this.aliases[k] = target;
    else delete this.aliases[k];
    this.storage.write('model-aliases', this.aliases);
    return true;
  }
  async stats(p, invoke, flags) {
    if (this.closed) throw Error('插件已停用');
    if (p.refresh) {
      const records = await localRows(this.home, flags);
      if (this.closed) throw Error('插件已停用');
      this.receive('usageRecords', { records });
    }
    this.open();
    this.flush();
    const rows = [],
      kimiSessions = [],
      localCodexRows = [];
    for (const data of this.db.prepare('SELECT json FROM records').iterate()) {
      const row = JSON.parse(Buffer.from(data.json));
      if (!valid(row)) continue;
      if (row.model === unknown && this.models.has(ref(row))) row.model = this.models.get(ref(row));
      if (row.model === unknown && row.provider === 'kimi')
        try {
          kimiSessions.push({ device: JSON.parse(row.agentID)[1], session: row.session });
        } catch {}
      if (flags['codex-local'] && row.source === 'summary:codex-db')
        localCodexRows.push({ session: row.session, model: row.model, total: row.total });
      rows.push(row);
    }
    if (p.refresh) await invoke('usageSummary', { kimiSessions, localCodexRows });
    const aliases = await configured(this.home, flags);
    return {
      ...summarize(rows, p.period, { ...aliases, ...this.aliases }),
      refreshing: this.running,
      notice: this.notice || '',
    };
  }
  close() {
    this.closed = true;
    try {
      this.flush();
    } finally {
      this.db?.close();
    }
  }
}
