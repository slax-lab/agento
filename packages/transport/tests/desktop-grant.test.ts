import { RelayHost } from '../src/host';
import { relayServer } from '../src/protocol';
import assert from 'node:assert/strict';
import test from 'node:test';
import { canExecute, desktopGrant, grantedDevices } from '../src/desktop-grant';

test('old and new desktop grants never extend execution to another Agent', () => {
  const one = { deviceId: 'a', write: true };
  assert.equal(canExecute(one, 'a'), true);
  assert.equal(canExecute(one, 'b'), false);
  assert.equal(canExecute({ deviceIds: ['a', 'b'], write: true }, 'b'), true);
  const mixed = desktopGrant(['b', 'a', 'b'], true, ['a']);
  assert.equal(mixed.write, false);
  assert.equal(canExecute(mixed, 'b'), false);
  assert.equal(canExecute(mixed, 'a'), true);
  assert.deepEqual(grantedDevices(mixed), ['b', 'a']);
  assert.throws(() => desktopGrant(['a'], true, ['b']));
  assert.throws(() => desktopGrant(['a'], true, 'a'));
  assert.equal(canExecute({ deviceIds: ['a'], write: true, writeIds: [] }, 'a'), false);
  assert.equal(desktopGrant(['a', 'b'], false, ['b', 'a']).write, true);
});

test('a failed save never briefly grants access, and device pairs cannot change phone scopes', async () => {
  const previous = { deviceId: 'a', write: false };
  const host = new RelayHost({
    load: async () => ({
      server: relayServer(),
      hostId: 'host',
      token: 'fixture',
      enabled: false,
      grants: { desk: previous },
      deviceKeys: { desk: 'desk', phone: 'phone' },
    }),
    save: async () => {
      assert.deepEqual(host.desktopGrant('desk'), previous);
      throw Error('disk full');
    },
    random: () => '',
    changed: () => {},
    join: () => {},
    leave: () => {},
    socket: () => {
      throw Error('unexpected socket');
    },
    command: async () => {},
    request: async () => {
      throw Error('unexpected request');
    },
  });
  await host.restore();
  const next = desktopGrant(['a', 'b'], true);
  const reset = () => assert.fail('no access changes expected');
  await assert.rejects(host.changeDesktopGrant('phone', next, reset), /配对已失效/);
  await assert.rejects(host.changeDesktopGrant('desk', next, reset), /无法保存/);
  assert.deepEqual(host.desktopGrant('desk'), previous);
  assert.equal(host.desktopGrant('phone'), undefined);
});

test('offline revoke forgets only the selected computer, including after restart',async()=>{
  const pairs=['first','second'];
  let saved:any={server:relayServer(),hostId:'test',enabled:false,
    deviceKeys:{first:'a',second:'b'},grants:{first:desktopGrant(['a'],true),second:desktopGrant(['b'],false)},
    paired:pairs.map(id=>({id,name:id,online:false,createdAt:''}))};
  let devices:string[]=[];
  const create=()=>new RelayHost({
    load:async()=>saved,save:async value=>{saved=structuredClone(value);},
    changed:state=>{devices=state.devices.map(d=>d.id);},
    random:()=>'',join:()=>{},leave:()=>{},command:async()=>{},
    request:async()=>assert.fail(),socket:()=>assert.fail()
  });
  const host=create();
  await host.restore();
  await host.revoke('first');
  assert.deepEqual(saved.pendingRevokes,['first']);
  assert.deepEqual(saved.deviceKeys,{second:'b'});
  const next=create();
  await next.restore();
  assert.deepEqual(devices,['second']);
  assert.equal(next.desktopGrant('first'),undefined);
  assert.deepEqual(next.desktopGrant('second'),desktopGrant(['b'],false));
});
