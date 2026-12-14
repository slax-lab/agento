import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient } from '../src/codex';
import { KimiClient } from '../src/kimi';
import { projectFolders, projectPath } from '../src/project-folders';

test('folder picker normalizes paths, filters malformed child names, and bounds large replies', () => {
  const names = ['.', '..', '', 'bad/name', null, 'demo', 'demo', '中文 空格'];
  assert.deepEqual(projectFolders('/root//', names), { path: '/root', folders: ['demo', '中文 空格'], truncated: false });
  for (const path of ['relative', '/dir/../private', '/a\0b', '/./x', null]) assert.throws(() => projectPath(path));
  assert.equal(projectPath('/'), '/');
  const page = projectFolders('/', Array.from({ length: 2001 }, (_, i) => 'folder-' + i));
  assert.equal(page.folders.length, 2000);
  assert.equal(page.truncated, true);
});

test('Codex uses device fs/readDirectory without attaching a thread, excluding files and links', async () => {
  const c = new CodexClient({} as any);
  const calls: any[] = [];
  (c as any).stream = async (device: string) => ({
    codexHome: '/Users/remote/.codex/',
    rpc: async (method: string, args: any) => {
      calls.push([device, method, args]);
      if (method === 'fs/getMetadata') return { isDirectory: true, isSymlink: args.path === '/link' };
      return { entries: [
        { fileName: 'a.md', isFile: true }, { fileName: 'repo', isDirectory: true },
        { fileName: 'link', isDirectory: true, isSymlink: true },
      ] };
    },
  });
  const page = await c.projectFolders('mac1');
  assert.deepEqual(page, { path: '/Users/remote', folders: ['repo'], truncated: false });
  await c.projectFolders('mac2', '/中文 空格/');
  await assert.rejects(c.projectFolders('mac2', '/root/../other'));
  await assert.rejects(c.projectFolders('mac2', '/link'), /符号链接/);
  assert.deepEqual(calls, [
    ['mac1', 'fs/readDirectory', { path: '/Users/remote' }],
    ['mac2', 'fs/getMetadata', { path: '/中文 空格' }],
    ['mac2', 'fs/readDirectory', { path: '/中文 空格' }],
    ['mac2', 'fs/getMetadata', { path: '/link' }],
  ]);
});

test('Kimi uses fs:browse on the chosen device and trusts only the confirmed directory', async () => {
  const c = new KimiClient({} as any);
  const paths: string[] = [];
  c.request = (async (path: string) => {
    paths.push(path);
    return { path: '/canonical', entries: [{ name: 'dir', is_dir: true, path: '/other' }, { name: 'file', is_dir: false }] };
  }) as typeof c.request;
  await c.projectFolders('a/b');
  const page = await c.projectFolders('a/b', '/工作 区/A&B');
  assert.deepEqual(page, { path: '/canonical', folders: ['dir'], truncated: false });
  assert.deepEqual(paths, [
    '/devices/a%2Fb/api/v1/fs:browse',
    '/devices/a%2Fb/api/v1/fs:browse?path=' + encodeURIComponent('/工作 区/A&B'),
  ]);
});
