import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RECONCILIATION_WORKFLOWS = [
  { relative: '.github/workflows/reconcile-section-pages.yml', entryId: 'corpus-section-page-reconcile' },
  { relative: '.github/workflows/reconcile-article-shards.yml', entryId: 'corpus-article-shard-reconcile' },
];
const WORKFLOWS = [
  '.github/workflows/issue-triage-sweep.yml',
  '.github/workflows/close-recovered-failure-issues.yml',
  '.github/workflows/followup-drainer.yml',
  ...RECONCILIATION_WORKFLOWS.map(({ relative }) => relative),
];

function workflowDispatchBlock(source) {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => /^  workflow_dispatch:\s*(?:\{\})?\s*(?:#.*)?$/.test(line));
  assert.notEqual(start, -1, 'workflow_dispatch deve essere un trigger top-level');
  const block = [lines[start]];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && /^\S/.test(line)) break;
    if (line.trim() !== '' && /^  \S/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

test('i workflow che il loop clock del sito presuppone restano dispatchabili senza input obbligatori e senza cron nativo', () => {
  for (const relative of WORKFLOWS) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const dispatch = workflowDispatchBlock(source);
    assert.doesNotMatch(dispatch, /^\s+required:\s*true\s*$/m, `${relative}: input required=true`);
    assert.doesNotMatch(source, /^  schedule:/m, `${relative}: il clock esterno è l'unico scheduler`);
  }
});

// Il marcatore ha la forma che il dispatcher del sito invia e che il suo
// osservatore cerca (`functions/src/loopClockTable.js` nel repo del sito:
// input `loop_clock`, nome della run con `[loop-clock <voce>@<slot>]`). I due
// repo non possono importarsi: il legame sta in questo test e nel gemello del
// sito (`tests/loop-clock-dispatch.test.ts`), che fissa la stessa forma per i
// workflow di quel lato.
const LOOP_CLOCK_INPUT = 'loop_clock';
const LOOP_CLOCK_RUN_MARKER = '[loop-clock {0}]';

function dispatchInputBlock(dispatch, name) {
  const lines = dispatch.split('\n');
  const start = lines.findIndex((line) => line === `      ${name}:`);
  if (start === -1) return null;
  const block = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() !== '' && !/^ {8,}\S/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

function runNameLine(source) {
  return source.split('\n').find((line) => line.startsWith('run-name:')) ?? '';
}

function markerProblems(source) {
  const problems = [];
  const input = dispatchInputBlock(workflowDispatchBlock(source), LOOP_CLOCK_INPUT);
  // Un input non dichiarato fa rispondere 422 all'intero dispatch: il
  // workflow non parte affatto.
  if (input === null) problems.push(`input ${LOOP_CLOCK_INPUT} non dichiarato`);
  else {
    if (!/^\s+type:\s*string\s*$/m.test(input)) problems.push(`input ${LOOP_CLOCK_INPUT} non di tipo string`);
    if (!/^\s+required:\s*false\s*$/m.test(input)) problems.push(`input ${LOOP_CLOCK_INPUT} non facoltativo`);
  }
  // Senza il marcatore nel nome la run parte, ma per l'osservatore del sito
  // l'orologio risulta fermo su questa voce.
  const runName = runNameLine(source);
  if (!runName.includes(LOOP_CLOCK_RUN_MARKER)) problems.push('run-name senza il marcatore');
  if (!runName.includes(`inputs.${LOOP_CLOCK_INPUT}`)) problems.push('run-name non derivato dall\'input');
  if (!runName.includes("github.event_name == 'workflow_dispatch'")) problems.push('run-name non limitato ai dispatch');
  return problems;
}

test('i workflow mossi dal loop clock accettano il suo input e ne ricavano il nome della run', () => {
  for (const relative of WORKFLOWS) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    assert.deepEqual(markerProblems(source), [], relative);
  }
});

test('il controllo del marcatore riconosce un workflow che non lo porta', () => {
  const bare = [
    'name: Esempio',
    'on:',
    '  workflow_dispatch:',
    '    inputs:',
    '      dry_run:',
    '        required: false',
    '        type: boolean',
    'jobs: {}',
  ].join('\n');
  assert.deepEqual(markerProblems(bare), [
    `input ${LOOP_CLOCK_INPUT} non dichiarato`,
    'run-name senza il marcatore',
    'run-name non derivato dall\'input',
    'run-name non limitato ai dispatch',
  ]);

  const marked = [
    'name: Esempio',
    "run-name: ${{ github.event_name == 'workflow_dispatch' && inputs.loop_clock != '' && format('Esempio [loop-clock {0}]', inputs.loop_clock) || 'Esempio' }}",
    'on:',
    '  workflow_dispatch:',
    '    inputs:',
    '      loop_clock:',
    '        required: false',
    '        type: string',
    "        default: ''",
    'jobs: {}',
  ].join('\n');
  assert.deepEqual(markerProblems(marked), []);
  assert.deepEqual(markerProblems(marked.replace('type: string', 'type: boolean')), [
    `input ${LOOP_CLOCK_INPUT} non di tipo string`,
  ]);
});

test('reconcile-section-pages: il clock può riprovare il flip API senza sezioni da dispatchare', (t) => {
  const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/reconcile-section-pages.yml'), 'utf8');
  const dispatch = workflowDispatchBlock(workflow);
  // Valerie invia dry_run=false e retry_pending=true su ref main. La
  // riapertura di una coorte usa lo stesso opt-in senza il marcatore del clock.
  assert.match(dispatchInputBlock(dispatch, 'retry_pending'), /required: false\n\s+default: false\n\s+type: boolean/);
  assert.match(dispatchInputBlock(dispatch, 'dry_run'), /required: false\n\s+default: true\n\s+type: boolean/);

  const mode = workflow.match(/^      - name: Resolve backfill mode\n(?:(?!^      - ).*\n)*/m)?.[0] ?? '';
  assert.ok(mode);
  assert.match(mode, /RETRY_PENDING: \$\{\{ inputs\.retry_pending \}\}/);
  assert.match(mode, /DRY_RUN: \$\{\{ inputs\.dry_run \}\}/);
  assert.match(mode, /PENDING_EDGE_FLIP: \$\{\{ steps\.detect\.outputs\.pending_edge_flip \}\}/);
  const script = mode.split('        run: |\n')[1]?.replace(/^ {10}/gm, '');
  assert.ok(script);
  assert.doesNotMatch(script, /\$\{\{/);

  const dir = fs.mkdtempSync(path.join(tmpdir(), 'loop-clock-pending-flip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const output = path.join(dir, 'output');
  const cases = [
    ['clock o cohort retry', 'workflow_dispatch', 'false', 'true', 'true', 'true', 'true'],
    ['manuale senza opt-in', 'workflow_dispatch', 'false', 'false', 'true', 'false', 'true'],
    ['dry-run', 'workflow_dispatch', 'true', 'true', 'true', 'false', 'false'],
    ['input dry run mancante', 'workflow_dispatch', '', 'true', 'true', 'false', 'false'],
    ['flip non pendente', 'workflow_dispatch', 'false', 'true', 'false', 'false', 'true'],
    ['opt-in non ricevuto', 'workflow_dispatch', 'false', '', 'true', 'false', 'true'],
  ];
  for (const [label, event, dry, retry, pending, scheduleRetry, allow] of cases) {
    fs.writeFileSync(output, '');
    execFileSync('bash', ['-e', '-c', script], {
      env: {
        EVENT_NAME: event,
        DRY_RUN: dry,
        RETRY_PENDING: retry,
        PENDING_EDGE_FLIP: pending,
        GITHUB_OUTPUT: output,
      },
    });
    const result = fs.readFileSync(output, 'utf8');
    assert.match(result, new RegExp(`^schedule_retry=${scheduleRetry}$`, 'm'), label);
    assert.match(result, new RegExp(`^allow=${allow}$`, 'm'), label);
    assert.match(result, /^event_replay=false$/m, label);
  }

  const replay = workflow.match(/^      - name: Replay API after event-driven backfill readiness\n(?:(?!^      - ).*\n)*/m)?.[0] ?? '';
  assert.match(replay, /steps\.mode\.outputs\.event_replay == 'true' \|\| steps\.mode\.outputs\.schedule_retry == 'true'/);
  assert.match(replay, /steps\.child_artifact\.outputs\.verified == 'true'/);
  assert.match(replay, /steps\.detect\.outputs\.dispatch == '0'/);
  assert.match(replay, /steps\.detect\.outputs\.head_guard == 'true'/);
  const replayScript = replay.split('        run: |\n')[1]?.replace(/^ {10}/gm, '');
  assert.ok(replayScript);
  const sha = 'a'.repeat(40);
  const repository = 'consolatoliechtenstein-art/frontaliere-articles';
  const call = path.join(dir, 'api-call');
  fs.mkdirSync(path.join(dir, 'scripts/ci'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'scripts/ci/read-main-head.sh'), 'printf "%s\\n" "$SOURCE_COMMIT"\n');
  fs.writeFileSync(
    path.join(dir, 'scripts/ci/section-source-unaffected.sh'),
    '[[ "$1" == --bookkeeping-only && "$2" == "$SOURCE_COMMIT" && "$3" == "$SOURCE_COMMIT" ]]\n',
  );

  const probe = (report) => execFileSync('bash', ['-e', '-c', [
    'node() { [[ "$1" == scripts/reconcile-section-pages.mjs && "$2" == --out ]]; printf "%s" "$REPORT" > "$3"; }',
    'gh() { printf "%s\\n" "$@" > "$REPLAY_CALL"; }',
    replayScript,
  ].join('\n')], {
    cwd: dir,
    env: {
      RUNNER_TEMP: dir,
      SOURCE_COMMIT: sha,
      REPOSITORY: repository,
      CAP_INPUT: '3',
      REPLAY_CALL: call,
      REPORT: JSON.stringify(report),
    },
    encoding: 'utf8',
  });
  const complete = { sections: [], pendingEdgeFlip: true, counts: { dispatch: 0 } };
  probe({ ...complete, counts: { dispatch: 0, manifestUnknown: 1 } });
  assert.equal(fs.existsSync(call), false, 'una coorte non verificabile non avvia publish-api');
  probe({ ...complete, pendingEdgeFlip: false });
  assert.equal(fs.existsSync(call), false, 'il flip è già risolto');
  probe(complete);
  assert.deepEqual(fs.readFileSync(call, 'utf8').trim().split('\n'), [
    'workflow', 'run', 'publish-api.yml', '--repo', repository, '--ref', 'main', '-f', `source_commit=${sha}`,
  ]);
});

for (const { relative, entryId } of RECONCILIATION_WORKFLOWS) {
  const otherWorkflow = RECONCILIATION_WORKFLOWS.find((workflow) => workflow.entryId !== entryId);

  test(`${path.basename(relative)}: seleziona il ref prima del checkout`, (t) => {
    const workflow = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    const resolve = workflow.match(/^      - name: Resolve checkout ref\n(?:(?!^      - ).*\n)*/m)?.[0] ?? '';
    assert.match(resolve, /^        id: checkout_ref$/m);
    assert.match(resolve, /^        shell: bash$/m);
    const env = resolve.match(/^        env:\n(?:^ {10}.*\n)*/m)?.[0];
    assert.equal(env, [
      '        env:',
      '          EVENT_NAME: ${{ github.event_name }}',
      '          EVENT_REF: ${{ github.ref }}',
      '          EVENT_SHA: ${{ github.sha }}',
      '          LOOP_CLOCK: ${{ inputs.loop_clock }}',
      '',
    ].join('\n'));
    assert.ok(workflow.includes(resolve + '      - name: Checkout\n'));
    const script = resolve.split('        run: |\n')[1]?.replace(/^ {10}/gm, '');
    assert.ok(script);
    assert.doesNotMatch(script, /\$\{\{/);

    const dir = fs.mkdtempSync(path.join(tmpdir(), 'loop-clock-checkout-ref-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const output = path.join(dir, 'output');
    const sha = 'a'.repeat(40);
    const mainRef = 'refs/heads/main';
    const slot = '2026-11-21T08:09Z';
    const marker = `${entryId}@${slot}`;
    const otherMarker = `${otherWorkflow.entryId}@${slot}`;
    const cases = [
      ['schedule', 'refs/heads/other', '', mainRef],
      ['workflow_run', 'refs/heads/other', '', mainRef],
      ['workflow_dispatch', mainRef, '', sha],
      ['workflow_dispatch', mainRef, marker, mainRef],
      ['workflow_dispatch', 'refs/heads/other', marker, sha],
      ['workflow_dispatch', 'refs/heads/MAIN', marker, sha],
      ['workflow_dispatch', mainRef, otherMarker, sha],
      ['workflow_dispatch', mainRef, `corpus-shard-reconcile@${slot}`, sha],
      ['workflow_dispatch', mainRef, marker + ' ', sha],
      ['workflow_dispatch', mainRef, marker + '\n', sha],
      ['workflow_dispatch', mainRef, marker.replace('08:09', '8:09'), sha],
      ['workflow_dispatch', mainRef, marker.replace('T08', 't08'), sha],
    ];
    for (const [event, ref, clock, expected] of cases) {
      fs.writeFileSync(output, '');
      execFileSync('bash', ['-e', '-c', script], {
        env: {
          EVENT_NAME: event,
          EVENT_REF: ref,
          EVENT_SHA: sha,
          LOOP_CLOCK: clock,
          GITHUB_OUTPUT: output,
        },
      });
      assert.equal(fs.readFileSync(output, 'utf8'), `ref=${expected}\n`, JSON.stringify([event, ref, clock]));
    }
  });
}
