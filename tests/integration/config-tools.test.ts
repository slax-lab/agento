import test from 'node:test';
import assert from 'node:assert/strict';
import { registerAgentoConfig } from '../../apps/dsh-plugin/src/preferences.mjs';
import { registerBoardConfig } from '../../apps/dsh-connect-agent/src/config.mjs';
import { Board } from '../../apps/dsh-connect-agent/src/store.mjs';
import { configure } from '../../apps/dsh-connect-agent/src/automation.mjs';

test('native DSH settings use a live Agent, per-change approvals, allowlists and sanitized readback', async (t) => {
  const tools: any = {};
  const agent = { id: 'agent', status: 'running', session: { header: { origin: 'user' } } };
  const exec = { agent, signal: new AbortController().signal, callId: 'call' };
  let decision = 'rejected',
    approvals = 0;
  const ctx: any = {
    agents: { get: () => agent, currentInitiator: () => agent },
    tools: {
      register: (tool: any) => {
        tools[tool.name] = tool;
      },
    },
    approval: {
      request: async () => {
        approvals++;
        return decision;
      },
    },
    inject: (_: string[], fn: any) => fn(ctx),
  };
  const state: any = { features: {}, token: 'secret' };
  const source = {
    start: async () => {},
    preferences: {
      state,
      feature: (k: string, v: boolean) => {
        state.features[k] = v;
      },
    },
  };
  registerAgentoConfig(ctx, source);
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('github', { token: 'secret' });
  registerBoardConfig(ctx, b, (v: any) => configure(ctx, b, v));
  for (const tool of [tools.agento_config, tools.toagent_config]) {
    assert.doesNotMatch(await tool.execute({}, exec), /secret|token":/);
    await assert.rejects(tool.execute({ key: '__proto__', value: 'true' }, exec));
    await assert.rejects(tool.execute({ key: 'token', value: 'secret' }, exec));
    await assert.rejects(tool.execute({}, { ...exec, agent: { ...agent } }));
  }
  assert.equal(approvals, 0);
  const args = { key: 'icons', value: 'false' };
  await assert.rejects(tools.agento_config.execute(args, exec), /未获授权/);
  assert.deepEqual(state.features, {});
  await assert.rejects(tools.toagent_config.execute({action:'setConcurrency',input:'{"value":4}'},exec), /未获授权/);
  assert.equal(b.setting('automation').concurrency,undefined);
  await assert.rejects(tools.agento_config.execute({action:'runSchedule',input:'{"id":"demo"}'},exec), /未获授权/);
  await assert.rejects(tools.agento_config.execute({action:'__proto__'},exec), /未知配置/);
  decision = 'allowed-once';
  assert.equal(JSON.parse(await tools.agento_config.execute(args, exec)).icons.value, false);
  await assert.rejects(tools.toagent_config.execute({ key: 'concurrency', value: '7' }, exec));
  await tools.toagent_config.execute({ key: 'concurrency', value: '3' }, exec);
  assert.equal(b.setting('automation').concurrency, 3);
  assert.equal(approvals, 5);
  agent.session.header.origin = 'subagent';
  await assert.rejects(tools.agento_config.execute(args, exec));
});
