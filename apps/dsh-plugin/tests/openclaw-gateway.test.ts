import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { CloudAgent } from '../src/runtime/cloud';

test('OpenClaw pairs and lists sessions, then sends once with the native session key', async t => {
  const server = new WebSocketServer({host:'127.0.0.1', port:0});
  t.after(() => { for (const ws of server.clients) ws.terminate(); server.close(); });
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const sent: any[] = []; const patches: any[]=[];
  server.on('connection', ws => {
    ws.send(JSON.stringify({type:'event', event:'connect.challenge', payload:{nonce:'test', ts:Date.now()}}));
    ws.on('message', raw => {
      const {method, params, id} = JSON.parse(raw.toString());
      if (method === 'connect') {
        assert.ok(params.device.signature);
        assert.equal(params.auth.token,'fake');
      }
      if (method === 'chat.send') sent.push(params);
      if(method==='sessions.patch')patches.push(params);
      const payload = method === 'connect' ? {type:'hello-ok',features:{methods:['models.list','sessions.patch']}} :
        method==='models.list'?{models:[{id:'test',provider:'cloud'}]}:
        method === 'sessions.list' ? {sessions:[{key:'agent:main:x',title:'Example'}]} : {status:'started'};
      ws.send(JSON.stringify({id,type:'res',ok:true,payload}));
    });
  });
  const values = new Map();
  const agent = new CloudAgent('openclaw', {
    load: async k => values.get(k), save: async (k,v) => values.set(k,v),
  });
  t.after(()=>agent.suspend());
  await agent.configure({url:'ws://127.0.0.1:'+addr.port,token:'fake'});
  const device = (await agent.devices()).devices[0].device_id;
  const session = (await agent.sessions(device)).items[0];
  assert.equal(session.id,'agent:main:x');
  const options=await agent.deviceOptions(device);
  assert.deepEqual(options.actions,['rename']);
  assert.equal(options.models[0].id,'cloud/test');
  await agent.sessionAction(device,session.id,'rename','Label');
  await agent.send(device,session.id,'test','prompt-id',{model:'cloud/test'});
  assert.deepEqual(patches,[{key:session.id,label:'Label'},{key:session.id,model:'cloud/test'}]);
  assert.deepEqual(sent,[{sessionKey:session.id,message:'test',idempotencyKey:'prompt-id',deliver:false}]);
});

test('OpenClaw preserves signed proxy targets on verify and restore, without exposing them in device or pairing data', async t => {
  const server = new WebSocketServer({host:'127.0.0.1', port:0});
  t.after(() => { for (const ws of server.clients) ws.terminate(); server.close(); });
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr !== 'string');
  const base = 'ws://127.0.0.1:' + addr.port;
  const target = '/proxy/?route=a&route=b&token=proxy-key&sig=a+b%2Fc%3D&empty=&tail=/';
  const paths: string[] = [], devices: string[] = [];
  server.on('connection', (ws, req) => {
    paths.push(req.url!);
    ws.send(JSON.stringify({type:'event', event:'connect.challenge', payload:{nonce:'test', ts:Date.now()}}));
    ws.on('message', raw => {
      const {method, params, id} = JSON.parse(raw.toString());
      if (method === 'connect') {
        assert.equal(params.auth.token, 'gateway-only');
        devices.push(params.device.id);
      }
      const ok = req.url === target;
      const payload = method === 'connect' ? {type:'hello-ok'} : {sessions:[]};
      ws.send(JSON.stringify({id,type:'res',ok,payload,error:ok ? undefined : {code:req.url,message:req.url}}));
    });
  });
  const saved = new Map();
  const vault = {load:async (k:string)=>saved.get(k),save:async (k:string,v:unknown)=>saved.set(k,v)};
  const agent = new CloudAgent('openclaw',vault);
  const restored = new CloudAgent('openclaw',vault);
  t.after(()=>{agent.suspend();restored.suspend();});
  const config = {url:base+target,token:'gateway-only'};
  await agent.configure(config);
  const info = await agent.devices();
  assert.equal(info.devices[0].alias,'127.0.0.1:'+addr.port);
  assert.ok(!JSON.stringify(info).includes('proxy-key'));
  assert.ok(!JSON.stringify(saved.get('openclaw-identity')).includes('proxy-key'));
  agent.suspend();
  assert.ok(await restored.restore());
  assert.deepEqual(await restored.devices(),info);
  assert.deepEqual(paths,[target,target,target]);
  assert.equal(new Set(devices).size,1);
  await assert.rejects(restored.configure({...config,url:base+'/proxy/?signature=private-value'}),
    (e:Error)=>!e.message.includes('private-value'));
  assert.notEqual(devices.at(-1),devices[0]);
  assert.ok(!JSON.stringify([...saved.values()]).includes('private-value'));
  assert.deepEqual(await restored.devices(),info);
  await restored.configure(config);
  assert.equal(devices.at(-1),devices[0]);
  await restored.configure(null);
  assert.ok(!JSON.stringify([...saved.values()]).includes('proxy-key'));
});
