import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient, type CodexIO } from '../src/codex';
import { ConversationPool } from '../src/conversation-pool';
import { reduceFrame, emptyConversation } from '../src/kimi';

// Local Codex app-server fake: records RPCs and answers per method.
function local(handlers: Record<string, (params: any) => any>, platformOs?: string) {
  const calls: { method: string; params: any }[] = []; const listeners = new Set<(m: any) => void>();
  const stream = {
    platformOs,
    rpc: async (method: string, params: any) => { calls.push({ method, params }); const h = handlers[method]; if (!h) throw Object.assign(new Error('Method not found'), { code: -32601 }); return h(params); },
    notify() {}, respond() {}, subscribe: (l: (m: any) => void) => { listeners.add(l); return () => listeners.delete(l); }, subscribeClose: () => () => {}, close() {},
  };
  const client = new CodexClient({ uuid: () => 'id' } as unknown as CodexIO, { available: async () => true, connect: async () => stream as any });
  return { client, calls, emit: (m: any) => { for (const l of listeners) l(m); } };
}

test('Codex reads macOS temporary screenshots through checked physical paths on the device', async () => {
  const f = local({
    'fs/getMetadata': ({path}) => ({isDirectory: !path.endsWith('.png'), isFile: path.endsWith('.png'), isSymlink: path === '/tmp'}),
    'fs/readFile': () => ({dataBase64: 'QQ=='}),
  }, 'macos');
  await f.client.readFile('localhost', 's', '/tmp/qa/repair.png', '/tmp');
  assert.deepEqual(f.calls.map(c => c.params.path), [
    '/private', '/private/tmp', '/private/tmp/qa', '/private/tmp/qa/repair.png', '/private/tmp/qa/repair.png',
  ]);
  await f.client.readSessionImage('localhost', 's', '/tmp/agent-connect/s/image.png');
  assert.deepEqual(f.calls.at(-1), {method: 'fs/readFile', params: {path: '/private/tmp/agent-connect/s/image.png'}});
  await assert.rejects(f.client.readSessionImage('localhost', 's', '/tmp/agent-connect/other/image.png'), /不属于/);
  for (const path of ['/tmp/../secret.png', '/tmp2/secret.png', '/private/tmp/secret.png'])
    await assert.rejects(f.client.readFile('localhost', 's', path, '/tmp'), /不在项目内/);
  assert.equal(f.calls.filter(c => c.method === 'fs/readFile').length, 2);
});

test('Codex lists and watches the same macOS paths that were validated', async () => {
  const f = local({
    'fs/getMetadata': ({path}) => ({isDirectory: !path.endsWith('.png')}),
    'fs/readDirectory': () => ({entries: []}),
    'fs/watch': () => ({}), 'fs/unwatch': () => ({}),
  }, 'macos');
  await f.client.directory('localhost', '/tmp', '/tmp/qa');
  assert.deepEqual(f.calls.at(-1), {method: 'fs/readDirectory', params: {path: '/private/tmp/qa'}});
  let changes = 0;
  const off = await f.client.watchFiles('localhost', '/tmp', '/tmp/qa/a.png', 'test', () => changes++, () => {});
  assert.equal(f.calls.at(-1)?.params.path, '/private/tmp/qa/a.png');
  f.emit({method: 'fs/changed', params: {watchId: 'test', changedPaths: ['/private/tmp/qa/a.png']}});
  assert.equal(changes, 1);
  await off();
});

test('Codex rejects links throughout the macOS temporary path and leaves other hosts unchanged', async () => {
  for (const link of ['/private', '/private/tmp', '/private/tmp/qa', '/private/tmp/qa/test.png']) {
    const f = local({'fs/getMetadata': ({path}) => ({isDirectory: true, isSymlink: path === link})}, 'macos');
    await assert.rejects(f.client.readFile('localhost', 's', '/tmp/qa/test.png', '/tmp'), /符号链接/);
    assert.equal(f.calls.at(-1)?.params.path, link);
  }
  for (const os of ['linux', undefined]) {
    const f = local({
      'fs/getMetadata': ({path}) => ({isFile: true, isDirectory: true, isSymlink: path === '/tmp/link'}),
      'fs/readFile': () => ({dataBase64: 'QQ=='}),
    }, os);
    await f.client.readFile('localhost', 's', '/tmp/test.png', '/tmp');
    assert.equal(f.calls.at(-1)?.params.path, '/tmp/test.png');
    await assert.rejects(f.client.readFile('localhost', 's', '/tmp/link/test.png', '/tmp'), /符号链接/);
  }
});

test('file reads follow the selected Codex device without loading a thread or crossing a link', async () => {
  const f=local({
    'fs/getMetadata':({path})=>({isFile:path.endsWith('.md'),isDirectory:!path.endsWith('.md'),isSymlink:path.endsWith('/link')}),
    'fs/readDirectory':()=>({entries:[{fileName:'a.md',isFile:true}]}),
    'fs/readFile':()=>({dataBase64:'QQ=='}),
  });
  assert.equal((await f.client.directory('localhost','/repo','/repo')).entries[0].name,'a.md');
  assert.equal((await f.client.readFile('localhost','s','/repo/a.md','/repo')).dataBase64,'QQ==');
  await assert.rejects(f.client.readFile('localhost','s','/repo/link/a.md','/repo'),/符号链接/);
  await assert.rejects(f.client.readFile('localhost','s','/repo/../a.md','/repo'));
  assert.equal(f.calls.filter(c=>c.method==='fs/readFile').length,1);
  assert.ok(f.calls.every(c=>c.method.startsWith('fs/')));
});

test('background terminals target an exact live process and never attach a writer', async () => {
  const f = local({
    'thread/backgroundTerminals/list': p=>p.cursor ? {data:[{processId:'7',itemId:'job'}]} : {data:[],nextCursor:'more'},
    'thread/backgroundTerminals/terminate': ()=>({terminated:true}),
    'thread/read': p=>({thread:{parentThreadId:p.threadId==='child'?'root':'unrelated'}}),
    'thread/turns/list': ()=>({data:[{id:'answer',items:[]}]}),
  });
  await assert.rejects(f.client.terminateTerminal('localhost','root','7','old'),/变化/);
  await f.client.terminateTerminal('localhost','root','7','job');
  assert.deepEqual(f.calls.filter(c=>c.method.endsWith('/terminate')).map(c=>c.params),[{threadId:'root',processId:'7'}]);
  await assert.rejects(f.client.childHistory('localhost','root','foreign'),/父会话/);
  assert.equal((await f.client.childHistory('localhost','root','child')).turns[0].turn_id,'answer');
  assert.ok(!f.calls.some(c=>c.method==='thread/resume' || c.method.endsWith('/clean')));
});

test('separate DSH history consumers can reopen the same anchor after loading earlier pages',async()=>{
  const f=local({
    'thread/read':()=>({thread:{}}),
    'thread/turns/list':p=>p.cursor ? {data:[{id:'old',items:[]}]} : {data:[{id:'now',items:[]}],nextCursor:'old'},
  });
  f.client.useOnDemandThreads();
  let release = () => {};
  await new Promise<void>(resolve=>{release=f.client.watch('localhost','thread',()=>{},s=>{if(s==='已连接')resolve();});});
  try {
    for (const n of [0,-1,0]) assert.equal((await f.client.older('localhost','thread','main',n)).turns.length,n===0?1:0);
    assert.equal(f.calls.filter(c=>c.method==='thread/resume').length,0);
  } finally { release(); }
});

test('revert validates the live tail and releases its Codex writer on success and failure', async t => {
  const thread = { id: 'thread', historyMode: 'paginated' };
  let reject = false;
  const f = local({
    'thread/read': () => ({ thread }),
    'thread/turns/list': () => ({ data: [{ id: 'last', status: 'completed', items: [] }] }),
    'thread/resume': () => ({ thread }),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
    'thread/revert': () => {
      if (reject) throw Object.assign(Error('unknown method'), { code: -32601 });
      return { thread };
    },
  });
  f.client.useOnDemandThreads();
  const revert = (tail = 'last') => f.client.revert('localhost', 'thread', 'first', tail);
  await assert.rejects(revert(), /不支持/);
  await new Promise<void>(resolve => {
    const stop = f.client.watch('localhost', 'thread', () => {}, s => { if (s === '已连接') resolve(); });
    t.after(stop);
  });
  assert.equal(f.client.canRevert('localhost', 'thread'), true);
  assert.equal(f.calls.some(c => c.method === 'thread/resume'), false);
  await assert.rejects(revert('stale'), /已变化/);
  assert.equal(f.calls.at(-1)?.method, 'thread/unsubscribe');
  await revert();
  assert.deepEqual(f.calls.filter(c => c.method === 'thread/revert').map(c => c.params),
    [{ threadId: 'thread', beforeTurnId: 'first' }]);
  assert.equal(f.client.holdsThread('thread'), false);
  reject = true;
  await assert.rejects(revert(), /不支持/);
  assert.equal(f.client.canRevert('localhost', 'thread'), false);
  assert.equal(f.calls.filter(c => c.method === 'thread/unsubscribe').length, 3);
  assert.equal(f.calls.some(c => c.method === 'thread/rollback' || c.method === 'turn/start'), false);
});

test('review/start, gitDiffToRemote and rollback send the documented parameters', async () => {
  const f = local({ 'review/start': () => ({ turn: { id: 't' }, reviewThreadId: 'review-thread' }), gitDiffToRemote: () => ({ sha: 'abc', diff: 'diff --git a/x b/x' }), 'thread/rollback': () => ({ thread: {} }) });
  assert.deepEqual(await f.client.review('localhost', 'thread', { type: 'baseBranch', branch: 'main' }, true), { reviewThreadId: 'review-thread' });
  assert.deepEqual(f.calls.at(-1), { method: 'review/start', params: { threadId: 'thread', target: { type: 'baseBranch', branch: 'main' }, delivery: 'detached' } });
  assert.deepEqual(await f.client.workspaceDiff('localhost', '/repo'), { sha: 'abc', diff: 'diff --git a/x b/x' });
  await f.client.rollback('localhost', 'thread', 2);
  assert.deepEqual(f.calls.at(-1), { method: 'thread/rollback', params: { threadId: 'thread', numTurns: 2 } });
  await assert.rejects(f.client.rollback('localhost', 'thread', 0), /轮数/);
});

test('steer requires the active turn and passes it as a precondition', async () => {
  const f = local({ 'turn/steer': () => ({ turnId: 'turn-1' }), 'thread/resume': () => ({}), 'thread/turns/list': () => ({ data: [{ id: 'turn-1', status: 'inProgress', items: [] }], nextCursor: null }), 'thread/goal/get': () => ({ goal: null }) });
  await assert.rejects(f.client.steer('localhost', 'thread', 'more', 'm1'), /没有正在运行/);
  await new Promise<void>(resolve => { f.client.watch('localhost', 'thread', () => {}, status => { if (status === '已连接') resolve(); }); });
  await f.client.steer('localhost', 'thread', 'more', 'm1');
  const call = f.calls.find(c => c.method === 'turn/steer')!;
  assert.equal(call.params.expectedTurnId, 'turn-1'); assert.equal(call.params.clientUserMessageId, 'm1'); assert.equal(call.params.input[0].text, 'more');
});

test('an unknown method is hidden for the rest of the connection', async () => {
  const f = local({});
  await assert.rejects(f.client.workspaceDiff('localhost', '/repo'), /不支持/);
  await assert.rejects(f.client.workspaceDiff('localhost', '/repo'), /不支持/);
  assert.equal(f.calls.filter(c => c.method === 'gitDiffToRemote').length, 1);
});

test('turn diff frames are stored per turn and replaced by later updates', () => {
  let state = reduceFrame(emptyConversation(), { type: 'turn.diff', turn_id: 't1', diff: 'a' });
  state = reduceFrame(state, { type: 'turn.diff', turn_id: 't1', diff: 'b' });
  state = reduceFrame(state, { type: 'turn.diff', turn_id: 't2', diff: 'c' });
  assert.deepEqual(state.diffs, { t1: 'b', t2: 'c' });
});

test('DSH receives Codex plan snapshots only for the selected thread without acquiring a writer', async t => {
  const f = local({
    'thread/read': () => ({ thread: { id: 'test' } }),
    'thread/turns/list': () => ({ data: [] }),
    'model/list': () => ({ data: [] }),
  });
  f.client.useOnDemandThreads();
  const pool = new ConversationPool(() => {});
  t.after(() => { pool.closeAll(); f.client.suspend(); });
  const entry = await pool.ready(pool.open('test', f.client, 'localhost', 'test', '/'), 1000);
  const sendPlan = (threadId: string, plan: unknown[]) => f.emit({
    method: 'turn/plan/updated', params: { threadId, turnId: 'turn', plan },
  });
  const steps = [{ step: 'Verify', status: 'inProgress' }, { step: 'Ship', status: 'pending' }];
  sendPlan('test', steps);
  sendPlan('other', []);
  assert.deepEqual(entry.conversation.plan, steps);
  sendPlan('test', [{ step: 'Verify', status: 'completed' }]);
  assert.deepEqual(entry.conversation.plan, [{ step: 'Verify', status: 'completed' }]);
  sendPlan('test', []);
  assert.deepEqual(entry.conversation.plan, []);
  assert.equal(f.calls.some(c => c.method === 'thread/resume'), false);
});

test('DSH reads history without a writer, shares model queries and retries a busy thread only on send', async (t) => {
  let busy = true;
  const f = local({
    'thread/read': () => ({ thread: { model: 'example', updatedAt: 5 } }),
    'thread/turns/list': () => ({ data: [{ id: 'old', status: 'completed', items: [] }] }),
    'model/list': () => ({ data: [{ model: 'example' }] }),
    'thread/resume': () => {
      if (busy) throw Object.assign(Error('thread test already has an active writer'), { code: -32600 });
      return {};
    },
    'turn/start': () => ({}),
    'thread/unsubscribe': () => ({}),
  });
  f.client.useOnDemandThreads();
  t.after(() => f.client.suspend());
  const frames: any[] = [];
  await new Promise<void>((resolve) => {
    const stop = f.client.watch('localhost', 'test', frame => frames.push(frame), status => {
      if (status === '已连接') resolve();
    });
    t.after(stop);
  });
  const caps = await Promise.all(['test', 'other'].map(id => f.client.capabilities('localhost', id, '/')));
  assert.equal(caps[1].models[0].id, 'example');
  assert.deepEqual(f.calls.map(c => c.method).sort(), ['model/list', 'thread/read', 'thread/turns/list']);
  assert.equal(frames.find(frame => frame.type === 'turns').turns[0].turn_id, 'old');
  assert.equal(frames.find(frame => frame.type === 'model').model, 'example');
  assert.equal(f.client.holdsThread('test'), false);
  const send = () => f.client.send('localhost', 'test', 'hello', 'm');
  await assert.rejects(send(), /消息尚未发送/);
  assert.equal(f.client.holdsThread('test'), false);
  assert.equal(f.calls.some(c => c.method === 'turn/start'), false);
  busy = false;
  await send();
  await assert.rejects(send(), /仍在运行/);
  assert.equal(f.client.holdsThread('test'), true);
  f.emit({ method: 'turn/completed', params: { threadId: 'test', turn: { id: '1', status: 'completed' } } });
  await send();
  f.emit({ method: 'turn/completed', params: { threadId: 'test', turn: { id: '2', status: 'completed' } } });
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(f.client.holdsThread('test'), false);
  assert.deepEqual(f.calls.slice(3).map(c => c.method), ['thread/resume', 'thread/resume', 'turn/start', 'turn/start', 'thread/unsubscribe']);
});

test('a fresh Codex thread accepts attachments before the model catalog arrives', async t => {
  let finish!: (page: unknown) => void;
  const catalog = new Promise(resolve => { finish = resolve; });
  const f = local({
    'thread/start': () => ({ thread: { id: 'new' } }),
    'thread/unsubscribe': () => ({}),
    'model/list': () => catalog,
  });
  f.client.useOnDemandThreads();
  const pool = new ConversationPool(() => {});
  t.after(() => { pool.closeAll(); f.client.suspend(); });
  await f.client.createSession('localhost', '/');
  const entry = await pool.ready(pool.open('new', f.client, 'localhost', 'new', '/'), 1000);
  assert.equal(entry.capabilities.models.length, 0);
  assert.equal(entry.capabilities.images, true);
  assert.equal(entry.capabilities.files, true);
  assert.equal(entry.capabilities.binaryFiles, true);
  finish({ data: [{ model: 'x' }] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(entry.capabilities.models[0]?.id, 'x');
  assert.equal(entry.capabilities.images, true);
  assert.equal(f.calls.filter(c => c.method === 'model/list').length, 1);
  assert.equal(f.calls.some(c => c.method === 'thread/resume'), false);
});

test('DSH releases implicit subscriptions for forks and new threads even when completion precedes the reply', async (t) => {
  const f = local({
    'thread/start': () => ({ thread: { id: 'new' } }),
    'thread/fork': () => ({ thread: { id: 'child' } }),
    'turn/start': ({ threadId }) => {
      f.emit({ method: 'turn/completed', params: { threadId } });
      return {};
    },
    'thread/unsubscribe': () => ({}),
  });
  f.client.useOnDemandThreads();
  t.after(() => f.client.suspend());
  await f.client.sessionAction('localhost', 'source', 'fork');
  await f.client.createSession('localhost', '/');
  await f.client.send('localhost', 'new', 'first', '1');
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.deepEqual(f.calls.filter(c => c.method === 'thread/unsubscribe').map(c => c.params.threadId), ['child', 'new']);
  assert.equal(f.calls.some(c => c.method === 'thread/resume'), false);
});

test('DSH refreshes external changes once without resuming and stops on unwatch', async (t) => {
  let updatedAt = 1;
  const f = local({
    'thread/list': () => ({ data: [{ id: 'test', updatedAt }] }),
    'thread/read': () => ({ thread: { updatedAt } }),
    'thread/turns/list': () => ({ data: [{ id: String(updatedAt), status: 'completed' }] }),
  });
  f.client.useOnDemandThreads();
  t.after(() => f.client.suspend());
  let state = emptyConversation();
  const stop = f.client.watch('localhost', 'test', frame => { state = reduceFrame(state, frame); }, () => {});
  await new Promise(resolve => setTimeout(resolve, 0));
  updatedAt++;
  await f.client.sessions('localhost');
  await f.client.sessions('localhost');
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.deepEqual(state.turns.map(turn => turn.turn_id), ['1', '2']);
  updatedAt++;
  await f.client.sessions('localhost');
  stop();
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.equal(f.calls.filter(c => c.method === 'thread/turns/list').length, 2);
  assert.equal(f.calls.some(c => c.method === 'thread/resume'), false);
});

test('DSH separates writers, approvals and active turns on two hosts with the same thread ID', async t => {
  const hosts = ['left', 'right'].map(() => {
    const listeners = new Set<(m: any) => void>(), answers: any[] = [];
    const calls: any[] = [];
    const stream = {
      rpc: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === 'thread/turns/list') return { data: [] };
        return {};
      },
      subscribe: (listener: (m: any) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
      subscribeClose: () => () => {}, close() {}, notify() {},
      respond: (id: number, answer: unknown) => answers.push({ id, answer }),
    };
    return { answers, stream, calls, emit: (m: any) => { for (const l of listeners) l(m); } };
  });
  let next = 0;
  const client = new CodexClient({} as CodexIO, { available: async () => true, connect: async () => hosts[next++].stream as any });
  client.useOnDemandThreads();
  t.after(() => client.suspend());
  const devices = ['left', 'right'];
  for (const [index, device] of devices.entries()) {
    await new Promise<void>(resolve => {
      const stop = client.watch(device, 'copy', () => {}, status => { if (status === '已连接') resolve(); });
      t.after(stop);
    });
    await client.send(device, 'copy', 'hello', 'message-' + index);
    hosts[index].emit({ method: 'turn/started', params: { threadId: 'copy', turn: { id: device, status: 'inProgress', items: [] } } });
    hosts[index].emit({ method: 'item/commandExecution/requestApproval', id: 1, params: { threadId: 'copy', command: 'echo test' } });
  }
  await client.answer('left', 'copy', '1', { decision: 'declined' });
  assert.equal(hosts[0].answers.length, 1);
  assert.equal(hosts[1].answers.length, 0);
  await client.answer('right', 'copy', '1', { decision: 'declined' });
  assert.equal(hosts[1].answers.length, 1);
  await client.abort('left', 'copy');
  assert.equal(hosts[0].calls.at(-1)?.params.turnId, 'left');
  hosts[0].emit({ method: 'turn/completed', params: { threadId: 'copy', turn: { id: 'left', status: 'completed', items: [] } } });
  await new Promise(resolve => setTimeout(resolve, 600));
  assert.equal(client.holdsThread('copy', 'left'), false);
  assert.equal(client.holdsThread('copy', 'right'), true);
  assert.equal(hosts[0].calls.at(-1)?.method, 'thread/unsubscribe');
  assert.equal(hosts[1].calls.at(-1)?.method, 'turn/start');
});

test('DSH scopes immediate unloading to every writer and preserves local dispatch settings', async t => {
  const f = local({
    'thread/start': () => ({ thread: { id: 'new' } }),
    'thread/fork': () => ({ thread: { id: 'copy' } }),
    'thread/resume': () => ({}),
    'turn/start': () => ({}),
    'thread/unsubscribe': () => ({ status: 'unsubscribed' }),
  });
  f.client.useOnDemandThreads();
  t.after(() => f.client.suspend());
  const servers = [{ name: 'test', type: 'http' as const, url: 'http://127.0.0.1:3333', headers: [] }];
  await f.client.createSession('localhost', '/', { mcpServers: servers });
  await f.client.sessionAction('localhost', 'source', 'fork');
  await f.client.send('localhost', 'existing', 'hello', 'm');
  const writes = f.calls.filter(c => ['thread/start', 'thread/resume', 'thread/fork'].includes(c.method));
  assert.equal(writes.length, 3);
  for (const call of writes) assert.equal(call.params.config.thread_unload_delay_secs, 0);
  assert.equal(writes[0].params.config.mcp_servers.test.url, servers[0].url);
  assert.ok(writes[0].params.developerInstructions);
  assert.equal(writes[2].params.developerInstructions, undefined);
  await f.client.releaseIdleThreads();
  assert.deepEqual(f.calls.filter(c => c.method === 'thread/unsubscribe').map(c => c.params.threadId).sort(), ['copy', 'new']);
  assert.ok(f.client.holdsThread('existing'));
  f.emit({ method: 'thread/status/changed', params: { threadId: 'existing', status: { type: 'idle' } } });
  await Promise.all([f.client.releaseIdleThreads(), f.client.releaseIdleThreads()]);
  assert.equal(f.client.holdsThread('existing'), false);
  assert.equal(f.calls.filter(c => c.method === 'thread/unsubscribe' && c.params.threadId === 'existing').length, 1);
});

test('archived Codex pages and restore use only metadata RPCs and exclude children', async () => {
  const { client, calls } = local({
    'thread/list': p => {
      assert.equal(p.archived, true);
      return { data: [{ id: 'child', parentThreadId: 'a' }, { id: p.cursor ? 'b' : 'a', name: 'old' }], nextCursor: p.cursor ? undefined : 'next' };
    },
    'thread/unarchive': p => ({ thread: { id: p.threadId, name: 'restored' } }),
  });
  const page = await client.archivePage('localhost');
  assert.deepEqual(page.items.map((t: { id: string }) => t.id), ['a']);
  assert.equal((await client.archivePage('localhost', page.next_page_token)).items[0].id, 'b');
  assert.equal((await client.unarchive('localhost', 'a')).title, 'restored');
  assert.deepEqual(calls.map(c => c.method), ['thread/list', 'thread/list', 'thread/unarchive']);
});

test('cached turns before a sliding Codex page do not strand its older cursor', async () => {
  const data = (ns:number[]) => ns.map(n=>({id:String(n),status:'completed',items:[]}));
  const f = local({
    'thread/read':()=>({thread:{}}),
    'thread/turns/list':p=>p.cursor ? {data:data([3,2,1])} : {data:data([5,4]),nextCursor:'older'},
  });
  f.client.useOnDemandThreads();
  let stop=()=>{};
  let c=reduceFrame(emptyConversation(),{type:'turns',turns:data([2,3,4]).map((t,ordinal)=>({turn_id:t.id,ordinal,items:[]})),has_more:true});
  await new Promise<void>(resolve=>{stop=f.client.watch('localhost','thread',frame=>{c=reduceFrame(c,frame);},s=>{if(s==='已连接')resolve();});});
  try {
    assert.deepEqual(c.turns.map(t=>t.turn_id),['2','3','4','5']);
    const older=await f.client.older('localhost','thread','main',c.turns[0].ordinal);
    assert.deepEqual(older.turns.map(t=>t.turn_id),['1']);
    assert.equal(older.has_more,false);
    assert.equal(f.calls.some(c=>c.method==='thread/resume'),false);
  } finally {stop();}
});

test('turns that arrive while the first Codex page is in flight survive without replaying persisted deltas', async () => {
  let respond!:(page:any)=>void;
  let started!:()=>void;
  const reading=new Promise<void>(r=>{started=r;});
  const f=local({'thread/read':()=>({thread:{}}),'thread/turns/list':()=>new Promise(resolve=>{respond=resolve;started();})});
  f.client.useOnDemandThreads();
  let c=emptyConversation(), stop=()=>{};
  const connected=new Promise<void>(resolve=>{stop=f.client.watch('localhost','thread',frame=>{c=reduceFrame(c,frame);},s=>{if(s==='已连接')resolve();});});
  try {
    await reading;
    const notify=(method:string,p:any)=>f.emit({method,params:{threadId:'thread',...p}});
    for (const id of ['persisted','absent']) {
      notify('turn/started',{turn:{id,status:'inProgress',items:[]}});
      notify('item/started',{turnId:id,item:{type:'agentMessage',id:'answer',text:''}});
      notify('item/agentMessage/delta',{turnId:id,itemId:'answer',delta:'visible'});
      notify('turn/completed',{turn:{id,status:'interrupted',items:[]}});
    }
    respond({data:[{id:'persisted',status:'interrupted',items:[{type:'agentMessage',id:'answer',text:'visible'}]}]});
    await connected;
    assert.deepEqual(c.turns.map(t=>[t.turn_id,t.items[0]?.text,t.outcome]),[['persisted','visible','interrupted'],['absent','visible','interrupted']]);
  } finally {stop();}
});

test('only the newest Codex turn may receive a steer or interrupt after reconnect', async t => {
  const f = local({
    'thread/resume': () => ({}),
    'thread/turns/list': () => ({ data: ['latest', 'stale'].map(id => ({ id, status: 'inProgress', items: [] })) }),
    'turn/steer': () => ({}), 'turn/interrupt': () => ({}),
  });
  await new Promise<void>(resolve => t.after(f.client.watch('localhost', 'thread', () => {}, s => {
    if (s === '已连接') resolve();
  })));
  await f.client.steer('localhost', 'thread', 'hello', 'm1');
  await f.client.abort('localhost', 'thread');
  assert.equal(f.calls.find(c => c.method === 'turn/steer')!.params.expectedTurnId, 'latest');
  assert.equal(f.calls.find(c => c.method === 'turn/interrupt')!.params.turnId, 'latest');
  await assert.rejects(f.client.steer('localhost', 'thread', 'reply', 'm2', { replyTurnId: 'stale' }), { code: 'turn-inactive' });
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 1);
});

test('explicit Codex mismatch verifies the same thread and retries once with the original input', async t => {
  let id = 'old';
  const f = local({
    'thread/resume': () => ({}),
    'thread/turns/list': ({threadId}) => {
      assert.equal(threadId, 'thread');
      return { data: [{ id, status: 'inProgress', items: [] }] };
    },
    'turn/steer': p => {
      if (p.expectedTurnId === 'old') {
        id = 'new';
        throw Error('expected active turn id `old` but found `new` (gateway/internal)');
      }
      return { turnId: id };
    },
  });
  await new Promise<void>(resolve => t.after(f.client.watch('localhost', 'thread', () => {}, s => {
    if (s === '已连接') resolve();
  })));
  await f.client.steer('localhost', 'thread', 'hello', 'm1');
  const writes = f.calls.filter(c => c.method === 'turn/steer');
  assert.deepEqual(writes.map(c => c.params.expectedTurnId), ['old', 'new']);
  assert.deepEqual(writes[1].params, { ...writes[0].params, expectedTurnId: 'new' });
  assert.equal(f.calls.filter(c => c.method === 'thread/resume').length, 1);
});

test('Codex never replays a timeout, an expired question, a completed turn or a second mismatch', async t => {
  for (const reason of ['timeout', 'question', 'completed', 'again']) {
    let n = 0;
    const f = local({
      'thread/resume': () => ({}),
      'thread/turns/list': () => ({ data: [{ id: n ? 'new' : 'old', status: n && reason === 'completed' ? 'completed' : 'inProgress', items: [] }] }),
      'turn/steer': () => {
        n++;
        throw Error(reason === 'timeout' ? 'timeout' : 'expected active turn id `old` but found `new`');
      },
    });
    await new Promise<void>(resolve => t.after(f.client.watch('localhost', 'thread', () => {}, s => {
      if (s === '已连接') resolve();
    })));
    const send = f.client.steer('localhost', 'thread', 'hello', 'm1', reason === 'question' ? { replyTurnId: 'old' } : {});
    if (reason === 'timeout') await assert.rejects(send, /timeout/);
    else await assert.rejects(send, { code: 'turn-inactive' });
    assert.equal(n, reason === 'again' ? 2 : 1);
  }
});

test('Codex image reads outside the project are confined to the selected session on the origin device', async () => {
  const f = local({
    'fs/getMetadata': ({path}) => ({isDirectory: !path.endsWith('.png'),isFile:path.endsWith('.png'), isSymlink:path.endsWith('/link')}),
    'fs/readFile': () => ({dataBase64:'QQ=='}),
  });
  const read = (path:string) => f.client.readSessionImage('localhost','thread',path);
  assert.equal((await read('/private/tmp/agent-connect/thread/nonce/view.png')).dataBase64, 'QQ==');
  for (const path of ['/private/tmp/agent-connect/another/nonce/view.png','/tmp/other.png',
    '/tmp/agent-connect/thread/../other/file.png','/tmp/agent-connect/thread/link/file.png',
    '/private/tmp/agent-connect/thread/nonce/secret.txt']) await assert.rejects(read(path));
  assert.equal(f.calls.filter(c=>c.method==='fs/readFile').length,1);
  assert.ok(f.calls.every(c=>c.method.startsWith('fs/')));
});

test('Codex shares all model pages across warmup, new sessions and capability discovery', async () => {
  const f = local({
    'model/list': ({ cursor }) => cursor
      ? { data: [{ model: 'b', isDefault: true }, { model: 'hidden', hidden: true }] }
      : { data: [{ model: 'a' }], nextCursor: 'more' },
  });
  f.client.useOnDemandThreads();
  const [options, caps] = await Promise.all([f.client.deviceOptions('localhost'), f.client.capabilities('localhost', 's', '/repo')]);
  assert.deepEqual(options.models.map(m => m.id), ['a', 'b']);
  assert.deepEqual(options.models, caps.models);
  assert.equal(options.defaults?.model, 'b');
  assert.deepEqual(f.calls.map(c => c.method), ['model/list', 'model/list']);
});

test('Codex filters project access without claiming a conversation, and caches only the same project', async t => {
  const f = local({
    'permissionProfile/list': ({ cwd }) => ({ data: [
      { id: ':read-only', allowed: true }, { id: ':workspace', allowed: cwd === '/work' },
      { id: ':danger-full-access', allowed: false }, { id: 'other', allowed: true },
    ] }),
  });
  t.after(() => f.client.suspend());
  const read = (cwd: string) => f.client.workspacePermissions('localhost', cwd).then(rows => rows.map(p => p.id));
  const [a, b] = await Promise.all([read('/work'), read('/work')]);
  assert.deepEqual(a, ['read-only', 'workspace-write']);
  assert.deepEqual(b, a);
  assert.deepEqual(await read('/limited'), ['read-only']);
  assert.deepEqual(f.calls.map(c => c.method), ['permissionProfile/list', 'permissionProfile/list']);
});

test('new and resumed Codex conversations set both sandbox and approval before prompting', async t => {
  const f = local({
    'thread/start': () => ({ thread: { id: 'fresh' }, approvalPolicy: 'never', sandbox: { type: 'readOnly' } }),
    'thread/resume': () => ({}),
    'turn/start': () => ({ turn: { id: 't' } }),
    'thread/unsubscribe': () => ({}),
  });
  f.client.useOnDemandThreads();
  t.after(() => f.client.suspend());
  const modes = await f.client.workspacePermissions('localhost', '/repo');
  assert.deepEqual(modes.map(p => p.id), ['read-only', 'workspace-write', 'full-access']);
  await f.client.createSession('localhost', '/repo', { permission: 'read-only' });
  const first = f.calls.find(c => c.method === 'thread/start')!.params;
  assert.deepEqual([first.sandbox, first.approvalPolicy], ['read-only', 'never']);
  await f.client.send('localhost', 'fresh', 'first', 'm0', { permission: 'read-only' });
  assert.equal(f.calls.at(-1)?.params.sandboxPolicy.type, 'readOnly');
  for (const [permission, sandbox, type, approval] of [
    ['full-access', 'danger-full-access', 'dangerFullAccess', 'never'],
    ['workspace-write', 'workspace-write', 'workspaceWrite', 'on-request'],
    ['read-only', 'read-only', 'readOnly', 'never'],
  ]) {
    await f.client.send('localhost', permission, 'hello', permission, { permission });
    const [resume, turn] = f.calls.slice(-2);
    assert.equal(resume.method, 'thread/resume');
    assert.deepEqual([resume.params.sandbox, resume.params.approvalPolicy], [sandbox, approval]);
    assert.equal(turn.method, 'turn/start');
    assert.deepEqual([turn.params.sandboxPolicy.type, turn.params.approvalPolicy], [type, approval]);
    if (permission !== 'full-access') assert.equal(turn.params.sandboxPolicy.networkAccess, false);
  }
  await assert.rejects(f.client.createSession('localhost', '/repo', { permission: 'auto' }), /权限/);
});

test('multi-project roots reach the Codex runtime and additional write grants never leak to the next thread',async()=>{
  const roots=['/work/app','/work/lib'];
  const f=local({
    'thread/start':(p:any)=>({thread:{id:'new',cwd:p.cwd},runtimeWorkspaceRoots:p.runtimeWorkspaceRoots}),
    'thread/resume':(p:any)=>({thread:{id:p.threadId},runtimeWorkspaceRoots:p.runtimeWorkspaceRoots}),
    'turn/start':()=>({turn:{id:'turn'}}),'thread/unsubscribe':()=>({}),
  });
  await f.client.createSession('localhost',roots[0],{workspaceRoots:roots});
  for(const id of ['new','other'])
    await f.client.send('localhost',id,'hi','id',{permission:'workspace-write',...(id==='new'&&{workspaceRoots:roots})});
  const turns=f.calls.filter(c=>c.method==='turn/start').map(c=>c.params);
  assert.deepEqual(turns[0].runtimeWorkspaceRoots,roots);
  assert.deepEqual(turns[0].sandboxPolicy.writableRoots,[roots[1]]);
  assert.deepEqual(turns[1].sandboxPolicy.writableRoots,[]);
  const old=local({'thread/start':()=>({thread:{id:'old'}}),'thread/unsubscribe':()=>({})});
  await assert.rejects(old.client.createSession('localhost',roots[0],{workspaceRoots:roots}),/未确认/);
  assert.equal(old.calls.at(-1)?.method,'thread/unsubscribe');
});

test('Codex binds named projects, reuses only the same roots, and rejects a stale selection', async()=>{
  const workspaceRoots=['/src','/doc'], workspaceName='Reader', projects:any[]=[];
  const f=local({
    'project/list':()=>({data:projects}),
    'project/create':(p:any)=>{const project={...p,id:'project-a'};projects.push(project);return {project}},
    'thread/start':(p:any)=>({thread:{id:'t',projectId:p.projectId,cwd:p.cwd},runtimeWorkspaceRoots:p.runtimeWorkspaceRoots}),
  });
  for(const workspaceId of [undefined,'project-a',undefined])
    await f.client.createSession('localhost','/src',{workspaceRoots,workspaceName,workspaceId});
  assert.equal(projects.length,1);
  assert.deepEqual(projects[0].roots,[{path:'/src'},{path:'/doc'}]);
  assert.equal(projects[0].name,workspaceName);
  assert.equal(f.calls.filter(c=>c.method==='thread/start'&&c.params.projectId==='project-a').length,3);
  projects[0].roots.pop();
  await assert.rejects(f.client.createSession('localhost','/src',{workspaceRoots,workspaceName,workspaceId:'project-a'}),/已变更/);
  assert.equal(projects.length,1);
});

test('a desktop joining a local reader follows a silent external start and detaches without taking the writer', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let active=false;
  const f = local({
    'thread/read': () => ({thread:{updatedAt:1}}),
    'thread/turns/list': () => ({data:[{id:'test-turn',status:active?'inProgress':'completed',items:[]}]}),
  });
  f.client.useOnDemandThreads();
  t.after(()=>f.client.suspend());
  const statuses:string[]=[];
  const stop=f.client.watch('localhost','test',f=>{
    if(f.type==='turns')statuses.push(f.turns.at(-1).status);
  },()=>{});
  t.after(stop);
  const advance = async (ms:number) => {
    t.mock.timers.tick(ms);
    await new Promise(resolve=>setImmediate(resolve));
  };
  await advance(0);
  const first=f.client.followExternal('localhost','test');
  const second=f.client.followExternal('localhost','test');
  first(); first();
  active=true;
  await advance(8000);
  second();
  active=false;
  await advance(3000);
  await advance(10000);
  assert.deepEqual(statuses,['ended','running','ended']);
  assert.equal(f.calls.some(c=>c.method==='thread/resume'),false);
});

test('an unloaded Codex writer rejects steering without losing a queued follow-up or repeating a confirmed send', async t => {
  let clientId = 'another';
  const f = local({
    'thread/turns/list': () => ({ data: [{ id: 'turn', status: 'inProgress', items: [{ type: 'userMessage', id: 'q', clientId }] }] }),
    'turn/steer': () => { throw Object.assign(Error('thread not found: thread'), { code: -32600 }); },
  });
  f.client.useOnDemandThreads();
  await new Promise<void>(resolve => t.after(f.client.watch('localhost', 'thread', () => {}, s => {
    if (s === '已连接') resolve();
  })));
  await assert.rejects(f.client.steer('localhost', 'thread', 'more', 'req'), { code: 'turn-inactive' });
  clientId = 'sent';
  await f.client.steer('localhost', 'thread', 'more', 'sent');
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 2);
  assert.ok(!f.calls.some(c => c.method === 'thread/resume' || c.method === 'turn/start'));
});

test('only an explicit unloaded turn/start for this thread can reattach once, preserving the submission ID', async t => {
  for (const reason of ['unloaded', 'already-sent', 'timeout', 'other', 'history-failed', 'twice']) {
    const writes: string[] = [];
    const f = local({
      'thread/resume': () => ({}),
      'thread/turns/list': () => {
        if (reason === 'history-failed') throw Error('unavailable');
        return { data: [{ id: 'last', status: 'completed', items: [{ type: 'userMessage', clientId: reason === 'already-sent' ? 'req' : 'old' }] }] };
      },
      'turn/start': p => {
        writes.push(p.clientUserMessageId);
        if (reason === 'timeout') throw Error('timeout');
        if (writes.length === 1 || reason === 'twice')
          throw Object.assign(Error('thread not found: ' + (reason === 'other' ? 'another' : 'thread')), { code: -32600 });
        return { turn: { id: 'new' } };
      },
    });
    f.client.useOnDemandThreads();
    t.after(() => f.client.suspend());
    const send = f.client.send('localhost', 'thread', 'hello', 'req');
    if (reason === 'already-sent') {
      assert.equal((await send).turn.id, 'last');
      assert.equal(f.client.holdsThread('thread'), false);
    } else if (reason === 'unloaded') assert.equal((await send).turn.id, 'new');
    else await assert.rejects(send);
    assert.deepEqual(writes, reason === 'unloaded' || reason === 'twice' ? ['req', 'req'] : ['req']);
    assert.equal(f.calls.filter(c => c.method === 'thread/resume').length, writes.length);
  }
});

test('desktop Codex steering uses only the paired owner of the same local rollout and turn', async t => {
  const id = 'thread', path = '/home/.codex/sessions/thread.jsonl';
  const live = { id: 'turn', status: 'inProgress', items: [] };
  let attempts = 0, verified = 'turn', rejected = true;
  const f = local({
    'thread/read': () => ({ thread: { id, path, status: { type: 'notLoaded' } } }),
    'thread/turns/list': () => ({ data: [live] }),
    'turn/steer': () => {
      if (!rejected) throw Error('timeout');
      throw Object.assign(Error('thread not found: thread'), { code: -32600 });
    },
  });
  const stream = await (f.client as any).stream('localhost');
  stream.codexHome = '/home/.codex';
  (f.client as any).local.activity = {read: async () => ({turn:verified,offset:10})};
  f.client.useOnDemandThreads();
  await new Promise<void>(resolve => t.after(f.client.watch('localhost',id,()=>{},s=>{
    if(s==='已连接')resolve();
  })));
  f.client.pairedWriter = async (home, file, thread, turn) => {
    assert.deepEqual([home,file,thread,turn],['/home/.codex',path,id,live.id]);
    return { rpc: async (method:string, p:any) => {
      assert.equal(method,'turn/steer');
      assert.equal(p.expectedTurnId,'turn');
      assert.equal(p.clientUserMessageId,'answer');
      attempts++;
      return {turnId:'turn'};
    }} as any;
  };
  const send=()=>f.client.steer('localhost',id,'response','answer',{replyTurnId:'turn'});
  await send();
  verified='other';
  await assert.rejects(send(),/回答未发送/);
  rejected=false;
  verified='turn';
  await assert.rejects(send(),/timeout/);
  assert.equal(attempts,1);
  assert.ok(!f.calls.some(c=>c.method==='thread/resume'||c.method==='turn/start'));
});

test('Codex writer search cannot select a different device, file, turn or idle process', async () => {
  let status='active', turn='t';
  const f=local({
    'thread/read':()=>({thread:{id:'s',path:'path',status:{type:status}}}),
    'thread/turns/list':()=>({data:[{id:turn,status:'inProgress'}]}),
  });
  const client=f.client as any;
  const rpc=await client.stream('localhost');
  rpc.codexHome='home';
  const lookup=()=>f.client.runningWriter('localhost','home','path','s','t');
  assert.equal(await lookup(),undefined);
  client.sameHost.add('localhost');
  assert.equal(await lookup(),undefined);
  client.deviceAccess.set('localhost','paired');
  assert.equal(await lookup(),rpc);
  assert.equal(await f.client.runningWriter('localhost','home','elsewhere','s','t'),undefined);
  assert.equal(await f.client.runningWriter('localhost','elsewhere','path','s','t'),undefined);
  status='notLoaded';assert.equal(await lookup(),undefined);
  status='active';turn='next';assert.equal(await lookup(),undefined);
  assert.ok(f.calls.every(c=>['thread/read','thread/turns/list'].includes(c.method)));
});
