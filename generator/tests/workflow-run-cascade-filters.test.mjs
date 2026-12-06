// Pinna i filtri e le guardie che impediscono ai consumer `workflow_run` di
// `tests` di spendere una run per ogni push su `main` (~29% delle run `tests`
// il 2026-09-18/19), dove non esiste una PR su cui agire, senza escludere una
// PR da fork il cui branch sorgente si chiama `main`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

function triggerBlock(source, event) {
  const on = source.slice(source.indexOf('\non:\n'));
  const start = on.indexOf(`\n  ${event}:\n`);
  assert.ok(start >= 0, `trigger ${event} assente`);
  const rest = on.slice(start + 1);
  const next = rest.slice(1).search(/\n {2}[a-z_]+:\n|\n[a-z]/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

for (const file of ['pr-redcheck-fixer.yml']) {
  test(`${file}: workflow_run di tests esclude main`, () => {
    const block = triggerBlock(read(`.github/workflows/${file}`), 'workflow_run');
    assert.match(block, /workflows: \[('?)tests\1\]/);
    assert.match(block, /\n {4}branches-ignore: \[main\]/);
    // Un filtro positivo `branches:` taglierebbe i branch delle PR.
    assert.doesNotMatch(block, /\n {4}branches:/);
  });
}

test('enable-native-automerge: la guardia distingue main dal branch di una PR', () => {
  const src = read('.github/workflows/enable-native-automerge.yml');
  const block = triggerBlock(src, 'workflow_run');
  assert.match(block, /workflows: \[tests\]/);
  assert.doesNotMatch(block, /\n {4}branches-ignore:/);
  assert.match(src, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(src, /github\.event\.workflow_run\.head_repository\.full_name != ''/);
  assert.match(src, /github\.event\.workflow_run\.event == 'push'/);
  assert.match(src, /github\.event\.workflow_run\.event == 'workflow_dispatch'/);
  assert.match(src, /github\.event\.workflow_run\.head_branch == github\.event\.repository\.default_branch/);
});

test('review-quota-rescuer: niente filtro branches (i fixer sorgente girano su main)', () => {
  const src = read('.github/workflows/review-quota-rescuer.yml');
  const block = triggerBlock(src, 'workflow_run');
  assert.doesNotMatch(block, /branches/);
  assert.match(src, /\n {2}schedule:\n/);
});

test('review-quota-rescuer: salta tests su push e dispatch su main, non cron/dispatch utili', () => {
  const src = read('.github/workflows/review-quota-rescuer.yml');
  const job = src.slice(src.indexOf('\n  rescue:\n'));
  const cond = job.match(/\n {4}if: >-\n((?: {6}.+\n)+)/)[1].replace(/\s+/g, ' ').trim();
  assert.equal(cond,
    "github.event_name != 'workflow_run' || (github.event.workflow_run.conclusion != 'skipped' && "
    + "github.event.workflow_run.conclusion != 'cancelled' && "
    + "!(github.event.workflow_run.path == '.github/workflows/tests.yml' && (github.event.workflow_run.event == 'push' || "
    + "(github.event.workflow_run.event == 'workflow_dispatch' && "
    + "github.event.workflow_run.head_branch == 'main'))) && "
    + "(github.event.workflow_run.path != '.github/workflows/tests.yml' || "
    + "github.event.workflow_run.conclusion == 'failure' || "
    + "github.event.workflow_run.conclusion == 'timed_out'))");
});

/**
 * Valuta la condizione del job su un contesto finto: niente parser di
 * espressioni GitHub, solo la traduzione 1:1 dei tre operatori usati.
 */
function evalCondition(cond, ctx) {
  const js = cond
    .replace(/github\.[a-z_.]+/g, (ref) => JSON.stringify(ref.split('.').slice(1).reduce((o, k) => o?.[k], ctx) ?? ''))
    .replace(/'/g, '"');
  return Function(`return (${js});`)();
}

test('review-quota-rescuer: tests verde non avvia il job, i rossi e le altre sorgenti si\'', () => {
  const src = read('.github/workflows/review-quota-rescuer.yml');
  const job = src.slice(src.indexOf('\n  rescue:\n'));
  const cond = job.match(/\n {4}if: >-\n((?: {6}.+\n)+)/)[1].replace(/\s+/g, ' ').trim();
  const run = (path, conclusion, event = 'pull_request') => evalCondition(cond, {
    event_name: 'workflow_run',
    event: { workflow_run: { path, conclusion, event, head_branch: 'feature' } },
  });
  assert.equal(run('.github/workflows/tests.yml', 'success'), false);
  assert.equal(run('.github/workflows/tests.yml', 'failure'), true);
  assert.equal(run('.github/workflows/tests.yml', 'timed_out'), true);
  assert.equal(run('.github/workflows/tests.yml', 'cancelled'), false);
  // Il completamento verde di un detentore del lease libera lo slot: resta.
  assert.equal(run('.github/workflows/issue-fix.yml', 'success', 'issues'), true);
  assert.equal(run('.github/workflows/pr-redcheck-fixer.yml', 'success', 'workflow_run'), true);
  assert.equal(evalCondition(cond, { event_name: 'schedule', event: {} }), true);
});

test('enable-native-automerge: il ramo workflow_run parte solo su tests verde', () => {
  const src = read('.github/workflows/enable-native-automerge.yml');
  const job = src.slice(src.indexOf('\n  enable:\n'));
  const cond = job.match(/\n {4}if: >-\n((?: {6}.+\n)+)/)[1].replace(/\s+/g, ' ').trim()
    .replace(/inputs\.pr_number/g, "github.inputs.pr_number");
  const run = (conclusion) => evalCondition(cond, {
    event_name: 'workflow_run',
    repository: 'o/r',
    event: {
      repository: { default_branch: 'main' },
      workflow_run: { conclusion, head_branch: 'feature', event: 'pull_request', head_repository: { full_name: 'o/r' } },
    },
  });
  assert.equal(run('success'), true);
  assert.equal(run('failure'), false);
  assert.equal(run('cancelled'), false);
  assert.equal(evalCondition(cond, {
    event_name: 'pull_request_target',
    event: { pull_request: { draft: false } },
  }), true, 'gli altri trigger restano invariati');
});

test('review-quota-rescuer: il Follow-up drainer non e\' una sorgente (non libera slot di review)', () => {
  const block = triggerBlock(read('.github/workflows/review-quota-rescuer.yml'), 'workflow_run');
  assert.doesNotMatch(block, /\n {6}- Follow-up drainer/);
  assert.match(block, /\n {6}- Issue fix \(Codex Luna Max → PR\)\n/);
});

test('review-quota-rescuer: concurrency a livello di job, cosi\' un job saltato non sfratta la pending', () => {
  const src = read('.github/workflows/review-quota-rescuer.yml');
  assert.doesNotMatch(src, /^concurrency:/m);
  const job = src.slice(src.indexOf('\n  rescue:\n'));
  assert.match(job, /\n {4}concurrency:\n {6}group: review-quota-rescuer-\$\{\{ github\.event_name == 'workflow_run' && 'wr' \|\| 'scan' \}\}\n {6}cancel-in-progress: false\n/);
});

test('orphan-push-warn: push esclude main e i branch ledger dei bot', () => {
  const block = triggerBlock(read('.github/workflows/orphan-push-warn.yml'), 'push');
  assert.match(block, /branches-ignore: \[main, 'ledger\/\*\*', 'crawler-workflows-lockstep-\*'\]/);
  // Il push del fixer sul branch di una PR gia' mergiata e' il segnale (#523).
  assert.doesNotMatch(block, /fix\//);
});

test('pr-redcheck-fixer: la PR della run si cerca per commit, senza paginare le PR aperte', () => {
  const src = read('.github/workflows/pr-redcheck-fixer.yml');
  const start = src.indexOf("- name: PR azionabile, e il rosso e' ancora quello della HEAD?");
  const step = src.slice(start, src.indexOf('\n      - name:', start + 1));
  assert.match(step, /RUN_SHA: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.match(step, /gh api "repos\/\$REPO\/commits\/\$RUN_SHA\/pulls"/);
  assert.match(step, /select\(\.state==\\"open\\" and \.head\.ref==\\"\$RUN_BRANCH\\"\)/);
  assert.doesNotMatch(step, /pulls\?state=open/);
  // Lista illeggibile: rosso, non «nessuna PR».
  assert.match(step, /if ! PR_MATCHES=\$\(gh api[\s\S]+?\); then\n\s+echo "::error::Lista PR aperte illeggibile/);
});
