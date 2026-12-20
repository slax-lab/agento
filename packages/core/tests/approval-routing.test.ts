import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkedAnswer, approvalIdentity } from '../src/approvals';
import { artifactRoute } from '../src/agent-profiles';

test('Peers cannot extend an approval grant or reuse a replaced request', () => {
  const request = { session_scope: false, command: 'test' };
  const frame = { kind: 'approval', status: 'pending', request };
  const approve = { decision: 'approved' };
  const expected = approvalIdentity({ command: 'test', session_scope: false });
  for (const provider of ['codex-local', 'kimi', 'hermes-web']) {
    assert.deepEqual(checkedAnswer(provider, frame, approve, expected), approve);
    for (const scope of ['remember', 'session', 'forever'])
      assert.throws(() => checkedAnswer(provider, frame, { ...approve, scope }), /范围/);
    assert.throws(
      () => checkedAnswer(provider, frame, approve, approvalIdentity({ command: 'other' })),
      /变化/,
    );
    assert.throws(
      () => checkedAnswer(provider, { ...frame, request: { can_approve: false } }, approve),
      /不能批准/,
    );
  }
});

test('Shared questions only accept offered options and explicitly allowed free text', () => {
  const question = { id: 'q', options: ['A', 'B'], allow_other: false };
  const frame = { kind: 'question', status: 'pending', request: { questions: [question] } };
  const send = (q: object) => checkedAnswer('kimi-local', frame, { answers: { q } });
  assert.throws(() => send({ kind: 'single', option_id: 'C' }), /选项/);
  assert.throws(() => send({ kind: 'other', text: 'unlisted' }), /选项/);
  assert.equal((send({ kind: 'single', option_id: 'B' }) as any).answers.q.option_id, 'B');
});

test('Artifacts on forwarded local agents must use the source computer', () => {
  for (const provider of ['kimi-local', 'codex-local', 'claude', 'qwen-local', 'opencode', 'hermes-local']) {
    assert.equal(artifactRoute({ provider }), 'host');
    assert.equal(artifactRoute({ provider: 'relay', sourceProvider: provider }), 'agent');
  }
});
