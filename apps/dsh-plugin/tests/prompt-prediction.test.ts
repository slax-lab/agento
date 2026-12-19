import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { PromptPrediction } from '../src/prompt-prediction';
import { CodexClient, type CodexIO } from '@agento/core/codex';
import { KimiClient, type Runtime } from '@agento/core/kimi';
import { StdioRPC, type ProcessTransport } from '@agento/core/stdio';
import { ConversationPool } from '@agento/core/conversation-pool';
import type { ChatAgent } from '@agento/core/agent';

const turn = { turn_id: 't_abc', turn_number: 0, ordinal: 1, status: 'ended', outcome: 'completed', items: [] };

test('Codex only uses the existing stream and correlates the asynchronous result to both IDs', async () => {
  const sent: any[] = [];
  const transport: ProcessTransport = { write: async msg => { sent.push(msg); }, close() {} };
  const stream = new StdioRPC(transport);
  const client = new CodexClient({} as CodexIO);
  const call = () => client.predictPrompt('mac', 'chat', turn, new AbortController().signal);
  assert.equal(await call(), null);
  client['connections'].set('mac', Promise.resolve(stream));
  const result = call();
  await tick();
  assert.deepEqual(sent.map(m => m.method), ['thread/prediction/request']);
  assert.deepEqual(sent[0].params, { threadId: 'chat', sourceTurnId: 't_abc' });
  const notify = (threadId: string, sourceTurnId: string, text: string) => transport.onMessage!({
    method: 'thread/prediction/updated', params: { threadId, sourceTurnId, result: { type: 'completed', text } },
  });
  notify('other', 't_abc', 'wrong chat');
  notify('chat', 'old', 'wrong turn');
  notify('chat', 't_abc', 'Run the tests');
  transport.onMessage!({ id: sent[0].id, result: {} });
  assert.equal(await result, 'Run the tests');
  const failed = call();
  await tick();
  transport.onMessage!({ id: sent[1].id, error: { code: -32601, message: 'unknown method' } });
  await tick();
  assert.equal(sent[2].method, 'thread/sample');
  assert.equal(sent[2].params.expectedTurnId, turn.turn_id);
  transport.onMessage!({ id: sent[2].id, result: {sourceTurnId:'old',text:'stale'} });
  assert.equal(await failed, null);
  const fallback = call();
  await tick();
  assert.equal(sent[3].method, 'thread/sample');
  transport.onMessage!({ id:sent[3].id, result: {sourceTurnId:turn.turn_id,text:'继续'} });
  assert.equal(await fallback, '继续');
  stream.close();
});

test('Kimi uses numeric KAP turn number, supports cancellation and skips unsupported hosts', async () => {
  const calls: any[] = [];
  let finish!: (value: string) => void;
  const client = new KimiClient({
    uuid: () => 'p1',
    load: async () => ({ accessToken: 'test', expiresAt: Date.now() + 3600000 }),
    request: async (url: string, options: any) => {
      if (url.endsWith('openapi.json')) return { status: 200, text: JSON.stringify({
        info: { title: 'Kimi Code Server API', version: url.includes('/old/') ? '2.7.0' : url.includes('/legacy/') ? '2.8.1' : '2.10.1' },
      }) };
      calls.push([new URL(url).pathname, JSON.parse(options.body)]);
      if (url.endsWith(':cancel-prompt-prediction')) return { status: 200, text: '{}' };
      return { status: 200, text: JSON.stringify({ prediction: await new Promise<string>(r => { finish = r; }) }) };
    },
  } as unknown as Runtime);
  await client.restore();
  const controller = new AbortController();
  const call = (host: string) => client.predictPrompt(host, 'a/b', turn, controller.signal);
  assert.equal(await call('old'), null);
  const first = call('mac');
  await tick();
  finish('继续测试');
  assert.equal(await first, '继续测试');
  assert.deepEqual(calls, [['/devices/mac/api/v1/sessions/a%2Fb:predict-prompt', { prediction_id: 'p1', expected_turn_id: 0 }]]);
  const next = call('legacy');
  await tick();
  controller.abort();
  finish('late');
  assert.equal(await next, null);
  assert.deepEqual(calls[2], ['/devices/legacy/api/v1/sessions/a%2Fb:cancel-prompt-prediction', { prediction_id: 'p1', reason: 'session' }]);
});

test('only live main completions produce suggestions and a new turn invalidates delayed results', async () => {
  let emit!: (frame: any) => void, updates = 0;
  const pending: ((value: string) => void)[] = [];
  const pool = new ConversationPool(() => {});
  const client: Partial<ChatAgent> = {
    watch(_device, _session, send, status) { emit = send; status('已连接'); return () => {}; },
    predictPrompt() { return new Promise<string>(r => pending.push(r)); },
  };
  pool.open('k', client as ChatAgent, 'd', 's', '/');
  const predictor = new PromptPrediction();
  pool.observe('k', f => predictor.observe(pool.get('k'), f, () => updates++));
  emit({ type: 'turns', turns: [turn] });
  const done = { type: 'turn.ended', turn };
  emit({ ...done, history_replay: true });
  emit({ ...done, agent_id: 'child' });
  emit({ ...done, turn: { ...turn, outcome: 'interrupted' } });
  assert.equal(pending.length, 0);
  emit(done);
  emit(done);
  assert.equal(pending.length, 1);
  pending[0]('  next  ');
  await tick();
  assert.deepEqual(predictor.value, { turnId: 't_abc', text: 'next' });
  const second = { ...turn, turn_id: 't_two', ordinal: 2 };
  emit({ type: 'turn.started', turn: { ...second, status: 'running' } });
  assert.equal(predictor.value, undefined);
  emit({ type: 'turn.ended', turn: second });
  pool.closeAll();
  pending[1]('late');
  await tick();
  assert.equal(updates, 1);
  assert.equal(predictor.value, undefined);
});

test('a running Codex turn settling via a live delta requests once, history alone never requests', async () => {
  const predictor = new PromptPrediction();
  let count = 0;
  const entry: any = { loaded:true, status:'已连接', capabilities:{}, conversation:{ interactions:[], turns:[turn] },
    client: { async predictPrompt() { count++; return '继续'; } } };
  const delta = { type:'turns', history_replay:false, turns:[turn] };
  const observe = (frame: any) => predictor.observe(entry, frame, () => {});
  observe(delta);
  assert.equal(count,0);
  entry.conversation.turns = [{ ...turn, status:'running' }];
  observe({ type:'turn.started', turn:entry.conversation.turns[0] });
  entry.conversation.turns = [turn];
  observe(delta);
  observe({ type:'turn.ended', turn });
  await tick();
  assert.equal(count,1);
  assert.equal(predictor.value?.text,'继续');
});

test('Kimi waits for idle and cancels a settling request if the watch closes', async () => {
  const predictor = new PromptPrediction(10);
  let count = 0;
  const entry: any = { loaded:true, status:'已连接', capabilities:{}, conversation:{ interactions:[], turns:[turn] },
    client:{ async predictPrompt() { count++; return null; } } };
  predictor.observe(entry,{ type:'turn.ended', turn },() => {});
  predictor.clear();
  const second = { ...turn, turn_id:'second' };
  entry.conversation.turns = [second];
  predictor.observe(entry,{ type:'turn.ended', turn:second },() => {});
  assert.equal(count,0);
  await new Promise(resolve => setTimeout(resolve,30));
  assert.equal(count,1);
  assert.equal(predictor.value,undefined);
});

test('Kimi titles use only the advertised session action, without a prompt or forced rename', async () => {
  const calls: any[] = [];
  const client = new KimiClient({
    load: async () => ({ accessToken:'test', expiresAt: Date.now()+3600000 }),
    request: async (url:string, options:any) => {
      if (url.endsWith('openapi.json')) return { status:200, text:JSON.stringify({
        paths: url.includes('/old/') ? {} : { '/api/v1/sessions/{session_id}/title/generate': { post:{} } },
      }) };
      calls.push([new URL(url).pathname, JSON.parse(options.body)]);
      return { status:200, text:JSON.stringify({ code:0, data:{ title:' 云端标题 ' } }) };
    },
  } as unknown as Runtime);
  await client.restore();
  assert.equal(await client.generateTitle('old','s'), null);
  assert.equal(await client.generateTitle('mac','a/b'),'云端标题');
  assert.deepEqual(calls,[['/devices/mac/api/v1/sessions/a%2Fb/title/generate',{ force:false, source:'user_prompts' }]]);
});

test('Codex samples the same turn if prediction RPC is declared but unimplemented, respecting opt-outs and cancellation', async () => {
  const stream = new StdioRPC({ write: async () => {}, close() {} });
  const client = new CodexClient({} as CodexIO);
  client['connections'].set('host',Promise.resolve(stream));
  const calls: string[] = [];
  stream.rpc = async method => {
    calls.push(method);
    if (method === 'thread/prediction/request') throw Error('thread/prediction/request is not implemented yet');
    return {sourceTurnId:turn.turn_id,text:'NONE'};
  };
  const controller = new AbortController();
  assert.equal(await client.predictPrompt('host','chat',turn,controller.signal),null);
  controller.abort();
  assert.equal(await client.predictPrompt('host','chat',turn,controller.signal),null);
  assert.deepEqual(calls,['thread/prediction/request','thread/sample']);
  stream.close();
});

test('Codex title is written only to the same unnamed thread without resuming or starting another turn', async () => {
  const client = new CodexClient({} as CodexIO);
  let name = '';
  let sample = '图书借阅流程';
  let race = false;
  const calls:string[] = [];
  const stream = new StdioRPC({write:async()=>{},close(){}});
  client['connections'].set('mac',Promise.resolve(stream));
  stream.rpc = async (method, params) => {
    calls.push(method);
    assert.equal(params.threadId,'chat');
    if (method === 'thread/read') return {thread:{id:'chat', name}};
    if (method === 'thread/name/set') { name=params.name; return {}; }
    assert.equal(method,'thread/sample');
    assert.equal(params.disableMcp,true);
    assert.equal(params.expectedTurnId,turn.turn_id);
    assert.equal(params.allowInProgressTurn,true);
    if (race) name = '手工命名';
    return {sourceTurnId:turn.turn_id, text:sample};
  };
  const generate = () => client.generateTitle('mac','chat',turn.turn_id,'借书');
  assert.equal(await generate(),sample);
  assert.equal(name,sample);
  assert.equal(await generate(),sample);
  assert.deepEqual(calls,['thread/read','thread/sample','thread/read','thread/name/set','thread/read']);
  name='';
  race=true;
  await generate();
  assert.equal(name,'手工命名');
  race=false;
  name='';
  sample='invalid\nanswer';
  assert.equal(await generate(),null);
  assert.equal(name,'');
  assert.equal(calls.filter(m=>m==='thread/name/set').length,1);
  stream.close();
});

test('Kimi host prediction setup reads first, changes only the advertised profile and checks the effective value', async () => {
  const client = new KimiClient({} as Runtime);
  const changes:unknown[]=[];
  let enabled=false,source='default';
  client.request = async (path:string,body?:unknown):Promise<any> => {
    if(path.endsWith('/meta'))return {experimental_flags:{prompt_prediction:enabled},experimental_beta:{profile:'cli'},
      experimental_features:[{id:'prompt_prediction',source}]};
    assert.equal(path,'/devices/host/api/v1/config');
    changes.push(body);
    enabled=(body as any).experimental.cli.prompt_prediction;
    return {};
  };
  assert.equal(await client.promptPredictionStatus('host'),'disabled');
  assert.equal(changes.length,0);
  assert.equal(await client.promptPredictionStatus('host',true),'enabled');
  assert.equal(await client.promptPredictionStatus('host',true),'enabled');
  assert.equal(await client.promptPredictionStatus('host'),'enabled');
  assert.equal(await client.promptPredictionStatus('host',false),'disabled');
  source='env';
  assert.equal(await client.promptPredictionStatus('host',true),'env-off');
  enabled=true;
  assert.equal(await client.promptPredictionStatus('host',false),'env-on');
  assert.deepEqual(changes,[true,false].map(prompt_prediction=>({experimental:{cli:{prompt_prediction}}})));
});

test('switching off Codex suggestions cancels only the outstanding sample by RPC id', async () => {
  const sent:any[] = [];
  const transport:ProcessTransport = { write: async msg => { sent.push(msg); }, close() {} };
  const stream = new StdioRPC(transport);
  const client = new CodexClient({} as CodexIO);
  client['connections'].set('mac', Promise.resolve(stream));
  const controller = new AbortController();
  const result = client.predictPrompt('mac','chat',turn,controller.signal);
  await tick();
  transport.onMessage!({id:sent[0].id, error:{code:-32601, message:'method not found'}});
  await tick();
  assert.equal(sent[1].method,'thread/sample');
  assert.equal(sent[1].params.interruptOnCancel,true);
  controller.abort();
  assert.equal(sent[2].method,'thread/sample/cancel');
  assert.deepEqual(sent[2].params,{requestId:sent[1].id});
  transport.onMessage!({id:sent[2].id, result:{}});
  transport.onMessage!({id:sent[1].id, result:{sourceTurnId:turn.turn_id,text:'late'}});
  assert.equal(await result,null);
  stream.close();
});
