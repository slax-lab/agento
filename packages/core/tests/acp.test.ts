import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { ACPClient } from '../src/acp';
import { StdioRPC, type ProcessTransport } from '../src/stdio';
import { ConversationPool } from '../src/conversation-pool';

function fixture(t: TestContext, fullAccess?: () => boolean, fork = false, kimi = false,
  protocol?: {name: string; capabilities: object; session: object; images?: boolean}) {
  const calls: any[] = [];
  let transport: ProcessTransport, serial = 0;
  const update = (sessionId: string, update: object) =>
    transport.onMessage!({method:'session/update', params:{sessionId, update}});
  const chunk = (text: string, user = false, id = 's') => update(id, {
    sessionUpdate: user ? 'user_message_chunk' : 'agent_message_chunk', content: {type:'text', text},
  });
  const config = (currentValue = 'user-default') => ({configOptions:[
    {id:'model', currentValue, options:[{value:'user-default'}, {value:'other'}]},
    kimi ? {id:'mode', currentValue:'default', options:[{value:'default'},{value:'auto'}]}
      : {id:'mode', currentValue:'standard', options:[{value:'standard'}]},
  ]});
  const client = new ACPClient(protocol?.name ?? (kimi ? 'Kimi Code' : 'Agent'), async () => true, async () => {
    transport = {
      close() {},
      async write({method, params, id, ...rest}) {
        calls.push({method, params, id, ...rest});
        if (!method || id == null || method === 'session/prompt') return;
        let result: any;
        if (method === 'initialize') result = {protocolVersion:1,
          ...(kimi && {agentInfo:{name:'Kimi Code CLI', version:'2.9.0'}}), agentCapabilities:{
          loadSession:true, promptCapabilities:{image:true}, sessionCapabilities:{list:{}, close:{}, ...(fork && { fork:{} })} }};
        if (protocol && method === 'initialize') result.agentCapabilities = protocol.capabilities;
        if (method === 'session/list') result = {sessions:[{sessionId:'s', cwd:'/repo', title:'existing'}], nextCursor:params.cursor ? null : 'next'};
        if (method === 'session/fork') result = {sessionId:'copy', ...config()};
        if (method === 'session/close') result = {};
        if (method === 'session/new') result = {sessionId:'fresh', ...config()};
        if (method === 'session/load') {
          chunk('question', true, params.sessionId);
          if (protocol?.images) {
            for (const sessionUpdate of ['user_message_chunk','agent_message_chunk'])
              update(params.sessionId,{sessionUpdate,content:{type:'image',data:'iVBORw0KGgo=',mimeType:'image/png'}});
          }
          chunk('answer', false, params.sessionId);
          result = config();
        }
        if (method === 'session/set_config_option') result = config(params.value);
        if (protocol) {
          if (method === 'session/new') {
            update('fresh', {sessionUpdate:'available_commands_update', availableCommands:[{name:'review'},{name:'review'}]});
            result = {sessionId:'fresh', ...protocol.session};
          }
          if (['session/set_model','session/set_mode','session/delete'].includes(method)) result = {};
          if (method === 'session/set_config_option')
            result = { configOptions: (protocol.session as any).configOptions.map((c:any) =>
              c.id === params.configId ? {...c, currentValue:params.value} : c) };
        }
        assert.ok(result, method);
        transport.onMessage!({id, result});
      },
    };
    return new StdioRPC(transport);
  }, () => String(++serial), fullAccess);
  const pool = new ConversationPool(() => {});
  t.after(() => { pool.closeAll(); client.suspend(); });
  const open = (id = 's') => pool.ready(pool.open(id, client, 'localhost', id, '/repo'), 1500);
  return { client, calls, open, chunk, update, input:(v:any)=>transport.onMessage!(v),
    disconnect:()=>transport.onClose!('disconnected'), by:(method:string)=>calls.filter(c=>c.method===method) };
}

test('ACP lists without loading, replays only the selected session and leaves CLI defaults alone', async t => {
  const f = fixture(t);
  const page = await f.client.sessions('localhost');
  assert.ok(page.has_more);
  assert.equal((await f.client.sessions('localhost', page.next_page_token)).has_more, false);
  assert.deepEqual(f.calls.map(c=>c.method), ['initialize','session/list','session/list']);
  const e = await f.open();
  assert.deepEqual(e.conversation.turns[0].items.map(i=>i.text), ['question','answer']);
  assert.equal(e.conversation.model, 'user-default');
  await f.client.send('localhost','s','hello','m');
  assert.equal(f.by('session/set_config_option').length, 0);
  f.chunk('one'); f.chunk('two');
  assert.equal(e.conversation.turns.at(-1)?.items.at(-1)?.text, 'onetwo');
  await f.client.abort('localhost','s');
  assert.deepEqual(f.by('session/cancel')[0].params, {sessionId:'s'});
  f.input({id:f.by('session/prompt')[0].id,result:{stopReason:'cancelled'}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(e.conversation.turns.at(-1)?.outcome, 'interrupted');
  assert.equal(e.conversation.turns.at(-1)?.items.at(-1)?.text, 'onetwo');
  assert.equal(f.client.busy('s'),false);
});

test('ACP honours explicit per-session models, isolates streams and answers only single-use permissions', async t => {
  const f = fixture(t);
  const row = await f.client.createSession('localhost','/repo');
  const e = await f.open(row.id);
  assert.equal(f.by('session/load').length,0);
  await f.client.send('localhost',row.id,'hi','m',{model:'other', attachments:[{id:'img', name:'a.png', mime:'image/png', size:1, data:'AA=='}]});
  assert.equal(f.by('session/set_config_option')[0].params.value,'other');
  assert.equal(f.by('session/prompt')[0].params.prompt[1].type,'image');
  f.chunk('wrong session');
  assert.equal(e.conversation.turns[0].items.length,1);
  f.input({id:99,method:'session/request_permission',params:{sessionId:row.id,toolCall:{title:'run'},options:[
    {kind:'allow_always',optionId:'permanent'}, {kind:'allow_once',optionId:'once'}, {kind:'reject_once',optionId:'deny'},
  ]}});
  const key = e.conversation.interactions[0].interaction_id;
  await f.client.answer('localhost',row.id,key,{decision:'approved'});
  assert.deepEqual(f.calls.at(-1).result, {outcome:{outcome:'selected',optionId:'once'}});
  assert.equal(e.conversation.interactions.length,0);
  await assert.rejects(f.client.answer('localhost',row.id,key,{decision:'approved'}));
});

test('ACP full access authorizes only active single-use tools, never persistent grants or cancelled work', async t => {
  let enabled = true;
  const f = fixture(t, () => enabled);
  await f.client.sessions('localhost');
  const e = await f.open();
  const ask = (id: number, once = true) => f.input({id,method:'session/request_permission',params:{
    sessionId:'s',toolCall:{title:'write'},options:[
      {kind:'allow_always',optionId:'permanent'}, {kind:'reject_once',optionId:'no'},
      ...(once ? [{kind:'allow_once',optionId:'single'}] : []),
    ],
  }});
  ask(70);
  assert.deepEqual(f.calls.at(-1).result, {outcome:{outcome:'cancelled'}});
  await f.client.send('localhost','s','hello','m');
  ask(71);
  assert.deepEqual(f.calls.at(-1).result, {outcome:{outcome:'selected',optionId:'single'}});
  assert.equal(e.conversation.interactions.length,0);
  ask(72,false);
  assert.equal(e.conversation.interactions.length,1);
  await f.client.answer('localhost','s',e.conversation.interactions[0].interaction_id,{decision:'denied'});
  enabled = false;
  ask(73);
  assert.equal(e.conversation.interactions.length,1);
  await f.client.answer('localhost','s',e.conversation.interactions[0].interaction_id,{decision:'denied'});
  enabled = true;
  await f.client.abort('localhost','s');
  ask(74);
  assert.deepEqual(f.calls.at(-1).result, {outcome:{outcome:'cancelled'}});
});

test('ACP restores a cached view across a CLI disconnect without replaying the prompt', async t => {
  const f = fixture(t);
  f.client.remember({id:'cached', cwd:'/another', title:'cached', updated_at:''});
  const e = await f.open('cached');
  assert.equal(f.by('session/load')[0].params.cwd,'/another');
  await f.client.send('localhost','cached','hello','m');
  f.disconnect();
  assert.notEqual(e.status,'已连接');
  for (let i = 0; i < 50 && e.status !== '已连接'; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(f.by('session/list').length, 0);
  assert.equal(e.status,'已连接');
  assert.equal(f.by('session/load').length,2);
  assert.equal(f.by('session/prompt').length,1);
});

test('ACP branches only when advertised and replays the child without loading the parent', async t => {
  const f = fixture(t, undefined, true);
  await f.client.sessions('localhost');
  assert.deepEqual((await f.client.deviceOptions()).actions, ['fork']);
  await assert.rejects(f.client.sessionAction('localhost', 's', 'fork', '0'), /完整分叉/);
  const fork = await f.client.sessionAction('localhost', 's', 'fork');
  assert.ok(fork);
  assert.equal(fork.id, 'copy');
  assert.deepEqual(f.by('session/fork').map(c => c.params), [{sessionId:'s', cwd:'/repo', mcpServers:[]}]);
  assert.deepEqual(f.by('session/close').map(c => c.params.sessionId), ['copy']);
  assert.equal(f.by('session/load').length, 0);
  const child = await f.open('copy');
  assert.equal(child.conversation.turns[0].items[1].text, 'answer');
  assert.deepEqual(f.by('session/load').map(c => c.params.sessionId), ['copy']);
  const other = fixture(t);
  await other.client.sessions('localhost');
  await assert.rejects(other.client.sessionAction('localhost', 's', 'fork'), /未提供/);
  assert.equal(other.by('session/fork').length, 0);
});

test('Kimi ACP validates the session modes and a manual selection stops automatic approvals', async t => {
  const f = fixture(t, () => true, false, true);
  assert.deepEqual((await f.client.deviceOptions()).permissions?.map(p => p.id), ['default','yolo','auto','plan']);
  assert.equal(f.by('session/new').length, 0);
  const row = await f.client.createSession('localhost', '/repo');
  const entry = await f.open(row.id);
  assert.deepEqual(entry.capabilities.permissions?.map(p => p.id), ['default','auto']);
  await assert.rejects(f.client.send('localhost', row.id, 'test', 'invalid', { permission: 'plan' }), /权限/);
  await assert.rejects(f.client.send('localhost', row.id, 'test', 'ignored', { permission: 'auto' }), /未应用/);
  assert.equal(f.by('session/prompt').length, 0);
  await f.client.send('localhost', row.id, 'hello', 'm', { permission: 'default' });
  f.input({id:99,method:'session/request_permission',params:{sessionId:row.id,toolCall:{title:'run'},options:[
    {kind:'allow_once',optionId:'once'}, {kind:'reject_once',optionId:'deny'},
  ]}});
  assert.equal(entry.conversation.permission, 'default');
  assert.equal(entry.conversation.interactions.length, 1);
});

test('ACP without session/list accepts legacy selectors without applying a previous chat as the default', async t => {
  const f = fixture(t,undefined,false,false,{name:'OpenCode',capabilities:{loadSession:true}, session:{
    models:{currentModelId:'small',availableModels:[{modelId:'small'},{modelId:'large'}]},
    modes:{currentModeId:'build',availableModes:[{id:'build'},{id:'plan'}]},
  }});
  assert.deepEqual((await f.client.sessions('localhost')).items, []);
  assert.deepEqual(f.calls.map(c=>c.method), ['initialize']);
  const { id } = await f.client.createSession('localhost','/repo',{model:'large'});
  const e = await f.open(id);
  assert.deepEqual(e.capabilities.skills.map(c => c.name), ['review']);
  assert.deepEqual(e.capabilities.modes.map(m=>m.id), ['build','plan']);
  assert.equal(e.capabilities.permissions, undefined);
  await assert.rejects(f.client.sessionAction('localhost',id,'delete'),/未提供/);
  await f.client.send('localhost',id,'/review changes','m',{mode:'plan',skill:{name:'review',description:''}});
  assert.deepEqual(f.by('session/set_model')[0].params,{sessionId:id,modelId:'large'});
  assert.deepEqual(f.by('session/set_mode')[0].params,{sessionId:id,modeId:'plan'});
  assert.equal(f.by('session/set_config_option').length,0);
  assert.equal(f.by('session/prompt')[0].params.prompt[0].text,'/review changes');
  assert.equal(e.conversation.model,'large');
  assert.equal((await f.client.deviceOptions()).models.some(m=>m.isDefault),false);
  f.update(id,{sessionUpdate:'plan',entries:[{content:'Check changes',status:'in_progress'}]});
  f.update(id,{sessionUpdate:'usage_update',used:150,size:1000});
  assert.equal(e.conversation.plan?.[0].step,'Check changes');
  assert.equal(e.conversation.usage.contextTokens,150);
  f.input({method:'session/request_permission',id:88,params:{sessionId:id,toolCall:{title:'edit'},
    options:[{kind:'allow_once',optionId:'yes'}]}});
  assert.equal(e.conversation.interactions.length,1);
  await f.client.abort('localhost',id);
  assert.deepEqual(f.calls.find(c=>c.id===88).result,{outcome:{outcome:'cancelled'}});
  assert.equal(e.conversation.interactions.length,0);
});

test('Hermes edit policy takes precedence over legacy modes and applies the draft permission on first send', async t => {
  const f = fixture(t,undefined,false,false,{name:'Hermes',capabilities:{loadSession:true},session:{
    configOptions:[{id:'edit_approval_policy',category:'mode',currentValue:'ask',options:[{value:'ask'},{value:'workspace_session'}]}],
    modes:{currentModeId:'default',availableModes:[{id:'default'},{id:'accept_edits'}]},
  }});
  const {id} = await f.client.createSession('localhost','/repo',{permission:'workspace_session'});
  const e = await f.open(id);
  assert.deepEqual(e.capabilities.permissions?.map(p=>p.id),['ask','workspace_session']);
  await assert.rejects(f.client.send('localhost',id,'wrong','m',{permission:'auto'}),/不支持/);
  assert.equal(f.by('session/prompt').length,0);
  await f.client.send('localhost',id,'ok','m');
  assert.deepEqual(f.by('session/set_config_option')[0].params,{sessionId:id,configId:'edit_approval_policy',value:'workspace_session'});
  assert.equal(f.by('session/set_mode').length,0);
  assert.equal(e.conversation.permission,'workspace_session');
  f.update(id,{sessionUpdate:'current_mode_update',currentModeId:'default'});
  assert.equal(e.conversation.permission,'ask');
});

test('ACP restores user and agent images and allows deletion only when advertised', async t => {
  const f = fixture(t,undefined,false,false,{name:'Test Agent',images:true,session:{},
    capabilities:{loadSession:true,sessionCapabilities:{list:{},delete:{}}}});
  await f.client.sessions('localhost');
  const e = await f.open();
  const items = e.conversation.turns[0].items;
  assert.equal(items[0].text,'question');
  assert.equal(items[0].images?.[0].mime,'image/png');
  assert.equal(items[1].images?.[0].data,'iVBORw0KGgo=');
  assert.equal(items[2].text,'answer');
  assert.deepEqual((await f.client.deviceOptions()).actions,['delete']);
  await f.client.sessionAction('localhost','s','delete');
  assert.deepEqual(f.by('session/delete')[0].params,{sessionId:'s'});
});

test('ACP negotiates extra directories before creation, reload and fork',async t=>{
  const f=fixture(t,undefined,true,false,{name:'Kimi Code',session:{},capabilities:{
    loadSession:true,sessionCapabilities:{list:{},fork:{},close:{},additionalDirectories:{}}
  }});
  const options={workspaceRoots:['/repo','/library','/docs']};
  assert.equal((await f.client.deviceOptions()).multiProject,true);
  await f.client.createSession('localhost','/repo',options);
  await f.client.sessionAction('localhost','fresh','fork');
  await f.open('copy');
  for(const op of ['session/new','session/fork','session/load'])
    assert.deepEqual(f.by(op).at(-1).params.additionalDirectories,['/library','/docs']);
  const old=fixture(t);
  await assert.rejects(old.client.createSession('localhost','/repo',options),/未声明/);
  assert.equal(old.by('session/new').length,0);
  await old.client.createSession('localhost','/repo');
  assert.equal('additionalDirectories' in old.by('session/new')[0].params,false);
});

test('ACP keeps diff blocks through status-only updates and sends negotiated text resources', async t => {
  const f=fixture(t,undefined,false,false,{name:'OpenCode',session:{},capabilities:{
    loadSession:true,sessionCapabilities:{list:{}},promptCapabilities:{embeddedContext:true,audio:true}
  }});
  await f.client.sessions('localhost');
  const entry=await f.open();
  await f.client.send('localhost','s','edit','m',{attachments:[{id:'1',name:'a b.txt',mime:'text/plain',text:'demo',size:4},{id:'2',name:'voice.wav',mime:'audio/wav',size:1,data:'AA=='}]});
  assert.deepEqual(f.by('session/prompt')[0].params.prompt,[{type:'text',text:'edit'},
    {type:'resource',resource:{uri:'attachment://agento/1/a%20b.txt',mimeType:'text/plain',text:'demo'}},{type:'audio',mimeType:'audio/wav',data:'AA=='}]);
  const diff={type:'diff',path:'/repo/a',oldText:'before',newText:'after'};
  f.update('s',{sessionUpdate:'tool_call',toolCallId:'x',status:'in_progress',content:[diff]});
  f.update('s',{sessionUpdate:'tool_call_update',toolCallId:'x',status:'completed'});
  const item=entry.conversation.turns.at(-1)?.items.at(-1);
  assert.equal(item?.outcome,'completed');
  assert.deepEqual(item?.acpDiffs,[diff]);
});
