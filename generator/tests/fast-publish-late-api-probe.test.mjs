import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/ci/fast-publish-section-late-api-recovery.sh', import.meta.url));

function runRecovery(probe) {
  const temp = mkdtempSync(join(tmpdir(), 'late-api-probe-'));
  try {
    writeFileSync(join(temp, 'git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(temp, 'node'), `#!/bin/bash
case "$1" in
  *wait-fast-publish-api-readiness.mjs) printf '%s\\n' "$TEST_PROBE" ;;
  *fast-publish-api-only-decision.mjs) echo true ;;
  *fast-publish-section.mjs)
    if [ "$2" = r2-api-data-range ]; then echo true
    else
      cat > "$TEST_DECISION"
      echo '{"action":"wait","waitApi":true}'
    fi ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const output = join(temp, 'output');
    const decision = join(temp, 'decision');
    const result = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${temp}:${process.env.PATH}`,
        SECTION: 'canton-ur',
        STAGED_HEAD: 'a'.repeat(40),
        API_BASELINE_COMMIT: 'b'.repeat(40),
        GITHUB_OUTPUT: output,
        REPOSITORY: 'owner/repo',
        TEST_PROBE: JSON.stringify(probe),
        TEST_DECISION: decision,
      },
    });
    return {
      result,
      decision: result.status === 0 ? JSON.parse(readFileSync(decision, 'utf8')) : null,
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

for (const ready of [true, false]) {
  test(`late API recovery inoltra readiness booleano ${ready}`, () => {
    const { result, decision } = runRecovery({ ready });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(decision.readinessReady, ready);
  });
}

for (const probe of [{}, { ready: null }, { ready: 'false' }, { ready: 0 }]) {
  test(`late API recovery rifiuta readiness non booleano ${JSON.stringify(probe)}`, () => {
    const { result } = runRecovery(probe);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /probe readiness non valido/);
  });
}
