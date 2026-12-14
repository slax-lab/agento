import { test } from 'node:test';
import assert from 'node:assert/strict';
import { consumerUsageRequest, parseConsumerUsage, codexConsumerUsageURL } from '../src/codex-account-usage';
import { CodexUsageDetails, codexUsageDescription } from '../src/codex-usage';
import { LatestValue } from '../src/latest-value';

test('consumer usage uses official v2 body with index timestamps and bounded unique IDs', () => {
  assert.ok(codexConsumerUsageURL.endsWith('/thread_usage/query_v2'));
  const rows = [{ session: 'a', total: 5, createdAt: 1700000000 }, { session: 'a', total: 5 }, { session: 'b', total: 6, createdAt: NaN }];
  assert.deepEqual(consumerUsageRequest(rows), { threads: [
    { thread_id: 'a', created_at: '2023-11-14T22:13:20.000Z', descendant_thread_ids: [] },
    { thread_id: 'b', created_at: null, descendant_thread_ids: [] },
  ] });
  assert.equal(consumerUsageRequest(Array.from({ length: 150 }, (_, i) => ({ session: String(i), total: 1 }))).threads.length, 100);
});
test('consumer percentages and credits never become input/output/cache tokens', () => {
  const result = parseConsumerUsage({ data_as_of: 'now', threads: [{ thread_id: 'a', data_status: 'available', usage_source: 'included_plan', weekly_limit_percent: 29.1, five_hour_limit_percent: null, balance_usage_credits: '0E-10', groups: [{ model: 'gpt-6-astra' }, { model: 'gpt-6-astra' }] }] }, ['a']);
  assert.deepEqual(result.rows[0], { session: 'a', status: 'available', source: 'included_plan', weeklyPercent: 29.1, fiveHourPercent: undefined, credits: 0, models: ['gpt-6-astra'] });
  for (const field of ['total', 'input', 'output', 'cached', 'cost']) assert.ok(!(field in result.rows[0]));
  assert.throws(() => parseConsumerUsage({ threads: [{ thread_id: 'another', groups: [] }] }, ['a']));
  assert.throws(() => parseConsumerUsage({ threads: [{ thread_id: 'a', groups: [] }, { thread_id: 'a', groups: [] }] }, ['a']));
  const diagnostic = codexUsageDescription({ requested: 2, matched: 0, failed: 0, unavailable: true, issues: { 'no-data': 2 }, consumer: { available: 1, sampled: 1 } });
  assert.match(diagnostic, /个人套餐接口可读/); assert.match(diagnostic, /未提供 Token 拆分/);
});
test('a gated v1 route is probed a few times instead of per historical session', async () => {
  let calls = 0;
  const result = await new CodexUsageDetails().read('device', Array.from({ length: 600 }, (_, i) => ({ session: String(i), total: i + 1 })), async () => { calls++; return { threadUsage: null }; }, () => assert.fail());
  assert.ok(calls <= 3); assert.equal(result.matched, 0); assert.equal(result.unavailable, true);
});
test('native snapshot bursts publish only the latest state without losing the final update', async () => {
  const received: number[] = [], publisher = new LatestValue<number>(value => received.push(value), 10);
  for (let i = 0; i < 600; i++) publisher.push(i);
  assert.deepEqual(received, []);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(received, [599]);
  publisher.push(600); publisher.flush();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(received, [599, 600]);
});
