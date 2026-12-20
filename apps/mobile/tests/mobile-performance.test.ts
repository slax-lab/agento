import test from 'node:test';
import assert from 'node:assert/strict';
import { emptyConversation, type Turn } from '@agento/core/kimi';
import type { HubSnapshot } from '@agento/core/hub';
import { applyChatPatch } from '@agento/transport/sync';
import { createMarkdownParser, parseBlocks } from '../src/mobile/markdown-parser';
import { activityResult, createSectionView, createTranscriptView, transcriptRows } from '../src/mobile/presentation';

const turn = (n: number): Turn => ({
  turn_id: 't' + n, ordinal: n, status: n === 79 ? 'running' : 'ended', items: [
    { type: 'user_message', item_id: 'q', text: '检查' },
    { type: 'assistant_message', item_id: 'a', text: '请稍等' },
    { type: 'tool_call', item_id: 'read', output: 'data' },
    { type: 'assistant_message', item_id: 'tail', text: '结果' },
  ],
});

test('80 text patches change only the newest row, including within the active turn', () => {
  const view = createTranscriptView();
  let chat = { ...emptyConversation(), turns: Array.from({ length: 80 }, (_, i) => turn(i)) };
  const initial = view(chat.turns);
  assert.equal(initial.length, 320);
  assert.equal(initial[2].header, true);
  for (let n = 0; n < 80; n++) {
    chat = applyChatPatch(chat, { turns: [{ id: 't79', append: [['tail', 'text', '!']] }] });
    const current = view(chat.turns);
    assert.equal(current[0].items[0].text, '结果' + '!'.repeat(n + 1));
    assert.equal(current[0].header, undefined);
    assert.equal(current.filter((r, i) => r !== initial[i]).length, 1);
    assert.equal(initial[0].items[0].text, '结果');
    const meta = applyChatPatch(chat, { meta: { interactions: [], hasMore: true }, diffs: { t79: 'diff' } });
    assert.equal(meta.turns, chat.turns);
    assert.equal(view(meta.turns), current);
  }
  // Changes before the tail, pagination, cancellation and deletion invalidate the fast path.
  const changed = turn(79);
  changed.items[0].text = '更正';
  const ended = { ...changed, status: 'ended' };
  for (const turns of [[...chat.turns.slice(0,-1), changed], [turn(-1), ...chat.turns], [ended], [], [turn(6)]]) {
    const rows = view(turns);
    assert.deepEqual(rows.flatMap(r => r.items), transcriptRows({ turns }).reverse().flatMap(r => r.items));
    assert.equal(rows[0]?.running, turns.length ? turns.at(-1)?.status === 'running' : undefined);
  }
});

test('streaming Markdown keeps complete blocks and reparses edits including blank lines inside fences', () => {
  const parse = createMarkdownParser();
  const text = '# 标题\n\n正文\n\n- 第一条\n- 第二条\n\n```ts\nlet a = 1;\n\nlet b = 2;\n```\n\n|a|b|\n|---|---|\n|1|2|\n\n> 引用\n\n最后一段';
  for (let i = 0; i <= text.length; i++)
    assert.deepEqual(parse(text.slice(0, i)), parseBlocks(text.slice(0, i)));
  const first = parse(text);
  const second = parse(text + '继续');
  assert.ok(first.slice(0, -1).every((b, i) => b === second[i]));
  for (const value of [text.slice(0, 15), '重写\n\n尾段', '', 'a\r\n\r\nb\r\n', 'a\n ```\n\nunfinished'])
    assert.deepEqual(parse(value), parseBlocks(value));
});

test('a single session update only refreshes the affected list section', () => {
  const project = createSectionView();
  const snapshot: HubSnapshot = { sessions: Array.from({ length: 600 }, (_, i) => ({
    id: String(i), remoteId: String(i), provider: 'kimi', deviceId: i % 2 ? 'a' : 'b',
    title: '测试', preview: '', cwd: '/', isRunning: false, needsAttention: false, cached: false, updatedAt: '2026-12-01T00:00:00Z',
  })), accounts: [], devices: [], refreshing: false, hasMore: true };
  const filter = { scope: 'all', search: '', unread: false, running: false };
  const first = project(snapshot, filter, 'device');
  assert.equal(project({ ...snapshot, refreshing: true }, filter, 'device'), first);
  const sessions = snapshot.sessions.slice();
  sessions[2] = { ...sessions[2], unread: true };
  const next = project({ ...snapshot, sessions }, filter, 'device');
  assert.notEqual(next[0], first[0]);
  assert.equal(next[1], first[1]);
  assert.equal(project({ ...snapshot, sessions }, { ...filter, unread: true }, 'device')[0].data[0], sessions[2]);
});

test('NotifyUser stream, structured completion and history share a single readable mobile reply', () => {
  const view = createTranscriptView();
  const frame = (fields: object) => [{ turn_id: 't', ordinal: 1, status: 'running', items: [
    { item_id: 'first', type: 'assistant_message', text: 'first' },
    { item_id: 'progress', type: 'tool_call', name: 'NotifyUser', status: 'running', ...fields },
  ] }];
  assert.equal(view(frame({ input_text: '{"mes' })).length, 1);
  const chunk = view(frame({ input_text: '{"message":"a\\"b\\nnext\\u0' }));
  assert.equal(chunk.length, 2);
  assert.equal(chunk[0].kind, 'reply');
  assert.equal(chunk[0].items[0].text, 'a"b\nnext');
  const done = frame({ input: { message: 'a"b\nnext!', title: '状态' }, status: 'ended', output: 'delivered' });
  const rows = view(done);
  assert.equal(rows[0].items[0].text, '**状态**\n\na"b\nnext!');
  assert.equal(rows[0].items[0].item_id, 'progress');
  assert.deepEqual(rows, transcriptRows({ turns: done }).reverse());
  assert.equal(view(frame({ name: 'Bash', input_text: '{"message":"test"}' }))[0].kind, 'activity');
});

test('adding a tool keeps all transcript rows except the former tail mounted', () => {
  const render = createTranscriptView();
  const items = Array.from({length:53}, (_,i) => ({type:i%2?'tool_call':'assistant_message', item_id:String(i), text:'abc'}));
  const t = {turn_id:'one', ordinal:1, status:'running', items};
  const before = render([t]);
  const after = render([{...t,items:[...items,{item_id:'more',type:'tool_call'}]}]);
  assert.equal(before.length,53);
  assert.equal(after.filter(r => before.includes(r)).length,52);
});

test('tool output keeps captions, not image bytes, in selectable text', () => {
  const data = 'a'.repeat(60000);
  const {media,text} = activityResult({item_id:'i',type:'tool_call',output:[
    {type:'text',text:'result'}, {type:'image',source:{media_type:'image/png',data}},
  ] as any});
  assert.equal(text,'result');
  assert.equal(media?.images[0].data,data);
  assert.equal(activityResult({item_id:'i',type:'tool_call',name:'shell',output:'/etc/file.png'}).media,undefined);
});
