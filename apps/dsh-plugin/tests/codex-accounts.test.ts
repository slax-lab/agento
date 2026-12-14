import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient, type CodexIO } from '@agento/core/codex';
import { CodexAccounts } from '@agento/core/codex-accounts';
import { base64 } from '@agento/core/codex-stream';
import { registerCommands } from '../src/commands.mjs';

const id = '11111111-1111-4111-8111-111111111111';
const secondKey = 'codex-dsh-' + id;
const token = (account: string, stepUp = false) => 'header.' + base64(JSON.stringify({
  ...(stepUp && { iat: Math.floor(Date.now() / 1000), pwd_auth_time: Date.now(), scope: 'codex.remote_control.enroll' }),
  exp: Math.floor(Date.now() / 1000) + 3600,
  'https://api.openai.com/auth': { chatgpt_account_id: account, chatgpt_account_user_id: 'same-user' },
  'https://api.openai.com/profile': { email: 'demo@example.test' },
})) + '.signature';

function fixture() {
  const state = { login: 'b', fail: '', refuseSave: false };
  const saved = new Map<string, any>([['codex', {
    accessToken: token('a'), refreshToken: 'first-secret', expiresAt: Date.now() + 3600000,
    clientId: 'client-a', key: { keyId: 'key-a' }, pairedEnvironmentIds: ['host', 'other'],
  }]]);
  const pairs: string[][] = [];
  const store = {
    load: async (key: string) => structuredClone(saved.get(key) ?? null),
    save: async (key: string, data: unknown) => {
      if (state.refuseSave && key === 'codex-dsh-index') throw Error('storage failure');
      if (data === null) saved.delete(key); else saved.set(key, structuredClone(data));
    },
  };
  const io = {
    load: () => store.load('codex'), save: (v: unknown) => store.save('codex', v),
    uuid: () => id,
    randomSecret: () => 'demo',
    createKey: async () => ({ keyId: 'key-b', algorithm: 'ecdsa_p256_sha256', protectionClass: 'test', publicKeySpkiDerBase64: 'mock' }),
    deleteKey: async () => {},
    sha256: async () => 'digest',
    sign: async (keyId: string) => {
      assert.equal(keyId, 'key-b');
      return { signatureDerBase64: 'test-only', algorithm: 'ecdsa_p256_sha256' };
    },
    authorize: async (url: string, csrf: string) => {
      assert.equal(new URL(url).searchParams.get('allowed_workspace_id'), 'b');
      return 'http://localhost:1457/auth/callback?code=step&state=' + csrf;
    },
    readDesktopLogin: async () => ({ source: 'desktop', accessToken: token(state.login), refreshToken: '', expiresAt: Date.now() + 3600000 }),
    request: async (url: string, options: any) => {
      const account = options.headers['ChatGPT-Account-Id'];
      const response = (data: unknown) => ({ status: 200, text: JSON.stringify(data) });
      if (url.endsWith('/usercode')) return response({ device_auth_id: 'challenge', user_code: 'demo' });
      if (url.endsWith('/deviceauth/token')) return response({ authorization_code: 'demo', code_verifier: 'mock' });
      if (url.endsWith('/oauth/token')) return response({
        access_token: token(state.login, JSON.parse(options.body).code === 'step'), refresh_token: 'new-secret',
      });
      if (url.endsWith('/client/enroll/start')) {
        assert.equal(account, 'b');
        const identity = { client_id: 'client-b', account_user_id: 'same-user' };
        return response({ ...identity, device_key_challenge: {
          ...identity, nonce: 'a'.repeat(43), challenge_expires_at: Date.now() / 1000 + 300,
          purpose: 'remote_control_client_enrollment', audience: 'remote_control_client_enrollment',
          target_origin: 'https://chatgpt.com', target_path: '/backend-api/codex/remote/control/client/enroll/finish',
        } });
      }
      if (url.endsWith('/client/enroll/finish')) {
        assert.equal(account, 'b');
        assert.equal(JSON.parse(options.body).device_key_proof.key_id, 'key-b');
        return response({ client_id: 'client-b', account_user_id: 'same-user', scopes: ['remote_control_controller_websocket'],
          expires_at: new Date(Date.now() + 3600000).toISOString(), remote_control_token: 'test-only' });
      }
      if (account === state.fail) throw Error('network');
      if (url.endsWith('/environments?limit=100')) return response({
        items: (account === 'a' ? ['host', 'other'] : ['host']).map(env_id => ({ env_id, display_name: 'Mac', online: true })),
      });
      if (url.endsWith('/clients?limit=100')) return response({ items: [{ client_id: 'client-' + account }] });
      if (url.endsWith('/client/pair')) {
        pairs.push([account, JSON.parse(options.body).client_id]);
        return response({ environment_id: 'new' });
      }
      throw Error('Unexpected request');
    },
  } as unknown as CodexIO;
  const create = () => new CodexAccounts(io, store);
  const client = create();
  return { client, create, saved, state, pairs };
}

test('DSH adds a second workspace, restores isolated host IDs, and routes by account and raw environment', async t => {
  const { client, saved, create, pairs, state } = fixture();
  const original = structuredClone(saved.get('codex'));
  assert.equal(await client.pollLogin(await client.beginLogin()), 'success');
  assert.deepEqual(saved.get('codex'), original);
  assert.deepEqual(saved.get('codex-dsh-index'), [id]);
  assert.deepEqual(client.list().map(a => [a.id, a.email, a.authorized]), [
    ['primary', 'demo@example.test', true], [id, 'demo@example.test', false],
  ]);
  assert.doesNotMatch(JSON.stringify(client.list()), /secret|accessToken|keyId|clientId/);
  await assert.rejects(client.pair('ABCD1234'), /选择 Codex 账号/);
  await assert.rejects(client.authorizeDevice(), /选择 Codex 账号/);
  await assert.rejects(client.pair('ABCD1234', undefined, id), /完成设备验证/);
  state.login = 'a';
  await assert.rejects(client.authorizeDevice(id), /二次验证账号不匹配/);
  assert.equal(saved.get(secondKey).clientId, undefined);
  state.login = 'b';
  await client.authorizeDevice(id);
  assert.equal(saved.get(secondKey).clientId, 'client-b');
  assert.equal(saved.get(secondKey).key.keyId, 'key-b');
  const restarted = create();
  await restarted.restore();
  const { devices } = await restarted.devices();
  assert.equal(new Set(devices.map(d => d.alias)).size, 3);
  assert.deepEqual(devices.map(d => d.pairing), ['paired', 'paired', 'paired']);
  const scoped = 'codex-account/' + id + '/host';
  assert.deepEqual(devices.map(d => d.device_id), ['host', 'other', scoped]);
  const routed: string[][] = [];
  t.mock.method(CodexClient.prototype, 'sessions', async function (this: CodexClient, env: string) {
    routed.push([(this as any).credentials.clientId, env]);
    return { items: [], has_more: false };
  });
  for (const device of devices) await restarted.sessions(device.device_id);
  assert.deepEqual(routed, [['client-a', 'host'], ['client-a', 'other'], ['client-b', 'host']]);
  t.mock.method(CodexClient.prototype, 'projectFolders', async function (this: CodexClient, env: string, path = '/') {
    return { path, folders: [(this as any).credentials.clientId, env], truncated: false };
  });
  assert.deepEqual((await restarted.projectFolders(scoped, '/work')).folders, ['client-b', 'host']);
  assert.deepEqual((await restarted.projectFolders('host', '/work')).folders, ['client-a', 'host']);
  await assert.rejects(restarted.pair('ABCD1234', scoped, 'primary'), /不属于/);
  await restarted.pair('ABCD1234', undefined, id);
  assert.deepEqual(pairs, [['b', 'client-b']]);
  assert.deepEqual(saved.get(secondKey).pairedEnvironmentIds, ['host', 'new']);
  assert.deepEqual(saved.get('codex'), original);
  state.fail = 'a';
  const degraded = await restarted.devices();
  assert.deepEqual(degraded.devices.map(d => d.device_id), [scoped]);
  assert.deepEqual(degraded.unavailable.map(d=>d.device_id),['host','other']);
  assert.ok(restarted.list()[0].error);
  assert.equal(restarted.list()[1].error, undefined);
});

test('Wrong workspace, duplicate add, cancellation and storage failure leave the first login intact', async () => {
  const { client, state, saved } = fixture();
  const original = structuredClone(saved);
  await assert.rejects(client.pollLogin(await client.beginLogin('primary')), /账号或工作区不匹配/);
  await assert.rejects(client.pollLogin(await client.beginLogin(), () => false), /取消/);
  state.refuseSave = true;
  await assert.rejects(client.pollLogin(await client.beginLogin()), /storage failure/);
  state.login = 'a';
  await assert.rejects(client.pollLogin(await client.beginLogin()), /已添加/);
  assert.deepEqual(saved, original);
  await client.pollLogin(await client.beginLogin('primary'));
  assert.equal(saved.get('codex').refreshToken, 'new-secret');
  assert.equal(saved.get('codex').key.keyId, 'key-a');
  assert.deepEqual(saved.get('codex').pairedEnvironmentIds, ['host', 'other']);
  assert.equal(client.list().length, 1);
});

test('Importing a different desktop account twice keeps one new profile and preserves the primary', async () => {
  const { client, saved } = fixture();
  await client.useDesktopLogin();
  await client.useDesktopLogin();
  assert.deepEqual(client.list().map(a => a.id), ['primary', id]);
  assert.equal(saved.get(secondKey).source, 'desktop');
  assert.equal(saved.get('codex').refreshToken, 'first-secret');
});

test('DSH command line asks for the Codex account when pairing is ambiguous', async () => {
  let run!: (v: { rawInput: string }) => Promise<any>;
  const calls: any[] = [];
  registerCommands({ commands: { register: (command: any) => { run = command.handler; } } }, {
    start: async () => {}, index: { devices: [], accounts: [] },
    call: async (kind: string, input: any) => {
      if (kind === 'codexAccounts') return [{ id: 'primary' }, { id }];
      calls.push({ kind, input });
    },
  });
  assert.equal((await run({ rawInput: 'pair ABCD1234' })).kind, 'error');
  await run({ rawInput: 'pair --account 2 ABCD 1234' });
  await run({ rawInput: 'verify 1' });
  assert.deepEqual(calls, [{ kind: 'pair', input: { code: 'ABCD 1234', accountId: id } }, { kind: 'verify', input: { accountId: 'primary' } }]);
});
