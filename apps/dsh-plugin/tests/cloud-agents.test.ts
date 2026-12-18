import assert from 'node:assert/strict';
import test from 'node:test';
import { CloudAgent, cloudConfig } from '../src/runtime/cloud';
import { transcript } from '../src/runtime/cloud-history';
import { readHermes } from '../src/runtime/hermes-stream';
import { createServer } from 'node:http';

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
    const values:Record<string,unknown>={
      '/experimental/session':[row],'/session':row,'/project':[{worktree:row.directory}],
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
