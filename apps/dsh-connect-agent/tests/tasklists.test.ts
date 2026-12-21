import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/store.mjs';
import { send, importTask } from '../src/feishu.mjs';
import { catalog, validateMapping, taskMapping } from '../src/tasklists.mjs';

const cfg = { account: 'sample', profile: 'one', enabled: true, tasks: true, writeTasks: true };
const list = { id: 'project', name: 'Project' };
const fields = [{ id: 'f', name: '任意字段', options: ['x', 'y', 'z'].map((id) => ({ id, name: id })) }];
const mapping = validateMapping(list, fields, { field: 'f', map: { active: 'x', review: 'y', done: 'z' } });
const user = 'ou_me';
const raw = {
  guid: 'g',
  summary: 'Test',
  members: [{ role: 'assignee', id: user }],
  tasklists: [{ tasklist_guid: list.id }],
};
const custom = (v: string) => [{ guid: 'f', single_select_value: v }];

test('list catalog paginates, excludes archived lists and maps only user-selected options', async () => {
  let pages = 0;
  const result = await catalog(async (args: string[]) => {
    assert.deepEqual(args.slice(0, 5), ['task', 'tasklists', 'list', '--as', 'user']);
    if (++pages === 1)
      return { items: [{ guid: 'a', name: 'old', archive_msec: '100' }], has_more: true, page_token: 'next' };
    assert.equal(JSON.parse(args.at(-1)!).page_token, 'next');
    return { items: [{ guid: 'project', name: 'Project' }] };
  }, '');
  assert.deepEqual(result, [list]);
  assert.deepEqual(validateMapping(list, fields, {}), list);
  assert.throws(() => validateMapping(list, fields, { field: 'f', map: { active: 'x', review: 'x' } }));
  assert.throws(() => validateMapping(list, fields, { field: 'f', map: { active: 'missing' } }));
});

test('task and follow-up creation target separate lists, with no fallback on inaccessible lists', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('inbox', cfg);
  b.saveMapping(cfg, mapping);
  const id = b.edit({
    title: 'Test',
    stage: 'active',
    creationAccount: cfg.account,
    createFeishu: true,
    tasklist: list.id,
    follow: 'Review',
    followFeishu: { account: cfg.account, list: 'other' },
  });
  const [item] = b.q('SELECT * FROM sends');
  await assert.rejects(
    send(b, cfg, item, async () => ({ items: [] }), user),
    /清单不可用/,
  );
  const writes: any[] = [];
  await send(
    b,
    cfg,
    item,
    async (args: string[]) => {
      if (args[1] === 'tasklists') return { items: [{ guid: list.id, name: list.name }] };
      writes.push(JSON.parse(args.at(-1)!));
      return { task: { ...raw, custom_fields: custom('x') } };
    },
    user,
  );
  assert.deepEqual(writes[0].tasklists, raw.tasklists);
  assert.deepEqual(writes[0].custom_fields, custom('x'));
  b.tx(() => b.move(b.card(id), 'done'));
  assert.equal(b.card(2).creation.list, 'other');
  assert.equal(taskMapping(b, { ...cfg, lists: [list.id], account: 'other' }), undefined);
});

test('a mapped field moves the card both ways, leaving unrelated fields and unmapped options untouched', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('inbox', cfg);
  b.saveMapping(cfg, mapping);
  const ingest = (v: string) =>
    b.tx(() => importTask(b, cfg, { ...raw, custom_fields: custom(v) }, b.list()[0]));
  ingest('y');
  assert.equal(b.card(1).stage, 'review');
  ingest('canceled');
  assert.equal(b.card(1).stage, 'review');
  ingest('x');
  assert.equal(b.card(1).stage, 'active');
  b.tx(() => b.move(b.card(1), 'review'));
  ingest('x');
  assert.equal(b.card(1).stage, 'review');
  const [item] = b.q("SELECT * FROM sends WHERE kind='task'");
  let value = 'x';
  await send(
    b,
    cfg,
    item,
    async (args: string[]) => {
      if (args[2] === 'patch') {
        assert.deepEqual(JSON.parse(args.at(-1)!), {
          task: { custom_fields: custom('y') },
          update_fields: ['custom_fields'],
        });
        value = 'y';
      }
      return { task: { ...raw, custom_fields: custom(value) } };
    },
    user,
  );
  assert.equal(value, 'y');
  b.run("UPDATE sends SET status='sent'");
  b.tx(() => b.move(b.card(1), 'todo'));
  ingest('y');
  assert.equal(b.card(1).stage, 'todo');
  assert.equal(b.q('SELECT * FROM sends').length, 1);
  ingest('z');
  assert.equal(b.card(1).stage, 'done');
  ingest('x');
  assert.equal(b.card(1).stage, 'active');
});

test('dragging a card cannot reopen a concurrently finished task or write to a different list', async (t) => {
  const b = new Board(':memory:');
  t.after(() => b.db.close());
  b.set('inbox', cfg);
  b.saveMapping(cfg, mapping);
  b.tx(() => importTask(b, cfg, { ...raw, custom_fields: custom('x') }, undefined));
  b.tx(() => b.move(b.card(1), 'review'));
  const [item] = b.q('SELECT * FROM sends');
  for (const variant of [{ completed_at: '1234' }, { tasklists: [] }]) {
    const reads: string[] = [];
    await assert.rejects(
      send(
        b,
        cfg,
        item,
        async (args: string[]) => {
          reads.push(args[2]);
          return { task: { ...raw, ...variant } };
        },
        user,
      ),
      /变化/,
    );
    assert.deepEqual(reads, ['get']);
  }
  b.tx(() => b.move(b.card(1), 'active'));
  assert.equal(b.q("SELECT * FROM sends WHERE status='waiting'").length, 1);
  assert.equal(b.q("SELECT * FROM sends WHERE status='superseded'").length, 1);
});
