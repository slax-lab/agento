import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedAgent } from '../src/shared-agent.mjs';
import { KimiClient } from '@agento/core/kimi';
import { newCheckout } from '../../../packages/core/src/codex-worktree';
const config = {
  deviceId: 'd',
  cwd: '/tmp/repo',
  model: 'm',
  skill: 'ui',
  path: '/tmp/repo/.agents/skills/ui/SKILL.md',
};
function setup() {
  const device = { id: 'd', provider: 'codex', status: 'online', access: 'ready' };
  const created: any[] = [],
    sent: any[] = [],
    released: string[] = [];
  const conversation = { turns: [] as any[] };
  let cwd = config.cwd;
  const source = {
    index: { devices: [device], sessions: [] },
    start: async () => {},
    rows: new Map(),
    updateIndex: (snap: any) => {
      source.index = snap;
    },
    acquire: (id: string) => ({
      thread: { live: true, history: { conversation } },
      done: () => released.push(id),
    }),
    call: async (op: string, p: any): Promise<any> => {
      if (op === 'sharingOptions' || op === 'studio')
        return {
          provider: device.provider,
          deviceId: 'd',
          cwd,
          worktree: true,
          models: [{ id: 'm' }],
          permissions: [{ id: 'read-only' }, { id: 'workspace-write' }, { id: 'manual' }],
          skills: [{ name: 'ui', path: config.path.replace(config.cwd, cwd) }],
        };
      if (op === 'newWorktree') return { cwd: '/tmp/new' };
      if (op === 'create') {
        cwd = p.cwd;
        created.push(p);
        return { ...p, provider: device.provider, id: 'new' };
      }
      if (op === 'send') {
        sent.push(p);
        conversation.turns.push({
          status: 'ended',
          outcome: 'completed',
          turn_id: 't',
          items: [
            { type: 'user_message', text: p.text },
            { type: 'reasoning', text: 'hidden' },
            { type: 'assistant_message', phase: 'final_answer', text: 'answer' },
            { type: 'assistant_message', phase: 'commentary', text: 'ignore' },
          ],
        });
        return { origin: 't' };
      }
      throw Error(op);
    },
  };
  const ask = (p = {}) =>
    sharedAgent(source).ask({
      config,
      signal: AbortSignal.timeout(2000),
      created: () => {},
      text: '@Agent hello',
      execute: false,
      previous: undefined,
      ...p,
    });
  return { ask, source, sent, created, released, device };
}
test('shared dispatch binds native skill, scope and exact turn and releases reader', async () => {
  const { ask, sent, created, released } = setup();
  assert.equal(await ask({ execute: true }), 'answer');
  assert.equal(created[0].cwd, '/tmp/new');
  assert.equal(sent[0].options.permission, 'workspace-write');
  assert.equal(sent[0].options.skill.path, '/tmp/new/.agents/skills/ui/SKILL.md');
  assert.equal(sent[0].delegated, true);
  assert.equal(released.length, 1);
});
test('chat fails closed on changed skill, offline or unrelated conversation', async () => {
  const { ask, sent, source, device } = setup();
  await assert.rejects(ask({ config: { ...config, path: '/elsewhere' } }));
  source.rows.set('old', { row: { deviceId: 'd', provider: 'codex', cwd: '/other' } });
  await assert.rejects(ask({ previous: 'old' }));
  assert.equal(sent.length, 0);
  await ask();
  assert.equal(sent[0].options.permission, 'read-only');
  device.status = 'offline';
  await assert.rejects(ask());
});
test('Kimi native checkout refuses fallback to original directory and waits for readiness', async () => {
  const client = Object.create(KimiClient.prototype);
  const props = { permission_mode: { enum: ['manual'] } };
  client.schema = async () => ({
    paths: {
      '/api/v1/sessions/{session_id}/profile': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: { properties: { agent_config: { properties: props } } } },
            },
          },
        },
      },
    },
  });
  client.canCreateWorktree = async () => true;
  let status = 'failed';
  client.request = async (url: string, p: any) => {
    if (url.endsWith('git_status')) return { branch: 'dev' };
    if (url.endsWith('/sessions')) {
      assert.deepEqual(p.worktree, { source_branch: 'dev', use_remote: false, include_local_changes: false });
      return { id: 'new', cwd: '/repo', worktree: { setup: { status } } };
    }
    return { id: 'new', cwd: '/new', worktree: { setup: { status: 'ready' }, path: '/new' } };
  };
  await assert.rejects(client.createWorktreeSession('d', '/repo', 'old', 'm'), /未确认/);
  status = 'running';
  assert.equal((await client.createWorktreeSession('d', '/repo', 'old', 'm')).cwd, '/new');
});
test('Codex creates a detached worktree without a guest-selected ref or shell', async () => {
  const rpc = async (m: string, p: any) => {
    if (m === 'fs/getMetadata') return p.path.includes('checkout') ? { isFile: true } : { isDirectory: true };
    if (m === 'fs/createDirectory') {
      assert.equal(p.recursive, false);
      return {};
    }
    assert.equal(m, 'command/exec');
    assert.equal(p.command[0], 'git');
    assert.equal(p.command.at(-1), 'HEAD');
    assert.equal(p.sandboxPolicy.networkAccess, false);
    return { exitCode: 0 };
  };
  const path = await newCheckout({ rpc } as any, '/tmp/repo', 'a'.repeat(36));
  assert.match(path, /checkout$/);
  await assert.rejects(newCheckout({ rpc } as any, '/tmp/../repo', 'a'.repeat(36)));
});
