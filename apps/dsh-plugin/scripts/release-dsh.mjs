import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { verifyPlugin } from './verify-dsh.mjs';

const repo = 'slax-lab/agento';
const registry = 'https://registry.npmjs.org/';
const mirror = 'https://registry.npmmirror.com/';
const run = (cmd, ...args) => execFileSync(cmd, args, { stdio: 'inherit' });
const read = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8' }).trim();
const hash = (bytes, algorithm, encoding) => createHash(algorithm).update(bytes).digest(encoding);

export function releaseTarget(manifest) {
  const { name, version } = manifest;
  assert.equal(name, 'dsh-agent-connect');
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(manifest.private, undefined);
  assert.equal(manifest.scripts, undefined);
  assert.deepEqual(manifest.publishConfig, { access: 'public', registry });
  assert.equal(manifest.repository.url, 'git+https://github.com/' + repo + '.git');
  assert.equal(manifest.repository.directory, 'apps/dsh-plugin');
  return { name, version, tag: 'v' + version, file: name + '-' + version + '.tgz' };
}

// A retry can finish the other channel, but cannot replace an npm version
// or move "latest" backwards when an older release is retried.
export function needsPublish(packument, target, integrity) {
  if (!packument) return true;
  assert.equal(packument.name, target.name);
  const published = packument.versions[target.version];
  if (published) {
    assert.equal(published.dist.integrity, integrity, 'npm and GitHub tarballs differ');
    return false;
  }
  const latest = packument['dist-tags'].latest;
  if (latest) {
    const previous = latest.split('.').map(Number);
    const diff = target.version.split('.').map((v, i) => Number(v) - previous[i]).find(v => v !== 0);
    assert.ok(diff > 0, 'Refusing to move latest backwards');
  }
  return true;
}

async function npmPackage(name) {
  const result = await fetch(registry + name, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  if (result.status === 404) return null;
  assert.ok(result.ok, 'npm lookup failed: ' + result.status);
  return result.json();
}

// Only send anonymous requests to the public mirror. Do not forward npm
// credentials or accept download URLs from a sync task's response.
export async function warmMirror(target, published, request = fetch, sleep = () => delay(10000)) {
  const { name, version, file } = target;
  assert.equal(published?.name, name, 'Package not yet visible on npm');
  assert.equal(published['dist-tags']?.latest, version, 'This version is not npm latest');
  const integrity = published.versions[version]?.dist?.integrity;
  assert.match(integrity, /^sha512-/);
  const url = mirror + name;
  const fetchMirror = async (path, options) => {
    const response = await request(url + path, { signal: AbortSignal.timeout(15000), ...options });
    if (response.status === 404 && !options) return null;
    assert.ok(response.ok, 'npmmirror request failed: HTTP ' + response.status);
    return response;
  };
  // A successful sync can precede CDN visibility. DSH checks the package
  // listing, so verify it in addition to the latest endpoint and archive.
  const ready = async () => {
    const listing = await fetchMirror('').then(r => r?.json());
    if (listing?.['dist-tags']?.latest !== version) return false;
    assert.equal(listing.versions[version]?.dist?.integrity, integrity, 'npmmirror version list differs from npm');
    const latest = await fetchMirror('/latest').then(r => r?.json());
    if (latest?.version !== version) return false;
    assert.equal(latest.dist.integrity, integrity, 'npmmirror metadata differs from npm');
    const bytes = await fetchMirror('/-/' + file).then(r => r?.arrayBuffer());
    if (!bytes) return false;
    assert.equal('sha512-' + hash(Buffer.from(bytes), 'sha512', 'base64'), integrity, 'npmmirror archive differs from npm');
    return true;
  };
  for (let attempt = 0; attempt <= 40; attempt++) {
    if (await ready()) {
      console.log('Verified npmmirror latest and archive for ' + name + '@' + version);
      return;
    }
    if (!attempt) {
      const sync = await fetchMirror('/sync?nodeps=true', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}',
      }).then(r => r.json());
      assert.ok(sync.ok && sync.logId, 'npmmirror did not accept the sync request');
      console.log('Requested npmmirror sync', sync.logId);
    }
    if (attempt < 40) await sleep();
  }
  throw Error('npmmirror is still serving an older release. Retry npm run release:dsh -- --warm');
}

function checkTag(tag) {
  assert.equal(read('git', 'status', '--porcelain'), '', 'Commit changes before publishing');
  const head = read('git', 'rev-parse', 'HEAD');
  const ref = 'refs/tags/' + tag;
  const remote = read('git', 'ls-remote', '--exit-code', 'https://github.com/' + repo + '.git', ref, ref + '^{}');
  assert.ok(remote.split('\n').includes(head + '\t' + ref + '^{}') || remote === head + '\t' + ref,
    'The pushed tag must point at this commit');
}

async function release(mode) {
  assert.ok(['--dry-run', '--github-only', '--publish', '--warm'].includes(mode), 'Unknown release option');
  process.chdir(fileURLToPath(new URL('..', import.meta.url)));
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  const target = releaseTarget(manifest);
  const { name, version, tag, file } = target;
  if (mode === '--warm') return warmMirror(target, await npmPackage(name));
  const dry = mode === '--dry-run';
  const notes = resolve('../../docs/releases', version + '.md');
  await readFile(notes);
  let existing = false;
  if (!dry) {
    checkTag(tag);
    const tags = read('gh', 'api', '--paginate', 'repos/' + repo + '/releases?per_page=100', '--jq', '.[].tag_name');
    existing = tags.split('\n').includes(tag);
    if (mode === '--publish') run('npm', 'whoami', '--registry=' + registry);
  }

  const dir = await mkdtemp(join(tmpdir(), 'agent-connect-release-'));
  try {
    const sums = join(dir, 'SHA256SUMS');
    // After an interrupted release, use the exact bytes previously uploaded.
    // Rebuilding the system library can change the archive's checksum.
    if (existing) {
      run('gh', 'release', 'download', tag, '-R', repo, '-D', dir, '-p', file, '-p', 'SHA256SUMS');
    } else {
      run(process.execPath, 'scripts/package-dsh.mjs');
    }
    const archive = resolve(existing ? dir : 'release', file);
    assert.deepEqual(await verifyPlugin(archive), manifest, 'Packed manifest differs from source');
    const bytes = await readFile(archive);
    const digest = hash(bytes, 'sha256', 'hex');
    const line = digest + '  ' + file + '\n';
    const integrity = 'sha512-' + hash(bytes, 'sha512', 'base64');
    if (existing) assert.equal(await readFile(sums, 'utf8'), line, 'Invalid GitHub checksum');
    else await writeFile(sums, line);
    const args = ['publish', archive, '--access=public', '--tag=latest', '--ignore-scripts', '--registry=' + registry];
    run('npm', ...args, '--dry-run');
    console.log(line.trim());
    if (dry) return;

    let published = mode === '--publish' ? await npmPackage(name) : null;
    const publish = mode === '--publish' && needsPublish(published, target, integrity);
    if (!existing) {
      run('gh', 'release', 'create', tag, '-R', repo, '--verify-tag', '--title', 'Agent Connect for DSH ' + version,
        '--notes-file', notes, archive, sums);
    }
    const assets = JSON.parse(read('gh', 'release', 'view', tag, '-R', repo, '--json', 'assets')).assets;
    assert.equal(assets.find(asset => asset.name === file)?.digest, 'sha256:' + digest);
    if (mode === '--github-only') return;
    if (publish) {
      run('npm', ...args);
      // npm may process a successful submission for several minutes.
      for (let retry = 0; retry < 60; retry++) {
        await delay(10000);
        published = await npmPackage(name);
        if (!needsPublish(published, target, integrity) && published['dist-tags'].latest === version) break;
        assert.ok(retry < 59, 'npm version not visible yet. Retry --publish to verify.');
      }
    }
    console.log('Verified identical npm and GitHub packages for ' + name + '@' + version);
    if (published['dist-tags'].latest === version) await warmMirror(target, published);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  assert.ok(process.argv.length <= 3, 'Expected at most one release option');
  await release(process.argv[2] ?? '--dry-run');
}
