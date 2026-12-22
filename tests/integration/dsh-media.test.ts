import { AssistantImages, imageParts } from '../../apps/dsh-plugin/src/assistant-images.mjs';
import { imageNode } from '../../apps/dsh-plugin/src/image-node.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { Uploads, localMentions } from '../../apps/dsh-plugin/src/uploads.mjs';
import { MediaHistory, mediaItems, mediaBlocks } from '../../apps/dsh-plugin/src/media-history.mjs';
import { History } from '../../apps/dsh-plugin/src/history.mjs';
import { accountLabel, resetLabel, needsQuotaRead } from '../../apps/dsh-plugin/src/balance.mjs';
import { checkBinary, mediaSuffix, splitMedia, stageCodexFiles } from '@agento/core/media';
import { codexItem } from '@agento/core/codex';
import { KimiClient, type Runtime } from '@agento/core/kimi';
import { userMessage } from '../../apps/mobile/src/mobile/presentation';

const bytes = Buffer.from([255, 0, 4, 252, 0, 7]);
const file = {
  id: 'a',
  name: '测试.mobileprovision',
  data: bytes.toString('base64'),
  size: bytes.length,
  mime: 'application/octet-stream',
};
const device = { provider: 'codex', name: 'Remote', remoteId: 'example' };
function fixture() {
  const receipts: any = {};
  const saved = new Map();
  const unit = {
    loadAll: async () => ({ tables: { receipts } }),
    putRecord: async (_: string, k: string, v: any) => {
      receipts[k] = structuredClone(v);
    },
    async close() {},
  };
  const save = ({ data, ...meta }: any) => {
    const attachmentId = randomUUID();
    saved.set(attachmentId, data);
    return { attachmentId, ...meta, bytes: data.length };
  };
  const attachments = {
    async saveFile(input: any) {
      return save(input);
    },
    async saveImages(input: any[]) {
      return input.map(save);
    },
    async *readFileStream(ref: any) {
      yield saved.get(ref.attachmentId);
    },
    async readImage(ref: any) {
      return { data: saved.get(ref.attachmentId) };
    },
  };
  return {
    ctx: { attachments, storage: { backend: { get: () => ({ kv: { open: async () => unit } }) } } },
    saved,
    receipts,
  };
}

test('explicit desktop mentions are read at submission only, with confirmation, limits and no final symlink', async (t) => {
  const dir = await mkdtemp(tmpdir() + '/ac-upload-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = dir + '/sample space.mobileprovision';
  await writeFile(path, bytes);
  const text = '@"' + path + '" 请打包';
  assert.equal(localMentions(text, dir)[0].inCwd, true);
  assert.equal(localMentions(text, '/work')[0].inCwd, false);
  assert.equal(localMentions('普通路径 /tmp/plain @src/main.ts https://example.org', '/work').length, 0);
  assert.equal(
    localMentions('@/Volumes/EXT/User/test.mobileprovision app', '/work')[0].path,
    '/Volumes/EXT/User/test.mobileprovision',
  );
  const { ctx, saved } = fixture(),
    uploads = new Uploads(ctx.attachments);
  const resolved: any = { attachments: [], blocks: [] };
  assert.equal(await uploads.includeLocal(text, device, '/work', resolved, async () => false), text);
  assert.equal(
    await uploads.includeLocal(text, { ...device, remoteId: 'localhost' }, '/work', resolved, async () =>
      assert.fail(),
    ),
    text,
  );
  assert.equal(saved.size, 0);
  assert.equal(await uploads.includeLocal(text, device, '/work', resolved, async () => true), '请打包');
  assert.equal(resolved.attachments[0].data, file.data);
  assert.equal(resolved.blocks[0].type, 'file');
  await symlink(path, dir + '/link');
  await assert.rejects(
    uploads.includeLocal('@' + dir + '/link', device, '/work', resolved, async () => true),
    /发送端无法读取/,
  );
});

test('Codex stages exact bytes in a private directory, rejects bad inputs, cleans up short writes', async () => {
  const calls: string[] = [];
  const dir = '/codex/sessions/agent-connect/thread/test';
  let short = false;
  const stream: any = {
    codexHome: '/codex',
    rpc: async (method: string, p: any) => {
      if (method === 'fs/createUniqueDirectory') return {path:p.path};
      calls.push(method);
      if (method === 'command/exec') {
        assert.deepEqual(p.command, ['/bin/chmod', '700', dir]);
        return { exitCode: 0, stdout: dir + '\n' };
      }
      if (method === 'fs/writeFile') assert.deepEqual(Buffer.from(p.dataBase64, 'base64'), bytes);
      if (method === 'fs/getMetadata') return { isFile: true, sizeBytes: short ? 0 : bytes.length };
      if (method === 'fs/remove') assert.equal(p.path, dir);
    },
  };
  for (const invalid of [{ name: '../bad' }, { size: 2 }, { data: '???' }])
    assert.throws(() => checkBinary({ ...file, ...invalid }));
  const options = { attachments: [file] };
  const paths = await stageCodexFiles(stream, options, () => 'test', 'thread');
  assert.deepEqual(paths, [dir + '/' + file.name]);
  const prompt = '请检查' + mediaSuffix(options, paths);
  assert.deepEqual(userMessage(prompt), { names: [file.name], text: '请检查' });
  assert.equal(prompt.includes(file.data), false);
  short = true;
  await assert.rejects(
    stageCodexFiles(stream, options, () => 'test', 'thread'),
    /不完整/,
  );
  assert.equal(calls.at(-1), 'fs/remove');
});

test('DSH restores scoped file and image receipts across restart and does not trust provider references', async () => {
  const { ctx, receipts } = fixture(),
    uploads = new Uploads(ctx.attachments);
  const receipt = await uploads.stage(
    's',
    { ...device, files: true, online: true },
    new Request('http://dsh/upload?name=' + encodeURIComponent(file.name), { method: 'POST', body: bytes }),
  );
  const { attachments, blocks } = await uploads.parts(
    's',
    [
      { type: 'file', receiptId: receipt.receiptId },
      { type: 'image', name: 'image.png', data: 'YQ==', mediaType: 'image/png' },
    ],
    'request',
  );
  assert.equal(attachments[0].data, file.data);
  const before = new MediaHistory(ctx, new Map());
  const mediaId = await before.remember('s', blocks);
  before.close();
  assert.equal(JSON.stringify(receipts).includes(file.data), false);
  const shown = new Map(),
    after = new MediaHistory(ctx, shown);
  const original = {
    type: 'user_message',
    item_id: 'u',
    text: 'Hello' + mediaSuffix({ mediaId, attachments }),
    mediaBlocks: blocks,
  };
  const item: any = { ...original };
  const turn = { turn_id: 't', ordinal: 1, items: [item] };
  await after.restore('s', mediaItems([turn]));
  assert.equal(shown.get('s').size, 1);
  const h = new History({ id: 's', provider: 'codex' });
  h.update({ received: true, patch: { reset: { turns: [turn], interactions: [] } } });
  const message = h.records.find((r: any) => r.type === 'user/message').data;
  assert.deepEqual(
    message.content.map((b: any) => b.type),
    ['text', 'file', 'image'],
  );
  assert.equal(message.content[0].text, 'Hello');
  const fake: any = { ...original };
  await after.restore('another', [fake]);
  assert.deepEqual(fake[mediaBlocks], []);
  assert.equal(shown.has('another'), false);
  after.close();
});

test('legacy embedded Codex images and text survive without opening remote paths or URLs', async () => {
  const { ctx, saved } = fixture();
  const item = codexItem({
    type: 'userMessage',
    id: 'old',
    content: [
      { type: 'text', text: 'hello\n\n<attachment name="文.txt">\nworld\n</attachment>' },
      { type: 'image', url: 'data:image/png;base64,YQ==' },
      { type: 'image', url: 'https://example.invalid/x.png' },
    ],
  });
  const media = new MediaHistory(ctx, new Map());
  await media.restore('old', mediaItems([{ id: 'turn', items: [item] }]));
  assert.equal(splitMedia(item.text).text, 'hello');
  assert.deepEqual(
    [...saved.values()].map((b) => b.toString()),
    ['world', 'a'],
  );
});

test('Kimi forks restore native preview blocks from scoped media even with a parent receipt and no MIME on the replay', async () => {
  const { ctx, saved } = fixture();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const shown = new Map();
  const calls: string[][] = [];
  const media = new MediaHistory(ctx, shown, async (...args: string[]) => {
    calls.push(args);
    return { dataBase64: png.toString('base64'), mime: 'image/png' };
  });
  const key = await media.remember('source', [{ type: 'image', attachment: { attachmentId: 'original' } }]);
  for (const [id, suffix] of [['remote', ''], ['fork', mediaSuffix({ mediaId: key, attachments: [file] })]]) {
    const item: any = { type: 'user_message', text: 'photo' + suffix, item_id: 'u',
      attachments: [{ kind: 'image', file_id: 'f_photo', name: 'test.png', ordinal: 1 }] };
    const turn = { turn_id: 't', ordinal: 1, items: [item] };
    await media.restore(id, mediaItems([turn]));
    const history = new History({ id, provider: 'kimi' });
    history.update({ received: true, patch: { reset: { turns: [turn], interactions: [] } } });
    const [text, image] = history.records.find((r: any) => r.type === 'user/message').data.content;
    assert.equal(text.text, 'photo');
    assert.equal(image.type, 'image');
    assert.equal(image.attachment.mediaType, 'image/png');
    assert.deepEqual(saved.get(image.attachment.attachmentId), png);
    assert.equal(shown.get(id).has('original'), false);
    assert.equal(shown.get(id).has(image.attachment.attachmentId), true);
  }
  assert.deepEqual(calls, [['remote', 't', 'u', 'f_photo'], ['fork', 't', 'u', 'f_photo']]);
  media.close();
  let attempts = 0;
  const offline = new MediaHistory(ctx, new Map(), async () => { attempts++; throw Error('offline'); });
  const item: any = { type: 'user_message', text: 'photo', item_id: 'u',
    attachments: [{ kind: 'image', file_id: 'f_photo', name: 'test.png' }] };
  await offline.restore('fork', mediaItems([{ turn_id: 't', items: [item] }]));
  assert.equal(attempts, 0);
  assert.equal(item[mediaBlocks][0].type, 'image');
  await offline.restore('unrelated', [item]);
  assert.equal(attempts, 1);
  assert.deepEqual(item[mediaBlocks], []);
  offline.close();
});

test('binary Kimi image downloads require recognizable bytes when both MIME hints are missing', async () => {
  const { ctx } = fixture();
  const media = new MediaHistory(ctx, new Map(), async (_id: string, _turn: string, _item: string, id: string) => ({
    dataBase64: id === 'f_valid' ? 'R0lGODlhAQABAIAAAAUEBA==' : 'bm90IGFuIGltYWdl',
    mime: 'application/octet-stream',
  }));
  const item: any = { type: 'user_message', text: '', item_id: 'm', attachments:
    ['f_valid', 'f_other'].map(file_id => ({ kind: 'image', file_id, name: 'example.gif' })) };
  await media.restore('s', mediaItems([{ turn_id: 't', items: [item] }]));
  assert.deepEqual(item[mediaBlocks].map((b: any) => b.type), ['image', 'file']);
  assert.equal(item[mediaBlocks][0].attachment.mediaType, 'image/gif');
  media.close();
});

test('Kimi uploads a binary file before sending a typed prompt and rejects an incomplete upload', async () => {
  const seen: string[] = [];
  let short = false;
  const client = new KimiClient({
    load: async () => ({ accessToken: 'test', expiresAt: Date.now() + 3600000, deviceId: 'd' }),
    uuid: randomUUID,
    request: async (url: string, p: any) => {
      seen.push(url);
      if (url.endsWith('/files')) {
        assert.equal(p.file.data, file.data);
        assert.equal(p.body, undefined);
        return {
          status: 200,
          text: JSON.stringify({
            code: 0,
            data: { id: 'f_a', size: short ? 0 : file.size, media_type: file.mime },
          }),
        };
      }
      const content = JSON.parse(p.body).content;
      assert.equal(content[1].file_id, 'f_a');
      assert.equal(content[1].type, 'file');
      return { status: 204, text: '' };
    },
  } as unknown as Runtime);
  await client.restore();
  await client.send('mac', 's', 'file', 'id', { attachments: [file] });
  assert.equal(seen.length, 2);
  short = true;
  await assert.rejects(client.send('mac', 's', 'file', 'id', { attachments: [file] }), /不完整/);
  assert.equal(seen.length, 3);
  await assert.rejects(client.readAttachment('mac', '../bad'));
});

test('account menu abbreviates long email addresses, day labels and the five minute cache', () => {
  const now = new Date(2026, 11, 31, 23, 30);
  assert.equal(accountLabel('example123456@privaterelay.appleid.com'), 'exa…56');
  assert.equal(resetLabel(new Date(2027, 0, 1, 2, 3), now), '明天 02:03');
  assert.equal(needsQuotaRead([{ updatedAt: now.toISOString() }], now.getTime() + 290000), false);
  assert.equal(needsQuotaRead([{ updatedAt: now.toISOString() }], now.getTime() + 310000), true);
});

test('assistant images use the origin workspace, persist DSH receipts and survive an offline reload', async () => {
  const { ctx, saved } = fixture();
  const shown = new Map();
  const row = { provider: 'codex', id: 'original', cwd: '/repo', deviceId: 'mac' };
  const rows = new Map([['sid', { row }]]);
  const requests: any[] = [];
  const source = {
    ctx, rows, media: new MediaHistory(ctx, shown),
    call: async (method: string, params: any) => {
      requests.push([method, params]);
      return { path: params.path, dataBase64: bytes.toString('base64') };
    },
  };
  const images = new AssistantImages(source);
  const text = '截图\n![DSH 升级成功](/api/file?path=%2Frepo%2Fnew%20(1).png)\n完成';
  const message = { id: 'm', content: [{ type: 'text', text }] };
  const frame = { type: 'event', event: { type: 'assistant/message', data: { message } } };
  const [view, page] = await Promise.all([images.project('sid', frame), images.project('sid', { cursor: 10, records: [frame] })]);
  const content = view.event.data.message.content;
  assert.deepEqual(requests, [['studio', { action: 'artifact', key: 'original', path: '/repo/new (1).png' }]]);
  assert.deepEqual(content.map((b: any) => b.type), ['text', 'image', 'text']);
  assert.equal(content[0].text, '截图\n');
  assert.equal(message.content[0].text, text);
  const id = content[1].attachment.attachmentId;
  assert.deepEqual(saved.get(id), bytes);
  assert.equal(page.cursor, 10);
  assert.deepEqual(page.records[0], view);
  shown.clear();
  const offline = new AssistantImages({ ...source, media: new MediaHistory(ctx, shown), call: () => { throw Error('offline'); } });
  assert.deepEqual(await offline.project('sid', frame), view);
  assert.equal(shown.get('sid').get(id).name, 'new (1).png');
  assert.equal(offline.project('foreign', frame), frame);
  assert.equal(shown.has('foreign'), false);
});

test('image resolution accepts DSH and provider paths, ignores code and never opens unrelated files', async () => {
  const target = (ref: string) => {
    const part = imageParts('![x](' + ref + ')', '/repo')?.[0];
    return part && 'target' in part ? part.target?.path : undefined;
  };
  for (const ref of ['file:///repo/a.jpg', 'a.jpg', 'sandbox:/repo/a.jpg', 'dsh-app://app/api/file?path=/repo/a.jpg'])
    assert.equal(target(ref), '/repo/a.jpg');
  for (const ref of ['../a.jpg', '/elsewhere/a.png', '/api/file?path=%2Fetc%2Fa.jpg', 'https://example.org/a.jpg', 'secret.json'])
    assert.equal(target(ref), undefined);
  for (const value of ['`![x](a.png)`', '```md\n![x](a.png)\n```', '![x](https://example.org/a.png)', '[x](a.png)'])
    assert.equal(imageParts(value, '/repo'), undefined);
  const row = { provider: 'kimi', id: 'kimi', cwd: '/repo' };
  const images = new AssistantImages({
    rows: new Map([['s', { row }]]), media: new MediaHistory({}, new Map()),
    call: async () => ({ path: '/elsewhere', dataBase64: 'YQ==' }),
  });
  const text = '![missing](a.png) ![outside](../a.jpg)';
  const event = { type: 'assistant/message', data: { message: { content: [{ type: 'text', text }] } } };
  const result = await images.project('s', { event });
  assert.deepEqual(result.event.data.message.content.map((b: any) => b.text), ['[missing](a.png)', ' ', 'outside']);
});

function imageEvents(row: any, items: any[]) {
  const history = new History(row);
  history.update({ received: true, patch: { reset: { turns: [{ turn_id: 'turn', ordinal: 0, status: 'ended', items }], interactions: [] } } });
  return history.records.map((event: any) => ({type:'event', event}));
}

test('Codex imageView projects a native read_image card for live results, history and offline reopens', async () => {
  const {ctx,saved} = fixture();
  const row = {provider:'codex', id:'key', deviceId:'remote', remoteId:'s', cwd:'/repo'};
  const rows = new Map([['sid',{row}]]);
  const records = imageEvents(row,[codexItem({type:'imageView', id:'i1', path:'图 片.png'})]);
  const call = records.find(({event}:any)=>event.type==='tool/call')!.event.data;
  const result = records.find(({event}:any)=>event.type==='tool/result');
  assert.ok(result);
  assert.equal(call.name,'read_image');
  assert.deepEqual(JSON.parse(call.arguments),{file_path:'图 片.png'});
  const reads: any[] = [];
  const source = {rows,ctx,media:new MediaHistory(ctx,new Map()),call:async (method:string,p:any)=>{
    reads.push([method,p]); return {path:p.path,dataBase64:bytes.toString('base64')};
  }};
  const images = new AssistantImages(source);
  const [live, replay] = await Promise.all([images.project('sid',result), images.project('sid',{records})]);
  assert.deepEqual(reads,[['studio',{action:'artifact',key:'key',path:'/repo/图 片.png'}]]);
  assert.equal(live.event.data.meta.path,'图 片.png');
  assert.equal(live.event.data.message.source.callId,call.callId);
  const [envelope,ref] = live.event.data.message.content;
  assert.match(envelope.text,/^<path>图 片.png<\/path>\n<type>image<\/type>\n<content>\n.+\n<\/content>$/);
  assert.equal(ref.type,'image');
  assert.deepEqual(saved.get(ref.attachment.attachmentId),bytes);
  assert.equal(ref.attachment.mediaType,'image/png');
  const match = imageNode.match['tool/result'];
  assert.deepEqual(match(live.event),{id:call.callId,role:'start'});
  assert.equal(match(result.event),null);
  assert.equal(match({...live.event,surfaceOp:'replace'}),null);
  assert.equal(match({...live.event,data:{...live.event.data,meta:{}}}),null);
  const start = {event:{...live.event,seq:9},location:{kind:'step'}};
  const node = imageNode.buildViewNode({start, state:imageNode.start({}, start),key:'k',id:call.callId});
  assert.ok(node);
  assert.equal(node.groupTree,'turn');
  assert.equal(node.anchorSeq,9);
  assert.deepEqual(node.data.images,[{attachment:ref.attachment}]);
  assert.deepEqual(replay.records.find(({event}:any)=>event.type==='tool/result'),live);
  const shown = new Map();
  const offline = new AssistantImages({...source,media:new MediaHistory(ctx,shown),call:()=>{throw Error('offline')}});
  assert.deepEqual(await offline.project('sid',result),live);
  assert.equal(shown.get('sid').size,1);
});

test('embedded tool results never fetch local paths, external URLs or trust provider attachment IDs', async () => {
  const {ctx,saved} = fixture();
  const row = {provider:'codex-local', id:'key', deviceId:'device', remoteId:'s', cwd:'/repo'};
  const base64 = bytes.toString('base64');
  const records = imageEvents(row,[
    codexItem({id:'i1',type:'functionCallOutput',name:'view_image',output:[{type:'input_image',image_url:'data:image/png;base64,'+base64}]}),
    codexItem({id:'i2',type:'mcpToolCall',tool:'screenshot',result:{content:[{type:'image',data:base64,mimeType:'image/png'}]}}),
    codexItem({id:'i3',type:'imageView',path:'../../other.png'}),
    codexItem({id:'i4',type:'imageView',path:'https://external.invalid/a.png'}),
    codexItem({id:'i5',type:'imageView',path:'/repo/failed.png',status:'failed'}),
    {type:'tool_call',name:'shell',input_text:'/repo/b.png',item_id:'i6',mediaBlocks:[{type:'image',attachment:{attachmentId:'foreign'}}]},
  ]);
  let reads = 0;
  const images = new AssistantImages({ctx,rows:new Map([['sid',{row}]]),media:new MediaHistory(ctx,new Map()),call:()=>{reads++;throw Error('unexpected read')}});
  const view = await images.project('sid',{records});
  assert.equal(reads,0);
  const results = view.records.filter(({event}:any)=>event.type==='tool/result').map(({event}:any)=>event.data.message);
  assert.deepEqual(results.map((m:any)=>m.content.some((c:any)=>c.type==='image')), [true,true,false,false,false,false]);
  const previews = view.records.filter(({event}:any) => event.type==='tool/result' && imageNode.match['tool/result'](event));
  assert.equal(previews.length,2);
  assert.equal(saved.size,2);
  assert.ok(!JSON.stringify(view).includes(base64));
  assert.ok(!JSON.stringify(view).includes('foreign'));
});

test('remote Codex file receipts follow the visible thread only, with lazy native screen captures', async () => {
  const { workspaceCall } = await import('../../apps/dsh-plugin/src/workspace-files.mjs');
  const { ctx, saved } = fixture();
  const row = { provider:'codex', id:'key', deviceId:'remote', remoteId:'s', cwd:'/repo' };
  const id = 'agent-connect-test', other = 'agent-connect-other';
  const rows = new Map([[id,{row}], [other,{row:{...row, id:'k2'}}]]);
  const base = '/Users/test/工作 目录/';
  const png = base + 'image.png', html = base + '交付.html', archive = base + '演示包.zip';
  const records = imageEvents(row, [
    codexItem({ type:'imageView', id:'view', path:png }),
    codexItem({ type:'imageView', id:'failed', status:'failed', path:base + 'bad.png' }),
    codexItem({ type:'commandExecution', id:'cmd', aggregatedOutput:base + 'raw.png' }),
    codexItem({ type:'userMessage', id:'u', content:[{type:'text', text:'[user](<' + base + 'user.zip>)'}] }),
    codexItem({ type:'agentMessage', id:'a', text:[
      '[查看](<' + html + '>)', '[下载](' + encodeURI(archive) + ')',
      '[脚本](<' + base + 'run.command>)', '[隐藏](<' + base + '.keys/a.md>)',
      '[上级](<' + base + '../other.txt>)', '[远程](https://example.com/a.zip)',
      '`[code](<' + base + 'inline.zip>)`', '```md', '[block](<' + base + 'block.md>)', '```',
    ].join('\n') }),
  ]);
  const reads: string[] = [];
  const source: any = {rows,ctx,media:new MediaHistory(ctx,new Map()),
    index:{devices:[{id:'remote', provider:'codex', status:'online', access:'ready'}]},
    async call(method:string,p:any) {
      assert.equal(method,'codexFile'); assert.equal(p.key,row.id);
      reads.push(p.path); return {path:p.path,dataBase64:bytes.toString('base64')};
    },
  };
  const images = source.images = new AssistantImages(source);
  const view = await images.project(id,{records});
  assert.deepEqual(reads,[]);
  const ref = view.records.find((r:any)=>r.event.type==='tool/result').event.data.message.content[1].attachment;
  assert.ok(ref.attachmentId);
  assert.equal(await images.attachment(other,ref.attachmentId),undefined);
  const [a,b] = await Promise.all([images.attachment(id,ref.attachmentId),images.attachment(id,ref.attachmentId)]);
  assert.deepEqual(a,b);
  assert.deepEqual(saved.get(a.attachmentId),bytes);
  assert.deepEqual(reads,[png]);
  const signal = new AbortController().signal;
  const read = (path:string,sid=id) => workspaceCall(source,{},'readBytes',sid,path,{},signal);
  const stat = (sid = id) => workspaceCall(source,{},'stat',sid,html,signal);
  assert.equal((await stat()).absolutePath, html);
  assert.throws(() => stat(other));
  assert.deepEqual(reads,[png], 'opening the context menu must not download the file');
  const original = await read(html);
  assert.deepEqual(Buffer.from(original.data),bytes);
  assert.deepEqual(await stat(), { absolutePath: html, bytes: bytes.length, version: original.version });
  assert.deepEqual(Buffer.from((await read(archive)).data),bytes);
  assert.throws(()=>read(archive,other));
  for (const name of ['user.zip','raw.png','bad.png','inline.zip','block.md','other.zip','.keys/a.md','../other.txt','run.command'])
    assert.throws(()=>read(base+name));
  assert.throws(()=>workspaceCall(source,{},'list',id,base,signal));
  assert.throws(()=>workspaceCall(source,{},'readBytes',id,'neighbor.png',{baseFile:html},signal));
  assert.deepEqual(reads,[png,html,archive]);
  const pending = read(archive);
  images.forget(id);
  await assert.rejects(pending,/来源已变化/);
  assert.throws(()=>read(html));
  assert.equal(await images.attachment(id,ref.attachmentId),undefined);
});
