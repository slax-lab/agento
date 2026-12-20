import { submitHermes } from '../src/runtime/hermes-attachments';
import { WebSocketServer } from 'ws';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import test from 'node:test';
import { CloudAgent, cloudConfig } from '../src/runtime/cloud';
import { transcript } from '../src/runtime/cloud-history';
import { readHermes } from '../src/runtime/hermes-stream';
import { createServer } from 'node:http';

import {NativeEvents} from '../src/runtime/native-events';
import {approvalCard,approvalFor,decisionFor,questionsFor} from '../src/controls';

function store() {
  const data = new Map();
  return {async load(k:string){return data.get(k)},async save(k:string,v:unknown){data.set(k,v)}};
}

test('cloud credentials stay bound to the configured endpoint',()=>{
  for(const url of ['http://example.org','https://u:pass@example.org','https://example.org?secret=x','file:///tmp/x','https://example.org/#token']){
    assert.throws(()=>cloudConfig('opencode-web',{url,token:'fake'}));
  }
  assert.equal(cloudConfig('cursor',{url:'https://other.example', token:'fake'}).url,'https://api.cursor.com');
  assert.throws(()=>cloudConfig('openclaw',{url:'ws://remote.local',token:'fake'}));
});

test('OpenClaw distinguishes transport and URL credential errors without echoing secrets',()=>{
  const config=(url:string)=>cloudConfig('openclaw',{url,token:'fake'});
  for(const url of ['wss://example.org:8443/gateway','wss://example.org/proxy/','wss://example.org/?token=hidden','wss://example.org/proxy/?id=a&id=b&sig=a%2Fb+=/','ws://localhost:18789','ws://[::1]:18789','ws://127.0.0.1:18789'])
    assert.equal(config(url).url,url);
  for(const url of ['wss://admin:hidden@example.org','wss://example.org/?token=hidden#fragment','wss://example.org/#hidden'])
    assert.throws(()=>config(url),(e:Error)=>e.message.includes('Gateway Token')&&!e.message.includes('hidden'));
  for(const url of ['ws://192.168.1.1','https://example.org'])
    assert.throws(()=>config(url),/wss:\/\//);
});

test('OpenCode lists native projects and models, routes prompts only to the session directory and rejects a broken replacement',async t=>{
  const calls:string[]=[];
  let archived=12345;
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url!,'http://localhost');
    calls.push(req.url!);
    const headers=req.headers;
    if (headers.authorization!=='Basic '+Buffer.from('opencode:fake').toString('base64')){
      res.writeHead(302,{Location:'/unexpected'});res.end();return;
    }
    const row={id:'s',title:'hello',directory:'/tmp/project',time:{updated:1730000000000}};
    if(url.pathname==='/session/s/prompt_async'){
      let body='';for await(const chunk of req) body+=chunk;
      assert.equal(url.searchParams.get('directory'),row.directory);
      assert.deepEqual(JSON.parse(body).model,{providerID:'foo',modelID:'x/y'});
      res.writeHead(204);res.end();return;
    }
    const old={...row,id:'old',time:{...row.time,archived}};
    if(url.pathname==='/session/old' && req.method==='PATCH'){
      let body='';for await(const chunk of req) body+=chunk;
      archived=JSON.parse(body).time.archived;
      res.end(JSON.stringify({...old,time:{...old.time,archived}}));return;
    }
    const values:Record<string,unknown>={
      '/experimental/session':url.searchParams.get('archived')==='true'?[row,old]:[row],'/session':row,'/project':[{worktree:row.directory}],
      '/provider':{connected:['foo'],all:[{id:'foo',models:{m:{id:'x/y'}}},{id:'bar',models:{a:{id:'y'}}}]},
    };
    res.end(JSON.stringify(values[url.pathname]));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const addr=server.address(); assert.ok(addr && typeof addr!=='string');
  const url='http://127.0.0.1:'+addr.port;
  const vault=store(),client=new CloudAgent('opencode-web',vault);
  await client.configure({url,token:'fake'});
  const device=(await client.devices()).devices[0].device_id;
  assert.deepEqual(await client.projects(device),['/tmp/project']);
  assert.equal((await client.deviceOptions(device)).models[0].id,'foo/x/y');
  const row=(await client.sessions(device)).items[0];
  assert.deepEqual((await client.archivePage(device)).items.map(s=>s.id),['old']);
  assert.equal((await client.unarchive(device,'old'))?.id,'old');
  assert.deepEqual((await client.sessions(device)).items.map(s=>s.id),['s','old']);
  assert.equal((await client.archivePage(device)).items.length,0);
  await client.send(device,row.id,'test','one',{model:'foo/x/y'});
  await assert.rejects(client.configure({url,token:'invalid'}));
  assert.ok(!calls.includes('/unexpected'));
  assert.equal((await client.devices()).devices[0].device_id,device);
  const restarted=new CloudAgent('opencode-web',vault);
  await restarted.restore();
  assert.equal((await restarted.devices()).devices[0].device_id,device);
  await client.configure(null);
  await assert.rejects(client.send(device,'s','test','two'));
  assert.equal(await client.restore(),false);
});

test('native history groups assistant and tool events under the same prompt',()=>{
 const turns=transcript([{info:{id:'u',role:'user'},parts:[{type:'text',text:'hi'}]},
 {info:{id:'a',role:'assistant'},parts:[{type:'tool',tool:'read',state:{output:'ok'}},{type:'text',text:'done'}]},
 {role:'user',content:'again'},{role:'assistant',content:[{type:'text',text:'answer'}]}],true);
 assert.deepEqual(turns.map(t=>t.status),['ended','running']);
 assert.deepEqual(turns[0].items.map(i=>i.type),['user_message','tool_call','assistant_message']);
 assert.equal(turns[1].items[1].text,'answer');
});

test('Cursor uses the provider agent id, one launch, cached repos, v1 runs and full conversation history',async t=>{
 const client=new CloudAgent('cursor',store()),calls:string[]=[];
 const bodies:any[]=[];
 t.mock.method(globalThis,'fetch',async (url:URL,opts:any)=>{
   assert.equal(url.origin,'https://api.cursor.com');
   calls.push(url.pathname);
   if(opts.body)bodies.push(JSON.parse(opts.body));
   const agent={id:'bc01',name:'cloud'};
   const result:Record<string,any>={
    '/v1/agents':opts.body?{agent}:{items:[agent]},
    '/v1/agents/bc01/runs':opts.body?{run:{id:'r'}}:{items:[{status:'FINISHED'}]},
    '/v1/repositories':{items:[{url:'https://github.com/org/repo'}]},
    '/v0/agents/bc01/conversation':{messages:[{id:'x',type:'user_message',text:'first'},{id:'y',type:'assistant_message',text:'done'}]},
   };
   return Response.json(result[url.pathname]);
 });
 await client.configure({url:'',token:'fake'});
 const device=(await client.devices()).devices[0].device_id;
 await Promise.all([client.projects(device),client.projects(device)]);
 assert.equal(calls.filter(p=>p==='/v1/repositories').length,1);
 await assert.rejects(client.launch(device,'/tmp/project/local','bad'));
 const row=await client.launch(device,'/org/repo','first','model');
 assert.equal(row.id,'bc01');
 assert.deepEqual(bodies[0],{repos:[{url:'https://github.com/org/repo'}],prompt:{text:'first'},model:{id:'model'}});
 await client.send(device,row.id,'again','2');
 assert.deepEqual(bodies[1],{prompt:{text:'again'}});
 await new Promise<void>((resolve,reject)=>{
   const off=client.watch(device,row.id,f=>{
     off();try{assert.equal(f.turns[0].items[1].text,'done');resolve()}catch(e){reject(e)}
   },()=>{});
 });
 client.suspend();
});

test('Hermes consumes split SSE frames and never acknowledges a missing run',async()=>{
 const run={id:'id',controller:new AbortController(),prompt:'hi',reply:''};
 const bytes=new TextEncoder().encode(': keepalive\n\nevent: run.started\r\ndata: {"run_id":"r"}\r\n\r\nevent: assistant.delta\ndata: {"delta":"好"}\n\nevent: done\ndata: {}\n\n');
 const res=new Response(new ReadableStream({start(c){for(const b of bytes)c.enqueue(Uint8Array.of(b));c.close()}}),{headers:{'content-type':'text/event-stream'}});
 let accepted=0;
 await readHermes(res,run,()=>{},()=>accepted++);
 assert.equal(accepted,1);assert.equal(run.id,'r');assert.equal(run.reply,'好');
 await assert.rejects(readHermes(new Response(''),run,()=>{},()=>accepted++));
 assert.equal(accepted,1);
});
test('native card leaves ordinary buttons to DSH and never persists denials for allow-only scopes',()=>{
 const ev=new NativeEvents();
 ev.addRequest('permission:1',{permission:'bash',patterns:['ls']});
 const ordinary=approvalFor('opencode',ev.pending.get('permission:1'));
 const card=approvalCard({...ordinary,key:'a',origin:{agent:'OpenCode',device:'Mac'}});
 assert.equal(card.subject.name,'OpenCode · Mac');
 assert.ok(card.warning);
 assert.equal(approvalCard({...ordinary,key:'feedback',origin:{provider:'relay',sourceProvider:'kimi-local'}}).callId,'feedback');
 assert.ok(!('callId' in card)&&!('remember' in card)&&!('allowLabel' in card));
 assert.throws(()=>decisionFor(ordinary,'approved','session'));
 ev.update('approval.request',{request_id:'r',choices:['once','session','deny']});
 const ask=approvalFor('hermes-web',ev.pending.get('approval:r'));
 assert.equal(approvalCard({...ask,key:'r'}).callId,'r');
 assert.deepEqual(decisionFor(ask,'approved','session'),{decision:'approved',scope:'session'});
 assert.throws(()=>decisionFor(ask,'approved','remember'));
 ev.addRequest('question:q',{},[{question:'pick',multiple:true,options:[{label:'opt'}]}]);
 assert.ok(questionsFor(ev.pending.get('question:q')!.request)[0].multi);
 ev.update('message.complete',{});
 assert.equal(ev.pending.size,0);
});
test('task and tool events preserve child identity and distinguish failed writes',()=>{
 const e=new NativeEvents();
 e.update('subagent.start',{child_session_id:'child',goal:'check'});
 e.update('subagent.complete',{child_session_id:'child'});
 assert.equal(e.tasks.get('child')?.outcome,'completed');
 e.update('tool.start',{tool_id:'write',name:'write_file',args:{path:'test'}});
 e.update('tool.complete',{tool_id:'write',result:{error:'refused'}});
 assert.equal(e.items.get('write')?.outcome,'failed');
 const [turn]=transcript([{role:'assistant',tool_calls:[{id:'a',function:{name:'get',arguments:'{}'}}]},{role:'tool',tool_call_id:'a',content:'result'}],false);
 assert.equal(turn.items.length,1);assert.equal(turn.items[0].output,'result');
});

test('OpenClaw subscribes only with negotiated approval scopes and uses a single session decision',async t=>{
  const ws=new WebSocketServer({host:'127.0.0.1',port:0});
  const calls:any[]=[];
  const sessionKey='agent:main:a';
  const approval={id:'req',status:'pending',expiresAtMs:Date.now()+60000,presentation:{kind:'exec',commandText:'echo ok',allowedDecisions:['allow-once','deny']}};
  const client=new CloudAgent('openclaw',store());
  t.after(()=>{client.suspend();for(const s of ws.clients)s.terminate();ws.close()});
  await once(ws,'listening');
  ws.on('connection',socket=>{
    socket.on('message',data=>{
      const req=JSON.parse(data.toString());
      calls.push(req);
      const payload:Record<string,any>={
        connect:{type:'hello-ok',auth:{scopes:req.params.scopes},features:{methods:['sessions.messages.subscribe','sessions.messages.unsubscribe','approval.resolve','chat.send','sessions.goal.update','sessions.branches.list','artifacts.list','artifacts.download']}},
        'sessions.list':{sessions:[{key:sessionKey}]},'chat.history':{messages:[]},
        'sessions.messages.subscribe':{approvalReplay:{sessionKey,approvals:[{...approval,id:'wrong',sourceSessionKey:'other'},approval]}},
        'chat.send':{runId:'run'},
        'artifacts.list':{artifacts:[{sessionKey,id:'abc',download:{mode:'bytes'},title:'image'},{sessionKey:'other',id:'bad'}]},
        'artifacts.download':{artifact:{sessionKey:'other',id:'abc'},encoding:'base64',data:'eA=='},
        'approval.resolve':{applied:true,approval:{id:'req',status:'allowed'}},
      };
      socket.send(JSON.stringify({type:'res',id:req.id,ok:true,payload:payload[req.method]||{}}));
    });
    socket.send(JSON.stringify({type:'event',event:'connect.challenge',payload:{nonce:'a',ts:Date.now()}}));
  });
  const address=ws.address();
  assert.ok(address&&typeof address!=='string');
  await client.configure({url:'ws://127.0.0.1:'+address.port,token:'fake',approvals:true});
  const device=(await client.devices()).devices[0].device_id;
  const row=(await client.sessions(device)).items[0];
  const pending:string[]=[];
  let stop=()=>{};
  await new Promise<void>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('no replay')),3500);
    stop=client.watch(device,row.id,f=>{
      if(f.type==='interaction'&&f.status==='pending'){
        pending.push(f.interaction_id);clearTimeout(timer);resolve();
      }
    },()=>{});
  });
  assert.deepEqual(pending,['claw:req']);
  assert.equal(calls.find(r=>r.method==='sessions.messages.subscribe').params.includeApprovals,true);
  await assert.rejects(client.answer(device,row.id,'claw:req',{decision:'approved',scope:'remember'}));
  await assert.rejects(client.send(device,row.id,'goal','g',{goal:'goal'}),/审批/);
  await client.answer(device,row.id,'claw:req',{decision:'approved'});
  await assert.rejects(client.answer(device,row.id,'claw:req',{decision:'approved'}));
  const found=await client.native(device,row.id,'',{op:'artifacts'});
  assert.deepEqual((found as any).rows.map((a:any)=>a.id),['abc']);
  await assert.rejects(client.native(device,row.id,'',{op:'artifactBytes',id:'abc'}),/无法确认会话产物/);
  await client.send(device,row.id,'goal','g',{goal:'goal'});
  assert.equal(calls.find(r=>r.method==='chat.send').params.intent.kind,'session-goal-start');
  assert.deepEqual(calls.filter(r=>r.method==='approval.resolve').map(r=>r.params),[{kind:'exec',id:'req',decision:'allow-once'}]);
  stop();
});

test('Hermes submits native file references and rolls staged images back on failure',async()=>{
  const attachments=[{id:'1',name:'a.png',data:'YWJj',size:3,mime:'image/png'}, {id:'2',name:'b.bin',data:'eA==',size:1,mime:'application/octet-stream'}];
  const calls:string[]=[];
  const rpc=async(method:string,args:Record<string,unknown>)=>{
    calls.push(method);
    if(method==='image.attach_bytes')return {attached:true,path:'img'};
    if(method==='image.detach'){assert.equal(args.path,'img');return {detached:true}}
    assert.equal(args.data_url,'data:application/octet-stream;base64,eA==');
    return {attached:true,ref_text:'@file:uploads/b.bin'};
  };
  await submitHermes(rpc,'hi',attachments,async prompt=>{assert.equal(prompt,'hi\n@file:uploads/b.bin')});
  assert.deepEqual(calls,['image.attach_bytes','file.attach']);
  const fail=async(m:string,args:Record<string,unknown>)=>m==='file.attach'?{}:rpc(m,args);
  await assert.rejects(submitHermes(fail,'hi',attachments,async()=>assert.fail()),/文件上传/);
  assert.equal(calls.at(-1),'image.detach');
  await assert.rejects(submitHermes(async(m,args)=>m==='image.detach'?{detached:false}:fail(m,args),'hi',attachments,async()=>assert.fail()),/清空远端图片/);
});
