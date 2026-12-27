import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DSHRemoteClient } from '../src/dsh-remote';
import { StdioRPC, type ProcessTransport } from '../src/stdio';

test('DSH 0.4 Web reads stay in the projected working directory after rename and directory changes', async t => {
  const device = 'https://dsh.example/';
  const reads: string[] = [];
  let workingDirectory = '/project';
  const transport: ProcessTransport = {
    close() {},
    async write({ id, method, params }) {
      let result: unknown;
      if (method === 'call') {
        const { endpoint, args } = params;
        if (endpoint === 'session/list') result = { items: [{
          sessionId: 's', cwd: '/initial', projections: { values: { workingDirectory } },
        }] };
        else if (endpoint === 'session/rename') result = { sessionId: 's' };
        else {
          assert.equal(endpoint, 'workspaceFiles/readBytes');
          if (args.path) {
            transport.onMessage?.({ id, error: { message: 'missing "location"; unexpected "path"' } });
            return;
          }
          reads.push(args.location.path);
          result = { dataBase64: 'b2s=' };
        }
      }
      transport.onMessage?.({ id, result });
    },
  };
  const client = new DSHRemoteClient({
    load: async () => ({ url: device, name: 'dsh' }), save: async () => {}, uuid: () => 'id',
    connect: async () => new StdioRPC(transport),
  });
  t.after(() => client.suspend());
  await client.restore();
  await client.devices();
  assert.equal((await client.sessions(device)).items[0].cwd, '/project');
  assert.equal((await client.sessionAction(device, 's', 'rename', 'new'))?.cwd, '/project');
  const read = (cwd: string) => client.readFile(device, 's', 'file.txt', cwd);
  await assert.rejects(read('/initial'), /确认会话目录/);
  await read('/project');
  workingDirectory = '/other';
  await client.devices();
  await assert.rejects(read('/project'), /确认会话目录/);
  await read('/other');
  assert.deepEqual(reads, ['/project/file.txt', '/other/file.txt']);
});
