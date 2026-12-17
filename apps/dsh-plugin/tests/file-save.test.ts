import assert from 'node:assert/strict';
import { test } from 'node:test';
import { saveFile, fileMenuItems } from '../src/file-save.mjs';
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
  await assert.rejects(saveFile(actions(true), files, {sid:'native', absolutePath}), /无效/);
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

const preview = '/Users/example/Downloads/Changelog-v2/preview.html';
const htmlBytes = Buffer.from('\ufeff<!DOCTYPE html>\r\n<p>原件</p>');
const htmlFiles = {readBytes: () => ({ok:true, value:fileResult('readBytes', preview, htmlBytes)})};
test('HTML Save As passes the real name and HTML type to the desktop adapter and original Blob', async () => {
  for (const path of [preview, '/test/报告.HTM']) {
    const bridge = {canSaveAs:true, async save(source:any, mode:string) {
      assert.equal(mode,'saveAs');
      assert.equal(source.name,path.split('/').at(-1));
      assert.equal(source.mediaType,'text/html');
      const blob = await source.read(signal);
      assert.equal(blob.type,'text/html');
      assert.deepEqual(Buffer.from(await blob.arrayBuffer()), htmlBytes);
      return {status:'saved'};
    }};
    await saveFile(bridge, htmlFiles, {sid,absolutePath:path}, async () => {
      throw new DOMException('unavailable','SecurityError');
    });
  }
});

test('the HTML picker preserves the original bytes and never opens a writer on cancellation or read failure', async () => {
  const bridge = {canSaveAs:true, save:()=>assert.fail('no duplicate download')};
  const file = {sid, absolutePath:preview};
  const calls: string[] = [];
  const picker = async (config:any) => {
    assert.equal(config.suggestedName,'preview.html');
    assert.deepEqual(config.types[0].accept,{'text/html':['.html']});
    return {async createWritable() {
      calls.push('open');
      return {async write(b:Blob) {
        calls.push('write');
        assert.deepEqual(Buffer.from(await b.arrayBuffer()),htmlBytes);
      }, async close(){calls.push('close')}};
    }};
  };
  const cancel = async () => {throw new DOMException('cancel','AbortError')};
  assert.deepEqual(await saveFile(bridge,null,file,cancel),{status:'cancelled'});
  await assert.rejects(saveFile(bridge,{readBytes:()=>({ok:false})},file,picker),/读取/);
  assert.deepEqual(calls,[]);
  await saveFile(bridge,htmlFiles,file,picker);
  assert.deepEqual(calls,['open','write','close']);
});

test('imported file links have one save action even after metadata timeout, without local app actions on remote paths', () => {
  const save = {id:'agent-connect.file/saveAs'};
  const native = {id:'file-actions.file/saveAs',label:'Save As…',disabled:true};
  const local = {id:'open-in-app.file/open'};
  assert.deepEqual(fileMenuItems([save],true),[save]);
  assert.deepEqual(fileMenuItems([local,native,save],true),[{...native,id:save.id,disabled:false}]);
  assert.deepEqual(fileMenuItems([local,native],false),[local,native]);
});
