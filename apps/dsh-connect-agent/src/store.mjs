import { enqueueNew, rules } from './automation.mjs';
import { commentAllowed } from './comments.mjs';
import { canReplyToBot, sharedSource } from './permissions.mjs';
import { linkedTask, canFollow } from './links.mjs';
import { taskMapping, mappingKey } from './tasklists.mjs';
import { stages, labels } from './stages.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
export function clean(s, max = 180) {
  if (typeof s !== 'string' || !s.trim() || s.length > max) throw Error('内容为空或超过 ' + max + ' 字');
  return s.trim();
}
export { taskText } from './task-context.mjs';
export class Board {
  listeners = new Set();
  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  wait(revision, signal, ms = 15000) {
    if (this.revision !== revision || signal.aborted || this.listeners.size >= 64) return;
    return new Promise(resolve => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        off();
        resolve();
      };
      const off = this.subscribe(finish);
      const timer = setTimeout(finish, ms);
      signal.addEventListener('abort', finish, { once:true });
    });
  }
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
 CREATE TABLE IF NOT EXISTS cards(id INTEGER PRIMARY KEY,origin TEXT UNIQUE,stage TEXT,rev INTEGER,body TEXT);
 CREATE UNIQUE INDEX IF NOT EXISTS linkedTasks ON cards(json_extract(body,'$.feishuTask.key'));
 CREATE INDEX IF NOT EXISTS auto_queue ON cards(id) WHERE json_extract(body,'$.automation.pending')=1;
 CREATE INDEX IF NOT EXISTS running ON cards(json_extract(body,'$.run.live'));
 CREATE TABLE IF NOT EXISTS comment_checks(card INTEGER PRIMARY KEY,at INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS log(seq INTEGER PRIMARY KEY,card INTEGER,at INTEGER,text TEXT);
 CREATE INDEX IF NOT EXISTS logCard ON log(card,seq);
 CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,body TEXT);
 CREATE TABLE IF NOT EXISTS shared_chats(session TEXT PRIMARY KEY,device TEXT NOT NULL,cwd TEXT NOT NULL,channel TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS shared_checkouts(device TEXT NOT NULL,cwd TEXT NOT NULL,session TEXT UNIQUE NOT NULL,PRIMARY KEY(device,cwd));
 CREATE TABLE IF NOT EXISTS generated_sessions(session TEXT PRIMARY KEY);
 INSERT OR IGNORE INTO generated_sessions SELECT json_extract(body,'$.run.sessionId') FROM cards
   WHERE json_extract(body,'$.run.sessionId') IS NOT NULL AND NOT coalesce(json_extract(body,'$.run.continued'),0);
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
      for (const fn of this.listeners) {
        queueMicrotask(() => { if (this.listeners.has(fn)) fn(); });
      }
      return value;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  bot(id = '') {
    return this.setting(id ? 'feishu:' + id : 'feishu');
  }
  sharing(id = '') {
    return this.setting(id ? 'sharing:' + id : 'sharing');
  }
  shares() {
    const ids = [
      '',
      ...this.q("SELECT key FROM settings WHERE key GLOB 'sharing:*' ORDER BY key").map((x) =>
        x.key.slice(8),
      ),
    ];
    return ids.map((id) => ({ id, bot: this.bot(id), config: this.sharing(id) }));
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
  generatedSessions() {
    return this.q('SELECT session FROM shared_chats UNION SELECT session FROM shared_checkouts UNION SELECT session FROM generated_sessions').map(r=>r.session);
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
  /** @param {Record<string, any> | null} source */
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
    const card=this.card(row.lastInsertRowid);
    enqueueNew(this,card);
    return card;
  }
  supersede(id, kind) {
    this.run(
      "UPDATE sends SET status='superseded' WHERE card=? AND kind=? AND status IN ('waiting','error','check')",
      id,
      kind,
    );
  }
  enqueue(id, kind, stage) {
    this.supersede(id, kind);
    this.run(
      "INSERT INTO sends(card,kind,stage,nonce,status) VALUES(?,?,?,?,'waiting')",
      id,
      kind,
      stage,
      randomUUID(),
    );
  }
  notifyTask(c, stage) {
    const s = linkedTask(c),
      opt = this.setting('inbox');
    if (
      !s ||
      c.syncTask === false ||
      !opt.enabled ||
      !opt.tasks ||
      !opt.writeTasks ||
      s.account !== opt.account ||
      s.profile !== opt.profile
    )
      return;
    this.enqueue(c.id, 'task', stage);
  }
  notifyStage(c, stage) {
    if (c.stageComments && commentAllowed(this.setting('inbox'), c)) this.enqueue(c.id, 'comment', stage);
  }
  notify(c, stage) {
    const s = c.source;
    if (!c.replySource || !['message', 'personal'].includes(s?.kind)) return;
    // An auto-linked shared Agent conversation already answers in Feishu.
    if (c.watch?.quiet && stage !== 'done') return;
    const opt = s.kind === 'personal' ? this.setting('inbox') : this.bot(s.shareId);
    if (!opt.enabled || s.account !== opt.account || s.profile !== opt.profile) return;
    if (s.shared) {
      const share = this.sharing(s.shareId);
      if (stage !== 'done' || !sharedSource(share, s)) return;
    }
    if (s.kind === 'personal') {
      if (stage !== 'done' || !opt.replyDone || !(s.dm ? opt.privateChats : opt.mentions)) return;
    } else if (!canReplyToBot(opt, s, stage)) return;
    this.enqueue(c.id, s.kind, stage);
  }
  creationPlan(c, watch, expected, list) {
    const cfg = this.setting('inbox');
    if (!cfg.enabled || !cfg.tasks || !cfg.writeTasks || !cfg.account)
      throw Error('请先开启个人收件箱的任务同步');
    if (expected && cfg.account !== expected) throw Error('飞书账号已切换，请重新选择创建任务');
    if (watch && !canFollow(c.source, cfg, this.bot(c.source?.shareId)))
      throw Error('请确认关注人和收件箱来自同一飞书应用');
    if(list && (typeof list !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(list) || !expected))
      throw Error('请重新选择飞书清单');
    return { watch, account: cfg.account, profile: cfg.profile, ...(list && { list }) };
  }
  move(c, next, external = false, visited = new Set()) {
    if (!stages.includes(next)) throw Error('未知状态');
    if (c.stage === next) return;
    // A Feishu, GitHub or chained completion never accepts an Agent's result for the owner.
    if ((c.source?.shared || (c.run?.automatic && !c.run.live && c.agentReply)) && next === 'done' && (external || visited.size)) {
      this.note(c.id, '已跳过自动完成，等待负责人验收');
      return;
    }
    if (visited.has(c.id) || visited.size >= 20) throw Error('联动存在循环或层级过深');
    visited.add(c.id);
    const old = c.stage;
    c.stage = next;
    if (c.automation?.pending && !['inbox','todo'].includes(next)) delete c.automation;
    if ((c.run?.shared || c.run?.automatic) && !c.run.live && (next === 'done' || old === 'done'))
      c.run.status = next === 'done' ? '已验收' : '已重新打开';
    this.save(
      c,
      (external ? (c.source?.kind === 'github' ? 'GitHub 同步 · ' : '飞书同步 · ') : '') +
        labels[stages.indexOf(old)] +
        ' → ' +
        labels[stages.indexOf(next)],
    );
    if (external) this.supersede(c.id, 'comment');
    else
      this.notifyStage(
        c,
        old === 'done'
          ? 'reopen'
          : next === 'todo' && old === 'active' && /中断|失败|未完成|请核实/.test(c.run?.status || '')
            ? 'failed'
            : next,
      );
    if (external) this.supersede(c.id, 'task');
    else if (next === 'done' || old === 'done' || taskMapping(this,linkedTask(c))?.map[next] ||
      this.q("SELECT 1 FROM sends WHERE card=? AND kind='task' AND status IN ('waiting','sending')",c.id).length)
      this.notifyTask(c, next === 'done' ? 'done' : old==='done' || linkedTask(c)?.done ? 'reopen' : next);
    if (old === 'done' && c.source?.message) this.supersede(c.id, c.source.kind);
    if (!external || (linkedTask(c) && next === 'done')) this.notify(c, next);
    if (next !== 'done') return;
    if (c.follow) {
      const child = this.add(c.follow, '来自 K-' + c.id + ' · ' + c.title, null, 'todo');
      child.parent = c.id;
      if (c.target) child.target = c.target;
      else if (c.target === undefined && c.run?.sessionId && !c.run.shared) {
        const { sessionId, deviceId, cwd, label } = c.run;
        child.target = { sessionId, deviceId: deviceId || '', cwd, label, title: c.title };
      }
      if (c.followFeishu) {
        child.creation = { ...c.followFeishu, summary: child.title, from: c.id };
        this.run(
          "INSERT INTO sends(card,kind,stage,nonce,status) VALUES(?,'create','todo',?,'waiting')",
          child.id,
          randomUUID(),
        );
      }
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
  edit(v, target, afterEdit) {
    return this.tx(() => {
      const title = clean(v.title),
        description = v.description ? clean(v.description, 12000) : '';
      const c = v.id ? this.card(v.id, v.rev) : this.add(title, description);
      if (target !== undefined) {
        c.target = target;
        if (!target?.sessionId) delete c.watch;
        else if (c.watch?.sessionId !== target.sessionId) c.watch = { sessionId: target.sessionId };
      }
      const follow = v.follow ? clean(v.follow) : '';
      if (c.source?.message && typeof v.replySource === 'boolean') {
        c.replySource = v.replySource;
        if (!c.source.shared && typeof v.completionReply==='string')
          c.completionReply=v.completionReply.trim()?clean(v.completionReply,1500):'';
        if (!c.replySource) this.supersede(c.id, c.source.kind);
      }
      if (linkedTask(c) && typeof v.stageComments === 'boolean' && v.stageComments !== c.stageComments) {
        if (v.stageComments && !commentAllowed(this.setting('inbox'), c)) throw Error('请先授权飞书任务评论');
        c.stageComments = v.stageComments;
        if (!c.stageComments) this.supersede(c.id, 'comment');
      }
      if (linkedTask(c) && typeof v.syncTask === 'boolean') {
        c.syncTask = v.syncTask;
        if (!c.syncTask) this.supersede(c.id, 'task');
      }
      if (c.source?.shared && !c.run && typeof v.allowDelegation === 'boolean')
        c.allowDelegation = v.allowDelegation;
      if (v.createFeishu === true) {
        if (linkedTask(c) || c.creation) throw Error('已关联或正在创建飞书任务');
        c.creation = { ...this.creationPlan(c, !!v.watch, v.creationAccount, v.tasklist), summary: title };
        this.enqueue(c.id, 'create', 'link');
      }
      if (follow && v.followFeishu) {
        if (
          c.followFeishu &&
          (this.setting('inbox').account !== c.followFeishu.account ||
            this.setting('inbox').profile !== c.followFeishu.profile)
        )
          throw Error('收件箱已切换，请先取消原有的飞书新建规则');
        c.followFeishu = this.creationPlan(c, !!v.followFeishu.watch, v.followFeishu.account, v.followFeishu.list);
      } else delete c.followFeishu;
      const dependency = v.dependency === undefined ? c.dependency : Number(v.dependency) || null;
      if(dependency !== c.dependency && c.run?.live)throw Error('无法调整执行中任务的依赖');
      if(dependency){
        const seen = new Set([c.id]);
        for(let id=dependency;id;id=this.card(id).dependency){
          if(seen.has(id))throw Error('前置任务不能形成循环');
          seen.add(id);
        }
      }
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
        dependency,
        link,
        linkStage: link ? v.linkStage : null,
        priority: !!v.priority,
      });
      this.save(c, v.id ? '更新任务' : '');
      if (v.stage !== c.stage && c.run?.live) throw Error('请先等待执行结束或停止跟踪');
      this.move(c, v.stage);
      afterEdit?.(c);
      return c.id;
    });
  }
  replyDone(id, rev) {
    this.tx(() => {
      const c = this.card(id, rev);
      if (c.stage !== 'done' || !['message', 'personal'].includes(c.source?.kind))
        throw Error('仅可回复已完成的飞书消息');
      const latest = this.q(
        'SELECT * FROM sends WHERE card=? AND kind=? ORDER BY id DESC LIMIT 1',
        id,
        c.source.kind,
      )[0];
      if (latest?.stage === 'done' && latest.status !== 'superseded')
        throw Error('该任务已有完成回执，请核对记录');
      if (latest?.status === 'sending') throw Error('正在发送回执');
      this.notify(c, 'done');
      if (
        !this.q(
          "SELECT id FROM sends WHERE card=? AND kind=? AND stage='done' AND status='waiting'",
          id,
          c.source.kind,
        ).length
      )
        throw Error('请检查来源与回复权限');
    });
  }
  // Send the owner's reviewed text to the Feishu source, or as a comment on
  // the linked Feishu task. This never changes the stage or task status.
  sendReply(id, rev, text) {
    this.tx(() => {
      const c = this.card(id, rev);
      const body = clean(text, 1500);
      const kind = ['message', 'personal'].includes(c.source?.kind)
        ? c.source.kind
        : linkedTask(c)
          ? 'comment'
          : null;
      if (!kind) throw Error('该任务没有可回复的飞书来源');
      if (kind === 'comment' && !commentAllowed(this.setting('inbox'), c))
        throw Error('请先在个人收件箱开启「允许发布阶段评论」');
      if (this.q("SELECT 1 FROM sends WHERE card=? AND kind=? AND status='sending'", id, kind).length)
        throw Error('上一条回复正在发送');
      c.outgoing = body;
      this.save(c, '已提交回复 · ' + Array.from(body).slice(0, 40).join(''));
      this.enqueue(c.id, kind, 'reply');
    });
  }
  saveMapping(cfg, mapping) {
    this.tx(()=>{
      const current=this.setting('inbox');
      if (!current.enabled || !current.writeTasks || current.account!==cfg.account || current.profile!==cfg.profile)
        throw Error('飞书收件箱已变化');
      this.set(mappingKey(cfg,mapping.id),mapping);
    });
  }
  completeTask(id, rev) {
    return this.tx(() => {
      const c = this.card(id, rev);
      const opt = this.setting('inbox');
      const task = linkedTask(c);
      if (!task || c.syncTask === false || c.stage !== 'done' || task.done || c.run?.live)
        throw Error('仅可同步已完成的飞书任务');
      if (
        !opt.enabled ||
        !opt.tasks ||
        !opt.writeTasks ||
        opt.profile !== task.profile ||
        opt.account !== task.account
      )
        throw Error('请为原收件箱开启完成同步');
      if (
        this.q("SELECT id FROM sends WHERE card=? AND kind='task' AND status IN ('waiting','sending')", id)
          .length
      )
        return;
      this.notifyTask(c, 'done');
    });
  }
  snapshot() {
    return {
      revision: this.revision,
      batchUpdate: !this.setting('interface').hideBatchUpdate,
      rules: rules(this),concurrency:this.setting('automation').concurrency||1,
      cards: this.list(),
      shares: this.shares(),
      sharing: this.setting('sharing'),
      settings: this.setting('feishu'),
      inbox: this.setting('inbox'),
      github: this.setting('github'),
      outgoing: this.q(
        "SELECT card,status,error FROM sends WHERE stage='reply' AND id IN (SELECT MAX(id) FROM sends WHERE stage='reply' GROUP BY card)",
      ),
      replies: this.q(
        "SELECT card,status FROM sends WHERE kind IN ('personal','message') AND stage='done' AND id IN (SELECT MAX(id) FROM sends GROUP BY card,kind) AND status<>'superseded'",
      ),
      creating: this.q("SELECT card FROM sends WHERE kind='create' AND status IN ('waiting','sending')").map(
        (x) => x.card,
      ),
      pendingTasks: this.q(
        "SELECT card FROM sends WHERE kind='task' AND status IN ('waiting','sending')",
      ).map((r) => r.card),
      failures: this.q("SELECT id,card,kind,error FROM sends WHERE status IN ('error','check')"),
    };
  }
}
