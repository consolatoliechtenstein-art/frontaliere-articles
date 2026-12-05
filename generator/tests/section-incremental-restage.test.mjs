/**
 * Restage incrementale delle sezioni cantonali (decisione del proprietario,
 * 2026-12-05): un push normale ripubblica solo le pagine toccate; il
 * full-section resta per rebootstrap, prima pubblicazione e passaggio
 * notturno; un controllo di completezza sul manifest riporta al full-section
 * se manca anche una sola pagina attesa.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  r2FinalizeIsIncrementalPush,
  r2FinalizeIsTargetedDispatch,
  r2IncrementalPushFacts,
} from '../../scripts/ci/fast-publish-section.mjs';
import {
  main as completenessMain,
  manifestCompleteness,
  missingManifestArticlePages,
} from '../../scripts/ci/section-manifest-completeness.mjs';
import {
  main as nightlyMain,
  nightlyAttempts,
  nightlyNonce,
  planNightlyFull,
} from '../../scripts/ci/section-nightly-full.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WORKFLOW = read('.github/workflows/fast-publish-section.yml');
const RESOLVE = read('scripts/ci/fast-publish-section-resolve.sh');
const RENDER = read('scripts/ci/fast-publish-section-render.sh');
const PROBE_PATH = path.join(ROOT, 'scripts/ci/fast-publish-section-pending-probe.sh');

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);

// ───────── decisione: quando un push e' incrementale ─────────

test('un push senza stage, senza input API e senza attesa differita e\' incrementale', () => {
  const base = { eventName: 'push', apiDataChanged: false };
  assert.equal(r2FinalizeIsIncrementalPush(base), true);
  assert.equal(r2FinalizeIsIncrementalPush({ ...base, stageStaged: true }), false, 'stage artifact: percorso invariato');
  assert.equal(r2FinalizeIsIncrementalPush({ ...base, stageAny: true }), false, 'push con stage: percorso invariato');
  assert.equal(r2FinalizeIsIncrementalPush({ ...base, deferApiWait: true }), false);
  assert.equal(r2FinalizeIsIncrementalPush({ ...base, cleanup: true }), false);
  assert.equal(r2FinalizeIsIncrementalPush({ ...base, apiReleaseCommit: true }), false);
  assert.equal(r2FinalizeIsIncrementalPush({ ...base, apiDataChanged: true }), false, 'input API: lo stage e il finalize full restano');
  assert.equal(r2FinalizeIsIncrementalPush({ eventName: 'push' }), false, 'sconosciuto = full-section');
  for (const eventName of ['workflow_dispatch', 'workflow_run', 'schedule', '']) {
    assert.equal(r2FinalizeIsIncrementalPush({ ...base, eventName }), false, eventName);
  }
});

test('la funzione dei dispatch mirati non cambia: un push con ID resta non mirato', () => {
  assert.equal(r2FinalizeIsTargetedDispatch({ eventName: 'push', ids: ['a'] }), false);
  assert.equal(r2FinalizeIsTargetedDispatch({ eventName: 'workflow_dispatch', ids: ['a'] }), true);
});

test('i fatti del push si leggono dall\'ambiente del finalize e dall\'evento', () => {
  const env = {
    EVENT_NAME: 'push',
    STAGE_ANY: 'false',
    STAGE_ARTIFACT: '/tmp/none.json',
    DEFER_API_WAIT: 'false',
    CLEANUP_INACTIVE_SURFACE: 'false',
    API_RELEASE_COMMIT_INPUT: '',
    GITHUB_EVENT_PATH: '/tmp/event.json',
  };
  const deps = (apiData, event = { before: SHA_A, after: SHA_B }) => ({
    fileSize: () => 0,
    readEvent: () => event,
    apiDataBetween: (before, after) => {
      assert.deepEqual([before, after], [event.before, event.after]);
      return apiData;
    },
  });
  assert.equal(r2FinalizeIsIncrementalPush(r2IncrementalPushFacts(env, deps(false))), true);
  assert.equal(r2FinalizeIsIncrementalPush(r2IncrementalPushFacts(env, deps(true))), false);
  // before nullo o evento illeggibile: non si dimostra l'assenza di input API.
  const zero = { before: '0'.repeat(40), after: SHA_B };
  assert.equal(r2FinalizeIsIncrementalPush(r2IncrementalPushFacts(env, {
    ...deps(false, zero), apiDataBetween: () => assert.fail('non deve confrontare un before nullo'),
  })), false);
  assert.equal(r2FinalizeIsIncrementalPush(r2IncrementalPushFacts(env, {
    ...deps(false), readEvent: () => { throw new Error('manca'); },
  })), false);
  // uno stage artifact non vuoto per questa sezione tiene il percorso storico.
  assert.equal(r2FinalizeIsIncrementalPush(r2IncrementalPushFacts(
    { ...env, STAGE_ANY: 'true' },
    { ...deps(false), fileSize: () => 120 },
  )), false);
  assert.equal(r2IncrementalPushFacts({ ...env, EVENT_NAME: 'workflow_dispatch' }, deps(false)).apiDataChanged, true);
});

// ───────── completezza del manifest ─────────

const page = (id, locale) => ({ id, locale, edgeKey: `edge/sections/${locale}/canton-x/${id}/index.html` });
const EXPECTED = [page('a', 'it'), page('a', 'en'), page('b', 'it'), page('b', 'en')];
const manifestOf = (pages) => ({ state: 'ok', doc: { pages: { article: pages.map(({ id, locale, edgeKey }) => ({ id, locale, edgeKey })) } } });

test('mancano le sole voci attese che ne manifest ne il giro rendono', () => {
  assert.deepEqual(missingManifestArticlePages({ expected: EXPECTED, manifestDoc: manifestOf(EXPECTED).doc }), []);
  const partial = manifestOf(EXPECTED.slice(0, 2)).doc;
  assert.deepEqual(
    missingManifestArticlePages({ expected: EXPECTED, manifestDoc: partial }),
    [EXPECTED[2].edgeKey, EXPECTED[3].edgeKey].sort(),
  );
  assert.deepEqual(missingManifestArticlePages({ expected: EXPECTED, manifestDoc: partial, renderedIds: ['b'] }), []);
  assert.equal(missingManifestArticlePages({ expected: EXPECTED, manifestDoc: null }).length, 4, 'manifest assente: manca tutto');
});

test('il verdetto pre conta gli ID del giro, il post no, e un manifest non letto non prova niente', () => {
  const partial = manifestOf(EXPECTED.slice(0, 2));
  assert.equal(manifestCompleteness({ section: 'canton-x', expected: EXPECTED, manifest: partial, renderedIds: ['b'], phase: 'pre' }).complete, true);
  const post = manifestCompleteness({ section: 'canton-x', expected: EXPECTED, manifest: partial, renderedIds: ['b'], phase: 'post' });
  assert.equal(post.complete, false);
  assert.equal(post.missingCount, 2);
  for (const state of ['absent', 'unknown']) {
    const verdict = manifestCompleteness({ section: 'canton-x', expected: [], manifest: { state }, phase: 'pre' });
    assert.equal(verdict.complete, false, `manifest ${state}`);
  }
  assert.equal(manifestCompleteness({ section: 'canton-x', expected: [], manifest: { state: 'ok', doc: { pages: { article: [] } } } }).complete, true);
  assert.throws(() => manifestCompleteness({ section: 'canton-x', expected: [], manifest: partial, phase: 'x' }), /fase non valida/);
});

test('la CLI legge atteso e manifest, stampa un booleano e il motivo su stderr', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs1-completeness-'));
  const file = path.join(dir, 'manifest.json');
  const doc = {
    schema: 1,
    section: 'canton-x',
    commit: SHA_A,
    counts: { article: 0, archive: 0, hub: 0, landing: 0, total: 0 },
    pages: { article: [], archive: [], hub: [], landing: [] },
  };
  fs.writeFileSync(file, JSON.stringify(doc));
  let out = '';
  let err = '';
  const io = {
    loadPublisher: async () => ({ articleReleaseSnapshot: () => [] }),
    write: (text) => { out += text; },
    log: (text) => { err += text; },
  };
  const verdict = await completenessMain(['--section', 'canton-x', '--manifest-file', file, '--format', 'bool'], io);
  assert.equal(out, 'true\n');
  assert.equal(verdict.complete, true);
  assert.match(err, /manifest canton-x \(post\): stato=file, attese=0, mancanti=0/);
  out = '';
  await completenessMain(['--section', 'canton-x', '--manifest-file', file, '--format', 'bool'], {
    ...io,
    loadPublisher: async () => ({ articleReleaseSnapshot: () => [page('a', 'it')] }),
  });
  assert.equal(out, 'false\n');
  await assert.rejects(() => completenessMain(['--section', 'svizzera'], io), /sezione cantonale/);
  await assert.rejects(() => completenessMain(['--section', 'canton-x', '--ids-json', '{}'], io), /array JSON/);
});

// ───────── passaggio notturno ─────────

const NOW = new Date('2026-12-06T02:15:00Z');
const title = (section, { day = '20261206', dry = 'false', nonce } = {}) =>
  `cover-publish-section / ${section} / nonce=${nonce ?? `nightly-full-${day}-${section}`} / dry=${dry} / c=nightly-full-${day}`;

test('il nonce e\' per giorno UTC e per sezione', () => {
  assert.equal(nightlyNonce(NOW, 'canton-ti'), 'nightly-full-20261206-canton-ti');
  assert.throws(() => nightlyNonce(NOW, 'svizzera'), /sezione non valida/);
});

test('una sezione e\' fatta solo con una run produttiva viva o riuscita del giorno', () => {
  const runs = [
    { display_title: title('canton-ti'), status: 'completed', conclusion: 'success' },
    { display_title: title('canton-vd'), status: 'in_progress' },
    { display_title: title('canton-ge'), status: 'completed', conclusion: 'failure' },
    { display_title: title('canton-gr', { dry: 'true' }), status: 'completed', conclusion: 'success' },
    { display_title: title('canton-ag', { day: '20261205' }), status: 'completed', conclusion: 'success' },
    { display_title: title('canton-bs', { nonce: 'nightly-full-20261206-canton-zh' }), status: 'completed', conclusion: 'success' },
    { display_title: 'cover-publish-section / canton-lu / nonce=reconcile-1-canton-lu / dry=false / c=none', status: 'completed', conclusion: 'success' },
  ];
  const attempts = nightlyAttempts(runs, '20261206');
  assert.deepEqual([...attempts.keys()].sort(), ['canton-ge', 'canton-ti', 'canton-vd']);
  assert.equal(attempts.get('canton-ti').satisfied, true);
  assert.equal(attempts.get('canton-vd').satisfied, true);
  assert.equal(attempts.get('canton-ge').satisfied, false);
});

test('il piano rispetta finestra, tentativi, run vive e tetto per giro', () => {
  const sections = ['canton-ag', 'canton-be', 'canton-ge', 'canton-ti', 'canton-vd', 'canton-vs'];
  const runs = [
    { display_title: title('canton-ag'), status: 'completed', conclusion: 'success' },
    { display_title: title('canton-ge'), status: 'completed', conclusion: 'failure' },
    { display_title: title('canton-ti'), status: 'completed', conclusion: 'failure' },
    { display_title: title('canton-ti'), status: 'completed', conclusion: 'cancelled' },
  ];
  const plan = planNightlyFull({ now: NOW, sections, runs, busySections: ['canton-be'], maxDispatch: 2, maxLive: 4 });
  assert.equal(plan.inWindow, true);
  assert.deepEqual(plan.done, ['canton-ag']);
  assert.deepEqual(plan.exhausted, ['canton-ti'], 'due tentativi falliti: non si insiste nello stesso giorno');
  assert.deepEqual(plan.busy, ['canton-be']);
  assert.deepEqual(plan.dispatch.map((item) => item.section), ['canton-ge', 'canton-vd']);
  assert.deepEqual(plan.deferred, ['canton-vs']);
  assert.equal(plan.dispatch[0].nonce, 'nightly-full-20261206-canton-ge');
  assert.equal(plan.dispatch[0].cohort, 'nightly-full-20261206');

  const outside = planNightlyFull({ now: new Date('2026-12-06T12:00:00Z'), sections, runs: [] });
  assert.equal(outside.inWindow, false);
  assert.deepEqual(outside.dispatch, []);
  assert.equal(planNightlyFull({ now: new Date('2026-12-06T12:00:00Z'), sections, runs: [], force: true }).dispatch.length, 4);

  const saturated = planNightlyFull({ now: NOW, sections, runs: [], busySections: ['canton-ag', 'canton-be', 'canton-ge', 'canton-ti'], maxLive: 4 });
  assert.deepEqual(saturated.dispatch, [], 'con i runner occupati il passaggio notturno cede ai push');
});

test('la CLI notturna dispatcha solo fuori dal dry-run e riporta i fallimenti', async () => {
  const sent = [];
  const deps = (failFor = '') => ({
    listSections: async () => ['canton-ge', 'canton-ti'],
    listRuns: () => [],
    dispatch: (repo, item) => {
      if (item.section === failFor) throw new Error('HTTP 422\ndettaglio');
      sent.push([repo, item.section, item.nonce]);
    },
    write: () => {},
  });
  const base = ['--repo', 'o/r', '--now', NOW.toISOString()];
  assert.equal(await nightlyMain([...base, '--dry-run'], deps()), 0);
  assert.deepEqual(sent, []);
  assert.equal(await nightlyMain(base, deps()), 0);
  assert.deepEqual(sent.map(([, section]) => section), ['canton-ge', 'canton-ti']);
  assert.equal(await nightlyMain(base, deps('canton-ti')), 1);
  await assert.rejects(() => nightlyMain(['--repo', 'non-valido'], deps()), /owner\/repo/);
});

// ───────── contratti di script e workflow ─────────

test('il resolver tiene lo scope pianificato per i push senza input API e il full per gli altri', () => {
  const pushBranch = RESOLVE.slice(RESOLVE.indexOf("api_data_changed=\"$(range_has_api_data \"$before\" \"${after:-HEAD}\")\"\n      if"));
  assert.match(pushBranch, /if \[ "\$api_data_changed" = 'true' \]; then\n[^\n]*\n\s+matrix="\$\(printf '%s\\n' "\$matrix" \| full_section_matrix\)"[\s\S]*?replay_api_after_publish=true[\s\S]*?else[\s\S]*?replay_api_after_publish=false/u);
  assert.doesNotMatch(
    pushBranch.slice(pushBranch.indexOf('else'), pushBranch.indexOf('fi\n    fi')),
    /full_section_matrix/u,
  );
});

test('il workflow non cambia dove vive il restage: flag, step e budget di dimensione', () => {
  assert.match(WORKFLOW, /name: Restage latest section before API readiness/u);
  assert.match(WORKFLOW, /FULL_SECTION_LATEST_RECOVERY: true/u);
  assert.match(WORKFLOW, /--argjson forceFullSection "\$force_full_section"/u);
  assert.match(WORKFLOW, /r2-targeted-dispatch\)/u);
  assert.ok(Buffer.byteLength(WORKFLOW) < 65_536, `workflow ${Buffer.byteLength(WORKFLOW)} byte`);
});

test('il render verifica il manifest dopo un push incrementale e ricade sul full-section sotto lock', () => {
  assert.match(RENDER, /verify_incremental_manifest\(\)/u);
  const guard = RENDER.slice(RENDER.indexOf('verify_incremental_manifest()'), RENDER.indexOf("if [ \"$normal_dispatch\" != 'true' ]"));
  assert.match(guard, /\[ "\$EVENT_NAME" = 'push' \] && \[ "\$BOOTSTRAP" != 'true' \]/u);
  assert.match(guard, /TARGET_BOOTSTRAP:-false\}" != 'true'/u);
  assert.match(guard, /FULL_SECTION_LATEST_RECOVERY:-false\}" != 'true'/u, 'il restage di recupero e\' gia\' full-section');
  assert.match(guard, /section-manifest-completeness\.mjs --section "\$SECTION" --phase post/u);
  assert.match(guard, /BOOTSTRAP=true\n\s+acquire_dynamic_bootstrap_lock\n\s+build_publish_args false/u);
  assert.match(RENDER, /verify_incremental_manifest\n\s+echo "rendered_head=\$\(git rev-parse HEAD\)"/u,
    'la HEAD resa si dichiara solo dopo la verifica');
  assert.ok(RENDER.indexOf('verify_incremental_manifest()') > RENDER.indexOf('acquire_dynamic_bootstrap_lock() {'));
});

test('il workflow notturno non ha cron nativo, accetta il marcatore del clock e dispatcha solo lo script', () => {
  const nightly = read('.github/workflows/fast-publish-section-nightly.yml');
  assert.doesNotMatch(nightly, /^  schedule:/m);
  assert.match(nightly, /^      loop_clock:/m);
  assert.doesNotMatch(nightly, /required:\s*true/);
  assert.match(nightly, /\[loop-clock \{0\}\]/);
  assert.match(nightly, /default: true/u, 'senza input esplicito e\' un dry-run');
  assert.match(nightly, /actions: write/u);
  assert.match(nightly, /section-nightly-full\.mjs --repo "\$REPOSITORY" --busy-json "\$busy"/u);
  assert.match(nightly, /live-fast-publish-sections\.mjs/u);
});

// ───────── la probe ─────────

function runProbe(env, { nodeOutput = 'true' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rs1-probe-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const calls = path.join(dir, 'calls.log');
  fs.writeFileSync(path.join(bin, 'gh'), [
    '#!/bin/bash',
    'case "$*" in',
    '  *"/runs/"*) echo \'{"run_started_at":"2026-12-06T02:00:00Z"}\' ;;',
    '  *) echo \'{"workflow_runs":[],"total_count":0}\' ;;',
    'esac',
  ].join('\n'));
  fs.writeFileSync(path.join(bin, 'node'), `#!/bin/bash\necho "$*" >> "${calls}"\necho ${nodeOutput}\n`);
  fs.chmodSync(path.join(bin, 'gh'), 0o755);
  fs.chmodSync(path.join(bin, 'node'), 0o755);
  const result = spawnSync('bash', [PROBE_PATH], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, REPO: 'o/r', CURRENT_RUN_ID: '42', PENDING_PROBE_RETRY_DELAY: '0', ...env },
  });
  const log = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : '';
  return { stdout: result.stdout.trim(), status: result.status, calls: log };
}

test('la probe: un push full-section non legge i run e un push incrementale verifica il manifest', () => {
  const full = runProbe({ SECTION: 'canton-ti', EVENT_NAME: 'push', TARGET_BOOTSTRAP: 'true' });
  assert.deepEqual([full.status, full.stdout, full.calls], [0, 'true', '']);

  const incremental = runProbe({ SECTION: 'canton-ti', EVENT_NAME: 'push', TARGET_BOOTSTRAP: 'false', TARGET_IDS_JSON: '["a"]' });
  assert.deepEqual([incremental.status, incremental.stdout], [0, 'true']);
  assert.match(incremental.calls, /section-manifest-completeness\.mjs --section canton-ti --phase pre --ids-json \["a"\] --format bool/u);

  const incomplete = runProbe({ SECTION: 'canton-ti', EVENT_NAME: 'push', TARGET_IDS_JSON: '[]' }, { nodeOutput: 'false' });
  assert.deepEqual([incomplete.status, incomplete.stdout], [0, 'false'], 'manifest incompleto: full-section');

  // I dispatch mirati non passano dal controllo del manifest: il reconciler
  // ripara apposta poche pagine per volta.
  const dispatch = runProbe({ SECTION: 'canton-ti', EVENT_NAME: 'workflow_dispatch', TARGET_IDS_JSON: '["a"]' }, { nodeOutput: 'false' });
  assert.deepEqual([dispatch.status, dispatch.stdout, dispatch.calls], [0, 'true', '']);
});
