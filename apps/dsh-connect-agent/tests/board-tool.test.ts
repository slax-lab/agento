import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { settings } from '../src/feishu.mjs';
import { phoneBoard } from '../src/phone.mjs';
import { runBoardTool as run, linkedTo } from '../src/board-tool.mjs';

type Result = { tasks: { title: string }[]; task: { id: string }; feishu?: string; note?: string };
const runBoardTool = (...a: Parameters<typeof run>) => run(...a) as Promise<Result>;

function setup(t: { after(fn: () => void): void }, inbox = true) {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  if (inbox) b.set('inbox', { ...settings({ enabled: true, tasks: true, writeTasks: true }), account: 'a' });
  return b;
}
const caller = { sessionId: 's1', deviceId: 'd1', cwd: '/w', title: '修复登录' };

test('create links the calling conversation as a to-do and never skips the owner', async (t) => {
  const b = setup(t);
  const r = await runBoardTool(b, { action: 'create', title: '登录失败' }, caller);
  assert.equal(r.task.id, 'K-1');
  const c = b.card(1);
  assert.equal(c.stage, 'todo');
  assert.equal(c.target.sessionId, 's1');
  assert.equal(c.target.deviceId, 'd1');
  assert.ok(linkedTo(c, 's1'));
  await assert.rejects(runBoardTool(b, { action: 'create', title: 'x', stage: 'done' }, caller), /收件箱或待办/);
  await assert.rejects(runBoardTool(b, { action: 'create', title: 'x', extra: 'y' } as never, caller), /参数无效/);
  assert.equal(b.list().length, 1);
});

test('list shows the conversation’s own tasks unless searching', async (t) => {
  const b = setup(t);
  await runBoardTool(b, { action: 'create', title: '甲' }, caller);
  await runBoardTool(b, { action: 'create', title: '乙' }, { ...caller, sessionId: 's2' });
  assert.deepEqual((await runBoardTool(b, { action: 'list' }, caller)).tasks.map((x) => x.title), ['甲']);
  assert.deepEqual((await runBoardTool(b, { action: 'list', search: '乙' }, caller)).tasks.map((x) => x.title), ['乙']);
  assert.ok((await runBoardTool(b, { action: 'list' }, undefined)).note);
});

test('link, update and draft keep the stage with the owner', async (t) => {
  const b = setup(t);
  await runBoardTool(b, { action: 'create', title: '甲' }, { ...caller, sessionId: 's2' });
  await runBoardTool(b, { action: 'link', id: 'K-1' }, caller);
  assert.equal(b.card(1).target.sessionId, 's1');
  await runBoardTool(b, { action: 'update', id: '1', title: '甲 2' }, caller);
  assert.equal(b.card(1).title, '甲 2');
  assert.equal(b.card(1).stage, 'todo');
  const d = await runBoardTool(b, { action: 'draft', id: 'K-1', text: '已修复，见 PR' }, caller);
  assert.equal(b.card(1).agentReply.text, '已修复，见 PR');
  assert.equal(b.card(1).agentReply.session, 's1');
  assert.equal(b.card(1).stage, 'todo');
  assert.ok(d.note);
  assert.equal(b.q('SELECT * FROM sends').length, 0);
  await runBoardTool(b, { action: 'update', id: 'K-1', stage: 'review' }, caller);
  assert.equal(b.card(1).stage, 'review');
});

test('shared Agent conversations cannot touch the owner’s board', async (t) => {
  const b = setup(t);
  b.run("INSERT INTO shared_chats(session,device,cwd,channel) VALUES('s1','d1','/w','c')");
  await assert.rejects(runBoardTool(b, { action: 'create', title: '甲' }, caller), /共享 Agent/);
  assert.equal(b.list().length, 0);
});

test('feishuTask new queues a Feishu task, an existing one goes through the inbox', async (t) => {
  const b = setup(t);
  const r = await runBoardTool(b, { action: 'create', title: '甲', feishuTask: 'new' }, caller);
  assert.ok(r.feishu);
  assert.equal(b.card(1).creation.account, 'a');
  assert.equal(b.q("SELECT * FROM sends WHERE kind='create'").length, 1);
  const linked: unknown[] = [];
  const linkTask = async (v: unknown) => void linked.push(v);
  await runBoardTool(
    b,
    { action: 'create', title: '乙', feishuTask: 'https://applink.feishu.cn/client/todo/detail?guid=abcd1234-ef' },
    caller,
    { linkTask },
  );
  assert.deepEqual(linked, [{ id: 2, guid: 'abcd1234-ef' }]);
  await assert.rejects(runBoardTool(b, { action: 'link', id: 'K-2', feishuTask: 'abcd1234-ef' }, caller), /飞书任务同步/);
});

test('feishuTask new needs task sync in the owner’s inbox', async (t) => {
  const b = setup(t, false);
  await assert.rejects(runBoardTool(b, { action: 'create', title: '甲', feishuTask: 'new' }, caller), /任务同步/);
  assert.equal(b.list().length, 0);
});

test('the phone shows a reply draft written from any conversation', async (t) => {
  const b = setup(t);
  await runBoardTool(b, { action: 'create', title: '甲' }, caller);
  await runBoardTool(b, { action: 'draft', id: 'K-1', text: '已修复，见 PR' }, caller);
  const card = phoneBoard({}, b, { action: 'list' }).cards[0];
  assert.equal(card.summary, '已修复，见 PR');
  assert.equal(card.reviewable, true);
  assert.equal(card.sessionId, 's1');
});

test('the phone moves stages, sends the reviewed reply and links its conversation', async (t) => {
  const b = setup(t);
  const target = { sessionId: 's1', deviceId: 'd1', cwd: '/w', label: 'Kimi', title: '对话' };
  assert.throws(() => phoneBoard({}, b, { action: 'session' }), /暂不支持/);
  let s = phoneBoard({}, b, { action: 'create', title: '手机新建', target });
  assert.equal(s.cards.length, 1);
  assert.equal(b.card(1).target.sessionId, 's1');
  assert.equal(b.card(1).stage, 'todo');
  b.edit({ title: '已有', description: '', stage: 'inbox' });
  s = phoneBoard({}, b, { action: 'session', target });
  assert.deepEqual(s.others.map((c: { id: number }) => c.id), [2]);
  s = phoneBoard({}, b, { action: 'link', id: 2, rev: b.card(2).rev, target });
  assert.equal(s.cards.length, 2);
  phoneBoard({}, b, { action: 'move', id: 1, rev: b.card(1).rev, stage: 'review' });
  assert.equal(b.card(1).stage, 'review');
  assert.throws(() => phoneBoard({}, b, { action: 'move', id: 1, rev: b.card(1).rev, stage: 'x' }));
  assert.throws(() => phoneBoard({}, b, { action: 'reply', id: 1, rev: b.card(1).rev, text: '好' }), /飞书来源/);
  b.run("INSERT INTO shared_chats(session,device,cwd,channel) VALUES('s9','d1','/w','c')");
  assert.throws(() => phoneBoard({}, b, { action: 'session', target: { ...target, sessionId: 's9' } }), /共享 Agent/);
});

test('the phone reply goes to the linked Feishu task as a comment, without changing the stage', async (t) => {
  const b = setup(t);
  const cfg = b.setting('inbox');
  b.set('inbox', { ...cfg, writeComments: true });
  const id = b.edit({ title: '甲', description: '', stage: 'todo' });
  b.tx(() => {
    const c = b.card(id);
    c.feishuTask = { guid: 'g1', url: 'u', account: cfg.account, profile: cfg.profile };
    b.save(c, '');
  });
  await runBoardTool(b, { action: 'draft', id: 'K-1', text: '草稿' }, caller);
  const card = phoneBoard({}, b, { action: 'list' }).cards[0];
  assert.equal(card.replyTo, 'comment');
  assert.equal(card.reply, '草稿');
  phoneBoard({}, b, { action: 'reply', id, rev: b.card(id).rev, text: '已处理' });
  assert.equal(b.card(id).stage, 'todo');
  assert.equal(b.q("SELECT kind FROM sends WHERE stage='reply'")[0].kind, 'comment');
  assert.equal(phoneBoard({}, b, { action: 'list' }).cards[0].sent, 'waiting');
});
