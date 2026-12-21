import assert from 'node:assert/strict';
import test from 'node:test';
import { agentProfile, projectOptions } from '@agento/core/agent-profiles';
import { DesktopMedia } from '../src/runtime/desktop-media';
import { OpenCodeHistory, openCodeFrames } from '../src/runtime/opencode-history';
import { desktopAction } from '../src/runtime/desktop-actions';
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DesktopHost } from '../src/runtime/desktop';
import { MessageUsage } from '@agento/core/message-usage';
import { cloudCapabilities } from '../src/runtime/cloud-capabilities';

test('opening a native draft before device discovery never uses stale project capabilities', () => {
  const none = { multi: false, named: false, browse: false };
  assert.deepEqual(projectOptions(), none);
  assert.deepEqual(projectOptions(undefined, { multiProject: true, namedWorkspaces: true }), none);
});
test('source protocol survives forwarding but live workspace restrictions win', () => {
  for (const provider of ['codex-local', 'kimi-local', 'claude', 'opencode', 'hermes-local']) {
    assert.equal(agentProfile({ provider: 'relay', sourceProvider: provider }), agentProfile({ provider }));
  }
  assert.deepEqual(projectOptions({ provider: 'kimi-local' }), { multi: true, named: true, browse: true });
  assert.deepEqual(
    projectOptions({ provider: 'relay', sourceProvider: 'kimi-local' }, { multiProject: false }),
    { multi: false, named: false, browse: true },
  );
  for (const provider of ['kimi', 'codex', 'opencode-web', 'openclaw', 'hermes-web', 'deepseek']) {
    assert.deepEqual(projectOptions({ provider: 'relay', sourceProvider: provider }), projectOptions({ provider }));
  }
  assert.equal(agentProfile({ provider: 'opencode-web' }).forkPoint, 'turn');
  assert.equal(agentProfile({ provider: '__proto__' }).protocol, 'unknown');
});
test('desktop cannot list files outside the selected project via lexical or symlink escape', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'ac-scope-'));
  t.after(() => rm(tmp, { recursive: true }));
  const cwd = join(tmp, 'app');
  await mkdir(cwd);
  await symlink(tmp, join(cwd, 'alias'));
  const read = (path: string) => desktopAction('directory')!({ row: { cwd } } as any, { path });
  assert.equal(((await read(cwd)) as any).entries[0].name, 'alias');
  await assert.rejects(read(cwd + '2'), /当前项目/);
  await assert.rejects(read(join(cwd, 'alias')), /工作区之外/);
});
test('relay resolves Kimi media only for actual user messages in the subscribed session', () => {
  const media = new DesktopMedia('s');
  const frame = {
    type: 'item.started',
    session_id: 's',
    turn_id: 't',
    item: { type: 'user_message', item_id: 'i', attachments: [{ kind: 'image', file_id: 'f_abc' }] },
  };
  media.frame({ ...frame, session_id: 'x' });
  media.frame({ ...frame, item: { ...frame.item, type: 'tool_call' } });
  assert.equal(media.image('t', 'i', 'f_abc'), undefined);
  media.frame(frame);
  assert.equal(media.image('t', 'i', 'f_abc'), true);
  assert.equal(media.image('other', 'i', 'f_abc'), undefined);
  assert.equal(media.image('t', 'i', 'f_x'), undefined);
});
function setup(edit = false, enabled = true) {
  const writes: string[] = [];
  const rows = ['user', 'assistant', 'user', 'assistant'].map((role, i) => ({
    info: { id: 'msg_' + i, sessionID: 's', role },
  }));
  const client = new OpenCodeHistory(async (path, body, cwd, _, method) => {
    if (path === '/doc')
      return { paths: enabled ? { '/session/{sessionID}/message/{messageID}': { delete: {} } } : {} };
    assert.equal(cwd, '/project');
    if (path === '/session/status') return {};
    if (path === '/session/s') return { id: 's', directory: cwd };
    if (path === '/session/s/message') return rows;
    assert.equal(method, 'DELETE');
    assert.equal(path, '/session/s/message/' + rows.at(-1)!.info.id);
    writes.push(rows.pop()!.info.id);
    if (edit) rows[0].info.id = 'msg_changed';
    return true;
  });
  return {
    writes,
    rewind: (tail = 'msg_2', active = false) => client.rewind('s', '/project', 'msg_2', tail, () => active),
  };
}
test('OpenCode removes only the selected messages in reverse order and stops on concurrent edits', async () => {
  const ok = setup();
  await ok.rewind();
  assert.deepEqual(ok.writes, ['msg_3', 'msg_2']);
  const stale = setup();
  await assert.rejects(stale.rewind('msg_0'), /变化/);
  await assert.rejects(stale.rewind('msg_2', true), /停止/);
  assert.deepEqual(stale.writes, []);
  const edited = setup(true);
  await assert.rejects(edited.rewind(), /删除 1 条/);
  assert.deepEqual(edited.writes, ['msg_3']);
  await assert.rejects(setup(false, false).rewind(), /未提供/);
});
test('OpenCode restores model and measured usage without counting the same message twice', () => {
  const m = {
    info: {
      role: 'assistant',
      providerID: 'a',
      modelID: 'b',
      id: '1',
      tokens: { input: 10, output: 4, reasoning: 2, cache: { read: 7, write: 1 } },
    },
  };
  const frames = openCodeFrames([m, m]);
  assert.equal(frames[0].model, 'a/b');
  assert.equal(frames[1].usage.total.totalTokens, 24);
});

test('desktop allowlist scopes same-ID image lookups and rejects unauthorized providers', async () => {
  const ids = ['codex-local', 'kimi-local'].map((agent) => JSON.stringify([agent, 'localhost']));
  const devices = ids.map((id) => ({
    id,
    provider: JSON.parse(id)[0],
    remoteId: 'localhost',
    access: 'ready',
    status: 'online',
  }));
  const device = (id: string) => devices.find((d) => d.id === id);
  const row = (s: string) => ({ deviceId: JSON.stringify(JSON.parse(s).slice(0, 2)), remoteId: 'demo' });
  const scope = { deviceIds: [JSON.stringify(['retired','localhost']), ...ids], write: true };
  const host = new DesktopHost(
    { scope: () => scope, event: () => {} } as any,
    { device, findDevice: device, session: row } as any,
    Object.fromEntries(
      devices.map((d) => [
        d.provider,
        {
          watch: (_: string, id: string, emit: (f: any) => void) => {
            emit({
              type: 'item.started',
              session_id: id,
              turn_id: 't',
              item: {
                type: 'user_message',
                item_id: 'i',
                attachments: [{ kind: 'image', file_id: 'f_demo' }],
              },
            });
            return () => {};
          },
          readAttachment: () => d.provider,
        },
      ]),
    ) as any,
    async () => {
      throw Error('unexpected dispatch');
    },
  );
  const call = (op: string, provider?: string) =>
    host.request('peer', op, {
      id: 'demo',
      reader: provider,
      provider,
      turn: 't',
      item: 'i',
      fileId: 'f_demo',
    });
  await assert.rejects(call('sessions'), /未共享/);
  await assert.rejects(call('sessions', 'claude'), /未共享/);
  await call('watch', 'codex-local');
  await assert.rejects(call('attachment', 'kimi-local'), /没有此附件/);
  await call('watch', 'kimi-local');
  assert.equal(await call('attachment', 'kimi-local'), 'kimi-local');
  devices[1].status = 'offline';
  assert.deepEqual(
    (await call('info')).agents.map((a: any) => a.online),
    [true, false],
  );
  await assert.rejects(call('attachment', 'kimi-local'), /在线/);
  host.leave('peer');
});
test('CLI usage replaces repeated assistant messages without double counting', () => {
  const usage = new MessageUsage();
  usage.record('a', { input_tokens: 5, output_tokens: 1 });
  usage.record('a', {
    input_tokens: 5,
    output_tokens: 2,
    cache_read_input_tokens: 3,
    cache_creation_input_tokens: 1,
  });
  usage.record('b', { input_tokens: 10, output_tokens: 3 });
  assert.deepEqual(usage.snapshot().total, {
    inputTokens: 19,
    outputTokens: 5,
    cachedInputTokens: 3,
    cacheWriteInputTokens: 1,
    totalTokens: 24,
  });
});
test('OpenClaw methods and granted scopes gate tools independently from Hermes backends', () => {
  const host = { webapp: false, tui: false };
  assert.deepEqual(cloudCapabilities('openclaw', host).actions, []);
  const controls = cloudCapabilities('openclaw', {
    ...host,
    claw: {
      supports: (op) => ['artifacts.list', 'sessions.compact'].includes(op),
      allows: () => false,
    },
  }).controls;
  assert.equal(controls.compact, false);
  assert.deepEqual(controls.nativeActions, ['artifacts']);
  assert.equal(cloudCapabilities('hermes-web', { ...host, tui: true }).controls.workspaceFiles, false);
  assert.equal(cloudCapabilities('hermes-web', { ...host, webapp: true }).controls.workspaceFiles, true);
});

test('removing a multi-agent desktop pairing keeps other paired computers visible', async () => {
  const { AgentHub } = await import('@agento/core/hub');
  const hub = new AgentHub({relay:{
    restore:async()=>true,
    devices:async()=>({devices:['pair:codex-local','pair:kimi-local','pair2'].map(device_id=>({
      device_id,status:'online',alias:'Studio',
    }))}),
    sessions:async()=>({items:[{id:'same',title:'Demo',updated_at:'2026-12-01T11:00:00Z'}],has_more:false}),
  }},()=>{});
  await hub.restore();
  await hub.refresh();
  assert.equal(hub.snapshot().sessions.length,3);
  hub.forgetForwarding('pair');
  const {devices,sessions}=hub.snapshot();
  assert.deepEqual(devices.map(d=>d.remoteId),['pair2']);
  assert.deepEqual(sessions.map(row=>row.deviceId),[devices[0].id]);
});
