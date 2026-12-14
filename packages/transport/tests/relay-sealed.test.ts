import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { encodeSecret, SealedChannel, PhoneChannel, maxContent } from '../src/sealed';
import { pairingLink, parsePairingLink } from '../src/protocol';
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
