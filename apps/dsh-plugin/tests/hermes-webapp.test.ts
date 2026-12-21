import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { CloudAgent, cloudConfig } from '../src/runtime/cloud';

test('Webapp uses password login, refreshed cookies and one-use tickets, with distinct live and stored IDs', async (t) => {
  const calls: any[] = [];
  let config: any;
  let tickets = 0,
    logins = 0,
    expired = false,
    redirect = false;
  const server = createServer(async (req, res) => {
    const path = req.url!;
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.origin, 'http://' + req.headers.host);
    res.setHeader('Content-Type', 'application/json');
    const result = (v: any) => res.end(JSON.stringify(v));
    if (path === '/gw/api/auth/providers') {
      if (redirect) {
        res.writeHead(307, { location: '/wrong' });
        return res.end();
      }
      return result({ providers: [{ name: 'nous' }, { name: 'basic', supports_password: true }] });
    }
    if (path === '/gw/auth/password-login') {
      logins++;
      let raw = '';
      for await (const chunk of req) raw += chunk;
      assert.deepEqual(JSON.parse(raw), { provider: 'basic', username: 'person', password: ' secret ' });
      res.setHeader('Set-Cookie', [
        'hermes_session_at_host=initial; Path=/gw; HttpOnly',
        'hermes_session_rt_host=abc==; Path=/gw',
        'unrelated=no; Path=/',
      ]);
      return result({ ok: true });
    }
    if (expired) {
      res.statusCode = 401;
      return result({ message: 'private details' });
    }
    assert.match(req.headers.cookie!, /hermes_session_rt_host=abc==/);
    assert.doesNotMatch(req.headers.cookie!, /unrelated/);
    if (path === '/gw/api/auth/ws-ticket') {
      assert.equal(req.method, 'POST');
      return result({ ticket: 't' + ++tickets });
    }
    if (path === '/gw/api/files?path=%2F') return result({path:'/',entries:[{name:'repo',is_directory:true},{name:'file'}]});
    if(path==='/gw/api/model/options')return result({providers:[{slug:'test',models:['dev:model','hidden'],unavailable_models:['hidden']}]});
    if(path==='/gw/api/sessions/old' && req.method==='PATCH'){
      let raw='';for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);assert.equal(body.archived,false);assert.equal(body.expected_revision,7);
      assert.ok(body.request_id);return result({session:{id:'old',title:'Past',runtime_revision:8,archived:false}});
    }
    if(path==='/gw/api/sessions/stored' && req.method==='PATCH'){
      let raw='';for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw);assert.equal(body.title,'Renamed');assert.equal(body.expected_revision,3);
      assert.ok(body.request_id);return result({runtime_revision:4});
    }
    if (path.startsWith('/gw/api/sessions?')) {
      res.setHeader('Set-Cookie', 'hermes_session_at_host=rotated; Path=/gw; HttpOnly');
      return result({ sessions: [{ id: 'stored', title: 'Existing',runtime_revision:3 },{id:'old',title:'Past',archived:true,runtime_revision:7},{id:'hidden',archived:true,hidden:true}], total: 3 });
    }
    assert.match(path, /^\/gw\/api\/sessions\/stored\/messages/);
    assert.match(req.headers.cookie!, /hermes_session_at_host=rotated/);
    if (path.includes('before_cursor=page2'))
      return result({ messages: [{ role: 'user', id: 1, content: 'hello' }] });
    return result({
      messages: [{ role: 'assistant', id: 2, content: 'world' }],
      pagination: { has_more: true, next_cursor: 'page2' },
    });
  });
  const ws = new WebSocketServer({ server });
  let socket: WebSocket;
  ws.on('connection', (s, req) => {
    socket = s;
    assert.equal(req.url, '/gw/api/ws?ticket=t' + tickets);
    assert.equal(req.headers.cookie, undefined);
    s.send(
      JSON.stringify({
        method: 'event',
        params: { type: 'gateway.ready', payload: { session_authority: true } },
      }),
    );
    s.on('message', (data) => {
      const { method, id, params } = JSON.parse(data.toString());
      calls.push({ method, params });
      if (method === 'prompt.submit' && params.text === 'lost') return s.terminate();
      const pairs = [['/goal']];
      const result = method === 'commands.catalog' ? {
        canon:{'/goal':'/goal','/undo':'/undo'},categories:[{name:'Session',pairs}],
        pairs:[...pairs,['/audit','Audit']],skills:{'/audit':{}},
      } : method === 'session.mutate' ? {
          ...params,revision:8,execution_generation:5,model:params.payload.model,
          target_message:{id:params.payload.target_message_id},branched_session_id:'fork',
        } : method==='session.resume' ? {
          session_id:params.session_id,stored_session_id:params.session_id,revision:7,execution_generation:4,
          running:false,message_count:2,messages:[{role:'user',content:'hello',row_id:21},{role:'assistant',content:'world',row_id:22}],
        }
        : method === 'command.dispatch' ? params.name === 'audit' ? {type:'skill',message:'resolved '+params.arg}
          : params.arg === 'status' ? {type:'exec',output:'No active goal.'} : {type:'send',message:params.arg}
        : method === 'prompt.submit'
          ? { ref: { session_id: params.session_id }, admission_id: 'a' }
          : { session_id: 'new', stored_session_id: params.session_id || 'new', execution_generation: 4 };
      s.send(JSON.stringify({ id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = 'http://127.0.0.1:' + address.port + '/gw';
  const store = {
    async load() {
      return config;
    },
    async save(_k: string, v: any) {
      config = structuredClone(v);
    },
  };
  const original = new CloudAgent('hermes-web', store);
  const agent = new CloudAgent('hermes-web', store);
  t.after(() => {
    original.suspend();
    agent.suspend();
    for (const s of ws.clients) s.terminate();
    ws.close();
    server.close();
    server.closeAllConnections();
  });
  const input = { url, token: ' secret ', username: 'person', hermesAuth: 'webapp' as const };
  await original.configure(input);
  assert.doesNotMatch(JSON.stringify(config), /secret|initial|unrelated/);
  const id = config.id;
  redirect = true;
  await assert.rejects(original.configure(input), /HTTP 307/);
  redirect = false;
  assert.equal(config.id, id);
  original.suspend();
  await agent.restore();
  const page = await agent.sessions(id);
  assert.equal(page.items[0].id, 'stored');
  const frames: any[] = [];
  const stop = agent.watch(
    id,
    'stored',
    (f) => frames.push(f),
    () => {},
  );
  await waitFor(() => !!frames.length);
  assert.deepEqual(
    frames[0].turns[0].items.map((m: any) => m.text),
    ['hello', 'world'],
  );
  assert.equal(tickets, 1);
  const options=await agent.deviceOptions(id);
  assert.equal(options.selectProject,true);
  assert.deepEqual((await agent.projectFolders(id)).folders,['repo']);
  const controls = await agent.capabilities(id,'stored');
  assert.equal(controls.goal,true);
  assert.equal(controls.rollback,true);
  assert.deepEqual(controls.skills,[{name:'audit',description:'Audit'}]);
  assert.deepEqual(options.models.map(m=>m.id),['test:dev:model']);
  assert.deepEqual((await agent.archivePage(id)).items.map(row=>row.id),['old']);
  assert.equal((await agent.unarchive(id,'old'))?.title,'Past');
  await agent.sessionAction(id,'stored','rename','Renamed');
  assert.equal((await agent.createSession(id, '/repo', {model:options.models[0].id})).id, 'new');
  assert.equal(calls.at(-1).params.provider,'test');
  assert.equal(calls.at(-1).params.model,'dev:model');
  assert.equal(calls.at(-1).params.cwd,'/repo');
  await agent.send(id, 'new', 'go', 'first',{model:options.models[0].id,goal:'go'});
  assert.ok(!calls.some(c=>c.method==='config.set'));
  const pick=calls.find(c=>c.method==='session.mutate').params;
  assert.ok(pick.request_id);
  assert.deepEqual(pick,{request_id:pick.request_id,operation:'model',session_id:'new',
    payload:{model:'dev:model',provider:'test'},expected_revision:7,expected_generation:4});
  assert.deepEqual(calls.at(-2).params,{session_id:'new',name:'goal',arg:'go'});
  assert.deepEqual(calls.at(-1).params, { session_id: 'new', text: 'go', submission_id: 'first' });
  await agent.abort(id, 'new');
  assert.equal(calls.at(-1).params.execution_generation, 5);
  const turn=frames[0].turns[0].turn_id;
  await assert.rejects(agent.revert(id,'stored',turn,'stale'),/已变化/);
  assert.equal(calls.filter(c=>c.method==='session.mutate').length,1);
  await agent.revert(id,'stored',turn,turn);
  const rewind=calls.find(c=>c.params.operation==='rewind').params;
  assert.deepEqual(rewind.payload,{target_message_id:21});
  assert.equal(rewind.session_id,'stored');
  assert.equal((await agent.sessionAction(id,'stored','fork'))?.id,'fork');
  socket!.terminate();
  await waitFor(() => ws.clients.size === 0);
  await new Promise((resolve) => setTimeout(resolve, 25));
  await assert.rejects(agent.send(id, 'stored', 'lost', 'second'), /断开/);
  assert.equal(calls.at(-2).method, 'session.resume');
  assert.equal(calls.at(-2).params.session_id, 'stored');
  assert.equal(calls.filter((c) => c.method === 'prompt.submit').length, 2);
  assert.equal(tickets, 3);
  assert.equal(logins, 1);
  expired = true;
  await assert.rejects(agent.sessions(id), /重新登录/);
  assert.equal(logins, 1);
  stop();
});

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 15));
  assert.ok(check());
}

test('Webapp never sends passwords as bearer tokens, API Server stays compatible', () => {
  const url = 'https://example.org';
  assert.throws(() => cloudConfig('hermes-web', { url, token: 'secret', hermesAuth: 'webapp' }), /用户名/);
  assert.throws(
    () =>
      cloudConfig('hermes-web', {
        url: 'http://remote.invalid',
        username: 'test',
        token: 'secret',
        hermesAuth: 'webapp',
      }),
    /https/,
  );
  const api = cloudConfig('hermes-web', { url, token: ' api-key ' });
  assert.equal(api.token, 'api-key');
  assert.equal(api.hermesAuth, undefined);
});
