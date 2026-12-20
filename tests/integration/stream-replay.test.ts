import assert from 'node:assert/strict';
import test from 'node:test';
import { replayMobile } from '../../scripts/replay-mobile';

test('streaming a long conversation keeps prior rows and the tool result out of deltas', () => {
  const report = replayMobile(390, 120);
  assert.equal(report.rows, 1170);
  assert.equal(report.maxChangedRows, 1);
  assert.ok(report.deltaBytes < report.updates * 180);
});
