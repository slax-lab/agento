import test from 'node:test';
import { phoneAction } from '../src/phone-actions.mjs';
import { Uploads } from '../src/uploads.mjs';
import { approvalFor, approvalIdentity, decisionFor } from '../src/controls';
import { bindDesktop, describe, selectModel } from '../src/desktop.mjs';
import { ConversationPool } from '@agento/core/conversation-pool';
import type { ChatAgent } from '@agento/core/agent';
import assert from 'node:assert/strict';
import { History, sessionId } from '../src/history.mjs';
import { SessionSource, promptChange } from '../src/host.mjs';
import { runTool } from '../src/studio.mjs';
import { deviceProjects, followProjects } from '../src/workspaces.mjs';
import { groupMarks, rowOrigin, showRowMarks, sidebarMode, SidebarPreferences, views } from '../src/sidebar-view.mjs';
import { projectSidebar } from '../src/sidebar-projection.mjs';

const row = {
  id: 'kimi-1',
  remoteId: '1',
  provider: 'kimi',
  deviceId: 'mac',
  title: 'Example',
  cwd: '/work',
  updatedAt: '2026-12-10T00:00:00Z',
  preview: '',
};
const snapshot = {
  accounts: [],
  devices: [{ id: 'mac', name: 'Mac', access: 'ready', status: 'online' }],
  sessions: [row],
};
const item = (type: string, text: string) => ({ type, text, item_id: type });
const turn = (ordinal: number, prompt = 'hello', reply = 'reply', status = 'ended') => ({
  ordinal,
  turn_id: String(ordinal),
  status,
  items: [item('user_message', prompt), item('assistant_message', reply)],
});
const baseline = (turns: ReturnType<typeof turn>[], hasMore = false) => ({
  status: '已连接',
  received: true,
  patch: { reset: { turns, hasMore, agentId: 'main', interactions: [] } },
});

test('a follower of an empty forwarded chat sees the first prompt before its streamed answer', () => {
  const history = new History(row);
  history.update(baseline([]));
  const snapshot = history.opening({ assistantStream: true }, { sessionId: 's', projections: { values: {} } });
  assert.equal(snapshot.cursor, -1);
  const incoming = baseline([turn(0, 'hello', 'partial', 'running')]);
  const frames: any[] = history.update(incoming);
  const start = frames.findIndex(f => f.frame?.type === 'start');
  const events = frames.slice(0, start).map(f => f.event);
  assert.ok(start > 0);
  assert.equal(events.filter(e => e.type === 'user/message').length, 1);
  assert.deepEqual(events.map(e => e.seq), events.map((_, index) => snapshot.cursor + index + 1));
  assert.equal(frames[start].frame.startedAfterSeq, events.at(-1).seq);
  assert.equal(frames[start + 1].frame.chunk.text, 'partial');
  assert.deepEqual(history.update(incoming), []);
});

test('changing the page base after an empty snapshot makes the reader reopen', () => {
  const history = new History(row);
  history.update(baseline([]));
  history.opening({}, { sessionId: 's', projections: { values: {} } });
  const before = history.generation;
  history.update(baseline([turn(5)], true));
  assert.ok(history.generation > before);
  assert.equal(history.base, 2 ** 40);
});

test('rewind targets the opening message even on a prepended page and excludes steering and assistant messages', () => {
  const history = new History(row);
  history.update(baseline([turn(2), turn(3)], true));
  const first = turn(1, '<agent_connect_dispatch_context>internal</agent_connect_dispatch_context>hello');
  first.items.push({ ...item('user_message', 'follow up'), item_id: 'steer' });
  history.older.set('1', first);
  history.project();
  const id = (name: string) => sessionId(JSON.stringify([row.id, '1', name]));
  const point = history.rewindPoint(id('user_message'));
  assert.equal(point.turn, '1');
  assert.equal(point.tail, '3');
  assert.equal(point.preview.count, 3);
  assert.equal(point.preview.text, 'hello');
  for (const invalid of ['steer', 'assistant_message', 'invalid'])
    assert.throws(() => history.rewindPoint(id(invalid)), /第一条用户消息/);
});

test('DSH confirms the exact rewind point, blocks stale or busy writes and opens a clean journal', async t => {
  const calls: any[] = [];
  const resets: string[] = [];
  let event: any;
  const source = new SessionSource({ emit(name: string, row: any) {
    if (name === 'api-session/added' && row.projections?.values?.agentConnectRewound) resets.push(row.sessionId);
  } }, ((notify: any) => {
    event = notify;
    return {
      call: async (method: string, args: any) => {
        if (method === 'index') return snapshot;
        if (method === 'studio') calls.push(args);
      }, close() {},
    };
  }) as any);
  t.after(() => source.close());
  const id = sessionId(row.id), address = { sessionId: id };
  const controller = new AbortController();
  await source.start();
  const stream = source.follow({ address }, controller.signal);
  const opening = stream.next();
  await new Promise(r => setImmediate(r));
  const publish = (turns: ReturnType<typeof turn>[], rollback = true) =>
    event('dshChat', { key: row.id, ...baseline(turns), features: { rollback } });
  publish([turn(0), turn(1)], false);
  assert.equal((await opening).done, false);
  const input = { ...address, messageId: sessionId(JSON.stringify([row.id, '1', 'user_message'])) };
  const preview = () => runTool(source, { ...input, action: 'rewindPreview' });
  await assert.rejects(preview(), /不支持/);
  publish([turn(0), turn(1)]);
  const revision = (await preview()).revision;
  const request = { ...input, action: 'rollback', revision };
  await assert.rejects(runTool(source, request), /重新选择/);
  publish([turn(0), turn(1), turn(2, 'hello', 'partial', 'running')]);
  await assert.rejects(preview(), /停止/);
  publish([turn(0), turn(1), turn(2, 'hello', 'discard')]);
  await assert.rejects(runTool(source, { ...request, confirm: id }), /重新选择/);
  const last = await preview();
  assert.equal(last.count, 2);
  const phone = { key: row.id, turn: '1', item: 'user_message', tail: '2' };
  assert.deepEqual(await phoneAction(source, 'mobileRewind', phone), last);
  await assert.rejects(phoneAction(source, 'mobileRewind', { ...phone, tail: '1' }), /历史已变化/);
  await assert.rejects(phoneAction(source, 'mobileRewind', { ...phone, revision }), /重新选择/);
  source.queues.set(id, { items: [{}] });
  await assert.rejects(preview(), /排队/);
  source.queues.delete(id);
  assert.deepEqual(calls, []);
  const commit = { ...request, confirm: id, revision: last.revision };
  const accepted = runTool(source, commit);
  await assert.rejects(runTool(source, commit));
  await accepted;
  assert.deepEqual(calls, [{ action: 'rollback', key: row.id, turn: '1', tail: '2' }]);
  assert.equal((await stream.next()).done, true);
  const restored = source.follow({ address }, controller.signal);
  const next = restored.next();
  await new Promise(r => setImmediate(r));
  publish([turn(0, 'kept')]);
  const data = JSON.stringify((await next).value);
  assert.match(data, /kept/);
  assert.doesNotMatch(data, /discard/);
  assert.deepEqual(resets, [id]);
  await assert.rejects(preview(), /第一条用户消息/);
  controller.abort();
  await restored.return(undefined);
});

test('long imported chats page whole turns with no gaps even if DSH asks for 250 prompts', () => {
  const h = new History(row);
  h.update(baseline(Array.from({length:500},(_,i)=>turn(i,'prompt-'+i))));
  const events:any[]=[];
  let beforeSeq=h.cursor + 1;
  for (;;) {
    const page=h.page({beforeSeq,maxMessages:250});
    assert.equal(page.records[0].event.type,'turn/start');
    assert.ok(page.records.filter((r:any)=>r.event.type==='user/message').length<=24);
    events.unshift(...page.records.map((r:any)=>r.event));
    if(!page.hasMore) break;
    beforeSeq=page.records[0].event.seq;
    assert.ok(events.length<=h.records.length);
  }
  assert.equal(events.filter(e=>e.type==='user/message').length,500);
  assert.deepEqual(events.map(e=>e.seq),h.records.map((_:any,i:number)=>h.base+i));
});

test('DSH native journals keep older pages contiguous and finish a live reply once', () => {
  const h = new History(row);
  h.update(baseline([turn(1)], true));
  const first = h.base,
    cursor = h.cursor;
  h.older.set('0', turn(0));
  h.project();
  const previous = h.page({ beforeSeq: first, throughSeq: cursor });
  assert.equal(previous.records.at(-1)?.event.seq, first - 1);
  assert.equal(h.cursor, cursor);
  h.expect('request-1', 'next');
  const live = h.update(baseline([turn(1), turn(2, 'next', 'yes', 'running')], true));
  assert.ok(live.some((r: any) => r.frame?.chunk?.text === 'yes'));
  const user = live.find((r: any) => r.event?.type === 'user/message') as any;
  assert.equal(user.event.data.source.rpcId, 'request-1');
  const final = h.update(baseline([turn(1), turn(2, 'next', 'yes!')], true));
  assert.equal(final.filter((r: any) => r.event?.type === 'assistant/message').length, 1);
  const settled = final.findIndex((f: any) => f.event?.type === 'assistant/message');
  assert.equal((final[settled + 1] as any).frame.outcome.kind, 'committed');
  assert.equal((final[settled + 2] as any).event.type, 'step/end');
});

test('DSH shows and confirms only the typed prompt when Agent Connect prepended routing rules', () => {
  const h = new History(row);
  h.update(baseline([turn(1)]));
  h.expect('request-2', 'check');
  const wrapped = '<agent_connect_dispatch_context>rules\n(repeated)</agent_connect_dispatch_context>\ncheck';
  const live = h.update(baseline([turn(1), turn(2, wrapped, 'ok')]));
  const users = live.filter((r: any) => r.event?.type === 'user/message') as any[];
  assert.equal(users.length, 1);
  assert.equal(users[0].event.data.source.rpcId, 'request-2');
  assert.deepEqual(users[0].event.data.content, [{ type: 'text', text: 'check' }]);
});

test('DSH journals only grow: a tool result inside a running turn never moves sent seqs', () => {
  const h = new History(row);
  const tool = (status: string) => ({ item_id: 't', type: 'command_execution', name: 'shell', input_text: 'ls', output: status === 'running' ? undefined : 'a\nb', status });
  const running = (items: any[]) => ({ ordinal: 1, turn_id: '1', status: 'running', started_at: '2026-12-10T00:00:00Z', items });
  const user = item('user_message', 'hi');
  h.update(baseline([running([user, tool('running'), { item_id: 'x', type: 'assistant_message', text: 'wor' }])]));
  const sent = h.records.map((r: any, i: number) => [h.base + i, r.type]);
  const next = h.update(baseline([running([user, tool('ended'), { item_id: 'x', type: 'assistant_message', text: 'working' }])]));
  assert.deepEqual(h.records.slice(0, sent.length).map((r: any, i: number) => [h.base + i, r.type]), sent);
  const result = next.find((f: any) => f.event?.type === 'tool/result') as any;
  assert.equal(result.event.seq, sent.length);
  assert.equal(result.event.data.message.role, 'tool');
  assert.equal(result.event.data.message.toolCallId, result.event.data.message.source.callId);
  assert.deepEqual(result.event.data.message.content, [{ type: 'text', text: 'a\nb' }]);
  const done = { ...running([user, tool('ended'), { item_id: 'x', type: 'assistant_message', text: 'working' }]), status: 'ended', ended_at: '2026-12-10T00:00:42Z' };
  const last = h.update(baseline([done]));
  const seqs = last.filter((f: any) => f.event).map((f: any) => f.event.seq);
  assert.deepEqual(seqs, seqs.map((_: number, i: number) => seqs[0] + i));
  assert.equal(seqs[0], sent.length + 1);
  const start = h.records.find((r: any) => r.type === 'turn/start') as any,
    end = h.records.find((r: any) => r.type === 'turn/end') as any;
  assert.equal(end.time - start.time, 42000);
  assert.equal(h.opening({}, { sessionId: 's', cwd: '/w', projections: { values: {} } }).header.version, 4);
});

test('only completed Codex additions inside the project become DSH produced files', () => {
  const h = new History({ ...row, provider: 'codex', cwd: '/work' });
  const change = {text:'',type:'file_change',item_id:'change',status:'ended',outcome:'completed',
    changes:['a.md','b.md','../outside'].map(path=>({path,kind:{type:'add'},diff:'+file'}))};
  const t=turn(1);
  const failed={...change,item_id:'failed',outcome:'failed'};
  h.update(baseline([{...t,items:[...t.items,change,failed]}]));
  const writes=h.records.filter((r:any)=>r.type==='tool/call' && r.data.name==='write');
  assert.deepEqual(writes.map((r:any)=>JSON.parse(r.data.arguments).file_path),['/work/a.md','/work/b.md']);
  assert.equal(h.records.filter((r:any)=>r.type==='workspace/changes').length,1);
});

test('a sliding Codex page on reconnect never assigns two answers the same DSH turn', () => {
  const h = new History({ ...row, provider: 'codex' });
  const page = (start: number) => baseline(Array.from({ length: 6 }, (_, i) => ({
    ...turn(start + i, 'question-' + (start + i), 'answer-' + (start + i)), ordinal: i,
  })), true);
  h.update(page(1));
  h.older.set('0', { ...turn(0), ordinal: -1 });
  h.olderHasMore = false;
  h.project();
  for (const start of [2, 3, 20]) {
    const cursor = h.cursor;
    h.update(page(start));
    assert.ok(h.base > cursor);
    assert.equal(h.hasMore, true);
    const answers = h.records.filter((r: any) => r.type === 'assistant/message');
    assert.deepEqual(answers.map((r: any) => r.data.message.content[0].text),
      Array.from({ length: 6 }, (_, i) => 'answer-' + (start + i)));
    const numbers = answers.map((r: any) => r.data.turn);
    assert.equal(new Set(numbers).size, 6);
    assert.equal(h.turnFor(numbers[5])?.turn_id, String(start + 5));
    h.update(page(start));
    assert.equal(h.records.filter((r: any) => r.type === 'assistant/message').length, 6);
  }
});

test('a rolled-back Agent turn rebuilds the journal past the old cursor and ends the follow generation', () => {
  const h = new History(row);
  h.update(baseline([turn(1), turn(2)]));
  const cursor = h.cursor,
    generation = h.generation;
  h.update(baseline([turn(1)]));
  assert.equal(h.generation, generation + 1);
  assert.ok(h.base > cursor);
  assert.equal(h.records.filter((r: any) => r.type === 'turn/start').length, 1);
  const cancelled = { ...turn(2, 'again', 'partial'), outcome: 'interrupted' };
  h.update(baseline([turn(1), cancelled]));
  assert.deepEqual((h.records.at(-1) as any).data.reason, { kind: 'aborted', reason: { kind: 'legacy' } });
});

test('a Kimi model retry becomes DSH retry cards, and a stopped turn after a model error shows that error', () => {
  const h = new History(row);
  const user = item('user_message', 'draw');
  const base = { ordinal: 0, turn_id: 'r', started_at: '2026-12-11T07:41:11Z', items: [user] };
  const retry = { attempt: 1, next_attempt: 2, max_attempts: 3, delay_ms: 500, error: { name: 'APIStatusError', message: '502 Bad Gateway' } };
  h.update(baseline([{ ...base, status: 'running', retry } as any]));
  const card = h.records.find((r: any) => r.type === 'llm/retry') as any;
  assert.deepEqual([card.data.retry, card.data.maxRetries, card.data.failure.message], [1, 2, '502 Bad Gateway']);
  const started = h.update(baseline([{ ...base, status: 'running' } as any]));
  assert.ok(started.some((f: any) => f.event?.type === 'llm/retry-started'));
  const done = h.update(
    baseline([
      { ...base, status: 'ended', outcome: 'interrupted', end_reason: 'user_cancelled', ended_at: '2026-12-11T07:42:18Z', steps: [{ index: 1, finish_reason: 'error', outcome: 'interrupted' }] } as any,
    ]),
  );
  const end = done.find((f: any) => f.event?.type === 'turn/end') as any;
  assert.deepEqual(end.event.data.reason, { kind: 'error', error: { code: 'APIStatusError', message: '502 Bad Gateway' } });
  assert.equal(h.generation, 0);
});

test('DSH retains the same row across network loss and runtime rediscovery without replaying writes', async () => {
  const calls: string[] = [], removed: string[] = [];
  let exit!: () => void, event!: (name:string, value?:any) => void;
  const source = new SessionSource({emit:(name:string,id:string)=>{if(name==='api-session/removed')removed.push(id);}},
    ((notify:any,stop:any) => {
      exit=stop;event=notify;
      return { call:async (name:string)=>{calls.push(name);return name==='index'?snapshot:null;},close(){} };
    }) as any);
  await source.start();
  const id=sessionId(row.id);
  const lease=source.acquire(id);
  await lease.thread.watch;
  source.updateIndex({...snapshot,devices:[{...snapshot.devices[0],access:'unknown',offlineCache:true,status:'offline'}]});
  assert.equal(source.rows.get(id).summary.agentAvailable,false);
  await assert.rejects(source.write('prompt',{sessionId:id,requestId:'retry',content:[]}),/离线/);
  source.updateIndex(snapshot);
  assert.equal(source.rows.get(id).summary.agentAvailable,true);
  exit(); await source.start();
  event('snapshot',{devices:[],sessions:[],accounts:[],refreshing:false});
  assert.equal(source.rows.size,1);
  event('dshReady');await new Promise(r=>setTimeout(r,0));
  assert.equal(calls.filter(name=>name==='watch').length,3);
  assert.equal(calls.includes('send'),false);
  assert.deepEqual(removed,[]);
  source.updateIndex({...snapshot,devices:[]});
  assert.deepEqual(removed,[id]);
  lease.done();source.close();
});

test('ordinary DSH IDs cannot be used to send through the adapter, and a retried prompt is forwarded once', async () => {
  const calls: { method: string; params: any }[] = [];
  const source = new SessionSource(
    { emit() {} },
    () =>
      ({
        call: async (method: string, params: any) => {
          calls.push({ method, params });
          return method === 'index' ? snapshot : null;
        },
        close() {},
      }) as any,
  );
  await source.start();
  await assert.rejects(source.write('prompt', { sessionId: 'native' }));
  const r = {
    sessionId: sessionId(row.id),
    requestId: 'r',
    mode: 'queue',
    content: [{ type: 'text', text: 'hello' }],
  };
  await Promise.all([source.write('prompt', r), source.write('prompt', r)]);
  assert.equal(calls.filter((c) => c.method === 'send').length, 1);
  assert.equal(calls.at(-1)?.params.key, row.id);
  const groups = deviceProjects(source.rows, new Map(snapshot.devices.map((d) => [d.id, d])));
  assert.deepEqual([...groups.values()][0].view.sessionIds, [r.sessionId]);
  source.updateIndex({ ...snapshot, devices: [] });
  assert.equal(source.rows.size, 0);
  assert.equal(source.groups.size, 0);
  source.close();
});

test('untitled Agent sessions take their first visible prompt', async () => {
  const added: any[] = [];
  const untitled = { ...row, id: 'kimi-2', remoteId: '2', title: '新对话' };
  const index = { ...snapshot, accounts: [{ id: 'kimi', connected: true }], sessions: [untitled] };
  let emit: (kind: string, data: any) => void = () => {};
  const source = new SessionSource(
    { emit: (type: string, value: any) => type === 'api-session/added' && added.push(value) },
    ((event: any) => {
      emit = event;
      return { call: async (method: string) => (method === 'index' ? index : null), close() {} };
    }) as any,
  );
  await source.start();
  assert.deepEqual([...source.rows.values()].map((v: any) => v.row.id), ['kimi-2']);
  assert.deepEqual(source.index.accounts.map((a: any) => a.id), ['kimi']);
  const id = sessionId(untitled.id);
  source.acquire(id);
  emit('dshChat', {
    key: untitled.id,
    received: true,
    patch: { reset: { turns: [turn(1, '<system-reminder>x</system-reminder>  修复 登录\n\n<agent_connect_media>{"names":["a.png"]}</agent_connect_media>\n\n<attachment a>')], interactions: [] } },
  });
  await source.threads.get(id)?.mediaQueue;
  assert.equal(added.at(-1).projections.values.title, '修复 登录');
  source.updateIndex(index);
  assert.equal((source.rows.get(id) as any).summary.projections.values.title, '修复 登录');
  source.close();
});

test('native views share the pooled protocol subscription until the last reader leaves', () => {
  let connections = 0;
  let status: (s: string) => void = () => {};
  const client = {
    watch(_device, _session, _frame, update) {
      connections++;
      status = update;
      return () => {};
    },
  } as ChatAgent;
  const pool = new ConversationPool(() => {}, 1);
  const original = pool.open('a', client, 'device', 'a', '/work');
  let updates = 0;
  const off = pool.observe('a', () => {
    updates++;
  });
  const second = pool.observe('a', () => {
    updates++;
  });
  assert.equal(pool.open('a', client, 'device', 'a', '/work'), original);
  assert.equal(connections, 1);
  status('已连接');
  assert.equal(updates, 2);
  off();
  pool.open('b', client, 'device', 'b', '/work');
  assert.equal(pool.get('a'), original);
  second();
  pool.open('c', client, 'device', 'c', '/work');
  assert.equal(pool.get('a'), undefined);
  pool.closeAll();
});

test('desktop uploads bind verified UTF-8 bytes to the session and support a retry after failed admission', async () => {
  let content = Buffer.alloc(0);
  const uploads = new Uploads({
    async saveFile(input: any) {
      content = input.data;
      return { attachmentId: 'hash', name: input.name, bytes: content.length };
    },
    async *readFileStream() {
      yield content;
    },
  });
  const f = { online: true, files: true, images: false };
  const file = (data: Uint8Array | string) =>
    new Request('http://localhost/api/agent-connect/upload?name=notes.md', {
      method: 'POST',
      body: new Blob([Buffer.from(data as any)]),
    });
  const { receiptId } = await uploads.stage('chat-a', f, file('你好'));
  const parts = [{ type: 'file', receiptId }];
  assert.throws(() => uploads.reserve('chat-b', parts, 'b'));
  const hold = uploads.reserve('chat-a', parts, 'a');
  assert.throws(() => uploads.reserve('chat-a', parts, 'parallel'));
  hold.release();
  const retry = uploads.reserve('chat-a', parts, 'retry');
  const value = await uploads.parts('chat-a', parts, 'retry');
  const [staged] = value.attachments;
  assert.ok('text' in staged);
  assert.equal(staged.text, '你好');
  assert.equal(value.blocks[0].attachment.name, 'notes.md');
  retry.commit();
  assert.throws(() => uploads.reserve('chat-a', parts, 'late'));
  const voice = new Request('http://localhost/api/agent-connect/upload?name=x.wav',{method:'POST',body:new Uint8Array([0xff])});
  const audio = await uploads.stage('a',{...f,audio:true},voice);
  const resolved=await uploads.parts('a',[{type:'file',receiptId:audio.receiptId}],'voice');
  assert.equal(resolved.attachments[0].mime,'audio/wav');
  await assert.rejects(uploads.stage('a', f, file(Uint8Array.of(0xff))), /UTF-8/);
  await assert.rejects(uploads.stage('a', f, file('abc\0')), /UTF-8/);
  await assert.rejects(uploads.stage('a', f, file(new Uint8Array(8 * 1024 * 1024 + 1))), /8 MB/);
  await assert.rejects(uploads.stage('a', { ...f, files: false }, file('hello')), /不支持/);
});

test('a remote home or project path that names a file on this computer is still offered as an attachment', async () => {
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises');
  const dir = await mkdtemp('/tmp/agento-mention-');
  try {
    await writeFile(dir + '/local.json', '{"a":1}');
    const uploads = new Uploads({
      async saveFile(input: any) {
        return { attachmentId: 'h', name: input.name, bytes: input.data.length };
      },
    });
    const device = { name: 'Mac', remoteId: 'remote', provider: 'relay' };
    const asked: string[][] = [];
    const resolved = { attachments: [] as any[], blocks: [] as any[] };
    const text = await uploads.includeLocal(
      '导入 @' + dir + '/local.json 并看 @' + dir + '/remote-only.ts',
      device,
      dir,
      resolved,
      async (_: unknown, paths: string[]) => {
        asked.push(paths);
        return true;
      },
    );
    assert.deepEqual(asked, [[dir + '/local.json']]);
    assert.equal(resolved.attachments[0].name, 'local.json');
    assert.equal(resolved.attachments[0].text, '{"a":1}');
    assert.match(text, /remote-only\.ts/);
    assert.doesNotMatch(text, /local\.json/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a decision can only use scopes and permissions issued by the pending remote Agent', () => {
  const item = {
    kind: 'approval',
    status: 'pending',
    interaction_id: 'req1',
    request: { session_scope: true },
  };
  const a = approvalFor('codex-local', item);
  assert.deepEqual(decisionFor(a, 'approved', 'session'), { decision: 'approved', scope: 'session' });
  assert.deepEqual(decisionFor(a, 'rejected', undefined, ' later '), {
    decision: 'rejected',
    feedback: 'later',
  });
  assert.throws(() => decisionFor(a, 'approved', 'remember'));
  assert.throws(() => decisionFor(approvalFor('claude', item), 'approved', 'session'));
  assert.throws(() =>
    decisionFor(approvalFor('codex', { ...item, request: { can_approve: false } }), 'approved'),
  );
  assert.throws(() => decisionFor(approvalFor('codex', { ...item, status: 'resolved' }), 'approved'));
});

test('DSH model and reasoning selection are restricted to the current Agent and reach its next send', async () => {
  const calls: { method: string; params: any }[] = [];
  const f = {
    provider: 'kimi',
    online: true,
    models: [
      { id: 'fast', name: 'Fast' },
      { id: 'plan', name: 'Plan', efforts: ['high'] },
    ],
    approvals: [],
  };
  const source = new SessionSource(
    { emit() {} },
    () =>
      ({
        call: async (method: string, params: any) => {
          calls.push({ method, params });
          return method === 'index' ? snapshot : method === 'features' ? f : null;
        },
        close() {},
      }) as any,
  );
  await source.start();
  const id = sessionId(row.id),
    request = { sessionId: id, provider: 'agent-connect/kimi', model: 'plan', reasoningEffort: 'high' };
  await selectModel(source, request);
  await assert.rejects(selectModel(source, { ...request, provider: 'local' }));
  await assert.rejects(selectModel(source, { ...request, model: 'unknown' }));
  await assert.rejects(selectModel(source, { ...request, reasoningEffort: 'unknown' }));
  assert.equal(describe(source, id, f).selected.model, 'plan');
  await source.write('prompt', { sessionId: id, requestId: 'r', content: [{ type: 'text', text: 'test' }] });
  assert.deepEqual(calls.at(-1)?.params.options, { model: 'plan', effort: 'high', attachments: [] });
  source.close();
});

test('desktop approval routes bind the decision to the displayed request across native JSON reordering', async () => {
  const routes = new Map<string, (request: Request) => Promise<Response>>();
  const ctx = {
    effect: (setup: () => unknown) => setup(),
    connection: { fetch: { register: (r: any) => routes.set(r.path, r.fetch) } },
  };
  let request: any = { action: 'run', fields: { a: 1, b: 2 } };
  const answers: any[] = [];
  const source = {
    start: async () => {},
    rows: new Map([
      ['s1', { row: { id: 'remote-one' } }],
      ['s2', { row: { id: 'remote-two' } }],
    ]),
    selections: new Map(),
    acquire: () => ({ thread: { watch: Promise.resolve() }, done() {} }),
    changed() {},
    async call(method: string, p: any) {
      if (method === 'answer') {
        answers.push(p);
        return;
      }
      return {
        provider: 'codex',
        models: [],
        online: true,
        approvals: request ? [{ id: '42', request }] : [],
      };
    },
  };
  bindDesktop(ctx, source);
  const run = async (action: string, id: string, body = {}) =>
    (
      await routes.get('/api/agent-connect/' + action)!(
        new Request('http://localhost/request?sessionId=' + id, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      )
    ).json();
  const shown = await run('features', 's1');
  const decision = { key: shown.value.approvals[0].key, decision: 'approved' };
  assert.equal((await run('answer', 's2', decision)).ok, false);
  request = { fields: { b: 2, a: 1 }, action: 'run' };
  assert.equal((await run('answer', 's1', decision)).ok, true);
  assert.equal(answers[0].key, 'remote-one');
  assert.equal(answers[0].expected, approvalIdentity(request));
  request.fields.a = 99;
  assert.equal((await run('answer', 's1', decision)).ok, false);
  request = null;
  assert.equal((await run('answer', 's1', decision)).ok, false);
  assert.equal(answers.length, 1);
});

test('old custom groups fall back to the native Agent view, with only built-in modes persisted', async () => {
  const saved: any[] = [];
  const unit = {
    loadAll: async () => ({ global: { mode: 'groups', groups: [{ id: 'private', members: ['a'] }] } }),
    setGlobal: async (v: unknown) => saved.push(v),
    close() {},
  };
  const prefs = new SidebarPreferences({ backend: { get: () => ({ kv: { open: async () => unit } }) } });
  await prefs.ready;
  assert.deepEqual(prefs.state, { mode: 'agents' });
  assert.deepEqual(views.map(v => v.mode), ['agents', 'projects', 'devices']);
  assert.throws(() => prefs.select('groups'));
  await prefs.select('projects');
  assert.deepEqual(saved, [{ mode: 'projects' }]);
  await prefs.close();
});

test('native sidebar decorations use only imported session summaries and actual Agent headings', () => {
  const id = sessionId(row.id);
  const origin = { provider: 'kimi', agent: 'Kimi Code' };
  const summary = { projectionValues: { agentConnectOrigin: origin } };
  const list = { byId: { [id]: summary, native: summary } };
  assert.equal(rowOrigin(list, id), origin);
  assert.equal(rowOrigin(list, 'native'), undefined);
  assert.equal(rowOrigin(list, 'agent-connect-missing'), undefined);
  const items = ['native', 'agent-connect-view/project/kimi', 'agent-connect-view/agent/mac', 'agent-connect-view/dsh']
    .map(workspaceId => ({ workspaceId, sessionIds: [id] }));
  assert.deepEqual(groupMarks(items, list), [
    ['agent-connect-view/agent/mac', 'kimi'],
    ['agent-connect-view/dsh', 'deepseek'],
  ]);
  assert.equal(sidebarMode('workspace', 'agents'), 'agents');
  assert.equal(sidebarMode('workspace', 'devices'), 'devices');
  assert.equal(sidebarMode('workspace-tree', 'agents'), null);
  assert.equal(sidebarMode('flat', 'agents'), null);
});

test('Agent headings suppress repeated logos, but flat lists can reuse the same underlying groups', () => {
  const group = (name: string) => ({ workspaceId: 'agent-connect-view/' + name });
  const agents = [group('dsh'), group('agent/mac'), group('agent/remote')];
  assert.equal(showRowMarks('workspace', agents), false);
  assert.equal(showRowMarks('flat', agents), true);
  assert.equal(showRowMarks('workspace', [group('device/localhost')]), true);
  assert.equal(showRowMarks('workspace-tree', [group('project/remote')]), true);
  assert.equal(showRowMarks('workspace', agents), false);
});

test('changing native views never tombstones a group and carries forward pin and archive updates', async () => {
  const id = sessionId(row.id);
  const controller = new AbortController();
  const workspace = { workspaceId: 'real', path: row.cwd, sessionIds: ['local'] };
  const source = {
    preferences: { state: { mode: 'agents' } },
    localIds: new Set(['local']),
    rows: new Map([[id, { row, summary: { projections: { values: {
      agentConnectOrigin: { agent: 'Kimi Code', provider: 'kimi', local: true, id: 'mac', deviceId: 'localhost' },
    } } } }]]),
    groupListeners: new Set<() => void>(),
  };
  async function* original(signal: AbortSignal) {
    yield { type: 'baseline', value: { items: [workspace], archivedSessionIds: [], pinnedSessionIds: [] } };
    yield { type: 'pinned', pinnedSessionIds: [id, 'local'] };
    yield { type: 'archived', archivedSessionIds: ['archived'] };
    if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
  }
  const feed = followProjects(source, original, controller.signal);
  const next = async () => (await feed.next()).value;
  try {
    const first = await next();
    assert.equal(first.type, 'baseline');
    assert.equal((await next()).type, 'pinned');
    assert.equal((await next()).type, 'archived');
    for (const mode of ['projects', 'devices', 'projects', 'agents', 'devices', 'agents']) {
      source.preferences.state.mode = mode;
      source.groupListeners.forEach(change => change());
      const frame = await next();
      assert.equal(frame.type, 'replace');
      assert.deepEqual(frame.value.pinnedSessionIds, [id, 'local']);
      assert.deepEqual(frame.value.archivedSessionIds, ['archived']);
      assert.deepEqual(frame.value.items.flatMap((w: typeof workspace) => w.sessionIds).sort(), [id, 'local'].sort());
      if (mode === 'agents') assert.deepEqual(frame.value.items, first.value.items);
      if (mode === 'projects') assert.equal(frame.value.items[0].workspaceId, 'real');
    }
  } finally {
    controller.abort();
    await feed.return(undefined);
  }
  assert.equal(source.groupListeners.size, 0);
});

test('the native workspace feed projects Agents, devices and projects without changing the catalog', () => {
  const local = 'dsh-1',
    remote = 'agent-connect-kimi1',
    remote2 = 'agent-connect-codex1';
  const projects = [{ workspaceId: 'real', path: '/repo', title: 'repo', sessionIds: [local, remote] }];
  const origin = (agent: string, deviceId: string) => ({
    projectionValues: { agentConnectOrigin: { device: 'Mac', agent, deviceId, local: false } },
  });
  const rows = {
    [local]: {},
    [remote]: origin('Kimi Code', 'remote1'),
    [remote2]: origin('Codex', 'remote2'),
  };
  const native = projectSidebar(projects, rows, { mode: 'agents' });
  assert.deepEqual(native.map((w: any) => w.title), ['DSH', 'Codex · Mac', 'Kimi Code · Mac']);
  assert.deepEqual(native.flatMap((w: any) => w.sessionIds).sort(), Object.keys(rows).sort());
  Object.assign(rows[remote], { cwd: '/Users/me/code/Repo', updatedAt: 5 });
  Object.assign(rows[remote2], { cwd: '/srv/other', updatedAt: 9 });
  const byProject = projectSidebar(projects, rows, { mode: 'projects' });
  assert.deepEqual(
    byProject.map((g: { title: string; sessionIds: string[] }) => [g.title, g.sessionIds]),
    [
      ['other', [remote2]],
      ['repo', [local, remote]],
    ],
  );
  assert.equal(byProject[1].workspaceId, 'real');
  assert.equal(byProject[0].path, '/srv/other');
  const devices = projectSidebar(projects, rows, { mode: 'devices' });
  assert.deepEqual(
    devices.map((g: { title: string }) => g.title).sort(),
    ['本机', 'Mac · Codex', 'Mac · Kimi Code'].sort(),
  );
  assert.deepEqual(projects[0].sessionIds, [local, remote]);
  rows[remote].projectionValues.agentConnectOrigin.device = 'Studio.local';
  rows[remote2].projectionValues.agentConnectOrigin.device = 'studio.LOCAL.';
  const hosts = projectSidebar(projects, rows, { mode: 'devices' });
  assert.deepEqual(
    hosts.map((g: { title: string }) => g.title),
    ['本机', 'Studio'],
  );
  assert.deepEqual(hosts[1].sessionIds, [remote, remote2]);
});

test('DSH Git uses remote session identity and keeps workspace reviews separate from native turn changes', async () => {
  const { GitReviews, forgeDiff } = await import('../src/git.mjs');
  const diff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -2 +2 @@\n-old\n+new';
  const id = sessionId(row.id);
  const h = new History(row);
  const page = baseline([turn(1)]);
  Object.assign(page.patch.reset, { diffs: { '1': diff } });
  h.update(page);
  const source = {
    rows: new Map([[id, { row }]]),
    threads: new Map([[id, { history: h }]]),
    async call(method: string, args: any) {
      assert.equal(method, 'workspaceDiff');
      assert.equal(args.key, row.id);
      assert.equal(args.cwd, undefined);
      return { diff, sha: 'HEAD', branch: 'main' };
    },
  };
  const reviews = new GitReviews(source);
  const result = forgeDiff({ diff, changedCount: 1 }, 'HEAD');
  assert.equal(result.base, 'HEAD');
  const turnSeq = h.base + h.records.findIndex((r) => r.type === 'workspace/changes');
  const native = reviews.at(id, turnSeq);
  assert.deepEqual(native?.summary.files, [{ path: 'a', display: 'a', added: 1, deleted: 1 }]);
  assert.deepEqual(result.files[0].hunks[0], {
    oldStart: 2,
    oldLines: 1,
    newStart: 2,
    newLines: 1,
    lines: ['-old', '+new'],
  });
  assert.equal(reviews.at('ordinary-dsh', turnSeq), undefined);
  source.rows.clear();
  assert.equal(reviews.at(id, turnSeq), undefined);
});

test('a new conversation always opens a DSH blank even when its previous session was remote', async () => {
  const { nativeDraftProject } = await import('../src/sidebar-projection.mjs');
  const local = { workspaceId: 'dsh', sessionIds: ['local'] };
  const remote = { workspaceId: 'agent-connect-one', sessionIds: ['remote'] };
  assert.equal(nativeDraftProject([remote, local], 'remote'), local);
  assert.equal(nativeDraftProject([remote], 'remote'), undefined);
});

test('only session-scoped native Forge RPCs use the Agent Connect resolver', async () => {
  const { forgeRegistry } = await import('../src/registry.mjs');
  const param = { lookup: 'session', name: 'session', wire: 'sessionId', source: 'lookup' };
  const d = { namespace: 'forgePanel', service: 'forgePanel', parameters: [param] };
  const session = { ...d, namespace: 'session' };
  const hub = { ...d, parameters: [] };
  const original = {
    local: { get: (key: string) => (key === 'forgePanel/follow' ? d : key === 'other' ? session : hub) },
    lookups: { get: () => ({ resource: 'session', resolve: (id: string) => ({ id }) }) },
  };
  const registry = forgeRegistry(original);
  assert.equal(registry.local.get('other'), session);
  assert.equal(registry.local.get('forgePanel/changeRequestStates'), hub);
  assert.equal(registry.local.get('forgePanel/follow').parameters[0].wire, 'sessionId');
  const parameter = registry.local.get('forgePanel/follow').parameters[0];
  const resolver = registry.lookups.get(parameter.lookup);
  assert.equal(parameter.source, 'lookup');
  assert.equal(resolver.resource, 'session');
  assert.equal(resolver.resolve('agent-connect-remote'), 'agent-connect-remote');
  assert.deepEqual(resolver.resolve('native'), { id: 'native' });
  assert.equal(param.source, 'lookup');
});

test('the native blank keeps its DSH send path until an explicit first-message dispatch; a retry keeps its key', async () => {
  const { registerNewConversation } = await import('../src/draft-client.mjs');
  const state: any = {
    byId: {
      'agent-connect-original': { id: 'agent-connect-original', retainedBy: { mainView: 1 } },
      draft: { id: 'draft', blank: true, cwd: '/local' },
    },
  };
  let hero: any,
    draftRequest: any,
    attempted = false,
    accepted = 0;
  const calls: string[] = [],
    submitted: any[] = [];
  const host = { store: { getSnapshot: () => 'local', subscribe: () => () => {} }, load: async () => {}, select: async () => ({ ok: true }) };
  const context: any = {
    modelDirectories: { directoryFor: () => host },
    sessions: {
      list: { getSnapshot: () => state },
      create: async (req: any) => {
        draftRequest = req;
        return 'draft';
      },
    },
    workspaces: { list: { getSnapshot: () => ({ archivedSessionIds: [] }) } },
    slots: {
      inject: (_k: string, f: Function) => f(),
      register: (s: any) => {
        hero = s;
      },
    },
    remote: { $on() {} },
    effect() {},
    uiWorkspace: { openSession: (id: string) => calls.push(id) },
    conversation: {
      sendSession: () => calls.push('native-send'),
      serializeDraftAttachments: async (ids: string[]) => ({
        attachments: ids.map((receiptId) => ({ type: 'file', receiptId })),
      }),
      releaseDraftAttachment: (id: string) => calls.push('release-' + id),
    },
  };
  const rpc = async (route: string, body: any) => {
    calls.push(route);
    if (route === 'projects')
      return { projects: [{ workspaceId: 'native-project', path: '/local', sessionIds: ['draft'] }] };
    if (route === 'targets')
      return body?.workspace === 'agent-connect-view/project/app'
        ? { preset: { deviceId: 'kimi', cwd: '/device/app' } }
        : {};
    submitted.push(body);
    if (!attempted) {
      attempted = true;
      throw Error('offline');
    }
    if (submitted.length === 2) return { draftError: '首条消息尚未发送' };
    return { sessionId: 'agent-connect-target' };
  };
  registerNewConversation(
    context,
    (_: any, target: any, key: string, wrap: Function) => {
      target[key] = wrap(target[key]);
    },
    rpc,
    () => null,
  );
  await context.sessions.create({ workspaceId: 'agent-connect-view/device/m1' });
  assert.deepEqual(draftRequest, { workspaceId: 'native-project', sessionId: 'draft' });
  state.byId['agent-connect-original'].retainedBy = {};
  state.byId.draft.retainedBy = { mainView: 1 };
  const { draft, load } = hero.inject('draft');
  await load();
  assert.equal(draft.previous, 'agent-connect-original');
  assert.deepEqual(draft.get(), {});
  const send = () =>
    context.conversation.sendSession({ sessionId: 'draft' }, 'review', ['proof'], 'queue', undefined, () => {
      accepted++;
    });
  await send();
  assert.deepEqual(calls, ['projects', 'targets', 'targets', 'native-send']);
  const directory = context.modelDirectories.directoryFor('draft');
  assert.equal(directory.store.getSnapshot(), 'local');
  draft.select({ deviceId: 'kimi', cwd: '/device/project' });
  assert.equal(directory.store.getSnapshot().status, 'loading');
  draft.setCatalog({ id:'kimi', agent:'Kimi', choices:{ models:[{id:'test',name:'Test',efforts:['low','high']}],defaults:{model:'test',effort:'low'} } });
  const model = directory.store.getSnapshot().current;
  assert.equal(model.reasoningEffort, 'low');
  assert.equal((await directory.select({...model, reasoningEffort:'bad'})).ok, false);
  assert.equal((await directory.select({...model, reasoningEffort:'high'})).ok, true);
  assert.equal(submitted.length, 0);
  await assert.rejects(send(), /offline/);
  assert.equal(accepted, 0);
  assert.equal(draft.get().deviceId, 'kimi');
  await assert.rejects(send(), /首条消息尚未发送/);
  assert.equal(accepted, 0);
  assert.equal(draft.get().deviceId, 'kimi');
  await send();
  assert.notEqual(submitted[2].requestKey, submitted[1].requestKey);
  assert.equal(submitted[1].requestKey, submitted[0].requestKey);
  assert.equal(submitted[1].deviceId, 'kimi');
  assert.equal(submitted[1].cwd, '/device/project');
  assert.equal(submitted[1].model, 'test');
  assert.equal(submitted[1].effort, 'high');
  assert.equal(directory.store.getSnapshot(), 'local');
  assert.equal((await directory.select(model)).ok, false);
  assert.deepEqual(submitted[1].attachments, [{ type: 'file', receiptId: 'proof' }]);
  assert.equal(accepted, 1);
  assert.deepEqual(calls.slice(-3), ['dispatch', 'release-proof', 'agent-connect-target']);
  assert.deepEqual(draft.get(), {});
  // Picking a project group (or its New Session button) picks the Agent that last worked there.
  state.byId.draft.blank = true;
  await context.sessions.create({ workspaceId: 'agent-connect-view/project/app' });
  assert.deepEqual(draft.get(), { deviceId: 'kimi', cwd: '/device/app' });
});

test('a remote project group resolves to the online Agent that last worked in it', async () => {
  const { workspaceTarget } = await import('../src/draft-routing.mjs');
  const entry = (id: string, deviceId: string, cwd: string, updatedAt: string) => [
    sessionId(id),
    {
      row: { id, deviceId, cwd, updatedAt },
      summary: { updatedAt: Date.parse(updatedAt), projections: { values: { agentConnectOrigin: { deviceId, device: deviceId, agent: 'Kimi Code' } } } },
    },
  ];
  const source: any = {
    localIds: new Set(),
    nativeProjects: [],
    preferences: { state: { mode: 'projects' } },
    index: { devices: [{ id: 'm1', access: 'ready', status: 'online' }, { id: 'old', access: 'ready', status: 'offline' }] },
    rows: new Map([
      entry('a', 'm1', '/w/app', '2026-12-10T00:00:00Z'),
      entry('b', 'old', '/x/app', '2026-12-11T00:00:00Z'),
    ] as any),
  };
  assert.deepEqual(workspaceTarget(source, 'agent-connect-view/project/app'), { deviceId: 'm1', cwd: '/w/app' });
  assert.equal(workspaceTarget(source, 'native-workspace'), undefined);
});

test('the draft dispatcher sends through the existing scheduler only for the selected paired and online device', async () => {
  const { draftTargets, dispatchDraft } = await import('../src/draft-routing.mjs');
  const callLog: any[] = [];
  const row = {
    id: 'dest/message',
    deviceId: 'kimi',
    cwd: '/device/project',
    updatedAt: '2026-12-11T00:00:00Z',
  };
  const key = sessionId(row.id);
  const source: any = {
    index: {
      devices: [{ id: 'kimi', provider: 'kimi', name: 'device', access: 'ready', status: 'online' }],
      sessions: [row],
    },
    rows: new Map([[key, { row }]]),
    uploads: { parts: async () => ({ attachments: [] }) },
    call: async (method: string, params: any) => {
      callLog.push({ method, params });
      return { conversationId: row.id };
    },
  };
  const ctx = { agents: { get: () => ({}) } };
  const input = { draftId: 'native', deviceId: 'kimi', cwd: row.cwd, text: 'hello', requestKey: 'nonce' };
  assert.equal(draftTargets(source, key).previous.deviceId, 'kimi');
  assert.deepEqual(await dispatchDraft(ctx, source, input), { sessionId: key });
  assert.deepEqual(callLog[0], {
    method: 'dshDispatch',
    params: {
      source: 'native',
      deviceId: 'kimi',
      cwd: row.cwd,
      requestKey: 'nonce',
      prompt: 'hello',
      attachments: [],
    },
  });
  assert.equal(callLog.length, 1);
  const mention = '@Codex check this';
  await dispatchDraft(ctx, source, { ...input, text: mention, requestKey: 'mention' });
  const submitted = callLog.pop().params;
  assert.equal(submitted.prompt, mention);
  assert.equal(submitted.dispatch, true);
  assert.equal(submitted.mentionContext, undefined);
  await dispatchDraft(ctx, source, { ...input, dispatch: true, requestKey: 'ordinary' });
  assert.equal(callLog.pop().params.dispatch, undefined);
  await dispatchDraft(ctx, source, { ...input, additionalDirs:['/library'], requestKey:'multi-root' });
  assert.deepEqual(callLog.pop().params.additionalDirs,['/library']);
  source.uploads.includeLocal=()=>assert.fail('unexpected local path import');
  await dispatchDraft(ctx,source,{...input,text:mention,requestKey:'auto'},true);
  assert.equal(callLog.pop().params.dispatch,undefined);
  delete source.uploads.includeLocal;
  const tracked: unknown[]=[];
  source.recovery={remember:(...args:unknown[])=>tracked.push(args)};
  source.call=async (_:string,p:any)=>{
    assert.equal(p.trackOrigin,true);
    assert.equal(p.permission, 'manual');
    return {conversationId:row.id,origin:'first-prompt'};
  };
  source.controls = new Map();
  await dispatchDraft(ctx,source,{...input,requestKey:'next',permission:'manual'});
  assert.deepEqual(source.controls.get(key), {permission:'manual'});
  assert.deepEqual(tracked,[[key,'first-prompt']]);
  source.index.devices[0].status = 'offline';
  await assert.rejects(dispatchDraft(ctx, source, input), /离线/);
  assert.equal(callLog.length, 1);
});

test('a new forwarded Codex chat uses its prompt until the native title arrives, even after disconnect', () => {
  const source = new SessionSource({ emit() {} });
  const id = sessionId(row.id);
  const update = (status: string, title: string) => source.updateIndex({
    ...snapshot, devices: [{ ...snapshot.devices[0], provider: 'relay', status }],
    sessions: [{ ...row, provider: 'relay', sourceProvider: 'codex-local', title }],
  });
  update('online', 'Codex 会话');
  source.retitle(id, { turns: [turn(1, 'Camera fixes')] });
  update('online', 'Codex 会话');
  assert.equal(source.rows.get(id).summary.projections.values.title, 'Camera fixes');
  update('offline', 'Codex 会话');
  assert.equal(source.rows.get(id).summary.projections.values.title, 'Camera fixes');
  update('online', 'New name');
  assert.equal(source.rows.get(id).summary.projections.values.title, 'New name');
  source.close();
});

test('renaming an open session advances only the title projection even when the transcript has not moved', async () => {
  const source = new SessionSource({ emit() {} }), id = sessionId(row.id);
  source.updateIndex(snapshot);
  source.threads.set(id, { history: { cursor: 2 ** 40 + 9 } });
  const changes: any[] = [];
  source.projectionListeners.add((frame: any) => changes.push(frame));
  source.call = async () => null;
  const first = await source.rename(id, ' First ');
  assert.ok(first.seq! > 2 ** 40 + 9);
  assert.equal(first.title, 'First');
  source.call = async () => source.updateIndex({ ...snapshot, sessions: [{ ...row, title: 'Second' }] });
  const second = await source.rename(id, 'Second');
  assert.ok(second.seq! > first.seq!);
  assert.deepEqual(changes.map(f => f.changes[0]), [{ key: 'title', val: 'First' }, { key: 'title', val: 'Second' }]);
  assert.equal(source.rows.get(id).summary.updatedAt, Date.parse(row.updatedAt));
  source.call = async () => { throw Error('设备离线'); };
  await assert.rejects(source.rename(id, 'Third'), { isDSHRemoteError: true, message: '重命名失败：设备离线' });
  assert.equal(source.rows.get(id).summary.projections.values.title, 'Second');
  assert.equal(changes.length, 2);
});

test('DSH only promotes new user messages in DSH’s native workspace feed', async () => {
  const start = Date.now() - 8000;
  const a = sessionId(row.id), b = sessionId('kimi-2');
  const list: Record<string, any> = {};
  const first = () => {
    const view = projectSidebar([], list, { mode: 'agents' });
    assert.equal(view.length, 1);
    return [...view[0].sessionIds].sort((x,y) => list[y].updatedAt - list[x].updatedAt)[0];
  };
  let changes = 0;
  const ctx = {
    emit(event: string, value: any, at: number) {
      // Existing DSH summaries only accept a newer time via the activity event.
      if (event === 'api-session/added') list[value.sessionId] ??= { ...value, projectionValues: value.projections.values };
      if (event === 'api-session/activity') {
        assert.ok(at > list[value].updatedAt);
        list[value].updatedAt = at;
        changes++;
      }
    },
  };
  const index = (time: number) => ({ ...snapshot, sessions: [
    { ...row, updatedAt: new Date(start).toISOString() },
    { ...row, id: 'kimi-2', updatedAt: new Date(time).toISOString() },
  ] });
  let notify!: (event: string, body: any) => void;
  const source = new SessionSource(ctx, (event: typeof notify) => {
    notify = event;
    return { call: async (m: string) => m === 'index' ? index(start + 500) : null, close() {} } as any;
  });
  await source.start();
  const { done } = source.acquire(a);
  try {
    const feed = (...turns: ReturnType<typeof turn>[]) => notify('dshChat', { key: row.id, ...baseline(turns) });
    feed(turn(0));
    assert.equal(first(), b);
    feed(turn(0, 'hello', '流式回答', 'running'));
    feed(turn(0, 'hello', '流式回答完成'));
    assert.equal(first(), b);
    notify('dshInteraction', { key: row.id });
    source.updateIndex(index(start + 2000));
    source.updateIndex(index(start));
    assert.equal(changes, 0);
    feed(turn(0), turn(1, 'new', 'answer', 'running'));
    assert.equal(first(), a);
    assert.equal(changes, 1);
    feed(turn(0), turn(1, 'new', 'another chunk'));
    notify('dshChat', { key: row.id, status: '已连接', received: true });
    const other = index(Date.now() + 1000);
    source.updateIndex(other);
    assert.equal(first(), a);
    assert.equal(changes, 1);
    // Authoritative sends from another client can change the order.
    const explicit = { ...other.sessions[1], userMessageAt: new Date(Date.now() + 50).toISOString() };
    source.updateIndex({ ...other, sessions: [other.sessions[0], explicit] });
    assert.equal(first(), b);
    assert.equal(changes, 2);
    feed(turn(0), turn(1, 'new', 'last reply'));
    assert.equal(first(), b);
    assert.equal(changes, 2);
  } finally {
    done();
    source.close();
  }
});

test('Status, updatedAt, tool output and preview changes never replace the last user timestamp', () => {
  const added: any[] = [];
  const source = new SessionSource({ emit: (kind: string, s: any) => kind === 'api-session/added' && added.push(s) }, () => ({ call: async () => null, close() {} }) as any);
  source.updateIndex(snapshot);
  const id = sessionId(row.id);
  const before = source.rows.get(id)!.summary.updatedAt;
  assert.equal(before, Date.parse(row.updatedAt));
  const t = Date.parse('2026-12-11T08:00:00Z');
  assert.equal(promptChange([], [{ ...turn(1), items: [{ type:'user_message', created_at: t / 1000 }] }]), t);
  assert.equal(promptChange([turn(1)], [{ ...turn(2), items: [item('assistant_message', 'reply')] }]), undefined);
  assert.equal(promptChange([turn(1)], [turn(0)]), undefined);
  assert.equal(promptChange([turn(1)], [turn(1, 'hello', 'updated')]), undefined);
  assert.ok(promptChange([turn(1)], [{ ...turn(1), items:[...turn(1).items, {type:'user_message', item_id:'steer'}] }]));

  source.touch(id, t);
  assert.equal(source.rows.get(id)!.summary.updatedAt, t);
  source.touch(id, t - 1000);
  assert.equal(source.rows.get(id)!.summary.updatedAt, t);
  source.updateIndex(snapshot);
  assert.equal(source.rows.get(id)!.summary.updatedAt, t);
  source.updateIndex({ ...snapshot, sessions: [{ ...row, isRunning: true, needsAttention:true, preview:'progress', updatedAt:new Date().toISOString() }] });
  assert.equal(source.rows.get(id)!.summary.updatedAt, t);
  assert.equal(source.rows.get(id)!.summary.running, true);
  assert.ok(added.length >= 2);
  source.close();
});

test('A prompt sent while the remote turn runs waits in DSH\'s queue and goes out when the turn ends', async () => {
  const calls: { method: string; params: any }[] = [];
  const source = new SessionSource({ emit() {} }, () => ({ call: async (method: string, params: any) => { calls.push({ method, params }); return method === 'index' ? { ...snapshot, sessions: [{ ...row, isRunning: true }] } : null; }, close() {} }) as any);
  await source.start();
  const id = sessionId(row.id);
  const frames: any[] = [];
  source.projectionListeners.add((f: any) => frames.push(f));
  const prompt = (requestId: string, text: string) => ({ sessionId: id, requestId, mode: 'queue', content: [{ type: 'text', text }] });
  source.controls.set(id, { permission: 'manual' });
  await assert.rejects(source.write('prompt', { ...prompt('steer', 'now'), mode: 'steer' }), /下一轮/);
  assert.deepEqual(await source.write('prompt', prompt('q1', 'first')), { accepted: true });
  source.controls.set(id, { permission: 'yolo' });
  await source.write('prompt', prompt('q2', 'second'));
  assert.equal(calls.filter((c) => c.method === 'send').length, 0);
  const inbox = frames.at(-1).changes[0].val['next-turn'];
  assert.deepEqual(inbox.map((m: any) => [m.source.rpcId, m.content[0].text]), [['q1', 'first'], ['q2', 'second']]);
  assert.ok(frames.at(-1).seq > frames[0].seq);
  await source.updateQueue({ sessionId: id, itemId: inbox[1].id, action: { kind: 'edit', content: [{ type: 'text', text: 'second!' }] } });
  assert.equal(frames.at(-1).changes[0].val['next-turn'][1].content[0].text, 'second!');
  source.updateIndex({ ...snapshot, sessions: [{ ...row, isRunning: false }] });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.filter((c) => c.method === 'send').map((c) => c.params.text), ['first']);
  assert.deepEqual(frames.at(-1).changes[0].val['next-turn'].map((m: any) => m.source.rpcId), ['q2']);
  source.updateIndex({ ...snapshot, sessions: [{ ...row, isRunning: true }] });
  source.updateIndex({ ...snapshot, sessions: [{ ...row, isRunning: false }] });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(calls.filter((c) => c.method === 'send').map((c) => c.params.text), ['first', 'second!']);
  assert.deepEqual(calls.filter(c => c.method === 'send').map(c => c.params.options.permission), ['manual', 'yolo']);
  await assert.rejects(source.updateQueue({ sessionId: id, itemId: inbox[0].id, action: { kind: 'remove' } }));
  source.close();
});

test('A failed queued prompt keeps its attachments, waits for manual editing and then retries once', async (t) => {
  const attempts: any[] = [];
  const source = new SessionSource({ emit() {} }, () => ({
    call: async (method: string, params: any) => {
      if (method === 'index') return { ...snapshot, sessions: [{ ...row, isRunning: true }] };
      if (method === 'send' && attempts.push(params) === 1) throw Error('已占用');
    }, close() {},
  }) as any);
  t.after(() => source.close());
  await source.start();
  const id = sessionId(row.id);
  const image = { type: 'image', mediaType: 'image/png', data: 'YQ==' };
  const request = { sessionId: id, requestId: 'q', content: [{ type: 'text', text: 'first' }, image] };
  await source.write('prompt', request);
  source.updateIndex(snapshot);
  await new Promise(resolve => setTimeout(resolve, 0));
  source.updateIndex(snapshot);
  await assert.rejects(source.write('prompt', request), /编辑重试/);
  const queued = source.inbox(id)['next-turn'][0];
  assert.deepEqual(queued.content, request.content);
  assert.equal(attempts.length, 1);
  await source.updateQueue({ sessionId: id, itemId: queued.id, action: { kind: 'edit', content: [{ type: 'text', text: 'retry' }] } });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].text, 'retry');
  assert.equal(attempts[1].options.attachments[0].data, image.data);
  assert.deepEqual(source.inbox(id)['next-turn'], []);
});

test('Repeated snapshots keep row identity and skip workspace projections until activity or metadata changes', () => {
  const source = new SessionSource({ emit() {} });
  let updates = 0;
  source.groupListeners.add(() => updates++);
  const id = sessionId(row.id);
  source.updateIndex(snapshot);
  const original = source.rows.get(id)!.summary;
  source.updateIndex(structuredClone(snapshot));
  assert.equal(source.rows.get(id)!.summary, original);
  assert.equal(updates, 1);
  source.touch(id, original.updatedAt + 60000);
  assert.equal(updates, 2);
  source.updateIndex({ ...snapshot, devices: [{ ...snapshot.devices[0], name: 'Renamed' }] });
  assert.equal(source.rows.get(id)!.summary.projections.values.agentConnectOrigin.device, 'Renamed');
  assert.equal(updates, 3);
  source.updateIndex({ ...snapshot, sessions: [] });
  assert.equal(source.rowIds.size, 0);
  assert.equal(updates, 4);
  source.close();
});

test('Agent availability survives a DSH selector that only forwards projection values', () => {
  const source = new SessionSource({ emit() {} });
  const id = sessionId(row.id);
  for (const status of ['offline', 'online']) {
    source.updateIndex({ ...snapshot, devices: [{ ...snapshot.devices[0], remoteId: 'localhost', status }] });
    const projectionValues = source.rows.get(id)!.summary.projections.values;
    assert.equal(projectionValues.agentConnectOrigin.online, status === 'online');
    assert.deepEqual(projectSidebar([], { [id]: { projectionValues } }, { mode: 'agents' })[0].sessionIds, [id]);
  }
  source.close();
});

test('native and panel forks publish an independent child before opening it, without reissuing a write', async () => {
  const parent = { ...row, provider: 'codex' };
  const child = { ...parent, id: 'child', remoteId: 'new-id', title: 'Copy' };
  const calls: any[] = [];
  const source = new SessionSource({ emit() {} });
  const id = sessionId(parent.id);
  source.updateIndex({ ...snapshot, sessions: [parent] });
  source.call = async (name: string, params: any) => {
    calls.push([name, params]);
    if (name === 'watch') return null;
    if (name === 'index') return { ...snapshot, sessions: [parent, child] };
    return child;
  };
  const lease = source.acquire(id);
  await lease.thread.watch;
  const history = lease.thread.history;
  history.update(baseline([turn(0), turn(1)]));
  const result = await source.fork(id, { atSeq: history.base });
  assert.equal(result.sessionId, sessionId('child'));
  assert.deepEqual(calls.filter(([m]) => m === 'sessionAction'), [['sessionAction', { key: row.id, action: 'fork', value: '0' }]]);
  assert.equal(source.rows.get(result.sessionId)?.row.remoteId, 'new-id');
  assert.equal(source.rows.get(id)?.row.remoteId, row.remoteId);
  await assert.rejects(source.fork(id, { atSeq: history.base - 1 }), /已完成/);
  source.call = async () => parent;
  await assert.rejects(source.fork(id), /独立/);
  lease.done(); source.close();
});

test('only the correct Agent heading changes on disconnect, independent of shared display names', () => {
  const origin = (id: string, online?: boolean) => ({
    projectionValues: { agentConnectOrigin: { id, agent: 'Codex', device: 'Mac', online } },
  });
  const sessions = { a: origin('a', false), b: origin('b', true), c: origin('a', false), native: {} };
  const render = (): { title: string; workspaceId: string; sessionIds: string[] }[] => projectSidebar([], sessions, { mode: 'agents' });
  const groups = render();
  assert.deepEqual(groups.map(g => g.title), ['DSH', 'Codex · Mac · 离线', 'Codex · Mac']);
  assert.deepEqual(groups[1].sessionIds, ['a', 'c']);
  sessions.a = origin('a');
  assert.equal(render()[1].title, 'Codex · Mac');
  sessions.a = sessions.c = origin('a', true);
  assert.deepEqual(render().map(g => g.workspaceId), groups.map(g => g.workspaceId));
  assert.ok(render().every(g => !g.title.includes('离线')));
});

test('Kimi NotifyUser projects one readable progress message and a separate final answer on live updates and reload', () => {
  const h = new History(row);
  const notify = { name: 'NotifyUser', type: 'tool_call', item_id: 'progress', status: 'running' };
  const update = (fields: object, done = false) => baseline([{ ...turn(1), status: done ? 'ended' : 'running',
    items: [item('user_message', 'do it'), { ...notify, ...fields }, ...(done ? [item('assistant_message', 'done')] : [])] as any }]);
  h.update(update({ input_text: '{"mess' }));
  assert.equal(h.records.some(r => r.type === 'tool/call'), false);
  h.update(update({ input_text: '{"message":"已编译\\n检查中' }));
  assert.equal((h.active as { text: string } | null)?.text, '已编译\n检查中');
  const completed = update({ input: { message: '已编译\n检查中', title: '进度' }, output: 'ack', status: 'ended' }, true);
  h.update(completed);
  const replay = new History(row);
  replay.update(completed);
  for (const journal of [h, replay]) {
    const messages = journal.records.filter(r => r.type === 'assistant/message');
    assert.deepEqual(messages.map((r: any) => r.data.message.content[0].text), ['**进度**\n\n已编译\n检查中', 'done']);
    assert.equal(journal.records.some(r => r.type.startsWith('tool/')), false);
  }
});

test('a pending device omits the optional DSH projection field without suppressing another device', () => {
  const source = new SessionSource({ emit() {} });
  const peer = { ...row, id: 'other', deviceId: 'peer' };
  const devices = [snapshot.devices[0], { id: 'peer', name: 'Mac', status: 'unknown', access: 'ready' }];
  const sessions = [row, peer];
  source.updateIndex({ devices, sessions });
  const summary = (id: string) => source.rows.get(sessionId(id)).summary;
  assert.equal(summary(row.id).agentAvailable, true);
  const pending = summary(peer.id).projections.values.agentConnectOrigin;
  assert.equal(Object.hasOwn(pending, 'online'), false);
  assert.deepEqual(JSON.parse(JSON.stringify(pending)), pending);
  for (const status of ['offline', 'online']) {
    source.updateIndex({ devices: [devices[0], { ...devices[1], status }], sessions });
    assert.equal(summary(peer.id).projections.values.agentConnectOrigin.online, status === 'online');
    assert.equal(summary(row.id).agentAvailable, true);
  }
});

test('cold DSH list callers share boot and a restored window waits for its own row', async (t) => {
  const calls: string[] = [];
  let event: any;
  const source = new SessionSource({ emit() {} }, ((notify: any) => {
    event = notify;
    return {
      call: async (method: string) => {
        calls.push(method);
        if (method === 'index') return { ...snapshot, sessions: [] };
      }, close() {},
    };
  }) as any);
  t.after(() => source.close());
  const lists = Promise.all([source.waitForIndex(), source.waitForIndex()]);
  const id = sessionId(row.id);
  const controller = new AbortController();
  const follow = source.follow({ address: { sessionId: id } }, controller.signal);
  const opening = follow.next();
  await source.start();
  assert.deepEqual(calls, ['boot', 'index']);
  assert.equal(source.indexWaiters.size, 3);
  event('snapshot', { ...snapshot, sessions: [{ ...row, id: 'other' }] });
  await lists;
  assert.equal(source.indexWaiters.size, 1);
  assert.ok(!calls.includes('watch'));
  event('snapshot', snapshot);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(calls, ['boot', 'index', 'watch']);
  event('dshChat', { key: row.id, ...baseline([turn(0)]) });
  assert.equal((await opening).done, false);
  controller.abort();
  await follow.return(undefined);
  assert.equal(source.indexWaiters.size, 0);
});

test('empty discovery, cancelled requests and a failed runtime all release native list reads', async () => {
  let event: any;
  const source = new SessionSource({ emit() {} }, ((notify: any) => {
    event = notify;
    return { call: async () => ({ devices: [], sessions: [] }), close() {} };
  }) as any);
  const controller = new AbortController();
  const first = source.waitForIndex(undefined, controller.signal);
  const second = source.waitForIndex();
  controller.abort();
  await first;
  assert.equal(source.indexWaiters.size, 1);
  event('dshReady');
  await second;
  assert.equal(source.indexWaiters.size, 0);
  source.close();
  const failed = new SessionSource({ emit() {} }, () => { throw Error('native binding missing'); });
  await failed.waitForIndex();
  assert.equal(failed.indexWaiters.size, 0);
  failed.close();
});

const queuedSteer = async (t: import('node:test').TestContext, steer: () => Promise<void>) => {
  const writes: string[] = [];
  const source = new SessionSource({ emit() {} }, () => ({
    async call(method: string, params: any) {
      if (method === 'index') return { ...snapshot, sessions: [{ ...row, isRunning: true }] };
      if (method === 'steer' || method === 'send') writes.push(method + ':' + params.messageId);
      if (method === 'steer') await steer();
    }, close() {},
  }) as any);
  t.after(() => source.close());
  await source.start();
  const id = sessionId(row.id);
  const prompt = { sessionId: id, requestId: 'q', mode: 'queue', content: [{ type: 'text', text: 'one' }] };
  await source.write('prompt', prompt);
  const itemId = source.inbox(id)['next-turn'][0].id;
  const update = () => source.updateQueue({ sessionId: id, itemId, action: { kind: 'steer' } });
  return { source, id, itemId, writes, update, prompt };
};

test('repeated DSH steer while a turn ends cannot also drain the same prompt', async t => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const { source, id, itemId, writes, update, prompt } = await queuedSteer(t, () => gate);
  const sent = update();
  const stale = { isDSHRemoteError: true, code: 'session/queue-item-not-found', details: { itemId } };
  await assert.rejects(update(), stale);
  source.updateIndex(snapshot);
  release();
  await sent;
  await assert.rejects(update(), stale);
  await source.write('prompt', prompt);
  assert.deepEqual(source.inbox(id)['next-turn'], []);
  assert.deepEqual(writes, ['steer:q']);
});

test('a stale desktop index cannot turn an explicit forwarded steer into a new turn', async t => {
  const { source, id, itemId, writes, prompt } = await queuedSteer(t, async () => {});
  await source.updateQueue({ sessionId: id, itemId, action: { kind: 'remove' } });
  source.updateIndex({ ...snapshot, sessions: [{...row, provider:'relay', sourceProvider:'codex', isRunning:false}] });
  const request = { ...prompt, mode:'steer', requestId:'forward' };
  await Promise.all([source.write('prompt', request), source.write('prompt', request)]);
  assert.deepEqual(writes, ['steer:forward']);
  assert.deepEqual(source.inbox(id)['next-turn'], []);
});

test('a direct steer rejected on completion drains once as an ordinary prompt', async t => {
  const { source, id, itemId, writes, prompt } = await queuedSteer(t, async () => {
    throw Object.assign(Error('no active turn'), { code: 'turn-inactive' });
  });
  await source.updateQueue({ sessionId: id, itemId, action: { kind: 'remove' } });
  const direct = { ...prompt, mode: 'steer', requestId: 'direct' };
  await Promise.all([source.write('prompt', direct), source.write('prompt', direct)]);
  assert.equal(source.inbox(id)['next-turn'].length, 1);
  source.updateIndex(snapshot);
  await new Promise(r => setImmediate(r));
  await source.write('prompt', direct);
  assert.deepEqual(writes, ['steer:direct', 'send:direct']);
});

test('preflight reports a finished turn using native DSH semantics and preserves the pending message', async t => {
  const { source, id, itemId, writes, update } = await queuedSteer(t, async () => {
    throw Object.assign(Error('no active turn'), { code: 'turn-inactive' });
  });
  await assert.rejects(update(), { isDSHRemoteError: true, code: 'session/steer-unavailable', details: { itemId } });
  assert.equal(source.inbox(id)['next-turn'].length, 1);
  source.updateIndex(snapshot);
  source.updateIndex(snapshot);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['steer:q', 'send:q']);
});

test('a network error during steer stays visible, with no automatic replay or duplicate steer', async t => {
  const { source, id, writes, update } = await queuedSteer(t, async () => { throw Error('transport disconnected'); });
  await assert.rejects(update(), /transport disconnected/);
  source.updateIndex(snapshot);
  await assert.rejects(update(), /编辑重试/);
  assert.deepEqual(writes, ['steer:q']);
  assert.equal(source.inbox(id)['next-turn'][0].content[0].text, 'one');
});

test('a cached running tail cannot send, steer or queue until a live snapshot arrives', async t => {
  let event: any;
  const calls: string[] = [];
  const source = new SessionSource({ emit() {} }, ((notify: any) => {
    event = notify;
    return { call: async (method: string) => { calls.push(method); return method === 'index' ? snapshot : null; }, close() {} };
  }) as any);
  t.after(() => source.close());
  await source.start();
  const id = sessionId(row.id);
  const lease = source.acquire(id);
  await lease.thread.watch;
  event('dshChat', { key: row.id, ...baseline([turn(0, 'old', 'partial', 'running')]), live: false });
  assert.equal(source.remoteRunning(id), false);
  for (const mode of ['steer', 'queue']) {
    await assert.rejects(source.write('prompt', { sessionId: id, requestId: 'new', mode,
      content: [{ type: 'text', text: 'next' }] }), /Mac 设备重连中/);
  }
  assert.deepEqual(calls, ['boot', 'index', 'watch']);
  assert.equal(source.queues.size, 0);
  event('dshChat', { key: row.id, ...baseline([turn(0)]), live: true });
  await source.write('prompt', { sessionId: id, requestId: 'new', mode: 'steer', content: [{ type: 'text', text: 'next' }] });
  assert.deepEqual(calls, ['boot', 'index', 'watch', 'send']);
  lease.done();
});

test('bulk session snapshots request one native list refresh without leaking intermediate rows', t => {
  const events: any[] = [];
  const source = new SessionSource({ emit: (kind: string, data: any) => events.push([kind, data]) });
  t.after(() => source.close());
  const sessions = Array.from({ length: 350 }, (_, n) => ({ ...row, id: 'row-' + n }));
  source.updateIndex({ ...snapshot, sessions });
  assert.equal(Array.from(source.listed()).length, 350);
  assert.equal(events.length, 1);
  assert.equal(events[0][1].projections.values.agentConnectBatch, true);
  assert.equal(source.rows.get(events[0][1].sessionId)?.summary.projections.values.agentConnectBatch, undefined);
  source.updateIndex({ ...snapshot, sessions });
  assert.equal(events.length, 1);
  source.updateIndex({ ...snapshot, sessions: [] });
  assert.equal(events.length, 2);
  assert.equal(events[1][0], 'api-session/removed');
  assert.equal(source.rows.size, 0);
});

test('DSH merges catalog invalidations during reload and disposes its pending refresh', async () => {
  const { watchCatalog } = await import('../src/catalog-refresh.mjs');
  const handlers: Record<string, Function> = {};
  let close!: () => void, release!: () => void, calls = 0;
  const gate = new Promise<void>(resolve => { release = resolve; });
  watchCatalog({
    remote: { $on(event: string, fn: Function) { handlers[event] = fn; } },
    sessions: {
      list: { getSnapshot: () => ({ phase: 'ready' }) },
      async refresh() { if (++calls === 1) await gate; },
    },
    effect(register: () => () => void) { close = register(); },
  });
  const batch = { sessionId: 'agent-connect-a', projections: { values: { agentConnectBatch: true } } };
  const wait = () => new Promise(resolve => setTimeout(resolve, 60));
  for (let i = 0; i < 50; i++) handlers['api-session/added'](batch);
  await wait();
  assert.equal(calls, 1);
  handlers['api-session/removed']('agent-connect-a');
  release();
  await wait();
  assert.equal(calls, 2);
  handlers['api-session/added'](batch);
  close();
  await wait();
  assert.equal(calls, 2);
});

test('Kimi forks use the daemon turn_number, publish the returned child and coalesce a double click', async () => {
  const source = new SessionSource({ emit() {} });
  source.updateIndex(snapshot);
  let calls = 0;
  source.call = async (method: string, params: any) => {
    if (method === 'watch' || method === 'unwatch') return null;
    assert.equal(method, 'sessionAction');
    assert.deepEqual(params, { key: row.id, action: 'fork', value: '0' });
    calls++;
    return { ...row, id: 'copy', remoteId: 'copy-remote' };
  };
  const id = sessionId(row.id), lease = source.acquire(id);
  await lease.thread.watch;
  try {
    const h = lease.thread.history;
    const turns = [{ ...turn(12), turn_number: 0 }, { ...turn(13, 'next', '', 'running'), turn_number: 1 }];
    h.update(baseline(turns, true));
    const atSeq = h.base + h.records.findIndex((event: any) => event.type === 'turn/end');
    const first = source.fork(id, { atSeq });
    assert.equal(first, source.fork(id, { atSeq }));
    const child = await first;
    assert.equal(calls, 1);
    assert.equal(source.rows.get(child.sessionId).row.remoteId, 'copy-remote');
    await assert.rejects(source.fork(id, { turn: '13' }), /已完成/);
    await assert.rejects(source.fork(id, { turn: 'missing' }), /已完成/);
  } finally { lease.done(); source.close(); }
});

test('DSH can label the current custom model while the remote model catalog is empty',()=>{
  const source={selections:new Map()};
  const f=describe(source,'s',{provider:'codex',models:[],model:'test-model',online:true,approvals:[]});
  assert.equal(f.catalog.groups[0].models[0].id,'test-model');
  assert.deepEqual(f.catalog.routableProviders,[]);
  assert.equal(f.selectable,false);
});

test('reconnecting blocks only a selected remote composer and respects another owner', async () => {
  const { blockComposer, reconnectReason } = await import('../src/reconnect.mjs');
  const origin = { device: 'm1', provider: 'codex', online: true, reconnecting: true };
  const reason = reconnectReason(origin);
  assert.equal(reason, 'm1 设备重连中');
  assert.equal(reconnectReason(origin, false), undefined);
  assert.equal(reconnectReason({ ...origin, provider: 'kimi' }, true), reason);
  assert.equal(reconnectReason({ ...origin, local: true }), undefined);
  assert.equal(reconnectReason({ ...origin, provider: 'deepseek' }), undefined);
  assert.equal(reconnectReason({ ...origin, reconnecting: false, loading: true }), undefined);
  const held = new Map<string, unknown>();
  const blocks = { set: (id: string, lock: unknown) => held.set(id, lock),
    storeFor: (id: string) => ({ getSnapshot: () => held.get(id) }) };
  const release = blockComposer(blocks, 'one', reason);
  assert.ok(held.get('one'));
  assert.equal(held.get('two'), undefined);
  release?.();
  assert.equal(held.get('one'), undefined);
  const second = blockComposer(blocks, 'one', reason);
  const foreign = { reason: 'another plugin' };
  held.set('one', foreign);
  second?.();
  assert.equal(blockComposer(blocks, 'one', reason), undefined);
  assert.equal(held.get('one'), foreign);
});

test('a features recheck clears a stale Kimi send guard but never overwrites a newer disconnect', async () => {
  const routes = new Map<string, (req: Request) => Promise<Response>>();
  const ctx = {
    effect: (setup: () => unknown) => setup(),
    connection: { fetch: { register: (r: any) => routes.set(r.path, r.fetch) } },
  };
  const thread = { live:false, linkRevision:0, watch:Promise.resolve(), mirror:{update(){}} };
  let changes = 0, flushes = 0, race = false;
  const source = {
    start: async () => {}, selections: new Map(),
    rows: new Map([['s',{row:{id:'kimi-chat'}}]]), threads:new Map([['s',thread]]),
    acquire: () => ({ thread, done() {} }),
    changed() { changes++; }, flushQueue() { flushes++; },
    async call() {
      if (race) thread.linkRevision++;
      return { provider:'kimi', models:[], online:true, reconnecting:false, approvals:[] };
    },
  };
  bindDesktop(ctx, source);
  const check = async () => {
    const response = await routes.get('/api/agent-connect/features')!(new Request('http://localhost/?sessionId=s'));
    assert.equal((await response.json()).ok,true);
  };
  await check();
  assert.equal(thread.live,true);
  await check();
  thread.live=false;
  race=true;
  await check();
  assert.equal(thread.live,false);
  assert.equal(changes,1);
  assert.equal(flushes,1);
});

test('changing an existing conversation permission is project-scoped and never takes a writer', async () => {
  const permissions = [{ id: 'read-only' }, { id: 'full-access' }];
  const features = { permissions, provider: 'codex', online: true, reconnecting: false };
  const events: string[] = [];
  const source = {
    rows: new Map([['sid', { row: { provider: 'codex', id: 'host', deviceId: 'd', cwd: '/repo' } }]]),
    controls: new Map<string, any>([['sid', { plan: true, skillName: 'foo' }]]),
    changed: (id: string) => events.push(id),
    call: async (method: string, params: any) => {
      if (method === 'features') return features;
      assert.equal(method, 'studio');
      assert.deepEqual(params, { action: 'permissionOptions', deviceId: 'd', cwd: '/repo' });
      return [permissions[0]];
    },
  };
  const pick = (permission: string) => runTool(source, { sessionId: 'sid', action: 'permission', permission });
  await assert.rejects(pick('full-access'), /项目/);
  await assert.rejects(pick('auto'), /不支持/);
  await pick('read-only');
  assert.deepEqual(source.controls.get('sid'), { plan: true, skillName: 'foo', permission: 'read-only' });
  features.reconnecting = true;
  await assert.rejects(pick('read-only'), /连接/);
  assert.deepEqual(events, ['sid']);
});

test('phone sidebar projects only imported sessions and maps folder operations to the DSH registry', async () => {
  const id = sessionId(row.id);
  const seen: any[] = [];
  const source = {
    rowIds: new Map([[row.id, id]]), rows: new Map([[id, { row }]]), archives: { rows: new Map() },
    ctx: { workspaceRegistry: { pinnedSessionIds: ['native', id] } },
    preferences: {
      state: { folders: [{ id: 'f', name: 'Folder', pinned: true, members: [id, 'native'] }] },
      edit(input: any) { seen.push(input); },
    }, invalidateGroups() { seen.push('changed'); },
  };
  const sidebar = await phoneAction(source, 'sidebar', { action: 'list' });
  assert.deepEqual(sidebar.pins, [row.id]);
  assert.deepEqual(sidebar.folders[0].members, [row.id]);
  await assert.rejects(phoneAction(source, 'sidebar', { action: 'move', key: 'native', id: 'f' }), /不可用/);
  await phoneAction(source, 'sidebar', { action: 'move', key: row.id, id: 'f' });
  assert.equal(seen[0].sessionId, id);
  assert.equal(seen[1], 'changed');
});

test('delegated sessions remain addressable while hidden in the catalog, archives and recent items',async()=>{
  const {Environment}=await import('../src/runtime/environment.mjs');
  const {draftTargets}=await import('../src/draft-routing.mjs');
  const s:any=new SessionSource({emit(){}}), events:string[]=[];
  const env:any={onEvent:(event:string,key:string)=>{events.push(key);s.recordDelegated([sessionId(key)])}};
  const rows=[
    {source:'session-main',requestKey:'draft',taskId:'manual',delegated:false},
    {source:'session-main',requestKey:'first',taskId:'task',delegated:true},
    {source:'session-board',requestKey:'board',taskId:'kanban'},
    {source:'session-previous',requestKey:'draft',taskId:'manual-old'},
    {source:'["kimi","d","s"]',requestKey:'mcp',taskId:'mcp-child'},
    {source:'session-d',requestKey:'a'.repeat(64)+'.0',taskId:'group'}
  ];
  for(let i=0;i<2;i++)Environment.prototype.emit.call(env,'dispatchTasks',{rows});
  assert.deepEqual(events,['task','kanban','mcp-child','group']);
  const device={id:'d',provider:'kimi',access:'ready',status:'online',name:'test'};
  const all=rows.map(r=>({id:r.taskId,title:r.taskId,cwd:'/'+r.taskId,deviceId:'d',provider:'kimi'}));
  s.updateIndex({devices:[device],sessions:all});
  const ids=()=>[...s.listed()].map(([,v]:any)=>v.row.title);
  assert.deepEqual(ids(),['manual','manual-old']);
  assert.deepEqual(draftTargets(s).devices[0].projects,['/manual','/manual-old']);
  assert.equal(s.rows.size,6);
  assert.equal(s.rows.get(sessionId('task')).row.title,'task');
  s.preferences={state:{features:{hideDelegated:false}}};
  assert.equal(ids().length,6);
});

test('ACP additions surface only after confirmation and within the workspace', () => {
  const h = new History({ ...row, provider: 'opencode', cwd: '/work' });
  const change = {text:'',type:'tool_call',item_id:'tool',name:'patch',status:'ended',outcome:'completed',
    acpDiffs:['a.md','/work/b.md','../outside'].map(path=>({path,newText:'file'}))};
  const t=turn(1);
  h.update(baseline([{...t,items:[...t.items,change,{...change,item_id:'other',outcome:'failed'}]}]));
  const writes=h.records.filter((r:any)=>r.type==='tool/call' && r.data.name==='write');
  assert.deepEqual(writes.map((r:any)=>JSON.parse(r.data.arguments).file_path),['/work/a.md','/work/b.md']);
  assert.equal(h.records.filter((r:any)=>r.type==='workspace/changes').length,1);
});

test('explicit task links reveal only the selected session, even across a forwarded catalog refresh', async () => {
  const s:any=new SessionSource({emit(){}});
  const device={id:'d',provider:'kimi',access:'ready',status:'online',name:'test'};
  const sessions=['a','b'].map(id=>({id, title:'[Kanban K-48] '+id, cwd:'/app', deviceId:'d',provider:'kimi',layout:{hidden:true}}));
  s.updateIndex({devices:[device],sessions});
  assert.equal([...s.listed()].length,0);
  assert.deepEqual(s.taskSessions().map((r:any)=>r.title),['a','b']);
  assert.equal(s.rows.get(sessionId('a')).summary.projections.values.title, 'K-48 · a');
  await s.revealSession(sessionId('a'));
  s.updateIndex({devices:[device],sessions});
  assert.deepEqual([...s.listed()].map(([id])=>id),[sessionId('a')]);
  s.preferences={state:{features:{hideDelegated:false}}};
  assert.equal([...s.listed()].length,2);
});

test('composer /compact bypasses chat delivery and deduplicates a retried request',async()=>{
  const calls:any[]=[];
  const source:any=new SessionSource({emit(){}});
  source.updateIndex(snapshot);
  source.call=async(method:string,p:any)=>{calls.push([method,p]);return {queued:true};};
  const request={sessionId:sessionId(row.id),requestId:'compress',content:[{type:'text',text:'/compact keep names'}]};
  await Promise.all([source.write('prompt',request),source.write('prompt',request)]);
  assert.deepEqual(calls,[['studio',{key:row.id,action:'compact',text:'keep names'}]]);
  await assert.rejects(source.write('prompt',{...request,requestId:'bad',content:[...request.content,{type:'image'}]}),/附件/);
});

function pairedSource(t: import('node:test').TestContext) {
  const source = new SessionSource({ emit() {} });
  t.after(() => source.close());
  const device = { ...snapshot.devices[0], provider: 'relay', remoteId: 'peer' };
  const relay = { ...row, provider: 'relay', sourceProvider: 'codex' };
  const update = (running: boolean, rights = {}, session = {}) => source.updateIndex({
    ...snapshot, devices: [{ ...device, ...rights }], sessions: [{ ...relay, isRunning: running, ...session }],
  });
  const id = sessionId(row.id);
  const prompt = (requestId: string) => source.write('prompt', {
    sessionId: id, mode: 'queue', requestId, content: [{ type: 'text', text: requestId }],
  });
  const writes: string[] = [];
  const ack = Promise.withResolvers<void>();
  source.call = async (method: string, input: any) => {
    if (method !== 'send' && method !== 'steer') return;
    writes.push(input.messageId);
    if (input.messageId === 'first') await ack.promise;
  };
  return { source, id, update, prompt, writes, ack };
}

test('a second forwarded prompt waits for both the first receipt and its turn to finish', async t => {
  const { id, update, prompt, writes, ack, source } = pairedSource(t);
  update(false);
  const first = prompt('first');
  await prompt('second');
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first']);
  assert.equal(source.inbox(id)['next-turn'].length, 1);
  update(true);
  update(false);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first']);
  ack.resolve();
  await first;
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first', 'second']);
  await prompt('second');
  assert.deepEqual(writes, ['first', 'second']);
});

test('a queued delivery stays single-flight across a running and idle index before its receipt', async t => {
  const { update, prompt, writes, ack } = pairedSource(t);
  update(true);
  await prompt('first');
  await prompt('second');
  update(false);
  await new Promise(r => setImmediate(r));
  update(true);
  update(false);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first']);
  ack.resolve();
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first', 'second']);
});

test('a read-only pairing cannot queue messages for execution after its permission changes', async t => {
  const { source, id, update, prompt, writes } = pairedSource(t);
  update(true, { browseOnly: true });
  await assert.rejects(prompt('read-only'), /浏览/);
  update(true);
  await prompt('queued');
  update(true, { browseOnly: true });
  update(false);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, []);
  await assert.rejects(prompt('queued'), /权限已变化/);
  const item = source.inbox(id)['next-turn'][0];
  await source.updateQueue({ sessionId: id, itemId: item.id,
    action: { kind: 'edit', content: [{ type: 'text', text: 'confirmed' }] } });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['queued']);
});

test('permission selected for one workspace cannot cross a project change while attachments resolve', async t => {
  const { source, id, update, prompt, writes } = pairedSource(t);
  update(false);
  source.controls.set(id, { permission: 'yolo' });
  const pending = Promise.withResolvers<void>();
  t.mock.method(source.media, 'remember', () => pending.promise);
  const turn = prompt('blocked');
  await new Promise(r => setImmediate(r));
  update(false, {}, { cwd: '/another-project' });
  pending.resolve();
  await assert.rejects(turn, /项目目录已变化/);
  assert.deepEqual(writes, []);
});

test('steer rechecks the active turn permission after preparing attachments', async t => {
  const { source, id, update, writes } = pairedSource(t);
  update(true);
  const lease = source.acquire(id);
  await lease.thread.watch;
  lease.thread.live = true;
  lease.thread.history.conversation.permission = 'manual';
  source.controls.set(id, { permission: 'manual' });
  const pending = Promise.withResolvers<void>();
  t.mock.method(source.media, 'remember', () => pending.promise);
  const sent = source.write('prompt', { sessionId:id, requestId:'interrupt', mode:'steer',
    content:[{ type:'text', text:'steer' }] });
  await new Promise(r => setImmediate(r));
  lease.thread.history.conversation.permission = 'yolo';
  pending.resolve();
  await assert.rejects(sent, /下一轮/);
  assert.deepEqual(writes, []);
  lease.done();
});

test('older history pages cannot drain a second prompt, a new completed tail can', async t => {
  const { source, id, update, writes, prompt, ack } = pairedSource(t);
  update(true);
  const lease = source.acquire(id);
  await lease.thread.watch;
  lease.thread.live = true;
  const replace = (turns: ReturnType<typeof turn>[]) => {
    lease.thread.history.update(baseline(turns));
    source.flushQueue(id);
  };
  replace([turn(4, 'old', '', 'running')]);
  await prompt('first');
  await prompt('second');
  ack.resolve();
  replace([turn(4)]);
  await new Promise(r => setImmediate(r));
  update(false, {}, { completionId: '4' });
  replace([turn(3), turn(4)]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first']);
  replace([turn(3), turn(4), turn(5, 'first')]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['first', 'second']);
  lease.done();
});

test('runtime recovery drains an unsent queue once even with no open reader', async t => {
  let exit!: () => void, event!: (name:string, value?:any) => void;
  let running = true;
  const writes: string[] = [];
  const source = new SessionSource({ emit() {} }, ((notify:any, stop:any) => {
    exit = stop;
    event = notify;
    return { async call(method:string, input:any) {
      if (method === 'index') return { ...snapshot,
        devices:[{ ...snapshot.devices[0], provider:'relay', remoteId:'peer' }],
        sessions:[{ ...row, provider:'relay', sourceProvider:'codex', isRunning:running }] };
      if (method === 'send') writes.push(input.messageId);
    }, close() {} };
  }) as any);
  t.after(() => source.close());
  await source.start();
  await source.write('prompt', { sessionId: sessionId(row.id), requestId:'waiting',
    content:[{ type:'text', text:'next' }] });
  exit();
  running = false;
  await source.start();
  assert.deepEqual(writes, []);
  event('dshReady');
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['waiting']);
  exit();
  await source.start();
  event('dshReady');
  await new Promise(r => setImmediate(r));
  assert.deepEqual(writes, ['waiting']);
});
