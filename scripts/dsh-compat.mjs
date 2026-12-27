import assert from 'node:assert/strict';
import semver from 'semver';

// Match the host's prerelease handling. Test the packed manifest as well as
// the source so a release cannot drop a supported DSH line by accident.
export function verifyDshRange(range, name = 'dsh-agent-connect') {
  const kanban = name === 'dsh-connect-agent';
  const minimum = kanban ? ['0.3.0-rc.3'] : ['0.2.2-rc.5', '0.3.0-rc.1'];
  const tooOld = kanban ? ['0.2.2', '0.3.0-rc.2'] : ['0.2.2-rc.4', '0.3.0-alpha.1'];
  for (const version of [...minimum, '0.3.0', '0.4.0-rc.1', '0.4.0']) {
    assert.ok(semver.satisfies(version, range, { includePrerelease: true }), 'Missing DSH ' + version);
  }
  for (const version of [...tooOld, '0.4.0-alpha.1', '0.5.0-rc.1', '0.5.0']) {
    assert.ok(!semver.satisfies(version, range, { includePrerelease: true }), 'Untested DSH ' + version);
  }
}
