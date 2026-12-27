import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DSHRemoteClient } from '@agento/core/dsh-remote';
import { dshHistory } from '@agento/core/dsh-history';
import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import { AgentHub } from '@agento/core/hub';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { remoteTransport } from '../src/runtime/remote-dsh.mjs';
import { once } from 'node:events';

const pause = () => new Promise(resolve => setTimeout(resolve, 100));
const e = (seq: number, type: string, data: any) => ({ type: 'event', event: { seq, type, data } });
function fixture(config: any = { name: 'test DSH', url: 'http://127.0.0.1:3333/?token=fixture' }) {
  let connections = 0, fail = false;
  const writes: any[] = [], rows = [{ sessionId: 's', updatedAt: 1000, cwd: '/tmp', projections: { values: { title: 'Test', tokenUsage: { uncachedInputTokens: 10, cacheReadTokens: 30, cacheWriteTokens: 5, outputTokens: 2 }, modelSelection: { lastUsed: { model: 'deepseek-flash' } } } } }];
  const transport: ProcessTransport = { close() {}, async write(m) {
    writes.push(m);
    const result = m.params.endpoint === 'session/list' ? { items: rows } : m.params.endpoint === 'session/modelCatalog' ? { groups: [{ id: 'ds', models: [{ id: 'model', name: 'DeepSeek' }] }] } : {};
    queueMicrotask(() => transport.onMessage?.({ id: m.id, ...(fail && m.method === 'call' ? { error: { message: 'offline' } } : { result }) }));
  } };
  const rpc = new StdioRPC(transport);
  const client = new DSHRemoteClient({ load: async () => config, save: async c => { config = c; }, uuid: () => 'watch-id', connect: async () => { connections++; return rpc; } });
  const stream = (value: any) => transport.onMessage?.({ method: 'stream', params: { id: 'watch-id', frame: { type: 'item', value } } });
  return { client, writes, stream, rows, connections: () => connections, fail: () => { fail = true; } };
}

test('DSH never starts a client unless an existing remote service is configured; keeps only previously verified rows on transient failure', async () => {
  const f = fixture(null); assert.equal(await f.client.restore(), false); assert.deepEqual(await f.client.devices(), { devices: [] }); assert.equal(f.connections(), 0);
  const g = fixture(), hub = new AgentHub({ deepseek: g.client }, () => {});
  hub.seed({ devices: [{ id: 'old', provider: 'deepseek', remoteId: 'localhost', name: 'old', status: 'online', access: 'ready', loading: false }] });
  assert.equal(hub.snapshot().devices.length, 0);
  await hub.restore(); await hub.refresh(); assert.equal(hub.snapshot().sessions.length, 1);
  assert.equal(g.connections(), 1); assert.equal(g.writes.some(w => w.params.endpoint === 'session/follow'), false);
  g.fail(); await hub.refresh();
  assert.equal(hub.snapshot().devices[0].status, 'offline');
  assert.equal(hub.snapshot().sessions[0].remoteId, 's');
  await g.client.configure(null); hub.forget('deepseek');
  assert.equal(hub.snapshot().sessions.length, 0); g.client.suspend();
});
test('DSH uses native list projections for usage, skips inherited forks, and never opens history for statistics', async () => {
  const f = fixture(); await f.client.restore(); let records: any[] = []; f.client.onUsage = r => { records = r; };
  f.rows.push({ ...f.rows[0], sessionId: 'fork', parentSessionId: 's' } as any);
  const value = await f.client.usageSummary(); assert.equal(value.sources.length, 1); assert.equal(records.length, 1);
  assert.deepEqual([records[0].input, records[0].output, records[0].cached, records[0].total, records[0].model], [45, 2, 30, 47, 'deepseek-flash']);
  assert.deepEqual(f.writes.filter(w => w.method === 'call').map(w => w.params.endpoint), ['session/list']);
  assert.equal(JSON.stringify(f.client.publicConfig).includes('token'), false); f.client.suspend();
});
test('DSH follow restores durable messages, resumes partial streaming, deduplicates chunks and replaces with committed message', async () => {
  const f = fixture(); await f.client.restore(); const frames: any[] = [], statuses: string[] = [];
  const stop = f.client.watch('d', 's', v => frames.push(v), s => statuses.push(s)); await pause();
  f.stream({ type: 'snapshot', cursor: 2, hasMore: false, records: [e(1, 'turn/start', { turn: 1 }), e(2, 'user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello' }] })], assistantStream: { activeAttempt: { attemptId: 'a', turn: 1, nextIndex: 2, stream: [{ type: 'text-delta', index: 0, text: 'Hi' }] } } });
  const chunk = { type: 'assistant-stream', frame: { type: 'chunk', attemptId: 'a', index: 2, chunk: { type: 'text-delta', index: 0, text: ' there' } } };
  f.stream(chunk); f.stream(chunk); await pause();
  assert.equal(frames.at(-1).turns[0].items.at(-1).text, 'Hi there');
  f.stream({ type: 'event', event: e(3, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'Hi there' }] } }).event });
  f.stream({ type: 'event', event: e(4, 'turn/end', { turn: 1 }).event }); await pause();
  assert.equal(frames.at(-1).turns[0].items.length, 2); assert.equal(frames.at(-1).turns[0].status, 'ended'); assert.ok(statuses.includes('已连接'));
  stop(); f.client.suspend();
});
test('DSH model selection precedes a single prompt and uncertain prompts are never retried', async () => {
  const f = fixture(); await f.client.restore();
  await f.client.send('d', 's', 'hello', 'request-id', { model: JSON.stringify(['ds', 'model']) });
  const calls = f.writes.filter(w => w.method === 'call'); assert.deepEqual(calls.map(w => w.params.endpoint), ['session/selectModel', 'session/prompt']);
  assert.equal(calls[1].params.args.request.requestId, 'request-id');
  f.fail(); await assert.rejects(f.client.send('d', 's', 'do not retry', 'two')); await pause();
  assert.equal(f.writes.filter(w => w.params.endpoint === 'session/prompt').length, 2); f.client.suspend();
});
test('DSH history hides injected context, pairs tool output and preserves a running turn', () => {
  const page = dshHistory({ cursor: 5, records: [e(1, 'turn/start', { turn: 1 }), e(2, 'user/message', { source: { kind: 'skill-catalog' }, content: 'hidden' }), e(3, 'user/message', { source: { kind: 'user' }, content: 'real' }), e(4, 'tool/call', { turn: 1, callId: 'tool', name: 'read', arguments: '{}' }), e(5, 'tool/result', { turn: 1, message: { source: { kind: 'tool', callId: 'tool' }, content: [{ type: 'tool-result', toolCallId: 'tool', content: [{ type: 'text', text: 'result' }] }] } })] });
  assert.equal(page.turns[0].items.length, 2); assert.equal(page.turns[0].items[1].output, 'result'); assert.equal(page.turns[0].status, 'running');
});

test('DSH remote client authenticates HTTP and WebSocket using the official envelopes without launching an Agent', async t => {
  const calls: any[] = [], headers: any[] = [];
  const server = createServer(async (req, res) => {
    headers.push(req.headers);
    if (req.url?.startsWith('/?token=')) { res.writeHead(303, { 'Set-Cookie': 'dsh-session=fixture; HttpOnly', Location: '/' }); res.end(); return; }
    let body = ''; for await (const c of req) body += c;
    const message = JSON.parse(body); calls.push(message);
    res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ rpcId: message.rpcId, result: { ok: true, value: { items: [] } } }));
  });
  const ws = new WebSocketServer({ server }); ws.on('connection', (socket, request) => { headers.push(request.headers); socket.on('message', raw => { const m = JSON.parse(String(raw)); calls.push(m); socket.send(JSON.stringify({ type: 'item', streamId: m.streamId, value: { type: 'snapshot', records: [], cursor: 0, hasMore: false } })); }); });
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); const port = (server.address() as any).port;
  const transport: ProcessTransport = remoteTransport();
  const rpc = new StdioRPC(transport);
  t.after(() => { rpc.close(); for (const client of ws.clients) client.terminate(); ws.close(); server.close(); });
  await rpc.rpc('configure', { url: `http://127.0.0.1:${port}/?token=fixture` });
  await rpc.rpc('call', { endpoint: 'session/list', args: { request: {} } });
  const stream = new Promise<any>(resolve => rpc.subscribe(m => { if (m.method === 'stream') resolve(m.params); }));
  await rpc.rpc('watch', { id: 'one', endpoint: 'session/follow', args: { request: { address: { kind: 'session', sessionId: 's' }, maxMessages: 30, assistantStream: true } } });
  assert.equal((await stream).frame.value.type, 'snapshot'); assert.equal(calls[0].type, 'client-request'); assert.deepEqual(calls[0].payload, { args: { request: {} } });
  assert.equal(calls[1].type, 'open'); assert.equal(calls[1].endpoint, 'session/follow'); assert.equal(headers[1].cookie, 'dsh-session=fixture'); assert.equal(headers[2].origin, `http://127.0.0.1:${port}`);
  await assert.rejects(rpc.rpc('call', {endpoint:'commands/execute',args:{line:'/anything',submittedAttachments:[]}}),/不支持/);
  await assert.rejects(rpc.rpc('call', { endpoint: 'shell/execute' }), /不支持/);
  await rpc.rpc('unwatch', { id: 'one' });
});

test('DSH 0.3 adapts only the list argument and separates workspace archives from active sessions', async () => {
  const methods: string[] = [];
  const rpc = {
    subscribeClose() {}, close() {},
    async rpc(method: string, p: any) {
      if (method === 'configure') return;
      if (method === 'archiveIndex') return { ids: ['old'] };
      methods.push(p.endpoint);
      if (p.endpoint === 'workspace/unarchiveSession') {
        assert.equal(p.args.request.sessionId, 'old');
        return { archivedSessionIds: [] };
      }
      if (p.args.request) throw Error('session/list: missing "_request"; unexpected "request"');
      assert.deepEqual(p.args._request, {});
      return { items: [{ sessionId: 'old' }, { sessionId: 'normal' }] };
    },
  };
  const client = new DSHRemoteClient({
    load: async () => ({ url: 'https://dsh.example/', name: 'dsh' }), save: async () => {},
    connect: async () => rpc as any, uuid: () => 'x',
  });
  await client.restore();
  await client.devices();
  await client.devices();
  assert.deepEqual((await client.sessions('host')).items.map(r => r.id), ['normal']);
  assert.deepEqual((await client.archivePage('host')).items.map(r => r.id), ['old']);
  await client.unarchive('host', 'old');
  assert.deepEqual(await client.archived(), []);
  assert.deepEqual(methods, ['session/list', 'session/list', 'session/list', 'workspace/unarchiveSession']);
});

test('DSH Web files detect location descriptors per connection without retrying denied reads', async t => {
  const device = 'https://dsh.example/';
  const config = { url: device, name: 'dsh' };
  const calls: any[] = [];
  let modern = true, denied = false;
  const client = new DSHRemoteClient({
    load: async () => config, save: async () => {}, uuid: () => 'id',
    connect: async () => ({
      subscribeClose() {}, close() {},
      async rpc(method: string, p: any) {
        if (method !== 'call') return;
        if (p.endpoint === 'session/list') return { items: [{ sessionId: 's', cwd: '/project' }] };
        if (!p.endpoint.startsWith('workspaceFiles/')) throw Error('Unsupported');
        calls.push(p);
        if (denied) throw Error('Access denied');
        if (modern && p.args.path)
          throw Error('args fields do not match the descriptor: missing "location"; unexpected "path"');
        return p.endpoint === 'workspaceFiles/list' ? { entries: [] } : { dataBase64: 'b2s=' };
      },
    } as any),
  });
  t.after(() => client.suspend());
  await client.restore();
  await client.devices();
  assert.equal((await client.capabilities(device, 's')).workspaceFiles, true);
  await client.directory(device, '/project/', '/project/docs', 's');
  assert.deepEqual(await client.readFile(device, 's', '/project/docs/a.txt', '/project/'), { dataBase64: 'b2s=' });
  assert.deepEqual(calls.map(c => c.args), [
    { workspaceFileScopeId: 's', path: '.' },
    { workspaceFileScopeId: 's', location: { path: '/project' } },
    { workspaceFileScopeId: 's', location: { path: '/project/docs' } },
    { workspaceFileScopeId: 's', location: { path: '/project/docs/a.txt' }, options: {} },
  ]);
  await assert.rejects(client.readFile(device, 's', '/outside', '/project'), /工作目录/);
  await assert.rejects(client.readFile(device, 's', '/project', '/project'), /工作目录/);
  assert.equal(calls.length, 4);
  await client.configure(config);
  modern = false;
  denied = true;
  await assert.rejects(client.readFile(device, 's', 'a.txt', '/project'), /Access denied/);
  assert.equal(calls.length, 5);
  denied = false;
  await client.readFile(device, 's', 'a.txt', '/project');
  assert.deepEqual(calls.at(-1).args, { workspaceFileScopeId: 's', path: 'a.txt', options: {} });
});

test('remote DSH shares one metadata socket, forwards native reading changes and marks only the observed turn', async t => {
  const calls:any[] = [];
  const server=createServer(async(req,res)=>{
    if(req.method==='GET'){res.end();return;}
    let body=''; for await (const chunk of req) body+=chunk;
    const m=JSON.parse(body);calls.push(m);
    res.end(JSON.stringify({rpcId:m.rpcId,result:{ok:true,value:{items:[{sessionId:'s',updatedAt:10}]}}}));
  });
  const ws=new WebSocketServer({server});
  const state={sessionId:'s',completedTurn:8,readTurn:6,manualUnread:false};
  let publish!:(value:any)=>void;
  ws.on('connection',socket=>socket.on('message',raw=>{
    const m=JSON.parse(String(raw));calls.push(m);
    const send=(value:any)=>socket.send(JSON.stringify({type:'item',streamId:m.streamId,value}));
    if(m.endpoint==='sessionStatus/follow'){publish=send;send({type:'baseline',items:[state]});}
    if(m.endpoint==='workspace/follow')send({type:'archived',archivedSessionIds:[]});
  }));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const url='http://127.0.0.1:'+(server.address() as any).port+'/';
  const client=new DSHRemoteClient({load:async()=>({url,name:'dsh'}),save:async()=>{},connect:async()=>new StdioRPC(remoteTransport()),uuid:()=> 'id'});
  t.after(()=>{client.suspend();for(const socket of ws.clients)socket.terminate();ws.close();server.close();});
  const updates:any[]=[];
  client.onReading=(device,id,unread)=>updates.push([device,id,unread]);
  await client.restore();await client.devices();await pause();
  assert.equal((await client.sessions(url)).items[0].unread,true);
  assert.equal(await client.setRead(url,'s',true),true);
  assert.deepEqual(calls.find(c=>c.method==='sessionStatus/mark').payload.args,{sessionId:'s',action:{type:'read',throughTurn:8}});
  publish({type:'changed',state:{...state,readTurn:8}});
  publish({type:'changed',state:{...state,sessionId:'agent-connect-loop'}});
  await pause();
  assert.deepEqual(updates,[[url,'s',true],[url,'s',false]]);
  assert.equal(ws.clients.size,1);
  assert.equal(calls.some(m=>m.endpoint==='session/follow'),false);
});

test('remote DSH uses the native turn boundary and sends real image parts on steer',async()=>{
 const f=fixture();await f.client.restore(); const frames:any[]=[];
 const stop=f.client.watch('d','s',v=>frames.push(v),()=>{});await pause();
 f.stream({type:'snapshot',cursor:77,records:[e(48,'turn/start',{turn:7}),e(49,'user/message',{content:[{type:'image',attachment:{attachmentId:'img',bytes:3,mediaType:'image/png'}}]}),e(70,'turn/end',{turn:7})]});
 assert.equal(frames.at(-1).turns[0].items[0].attachments[0].file_id,'img');
 await f.client.sessionAction('d','s','fork','dsh-turn:7');
 assert.equal(f.writes.at(-1).params.args.request.atSeq,70);
 await assert.rejects(f.client.sessionAction('d','s','fork','dsh-turn:8'),/重新加载/);
 await f.client.steer('d','s','','new',{attachments:[{id:'a',mime:'image/png',name:'a.png',data:'YWJj',size:3}]});
 const r=f.writes.at(-1).params.args.request;
 assert.equal(r.mode,'steer');assert.deepEqual(r.content,[{type:'image',mediaType:'image/png',data:'YWJj',name:'a.png'}]);
 stop();f.client.suspend();
});

test('DSH routes session permissions, skills, goals and reasoning to current native endpoints', async () => {
  const calls: any[] = [];
  let goal:any;
  let allow=true;
  const rpc:any = {
    subscribeClose(){}, close(){},
    async rpc(method:string,p:any) {
      if (method!=='call') return;
      calls.push(p);
      const {endpoint,args}=p;
      switch(endpoint) {
        case 'models/catalog':return {groups:[{id:'ds',name:'DS',models:[{id:'m',reasoning:{efforts:[{id:'high'}]}}]}]};
        case 'commands/list':return [{name:'plan',definitionId:'@deepseek-ai/dsh-plan-mode'}, {name:'compact',definitionId:'@deepseek-ai/dsh-command-compact'}];
        case 'commands/execute':return {result:{kind:'success'}};
        case 'session/create':return {sessionId:'s'};
        case 'skills/list':return {skills:[{name:'audit',description:'Audit'}]};
        case 'permissionPresets/catalog':return {options:[{name:'Read',value:'read-only'}]};
        case 'permissionPresets/set':return {currentValue:allow ? args.request.preset : 'custom'};
        case 'workspaceFiles/list':return {entries:[]};
        case 'goals/get':return goal;
        case 'goals/create':
          goal={id:'g',revision:1,objective:args.request.objective,phase:'active'};
          return {ref:{id:'g',revision:1}};
        case 'goals/pause':
          assert.deepEqual(args,{agentId:'s',ref:{id:'g',revision:1}});
          return goal={...goal,revision:2,phase:'paused'};
        case 'session/prompt':return {accepted:true};
        case 'session/selectModel':return {};
        default:throw Error('unexpected '+endpoint);
      }
    },
  };
  const client=new DSHRemoteClient({load:async()=>({url:'https://example.org/',name:'test'}),save:async()=>{},connect:async()=>rpc,uuid:()=> 'id'});
  await client.restore();
  const d='https://example.org/';
  await client.createSession(d,'/project',{permission:'read-only'});
  const caps=await client.capabilities(d,'s');
  assert.ok(caps.goal && caps.workspaceFiles && caps.plan && caps.compact);
  assert.equal(caps.permissions?.[0].id,'read-only');
  assert.deepEqual(caps.models[0].efforts,['high']);
  await client.send(d,'s','/audit code','p',{skill:caps.skills[0],model:caps.models[0].id,effort:'high',goal:'audit changes', plan:true});
  assert.equal(calls.find(p=>p.endpoint==='session/selectModel').args.request.reasoningEffort,'high');
  assert.equal(calls.at(-1).args.request.content[0].text,'/audit code');
  await client.compact(d,'s');
  assert.deepEqual(calls.filter(c=>c.endpoint==='commands/execute').map(c=>c.args.line),['/plan','/compact']);
  assert.equal((await client.native(d,'s','',{op:'pauseGoal'})).status,'paused');
  allow=false;
  await assert.rejects(client.send(d,'s','no','p2',{permission:'read-only'}),/未确认/);
  assert.equal(calls.filter(c=>c.endpoint==='session/prompt').length,1);
  await assert.rejects(client.readFile(d,'s','/elsewhere','/project'),/工作目录/);
  client.suspend();
});

test('schedule operations use the configured DSH host and native request envelope', async () => {
  const f = fixture();
  await f.client.restore();
  const id = 'http://127.0.0.1:3333/';
  await f.client.schedule(id, 'list', { limit: 20 });
  assert.deepEqual(f.writes.at(-1).params, { endpoint:'schedule/list', args:{ request:{limit:20} } });
  const before = f.writes.length;
  await assert.rejects(f.client.schedule(id+'other', 'create', {}), /连接已变化/);
  await assert.rejects(f.client.schedule(id, 'invalid', {}), /未知定时操作/);
  assert.equal(f.writes.length,before);
});
