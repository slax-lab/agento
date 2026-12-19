// Local end-to-end test: real Go relay + production host/mobile transports,
// with deterministic Agent adapters. Never reads user accounts or runs tools.
import assert from 'node:assert/strict';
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
import type { ChatAgent } from '@agento/core/agent';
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
    send: async (_device, id, text, messageId) => {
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
      turn.status = 'completed'; emit(id, { type: 'turn.ended', turn });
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
const host: RelayHost = new RelayHost({ random, load: async () => saved, save: async value => { saved = value; if (preview) await writeFile(previewFile, JSON.stringify(value), { mode: 0o600 }); }, request, socket, changed: value => { hostState = value; },
  join: peer => {if(!host.scope(peer))workspace.join(peer);},
  leave: peer => {desktopHost.leave(peer);workspace.leave(peer);},
  command: (peer, method, params) => host.scope(peer)?desktopHost.request(peer,method,params):workspace.command(peer, method, params),
});
const local=agent('Local');
local.devices=async()=>({devices:[{device_id:'localhost',alias:'Codex',status:'online'}]});
const desktopHub=new AgentHub({'codex-local':local},()=>{});
const desktopHost=new DesktopHost(host,desktopHub,{'codex-local':local} as any,async(method,p)=>{
  if(method==='send')return local.send('localhost','demo',p.text,p.messageId,p.options);
  if(method==='create')return desktopHub.upsert(desktopHub.device(p.deviceId),await local.createSession('localhost',p.cwd));
  throw Error('Unexpected method');
});
const desktop=new DesktopAgent({socket,load:async()=>[],save:async()=>{},changed:()=>{},self:()=>undefined,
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
    const deviceId=desktopHub.snapshot().devices[0].id;
    for (const write of [false,true]) {
      host.pair({deviceId,write});
      await waitFor(()=>!!hostState?.qr && !!hostState.desktop,'desktop offer');
      await desktop.add(hostState!.qr);
      await waitFor(()=>!!desktop.list()[0]?.online,'desktop grant');
      const device=desktop.list()[0].id;
      assert.equal((await desktop.sessions(device)).items[0].id,'demo');
      await assert.rejects(desktop.call(device,'snapshot'),/不存在|未开放/);
      const events:Frame[]=[];
      const stop=desktop.watch(device,'demo',f=>events.push(f),()=>{});
      await waitFor(()=>events.some(f=>f.type==='turns'),'desktop replay');
      if(!write) {
        await assert.rejects(desktop.send(device,'demo','blocked','blocked'),/仅可浏览/);
        await assert.rejects(desktop.createSession(device,'/demo'),/不存在|仅可浏览/);
      }else{
        assert.ok((await desktop.createSession(device,'/demo/test')).id);
        await desktop.send(device,'demo','test','relay-write');
        await waitFor(()=>events.some(f=>f.type==='turn.ended'),'desktop stream');
      }
      stop();await host.revoke(device);
      await waitFor(()=>!!desktop.list()[0]?.error,'desktop revoke');
      await desktop.remove(device);
    }
    console.log('PASS: scoped desktop pairing, read-only rejection, create, stream and revocation.');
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
