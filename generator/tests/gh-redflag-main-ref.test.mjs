import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REDFLAG_FIXER_TRUSTED_REF,
  rewritePrRedflagDispatchArgs,
} from '../../scripts/ci/gh-redflag-main-ref.mjs';

const workflow = readFileSync(new URL('../../.github/workflows/stale-pr-rescuer.yml', import.meta.url), 'utf8');

test('il wrapper forza main solo per il dispatch del PR redflag fixer', () => {
  assert.equal(REDFLAG_FIXER_TRUSTED_REF, 'main');
  assert.deepEqual(
    rewritePrRedflagDispatchArgs([
      'workflow', 'run', 'pr-redflag-fixer.yml', '--repo', 'owner/repo', '--ref', 'fix/issue-15', '-f', 'pr=15',
    ]),
    [
      'workflow', 'run', 'pr-redflag-fixer.yml', '--ref', 'main', '--repo', 'owner/repo', '-f', 'pr=15',
    ],
  );
});

test('il wrapper sostituisce anche --ref= e aggiunge main quando manca', () => {
  assert.deepEqual(
    rewritePrRedflagDispatchArgs(['workflow', 'run', 'pr-redflag-fixer.yml', '--ref=fix/x', '-f', 'pr=15']),
    ['workflow', 'run', 'pr-redflag-fixer.yml', '--ref', 'main', '-f', 'pr=15'],
  );
  assert.deepEqual(
    rewritePrRedflagDispatchArgs(['workflow', 'run', 'pr-redflag-fixer.yml', '-f', 'pr=15']),
    ['workflow', 'run', 'pr-redflag-fixer.yml', '--ref', 'main', '-f', 'pr=15'],
  );
});

test('il wrapper non riscrive altri comandi e fallisce su un --ref incompleto', () => {
  const unrelated = ['workflow', 'run', 'other.yml', '--ref', 'feature/x'];
  assert.deepEqual(rewritePrRedflagDispatchArgs(unrelated), unrelated);
  assert.throws(
    () => rewritePrRedflagDispatchArgs(['workflow', 'run', 'pr-redflag-fixer.yml', '--ref']),
    /--ref richiede un valore/,
  );
});

test('il checkout sparse del custode porta il wrapper e lo collega al gh trusted', () => {
  assert.match(workflow, /sparse-checkout: \|\n(?:\s+\S+\n)*\s+scripts\/ci\/gh-redflag-main-ref\.mjs\n/);
  assert.match(workflow, /TRUSTED_GH_BIN: \$\{\{ github\.workspace \}\}\/scripts\/ci\/gh-redflag-main-ref\.mjs/);
  assert.match(workflow, /TRUSTED_GH_BASE_BIN: \$\{\{ steps\.trusted_gh\.outputs\.path \}\}/);
});
