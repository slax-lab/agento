import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TaskTools, structuredTask } from '../src/runtime/task-tools';
import { transcript } from '../src/runtime/cloud-history';
import { delegatedPrompt } from '@agento/core/hub';

test('grants are bound to a message, session, scope and paired device, without replays', () => {
  const tasks = new TaskTools();
  const params = { requestId: 'a', action: 'create_task', title: 'test' };
  tasks.begin('s', 'a', 'peer', ['create']);
  assert.throws(() => tasks.submit('other', params));
  assert.throws(() => tasks.submit('s', { ...params, requestId: 'prior' }));
  assert.throws(() => tasks.submit('s', { ...params, action: 'execute', taskId: '1' }));
  assert.throws(() => tasks.submit('s', { ...params, sender: 'other' }));
  assert.throws(() => tasks.submit('s', params, 'foreign'));
  assert.equal(tasks.submit('s', params).pending, true);
  assert.throws(() => tasks.submit('s', params));
  assert.throws(() => tasks.finish('s', 'a', 'foreign'));
  assert.deepEqual(tasks.finish('s', 'a', 'peer'), params);
  assert.throws(() => tasks.finish('s', 'a', 'peer'));
  tasks.begin('s', 'b', 'peer', ['chat']);
  assert.throws(() => tasks.submit('s', { ...params, requestId: 'b' }));
  assert.equal(tasks.finish('s', 'b', 'peer'), null);
});

test('OpenCode validates the structured result of the current completed prompt only', () => {
  const op = { requestId: 'a', action: 'create_todo', title: 'Buy coffee' };
  const run = (structured: any, busy = false) =>
    transcript(
      [
        { info: { role: 'user', id: 'u' }, parts: [{ type: 'text', text: '[Agento a] task' }] },
        {
          info: { role: 'assistant', id: 'm', structured },
          parts: [{ type: 'text', text: JSON.stringify(op) }],
        },
      ],
      busy,
    )[0];
  assert.equal(structuredTask(run(undefined), 'a'), undefined);
  assert.equal(structuredTask(run(op, true), 'a'), undefined);
  assert.equal(structuredTask(run(op), 'b'), undefined);
  assert.deepEqual(structuredTask(run(op), 'a'), op);
  const answer = run({ action: 'answer', answer: 'hello', requestId: 'a' });
  assert.equal(answer.items.at(-1)?.text, 'hello');
  assert.equal(structuredTask(answer, 'a'), undefined);
});
test('another device can recognize delegated chat markers but ignores a quoted one', () => {
  const marker = '[Agento 12345678-1234-1234-1234-123456789abc] hi';
  assert.equal(delegatedPrompt(marker), true);
  assert.equal(delegatedPrompt('/audit ' + marker), true);
  assert.equal(delegatedPrompt('[Kanban K-23] Audit'), true);
  assert.equal(delegatedPrompt('Explain ' + marker), false);
});
