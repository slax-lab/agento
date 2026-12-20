import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providers } from '@agento/core/hub';
import { localAgentIDs, localLaunch } from '@agento/core/local-launch';
import { capabilityMatrix } from '../../scripts/agent-capabilities';

test('the documented agent table follows registered adapters and launchers', () => {
  const doc = capabilityMatrix();
  assert.equal(
    readFileSync(new URL('../../docs/client-capabilities.md', import.meta.url), 'utf8'),
    doc,
    'Run npm run --silent capabilities >docs/client-capabilities.md',
  );
  const entries = doc
    .split('## Host requirements')[0]
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .slice(1);
  assert.equal(entries.length, providers.filter((p) => p.id !== 'relay').length);
  assert.equal(new Set(entries.map((line) => line.split('|')[1])).size, entries.length);
  for (const id of localAgentIDs) {
    const launch = localLaunch[id];
    assert.ok(
      entries.some((line) => line.includes(' | ' + launch.program + ' ')),
      id,
    );
    assert.ok(!launch.args.some((arg) => /^(--)?acp$/.test(arg)));
  }
});
