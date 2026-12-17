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
  const sent: any[] = [];
  server.on('connection', ws => {
    ws.send(JSON.stringify({type:'event', event:'connect.challenge', payload:{nonce:'test', ts:Date.now()}}));
    ws.on('message', raw => {
      const {method, params, id} = JSON.parse(raw.toString());
      if (method === 'connect') {
        assert.ok(params.device.signature);
        assert.equal(params.auth.token,'fake');
      }
      if (method === 'chat.send') sent.push(params);
      const payload = method === 'connect' ? {type:'hello-ok'} :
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
  await agent.send(device,session.id,'test','prompt-id');
  assert.deepEqual(sent,[{sessionKey:session.id,message:'test',idempotencyKey:'prompt-id',deliver:false}]);
});
