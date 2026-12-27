import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { needsPublish, releaseTarget, warmMirror } from '../scripts/release-dsh.mjs';
import { verifyDshRange } from '../../../scripts/dsh-compat.mjs';

const plugin = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
const target = releaseTarget({ ...plugin, version: '0.4.10' });

test('DSH accepts supported release candidates without disabling compatibility checks', () => {
  verifyDshRange(plugin.engines.dsh);
  const board = JSON.parse(readFileSync(new URL('../../dsh-connect-agent/manifest.json', import.meta.url), 'utf8'));
  verifyDshRange(board.engines.dsh, board.name);
  assert.throws(() => verifyDshRange('^0.2.2-rc.5 || ^0.3.0-rc.1'), /Missing DSH 0.4.0-rc.1/);
  assert.throws(() => verifyDshRange('^0.3.0-rc.3', board.name), /Missing DSH 0.4.0-rc.1/);
  assert.throws(() => verifyDshRange('^0.2.2-rc.5'), /Missing DSH 0.3.0-rc.1/);
  assert.throws(() => verifyDshRange('*'), /Untested DSH/);
});

test('DSH stable release only accepts the public plugin package', () => {
  assert.equal(target.file, 'dsh-agent-connect-0.4.10.tgz');
  assert.equal(target.tag, 'v0.4.10');
  for (const patch of [
    { name: '@agento/mobile' }, { private: true }, { version: '0.4.10-beta.1' },
    { version: '01.0.0' }, { scripts: { preinstall: 'make' } }, { publishConfig: { access: 'restricted' } },
  ]) assert.throws(() => releaseTarget({ ...plugin, ...patch }));
});

test('DSH publish retries require identical bytes and never downgrade latest', () => {
  const registry = {
    name: target.name, versions: {}, 'dist-tags': { latest: '0.4.9' },
  };
  const digest = 'sha512-archive';
  assert.equal(needsPublish(null, target, digest), true);
  assert.equal(needsPublish(registry, target, digest), true);
  registry['dist-tags'].latest = '0.5.0';
  assert.throws(() => needsPublish(registry, target, digest), /backwards/);
  const published = { ...registry, versions: { [target.version]: { dist: { integrity: digest } } } };
  assert.equal(needsPublish(published, target, digest), false);
  assert.throws(() => needsPublish(published, target, 'sha512-other'), /differ/);
});

const archive = 'sample plugin';
const dist = { integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64') };
const published = {
  name: target.name, 'dist-tags': {latest: target.version}, versions: {[target.version]: {dist}},
};
const mirror = 'https://registry.npmmirror.com/' + target.name;

test('mirror sync is anonymous, runs once and waits for both metadata endpoints before warming the archive', async () => {
  let syncs = 0, polls = 0;
  const request: typeof fetch = async (url, options) => {
    if (options?.method === 'PUT') {
      assert.equal(url, mirror + '/sync?nodeps=true');
      assert.deepEqual(options.headers, {'Content-Type':'application/json'});
      syncs++;
      return Response.json({ok:true,logId:'fixture'});
    }
    if (url === mirror) return Response.json(polls < 2 ? {'dist-tags':{latest:'0.4.9'}} : published);
    if (url === mirror + '/latest') return Response.json({version:polls < 3 ? '0.4.9' : target.version, dist});
    assert.equal(url, mirror + '/-/' + target.file);
    assert.equal(polls,3);
    return new Response(archive);
  };
  await warmMirror(target, published, request, async () => { polls++; });
  assert.equal(syncs,1);
  await warmMirror(target, published, request);
  assert.equal(syncs,1);
});

test('mirror warmup refuses an old release, failed sync or mismatched tarball', async () => {
  const request: typeof fetch = async url => {
    if (url === mirror) return Response.json(published);
    if (url === mirror + '/latest') return Response.json({version:target.version, dist});
    return new Response('wrong bytes');
  };
  await assert.rejects(warmMirror(target, published, request), /archive differs/);
  await assert.rejects(warmMirror(target, {...published,'dist-tags':{latest:'0.4.11'}}, request), /not npm latest/);
  await assert.rejects(warmMirror(target, published, async url =>
    url === mirror ? new Response(null,{status:404}) : Response.json({ok:false})), /did not accept/);
});
