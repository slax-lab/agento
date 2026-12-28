import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sessionId } from '../src/history.mjs';
import { sharedAgent } from '../src/shared-agent.mjs';
import { turnPhase } from '../src/delegated-turn.mjs';
import { CodexClient } from '@agento/core/codex';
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
  const conversation = { turns: [] as any[], tasks: [] as any[] };
  let cwd = config.cwd;
  const source = {
    index: { devices: [device], sessions: [] },
    start: async () => {},
    rows: new Map(),
    updateIndex: (snap: any) => {
      source.index = snap;
      for (const row of snap.sessions) source.rows.set(sessionId(row.id), { row });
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
          cwd: op === 'sharingOptions' ? p.cwd : cwd,
          worktree: true,
          models: [{ id: 'm' }],
          permissions: [{ id: 'read-only' }, { id: 'workspace-write' }, { id: 'manual' }],
          skills: [
            { name: 'ui', path: config.path.replace(config.cwd, op === 'sharingOptions' ? p.cwd : cwd) },
          ],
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
  return { ask, source, sent, created, released, device, conversation };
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
  const props = { permission_mode: { enum: ['manual', 'auto'] } };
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
  let expectedMode = 'manual';
  client.request = async (url: string, p: any) => {
    if (url.endsWith('git_status')) return { branch: 'dev' };
    if (url.endsWith('/sessions')) {
      assert.equal(p.agent_config.permission_mode, expectedMode);
      assert.deepEqual(p.worktree, { source_branch: 'dev', use_remote: false, include_local_changes: false });
      return { id: 'new', cwd: '/repo', worktree: { setup: { status } } };
    }
    return { id: 'new', cwd: '/new', worktree: { setup: { status: 'ready' }, path: '/new' } };
  };
  await assert.rejects(client.createWorktreeSession('d', '/repo', 'old', 'm'), /未确认/);
  status = 'running';
  expectedMode = 'auto';
  assert.equal((await client.createWorktreeSession('d', '/repo', 'old', 'm', 'auto')).cwd, '/new');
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

test('prompt-only chat uses a read-only checkout and reuses only the exact previous session and directory', async () => {
  const { ask, source, sent, created } = setup();
  const invoke = source.call;
  let trees = 0;
  source.call = async (method, p) => {
    if (method === 'newWorktree') trees++;
    if (method === 'sharingOptions') assert.equal(p.includeSkills, false);
    const result = await invoke(method, p);
    if (['sharingOptions', 'studio'].includes(method)) delete result.skills;
    return result;
  };
  const cfg = { ...config, skill: '', prompt: '简明回答\n不要修改' };
  const chat = { config: cfg, previous: sessionId('new'), previousCwd: '/tmp/new' };
  await ask({ config: cfg });
  await ask(chat);
  assert.equal(created.length, 1);
  assert.equal(created[0].cwd, '/tmp/new');
  assert.equal(trees, 1);
  for (const s of sent) {
    assert.deepEqual(s.options, { model: 'm', permission: 'read-only' });
    assert.ok(s.text.includes(cfg.prompt));
    assert.ok(s.text.indexOf(cfg.prompt) < s.text.indexOf('@Agent hello'));
  }
  for (const previousCwd of [undefined, config.cwd, '/other', '/tmp/repo/.'])
    await assert.rejects(ask({ ...chat, previousCwd }));
  assert.equal(sent.length, 2);
});
test('Kimi binds the checkout session returned by the host, without creating a second one', async () => {
  const { ask, source, sent, created, device } = setup();
  device.provider = 'kimi';
  const invoke = source.call;
  source.call = async (method, p) => {
    if (method === 'newWorktree')
      return { cwd: '/tmp/kimi', row: { cwd: '/tmp/kimi', deviceId: 'd', id: 'ki', provider: 'kimi' } };
    const x = await invoke(method, p);
    if (method === 'studio') x.cwd = '/tmp/kimi';
    return x;
  };
  await ask({ config: { ...config, skill: undefined, path: undefined } });
  assert.equal(created.length, 0);
  assert.equal(sent[0].key, 'ki');
  assert.deepEqual(sent[0].options, { model: 'm', permission: 'manual' });
  assert.doesNotMatch(sent[0].text, /Skill|undefined/);
});
test('Kimi waits for turns resumed by background task notices before replying', async () => {
  const { ask, source, device, conversation } = setup();
  device.provider = 'kimi';
  const invoke = source.call;
  const notice = (id: string, text: string, status = 'ended') => ({
    status,
    outcome: status === 'ended' ? 'completed' : undefined,
    turn_id: id,
    items: [
      { type: 'user_message', origin: { kind: 'task' }, text: '<notification>' },
      { type: 'assistant_message', text },
    ],
  });
  source.call = async (method, p) => {
    if (method === 'newWorktree')
      return { cwd: '/tmp/kimi', row: { cwd: '/tmp/kimi', deviceId: 'd', id: 'ki', provider: 'kimi' } };
    if (method !== 'send') {
      const x = await invoke(method, p);
      if (method === 'studio') x.cwd = '/tmp/kimi';
      return x;
    }
    conversation.turns.push({
      status: 'ended',
      outcome: 'completed',
      turn_id: '0',
      items: [
        { type: 'user_message', text: p.text },
        { type: 'assistant_message', text: '正在复盘差异' },
      ],
    });
    conversation.tasks = [{ task_id: 'bash-1', status: 'running' }];
    setTimeout(() => conversation.turns.push(notice('1', '继续检查', 'running')), 50);
    setTimeout(() => {
      conversation.turns[1] = notice('1', '审查结论：无阻塞问题');
      conversation.tasks = [];
    }, 900);
    return {};
  };
  const answer = await ask({ config: { ...config, skill: undefined, path: undefined }, execute: true });
  assert.equal(answer, '审查结论：无阻塞问题');
});
test('Kimi keeps waiting while an ended turn reports a pending continuation, even with no task listed', async () => {
  const { ask, source, device, conversation } = setup();
  device.provider = 'kimi';
  const invoke = source.call;
  source.call = async (method, p) => {
    if (method === 'newWorktree')
      return { cwd: '/tmp/kimi', row: { cwd: '/tmp/kimi', deviceId: 'd', id: 'ki', provider: 'kimi' } };
    if (method !== 'send') {
      const x = await invoke(method, p);
      if (method === 'studio') x.cwd = '/tmp/kimi';
      return x;
    }
    conversation.turns.push({
      status: 'ended',
      outcome: 'completed',
      continuation: 'turn',
      turn_id: '0',
      items: [
        { type: 'user_message', text: p.text },
        { type: 'assistant_message', text: '正在跑测试' },
      ],
    });
    conversation.tasks = [];
    setTimeout(
      () =>
        conversation.turns.push({
          status: 'ended',
          outcome: 'completed',
          continuation: 'none',
          turn_id: '1',
          items: [
            { type: 'user_message', text: '<notification>' },
            { type: 'assistant_message', text: '审查结论：修改后再审' },
          ],
        }),
      900,
    );
    return {};
  };
  const answer = await ask({ config: { ...config, skill: undefined, path: undefined }, execute: true });
  assert.equal(answer, '审查结论：修改后再审');
});
test('Kimi keeps the review written before a late background notice and survives an expired task grant', async () => {
  const { ask, source, device, conversation } = setup();
  device.provider = 'kimi';
  const invoke = source.call;
  source.call = async (method, p) => {
    if (method === 'newWorktree')
      return { cwd: '/tmp/kimi', row: { cwd: '/tmp/kimi', deviceId: 'd', id: 'ki', provider: 'kimi' } };
    if (method === 'finishTaskTool') throw Error('任务请求已过期或来源不符');
    if (method !== 'send') {
      const x = await invoke(method, p);
      if (method === 'studio') x.cwd = '/tmp/kimi';
      return x;
    }
    const turn = (id: string, continuation: string, text: string, first: any) => ({
      status: 'ended',
      outcome: 'completed',
      continuation,
      turn_id: id,
      items: [first, { type: 'assistant_message', text }],
    });
    conversation.turns.push(turn('0', 'turn', '正在复现', { type: 'user_message', text: p.text }));
    conversation.turns.push(turn('1', 'background', '修改后再审：嵌套列表未翻译', { type: 'notification' }));
    setTimeout(() => conversation.turns.push(turn('2', 'none', '辅助命令超时，不影响结论', { type: 'notification' })), 300);
    return {};
  };
  const answer = await ask({
    config: { ...config, skill: undefined, path: undefined },
    execute: true,
    tool: () => {},
    speaker: { openId: 'ou_a', permissions: ['chat', 'execute'] },
  });
  assert.equal(answer, '修改后再审：嵌套列表未翻译\n\n辅助命令超时，不影响结论');
});
test('missing isolation, source checkout or unconfirmed Kimi session never triggers a chat', async () => {
  for (const scenario of ['unsupported', 'root', 'missing', 'mismatch']) {
    const { ask, source, sent, created, device } = setup();
    device.provider = 'kimi';
    const invoke = source.call;
    source.call = async (method, p) => {
      if (method === 'sharingOptions')
        return { ...(await invoke(method, p)), worktree: scenario !== 'unsupported' };
      if (method === 'newWorktree') {
        assert.notEqual(scenario, 'unsupported');
        return {
          cwd: scenario === 'root' ? config.cwd : '/tmp/k',
          row:
            scenario === 'missing'
              ? undefined
              : { cwd: config.cwd, deviceId: 'd', id: 'old', provider: 'kimi' },
        };
      }
      return invoke(method, p);
    };
    await assert.rejects(ask());
    assert.equal(sent.length, 0);
    assert.equal(created.length, 0);
  }
});
test('a configured Skill and owner prompt are both used on execution', async () => {
  const { ask, sent } = setup();
  await ask({ execute: true, config: { ...config, prompt: '验收后汇报' } });
  assert.equal(sent[0].options.skillName, 'ui');
  assert.match(sent[0].text, /验收后汇报/);
});
test('resume confirms a live provider checkout without opening the thread for writing', async () => {
  const codex = Object.create(CodexClient.prototype);
  const cwd = '/tmp/isolated';
  let linked = true;
  codex.stream = async () => ({
    rpc: async (method: string, args: any) => {
      if (method === 'thread/read') {
        assert.equal(args.includeTurns, false);
        return { thread: { id: 's', cwd: { path: cwd } } };
      }
      assert.equal(method, 'fs/getMetadata');
      return args.path === cwd ? { isDirectory: true } : { isFile: linked };
    },
  });
  await codex.checkWorktree('d', 's', cwd);
  await assert.rejects(codex.checkWorktree('d', 's', '/other'));
  linked = false;
  await assert.rejects(codex.checkWorktree('d', 's', cwd));
  const kimi = Object.create(KimiClient.prototype);
  let missing = false;
  kimi.request = async () => ({
    id: 's',
    metadata: { cwd },
    worktree: { path: cwd, missing, setup: { status: 'ready' } },
  });
  await kimi.checkWorktree('d', 's', cwd);
  missing = true;
  await assert.rejects(kimi.checkWorktree('d', 's', cwd));
});
test('chat-only shares can create and resume separate Codex or Kimi sessions without worktree support', async () => {
  for (const provider of ['codex', 'kimi']) {
    const { ask, device, source, created, sent } = setup();
    device.provider = provider;
    const invoke = source.call;
    source.call = async (method, p) => {
      assert.notEqual(method, 'newWorktree');
      const out = await invoke(method, p);
      if (method === 'sharingOptions') out.worktree = false;
      return out;
    };
    const cfg = { ...config, sessionOnly: true, skill: '' };
    await ask({ config: cfg });
    await ask({ config: cfg, previous: sessionId('new'), previousCwd: cfg.cwd });
    assert.equal(created.length, 1);
    assert.equal(created[0].cwd, cfg.cwd);
    assert.equal(created[0].permission, provider === 'kimi' ? 'manual' : 'read-only');
    await assert.rejects(ask({ config: cfg, execute: true }), /临时工作树/);
    await assert.rejects(ask({ config: cfg, previous: sessionId('new'), previousCwd: '/other' }));
    assert.equal(sent.length, 2);
  }
});
test('streams only matching reply text, never tools, reasoning, questions or commentary', async () => {
  const { ask, source } = setup();
  const invoke = source.call;
  source.call = async (method, p) => {
    const out = await invoke(method, p);
    if (method === 'send') {
      const turn = source.acquire('x').thread.history.conversation.turns[0];
      turn.status = 'running';
      turn.items.push({
        type: 'assistant_message',
        text: '正在回答',
        phase: 'final_answer',
        status: 'running',
      });
      setTimeout(() => {
        turn.status = 'ended';
        turn.items.pop();
      }, 100);
    }
    return out;
  };
  const frames: string[] = [];
  assert.equal(await ask({ partial: (s: string) => frames.push(s) }), 'answer');
  assert.deepEqual(frames, ['正在回答']);
});
test('shared picker tracks Codex discovery and never offers a cached project before pairing', async () => {
  const { source, device, created } = setup();
  const share = sharedAgent(source);
  source.index.sessions.push({ deviceId: 'd', cwd: '/private/project' } as never);
  device.access = 'unknown';
  const cached = (await share.devices())[0];
  assert.equal(cached.online, false);
  assert.deepEqual(cached.projects, []);
  let nudges = 0;
  const call = source.call;
  source.call = async (op, p) => {
    if (op === 'resumeConnections') {
      nudges++;
      device.access = 'ready';
      return;
    }
    return call(op, p);
  };
  device.access = 'pairing-required';
  assert.equal((await share.devices())[0].pairingRequired, true);
  await assert.rejects(share.options(config), /连接/);
  const ready = (await share.devices(true))[0];
  assert.equal(nudges, 1);
  assert.equal(ready.online, true);
  assert.deepEqual(ready.projects, ['/private/project']);
  assert.equal((await share.options(config)).models[0].id, 'm');
  assert.equal(created.length, 0);
});

test('multi-project execution uses only fresh checkouts and fails closed on partial results', async () => {
  for (const extra of ['/tmp/new-b', '/tmp/b', undefined]) {
    const { ask, source, sent, created } = setup();
    const call = source.call;
    source.call = async (op, p) => {
      if (op === 'newWorktree') {
        assert.deepEqual(p.additionalDirs, ['/tmp/b']);
        return { cwd: '/tmp/new', additionalDirs: extra ? [extra] : [] };
      }
      const result = await call(op, p);
      if (op === 'sharingOptions') result.multiProject = true;
      return result;
    };
    const result = ask({ config: { ...config, additionalDirs: ['/tmp/b'] }, execute: true });
    if (extra === '/tmp/new-b') {
      await result;
      assert.deepEqual(created[0].additionalDirs, [extra]);
      assert.deepEqual(sent[0].options.workspaceRoots, ['/tmp/new', extra]);
    } else {
      await assert.rejects(result, /worktree/);
      assert.equal(sent.length, 0);
      assert.equal(created.length, 0);
    }
  }
});

test('multi-project read only shares cannot silently downgrade or resume with different directories', async () => {
  const { ask, source, sent, created } = setup();
  const cfg = { ...config, additionalDirs: ['/tmp/docs'], sessionOnly: true };
  await assert.rejects(ask({ config: cfg }), /多项目/);
  const call = source.call;
  source.call = async (op, p) => {
    const result = await call(op, p);
    if (op === 'sharingOptions') result.multiProject = true;
    return result;
  };
  await ask({ config: cfg });
  assert.deepEqual(created[0].additionalDirs, cfg.additionalDirs);
  await assert.rejects(
    ask({
      config: cfg,
      previous: sessionId('new'),
      previousCwd: cfg.cwd,
      previousAdditionalDirs: ['/tmp/b'],
    }),
    /变化/,
  );
  assert.equal(sent.length, 1);
});

test('Kanban separates projects and dispatch targets from a multi-agent desktop pair', async () => {
  const { source } = setup();
  const devices = ['kimi-local', 'codex-local', 'opencode', 'claude', 'hermes-local'].map((hostName) => ({
    provider: 'relay',
    hostName,
    id: 'relay/' + hostName,
    remoteId: 'peer:' + hostName,
    name: 'Studio',
    status: 'online',
    access: 'ready',
    browseOnly: false,
  }));
  source.updateIndex({
    devices,
    sessions: devices.map((d) => ({
      id: d.id + '/demo',
      remoteId: 'demo',
      deviceId: d.id,
      cwd: '/project/' + d.hostName,
    })),
  });
  const shared = sharedAgent(source);
  const targets = await shared.devices();
  assert.deepEqual(
    targets.map((d: { agent: string }) => d.agent),
    ['Kimi Code', 'Codex', 'OpenCode', 'Claude Code'],
  );
  for (const d of targets) {
    assert.deepEqual(d.projects, ['/project/' + d.sourceProvider]);
    assert.equal((await shared.options({ deviceId: d.id, cwd: d.projects[0] })).device.id, d.id);
  }
  devices[1].browseOnly = true;
  await assert.rejects(shared.options({ deviceId: devices[1].id, cwd: '/project/codex-local' }), /连接/);
  assert.deepEqual(
    (await shared.devices()).map((d: { agent: string }) => d.agent),
    ['Kimi Code', 'OpenCode', 'Claude Code'],
  );
});

for (const provider of ['claude']) {
  test(provider + ' shared chat uses plan mode and execution requires a fresh worktree', async () => {
    for (const execute of [false, true]) {
      const { device, ask, source, sent, created } = setup();
      device.provider = provider;
      const invoke = source.call;
      source.call = async (op, p) => {
        const result = await invoke(op, p);
        if (result.permissions) result.permissions = [{ id: 'plan' }, { id: 'default' }];
        return result;
      };
      assert.equal(await ask({ config: { ...config, sessionOnly: true }, execute }), 'answer');
      assert.equal(sent[0].options.permission, execute ? 'default' : 'plan');
      assert.equal(sent[0].options.plan, execute ? undefined : true);
      assert.equal(created[0].cwd, execute ? '/tmp/new' : config.cwd);
    }
  });
}

test('shared OpenCode recognizes its expanded skill arguments and refuses unrelated replies and failed runs', async () => {
  const { sharedPrompt } = await import('../src/delegated-turn.mjs');
  const { transcript } = await import('../src/runtime/cloud-history');
  const { ask, device, source } = setup();
  device.provider = 'opencode';
  const saved = source.call;
  const prefix =
    'skill instructions\n\nBase directory for this skill: /tmp/new/.opencode/skills/ui\nRelative paths in this skill (e.g., scripts/, references/) are relative to this base directory.\n\n';
  let failed = false;
  source.call = async (op, p) => {
    const result = await saved(op, p);
    if (op === 'send') {
      const state = source.acquire('new').thread.history.conversation;
      state.turns = transcript(
        [
          { info: { id: 'msg_1', role: 'user' }, parts: [{ type: 'text', text: prefix + p.text }] },
          {
            info: { id: 'msg_2', role: 'assistant', ...(failed && { error: { name: 'APIError' } }) },
            parts: [{ type: 'text', text: 'skill answer' }],
          },
        ],
        false,
      );
    }
    return result;
  };
  assert.equal(await ask(), 'skill answer');
  const other = 'unrelated\n\n[Agento fake]';
  assert.equal(sharedPrompt(device, 'ui', other), other);
  assert.equal(
    sharedPrompt({ provider: 'relay', sourceProvider: 'opencode' }, 'ui', prefix + 'test'),
    'test',
  );
  source.acquire('new').thread.history.conversation.turns = [];
  failed = true;
  await assert.rejects(ask(), /未成功结束/);
});

test('native workspace permissions apply to creation, follow-ups and task checkouts on direct and forwarded shares', async () => {
  for (const [provider, mode] of [
    ['codex', 'full-access'],
    ['kimi', 'auto'],
    ['claude', 'bypassPermissions'],
    ['opencode-web', 'full-access'],
    ['codex-local', 'full-access'],
    ['kimi-local', 'auto'],
  ]) {
    for (const forwarded of [false, true]) {
      for (const execute of [false, true]) {
        const { source, device, ask, created, sent } = setup();
        Object.assign(device, forwarded ? { provider: 'relay', hostName: provider } : { provider });
        const invoke = source.call;
        source.call = async (method, p) => {
          if (method === 'newWorktree') {
            assert.equal(p.permission, mode);
            if (provider.startsWith('kimi'))
              return {
                cwd: config.cwd + '-new',
                row: { id: 'new', provider: device.provider, deviceId: 'd', cwd: config.cwd + '-new' },
              };
          }
          const out = await invoke(method, p);
          if (out.permissions) out.permissions.push({ id: mode });
          if (execute && method === 'studio' && provider.startsWith('kimi')) out.cwd = config.cwd + '-new';
          return out;
        };
        const caps = await sharedAgent(source).options(config);
        assert.equal(caps.preferredPermission, mode);
        const cfg = { ...config, sessionOnly: true, skill: '', runtimePermission: caps.preferredPermission };
        await ask({ config: cfg, execute });
        if (!execute) {
          assert.equal(created[0].permission, mode);
          await ask({ config: cfg, previous: sessionId('new'), previousCwd: config.cwd });
        }
        for (const request of sent) {
          assert.equal(request.options.permission, mode);
          assert.doesNotMatch(request.text, /不执行改动/);
        }
      }
    }
  }
});

test('unsupported saved modes fail before sending and never fall back to a different permission', async () => {
  const { source, ask, sent, created } = setup();
  assert.equal((await sharedAgent(source).options(config)).preferredPermission, 'workspace-write');
  await assert.rejects(ask({ config: { ...config, runtimePermission: 'full-access' } }), /权限/);
  assert.equal(created.length, 0);
  assert.equal(sent.length, 0);
});

test('shared topic sends only current speaker rights and returns a tool request once', async () => {
  const { ask, source, created, sent } = setup();
  const call = source.call;
  const seen: any[] = [];
  source.call = async (op, p) => {
    if (op === 'finishTaskTool') {
      assert.equal(p.messageId, sent[0].messageId);
      return { action: 'create_todo', title: 'Review' };
    }
    return call(op, p);
  };
  await ask({
    config: { ...config, sessionOnly: true, defaults: ['create'] },
    speaker: { openId: 'ou_a', permissions: ['create'] },
    tool: (args: any) => seen.push(args),
  });
  assert.deepEqual(seen, [{ action: 'create_todo', title: 'Review' }]);
  assert.equal(created[0].sharedTool, true);
  assert.equal(created[0].cwd, config.cwd);
  assert.match(sent[0].text, /ou_a/);
  assert.deepEqual(sent[0].sharedRights, ['create']);
});

test('the previous Kimi host without MCP can still chat and cannot submit a task', async () => {
  const { ask, source, device, sent } = setup();
  device.provider = 'kimi';
  const call = source.call;
  source.call = async (op, p) =>
    op === 'sharingOptions' ? { ...(await call(op, p)), taskToolsReady: false } : call(op, p);
  assert.equal(
    await ask({
      config: { ...config, sessionOnly: true, defaults: ['create'] },
      speaker: { openId: 'ou_a', permissions: ['create'] },
      tool: () => assert.fail(),
    }),
    'answer',
  );
  assert.match(sent[0].text, /重新保存/);
  assert.equal(sent[0].sharedRights, undefined);
});

test('only code execution checks out a worktree and hands its lease back on completion', async () => {
  for (const worktree of [true, false]) {
    const { ask, source, created } = setup();
    const call = source.call;
    const records: string[] = [];
    source.call = async (op, p) => {
      if (op === 'newWorktree') {
        assert.equal(p.temporary, true);
        return { cwd: '/tmp/new', lease: 'temporary' };
      }
      if (op === 'releaseWorktree') {
        assert.deepEqual(p, { deviceId: 'd', lease: 'temporary' });
        return;
      }
      return call(op, p);
    };
    assert.equal(
      await ask({ worktree, execute: true, cleaned: (msg: string) => records.push(msg) }),
      'answer',
    );
    assert.equal(created[0].cwd, worktree ? '/tmp/new' : config.cwd);
    assert.deepEqual(records, worktree ? ['已清理临时工作树'] : []);
  }
});

test('the requester sees what the Agent says it is doing, then the running tool', () => {
  const turn = (items: any[]) => ({ status: 'running', items });
  const call = (name: string, input: any, status = 'ended') => ({
    type: 'tool_call',
    name,
    input_text: JSON.stringify(input),
    status,
  });
  assert.equal(turnPhase({ status: 'ended', items: [] }), undefined);
  assert.equal(turnPhase(turn([{ type: 'user_message', text: 'x' }])), '执行中');
  assert.equal(turnPhase(turn([{ type: 'reasoning', text: 'x' }])), '思考中');
  const todo = call('TodoList', {
    todos: [
      { title: '读 diff', status: 'done' },
      { title: '写最小用例复现', status: 'in_progress' },
    ],
  });
  assert.equal(
    turnPhase(turn([todo, call('Bash', { command: 'npx vitest run  a.test.ts' }, 'running')])),
    '写最小用例复现 · Bash · npx vitest run a.test.ts',
  );
  assert.equal(
    turnPhase(turn([todo, call('NotifyUser', { title: '静态扫描完成', message: '…' })])),
    '静态扫描完成',
  );
});

test('a shared checkout needs a verified idle period before removal', async () => {
  const { source } = setup();
  const release = sharedAgent(source).releaseCheckout;
  const p = { sessionId: 's', deviceId: 'd', cwd: '/wt', roots: ['/repo'], idleMs: 1800000 };
  const old = new Date(Date.now() - p.idleMs * 2).toISOString();
  const recent = new Date().toISOString();
  const row = { id: 'row', deviceId: 'd', cwd: '/wt', updatedAt: old };
  const released: string[] = [];
  source.call = async (op: string) => released.push(op);
  for (const change of [
    { updatedAt: '' }, { cached: true }, { updatedAt: recent }, { userMessageAt: recent },
    { isRunning: true }, { needsAttention: true },
  ]) {
    source.rows.set('s', { row: { ...row, ...change } });
    assert.equal(await release(p), false);
  }
  source.rows.set('s', { row });
  assert.equal(await release({ ...p, check: true }), true);
  assert.deepEqual(released, []);
  assert.equal(await release(p), true);
  assert.deepEqual(released, ['releaseSession']);
});

test('external Agent tool progress reports a safe lifecycle for the delegated turn only', async () => {
  const { source, ask, sent, conversation } = setup();
  const invoke = source.call;
  source.call = async (m, p) => {
    const result = await invoke(m, p);
    if (m === 'send') {
      const turn = conversation.turns[0];
      turn.status = 'running';
      const tool = { item_id: 'private-id', type: 'tool_call', name: 'Bash', input_text: 'secret', status: 'running' };
      turn.items.push(tool);
      setTimeout(() => {
        tool.status = 'ended';
        turn.items.push({ item_id: 'private-id2', type: 'tool_call', name: 'private-tool', status: 'failed', output: 'secret' });
        turn.status = 'ended';
      }, 30);
    }
    return result;
  };
  const events: any[] = [], phases: string[] = [];
  const reply = await ask({ speaker: { chat: 'api', permissions: ['chat'] },
    onTool: (event: any) => events.push(event), status: (phase: string) => phases.push(phase) });
  assert.equal(reply, 'answer');
  assert.match(sent[0].text, /当前外部调用方/);
  assert.deepEqual(events, [
    { index: 0, name: 'Bash', status: 'started' },
    { index: 0, name: 'Bash', status: 'completed' },
    { index: 1, name: '工具', status: 'started' },
    { index: 1, name: '工具', status: 'failed' },
  ]);
  assert.doesNotMatch(JSON.stringify(phases), /secret|private/);
});
