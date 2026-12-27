import assert from 'node:assert/strict';
import test from 'node:test';
import { DesktopHost } from '../src/runtime/desktop';
import { NativeDesktop, nativeDevice } from '../src/runtime/desktop-dsh';
import { localDSH } from '../src/native-desktop.mjs';
import { desktopGrant } from '@agento/transport/desktop-grant';
import { artifactLimit } from '@agento/core/artifacts';

test('paired native DSH reads exactly the six-byte file view and preserves binary and empty files', async t => {
  const scope = { sessionId: 'chat', workspaceRoot: '/project' };
  let data: Uint8Array = Buffer.from('prefixhello\nsuffix').subarray(6, 12);
  const fixture = {
    hidden: () => false, preferences: { ready: Promise.resolve() },
    ctx: {
      workspaceRegistry: { archivedSessionIds: [] },
      sessionController: { list: () => ({ items: [scope] }) },
      workspaceFiles: {
        scopeOf: () => scope, stat: () => ({ bytes: data.byteLength }),
        list: () => ({ entries: [{ name: 'file.txt', type: 'file' }] }),
        readBytes(actual: object, path: string, options: object) {
          assert.equal(actual, scope);
          assert.equal(path, 'file.txt');
          assert.deepEqual(options, {});
          return { data, bytes: data.byteLength, offset: 0, eof: true, absolutePath: '/project/file.txt' };
        },
      },
    },
  };
  const native = new NativeDesktop(input => localDSH(fixture, input as Parameters<typeof localDSH>[1]));
  t.after(() => native.api.suspend());
  await native.list(false);
  assert.equal((await native.directory('chat', '/project', '/project')).entries[0].name, 'file.txt');
  const read = () => native.read('chat', '/project/file.txt', '/project');
  assert.deepEqual(await read(), { dataBase64: 'aGVsbG8K' });
  data = Uint8Array.of(0, 255, 128);
  assert.deepEqual(await read(), { dataBase64: 'AP+A' });
  data = new Uint8Array();
  assert.deepEqual(await read(), { dataBase64: '' });
  await assert.rejects(native.read('chat', '/other/file.txt', '/project'), /工作目录/);
});

test('native DSH file reads reject mixed scopes, partial replies, changed access and oversized data', async () => {
  let scopeId = 'other', size = 1, reads = 0, hidden = false;
  let result: object = { data: Uint8Array.of(1), offset: 0, bytes: 1, eof: true };
  const fixture = {
    hidden: () => hidden,
    ctx: { workspaceFiles: {
      scopeOf: () => ({ sessionId: scopeId }), stat: () => ({ bytes: size }),
      readBytes() { reads++; return result; },
    } },
  };
  const read = (extra = {}) => localDSH(fixture, {
    endpoint: 'workspaceFiles/readBytes', signal: new AbortController().signal, emit() {},
    args: { workspaceFileScopeId: 'chat', path: 'file.txt', ...extra },
  });
  await assert.rejects(read(), /工作区/);
  scopeId = 'chat';
  for (const path of ['../secret', '/other', 'nested/../secret', 'a\\..\\secret', 'file:///secret'])
    await assert.rejects(read({ path }), /工作区/);
  await assert.rejects(read({ request: { sessionId: 'other' } }), /工作区/);
  await assert.rejects(read({ options: { range: { offset: 1 } } }), /读取范围/);
  size = artifactLimit + 1;
  await assert.rejects(read(), /8 MB/);
  assert.equal(reads, 0);
  size = 1;
  result = { data: new Uint8Array(artifactLimit + 1), offset: 0, eof: true };
  await assert.rejects(read(), /8 MB/);
  result = { data: Uint8Array.of(1), bytes: 2, offset: 1, eof: false };
  await assert.rejects(read(), /不完整/);
  result = { data: 'invalid' };
  await assert.rejects(read(), /字节/);
  fixture.ctx.workspaceFiles.readBytes = () => { hidden = true; return { data: Uint8Array.of(1) }; };
  await assert.rejects(read(), /工作区/);
});

test('native DSH 0.4 derives desktop locations from the authorized scope only', async () => {
  const calls: unknown[] = [];
  let hidden = false;
  const root = { host: { kind: 'local' } as { kind: string; id?: string }, rootDir: '/project' };
  const scope = { sessionId: 'chat', roots: [root] };
  const fixture = {
    hidden: () => hidden,
    ctx: { workspaceFiles: {
      scopeOf: () => scope,
      list(actual: object, target: object) {
        assert.equal(actual, scope);
        calls.push(target);
        return { entries: [] };
      },
      stat(actual: object, target: object) {
        assert.equal(actual, scope);
        calls.push(target);
        return { bytes: 2 };
      },
      readBytes(actual: object, target: object) {
        assert.equal(actual, scope);
        calls.push(target);
        return { data: Buffer.from('ok'), bytes: 2, offset: 0, eof: true };
      },
    } },
  };
  const invoke = (method: string, path: string, extra = {}) => localDSH(fixture, {
    endpoint: 'workspaceFiles/' + method, signal: new AbortController().signal, emit() {},
    args: { workspaceFileScopeId: 'chat', path, ...extra },
  });
  await invoke('list', '.');
  assert.deepEqual(await invoke('readBytes', 'file.txt'), { dataBase64: 'b2s=' });
  root.host = { kind: 'exec-host', id: 'ssh' };
  await invoke('list', 'sub');
  await invoke('readBytes', 'sub/file.txt');
  assert.deepEqual(calls, [
    { path: '/project' }, { path: '/project/file.txt' }, { path: '/project/file.txt' },
    { path: '/project/sub', hostId: 'ssh' },
    { path: '/project/sub/file.txt', hostId: 'ssh' }, { path: '/project/sub/file.txt', hostId: 'ssh' },
  ]);
  await assert.rejects(invoke('list', '.', { location: { hostId: 'another', path: '/' } }), /工作区/);
  root.host = { kind: 'exec-host' };
  await assert.rejects(invoke('list', '.'), /工作区/);
  root.host = { kind: 'local' };
  scope.roots.push(root);
  await assert.rejects(invoke('list', '.'), /工作区/);
  scope.roots.pop();
  fixture.ctx.workspaceFiles.list = () => { hidden = true; return { entries: [] }; };
  await assert.rejects(invoke('list', '.'), /工作区/);
  assert.equal(calls.length, 6);
});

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
  assert.deepEqual(await native.mark('chat',5,true,true),{synced:true});
  assert.deepEqual(await native.mark('chat',4,false),{synced:true});
  state.manualUnread = true;
  assert.deepEqual(await native.mark('chat',5,true,true),{stale:true});
  assert.deepEqual(calls,[
    ['chat',{type:'read',throughTurn:5}],
    ['chat',{type:'acknowledge',throughTurn:5}],
    ['chat',{type:'unread'}],
  ]);
});
