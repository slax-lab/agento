import { agentProfile } from '@agento/core/agent-profiles';
import { artifactPath } from '@agento/core/artifacts';
import { branchText } from './branch-text.mjs';
import { visualizeMarkdown } from './visualize.mjs';
import { mediaBlocks, toolImage } from './media-history.mjs';
import { splitMedia, viewedImage } from '@agento/core/media';
import { answeredQuestions, visibleReplies } from '@agento/core/questions';
import { turnFiles, mutation } from './git.mjs';
import { createHash } from 'node:crypto';
import { retainReplies } from '@agento/core/kimi';
import { visibleItem } from '@agento/core/kimi-progress';
import { applyChatPatch } from '@agento/transport/sync';

// DSH Session format the journal is written in (dsh-session SESSION_FORMAT_VERSION).
const SESSION_FORMAT_VERSION = 4;
export const sessionId = (key) => 'agent-connect-' + createHash('sha256').update(key).digest('hex');
// Codex may reissue the item ID on completion. Keep the DSH identity
// (including upload receipts and rewind targets) stable across that change.
export const messageIdFor = (row, turn, item) => sessionId(JSON.stringify([
  row.id, turn.turn_id, item.provider === 'codex' && item.type === 'user_message' && item.clientId
    ? ['client', item.clientId] : item.item_id,
]));
const text = (value) => (typeof value === 'string' ? value : JSON.stringify(value ?? ''));
const millis = (value) => {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0)
    return Math.round(value < 1e12 ? value * 1000 : value);
  const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
};
const block = (value) => ({ type: 'text', text: value });
// Agent Connect prepends routing rules and handoff briefs to prompts; the person
// sees and matches only what they typed. Stacked blocks end at the last closing tag.
function stripRouting(value) {
  let clean = String(value || '');
  for (const tag of ['agent_connect_dispatch_context', 'agent_connect_handoff', 'system-reminder']) {
    const open = clean.indexOf('<' + tag + '>');
    if (open < 0) continue;
    const close = clean.lastIndexOf('</' + tag + '>');
    clean = close > open ? clean.slice(0, open) + clean.slice(close + tag.length + 3) : clean.slice(0, open);
  }
  return clean.trim();
}
export function visibleUserText(value) {
  return visibleReplies(stripRouting(value));
}
const stream = (value, time, reasoning) =>
  value
    ? [
        {
          type: reasoning ? 'reasoning-chunks' : 'text-chunks',
          index: 0,
          time0: time,
          dt: [],
          texts: [value],
        },
      ]
    : [];
const turnStart = (turn) => millis(turn.started_at ?? turn.created_at);
const turnEnd = (turn) => {
  const end = millis(turn.ended_at ?? turn.completed_at);
  if (end !== undefined) return end;
  const start = turnStart(turn);
  return start !== undefined && typeof turn.duration_ms === 'number' ? start + turn.duration_ms : undefined;
};
const itemTime = (item, done) =>
  millis(done ? (item.ended_at ?? item.completed_at) : (item.started_at ?? item.created_at));
const cancelled = new Set(['interrupted', 'cancelled', 'canceled', 'aborted', 'stopped']);
// A model step that ended in an error is shown as the turn's failure even when
// the person then stopped the turn; that error is what they stopped it for.
const endReason = (turn, failure) => {
  const outcome = String(turn.outcome ?? turn.status ?? '');
  const stepFailed = (turn.steps || []).some((step) => step?.finish_reason === 'error');
  if (turn.status === 'failed' || outcome === 'failed' || stepFailed)
    return {
      kind: 'error',
      error: {
        code: failure?.code || 'UNKNOWN',
        message: turn.error?.message || failure?.message || (stepFailed ? '模型请求失败' : 'Agent 运行失败'),
      },
    };
  if (cancelled.has(outcome) || cancelled.has(String(turn.status)))
    return { kind: 'aborted', reason: { kind: 'legacy' } };
  return { kind: 'completed' };
};
const retryFailure = (retry) => ({
  message: String(retry?.error?.message || '模型请求失败'),
  code: String(retry?.error?.code || retry?.error?.name || 'UNKNOWN'),
});

// Only the wire vocabulary changes here. DSH owns Markdown, tool rows, the
// composer and all rendering. Original protocol IDs remain the write targets.
// Every record carries a key that is stable for the life of the session so the
// journal can only grow: a key that was already sent is never sent again.
function turnEvents(source, row, receipts, number, model, diff, retries) {
  const items = source.items.flatMap(item => {
    if (item.acpDiffs?.length && item.outcome === 'completed' && !item.error && row.cwd) {
      const writes = item.acpDiffs.flatMap((change,i) => {
        if (change.oldText != null) return [];
        let path;
        try { path = artifactPath(row.cwd,change.path); } catch { return []; }
        return [{type:'tool_call',item_id:item.item_id+':add:'+i,name:'write',status:'ended',
          outcome:'completed',input:{file_path:path,content:change.newText}}];
      });
      return [item,...writes];
    }
    // Represent completed Codex additions as individual file writes for
    // DSH's turn deliverables. Keep the original patch for the Git review.
    if (item.type !== 'file_change' || item.outcome !== 'completed' ||
        !Array.isArray(item.changes) || !row.cwd) return [item];
    const calls = item.changes.map((change, i) => {
      if (change?.kind?.type !== 'add' || typeof change.diff !== 'string') return;
      let path;
      try { path = artifactPath(row.cwd,change.path); } catch { return; }
      const lines = change.diff.split('\n');
      const content = lines.every(line => !line || line.startsWith('+'))
        ? lines.map(line => line.slice(1)).join('\n') : change.diff;
      return {...item,item_id:item.item_id+':add:'+i,type:'tool_call',name:'write',input:{file_path:path,content}};
    });
    const additions = calls.filter(Boolean);
    if (!additions.length) return [item];
    const other = item.changes.filter((_,i) => !calls[i]);
    return other.length ? [{...item,changes:other,input_text:other.map(c=>c.path+'\n'+(c.diff||'')).join('\n')},...additions] : additions;
  }),
    start = turnStart(source),
    end = turnEnd(source),
    prefix = source.turn_id + ':';
  const records = [];
  const add = (key, type, data, time, surface = false) =>
    records.push({ key: prefix + key, type, time, data, ...(surface ? { surfaceOp: 'append' } : {}) });
  let step = { turn: number, step: 1 };
  let answered = false;
  const running = source.status === 'running';
  add('turn', 'turn/start', { turn: number }, start);
  add('step', 'step/start', step, start);
  let active;
  const kimi = agentProfile(row).protocol === 'kimi';
  for (const [index, raw] of items.entries()) {
    const item = kimi ? visibleItem(raw) : raw;
    if (!item) continue;
    const id = messageIdFor(row, source, item);
    if (item.type === 'user_message') {
      const receipt = receipts.get(id);
      // A native queue or reconnect can outlive this History's pending list.
      const rpcId = receipt?.id ?? (item.provider === 'codex' ? item.clientId : undefined);
      const media = splitMedia(item.text);
      const blocks = receipt?.blocks?.length ? receipt.blocks : item[mediaBlocks] || [];
      const files = blocks.filter(b => b.type === 'file').map(({ attachment: { name, attachmentId } }) =>
        ({ name, attachmentId, messageId: id }));
      const replies = answeredQuestions(stripRouting(media.text));
      const branch = branchText(media.text);
      const plain = branch ? '从其他 Agent 分叉 · ' + branch.length + ' 条消息' : replies.length
        ? replies.map((q,i) => replies.length > 1 ? (i+1) + '. ' + q.answer : q.answer).join('\n')
        : receipt?.text ?? visibleUserText(media.text);
      const names = media.names.length ? media.names : (item.attachments || []).map(a => a?.name || '附件');
      const fallback = [plain, ...names.map(n => '附件 · ' + n)].filter(Boolean).join('\n');
      add(
        'u:' + id,
        'user/message',
        {
          id,
          role: 'user',
          source: { kind: 'user', ...(branch && { agentConnectBranch:branch }), ...(rpcId && { rpcId }), ...(files.length && { agentConnectFiles: files }), ...(replies.length && {agentConnectQuestions:replies.map(q=>q.question)}) },
          content: blocks.length ? [...(plain ? [block(plain)] : []), ...blocks] : [block(fallback)],
        },
        itemTime(item) ?? start,
        true,
      );
    } else if (item.type === 'assistant_message' || item.type === 'reasoning') {
      const reasoning = item.type === 'reasoning',
        original = [item.text?.replace(/^::browser-complete\{title="([^"]+)"\}$/gm, '$1'), ...(item.questions || []).filter(q=>!item.text?.includes(q.title)).map(q =>
          [q.title, ...(q.options || []).map((v,i) => (i+1) + '. ' + v)].join('\n'))].filter(Boolean).join('\n\n');
      const value = reasoning ? original : visualizeMarkdown(original, row.cwd, running && index === items.length - 1);
      if (!value) continue;
      // DSH settles one assistant message per (turn, step). Reusing a step
      // makes the client replace a prior answer or reject the next stream.
      if (answered) {
        const at = itemTime(item);
        add('step-end:' + step.step, 'step/end', step, at);
        step = { turn: number, step: step.step + 1 };
        add('step:' + step.step, 'step/start', step, at);
      }
      answered = true;
      if (running && index === items.length - 1) {
        active = { id, text: value, reasoning, ...step };
        continue;
      }
      add(
        'a:' + id,
        'assistant/message',
        {
          ...step,
          ...(index === items.length - 1 && (cancelled.has(source.outcome) || cancelled.has(source.status))
            ? { interrupted: true } : {}),
          message: {
            id,
            role: 'assistant',
            source: { kind: 'model', provider: row.provider, model: model || row.provider },
            content: [{ type: reasoning ? 'reasoning' : 'text', text: value }],
          },
          stream: stream(value, 0, reasoning),
        },
        itemTime(item, true),
        true,
      );
    } else {
      const name = item.name || item.title || (item.type === 'system' ? '系统 · ' + item.kind : item.type);
      const input = item.input_text ?? item.input ?? item.text ?? item.body ?? item.instruction ?? '';
      const image = viewedImage(item);
      let markdown;
      if (item.type==='plan' && item.status!=='running') markdown=item.text;
      if (name==='ExitPlanMode' && item.status!=='running') {
        try { markdown=(typeof input==='string' ? JSON.parse(input) : input)?.plan; } catch { /* Incomplete KAP call. */ }
      }
      const change = mutation(item);
      const call = change && item.status!=='running'
        ? {name:change.name,arguments:JSON.stringify(change.args)}
        : typeof markdown==='string' && markdown.trim()
        ? {name:'exit_plan_mode',arguments:JSON.stringify({plan:/^#\s+\S/.test(markdown.trim())?markdown:'# 执行计划\n\n'+markdown})}
        : image
        ? { name: 'read_image', arguments: JSON.stringify({ file_path: image.path }) }
        : { name, arguments: text(input) };
      add((image ? 'image:' : 'c:') + id, 'tool/call', { ...step, callId: id, ...call }, itemTime(item));
      if (item.status !== 'running' || !running) {
        const failed = item.status === 'failed' || item.status === 'error' || item.outcome === 'failed' || !!item.error || ['declined','cancelled','interrupted'].includes(item.outcome);
        add(
          'r:' + id,
          'tool/result',
          {
            ...step,
            ...(image && { [toolImage]: {
              ...image,
              native: (row.sourceProvider || row.provider) === 'codex' && (
                (item.name === '查看图片' && item.input_text === image.path) ||
                (item.name === '生成图片' && item.output === image.path)
              ),
            } }),
            message: {
              id: id + '-result',
              role: 'tool',
              source: { kind: 'tool', callId: id },
              toolCallId: id,
              content: [block(image && Array.isArray(item.output)
                ? item.output.map(part => part?.text).filter(Boolean).join('\n')
                : text(item.output ?? item.answer ?? item.summary ?? item.error ?? item.text ?? ''))],
              ...(failed && { isError: true }),
            },
          },
          itemTime(item, true),
          true,
        );
      }
    }
  }
  // Kimi reports a model retry only while it waits; the History keeps every
  // attempt it saw so DSH's retry card survives the next turn update.
  let failure;
  if (retries?.size) {
    const retryId = sessionId(JSON.stringify([row.id, source.turn_id, 'retry']));
    const retryRecords = [];
    for (const [attempt, retry] of [...retries].sort((a, b) => a[0] - b[0])) {
      failure = retryFailure(retry);
      retryRecords.push({
        key: prefix + 'retry:' + attempt,
        type: 'llm/retry',
        time: retry.seen,
        data: {
          retryId,
          ...step,
          provider: row.provider,
          mode: 'normal',
          policyKey: 'agent-connect',
          retry: attempt,
          maxRetries: Math.max(attempt, (Number(retry.max_attempts) || attempt + 1) - 1),
          delayMs: Math.max(0, Math.round(Number(retry.delay_ms) || 0)),
          failure,
        },
      });
      if (retry.started)
        retryRecords.push({
          key: prefix + 'retry-started:' + attempt,
          type: 'llm/retry-started',
          time: retry.started,
          data: { retryId, ...step, retry: attempt },
        });
    }
    let at = records.length;
    while (at > 0 && records[at - 1].type !== 'user/message' && records[at - 1].type !== 'step/start') at--;
    records.splice(at, 0, ...retryRecords);
  }
  if (!running) {
    const files = turnFiles(source, diff);
    const delivered = new Map();
    for (const item of items) {
      if(item.type!=='tool_call' || !['present','PresentFiles'].includes(item.name) || item.error ||
         !['completed','success','succeeded'].includes(item.outcome||item.status))continue;
      const paths = item.output?.files ?? item.input?.files;
      if(!Array.isArray(paths))continue;
      for(const file of paths) {
        const path=typeof file==='string'?file:file?.path;
        if(typeof path==='string' && row.cwd && path.startsWith(row.cwd+'/') && !path.split('/').includes('..'))
          delivered.set(path,{path,...(typeof file.description==='string' && {description:file.description.slice(0,320)})});
      }
      if(delivered.size) {
        add('present:'+item.item_id,'deliverables/presented',{turn:number,callId:sessionId(JSON.stringify([row.id,source.turn_id,item.item_id])),files:[...delivered.values()]},end);
        delivered.clear();
      }
    }
    if (files.length) add('changes', 'workspace/changes', { turn: number }, end, false);
    add('step-end:' + step.step, 'step/end', step, end);
    add('turn-end', 'turn/end', { turn: number, reason: endReason(source, failure) }, end);
  }
  return { records, active, start, end };
}

export class History {
  conversation = { turns: [], interactions: [], hasMore: false };
  records = [];
  keys = [];
  known = new Map();
  sent = new Map();
  ordinals = new Map();
  closed = new Set();
  numbers = new Map();
  base = 0;
  generation = 0;
  revision = 0;
  active = null;
  receipts = new Map();
  retries = new Map();
  pending = [];
  cache = new WeakMap();
  older = new Map();
  contextSamples = new Map();
  status = '';
  initialized = false;
  constructor(row) {
    this.row = row;
    this.time = millis(row.updatedAt) ?? Date.now();
  }
  update(data) {
    this.status = data.status;
    if (data.patch) {
      const previous = this.conversation;
      this.conversation = applyChatPatch(previous, data.patch);
      // Record observed window sizes only. A turn's billed tokens can include
      // many calls and cannot be used as its context size.
      const window = this.conversation.context;
      const last = this.conversation.turns.at(-1);
      if (last && window && (data.patch.reset || window.used !== previous.context?.used ||
          window.total !== previous.context?.total)) {
        this.contextSamples.set(last.turn_id, { used: window.used, total: window.total, estimated: window.estimated });
        if (this.contextSamples.size > 120) this.contextSamples.delete(this.contextSamples.keys().next().value);
      }
      // A runtime restart can replace the feed with a snapshot lacking the last
      // partial answer. Respect removals and rollbacks outside that same turn.
      if (data.patch.reset && previous.turns.length)
        this.conversation = { ...this.conversation, turns: retainReplies(this.conversation.turns, previous.turns) };
    }
    this.initialized ||= data.received || this.conversation.turns.length > 0;
    const patch = data.patch, tail = this.conversation.turns.at(-1);
    if (!patch) return [];
    const part = patch.turns?.[0], last=tail?.items.at(-1);
    if (this.active && tail?.status==='running' && !patch.reset && !patch.order && !patch.diffs && !patch.meta &&
        patch.turns?.length===1 && part.id===tail.turn_id && !part.itemOrder && !part.turn && !part.head && !part.items && part.append?.length===1 &&
        part.append[0][0]===last?.item_id && part.append[0][1]==='text' && !last.questions && !part.append[0][2].includes('\uE200') &&
        last.text === this.active.text + part.append[0][2] &&
        sessionId(JSON.stringify([this.row.id,tail.turn_id,last.item_id])) === this.active.id) {
      const time=Date.now(), delta=part.append[0][2];
      this.active.text=last.text;
      this.active.chunks.push(...stream(delta,time,this.active.reasoning));
      return [{type:'assistant-stream',frame:{ type:'chunk', attemptId:this.active.id,index:this.active.nextIndex++, time,
        chunk:{type:this.active.reasoning?'reasoning-delta':'text-delta',index:0,text:delta}, revision:++this.revision }}];
    }
    // A delta on the active tail cannot reorder or invalidate previous turns.
    // Project only that turn, retaining the original journal and event IDs.
    if (tail && this.active && !patch.reset && !patch.order && !patch.diffs &&
        patch.turns?.length === 1 && patch.turns[0].id === tail.turn_id &&
        patch.turns[0].append && !patch.turns[0].itemOrder && !patch.turns[0].turn && !patch.turns[0].head && !patch.turns[0].items &&
        this.ordinals.has(tail.turn_id) && !this.closed.has(tail.turn_id)) return this.project(tail);
    return this.project();
  }
  turns() {
    const all = new Map(this.older);
    for (const t of this.conversation.turns) all.set(t.turn_id, t);
    return [...all.values()].sort((a, b) => a.ordinal - b.ordinal);
  }
  number(turn) {
    let n = this.numbers.get(turn.turn_id);
    if (n === undefined) {
      this.turnOffset ??= this.conversation.hasMore ? 1000000 : 1;
      n = Math.max(1, this.turnOffset + turn.ordinal - (this.origin ?? turn.ordinal));
      this.numbers.set(turn.turn_id, n);
    }
    return n;
  }
  turnFor(number) {
    for (const turn of this.turns()) if (this.numbers.get(turn.turn_id) === number) return turn;
  }
  rewindOpener(turn) {
    if (!turn.turn_id || turn.kind === 'system' || turn.status === 'running' || !this.closed.has(turn.turn_id)) return;
    const item = turn.items.find(i => i.type === 'user_message');
    if (!item?.item_id || item.placement === 'steer' ||
        (item.origin && !['user', 'skill', 'plugin_command'].includes(item.origin.kind))) return;
    return item;
  }
  rewindPoint(messageId) {
    const turns = this.turns();
    const index = turns.findIndex(t => {
      if (!this.known.has(t.turn_id + ':u:' + messageId)) return false;
      const opener = this.rewindOpener(t);
      return opener && messageIdFor(this.row, t, opener) === messageId;
    });
    if (index < 0) throw Error('请选择一轮已结束对话的第一条用户消息');
    const item = this.rewindOpener(turns[index]);
    const media = splitMedia(item.text || '');
    const tail = turns.at(-1).turn_id;
    return {
      turn: turns[index].turn_id, tail,
      preview: {
        revision: sessionId(JSON.stringify([messageId, tail, this.generation])),
        text: this.receipts.get(messageId)?.text ?? visibleUserText(media.text),
        attachments: !!(media.names.length || item.attachments?.length || item.images?.length ||
          this.receipts.get(messageId)?.blocks?.length || item[mediaBlocks]?.length),
        count: turns.slice(index).filter(t=>this.rewindOpener(t)).length,
        ...((this.row.sourceProvider || this.row.provider) === 'claude' && {logical:true}),
      },
    };
  }
  matchReceipts(turn) {
    for (const item of turn.items) {
      if (item.type !== 'user_message') continue;
      const id = messageIdFor(this.row, turn, item);
      if (this.receipts.has(id)) continue;
      const typed = visibleUserText(splitMedia(item.text).text);
      const receipt = this.pending.find((p) => {
        if (p.known.has(id)) return false;
        if (item.provider === 'codex' && item.clientId) return p.id === item.clientId;
        return typed === p.text.trim() ||
          (p.blocks?.length && typed.startsWith((p.text + '\n\n<attachment').trim()));
      });
      if (receipt) {
        this.receipts.set(id, receipt);
        this.pending.splice(this.pending.indexOf(receipt), 1);
      }
    }
  }
  noteRetry(turn) {
    const live = turn.retry,
      attempt = Number(live?.attempt);
    let seen = this.retries.get(turn.turn_id);
    if (live && Number.isInteger(attempt) && attempt > 0) {
      if (!seen) this.retries.set(turn.turn_id, (seen = new Map()));
      const now = Date.now();
      // DSH opens a retry card at retry 1; attempts missed before we watched share the first seen error.
      for (let n = 1; n <= attempt; n++)
        if (!seen.has(n)) seen.set(n, { ...live, seen: now, ...(n < attempt && { started: now }) });
    }
    if (!seen) return;
    const now = Date.now();
    for (const [n, retry] of seen)
      if (!retry.started && turn.status === 'running' && !(live && attempt === n)) retry.started = now;
  }
  events(turn, superseded = false) {
    let value = this.cache.get(turn);
    const diff = this.conversation.diffs?.[turn.turn_id];
    if (!value || value.diff !== diff || value.superseded !== superseded) {
      this.matchReceipts(turn);
      this.noteRetry(turn);
      value = turnEvents(
        superseded ? { ...turn, status: 'ended', outcome: 'interrupted' } : turn,
        this.row,
        this.receipts,
        this.number(turn),
        this.conversation.model,
        diff,
        this.retries.get(turn.turn_id),
      );
      value.superseded = superseded;
      value.diff = diff;
      value.fresh = true;
      this.cache.set(turn, value);
    } else value.fresh = false;
    return value;
  }
  // Fill in times the Agent did not report. A record first seen live gets the
  // moment it arrived; a record from a loaded page falls back to its turn's
  // bounds, then to the next turn's start, so a turn never claims a duration
  // the Agent never had.
  resolve(record, value, next, live) {
    let time = record.time;
    if (time === undefined) {
      if (live) time = Date.now();
      else if (record.type === 'step/end' || record.type === 'turn/end' || record.type === 'workspace/changes')
        time = value.end ?? next ?? Math.max(value.start ?? this.time, this.time);
      else time = value.start ?? next ?? this.time;
    }
    if (value.start !== undefined) time = Math.max(time, value.start);
    const event = { type: record.type, time, data: record.data, ...(record.surfaceOp && { surfaceOp: record.surfaceOp }) };
    if (record.type === 'assistant/message')
      event.data = {
        ...record.data,
        stream: record.data.stream.map((s) => ({ ...s, time0: time })),
      };
    return event;
  }
  remember(key, seq, turnId) {
    this.known.set(key, seq);
    let keys = this.sent.get(turnId);
    if (!keys) this.sent.set(turnId, (keys = new Set()));
    keys.add(key);
  }
  append(key, event, turnId) {
    const seq = this.base + this.records.length;
    this.records.push(event);
    this.keys.push({ key, turnId });
    this.remember(key, seq, turnId);
    if (event.type === 'turn/end') this.closed.add(turnId);
    return seq;
  }
  reset() {
    this.emptyCursor = undefined;
    const next = this.records.length ? this.base + this.records.length : this.base;
    this.records = [];
    this.keys = [];
    this.known = new Map();
    this.sent = new Map();
    this.closed = new Set();
    this.base = next;
    this.generation++;
  }
  // Only a turn whose events were recomputed can have changed under a sent key.
  diverged(groups) {
    if (!this.records.length) return false;
    const present = new Set();
    for (const { turn, value } of groups) {
      present.add(turn.turn_id);
      const sent = this.sent.get(turn.turn_id);
      if (!sent || !value.fresh) continue;
      if (this.closed.has(turn.turn_id) && turn.status === 'running' && !value.superseded) return true;
      // The DSH journal is append-only. Equal sets can still put a
      // recovered prompt after its reply. Reopen on a non-prefix change.
      const wanted = new Set(value.records.map((r) => r.key));
      // A late final reply may arrive after turn/end, including during a reconnect.
      if (this.closed.has(turn.turn_id) && wanted.size !== sent.size) return true;
      const order = wanted.values();
      for (const key of sent) if (order.next().value !== key) return true;
    }
    const minPresent = groups[0]?.turn.ordinal ?? Infinity;
    for (const turnId of this.sent.keys())
      if (!present.has(turnId) && (this.ordinals.get(turnId) ?? -Infinity) >= minPresent) return true;
    return false;
  }
  project(tail) {
    // Codex numbers its newest page from zero on every fresh connection.
    // Mixing those ordinals with the previous page can assign two responses
    // the same DSH turn. Older page cursors also belong to the old window.
    if (!tail && this.ordinals.size && this.conversation.turns.length &&
        (this.conversation.turns.some(t => this.ordinals.has(t.turn_id) && this.ordinals.get(t.turn_id) !== t.ordinal) ||
         (this.conversation.hasMore && !this.conversation.turns.some(t => this.ordinals.has(t.turn_id))))) {
      this.reset();
      this.active = null;
      this.older.clear();
      this.olderHasMore = undefined;
      this.numbers.clear();
      this.ordinals.clear();
      this.origin = this.turnOffset = undefined;
      this.cache = new WeakMap();
      if (this.conversation.hasMore) this.base = Math.max(this.base, 2 ** 40);
    }
    const turns = tail ? [tail] : this.turns();
    if (turns.length) this.origin ??= turns[0].ordinal;
    // A new prompt sometimes beats the stop notification. Only the newest
    // turn can own the active stream. Commit its predecessor before switching.
    const groups = turns.map((turn, index) => ({
      turn,
      value: this.events(turn, index < turns.length - 1 && turn.status === 'running'),
    }));
    const frames = [];
    if (!tail && this.diverged(groups)) {
      this.reset();
      this.active = null;
    }
    const fresh = !this.records.length;
    if (fresh && !this.generation) this.base = this.conversation.hasMore ? 2 ** 40 : 0;
    // A newly created session can already have followers with an empty
    // snapshot. They need turn/start and user/message before any stream
    // chunks. If pagination shifted the cursor, reopen on the new baseline.
    if (fresh && this.emptyCursor !== undefined && this.emptyCursor !== this.cursor) this.reset();
    const emitRecords = !fresh || this.emptyCursor !== undefined;
    let firstEmitted = Infinity;
    if (tail) firstEmitted = tail.ordinal;
    else if (!fresh)
      for (const turnId of this.sent.keys()) firstEmitted = Math.min(firstEmitted, this.ordinals.get(turnId) ?? Infinity);
    // Older pages go in front of the journal; their seqs count down from base.
    const older = fresh ? [] : groups.filter((g) => g.turn.ordinal < firstEmitted);
    const prepend = [];
    for (const [i, g] of older.entries()) {
      const next = (older[i + 1] ?? groups.find((x) => x.turn.ordinal >= firstEmitted))?.value.start;
      for (const record of g.value.records)
        if (!this.known.has(record.key)) prepend.push({ record, turnId: g.turn.turn_id, event: this.resolve(record, g.value, next, false) });
      this.ordinals.set(g.turn.turn_id, g.turn.ordinal);
    }
    if (prepend.length) {
      this.base -= prepend.length;
      this.records.unshift(...prepend.map((p) => p.event));
      this.keys.unshift(...prepend.map((p) => ({ key: p.record.key, turnId: p.turnId })));
      for (const [i, p] of prepend.entries()) {
        this.remember(p.record.key, this.base + i, p.turnId);
        if (p.event.type === 'turn/end') this.closed.add(p.turnId);
      }
    }
    const frame = (f) => frames.push({ type: 'assistant-stream', frame: { ...f, revision: ++this.revision } });
    let nextActive;
    const live = groups.filter((g) => fresh || g.turn.ordinal >= firstEmitted);
    for (const [i, g] of live.entries()) {
      const id = g.turn.turn_id;
      this.ordinals.set(id, g.turn.ordinal);
      const next = live[i + 1]?.value.start;
      if (!this.closed.has(id))
        for (const record of g.value.records) {
          if (this.known.has(record.key)) continue;
          const seq = this.append(record.key, this.resolve(record, g.value, next, !fresh), id);
          if (emitRecords) frames.push(this.record(seq - this.base));
          // The client stages the durable record until it receives this end
          // frame. Release it before step/end or any later event advances seq.
          if (record.key === this.active?.key) {
            frame({ type: 'end', attemptId: this.active.id, index: this.active.nextIndex,
              outcome: { kind: 'committed', eventType: 'assistant/message', seq } });
            this.active = null;
          }
          if (this.closed.has(id)) break;
        }
      if (g.value.active) nextActive = g.value.active;
    }
    if (
      this.active &&
      (!nextActive || this.active.id !== nextActive.id || !nextActive.text.startsWith(this.active.text))
    ) {
      frame({ type: 'end', attemptId: this.active.id, index: this.active.nextIndex, outcome: { kind: 'abandoned' } });
      this.active = null;
    }
    if (nextActive) {
      const now = Date.now();
      if (!this.active) {
        const turn = groups.find((g) => g.value.active === nextActive)?.turn;
        this.active = {
          ...nextActive,
          key: turn.turn_id + ':a:' + nextActive.id,
          text: '',
          nextIndex: 0,
          chunks: [],
          startedAfterSeq: this.cursor,
        };
        frame({
          type: 'start',
          attemptId: nextActive.id,
          startedAfterSeq: this.cursor,
          turn: nextActive.turn,
          step: nextActive.step,
        });
      }
      const delta = nextActive.text.slice(this.active.text.length);
      if (delta) {
        const chunk = {
          type: nextActive.reasoning ? 'reasoning-delta' : 'text-delta',
          index: 0,
          text: delta,
        };
        this.active.chunks.push(...stream(delta, now, nextActive.reasoning));
        frame({ type: 'chunk', attemptId: nextActive.id, index: this.active.nextIndex++, time: now, chunk });
        this.active.text = nextActive.text;
      }
    }
    return frames;
  }
  get hasMore() {
    return this.olderHasMore ?? this.conversation.hasMore;
  }
  get cursor() {
    return this.records.length ? this.base + this.records.length - 1 : this.base - 1;
  }
  record(i) {
    return { type: 'event', event: { ...this.records[i], seq: this.base + i } };
  }
  page(request = {}) {
    const end = Math.min(
      this.records.length,
      (request.beforeSeq ?? this.cursor + 1) - this.base,
      (request.throughSeq ?? this.cursor) + 1 - this.base,
    );
    let start = Math.max(0, end),
      count = 0;
    // DSH may request hundreds of prompts at once. Bound each render batch
    // while retaining whole turns and the exact cursor for the previous page.
    const max = Math.max(1, Math.min(request.maxMessages ?? 24, 24));
    while (start > 0) {
      const event = this.records[--start];
      if (event.type === 'user/message') count++;
      if ((count >= max || end - start >= 160) && event.type === 'turn/start') break;
    }
    return {
      records: this.records.slice(start, Math.max(start, end)).map((_, i) => this.record(start + i)),
      hasMore: start > 0 || this.hasMore,
    };
  }
  opening(request, summary) {
    if (!this.records.length) this.emptyCursor = this.cursor;
    const a = this.active;
    const first = this.records[0]?.time;
    return {
      type: 'snapshot',
      header: {
        version: SESSION_FORMAT_VERSION,
        id: summary.sessionId,
        createdAt: Math.min(first ?? this.time, this.time),
        ...(summary.cwd && { cwd: summary.cwd }),
        isSeeded: false,
      },
      cursor: this.cursor,
      ...this.page(request),
      projections: { asOfSeq: this.cursor, values: { ...summary.projections.values } },
      ...(request.assistantStream && {
        assistantStream: {
          revision: this.revision,
          ...(a && {
            activeAttempt: {
              attemptId: a.id,
              startedAfterSeq: a.startedAfterSeq,
              turn: a.turn,
              step: a.step,
              nextIndex: a.nextIndex,
              stream: a.chunks,
            },
          }),
        },
      }),
    };
  }
  expect(id, prompt, blocks = []) {
    const known = new Set(this.records.filter((r) => r.type === 'user/message').map((r) => r.data.id));
    const item = { id, text: prompt, known, blocks };
    this.pending.push(item);
    return () => {
      this.pending = this.pending.filter((p) => p !== item);
    };
  }
}
