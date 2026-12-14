import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient, type CodexIO, type CodexCredentials } from '../src/codex';
import { base64 } from '../src/codex-stream';

const token = (account: string, user: string) => 'header.' + base64(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, 'https://api.openai.com/auth': { chatgpt_account_id: account, chatgpt_account_user_id: user } })) + '.signature';
function fixture(desktop: string) {
  let saved: CodexCredentials | null = {
    accessToken: token('account-a', 'user-a'), refreshToken: 'r', expiresAt: Date.now() + 3600000,
    key: { keyId: 'key-1', algorithm: 'ecdsa_p256_sha256', protectionClass: 'p', publicKeySpkiDerBase64: 'k' }, clientId: 'controller-1', accountUserId: 'user-a', pairedEnvironmentIds: ['host-a', 'host-b'],
  };
  const io = {
    load: async () => saved, save: async (value: CodexCredentials | null) => { saved = value; },
    readDesktopLogin: async () => ({ source: 'desktop' as const, accessToken: desktop, refreshToken: '', expiresAt: Date.now() + 3600000 }),
    request: async () => { throw new Error('Unexpected request'); }, socket: () => { throw new Error('Unexpected socket'); },
  } as unknown as CodexIO;
  return { client: new CodexClient(io), saved: () => saved };
}

test('Re-login with the same account keeps the device key, enrollment and host pairings', async () => {
  const f = fixture(token('account-a', 'user-a')); await f.client.restore();
  await f.client.useDesktopLogin();
  assert.equal(f.saved()?.clientId, 'controller-1');
  assert.equal(f.saved()?.key?.keyId, 'key-1');
  assert.deepEqual(f.saved()?.pairedEnvironmentIds, ['host-a', 'host-b']);
  assert.equal(f.client.authorized, true);
  await f.client.restore(); assert.deepEqual(f.saved()?.pairedEnvironmentIds, ['host-a', 'host-b']);
});

test('Switching to a different account starts without the previous client registration', async () => {
  const f = fixture(token('account-b', 'user-b')); await f.client.restore();
  await f.client.useDesktopLogin();
  assert.equal(f.saved()?.clientId, undefined);
  assert.equal(f.saved()?.pairedEnvironmentIds, undefined);
  assert.equal(f.client.authorized, false);
});
