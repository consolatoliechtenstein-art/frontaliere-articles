import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { planRendererRefresh } from '../../scripts/ci/renderer-refresh-plan.mjs';
import {
  carryRendererRefreshLedger,
  confirmPublishedPages,
  pickRendererRefreshLedgerArtifact,
  recordRendererRefreshBatch,
  rendererRefreshLedgerArtifactName,
  rendererRefreshLedgerStatus,
  rendererRefreshLedgerSummaryLine,
  resolveRendererRefreshCursor,
} from '../../scripts/ci/renderer-refresh-ledger.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = join(repoRoot, 'scripts/ci/renderer-refresh-ledger.mjs');
const refreshWorkflow = readFileSync(new URL('../../.github/workflows/refresh-shared-renderer.yml', import.meta.url), 'utf8');
const publisher = readFileSync(new URL('../../.github/workflows/fast-publish-article.yml', import.meta.url), 'utf8');
const planCommit = 'c'.repeat(40);

function ids(prefix, count) {
  return Array.from({ length: count }, (_, index) => `${prefix}${String(index).padStart(5, '0')}`);
}

// The observed tranche: 4541 + 2921 = 7462 registered pages, 36 + 23 batches.
const sourcePlan = [
  { section: 'frontaliere', ids: ids('front-', 4541) },
  { section: 'svizzera', ids: ids('swiss-', 2921) },
];

/** One refresh run: resume from the ledger, plan, carry. Mirrors the workflow. */
function refreshRun(ledger, afterCursor = '') {
  const { cursor } = resolveRendererRefreshCursor({ ledger, afterCursor });
  const plan = planRendererRefresh({ sourcePlan, afterCursor: cursor });
  const carried = carryRendererRefreshLedger({ ledger, plan, planCommit });
  return { plan, carried };
}

function handoffFor(plan, nonce) {
  return {
    nonce,
    planCommit,
    publishCommit: planCommit,
    scope: plan.scope,
    nextCursor: plan.nextCursor,
    remainingCount: plan.remainingCount,
    total: plan.total,
    batchIndex: plan.batchIndex,
    batchCount: plan.batchCount,
    section: plan.selected[0].section,
    articleIds: plan.selected.map(({ id }) => id),
    articleOnly: !plan.firstForSection,
  };
}

/** Publisher confirmed the batch: every written path answered on the origin. */
function confirm(ledger, plan, runId) {
  const handoff = handoffFor(plan, `renderer-refresh-${runId}-1`);
  const paths = handoff.articleIds.length * 4;
  return recordRendererRefreshBatch(ledger, {
    handoff, childRunId: String(runId + 1000), writtenPaths: paths, confirmedPaths: paths,
    confirmedAt: '2026-12-05T12:00:00Z',
  });
}

function runChain(batches) {
  let ledger = null;
  for (let run = 1; run <= batches; run += 1) {
    const { plan, carried } = refreshRun(ledger, ledger?.cursor ?? '');
    if (plan.selected.length === 0) break;
    ledger = confirm(carried, plan, run);
  }
  return ledger;
}

test('avvio senza stato: si parte dall’inizio e il registro nasce vuoto con i totali del piano', () => {
  const { plan, carried } = refreshRun(null);
  assert.equal(plan.selected[0].id, 'front-00000');
  assert.equal(plan.batchIndex, 1);
  assert.equal(plan.batchCount, 59);
  assert.equal(carried.total, 7462);
  assert.equal(carried.cursor, null);
  assert.deepEqual(carried.batches, []);
  const status = rendererRefreshLedgerStatus(carried);
  assert.equal(status.confirmedArticles, 0);
  assert.equal(status.consistent, true);
  assert.match(rendererRefreshLedgerSummaryLine(carried), /^- tranche 0\/59, pagine confermate 0\/7462 /);
});

test('ripresa da metà: dopo 896/7462 una dispatch senza cursore riprende dal lotto 8', () => {
  const ledger = runChain(7);
  const status = rendererRefreshLedgerStatus(ledger);
  assert.equal(status.confirmedArticles, 896);
  assert.equal(status.remainingCount, 7462 - 896);
  assert.equal(status.confirmedBatches, 7);
  assert.equal(status.consistent, true);
  assert.match(rendererRefreshLedgerSummaryLine(ledger), /^- tranche 7\/59, pagine confermate 896\/7462 /);

  const resumed = refreshRun(ledger, '');
  assert.equal(resolveRendererRefreshCursor({ ledger }).source, 'ledger');
  assert.equal(resumed.plan.selected[0].id, 'front-00896');
  assert.equal(resumed.plan.batchIndex, 8);
  assert.equal(resumed.plan.firstForSection, false);

  // An explicit cursor (the continuation chain) wins, with a warning if it differs.
  const explicit = resolveRendererRefreshCursor({ ledger, afterCursor: ledger.batches[2].cursor });
  assert.equal(explicit.source, 'input');
  assert.match(explicit.warning, /differs from the ledger/);
});

test('un lotto fallito non avanza il registro', () => {
  const ledger = runChain(2);
  const { plan, carried } = refreshRun(ledger);
  const handoff = handoffFor(plan, 'renderer-refresh-3-1');
  for (const [written, confirmed] of [[512, 511], ['', ''], [512, undefined], ['x', 'x']]) {
    assert.throws(
      () => recordRendererRefreshBatch(carried, { handoff, childRunId: '1003', writtenPaths: written, confirmedPaths: confirmed }),
      /not confirmed|non-negative integer/,
    );
  }
  assert.deepEqual(carried.batches.map(({ nonce }) => nonce), ledger.batches.map(({ nonce }) => nonce));
  assert.equal(carried.cursor, ledger.cursor);

  // The CLI leaves no new ledger behind, so nothing is uploaded and no continuation runs.
  const dir = mkdtempSync(join(tmpdir(), 'renderer-ledger-'));
  try {
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(carried));
    writeFileSync(join(dir, 'handoff.json'), JSON.stringify(handoff));
    const out = join(dir, 'next', 'ledger.json');
    const result = spawnSync(process.execPath, [script, 'record', '--ledger', join(dir, 'ledger.json'),
      '--handoff', join(dir, 'handoff.json'), '--child-run', '1003', '--written', '512', '--confirmed', '510',
      '--out', out], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /510\/512 written paths/);
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  // Only the publisher's verified continuation records, before dispatching the next batch.
  const continuation = publisher.split('  continue_renderer_refresh:\n')[1];
  assert.match(continuation, /needs\.publish\.result == 'success' && needs\.publish\.outputs\.refresh_verified == 'true'/);
  assert.match(continuation, /Match the published batch[\s\S]*?Record the confirmed batch in the tranche ledger[\s\S]*?Upload the tranche ledger[\s\S]*?Continue the verified renderer refresh/);
  assert.match(publisher, /refresh_confirmed_paths: \$\{\{ steps\.refresh_pages\.outputs\.confirmed_paths \}\}/);
});

test('conteggio finale: la catena completa chiude 59/59 e 7462/7462, i replay non gonfiano', () => {
  const ledger = runChain(100);
  const status = rendererRefreshLedgerStatus(ledger);
  assert.equal(status.confirmedBatches, 59);
  assert.equal(status.confirmedArticles, 7462);
  assert.equal(status.remainingCount, 0);
  assert.equal(status.complete, true);
  assert.equal(status.consistent, true);
  assert.equal(status.writtenPaths, 7462 * 4);
  assert.equal(status.confirmedPaths, 7462 * 4);
  assert.equal(refreshRun(ledger).plan.selected.length, 0);

  // Same nonce twice: idempotent.
  const lastPlan = planRendererRefresh({ sourcePlan, afterCursor: ledger.batches.at(-2).cursor });
  const again = recordRendererRefreshBatch(ledger, {
    handoff: handoffFor(lastPlan, ledger.batches.at(-1).nonce), childRunId: '9', writtenPaths: 1, confirmedPaths: 1,
  });
  assert.equal(again.batches.length, ledger.batches.length);
  // A replayed batch under a new nonce adds a row but no new pages or batches.
  const replay = recordRendererRefreshBatch(ledger, {
    handoff: handoffFor(lastPlan, 'renderer-refresh-777-1'), childRunId: '778', writtenPaths: 2, confirmedPaths: 2,
  });
  assert.equal(replay.batches.length, ledger.batches.length + 1);
  assert.equal(rendererRefreshLedgerStatus(replay).confirmedArticles, 7462);
  assert.equal(rendererRefreshLedgerStatus(replay).confirmedBatches, 59);
});

test('un salto di cursore rende il conteggio esplicitamente incoerente', () => {
  const ledger = runChain(1);
  const skipped = planRendererRefresh({ sourcePlan, afterCursor: planRendererRefresh({ sourcePlan, afterCursor: ledger.cursor }).nextCursor });
  const next = confirm(ledger, skipped, 50);
  assert.equal(rendererRefreshLedgerStatus(next).consistent, false);
  assert.match(rendererRefreshLedgerSummaryLine(next), /INCOERENTE: 256 confermate \+ 7078 rimanenti != 7462/);
});

test('il registro si legge solo dall’artefatto più recente di main, scritto dalla run che lo carica', () => {
  const name = rendererRefreshLedgerArtifactName({ planCommit, scope: 'all' });
  assert.equal(name, `renderer-refresh-ledger-all-${planCommit}`);
  const artifact = (id, created, extra = {}) => ({
    id, name, expired: false, created_at: created,
    workflow_run: { id: id + 100, head_branch: 'main', repository_id: 1, head_repository_id: 1 }, ...extra,
  });
  const pages = [
    { total_count: 4, artifacts: [artifact(1, '2026-12-05T10:00:00Z'), artifact(2, '2026-12-05T12:00:00Z', { expired: true })] },
    { total_count: 4, artifacts: [
      artifact(3, '2026-12-05T13:00:00Z', { workflow_run: { id: 103, head_branch: 'fix', repository_id: 1, head_repository_id: 1 } }),
      artifact(4, '2026-12-05T11:00:00Z'),
    ] },
  ];
  assert.deepEqual(pickRendererRefreshLedgerArtifact(pages, name), { artifactId: 4, runId: '104' });
  assert.equal(pickRendererRefreshLedgerArtifact([{ total_count: 0, artifacts: [] }], name), null);

  const dir = mkdtempSync(join(tmpdir(), 'renderer-ledger-'));
  try {
    const file = join(dir, 'ledger.json');
    writeFileSync(file, JSON.stringify(runChain(1)));
    const base = [script, 'resume', '--ledger', file, '--plan-commit', planCommit, '--scope', 'all', '--after-cursor', ''];
    const ok = spawnSync(process.execPath, [...base, '--ledger-run', '1001'], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^frontaliere::/);
    const forged = spawnSync(process.execPath, [...base, '--ledger-run', '555'], { encoding: 'utf8' });
    assert.equal(forged.status, 1);
    assert.match(forged.stderr, /written by run 1001/);
    const otherTranche = spawnSync(process.execPath, [...base.slice(0, 5), 'd'.repeat(40), ...base.slice(6)], { encoding: 'utf8' });
    assert.equal(otherTranche.status, 1);
    assert.match(otherTranche.stderr, /belongs to all@c{40}/);
    const missing = spawnSync(process.execPath, [script, 'resume', '--ledger', join(dir, 'none.json'),
      '--plan-commit', planCommit, '--scope', 'all', '--after-cursor', ''], { encoding: 'utf8' });
    assert.equal(missing.status, 0);
    assert.equal(missing.stdout.trim(), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('i passi del workflow passano il registro dal refresh al publisher e ritorno', () => {
  assert.match(refreshWorkflow, /Locate the tranche ledger[\s\S]*?Download the tranche ledger[\s\S]*?Resolve next shard batch/);
  assert.match(refreshWorkflow, /renderer-refresh-ledger\.mjs resume[\s\S]*?renderer-refresh-plan\.mjs[\s\S]*?--after-cursor "\$after_cursor"[\s\S]*?renderer-refresh-ledger\.mjs carry/);
  assert.match(refreshWorkflow, /total, batchIndex, batchCount/);
  assert.match(refreshWorkflow, /renderer-refresh-handoff\.json\n\s+\$\{\{ runner\.temp \}\}\/renderer-refresh-ledger\.json/);

  // Run the publisher's record step with the real script.
  const block = publisher.split('      - name: Record the confirmed batch in the tranche ledger\n')[1].split('\n      - name: ')[0];
  const commands = block.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const temp = mkdtempSync(join(tmpdir(), 'renderer-ledger-step-'));
  try {
    const { plan, carried } = refreshRun(null);
    mkdirSync(join(temp, 'renderer-refresh-handoff'));
    writeFileSync(join(temp, 'renderer-refresh-handoff', 'renderer-refresh-ledger.json'), JSON.stringify(carried));
    writeFileSync(join(temp, 'renderer-refresh-handoff', 'renderer-refresh-handoff.json'), JSON.stringify(handoffFor(plan, 'renderer-refresh-99-1')));
    const output = join(temp, 'output');
    const summary = join(temp, 'summary');
    writeFileSync(output, '');
    writeFileSync(summary, '');
    const result = spawnSync('/bin/bash', ['-c', commands], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: temp, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary,
        GITHUB_RUN_ID: '4242', WRITTEN_PATHS: '512', CONFIRMED_PATHS: '512' },
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.equal(readFileSync(output, 'utf8').trim(), `artifact_name=renderer-refresh-ledger-all-${planCommit}`);
    assert.match(readFileSync(summary, 'utf8'), /^- tranche 1\/59, pagine confermate 128\/7462 \(percorsi scritti 512, confermati sull'origine 512, somma dei lotti registrati; 128 confermate \+ 7334 rimanenti = 7462\)/);
    const next = JSON.parse(readFileSync(join(temp, 'renderer-refresh-ledger-next', 'renderer-refresh-ledger.json'), 'utf8'));
    assert.equal(next.updatedByRun, '4242');
    assert.equal(next.cursor, plan.nextCursor);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});

test('la ricerca del registro sceglie l’artefatto di main e si ferma se l’API non risponde', () => {
  const block = refreshWorkflow.split('      - name: Locate the tranche ledger\n')[1].split('\n      - name: ')[0];
  const commands = block.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const mocks = String.raw`
timeout() { shift 2; "$@"; }
sleep() { :; }
gh() {
  printf '%s\n' "$*" >> "$TEST_CALLS"
  [ "$TEST_MODE" = down ] && return 1
  [[ "$*" == *"actions/artifacts"* && "$*" == *"name=renderer-refresh-ledger-all-$SOURCE_COMMIT"* ]] || return 1
  if [ "$TEST_MODE" = found ]; then
    echo "[{\"total_count\":1,\"artifacts\":[{\"id\":7,\"name\":\"renderer-refresh-ledger-all-$SOURCE_COMMIT\",\"expired\":false,\"created_at\":\"2026-12-05T12:00:00Z\",\"workflow_run\":{\"id\":70,\"head_branch\":\"main\",\"repository_id\":1,\"head_repository_id\":1}}]}]"
  else
    echo '[{"total_count":0,"artifacts":[]}]'
  fi
}
`;
  for (const [mode, status, output, calls] of [
    ['found', 0, 'artifact_id=7\nrun_id=70', 1],
    ['none', 0, '', 1],
    ['down', 1, '', 3],
  ]) {
    const temp = mkdtempSync(join(tmpdir(), 'renderer-ledger-locate-'));
    try {
      const out = join(temp, 'output');
      const calls_ = join(temp, 'calls');
      writeFileSync(out, '');
      writeFileSync(calls_, '');
      const result = spawnSync('/bin/bash', ['-c', mocks + commands], {
        cwd: repoRoot,
        encoding: 'utf8',
        env: { ...process.env, TEST_MODE: mode, TEST_CALLS: calls_, GITHUB_OUTPUT: out, SOURCE_COMMIT: planCommit,
          REFRESH_SCOPE: 'all', GITHUB_REPOSITORY: 'consolatoliechtenstein-art/frontaliere-articles' },
      });
      assert.equal(result.status, status, `${mode}: ${result.stdout}${result.stderr}`);
      assert.equal(readFileSync(out, 'utf8').trim(), output);
      assert.equal(readFileSync(calls_, 'utf8').trim().split('\n').length, calls);
      if (mode === 'down') assert.match(result.stdout, /refusing to plan without it/);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  }
});

test('confirm-pages conta ogni pagina scritta, non solo gli articoli, e non conferma oltre la scadenza', async () => {
  const record = (path, locale = 'it') => ({ url: `https://x/${path}`, path, sha: 'a'.repeat(64), origin: '', locale, shard: 'frontaliere' });
  const records = [record('art/index.html'), record('bridge/index.html'), record('archivio/2/index.html'),
    record('hub/index.html'), record('art/index.html', 'de')];
  const pushState = new Map([['frontaliere\tde', 'remote-newer'], ['frontaliere\tit', 'pushed']]);
  const seen = [];
  const all = await confirmPublishedPages({
    records, pushState, deadlineMs: 1000, now: () => 0,
    waitOne: async (r) => { seen.push(r.path); if (r.path.startsWith('archivio')) throw new Error('Timed out waiting for GitHub Pages origin\nmore'); },
  });
  assert.deepEqual(seen.sort(), ['archivio/2/index.html', 'art/index.html', 'bridge/index.html', 'hub/index.html']);
  assert.equal(all.written, 4);
  assert.equal(all.confirmed, 3);
  assert.equal(all.superseded, 1);
  assert.equal(all.failures[0].reason, 'Timed out waiting for GitHub Pages origin');

  const late = await confirmPublishedPages({ records, deadlineMs: 0, now: () => 1, waitOne: async () => {} });
  assert.deepEqual([late.written, late.confirmed], [5, 0]);

  // The ledger then refuses the batch: 3 of 4 pages is not a confirmed batch.
  const { plan, carried } = refreshRun(null);
  assert.throws(() => recordRendererRefreshBatch(carried, {
    handoff: handoffFor(plan, 'renderer-refresh-5-1'), childRunId: '6', writtenPaths: all.written, confirmedPaths: all.confirmed,
  }), /3\/4 written paths/);

  const step = publisher.split('      - name: Confirm every published page for the renderer refresh ledger\n')[1].split('\n      - name: ')[0];
  assert.match(step, /if: steps\.verify_served_fingerprint\.outcome == 'success' && startsWith\(inputs\.dispatch_nonce, 'renderer-refresh-'\)/);
  assert.match(step, /confirm-pages[\s\S]*?published-fingerprints\.tsv[\s\S]*?published-push-state\.tsv/);
  assert.doesNotMatch(step, /continue-on-error/);
  assert.match(publisher, /refresh_written_paths: \$\{\{ steps\.refresh_pages\.outputs\.written_paths \}\}/);
});
