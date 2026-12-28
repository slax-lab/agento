import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiExample, modelIssue } from '../src/api-models.mjs';
import { chatInput } from '../src/api-conversations.mjs';

test('model names are unique per credential and require an active shared Agent', () => {
  const shares = [{ id: '', enabled: true }, { id: 'team', enabled: true }, { id: 'off', enabled: false }];
  const first = { model: 'org/review-v1.0:default', shareId: '' };
  const issue = (model: string, shareId = 'team') => modelIssue([first, { model, shareId }], shares);
  assert.equal(issue('Review_2'), undefined);
  assert.equal(issue('a'.repeat(100)), undefined);
  assert.equal(issue(first.model.toUpperCase()), undefined);
  assert.match(issue(' ' + first.model)!, /重复/);
  for (const name of ['', ' ', '-bad', 'a b', 'a'.repeat(101)]) assert.ok(issue(name));
  assert.ok(issue('review', 'off'));
  assert.ok(issue('review', 'deleted'));
});

test('OpenAI and MCP examples address the selected model and only resume with an explicit ID', () => {
  const model = 'team/review-v1';
  const start = apiExample('openai', model, '');
  assert.equal(start.model, model);
  assert.equal(start.stream, true);
  assert.equal(chatInput(start, {}).id, undefined);
  const follow = chatInput(apiExample('openai', model, ' abc-123 '), {});
  assert.equal(follow.id, 'abc-123');
  assert.ok(follow.prompt);
  const mcp = apiExample('mcp', model, '');
  assert.equal(mcp.method, 'tools/call');
  assert.equal(mcp.params!.name, 'ask');
  assert.deepEqual(mcp.params!.arguments, { model, question: chatInput(start, {}).prompt });
  const next = apiExample('mcp', model, ' abc-123 ');
  assert.deepEqual(next.params!.arguments, { model, question: follow.prompt, conversation: follow.id });
});
