import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveFile } from '../src/file-save.mjs';
import { readVisual } from '../src/visual-document.mjs';
import { fileResult } from '../src/workspace-files.mjs';
import { Uploads } from '../src/uploads.mjs';
import { bindDesktop } from '../src/desktop.mjs';

const sid = 'agent-connect-test';
const absolutePath = '/工作目录/报告 #1.zip';
const data = Buffer.from([0, 255, 123, 3]);
const signal = new AbortController().signal;
const actions = (canSaveAs: boolean) => ({
  canSaveAs,
  async save(source: any, mode: string) {
    const blob = await source.read(signal);
    return { name: source.name, mode, data: Buffer.from(await blob.arrayBuffer()) };
  },
});

test('Save As uses the session file reader and preserves arbitrary binary data', async () => {
  const files = { readBytes(id: string, path: string) {
    assert.equal(id, sid);
    assert.equal(path, absolutePath);
    return {ok: true, value: fileResult('readBytes', path, data)};
  }};
  assert.deepEqual(await saveFile(actions(true), files, {sid, absolutePath}),
    { name: '报告 #1.zip', mode: 'saveAs', data });
  assert.throws(() => saveFile(actions(true), files, {sid:'native', absolutePath}), /无效/);
});

test('offline HTML exports raw source including BOM and uses download on the web', async () => {
  const path = '/index.html', original = Buffer.from('\ufeff<b>测试</b>');
  const html = await readVisual({readBytes: () => ({ok:true, value:fileResult('readBytes', path, original)})}, sid, path, signal);
  assert.deepEqual(await saveFile(actions(false), null, {sid, absolutePath:path, html}),
    { name:'index.html', mode:'download', data:original });
});

test('incomplete content is rejected and cancelling Save As does not trigger another download', async () => {
  for (const patch of [{offset:1},{bytes:80},{eof:false}]) {
    const files = { readBytes: () => ({ok:true, value:{...fileResult('readBytes',absolutePath,data), ...patch}}) };
    await assert.rejects(saveFile(actions(true),files,{sid,absolutePath}), /不完整/);
  }
  assert.deepEqual(await saveFile({canSaveAs:true, save:()=>({status:'cancelled'})},null,{sid,absolutePath}), {status:'cancelled'});
});

test('only file references from the selected session and message are served without opening a provider session', async () => {
  const attachment = {attachmentId:'ref', name:'测试.bin', bytes:data.length};
  const history = {records:[{type:'user/message',data:{id:'msg', content:[
    {type:'file',attachment}, {type:'image',attachment:{...attachment,attachmentId:'img'}},
  ]}}]};
  let handle: any, reads = 0;
  bindDesktop({effect:(f:any)=>f(), connection:{fetch:{register(r:any){
    if(r.path.endsWith('/saveAttachment')) handle = r.fetch;
  }}}}, {
    start:async()=>{}, rows:new Map([[sid,{row:{}}],['other',{row:{}}]]),
    threads:new Map([[sid,{history}]]), uploads:new Uploads({async *readFileStream(ref:any){
      assert.equal(ref,attachment); reads++; yield data;
    }}),
  });
  const get = (sessionId:string, messageId:string, attachmentId:string) => handle(new Request(
    'https://test/?'+new URLSearchParams({sessionId,messageId,attachmentId}), {method:'POST'}));
  for (const response of [await get(sid,'msg','img'),await get('other','msg','ref'),await get(sid,'wrong','ref')])
    assert.equal(response.status,404);
  assert.equal(reads,0);
  const response = await get(sid,'msg','ref');
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), data);
  assert.equal(reads,1);
});

test('opaque attachment transport must not rename the original file to .bin', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(data, {headers:{'content-type':'application/octet-stream'}}));
  const attachment = {name:'chat.txt',messageId:'msg',attachmentId:'ref'};
  const saved = await saveFile({canSaveAs:false, async save(source:any){
    const blob = await source.read(signal);
    assert.equal(blob.type,'');
    return [source.name, Buffer.from(await blob.arrayBuffer())];
  }}, null, {sid,attachment});
  assert.deepEqual(saved,['chat.txt',data]);
});
