import assert from 'node:assert/strict';
import { mkdtemp, realpath, mkdir, writeFile, appendFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { Local, history } from '../src/runtime/local.mjs';

test('local CLI transport preserves agent protocol and user flags and closes with its plugin', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture');
  await writeFile(path, '#!/bin/sh\nexec /bin/cat\n', { mode: 0o700 });
  const prefs = {
    localAgents: {
      claude: {
        enabled: true,
        path,
        extraArgs: ['--model', 'opus'],
        environment: { FOO: '1', PATH: '/x', '1BAD': 'y' },
      },
      opencode: { enabled: true, path, fullAccess: false, extraArgs: ['--port', '8000'] },
      retired: { enabled: true, path },
      'codex-local': { path, fullAccess: false },
    },
  };
  const local = new Local(dir, { prefs });
  const c = local.launch('claude', ['--session-id', 'S']);
  assert.deepEqual(c.args.slice(-4), ['--model', 'opus', '--session-id', 'S']);
  assert.ok(c.args.includes('--output-format') && c.args.includes('--permission-mode'));
  const env: NodeJS.ProcessEnv = c.env;
  assert.equal(env.FOO, '1');
  assert.equal(env['1BAD'], undefined);
  assert.notEqual(c.env.PATH, '/x');
  assert.throws(() => local.launch('opencode', []), /通信协议冲突/);
  assert.ok(!new Set<string>(local.catalog().map(a => a.id)).has('retired'));
  assert.throws(() => local.launch('retired', []), /未安装或未启用/);
  assert.deepEqual(local.launch('codex-local', []).args, ['app-server']);
  const child: any = local.transport('claude', dir, []);
  t.after(() => local.close());
  const promise = new Promise((resolve) => {
    child.onMessage = resolve;
  });
  await child.write({ hello: '调试' });
  assert.deepEqual(await promise, { hello: '调试' });
  local.close();
  assert.equal(local.active.size, 0);
  await assert.rejects(child.write({}));
});
test('local history survives an archive and reappears only after a new human message', async (t) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'ac-local-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const session = randomUUID(),
    folder = join(dir, '.claude', 'projects', 'project'),
    file = join(folder, session + '.jsonl');
  await mkdir(folder, { recursive: true });
  await mkdir(join(dir, '.Trash'));
  const row = (type: string, ms: number) =>
    JSON.stringify({ type, timestamp: new Date(ms).toISOString(), cwd: dir, message: { content: 'hi' } }) +
    '\n';
  await writeFile(file, row('user', Date.now() - 60000));
  const sessions = async () => (await history(dir, 'claudeSessions', {})) as any[];
  assert.equal((await sessions()).length, 1);
  await history(dir, 'claudeManage', { session, action: 'archive' });
  const archived = () => history(dir, 'claudeArchives', {}) as Promise<any[]>;
  assert.deepEqual((await archived()).map(r => r.id), [session]);
  await history(dir, 'claudeRestore', {session});
  assert.equal((await sessions()).length, 1);
  assert.equal((await archived()).length, 0);
  await history(dir, 'claudeManage', {session, action: 'archive'});
  await appendFile(file, row('assistant', Date.now() + 500));
  assert.equal((await sessions()).length, 0);
  await new Promise((r) => setTimeout(r, 10));
  await appendFile(file, row('user', Date.now() + 1000));
  assert.equal((await sessions()).length, 1);
  assert.equal(((await history(dir, 'claudeHistory', { session })) as any[]).length, 3);
  await history(dir, 'claudeManage', { session, action: 'delete' });
  assert.equal((await sessions()).length, 0);
  assert.equal((await readdir(join(dir, '.Trash'))).length, 1);
});

test('local Kimi Code and OpenCode opt in and use the installed CLI with its existing configuration', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ac-local-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  for (const [id, dir, name] of [['kimi-local', '.kimi-code', 'kimi'], ['opencode', '.opencode', 'opencode']]) {
    const bin = join(home, dir, 'bin');
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, name), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const prefs = { localAgents: {} as Record<string, { enabled: boolean }> };
    const local = new Local(home, { prefs });
    assert.throws(() => local.launch(id, []), /未启用/);
    prefs.localAgents[id] = { enabled: true };
    const launch = local.launch(id, []);
    assert.equal(launch.path, join(bin, name));
    assert.deepEqual(launch.args, id === 'kimi-local' ? ['web','--json','--port','0'] : ['serve','--hostname','127.0.0.1','--port','0']);
    const env: NodeJS.ProcessEnv = launch.env;
    assert.equal(env.HOME, process.env.HOME);
    assert.equal(env.KIMI_CODE_HOME, process.env.KIMI_CODE_HOME);
  }
});

test('macOS discovery repairs moved binaries, skips directories and keeps custom wrappers pinned', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ac-path-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const cli = join(home, 'Library/pnpm/opencode');
  await mkdir(join(home,'.local/bin/opencode'),{recursive:true});
  await mkdir(join(home,'Library/pnpm'),{recursive:true});
  await writeFile(cli,'#!/bin/sh\nexit 1\n',{mode:0o700});
  const prefs = {localAgents:{opencode:{enabled:true,path:join(home,'old/opencode')}}};
  const local = new Local(home, {prefs});
  assert.equal(local.launch('opencode',[]).path,cli);
  prefs.localAgents.opencode.path = join(home,'my-wrapper');
  assert.throws(()=>local.launch('opencode',[]),/未安装/);
});

test('Native adapters ask by default and preserves explicit opt-ins independently of CLI enablement', async t => {
  const home = await mkdtemp(join(tmpdir(), 'ac-local-settings-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const path = join(home,'fixture');
  await writeFile(path,'#!/bin/sh\nexit 0\n',{mode:0o700});
  await writeFile(join(home,'python'),'#!/bin/sh\nexit 0\n',{mode:0o700});
  const ids = ['codex-local','claude','kimi-local','opencode','qwen-local','hermes-local'];
  const localAgents: Record<string, {path:string; enabled:boolean; fullAccess?:boolean}> = {};
  for (const id of ids) localAgents[id] = {path,enabled:false};
  const local = new Local(home,{prefs:{localAgents}});
  const config = (id:string) => local.catalog().find(a=>a.id===id)!;
  for (const id of ids) {
    assert.equal(config(id).fullAccess,['codex-local', 'claude'].includes(id));
    localAgents[id].fullAccess = true;
    assert.equal(config(id).enabled,false);
    assert.equal(config(id).configuredPath,path);
    assert.throws(()=>local.launch(id,[]),/未启用/);
    localAgents[id].enabled=true;
    const on = local.launch(id,[]).args;
    localAgents[id].fullAccess=false;
    assert.equal(config(id).fullAccess,false);
    const off = local.launch(id,[]).args;
    if (id==='claude') {
      assert.ok(on.includes('bypassPermissions'));
      assert.ok(!off.includes('bypassPermissions'));
    } else if (id==='codex-local') {
      assert.ok(on.includes('approval_policy="never"') && on.includes('sandbox_mode="danger-full-access"'));
      assert.deepEqual(off,['app-server']);
    } else {
      assert.deepEqual(on, id === 'kimi-local' ? ['web','--json','--port','0'] : id === 'hermes-local' ? ['-I','-m','tui_gateway.entry'] : id === 'qwen-local' ? ['--input-format','stream-json','--output-format','stream-json','--include-partial-messages','--approval-mode','default'] : ['serve','--hostname','127.0.0.1','--port','0']);
      assert.deepEqual(off,on);
    }
  }
});

test('local Kimi can list grouped models before any ACP session without exposing provider config', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-kimi-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'kimi');
  await writeFile(path, `#!/bin/sh
[ "$*" = "provider list --json" ] || exit 1
echo '{"providers":{"demo":{"key":"private"}},"models":{"demo/one":{"provider":"group-x","other":"internal"}}}'
`, { mode: 0o700 });
  const prefs = { localAgents: { 'kimi-local': { enabled: true, path } } };
  const local = new Local(dir, { prefs });
  assert.deepEqual(await local.kimiModels(), [{ id: 'demo/one', name: 'demo/one', group: 'group-x' }]);
  prefs.localAgents['kimi-local'].enabled = false;
  await assert.rejects(local.kimiModels(), /未启用/);
});

test('OpenCode model discovery needs no conversation and filters banners and duplicate IDs', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ac-opencode-'));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const path = join(dir, 'opencode');
  await writeFile(path, '#!/bin/sh\n[ "$*" = "models" ] || exit 1\nprintf "%s\\n" "INFO server" "/tmp" "a/model" "a/model" "b/org/other:free"\n', {mode:0o700});
  const local = new Local(dir, {prefs:{ localAgents:{ opencode:{ enabled:true, path } } }});
  t.after(() => { local.close(); });
  assert.deepEqual(await local.openCodeModels(), [
    {id:'a/model', group:'a', name:'model'}, {id:'b/org/other:free', group:'b', name:'org/other:free'},
  ]);
});
