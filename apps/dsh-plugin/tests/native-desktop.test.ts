import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopHost } from '../src/runtime/desktop';
import { NativeDesktop, nativeDevice } from '../src/runtime/desktop-dsh';
import { localDSH } from '../src/native-desktop.mjs';
import { desktopGrant } from '@agento/transport/desktop-grant';

test('native DSH is opt-in, filters imported sessions, and enforces live grant changes', async () => {
  let grant = desktopGrant([], false, [], true);
  const fixture = {
    hidden: (id: string) => id === 'hidden',
    preferences: { ready: Promise.resolve() },
    ctx: {
      workspaceRegistry: { archivedSessionIds: ['archive'] },
      sessionController: {
        list: () => ({
          items: ['archive', 'chat', 'agent-connect-private', 'hidden', 'empty'].map((sessionId) => ({
            sessionId,
            blank: sessionId === 'empty',
            cwd: '/tmp',
            projections: { values: { title: sessionId } },
          })),
        }),
        create: () => ({ sessionId: 'created' }),
        prompt: (request: any) => ({ accepted: request.sessionId }),
      },
    },
  };
  const host = new DesktopHost(
    { scope: () => grant } as any,
    { snapshot: () => ({ devices: [] }) } as any,
    {} as any,
    async () => assert.fail(),
  );
  host.native = new NativeDesktop((input) => localDSH(fixture, input as Parameters<typeof localDSH>[1]));
  const id = nativeDevice.id;
  assert.equal(host.shareable()[0].id, id);
  const call = (op: string, params = {}) => host.request('peer', op, { provider: 'deepseek', ...params });
  assert.deepEqual((await call('info')).agents, []);
  await assert.rejects(call('sessions'), /未共享/);
  grant = desktopGrant([id], false);
  const { targetId } = (await call('info')).agents[0];
  await assert.rejects(call('sessions'), /未共享/);
  assert.deepEqual(
    (await call('sessions', { targetId })).items.map((s: any) => s.id),
    ['chat'],
  );
  assert.deepEqual(
    (await call('archives', { targetId })).items.map((s: any) => s.id),
    ['archive'],
  );
  await assert.rejects(call('create', { targetId, cwd: '/tmp' }), /仅可浏览/);
  grant = desktopGrant([id], true);
  await assert.rejects(call('send', { targetId, id: 'agent-connect-private', text: 'test' }), /未找到/);
  const created = await call('create', { targetId, cwd: '/tmp' });
  await call('sessions', { targetId });
  const send = () => call('send', { targetId, id: created.id, text: 'hello', messageId: 'test' });
  assert.deepEqual(await send(), { accepted: 'created' });
  grant = desktopGrant([id], false);
  await assert.rejects(send(), /仅可浏览/);
  host.native.api.suspend();
});

test('a native desktop forwards the DSH read position and never acknowledges an unseen turn', async t => {
  const calls: any[] = [];
  const state = {sessionId:'chat',completedTurn:5,readTurn:4,manualUnread:false};
  const fixture = {
    hidden: () => false, preferences: {ready:Promise.resolve()},
    ctx:{sessionController:{list:()=>({items:[{sessionId:'chat'}]})},workspaceRegistry:{archivedSessionIds:[]}},
    nativeStatus:{
      async *follow(signal:AbortSignal) {
        yield {type:'baseline',items:[state]};
        await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      },
      mark:(id:string,action:object)=>calls.push([id,action]),
    },
  };
  const native=new NativeDesktop(input=>localDSH(fixture,input as Parameters<typeof localDSH>[1]));
  t.after(()=>native.api.suspend());
  const [chat]=(await native.list(false)).items;
  assert.equal(chat.forwardedRead?.version,5);
  assert.equal(chat.unread,true);
  assert.deepEqual(await native.mark('chat',4,true),{stale:true});
  assert.deepEqual(await native.mark('chat',5,true),{synced:true});
  assert.deepEqual(calls,[['chat',{type:'read',throughTurn:5}]]);
});
