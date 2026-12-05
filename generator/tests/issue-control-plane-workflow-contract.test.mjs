import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const WORKFLOWS = {
  triage: '.github/workflows/issue-triage.yml',
  sweep: '.github/workflows/issue-triage-sweep.yml',
  fix: '.github/workflows/issue-fix.yml',
  decompose: '.github/workflows/issue-decompose.yml',
};

function source(name) {
  return fs.readFileSync(path.join(ROOT, WORKFLOWS[name]), 'utf8');
}

function assertContract(name, fragments) {
  const workflow = source(name);
  for (const fragment of fragments) {
    assert.match(workflow, fragment, `${name}: manca il contratto ${fragment}`);
  }
}

test('eventi issue senza federazione; il solo sweep su main usa il PAT del corpus', () => {
  const events = source('triage');
  const sweep = source('sweep');
  assertContract('triage', [
    /group: issue-triage-\$\{\{ github\.event\.issue\.number \}\}/,
    /^  issues:\n    types: \[opened\]$/m,
    /cancel-in-progress: false/,
    /ensure-loop-labels\.mjs/,
    /L11_ISSUE_CONTRACT/,
    /agent:fix-queued/,
    /resta senza agent:triaged per il prossimo sweep/,
  ]);
  assert.doesNotMatch(events, /id-token:|^  (workflow_dispatch|schedule):|run-corpus-routing-with-pat/m);
  assert.doesNotMatch(events + sweep, /GITHUB_PAT_NANAKO|FIREBASE_SERVICE_ACCOUNT_JSON/);
  assertContract('sweep', [
    /^  workflow_dispatch:$/m,
    /github\.repository == 'consolatoliechtenstein-art\/frontaliere-articles' && github\.ref == 'refs\/heads\/main'/,
    /^  id-token: write$/m,
    /create_credentials_file: false/,
    /export_environment_variables: false/,
    /shell: node scripts\/ci\/run-corpus-routing-with-pat\.mjs \{0\}/,
    /GITHUB_PAT="\$runtime_pat" node scripts\/ci\/triage-sweep\.mjs/,
  ]);
  const triggers = sweep.match(/^on:\n((?:^ +.*\n)*)/m)?.[1] ?? '';
  assert.deepEqual([...triggers.matchAll(/^  ([a-z_]+):/gm)].map((match) => match[1]), ['workflow_dispatch']);
});

test('il fixer conserva i cancelli stale, claim, lease e telemetria del verdetto', () => {
  assertContract('fix', [
    /group: \$\{\{ .*format\('issue-fix-\{0\}', github\.event\.issue\.number \|\| github\.run_id\) \|\| format\('issue-fix-skip-\{0\}', github\.run_id\) \}\}/,
    /cancel-in-progress: false/,
    /check-stale-issue-dispatch\.mjs/,
    /claim-issue-(?:group-)?in-flight\.mjs/,
    /quota_lease/,
    /pr-delivery-evidence\.mjs/,
    /FIX_OUTCOME:/,
    /CORPUS_RUNTIME_PAT/,
  ]);
});

test('il decomposer serializza l issue e riporta sempre un esito riarmabile', () => {
  assertContract('decompose', [
    /group: \$\{\{ .*format\('issue-decompose-\{0\}', github\.event\.issue\.number \|\| github\.run_id\) \|\| format\('issue-decompose-skip-\{0\}', github\.run_id\) \}\}/,
    /cancel-in-progress: false/,
    /check-stale-issue-dispatch\.mjs/,
    /quota_lease/,
    /DECOMPOSE_OUTCOME:/,
    /agent:decompose-queued/,
    /CORPUS_RUNTIME_PAT/,
  ]);
});

test('fixer e decomposer mantengono la propria identità runtime e la chiave per issue', () => {
  for (const name of ['fix', 'decompose']) {
    const workflow = source(name);
    assert.match(workflow, /cancel-in-progress: false/, `${name}: concorrenza non fail-closed`);
    assert.match(workflow, /CORPUS_RUNTIME_PAT/, `${name}: identità runtime assente`);
  }
});
