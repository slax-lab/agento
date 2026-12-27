import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspaceClient } from '../src/workspace-access.mjs';
import { forgeRegistry } from '../src/registry.mjs';
import { workspaceCall, terminalOwner, fileResult } from '../src/workspace-files.mjs';

const id = 'agent-connect-fixture';
function setup() {
  const row = { id: 'k', cwd: '/repo', deviceId: 'device', provider: 'codex' };
  const device = { id: 'device', provider: 'codex', status: 'online', access: 'ready', remoteId: 'server' };
  const paths: string[] = [];
  const source = {
    rows: new Map([[id, { row }]]),
    index: { devices: [device] },
    async call(method: string, args: any) {
      assert.equal(method, 'studio');
      assert.equal(args.key, row.id);
      paths.push(args.path);
      if (args.action === 'directory')
        return {
          entries: [
            { name: '文 件.md', type: 'file' },
            { name: '../other', type: 'file' },
          ],
        };
      assert.equal(args.action, 'artifact');
      return { path: args.path, dataBase64: Buffer.from('一\n二\n三\n').toString('base64') };
    },
  };
  const abort = new AbortController();
  const call = (method: string, ...args: unknown[]) =>
    workspaceCall(source, {}, method, id, ...args, abort.signal);
  return { source, device, row, paths, call, abort };
}

test('DSH workspaceFiles resolves imported IDs separately; native scopes, Agent RPCs and terminal invocation stay native', () => {
  const descriptors: any = {
    'workspaceFiles/read': {
      namespace: 'workspaceFiles',
      service: 'workspaceFiles',
      parameters: [{ lookup: 'workspaceFileScope', wire: 'workspaceFileScopeId' }],
    },
    'terminal/attach': {
      namespace: 'terminal',
      service: 'terminalController',
      parameters: [{ lookup: 'agent' }],
    },
    'other/read': { namespace: 'other', parameters: [{ lookup: 'agent' }] },
  };
  const registry = forgeRegistry(
    {
      local: { get: (k: string) => descriptors[k] },
      lookups: { get: () => ({ resolve: (id: string) => ({ sessionId: id }) }) },
    },
    (id: string) => ({ id }),
  );
  const read = registry.local.get('workspaceFiles/read');
  const scope = registry.lookups.get(read.parameters[0].lookup);
  assert.equal(read.service, 'agentConnectFiles');
  assert.equal(read.parameters[0].wire, 'workspaceFileScopeId');
  assert.deepEqual(scope.resolve('dsh'), { sessionId: 'dsh' });
  assert.equal(scope.resolve(id), id);
  const term = registry.local.get('terminal/attach');
  assert.equal(term.service, 'terminalController');
  assert.deepEqual(registry.lookups.get(term.parameters[0].lookup).resolve(id), { id });
  assert.equal(registry.local.get('other/read'), descriptors['other/read']);
  const native = { sessionId: 'local' };
  assert.equal(workspaceCall({}, { read: (scope: any) => scope }, 'read', native), native);
});

test('DSH file tabs read UTF-8 pages, raw bytes, and relative assets through the owning device', async () => {
  const { call, paths } = setup();
  const res = await call('read', '/repo/文 件.md', { offset: 2, limit: 1 });
  assert.equal(res.text, '二');
  assert.equal(res.lines, 1);
  assert.equal(res.eof, false);
  assert.equal((await call('read', '文 件.md', { offset: 3 })).eof, true);
  assert.equal((await call('read', '文 件.md', { offset: 6 })).lines, 0);
  assert.equal((await call('stat', '文 件.md')).version, res.version);
  const bytes = await call('readBytes', '../img/a.png', {
    baseFile: 'pages/index.html',
    range: { offset: 4, length: 3 },
  });
  assert.equal(Buffer.from(bytes.data).toString(), '二');
  assert.equal(paths.at(-1), '/repo/img/a.png');
  assert.equal(bytes.eof, false);
  const raw = Buffer.from([0, 255, 37]);
  const pdf = fileResult('readBytes', '/repo/p.pdf', raw);
  assert.ok('data' in pdf);
  assert.deepEqual([...pdf.data], [0, 255, 37]);
  assert.throws(() => fileResult('read', '/repo/p.pdf', raw));
  assert.throws(() => fileResult('read', '/repo/x', raw, { offset: 0 }));
});

test('workspace routing never falls back to a local path after unpair, cancellation or a forged ID', async () => {
  const { source, device, paths, call, abort } = setup();
  for (const path of ['../else', '/repo2/foo', 'file:///foo', 'https://example.com', '//host', 'a\0b']) {
    assert.throws(() => call('read', path, {}));
  }
  assert.throws(() => call('readBytes', '../../x', { baseFile: 'docs/page.html' }));
  assert.throws(() => terminalOwner({}, source, id), /远程/);
  assert.throws(() => workspaceCall(source, {}, 'read', id + 'fake', 'f', {}, abort.signal), /离线/);
  device.access = 'unknown';
  assert.throws(() => call('read', 'f', {}), /离线/);
  device.access = 'ready';
  abort.abort();
  assert.throws(() => call('list', ''));
  assert.equal(paths.length, 0);
});

test('remote Kimi files in additional project directories go to the host, which checks its own roots', async () => {
  const { call, paths, row, device } = setup();
  row.provider = device.provider = 'kimi';
  assert.equal((await call('read', '/monitor/agent/a.md', {})).text, '一\n二\n三');
  assert.equal(paths.at(-1), '/monitor/agent/a.md');
  await call('readBytes', 'img/b.png', { baseFile: '/monitor/page.html' });
  assert.equal(paths.at(-1), '/monitor/img/b.png');
  for (const path of ['/', 'file:///foo', '//host', 'a\0b']) assert.throws(() => call('read', path, {}));
  assert.throws(() => call('list', '/monitor'), /项目目录/);
  row.provider = device.provider = 'codex';
  assert.throws(() => call('read', '/monitor/agent/a.md', {}), /项目目录/);
});

test('workspace list and search return only safe relative children and close their observation on cancel', async () => {
  const { call, abort } = setup();
  assert.deepEqual((await call('list', '')).entries, [{ name: '文 件.md', type: 'file' }]);
  const list = await call('search', {
    query: '.md',
    includeHidden: false,
    excludedPaths: [],
    respectGitignore: true,
  });
  assert.deepEqual(list.matches, [{ path: '文 件.md', type: 'file' }]);
  const changes = call('changes', '');
  assert.deepEqual((await changes.next()).value, { kind: 'ready' });
  const end = changes.next();
  abort.abort();
  assert.equal((await end).done, true);
});

test('DSH 0.4 imported workspace accepts locations, scoped searches, relative assets and watch cancellation', async () => {
  const { call, paths, abort } = setup();
  const location = { path: '/repo/sub/文 件.md' };
  const list = await call('list', { path: '/repo/sub' });
  assert.equal(list.path, 'sub');
  assert.deepEqual(list.entries, [{ name: '文 件.md', type: 'file' }]);
  const search = { query: '.md', includeHidden: false, respectGitignore: true, excludedPaths: [] };
  assert.deepEqual((await call('search', { path: '/repo/sub' }, search)).matches,
    [{ path: '文 件.md', type: 'file' }]);
  assert.equal(paths.at(-1), '/repo/sub');
  assert.deepEqual((await call('search', { path: '/repo/sub' }, { ...search, query: 'sub' })).matches, []);
  const page = await call('read', location, { offset: 2, limit: 1 });
  assert.equal(page.text, '二');
  assert.equal((await call('stat', location)).version, page.version);
  assert.equal((await call('readBytes', location, {})).absolutePath, location.path);
  const bytes = await call('readBytes', { path: '../img/a.png' }, {
    baseFile: '/repo/sub/page.html', range: { offset: 4, length: 3 },
  });
  assert.equal(Buffer.from(bytes.data).toString(), '二');
  assert.equal(paths.at(-1), '/repo/img/a.png');
  const changes = call('changes', location);
  assert.deepEqual((await changes.next()).value, { kind: 'ready' });
  const end = changes.next();
  abort.abort();
  assert.equal((await end).done, true);
});

test('DSH 0.4 never lets an imported session select a host or escape by location, search or base file', () => {
  const { call, paths } = setup();
  for (const location of [{}, { path: 'relative' }, { hostId: 'other', path: '/repo' }, { path: '/repo/../x' }]) {
    assert.throws(() => call('search', location, { query: 'x' }));
    assert.throws(() => call('stat', location));
    assert.throws(() => call('list', location));
    assert.throws(() => call('readBytes', location, {}));
  }
  assert.throws(() => call('readBytes', { path: '/repo/x' }, { baseFile: '/repo/page.html' }));
  assert.throws(() => call('readBytes', { path: 'x' }, { baseFile: 'page.html' }));
  assert.throws(() => call('readBytes', { path: 'x' }, { baseFile: '/other/page.html' }));
  assert.deepEqual(paths, []);
});

test('local imports construct the correct native scope for both DSH generations', async t => {
  const { row, device, source, abort } = setup();
  row.cwd = await mkdtemp(join(tmpdir(), 'agento-workspace-'));
  t.after(() => rm(row.cwd, { recursive: true, force: true }));
  row.provider = device.provider = 'codex-local';
  device.remoteId = 'localhost';
  const file = join(row.cwd, 'example.txt');
  await writeFile(file, 'ok');
  const collect = (...args: unknown[]) => args;
  const original = { list: collect, readBytes: collect, search: collect };
  const call = (method: string, ...args: unknown[]) =>
    workspaceCall(source, original, method, id, ...args, abort.signal);
  const scope = { sessionId: id, roots: [{ host: { kind: 'local' }, rootDir: row.cwd }] };
  assert.deepEqual(await call('list', { path: row.cwd }), [scope, { path: row.cwd }, abort.signal]);
  const request = { query: 'example' };
  assert.deepEqual(await call('search', { path: row.cwd }, request), [scope, { path: row.cwd }, request, abort.signal]);
  assert.deepEqual(await call('readBytes', { path: 'example.txt' }, { baseFile: join(row.cwd, 'page.html') }),
    [scope, { path: file }, { range: undefined }, abort.signal]);
  assert.deepEqual(await call('readBytes', 'example.txt', {}),
    [{ sessionId: id, workspaceRoot: row.cwd }, file, { range: undefined }, abort.signal]);
});

test('client @ mentions and preview/save adopt the mounted workspaceFiles descriptor', async () => {
  const signal = new AbortController().signal;
  const capture = (...args: unknown[]) => args;
  const files = { list: capture, readBytes: capture };
  let name = 'path';
  const ctx = {
    remote: { workspaceFiles: files },
    typert: { remotes: { get: () => ({ parameters: [{ name: 'workspaceFileScope' }, { name }] }) } },
    sessions: { list: { getSnapshot: () => ({ byId: { [id]: { cwd: '/repo' } } }) } },
  };
  assert.equal(workspaceClient(ctx), files);
  name = 'location';
  const client = workspaceClient(ctx);
  assert.deepEqual(await client.list(id, '', signal), [id, { path: '/repo' }, signal]);
  assert.deepEqual(await client.list(id, 'docs/', signal), [id, { path: '/repo/docs/' }, signal]);
  assert.deepEqual(await client.list(id, '/repo/docs/', signal), [id, { path: '/repo/docs/' }, signal]);
  assert.deepEqual(await client.readBytes(id, '/repo/a.html', {}, signal), [id, { path: '/repo/a.html' }, {}, signal]);
  assert.deepEqual(await client.list('missing', '', signal), { ok: true, value: { entries: [] } });
});
