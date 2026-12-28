// Local end-to-end test: real Go relay + production host/mobile transports,
// with deterministic Agent adapters. Never reads user accounts or runs tools.
import assert from 'node:assert/strict';
import { Board } from '../apps/dsh-connect-agent/src/store.mjs';
import { agentApi as sharedApi, manageApi } from '../apps/dsh-connect-agent/src/agent-api.mjs';
import { streamAgentApi } from '../apps/dsh-plugin/src/runtime/agent-ingress';
import { boardAutomation } from '../apps/dsh-connect-agent/src/config.mjs';
import { configure } from '../apps/dsh-connect-agent/src/automation.mjs';
import { onThisHost } from '../apps/dsh-plugin/src/management.mjs';
import { localAgentIDs } from '@agento/core/local-launch';
import {DesktopAgent,DesktopHost} from '../apps/dsh-plugin/src/runtime/desktop';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import { RelayHost, type RelayHostState } from '@agento/transport/host';
import { RelayMobile, type MobileState } from '@agento/transport/mobile';
import { parsePairingLink, setTestRelay, type MobileCredentials, type RelaySocket } from '@agento/transport/protocol';
import { RelayWorkspace, shareConversations } from '@agento/transport/workspace';
import { AgentHub, type HubAdapter } from '@agento/core/hub';
import { noCapabilities, type ChatAgent } from '@agento/core/agent';
import type { Frame, Session, Turn } from '@agento/core/kimi';

let answered = '';
const demos: (() => Promise<void>)[] = [];
const waitFor = async (check: () => boolean, label: string) => { const end = Date.now() + 15000; while (!check()) { if (Date.now() > end) throw new Error('Timed out: ' + label); await new Promise(resolve => setTimeout(resolve, 25)); } };
function agent(name: string): ChatAgent & HubAdapter {
  const initial = (id: string): Turn[] => [{ turn_id: 'initial', ordinal: 0, status: 'completed', items: [
    { item_id: 'user', type: 'user_message', text: '查看今天的项目进度，并确认下一步。' },
    { item_id: 'assistant', type: 'assistant_message', text: `${name} 本地联调会话：设备、历史和实时消息已通过 Go 中转连接。\n\n- 查看完整历史\n- 在手机继续对话\n- 在手机处理审批`, provider: name.toLowerCase() },
    { item_id: 'tool', type: 'tool_call', name: '测试工具输出', input_text: 'fixture only', output: '不会执行任何本机命令。', status: 'completed' },
  ] }];
  const sessions: Session[] = [{ id: 'demo', title: name + ' 项目进度', cwd: '/demo/project', updated_at: new Date().toISOString(), last_prompt: '查看项目进度，继续你的工作' }];
  const data = new Map<string, Turn[]>([['demo', initial('demo')]]), listeners = new Map<string, (frame: Frame) => void>();
  const emit = (id: string, frame: Frame) => listeners.get(id)?.({ session_id: id, ...frame });
  // Preview only: SIGUSR2 streams a long reply with tool steps into the demo conversation.
  demos.push(async () => {
    const turns = data.get('demo')!, id = 'demo-' + Date.now(), turn: Turn = { turn_id: id, ordinal: turns.length, status: 'running', items: [{ item_id: 'u-' + id, type: 'user_message', text: '帮我检查一下构建，并总结改动。' }] };
    turns.push(turn); emit('demo', { type: 'turn.started', turn });
    // Frames carry copies, as they would after crossing a real Agent connection.
    const tool = { item_id: 't-' + id, type: 'tool_call', name: 'Bash', status: 'running', input: { command: 'npm test' } };
    turn.items.push(tool); emit('demo', { type: 'item.started', turn_id: id, item: { ...tool } });
    await new Promise(r => setTimeout(r, 900)); Object.assign(tool, { status: 'ended', output: '# tests 132\n# pass 132\n# fail 0' }); emit('demo', { type: 'item.ended', turn_id: id, item: { ...tool } });
    const reply = { item_id: 'r-' + id, type: 'assistant_message', text: '' }; turn.items.push(reply); emit('demo', { type: 'item.started', turn_id: id, item: { ...reply } });
    const body = '## 构建结果\n\n全部 **132** 项测试通过，类型检查与 lint 无错误。\n\n| 项目 | 状态 |\n| --- | --- |\n| 单元测试 | 通过 |\n| 中转 smoke | 通过 |\n\n主要改动：\n\n1. 中转改为增量同步\n2. 手机端使用系统原生控件\n3. 地址固定为 `agent-connect-api.lixapi.cn`\n\n```ts\nexport const RELAY_SERVER = \'https://agent-connect-api.lixapi.cn\';\n```';
    for (let at = 0; at < body.length; at += 6) { const delta = body.slice(at, at + 6); reply.text += delta; emit('demo', { type: 'item.delta', turn_id: id, item_id: reply.item_id, field: 'text', delta }); await new Promise(r => setTimeout(r, 40)); }
    turn.status = 'completed'; emit('demo', { type: 'turn.ended', turn: structuredClone(turn) });
  });
  return shareConversations({
    restore: async () => true, devices: async () => ({ devices: [{ device_id: 'demo-mac', alias: name + ' · 测试 Mac', status: 'online', pairing: 'paired' as const }] }),
    sessions: async () => ({ items: sessions, has_more: false }),
    createSession: async (_device, cwd) => { const id = randomBytes(8).toString('hex'), s = { id, title: '手机新建的对话', cwd, updated_at: new Date().toISOString() }; sessions.push(s); data.set(id, []); return s; },
    watch: (_device, id, frame, status) => { listeners.set(id!, frame); status('已连接'); emit(id!, { type: 'turns', agent_id: 'main', turns: data.get(id!) || [], has_more: true }); emit(id!, { type: 'interaction', interaction_id: 'demo-approval', kind: 'approval', status: 'pending', request: { tool_name: '测试审批', action: '这是联调数据，不会执行命令。' } }); return () => { listeners.delete(id!); }; },
    send: async (_device, id, text, messageId, options) => {
      if(options?.goal) emit(id,{type:'goal',goal:{objective:options.goal,status:'active'}});
      const turns = data.get(id)!; if (turns.some(t => t.turn_id === messageId)) return;
      const turn: Turn = { turn_id: messageId, ordinal: turns.length, status: 'running', items: [{ item_id: 'user-' + messageId, type: 'user_message', text }] };
      turns.push(turn); emit(id, { type: 'turn.started', turn });
      const item = { item_id: 'reply-' + messageId, type: 'assistant_message', text: '', provider: name.toLowerCase() };
      turn.items.push(item); emit(id, { type: 'item.started', turn_id: messageId, item });
      await new Promise(resolve => setTimeout(resolve, 100)); item.text = '手机收发正常：' + text;
      emit(id, { type: 'item.delta', turn_id: messageId, item_id: item.item_id, field: 'text', delta: item.text });
      if (messageId === 'smoke-id' && name === 'Codex') {
        const question = { item_id: 'q', type: 'assistant_message', delivery: 'async', questions: [{ title: '继续吗', options: ['继续', '停止'] }] };
        turn.items.push(question);
        emit(id, { type: 'item.ended', turn_id: messageId, item: question });
        return;
      }
      turn.status = 'ended'; turn.outcome = 'completed'; emit(id, { type: 'turn.ended', turn });
    },
    older: async () => ({ turns: [{ turn_id: 'older', ordinal: -1, items: [{ item_id: 'older-message', type: 'assistant_message', text: '更早的历史内容已加载。' }] }], has_more: false }),
    steer: async (_device, id, text) => {
      answered = text;
      const turn = data.get(id)!.at(-1)!;
      turn.items.push({ type: 'user_message', item_id: 'answer', text });
      turn.status = 'completed'; emit(id, { type: 'turn.ended', turn });
    },
    abort: async () => {}, answer: async () => {},
  });
}
const port = await new Promise<number>(resolve => { const probe = createServer().listen(0, '127.0.0.1', () => { const port = (probe.address() as { port: number }).port; probe.close(() => resolve(port)); }); });
const external = process.env.RELAY_SMOKE_SERVER;
// Preview is an explicitly retained test connection, separate from disposable smoke tests.
const preview = process.argv.includes('--preview');
if (preview && !external) throw new Error('Preview requires the deployed relay so pairing survives restarts');
const previewFile = 'build/relay-preview-host.private.json';
const server = external || `http://127.0.0.1:${port}`, directory = await mkdtemp(join(tmpdir(), 'agent-relay-'));
setTestRelay(server);
const key = external && process.env.RELAY_SMOKE_KEY_FILE ? JSON.parse(await readFile(process.env.RELAY_SMOKE_KEY_FILE!, 'utf8')).registrationKey : randomBytes(32).toString('base64url');
if (external && !external.startsWith('https://')) throw new Error('Deployed smoke tests require HTTPS');
const processRelay = external ? undefined : spawn('build/agent-connect-relay', [], { env: { ...process.env, RELAY_LISTEN: `127.0.0.1:${port}`, RELAY_STATE_FILE: join(directory, 'relay.json'), RELAY_AUTO_REGISTER: "1", RELAY_REGISTRATION_KEY: key }, stdio: ['ignore', 'ignore', 'pipe'] });
let processError = ''; processRelay?.stderr.on('data', d => { processError += d.toString(); });
const request = async (url: string, options?: any) => { if (preview && url.endsWith('/v1/hosts')) options = { ...options, body: JSON.stringify({ name: '原生 UI 测试 Mac（演示）' }) }; const response = await fetch(url, options); return { status: response.status, text: await response.text() }; };
const random = () => randomBytes(32).toString('base64url');
const issuedSecrets: string[] = [];
const frames = { patch: 0, full: 0 };
const socket = (url: string) => {
  const ws = new WebSocket(url);
  ws.on('message', data => {
    const text = String(data), frame = JSON.parse(text);
    assert.ok(!issuedSecrets.some(secret => text.includes(secret)));
    assert.doesNotMatch(text, /本地联调会话|查看今天的项目|chat.patch/);
    if (frame.type === 'request') assert.equal(frame.method, 'ac2');
    if (frame.type === 'event') assert.equal(frame.event, 'ac2');
  });
  return ws as unknown as RelaySocket;
};
let saved: any = null, hostState: RelayHostState | undefined, workspace: RelayWorkspace, mobile: RelayMobile | undefined, second: RelayMobile | undefined;
if (preview) { saved = JSON.parse(await readFile(previewFile, 'utf8').catch(() => 'null')); if (saved && saved.server !== server) throw new Error('Preview server changed; use the original server to preserve pairing'); }
const clients = { codex: agent('Codex'), kimi: agent('Kimi') };
const hub = new AgentHub(clients, snapshot => workspace?.snapshot(snapshot));
let ingressOn = false, ingressAction: ((method: string, input: any) => Promise<any>) | undefined;
const host: RelayHost = new RelayHost({ ingress: { enabled: () => ingressOn, request: (r, w, signal) => streamAgentApi(ingressAction!, r, w, signal, 50) }, random, load: async () => saved, save: async value => { saved = value; if (preview) await writeFile(previewFile, JSON.stringify(value), { mode: 0o600 }); }, request, socket, changed: value => { hostState = value; },
  join: peer => {if(!host.scope(peer))workspace.join(peer);},
  leave: peer => {desktopHost.leave(peer);workspace.leave(peer);},
  command: (peer, method, params) => host.scope(peer)?desktopHost.request(peer,method,params):workspace.command(peer, method, params),
});
const local=agent('Local');
const forwarded:string[]=[];
const largeFile = randomBytes(8 * 1024 * 1024).toString('base64');
const largeOptions = { attachments: [{id:'smoke', name:'capture.png', mime:'image/png', size:8 * 1024 * 1024, data:largeFile}] };
local.controls=async()=>({...noCapabilities(),goal:true,goalControl:true,rollback:true,review:true,steer:true,compact:true,nativeActions:['usage','login']});
Object.assign(local,{terminals:async (_device:string,id:string,cursor:string)=>({data:[{id,cursor}]})});
local.goal=async(d,id,text)=>[d,id,text];
local.lastCompletedTurn=async()=> 'initial';
local.native=async(d,id,_cwd,r)=>r.op==='discover'?{actions:['usage','login']}:[d,id,r.op];
local.review=async()=>({reviewThreadId:'review'});
local.compact=async()=>{};
local.revert=async()=>{};
local.devices=async()=>({devices:[{device_id:'localhost',alias:'Codex',status:'online'}]});
const kimiLocal=agent('Kimi');
kimiLocal.devices=local.devices;
local.predictPrompt=async (_device,id,turn)=>'Codex '+id+' '+turn.turn_id;
kimiLocal.predictPrompt=async (_device,id,turn)=>'Kimi '+id+' '+turn.turn_id;
const agents = {
  'codex-local': local, 'kimi-local': kimiLocal, claude: agent('claude'),
  opencode: agent('opencode'), 'hermes-local': agent('hermes-local'),
};
for (const adapter of Object.values(agents)) adapter.devices = local.devices;
const remoteCodex=agent('Remote Codex');
remoteCodex.devices=async()=>({devices:['north','south'].map(device_id=>({device_id,alias:device_id,status:'online',pairing:'paired' as const}))});
remoteCodex.goal=async(device,id,text)=>[device,id,text];
remoteCodex.projectFolders=async device=>({path:'/'+device,folders:[],truncated:false});
const moreAdapters = Object.fromEntries(['kimi','opencode-web','hermes-web','openclaw','deepseek'].map(provider=>{
  const api=agent(provider);
  api.devices=async()=>({devices:[{device_id:'host-'+provider,alias:provider,status:'online',pairing:'paired' as const}]});
  api.native=async(device,id,_cwd,p)=>[device,id,p.op];
  api.controls=async()=>({...noCapabilities(),nativeActions:['usage','context','timeline','branches','artifacts']});
  Object.assign(api,{schedule:async(d:string,m:string)=>[d,m]});
  return [provider,api];
}));
const bridgeAgents={...agents,codex:remoteCodex,...moreAdapters};
const desktopHub:AgentHub=new AgentHub(bridgeAgents,()=>desktopHost.syncTitles());
const desktopHost:DesktopHost=new DesktopHost(host,desktopHub,bridgeAgents as any,async(method,p)=>{
  if (method === 'readState') {
    assert.equal(p.readVersion,desktopHub.session(p.key).readVersion);
    desktopHub.setRead(p.key,p.read,!p.read);
    return {synced:false};
  }
  if (method === 'answer') {
    assert.equal(p.expected, 'fixture-request');
    assert.equal(p.delegated, true);
    return true;
  }
  if(method==='deviceOptions') return {models:[],actions:[],goal:true,dispatch:false,workspace:true};
  const dest=desktopHub.device(p.key?desktopHub.session(p.key).deviceId:p.deviceId);
  const target=bridgeAgents[dest.provider as keyof typeof bridgeAgents];
  if(method==='cloudProjects')return [dest.remoteId];
  if (p.messageId === 'large-steer' || p.messageId === 'relay-write')
    assert.equal(p.options.attachments[0].data === largeFile, true);
  if(method==='send')return target.send(dest.remoteId,'demo',p.text,p.messageId,p.options);
  if(method==='create')return desktopHub.upsert(desktopHub.device(p.deviceId),await target.createSession('localhost',p.cwd));
  if(['review','compact','rollback','steer'].includes(method)){
    assert.equal(p.key, JSON.stringify(['codex-local','localhost','demo']));
    forwarded.push(method);return true;
  }
  throw Error('Unexpected method');
});
const writes: {op:string; p:any}[] = [];
desktopHost.writeSession = async (op,p,recheck) => {
  recheck();
  writes.push({op,p});
  if (p.messageId === 'ended') throw Object.assign(Error('ended'),{code:'turn-inactive'});
  if (p.messageId === 'lost') throw Error('timeout');
  return {origin:'confirmed',key:p.key};
};
desktopHost.recordedUsage=row=>[row.deviceId];
desktopHost.activity = async request => request;
for (const [name, adapter] of Object.entries(agents)) {
  adapter.archivePage = async () => ({ items: [{ id:'archived', title:name, updated_at:new Date().toISOString() }], has_more:false });
  adapter.unarchive = async (_,id) => ({ id, title:name, updated_at:new Date().toISOString() });
}
let savedDesktops:MobileCredentials[]=[];
const desktop=new DesktopAgent({socket,load:async()=>structuredClone(savedDesktops),
  save:async pairs=>{savedDesktops=structuredClone(pairs)},changed:()=>{},self:()=>undefined,
  pair:async(ticket,name)=>await (await fetch(server+'/v1/pair',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ticket,name})})).json()});
workspace = new RelayWorkspace(hub, provider => clients[provider as keyof typeof clients], (peer, event, data) => { if (event === 'chat.patch') frames.patch++; if (event === 'chat') frames.full++; host.event(event, data, peer); });
const cleanup = async () => {
  desktop.suspend();mobile?.stop(); second?.stop(); host.shutdown();
  if (saved && !preview) { const response = await fetch(server + '/v1/hosts/' + saved.hostId, { method: 'DELETE', headers: { Authorization: `Bearer ${saved.token}` } }); assert.equal(response.status, 204, 'retire disposable test host'); }
  processRelay?.kill('SIGTERM'); await rm(directory, { recursive: true, force: true });
};
try {
  for (let attempt = 0; attempt < 100; attempt++) { try { if ((await fetch(server + '/healthz')).ok) break; } catch { /* server starting */ } if (attempt === 99) throw new Error(processError); await new Promise(resolve => setTimeout(resolve, 50)); }
  await hub.restore(); await hub.refresh();
  if (preview && saved) await host.restore(); else if (external && process.env.RELAY_SMOKE_KEY_FILE) await host.configure(key); else await Promise.all([host.autoConnect(),host.autoConnect()]);
  await waitFor(() => !!hostState?.connected, 'host registration');
  if (!preview) {
  const pair = async (): Promise<MobileCredentials> => {
    host.pair(); await waitFor(() => !!hostState?.qr, 'pairing QR'); const { ticket, secret } = parsePairingLink(hostState!.qr); issuedSecrets.push(secret);
    const response = await fetch(server + '/v1/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket, name: 'Smoke phone' }) }); assert.equal(response.status, 200);
    const credentials = { ...await response.json(), server, secret }; await waitFor(() => !hostState?.qr, 'one-time QR cleared'); return credentials;
  };
  const credentials = await pair(); let state: MobileState | undefined;
  mobile = new RelayMobile(credentials, socket, value => { state = value; }, () => { throw new Error('Unexpected revocation'); }, random); mobile.start();
  await waitFor(() => state?.snapshot.sessions.length === 2, 'all providers and sessions');
  const original = state!.snapshot.sessions.find(s => s.provider === 'codex')!; await mobile.select(original.id); await waitFor(() => state?.conversation.turns.length === 1 && state.chatStatus === '已连接', 'full conversation');
  await mobile.request('send', { key: original.id, text: 'RELAY_LOCAL_OK 中文消息', messageId: 'smoke-id' });
  await waitFor(() => !!state?.conversation.turns.some(t => t.items.some(i => i.text?.includes('手机收发正常：RELAY_LOCAL_OK'))), 'streamed reply');
  await waitFor(() => !!state?.conversation.interactions.some(i => i.interaction_id === 'async:q'), 'async question');
  const q = state!.conversation.interactions.find(i => i.interaction_id === 'async:q')!.request.questions[0];
  assert.equal(q.options[0].label, '继续');
  await mobile.request('answer', { key: original.id, interaction: 'async:q', body: { answers: { [q.id]: { kind: 'single', option_id: q.options[0].id } } } });
  assert.match(answered, /"answer":"继续"/);
  await waitFor(() => !state?.conversation.interactions.some(i => i.interaction_id === 'async:q'), 'async question cleared');
  assert.ok(frames.patch > 0 && frames.full === 0, 'current phones receive incremental chat patches');
  await mobile.request('older', { key: original.id }); await waitFor(() => state?.conversation.turns[0].turn_id === 'older', 'older history');
  await mobile.request('attachment', { key: original.id, id: 'a1', name: 'note.txt', mime: 'text/plain', size: 5, field: 'text', offset: 0, total: 5, chunk: 'hello' });
  await assert.rejects(mobile.request('send', { key: original.id, text: 'x', messageId: 'bad', options: { effort: 'impossible' } }), /思考强度/);
  await mobile.request('answer', { key: original.id, interaction: 'demo-approval', body: { decision: 'approved' } }); await waitFor(() => state?.conversation.interactions.length === 0, 'approval resolved');
  await assert.rejects(mobile.request('load', { provider: 'codex' }), /不支持/);
  const created = await mobile.request('create', { deviceId: original.deviceId, cwd: '/demo/new-project' }); assert.ok(created.id);
  const secondCredentials = await pair(); let secondState: MobileState | undefined, revoked = false;
  second = new RelayMobile(secondCredentials, socket, value => { secondState = value; }, () => { revoked = true; }, random); second.start();
  await waitFor(() => !!secondState?.online, 'second phone'); await second.select(created.id); await waitFor(() => secondState?.chatStatus === '已连接', 'second independent selection'); assert.equal(state?.key, original.id);
  host.revoke(secondCredentials.deviceId); await waitFor(() => revoked, 'immediate revocation');
  if (!external) {
    await desktopHub.restore();await desktopHub.refresh();
    const deviceId=desktopHub.snapshot().devices.find(d=>d.provider==='codex-local')!.id;
    const kimiId=desktopHub.snapshot().devices.find(d=>d.provider==='kimi-local')!.id;
    const first = kimiLocal.sessions;
    kimiLocal.sessions = async (device, cursor) => cursor
      ? { items:[{id:'older',title:'Earlier Kimi',updated_at:new Date(0).toISOString()}],has_more:false }
      : { ...await first(device),has_more:true,next_page_token:'private-kimi-token' };
    await desktopHub.loadDevice(kimiId);
    for (const write of [false,true]) {
      host.pair({deviceId,write});
      await waitFor(()=>!!hostState?.qr && !!hostState.desktop,'desktop offer');
      await desktop.add(hostState!.qr);
      await waitFor(()=>!!desktop.list()[0]?.online,'desktop grant');
      const device=desktop.list()[0].id;
      assert.equal((await desktop.sessions(device)).items[0].id,'demo');
      await assert.rejects(desktop.call(device,'snapshot'),/不存在|未开放|仅可浏览/);
      const events:Frame[]=[];
      const stop=desktop.watch(device,'demo',f=>events.push(f),()=>{});
      await waitFor(()=>events.some(f=>f.type==='turns'),'desktop replay');
      const key=JSON.stringify(['codex-local','localhost','demo']);
      desktopHub.setRead(key,false,true);
      const receipt=(await desktop.sessions(device)).items[0].forwardedRead;
      assert.equal(receipt.manual,true);
      if(write) {
        assert.equal((await desktop.markReceipt(device,'demo',true,receipt)).synced,true);
        await waitFor(()=>events.some(f=>f.type==='read_state' && f.forwardedRead?.unread===false),'desktop read');
        desktopHub.observeReading(key,{type:'turn.ended',turn:{turn_id:'second'}});
        assert.equal((await desktop.markReceipt(device,'demo',true,receipt)).stale,true);
      } else await assert.rejects(desktop.markReceipt(device,'demo',true,receipt),/仅可浏览/);
      assert.equal(desktopHub.session(key).unread,true);
      const controls=await desktop.controls(device,'demo');
      const operations=[
        ()=>desktop.review(device,'demo',{type:'uncommittedChanges'}),
        ()=>desktop.compact(device,'demo'),
        ()=>desktop.revert(device,'demo','initial','initial'),
        ()=>desktop.steer(device,'demo','follow up','test-1'),
      ];
      if(!write) {
        assert.ok(controls.readOnly);
        for(const op of operations)await assert.rejects(op,/仅可浏览/);
        for(const op of ['goal','directory','sessionImage','attachment','native','workspaces','git'])
          await assert.rejects(desktop.call(device,op,{id:'demo'}),/仅可浏览/);
        assert.deepEqual(forwarded,[]);
        await assert.rejects(desktop.send(device,'demo','blocked','blocked'),/仅可浏览/);
        await assert.rejects(desktop.createSession(device,'/demo'),/不存在|仅可浏览/);
      }else{
        for(const field of ['goal','goalControl','rollback','review','steer','compact'])assert.ok(controls[field],field);
        assert.deepEqual(controls.nativeActions,['usage']);
        await desktop.answer(device, 'demo', 'test-approval', { decision: 'rejected' }, 'fixture-request');
        assert.deepEqual(await desktop.native(device,'demo','/',{op:'discover'}),{actions:['usage']});
        await assert.rejects(desktop.native(device,'demo','/',{op:'login'}),/未开放/);
        assert.deepEqual(await desktop.goal(device,'demo','finish'),['localhost','demo','finish']);
        assert.equal(await desktop.lastCompletedTurn(device,'demo'),'initial');
        for(const op of operations)await op();
        assert.deepEqual(forwarded,['review','compact','rollback','steer']);
        assert.ok((await desktop.createSession(device,'/demo/test')).id);
        await desktop.send(device,'demo','test','relay-write',largeOptions);
        await desktop.steer(device,'demo','image','large-steer',largeOptions);
        const results = await Promise.allSettled(Array.from({ length: 20 }, () => desktop.sessions(device)));
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 16);
        assert.ok(results.every(r => r.status === 'fulfilled' || /过多/.test(r.reason.message)));
        console.log('PASS: 8 MiB sends and steering over bounded frames, explicit backpressure.');
        await waitFor(()=>events.some(f=>f.type==='turn.ended'),'desktop stream');
      }
      if (write) {
        await desktopHost.update(device,[deviceId,kimiId],[kimiId]);
        await waitFor(()=>desktop.list()[0].agents?.length===2,'expand original grant');
        const [old,extra]=(await desktop.devices()).devices;
        assert.equal(old.device_id,device);
        assert.equal(old.browseOnly,true);
        await assert.rejects(desktop.send(device,'demo','no','downgraded'),/仅可浏览/);
        await desktop.send(extra.device_id,'demo','test','upgraded');
        await desktopHost.update(device,[kimiId],[kimiId]);
        await waitFor(()=>desktop.list()[0].agents?.length===1,'narrow grant');
        assert.equal((await desktop.devices()).devices[0].device_id,extra.device_id);
        await assert.rejects(desktop.sessions(device));
        await assert.rejects(desktopHost.update(device,[kimiId],[deviceId]));
        await assert.rejects(desktopHost.update(device,[],[]));
        assert.deepEqual(host.desktopGrant(device)?.deviceIds,[kimiId]);
        console.log('PASS: change active grants in place, preserve old IDs and remove just one Agent.');
      }
      stop();await host.revoke(device);
      await waitFor(()=>!!desktop.list()[0]?.error,'desktop revoke');
      await desktop.remove(device);
    }
    assert.throws(()=>desktopHost.pair([],false));
    assert.throws(()=>desktopHost.pair([deviceId,'invalid'],true));
    for (const write of [false,true]) {
      desktopHost.pair([deviceId,kimiId,deviceId],write);
      await waitFor(()=>!!hostState?.qr && !!hostState.desktop,'multi desktop offer');
      await desktop.add(hostState!.qr);
      await waitFor(()=>!!desktop.list()[0]?.online,'multi-agent discovery');
      const [pair]=desktop.list();
      const {devices}=await desktop.devices();
      assert.equal(devices.length,2);
      assert.ok(devices.every(d=>d.browseOnly===!write));
      const [codex,kimi]=devices.map(d=>d.device_id);
      assert.notEqual(codex,kimi);
      await assert.rejects(desktop.sessions(pair.id),/未连接/);
      assert.match((await desktop.sessions(codex)).items.find((s:Session)=>s.id==='demo').title,/Local/);
      assert.match((await desktop.sessions(kimi)).items.find((s:Session)=>s.id==='demo').title,/Kimi/);
      assert.equal((await desktop.archivePage(kimi)).items[0].title,'kimi-local');
      assert.equal((await desktop.archivePage(codex)).items[0].title,'codex-local');
      if (write) assert.deepEqual((await desktop.terminals(codex,'demo','page2')).data,[{id:'demo',cursor:'page2'}]);
      else await assert.rejects(desktop.terminals(codex,'demo'),/仅可浏览/);
      await assert.rejects(desktop.terminals(kimi,'demo'));
      if (!write) {
        const firstPage=await desktop.sessions(kimi);
        assert.equal(firstPage.has_more,true);
        assert.equal(firstPage.next_page_token,'more');
        const next=await desktop.sessions(kimi,firstPage.next_page_token);
        assert.equal(next.has_more,false);
        assert.ok(next.items.some((s:Session)=>s.id==='older'));
        assert.equal((await desktop.sessions(codex)).items.some((s:Session)=>s.id==='older'),false);
      }
      const request = { action:'child', key:'untrusted', child:'sub', deviceId:'other' };
      if (write) {
        assert.deepEqual(await desktop.call(kimi,'activity',{id:'demo',request}),
          {action:'child',key:JSON.stringify(['kimi-local','localhost','demo']),child:'sub'});
        await assert.rejects(desktop.call(codex,'activity',{id:'demo',request:{action:'localSave'}}),/未开放/);
        await desktop.unarchive(kimi,'archived');
        assert.equal((await desktop.sessions(kimi)).items.find((s:Session)=>s.id==='archived')?.title,'kimi-local');
        assert.equal((await desktop.sessions(codex)).items.some((s:Session)=>s.id==='archived'),false);
      } else {
        await assert.rejects(desktop.unarchive(kimi,'archived'),/仅可浏览/);
        assert.deepEqual(await desktop.call(codex,'activity',{id:'demo',request}),
          {action:'child',key:JSON.stringify(['codex-local','localhost','demo']),child:'sub'});
        await assert.rejects(desktop.call(codex,'activity',{id:'demo',request:{action:'job',op:'stop',id:'x',confirm:'x'}}),/仅可浏览/);
      }
      const left:Frame[]=[],right:Frame[]=[];
      const stopLeft=desktop.watch(codex,'demo',f=>left.push(f),()=>{});
      const stopRight=desktop.watch(kimi,'demo',f=>right.push(f),()=>{});
      desktop.setSuggestions(codex,'demo',true);
      desktop.setSuggestions(kimi,'demo',true);
      await waitFor(()=>left.some(f=>f.type==='turns') && right.some(f=>f.type==='turns'),'same-ID replay');
      if (write) {
        await Promise.all([desktop.send(kimi,'demo','right','for-kimi'),desktop.send(codex,'demo','left','for-codex')]);
        desktop.setSuggestions(codex,'demo',true);
      desktop.setSuggestions(kimi,'demo',true);
      await waitFor(()=>left.some(f=>f.type==='turn.ended') && right.some(f=>f.type==='turn.ended'),'parallel agent sends');
        assert.deepEqual(left.filter(f=>f.type==='turn.ended').map(f=>f.turn.turn_id),['for-codex']);
        assert.deepEqual(right.filter(f=>f.type==='turn.ended').map(f=>f.turn.turn_id),['for-kimi']);
        await waitFor(()=>left.some(f=>f.type==='prompt_suggestion') && right.some(f=>f.type==='prompt_suggestion'),'same-ID suggestions');
        const suggestions=(frames:Frame[])=>frames.filter(f=>f.type==='prompt_suggestion').map(f=>f.text);
        assert.deepEqual(suggestions(left),['Codex demo for-codex']);
        assert.deepEqual(suggestions(right),['Kimi demo for-kimi']);
        desktop.setSuggestions(codex,'demo',false);
        await desktop.send(codex,'demo','no suggestion','skip-codex');
        await desktop.send(kimi,'demo','another','second-kimi');
        await waitFor(()=>suggestions(right).length===2,'independent native preferences');
        assert.equal(suggestions(left).length,1);
        desktopHub.setTitle(JSON.stringify(['kimi-local','localhost','demo']),'Kimi live title');
        await waitFor(()=>right.some(f=>f.type==='session.title' && f.title==='Kimi live title'),'live title');
        assert.equal(left.some(f=>f.type==='session.title'),false);
        const child=await desktop.createSession(kimi,'/new');
        assert.equal((await desktop.sessions(codex)).items.some((s:Session)=>s.id===child.id),false);
      } else {
        await assert.rejects(desktop.call(kimi,'suggestions',{id:'demo',enabled:true}),/仅可浏览/);
        for(const d of [codex,kimi]) await assert.rejects(desktop.send(d,'demo','no','bad'),/仅可浏览/);
      }
      stopLeft();stopRight();
      host.revoke(pair.id);
      await waitFor(()=>!!desktop.list()[0]?.error,'multi revoke');
      await desktop.remove(pair.id);
      assert.deepEqual((await desktop.devices()).devices,[]);
    }
    assert.throws(()=>desktopHost.pair([deviceId],true,[kimiId]),/本次共享/);
    desktopHost.pair([deviceId,kimiId],true,[deviceId]);
    await waitFor(()=>!!hostState?.qr && !!hostState.desktop,'mixed desktop offer');
    const offer=hostState!.desktop!;
    assert.equal(offer.write,false);
    assert.deepEqual(offer.writeIds,[deviceId]);
    await desktop.add(hostState!.qr);
    await waitFor(()=>!!desktop.list()[0]?.online,'mixed pairing');
    const mixed=desktop.list()[0];
    const [writer,viewer]=(await desktop.devices()).devices;
    assert.deepEqual([writer.browseOnly,viewer.browseOnly],[false,true]);
    assert.deepEqual(desktopHost.grants(mixed.id)?.agents.map(a=>a.write),[true,false]);
    await desktop.send(writer.device_id,'demo','writer','mixed-write');
    await assert.rejects(desktop.send(viewer.device_id,'demo','blocked','mixed-read'),/仅可浏览/);
    await assert.rejects(desktop.call(viewer.device_id,'newWorktree',{write:true,cwd:'/demo/project'}),/仅可浏览/);
    await assert.rejects(desktop.call(viewer.device_id,'sharingOptions',{write:true,cwd:'/demo/project'}),/仅可浏览/);
    await assert.rejects(desktop.unarchive(viewer.device_id,'archived'),/仅可浏览/);
    await assert.rejects(desktop.answer(viewer.device_id,'demo','approval',{decision:'approved'}),/仅可浏览/);
    assert.ok((await desktop.sessions(viewer.device_id)).items.length);
    await host.revoke(mixed.id);
    await waitFor(()=>!!desktop.list()[0]?.error,'mixed revoke');
    await desktop.remove(mixed.id);
    const all = localAgentIDs.map(provider=>desktopHub.snapshot().devices.find(d=>d.provider===provider)!.id);
    desktopHost.pair(all,false,all.filter((_,i)=>i%2===0));
    await waitFor(()=>!!hostState?.qr && !!hostState.desktop,'full desktop offer');
    await desktop.add(hostState!.qr);
    await waitFor(()=>!!desktop.list()[0]?.online,'full pairing');
    const complete=desktop.list()[0];
    const group=(await desktop.devices()).devices;
    assert.deepEqual(group.map(d=>d.host_name),localAgentIDs);
    assert.equal(new Set(group.map(d=>d.device_id)).size,all.length);
    await Promise.all(group.map(async (entry,i)=>{
      assert.equal(entry.browseOnly, i%2!==0);
      assert.equal((await desktop.deviceOptions(entry.device_id)).goal,!entry.browseOnly);
      const archive=await desktop.archivePage(entry.device_id);
      assert.equal(archive.items[0].title,localAgentIDs[i]);
      const send=desktop.send(entry.device_id,'demo','fixture','all-'+i);
      if (entry.browseOnly) await assert.rejects(send,/仅可浏览/);
      else await send;
    }));
    // A receiver restart must rediscover the whole set from one stored pairing.
    assert.equal(savedDesktops.length,1);
    desktop.suspend();
    assert.equal(await desktop.restore(),true);
    await waitFor(()=>!!desktop.list()[0]?.online,'rediscover all five after restart');
    assert.deepEqual((await desktop.devices()).devices,group);
    await desktopHost.update(complete.id,all.slice(1),all.slice(1));
    await waitFor(()=>desktop.list()[0]?.agents?.length===all.length-1,'remove just one of five');
    const retained=(await desktop.devices()).devices;
    assert.deepEqual(retained.map(d=>d.device_id),group.slice(1).map(d=>d.device_id));
    await assert.rejects(desktop.send(group[0].device_id,'demo','removed','gone'),/未连接/);
    await Promise.all(retained.map((d,i)=>desktop.send(d.device_id,'demo','restored','restored-'+i)));
    const goals=retained.filter(d=>['claude','hermes-local'].includes(d.host_name!));
    assert.equal(goals.length,2);
    const observed=goals.map(()=>[] as string[]);
    const ready=new Set<number>();
    const stopGoals=goals.map((d,i)=>desktop.watch(d.device_id,'demo',frame=>{
      if(frame.type==='turns')ready.add(i);
      if(frame.type==='goal')observed[i].push(frame.goal.objective);
    },()=>{}));
    try{
      await waitFor(()=>ready.size===2,'both goal subscriptions');
      await Promise.all(goals.map((d,i)=>desktop.send(d.device_id,'demo','objective','goal-'+i,{goal:'target-'+i})));
      await waitFor(()=>observed.every(list=>list.length>0),'native goal events');
      assert.deepEqual(observed,[['target-0'],['target-1']]);
    }finally{for(const stop of stopGoals)stop()}
    console.log('PASS: independent Claude and Hermes goals over the same pairing and session ID.');
    console.log('PASS: five agents restored after restart, one removed, four still writable with unchanged IDs.');
    const remotes=desktopHost.shareable().filter(d=>d.remote && d.provider==='codex');
    assert.equal(remotes.length,2);
    const [north,south]=remotes.map(r=>r.id);
    const board = new Board(':memory:');
    const ctx = {
      workspaceRegistry: { get: () => ({path:'/demo'}) },
      get: (key:string) => key==='schedule' ? {list:()=>({items:[],total:0})} : undefined,
    };
    const boardManager = {
      automation: (op:string,p:any) => boardAutomation(board,(v:any)=>configure(ctx,board,v),op,p),
    };
    desktopHost.automation = p => onThisHost({ctx,boardManager},p);
    const control = (action:string,p={}) => desktop.automation(complete.id,{...p,action}) as Promise<any>;
    await assert.rejects(desktop.automation(complete.id,{action:'rules'}),/授权/);
    await desktopHost.update(complete.id,[deviceId,north,south],[north],true);
    await waitFor(()=>desktop.list()[0]?.automation===true,'automation grant');
    const targets=(await desktop.devices()).devices;
    const a=targets.find(x=>x.alias.endsWith('north'))!,b=targets.find(x=>x.alias.endsWith('south'))!;
    assert.notEqual(a.device_id,b.device_id);
    await desktopHub.loadDevice(north);
    await desktopHub.loadDevice(south);
    assert.ok(desktop.canForwardWrites(a.device_id));
    const owner = JSON.stringify(['codex','north','demo']);
    const intent = {
      key:'other', messageId:'message', text:'follow up', mentionText:'follow up', submittedAt:123,
      options:{mediaId:'upload',model:'m',mode:'test',tower:false,swarm:true,goal:'task',plan:false,
        skill:{name:'review',path:'/untrusted'},workspaceRoots:['/override'],replyTurnId:'other',lead:true},
    };
    assert.deepEqual(await desktop.forwardWrite(a.device_id,'demo','send',intent,false),{origin:'confirmed'});
    assert.equal(writes[0].p.key,owner);
    assert.deepEqual(writes[0].p.options,{mediaId:'upload',model:'m',mode:'test',tower:false,swarm:true,
      goal:'task',plan:false,skillName:'review'});
    assert.equal(writes[0].p.delegated,true);
    await desktop.forwardWrite(a.device_id,'demo','steer',intent,false);
    assert.deepEqual(writes[1].p,writes[0].p);
    const reply = {answers:{q:{text:'yes'}}};
    await desktop.forwardWrite(a.device_id,'demo','answer',{...intent,interaction:'async:q',expected:'identity',reply},false);
    assert.deepEqual(writes[2].p,{key:owner,interaction:'async:q',messageId:'message',expected:'identity',reply,
      decision:undefined,scope:undefined,feedback:undefined,options:{attachments:undefined,mediaId:'upload'}});
    await desktop.forwardWrite(a.device_id,'demo','stop',intent,false);
    assert.deepEqual(writes[3].p,{key:owner});
    await assert.rejects(desktop.forwardWrite(b.device_id,'demo','send',intent,false),/仅可浏览/);
    await assert.rejects(desktop.forwardWrite(a.device_id,'demo','steer',intent,true),/调度权限/);
    await assert.rejects(desktop.forwardWrite(a.device_id,'demo','answer',{interaction:'remote-task:1'},false),/调度权限/);
    await assert.rejects(desktop.forwardWrite(a.device_id,'demo','steer',{...intent,messageId:'ended'},false),{code:'turn-inactive'});
    await assert.rejects(desktop.forwardWrite(a.device_id,'demo','steer',{...intent,messageId:'lost'},false),/timeout/);
    assert.deepEqual(writes.map(x=>x.op),['send','steer','answer','stop','steer','steer']);
    console.log('PASS: host-owned send, steer, answer and stop, exact target and no replay after timeout.');
    assert.equal((await desktop.projectFolders(a.device_id)).path,'/north');
    assert.deepEqual(await desktop.goal(a.device_id,'demo','one'),['north','demo','one']);
    await assert.rejects(desktop.goal(b.device_id,'demo','two'),/仅可浏览/);
    const rev = (await control('rules')).revision;
    await control('addRule',{revision:rev,workspaceId:'w',kind:'local',keyword:'agent'});
    const {rules,revision}=await control('rules');
    assert.equal(rules[0].keyword,'agent');
    assert(!('binding' in rules[0]));
    await assert.rejects(control('removeRule',{revision:rev,id:rules[0].id}),/刷新/);
    await control('editRule',{...rules[0],revision,keyword:'edited'});
    assert.equal((await control('rules')).rules[0].keyword,'edited');
    await assert.rejects(control('sharing'),/未开放/);
    await assert.rejects(control('desktopPair'),/未开放/);
    await desktopHost.update(complete.id,[south,north],[south]);
    await waitFor(()=>desktop.list()[0]?.automation===false,'automation revoke');
    await assert.rejects(desktop.automation(complete.id,{action:'rules'}),/授权/);
    await assert.rejects(desktop.call(b.device_id,'automation',{action:'rules'}),/未获/);
    assert.deepEqual(await desktop.goal(b.device_id,'demo','two'),['south','demo','two']);
    await assert.rejects(desktop.goal(a.device_id,'demo','one'),/仅可浏览/);
    await desktopHost.update(complete.id,[],[],true);
    await waitFor(()=>desktop.list()[0].agents?.length===0,'standalone automation grant');
    assert.equal((await desktop.devices()).devices.length,0);
    await control('removeRule',{revision:(await control('rules')).revision,id:rules[0].id});
    assert.deepEqual((await control('rules')).rules,[]);
    assert.equal((await control('schedules')).total,0);
    board.db.close();
    console.log('PASS: independent remote Codex targets, directory routing, reordered grants and automation revocation.');
    const additional=desktopHost.shareable().filter(d=>d.remote && d.provider!=='codex');
    assert.equal(additional.length,5);
    const ids=additional.map(x=>x.id);
    await desktopHost.update(complete.id,ids,ids,true);
    await waitFor(()=>desktop.list()[0]?.agents?.length===5,'remote adapters');
    const forwardedDevices=(await desktop.devices()).devices;
    for(const x of additional){
      await desktopHub.loadDevice(x.id);
      const device=forwardedDevices.find(d=>d.host_name===x.provider)!.device_id;
      const origin='host-'+x.provider;
      assert.equal((await desktop.sessions(device)).items[0].id,'demo');
      assert.deepEqual(await desktop.native(device,'demo','/',{op:'usage'}),[origin,'demo','usage']);
      assert.deepEqual(await desktop.call(device,'recordedUsage',{id:'demo'}),[x.id]);
      await desktop.send(device,'demo','hello','test-'+x.provider);
      if(x.provider==='opencode-web')assert.deepEqual(await desktop.call(device,'cloudProjects'),[origin]);
    }
    const dsh=forwardedDevices.find(d=>d.host_name==='deepseek')!.device_id;
    const schedules=()=>desktop.call(dsh,'schedule',{method:'list'});
    await assert.rejects(schedules(),/权限/);
    await desktopHost.update(complete.id,ids,ids,true,{remoteSchedules:true});
    await waitFor(()=>desktop.list()[0]?.remoteSchedules===true,'schedule access');
    assert.deepEqual(await schedules(),['host-deepseek','list']);
    await desktopHost.update(complete.id,ids,ids,true);
    await assert.rejects(schedules(),/权限/);
    console.log('PASS: Kimi, OpenCode Web, Hermes Web, OpenClaw and DSH Web routing and opt-in scheduling.');
    await host.revoke(complete.id);
    await waitFor(()=>!!desktop.list()[0]?.error,'full revoke');
    await desktop.remove(complete.id);
    console.log('PASS: all five providers on one pairing, same session ID, alternating read and execute.');
    console.log('PASS: mixed grants across a single connection isolate sends, approvals, restores and Kanban.');
    console.log('PASS: one pairing, independent agents with the same session ID, concurrent sends, read-only and revoke.');
    console.log('PASS: scoped desktop pairing, read-only rejection, create, stream and revocation.');
  }
  {
    // External Agents reach the shared Agent over MCP and the OpenAI-compatible API.
    const b = new Board(':memory:');
    b.set('sharing', { enabled: true, deviceId: 'd1', cwd: '/w' });
    const calls: { sessionId: string; previous?: string }[] = [];
    const answer = Promise.withResolvers<void>();
    let cancelled = false;
    const fake = { isolatedChat: true, async ask(o: any) {
      const sessionId = o.previous || 'api-' + random().slice(0, 8);
      calls.push({ sessionId, previous: o.previous });
      o.created({ sessionId, cwd: o.previousCwd || '/w' });
      o.status('执行中');
      o.onTool({ index: 0, name: 'Read', status: 'started', input: 'private-tool-data' });
      if (o.text === '流式') await answer.promise;
      o.onTool({ index: 0, name: 'Read', status: 'completed', output: 'private-tool-data' });
      if (o.text === '取消') {
        await new Promise<void>(resolve => o.signal.addEventListener('abort', () => { cancelled = true; resolve(); }, { once: true }));
        o.signal.throwIfAborted();
      }
      return '共享 Agent：' + o.text;
    } };
    const life = new AbortController();
    const api = (sharedApi as any)(b, { agent: () => fake, signal: life.signal });
    manageApi(b, { op: 'enable', enabled: true });
    const token = (manageApi as any)(b, { op: 'create', name: 'smoke' }).token;
    ingressAction = async (method, input) => method === 'agentApi' ? api.request(input.request) : method === 'agentApiPoll' ? api.poll(input) : api.cancel(input);
    const base = server + '/v1/agents/' + saved.hostId;
    assert.equal((await fetch(base + '/mcp', { method: 'POST', body: '{}' })).status, 404, 'closed until published');
    ingressOn = true; host.setIngress(true); await new Promise(r => setTimeout(r, 200));
    const post = (path: string, body: any, auth = token, headers = {}) => fetch(base + path, {
      method: 'POST', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
    });
    assert.equal((await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'tka_' + 'x'.repeat(43))).status, 401);
    const tools = await (await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json();
    assert.deepEqual(tools.result.tools.map((x: any) => x.name), ['ask', 'get_result']);
    const asked = await (await post('/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'ask', arguments: { question: '你好' } } })).json();
    assert.match(asked.result.content[0].text, /^共享 Agent：你好/);
    assert.deepEqual(asked.result.structuredContent.tools.map((x: any) => x.status), ['started', 'completed']);
    assert.doesNotMatch(JSON.stringify(asked), /private-tool-data/);
    const chat = (content: string, stream: boolean, headers = {}) =>
      post('/openai/v1/chat/completions', { model: 'shared-agent', stream, messages: [{ role: 'user', content }] }, token, headers);
    const response = await chat('流式', true, { 'X-Conversation-Id': 'smoke-thread' });
    assert.equal(response.status, 200);
    const conversation = response.headers.get('X-Conversation-Id');
    assert.ok(conversation);
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let sse = '';
    // The fake Agent cannot finish until progress reaches the caller.
    while (!sse.includes('"agent_tool"')) {
      const part = await reader.read();
      assert.ok(!part.done, 'ended without streaming progress');
      sse += part.value;
    }
    assert.match(sse, /reasoning_content/);
    assert.ok(!sse.includes('[DONE]'));
    answer.resolve();
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      sse += part.value;
    }
    assert.match(sse, /共享 Agent：流式/);
    assert.doesNotMatch(sse, /private-tool-data/);
    assert.match(sse, /"status":"completed"/);
    assert.ok(sse.trim().endsWith('data: [DONE]'));
    const session = calls.at(-1)!.sessionId;
    const plain = await (await chat('普通', false, { 'X-Session-Id': conversation })).json();
    assert.equal(plain.choices[0].message.content, '共享 Agent：普通');
    assert.deepEqual(plain.agent_tools.map((x: any) => x.status), ['started', 'completed']);
    assert.doesNotMatch(JSON.stringify(plain), /private-tool-data/);
    assert.equal(calls.at(-1)!.previous, session);
    await (await chat('普通', false)).json();
    assert.equal(calls.at(-1)!.previous, undefined, 'new chat must start a fresh session');
    const abandoned = await chat('取消', true);
    await abandoned.body!.cancel();
    await waitFor(() => cancelled, 'caller disconnect reaches the running Agent');
    if (!external) {
      // A single plugin result can exceed the Go relay's per-frame limit.
      const large = '文'.repeat(262143) + '🧪' + '本'.repeat(100000);
      ingressAction = async () => ({ status: 200, headers: { 'Content-Type': 'text/plain' }, body: large });
      const returned = await (await post('/mcp', {})).text();
      assert.ok(returned === large, 'large UTF-8 reply must survive frame boundaries');
    }
    ingressOn = false; host.setIngress(false); life.abort(); b.db.close();
    console.log('PASS: shared Agent relay, MCP permissions, streamed tool progress, conversation separation and cancellation.');
  }
  await host.disable(); await waitFor(() => !state?.online, 'host offline'); await assert.rejects(mobile.request('send', {}), /恢复连接/);
  await host.configure(''); await waitFor(() => !!state?.online && state?.chatStatus === '已连接', 'host reconnect and selection recovery');
  console.log(`PASS: Go relay + host/mobile pairing, incremental sync (${frames.patch} patches), devices, history, streaming, attachments, send, create, approval, async question, isolated selection, revoke, reconnect.`);
  }
  if (process.argv.includes('--serve') || preview) {
    const writeLink = async () => { host.pair(); await waitFor(() => !!hostState?.qr, 'UI pairing link'); await writeFile('build/relay-ui-link.private.json', JSON.stringify({ url: hostState!.qr, server }), { mode: 0o600 }); };
    await writeLink(); process.on('SIGUSR1', () => { void writeLink(); }); process.on('SIGUSR2', () => { void demos[0]?.(); }); console.log('Fixture relay is running. Native simulator pairing link: build/relay-ui-link.private.json');
    await new Promise<void>(resolve => { process.once('SIGINT', resolve); process.once('SIGTERM', resolve); });
  }
} finally { await cleanup(); }
