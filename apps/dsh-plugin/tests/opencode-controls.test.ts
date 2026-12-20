import test from 'node:test';
import assert from 'node:assert/strict';
import { openCodeControls, openCodeInput } from '../src/runtime/opencode-controls';
import { CloudAgent } from '../src/runtime/cloud';

test('OpenCode primary modes and effective skills only, no command templates in the picker', async () => {
  const rows: any = {
    '/agent': [
      { name: 'build', mode: 'primary' },
      { name: 'plan', mode: 'primary' },
      { name: 'docs', mode: 'all' },
      { name: 'hidden', mode: 'primary', hidden: true },
      { name: 'explore', mode: 'subagent' },
    ],
    '/command': [
      { name: 'review', source: 'command' },
      { name: 'deploy', source: 'mcp' },
      { name: 'test', source: 'skill', description: 'test', template: 'internal' },
    ],
  };
  const caps = await openCodeControls(async (path) => rows[path]);
  assert.equal(caps.plan, true);
  assert.deepEqual(
    caps.modes.map((x) => x.id),
    ['build', 'docs'],
  );
  assert.deepEqual(caps.skills, [{ name: 'test', description: 'test' }]);
  assert.deepEqual(
    await openCodeControls(async () => {
      throw Error('404');
    }),
    { modes: [], skills: [], plan: false },
  );
  assert.deepEqual(
    openCodeInput('foo', { mode: 'docs', plan: true, model: 'vendor/a/b', effort: 'high' }).body,
    {
      agent: 'plan',
      model: { providerID: 'vendor', modelID: 'a/b' },
      variant: 'high',
      parts: [{ type: 'text', text: 'foo' }],
    },
  );
});
test('project discovery and skill invocation use the session directory and keep approvals unblocked', async () => {
  const agent = new CloudAgent('opencode-web', { async load() {}, async save() {} });
  const api = agent as any;
  api.install({ id: 'device', url: 'https://unused', token: 'unused' });
  api.row({ id: 'session', directory: '/project' });
  const calls: any[] = [];
  let resolve!: (x: any) => void;
  const response = new Promise((r) => {
    resolve = r;
  });
  api.http = async (path: string, body?: object, cwd?: string) => {
    calls.push({ path, body, cwd });
    if (path === '/agent') return [{ name: 'plan', mode: 'primary' }];
    if (path === '/command') return [{ name: 'check', source: 'skill' }];
    if (path === '/provider')
      return { connected: ['a'], all: [{ id: 'a', models: { b: { id: 'b', variants: { high: {} } } } }] };
    if (path === '/session/session/command') return response;
    return {};
  };
  try {
    const caps = await agent.capabilities('device', 'session', '/wrong');
    assert.equal(caps.plan, true);
    assert.deepEqual(caps.models[0].efforts, ['high']);
    assert.ok(
      calls.filter((c) => ['/command', '/agent'].includes(c.path)).every((c) => c.cwd === '/project'),
    );
    await agent.send('device', 'session', '/check check this', 'id', {
      plan: true,
      model: 'a/b',
      effort: 'high',
      skill: caps.skills[0],
    });
    assert.deepEqual(calls.at(-1), {
      path: '/session/session/command',
      cwd: '/project',
      body: { command: 'check', arguments: 'check this', model: 'a/b', variant: 'high', agent: 'plan' },
    });
  } finally {
    resolve({ info: { sessionID: 'session' } });
    agent.suspend();
  }
});
