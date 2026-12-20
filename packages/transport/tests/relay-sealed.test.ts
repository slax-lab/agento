import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { secureVersion, framing, encodeSecret, SealedChannel, PhoneChannel, maxContent } from '../src/sealed';
import { pairingLink, parsePairingLink, RelayTransport, type RelaySocket } from '../src/protocol';
const random = () => encodeSecret(randomBytes(32));
const pair = { hostId: random(), deviceId: random(), secret: random() };
const first = random(), second = random();
const channel = (host: boolean) => new SealedChannel(pair, first, second, host);

test('per-message compression and directional encryption, including Unicode and large patches', () => {
  const a = channel(true), b = channel(false);
  const message = { type: 'event', event: 'chat', data: '保密🔑'.repeat(20000) };
  const box = a.seal(message);
  assert.ok(box.length < 5000);
  assert.throws(() => a.open(box));
  assert.deepEqual(b.open(box), message);
  assert.throws(() => b.open(box));
  const reply = { type: 'request', method: 'send', params: { text: 'private' } };
  const next = b.seal(reply);
  assert.equal(next.includes('private'), false);
  assert.deepEqual(a.open(next), reply);
  assert.throws(() => b.seal({ type: 'request', data: 'a'.repeat(maxContent) }), /过大/);
});

test('modified, out-of-order, cross-device, old-session and wrong-key traffic is rejected', () => {
  const a = channel(true), b = channel(false);
  const x = a.seal({ type: 'event', data: 1 }), y = a.seal({ type: 'event', data: 2 });
  assert.throws(() => b.open(y));
  assert.throws(() => b.open((x.startsWith('A') ? 'B' : 'A') + x.slice(1)));
  for (const field of ['hostId', 'deviceId', 'secret'])
    assert.throws(() => new SealedChannel({ ...pair, [field]: random() }, first, second, false).open(x));
  assert.throws(() => new SealedChannel(pair, random(), second, false).open(x));
  assert.equal(b.open(x).data, 1); assert.equal(b.open(y).data, 2);
});

test('no plaintext fallback or secret in the pairing request and hello', () => {
  const ticket = random(), link = pairingLink(ticket, pair.secret);
  assert.deepEqual(parsePairingLink(link), { ticket, secret: pair.secret });
  assert.throws(() => parsePairingLink(link.split('#')[0]));
  assert.equal(link.split('#')[0].includes(pair.secret), false);
  const client = new PhoneChannel(pair, random);
  assert.equal(JSON.stringify(client.hello()).includes(pair.secret), false);
  assert.throws(() => client.receive({ type: 'event', event: 'chat' }));
  assert.throws(() => client.wrap({ type: 'request' }));
});

test('multipart frames stay under relay limits, preserve Unicode and require negotiation', () => {
  const a = channel(false), b = channel(true);
  const large = { type: 'request', method: 'steer', params: { text: '中文🪴'.repeat(16000), data: randomBytes(512 * 1024).toString('base64') } };
  assert.throws(() => [...a.boxes(large, false)], /更新/);
  const parts = [...a.boxes(large, true)];
  assert.ok(parts.length > 1);
  for (const box of parts.slice(0, -1)) {
    assert.ok(box.length + 512 < 256 * 1024);
    assert.equal(b.receive(box, true), undefined);
  }
  assert.deepEqual(b.receive(parts.at(-1), true), large);
  const reply = { type: 'event', event: 'chat', data: 'x'.repeat(maxContent + 1) };
  let value;
  for (const box of b.boxes(reply, true)) value = a.receive(box, true);
  assert.deepEqual(value, reply);
  assert.deepEqual(a.receive(b.seal({ type: 'response', id: 'next' }), true), { type: 'response', id: 'next' });
});

test('reject interleaved or unbounded parts before accepting any command', () => {
  for (const total of [Number.MAX_SAFE_INTEGER, 2 ** 20]) {
    const a = channel(false), b = channel(true);
    const box = a.seal({ type: 'part', offset: 0, total, data: randomBytes(128 * 1024).toString('base64') });
    if (total === Number.MAX_SAFE_INTEGER) assert.throws(() => b.receive(box, true));
    else {
      assert.equal(b.receive(box, true), undefined);
      assert.throws(() => b.receive(a.seal({ type: 'request' }), true));
    }
  }
});

test('pings from the relay cannot keep a lost encrypted peer online', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date', 'setTimeout'], now: 1000 });
  const sent: any[] = [];
  let closed = false;
  const socket: RelaySocket = { onopen:null, onmessage:null, onclose:null, onerror:null,
    send: raw => sent.push(JSON.parse(raw)), close: () => { closed = true; } };
  const transport = new RelayTransport({ server:'https://relay.invalid', auth:{}, phone:{pair, random:()=>first},
    socket:()=>socket, message:()=>{}, status:()=>{}, unauthorized:()=>{} });
  t.after(()=>transport.stop());
  transport.start();
  const host = channel(true);
  const emit = (packet:unknown) => socket.onmessage!({ data:JSON.stringify(packet) });
  emit({type:'ready', online:true});
  emit({type:'event',event:secureVersion,data:{nonce:second,box:host.seal({type:'welcome',framing})}});
  assert.equal(host.open(sent.at(-1).params).type,'confirm');
  t.mock.timers.tick(15000);
  assert.equal(host.open(sent.at(-1).params).type,'probe');
  emit({type:'event',event:secureVersion,data:host.seal({type:'event',event:'heartbeat'})});
  const write = transport.request('send',{text:'once'});
  for(let i=0;i<9;i++){ emit({type:'ping'}); t.mock.timers.tick(5000); }
  assert.equal(closed,false);
  t.mock.timers.tick(5000);
  assert.equal(closed,true);
  await assert.rejects(write,/连接中断/);
});

test('a host socket write failure immediately invalidates the stream', t => {
  let closed = 0;
  const socket: RelaySocket = { onopen:null, onmessage:null, onclose:null, onerror:null,
    send: () => { throw Error('write failed'); }, close: () => { closed++; } };
  const transport = new RelayTransport({ server:'https://relay.invalid', auth:{},
    socket:()=>socket, message:()=>{}, status:()=>{}, unauthorized:()=>{} });
  t.after(()=>transport.stop());
  transport.start();
  socket.onmessage!({data:JSON.stringify({type:'ready'})});
  assert.throws(()=>transport.send({type:'event',event:secureVersion}),/write failed/);
  assert.equal(closed,1);
  assert.throws(()=>transport.send({type:'event',event:secureVersion}),/尚未就绪/);
});
