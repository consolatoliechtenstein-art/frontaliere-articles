import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  COVER_DRAIN_UPSTREAM_PATHS,
  resolveCoverDrainTrigger,
} from '../../scripts/ci/cover-drain-trigger.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DISPATCHED_CLOCK_RUN_NAME = '[dispatch-source-key=auto-scan] [dispatch-mode=production] [loop-clock corpus-generation-slot-svizzera@2026-12-04T23:37Z] [generation-slot generate-article/svizzera/2026-12-04T23:37Z] Generate Blog Article';

function upstream(overrides = {}) {
  return {
    eventName: 'workflow_run',
    workflowPath: COVER_DRAIN_UPSTREAM_PATHS.generator,
    conclusion: 'success',
    upstreamEvent: 'workflow_dispatch',
    runName: DISPATCHED_CLOCK_RUN_NAME,
    headCommitMessage: '',
    ...overrides,
  };
}

test('il wake-up riconosce il run-name decorato del clock di produzione', () => {
  assert.deepEqual(resolveCoverDrainTrigger(upstream()), {
    shouldDrain: true,
    message: 'generator production clock dispatch: cover drain enabled',
  });
});

test('sono ammessi entrambi i workflow sorgente solo con il rispettivo evento', () => {
  assert.equal(fs.existsSync(path.join(ROOT, COVER_DRAIN_UPSTREAM_PATHS.watchdog)), true);
  assert.equal(fs.existsSync(path.join(ROOT, COVER_DRAIN_UPSTREAM_PATHS.generator)), true);

  assert.equal(resolveCoverDrainTrigger(upstream({
    workflowPath: COVER_DRAIN_UPSTREAM_PATHS.watchdog,
    upstreamEvent: 'schedule',
  })).shouldDrain, true);
  assert.equal(resolveCoverDrainTrigger(upstream({
    workflowPath: COVER_DRAIN_UPSTREAM_PATHS.generator,
    upstreamEvent: 'schedule',
  })).shouldDrain, true);
});

test('un percorso estraneo non è ammesso anche se il run-name sembra valido', () => {
  assert.equal(resolveCoverDrainTrigger(upstream({
    workflowPath: '.github/workflows/unrelated.yml',
  })).shouldDrain, false);
});

test('il gate conserva successo upstream e tipi di evento ammessi', () => {
  assert.equal(resolveCoverDrainTrigger(upstream({ conclusion: 'failure' })).shouldDrain, false);
  assert.equal(resolveCoverDrainTrigger(upstream({ upstreamEvent: 'pull_request' })).shouldDrain, false);
  assert.equal(resolveCoverDrainTrigger(upstream({
    workflowPath: COVER_DRAIN_UPSTREAM_PATHS.watchdog,
    upstreamEvent: 'workflow_dispatch',
  })).shouldDrain, false);
  assert.equal(resolveCoverDrainTrigger(upstream({ runName: 'Generate Blog Article' })).shouldDrain, false);
});

test('i push prodotti dal drain non riaprono la catena', () => {
  assert.equal(resolveCoverDrainTrigger(upstream({
    upstreamEvent: 'push',
    headCommitMessage: 'chore(generator): drain queued article covers (1 drained)',
  })).shouldDrain, false);
  assert.equal(resolveCoverDrainTrigger(upstream({
    upstreamEvent: 'push',
    headCommitMessage: 'feat(generator): add an article',
  })).shouldDrain, true);
});

test('il workflow passa il percorso stabile e il nome del run al gate testabile', () => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/regenerate-queued-covers.yml'), 'utf8');
  assert.match(workflow, /UPSTREAM_WORKFLOW_PATH: \$\{\{ github\.event\.workflow_run\.path \}\}/u);
  assert.match(workflow, /UPSTREAM_RUN_NAME: \$\{\{ github\.event\.workflow_run\.name \}\}/u);
  assert.match(workflow, /node scripts\/ci\/cover-drain-trigger\.mjs/u);
  assert.match(workflow, /watchdog_max_age_hours=.*COVER_QUEUE_MAX_AGE_HOURS/u);
  assert.match(workflow, /recovery_age_hours=\$\(\(watchdog_max_age_hours - 2\)\)/u);
  assert.match(workflow, /imageRegenerationActionableAt/u);
});
