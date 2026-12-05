// Consegna del finalize Fast Publish al listener API (FAST_PUBLISH_API_HANDOFF).
// Scenari: interruttore spento identico a oggi, doppio risveglio con lo stesso
// nonce (un render, un push), salto del render a commit uguale o successivo,
// marker orfano segnalato, sezione consegnata non saltata dal listener,
// pending-probe invariato. Ogni scenario gira sul codice vero; rete, R2 e gh
// sono stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  API_HANDOFF_FILE,
  API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS,
  apiHandoffKey,
  apiHandoffNonce,
  apiHandoffRenderDecision,
  apiHandoffTarget,
  buildApiHandoffMarker,
  parseApiHandoffAllowlist,
  parseApiHandoffNonce,
  staleApiHandoffs,
} from '../../scripts/lib/fast-publish-api-handoff.mjs';
import { pageManifestErrors, pageManifestFromPages } from '../../scripts/lib/section-page-manifest.mjs';
import { decideApiHandoffDispatch, decideApiOnlyDispatch } from '../../scripts/ci/fast-publish-api-only-decision.mjs';
import { clearAfterRender, listenerDispatch, renderGate } from '../../scripts/ci/fast-publish-api-handoff.mjs';
import {
  apiHandoffContext,
  main as readinessMain,
  waitWithApiHandoff,
} from '../../scripts/ci/wait-fast-publish-api-readiness.mjs';
import { reportStaleApiHandoffs } from '../../scripts/reconcile-section-pages.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel) => readFileSync(path.join(repoRoot, rel), 'utf8');
const sectionWorkflow = read('.github/workflows/fast-publish-section.yml');

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);
// Storia lineare finta: A -> B -> C.
const ORDER = [A, B, C];
const isDescendant = (actual, expected) => ORDER.indexOf(actual) >= 0
  && ORDER.indexOf(expected) >= 0 && ORDER.indexOf(actual) >= ORDER.indexOf(expected);

const R2 = { R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's', R2_S3_ENDPOINT: 'e', R2_BUCKET: 'b' };

function withRoot(prefix, fn) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try { return fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

async function withRootAsync(prefix, fn) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  try { return await fn(root); } finally { rmSync(root, { recursive: true, force: true }); }
}

function writeExec(dir, name, body) {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`);
  chmodSync(file, 0o755);
}

function handoffEnv(root, extra = {}) {
  const output = path.join(root, 'output');
  if (!existsSync(output)) writeFileSync(output, '');
  return {
    ...R2,
    RUNNER_TEMP: root,
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ID: '4242',
    SECTION: 'canton-ti',
    EXPECTED_API_COMMIT: B,
    FAST_PUBLISH_API_HANDOFF: 'canton-ti',
    API_HANDOFF_TARGET: JSON.stringify({ section: 'canton-ti', ids: ['x-2'], bootstrap: false }),
    ...extra,
  };
}

/** R2 in memoria: marker e manifest pagine per sezione. */
function memoryR2() {
  const markers = new Map();
  const manifests = new Map();
  let uploads = 0;
  return {
    markers,
    manifests,
    get uploads() { return uploads; },
    fetchHandoff: async (section) => (markers.has(section)
      ? { state: 'ok', section, doc: structuredClone(markers.get(section)) }
      : { state: 'absent', section }),
    fetchManifest: async (section) => (manifests.has(section)
      ? { state: 'ok', doc: structuredClone(manifests.get(section)) }
      : { state: 'absent' }),
    write: (marker) => { markers.set(marker.section, structuredClone(marker)); return true; },
    clear: (section) => { markers.delete(section); return true; },
    release: (section, commit) => {
      uploads += 1;
      manifests.set(section, pageManifestFromPages({ section, commit, pages: [], phase: 'release' }));
    },
  };
}

// ───────── 1. interruttore spento: identico a oggi ─────────

test('spento: senza variabile, con lista vuota o senza la sezione nessun contesto di consegna', () => withRoot('fr1-off-', (root) => {
  for (const value of [undefined, '', '  ', 'canton-gr', 'canton-gr, canton-vs', 'ti']) {
    assert.equal(apiHandoffContext(handoffEnv(root, { FAST_PUBLISH_API_HANDOFF: value }), ['canton-ti']), null, String(value));
  }
  assert.ok(apiHandoffContext(handoffEnv(root, { FAST_PUBLISH_API_HANDOFF: 'canton-gr,canton-ti' }), ['canton-ti']));
  assert.ok(apiHandoffContext(handoffEnv(root, { FAST_PUBLISH_API_HANDOFF: 'canton-gr canton-ti' }), ['canton-ti']));
}));

test('spento: il main usa il tetto dello step e al timeout marca readiness_timeout senza marker ne file', async () => withRootAsync('fr1-off-main-', async (root) => {
  const env = handoffEnv(root, { FAST_PUBLISH_API_HANDOFF: '', FAST_PUBLISH_API_WAIT_MS: '600000' });
  let waitArgs = null;
  let handoffCalled = false;
  await assert.rejects(readinessMain(env, [], {
    waitImpl: async (args) => {
      waitArgs = args;
      throw new Error('esito=readiness-timeout: readiness API Fast Publish non verificata');
    },
    handoffImpl: async () => { handoffCalled = true; },
  }), /readiness-timeout/u);
  assert.equal(handoffCalled, false);
  assert.equal(waitArgs.waitMs, 600_000, 'il tetto di verifica dello step, invariato');
  assert.deepEqual(waitArgs.sections, ['canton-ti']);
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'readiness_timeout=true\n');
  assert.equal(existsSync(path.join(root, API_HANDOFF_FILE)), false);
}));

test('spento: senza FAST_PUBLISH_API_WAIT_MS il tetto e il default di main (25 minuti)', async () => withRootAsync('fr1-off-default-', async (root) => {
  let waitMs = null;
  await readinessMain(handoffEnv(root, { FAST_PUBLISH_API_HANDOFF: undefined }), [], {
    waitImpl: async (args) => { waitMs = args.waitMs; return { ready: true }; },
    handoffImpl: async () => assert.fail('consegna con interruttore spento'),
  });
  assert.equal(waitMs, 25 * 60 * 1000);
}));

test('spento: guardia run vive e recovery del finalize restano legate al solo readiness_timeout', () => {
  const guard = sectionWorkflow.slice(sectionWorkflow.indexOf('- name: Skip readiness recovery when the section already has a live run'));
  const guardIf = guard.match(/\n        if: (.*)\n/u)[1];
  assert.equal(guardIf, "always() && needs.resolve.outputs.dry != 'true' && (steps.wait_recovered_api.outputs.readiness_timeout == 'true' || steps.wait_slot_api.outputs.readiness_timeout == 'true')");
  assert.match(guard, /live-fast-publish-sections\.mjs --repo "\$REPOSITORY" --exclude-run "\$GITHUB_RUN_ID" --guard-section "\$SECTION"/u);
  const recovery = sectionWorkflow.slice(sectionWorkflow.indexOf('- name: Queue recovery after API readiness timeout'));
  assert.match(recovery.match(/\n        if: (.*)\n/u)[1], /readiness_timeout == 'true'\) && steps\.readiness_live_guard\.outputs\.skip != 'true'$/u);
  // Spento = comportamento di main: attesa fuori slot di 25 minuti, poi verifica
  // sotto slot di 10 (1 se l'attesa fuori slot e' gia' scaduta). La consegna non
  // tocca ne' il job await_api_release ne' i tetti degli step di verifica.
  const awaitJob = sectionWorkflow.slice(sectionWorkflow.indexOf('\n  await_api_release:\n'), sectionWorkflow.indexOf('\n  finalize:\n'));
  assert.match(awaitJob, /FAST_PUBLISH_API_WAIT_MS: '1500000'/u);
  assert.doesNotMatch(awaitJob, /HANDOFF/u);
  const verifyRecovered = sectionWorkflow.slice(sectionWorkflow.indexOf('id: wait_recovered_api'), sectionWorkflow.indexOf('id: wait_slot_api'));
  assert.match(verifyRecovered, /FAST_PUBLISH_API_WAIT_MS: '600000'\n        run: node scripts\/ci\/wait-fast-publish-api-readiness\.mjs/u);
  const verifySlot = sectionWorkflow.slice(sectionWorkflow.indexOf('id: wait_slot_api'), sectionWorkflow.indexOf('- name: Skip readiness recovery'));
  assert.match(verifySlot, /FAST_PUBLISH_API_WAIT_MS: \$\{\{ needs\.await_api_release\.outputs\.readiness_timeout == 'true' && '60000' \|\| '600000' \}\}\n        run: node scripts\/ci\/wait-fast-publish-api-readiness\.mjs/u);
  // Il ramo di restage e' riconosciuto dall'id dello step (GITHUB_ACTION).
  assert.match(sectionWorkflow, /id: wait_recovered_api\n/u);
  const finalize = sectionWorkflow.slice(sectionWorkflow.indexOf('\n  finalize:\n'));
  assert.match(finalize, /\n    env: [^\n]*\n      FAST_PUBLISH_API_HANDOFF: \$\{\{ vars\.FAST_PUBLISH_API_HANDOFF \}\}\n      API_HANDOFF_TARGET: \$\{\{ toJSON\(matrix\.target\) \}\}\n    steps:/u);
  assert.equal((sectionWorkflow.match(/vars\.FAST_PUBLISH_API_HANDOFF/gu) ?? []).length, 1, 'solo il finalize legge l interruttore');
});

/** Esegue l'inizio vero di fast-publish-section-render.sh con la CLI di consegna stubbata. */
function runRenderHead(root, { nonce = '', handoffFile = false, gate = 'render', dry = 'false' } = {}) {
  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, 'scripts/ci'), { recursive: true });
  const calls = path.join(root, 'cli.log');
  writeFileSync(path.join(repo, 'scripts/ci/fast-publish-api-handoff.mjs'), `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, process.argv[2] + '\\n');
if (process.argv[2] === 'render-gate') console.log(${JSON.stringify(gate)});
`);
  const output = path.join(root, 'output');
  writeFileSync(output, '');
  if (handoffFile) writeFileSync(path.join(root, API_HANDOFF_FILE), '{}');
  const result = spawnSync('bash', [path.join(repoRoot, 'scripts/ci/fast-publish-section-render.sh')], {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      RUNNER_TEMP: root,
      GITHUB_OUTPUT: output,
      SECTION: 'canton-ti',
      DISPATCH_NONCE: nonce,
      DRY: dry,
      ARTICLE_IDS_JSON: '[]',
      MISSING_PAGE_PATHS_JSON: '[]',
      KNOWN_MISSING_PAGE_PATHS_JSON: '[]',
      // SHA non valida: il render si ferma subito dopo il blocco di consegna.
      SOURCE_COMMIT: 'not-a-sha',
      SOURCE_MAIN_COMMIT: 'not-a-sha',
    },
  });
  return {
    result,
    calls: existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean) : [],
    output: readFileSync(output, 'utf8'),
  };
}

test('spento: il render di un nonce ordinario non chiama la CLI di consegna e prosegue', () => withRoot('fr1-render-off-', (root) => {
  for (const nonce of ['', 'api-only-1-canton-ti', 'readiness-recovery-g1-9-canton-ti']) {
    const { result, calls, output } = runRenderHead(root, { nonce });
    assert.equal(result.status, 1, 'prosegue fino alla validazione della sorgente');
    assert.match(result.stdout, /source_commit richiede una SHA completa|source_main_commit/u);
    assert.deepEqual(calls, []);
    assert.doesNotMatch(output, /api_handoff/u);
  }
}));

test('acceso: il finalize consegnato chiude il render verde senza toccare R2', () => withRoot('fr1-render-handed-', (root) => {
  const { result, calls, output } = runRenderHead(root, { handoffFile: true });
  assert.equal(result.status, 0, result.stderr + result.stdout);
  assert.equal(output, 'api_handoff=true\n');
  assert.deepEqual(calls, []);
}));

test('acceso: il risveglio salta il render su skip, altrimenti rende e non consuma il marker se il render fallisce', () => withRoot('fr1-render-wake-', (root) => {
  const nonce = apiHandoffNonce('canton-ti', B);
  const skipped = runRenderHead(root, { nonce, gate: 'skip' });
  assert.equal(skipped.result.status, 0);
  assert.equal(skipped.output, 'api_handoff_skipped=true\n');
  assert.deepEqual(skipped.calls, ['render-gate']);
  const failed = runRenderHead(path.join(root, 'r'), { nonce, gate: 'render' });
  assert.equal(failed.result.status, 1, 'l esito del render resta quello del render');
  assert.deepEqual(failed.calls, ['render-gate'], 'nessun clear dopo un render fallito');
  const dry = runRenderHead(path.join(root, 'd'), { nonce, dry: 'true' });
  assert.deepEqual(dry.calls, [], 'un dry-run non consulta ne consuma la consegna');
}));

test('acceso: il marker si consuma solo dopo un render produttivo dello step', () => withRoot('fr1-render-trap-', (root) => {
  const source = read('scripts/ci/fast-publish-section-render.sh');
  const start = source.indexOf('# Consegna al listener API');
  const end = source.indexOf('  trap api_handoff_clear EXIT\nfi\n') + '  trap api_handoff_clear EXIT\nfi\n'.length;
  assert.ok(start > 0 && end > start, 'blocco di consegna in testa al render');
  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, 'scripts/ci'), { recursive: true });
  const calls = path.join(root, 'cli.log');
  writeFileSync(path.join(repo, 'scripts/ci/fast-publish-api-handoff.mjs'), `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(calls)}, process.argv[2] + '\\n');
if (process.argv[2] === 'render-gate') console.log('render');
`);
  const cases = [
    ['render produttivo', 'echo rendered_head=deadbeef >> "$GITHUB_OUTPUT"; exit 0', true],
    ['render ceduto alla run latest', 'echo rendered_head=deadbeef >> "$GITHUB_OUTPUT"; echo stale_handoff=true >> "$GITHUB_OUTPUT"; exit 0', false],
    ['dry-run senza HEAD produttiva', 'exit 0', false],
    ['render fallito', 'echo rendered_head=deadbeef >> "$GITHUB_OUTPUT"; exit 1', false],
  ];
  for (const [name, tail, cleared] of cases) {
    rmSync(calls, { force: true });
    const output = path.join(root, 'output');
    writeFileSync(output, '');
    const result = spawnSync('bash', ['-c', `set -euo pipefail\n${source.slice(start, end)}\n${tail}\n`], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, RUNNER_TEMP: root, GITHUB_OUTPUT: output, SECTION: 'canton-ti', DISPATCH_NONCE: apiHandoffNonce('canton-ti', B), DRY: 'false' },
    });
    assert.equal(result.status, tail.endsWith('exit 1') ? 1 : 0, `${name}: l esito resta quello del render`);
    const seen = readFileSync(calls, 'utf8').trim().split('\n');
    assert.deepEqual(seen, cleared ? ['render-gate', 'clear-after-render'] : ['render-gate'], name);
  }
}));

// ───────── consegna dal finalize ─────────

test('acceso: dopo l attesa breve scrive il marker, libera lo slot e non arma la recovery', async () => withRootAsync('fr1-handoff-', async (root) => {
  const env = handoffEnv(root);
  const context = apiHandoffContext(env, ['canton-ti']);
  const r2 = memoryR2();
  r2.markers.set('canton-ti', buildApiHandoffMarker({
    section: 'canton-ti', apiCommit: A, runId: '1', target: { ids: ['x-1'] }, now: Date.parse('2026-12-05T10:00:00Z'),
  }));
  let clock = Date.parse('2026-12-05T11:00:00Z');
  const result = await waitWithApiHandoff({
    context,
    expectedCommit: B,
    waitMs: 90 * 60 * 1000,
    handoffWaitMs: 3 * 60 * 1000,
    retryDelayMs: 30_000,
    reconcileImpl: async () => ({ skipped: null, apiCommit: A, edgeCommit: A }),
    isDescendant,
    fetchHandoffImpl: r2.fetchHandoff,
    writeHandoffImpl: r2.write,
    clearHandoffImpl: r2.clear,
    sleepImpl: async (ms) => { clock += ms; },
    now: () => clock,
    log: () => {},
  });
  assert.equal(result.handoff, true);
  assert.ok(clock - Date.parse('2026-12-05T11:00:00Z') <= 3 * 60 * 1000, 'slot tenuto al massimo 3 minuti');
  const marker = r2.markers.get('canton-ti');
  assert.equal(marker.apiCommit, B);
  assert.equal(marker.createdAt, '2026-12-05T10:00:00.000Z', 'l eta conta dalla consegna non consumata piu vecchia');
  assert.deepEqual(marker.target.ids, ['x-1', 'x-2'], 'la consegna precedente non perde i suoi articoli');
  assert.deepEqual(marker.runs, ['1', '4242']);
  assert.equal(readFileSync(env.GITHUB_OUTPUT, 'utf8'), 'api_handoff=true\n');
  assert.equal(JSON.parse(readFileSync(path.join(root, API_HANDOFF_FILE), 'utf8')).apiCommit, B);
}));

test('acceso: con l attesa fuori slot gia scaduta la verifica da 60 s consegna entro 60 s', async () => withRootAsync('fr1-handoff-short-', async (root) => {
  const env = handoffEnv(root, { FAST_PUBLISH_API_WAIT_MS: '60000' });
  const r2 = memoryR2();
  let clock = 0;
  let handoff = null;
  await readinessMain(env, [], {
    waitImpl: async () => assert.fail('a interruttore acceso decide la consegna'),
    handoffImpl: (args) => waitWithApiHandoff({
      ...args,
      reconcileImpl: async () => ({ skipped: null, apiCommit: A, edgeCommit: A }),
      isDescendant,
      fetchHandoffImpl: r2.fetchHandoff,
      writeHandoffImpl: r2.write,
      clearHandoffImpl: r2.clear,
      sleepImpl: async (ms) => { clock += ms; },
      now: () => clock,
      log: () => {},
    }).then((result) => { handoff = result; return result; }),
  });
  assert.equal(handoff.handoff, true);
  assert.ok(clock <= 60_000, `slot tenuto ${clock} ms`);
  assert.equal(r2.markers.get('canton-ti').apiCommit, B);
}));

test('acceso: se la release e gia servita dopo il marker il finalize resta e aspetta come oggi', async () => withRootAsync('fr1-race-', async (root) => {
  const context = apiHandoffContext(handoffEnv(root), ['canton-ti']);
  const r2 = memoryR2();
  let probes = 0;
  let clock = 0;
  const result = await waitWithApiHandoff({
    context,
    expectedCommit: B,
    waitMs: 90 * 60 * 1000,
    handoffWaitMs: 60_000,
    retryDelayMs: 30_000,
    // Le prime osservazioni non vedono la release; la rilettura dopo il marker si'.
    reconcileImpl: async () => {
      probes += 1;
      return probes <= 2
        ? { skipped: null, apiCommit: A, edgeCommit: A }
        : { skipped: null, apiCommit: B, edgeCommit: B, pendingEdgeFlip: false, sectionStatuses: { 'canton-ti': 'draft' } };
    },
    isDescendant,
    fetchHandoffImpl: r2.fetchHandoff,
    writeHandoffImpl: r2.write,
    clearHandoffImpl: r2.clear,
    sleepImpl: async (ms) => { clock += ms; },
    now: () => clock,
    log: () => {},
  });
  assert.equal(result.ready, true);
  assert.equal(r2.markers.has('canton-ti'), false, 'marker ritirato: il render lo fa questo finalize');
  assert.equal(existsSync(path.join(root, API_HANDOFF_FILE)), false);
  assert.equal(readFileSync(context.outputFile, 'utf8'), '');
}));

test('acceso: marker precedente illeggibile o PUT non confermato ricadono nell attesa normale', async () => withRootAsync('fr1-fallback-', async (root) => {
  const context = apiHandoffContext(handoffEnv(root), ['canton-ti']);
  for (const [name, overrides] of [
    ['marker illeggibile', { fetchHandoffImpl: async () => ({ state: 'unknown', reason: 'HTTP 503' }), writeHandoffImpl: () => assert.fail('nessun PUT') }],
    ['PUT non confermato', { fetchHandoffImpl: async () => ({ state: 'absent' }), writeHandoffImpl: () => false }],
  ]) {
    let clock = 0;
    await assert.rejects(waitWithApiHandoff({
      context,
      expectedCommit: B,
      waitMs: 10 * 60 * 1000,
      handoffWaitMs: 60_000,
      retryDelayMs: 30_000,
      reconcileImpl: async () => ({ skipped: null, apiCommit: A, edgeCommit: A }),
      isDescendant,
      clearHandoffImpl: () => true,
      sleepImpl: async (ms) => { clock += ms; },
      now: () => clock,
      log: () => {},
      ...overrides,
    }), /esito=readiness-timeout/u, name);
    assert.ok(clock >= 10 * 60 * 1000 - 30_000, `${name}: attesa piena`);
    assert.equal(existsSync(path.join(root, API_HANDOFF_FILE)), false, name);
  }
}));

test('acceso: il risveglio, i target di cleanup e i dry-run senza R2 non consegnano', () => withRoot('fr1-ctx-', (root) => {
  const event = path.join(root, 'event.json');
  writeFileSync(event, JSON.stringify({ inputs: { dispatch_nonce: apiHandoffNonce('canton-ti', B) } }));
  assert.equal(apiHandoffContext(handoffEnv(root, { GITHUB_EVENT_PATH: event }), ['canton-ti']), null);
  writeFileSync(event, JSON.stringify({ inputs: { dispatch_nonce: 'api-only-1-canton-ti' } }));
  assert.ok(apiHandoffContext(handoffEnv(root, { GITHUB_EVENT_PATH: event }), ['canton-ti']));
  writeFileSync(event, '{');
  assert.equal(apiHandoffContext(handoffEnv(root, { GITHUB_EVENT_PATH: event }), ['canton-ti']), null, 'evento illeggibile: niente consegna');
  assert.equal(apiHandoffContext(handoffEnv(root, {
    API_HANDOFF_TARGET: JSON.stringify({ section: 'canton-ti', cleanupInactiveSurface: true }),
  }), ['canton-ti']), null);
  assert.equal(apiHandoffContext(handoffEnv(root, { R2_BUCKET: '' }), ['canton-ti']), null);
  assert.equal(apiHandoffContext(handoffEnv(root), ['canton-ti', 'canton-gr']), null);
  const restage = apiHandoffContext(handoffEnv(root, { GITHUB_ACTION: 'wait_recovered_api' }), ['canton-ti']);
  assert.deepEqual(restage.target, apiHandoffTarget({}, { rebootstrap: true }));
  assert.equal(restage.target.bootstrap, true);
}));

// ───────── 2. idempotenza: doppio risveglio, un render e un push ─────────

test('doppio dispatch con lo stesso nonce: un solo render e un solo push, poi il marker e consumato', async () => {
  const r2 = memoryR2();
  r2.markers.set('canton-ti', buildApiHandoffMarker({ section: 'canton-ti', apiCommit: B, runId: '1', target: { ids: ['x-2'] } }));
  // Due listener (o un retry) vedono lo stesso marker: stesso nonce deterministico.
  const dispatched = [];
  for (let i = 0; i < 2; i += 1) {
    await listenerDispatch({ FAST_PUBLISH_API_HANDOFF: 'canton-ti', REPO: 'o/r', GITHUB_RUN_ID: String(i) }, {
      fetchHandoffImpl: r2.fetchHandoff,
      releaseCommitImpl: async () => B,
      liveSectionsImpl: () => [],
      dispatchImpl: (_repo, target) => dispatched.push(target.nonce),
      isDescendant,
    });
  }
  assert.deepEqual(dispatched, [apiHandoffNonce('canton-ti', B), apiHandoffNonce('canton-ti', B)]);
  // Il lane queue:single serializza i due risvegli.
  let renders = 0;
  for (const nonce of dispatched) {
    const env = { SECTION: 'canton-ti', DISPATCH_NONCE: nonce, API_RELEASE_COMMIT: B };
    const decision = await renderGate(env, { fetchHandoffImpl: r2.fetchHandoff, fetchPageManifestImpl: r2.fetchManifest, isDescendant });
    if (!decision.render) continue;
    renders += 1;
    r2.release('canton-ti', B);
    await clearAfterRender(env, { fetchHandoffImpl: r2.fetchHandoff, clearHandoffImpl: r2.clear });
  }
  assert.equal(renders, 1);
  assert.equal(r2.uploads, 1);
  assert.equal(r2.markers.has('canton-ti'), false);
});

test('il clear dopo il render non cancella un marker unito su un commit piu recente', async () => {
  const r2 = memoryR2();
  r2.markers.set('canton-ti', buildApiHandoffMarker({ section: 'canton-ti', apiCommit: C, runId: '2', target: {} }));
  const result = await clearAfterRender({ SECTION: 'canton-ti', DISPATCH_NONCE: apiHandoffNonce('canton-ti', B) }, {
    fetchHandoffImpl: r2.fetchHandoff, clearHandoffImpl: r2.clear,
  });
  assert.equal(result.cleared, false);
  assert.equal(r2.markers.get('canton-ti').apiCommit, C);
});

// ───────── 3. salto del render a commit uguale o successivo ─────────

test('il risveglio salta solo su un manifest in fase release a quel commit o oltre', () => {
  const manifest = (commit, phase) => ({ state: 'ok', doc: pageManifestFromPages({ section: 'canton-ti', commit, pages: [], phase }) });
  const absent = { state: 'absent' };
  const decide = (marker, pageManifest) => apiHandoffRenderDecision({ apiCommit: B, marker, pageManifest, isDescendant }).render;
  assert.equal(decide(absent, manifest(B, 'release')), false, 'stesso commit');
  assert.equal(decide(absent, manifest(C, 'release')), false, 'commit successivo');
  assert.equal(decide(absent, manifest(A, 'release')), true, 'commit precedente');
  assert.equal(decide(absent, manifest(C, 'checkpoint')), true, 'un checkpoint non e una release');
  assert.equal(decide(absent, manifest(C, undefined)), true, 'manifest senza fase');
  assert.equal(decide(absent, { state: 'unknown', reason: 'HTTP 500' }), true);
  assert.equal(decide({ state: 'unknown', reason: 'HTTP 500' }, manifest(C, 'release')), true);
  const sameCommit = { state: 'ok', doc: buildApiHandoffMarker({ section: 'canton-ti', apiCommit: B, runId: '1', target: {} }) };
  assert.equal(decide(sameCommit, manifest(C, 'release')), true, 'consegna non consumata: un altro target ha rilasciato');
  const newer = { state: 'ok', doc: buildApiHandoffMarker({ section: 'canton-ti', apiCommit: C, runId: '1', target: {} }) };
  assert.equal(decide(newer, manifest(B, 'release')), false, 'il marker unito appartiene al risveglio piu recente');
});

test('il renderer scrive checkpoint e release con la fase esplicita', () => {
  const publisher = read('scripts/publish-section-pages.mjs');
  assert.equal((publisher.match(/phase: 'release'/gu) ?? []).length, 2, 'release normale e cleanup');
  assert.equal((publisher.match(/phase: 'checkpoint'/gu) ?? []).length, 1, 'checkpoint di migrazione');
  assert.equal(pageManifestFromPages({ section: 'canton-ti', commit: B, pages: [], phase: 'release' }).phase, 'release');
  assert.equal('phase' in pageManifestFromPages({ section: 'canton-ti', commit: B, pages: [] }), false);
  assert.throws(() => pageManifestFromPages({ section: 'canton-ti', commit: B, pages: [], phase: 'stage' }), /fase/u);
  assert.deepEqual(pageManifestErrors({ ...pageManifestFromPages({ section: 'canton-ti', commit: B, pages: [] }), phase: 'boh' }), ['fase boh inattesa']);
});

// ───────── 4. marker orfano segnalato ─────────

test('il reconcile segnala i marker vecchi senza run viva e solo quelli', async () => {
  const now = Date.parse('2026-12-05T15:00:00Z');
  const marker = (section, createdAt) => ({
    state: 'ok', section, doc: { ...buildApiHandoffMarker({ section, apiCommit: B, runId: '7', target: {} }), createdAt },
  });
  const markers = {
    'canton-ti': marker('canton-ti', '2026-12-05T11:00:00Z'),
    'canton-gr': marker('canton-gr', '2026-12-05T11:00:00Z'),
    'canton-vs': marker('canton-vs', '2026-12-05T14:30:00Z'),
    'canton-zh': { state: 'absent', section: 'canton-zh' },
    'canton-be': { state: 'unknown', section: 'canton-be', reason: 'HTTP 503' },
  };
  const lines = [];
  const stale = await reportStaleApiHandoffs({
    sections: Object.keys(markers),
    fetchHandoffImpl: async (section) => markers[section],
    liveSectionsImpl: () => ['canton-gr'],
    now,
    log: (line) => lines.push(line),
  });
  assert.deepEqual(stale.map((entry) => entry.section), ['canton-ti']);
  assert.equal(stale[0].ageMinutes, 240);
  assert.deepEqual(stale[0].runs, ['7']);
  assert.ok(lines.some((line) => /::warning::.*canton-ti non consumata da 240 min/u.test(line)));
  assert.ok(lines.some((line) => /::warning::.*canton-be non verificabile/u.test(line)));
  // Run vive illeggibili: il marker vecchio si segnala comunque.
  const unreadable = await reportStaleApiHandoffs({
    sections: ['canton-gr'], fetchHandoffImpl: async (section) => markers[section],
    liveSectionsImpl: () => { throw new Error('gh 502'); }, now, log: () => {},
  });
  assert.deepEqual(unreadable.map((entry) => entry.section), ['canton-gr']);
  assert.deepEqual(staleApiHandoffs({ markers: [], now }), []);
});

// ───────── 5. sezione consegnata non saltata dal listener ─────────

test('la release di un push Fast salta il fan-out API-only ma riattiva la sezione consegnata', () => {
  const markers = [
    { state: 'ok', section: 'canton-ti', doc: buildApiHandoffMarker({ section: 'canton-ti', apiCommit: B, runId: '1', target: { ids: ['x-2'] } }) },
    { state: 'ok', section: 'canton-gr', doc: buildApiHandoffMarker({ section: 'canton-gr', apiCommit: B, runId: '1', target: {} }) },
    { state: 'ok', section: 'canton-vs', doc: buildApiHandoffMarker({ section: 'canton-vs', apiCommit: C, runId: '1', target: {} }) },
    { state: 'ok', section: 'canton-zh', doc: buildApiHandoffMarker({ section: 'canton-zh', apiCommit: B, runId: '1', target: {} }) },
  ];
  assert.deepEqual(decideApiOnlyDispatch({ markedFastPublishRange: true, reconciliationTargets: [] }),
    { skip: true, reason: 'direct-fast-publish-marker', targets: [] });
  const decision = decideApiHandoffDispatch({
    allowlist: ['canton-ti', 'canton-gr', 'canton-vs'],
    markers,
    releaseCommit: B,
    liveSections: ['canton-gr'],
    isDescendant,
  });
  assert.deepEqual(decision.targets, [{
    section: 'canton-ti', apiCommit: B, nonce: apiHandoffNonce('canton-ti', B), target: markers[0].doc.target,
  }]);
  assert.deepEqual(decision.skipped.map((entry) => entry.section), ['canton-gr', 'canton-vs'], 'run viva, release indietro; canton-zh fuori allowlist');
  assert.equal(parseApiHandoffNonce(decision.targets[0].nonce).apiCommit, B);
  assert.deepEqual([...parseApiHandoffAllowlist('canton-ti,,canton-gr  bogus canton-')], ['canton-ti', 'canton-gr']);
});

test('il dispatch del risveglio pinna la release e riproduce il target consegnato', async () => {
  const r2 = memoryR2();
  r2.markers.set('canton-ti', buildApiHandoffMarker({ section: 'canton-ti', apiCommit: B, runId: '1', target: { ids: ['x-2'], missingPagePaths: ['/p/'] } }));
  const calls = [];
  const result = await listenerDispatch({ FAST_PUBLISH_API_HANDOFF: 'canton-ti canton-gr', REPO: 'o/r', GITHUB_RUN_ID: '9' }, {
    fetchHandoffImpl: r2.fetchHandoff,
    releaseCommitImpl: async () => C,
    liveSectionsImpl: () => [],
    dispatchImpl: (repo, target, cohort) => calls.push({ repo, target, cohort }),
    isDescendant,
  });
  assert.deepEqual(result.dispatched, ['canton-ti']);
  assert.equal(calls[0].repo, 'o/r');
  assert.equal(calls[0].cohort, 'api-handoff-9-n1');
  assert.equal(calls[0].target.apiCommit, B, 'la release consegnata, non la HEAD del listener');
  assert.deepEqual(calls[0].target.target.ids, ['x-2']);
  // Lettura delle run vive fallita: fail-closed, il marker resta.
  const closed = await listenerDispatch({ FAST_PUBLISH_API_HANDOFF: 'canton-ti', REPO: 'o/r' }, {
    fetchHandoffImpl: r2.fetchHandoff,
    releaseCommitImpl: async () => B,
    liveSectionsImpl: () => { throw new Error('gh 502'); },
    dispatchImpl: () => assert.fail('nessun dispatch senza la guardia'),
    isDescendant,
  });
  assert.deepEqual(closed.dispatched, []);
});

/** Il listener vero in un repo temporaneo, con piano e CLI di consegna stubbati. */
function runListener(root, { handoff, marked }) {
  const repo = path.join(root, 'repo');
  const bin = path.join(root, 'bin');
  mkdirSync(path.join(repo, 'scripts/ci'), { recursive: true });
  mkdirSync(bin, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'a@b.c');
  git('config', 'user.name', 'n');
  writeFileSync(path.join(repo, 'f'), '1');
  git('add', 'f');
  git('commit', '-qm', 'one');
  const head = git('rev-parse', 'HEAD');
  const log = path.join(root, 'calls.log');
  copyFileSync(path.join(repoRoot, 'scripts/ci/fast-publish-api-only-decision.mjs'), path.join(repo, 'scripts/ci/fast-publish-api-only-decision.mjs'));
  writeFileSync(path.join(repo, 'scripts/ci/resolve-workflow-run-push-range.mjs'), `process.exit(${marked ? 0 : 1});\n`);
  writeFileSync(path.join(repo, 'scripts/ci/fast-publish-api-handoff.mjs'), `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, 'handoff ' + process.argv[2] + ' ' + process.env.REPO + '\\n');
`);
  writeFileSync(path.join(repo, 'scripts/ci/fast-publish-section.mjs'), `
import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(log)}, 'plan ' + process.argv[2] + '\\n');
if (process.argv[2] === 'r2-edge-release-commit') console.log(${JSON.stringify(head)});
else console.log('[]');
`);
  writeExec(bin, 'gh', `echo "$*" >> ${JSON.stringify(path.join(root, 'gh.log'))}`);
  const output = path.join(root, 'output');
  writeFileSync(output, '');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GITHUB_OUTPUT: output,
    GITHUB_RUN_ID: '777',
    REPO: 'owner/repo',
    WORKFLOW_RUN_EVENT: 'workflow_dispatch',
    WORKFLOW_RUN_HEAD_SHA: head,
    WORKFLOW_RUN_DISPLAY_TITLE: 'Publish article data API',
    GH_TOKEN: 'x',
  };
  delete env.FAST_PUBLISH_API_HANDOFF;
  if (handoff !== undefined) env.FAST_PUBLISH_API_HANDOFF = handoff;
  const result = spawnSync('bash', [path.join(repoRoot, 'scripts/ci/fast-publish-api-only-listener.sh')], { cwd: repo, encoding: 'utf8', env });
  return { result, calls: existsSync(log) ? readFileSync(log, 'utf8') : '', output: readFileSync(output, 'utf8') };
}

test('il listener vero riattiva le consegne prima dello skip marcato, e solo a interruttore acceso', () => withRoot('fr1-listener-', (root) => {
  const on = runListener(path.join(root, 'on'), { handoff: 'canton-ti', marked: true });
  assert.equal(on.result.status, 0, on.result.stderr + on.result.stdout);
  assert.equal(on.calls, 'handoff listener-dispatch owner/repo\n', 'consegne lette, poi lo skip marcato di sempre');
  assert.match(on.output, /dispatch_count=0/u);
  for (const handoff of [undefined, '']) {
    const off = runListener(path.join(root, `off-${handoff ?? 'unset'}`), { handoff, marked: true });
    assert.equal(off.result.status, 0, off.result.stderr + off.result.stdout);
    assert.equal(off.calls, '', 'spento: il listener non legge nulla, come oggi');
  }
}));

test('il nonce del listener ha la forma della libreria', () => {
  const decision = decideApiHandoffDispatch({
    allowlist: ['canton-ti'],
    markers: [{ state: 'ok', section: 'canton-ti', doc: buildApiHandoffMarker({ section: 'canton-ti', apiCommit: B, runId: '1', target: {} }) }],
    releaseCommit: B,
  });
  assert.equal(decision.targets[0].nonce, apiHandoffNonce('canton-ti', B));
  assert.equal(apiHandoffKey('canton-ti'), 'edge/sections/_api-handoffs/canton-ti.json', 'dentro l allowlist di delete-cdn-file.sh');
  assert.match(read('scripts/lib/delete-cdn-file.sh'), /\^edge\/sections\/\[a-z0-9\/\._-\]\+\$/u);
});

// ───────── 6. pending-probe invariato ─────────

function runProbe(root, env) {
  const bin = path.join(root, 'bin');
  const fix = path.join(root, 'fix');
  mkdirSync(bin, { recursive: true });
  mkdirSync(fix, { recursive: true });
  const runs = [{ id: 200, status: 'in_progress', conclusion: null, updated_at: '2026-12-05T10:30:00Z' }];
  writeFileSync(path.join(fix, 'runs.json'), JSON.stringify({ total_count: runs.length, workflow_runs: runs }));
  writeFileSync(path.join(fix, 'run-100.json'), JSON.stringify({ id: 100, run_started_at: '2026-12-05T10:00:00Z' }));
  writeFileSync(path.join(fix, 'jobs-200.json'), JSON.stringify({ total_count: 1, jobs: [{ name: 'finalize (canton-ti)', status: 'queued', conclusion: null }] }));
  writeExec(bin, 'gh', `
fix="${fix}"
all="$*"
case "$all" in
  *workflows/fast-publish-section.yml/runs*) f="$fix/runs.json" ;;
  *runs/*/jobs*) id="\${all#*runs/}"; id="\${id%%/jobs*}"; f="$fix/jobs-$id.json" ;;
  *actions/runs/*) id="\${all#*actions/runs/}"; id="\${id%% *}"; f="$fix/run-$id.json" ;;
  *) exit 1 ;;
esac
[ -f "$f" ] || exit 1
cat "$f"
`);
  return spawnSync('bash', [path.join(repoRoot, 'scripts/ci/fast-publish-section-pending-probe.sh')], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      REPO: 'owner/repo',
      CURRENT_RUN_ID: '100',
      SECTION: 'canton-ti',
      PENDING_PROBE_RETRY_DELAY: '0',
      ...env,
    },
  });
}

test('pending-probe invariato: stesso verdetto con e senza interruttore, nessun riferimento alla consegna', () => withRoot('fr1-probe-', (root) => {
  const off = runProbe(path.join(root, 'off'), {});
  const on = runProbe(path.join(root, 'on'), {
    FAST_PUBLISH_API_HANDOFF: 'canton-ti',
    API_HANDOFF_TARGET: JSON.stringify({ section: 'canton-ti', ids: [] }),
    DISPATCH_NONCE: apiHandoffNonce('canton-ti', B),
  });
  assert.equal(off.status, 0, off.stderr);
  assert.equal(off.stdout, 'false\n', 'un finalize pending di push non si esclude');
  assert.equal(on.stdout, off.stdout);
  assert.equal(on.status, off.status);
  assert.doesNotMatch(read('scripts/ci/fast-publish-section-pending-probe.sh'), /handoff|HANDOFF/u);
  assert.doesNotMatch(read('scripts/ci/live-fast-publish-sections.mjs'), /handoff|HANDOFF/u);
}));

test('run vive: la finestra di lettura supera la catena piu lunga di job del workflow e passa a entrambi i lettori', () => {
  // Rilievo di review: con il default di 6 ore un finalize lungo (stage e
  // finalize hanno 360 minuti ciascuno) sparisce e il dispatch sostituisce il pending.
  const jobs = {};
  let job = null;
  for (const line of sectionWorkflow.split('\n')) {
    const name = line.match(/^  ([a-z_]+):$/u);
    if (name) job = name[1];
    const timeout = line.match(/^    timeout-minutes: (\d+)$/u);
    if (timeout && job) jobs[job] = Number(timeout[1]);
  }
  const chain = ['resolve', 'stage', 'coordinate_api_release', 'await_api_release', 'finalize'];
  for (const name of chain) assert.ok(Number.isFinite(jobs[name]), `timeout del job ${name}`);
  const longestMinutes = chain.reduce((sum, name) => sum + jobs[name], 0);
  assert.ok(
    API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS * 60 >= 2 * longestMinutes,
    `finestra ${API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS} h contro ${longestMinutes} min di catena (piu un pending dietro)`,
  );
  for (const file of ['scripts/ci/fast-publish-api-handoff.mjs', 'scripts/reconcile-section-pages.mjs']) {
    assert.match(read(file), /'--max-age-hours', String\(API_HANDOFF_LIVE_RUNS_MAX_AGE_HOURS\)/u, file);
  }
});

test('reconcile: senza GH_TOKEN o REPOSITORY le run vive risultano illeggibili, non assenti', async () => {
  const lines = [];
  const saved = { GH_TOKEN: process.env.GH_TOKEN, REPOSITORY: process.env.REPOSITORY };
  delete process.env.GH_TOKEN;
  delete process.env.REPOSITORY;
  try {
    await reportStaleApiHandoffs({
      sections: ['canton-ti'],
      fetchHandoffImpl: async (section) => ({ section, state: 'ok', doc: { section, apiCommit: A, createdAt: new Date(0).toISOString(), runs: ['1'] } }),
      now: 10 * 3_600_000,
      log: (line) => lines.push(line),
    });
  } finally {
    for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  assert.ok(lines.some((line) => /run vive non leggibili \(GH_TOKEN o REPOSITORY mancanti\)/u.test(line)), lines.join('\n'));
});

