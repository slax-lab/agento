import test from 'node:test';
import assert from 'node:assert/strict';
import { History } from '../src/history.mjs';
import { workspaceCall } from '../src/workspace-files.mjs';
import {
  closeVisual, handleVisualMessage, onBackdrop, openVisual, previewAddress, readVisual, visualDocument,
} from '../src/visual-document.mjs';
import { visualizeMarkdown } from '../src/visualize.mjs';
import { PreviewCache } from '../src/visual-cache.mjs';

const sid = 'agent-connect-fork';
const row = { id: 'branch', cwd: '/work', provider: 'codex', deviceId: 'device', title: 'Fork' };
const mark = (path: string, mode?: string) => '\uE200visualize\uE202' + JSON.stringify({ path, mode }) + '\uE201';
const normal = mark('/work/tmp/diagram.html');
const wide = mark('/work/tmp/sketch.html', 'wide');
const answer = '说明\n\n' + wide + '\n\n试试这些操作';
const turn = (ordinal: number, text: string, status = 'ended') => ({
  ordinal, turn_id: 't' + ordinal, status,
  items: [
    { type: 'user_message', item_id: 'user', text: '看看' },
    { type: 'assistant_message', item_id: 'answer', text },
  ],
});
const reset = (...turns: ReturnType<typeof turn>[]) => ({
  received: true, patch: { reset: { turns, hasMore: false, agentId: 'main', interactions: [] } },
});

test('visualizations stay in their original assistant paragraphs on initial load and pagination', () => {
  const history = new History(row);
  history.update(reset(turn(0, normal), turn(1, answer)));
  const page = (beforeSeq?: number) => history.page({ beforeSeq, maxMessages: 1 }).records;
  const last = page();
  const first = page(last[0].event.seq);
  const body = (records: any[]) => records.find(r => r.event.type === 'assistant/message').event.data;
  assert.equal(body(first).message.content[0].text, '~~~agent-connect-visualize\n/work/tmp/diagram.html\n~~~');
  assert.equal(body(last).message.content[0].text, '说明\n\n~~~agent-connect-visualize wide\n/work/tmp/sketch.html\n~~~\n\n试试这些操作');
  assert.deepEqual(body(last).stream[0].texts, [body(last).message.content[0].text]);
  assert.equal(history.turns()[1].items.at(-1).text, answer);
  assert.deepEqual(page(), last);
});

test('partial Codex markers do not leak into stream chunks or replace the earlier answer', () => {
  const history = new History(row);
  history.update(reset(turn(0, normal), turn(1, '说明\n\n', 'running')));
  for (const delta of [wide[0], wide.slice(1, 11), wide.slice(11, -1), wide.slice(-1), '\n\n试试这些操作']) {
    const frames = history.update({ patch: { turns: [{ id: 't1', append: [['answer', 'text', delta]] }] } });
    assert.doesNotMatch(JSON.stringify(frames), /[\uE200-\uE202]|abandoned/);
  }
  assert.equal((history.active as { text: string } | null)?.text, visualizeMarkdown(answer, row.cwd));
  history.update(reset(turn(0, normal), turn(1, answer)));
  assert.equal(history.records.filter((r: any) => r.type === 'assistant/message').length, 2);
  assert.equal(history.active, null);
});

test('examples are inert, paths stay in scope, and filenames cannot introduce markdown', () => {
  for (const input of ['~~~text\n' + wide + '\n~~~', '```md\n' + normal + '\n```', '`' + normal + '`', 'ordinary text'])
    assert.equal(visualizeMarkdown(input, row.cwd), input);
  for (const path of ['/work2/html.htm', '../outside.html', 'https://example.org/view.html', 'a\n~~~.html', '/work/a.js', 'file:///work/f.html'])
    assert.match(visualizeMarkdown(mark(path), row.cwd), /^无法预览/);
  assert.match(visualizeMarkdown(mark('目录/示意 图.htm'), row.cwd), /\/work\/目录\/示意 图.htm/);
  assert.match(visualizeMarkdown('\uE200visualize\uE202bad\uE201', row.cwd), /无效/);
  assert.equal(previewAddress(sid, '/work/图 #1.html'), 'dsh-resource://file/session/agent-connect-fork//work/%E5%9B%BE%20%231.html');
});

test('remote previews read only through the owning workspace, including offline retry and cancellation', async () => {
  const path = '/work/tmp/图.html';
  const device = { id: row.deviceId, provider: row.provider, access: 'ready', status: 'offline', remoteId: 'other' };
  const calls: string[] = [];
  const source = {
    rows: new Map([[sid, { row }]]), index: { devices: [device] },
    async call(operation: string, p: any) {
      assert.equal(operation, 'studio');
      assert.deepEqual(p, { action: 'artifact', key: 'branch', path });
      calls.push(p.path);
      return { path, dataBase64: Buffer.from('<h1>交互</h1>').toString('base64') };
    },
  };
  const files = { readBytes: async (id: string, ...args: any[]) => ({
    ok: true, value: await workspaceCall(source, {}, 'readBytes', id, ...args),
  }) };
  const controller = new AbortController();
  const read = (file = path) => readVisual(files, sid, file, controller.signal);
  await assert.rejects(read(), /离线/);
  device.status = 'online';
  await assert.rejects(read('/work/../private.html'), /项目/);
  await assert.rejects(read('/work/a.png'), /无效/);
  assert.equal(calls.length, 0);
  assert.equal(await read(), '<h1>交互</h1>');
  controller.abort();
  await assert.rejects(read(), { name: 'AbortError' });
  assert.deepEqual(calls, [path]);
  const html = visualDocument('<script>init()</script>', 'body{}');
  assert.ok(html.indexOf("default-src 'none'") < html.indexOf('init()'));
  assert.match(html, /frame-src 'none'/);
});

function previews() {
  const saved = new Map<string, any>();
  const store = {
    async read(key: string) { return structuredClone(saved.get(key)); },
    async write(key: string, value: any) {
      if (value) saved.set(key, structuredClone(value));
      else saved.delete(key);
    },
    close() {},
  };
  const source = { html: '<h1>original</h1>', count: 0, error: '' };
  const files = { async readBytes() {
    source.count++;
    if (source.error) throw Error(source.error);
    return { ok: true, value: { offset: 0, eof: true, data: new TextEncoder().encode(source.html) } };
  } };
  const open = () => new PreviewCache(files, store);
  const read = (cache: PreviewCache, force = false, session = sid, signal = new AbortController().signal) =>
    cache.read(session, '/work/first-question.html', force, signal);
  return { open, read, source };
}

test('HTML and opt-in widget state survive remount and restart, isolated by session and file contents', async () => {
  const { open, read, source } = previews();
  const cache = open();
  const a = new AbortController();
  const one = read(cache, false, sid, a.signal), two = read(cache);
  a.abort();
  const [{ doc }, other] = await Promise.all([one, two]);
  assert.equal(doc, other.doc);
  const state = JSON.stringify({ privateContent: { entry: 'hub' } });
  cache.save(doc, state);
  assert.equal((await read(cache)).doc.state, state);
  cache.close();
  const restored = open();
  assert.equal((await read(restored)).doc.state, state);
  assert.equal(source.count, 1);
  assert.equal((await read(restored, false, sid + '-other')).doc.state, null);
  assert.equal((await read(restored, true)).doc.state, state);
  source.html = '<h1>new version</h1>';
  const changed = await read(restored, true);
  assert.equal(changed.doc.html, source.html);
  assert.equal(changed.doc.state, null);
  assert.equal(source.count, 4);
  restored.close();
});

test('offline previews keep their last copy, an access denial never falls back to cached HTML', async () => {
  const { open, read, source } = previews();
  const cache = open();
  await read(cache);
  source.error = '设备离线';
  assert.equal((await read(cache, true)).offline, true);
  source.error = 'permission denied';
  await assert.rejects(read(cache, true), /permission denied/);
  await assert.rejects(read(cache), /permission denied/);
  cache.close();
});

test('widget state comes only from its frame and cannot inject script markup into another preview', async () => {
  const { open, read } = previews();
  const cache = open();
  const { doc } = await read(cache);
  const frame = { contentWindow: {} };
  const send = (source: object, state: string) =>
    handleVisualMessage(null, frame, { source, data: { type: 'ac-visual-state', state } }, (s: string) => cache.save(doc, s));
  send({}, '{}');
  send(frame.contentWindow, 'invalid');
  send(frame.contentWindow, JSON.stringify('x'.repeat(33000)));
  assert.equal(doc.state, null);
  const state = JSON.stringify({ privateContent: '</script><script>attack()</script>' });
  send(frame.contentWindow, state);
  assert.equal(doc.state, state);
  const html = visualDocument(doc.html, '', doc.state);
  assert.equal(html.match(/<script>/g)?.length, 1);
  assert.match(html, /setWidgetState/);
  cache.close();
});

function visualFixture() {
  const focus: string[] = [];
  const style = {
    height: '',
    removeProperty() { this.height = ''; },
  };
  const dialog = {
    open: true,
    modal: false,
    parentElement: { style },
    offsetHeight: 632,
    getBoundingClientRect: () => ({ left: 10, top: 68, right: 900, bottom: 600 }),
    matches(selector: string) { return selector === ':modal' && this.modal; },
    close() { this.open = this.modal = false; },
    show() { this.open = true; },
    showModal() { this.open = this.modal = true; },
    querySelector(selector: string) { return { focus: () => focus.push(selector) }; },
  };
  return { dialog, style, focus };
}

test('an expanded preview reserves its inline space and only its own frame can dismiss it', () => {
  const { dialog, style, focus } = visualFixture();
  const frame = { contentWindow: {} };
  const escape = { type: 'ac-visual-dismiss' };
  openVisual(dialog);
  openVisual(dialog);
  assert.equal(style.height, '632px');
  assert.equal(dialog.modal, true);
  assert.match(focus[0], /close/);
  handleVisualMessage(dialog, frame, { source: {}, data: escape });
  handleVisualMessage(dialog, frame, { source: frame.contentWindow, data: { type: 'close' } });
  assert.equal(dialog.modal, true);
  handleVisualMessage(dialog, frame, { source: frame.contentWindow, data: escape });
  closeVisual(dialog);
  assert.equal(dialog.open, true);
  assert.equal(dialog.modal, false);
  assert.equal(style.height, '');
  assert.equal(focus.length, 2);
  assert.match(focus[1], /expand/);
  openVisual(dialog);
  closeVisual(dialog);
  assert.equal(dialog.modal, false);
  assert.equal(focus.length, 4);
});

test('only clicks beyond a modal preview count as backdrop clicks', () => {
  const { dialog } = visualFixture();
  const hit = (clientX: number, clientY: number, target: object = dialog) =>
    onBackdrop({ currentTarget: dialog, target, clientX, clientY });
  assert.equal(hit(2, 150), false);
  openVisual(dialog);
  assert.equal(hit(2, 150), true);
  assert.equal(hit(450, 50), true);
  assert.equal(hit(910, 210), true);
  assert.equal(hit(480, 602), true);
  assert.equal(hit(50, 86), false);
  assert.equal(hit(2, 150, {}), false);
});
