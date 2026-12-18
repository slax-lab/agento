import { stages, labels } from './stages.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
export function clean(s, max = 180) {
  if (typeof s !== 'string' || !s.trim() || s.length > max) throw Error('内容为空或超过 ' + max + ' 字');
  return s.trim();
}
export function taskText(c) {
  return [
    c.title,
    c.description,
    ...(c.checks || []).map((x) => '- [' + (x.done ? 'x' : ' ') + '] ' + x.title),
  ].join('\n');
}
export class Board {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS cards(id INTEGER PRIMARY KEY,origin TEXT UNIQUE,stage TEXT,rev INTEGER,body TEXT);
 CREATE INDEX IF NOT EXISTS running ON cards(json_extract(body,'$.run.live'));
 CREATE TABLE IF NOT EXISTS log(seq INTEGER PRIMARY KEY,card INTEGER,at INTEGER,text TEXT);
 CREATE INDEX IF NOT EXISTS logCard ON log(card,seq);
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,body TEXT);
 CREATE TABLE IF NOT EXISTS shared_events(id TEXT PRIMARY KEY,at INTEGER);
 CREATE TABLE IF NOT EXISTS sends(id INTEGER PRIMARY KEY,card INTEGER,kind TEXT,stage TEXT,nonce TEXT UNIQUE,status TEXT,error TEXT);
 CREATE INDEX IF NOT EXISTS pending ON sends(status,id);
 UPDATE sends SET status='check',error='发送结果未知，请核实后重试' WHERE status='sending';`);
    this.revision = randomUUID();
  }
  q(s, ...a) {
    return this.db.prepare(s).all(...a);
  }
  run(s, ...a) {
    return this.db.prepare(s).run(...a);
  }
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      this.revision = randomUUID();
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  setting(k) {
    return JSON.parse(this.q('SELECT body FROM settings WHERE key=?', k)[0]?.body || '{}');
  }
  set(k, v) {
    this.run('INSERT OR REPLACE INTO settings VALUES(?,?)', k, JSON.stringify(v));
  }
  read(row) {
    if (!row) throw Error('找不到任务');
    const { body, ...info } = row;
    return { ...JSON.parse(body), ...info };
  }
  card(id, rev) {
    const c = this.read(this.q('SELECT * FROM cards WHERE id=?', id)[0]);
    if (rev != null && rev !== c.rev) throw Error('任务已更新，请重新打开');
    return c;
  }
  active() {
    return this.q("SELECT * FROM cards WHERE json_extract(body,'$.run.live')=1").map((r) => this.read(r));
  }
  list() {
    return this.q('SELECT * FROM cards ORDER BY id DESC').map((r) => this.read(r));
  }
  history(id) {
    return this.q('SELECT at,text FROM log WHERE card=? ORDER BY seq DESC LIMIT 60', id);
  }
  note(id, text) {
    this.run('INSERT INTO log(card,at,text) VALUES(?,?,?)', id, Date.now(), text);
  }
  save(c, note) {
    const { id, origin, rev, stage, ...body } = c;
    if (
      !this.run(
        'UPDATE cards SET body=?,stage=?,rev=rev+1 WHERE id=? AND rev=?',
        JSON.stringify(body),
        stage,
        id,
        rev,
      ).changes
    )
      throw Error('任务已变更');
    c.rev++;
    if (note) this.note(id, note);
  }
  add(title, description = '', source = null, stage = 'inbox') {
    const origin = source?.key || randomUUID();
    const row = this.run(
      'INSERT OR IGNORE INTO cards(origin,stage,rev,body) VALUES(?,?,1,?)',
      origin,
      stage,
      JSON.stringify({ title: clean(title), description, created: Date.now(), source }),
    );
    if (!row.changes) return;
    this.note(
      row.lastInsertRowid,
      source ? (source.kind === 'github' ? '从 GitHub 收录' : '从飞书收录') : '创建任务',
    );
    return this.card(row.lastInsertRowid);
  }
  notify(c, stage) {
    const s = c.source;
    if (s?.kind === 'personal') return;
    const opt = this.setting(s?.kind === 'task' ? 'inbox' : 'feishu');
    if (
      s?.shared &&
      (stage !== 'done' ||
        !this.setting('sharing').enabled ||
        !this.setting('sharing').members.some((m) => m.id === s.sender))
    )
      return;
    if (!s || s.kind === 'github' || !opt.enabled || s.account !== opt.account || s.profile !== opt.profile)
      return;
    const kind = s.kind === 'task' ? 'task' : 'message';
    if (kind === 'task' ? !opt.writeTasks || !['done', 'reopen'].includes(stage) : !opt.feedback) return;
    this.run(
      "UPDATE sends SET status='superseded' WHERE card=? AND status IN ('waiting','error','check')",
      c.id,
    );
    this.run(
      "INSERT INTO sends(card,kind,stage,nonce,status) VALUES(?,?,?,?,'waiting')",
      c.id,
      kind,
      stage,
      randomUUID(),
    );
  }
  move(c, next, external = false, visited = new Set()) {
    if (!stages.includes(next)) throw Error('未知状态');
    if (c.stage === next) return;
    if (c.source?.shared && next === 'done' && (external || visited.size)) {
      this.note(c.id, '已跳过自动完成，等待负责人验收');
      return;
    }
    if (visited.has(c.id) || visited.size >= 20) throw Error('联动存在循环或层级过深');
    visited.add(c.id);
    const old = c.stage;
    c.stage = next;
    if (c.run?.shared && !c.run.live && (next === 'done' || old === 'done'))
      c.run.status = next === 'done' ? '已验收' : '已重新打开';
    this.save(
      c,
      (external ? (c.source?.kind === 'github' ? 'GitHub 同步 · ' : '飞书同步 · ') : '') +
        labels[stages.indexOf(old)] +
        ' → ' +
        labels[stages.indexOf(next)],
    );
    if (external)
      this.run(
        "UPDATE sends SET status='superseded' WHERE card=? AND status IN ('waiting','error','check')",
        c.id,
      );
    if (!external)
      this.notify(c, old === 'done' && next !== 'done' && c.source?.kind === 'task' ? 'reopen' : next);
    if (next !== 'done') return;
    if (c.follow) {
      const child = this.add(c.follow, '来自 K-' + c.id + ' · ' + c.title, null, 'todo');
      child.parent = c.id;
      this.save(child);
      this.note(c.id, '已创建后续任务 K-' + child.id);
    }
    if (c.link) {
      const other = this.card(c.link);
      if (other.run?.live) {
        this.note(c.id, '关联任务执行中，已跳过 K-' + other.id);
        return;
      }
      if (other.source?.shared && c.linkStage === 'done') {
        this.note(c.id, '关联任务需负责人验收，已跳过 K-' + other.id);
        return;
      }
      this.move(other, c.linkStage, false, visited);
      this.note(c.id, '联动 K-' + other.id + ' · ' + labels[stages.indexOf(other.stage)]);
    }
  }
  edit(v) {
    return this.tx(() => {
      const title = clean(v.title),
        description = v.description ? clean(v.description, 12000) : '';
      const c = v.id ? this.card(v.id, v.rev) : this.add(title, description);
      const follow = v.follow ? clean(v.follow) : '';
      const link = Number(v.link) || null;
      if (link) {
        const seen = new Set([c.id]);
        for (let id = link; id; id = this.card(id).link) {
          if (seen.has(id)) throw Error('联动不能形成循环');
          seen.add(id);
        }
        if (!stages.includes(v.linkStage)) throw Error('请选择目标状态');
      }
      Object.assign(c, {
        title,
        description,
        follow,
        link,
        linkStage: link ? v.linkStage : null,
        priority: !!v.priority,
      });
      this.save(c, v.id ? '更新任务' : '');
      if (v.stage !== c.stage && c.run?.live) throw Error('请先等待执行结束或停止跟踪');
      this.move(c, v.stage);
      return c.id;
    });
  }
  completeTask(id, rev) {
    return this.tx(() => {
      const c = this.card(id, rev);
      const opt = this.setting('inbox');
      if (c.source?.kind !== 'task' || c.stage !== 'done' || c.source.done || c.run?.live)
        throw Error('仅可同步已完成的飞书任务');
      if (
        !opt.enabled ||
        !opt.tasks ||
        !opt.writeTasks ||
        opt.profile !== c.source.profile ||
        opt.account !== c.source.account
      )
        throw Error('请为原收件箱开启完成同步');
      if (this.q("SELECT id FROM sends WHERE card=? AND status IN ('waiting','sending')", id).length) return;
      this.notify(c, 'done');
    });
  }
  snapshot() {
    return {
      revision: this.revision,
      cards: this.list(),
      sharing: this.setting('sharing'),
      settings: this.setting('feishu'),
      inbox: this.setting('inbox'),
      github: this.setting('github'),
      pendingTasks: this.q(
        "SELECT card FROM sends WHERE kind='task' AND status IN ('waiting','sending')",
      ).map((r) => r.card),
      failures: this.q("SELECT id,card,kind,error FROM sends WHERE status IN ('error','check')"),
    };
  }
}
